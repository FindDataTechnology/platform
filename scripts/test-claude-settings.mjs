#!/usr/bin/env node
// ── The `.claude/settings.json` tool face: read face + rule evaluation ───────
//    (acp-readonly-role-tool-face 2.3, plus the 2.2 gate and the 2.1 table)
//
//   node --test scripts/test-claude-settings.mjs
//
// Deliberately dependency-free: this file imports only node builtins, the rules
// table (agent-runner/harness/acp-config-dir.js) and the manifest enum
// (lib/pack-manifest.js) — no npm package is on that path, so the suite runs on
// a checkout with no node_modules (the 8GB worker boxes). scripts/test-tool-face.mjs
// keeps the end-to-end materializer cases, which do need the full dependency
// tree and therefore only run under CI.
//
// What is pinned here:
//   2.1  the six faces' rule sets, and that the manifest enum cannot drift from them
//   2.2  the fail-loud gate, judged against FAKE catalog records
//   2.3  the read face's four contract fields, and the status ladder
//        (undeclared / missing / invalid / drift / unverified / effective)
//   D2   what each face DOES to a concrete tool call (deny / allow / pass)

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

const { applyToolFaceSettings, TOOL_FACE_NAMES } = await import("../agent-runner/harness/acp-config-dir.js");
const { RESOURCE_TOOL_FACES } = await import("../lib/pack-manifest.js");
const {
  assertToolFaceSupported,
  evaluateToolCall,
  missingRules,
  parseDenialLog,
  parseSettingsText,
  readToolFaceFace,
  recordToolFaceDenial,
  rulesOnDisk,
  toolFaceDenialsPath,
  toolFaceSettingsPath,
} = await import("../claude/settings.js");

const tmpRoot = mkdtempSync(path.join(tmpdir(), "claude-settings-"));
test.after(() => rmSync(tmpRoot, { recursive: true, force: true }));

let seq = 0;
function freshWorkspace(label = "ws") {
  seq += 1;
  const dir = path.join(tmpRoot, `${label}-${seq}`);
  mkdirSync(dir, { recursive: true });
  return dir;
}

const quiet = { log() {}, warn() {}, error() {}, info() {} };

// ── (a) the table is one closed set with the manifest enum ──────────────────

test("(a) the rules table and the manifest enum are the same six names", () => {
  assert.deepEqual([...TOOL_FACE_NAMES].sort(), [...RESOURCE_TOOL_FACES].sort());
});

// ── (b) 2.3 — the read face's four fields ───────────────────────────────────

test("(b) a written review face reads back with all four contract fields", () => {
  const workspace = freshWorkspace("review");
  applyToolFaceSettings(workspace, "review", { log: quiet });

  const face = readToolFaceFace({ workspace, toolFace: "review" });
  assert.equal(face.toolFace, "review");
  assert.equal(face.toolSettingsPath, path.join(workspace, ".claude", "settings.json"));
  assert.equal(face.toolSettingsPath, toolFaceSettingsPath(workspace));
  // 2026-12-14 (2.5 D4 窄口径卫生): review/verify 的拒绝面加了 git commit / tee
  // ——它们同样能绕过工具层写实现文件。判据物仍来自 acp-config-dir 的规则源。
  assert.deepEqual(face.effectiveRules.deny, ["Edit", "Write", "NotebookEdit", "Bash(git push *)", "Bash(git commit *)", "Bash(tee *)"]);
  assert.deepEqual(face.effectiveRules.allow, []);
  assert.deepEqual(face.lastDenials, []);
});

test("(b) a face with rules but no refusal is `unverified`, never `effective`", () => {
  const workspace = freshWorkspace("unverified");
  applyToolFaceSettings(workspace, "verify", { log: quiet });
  const face = readToolFaceFace({ workspace, toolFace: "verify" });
  assert.equal(face.verified, false, "written ≠ enforced");
  assert.equal(face.status, "unverified");
  assert.notEqual(face.status, "effective");
});

