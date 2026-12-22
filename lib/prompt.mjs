/**
 * Prompt de review para el agente (compartido CLI + UI).
 * Mantener alineado con el contrato de schema.json / validate.mjs.
 */
import {
  makeOutputFilename,
  makeStampedOutputFilename,
  isOutputFilename,
  OUTPUT_DIR,
  OUTPUT_FILENAME_LEGACY,
  outputRelPath,
} from "./output-name.mjs";
import { normalizeScope } from "./review-scope.mjs";

export {
  makeOutputFilename,
  makeStampedOutputFilename,
  isOutputFilename,
  OUTPUT_DIR,
  OUTPUT_FILENAME_LEGACY,
  outputRelPath,
};

export const OUTPUT_SCHEMA_BLOCK = `{
  "meta": {
    "source": "local|url",
    "repo": "<absolute path or git URL>",
    "branch": "<branch under review>",
    "base": "develop",
    "remoteUrl": "<origin URL; optional when source=url>",
    "generatedAt": "<ISO-8601 datetime; optional>",
    "agent": "<required: product name you are, e.g. Claude Code>",
    "model": "<required: exact model id you are running>"
  },
  "intent": "string",
  "groups": [
    {
      "id": "t1",
      "kind": "feat|fix|refactor|perf|test|chore|docs|infra",
      "title": "string, aim for ≤72 chars, imperative, no kind prefix",
      "intent": "string: why this theme exists + what it changes for the reader (not a restatement of the title)"
    }
  ],
  "blocks": [
    {
      "id": "b1",
      "group": "t1",
      "file": "relative/path.ext",
      "lines": "L40-58",
      "side": "new|old",
      "start": 40,
      "end": 58,
      "op": "add|mod|del|rename",
      "what": "string: concrete change + effect (aim ≤120 chars; longer OK if needed for clarity)",
      "why": "string: motivation / why this change belongs in the branch (aim ≤120 chars)",
      "source": "code|commit|pr|issue|inferred"
    }
  ],
  "findings": [
    {
      "id": "f1",
      "class": "risk|quality",
      "severity": "high|med|low|nit",
      "blocking": false,
      "kind": "bug|race|auth|security|api-break|missing-test|perf|maintainability|docs|other",
      "file": "relative/path.ext",
      "line": 87,
      "block": "b1",
      "what": "string: cause + why it is a problem + observable consequence (aim ≤120 chars; prefer clarity over brevity)",
      "fix": "string: suggested change + why that change resolves the problem / what it avoids (aim ≤120 chars)"
    }
  ],
  "skipped": [
    { "file": "relative/path-or-glob", "reason": "generated|lockfile|format|vendored|binary|trivial|ignored" }
  ],
  "notes": ["optional short limitations"]
}`;

