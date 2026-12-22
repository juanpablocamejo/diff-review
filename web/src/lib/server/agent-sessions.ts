/**
 * Sesiones con agentes por ACP, del lado del server: el server es dueño del proceso del agente y la web lo sigue
 * por SSE (`/api/agent/[id]/events`). Una sesión genera la review y después queda viva para preguntas y cambios.
 *
 * Los procesos viven en memoria; lo que tiene que sobrevivir va a `.diff-review/` del repo: el JSON, el diff y la
 * sesión del agente (`<nombre>.session.json`). Para chatear sobre un reporte se retoma esa sesión
 * (`session/load`); si no se puede (se borró, otro agente, otra máquina) se abre una nueva y el primer mensaje le
 * pasa el contexto: repo, branch, base y dónde están el diff y el JSON.
 */
import { existsSync, statSync, writeFileSync } from 'node:fs';
import type { SessionUpdate, ToolCallUpdate } from '@agentclientprotocol/sdk';
import { detectAgents, modelChoices, type DetectedAgent } from '$review/lib/agents.mjs';
import {
	AcpAuthRequiredError,
	listAcpModelsCached,
	startAcpSession,
	supportsAcp,
	type AcpSession
} from '$review/lib/acp.mjs';
import {
	decidePermission,
	humanizePolicyReason,
	toolCallCommand,
	toolCallLabel,
	type PolicyMode
} from '$review/lib/acp-policy.mjs';
import {
	agentAccountStatus,
	authFailureMessage as formatAuthFailure,
	loginCommand,
	loginIncompleteMessage,
	loginWaitingMessage,
	looksLikeAuthFailure,
	openLoginTerminal,
	pickLoginAuthMethod,
	resolveLoginCommand,
	runAgentLogout,
	runLoginTerminal,
	withCopilotLoginHost
} from '$review/lib/agent-login.mjs';
import { checkReportFile, formatCheckReport } from '$review/lib/check-report.mjs';
import { normalizeScope } from '$review/lib/review-scope.mjs';
import { stampReviewProvenance } from '$review/lib/review-meta.mjs';
import {
	FIX_RESOLUTION_RULES,
	buildPrompt,
	buildUpdatePrompt,
	outputRelPath,
	validateCliCommand
} from '$review/lib/prompt.mjs';
import { getRemoteUrl } from '$review/lib/git.mjs';
import { prepareReviewPromptOpts } from '$review/lib/review-prep.mjs';
import {
	companionPaths,
	ensureReviewDir,
	readSessionRef,
	writeDiffCache,
	writeDiffText,
	writeHandoffChat,
	writeSessionRef
} from '$review/lib/review-dir.mjs';
import {
	applyEvent,
	type AcpAgentOption,
	type AcpModels,
	type AgentEvent,
	type AgentSessionInfo,
	type ChatMode,
	type SeqEvent,
	type SessionStatus
} from '$lib/report/agent-events';

type Listener = (event: SeqEvent | { type: 'reset' }) => void;

/** once = este pedido; session = auto-aprobar denegados el resto de la sesión; always = ACP allow_always. */
export type PermissionScope = 'once' | 'session' | 'always';

type ResolvePermissionOpts = { quiet?: boolean; scope?: PermissionScope };

type PendingPermission = {
	resolve: (allow: boolean, opts?: ResolvePermissionOpts) => void;
	timer: ReturnType<typeof setTimeout>;
};

type UserPermissionAnswer = { allow: boolean; always?: boolean };

type Entry = AgentSessionInfo & {
	agent: DetectedAgent;
	/** Id de la sesión del lado del agente (sirve para `session/load`). */
	acpSessionId: string;
	acp: AcpSession | null;
	starting: Promise<AcpSession> | null;
	mode: PolicyMode;
	events: SeqEvent[];
	seq: number;
	/** `seq` del último chunk de texto, para pegar los siguientes al mismo evento. */
	textSeq: { kind: 'message' | 'thought'; seq: number } | null;
	listeners: Set<Listener>;
	idleTimer: ReturnType<typeof setTimeout> | null;
	/** Comandos rechazados en el turno en curso (para avisarle al agente si corta el turno por eso). */
	rejections: string[];
	/** La sesión del agente es nueva (no se pudo retomar): el próximo mensaje lleva el contexto de la review. */
	needsContext: boolean;
	/** Lo que muestra la web (JSON sin diffs + diff), para escribirlo en `.diff-review/` antes de pasar el contexto. */
	seed: { payload?: unknown; diff?: string } | null;
	/** Nota extra (p. ej. handoff al cambiar de agente) que se antepone al primer mensaje con `needsContext`. */
	handoffNote: string | null;
	/** Markdown legible del chat anterior; se escribe a `.chat.md` al materializar el contexto. */
	handoffChatMarkdown: string | null;
	/** Paths del diff ya resueltos al arrancar la review (evita `git diff` al validar). */
	diffPaths: string[] | null;
	/** SHA-256 del diff preparado; se estampa en meta al validar el JSON. */
	diffFingerprint: string;
	/** Permisos pendientes de confirmación del usuario (política negó). */
	pendingPermissions: Map<string, PendingPermission>;
	/**
	 * Si el usuario eligió “Permitir en esta sesión” / “siempre”: no volver a preguntar
	 * cuando la política niegue (se auto-aprueba hacia ACP).
	 */
	sessionAllowDenied: boolean;
	/** Cancelaron desde la UI antes de que arranque / termine el turno. */
	cancelled: boolean;
	/** authMethods de ACP cuando hace falta login interactivo (terminal / terminal-meta). */
	pendingAuthMethods: unknown[] | null;
	/** Tras login exitoso: retomar review o dejar el chat listo. */
	authResume: 'review' | 'chat' | null;
};

/** Para que el agente no gaste turnos en comandos que la política va a rechazar. */
const TOOL_RULES =
	'Tool rules for this session: read files with your file tools (read/search/glob). For the review JSON path: use forward slashes (e.g. .diff-review/foo.json). If that file already exists, Read it first, then Edit/Write — Write fails with "File has not been read yet" unless you Read that exact path. Never shell redirection (>, >>, Out-File, tee). The .diff-review/ folder already exists — do not mkdir it. In the terminal only read-only commands run (git diff/log/show/blame/…, cat, head, tail, grep, rg, find, ls, wc, sed -n). No redirections to files, no command substitution, no installs, no network. Anything else is rejected automatically: do not retry the same rejected command; use the file tool or another read-only way.';

/**
 * En estas sesiones valida el server al terminar cada turno (y le devuelve los errores al agente): correr el
 * validate por npx es lento y puede resolver otra versión del paquete.
 */
const SERVER_VALIDATES =
	'Note: in this session diff-review validates the JSON automatically when your turn ends and sends you any problems. Do not run the validate command yourself.';

/** Sin actividad por este tiempo se cierra el proceso del agente (se retoma con `session/load`). */
const IDLE_CLOSE_MS = 30 * 60 * 1000;
const MAX_EVENTS = 4000;
/** Si el usuario no responde un permiso pendiente, se rechaza para no colgar el turno. */
const PERMISSION_TIMEOUT_MS = 2 * 60 * 1000;

const sessions = new Map<string, Entry>();

