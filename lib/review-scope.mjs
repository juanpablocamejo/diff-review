/**
 * Alcance de un reporte: `review` (explicación + hallazgos) o `explain` (solo explicación).
 * Vive en `meta.scope`; ausente = `review`, así los reportes viejos no cambian.
 */
export const REVIEW_SCOPES = ["review", "explain"];

/** @returns {"review" | "explain"} */
export function normalizeScope(value) {
  return String(value ?? "").trim().toLowerCase() === "explain" ? "explain" : "review";
}

function asObject(value) {
  return value && typeof value === "object" && !Array.isArray(value) ? value : {};
}

/**
 * Alcance efectivo. Una explicación a la que después le sumaron hallazgos (p. ej. desde el chat)
 * cuenta como review: si no, la UI los escondería.
 * @param {unknown} payload
 * @returns {"review" | "explain"}
 */
export function reviewScopeOf(payload) {
  const doc = asObject(payload);
  if (Array.isArray(doc.findings) && doc.findings.length) return "review";
  return normalizeScope(asObject(doc.meta).scope);
}

/**
 * Qué se pierde si se pisa ese JSON.
 * @param {unknown} payload
 * @returns {{ scope: "review" | "explain", findingCount: number, triagedCount: number }}
 */
export function describeReview(payload) {
  const findings = asObject(payload).findings;
  const list = Array.isArray(findings) ? findings : [];
  return {
    scope: reviewScopeOf(payload),
    findingCount: list.length,
    triagedCount: list.filter((f) => asObject(asObject(f).resolution).kind).length,
  };
}

/**
 * "4 hallazgos (2 ya triagados)", o vacío si no hay hallazgos.
 * @param {{ findingCount?: number, triagedCount?: number }} info
 */
export function findingsLossLabel({ findingCount = 0, triagedCount = 0 } = {}) {
  if (!findingCount) return "";
  const found = `${findingCount} hallazgo${findingCount === 1 ? "" : "s"}`;
  return triagedCount ? `${found} (${triagedCount} ya triagado${triagedCount === 1 ? "" : "s"})` : found;
}
