// tide-harness-accounting — 预算按卡的最终 harness 记账
// Run: node --test test/tide-harness-accounting.test.mjs
//
// Each test spawns the REAL CLI (scripts/tide-run-backlog.mjs) against a
// throwaway git repo + a fake `facet` bin, then reads the wave db it wrote:
// session_budget.agent / session_budget_refusals are the judge, not stdout.
//
// 判据（tide-harness-accounting-per-card 病历 2026-12-14 04:40）：doubao 的
// 小时窗满时，声明 harness: claude 的卡必须以 claude 记账并通过；同一 run 里
// 无声明的卡仍按 doubao 窗被拒——正负两例互相当对照，证明窗真的是满的。
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import Database from "better-sqlite3";
import { roundHarnessChoice } from "../scripts/tide-drive.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SCRIPT = path.join(REPO, "scripts", "tide-run-backlog.mjs");

// One fake turn: leave a real commit behind (deliverable evidence) and print
// the JSON line the facet runner parses.
const FAKE_FACET = `#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import path from "node:path";
const i = process.argv.indexOf("--work");
const work = i >= 0 ? process.argv[i + 1] : process.cwd();
writeFileSync(path.join(work, "fake-deliverable-" + process.pid + "-" + Date.now() + ".txt"), "x");
try {
  execFileSync("git", ["-C", work, "add", "-A"], { stdio: "ignore" });
  execFileSync("git", ["-C", work, "-c", "user.email=fake@tide", "-c", "user.name=fake", "commit", "-q", "-m", "fake deliverable"], { stdio: "ignore" });
} catch {}
console.log(JSON.stringify({ ok: true, text: "fake done", stopReason: "end_turn", sessionId: "fake-" + process.pid }));
`;

// A one-card plan. An implement card must name at least one file; keeping the
// list short (<4) and acceptance short (<3) makes the three-lane tier say
// doubao-acp (small card) on its own — so a claude-acp answer can only come
// from the CARD's declaration, which is exactly the layer this change moves
// into admit.
function planYaml(change, { harness = null } = {}) {
  return [
    "tasks:",
    '  - id: "1.1"',
    "    kind: implement",
    "    role: tide-implementer",
    `    change: ${change}`,
    ...(harness ? [`    harness: ${harness}`] : []),
    "    files:",
    `      - src/${change}.txt`,
    "    acceptance:",
    "      - id: card-green",
    "        kind: command-succeeds",
    `        command: node --test test/${change}.test.mjs`,
    "    cls: codeable",
    "",
  ].join("\n");
}

function fixture(changes) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "tide-accounting-"));
  const work = path.join(root, "repo");
  fs.mkdirSync(work, { recursive: true });
  execFileSync("git", ["init", "-q"], { cwd: work });
  execFileSync("git", ["-C", work, "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "--allow-empty", "-m", "base"], { cwd: work });
  for (const change of changes) {
    const dir = path.join(work, "openspec", "changes", change);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "tasks.md"), "# Tasks\n\n- [ ] 1.1 implement the thing\n");
  }
  const fake = path.join(root, "fake-facet.mjs");
  fs.writeFileSync(fake, FAKE_FACET);
  const home = path.join(root, "home");
  fs.mkdirSync(home, { recursive: true });
  return { root, work, fake, home, db: path.join(root, "tide.db") };
}

// The ACP preference plane: doubao-acp (small-card tier) declares ONE new
// session per hour, claude-acp declares none (the ledger's global default
// applies). Written to an explicit FACET_HARNESS_CONFIG so an ambient
// ~/.facet/harness.json can never leak in.
function writeHarnessConfig(fx) {
  const file = path.join(fx.home, ".facet", "harness.json");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ limits: { perHarnessPerHour: { "doubao-acp": 1 } } }));
  return file;
}

