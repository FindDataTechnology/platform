#!/usr/bin/env node
// ── Per-role built-in tool face tests (acp-readonly-role-tool-face 1.1–2.3) ──
//
// Pins the four pieces of the declaration:
//   1.1  `resources.toolFace` is accepted by the manifest validator, enum only;
//   2.1  the face materializes as `.claude/settings.json` permissions in the
//        ACP workspace (merged, idempotent, legacy writes nothing);
//   2.2  the harness capability gate — a face on a harness without
//        `execute.toolSettings: true` refuses with TOOL_FACE_UNSUPPORTED.
//   2.3  the materializer hands back the READ face over the file it wrote
//        (the pure read-face cases live in scripts/test-claude-settings.mjs,
//        which needs no node_modules).
//   +    tide-role-write-face-lockdown D4: the two shell-hygiene rows
//        (`Bash(git commit *)`, `Bash(tee *)`) ride review/verify only, add no
//        allow rows, and leak into no other face. They are hygiene, NOT a
//        write-face boundary — the judge is the per-round worktree probe
//        (spec `acp-tool-permission-policy`); a prefix rule cannot express
//        `echo x > f` / `python -c "open(...,'w')"`.
//
//   node --test scripts/test-tool-face.mjs

import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

const tmpRoot = mkdtempSync(path.join(tmpdir(), "tool-face-"));
// Importing agent-serving pulls in paths.js; pin the writable state under the
// test tmp dir so the suite never warns about (or writes to) the repo root.
process.env.PLATFORM_DATA_DIR = tmpRoot;
test.after(() => rmSync(tmpRoot, { recursive: true, force: true }));

const { validatePackManifest, RESOURCE_TOOL_FACES } = await import("../lib/pack-manifest.js");
const { composeDescriptor } = await import("../lib/agent-serving.js");
const { materializeAcpWorkspace } = await import("../agent-runner/compose-acp.js");
const { toolFaceRules, TOOL_FACE_NAMES } = await import("../agent-runner/harness/acp-config-dir.js");
const { evaluateToolCall } = await import("../claude/settings.js");

const quiet = { log() {}, warn() {}, error() {}, info() {} };

const BASE_MANIFEST = {
  name: "tool-face-pack",
  description: "probe",
  agents: [{ id: "reviewer", name: "Reviewer", persona: "你是审阅者。" }],
};

function manifestWith(resources) {
  return { ...BASE_MANIFEST, agents: [{ ...BASE_MANIFEST.agents[0], resources }] };
}

function entryFixture(metadata = {}) {
  return {
    path: "/packs/p1/reviewer",
    name: "Probe Agent",
    metadata: {
      packId: "p1",
      persona: "你是探针代理。",
      skills: [],
      ...metadata,
    },
  };
}

// ── (a) the rules table ─────────────────────────────────────────────────────

test("(a) toolFaceRules('review') denies Edit/Write — read-only roles cannot edit the tree", () => {
  const rules = toolFaceRules("review");
  assert.ok(rules.deny.includes("Edit"), "review must deny Edit");
  assert.ok(rules.deny.includes("Write"), "review must deny Write");
  assert.ok(rules.deny.includes("NotebookEdit"), "review must deny NotebookEdit");
  assert.ok(rules.deny.includes("Bash(git push *)"), "review must deny pushing");
  // D4 hygiene rows (tide-role-write-face-lockdown): fewer slips, not a boundary.
  assert.ok(rules.deny.includes("Bash(git commit *)"), "review must deny committing");
  assert.ok(rules.deny.includes("Bash(tee *)"), "review must deny tee");
  assert.deepEqual(rules.allow, [], "review adds no allow rows");
});

test("(a) the shell-hygiene rows stay on review/verify; no other face inherits them", () => {
  const hygiene = ["Bash(git commit *)", "Bash(tee *)"];
  for (const id of ["review", "verify"]) {
    const rules = toolFaceRules(id);
    for (const r of hygiene) assert.ok(rules.deny.includes(r), `${id} must carry hygiene row ${r}`);
    assert.deepEqual(rules.allow, [], `${id} gains no allow row from hygiene`);
  }
  // A hygiene row leaking into `code` would be the "tool face is a boundary"
  // misreading in reverse: implementers must keep commit/tee.
  for (const id of ["orchestrate", "docs", "code", "merge"]) {
    const rules = toolFaceRules(id);
    for (const r of hygiene) assert.ok(!rules.deny.includes(r), `${id} must NOT inherit hygiene row ${r}`);
  }
  // Prefix rules cannot express the write forms this change actually fears
  // (`echo x > f`, `python -c "open(...,'w')"`), so the exact face is pinned
  // here to keep it from growing a row that pretends to be a boundary: the
  // judge is the collector's per-round worktree probe (spec
  // `acp-tool-permission-policy`), and this table must stay honest about it.
  const expected = ["Edit", "Write", "NotebookEdit", "Bash(git push *)", "Bash(git commit *)", "Bash(tee *)"];
  for (const id of ["review", "verify"]) {
    assert.deepEqual(toolFaceRules(id), { allow: [], deny: expected },
      `${id}: exact read-only face — three edit denies, three shell-hygiene denies, no allow`);
  }
});

