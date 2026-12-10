// ── facet init 2.x / 3.x: session → drafts → validate → write ───────────────
//
//   node --test openspec/changes/facet-init-pack-factory/init-drafts.test.mjs
//
// Pins the drafting half of `facet init` (tasks 2.1 / 2.2 / 3.1 / 3.2):
//   · 2.1 the prompt carries the REMOTE baseline facts, the anti-duplicate list
//     and the WIP cap — the only things the session is allowed to believe.
//   · 2.2 one JSON envelope → one blueprint draft + a batch of change drafts;
//     every malformed answer is refused BY NAME (path traversal included).
//   · 3.1 nothing is written unless `openspec validate --strict` says pass for
//     EVERY change AND the existing blueprint chain is green. "unknown" (CLI
//     absent / timeout / not JSON) blocks exactly like a fail.
//   · 3.2 the only write is --out, in the openspec layout, never a clobber
//     without --force, and no approve/cast/publish path is reachable.
//
// The mocks pin the contract; the real-git + real-exec cases pin that the
// contract survives contact with an actual repository, an actual filesystem and
// an actual `openspec` binary on PATH — a mock can only prove it agrees with
// itself.

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";

const CLI = path.join(import.meta.dirname, "../../../facet/cli/facet.js");
const mod = await import(pathToFileURL(CLI).href);
const {
  initRun,
  parseInitDrafts,
  buildInitDraftPrompt,
  initNameCollisions,
  foldInitVerdicts,
  writeInitDrafts,
  initDraftFiles,
  FACTORY_PACKS,
} = mod;

const SHA = "0123456789abcdef0123456789abcdef01234567";
const PACK_ID = FACTORY_PACKS.tide.packId;
const silent = () => {};
const installed = async () => [{ packId: PACK_ID, version: "7", target: "claude-code", scope: "用户级" }];

const tmp = (tag) => fs.mkdtempSync(path.join(os.tmpdir(), `facet-init-drafts-${tag}-`));
const write = (file, body) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, body);
};
const listTree = (dir) => {
  const out = [];
  const walk = (d) => {
    for (const entry of fs.readdirSync(d, { withFileTypes: true })) {
      const full = path.join(d, entry.name);
      if (entry.isDirectory()) walk(full);
      else out.push(path.relative(dir, full));
    }
  };
  if (fs.existsSync(dir)) walk(dir);
  return out.sort();
};

// ── fixtures ────────────────────────────────────────────────────────────────

const PROPOSAL = "# Proposal\n\n## Why\n远端 main 上有一个真缺口。\n\n## What Changes\n- 补上它\n";
const TASKS = "# Tasks\n\n## 1. 缺口\n\n- [ ] 1.1 补上它\n";
const SPEC = [
  "# Spec Delta",
  "",
  "## ADDED Requirements",
  "",
  "### Requirement: 缺口被补上",
  "",
  "系统 SHALL 把缺口补上。",
  "",
  "#### Scenario: 补上之后",
  "",
  "- **WHEN** 跑一次",
  "- **THEN** 缺口不在了",
  "",
].join("\n");

const BLUEPRINT = {
  boundary: { name: "缺口补齐", oneLine: "把远端 main 上的缺口补上", outOfScope: "不改现役团队" },
  dataSources: [{ ref: "github" }],
  board: [],
  acceptance: [{ id: "a1", kind: "report-landed", target: "补齐报告" }],
};

const envelope = (overrides = {}) => ({
  blueprint: BLUEPRINT,
  changes: [{ name: "add-alpha", files: { "proposal.md": PROPOSAL, "tasks.md": TASKS, "specs/alpha/spec.md": SPEC } }],
  ...overrides,
});
const answer = (doc) => "```json\n" + JSON.stringify(doc, null, 2) + "\n```";

