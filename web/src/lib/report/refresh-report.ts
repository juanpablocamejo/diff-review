import { parseReportMeta, viewerIdFromPayload } from './document';
import { ensureReviewViewerId, hydrateFromGit, loadDetectedOutput } from './git.remote';
import { canLoadFromDisk, replaceReportDocument, reportOutputFilename } from './storage';
import type { SavedReport } from './types';

/**
 * Relee el JSON de esta review (`.diff-review/<file>.json`) y reemplaza el documento en memoria.
 * Conserva la sesión de chat. Si `payload` ya se leyó, no vuelve a pedir el archivo.
 */
export async function refreshReportFromDisk(
	current: SavedReport,
	opts?: { filename?: string; payload?: unknown }
): Promise<SavedReport | null> {
	const filename = String(opts?.filename || reportOutputFilename(current.meta) || '').trim();
	if (!filename || !canLoadFromDisk({ ...current.meta, outputFilename: filename })) return null;

	let payload = opts?.payload;
	let loadedName = filename;
	if (payload === undefined) {
		const loaded = await loadDetectedOutput({ repo: current.meta.repo, filename });
		if (!loaded?.payload) return null;
		payload = loaded.payload;
		loadedName = loaded.filename || filename;
	}

	const openName = reportOutputFilename(current.meta);
	const sameFile = !openName || openName === loadedName;
	let viewerId = viewerIdFromPayload(payload);
	if (!viewerId && sameFile) {
		viewerId = current.meta.viewerId || current.id;
		const stamped = await ensureReviewViewerId({
			repo: current.meta.repo,
			filename: loadedName,
			viewerId
		});
		if (stamped?.viewerId) viewerId = stamped.viewerId;
	} else if (!viewerId) {
		viewerId = current.meta.viewerId || current.id;
	}

	const meta = {
		...parseReportMeta(payload, { ...current.meta, viewerId }),
		viewerId,
		...(sameFile ? { outputFilename: loadedName } : {}),
		agentSession: current.meta.agentSession
	};
	const document = await hydrateFromGit({
		repo: meta.repo,
		branch: meta.branch,
		base: meta.base || 'develop',
		source: meta.source,
		payload,
		outputFilename: loadedName
	});
	return replaceReportDocument(current.id, document, meta);
}
