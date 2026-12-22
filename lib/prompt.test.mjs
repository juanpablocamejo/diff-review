import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { buildPrompt, buildUpdatePrompt, FIX_RESOLUTION_RULES } from "./prompt.mjs";
import { chatRelPath } from "./output-name.mjs";
import { companionPaths, writeHandoffChat } from "./review-dir.mjs";

const tmp = mkdtempSync(join(tmpdir(), "diff-review-prompt-"));
after(() => rmSync(tmp, { recursive: true, force: true }));

test("chatRelPath uses same stem as JSON", () => {
  assert.equal(
    chatRelPath("diff-rev_aaaaaaaaaa_bbbbbbbbbb.json"),
    ".diff-review/diff-rev_aaaaaaaaaa_bbbbbbbbbb.chat.md"
  );
});

test("writeHandoffChat overwrites companion .chat.md", () => {
  const filename = "diff-rev_aaaaaaaaaa_bbbbbbbbbb.json";
  writeHandoffChat(tmp, filename, "# first\n");
  writeHandoffChat(tmp, filename, "# second\n");
  const { chat } = companionPaths(tmp, filename);
  assert.equal(readFileSync(chat, "utf8"), "# second\n");
  assert.equal(chatRelPath(filename), `.diff-review/${filename.replace(/\.json$/i, "")}.chat.md`);
});

test("buildPrompt tells agent to preserve finding resolution on rewrite", () => {
  const text = buildPrompt(
    { source: "local", repo: "/tmp/r", branch: "feat", base: "develop" },
    { outputFilename: "diff-rev_aaaaaaaaaa_bbbbbbbbbb.json" }
  );
  assert.match(text, /preserve those fields on rewrite/i);
  assert.match(text, /resolution/);
  assert.match(text, /copy through any per-finding `resolution`/i);
});

test("buildUpdatePrompt keeps corrected findings and user ignore decisions", () => {
  const text = buildUpdatePrompt(
    { source: "local", repo: "/tmp/r", branch: "feat", base: "develop" },
    { outputFilename: "diff-rev_aaaaaaaaaa_bbbbbbbbbb.json", acp: true }
  );
  assert.match(text, /"kind": "corrected"/);
  assert.doesNotMatch(text, /A ignorar/);
  assert.match(text, /"kind": "ignored"/);
  assert.match(text, /Do NOT delete them/);
  assert.match(text, /Never resurrect an ignored finding as open/);
  assert.match(text, /"fix"/);
  assert.doesNotMatch(text, /delete ignored findings/i);
  assert.doesNotMatch(text, /unless that finding is explicitly included/i);
});

test("FIX_RESOLUTION_RULES marks corrected findings and leaves the rest of the report", () => {
  const text = FIX_RESOLUTION_RULES;
  assert.match(text, /"kind": "corrected"/);
  assert.match(text, /"detail": "<Spanish: what changed>"/);
  assert.match(text, /Do NOT delete it/);
  assert.match(text, /stay open/);
  assert.match(text, /"fix"/);
  assert.doesNotMatch(text, /A ignorar/);
  assert.match(text, /"kind": "ignored"/);
  assert.match(text, /Do NOT reopen them/);
  assert.match(text, /do NOT edit them/);
  assert.match(text, /do NOT fix their code/);
  assert.doesNotMatch(text, /unless that finding is explicitly included/i);
  assert.match(text, /same finding ids/);
  assert.match(text, /no new findings/);
  assert.match(text, /no dropped findings/);
  assert.match(text, /Do not change the diff or `meta`/);
  assert.doesNotMatch(text, /Do NOT rewrite or edit the review JSON/);
  assert.doesNotMatch(text, /Do not rewrite the review JSON/);

  const fixPrompt = readFileSync(new URL("../web/src/lib/report/prompts.ts", import.meta.url), "utf8");
  const sessions = readFileSync(new URL("../web/src/lib/server/agent-sessions.ts", import.meta.url), "utf8");
  for (const source of [fixPrompt, sessions]) {
    assert.match(source, /FIX_RESOLUTION_RULES/);
    assert.doesNotMatch(source, /Do NOT rewrite or edit the review JSON/);
    assert.doesNotMatch(source, /Do not rewrite the review JSON/);
  }
  assert.match(fixPrompt, /function buildFixPromptText/);
});

test("buildPrompt asks for richer theme/finding explanations and parallel work", () => {
  const text = buildPrompt(
    { source: "local", repo: "/tmp/r", branch: "feat", base: "develop" },
    { outputFilename: "diff-rev_aaaaaaaaaa_bbbbbbbbbb.json" }
  );
  assert.match(text, /Theme "intent"/i);
  assert.match(text, /why it is a problem/i);
  assert.match(text, /why that change resolves the problem/i);
  assert.match(text, /Parallelize/i);
  assert.match(text, /same turn/i);
});

test('scope "explain" pide solo la explicación, sin reglas ni schema de hallazgos', () => {
  const meta = { source: "local", repo: "/tmp/r", branch: "feat", base: "develop" };
  for (const acp of [true, false]) {
    for (const diffRelPath of [null, ".diff-review/x.diff"]) {
      const text = buildPrompt(meta, { scope: "explain", acp, diffRelPath });
      assert.match(text, /NOT a code review/);
      assert.match(text, /"scope": "explain"/);
      assert.match(text, /"findings": \[\],/);
      assert.match(text, /Coverage \(hard\)/);
      assert.match(text, /"blocks": \[/);
      assert.match(text, /"skipped": \[/);
      assert.doesNotMatch(text, /strict but fair|judge behavior|"severity"|"blocking"|resolution/);
    }
  }
  assert.doesNotMatch(buildPrompt(meta, {}), /"scope"/);
});

test('buildUpdatePrompt con scope "explain" no pide hallazgos nuevos', () => {
  const text = buildUpdatePrompt(
    { source: "local", repo: "/tmp/r", branch: "feat", base: "develop" },
    { outputFilename: "diff-rev_aaaaaaaaaa_bbbbbbbbbb.json", scope: "explain" }
  );
  assert.match(text, /Keep "findings" as `\[\]`/);
  assert.doesNotMatch(text, /Add new findings|resurrect|resolution/);
});