process.once('exit', () => {
	for (const entry of sessions.values()) entry.acp?.close();
});

export function listAcpAgents(): AcpAgentOption[] {
	return detectAgents()
		.filter(supportsAcp)
		.map((a) => ({ id: a.def.id, label: a.def.label, path: a.path, models: modelChoices(a.def).options }));
}

const modelsCache = new Map<string, Promise<AcpModels>>();

/**
 * Modelos que ofrece el agente por ACP (abre una sesión de prueba; tarda unos segundos).
 * Solo cachea listas no vacías. `force` invalida la caché. Vacío o error → se puede reintentar.
 */
export function agentModels(
	agentId: string,
	cwd: string,
	opts?: { force?: boolean }
): Promise<AcpModels> {
	if (opts?.force) modelsCache.delete(agentId);
	let hit = modelsCache.get(agentId);
	if (!hit) {
		const agent = findAgent(agentId);
		hit = listAcpModelsCached(agent, { cwd, force: Boolean(opts?.force) })
			.then((result) => {
				if (!result.models.length) modelsCache.delete(agentId);
				const { fromCache: _fromCache, ...rest } = result;
				return rest;
			})
			.catch((err) => {
				modelsCache.delete(agentId);
				const raw = err instanceof Error ? err.message : String(err);
				const auth = authFailureMessage(agentId, agent.def.label, raw);
				throw new Error(auth || raw);
			});
		modelsCache.set(agentId, hit);
	}
	return hit;
}

function findAgent(agentId: string): DetectedAgent {
	const agent = detectAgents().find((a) => a.def.id === agentId);
	if (!agent) throw new Error(`No encontré el agente "${agentId}" instalado.`);
	if (!supportsAcp(agent)) throw new Error(`${agent.def.label} no se puede usar desde la web.`);
	return agent;
}

function info(entry: Entry): AgentSessionInfo {
	const {
		id,
		agentId,
		agentLabel,
		model,
		repo,
		branch,
		base,
		outputFilename,
		acpSessionId,
		status,
		busy,
		statusMessage,
		scope,
		sessionAllowDenied
	} = entry;
	return {
		id,
		agentId,
		agentLabel,
		model,
		repo,
		branch,
		base,
		outputFilename,
		acpSessionId,
		status,
		busy,
		...(scope ? { scope } : {}),
		sessionTrust: Boolean(sessionAllowDenied),
		...(statusMessage ? { statusMessage } : {})
	};
}

function authFailureMessage(agentId: string, agentLabel: string, detail: string): string | null {
	return formatAuthFailure(agentId, agentLabel, detail);
}

/**
 * Abre el login del agente.
 * - Con `sessionId`: comando según authMethods ACP (proceso oculto sin TTY), espera exit 0, reconecta y retoma.
 * - Solo `agentId`: lanza el comando fallback en background (p. ej. fallo al listar modelos).
 */
export async function openAgentLogin(input: {
	agentId?: string;
	sessionId?: string;
	/** Copilot: hostname Enterprise; vacío = github.com (elección del usuario, no env). */
	host?: string | null;
}): Promise<{ display: string; resumed?: boolean; code?: number | null }> {
	const sessionId = String(input?.sessionId || '').trim();
	const agentId = String(input?.agentId || '').trim();
	const host = input?.host != null ? String(input.host) : undefined;

	if (sessionId) {
		const entry = sessions.get(sessionId);
		if (!entry) throw new Error('La sesión del agente ya no existe. Recargá la página.');

		const method = pickLoginAuthMethod(entry.pendingAuthMethods || []);
		let cmd;
		try {
			cmd = resolveLoginCommand(entry.agent, method);
		} catch {
			cmd = loginCommand(entry.agentId, { host });
			if (!cmd) throw new Error('Este agente no tiene un inicio de sesión conocido.');
		}
		if (entry.agentId === 'copilot' || agentId === 'copilot') {
			cmd = withCopilotLoginHost(cmd, host);
		}

		setStatus(entry, 'starting', loginWaitingMessage());
		entry.busy = true;
		try {
			const result = await runLoginTerminal(cmd, { wait: true, cwd: entry.repo });
			if (result.code !== 0) {
				entry.busy = false;
				const msg = loginIncompleteMessage();
				setStatus(entry, 'needs_auth', msg);
				throw new Error(msg);
			}

			try {
				entry.acp?.close();
			} catch {
				/* ignore */
			}
			entry.acp = null;
			entry.pendingAuthMethods = null;
			const resume = entry.authResume || 'chat';
			entry.authResume = null;
			entry.busy = false;

			if (resume === 'review') {
				setStatus(entry, 'starting', 'Login ok. Reintentando la review…');
				void continueReviewAfterDiff(entry, {
					repo: entry.repo,
					branch: entry.branch,
					base: entry.base,
					outputFilename: entry.outputFilename,
					model: entry.model || undefined
				});
			} else {
				setStatus(entry, 'starting', 'Login ok. Reconectando con el agente…');
				try {
					await ensureAcp(entry, entry.model || undefined);
					setStatus(entry, 'idle');
				} catch (err) {
					entry.busy = false;
					if (isAuthError(err)) {
						markNeedsAuth(entry, err, 'chat');
					} else {
						const raw = err instanceof Error ? err.message : String(err);
						setStatus(entry, 'error', authFailureMessage(entry.agentId, entry.agentLabel, raw) || raw);
					}
					throw err;
				}
			}
			return { display: result.display, resumed: true, code: result.code };
		} catch (err) {
			entry.busy = false;
			if (entry.status !== 'needs_auth' && entry.status !== 'error' && entry.status !== 'starting') {
				const raw = err instanceof Error ? err.message : String(err);
				setStatus(entry, 'needs_auth', raw);
			}
			throw err;
		}
	}

	if (!agentId) throw new Error('Falta agentId o sessionId.');
	const cmd = loginCommand(agentId, { host });
	if (!cmd) throw new Error('Este agente no tiene un inicio de sesión conocido.');
	return openLoginTerminal(cmd);
}

/**
 * Cierra la sesión del agente (y cuentas `gh` si es Copilot) para poder elegir otra cuenta.
 * Deja la entry en `needs_auth` lista para un nuevo login.
 */
export async function openAgentLogout(input: {
	agentId?: string;
	sessionId?: string;
	host?: string | null;
}): Promise<{ ok: boolean; steps: string[]; warnings: string[] }> {
	const sessionId = String(input?.sessionId || '').trim();
	const host = input?.host != null ? String(input.host) : undefined;
	let agentId = String(input?.agentId || '').trim();
	/** @type {Entry | undefined} */
	let entry: Entry | undefined;

	if (sessionId) {
		entry = sessions.get(sessionId);
		if (!entry) throw new Error('La sesión del agente ya no existe. Recargá la página.');
		agentId = entry.agentId || agentId;
	}
	if (!agentId) throw new Error('Falta agentId o sessionId.');

	/** @type {string[]} */
	const steps: string[] = [];
	/** @type {string[]} */
	const warnings: string[] = [];

	if (entry?.acp?.supportsLogout) {
		try {
			await entry.acp.logout();
			steps.push('Cerré la sesión del agente.');
		} catch (err) {
			warnings.push(err instanceof Error ? err.message : String(err));
		}
	}

	try {
		entry?.acp?.close();
	} catch {
		/* ignore */
	}
	if (entry) {
		entry.acp = null;
		entry.starting = null;
		entry.busy = false;
		entry.pendingAuthMethods = null;
		entry.authResume = entry.authResume || (entry.seed ? 'review' : 'chat');
	}

	const cli = await runAgentLogout(agentId, {
		host,
		cwd: entry?.repo
	});
	steps.push(...cli.steps);
	warnings.push(...cli.warnings);

	const msg =
		warnings.length && !cli.ok
			? warnings[0]
			: 'Sesión cerrada. Elegí con qué cuenta iniciar de nuevo.';
	if (entry) {
		setStatus(entry, 'needs_auth', msg);
	}

	return { ok: cli.ok || steps.length > 0, steps, warnings };
}