test("(b) no declaration is `undeclared` and reads nothing (legacy shape)", () => {
  const workspace = freshWorkspace("legacy");
  const face = readToolFaceFace({ workspace });
  assert.deepEqual(Object.keys(face).sort(), ["effectiveRules", "lastDenials", "status", "toolFace", "toolSettingsPath", "verified"].sort());
  assert.equal(face.toolFace, null);
  assert.equal(face.toolSettingsPath, null);
  assert.equal(face.verified, false);
  assert.equal(face.status, "undeclared");
});

test("(b) a declared face with no settings file is `missing`", () => {
  const workspace = freshWorkspace("missing");
  const face = readToolFaceFace({ workspace, toolFace: "review" });
  assert.equal(face.status, "missing");
  assert.equal(face.verified, false);
  assert.deepEqual(face.effectiveRules, { allow: [], deny: [] });
});

test("(b) the `code` face declares no rule, so it reads `open` — not a broken `missing`", () => {
  const workspace = freshWorkspace("open");
  applyToolFaceSettings(workspace, "code", { log: quiet }); // writes nothing, by design
  const face = readToolFaceFace({ workspace, toolFace: "code" });
  assert.equal(face.status, "open");
  assert.equal(face.verified, false, "an open face has nothing to verify");
  assert.deepEqual(face.effectiveRules, { allow: [], deny: [] });
  assert.match(face.note, /declares no rules/);
});

test("(b) one recorded refusal promotes the face to `effective`", () => {
  const workspace = freshWorkspace("effective");
  applyToolFaceSettings(workspace, "review", { log: quiet });
  recordToolFaceDenial(workspace, { toolFace: "review", tool: "Edit", rule: "Edit", input: { file_path: "src/app.js" } });

  const face = readToolFaceFace({ workspace, toolFace: "review" });
  assert.equal(face.verified, true);
  assert.equal(face.status, "effective");
  assert.equal(face.lastDenials.length, 1);
  assert.equal(face.lastDenials[0].tool, "Edit");
  assert.equal(face.lastDenials[0].rule, "Edit");
  assert.equal(face.lastDenials[0].input.file_path, "src/app.js");
  assert.ok(face.lastDenials[0].at, "a refusal carries its timestamp");
  assert.ok(toolFaceDenialsPath(workspace).endsWith(".tool-face-denials.jsonl"));
});

test("(b) a declared rule removed from disk is `drift` — and not verified even with refusals", () => {
  const workspace = freshWorkspace("drift");
  applyToolFaceSettings(workspace, "review", { log: quiet });
  recordToolFaceDenial(workspace, { toolFace: "review", tool: "Edit", rule: "Edit" });
  // Someone rewrote the file without the deny rows (a merge, a hand edit).
  writeFileSync(toolFaceSettingsPath(workspace), `${JSON.stringify({ permissions: { allow: ["Bash(ls *)"] } }, null, 2)}\n`);

  const face = readToolFaceFace({ workspace, toolFace: "review" });
  assert.equal(face.status, "drift");
  assert.equal(face.verified, false, "a half-removed gate must not claim enforcement");
  assert.ok(face.missingRules.includes("deny:Edit"));
  assert.ok(face.missingRules.includes("deny:Bash(git push *)"));
});

test("(b) injected denial events (the runner's journal) count the same as the ledger", () => {
  const workspace = freshWorkspace("injected");
  applyToolFaceSettings(workspace, "merge", { log: quiet });
  const face = readToolFaceFace({
    workspace,
    toolFace: "merge",
    denials: [{ at: "2026-12-10T00:00:00.000Z", tool: "Write", rule: "Write" }],
  });
  assert.equal(face.status, "effective");
  assert.equal(face.lastDenials.length, 1);
});

test("(b) a corrupt settings file is `invalid`, not a silent empty face", () => {
  const workspace = freshWorkspace("invalid");
  mkdirSync(path.join(workspace, ".claude"), { recursive: true });
  writeFileSync(toolFaceSettingsPath(workspace), "{ not json");
  const broken = readToolFaceFace({ workspace, toolFace: "review" });
  assert.equal(broken.status, "invalid");
  assert.equal(broken.code, "TOOL_FACE_SETTINGS_INVALID");
  assert.equal(broken.verified, false);

  writeFileSync(toolFaceSettingsPath(workspace), JSON.stringify({ permissions: { deny: "Edit" } }));
  const shape = readToolFaceFace({ workspace, toolFace: "review" });
  assert.equal(shape.status, "invalid");
  assert.match(shape.error, /permissions\.deny must be an array of strings/);
});