function mockGit({ sha = SHA, paths = [], probe = "true\n/tmp/mock-repo" } = {}) {
  const calls = [];
  const runGit = async (args) => {
    calls.push(args);
    const cmd = args[0];
    if (cmd === "rev-parse" && args[1] === "--is-inside-work-tree") return { code: 0, stdout: `${probe}\n`, stderr: "" };
    if (cmd === "fetch") return { code: 0, stdout: "", stderr: "" };
    if (cmd === "rev-parse") return { code: 0, stdout: `${sha}\n`, stderr: "" };
    if (cmd === "log") return { code: 0, stdout: "2026-12-01T10:00:00+08:00\u0000feat: baseline\n", stderr: "" };
    if (cmd === "ls-tree") return { code: 0, stdout: `${paths.join("\u0000")}\u0000`, stderr: "" };
    throw new Error(`unexpected git call: ${args.join(" ")}`);
  };
  return { calls, runGit };
}

const OK_BLUEPRINT = async () => ({ ok: true, errors: [] });
const PASS = async () => ({ status: "pass" });

// ── 2.1: the prompt is the session's whole world ────────────────────────────

test("prompt: carries the remote baseline, the anti-duplicate list and the WIP cap", () => {
  const prompt = buildInitDraftPrompt({
    goal: "把 facet init 的起草接通",
    baseline: { ref: "origin/main", sha: SHA, committedAt: "2026-12-01T10:00:00+08:00" },
    scan: {
      fileCount: 42,
      roots: [{ root: "openspec", changes: ["add-x"], archived: ["old-y"], specs: ["alpha", "beta"] }],
    },
    factory: "tide",
  });
  assert.match(prompt, /把 facet init 的起草接通/, "the goal is the actual instruction");
  assert.match(prompt, new RegExp(SHA), "the baseline commit is named");
  assert.match(prompt, /42/, "the file count is named");
  assert.match(prompt, /已有 changes：add-x/, "existing changes are named so duplicates are avoidable");
  assert.match(prompt, /已归档：old-y/, "archived changes are named too");
  assert.match(prompt, /tide proposer/, "the tide grade states its discipline");
  assert.match(prompt, /一次最多 6 个/, "the WIP cap is stated");
  assert.match(prompt, /远端 main 为真相/, "D2 is restated as a rule");
  assert.match(prompt, /不批准、不铸造、不发布、不实例化/, "draft-only is a rule, not a hope");
  assert.match(prompt, /"blueprint"/, "the envelope's key is pinned");
  assert.match(prompt, /specs\/<capability>\/spec\.md/, "the required spec delta path is pinned");
  assert.match(prompt, /openspec validate --strict/, "the gate is announced up front");

  const plain = buildInitDraftPrompt({ goal: "g", baseline: { sha: SHA }, scan: { fileCount: 0, roots: [] }, factory: "default" });
  assert.doesNotMatch(plain, /tide proposer/, "the default grade carries no proposer discipline");
  assert.match(plain, /已有 changes：（无）/);
});

// ── 2.2: the envelope → drafts, and every refusal names the offender ────────

test("parse: fenced envelope, bare envelope and prose-wrapped envelope all parse", () => {
  for (const text of [
    answer(envelope()),
    JSON.stringify(envelope()),
    `好的，产物如下：\n${JSON.stringify(envelope())}\n以上。`,
  ]) {
    const parsed = parseInitDrafts(text);
    assert.deepEqual(parsed.blueprint, BLUEPRINT);
    assert.equal(parsed.changes.length, 1);
    assert.equal(parsed.changes[0].name, "add-alpha");
    assert.deepEqual(parsed.changes[0].files.map((f) => f.path).sort(), ["proposal.md", "specs/alpha/spec.md", "tasks.md"]);
  }
});

test("parse: content is kept verbatim (the bytes judged are the bytes written)", () => {
  const noNewline = "# Proposal\n\n## Why\nx\n\n## What Changes\n- y"; // no trailing newline
  const parsed = parseInitDrafts(JSON.stringify({ blueprint: BLUEPRINT, changes: [{ name: "add-a", files: { "proposal.md": noNewline, "tasks.md": TASKS, "specs/a/spec.md": SPEC } }] }));
  assert.equal(parsed.changes[0].files.find((f) => f.path === "proposal.md").content, `${noNewline}\n`, "a missing final newline is added, nothing else changes");
});