export { agentAccountStatus, looksLikeAuthFailure, loginCommand };

/** Escribe seed (JSON + .diff) en `.diff-review/` para que el agente los lea. */
function materializeSeed(entry: Entry) {
	const seed = entry.seed;
	if (!seed) return;
	try {
		ensureReviewDir(entry.repo);
		const paths = companionPaths(entry.repo, entry.outputFilename);
		if (seed.payload !== undefined) {
			writeFileSync(paths.json, `${JSON.stringify(seed.payload, null, 2)}\n`);
		}
		if (typeof seed.diff === 'string' && seed.diff.length) {
			writeDiffText(entry.repo, entry.outputFilename, seed.diff);
		} else {
			writeDiffCache(entry.repo, entry.outputFilename, { branch: entry.branch, base: entry.base });
		}
	} catch {
		/* sin .diff-review escribible: el prompt de contexto lo dice explícitamente */
	}
}

/** Escribe (pisa) el companion `.chat.md` de handoff si hay markdown pendiente. */
function materializeHandoffChat(entry: Entry) {
	const text = entry.handoffChatMarkdown;
	if (text == null) return;
	try {
		writeHandoffChat(entry.repo, entry.outputFilename, text);
	} catch {
		/* sin .diff-review escribible */
	}
	entry.handoffChatMarkdown = null;
}

/** Prefijo del primer mensaje cuando la sesión ACP es nueva. */
function contextPreamble(entry: Entry, handoffNote?: string | null): string {
	materializeSeed(entry);
	materializeHandoffChat(entry);
	const paths = companionPaths(entry.repo, entry.outputFilename);
	const jsonRel = outputRelPath(entry.outputFilename);
	const diffRel = `${outputRelPath(entry.outputFilename).replace(/\.json$/i, '')}.diff`;
	const hasJson = existsSync(paths.json);
	const hasDiff = existsSync(paths.diff);
	const lines = [
		'Context for this chat (new agent session — read these files before answering):',
		`- Repo: ${entry.repo}`,
		`- Branch under review: ${entry.branch}`,
		`- Base: ${entry.base}`,
		hasJson
			? `- Review JSON (relative to repo root): \`${jsonRel}\` — read this file.`
			: `- Review JSON: not available on disk (no seed/payload was provided). Say so if you need it.`,
		hasDiff
			? `- Diff (relative to repo root): \`${diffRel}\` — read this file.`
			: `- Diff file: not available on disk (no seed/diff and git cache failed). Say so if you need it.`,
		'',
		'The user question or fix request is the priority. The review JSON is reference context — do not re-litigate or re-review findings unless the user asks.',
		'',
		'Findings may include optional `resolution` ({ kind: ignored|fix|corrected, detail?: string }) written by the UI. Preserve those fields when editing the JSON. Corrected findings and their detail are prior work — use them as context; do not undo them unless the user asks.'
	];
	const note = String(handoffNote || '').trim();
	if (note) {
		lines.push('', note);
	}
	lines.push('', 'User message:');
	return lines.join('\n');
}

function permissionReasonLabel(allow: boolean, scope: PermissionScope | undefined, deniedReason: string): string {
	if (!allow) return deniedReason;
	if (scope === 'always') return 'permitido siempre';
	if (scope === 'session') return 'permitido en esta sesión';
	return 'permitido una vez';
}

function askUserPermission(
	entry: Entry,
	toolCall: ToolCallUpdate,
	decision: { allow: boolean; reason: string }
): Promise<UserPermissionAnswer> {
	if (entry.sessionAllowDenied) {
		return Promise.resolve({ allow: true, always: false });
	}

	const requestId = crypto.randomUUID();
	const kind = toolCall.kind || '';
	const command = toolCallCommand(toolCall);
	const title = toolCallLabel(toolCall, command) || (command ? '' : toolCall.title || kind || 'herramienta');
	const reason = humanizePolicyReason(decision.reason);
	const base = { requestId, title, kind, reason, command: command || undefined };
	emit(entry, {
		type: 'permission',
		...base,
		allow: false,
		pending: true
	});
	return new Promise((resolve) => {
		const timer = setTimeout(() => {
			entry.pendingPermissions.delete(requestId);
			emit(entry, {
				type: 'permission',
				...base,
				reason: 'tiempo agotado',
				allow: false,
				pending: false
			});
			resolve({ allow: false });
		}, PERMISSION_TIMEOUT_MS);
		timer.unref?.();
		entry.pendingPermissions.set(requestId, {
			resolve: (allow, opts) => {
				clearTimeout(timer);
				entry.pendingPermissions.delete(requestId);
				const scope = opts?.scope ?? 'once';
				if (allow && (scope === 'session' || scope === 'always')) {
					entry.sessionAllowDenied = true;
				}
				emit(entry, {
					type: 'permission',
					...base,
					reason: permissionReasonLabel(allow, scope, reason),
					allow,
					pending: false,
					quiet: opts?.quiet
				});
				resolve({ allow, always: allow && scope === 'always' });
			},
			timer
		});
	});
}

export function sessionInfo(id: string): AgentSessionInfo | null {
	const entry = sessions.get(id);
	return entry ? info(entry) : null;
}

/**
 * Con la CLI mirando (`DIFF_REVIEW_MIRROR=1`), solo fallos duros a la terminal.
 * El progreso (tools, permisos, mensajes) vive en la web.
 */
function mirror(_entry: Entry, event: AgentEvent) {
	if (process.env.DIFF_REVIEW_MIRROR !== '1') return;
	if (event.type === 'status' && event.status === 'error') {
		console.log(`✗ ${event.message || 'error del agente'}`);
	} else if (event.type === 'review' && event.ok) {
		console.log(`✓ JSON válido: ${event.filename}`);
	}
}

function emit(entry: Entry, event: AgentEvent) {
	let seq: number;
	if (event.type === 'text' && entry.textSeq?.kind === event.kind) {
		seq = entry.textSeq.seq;
	} else {
		seq = ++entry.seq;
		entry.textSeq = event.type === 'text' ? { kind: event.kind, seq } : null;
	}
	const full = { ...event, seq } as SeqEvent;
	mirror(entry, event);
	entry.events = applyEvent(entry.events, full);
	if (entry.events.length > MAX_EVENTS) entry.events = entry.events.slice(-MAX_EVENTS);
	for (const listener of entry.listeners) listener(full);
}

