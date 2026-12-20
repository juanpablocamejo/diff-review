/**
 * Estampa en el JSON quién generó la review. La CLI lo sabe mejor que el modelo.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { decodePayload } from "./json-payload.mjs";
import { normalizeScope } from "./review-scope.mjs";

/**
 * `agentSession` = la sesión ACP que generó la review, para seguir conversando con el agente desde la web.
 * @param {string} filePath
 * `modelLabel` = nombre legible que el agente da al modelo ("Haiku 5.5"): `model` puede ser un alias
 * (`haiku`) que más adelante apunte a otra versión.
 * `generatedAt` = cuándo terminó la review (ISO). Pisa el del agente, que no sabe la hora real
 * (suele poner la medianoche UTC del día).
 * `diffFingerprint` = sha256 del diff con el que se creó o actualizó la review.
 * `scope` = alcance pedido (`explain` | `review`). Con `explain` se descartan los hallazgos que el agente
 * haya escrito igual: el usuario pidió no tenerlos.
 * @param {{ scope?: string, agent?: string, model?: string, modelLabel?: string, generatedAt?: string, diffFingerprint?: string, agentSession?: { agentId: string, sessionId: string, outputFilename: string } }} provenance
 * @returns {boolean}
 */
export function stampReviewProvenance(filePath, { agent, model, modelLabel, generatedAt, diffFingerprint, agentSession, scope } = {}) {
  const agentName = String(agent || "").trim();
  const modelId = String(model || "").trim();
  const label = String(modelLabel || "").trim();
  const when = String(generatedAt || "").trim();
  const fingerprint = String(diffFingerprint || "").trim();
  if (!agentName && !modelId && !agentSession && !when && !fingerprint && !scope) return false;

  let payload;
  try {
    payload = decodePayload(readFileSync(filePath, "utf8"));
  } catch {
    return false;
  }
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return false;

  const current = payload.meta;
  const meta =
    current && typeof current === "object" && !Array.isArray(current) ? { ...current } : {};
  if (agentName) meta.agent = agentName;
  if (modelId) {
    meta.model = modelId;
    // Un label viejo describiría otro modelo: se reemplaza o se borra junto con `model`.
    if (label && label !== modelId) meta.modelLabel = label;
    else delete meta.modelLabel;
  }
  if (when) meta.generatedAt = when;
  if (fingerprint) meta.diffFingerprint = fingerprint;
  if (agentSession) meta.agentSession = { ...agentSession };
  if (scope) {
    meta.scope = normalizeScope(scope);
    if (meta.scope === "explain") payload.findings = [];
  }
  payload.meta = meta;
  writeFileSync(filePath, `${JSON.stringify(payload, null, 2)}\n`, "utf8");
  return true;
}
