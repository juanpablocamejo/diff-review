import assert from "node:assert/strict";
import { test } from "node:test";
import { describeReview, findingsLossLabel, reviewScopeOf } from "./review-scope.mjs";

test("sin meta.scope (o con un valor raro) es una review", () => {
  assert.equal(reviewScopeOf({ meta: {}, findings: [] }), "review");
  assert.equal(reviewScopeOf({ meta: { scope: "otro" } }), "review");
  assert.equal(reviewScopeOf(null), "review");
});

test("una explicación con hallazgos agregados después cuenta como review", () => {
  assert.equal(reviewScopeOf({ meta: { scope: "explain" }, findings: [] }), "explain");
  assert.equal(reviewScopeOf({ meta: { scope: "explain" }, findings: [{ id: "f1" }] }), "review");
});

test("describeReview cuenta hallazgos y triage para avisar qué se pisa", () => {
  const info = describeReview({ findings: [{ id: "f1", resolution: { kind: "ignored" } }, { id: "f2" }] });
  assert.deepEqual(info, { scope: "review", findingCount: 2, triagedCount: 1 });
  assert.equal(findingsLossLabel(info), "2 hallazgos (1 ya triagado)");
  assert.equal(findingsLossLabel({ findingCount: 0 }), "");
});