function setStatus(entry: Entry, status: SessionStatus, message?: string) {
	entry.status = status;
	// Solo persistimos mensaje en errores / needs_auth (la UI lo usa como fallback si el SSE llega tarde).
	// En starting/working el texto va en el evento, pero no debe quedar como "error" fantasma.
	if (status === 'error' || status === 'needs_auth') {
		entry.statusMessage = message || entry.statusMessage || 'Error del agente.';
	} else if (message !== undefined) {
		delete entry.statusMessage;
	}
	emit(entry, {
		type: 'status',
		status,
		...(message || status === 'error' || status === 'needs_auth'
			? { message: message || entry.statusMessage }
			: {})
	});
}

function markNeedsAuth(entry: Entry, err: unknown, resume: 'review' | 'chat') {
	const authErr = err instanceof AcpAuthRequiredError ? err : null;
	const raw = err instanceof Error ? err.message : String(err);
	const msg =
		authErr?.message ||
		authFailureMessage(entry.agentId, entry.agentLabel, raw) ||
		raw;
	entry.pendingAuthMethods = authErr?.methods?.length ? authErr.methods : entry.pendingAuthMethods;
	entry.authResume = resume;
	entry.acp = null;
	setStatus(entry, 'needs_auth', msg);
}

function isAuthError(err: unknown): boolean {
	if (err instanceof AcpAuthRequiredError) return true;
	const raw = err instanceof Error ? err.message : String(err);
	return looksLikeAuthFailure(raw);
}

/** Sin sesión CLI y con login desde la app (Claude / Copilot / Cursor). */
function needsInteractiveLogin(agentId: string): boolean {
	if (!loginCommand(agentId)) return false;
	try {
		return !agentAccountStatus(agentId).loggedIn;
	} catch {
		return false;
	}
}

/** SessionUpdate de ACP → evento de la web (lo que no se muestra se descarta). */
function toEvent(update: SessionUpdate): AgentEvent | null {
	switch (update.sessionUpdate) {
		case 'agent_message_chunk':
		case 'agent_thought_chunk': {
			const content = update.content;
			if (content.type !== 'text' || !content.text) return null;
			return {
				type: 'text',
				kind: update.sessionUpdate === 'agent_message_chunk' ? 'message' : 'thought',
				text: content.text
			};
		}
		case 'tool_call':
		case 'tool_call_update':
			return {
				type: 'tool',
				id: update.toolCallId,
				title: update.title ?? '',
				kind: update.kind ?? '',
				status: update.status ?? ''
			};
		case 'plan':
			return {
				type: 'plan',
				entries: update.entries.map((e) => ({ content: e.content, status: e.status }))
			};
		default:
			return null;
	}
}

function scheduleIdleClose(entry: Entry) {
	if (entry.idleTimer) clearTimeout(entry.idleTimer);
	entry.idleTimer = setTimeout(() => {
		if (entry.busy || !entry.acp) return;
		entry.acp.close();
		entry.acp = null;
	}, IDLE_CLOSE_MS);
	entry.idleTimer.unref?.();
}

/** Aplica el modelo pedido a la sesión ACP viva (o no-op si ya está). */
async function applyAcpModel(entry: Entry, acp: AcpSession, model?: string) {
	const wanted = String(model || '').trim();
	if (!wanted) return acp;
	const result = await acp.setModel(wanted);
	// "default" (Claude) / "default[]" (Cursor) no dicen qué modelo es: se queda el que escriba el agente.
	if (result.currentModel && !result.currentModel.startsWith('default')) entry.model = result.currentModel;
	if (result.warning) emit(entry, { type: 'status', status: entry.status, message: result.warning });
	return acp;
}

/** Proceso del agente vivo para esta entrada: lo lanza, o lo relanza retomando la sesión. */
async function ensureAcp(entry: Entry, model?: string): Promise<AcpSession> {
	if (entry.acp) return applyAcpModel(entry, entry.acp, model);
	if (entry.starting) {
		const acp = await entry.starting;
		return applyAcpModel(entry, acp, model);
	}
	entry.starting = startAcpSession(entry.agent, {
		cwd: entry.repo,
		model,
		resumeSessionId: entry.acpSessionId || undefined,
		decide: (toolCall: ToolCallUpdate) =>
			decidePermission(toolCall, { repo: entry.repo, outputFilename: entry.outputFilename, mode: entry.mode }),
		onUpdate: (update) => {
			// `session/load` repite historia: no emitir hasta tener `entry.acp` (recién asignado al retomar).
			// Sesión nueva (`acpSessionId` vacío): emitir desde el primer update para que la web vea el progreso.
			if (!entry.acp && entry.acpSessionId) return;
			const event = toEvent(update);
			if (event) emit(entry, event);
		},
		onDeniedPermission: (toolCall, decision) => askUserPermission(entry, toolCall, decision),
		onPermission: (toolCall, decision) => {
			if (decision.allow) return;
			entry.rejections.push(`${toolCall.title || toolCall.kind || 'herramienta'} (${decision.reason})`);
		},
		onExit: ({ code, stderr }) => {
			const wasBusy = entry.busy;
			entry.acp = null;
			if (wasBusy) {
				entry.busy = false;
				const auth = authFailureMessage(entry.agentId, entry.agentLabel, stderr);
				if (auth) {
					markNeedsAuth(entry, new Error(auth), entry.mode === 'review' ? 'review' : 'chat');
					return;
				}
				const raw = stderr.trim() || `código ${code ?? '?'}`;
				const authFromCode = authFailureMessage(entry.agentId, entry.agentLabel, raw);
				if (authFromCode) {
					markNeedsAuth(entry, new Error(authFromCode), entry.mode === 'review' ? 'review' : 'chat');
					return;
				}
				const tail = stderr.trim().split(/\r?\n/).slice(-3).join(' · ');
				setStatus(entry, 'error', `${entry.agentLabel} terminó (código ${code ?? '?'}). ${tail}`.trim());
			}
		}
	})
		.then((acp) => {
			const wanted = entry.acpSessionId;
			entry.acp = acp;
			entry.acpSessionId = acp.sessionId;
			if (wanted && !acp.resumed) {
				entry.needsContext = true;
				emit(entry, {
					type: 'status',
					status: entry.status,
					message:
						'No pude retomar la sesión anterior del agente: abro una nueva y le paso el contexto de la review.'
				});
			}
			try {
				writeSessionRef(entry.repo, entry.outputFilename, {
					agentId: entry.agentId,
					sessionId: acp.sessionId,
					...(entry.model ? { model: entry.model } : {})
				});
			} catch {
				/* sin .diff-review escribible: la sesión sigue en meta.agentSession del reporte */
			}
			if (acp.currentModel && !acp.currentModel.startsWith('default')) entry.model = acp.currentModel;
			if (acp.modelWarning) emit(entry, { type: 'status', status: entry.status, message: acp.modelWarning });
			return acp;
		})
		.finally(() => {
			entry.starting = null;
		});
	const acp = await entry.starting;
	return applyAcpModel(entry, acp, model);
}

function mtime(path: string): number {
	try {
		return statSync(path).mtimeMs;
	} catch {
		return 0;
	}
}

