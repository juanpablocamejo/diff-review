import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import { appWindowArgs, findAppBrowser } from './app-window.mjs';

const winEnv = {
	LOCALAPPDATA: 'C:\\Users\\u\\AppData\\Local',
	PROGRAMFILES: 'C:\\Program Files',
	'PROGRAMFILES(X86)': 'C:\\Program Files (x86)'
};

test('findAppBrowser (win32): prefiere Chrome sobre Edge aunque esté en otra raíz', () => {
	const chrome = join(winEnv.LOCALAPPDATA, 'Google', 'Chrome', 'Application', 'chrome.exe');
	const edge = join(winEnv['PROGRAMFILES(X86)'], 'Microsoft', 'Edge', 'Application', 'msedge.exe');
	const found = findAppBrowser({ platform: 'win32', env: winEnv, exists: (p) => p === chrome || p === edge });
	assert.equal(found, chrome);
});

test('findAppBrowser (win32): cae a Edge si no hay Chrome', () => {
	const edge = join(winEnv['PROGRAMFILES(X86)'], 'Microsoft', 'Edge', 'Application', 'msedge.exe');
	assert.equal(findAppBrowser({ platform: 'win32', env: winEnv, exists: (p) => p === edge }), edge);
});

test('findAppBrowser: null si no hay ningún Chromium', () => {
	assert.equal(findAppBrowser({ platform: 'win32', env: winEnv, exists: () => false }), null);
	assert.equal(findAppBrowser({ platform: 'darwin', env: {}, home: '', exists: () => false }), null);
	assert.equal(findAppBrowser({ platform: 'linux', env: { PATH: '' } }), null);
});

test('findAppBrowser (darwin): encuentra Edge en /Applications', () => {
	const edge = '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge';
	assert.equal(findAppBrowser({ platform: 'darwin', env: {}, home: '', exists: (p) => p === edge }), edge);
});

test('appWindowArgs: abre la URL como app', () => {
	assert.ok(appWindowArgs('http://127.0.0.1:5191/').includes('--app=http://127.0.0.1:5191/'));
});
