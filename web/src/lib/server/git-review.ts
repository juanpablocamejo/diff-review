import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { loadBranchDiff } from '$review/lib/extract.mjs';
import {
	assertGitRepo,
	branchBehind,
	branchTips,
	fastForwardBranch,
	fingerprint,
	getRemoteUrl,
	listBranches,
	showFileLines,
	tryResolveGitRoot
} from '$review/lib/git.mjs';
import { decodePayload } from '$review/lib/json-payload.mjs';
import { isOutputFilename, makeOutputFilename } from '$review/lib/output-name.mjs';
import { prepareReviewPromptOpts } from '$review/lib/review-prep.mjs';
import { describeReview } from '$review/lib/review-scope.mjs';
import { stampReviewProvenance } from '$review/lib/review-meta.mjs';
import {
	adoptReviewFile,
	deleteReviewJson,
	ensureFileViewerId,
	findReviewInRepo,
	listReviewCatalog,
	type ReviewCatalogEntry
} from '$review/lib/review-catalog.mjs';
import { companionPaths, ensureReviewDir, locateReviewFile, reviewDir } from '$review/lib/review-dir.mjs';
import {
	ensureRemoteWorktree,
	listRemoteBranches,
	looksLikeGitUrl,
	normalizeGitUrl
} from '$review/lib/remote-repo.mjs';
import { buildReview } from '$review/lib/review.mjs';
import type { ReviewDocument, ReviewFile, ReviewScope, RepoSource } from '$lib/report/types';
import { pickJsonFile, type PickedFile } from './pick-file';
import { pickFolder } from './pick-folder';

export type RepoInfo = {
	repo: string;
	source: RepoSource;
	branches: string[];
	current: string;
	defaultBase: string;
	/** Presente en repos locales con remote configurado. */
	remoteUrl?: string;
};

export function describeGitError(err: unknown): string {
	if (err && typeof err === 'object') {
		const rec = err as { stderr?: string; message?: string };
		const stderr = String(rec.stderr || '')
			.trim()
			.split('\n')
			.find(Boolean);
		if (stderr) return stderr;
		if (rec.message) return rec.message;
	}
	return err instanceof Error ? err.message : String(err);
}

