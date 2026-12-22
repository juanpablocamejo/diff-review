import type { TriageState } from './storage';
import type { FindingResolution, ReviewFinding } from './types';

/** Abierto: sin resolution, o marcado A corregir. Corregido e ignorado no cuentan. */
export function findingIsOpen(f: { resolution?: { kind?: string } | undefined }): boolean {
	const kind = f.resolution?.kind;
	return kind !== 'corrected' && kind !== 'ignored';
}

/** Deriva el mapa de triage desde `findings[].resolution` del documento. */
export function triageFromFindings(findings: ReviewFinding[]): TriageState {
	const decided: Record<string, boolean> = {};
	const fixSelected: Record<string, boolean> = {};
	const corrected: Record<string, boolean> = {};
	const fixedDetail: Record<string, string> = {};

	for (const f of findings) {
		const kind = f.resolution?.kind;
		if (!kind) continue;
		const id = f.id;
		if (!id) continue;
		decided[id] = true;
		if (kind === 'corrected') {
			corrected[id] = true;
			fixSelected[id] = false;
			const detail = String(f.resolution?.detail || '').trim();
			if (detail) fixedDetail[id] = detail;
		} else if (kind === 'fix') {
			fixSelected[id] = true;
			corrected[id] = false;
		} else {
			fixSelected[id] = false;
			corrected[id] = false;
		}
	}

	return { decided, fixSelected, corrected, fixedDetail };
}

/**
 * JSON gana donde hay `resolution`; localStorage completa el resto (compat / migración).
 */
export function mergeTriage(doc: TriageState, ls: TriageState): TriageState {
	const decided = { ...ls.decided, ...doc.decided };
	const fixSelected = { ...ls.fixSelected };
	const corrected = { ...ls.corrected };
	const fixedDetail = { ...ls.fixedDetail };

	for (const id of Object.keys(doc.decided)) {
		if (doc.corrected[id]) {
			corrected[id] = true;
			fixSelected[id] = false;
			fixedDetail[id] = doc.fixedDetail[id] || '';
		} else {
			corrected[id] = false;
			fixedDetail[id] = '';
			fixSelected[id] = !!doc.fixSelected[id];
		}
	}

	return { decided, fixSelected, corrected, fixedDetail };
}

/** ¿Hay decisiones en LS que aún no están en el JSON? */
export function triageNeedsDocumentWrite(doc: TriageState, merged: TriageState): boolean {
	for (const id of Object.keys(merged.decided)) {
		if (!merged.decided[id]) continue;
		if (merged.corrected[id]) {
			if (!doc.corrected[id]) return true;
			if ((merged.fixedDetail[id] || '').trim() !== (doc.fixedDetail[id] || '').trim()) return true;
			continue;
		}
		if (!doc.decided[id] || doc.corrected[id]) return true;
		if (!!merged.fixSelected[id] !== !!doc.fixSelected[id]) return true;
	}
	return false;
}

/**
 * Ignorar ya es resolución, no un triage pendiente.
 * `{ kind: "ignored" }` sin campos extra; si ya era ignored, se conserva `detail`.
 */
function ignoredResolution(existing?: FindingResolution): FindingResolution {
	if (existing?.kind === 'ignored') {
		const detail = String(existing.detail || '').trim();
		return detail ? { kind: 'ignored', detail } : { kind: 'ignored' };
	}
	return { kind: 'ignored' };
}

export function resolutionForFinding(
	id: string,
	triage: TriageState,
	existing?: FindingResolution
): FindingResolution | undefined {
	if (triage.corrected[id]) {
		const detail = (triage.fixedDetail[id] || '').trim();
		return detail ? { kind: 'corrected', detail } : { kind: 'corrected' };
	}
	if (!triage.decided[id]) return undefined;
	if (triage.fixSelected[id]) return { kind: 'fix' };
	return ignoredResolution(existing);
}

function boolRecordSame(a: Record<string, boolean>, b: Record<string, boolean>): boolean {
	const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
	for (const key of keys) {
		if (!!a[key] !== !!b[key]) return false;
	}
	return true;
}

export function sameTriage(a: TriageState, b: TriageState): boolean {
	if (!boolRecordSame(a.decided, b.decided)) return false;
	if (!boolRecordSame(a.fixSelected, b.fixSelected)) return false;
	if (!boolRecordSame(a.corrected, b.corrected)) return false;
	const keys = new Set([...Object.keys(a.fixedDetail), ...Object.keys(b.fixedDetail)]);
	for (const key of keys) {
		if ((a.fixedDetail[key] || '') !== (b.fixedDetail[key] || '')) return false;
	}
	return true;
}

/** Escribe (o quita) `resolution` en cada finding según el triage actual. Ignorar ya quedó `{ kind: "ignored" }`. */
export function applyTriageToFindings(findings: ReviewFinding[], triage: TriageState): ReviewFinding[] {
	return findings.map((f) => {
		const resolution = resolutionForFinding(f.id, triage, f.resolution);
		if (!resolution) {
			if (!f.resolution) return f;
			const { resolution: _drop, ...rest } = f;
			return rest;
		}
		if (
			f.resolution?.kind === resolution.kind &&
			(f.resolution.detail || '') === (resolution.detail || '')
		) {
			return f;
		}
		return { ...f, resolution };
	});
}

/**
 * Tras guardar un documento, alinea el triage con
 * `findings[].resolution` y descarta ids que ya no existen.
 * El JSON gana donde hay resolution; LS completa el resto — evita que un LS
 * incompleto borre marcas "corregir" al podar solo desde localStorage.
 */
export function triageForSavedDocument(findings: ReviewFinding[], ls: TriageState): TriageState {
	const ids = new Set(findings.map((f) => f.id).filter(Boolean));
	const merged = mergeTriage(triageFromFindings(findings), ls);
	const keepBool = (record: Record<string, boolean>) =>
		Object.fromEntries(Object.entries(record).filter(([fid]) => ids.has(fid)));
	const keepStr = (record: Record<string, string>) =>
		Object.fromEntries(Object.entries(record).filter(([fid]) => ids.has(fid)));
	return {
		decided: keepBool(merged.decided),
		fixSelected: keepBool(merged.fixSelected),
		corrected: keepBool(merged.corrected),
		fixedDetail: keepStr(merged.fixedDetail)
	};
}