test("parse: braces and quotes inside prose do not end the object early", () => {
  const tricky = { ...BLUEPRINT, boundary: { ...BLUEPRINT.boundary, outOfScope: '别碰 `{a: 1}` 和 "引号" { }' } };
  const parsed = parseInitDrafts(`x${JSON.stringify({ blueprint: tricky, changes: envelope().changes })}y`);
  assert.equal(parsed.blueprint.boundary.outOfScope, tricky.boundary.outOfScope);
});

test("parse: refusals name what is wrong", () => {
  const cases = [
    ["我不知道", /没有 JSON 对象/],
    ['{"blueprint": {', /括号不配对/],
    ['{"blueprint": nope, "changes": []}', /不是合法 JSON/],
    ['{"changes": []}', /缺 blueprint/],
    ['{"blueprint": {}}', /缺 changes/],
    ['{"blueprint": {}, "changes": []}', /空批次/],
    [JSON.stringify({ blueprint: {}, changes: [{ name: "Add_X", files: {} }] }), /不是 kebab-case/],
    [JSON.stringify({ blueprint: {}, changes: [{ name: "add-a", files: {} }] }), /files 为空/],
    [JSON.stringify({ blueprint: {}, changes: [{ name: "add-a", files: { "proposal.md": PROPOSAL } }] }), /缺 tasks\.md/],
    [JSON.stringify({ blueprint: {}, changes: [{ name: "add-a", files: { "proposal.md": PROPOSAL, "tasks.md": TASKS } }] }), /缺 specs\/<capability>\/spec\.md/],
    [JSON.stringify({ blueprint: {}, changes: [{ name: "add-a", files: { "proposal.md": "", "tasks.md": TASKS, "specs/a/spec.md": SPEC } }] }), /内容为空/],
    [
      JSON.stringify({ blueprint: {}, changes: [{ name: "add-a", files: { "proposal.md": PROPOSAL, "tasks.md": TASKS, "specs/a/spec.md": SPEC } }, { name: "add-a", files: {} }] }),
      /重名/,
    ],
  ];
  for (const [text, re] of cases) assert.throws(() => parseInitDrafts(text), re, text.slice(0, 60));
});

test("parse: a model-authored path cannot escape the change dir", () => {
  const files = { "proposal.md": PROPOSAL, "tasks.md": TASKS, "specs/a/spec.md": SPEC };
  for (const bad of ["../evil.md", "/etc/passwd", "specs/../../x.md", "C:/x.md", "specs\\a\\spec.md", "./proposal.md"]) {
    assert.throws(
      () => parseInitDrafts(JSON.stringify({ blueprint: {}, changes: [{ name: "add-a", files: { ...files, [bad]: "x" } }] })),
      /不可写/,
      bad,
    );
  }
});

// ── cross-checks that are pure too ──────────────────────────────────────────

test("collisions: live and archived names at the baseline both count", () => {
  const scan = { roots: [{ root: "openspec", changes: ["add-x"], archived: ["old-y"], specs: [] }] };
  assert.deepEqual(initNameCollisions([{ name: "add-x" }, { name: "old-y" }, { name: "add-z" }], scan), ["add-x", "old-y"]);
  assert.deepEqual(initNameCollisions([{ name: "add-z" }], { roots: [] }), []);
});

test("verdicts: only an explicit pass delivers; unknown blocks like fail", () => {
  assert.deepEqual(foldInitVerdicts({ changeVerdicts: [{ name: "a", status: "pass" }] }), { ok: true, blockers: [] });

  const failed = foldInitVerdicts({ changeVerdicts: [{ name: "a", status: "fail", reason: "boom" }] });
  assert.equal(failed.ok, false);
  assert.match(failed.blockers[0], /change a：openspec --strict 未过——boom/);

  const unknown = foldInitVerdicts({ changeVerdicts: [{ name: "a", status: "unknown", reason: "CLI 缺失" }] });
  assert.equal(unknown.ok, false, "未判定 is not 绿");
  assert.match(unknown.blockers[0], /未判定/);

  const bp = foldInitVerdicts({ blueprintErrors: [{ entry: "dataSources[0].ref", error: "no endpoints" }] });
  assert.equal(bp.ok, false);
  assert.match(bp.blockers[0], /蓝图 dataSources\[0\]\.ref: no endpoints/);
});

// ── 3.2: the writer is the only place drafts land ───────────────────────────

