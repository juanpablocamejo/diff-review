import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
	applyTriageToFindings,
	findingIsOpen,
	triageForSavedDocument,
	triageFromFindings
} from './triage.ts';
import type { TriageState } from './storage.ts';
import type { ReviewFinding } from './types.ts';

function finding(id: string, kind?: 'ignored' | 'fix' | 'corrected'): ReviewFinding {
	return {
		id,
		class: 'risk',
		severity: 'med',
		blocking: false,
		kind: 'bug',
		file: 'a.ts',
		line: 1,
		block: '',
		what: id,
		fix: '',
		...(kind ? { resolution: { kind } } : {})
	};
}

test('triageForSavedDocument preserves fix marks when LS is missing fixSelected', () => {
	const findings = [finding('a', 'ignored'), finding('b', 'fix')];
	const staleLs: TriageState = {
		decided: { a: true, b: true },
		fixSelected: { a: false },
		corrected: {},
		fixedDetail: {}
	};

	const remaining = findings.filter((f) => f.id !== 'a');
	const next = triageForSavedDocument(remaining, staleLs);

	assert.equal(next.decided.b, true);
	assert.equal(next.fixSelected.b, true);
	assert.equal(next.decided.a, undefined);
	assert.equal(next.fixSelected.a, undefined);
});

test('purge-style apply + triageForSavedDocument keeps corregir after dropping ignored', () => {
	const triage: TriageState = {
		decided: { a: true, b: true, c: true },
		fixSelected: { a: false, b: true, c: false },
		corrected: { c: true },
		fixedDetail: { c: 'ya aplicado' }
	};
	const findings = [
		finding('a', 'ignored'),
		finding('b', 'fix'),
		finding('c', 'corrected')
	];
	const ignoredIds = new Set(['a']);
	const saved = applyTriageToFindings(
		findings.filter((f) => !ignoredIds.has(f.id)),
		triage
	);
	// Simulate replaceReportDocument reading a stale LS (decided without fixSelected for b).
	const staleLs: TriageState = {
		decided: { a: true, b: true, c: true },
		fixSelected: { a: false, c: false },
		corrected: { c: true },
		fixedDetail: { c: 'ya aplicado' }
	};
	const next = triageForSavedDocument(saved, staleLs);

	assert.deepEqual(
		saved.map((f) => [f.id, f.resolution?.kind]),
		[
			['b', 'fix'],
			['c', 'corrected']
		]
	);
	assert.equal(next.fixSelected.b, true);
	assert.equal(next.corrected.c, true);
	assert.equal(next.fixedDetail.c, 'ya aplicado');
	assert.equal(next.decided.a, undefined);
});

test('applyTriageToFindings writes ignored immediately without dropping findings or adding detail', () => {
	const findings = [finding('a'), finding('b', 'fix'), finding('c', 'corrected'), finding('d')];
	const triage: TriageState = {
		decided: { a: true, b: true, c: true },
		fixSelected: { a: false, b: true, c: false },
		corrected: { c: true },
		fixedDetail: { c: 'hecho' }
	};
	const next = applyTriageToFindings(findings, triage);
	assert.deepEqual(
		next.map((f) => f.id),
		['a', 'b', 'c', 'd']
	);
	assert.deepEqual(next[0].resolution, { kind: 'ignored' });
	assert.equal('detail' in (next[0].resolution || {}), false);
	assert.equal(next[1], findings[1]);
	assert.equal(next[1].resolution?.kind, 'fix');
	assert.deepEqual(next[2].resolution, { kind: 'corrected', detail: 'hecho' });
	assert.equal(next[3], findings[3]);
	assert.equal(next[3].resolution, undefined);
});

test('applyTriageToFindings keeps an existing ignored detail', () => {
	const existing = finding('a', 'ignored');
	existing.resolution = { kind: 'ignored', detail: 'ruido' };
	const triage: TriageState = {
		decided: { a: true },
		fixSelected: {},
		corrected: {},
		fixedDetail: {}
	};
	const next = applyTriageToFindings([existing], triage);
	assert.equal(next[0], existing);
	assert.deepEqual(next[0].resolution, { kind: 'ignored', detail: 'ruido' });
});

test('findingIsOpen excludes ignored and corrected', () => {
	assert.equal(findingIsOpen(finding('a', 'ignored')), false);
	assert.equal(findingIsOpen(finding('b', 'corrected')), false);
	assert.equal(findingIsOpen(finding('c', 'fix')), true);
	assert.equal(findingIsOpen(finding('d')), true);
});

test('triageFromFindings round-trips fix and ignored', () => {
	const fromDoc = triageFromFindings([finding('x', 'fix'), finding('y', 'ignored')]);
	assert.equal(fromDoc.fixSelected.x, true);
	assert.equal(fromDoc.fixSelected.y, false);
	assert.equal(fromDoc.decided.x, true);
	assert.equal(fromDoc.decided.y, true);
});
