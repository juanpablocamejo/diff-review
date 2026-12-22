import assert from 'node:assert/strict';
import { test } from 'node:test';
import { coerceDocument } from './document.ts';
import { shouldScheduleReportRefresh, visibleReportSnapshot } from './report-watch.ts';
import type { ReviewDocument } from './types.ts';

function doc(resolution?: { kind: 'ignored' | 'corrected' | 'fix'; detail?: string }): ReviewDocument {
	return {
		intent: 'intent',
		groups: [],
		blocks: [],
		findings: [
			{
				id: 'f1',
				class: 'risk',
				severity: 'med',
				blocking: false,
				kind: 'bug',
				file: 'a.ts',
				line: 1,
				block: '',
				what: 'qué',
				fix: 'cómo',
				...(resolution ? { resolution } : {})
			}
		],
		skipped: [],
		files: [{ path: 'a.ts', changeType: 'modified', diff: 'diff-a', group: '' }],
		notes: []
	};
}

test('shouldScheduleReportRefresh waits for a new hash and does not rearm the same one', () => {
	assert.equal(shouldScheduleReportRefresh('', '', null), false);
	assert.equal(shouldScheduleReportRefresh('aaa', '', 'aaa'), false);
	assert.equal(shouldScheduleReportRefresh('aaa', 'bbb', 'bbb'), false);
	assert.equal(shouldScheduleReportRefresh('', '', 'abc'), true);
	assert.equal(shouldScheduleReportRefresh('aaa', 'bbb', 'ccc'), true);
});

test('visible snapshot follows resolutions and ignores diff text', () => {
	const open = doc();
	const otherDiff: ReviewDocument = {
		...open,
		files: [{ path: 'a.ts', changeType: 'modified', diff: 'diff-b', group: '' }]
	};
	assert.equal(visibleReportSnapshot(open), visibleReportSnapshot(otherDiff));
	assert.notEqual(visibleReportSnapshot(open), visibleReportSnapshot(doc({ kind: 'ignored' })));
	assert.notEqual(
		visibleReportSnapshot(open),
		visibleReportSnapshot(doc({ kind: 'corrected', detail: 'listo' }))
	);
});

test('payload snapshot sees ignored and corrected written into the JSON', () => {
	const payload = {
		meta: { repo: '/tmp/r' },
		intent: 'intent',
		groups: [],
		blocks: [],
		skipped: [],
		notes: [],
		files: [],
		findings: [
			{
				id: 'f1',
				class: 'risk',
				severity: 'med',
				blocking: false,
				kind: 'bug',
				file: 'a.ts',
				line: 1,
				block: '',
				what: 'qué',
				fix: 'cómo',
				resolution: { kind: 'ignored' }
			}
		]
	};
	assert.equal(visibleReportSnapshot(coerceDocument(payload)), visibleReportSnapshot(doc({ kind: 'ignored' })));
	assert.notEqual(
		visibleReportSnapshot(
			coerceDocument({
				...payload,
				findings: [{ ...payload.findings[0], resolution: { kind: 'corrected', detail: 'listo' } }]
			})
		),
		visibleReportSnapshot(doc({ kind: 'ignored' }))
	);
});