/** Cuántas veces el server le pide solo al agente corregir/escribir el JSON antes de cortar con Reintentar. */
const OUTPUT_AUTO_RETRIES = 2;

/**
 * Después de un turno que podía escribir el JSON: validarlo, estamparle la sesión y, si quedó mal, pedirle al
 * agente que lo corrija (hasta `OUTPUT_AUTO_RETRIES` veces).
 */
function checkEntryReport(entry: Entry) {
	const path = companionPaths(entry.repo, entry.outputFilename).json;
	if (!existsSync(path)) return null;
	return {
		path,
		result: checkReportFile(path, {
			repo: entry.repo,
			branch: entry.branch,
			base: entry.base,
			...(entry.diffPaths?.length ? { paths: entry.diffPaths } : {})
		})
	};
}

/** Prompt cuando el JSON existe pero no pasa validación (auto-fix o Reintentar). */
function invalidJsonFixPrompt(entry: Entry, path: string, result: { ok: boolean; errors: string[]; notes: string[] }) {
	return `${formatCheckReport(path, validateCliCommand(entry.outputFilename), { ...result, file: path })}

Critical: fix ONLY the listed schema/validation errors above. Do NOT regenerate or reshuffle findings unnecessarily. Preserve existing finding ids and any \`resolution\` fields when possible. Do NOT only bump meta.generatedAt or rewrite notes. Edit \`${outputRelPath(entry.outputFilename).replace(/\\/g, '/')}\` so every problem above is fixed (add blocks or skipped for each missing path). Do not claim success until coverage is complete.

${TOOL_RULES}

${SERVER_VALIDATES}`;
}

function noWriteFollowUpPrompt(entry: Entry): string {
	const rel = outputRelPath(entry.outputFilename);
	const rejected = entry.rejections.length
		? `These commands were rejected by diff-review's policy and did not run:\n${entry.rejections
				.slice(-5)
				.map((r) => `- ${r}`)
				.join('\n')}\n\n`
		: '';
	const posixRel = rel.replace(/\\/g, '/');
	const existing = checkEntryReport(entry);
	const invalidHint =
		existing && !existing.result.ok
			? `\nThe file on disk is also INVALID — fix these when you Write/Edit (do not only bump generatedAt):\n${(existing.result.errors || [])
					.map((e) => `- ${e}`)
					.join('\n')}\n`
			: '';
	return `${rejected}Your turn ended without writing \`${posixRel}\` in this turn (mtime must change now). The user did not stop you.
${invalidHint}
Do this now:
1. Read \`${posixRel}\` if it exists (required before Write/Edit on an existing file).
2. Edit or Write the full review JSON to that same path (forward slashes only).
Do NOT mkdir, and do NOT use shell redirection. Do not claim success just because an older file is present — overwrite it.

${TOOL_RULES}

${SERVER_VALIDATES}`;
}

async function checkOutput(entry: Entry, since: number, retriesLeft: number): Promise<void> {
	if (entry.cancelled) return;
	const path = companionPaths(entry.repo, entry.outputFilename).json;
	const touched = existsSync(path) && mtime(path) >= since;
	if (!touched) {
		// Redirect bloqueado, “éxito” sobre JSON viejo, etc.
		if (retriesLeft > 0) {
			const again = await followUp(
				entry,
				noWriteFollowUpPrompt(entry),
				entry.rejections.length
					? 'Seguí: hubo comandos rechazados; escribí el JSON con la tool de archivos.'
					: 'Seguí: el JSON no se escribió en este turno.'
			);
			if (entry.cancelled || again == null) return;
			return checkOutput(entry, again, retriesLeft - 1);
		}
		if (entry.mode === 'review' && !entry.cancelled) {
			emit(entry, {
				type: 'review',
				ok: false,
				filename: entry.outputFilename,
				errors: [`${entry.agentLabel} terminó sin escribir ${entry.outputFilename}.`],
				final: true
			});
		}
		return;
	}

	const result = checkReportFile(path, {
		repo: entry.repo,
		branch: entry.branch,
		base: entry.base,
		...(entry.diffPaths?.length ? { paths: entry.diffPaths } : {})
	});
	if (result.ok) {
		stampReviewProvenance(path, {
			agent: entry.agentLabel,
			model: entry.model,
			// Nombre que el agente le da a la opción elegida: lleva la versión que el alias no dice.
			modelLabel: entry.acp?.models.find((o) => o.value === entry.model)?.name,
			// La fecha de la review la ponemos nosotros (la del agente no es confiable); un edit desde el chat no la cambia.
			...(entry.mode === 'review' ? { generatedAt: new Date().toISOString() } : {}),
			// Solo en el turno que genera: si después se piden hallazgos por chat, no hay que descartarlos.
			...(entry.mode === 'review' && entry.scope ? { scope: entry.scope } : {}),
			...(entry.diffFingerprint ? { diffFingerprint: entry.diffFingerprint } : {}),
			agentSession: { agentId: entry.agentId, sessionId: entry.acpSessionId, outputFilename: entry.outputFilename }
		});
		emit(entry, { type: 'review', ok: true, filename: entry.outputFilename, errors: [], final: true });
		return;
	}

	if (entry.cancelled) return;
	const canRetry = retriesLeft > 0;
	emit(entry, { type: 'review', ok: false, filename: entry.outputFilename, errors: result.errors, final: !canRetry });
	if (!canRetry) return;
	const again = await followUp(
		entry,
		invalidJsonFixPrompt(entry, path, result),
		'Corregí los errores de validación del JSON.'
	);
	if (entry.cancelled || again == null) return;
	await checkOutput(entry, again, retriesLeft - 1);
}

/**
 * Turno extra que pide el server (corregir el JSON, seguir después de un rechazo).
 * Devuelve cuándo empezó, o `null` si el usuario canceló (no hay que seguir reintentando).
 */
async function followUp(entry: Entry, prompt: string, shown: string): Promise<number | null> {
	if (entry.cancelled) return null;
	emit(entry, { type: 'user', text: shown, mode: 'fix' });
	const acp = await ensureAcp(entry);
	if (entry.cancelled) return null;
	const started = Date.now();
	entry.rejections = [];
	const { stopReason } = await acp.prompt(prompt);
	emit(entry, { type: 'turn', stopReason });
	if (entry.cancelled || stopReason === 'cancelled') {
		entry.cancelled = true;
		return null;
	}
	return started;
}