test("(a) the hygiene rows actually fire in the matcher — and do NOT pretend to stop a shell write", () => {
  // The table carrying a string is not evidence: the judge is `evaluateToolCall`.
  // Assert the two rows deny in the matcher, so a matcher that stopped honoring
  // the `Bash(<prefix> *)` form could not leave this suite green.
  const bash = (face, command) => evaluateToolCall(face, { tool: "Bash", input: { command } });
  for (const face of ["review", "verify"]) {
    for (const command of ["git commit -m \"wip\"", "git commit", "git commit --amend", "tee notes/r.md", "tee -a f"]) {
      assert.deepEqual(bash(face, command), { decision: "deny", rule: command.startsWith("git commit") ? "Bash(git commit *)" : "Bash(tee *)" },
        `${face} must refuse \`${command}\``);
    }
    // The honesty half (D4): these are HYGIENE, not a boundary. The write forms
    // this change actually fears have no deniable prefix, so they must still be
    // `pass` — a green row here must never be read as "review cannot write".
    for (const command of ["echo x >> src/app.py", "cat > notes/r.md <<'EOF'", "python -c \"open('src/app.py','w')\"", "sh -c 'echo x > f'"]) {
      assert.deepEqual(bash(face, command), { decision: "pass", rule: null },
        `${face}: \`${command}\` must stay pass — the tool face is not a write-face boundary`);
    }
  }
  // Implementers keep both: a leak would silently turn `code` into a read-only lane.
  for (const command of ["git commit -m ok", "tee log.txt"]) {
    assert.deepEqual(bash("code", command), { decision: "pass", rule: null }, `code must keep \`${command}\``);
  }
});

test("(a) the six faces match design D2 exactly and verify mirrors review", () => {
  // orchestrate keeps the pre-hygiene face on purpose: the D4 shell rows are
  // review/verify-only and must not leak into any other lane.
  assert.deepEqual(toolFaceRules("orchestrate"), {
    allow: [],
    deny: ["Edit", "Write", "NotebookEdit", "Bash(git push *)"],
  });
  assert.deepEqual(toolFaceRules("docs"), {
    allow: ["Edit(openspec/changes/**)"],
    deny: ["Edit(src/**)", "Edit(paas/**)", "Edit(agent-runner/**)", "Edit(lib/**)", "Edit(server/**)", "Bash(git push *)"],
  });
  assert.deepEqual(toolFaceRules("code"), { allow: [], deny: [] }, "code adds no restriction");
  assert.deepEqual(toolFaceRules("verify"), toolFaceRules("review"), "verify is read-only like review");
  assert.deepEqual(toolFaceRules("merge"), {
    allow: ["Bash(git merge *)", "Bash(git push *)"],
    deny: ["Edit", "Write", "NotebookEdit"],
  });
  assert.throws(() => toolFaceRules("nonsense"), (err) => err.code === "TOOL_FACE_UNKNOWN");
  assert.throws(() => toolFaceRules("__proto__"), (err) => err.code === "TOOL_FACE_UNKNOWN",
    "prototype names are not faces");
});

test("(a) the manifest enum and the harness rules table are one closed set", () => {
  assert.deepEqual([...TOOL_FACE_NAMES].sort(), [...RESOURCE_TOOL_FACES].sort(),
    "lib/pack-manifest.js RESOURCE_TOOL_FACES and acp-config-dir TOOL_FACE_RULES must not drift");
});

// ── (b) manifest validation ─────────────────────────────────────────────────