const RULES = `- Ids: themes use \`t1\`, \`t2\`, …; findings use \`f1\`, \`f2\`, …; blocks use \`b1\`, \`b2\`, …. Reference themes from blocks via \`"group": "t1"\`.
- Coverage (hard): every path in the diff MUST appear in "blocks" and/or "skipped". Prefer a skipped glob when many files share one reason.
- Do NOT invent files, hunks, or line ranges that are not in the diff.
- Line anchors: "lines"/"start"/"end"/"line" MUST match the chosen "side" ("new" = post-image / right side of @@; "old" = pre-image, typically deletions). One block per coherent change span, not one per line. Point findings at that block; leave "block" empty only if cross-cutting.
- Do NOT report: pre-existing code outside the diff; linter/formatter noise; naming/style prefs with no real consequence; intentional branch behavior; silenced lint rules; "missing docs/coverage" without a concrete broken scenario.
- Quality findings must name a concrete cost, not a vague feeling.
- Theme "intent": explain why the theme exists and what it changes for the reader — not a paraphrase of "title". One short sentence is too little; aim for 1–3 sentences with cause and scope.
- Top-level "intent": 2–4 sentences on what the branch solves and why it matters.
- Finding "what": cover (1) the concrete cause in the diff, (2) why it is a problem (failure mode, risk, or cost), and (3) the observable consequence. Do not stop at a symptom label.
- Finding "fix": cover (1) the suggested change and (2) why that change resolves the problem / what the reader gains or avoids. Vague advice ("mejorar el manejo") is not enough.
- Signal over volume: prefer fewer high-signal findings. Order findings by severity (high, then nit). Use "nit" sparingly.
- "blocking": true ONLY if the branch should not merge as-is. Use only with class "risk".
- Parallelize: when several read-only lookups are independent (Read, Grep/search, Glob, etc.), issue them in the same turn if your tools allow parallel calls. Do not serialize independent work — finish faster by batching.
- Write human-readable strings (intent, title, what, why, fix, notes) in Spanish. Keep enums/ids/paths/JSON keys exactly as in the schema.
- Length is a soft target, not a check: aim for title ≤72 characters and what/why/fix ≤120 characters when possible. Prefer clarity over shortening — thin one-liners that omit cause, impact, or why-the-fix-works are worse than a slightly longer explanation. Longer text is still valid. Do not rewrite the file only to shorten it.
- If the output JSON already exists and findings have \`resolution\` ({ kind: ignored|fix|corrected, detail?: string }), preserve those fields on rewrite (coverage / edit / regenerate). Keep existing finding ids when possible; do not drop or reshuffle resolutions.`;

/** Reglas de `scope: "explain"`: las de temas y bloques, sin ninguna que invite a buscar problemas. */
const EXPLAIN_RULES = `- Scope: explain only. Describe what changed and why. Do NOT look for bugs, risks, or improvements, and do NOT judge quality. "findings" MUST be \`[]\`. Do not smuggle criticism, warnings, or suggestions into "intent", "what", "why", or "notes".
- Ids: themes use \`t1\`, \`t2\`, …; blocks use \`b1\`, \`b2\`, …. Reference themes from blocks via \`"group": "t1"\`.
- Coverage (hard): every path in the diff MUST appear in "blocks" and/or "skipped". Prefer a skipped glob when many files share one reason.
- Do NOT invent files, hunks, or line ranges that are not in the diff.
- Line anchors: "lines"/"start"/"end" MUST match the chosen "side" ("new" = post-image / right side of @@; "old" = pre-image, typically deletions). One block per coherent change span, not one per line.
- Theme "intent": explain why the theme exists and what it changes for the reader — not a paraphrase of "title". One short sentence is too little; aim for 1–3 sentences with cause and scope.
- Top-level "intent": 2–4 sentences on what the branch solves and why it matters.
- Block "what": the concrete change and its effect on behavior. Block "why": the motivation. If the reason is not stated in code, commits, PR, or issue, infer it and set "source" to "inferred".
- Parallelize: when several read-only lookups are independent (Read, Grep/search, Glob, etc.), issue them in the same turn if your tools allow parallel calls. Do not serialize independent work — finish faster by batching.
- Write human-readable strings (intent, title, what, why, notes) in Spanish. Keep enums/ids/paths/JSON keys exactly as in the schema.
- Length is a soft target, not a check: aim for title ≤72 characters and what/why ≤120 characters when possible. Prefer clarity over shortening. Do not rewrite the file only to shorten it.`;

const JUDGE_STEP = "to judge behavior, not only the hunk lines";
const EXPLAIN_STEP = "to explain what each change does and why, not only the hunk lines";

