import type { ReviewDocument } from './types';

/** Mientras `/report/<id>` está abierto: cada cuánto se mira el JSON. */
export const REPORT_JSON_POLL_MS = 400;
/** Tras el último cambio observado, antes de reconstruir la vista. */
export const REPORT_JSON_DEBOUNCE_MS = 600;

/**
 * Un hash nuevo (distinto del ya aplicado y del que ya está en el debounce) pide reiniciar la espera.
 * El mismo hash no rearma el timer: si no, un archivo quieto nunca llegaría a aplicarse.
 */
export function shouldScheduleReportRefresh(
	appliedHash: string,
	scheduledHash: string,
	observedHash: string | null
): boolean {
	if (!observedHash || observedHash === appliedHash) return false;
	if (scheduledHash && observedHash === scheduledHash) return false;
	return true;
}

/** Lo que la página muestra del reporte. Ignora `files` (los diffs no viven en el JSON de disco). */
export function visibleReportSnapshot(doc: ReviewDocument): string {
	return JSON.stringify({
		intent: doc.intent ?? '',
		notes: doc.notes ?? [],
		groups: doc.groups ?? [],
		blocks: doc.blocks ?? [],
		skipped: doc.skipped ?? [],
		findings: (doc.findings ?? []).map((f) => ({
			id: f.id,
			class: f.class,
			severity: f.severity,
			blocking: !!f.blocking,
			kind: f.kind,
			file: f.file,
			line: f.line,
			block: f.block,
			what: f.what,
			fix: f.fix,
			resolution: f.resolution
				? f.resolution.detail
					? { kind: f.resolution.kind, detail: f.resolution.detail }
					: { kind: f.resolution.kind }
				: null
		}))
	});
}