function runBacklog(fx, { changes, limit, harnessConfigFile }) {
  // Test hygiene: the ledger allows ONE open wave per fleet. If a prior spawn
  // was killed mid-exit (observed on CI), its wave lingers and the next run
  // dies in createWave with "already has an open wave" — a fixture artifact,
  // not the behaviour under test. Close leftovers before each spawn.
  try {
    const db = new Database(fx.db);
    db.prepare("UPDATE wave_ledger SET status='closed', closed_at=? WHERE status='open'").run(Date.now());
    db.close();
  } catch { /* first run: no db yet */ }
  return spawnSync(process.execPath, [
    SCRIPT,
    "--changes", changes.join(","),
    "--repo", fx.work,
    "--cwd", fx.work,
    // Run-level harness = doubao: the historical wrong accounting recorded
    // THIS name for every card. Per-card resolution must outrank it.
    "--harness", "doubao",
    "--limit", String(limit),
    "--db", fx.db,
    "--allow-in-flight",
    "--no-role",
  ], {
    cwd: fx.work,
    encoding: "utf8",
    timeout: 120_000,
    env: {
      ...process.env,
      FACET_BIN: fx.fake,
      FACET_HOME: fx.home,
      FACET_HARNESS_CONFIG: harnessConfigFile,
      GATE_WIRE_DISABLED: "1",
      TIDE_HARNESS_HEALTH_GATE: "0",
      TIDE_CONVERGENCE_ROUNDS: "1",
      TIDE_SESSION_MAX_LIVE: "99",
      TIDE_SESSION_MAX_PER_HOUR: "999",
    },
  });
}

const openDb = (file) => new Database(file);

test("doubao-acp 窗满 + 声明 claude 的卡：claude-acp 记账通过，无声明卡照旧被 doubao-acp 窗拒", () => {
  const fx = fixture(["seed", "plain", "declared"]);
  const cfg = writeHarnessConfig(fx);
  for (const [change, harness] of [["seed", null], ["plain", null], ["declared", "claude"]]) {
    fs.writeFileSync(
      path.join(fx.work, "openspec", "changes", change, "tasks.yaml"),
      planYaml(change, { harness }),
    );
  }

  // 窗满的制造：一张无声明的卡先花掉 doubao-acp 唯一的名额。它自己必须成功——
  // 这同时钉住「无声明小卡走 doubao-acp、行为与现状一致」。
  const seed = runBacklog(fx, { changes: ["seed"], limit: 1, harnessConfigFile: cfg });
  {
    const db = openDb(fx.db);
    const row = db.prepare("SELECT agent, closed_at FROM session_budget WHERE task_id = ?").get("bl-seed--1.1");
    assert.equal(row?.agent, "doubao-acp", `seed=${seed.stdout}\n${seed.stderr}`);
    assert.ok(row?.closed_at, "seed session closed");
    db.close();
  }

  // 对照 + 正例在同一个 run：plain 会解析到 doubao-acp ⇒ 窗满被拒（证明窗真的满）；
  // declared 声明 claude ⇒ 归一 claude-acp 记账并通过（修复前：轮级 doubao 记账，被
  // 同一扇 doubao 窗误杀）。
  const r = runBacklog(fx, { changes: ["plain", "declared"], limit: 2, harnessConfigFile: cfg });
  const db = openDb(fx.db);

  // 负例对照：无声明卡按 doubao-acp 闸，被小时窗拒，留 offered、无 session 行。
  const plainRefusals = db.prepare("SELECT task_id, reason FROM session_budget_refusals WHERE task_id = ?").all("bl-plain--1.1");
  assert.equal(plainRefusals.length, 1, `plain refused once — ${r.stderr}`);
  assert.equal(plainRefusals[0].reason, "max-new-per-hour-for-harness", "doubao-acp 的小时窗真的满了（负例来自真实闸）");
  // 拒绝成立即事实；波关闭后卡由 stale-offered-reclaim 回收成 queued，
  // 所以断言「不在 live 态」而不是某一个具体驻留态（2026-12-14 shard 红）。
  const plainStatus = db.prepare("SELECT status FROM task_ledger WHERE task_id = ?").get("bl-plain--1.1").status;
  assert.ok(!["running", "done", "blocked"].includes(plainStatus), `plain refused, not dispatched (status=${plainStatus})`);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM session_budget WHERE task_id = ?").get("bl-plain--1.1").n, 0);

  // 正例：声明 claude 的卡归一 claude-acp 记账并真的派发（claim + 终态关闭）。
  const row = db.prepare("SELECT agent, closed_at FROM session_budget WHERE task_id = ?").get("bl-declared--1.1");
  assert.equal(row?.agent, "claude-acp", `declared card must be accounted on claude-acp — ${r.stdout}\n${r.stderr}`);
  assert.ok(row?.closed_at, "declared session closed (no leak)");
  assert.equal(db.prepare("SELECT COUNT(DISTINCT task_id) AS n FROM task_claims WHERE task_id = ?").get("bl-declared--1.1").n, 1, "declared card really dispatched");
  assert.equal(
    db.prepare("SELECT COUNT(*) AS n FROM session_budget_refusals WHERE task_id = ?").get("bl-declared--1.1").n, 0,
    "doubao-acp 窗满不得拒绝声明 claude 的卡（就是本 change 的病历）",
  );
  db.close();
});