async function runTurn(entry: Entry, text: string, mode: PolicyMode, opts: { model?: string; shown: string }) {
	if (entry.busy) throw new Error('El agente todavía está trabajando en el pedido anterior.');
	// Turno nuevo (Reintentar / chat): limpia cancelación previa.
	entry.cancelled = false;
	entry.busy = true;
	entry.mode = mode;
	if (entry.idleTimer) clearTimeout(entry.idleTimer);
	emit(entry, { type: 'user', text: opts.shown, mode: mode === 'review' ? 'review' : mode });
	try {
		if (!entry.acp && needsInteractiveLogin(entry.agentId)) {
			entry.busy = false;
			markNeedsAuth(entry, new Error('not logged in'), mode === 'review' ? 'review' : 'chat');
			return;
		}
		if (!entry.acp) setStatus(entry, 'starting', `Lanzando ${entry.agentLabel}…`);
		const acp = await ensureAcp(entry, opts.model);
		if (entry.cancelled) {
			entry.busy = false;
			setStatus(entry, 'idle', 'Cancelado.');
			return;
		}
		setStatus(entry, 'working', 'El agente está revisando…');
		const since = Date.now();
		entry.rejections = [];
		const { stopReason } = await acp.prompt(text);
		emit(entry, { type: 'turn', stopReason });
		if (entry.cancelled || stopReason === 'cancelled') {
			entry.cancelled = true;
			entry.busy = false;
			setStatus(entry, 'idle', 'Cancelado.');
			return;
		}
		// ask no escribe el JSON. fix puede tocar solo `resolution` de lo que corrigió;
		// el viewer marca Corregido al cerrar el turno, así que no revalidamos el reporte acá.
		if (mode !== 'ask' && mode !== 'fix') await checkOutput(entry, since, OUTPUT_AUTO_RETRIES);
		entry.busy = false;
		if (entry.cancelled) setStatus(entry, 'idle', 'Cancelado.');
		else setStatus(entry, 'idle');
	} catch (err) {
		entry.busy = false;
		if (entry.cancelled) {
			setStatus(entry, 'idle', 'Cancelado.');
			return;
		}
		if (isAuthError(err)) {
			markNeedsAuth(entry, err, mode === 'review' ? 'review' : 'chat');
			return;
		}
		const raw = err instanceof Error ? err.message : String(err);
		const auth = authFailureMessage(entry.agentId, entry.agentLabel, raw);
		setStatus(entry, 'error', auth || raw);
	} finally {
		scheduleIdleClose(entry);
	}
}

function newEntry(agent: DetectedAgent, fields: {
	repo: string;
	branch: string;
	base: string;
	outputFilename: string;
	model: string;
	acpSessionId?: string;
	id?: string;
}): Entry {
	const acpSessionId = fields.acpSessionId ?? '';
	const entry: Entry = {
		id: fields.id || crypto.randomUUID(),
		agentId: agent.def.id,
		agentLabel: agent.def.label,
		model: fields.model,
		repo: fields.repo,
		branch: fields.branch,
		base: fields.base,
		outputFilename: fields.outputFilename,
		acpSessionId,
		status: 'idle',
		busy: false,
		agent,
		acp: null,
		starting: null,
		mode: 'ask',
		events: [],
		seq: 0,
		textSeq: null,
		listeners: new Set(),
		idleTimer: null,
		rejections: [],
		// openChat lo prende si la sesión es nueva o no se pudo retomar; startReview no lo usa.
		needsContext: false,
		seed: null,
		handoffNote: null,
		handoffChatMarkdown: null,
		diffPaths: null,
		diffFingerprint: '',
		pendingPermissions: new Map(),
		sessionAllowDenied: false,
		cancelled: false,
		pendingAuthMethods: null,
		authResume: null
	};
	sessions.set(entry.id, entry);
	return entry;
}

/** Lanza la review con el agente elegido. Devuelve el id de la sesión enseguida; el resto llega por SSE. */
export function startReview(input: {
	repo: string;
	branch: string;
	base: string;
	outputFilename: string;
	agentId: string;
	model?: string;
	/** Id fijado de antemano (la CLI lo elige para abrir la URL antes de que arranque el server). */
	id?: string;
	/** Actualizar el JSON existente en vez de generar una review nueva. */
	update?: boolean;
	/** `explain` = solo explicar los cambios, sin hallazgos. Ausente = review completa. */
	scope?: string;
	/** Diff ya escrito por el caller (mismo resultado que `prepareReviewPromptOpts`). */
	prepared?: ReturnType<typeof prepareReviewPromptOpts>;
}): AgentSessionInfo {
	const agent = findAgent(input.agentId);
	const entry = newEntry(agent, { ...input, model: input.model || '' });
	entry.scope = normalizeScope(input.scope);
	if (input.prepared?.diffFingerprint) entry.diffFingerprint = input.prepared.diffFingerprint;
	if (input.prepared?.files) entry.diffPaths = input.prepared.files.map((f) => f.path);
	emit(entry, { type: 'phase', phase: 'diff', detail: input.update ? 'Preparando la actualización…' : 'Calculando el diff…' });
	setStatus(entry, 'starting', input.update ? 'Preparando la actualización…' : 'Calculando el diff…');
	// Devolver ya la sesión y seguir en el event loop: la UI puede suscribirse y mostrar
	// "calculando el diff" mientras preparamos el contexto.
	void continueReviewAfterDiff(entry, input);
	return info(entry);
}

async function continueReviewAfterDiff(
	entry: Entry,
	input: {
		repo: string;
		branch: string;
		base: string;
		outputFilename: string;
		model?: string;
		update?: boolean;
		prepared?: ReturnType<typeof prepareReviewPromptOpts>;
	}
) {
	// Cedé el event loop para que SSE/HTTP atiendan antes del prep (git puede tardar).
	await new Promise<void>((resolve) => setImmediate(resolve));
	if (!sessions.has(entry.id) || entry.cancelled) return;

	let promptOpts: ReturnType<typeof prepareReviewPromptOpts> =
		input.prepared || {
			outputFilename: input.outputFilename,
			acp: true,
			diffRelPath: null,
			diffFingerprint: '',
			diffHash: '',
			dirty: false,
			empty: false,
			includesWorktree: false,
			files: [],
			ignored: [],
			ignoreGlobs: []
		};
	if (!input.prepared) {
		try {
			promptOpts = prepareReviewPromptOpts({
				repo: input.repo,
				branch: input.branch,
				base: input.base,
				// Una review nueva nombra el archivo con el hash del diff. Una actualización pisa el JSON existente.
				...(input.update ? { outputFilename: input.outputFilename } : {}),
				acp: true
			});
		} catch (err) {
			if (entry.cancelled || !sessions.has(entry.id)) return;
			const msg = `No pude precomputar el diff (${err instanceof Error ? err.message : String(err)}); el agente lo resolverá.`;
			emit(entry, { type: 'phase', phase: 'diff', detail: msg });
			emit(entry, { type: 'status', status: entry.status, message: msg });
		}
	}
	if (entry.cancelled || !sessions.has(entry.id)) return;
	if (promptOpts.outputFilename && !input.update && promptOpts.outputFilename !== entry.outputFilename) {
		entry.outputFilename = promptOpts.outputFilename;
	}
	if (promptOpts.diffFingerprint) entry.diffFingerprint = promptOpts.diffFingerprint;
	entry.diffPaths = (promptOpts.files || []).map((f) => f.path);
	const n = entry.diffPaths.length;
	const detail =
		n > 0
			? `Diff listo · ${n} archivo${n === 1 ? '' : 's'}. Pasando el contexto al agente…`
			: 'Diff listo. Pasando el contexto al agente…';
	emit(entry, { type: 'phase', phase: 'diff', detail });
	setStatus(entry, 'starting', detail);

	if (!sessions.has(entry.id) || entry.cancelled) return;
	if (promptOpts.empty) {
		const msg = 'El diff está vacío (ni commits ni cambios sin commitear). No hay nada que revisar.';
		setStatus(entry, 'error', msg);
		emit(entry, { type: 'status', status: 'error', message: msg });
		return;
	}
	const explain = entry.scope === 'explain';
	emit(entry, {
		type: 'phase',
		phase: 'agent',
		detail: input.update
			? `El agente está actualizando la ${explain ? 'explicación' : 'review'}…`
			: explain
				? 'El agente está explicando los cambios…'
				: 'El agente está revisando el branch…'
	});
	const meta = {
		source: 'local' as const,
		repo: input.repo,
		branch: input.branch,
		base: input.base,
		remoteUrl: getRemoteUrl(input.repo) || undefined
	};
	const scoped = { ...promptOpts, scope: entry.scope };
	const review = input.update ? buildUpdatePrompt(meta, scoped) : buildPrompt(meta, scoped);
	const prompt = `${review}\n\n${TOOL_RULES}\n\n${SERVER_VALIDATES}`;
	void runTurn(entry, prompt, 'review', {
		model: input.model,
		shown: input.update
			? `Actualizar ${explain ? 'explicación' : 'review'} de ${input.branch} contra ${input.base}`
			: `${explain ? 'Explicación' : 'Review'} de ${input.branch} contra ${input.base}`
	});
}

