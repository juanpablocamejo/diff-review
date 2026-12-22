import type {
	AgentSessionRef,
	FindingResolution,
	ReportMeta,
	RepoSource,
	ReviewBlock,
	ReviewDocument,
	ReviewFile,
	ReviewFinding,
	ReviewGroup,
	ReviewSkipped
} from './types';
import { normalizeScope, reviewScopeOf } from '../../../../lib/review-scope.mjs';

function parseLineRange(value: unknown): { side: 'new' | 'old'; start: number; end: number } | null {
	const raw = String(value ?? '').trim();
	const match = /^(-)?L?(\d+)(?:\s*[-–]\s*L?(\d+))?$/i.exec(raw);
	if (!match) return null;
	const start = Number(match[2]);
	const end = match[3] ? Number(match[3]) : start;
	return {
		side: match[1] ? 'old' : 'new',
		start: Math.min(start, end),
		end: Math.max(start, end)
	};
}

function asRecord(value: unknown): Record<string, unknown> {
	return value && typeof value === 'object' ? (value as Record<string, unknown>) : {};
}

function str(value: unknown): string {
	return String(value ?? '').trim();
}

function looksLikeGitUrl(value: string) {
	return /^(https?:\/\/|git@|ssh:\/\/)/i.test(value) || /\.git$/i.test(value);
}

export function hasUsableDiffs(doc: ReviewDocument): boolean {
	return (doc.files ?? []).some((f) => typeof f.diff === 'string' && f.diff.length > 0);
}

/**
 * Lee meta del JSON (objeto `meta` o campos top-level legacy).
 * Prioriza el archivo; completa con `fallback` (formulario) lo que falte.
 */
export function parseReportMeta(raw: unknown, fallback: Partial<ReportMeta> = {}): ReportMeta {
	const rec = asRecord(raw);
	const nested = asRecord(rec.meta);
	const repo = str(nested.repo ?? rec.repo) || str(fallback.repo);
	const branch = str(nested.branch ?? rec.branch) || str(fallback.branch);
	const base =
		str(nested.base ?? nested.baseBranch ?? rec.base ?? rec.baseBranch) ||
		str(fallback.base) ||
		'develop';
	const remoteUrl =
		str(nested.remoteUrl ?? nested.remote ?? rec.remoteUrl ?? rec.remote) || str(fallback.remoteUrl);
	const sourceHint = str(nested.source ?? rec.source);
	const source: RepoSource =
		sourceHint === 'url' || sourceHint === 'local'
			? sourceHint
			: looksLikeGitUrl(repo)
				? 'url'
				: fallback.source === 'url'
					? 'url'
					: 'local';
	const outputFilename =
		str(nested.outputFilename ?? rec.outputFilename) ||
		str(fallback.outputFilename) ||
		str(fallback.agentSession?.outputFilename) ||
		undefined;
	const diffFingerprint =
		str(nested.diffFingerprint ?? rec.diffFingerprint) || str(fallback.diffFingerprint) || undefined;
	// Sin fallback: el alcance es del archivo, no del formulario ni del reporte anterior.
	const scope = str(nested.scope);
	const viewerId = str(nested.viewerId ?? rec.viewerId) || str(fallback.viewerId) || undefined;
	return {
		source,
		repo,
		branch,
		base,
		remoteUrl: remoteUrl || undefined,
		generatedAt: str(nested.generatedAt ?? rec.generatedAt) || undefined,
		agent: str(nested.agent ?? rec.agent) || undefined,
		model: str(nested.model ?? rec.model) || undefined,
		modelLabel: str(nested.modelLabel ?? rec.modelLabel) || undefined,
		agentSession: parseAgentSession(nested.agentSession ?? rec.agentSession) || fallback.agentSession,
		...(outputFilename ? { outputFilename } : {}),
		...(diffFingerprint ? { diffFingerprint } : {}),
		...(viewerId ? { viewerId } : {}),
		...(scope ? { scope: normalizeScope(scope) } : {})
	};
}

/** Reporte generado como solo explicación y que sigue sin hallazgos. */
export function isExplainOnly(report: { meta: ReportMeta; document: ReviewDocument }): boolean {
	return reviewScopeOf({ meta: report.meta, findings: report.document.findings }) === 'explain';
}

/** `meta.viewerId` del JSON, si ya está. No inventa uno. */
export function viewerIdFromPayload(raw: unknown): string {
	const rec = asRecord(raw);
	const nested = asRecord(rec.meta);
	return str(nested.viewerId ?? rec.viewerId);
}

function parseAgentSession(raw: unknown): AgentSessionRef | undefined {
	const rec = asRecord(raw);
	const agentId = str(rec.agentId);
	const sessionId = str(rec.sessionId);
	const outputFilename = str(rec.outputFilename);
	return agentId && sessionId && outputFilename ? { agentId, sessionId, outputFilename } : undefined;
}