test("doubao-acp 窗有余：无声明卡解析到 doubao-acp 时照常按 doubao-acp 闸派发", () => {
  const fx = fixture(["plain"]);
  const cfg = writeHarnessConfig(fx);
  fs.writeFileSync(path.join(fx.work, "openspec", "changes", "plain", "tasks.yaml"), planYaml("plain"));
  const r = runBacklog(fx, { changes: ["plain"], limit: 1, harnessConfigFile: cfg });
  const db = openDb(fx.db);
  const row = db.prepare("SELECT agent, closed_at FROM session_budget WHERE task_id = ?").get("bl-plain--1.1");
  assert.equal(row?.agent, "doubao-acp", `${r.stdout}\n${r.stderr}`);
  assert.ok(row?.closed_at);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM session_budget_refusals").get().n, 0);
  assert.equal(db.prepare("SELECT COUNT(DISTINCT task_id) AS n FROM task_claims WHERE task_id = ?").get("bl-plain--1.1").n, 1);
  db.close();
});

// ── 轮级路由（plan 1.2）：tide-drive 的 roundHarnessChoice 纯决策核 ──────────
// 判据：doubao 窗满 → 连续多拍稳定选 claude，直到窗口（时间戳计数）滚动回落；
// 阈值读 harness.json 的 perHarnessPerHour，不硬编码 28/30；无凭据/无余量的
// harness 不选。旧实现在这里还读 claude 的 live 数——本测试的入参形状里没有
// 那个量，翻转的病根是从形状上删掉的，不是断言它「恰好没翻」。
const ROUTE_CFG = {
  // multi-harness（ffa9ecd92）后 primary = priority[0]；harness.json 的
  // priority 是 ["doubao","claude"]。本组用例判的是「doubao 窗满 → 退到
  // claude」，所以主力必须显式声明 doubao，priority 只表达备胎顺序——
  // 否则 priority[0] 会成为主力，断言判的就不是它写的那件事了。
  primary: "doubao",
  priority: ["doubao", "claude"],
  perHourFor: { doubao: 30, claude: "unlimited" },
  creds: { claude: true },
};

test("doubao 窗满：连续多拍稳定选 claude（不受 live 计数影响——它根本不是入参）", () => {
  const answers = [28, 29, 30, 45].flatMap((n) =>
    Array.from({ length: 3 }, () => roundHarnessChoice({ ...ROUTE_CFG, openedInWindow: { doubao: n } })));
  assert.deepEqual([...new Set(answers)], ["claude"], `窗满时每一拍都必须选 claude：${answers}`);
});

test("doubao 窗滚动回落：阈值以下回到 doubao", () => {
  assert.equal(roundHarnessChoice({ ...ROUTE_CFG, openedInWindow: { doubao: 27 } }), "doubao");
  assert.equal(roundHarnessChoice({ ...ROUTE_CFG, openedInWindow: { doubao: 0 } }), "doubao");
});