test("write: openspec layout, all-or-nothing on collisions, --force to overwrite", async () => {
  const out = path.join(tmp("write"), "drafts");
  const changes = parseInitDrafts(answer(envelope())).changes;
  const written = await writeInitDrafts({ out, blueprint: BLUEPRINT, changes, created: "2026-12-10" });
  assert.deepEqual(written.sort(), [
    "blueprint.json",
    "changes/add-alpha/.openspec.yaml",
    "changes/add-alpha/proposal.md",
    "changes/add-alpha/specs/alpha/spec.md",
    "changes/add-alpha/tasks.md",
  ]);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(out, "blueprint.json"), "utf8")), BLUEPRINT);
  assert.equal(fs.readFileSync(path.join(out, "changes/add-alpha/proposal.md"), "utf8"), PROPOSAL);
  assert.match(fs.readFileSync(path.join(out, "changes/add-alpha/.openspec.yaml"), "utf8"), /schema: spec-driven\ncreated: 2026-12-10/);

  // A second run must not silently clobber a draft someone may have edited.
  await assert.rejects(writeInitDrafts({ out, blueprint: BLUEPRINT, changes }), /草稿已存在/);
  assert.equal(fs.readFileSync(path.join(out, "changes/add-alpha/proposal.md"), "utf8"), PROPOSAL);
  const forced = await writeInitDrafts({ out, blueprint: { ...BLUEPRINT, board: [{ id: "b" }] }, changes, force: true });
  assert.equal(forced.length, 5);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(out, "blueprint.json"), "utf8")).board, [{ id: "b" }]);
});

test("write: the whole target set is checked before the first byte is written", async () => {
  const out = tmp("write-atomic");
  write(path.join(out, "changes/add-alpha/tasks.md"), "KEEP\n");
  await assert.rejects(writeInitDrafts({ out, blueprint: BLUEPRINT, changes: parseInitDrafts(answer(envelope())).changes }), /草稿已存在/);
  assert.equal(fs.readFileSync(path.join(out, "changes/add-alpha/tasks.md"), "utf8"), "KEEP\n");
  assert.equal(fs.existsSync(path.join(out, "blueprint.json")), false, "no partial pool");
  assert.equal(fs.existsSync(path.join(out, "changes/add-alpha/proposal.md")), false, "no partial pool");
});

test("draft files: .openspec.yaml first, then the authored files sorted", () => {
  const files = initDraftFiles({ blueprint: BLUEPRINT, changes: parseInitDrafts(answer(envelope())).changes, created: "2026-12-10" });
  assert.deepEqual(files.map((f) => f.path), [
    "blueprint.json",
    "changes/add-alpha/.openspec.yaml",
    "changes/add-alpha/proposal.md",
    "changes/add-alpha/specs/alpha/spec.md",
    "changes/add-alpha/tasks.md",
  ]);
});

// ── 3.1 / 3.2 end-to-end: initRun with the seams doubled ────────────────────

async function runInit({ draft = async () => ({ text: answer(envelope()), stopReason: "end_turn" }), openspecValidate = PASS, validateBlueprint = OK_BLUEPRINT, opts = {}, git = {}, deps = {} } = {}) {
  const repo = path.join(tmp("repo"), "repo");
  fs.mkdirSync(repo, { recursive: true });
  const out = path.join(path.dirname(repo), "drafts");
  const { runGit, calls } = mockGit(git);
  const seen = { prompts: [], stagedRoots: [], changeIds: [] };
  const report = await initRun(
    { repo, factory: "tide", goal: "补缺口", out, ...opts },
    {
      runGit,
      log: silent,
      loadInstalled: installed,
      draft: async (args) => {
        seen.prompts.push(args.prompt);
        return draft(args);
      },
      openspecValidate: async (args) => {
        seen.stagedRoots.push(args.root);
        seen.changeIds.push(args.changeId);
        return openspecValidate(args);
      },
      validateBlueprint,
      ...deps,
    },
  );
  return { report, repo, out, calls, seen };
}

