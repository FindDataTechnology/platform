// scripts/tide-blueprint-triage.test.mjs — the CLI edge of the blueprint change
// protocol (openspec: blueprint-change-protocol 1.2; proposal「tide blueprint
// triage」+「判据」).
// Run: node --test scripts/tide-blueprint-triage.test.mjs
//
// The pure grading lives in lib/blueprint-triage.js (card 1.1). This file pins
// the edge that card 1.2 owns: TWO COMMITTED git revisions in, exit code + one
// disposition line per carrier change out. Every case builds a throwaway repo
// and runs the real `tide blueprint triage` binary — no mocked git, no mocked
// fs — because the whole risk of this card is that the CLI reads a shape the
// pure tests believe in but the real `git show` never produces.
//
// Exit codes are the contract (proposal「判据」):
//   0 = A（含空 delta）免处置；2 = B/C 有待处置项；1 = 读不到（不是判决）。

import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { changeIdFromAcceptancePath, changeIdFromProposalPath } from "./tide-blueprint.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const BLUEPRINT_CLI = path.join(REPO, "scripts", "tide-blueprint.mjs");
const TIDE_CLI = path.join(REPO, "scripts", "tide.mjs");

// ── fixture: a throwaway repo whose blueprints are real committed YAML ──────

// 本机 PATH 里的 git 不保证在（沙箱/CI 都可能只给绝对路径）：判据必须能在
// 精简 PATH 下照样真跑同一个二进制，否则 11 条真跑全红于 `spawnSync git ENOENT`。
const GIT_BIN = ["/usr/bin/git", "/opt/homebrew/bin/git", "/usr/local/bin/git", "/bin/git"]
  .find((candidate) => existsSync(candidate)) ?? "git";