/** @param {{ hasDiff?: boolean }} [ctx] */
function workflowLocal(base, branch, ctx = {}) {
  if (ctx.hasDiff) {
    return `Workflow:
1. The host already computed the review diff and wrote it to disk (see "Precomputed git context"). It is the committed change since the merge-base plus uncommitted work when that branch is checked out. Read that file with your file tools. Do not run \`git diff\`, \`git merge-base\`, or rebuild the patch yourself unless that file is missing.
2. Read enough surrounding code (types, callers, tests) to judge behavior, not only the hunk lines.
3. Emit the JSON file. Do not modify the repo.
4. Validate it with the command in the output section. If it prints INVALID, follow "How to continue" and re-run until it prints OK.`;
  }
  return `Workflow:
1. Resolve the merge-base of \`${base}\` and \`${branch}\`.
2. Run exactly: \`git diff ${base}...${branch}\` (three-dot / merge-base diff). Do not use two-dot unless three-dot is impossible.
3. Read enough surrounding code (types, callers, tests) to judge behavior, not only the hunk lines.
4. Emit the JSON file. Do not modify the repo.
5. Validate it with the command in the output section. If it prints INVALID, follow "How to continue" and re-run until it prints OK.`;
}

/** Comando que el agente debe correr (sobre `.diff-review/<nombre>`); npx por si el bin no está en PATH. */
export function validateCliCommand(filename) {
  const file = outputRelPath(String(filename || "diff-rev_<branchTip>_<baseTip>.json").trim());
  return `npx --yes @jpkme/diff-review validate ${file}`;
}

/** @param {{ hasDiff?: boolean }} [ctx] */
function workflowUrl(base, branch, ctx = {}) {
  if (ctx.hasDiff) {
    return `Workflow:
1. If the repo is not local, clone it (or use whatever access you have). Do not modify it.
2. The host already computed the review diff and wrote it to disk (see "Precomputed git context"). It is the committed change since the merge-base plus uncommitted work when that branch is checked out. Read that file with your file tools. Do not run \`git diff\`, \`git merge-base\`, or rebuild the patch yourself unless that file is missing.
3. Read enough surrounding code (types, callers, tests) to judge behavior, not only the hunk lines.
4. Emit the JSON file.
5. Validate it with the command in the output section. If it prints INVALID, follow "How to continue" and re-run until it prints OK.`;
  }
  return `Workflow:
1. If the repo is not local, clone it (or use whatever access you have). Do not modify it.
2. Resolve the merge-base of \`${base}\` and \`${branch}\`.
3. Run exactly: \`git diff ${base}...${branch}\` (three-dot / merge-base diff). Do not use two-dot unless three-dot is impossible.
4. Read enough surrounding code (types, callers, tests) to judge behavior, not only the hunk lines.
5. Emit the JSON file.
6. Validate it with the command in the output section. If it prints INVALID, follow "How to continue" and re-run until it prints OK.`;
}

/** Workflow sin paso de validate por CLI (sesiones ACP: valida el server). */
function workflowLocalAcp(ctx = {}) {
  if (ctx.hasDiff) {
    return `Workflow:
1. The host already computed the review diff and wrote it to disk (see "Precomputed git context"). It is the committed change since the merge-base plus uncommitted work when that branch is checked out. Read that file with your file tools. Do not run \`git diff\`, \`git merge-base\`, or rebuild the patch yourself unless that file is missing.
2. Read enough surrounding code (types, callers, tests) to judge behavior, not only the hunk lines.
3. Write the JSON with your file Write/Edit tool (never shell redirection). Do not modify other repo files. The host validates when your turn ends — do not run the validate CLI.`;
  }
  return `Workflow:
1. Resolve the merge-base of the base and branch named above, then run the three-dot \`git diff base...branch\`.
2. Read enough surrounding code (types, callers, tests) to judge behavior, not only the hunk lines.
3. Write the JSON with your file Write/Edit tool (never shell redirection). Do not modify other repo files. The host validates when your turn ends — do not run the validate CLI.`;
}