test("draft run: green drafts land in --out, the stage is cleaned, the repo is untouched", async () => {
  const { report, repo, out, seen } = await runInit();

  assert.deepEqual(report.drafted.sort(), [
    "blueprint.json",
    "changes/add-alpha/.openspec.yaml",
    "changes/add-alpha/proposal.md",
    "changes/add-alpha/specs/alpha/spec.md",
    "changes/add-alpha/tasks.md",
  ]);
  assert.deepEqual(listTree(out), report.drafted.sort(), "the pool holds exactly what the report claims, nothing else");
  assert.equal(fs.readFileSync(path.join(out, "changes/add-alpha/specs/alpha/spec.md"), "utf8"), SPEC);
  assert.deepEqual(report.drafts.changes, [{ name: "add-alpha", valid: true, strict: true }]);
  assert.equal(report.drafts.blueprint.assertions, 1);
  assert.equal(report.drafts.landed, false, "3.2: drafts only");
  assert.match(report.notes.join("\n"), /只写草稿/);

  assert.equal(seen.prompts.length, 1);
  assert.match(seen.prompts[0], /补缺口/, "the session was actually asked for this goal");
  assert.deepEqual(seen.changeIds, ["add-alpha"]);
  assert.equal(fs.existsSync(seen.stagedRoots[0]), false, "the throwaway openspec project is removed");
  assert.deepEqual(fs.readdirSync(repo), [], "the target repo gained nothing — not even a lock file");
});

test("draft run: a failing blueprint throws with the chain's own finding, and writes nothing", async () => {
  const repo = path.join(tmp("bp-fail"), "repo");
  fs.mkdirSync(repo, { recursive: true });
  const out = path.join(path.dirname(repo), "drafts");
  await assert.rejects(
    initRun(
      { repo, factory: "tide", goal: "g", out },
      {
        runGit: mockGit().runGit,
        log: silent,
        loadInstalled: installed,
        draft: async () => ({ text: answer(envelope()) }),
        validateBlueprint: async () => ({ ok: false, errors: [{ entry: "boundary.name", error: "must not be empty" }] }),
        openspecValidate: PASS,
      },
    ),
    (e) => /草稿未过校验链/.test(e.message) && /boundary\.name: must not be empty/.test(e.message),
  );
  assert.equal(fs.existsSync(out), false, "3.1: 未过不交付");
});

test("draft run: one red change blocks the WHOLE batch (no partial delivery)", async () => {
  const twoChanges = envelope({
    changes: [
      { name: "add-alpha", files: { "proposal.md": PROPOSAL, "tasks.md": TASKS, "specs/alpha/spec.md": SPEC } },
      { name: "add-beta", files: { "proposal.md": PROPOSAL, "tasks.md": TASKS, "specs/beta/spec.md": SPEC } },
    ],
  });
  const repo = path.join(tmp("one-red"), "repo");
  fs.mkdirSync(repo, { recursive: true });
  const out = path.join(path.dirname(repo), "drafts");
  await assert.rejects(
    initRun(
      { repo, factory: "tide", goal: "g", out },
      {
        runGit: mockGit().runGit,
        log: silent,
        loadInstalled: installed,
        draft: async () => ({ text: answer(twoChanges) }),
        validateBlueprint: OK_BLUEPRINT,
        openspecValidate: async ({ changeId }) => (changeId === "add-beta" ? { status: "fail", reason: "missing scenario" } : { status: "pass" }),
      },
    ),
    (e) => /add-beta/.test(e.message) && /missing scenario/.test(e.message) && !/add-alpha/.test(e.message.split("\n")[1] ?? ""),
  );
  assert.equal(fs.existsSync(out), false, "the green change does not ship alone");
});

test("draft run: an unknown verdict (openspec absent) blocks delivery", async () => {
  const repo = path.join(tmp("unknown"), "repo");
  fs.mkdirSync(repo, { recursive: true });
  const out = path.join(path.dirname(repo), "drafts");
  await assert.rejects(
    initRun(
      { repo, factory: "tide", goal: "g", out },
      {
        runGit: mockGit().runGit,
        log: silent,
        loadInstalled: installed,
        draft: async () => ({ text: answer(envelope()) }),
        validateBlueprint: OK_BLUEPRINT,
        openspecValidate: async () => ({ status: "unknown", reason: "openspec CLI 不在 PATH" }),
      },
    ),
    (e) => /未判定/.test(e.message) && /openspec CLI 不在 PATH/.test(e.message),
  );
  assert.equal(fs.existsSync(out), false);
});