/** Fallos de validación / repo inválido: se muestran en la UI, no como stack en la terminal. */
export function isExpectedGitUserError(err: unknown): boolean {
	const message = describeGitError(err);
	return (
		/Indicá la ruta absoluta/i.test(message) ||
		/no es una ruta/i.test(message) ||
		/No existe la carpeta/i.test(message) ||
		/No es un repositorio git/i.test(message) ||
		/no tiene commits/i.test(message) ||
		/falta HEAD/i.test(message) ||
		/not a git repository/i.test(message) ||
		/ambiguous argument ['"]?HEAD['"]?/i.test(message) ||
		/unknown revision or path not in the working tree/i.test(message)
	);
}

export function resolveSource(source: RepoSource | undefined, repo: string): RepoSource {
	if (source === 'local' || source === 'url') return source;
	return looksLikeGitUrl(repo) ? 'url' : 'local';
}

export function loadRepoInfo(source: RepoSource | undefined, repo: string): RepoInfo {
	const resolvedSource = resolveSource(source, repo);
	if (resolvedSource === 'url') {
		const url = normalizeGitUrl(repo);
		const listed = listRemoteBranches(url);
		return { repo: url, source: 'url', remoteUrl: url, ...listed };
	}
	const resolved = assertGitRepo(repo);
	const listed = listBranches(resolved);
	const remoteUrl = getRemoteUrl(resolved) || undefined;
	return { repo: resolved, source: 'local', remoteUrl, ...listed };
}

/**
 * Repo + branch del directorio desde el que se lanzó `diff-review` (env DIFF_REVIEW_LAUNCH_CWD).
 * En `npm run dev` cae a process.cwd(). Null si no hay git.
 */
export function loadLaunchRepoInfo(): RepoInfo | null {
	const cwd = String(process.env.DIFF_REVIEW_LAUNCH_CWD || process.cwd() || '').trim();
	if (!cwd) return null;
	const root = tryResolveGitRoot(cwd);
	if (!root) return null;
	try {
		return loadRepoInfo('local', root);
	} catch {
		return null;
	}
}

export type PendingImport = { filename: string; payload: unknown };

/**
 * JSON dejado por el CLI (env DIFF_REVIEW_IMPORT_FILE). Se consume una sola vez.
 */
export function takePendingImport(): PendingImport | null {
	const raw = String(process.env.DIFF_REVIEW_IMPORT_FILE || '').trim();
	if (!raw) return null;
	delete process.env.DIFF_REVIEW_IMPORT_FILE;
	const filePath = resolve(raw);
	const name = basename(filePath);
	if (!isOutputFilename(name)) return null;
	if (!existsSync(filePath)) return null;
	try {
		const text = readFileSync(filePath, 'utf8');
		const payload = decodePayload(text);
		return { filename: name, payload };
	} catch {
		return null;
	}
}

export type DetectedOutput = {
	filename: string;
	path: string;
	mtimeMs: number;
	agent?: string;
	model?: string;
	generatedAt?: string;
	agentId?: string;
	/** Lo que se pierde si se pisa el archivo. Ausente si no se pudo leer. */
	scope?: ReviewScope;
	findingCount?: number;
	triagedCount?: number;
};

type PeekedReviewMeta = Omit<DetectedOutput, 'filename' | 'path' | 'mtimeMs'>;

function peekStr(value: unknown): string {
	return typeof value === 'string' ? value.trim() : '';
}

/** Lee meta liviana del JSON sin tirar; para enriquecer el botón de output detectado. */
export function peekReviewMeta(filePath: string): PeekedReviewMeta {
	try {
		const text = readFileSync(filePath, 'utf8');
		const payload = decodePayload(text);
		const rec =
			payload && typeof payload === 'object' && !Array.isArray(payload)
				? (payload as Record<string, unknown>)
				: {};
		const nested =
			rec.meta && typeof rec.meta === 'object' && !Array.isArray(rec.meta)
				? (rec.meta as Record<string, unknown>)
				: {};
		const sessionRaw = nested.agentSession ?? rec.agentSession;
		const session =
			sessionRaw && typeof sessionRaw === 'object' && !Array.isArray(sessionRaw)
				? (sessionRaw as Record<string, unknown>)
				: {};
		const agent = peekStr(nested.agent ?? rec.agent) || undefined;
		const model = peekStr(nested.model ?? rec.model) || undefined;
		const generatedAt = peekStr(nested.generatedAt ?? rec.generatedAt) || undefined;
		const agentId = peekStr(session.agentId) || undefined;
		return {
			...(agent ? { agent } : {}),
			...(model ? { model } : {}),
			...(generatedAt ? { generatedAt } : {}),
			...(agentId ? { agentId } : {}),
			...describeReview(payload)
		};
	} catch {
		return {};
	}
}

/**
 * Busca un JSON de review en `.diff-review/` o (formato viejo) en la raíz del repo local.
 * Prefiere `preferredName` si existe; si no, el más reciente que matchee el patrón.
 */
export function detectReviewOutput(repo: string, preferredName?: string): DetectedOutput | null {
	const root = resolveReviewRoot(repo);
	if (!root) return null;

	const preferred = String(preferredName || '').trim();
	if (preferred && isOutputFilename(preferred)) {
		const preferredPath = locateReviewFile(root, preferred);
		if (preferredPath) {
			try {
				const st = statSync(preferredPath);
				return {
					filename: preferred,
					path: preferredPath,
					mtimeMs: st.mtimeMs,
					...peekReviewMeta(preferredPath)
				};
			} catch {
				/* seguir al listado */
			}
		}
	}

	let best: DetectedOutput | null = null;
	for (const dir of [reviewDir(root), root]) {
		let names: string[];
		try {
			names = readdirSync(dir);
		} catch {
			continue;
		}
		for (const name of names) {
			if (!isOutputFilename(name)) continue;
			const full = join(dir, name);
			try {
				const st = statSync(full);
				if (!st.isFile()) continue;
				if (!best || st.mtimeMs > best.mtimeMs) {
					best = {
						filename: name,
						path: full,
						mtimeMs: st.mtimeMs,
						...peekReviewMeta(full)
					};
				}
			} catch {
				/* ignore */
			}
		}
	}
	return best;
}

/** El JSON con ese nombre exacto, si ya existe (lo que pisaría una review nueva). */
export function existingReviewFile(repo: string, filename: string): DetectedOutput | null {
	const hit = detectReviewOutput(repo, filename);
	return hit?.filename === filename ? hit : null;
}

/** Raíz de carpeta para leer `.diff-review/` sin exigir `.git` (reload del viewer). */
function resolveReviewRoot(repo: string): string | null {
	const raw = String(repo || '').trim();
	if (!raw || looksLikeGitUrl(raw)) return null;
	try {
		return assertGitRepo(raw);
	} catch {
		const resolved = resolve(raw);
		if (!existsSync(resolved)) return null;
		return tryResolveGitRoot(resolved) || resolved;
	}
}

/** Lee y parsea un JSON de review de `.diff-review/` o la raíz del repo (solo nombres válidos). */
export function readReviewOutput(repo: string, filename: string): PendingImport | null {
	const name = basename(String(filename || '').trim());
	if (!name || !isOutputFilename(name)) return null;
	const root = resolveReviewRoot(repo);
	if (!root) return null;
	const filePath = locateReviewFile(root, name);
	if (!filePath) return null;
	try {
		const text = readFileSync(filePath, 'utf8');
		return { filename: name, payload: decodePayload(text) };
	} catch {
		return null;
	}
}

/**
 * SHA-256 del JSON de esta review (`.diff-review/<file>.json`, o la raíz si es formato viejo).
 * No lee el diff, la sesión ni otros archivos. Null si el JSON no está.
 */
export function readReviewOutputHash(repo: string, filename: string): string | null {
	const name = basename(String(filename || '').trim());
	if (!name || !isOutputFilename(name)) return null;
	const root = resolveReviewRoot(repo);
	if (!root) return null;
	const filePath = locateReviewFile(root, name);
	if (!filePath) return null;
	try {
		return createHash('sha256').update(readFileSync(filePath)).digest('hex');
	} catch {
		return null;
	}
}

/** Escribe (o pisa) el JSON de review en `.diff-review/` para poder abrirlo luego solo con el puntero. */
export function writeReviewOutput(repo: string, filename: string, payload: unknown): PendingImport {
	const raw = String(repo || '').trim();
	const name = basename(String(filename || '').trim());
	if (!raw || !name || !isOutputFilename(name) || looksLikeGitUrl(raw)) {
		throw new Error('Repo local y nombre de salida válidos requeridos para guardar el JSON.');
	}
	const root = assertGitRepo(raw);
	ensureReviewDir(root);
	const path = companionPaths(root, name).json;
	writeFileSync(path, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
	return { filename: name, payload };
}

export type { ReviewCatalogEntry };

export type ReviewCatalogHint = { filename: string; viewerId: string };

export type AdoptReviewItem = { filename: string; viewerId: string; payload?: unknown };

export type AdoptReviewResult = {
	filename: string;
	viewerId: string;
	status: 'stamped' | 'kept' | 'written' | 'missing';
};

/** Catálogo: cada JSON de `.diff-review/` (y los nombres viejos en la raíz) es una tarjeta. */
export function listLocalReviewCatalog(repo: string, hints?: ReviewCatalogHint[]): ReviewCatalogEntry[] {
	const root = resolveReviewRoot(repo);
	if (!root) return [];
	return listReviewCatalog(root, hints || []);
}

export type FoundReviewFile = {
	repo: string;
	filename: string;
	payload: unknown;
	viewerId: string;
	location: 'dir' | 'root';
};

/** Busca un JSON cuyo `meta.viewerId` es el id, o cuyo nombre coincide. */
export function findLocalReview(
	repos: string[],
	query: { viewerId?: string; filename?: string }
): FoundReviewFile | null {
	const seen = new Set<string>();
	for (const repo of repos) {
		const root = resolveReviewRoot(String(repo || ''));
		if (!root || seen.has(root)) continue;
		seen.add(root);
		const found = findReviewInRepo(root, query);
		if (!found) continue;
		return { ...found, repo: root };
	}
	return null;
}

/** Borra solo el JSON allowlisted (y copias con el mismo viewerId). */
export function removeLocalReviewJson(repo: string, filename: string, viewerId?: string): boolean {
	const name = basename(String(filename || '').trim());
	if (!name || !isOutputFilename(name)) {
		throw new Error('Nombre de archivo inválido.');
	}
	const root = resolveReviewRoot(repo);
	if (!root) throw new Error('No existe la carpeta del repo.');
	return deleteReviewJson(root, name, viewerId);
}

/** Migración del índice viejo: estampar el UUID o reescribir el JSON si solo estaba en localStorage. */
export function adoptLocalReviews(repo: string, items: AdoptReviewItem[]): AdoptReviewResult[] {
	const list = Array.isArray(items) ? items : [];
	const root = resolveReviewRoot(repo);
	if (!root) {
		return list.map((item) => ({
			filename: basename(String(item?.filename || '').trim()),
			viewerId: String(item?.viewerId || '').trim(),
			status: 'missing' as const
		}));
	}
	return list.map((item) => adoptReviewFile(root, item));
}

/** Escribe `meta.viewerId` si el JSON existe y todavía no tiene. */
export function ensureLocalReviewViewerId(
	repo: string,
	filename: string,
	viewerId?: string
): { filename: string; viewerId: string } | null {
	const root = resolveReviewRoot(repo);
	if (!root) return null;
	return ensureFileViewerId(root, filename, viewerId);
}

export async function pickLocalFolder(): Promise<string | null> {
	return pickFolder();
}

export type OutputNameInfo = {
	filename: string;
	fingerprint: string | null;
	branchSha?: string;
	baseSha?: string;
};

export type BranchFreshness = {
	branch: string;
	upstream: string | null;
	behind: number;
	local: boolean;
};

/** Commits detrás del upstream (tracking, o `origin/<branch>` si no hay tracking). No hace fetch. */
export function readBranchFreshness(repo: string, branches: string[]): BranchFreshness[] {
	const root = assertGitRepo(repo);
	const unique = [...new Set(branches.map((b) => String(b || '').trim()).filter(Boolean))];
	return unique.map((branch) => branchBehind(root, branch));
}

/**
 * Fetch + fast-forward de un solo branch. No descarta cambios.
 * Devuelve el estado nuevo y la lista de branches para refrescar la UI.
 */
export function updateLocalBranch(repo: string, branch: string) {
	const root = assertGitRepo(repo);
	const updated = fastForwardBranch(root, branch);
	const listed = listBranches(root);
	return {
		...updated,
		repo: root,
		branches: listed.branches,
		current: listed.current,
		defaultBase: listed.defaultBase,
		remoteUrl: getRemoteUrl(root) || undefined
	};
}

/** Prepara el diff (commits + worktree) y, si `stamp`, guarda la huella en el JSON existente. */
export function prepareLocalReview(input: {
	repo: string;
	branch: string;
	base?: string;
	outputFilename?: string;
	stamp?: boolean;
	acp?: boolean;
}) {
	const raw = String(input.repo || '').trim();
	if (!raw || looksLikeGitUrl(raw)) {
		throw new Error(
			'No hay un worktree local donde escribir el diff. No se puede copiar un prompt que apunte a un archivo que no existe.'
		);
	}
	const root = assertGitRepo(raw);
	const prepared = prepareReviewPromptOpts({
		repo: root,
		branch: String(input.branch || '').trim(),
		base: String(input.base || 'develop').trim() || 'develop',
		...(String(input.outputFilename || '').trim()
			? { outputFilename: String(input.outputFilename).trim() }
			: {}),
		acp: Boolean(input.acp)
	});
	if (input.stamp && prepared.diffFingerprint) {
		const path = locateReviewFile(root, prepared.outputFilename);
		if (path) stampReviewProvenance(path, { diffFingerprint: prepared.diffFingerprint });
	}
	return { ...prepared, existing: existingReviewFile(root, prepared.outputFilename) };
}

/** Nombre de salida con tips cortos del branch y la base (repo local). */
export function resolveOutputName(repo: string, branch: string, base: string): OutputNameInfo {
	const raw = String(repo || '').trim();
	const b = String(branch || '').trim();
	const baseRef = String(base || '').trim() || 'develop';
	if (!raw || looksLikeGitUrl(raw) || !b) {
		return {
			filename: makeOutputFilename({}),
			fingerprint: null
		};
	}
	try {
		const root = assertGitRepo(raw);
		const tips = branchTips(root, b, baseRef);
		const fp = fingerprint(tips.branchSha, tips.baseSha);
		// El prompt manda el JSON a .diff-review/: que la carpeta ya exista y se ignore sola, aunque lo cree otro agente.
		try {
			ensureReviewDir(root);
		} catch {
			/* repo de solo lectura: el agente la crea */
		}
		return {
			filename: makeOutputFilename({
				branchSha: tips.branchSha,
				baseSha: tips.baseSha
			}),
			fingerprint: fp,
			branchSha: tips.branchSha,
			baseSha: tips.baseSha
		};
	} catch {
		return {
			filename: makeOutputFilename({}),
			fingerprint: null
		};
	}
}

/** Diálogo nativo de JSON; abre en `.diff-review/` (o la raíz) si el repo es local. */
export async function pickReviewJsonFile(defaultDir?: string): Promise<PickedFile | null> {
	const dir = String(defaultDir || '').trim();
	let start = dir;
	if (dir && !looksLikeGitUrl(dir)) {
		try {
			const root = assertGitRepo(dir);
			start = existsSync(reviewDir(root)) ? reviewDir(root) : root;
		} catch {
			start = dir;
		}
	} else {
		start = '';
	}
	return pickJsonFile(start || undefined);
}

function resolveWorktree(source: RepoSource, repo: string, branch: string, base: string): string {
	if (source === 'url') return ensureRemoteWorktree(repo, branch, base);
	return assertGitRepo(repo);
}

function toReviewFile(file: {
	path: string;
	oldPath?: string;
	changeType: string;
	diff: string;
	group?: string;
}): ReviewFile {
	const changeType = file.changeType;
	const typed =
		changeType === 'added' || changeType === 'deleted' || changeType === 'renamed' || changeType === 'modified'
			? changeType
			: 'modified';
	return {
		path: file.path,
		oldPath: file.oldPath || undefined,
		changeType: typed,
		diff: String(file.diff ?? '').replaceAll('\0', ''),
		group: file.group ?? ''
	};
}

/**
 * Contenido del archivo en la punta del branch, para rellenar en el viewer las líneas
 * que el diff no trae. Devuelve null (en vez de reventar) cuando el repo no está a mano
 * o el archivo es binario: ahí el viewer apaga los botones de expandir.
 */
export function loadFileLines(input: {
	repo: string;
	branch: string;
	base?: string;
	source?: RepoSource;
	path: string;
}): string[] | null {
	try {
		const source = resolveSource(input.source, input.repo);
		const repo = resolveWorktree(source, input.repo, input.branch, input.base || 'develop');
		return showFileLines(repo, input.branch, input.path);
	} catch (err) {
		console.error('[diff-review git] no se pudo leer', input.path, describeGitError(err));
		return null;
	}
}

export function hydrateReviewPayload(input: {
	repo: string;
	branch: string;
	base: string;
	source?: RepoSource;
	payload: unknown;
	/** Nombre del JSON (`diff-rev_…json`): si hay companion `.diff`, se reutiliza en vez de `git diff`. */
	outputFilename?: string;
}): ReviewDocument {
	const source = resolveSource(input.source, input.repo);
	const repo = resolveWorktree(source, input.repo, input.branch, input.base || 'develop');
	const base = input.base || 'develop';
	let filename = String(input.outputFilename || '').trim();
	if (!filename || !isOutputFilename(filename)) {
		try {
			const tips = branchTips(repo, input.branch, base);
			filename = makeOutputFilename({ branchSha: tips.branchSha, baseSha: tips.baseSha });
		} catch {
			filename = '';
		}
	}
	const skeleton = loadBranchDiff({
		repo,
		branch: input.branch,
		base,
		...(filename ? { filename } : {})
	});
	const extraNotes = Array.isArray((input.payload as { notes?: unknown })?.notes)
		? ((input.payload as { notes: unknown[] }).notes.filter((n) => typeof n === 'string') as string[])
		: [];
	const built = buildReview({ skeleton, payload: input.payload, notes: extraNotes });
	const doc: ReviewDocument = {
		intent: built.intent,
		groups: built.groups as ReviewDocument['groups'],
		blocks: built.blocks as ReviewDocument['blocks'],
		findings: built.findings as ReviewDocument['findings'],
		skipped: built.skipped as ReviewDocument['skipped'],
		files: (built.files || []).map(toReviewFile),
		notes: built.notes || []
	};
	// devalue (remote functions) falla con bytes nulos / valores raros; JSON es el contrato del viewer.
	return JSON.parse(JSON.stringify(doc)) as ReviewDocument;
}