/**
 * Sesión para chatear sobre un reporte: la que sigue viva en este server, o una nueva que retoma la del agente.
 * `sessionId` vacío = sesión brand-new (`session/new`) con `needsContext` desde el inicio.
 * Opcional `seed` (JSON + diff del reporte abierto) para materializarlos en `.diff-review/` antes del primer turno.
 */
export async function openChat(input: {
	agentId: string;
	sessionId?: string;
	outputFilename: string;
	repo: string;
	branch: string;
	base: string;
	model?: string;
	seed?: { payload?: unknown; diff?: string } | null;
	/** Se antepone al `contextPreamble` en el primer mensaje (`needsContext`). */
	handoffNote?: string;
	/** Markdown del chat anterior → `.diff-review/<stem>.chat.md` al materializar. */
	handoffChatMarkdown?: string;
}): Promise<AgentSessionInfo> {
	const sessionId = String(input.sessionId || '').trim();
	const handoffNote = String(input.handoffNote || '').trim() || null;
	const handoffChat =
		input.handoffChatMarkdown != null ? String(input.handoffChatMarkdown) : null;
	if (sessionId) {
		for (const entry of sessions.values()) {
			if (entry.acpSessionId === sessionId && entry.repo === input.repo) {
				if (input.seed) entry.seed = input.seed;
				if (handoffNote) entry.handoffNote = handoffNote;
				if (handoffChat != null) entry.handoffChatMarkdown = handoffChat;
				return info(entry);
			}
		}
	}
	const agent = findAgent(input.agentId);
	const entry = newEntry(agent, {
		...input,
		model: input.model || '',
		acpSessionId: sessionId
	});
	if (input.seed) entry.seed = input.seed;
	if (handoffNote) entry.handoffNote = handoffNote;
	if (handoffChat != null) entry.handoffChatMarkdown = handoffChat;
	if (!sessionId) entry.needsContext = true;
	// Sin sesión no lanzar el proceso: la web abre el login y retoma esta entry.
	if (needsInteractiveLogin(entry.agentId)) {
		markNeedsAuth(entry, new Error('not logged in'), 'chat');
		return info(entry);
	}
	// Lanzar el proceso ya: la UI puede persistir acpSessionId y encolar el primer mensaje.
	try {
		if (!entry.acp) setStatus(entry, 'starting', `Lanzando ${entry.agentLabel}…`);
		await ensureAcp(entry, input.model);
		if (entry.status === 'starting') setStatus(entry, 'idle');
	} catch (err) {
		if (isAuthError(err)) {
			markNeedsAuth(entry, err, 'chat');
		} else {
			const raw = err instanceof Error ? err.message : String(err);
			const auth = authFailureMessage(entry.agentId, entry.agentLabel, raw);
			setStatus(entry, 'error', auth || raw);
		}
	}
	return info(entry);
}

export function sendMessage(
	id: string,
	text: string,
	mode: ChatMode,
	opts?: { model?: string; handoffNote?: string; handoffChatMarkdown?: string }
): AgentSessionInfo {
	const entry = sessions.get(id);
	if (!entry) throw new Error('La sesión del agente ya no existe. Recargá la página.');
	const body = text.trim();
	if (!body) throw new Error('El mensaje está vacío.');
	if (entry.busy) throw new Error('El agente todavía está trabajando en el pedido anterior.');
	const sendHandoff = String(opts?.handoffNote || '').trim();
	if (sendHandoff) entry.handoffNote = sendHandoff;
	if (opts?.handoffChatMarkdown != null) entry.handoffChatMarkdown = String(opts.handoffChatMarkdown);
	let agentText = body;
	if (entry.needsContext) {
		agentText = `${contextPreamble(entry, entry.handoffNote)}\n${body}`;
		entry.needsContext = false;
		entry.handoffNote = null;
		entry.seed = null;
	}
	const prompt =
		mode === 'edit'
			? `${agentText}\n\nApply this by editing ${entry.outputFilename} in place (keep everything else as is; preserve finding ids and any \`resolution\` fields). Reply briefly in Spanish with what you changed.\n\n${SERVER_VALIDATES}`
			: mode === 'fix'
				? `${agentText}\n\nApply ONLY the listed code fixes by editing source files inside this repo. Then edit \`${outputRelPath(entry.outputFilename)}\` in place and set \`resolution\` to \`{ "kind": "corrected", "detail": "<Spanish: what changed>" }\` on each finding you fixed. Findings already marked \`"ignored"\` stay \`"ignored"\`: do not reopen them, do not edit them, and do not fix their code. Touch nothing else in the report.\n\n${FIX_RESOLUTION_RULES}\n\nReply briefly in Spanish with the same per-finding detail you wrote in \`resolution.detail\`.`
				: `${agentText}\n\nAnswer in Spanish. This is a question about the review: do not modify any file.`;
	const model = String(opts?.model || '').trim() || undefined;
	void runTurn(entry, prompt, mode, { shown: body, model });
	return info(entry);
}

/**
 * Reintento manual tras un turno de review que no dejó el JSON válido (p. ej. redirect bloqueado o JSON viejo).
 * Misma sesión ACP; no recalcula el diff.
 * Si el JSON ya existe e inválido, reenvía los errores concretos (cobertura faltante, etc.) — no un “escribí de nuevo” genérico.
 */