test("draft run: the WIP cap is a machine gate, not prompt advice", async () => {
  const changes = Array.from({ length: 7 }, (_, i) => ({
    name: `add-wip-${i}`,
    files: { "proposal.md": PROPOSAL, "tasks.md": TASKS, "specs/w/spec.md": SPEC },
  }));
  let validated = 0;
  const repo = path.join(tmp("wip"), "repo");
  fs.mkdirSync(repo, { recursive: true });
  const out = path.join(path.dirname(repo), "drafts");
  await assert.rejects(
    initRun(
      { repo, factory: "tide", goal: "g", out },
      {
        runGit: mockGit().runGit,
        log: silent,
        loadInstalled: installed,
        draft: async () => ({ text: answer({ blueprint: BLUEPRINT, changes }) }),
        validateBlueprint: OK_BLUEPRINT,
        openspecValidate: async () => { validated += 1; return { status: "pass" }; },
      },
    ),
    /超过 WIP 闸 6/,
  );
  assert.equal(validated, 0, "the cap fires before any validation work");
  assert.equal(fs.existsSync(out), false);
});

test("draft run: a change id that already exists at the baseline is refused by name", async () => {
  const repo = path.join(tmp("collide"), "repo");
  fs.mkdirSync(repo, { recursive: true });
  const out = path.join(path.dirname(repo), "drafts");
  await assert.rejects(
    initRun(
      { repo, factory: "tide", goal: "g", out },
      {
        runGit: mockGit({ paths: ["openspec/changes/add-alpha/tasks.md"] }).runGit,
        log: silent,
        loadInstalled: installed,
        draft: async () => ({ text: answer(envelope()) }),
        validateBlueprint: OK_BLUEPRINT,
        openspecValidate: PASS,
      },
    ),
    /重名：add-alpha/,
  );
  assert.equal(fs.existsSync(out), false);
});

test("draft run: an unparseable or empty answer is a hard error, not an empty batch", async () => {
  for (const [text, re] of [["我不确定", /没有 JSON 对象/], ["   ", /没有返回文本/]]) {
    const repo = path.join(tmp("junk"), "repo");
    fs.mkdirSync(repo, { recursive: true });
    const out = path.join(path.dirname(repo), "drafts");
    await assert.rejects(
      initRun(
        { repo, factory: "tide", goal: "g", out },
        { runGit: mockGit().runGit, log: silent, loadInstalled: installed, draft: async () => ({ text }), validateBlueprint: OK_BLUEPRINT, openspecValidate: PASS },
      ),
      re,
    );
    assert.equal(fs.existsSync(out), false);
  }
});

test("draft run: --factory without --goal/--out stays a scan and says what is missing", async () => {
  const repo = path.join(tmp("no-flags"), "repo");
  fs.mkdirSync(repo, { recursive: true });
  let drafted = 0;
  const report = await initRun(
    { repo, factory: "tide" },
    { runGit: mockGit().runGit, log: silent, loadInstalled: installed, draft: async () => { drafted += 1; return { text: "" }; } },
  );
  assert.equal(drafted, 0, "no session is started without the inputs a draft needs");
  assert.deepEqual(report.drafted, []);
  assert.match(report.notes.join("\n"), /未接入本次运行（缺 --goal、--out）/);

  const noOut = await initRun(
    { repo, factory: "tide", goal: "g" },
    { runGit: mockGit().runGit, log: silent, loadInstalled: installed, draft: async () => { drafted += 1; return { text: "" }; } },
  );
  assert.equal(drafted, 0);
  assert.match(noOut.notes.join("\n"), /缺 --out/);
});

test("draft run: --json stays one JSON document (progress never leaks into stdout)", async () => {
  const repo = path.join(tmp("json"), "repo");
  fs.mkdirSync(repo, { recursive: true });
  const out = path.join(path.dirname(repo), "drafts");
  const lines = [];
  const report = await initRun(
    { repo, factory: "tide", goal: "g", out, json: true },
    {
      runGit: mockGit().runGit,
      log: (l) => lines.push(l),
      loadInstalled: installed,
      draft: async () => ({ text: answer(envelope()), stopReason: "end_turn" }),
      validateBlueprint: OK_BLUEPRINT,
      openspecValidate: PASS,
    },
  );
  const parsed = JSON.parse(lines.join("\n"));
  assert.deepEqual(parsed, report);
  assert.equal(parsed.drafts.changes[0].valid, true);
  assert.equal(parsed.drafts.landed, false);
});