function workflowUrlAcp(ctx = {}) {
  if (ctx.hasDiff) {
    return `Workflow:
1. If the repo is not local, clone it (or use whatever access you have). Do not modify it.
2. The host already computed the review diff and wrote it to disk (see "Precomputed git context"). It is the committed change since the merge-base plus uncommitted work when that branch is checked out. Read that file with your file tools. Do not run \`git diff\`, \`git merge-base\`, or rebuild the patch yourself unless that file is missing.
3. Read enough surrounding code (types, callers, tests) to judge behavior, not only the hunk lines.
4. Write the JSON with your file Write/Edit tool (never shell redirection). The host validates when your turn ends — do not run the validate CLI.`;
  }
  return `Workflow:
1. If the repo is not local, clone it (or use whatever access you have). Do not modify it.
2. Resolve the merge-base, then run the three-dot \`git diff base...branch\`.
3. Read enough surrounding code (types, callers, tests) to judge behavior, not only the hunk lines.
4. Write the JSON with your file Write/Edit tool (never shell redirection). The host validates when your turn ends — do not run the validate CLI.`;
}

/**
 * @param {{ source?: string, repo?: string, branch?: string, base?: string, remoteUrl?: string }} meta
 * @param {string} [scope] con `explain`, `meta.scope` va fijo y `findings` va vacío
 */
export function outputSchemaBlock(meta, scope) {
  const explain = normalizeScope(scope) === "explain";
  const source = meta.source === "url" ? "url" : "local";
  const repo =
    String(meta.repo || "").trim() || (source === "url" ? "<git URL>" : "<absolute repo path>");
  const branch = String(meta.branch || "").trim() || "<branch under review>";
  const base = String(meta.base || "").trim() || "develop";
  const remoteUrl = String(meta.remoteUrl || "").trim() || (source === "url" ? repo : "");
  const metaLines = [
    `    "source": ${JSON.stringify(source)},`,
    `    "repo": ${JSON.stringify(repo)},`,
    `    "branch": ${JSON.stringify(branch)},`,
    `    "base": ${JSON.stringify(base)},`,
  ];
  if (remoteUrl) metaLines.push(`    "remoteUrl": ${JSON.stringify(remoteUrl)},`);
  if (explain) metaLines.push(`    "scope": "explain",`);
  metaLines.push(
    `    "generatedAt": "<ISO-8601 datetime>",`,
    `    "agent": "<required: product name you are, e.g. Claude Code>",`,
    `    "model": "<required: exact model id you are running>"`
  );
  const metaBlock = `"meta": {\n${metaLines.join("\n")}\n  }`;
  const schema = OUTPUT_SCHEMA_BLOCK.replace(/"meta": \{[\s\S]*?\n  \}/, () => metaBlock);
  return explain ? schema.replace(/"findings": \[[\s\S]*?\n  \]/, '"findings": []') : schema;
}

/**
 * Bloque de contexto git ya resuelto (diff en disco, tips, lista de archivos, ignores).
 * @param {{
 *   diffRelPath?: string | null,
 *   mergeBase?: string,
 *   branchSha?: string,
 *   baseSha?: string,
 *   files?: Array<{ path: string, changeType?: string }>,
 *   ignored?: string[],
 *   ignoreGlobs?: string[],
 *   includesWorktree?: boolean,
 *   diffFingerprint?: string,
 * }} ctx
 */
