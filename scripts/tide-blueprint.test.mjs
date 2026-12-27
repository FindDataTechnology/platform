// tide blueprint CLI tests (openspec: story-driven-blueprint 5.1/5.2/6.2/7.1/7.2).
// Run: node --test scripts/tide-blueprint.test.mjs
//
// This lane is the END-TO-END fixture: a real product blueprint file on disk, two
// real change directories (one backend, one frontend) both declaring the same
// story, and gate verdicts fed through `--gates` (the shape the ledger produces).
// It proves the chain blueprint → 2 changes → verdict → CLI, and the two
// intervention paths (tighten a scenario ⇒ back to ready).
//
// What it deliberately does NOT prove: a real tide dispatch and a real gate run.
// That tail needs a runner + CI and is recorded as env-gated in the change notes.
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { filterStories, resolveViewState, summarizeBoard } from "../lib/story-verdict.js";
import { computeDepth } from "./tide-blueprint.mjs";

const SCRIPT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "tide-blueprint.mjs");
const dirs = [];

const BLUEPRINT = (then = "KPI 行显示故事总数与 verified 比例") => `schema: product-blueprint/v1
version: 1
updated: 2026-12-11
vision: 一屏看到故事状态
problem: 没有一处能回答「这个用户故事验没验过」
outcomes:
  - 故事状态可机判
roles:
  - id: R-steward
    name: 主理人
    wants: 评审时一眼看到哪条故事没验
  - id: R-owner
    name: 产品拥有者
    wants: 只维护蓝图
out_of_scope:
  - 不做多产品组合视图
uses:
  domains: [yizuo-platform]
  components: [DataTable]
user_stories:
  - id: S-demo-board
    title: 一屏看到故事状态
    as_a: 主理人
    i_want: 打开面板看到全部故事状态
    so_that: 评审时不用翻 change 目录
    status: ready
    roles: [R-steward]
    domains: [yizuo-platform]
    links:
      changes: [demo-back, demo-front]
    acceptance:
      - id: A1
        given: 蓝图与台账可读
        when: 打开面板
        then: ${then}
      - id: A2
        given: 故事为空
        when: 页面渲染
        then: 显示 EmptyState
  - id: S-demo-empty
    title: 还没落地的一条
    as_a: 产品拥有者
    i_want: 先记下来
    so_that: 想法不丢
    status: ready
    links:
      changes: []
    acceptance:
      - id: A1
        given: 无
        when: 无
        then: 无
`;