export function retryReview(id: string): AgentSessionInfo {
	const entry = sessions.get(String(id || ''));
	if (!entry) throw new Error('La sesión del agente ya no existe. Recargá la página.');
	if (entry.busy) throw new Error('El agente todavía está trabajando en el pedido anterior.');

	// Tras login (needs_auth) o error de auth: volver a lanzar la review desde el diff.
	if (
		entry.status === 'needs_auth' ||
		(entry.status === 'error' && looksLikeAuthFailure(entry.statusMessage || ''))
	) {
		entry.pendingAuthMethods = null;
		entry.authResume = null;
		try {
			entry.acp?.close();
		} catch {
			/* ignore */
		}
		entry.acp = null;
		setStatus(entry, 'starting', 'Reintentando la review…');
		void continueReviewAfterDiff(entry, {
			repo: entry.repo,
			branch: entry.branch,
			base: entry.base,
			outputFilename: entry.outputFilename,
			model: entry.model || undefined
		});
		return info(entry);
	}

	if (entry.status === 'error') {
		throw new Error(entry.statusMessage || 'La sesión está en error; iniciá una nueva review.');
	}
	const rel = outputRelPath(entry.outputFilename);
	const posixRel = rel.replace(/\\/g, '/');
	const existing = checkEntryReport(entry);
	const prompt =
		existing && !existing.result.ok
			? invalidJsonFixPrompt(entry, existing.path, existing.result)
			: `${entry.scope === 'explain' ? 'Continue the explanation of the changes (not a code review: keep "findings" as []).' : 'Continue the code review.'} For \`${posixRel}\`: Read it first if it exists, then Edit/Write the full JSON (forward slashes only). Do not mkdir. Never use shell redirection.

${TOOL_RULES}

${SERVER_VALIDATES}`;
	void runTurn(entry, prompt, 'review', {
		shown:
			existing && !existing.result.ok
				? 'Reintentar: corregir el JSON inválido'
				: 'Reintentar: escribir el JSON de la review'
	});
	return info(entry);
}

/**
 * Respuesta del usuario a permiso(s) pendiente(s).
 * `scope`: once (default) | session (no volver a preguntar en esta sesión) | always (ACP allow_always).
 * `allowAll` / `requestIds` resuelven en lote (misma scope para todos).
 */
export function respondPermission(input: {
	id: string;
	requestId?: string;
	requestIds?: string[];
	allow: boolean;
	allowAll?: boolean;
	scope?: PermissionScope;
}): AgentSessionInfo {
	const entry = sessions.get(String(input.id || ''));
	if (!entry) throw new Error('La sesión del agente ya no existe. Recargá la página.');

	const allow = Boolean(input.allow);
	const scope: PermissionScope =
		input.scope === 'session' || input.scope === 'always' ? input.scope : 'once';
	if (allow && (scope === 'session' || scope === 'always')) {
		entry.sessionAllowDenied = true;
	}

	let ids: string[];
	if (input.allowAll) {
		ids = [...entry.pendingPermissions.keys()];
	} else if (Array.isArray(input.requestIds) && input.requestIds.length) {
		ids = input.requestIds.map((id) => String(id || '')).filter(Boolean);
	} else {
		const one = String(input.requestId || '');
		ids = one ? [one] : [];
	}
	if (!ids.length) throw new Error('No hay pedidos de permiso pendientes.');

	const batch = ids.length > 1 || Boolean(input.allowAll);
	let resolved = 0;
	for (const requestId of ids) {
		const pending = entry.pendingPermissions.get(requestId);
		if (!pending) {
			if (!batch) throw new Error('Ese pedido de permiso ya no está pendiente.');
			continue;
		}
		pending.resolve(allow, { quiet: batch, scope });
		resolved += 1;
	}
	if (!resolved) throw new Error('Ese pedido de permiso ya no está pendiente.');
	if (batch) {
		emit(entry, { type: 'permission_summary', allow, count: resolved });
	}
	return info(entry);
}

/**
 * Activa/desactiva “confiar en esta sesión” (no pedir confirmación cuando la política niega).
 * Al activar, aprueba los pedidos pendientes actuales.
 */
export function setPermissionTrust(id: string, enabled: boolean): AgentSessionInfo {
	const entry = sessions.get(String(id || ''));
	if (!entry) throw new Error('La sesión del agente ya no existe. Recargá la página.');

	entry.sessionAllowDenied = Boolean(enabled);
	if (enabled) {
		const ids = [...entry.pendingPermissions.keys()];
		let resolved = 0;
		for (const requestId of ids) {
			const pending = entry.pendingPermissions.get(requestId);
			if (!pending) continue;
			pending.resolve(true, { quiet: ids.length > 1, scope: 'session' });
			resolved += 1;
		}
		if (resolved > 1) {
			emit(entry, { type: 'permission_summary', allow: true, count: resolved });
		}
		emit(entry, {
			type: 'status',
			status: entry.status,
			message: 'Confianza de sesión: no se pedirá confirmación de permisos.'
		});
	} else {
		emit(entry, {
			type: 'status',
			status: entry.status,
			message: 'Confianza de sesión desactivada: se vuelve a pedir confirmación.'
		});
	}
	return info(entry);
}

export async function cancelTurn(id: string): Promise<void> {
	const entry = sessions.get(id);
	if (!entry) return;
	entry.cancelled = true;
	// Permisos pendientes: rechazarlos para no dejar el turno colgado.
	for (const [requestId, pending] of [...entry.pendingPermissions]) {
		clearTimeout(pending.timer);
		entry.pendingPermissions.delete(requestId);
		pending.resolve(false, { quiet: true });
	}
	if (entry.acp && entry.busy) {
		try {
			await entry.acp.cancel();
		} catch {
			/* el turno en curso verá cancelled / stopReason */
		}
		return;
	}
	// Aún en “preparando el contexto” (sin ACP): cortar el prep y avisar a la UI.
	entry.busy = false;
	setStatus(entry, 'idle', 'Cancelado.');
}

/**
 * Cierra la sesión de chat: ACP, Map y permisos pendientes.
 * La UI lo usa al cambiar de agente (el reporte / triage se mantienen).
 */
export async function closeChat(id: string): Promise<void> {
	const entry = sessions.get(String(id || ''));
	if (!entry) return;
	entry.cancelled = true;
	for (const [requestId, pending] of [...entry.pendingPermissions]) {
		clearTimeout(pending.timer);
		entry.pendingPermissions.delete(requestId);
		try {
			pending.resolve(false, { quiet: true });
		} catch {
			/* ignore */
		}
	}
	if (entry.idleTimer) {
		clearTimeout(entry.idleTimer);
		entry.idleTimer = null;
	}
	try {
		if (entry.acp && entry.busy) {
			try {
				await entry.acp.cancel();
			} catch {
				/* ignore */
			}
		}
		entry.acp?.close();
	} catch {
		/* ignore */
	}
	entry.acp = null;
	entry.listeners.clear();
	sessions.delete(entry.id);
}

export function subscribe(id: string, listener: Listener): (() => void) | null {
	const entry = sessions.get(id);
	if (!entry) return null;
	listener({ type: 'reset' });
	for (const event of entry.events) listener(event);
	entry.listeners.add(listener);
	return () => entry.listeners.delete(listener);
}

/**
 * Review que pidió la CLI al lanzar el server (`DIFF_REVIEW_AGENT_RUN`, JSON). Se arranca una sola vez, al iniciar,
 * así corre aunque no se abra el navegador.
 */
export function startPendingAgentRun() {
	const raw = String(process.env.DIFF_REVIEW_AGENT_RUN || '').trim();
	if (!raw) return;
	delete process.env.DIFF_REVIEW_AGENT_RUN;
	try {
		const run = JSON.parse(raw) as Parameters<typeof startReview>[0];
		startReview(run);
	} catch (err) {
		console.error('[diff-review agent] no pude lanzar la review pedida por la CLI:', err instanceof Error ? err.message : err);
	}
}