function git(cwd, ...args) {
  return execFileSync(GIT_BIN, ["-C", cwd, ...args], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

function initRepo(t) {
  const dir = mkdtempSync(path.join(tmpdir(), "tide-blueprint-triage-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  git(dir, "init", "-q");
  git(dir, "config", "user.email", "triage@test.invalid");
  git(dir, "config", "user.name", "triage");
  git(dir, "config", "commit.gpgsign", "false");
  return dir;
}

function writeFile(dir, rel, text) {
  const file = path.join(dir, rel);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, text);
}

function commitAll(dir, message) {
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "--no-gpg-sign", "-m", message);
  return git(dir, "rev-parse", "HEAD");
}

/** One story block (Gherkin vocabulary; the field is `thenText` so the fixture
 * object is not a thenable — biome's noThenProperty is right about that). */
function storyYaml({ id, thenText = `then-${id}`, acc = `acc-${id}` }) {
  return [
    `  - id: ${id}`,
    `    title: "title-${id}"`,
    `    as_a: "求职者"`,
    `    i_want: "i-${id}"`,
    `    so_that: "so-${id}"`,
    `    status: ready`,
    `    acceptance:`,
    `      - id: ${acc}`,
    `        given: "given"`,
    `        when: "when"`,
    `        then: "${thenText}"`,
  ].join("\n");
}

/** A blueprint document js-yaml parses into the shape impactReport reads. */
function blueprintYaml(stories) {
  return `schema: product-blueprint/v1\nversion: 1\nuser_stories:\n${stories.map(storyYaml).join("\n")}\n`;
}

function proposalMarkdown(storyIds, { storyNone = false } = {}) {
  const frontmatter = storyNone
    ? ["---", "story: none", "story_exempt_reason: 交付回路机制面，产品故事另行承接", "---"]
    : ["---", `stories: [${storyIds.join(", ")}]`, "---"];
  return [
    ...frontmatter,
    "",
    "# Proposal: fixture",
    "",
    "## Stories",
    "",
    ...(storyNone ? ["none"] : storyIds.map((id) => `- ${id}`)),
    "",
  ].join("\n");
}

function acceptanceYaml(rows) {
  return [
    "scenarios:",
    ...rows.flatMap((row) => [
      `  - story: ${row.story}`,
      `    scenario: ${row.scenario}`,
      "    kind: command-succeeds",
      "    target: node --test x.test.mjs",
      '    expect: "1 pass"',
    ]),
    "",
  ].join("\n");
}

/** Run the real binary: `tide blueprint triage …` (or direct, for the CLI edge). */
function triage(args, { viaTide = false, cwd = REPO, env = {} } = {}) {
  const argv = viaTide
    ? [TIDE_CLI, "blueprint", "triage", ...args]
    : [BLUEPRINT_CLI, "triage", ...args];
  const res = spawnSync(process.execPath, argv, {
    cwd,
    encoding: "utf8",
    env: { ...process.env, ...env },
    maxBuffer: 32 * 1024 * 1024,
  });
  return { status: res.status, stdout: res.stdout ?? "", stderr: res.stderr ?? "" };
}

// ── 路径归一：归档去日期前缀，id 与其他读面一致 ─────────────────────────────

test("changeId 归一：开放/归档两种 proposal 与 acceptance 落点都给出同一个 id", () => {
  assert.deepEqual(changeIdFromProposalPath("openspec/changes/chg-a/proposal.md"), { changeId: "chg-a", archived: false });
  assert.deepEqual(
    changeIdFromProposalPath("openspec/changes/archive/2026-12-14-chg-a/proposal.md"),
    { changeId: "chg-a", archived: true },
  );
  assert.equal(changeIdFromProposalPath("openspec/changes/chg-a/tasks.md"), null);
  assert.equal(changeIdFromProposalPath("product-blueprints/career.yaml"), null);
  assert.deepEqual(
    changeIdFromAcceptancePath("openspec/changes/archive/2026-12-01-chg-b/acceptance.yaml"),
    { changeId: "chg-b", archived: true },
  );
  assert.equal(changeIdFromAcceptancePath("openspec/changes/chg-b/tasks.yaml"), null);
});

// ── A 档：空 delta 与只增故事都是 exit 0 ───────────────────────────────────

test("空 delta：exit 0、档位 A、stderr 无噪声（proposal 判据 2）", (t) => {
  const repo = initRepo(t);
  writeFile(repo, "product-blueprints/career.yaml", blueprintYaml([{ id: "us-1" }, { id: "us-2" }]));
  const sha = commitAll(repo, "blueprint v1");

  const res = triage(["--root", repo, "--from", sha, "--to", sha]);
  assert.equal(res.status, 0, res.stderr);
  assert.match(res.stdout, /A 增补/);
  assert.equal(res.stderr, "");
  assert.doesNotMatch(res.stdout, /载体 change 处置/);
});

test("只增故事 = A：exit 0，--json 可解析且 dispositions 为空", (t) => {
  const repo = initRepo(t);
  writeFile(repo, "product-blueprints/career.yaml", blueprintYaml([{ id: "us-1" }, { id: "us-2" }]));
  const from = commitAll(repo, "blueprint v1");
  writeFile(repo, "product-blueprints/career.yaml", blueprintYaml([{ id: "us-1" }, { id: "us-2" }, { id: "us-3" }]));
  const to = commitAll(repo, "blueprint v2: add one story");

  const res = triage(["--root", repo, "--from", from, "--to", to, "--json"]);
  assert.equal(res.status, 0, res.stderr);
  const payload = JSON.parse(res.stdout);
  assert.equal(payload.schema, "blueprint-triage-cli/v1");
  assert.equal(payload.from.sha, from);
  assert.equal(payload.to.sha, to);
  assert.equal(payload.triage.grade, "A");
  assert.equal(payload.triage.requiresChange, false);
  assert.deepEqual(payload.triage.dispositions, []);
  assert.equal(payload.triage.totals.added, 1);
  assert.deepEqual(payload.products, ["career"]);
});

// ── B 档：改一条 scenario = exit 2 + 载体 recheck ───────────────────────────

test("改一条 scenario = B：exit 2，逐 change 点名 recheck（--json 形状对拍）", (t) => {
  const repo = initRepo(t);
  const v1 = [{ id: "us-1" }, { id: "us-2" }, { id: "us-3" }, { id: "us-4" }];
  writeFile(repo, "product-blueprints/career.yaml", blueprintYaml(v1));
  writeFile(repo, "openspec/changes/chg-a/proposal.md", proposalMarkdown(["us-2"]));
  const from = commitAll(repo, "blueprint v1 + carrier chg-a");

  writeFile(
    repo,
    "product-blueprints/career.yaml",
    blueprintYaml(v1.map((row) => (row.id === "us-2" ? { id: "us-2", thenText: "改过的 then" } : row))),
  );
  const to = commitAll(repo, "blueprint v2: re-author us-2");

  const human = triage(["--root", repo, "--from", from, "--to", to]);
  assert.equal(human.status, 2, human.stderr);
  assert.match(human.stdout, /B 修订/);
  assert.match(human.stdout, /chg-a {2}recheck/);
  assert.match(human.stdout, /故事: us-2/);

  const json = triage(["--root", repo, "--from", from, "--to", to, "--json"]);
  assert.equal(json.status, 2, json.stderr);
  const payload = JSON.parse(json.stdout);
  assert.equal(payload.triage.grade, "B");
  assert.equal(payload.triage.pending, 0);
  assert.deepEqual(payload.triage.dispositions, [
    { changeId: "chg-a", action: "recheck", storyIds: ["us-2"], decided: true },
  ]);
});

// ── C 档：重写 = exit 2 + 三选一未裁决（不得默认通过） ─────────────────────

test("删故事 = C：exit 2、requiresChange、每个载体一行「reattach | exempt | retire」待裁决", (t) => {
  const repo = initRepo(t);
  const v1 = [{ id: "us-h-0" }, { id: "us-h-1" }, { id: "us-h-2" }, { id: "us-h-3" }];
  writeFile(repo, "product-blueprints/career.yaml", blueprintYaml(v1));
  writeFile(repo, "openspec/changes/chg-a/proposal.md", proposalMarkdown(["us-h-0", "us-h-2"]));
  writeFile(repo, "openspec/changes/chg-b/proposal.md", proposalMarkdown(["us-h-0"]));
  const from = commitAll(repo, "blueprint v1 + two carriers");

  writeFile(repo, "product-blueprints/career.yaml", blueprintYaml([{ id: "tnt-0" }]));
  const to = commitAll(repo, "blueprint v2: rewrite (career v1→v4 shape)");

  const human = triage(["--root", repo, "--from", from, "--to", to]);
  assert.equal(human.status, 2, human.stderr);
  assert.match(human.stdout, /C 重写/);
  assert.match(human.stdout, /chg-a {2}reattach \| exempt \| retire（三选一，待显式裁决）/);
  assert.match(human.stdout, /chg-b {2}reattach \| exempt \| retire（三选一，待显式裁决）/);

  const json = triage(["--root", repo, "--from", from, "--to", to, "--json"]);
  assert.equal(json.status, 2, json.stderr);
  const payload = JSON.parse(json.stdout);
  assert.equal(payload.triage.grade, "C");
  assert.equal(payload.triage.requiresChange, true);
  assert.equal(payload.triage.pending, 2);
  assert.deepEqual(payload.triage.dispositions, [
    { changeId: "chg-a", storyIds: ["us-h-0", "us-h-2"], action: "reattach", decided: false, candidates: ["reattach", "exempt", "retire"] },
    { changeId: "chg-b", storyIds: ["us-h-0"], action: "reattach", decided: false, candidates: ["reattach", "exempt", "retire"] },
  ]);
});

// ── 载体只在 acceptance.yaml 里登记也要被点到（无遗漏） ─────────────────────

test("载体没写 stories: 只有 acceptance.yaml：删掉它声明的故事仍点名该 change", (t) => {
  const repo = initRepo(t);
  writeFile(repo, "product-blueprints/career.yaml", blueprintYaml([{ id: "us-1" }, { id: "us-2" }, { id: "us-3" }]));
  writeFile(repo, "openspec/changes/chg-evidence/proposal.md", proposalMarkdown([], { storyNone: true }));
  writeFile(
    repo,
    "openspec/changes/chg-evidence/acceptance.yaml",
    acceptanceYaml([{ story: "us-3", scenario: "acc-us-3" }]),
  );
  const from = commitAll(repo, "blueprint v1 + evidence-only carrier");

  writeFile(repo, "product-blueprints/career.yaml", blueprintYaml([{ id: "us-1" }, { id: "us-2" }]));
  const to = commitAll(repo, "blueprint v2: drop us-3");

  const json = triage(["--root", repo, "--from", from, "--to", to, "--json"]);
  assert.equal(json.status, 2, json.stderr);
  const payload = JSON.parse(json.stdout);
  assert.equal(payload.triage.grade, "C");
  assert.deepEqual(
    payload.triage.dispositions.map((row) => [row.changeId, row.storyIds, row.decided]),
    [["chg-evidence", ["us-3"], false]],
  );
});

// ── 负例：rename 候选不得把「一删一增」算成 C ───────────────────────────────

test("rename 候选覆盖的删除仍是 B（1 改 4）：不是重写，动作是 recheck", (t) => {
  const repo = initRepo(t);
  const v1 = [{ id: "us-a" }, { id: "us-b" }, { id: "us-c" }, { id: "us-d" }];
  writeFile(repo, "product-blueprints/career.yaml", blueprintYaml(v1));
  writeFile(repo, "openspec/changes/chg-r/proposal.md", proposalMarkdown(["us-b"]));
  const from = commitAll(repo, "blueprint v1 + carrier chg-r");

  writeFile(
    repo,
    "product-blueprints/career.yaml",
    blueprintYaml([
      { id: "us-a" },
      { id: "us-b2", acc: "acc-us-b" },
      { id: "us-c" },
      { id: "us-d" },
    ]),
  );
  const to = commitAll(repo, "blueprint v2: rename us-b → us-b2 (same acceptance id)");

  const json = triage(["--root", repo, "--from", from, "--to", to, "--json"]);
  assert.equal(json.status, 2, json.stderr);
  const payload = JSON.parse(json.stdout);
  assert.equal(payload.triage.grade, "B");
  assert.equal(payload.triage.totals.removed, 1);
  assert.equal(payload.triage.totals.renameCovered, 1);
  assert.equal(payload.triage.totals.effectiveRemoved, 0);
  assert.deepEqual(payload.impact.stories.renamedCandidates, [
    { product: "career", from: "us-b", to: "us-b2", basis: "acceptance-id:acc-us-b" },
  ]);
  assert.deepEqual(payload.triage.dispositions, [
    { changeId: "chg-r", action: "recheck", storyIds: ["us-b"], decided: true },
  ]);
});

// ── 读失败 ≠ 判决：坏 ref、坏 YAML 都是 exit 1 ─────────────────────────────

test("坏 ref：exit 1，stderr 说清「解析不到」而不是输出一个档位", (t) => {
  const repo = initRepo(t);
  writeFile(repo, "product-blueprints/career.yaml", blueprintYaml([{ id: "us-1" }]));
  const sha = commitAll(repo, "blueprint v1");

  const res = triage(["--root", repo, "--from", "no-such-ref", "--to", sha]);
  assert.equal(res.status, 1);
  assert.match(res.stderr, /解析不到/);
  assert.equal(res.stdout.trim(), "");
});

test("蓝图 YAML 解析失败：拒判 exit 1（错字不得被算成「这些故事都删了」→ C）", (t) => {
  const repo = initRepo(t);
  writeFile(repo, "product-blueprints/career.yaml", blueprintYaml([{ id: "us-1" }]));
  const from = commitAll(repo, "blueprint v1");
  writeFile(repo, "product-blueprints/career.yaml", "schema: product-blueprint/v1\nuser_stories: [oops\n");
  const to = commitAll(repo, "broken blueprint");

  const res = triage(["--root", repo, "--from", from, "--to", to]);
  assert.equal(res.status, 1);
  assert.match(res.stderr, /拒判/);
  assert.match(res.stderr, /YAML 解析失败/);
});

test("缺 --from/--to：用法错误 exit 2，stderr 给出完整用法", (t) => {
  const repo = initRepo(t);
  const res = triage(["--root", repo, "--from", "HEAD"]);
  assert.equal(res.status, 2);
  assert.match(res.stderr, /--from <ref> --to <ref>/);
});

// ── 台账不参与：--db 指向不存在的文件也不创建、判决不变 ─────────────────────

test("台账缺失不影响：--db 指向不存在的路径，命令照跑且不创建该文件", (t) => {
  const repo = initRepo(t);
  writeFile(repo, "product-blueprints/career.yaml", blueprintYaml([{ id: "us-1" }]));
  const sha = commitAll(repo, "blueprint v1");
  const dbPath = path.join(repo, "never-created.db");

  const res = triage(["--root", repo, "--from", sha, "--to", sha, "--db", dbPath]);
  assert.equal(res.status, 0, res.stderr);
  assert.match(res.stdout, /A 增补/);
  assert.equal(existsSync(dbPath), false, "triage 不应打开台账（更不应创建 DB）");
});

// ── 入口接线：`tide blueprint triage` 与直接调用同一判决 ────────────────────

test("tide.mjs 委派：`tide blueprint triage` 走同一条读面（exit 0 + A 档）", (t) => {
  const repo = initRepo(t);
  writeFile(repo, "product-blueprints/career.yaml", blueprintYaml([{ id: "us-1" }]));
  const from = commitAll(repo, "blueprint v1");
  writeFile(repo, "product-blueprints/career.yaml", blueprintYaml([{ id: "us-1" }, { id: "us-2" }]));
  const to = commitAll(repo, "blueprint v2: add us-2");

  const res = triage(["--root", repo, "--from", from, "--to", to], { viaTide: true });
  assert.equal(res.status, 0, res.stderr);
  assert.match(res.stdout, /A 增补/);
  assert.equal(res.stderr, "");
});