test("阈值由 harness.json 的 perHarnessPerHour 驱动，不硬编码 28/30", () => {
  // doubao 上限 100：窗到 29 远未满 → doubao（旧硬编码 ">= 28" 会误翻 claude）。
  assert.equal(
    roundHarnessChoice({ ...ROUTE_CFG, perHourFor: { doubao: 100 }, openedInWindow: { doubao: 29 } }),
    "doubao",
  );
  // doubao 上限 3：窗到 1（余 2 槽）即切换 → claude。
  assert.equal(
    roundHarnessChoice({ ...ROUTE_CFG, perHourFor: { doubao: 3 }, openedInWindow: { doubao: 1 } }),
    "claude",
  );
});

test("claude 凭据不可见：不选没有凭据的 harness，回 doubao", () => {
  assert.equal(
    roundHarnessChoice({ ...ROUTE_CFG, creds: { claude: false }, openedInWindow: { doubao: 30 } }),
    "doubao",
  );
});

test("回退顺序取自配置的 priority（首个可用者）", () => {
  const cfg = { ...ROUTE_CFG, priority: ["codex", "claude"], creds: { codex: true, claude: true } };
  assert.equal(roundHarnessChoice({ ...cfg, openedInWindow: { doubao: 30 } }), "codex");
  assert.equal(
    roundHarnessChoice({ ...cfg, creds: { codex: false, claude: true }, openedInWindow: { doubao: 30 } }),
    "claude",
  );
});

test("steward 不再硬编码 doubao，lane 统一取轮级 harness", () => {
  const src = fs.readFileSync(path.join(REPO, "scripts", "tide-drive.mjs"), "utf8");
  assert.ok(!/p\.mode === "steward" \? "doubao"/.test(src), "steward 的 doubao 三目必须已删除");
  assert.ok(/"--harness", harness\b/.test(src), "lane 的 harness 统一取轮级解析结果");
});

test("记账一致性：task.claimed 的 agent 必须等于卡级 harness（轮级 doubao-cdp + 卡级 claude-acp → 两账都是 claude-acp）", () => {
  // 病历（2026-12-19 实测）：轮级 --harness doubao，卡声明 claude，
  // session_budget.agent=claude 但 task.claimed.detail.agent=backlog-doubao。
  // 判据：两张账面必须答出同一个 harness（tide-harness-accounting：预算按卡的
  // 最终 harness 记账；claim 面同理，否则「谁在跑这张卡」有两个答案）。
  const fx = fixture(["declared"]);
  const cfg = writeHarnessConfig(fx);
  fs.writeFileSync(
    path.join(fx.work, "openspec", "changes", "declared", "tasks.yaml"),
    planYaml("declared", { harness: "claude" }),
  );
  const r = runBacklog(fx, { changes: ["declared"], limit: 1, harnessConfigFile: cfg });
  const db = openDb(fx.db);
  try {
    const session = db.prepare("SELECT agent FROM session_budget WHERE task_id = ?").get("bl-declared--1.1");
    assert.equal(session?.agent, "claude-acp", `session_budget 记为卡级 claude-acp — ${r.stdout}\n${r.stderr}`);

    const claimEvent = db.prepare(
      "SELECT detail FROM task_events WHERE task_id = ? AND kind = 'task.claimed' ORDER BY at DESC LIMIT 1"
    ).get("bl-declared--1.1");
    assert.ok(claimEvent, "task.claimed 事件存在");
    const claimAgent = JSON.parse(claimEvent.detail).agent;
    // 负例自证：修复前这里是 backlog-doubao（轮级），与 session 的 claude-acp 分叉。
    assert.equal(claimAgent, "backlog-claude-acp",
      `claim 的 agent 必须跟卡级 harness：期望 backlog-claude-acp，实得 ${claimAgent}`);
  } finally {
    db.close();
  }
});