function formatPrecomputedContext(ctx) {
  const lines = [
    "Precomputed git context (provided by the host — do not rediscover or recompute):",
  ];
  if (ctx.mergeBase) lines.push(`- Merge-base SHA: \`${ctx.mergeBase}\``);
  if (ctx.branchSha) lines.push(`- Branch tip SHA: \`${ctx.branchSha}\``);
  if (ctx.baseSha) lines.push(`- Base tip SHA: \`${ctx.baseSha}\``);
  if (ctx.diffRelPath) {
    const scope = ctx.includesWorktree
      ? "Committed changes since the merge-base, plus staged, unstaged, and untracked non-ignored files (the branch is checked out)."
      : "Committed changes since the merge-base only (the selected branch is not checked out, so the working tree was not mixed in).";
    lines.push(
      `- Diff file (relative to repo root): \`${ctx.diffRelPath}\` — Read this file for the full patch. ${scope} Do not run \`git diff\` / \`git merge-base\` to rebuild it unless the file is missing.`
    );
  }
  if (ctx.diffFingerprint) {
    lines.push(
      `- Diff fingerprint (sha256 of that file): \`${ctx.diffFingerprint}\` — copy it verbatim into \`meta.diffFingerprint\`.`
    );
  }
  const files = Array.isArray(ctx.files) ? ctx.files : [];
  if (files.length) {
    lines.push(`- Files in the diff (${files.length}):`);
    const limit = 200;
    for (const f of files.slice(0, limit)) {
      const path = String(f?.path || "").trim();
      if (!path) continue;
      const kind = String(f?.changeType || "").trim();
      lines.push(kind ? `  - ${kind}: ${path}` : `  - ${path}`);
    }
    if (files.length > limit) lines.push(`  - … and ${files.length - limit} more`);
  }
  const ignored = Array.isArray(ctx.ignored) ? ctx.ignored.filter(Boolean) : [];
  if (ignored.length) {
    lines.push(
      `- Ignored paths (excluded from the file list; if you mention them use "skipped" with reason "ignored"):`
    );
    for (const p of ignored.slice(0, 40)) lines.push(`  - ${p}`);
    if (ignored.length > 40) lines.push(`  - … and ${ignored.length - 40} more`);
  }
  const globs = Array.isArray(ctx.ignoreGlobs) ? ctx.ignoreGlobs.filter(Boolean) : [];
  if (globs.length) {
    lines.push(`- Ignore globs (DEFAULT + config): ${globs.map((g) => `\`${g}\``).join(", ")}`);
  }
  return lines.join("\n");
}

/**
 * @param {{ source?: string, repo?: string, branch?: string, base?: string, remoteUrl?: string }} meta
 * @param {{
 *   outputFilename?: string,
 *   scope?: string,
 *   acp?: boolean,
 *   diffRelPath?: string | null,
 *   mergeBase?: string,
 *   branchSha?: string,
 *   baseSha?: string,
 *   files?: Array<{ path: string, changeType?: string }>,
 *   ignored?: string[],
 *   ignoreGlobs?: string[],
 *   includesWorktree?: boolean,
 *   diffFingerprint?: string,
 * }} [opts]
 */
export function buildPrompt(meta, opts = {}) {
  const outputFilename = opts.outputFilename || makeOutputFilename();
  const outputPath = outputRelPath(outputFilename);
  const repo =
    String(meta.repo || "").trim() ||
    (meta.source === "url" ? "<git URL>" : "<absolute repo path>");
  const branch = String(meta.branch || "").trim() || "<branch under review>";
  const base = String(meta.base || "").trim() || "develop";
  const acp = Boolean(opts.acp);
  const explain = normalizeScope(opts.scope) === "explain";
  const hasDiff = Boolean(String(opts.diffRelPath || "").trim());
  const reviewWorkflow = acp
    ? meta.source === "url"
      ? workflowUrlAcp({ hasDiff })
      : workflowLocalAcp({ hasDiff })
    : meta.source === "url"
      ? workflowUrl(base, branch, { hasDiff })
      : workflowLocal(base, branch, { hasDiff });
  const workflow = explain ? reviewWorkflow.replace(JUDGE_STEP, EXPLAIN_STEP) : reviewWorkflow;

  const precomputed = formatPrecomputedContext({
    diffRelPath: opts.diffRelPath,
    mergeBase: opts.mergeBase,
    branchSha: opts.branchSha,
    baseSha: opts.baseSha,
    files: opts.files,
    ignored: opts.ignored,
    ignoreGlobs: opts.ignoreGlobs,
    includesWorktree: opts.includesWorktree,
    diffFingerprint: opts.diffFingerprint,
  });
  const hasPrecomputed =
    hasDiff ||
    opts.mergeBase ||
    opts.branchSha ||
    opts.baseSha ||
    (opts.files && opts.files.length) ||
    (opts.ignored && opts.ignored.length) ||
    (opts.ignoreGlobs && opts.ignoreGlobs.length);

  const validateSection = acp
    ? `When done writing \`${outputPath}\`, stop. The host validates the JSON automatically and will send you any problems — do not run \`npx … validate\` yourself.`
    : `After writing the file, validate it (npx so it works even if \`diff-review\` is not on PATH):

\`${validateCliCommand(outputFilename)}\`

- Exit 0 and a line starting with \`OK\` means the JSON is acceptable. Then tell me that \`${outputPath}\` was written.
- Exit 1 prints \`INVALID\`, the problems, and how to continue. Fix the same file and re-run that exact command until it prints OK. Do not stop before OK.`;

  const role = explain
    ? "You are a senior engineer explaining a branch to a teammate who has to understand it. This is an explanation of the changes, NOT a code review."
    : "You are a senior code reviewer: strict but fair.";
  const keepResolutions = explain
    ? ""
    : " If you are rewriting an existing review JSON, copy through any per-finding \`resolution\` already present.";

  return `${role}

Repo: ${repo}
Branch under review: ${branch}
Base (merge-base): ${base}

${workflow}
${hasPrecomputed ? `\n${precomputed}\n` : ""}
Rules:
${explain ? EXPLAIN_RULES : RULES}

Write the result to \`${outputPath}\` (relative to the repo root; use forward slashes, never \`\\\`). The \`${OUTPUT_DIR}/\` folder is already created by the host — do not \`mkdir\` it.
- If that file already exists: **Read it first**, then Edit/overwrite (or Write after Read). Many agents reject Write with "File has not been read yet" unless you Read that exact path first.
- If it does not exist yet: Write is fine. Do NOT use shell redirection (\`>\`, \`>>\`, \`Out-File\`, \`tee\`, etc.) — those are rejected.
- One JSON object only: first character \`{\`, last character \`}\`.
- No prose before/after, no markdown fences.
- Shape (copy "meta" source/repo/branch/base/remoteUrl as given; "agent" and "model" are required):

${outputSchemaBlock(meta, opts.scope)}

Include "meta" with the source/repo/branch/base above (and origin "remoteUrl" when local). "agent" and "model" are required: set "agent" to the product you are (Claude Code, Cursor, Copilot, …) and "model" to the exact model id you are running. Do not leave placeholders or omit them; validation fails without both. "generatedAt" is optional (ISO-8601 now).

Do NOT include diffs or a "files" array. The tool loads the companion \`.diff\` (or computes with git if missing) when opening the report. Do not invent hunks or paste patches into the JSON.${keepResolutions}

${validateSection}`;
}