test("(b) resources.toolFace:'review' passes; unknown/non-string/empty fails naming the agent", () => {
  assert.deepEqual(validatePackManifest(manifestWith({ toolFace: "review" })), []);

  for (const bad of ["nonsense", "", 42, null, "REVIEW"]) {
    const errs = validatePackManifest(manifestWith({ toolFace: bad }));
    const hit = errs.find((e) => e.error === "agent resources.toolFace must be one of orchestrate|docs|code|review|verify|merge");
    assert.ok(hit, `toolFace=${JSON.stringify(bad)} must be refused; got ${JSON.stringify(errs)}`);
    assert.equal(hit.entry, "agents[0]", "the refusal names the agent slot");
  }
});

test("(b) resources.toolFace no longer trips the unknown-dimension check; real strangers still do", () => {
  const ok = manifestWith({ toolFace: "merge" });
  assert.ok(!validatePackManifest(ok).some((e) => /unknown dimension/.test(e.error)));
  const stranger = manifestWith({ tools: [] });
  assert.ok(validatePackManifest(stranger).some((e) => /unknown dimension 'tools'/.test(e.error)),
    "only the declared dimensions are allowed");
});

// ── (c) descriptor pass-through + materialization ────────────────────────────

test("(c) composeDescriptor carries resources.toolFace without touching the serving face", () => {
  const descriptor = composeDescriptor({
    packId: "p1",
    version: 1,
    manifest: { name: "tool-face-pack", agents: [] },
    agent: manifestWith({ toolFace: "review" }).agents[0],
    skillPaths: [],
  });
  assert.equal(descriptor.toolFace, "review", "the role face rides the descriptor");
  assert.equal(descriptor.tool_face, undefined, "serving.toolFace stays a separate axis");
});

test("(c) the composed descriptor is the shape the materializer actually consumes", () => {
  const root = mkdtempSync(path.join(tmpRoot, "composed-"));
  const agent = manifestWith({ toolFace: "review" }).agents[0];
  const descriptor = composeDescriptor({
    packId: "p1",
    version: 1,
    manifest: { name: "tool-face-pack", agents: [] },
    agent,
    skillPaths: [],
  });
  const spec = materializeAcpWorkspace({
    homeRoot: root,
    agentKey: "composed",
    entry: { path: "/packs/p1/reviewer", name: "Reviewer", metadata: descriptor },
    skillContents: {},
    harnessName: "acp-claude-code",
    log: quiet,
  });
  const settings = JSON.parse(readFileSync(path.join(spec.workspace, ".claude", "settings.json"), "utf8"));
  assert.ok(settings.permissions.deny.includes("Edit") && settings.permissions.deny.includes("Write"),
    "the composeDescriptor → entry.metadata → materializer path carries the face end to end");
});

test("(c) a review descriptor writes permissions.deny in the ACP workspace; legacy writes nothing", () => {
  const root = mkdtempSync(path.join(tmpRoot, "mat-"));
  const spec = materializeAcpWorkspace({
    homeRoot: root,
    agentKey: "reviewer",
    entry: entryFixture({ resources: { toolFace: "review" } }),
    skillContents: {},
    harnessName: "acp-claude-code",
    log: quiet,
  });
  const file = path.join(spec.workspace, ".claude", "settings.json");
  assert.ok(existsSync(file), "the face must land on the harness's own settings channel");
  const settings = JSON.parse(readFileSync(file, "utf8"));
  assert.ok(settings.permissions.deny.includes("Edit"), "Edit denied");
  assert.ok(settings.permissions.deny.includes("Write"), "Write denied");

  // Idempotent: a second materialization of the same face is byte-identical.
  const before = readFileSync(file, "utf8");
  materializeAcpWorkspace({
    homeRoot: root,
    agentKey: "reviewer",
    entry: entryFixture({ resources: { toolFace: "review" } }),
    skillContents: {},
    harnessName: "acp-claude-code",
    log: quiet,
  });
  assert.equal(readFileSync(file, "utf8"), before, "unchanged settings must not be rewritten differently");

  // Legacy: no declaration ⇒ no settings file at all.
  const legacy = materializeAcpWorkspace({
    homeRoot: root,
    agentKey: "legacy",
    entry: entryFixture(),
    skillContents: {},
    harnessName: "acp-claude-code",
    log: quiet,
  });
  assert.ok(!existsSync(path.join(legacy.workspace, ".claude", "settings.json")),
    "a descriptor without toolFace must not gain a permissions file");
});