test("(b) an unknown face name is reported, never thrown at the reader", () => {
  const face = readToolFaceFace({ workspace: freshWorkspace("unknown"), toolFace: "admin" });
  assert.equal(face.status, "invalid");
  assert.equal(face.code, "TOOL_FACE_UNKNOWN");
});

test("(b) the denial sample is capped and torn ledger lines are skipped", () => {
  const workspace = freshWorkspace("ledger");
  applyToolFaceSettings(workspace, "review", { log: quiet });
  for (let i = 0; i < 25; i += 1) recordToolFaceDenial(workspace, { toolFace: "review", tool: `T${i}`, rule: null });
  const face = readToolFaceFace({ workspace, toolFace: "review" });
  assert.equal(face.lastDenials.length, 20, "a sample, not a transcript");
  assert.equal(face.lastDenials.at(-1).tool, "T24", "the newest refusal is the one kept");

  const rows = parseDenialLog('{"tool":"Edit"}\n{oops\n\n{"tool":"Write"}\n');
  assert.deepEqual(rows.map((r) => r.tool), ["Edit", "Write"], "a torn line is not evidence");
});

// ── (c) D2 — what each face does to a concrete tool call ────────────────────

test("(c) review/verify deny Edit, Write, NotebookEdit and git push; reads still pass", () => {
  for (const face of ["review", "verify"]) {
    for (const tool of ["Edit", "Write", "NotebookEdit"]) {
      assert.deepEqual(evaluateToolCall(face, { tool, input: { file_path: "src/app.js" } }), { decision: "deny", rule: tool },
        `${face} must refuse ${tool}`);
    }
    assert.deepEqual(evaluateToolCall(face, { tool: "Bash", input: { command: "git push origin tide/consume2" } }),
      { decision: "deny", rule: "Bash(git push *)" });
    assert.equal(evaluateToolCall(face, { tool: "Bash", input: { command: "git push" } }).decision, "deny",
      "a bare push is the same act");
    assert.equal(evaluateToolCall(face, { tool: "Bash", input: { command: "git diff --stat HEAD~1" } }).decision, "pass",
      "reading the diff is the reviewer's whole job");
    assert.equal(evaluateToolCall(face, { tool: "Read", input: { file_path: "src/app.js" } }).decision, "pass");
  }
});

test("(c) docs may write the change tree and nothing in the source trees", () => {
  assert.deepEqual(
    evaluateToolCall("docs", { tool: "Write", input: { file_path: "openspec/changes/acp-readonly-role-tool-face/proposal.md" } }),
    { decision: "allow", rule: "Edit(openspec/changes/**)" },
  );
  assert.deepEqual(
    evaluateToolCall("docs", { tool: "Edit", input: { file_path: "openspec/changes/x/tasks.md" } }),
    { decision: "allow", rule: "Edit(openspec/changes/**)" },
  );
  for (const file of ["src/x.js", "src/app.js", "paas/lib/pack-manifest.js", "agent-runner/compose-acp.js", "lib/pack-manifest.js", "server/gateway.js"]) {
    assert.equal(evaluateToolCall("docs", { tool: "Write", input: { file_path: file } }).decision, "deny",
      `docs must refuse ${file}`);
  }
  assert.equal(evaluateToolCall("docs", { tool: "Bash", input: { command: "git push origin main" } }).decision, "deny");
});

test("(c) orchestrate cannot edit or push; merge may merge and push but not edit", () => {
  assert.equal(evaluateToolCall("orchestrate", { tool: "Edit", input: { file_path: "src/app.js" } }).decision, "deny");
  assert.equal(evaluateToolCall("orchestrate", { tool: "Bash", input: { command: "git push origin main" } }).decision, "deny");
  assert.equal(evaluateToolCall("orchestrate", { tool: "Bash", input: { command: "git log --oneline -5" } }).decision, "pass");

  assert.equal(evaluateToolCall("merge", { tool: "Edit", input: { file_path: "src/app.js" } }).decision, "deny");
  assert.equal(evaluateToolCall("merge", { tool: "Write", input: { file_path: "x" } }).decision, "deny");
  assert.deepEqual(evaluateToolCall("merge", { tool: "Bash", input: { command: "git merge --no-ff tide/x" } }),
    { decision: "allow", rule: "Bash(git merge *)" });
  assert.deepEqual(evaluateToolCall("merge", { tool: "Bash", input: { command: "git push origin main" } }),
    { decision: "allow", rule: "Bash(git push *)" });
});