/**
 * Prompt para actualizar un reporte ya escrito: el agente edita ese JSON in place.
 * @param {{ source?: string, repo?: string, branch?: string, base?: string, remoteUrl?: string }} meta
 * @param {{
 *   outputFilename: string,
 *   scope?: string,
 *   diffRelPath?: string | null,
 *   diffFingerprint?: string,
 *   includesWorktree?: boolean,
 *   acp?: boolean,
 * }} opts
 */
export function buildUpdatePrompt(meta, opts) {
  const outputFilename = String(opts.outputFilename || "").trim();
  const outputPath = outputRelPath(outputFilename);
  const diffPath = String(opts.diffRelPath || outputRelPath(outputFilename).replace(/\.json$/i, ".diff")).trim();
  const fingerprint = String(opts.diffFingerprint || "").trim();
  const repo = String(meta.repo || "").trim() || "<absolute repo path>";
  const branch = String(meta.branch || "").trim() || "<branch under review>";
  const base = String(meta.base || "").trim() || "develop";
  const worktree = opts.includesWorktree
    ? "The diff includes committed changes since the merge-base AND uncommitted work (staged, unstaged, and untracked non-ignored files) because that branch is checked out."
    : "The diff is the committed change since the merge-base. The selected branch is not checked out, so uncommitted files were not included.";
  const validate = opts.acp
    ? `When done editing \`${outputPath}\`, stop. The host validates the JSON. Do not run the validate CLI.`
    : `After editing the file, validate it:\n\n\`${validateCliCommand(outputFilename)}\`\n\nRe-run until it prints OK.`;

  const explain = normalizeScope(opts.scope) === "explain";
  const what = explain ? "explanation of a branch (NOT a code review)" : "code review";
  const analyze = explain
    ? "Analyze what changed AFTER the report was written."
    : "Analyze what changed AFTER the report was written: corrections already applied and new edits.";
  const rules = explain
    ? `- Explain only: do NOT look for bugs, risks, or improvements. Keep "findings" as \`[]\` and \`meta.scope\` as \`"explain"\`. Do not put criticism in "intent", "what", "why", or "notes".
- Refresh \`intent\`, themes, blocks, and any what/why that are now wrong because the code changed. Add blocks for new changes and drop blocks whose change no longer exists. Keep text that is still accurate.
- Coverage (hard): every path in the diff MUST appear in "blocks" and/or "skipped".`
    : `- Keep findings that were fixed. Do NOT delete them. Set \`resolution\` to \`{ "kind": "corrected", "detail": "<Spanish: what changed>" }\` on each one.
- Keep findings already marked \`resolution.kind\` \`"ignored"\`. Do NOT delete them and do NOT reopen them. Leave \`resolution\` as \`{ "kind": "ignored" }\` (keep \`detail\` only if it is already set). Never resurrect an ignored finding as open.
- Leave findings that are still open (no \`resolution\`, or \`resolution.kind\` \`"fix"\`) unmarked as corrected. Preserve an existing \`"fix"\` resolution.
- Add new findings for new problems. Continue the id sequence (\`fN\`). Do not reuse or reshuffle existing ids.
- Refresh \`intent\`, blocks, and any what/why/fix that are now wrong because the code changed. Keep text that is still accurate.
- Preserve finding ids.`;

  return `You are updating an existing ${what} in place. Do not start a new report file.

Repo: ${repo}
Branch under review: ${branch}
Base: ${base}

Existing report JSON (relative to the repo root): \`${outputPath}\`
Read that file first. Edit it in place with your file tools (Read, then Edit/Write). Do not create a second JSON. Do not delete the file.

Fresh diff (relative to the repo root): \`${diffPath}\`
${worktree}
Read that diff. Do not run \`git diff\` or rebuild the patch unless the file is missing.
This diff is the current code versus the review base. ${analyze}

Update rules:
${rules}
- Match the existing JSON schema. Human-readable strings in Spanish. Enums, ids, and paths stay as in the schema.
${fingerprint ? `- Set \`meta.diffFingerprint\` to exactly ${JSON.stringify(fingerprint)} (sha256 of the diff file). Copy it verbatim.` : ""}