test("(c) the writer preserves unrelated keys and merges into existing permissions", () => {
  const root = mkdtempSync(path.join(tmpRoot, "merge-"));
  const workspace = path.join(root, "ws", "docs");
  mkdirSync(path.join(workspace, ".claude"), { recursive: true });
  writeFileSync(
    path.join(workspace, ".claude", "settings.json"),
    `${JSON.stringify({ model: "claude-x", permissions: { allow: ["Bash(ls *)"], other: true } }, null, 2)}\n`,
  );
  materializeAcpWorkspace({
    homeRoot: root,
    agentKey: "docs",
    entry: entryFixture({ resources: { toolFace: "docs" } }),
    skillContents: {},
    harnessName: "acp-claude-code",
    log: quiet,
  });
  const settings = JSON.parse(readFileSync(path.join(workspace, ".claude", "settings.json"), "utf8"));
  assert.equal(settings.model, "claude-x", "non-permission keys survive");
  assert.deepEqual(settings.permissions.allow, ["Bash(ls *)", "Edit(openspec/changes/**)"],
    "existing allow rows are kept and the docs row appended");
  assert.equal(settings.permissions.other, true, "other permission keys survive");
  assert.deepEqual(settings.permissions.deny, ["Edit(src/**)", "Edit(paas/**)", "Edit(agent-runner/**)", "Edit(lib/**)", "Edit(server/**)", "Bash(git push *)"]);
});

// ── (d) the harness capability gate ─────────────────────────────────────────

test("(d) toolFace on a harness without execute.toolSettings throws TOOL_FACE_UNSUPPORTED", () => {
  const root = mkdtempSync(path.join(tmpRoot, "unsupported-"));
  assert.throws(
    () => materializeAcpWorkspace({
      homeRoot: root,
      agentKey: "codex-reviewer",
      entry: entryFixture({ resources: { toolFace: "review" } }),
      skillContents: {},
      harnessName: "codex", // real catalog record: ACP execute, but no .claude settings
      log: quiet,
    }),
    (err) => err.code === "TOOL_FACE_UNSUPPORTED"
      && /resources\.toolFace/.test(err.message)
      && /codex/.test(err.message),
    "a face the harness cannot enforce must fail loud, never serve silently",
  );
  assert.ok(!existsSync(path.join(root, "ws", "codex-reviewer", ".claude", "settings.json")),
    "nothing was pretended before the refusal");
});

test("(d) claude-code declares the settings channel; harnesses without it do not gate by accident", async () => {
  const { getHarness } = await import("../lib/harness-catalog.js");
  assert.equal(getHarness("claude-code").execute.toolSettings, true);
  assert.equal(getHarness("acp-claude-code").execute.toolSettings, true, "runner aliases resolve to the same record");
  for (const id of ["dsh", "codex", "cursor", "gemini-cli", "qwen", "opencode", "qoder", "pi", "hermes", "kimi", "doubao"]) {
    const rec = getHarness(id);
    assert.notEqual(rec?.execute?.toolSettings, true, `${id} must not claim a .claude/settings.json channel`);
  }
});

// ── (e) 2.3 — the read face the materializer returns ────────────────────────

test("(e) a materialized review role reads back as `unverified`, never `effective`", () => {
  const root = mkdtempSync(path.join(tmpRoot, "readface-"));
  const spec = materializeAcpWorkspace({
    homeRoot: root,
    agentKey: "reviewer-readface",
    entry: entryFixture({ resources: { toolFace: "review" } }),
    skillContents: {},
    harnessName: "acp-claude-code",
    log: quiet,
  });
  assert.equal(spec.toolFace.toolFace, "review", "the declared face is reported");
  assert.equal(spec.toolFace.toolSettingsPath, path.join(spec.workspace, ".claude", "settings.json"),
    "the read face names the file the harness will read");
  assert.deepEqual(spec.toolFace.effectiveRules.deny, ["Edit", "Write", "NotebookEdit", "Bash(git push *)", "Bash(git commit *)", "Bash(tee *)"]);
  assert.deepEqual(spec.toolFace.lastDenials, [], "nothing has been refused yet");
  assert.equal(spec.toolFace.verified, false, "written ≠ enforced");
  assert.equal(spec.toolFace.status, "unverified", "the read face must not claim `effective` before a refusal");

  // Legacy: no declaration ⇒ no face object at all (the old return shape, plus null).
  const legacy = materializeAcpWorkspace({
    homeRoot: root,
    agentKey: "legacy-readface",
    entry: entryFixture(),
    skillContents: {},
    harnessName: "acp-claude-code",
    log: quiet,
  });
  assert.equal(legacy.toolFace, null);
});