test("(c) code adds no rule at all — the implementer keeps the full surface", () => {
  for (const call of [
    { tool: "Edit", input: { file_path: "src/app.js" } },
    { tool: "Write", input: { file_path: "server/x.js" } },
    { tool: "Bash", input: { command: "git push origin main" } },
    { tool: "Bash", input: { command: "npm test" } },
  ]) {
    assert.deepEqual(evaluateToolCall("code", call), { decision: "pass", rule: null });
  }
});

test("(c) the prefix match is literal — the documented D4 gap, not a hidden sandbox", () => {
  // Settings cannot stop a chained command or a shell redirect. The API says so
  // instead of pretending: credentials/worktree layers own that half.
  assert.equal(evaluateToolCall("review", { tool: "Bash", input: { command: "cd /tmp && git push origin main" } }).decision, "pass");
  assert.equal(evaluateToolCall("review", { tool: "Bash", input: { command: "echo hi > src/x.js" } }).decision, "pass");
  assert.equal(evaluateToolCall("review", { tool: "Bash", input: { command: "git pushd" } }).decision, "pass",
    "a longer word is not a push");
});

// ── (d) 2.2 — the fail-loud gate, judged on fake catalog records ────────────

test("(d) a fake harness without toolSettings refuses a declared face", () => {
  assert.throws(
    () => assertToolFaceSupported({ toolFace: "review", harnessName: "fake-acp", record: { execute: { toolSettings: false } } }),
    (err) => err.code === "TOOL_FACE_UNSUPPORTED"
      && err.harness === "fake-acp"
      && err.toolFace === "review"
      && /resources\.toolFace/.test(err.message)
      && /does not read \.claude\/settings\.json/.test(err.message),
  );
  // A record that never mentions the field is the same refusal: absent must not
  // read as "supported".
  assert.throws(
    () => assertToolFaceSupported({ toolFace: "review", harnessName: "silent-acp", record: { execute: { layout: "x" } } }),
    (err) => err.code === "TOOL_FACE_UNSUPPORTED" && err.reason === "no_tool_settings_channel",
  );
});

test("(d) no declaration is legacy: the gate passes and writes nothing", () => {
  assert.equal(assertToolFaceSupported({ toolFace: null, harnessName: "anything", record: null }), null);
  assert.equal(assertToolFaceSupported({ harnessName: "anything" }), null);
});

test("(d) a settings-reading harness still needs a layout to land them in", () => {
  const ok = assertToolFaceSupported({
    toolFace: "review",
    harnessName: "claude-code",
    record: { execute: { toolSettings: true, layout: "claude-code" } },
    layout: "claude-code",
  });
  assert.deepEqual(ok, { toolFace: "review", harness: "claude-code" });
  assert.throws(
    () => assertToolFaceSupported({
      toolFace: "review",
      harnessName: "layoutless",
      record: { execute: { toolSettings: true } },
      layout: null,
    }),
    (err) => err.code === "TOOL_FACE_UNSUPPORTED" && err.reason === "no_layout",
  );
});

// ── (e) small shared pieces ─────────────────────────────────────────────────

test("(e) rulesOnDisk/parseSettingsText/missingRules speak the writer's error vocabulary", () => {
  assert.throws(() => parseSettingsText("[]"), (err) => err.code === "TOOL_FACE_SETTINGS_INVALID");
  assert.throws(() => rulesOnDisk({ permissions: { allow: [1] } }), (err) => /permissions\.allow/.test(err.message));
  assert.deepEqual(rulesOnDisk({}), { allow: [], deny: [] }, "absent permissions = nothing declared");
  assert.deepEqual(
    missingRules({ allow: ["A"], deny: ["B", "C"] }, { allow: ["A", "extra"], deny: ["B"] }),
    ["deny:C"],
    "extras on disk are co-ownership; a missing deny is drift",
  );
});