/** JSON reimportable: meta + documento (sin depender del formulario). */
export function serializeReviewPayload(document: ReviewDocument, meta: ReportMeta): string {
	return JSON.stringify(
		{
			meta: {
				source: meta.source,
				repo: meta.repo,
				branch: meta.branch,
				base: meta.base || 'develop',
				...(meta.remoteUrl ? { remoteUrl: meta.remoteUrl } : {}),
				...(meta.generatedAt ? { generatedAt: meta.generatedAt } : {}),
				...(meta.agent ? { agent: meta.agent } : {}),
				...(meta.model ? { model: meta.model } : {}),
				...(meta.modelLabel ? { modelLabel: meta.modelLabel } : {}),
				...(meta.diffFingerprint ? { diffFingerprint: meta.diffFingerprint } : {}),
				...(meta.outputFilename ? { outputFilename: meta.outputFilename } : {}),
				...(meta.viewerId ? { viewerId: meta.viewerId } : {}),
				...(meta.scope ? { scope: meta.scope } : {})
			},
			...document
		},
		null,
		2
	);
}

/** Payload de seed para el agente: el JSON de la review sin el array `files` (los diffs van aparte). */
export function reviewSeedPayload(document: ReviewDocument, meta: ReportMeta): unknown {
	const { files: _files, ...rest } = document;
	return JSON.parse(serializeReviewPayload({ ...rest, files: [] }, meta));
}

/** Une los diffs por archivo del documento (lo que muestra la web) en un solo texto. */
export function reviewSeedDiff(document: ReviewDocument): string {
	return (document.files ?? [])
		.map((f) => (typeof f.diff === 'string' ? f.diff.trimEnd() : ''))
		.filter(Boolean)
		.join('\n');
}

function coerceBlock(raw: unknown): ReviewBlock {
	const rec = asRecord(raw);
	const range = parseLineRange(rec.lines);
	const side = rec.side === 'old' || rec.side === 'new' ? rec.side : (range?.side ?? 'new');
	const start = Number(rec.start) || range?.start || 0;
	const end = Number(rec.end) || range?.end || start;
	return {
		id: str(rec.id),
		group: str(rec.group),
		file: str(rec.file),
		lines: str(rec.lines) || (start && end ? `L${start}-${end}` : ''),
		side,
		start,
		end,
		op: rec.op === 'add' || rec.op === 'del' || rec.op === 'rename' ? rec.op : 'mod',
		what: str(rec.what),
		why: str(rec.why),
		source:
			rec.source === 'code' || rec.source === 'commit' || rec.source === 'pr' || rec.source === 'issue'
				? rec.source
				: 'inferred'
	};
}

function coerceResolution(raw: unknown): FindingResolution | undefined {
	const rec = asRecord(raw);
	const kind = str(rec.kind);
	if (kind !== 'ignored' && kind !== 'fix' && kind !== 'corrected') return undefined;
	const detail = str(rec.detail);
	return detail ? { kind, detail } : { kind };
}

function coerceFile(raw: unknown): ReviewFile | null {
	const rec = asRecord(raw);
	const path = str(rec.path);
	if (!path) return null;
	const changeType =
		rec.changeType === 'added' || rec.changeType === 'deleted' || rec.changeType === 'renamed'
			? rec.changeType
			: 'modified';
	return {
		path,
		oldPath: rec.oldPath ? str(rec.oldPath) : undefined,
		changeType,
		diff: typeof rec.diff === 'string' ? rec.diff : '',
		group: str(rec.group)
	};
}

/** Rellena defaults para que el viewer no se rompa si el JSON vino incompleto. */
export function coerceDocument(raw: unknown): ReviewDocument {
	const d = asRecord(raw);
	const groups = Array.isArray(d.groups)
		? (d.groups as unknown[]).map((g) => {
				const rec = asRecord(g);
				return {
					id: str(rec.id),
					kind: rec.kind,
					title: str(rec.title),
					intent: str(rec.intent)
				} as ReviewGroup;
			})
		: [];
	const findings = Array.isArray(d.findings)
		? (d.findings as unknown[]).map((f) => {
				const rec = asRecord(f);
				const resolution = coerceResolution(rec.resolution);
				return {
					id: str(rec.id),
					class: rec.class === 'quality' ? 'quality' : 'risk',
					severity:
						rec.severity === 'high' || rec.severity === 'low' || rec.severity === 'nit' ? rec.severity : 'med',
					blocking: rec.blocking === true,
					kind: rec.kind,
					file: str(rec.file),
					line: Number.isFinite(Number(rec.line)) ? Number(rec.line) : null,
					block: str(rec.block),
					what: str(rec.what),
					fix: str(rec.fix),
					...(resolution ? { resolution } : {})
				} as ReviewFinding;
			})
		: [];
	return {
		intent: str(d.intent),
		groups,
		blocks: Array.isArray(d.blocks) ? (d.blocks as unknown[]).map(coerceBlock) : [],
		findings,
		skipped: Array.isArray(d.skipped) ? (d.skipped as ReviewSkipped[]) : [],
		files: Array.isArray(d.files)
			? (d.files as unknown[]).map(coerceFile).filter((f): f is ReviewFile => f !== null)
			: [],
		notes: Array.isArray(d.notes) ? d.notes.filter((n): n is string => typeof n === 'string') : []
	};
}