// ── 3.1 real exec: a real `openspec` on PATH, judged by the gate's parser ───

function fakeOpenspec({ dir, verdict = "pass" }) {
  const file = path.join(dir, "openspec");
  fs.writeFileSync(
    file,
    `#!/usr/bin/env node
const fs = require("node:fs");
const path = require("node:path");
const argv = process.argv.slice(2);
const id = argv[1];
const proposal = path.join(process.cwd(), "openspec", "changes", id, "proposal.md");
fs.writeFileSync(process.env.FAKE_OPENSPEC_LOG, JSON.stringify({
  argv,
  cwd: process.cwd(),
  proposal: fs.existsSync(proposal) ? fs.readFileSync(proposal, "utf8") : null,
  hasConfig: fs.existsSync(path.join(process.cwd(), "openspec", "config.yaml")),
  hasBaseSpec: fs.existsSync(path.join(process.cwd(), "openspec", "specs", "alpha", "spec.md")),
}));
const valid = ${verdict === "pass" ? "true" : "false"};
process.stdout.write(JSON.stringify({ items: [{ id, valid, issues: valid ? [] : [{ level: "ERROR", message: "spec has no scenario" }] }] }));
`,
    { mode: 0o755 },
  );
  return file;
}

async function withPath(binDir, fn, { replace = false } = {}) {
  const before = process.env.PATH;
  process.env.PATH = replace ? binDir : `${binDir}${path.delimiter}${before}`;
  try {
    return await fn();
  } finally {
    process.env.PATH = before;
  }
}

test("real openspec: the default validator execs `validate <id> --strict --json` in the staged project", async () => {
  const bin = tmp("bin");
  const log = path.join(bin, "call.json");
  fakeOpenspec({ dir: bin, verdict: "pass" });
  process.env.FAKE_OPENSPEC_LOG = log;

  const repo = path.join(tmp("real-exec"), "repo");
  fs.mkdirSync(repo, { recursive: true });
  write(path.join(repo, "openspec/config.yaml"), "schema: spec-driven\n");
  write(path.join(repo, "openspec/specs/alpha/spec.md"), "## Requirements\n\n### Requirement: base\n");
  const out = path.join(path.dirname(repo), "drafts");

  const report = await withPath(bin, () =>
    initRun(
      { repo, factory: "tide", goal: "g", out },
      {
        runGit: mockGit({ probe: `true\n${repo}` }).runGit,
        log: silent,
        loadInstalled: installed,
        draft: async () => ({ text: answer(envelope()) }),
        validateBlueprint: OK_BLUEPRINT,
        // no openspecValidate override: the real exec path runs
      },
    ),
  );

  const call = JSON.parse(fs.readFileSync(log, "utf8"));
  assert.deepEqual(call.argv, ["validate", "add-alpha", "--strict", "--json", "--no-interactive"]);
  assert.match(call.cwd, /facet-init-drafts-/);
  assert.equal(call.proposal, PROPOSAL, "the staged project held the real draft bytes");
  assert.equal(call.hasConfig, true, "the repo's openspec config was carried into the stage");
  assert.equal(call.hasBaseSpec, true, "the repo's base specs were carried into the stage");
  assert.equal(report.drafts.changes[0].valid, true);
  assert.deepEqual(listTree(out).length, 5);
  delete process.env.FAKE_OPENSPEC_LOG;
});

