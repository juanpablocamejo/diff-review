/**
 * Abre la UI en una ventana tipo app (`--app=URL` de Chromium: sin pestañas ni barra de direcciones).
 * Busca Chrome, Edge, Brave o Chromium; si no hay ninguno, o falla el lanzamiento, el llamador
 * cae al navegador por defecto.
 */

import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { delimiter, join } from 'node:path';

/** @param {NodeJS.ProcessEnv} env */
function windowsCandidates(env) {
	const roots = [env.LOCALAPPDATA, env.PROGRAMFILES, env['PROGRAMFILES(X86)']].filter(Boolean);
	const rel = [
		['Google', 'Chrome', 'Application', 'chrome.exe'],
		['Microsoft', 'Edge', 'Application', 'msedge.exe'],
		['BraveSoftware', 'Brave-Browser', 'Application', 'brave.exe'],
		['Chromium', 'Application', 'chrome.exe']
	];
	// Por navegador y después por raíz: Chrome (en cualquier raíz) antes que Edge.
	return rel.flatMap((parts) => roots.map((root) => join(/** @type {string} */ (root), ...parts)));
}

const MAC_APPS = [
	'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
	'/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
	'/Applications/Brave Browser.app/Contents/MacOS/Brave Browser',
	'/Applications/Chromium.app/Contents/MacOS/Chromium'
];

const LINUX_BINS = [
	'google-chrome',
	'google-chrome-stable',
	'microsoft-edge',
	'microsoft-edge-stable',
	'brave-browser',
	'chromium',
	'chromium-browser'
];

/** @param {string} name @param {NodeJS.ProcessEnv} env */
function onPath(name, env) {
	for (const dir of String(env.PATH || '').split(delimiter)) {
		if (!dir) continue;
		const full = join(dir, name);
		if (existsSync(full)) return full;
	}
	return null;
}

/**
 * Ejecutable de un navegador Chromium que soporte `--app`, o null.
 * @param {{ platform?: NodeJS.Platform, env?: NodeJS.ProcessEnv, exists?: (p: string) => boolean, home?: string }} [opts]
 */
export function findAppBrowser(opts = {}) {
	const platform = opts.platform || process.platform;
	const env = opts.env || process.env;
	const exists = opts.exists || existsSync;
	if (platform === 'win32') return windowsCandidates(env).find((p) => exists(p)) || null;
	if (platform === 'darwin') {
		const home = opts.home ?? env.HOME ?? '';
		const all = [...MAC_APPS, ...(home ? MAC_APPS.map((p) => join(home, p)) : [])];
		return all.find((p) => exists(p)) || null;
	}
	for (const bin of LINUX_BINS) {
		const found = onPath(bin, env);
		if (found) return found;
	}
	return null;
}

/** Args para abrir `url` como ventana tipo app. */
export function appWindowArgs(url) {
	return [`--app=${url}`, '--window-size=1440,960', '--new-window'];
}

/**
 * Intenta abrir `url` en ventana tipo app. Devuelve true si lanzó el navegador.
 * `onFail` se llama si el proceso no pudo arrancar (p. ej. el ejecutable desapareció).
 * @param {string} url
 * @param {{ onFail?: () => void }} [opts]
 */
export function openAppWindow(url, opts = {}) {
	const exe = findAppBrowser();
	if (!exe) return false;
	try {
		const child = spawn(exe, appWindowArgs(url), { stdio: 'ignore', detached: true });
		child.once('error', () => opts.onFail?.());
		child.unref();
		return true;
	} catch {
		return false;
	}
}