// Two changes, one story (task 7.1: a backend change and a frontend change).
function proposal(storyIds) {
  return `---\nstories: [${storyIds.join(", ")}]\n---\n\n# Proposal\n\n## Why\n\n因为.\n\n## Stories\n\n${storyIds.map((s) => `- \`${s}\` — 一行说明`).join("\n")}\n`;
}

function makeRepo({ then = undefined } = {}) {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), "bp-cli-"));
  dirs.push(repo);
  fs.mkdirSync(path.join(repo, "product-blueprints"), { recursive: true });
  fs.writeFileSync(path.join(repo, "product-blueprints", "demo.yaml"), then ? BLUEPRINT(then) : BLUEPRINT());
  for (const id of ["demo-back", "demo-front"]) {
    const dir = path.join(repo, "openspec", "changes", id);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "proposal.md"), proposal(["S-demo-board"]));
    fs.writeFileSync(path.join(dir, ".openspec.yaml"), "schema: spec-driven\ncreated: 2026-12-12\n");
  }
  const git = (...args) => execFileSync("git", ["-C", repo, ...args], { encoding: "utf8" });
  git("init", "-q");
  git("config", "user.email", "tide@example.test");
  git("config", "user.name", "tide");
  git("add", "-A");
  git("commit", "-qm", "base");
  return repo;
}

/** Gate fixture: both changes pass, acceptance items are `<story>.<scenario>`. */
function gatesFixture() {
  return {
    changes: ["demo-back", "demo-front"].map((changeId) => ({
      changeId,
      gate: {
        verdict: "pass",
        checks: [
          { id: "ci", status: "pass" },
          { id: "file-whitelist", status: "pass" },
          { id: "openspec", status: "pass" },
          {
            id: "acceptance",
            status: "pass",
            evidence: {
              items: [
                { id: "S-demo-board.A1", status: "pass", evidence: { path: `evidence/${changeId}/a1.png`, at: "2026-12-12T00:00:00Z" } },
                { id: "S-demo-board.A2", status: "pass", evidence: { path: `evidence/${changeId}/a2.png`, at: "2026-12-12T00:00:00Z" } },
              ],
            },
          },
        ],
      },
    })),
  };
}

function run(repo, ...args) {
  try {
    return { code: 0, stdout: execFileSync(process.execPath, [SCRIPT, "--root", repo, ...args], { encoding: "utf8" }) };
  } catch (err) {
    return { code: err.status ?? 1, stdout: `${err.stdout ?? ""}${err.stderr ?? ""}` };
  }
}

test.after(() => {
  for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
});

test("5.1 list：故事 id / 状态 / 关联 change 数（真实蓝图 + 两 change）", () => {
  const repo = makeRepo();
  fs.writeFileSync(path.join(repo, "gates.json"), JSON.stringify(gatesFixture("KPI 行显示故事总数与 verified 比例")));
  const r = run(repo, "list", "--gates", "gates.json");
  assert.equal(r.code, 0, r.stdout);
  assert.match(r.stdout, /demo — 2 story\(ies\)/);
  assert.match(r.stdout, /S-demo-board\s+verified/);
  assert.match(r.stdout, /S-demo-empty\s+ready/);
  assert.match(r.stdout, /changes\(2\): demo-back:pass, demo-front:pass/);
});

test("5.2 show：三元组 / acceptance / 关联 change 与 gate / 证据链接", () => {
  const repo = makeRepo();
  fs.writeFileSync(path.join(repo, "gates.json"), JSON.stringify(gatesFixture("KPI 行显示故事总数与 verified 比例")));
  const r = run(repo, "show", "S-demo-board", "--gates", "gates.json", "--json");
  assert.equal(r.code, 0, r.stdout);
  const row = JSON.parse(r.stdout);
  assert.equal(row.verdict, "verified");
  assert.equal(row.asA, "主理人");
  assert.equal(row.iWant, "打开面板看到全部故事状态");
  assert.equal(row.soThat, "评审时不用翻 change 目录");
  assert.deepEqual(row.changes.map((c) => [c.changeId, c.gateVerdict]), [["demo-back", "pass"], ["demo-front", "pass"]]);
  assert.deepEqual(row.scenarios.map((s) => [s.id, s.covered]), [["A1", true], ["A2", true]]);
  assert.match(row.scenarios[0].evidence[0].path, /evidence\/demo-back\/a1\.png/);
});

test("7.2 介入①：把某 verified 故事的 then 改严 → 状态回 ready（旧证据失效）", () => {
  const repo = makeRepo();
  fs.writeFileSync(path.join(repo, "gates.json"), JSON.stringify(gatesFixture("KPI 行显示故事总数与 verified 比例")));
  const before = JSON.parse(run(repo, "show", "S-demo-board", "--gates", "gates.json", "--json").stdout);
  assert.equal(before.verdict, "verified");

  // The human tightens the criterion in the blueprint; evidence and gates are
  // untouched, exactly as in production.
  fs.writeFileSync(
    path.join(repo, "product-blueprints", "demo.yaml"),
    // A content edit MUST raise both `version` and `updated` (the blueprint
    // contract); the new `updated` is what marks the old gate evidence stale.
    BLUEPRINT("KPI 行显示故事总数、verified 比例与 blocked 数，且与 CLI 一致")
      .replace("version: 1", "version: 2")
      .replace("updated: 2026-12-11", "updated: 2026-12-13"),
  );
  const after = JSON.parse(run(repo, "show", "S-demo-board", "--gates", "gates.json", "--json").stdout);
  assert.equal(after.verdict, "ready");
  // Gate evidence is time-ordered, so raising `updated` invalidates BOTH
  // scenarios of this blueprint version — a gate proves "the criteria as of
  // its run", not one sentence. Per-scenario precision needs hashed evidence
  // (the sidecar probe channel), pinned in lib/story-verdict.test.js.
  assert.deepEqual(after.missingEvidence, ["A1", "A2"]);
  assert.match(after.reasons.find((x) => x.code === "evidence_missing").message, /A1/);
});

test("5.2/6.2 board --out：面板吃的 JSON 与 CLI 同一份聚合结果", () => {
  const repo = makeRepo();
  fs.writeFileSync(path.join(repo, "gates.json"), JSON.stringify(gatesFixture("KPI 行显示故事总数与 verified 比例")));
  const r = run(repo, "board", "--gates", "gates.json", "--out", "board.json");
  assert.equal(r.code, 0, r.stdout);
  const board = JSON.parse(fs.readFileSync(path.join(repo, "board.json"), "utf8"));
  assert.equal(board.schema, "blueprint-board/v1");
  assert.deepEqual(board.kpis, summarizeBoard(board.stories));
  assert.equal(board.kpis.total, 2);
  assert.equal(board.kpis.verified, 1);
  assert.equal(board.kpis.verifiedRatio, 0.5);

  // The dashboard renders these rows through the SAME pure functions: "all"
  // filters are a no-op and the four-state resolver sees a ready board.
  assert.deepEqual(filterStories(board.stories, {}), board.stories);
  assert.equal(resolveViewState({ connected: true, board }), "ready");
  assert.equal(resolveViewState({ connected: true, board: { stories: [] } }), "empty");
});

test("缺台账/缺 --gates 时按「未判」如实标注，不冒充 verified", () => {
  const repo = makeRepo();
  const r = run(repo, "show", "S-demo-board", "--json");
  assert.equal(r.code, 0, r.stdout);
  const row = JSON.parse(r.stdout);
  assert.equal(row.verdict, "ready");
  assert.ok(row.reasons.some((x) => x.code === "change_unknown" || x.code === "change_not_passed"), JSON.stringify(row.reasons));
});

test("audit：tide blueprint audit 列出 story:none 豁免", () => {
  const repo = makeRepo();
  const dir = path.join(repo, "openspec", "changes", "infra-only");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "proposal.md"), "---\nstory: none\nstory_exempt_reason: 纯基础设施\n---\n\n# Proposal\n");
  fs.writeFileSync(path.join(dir, ".openspec.yaml"), "schema: spec-driven\ncreated: 2026-12-12\n");
  const r = run(repo, "audit");
  assert.equal(r.code, 0, r.stdout);
  assert.match(r.stdout, /infra-only .*纯基础设施/);
});

// ── depth (openspec: blueprint-story-depth 1.1) ─────────────────────────────

test("depth：按域统计 stories/scenarios/entryFaces/target/depthGap", () => {
  const board = {
    product: { id: "demo" },
    blueprint: {
      uses: { domains: ["alpha", "beta"] },
      outcomes: ["O1", "O2"],
      roles: [{ id: "R1" }, { id: "R2" }],
    },
    stories: [
      { id: "S1", domains: ["alpha"], scenarios: [{ id: "A1" }, { id: "A2" }] },
      { id: "S2", domains: ["alpha", "beta"], scenarios: [{ id: "A1" }] },
      { id: "S3", domains: ["beta"], scenarios: [{ id: "A1" }, { id: "A2" }, { id: "A3" }] },
    ],
  };
  const rows = computeDepth(board);
  // entryFaces = 2 outcomes + 2 roles = 4; target = 4×2 = 8
  // alpha: S1(2 scenarios) + S2(1 scenario) = 2 stories, 3 scenarios
  // beta:  S2(1 scenario) + S3(3 scenarios) = 2 stories, 4 scenarios
  const alpha = rows.find((r) => r.domain === "alpha");
  const beta = rows.find((r) => r.domain === "beta");
  assert.equal(alpha.stories, 2);
  assert.equal(alpha.scenarios, 3);
  assert.equal(alpha.entryFaces, 4);
  assert.equal(alpha.target, 8);
  assert.equal(alpha.depthGap, 6);
  assert.equal(beta.stories, 2);
  assert.equal(beta.scenarios, 4);
  assert.equal(beta.depthGap, 6);
});

test("depth：缺口大的域排前（depthGap 降序）", () => {
  const board = {
    product: { id: "demo" },
    blueprint: {
      uses: { domains: ["a", "b", "c"] },
      outcomes: ["O1"],
      roles: [{ id: "R1" }],
    },
    stories: [
      { id: "S1", domains: ["a"], scenarios: [] },
      { id: "S2", domains: ["a"], scenarios: [] },
      { id: "S3", domains: ["b"], scenarios: [] },
      { id: "S4", domains: ["c"], scenarios: [] },
      { id: "S5", domains: ["c"], scenarios: [] },
      { id: "S6", domains: ["c"], scenarios: [] },
    ],
  };
  const rows = computeDepth(board);
  // entryFaces = 1+1=2 → target=4; a:gap=2, b:gap=3, c:gap=1
  assert.equal(rows[0].domain, "b"); // gap 3
  assert.equal(rows[1].domain, "a"); // gap 2
  assert.equal(rows[2].domain, "c"); // gap 1
});

test("depth：多 board 的扁平合并（flatMap）", () => {
  const boards = [
    {
      product: { id: "bp1" },
      blueprint: { uses: { domains: ["x"] }, outcomes: ["O1"], roles: [] },
      stories: [{ id: "S1", domains: ["x"], scenarios: [{ id: "A1" }] }],
    },
    {
      product: { id: "bp2" },
      blueprint: { uses: { domains: ["y"] }, outcomes: ["O1", "O2"], roles: [{ id: "R1" }] },
      stories: [{ id: "S2", domains: ["y"], scenarios: [{ id: "A1" }, { id: "A2" }] }],
    },
  ];
  const rows = boards.flatMap((b) => computeDepth(b));
  rows.sort((a, b) => b.depthGap - a.depthGap);
  assert.equal(rows.length, 2);
  assert.equal(rows[0].domain, "y"); // gap 4-1=3 vs x gap 2-1=1
  assert.equal(rows[1].domain, "x");
});

test("depth：空蓝图/无故事不崩", () => {
  assert.deepEqual(computeDepth({ blueprint: { uses: { domains: [] } }, stories: [] }), []);
  const board = {
    blueprint: { uses: { domains: ["d"] }, outcomes: ["O1"], roles: [] },
    stories: [],
  };
  const rows = computeDepth(board);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].stories, 0);
  assert.equal(rows[0].scenarios, 0);
  assert.equal(rows[0].depthGap, 2);
});

test("depth：CLI 集成——tide blueprint depth --json 输出可解析", () => {
  const repo = makeRepo();
  const r = run(repo, "depth", "--json");
  assert.equal(r.code, 0, r.stdout);
  const rows = JSON.parse(r.stdout);
  assert.ok(Array.isArray(rows));
  assert.ok(rows.every((row) => typeof row.domain === "string" && typeof row.depthGap === "number"));
});

test("depth：真板（buildBoard 产物）上非空——board 必须携带 blueprint doc", async () => {
  // 首版 computeDepth 只读 board.blueprint，而 boardDocument 不输出该键：
  // 单测的手搓 fixture 全绿，真仓 depth 恒 []。这条哨兵在真 board 上判断据。
  const { buildBoard } = await import("./tide-blueprint.mjs");
  const built = await buildBoard({ gates: new Map() });
  assert.ok(built.boards.length > 0, "repo should have blueprints");
  const rows = built.boards.flatMap((b) => computeDepth(b));
  assert.ok(rows.length > 0, "depth rows must be non-empty on the real board set");
  assert.ok(rows.every((r) => typeof r.depthGap === "number"));
});

test("repoIdForPath：已删除的 lane worktree 仍归一到仓库 id，无法归一的未知路径保持原样", async () => {
  const { repoIdForPath } = await import("./tide-blueprint.mjs");
  const stash = path.join(os.tmpdir(), "no-such-finddata-20261225");
  const repos = new Map([["fd-memory", path.join(stash, "fd-memory")]]);
  const gone = (p) => assert.ok(!fs.existsSync(p), `fixture path should not exist: ${p}`);
  const lane = path.join(stash, "paas-tide-drive-yongyi-memory-story-evidence-batch1-wt");
  gone(lane);
  assert.equal(repoIdForPath(lane, { self: "paas-tide" }), "paas-tide");
  // ledger rows sometimes carry a trailing slash
  assert.equal(repoIdForPath(`${lane}/`, { self: "paas-tide" }), "paas-tide");
  // facet worktree layout under .facet/worktrees/<repo>/<name>
  const facetWt = path.join(os.homedir(), ".facet", "worktrees", "paas-tide", "does-not-exist-20261225-wt");
  gone(facetWt);
  assert.equal(repoIdForPath(facetWt, { self: "paas-tide" }), "paas-tide");
  // a path not matching Tide's worktree naming stays verbatim (it cannot be mapped to a repo id)
  const pump = path.join(stash, "paas-tide-pump-wt-drive-merge-queue-preview-ci-wt");
  assert.equal(repoIdForPath(pump, { self: "paas-tide" }), pump);
  assert.equal(repoIdForPath(pump, { self: "paas-tide", repos }), pump);
  // declared repo's deleted lane worktree maps to that repo id
  const fdLane = path.join(stash, "fd-memory-drive-memory-bitemporal-links-wt");
  assert.equal(repoIdForPath(fdLane, { self: "paas-tide", repos }), "fd-memory");
});

test("repoIdForPath：已删除的另一检出 lane worktree 若父检出与根共享 common git dir 仍归一到 self", async () => {
  const { repoIdForPath } = await import("./tide-blueprint.mjs");
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "tide-repo-id-pump-"));
  dirs.push(base);
  const root = path.join(base, "paas-tide");
  const pump = path.join(base, "paas-tide-pump-wt");
  const git = (...args) => execFileSync("git", args, { stdio: "pipe" });
  git("init", "-q", root);
  git("-C", root, "config", "user.email", "test@example.com");
  git("-C", root, "config", "user.name", "test");
  fs.writeFileSync(path.join(root, "README.md"), "fixture\n");
  git("-C", root, "add", "README.md");
  git("-C", root, "commit", "-q", "-m", "init");
  git("-C", root, "worktree", "add", "-q", "--detach", pump);
  const gonePumpLane = path.join(base, "paas-tide-pump-wt-drive-intra-change-parallel-wt");
  assert.ok(!fs.existsSync(gonePumpLane));
  assert.equal(repoIdForPath(gonePumpLane, { root, self: "paas-tide" }), "paas-tide");
  // A separately cloned sibling repo does NOT share the root common git dir → keep verbatim.
  const other = path.join(base, "other-repo");
  git("init", "-q", other);
  const otherLane = path.join(base, "other-repo-drive-x-wt");
  assert.equal(repoIdForPath(otherLane, { root, self: "paas-tide" }), otherLane);
});

test("gatesFromLedger：cancelled 卡不作判词来源，不压住真跑波 pass", async () => {
  const { gatesFromLedger } = await import("./tide-blueprint.mjs");
  const ledger = await import("../lib/wave-ledger.js");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tide-blueprint-cancelled-"));
  dirs.push(dir);
  const dbPath = path.join(dir, "tide.db");
  ledger.configureWaveLedgerDb(dbPath, { explicit: true });
  try {
    const db = ledger.getWaveDb();
    const now = Date.UTC(2026, 11, 25);
    const insWave = db.prepare(
      "INSERT INTO wave_ledger (wave_id, started_at, capacity, wip_limit, created_at, updated_at) VALUES (?,?,?,?,?,?)",
    );
    insWave.run("w-real", now, 3, 2, now, now);
    insWave.run("w-ghost", now, 3, 2, now, now);
    const insTask = db.prepare(
      "INSERT INTO task_ledger (task_id, wave_id, change_id, repo, base_sha, branch, status, created_at, updated_at, card) VALUES (?,?,?,?,?,?,?,?,?,?)",
    );
    insTask.run("t-real", "w-real", "memory-recall-bench", "/no-such-finddata/fd-memory", "abc", "b", "done", now, now, "{}");
    insTask.run("t-ghost", "w-ghost", "memory-recall-bench", "/no-such-finddata/paas-tide", "abc", "b", "cancelled", now, now, "{}");
    const insEvent = db.prepare(
      "INSERT INTO task_events (task_id, attempt, kind, detail, at) VALUES (?,?,?,?,?)",
    );
    insEvent.run("t-real", 1, "task.gate.done", JSON.stringify({ verdict: "pass", checks: [] }), now);
    insEvent.run("t-ghost", 1, "task.gate.done", JSON.stringify({ verdict: "fail", checks: [{ id: "acceptance", status: "fail" }] }), now + 1000);
    db.prepare(
      "INSERT INTO wave_reviews (wave_id, change_id, reviewer, verdict, reasons, round, at) VALUES (?,?,?,?,?,?,?)",
    ).run("w-real", "memory-recall-bench", "r", "pass", "[]", 1, now);
    const repos = new Map([
      ["fd-memory", "/no-such-finddata/fd-memory"],
      ["paas-tide", "/no-such-finddata/paas-tide"],
    ]);
    const result = await gatesFromLedger({ dbPath, repos, self: "paas-tide", root: path.join(dir, "root") });
    assert.equal(result.ok, true, result.reason);
    assert.ok(result.changes.has("fd-memory::memory-recall-bench"));
    assert.ok(!result.changes.has("paas-tide::memory-recall-bench"), "cancelled ghost card must not emit a paas-tide verdict row");
    const row = result.changes.get("fd-memory::memory-recall-bench");
    assert.equal(row.gateVerdict, "pass");
    assert.equal(row.reviewVerdict, "pass");
    assert.equal(row.verdict, "pass");
    // the change id belongs to one repo only → the bare key resolves
    assert.equal(result.changes.get("memory-recall-bench")?.verdict, "pass");
  } finally {
    ledger.closeWaveDb();
  }
});

test("buildBoard: 真实仓 acceptance.yaml 声明进入 acceptance 汇总与故事 scenarioCoverage", async () => {
  const { buildBoard } = await import("./tide-blueprint.mjs");
  const built = await buildBoard({ gates: new Map(), federate: false });
  assert.ok(built.boards.length > 0);
  const ltc = built.boards.find((b) => b.product?.id === "long-term-collaboration" || String(b.sourceFile || "").includes("long-term-collaboration"));
  assert.ok(ltc, "long-term-collaboration board must exist");
  assert.equal(ltc.acceptance.available, true);
  const o11 = ltc.stories.find((s) => s.id === "us-collab-metrics-regression");
  assert.ok(o11, "O11 story must exist");
  assert.equal(o11.scenarioCoverage.total, 2);
  // openspec/changes/ (where acceptance.yaml declarations live) is pruned from
  // the public snapshot; declaration counts only apply to the private tree.
  const hasChangeArchives = fs.existsSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "openspec", "changes"));
  if (hasChangeArchives) {
    assert.equal(o11.scenarioCoverage.declared, 2);
    assert.deepEqual(o11.scenarioCoverage.missing, []);
    assert.ok(ltc.acceptance.declared >= 2);
  } else {
    assert.equal(o11.scenarioCoverage.declared, 0);
    assert.equal(o11.scenarioCoverage.missing.length, 2);
    assert.equal(ltc.acceptance.declared, 0);
  }
  assert.ok(ltc.acceptance.missing > 0, "uncovered collaboration stories are reported, not hidden");
});