${validate}`;
}

/**
 * Reglas de `resolution` para Resolver: el agente corrige solo lo listado y lo marca
 * `corrected`. Los que ya son `{ kind: "ignored" }` quedan intactos (los escribe la app al ignorar).
 * No las usa el prompt de Actualizar: ese sí refresca el reporte, no borra ignorados y nunca reabre uno.
 */
export const FIX_RESOLUTION_RULES = `JSON resolution (after the code fix; edit the existing review JSON in place):
- Fix ONLY the findings listed in this request. If you fix one, keep it in the JSON. Do NOT delete it. Set \`resolution\` to \`{ "kind": "corrected", "detail": "<Spanish: what changed>" }\`. You may update only that finding's \`resolution\`.
- Findings already marked \`{ "kind": "ignored" }\` stay \`{ "kind": "ignored" }\`. Leave \`resolution\` as \`{ "kind": "ignored" }\`. Do NOT reopen them, do NOT edit them, and do NOT fix their code.
- Findings you do not fix, and that are not already ignored, stay open: do not set a \`"corrected"\` or \`"ignored"\` resolution on them. Preserve an existing \`"fix"\` resolution.
- Do not rewrite the rest of the report: same finding ids, same other findings, no new findings, no dropped findings. Do not change the diff or \`meta\` except what is required to record \`resolution\`.`;
