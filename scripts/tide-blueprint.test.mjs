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
import { scenarioHash } from "../lib/blueprint-rules.js";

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
function gatesFixture(then) {
  const a1 = scenarioHash({ given: "蓝图与台账可读", when: "打开面板", then });
  const a2 = scenarioHash({ given: "故事为空", when: "页面渲染", then: "显示 EmptyState" });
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