test("real openspec: a red verdict blocks delivery with the CLI's own issue text", async () => {
  const bin = tmp("bin-red");
  const log = path.join(bin, "call.json");
  fakeOpenspec({ dir: bin, verdict: "fail" });
  process.env.FAKE_OPENSPEC_LOG = log;

  const repo = path.join(tmp("real-red"), "repo");
  fs.mkdirSync(repo, { recursive: true });
  const out = path.join(path.dirname(repo), "drafts");

  await assert.rejects(
    withPath(bin, () =>
      initRun(
        { repo, factory: "tide", goal: "g", out },
        { runGit: mockGit({ probe: `true\n${repo}` }).runGit, log: silent, loadInstalled: installed, draft: async () => ({ text: answer(envelope()) }), validateBlueprint: OK_BLUEPRINT },
      ),
    ),
    (e) => /草稿未过校验链/.test(e.message) && /spec has no scenario/.test(e.message),
  );
  assert.equal(fs.existsSync(out), false);
  delete process.env.FAKE_OPENSPEC_LOG;
});

test("real openspec: no CLI on PATH is `unknown`, which blocks like a fail", async () => {
  const empty = tmp("bin-empty");
  const repo = path.join(tmp("real-enoent"), "repo");
  fs.mkdirSync(repo, { recursive: true });
  const out = path.join(path.dirname(repo), "drafts");

  await assert.rejects(
    withPath(
      empty,
      () =>
        initRun(
          { repo, factory: "tide", goal: "g", out },
          { runGit: mockGit().runGit, log: silent, loadInstalled: installed, draft: async () => ({ text: answer(envelope()) }), validateBlueprint: OK_BLUEPRINT },
        ),
      { replace: true },
    ),
    (e) => /未判定/.test(e.message) && /openspec CLI 不在 PATH/.test(e.message),
  );
  assert.equal(fs.existsSync(out), false, "an unjudged draft never ships");
});

// ── 3.2 real git + real fs: a real repository, a doubled session ────────────

function hasGit() {
  try {
    execFileSync("git", ["--version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}
const git = (args, cwd) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

function realRepo() {
  const base = tmp("realgit");
  const bare = path.join(base, "remote.git");
  const work = path.join(base, "work");
  git(["init", "-q", "--bare", "-b", "main", bare], base);
  git(["init", "-q", "-b", "main", work], base);
  git(["config", "user.email", "t@example.test"], work);
  git(["config", "user.name", "T"], work);
  write(path.join(work, "README.md"), "# r\n");
  write(path.join(work, "openspec/config.yaml"), "schema: spec-driven\n");
  write(path.join(work, "openspec/changes/add-existing/tasks.md"), "# existing\n");
  write(path.join(work, "openspec/specs/alpha/spec.md"), "## Requirements\n\n### Requirement: base\n");
  git(["add", "."], work);
  git(["commit", "-q", "-m", "base"], work);
  git(["remote", "add", "origin", bare], work);
  git(["push", "-q", "-u", "origin", "main"], work);
  return { base, work };
}

test("real git: init drafts against origin/main and leaves the work tree clean", async (t) => {
  if (!hasGit()) return t.skip("git is not on PATH");
  const { work } = realRepo();
  const out = path.join(path.dirname(work), "drafts");
  const prompts = [];

  const report = await initRun(
    { repo: work, factory: "tide", goal: "补齐 alpha 的缺口", out },
    {
      log: silent,
      loadInstalled: installed,
      draft: async ({ prompt }) => {
        prompts.push(prompt);
        return { text: answer(envelope()), stopReason: "end_turn" };
      },
      validateBlueprint: OK_BLUEPRINT,
      openspecValidate: PASS,
    },
  );

  assert.equal(report.baseline.ref, "origin/main");
  assert.equal(report.baseline.sha, git(["rev-parse", "main"], path.join(path.dirname(work), "remote.git")));
  assert.match(prompts[0], new RegExp(report.baseline.sha), "the prompt carried the real remote sha");
  assert.match(prompts[0], /已有 changes：add-existing/, "the baseline change is named so the crew avoids re-drafting it");

  assert.deepEqual(report.drafted.sort(), [
    "blueprint.json",
    "changes/add-alpha/.openspec.yaml",
    "changes/add-alpha/proposal.md",
    "changes/add-alpha/specs/alpha/spec.md",
    "changes/add-alpha/tasks.md",
  ]);
  assert.deepEqual(git(["status", "--porcelain"], work), "", "3.2: the repo is untouched — drafts live in --out");
  assert.equal(git(["rev-parse", "origin/main"], work), report.baseline.sha);
});
