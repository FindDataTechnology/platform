// 槽位配额按 pack 分账（facet-slot-policy-by-pack 1.1）。
//
// 判据面（card bl-facet-slot-policy-by-pack--1.1）：
//   per-pack-cap-enforced      — harness.json limits.perPack={tide:2} 时第 3 个
//                                pack=tide 的 admit 被拒且 reason=max-pack-sessions，
//                                durable refusal 行照落；负例①未配 perPack 时行为
//                                与现状等价（单 pack 不回归）②tide 满而 other 空闲时
//                                tide 的 admit 不吃 other 的份额（配额互斥）。
//   pack-attribution-on-row    — admitSession 写入的行可回答「槽位属于哪个 pack」；
//                                旧调用不传 pack 时列值为 null，读取面不破。
//
// 每条判据都走真实链路：harness.json 落盘 → loadHarnessConfig() → packLimitFor()
// → admitSession() → 真 SQLite 行/拒绝行。不是构造 payload 断言对象。
//
// Run: node --test lib/session-budget-pack.test.js

import assert from "node:assert/strict";
import { test } from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "session-budget-pack-"));
const harnessFile = path.join(dir, "harness.json");
process.env.FACET_HARNESS_CONFIG = harnessFile;
// The task tables (session_budget lives there) are behind the rollback switch;
// a stray env value in a CI job must not turn these tests into a no-op.
delete process.env.TIDE_TASK_LEDGER_DISABLED;

const {
  configureWaveLedgerDb,
  closeWaveDb,
  getWaveDb,
  admitSession,
  closeSession,
  sessionBudgetStatus,
  listBudgetRefusals,
  sessionBudgetPackColumnPlan,
} = await import("./wave-ledger.js");
const { loadHarnessConfig, packLimitFor, harnessPoolFor } = await import("../facet/cli/harness-config.mjs");

// Wide env-side limits so the ONLY ceiling that can refuse these admits is the
// pack quota under test (a refusal from maxLive/maxChildren would be a false
// green: right verdict word, wrong decider).
const WIDE = Object.freeze({
  maxLive: 99,
  maxNewPerHour: 999,
  maxChildrenPerSession: 99,
  windowMs: 60 * 60 * 1000,
});

function writeHarnessConfig(doc) {
  fs.writeFileSync(harnessFile, JSON.stringify({ schema: "facet-harness-config/v1", ...doc }, null, 2));
}

function freshDb(name) {
  closeWaveDb();
  const file = path.join(dir, `${name}.db`);
  configureWaveLedgerDb(file);
  return file;
}

/**
 * Exactly the chain a caller runs: read the facet config, resolve this pack's
 * share, admit with it. If the cap is only reachable by hand-passing a number
 * no caller computes, the acceptance would be green on an unreachable path.
 */
function admitAsPack({ sessionId, pack, extra = {} }) {
  const config = loadHarnessConfig();
  const maxPackSessions = packLimitFor({ pack, config });
  return admitSession({ sessionId, pack, maxPackSessions, limits: WIDE, ...extra });
}

function rows(sql, ...args) {
  return getWaveDb().prepare(sql).all(...args);
}

test("配额：perPack={tide:2} ⇒ 第 3 个 tide 被拒 max-pack-sessions，拒绝行落库，other 照常通过", () => {
  freshDb("cap-enforced");
  writeHarnessConfig({ limits: { perPack: { tide: 2 } } });

  assert.equal(admitAsPack({ sessionId: "t1", pack: "tide" }).ok, true);
  assert.equal(admitAsPack({ sessionId: "t2", pack: "tide" }).ok, true);

  const refused = admitAsPack({ sessionId: "t3", pack: "tide" });
  assert.equal(refused.ok, false, "第 3 个 tide 必须被拒，否则配额形同虚设");
  assert.equal(refused.reason, "max-pack-sessions");
  assert.equal(refused.pack, "tide");
  assert.equal(refused.liveForPack, 2);

  // durable refusal 行照落：读面能回答「谁在哪个 pack 上被拒」
  const refusalRows = rows("SELECT session_id, reason, pack FROM session_budget_refusals ORDER BY id");
  assert.equal(refusalRows.length, 1);
  assert.equal(refusalRows[0].session_id, "t3");
  assert.equal(refusalRows[0].reason, "max-pack-sessions");
  assert.equal(refusalRows[0].pack, "tide");
  const readFace = listBudgetRefusals({ limit: 10 });
  assert.equal(readFace.at(-1).reason, "max-pack-sessions");
  assert.equal(readFace.at(-1).pack, "tide");

  // 同一时刻 other 的 admit 照常通过（配额是分账，不是全局限流）
  const other = admitAsPack({ sessionId: "o1", pack: "other" });
  assert.equal(other.ok, true);

  // 被拒的 tide 没有偷偷落行
  assert.equal(rows("SELECT COUNT(*) AS n FROM session_budget WHERE pack = 'tide'").at(0).n, 2);
  assert.equal(rows("SELECT COUNT(*) AS n FROM session_budget").at(0).n, 3);
});

test("负例①：未配 perPack ⇒ 旧调用（无 pack 标签）行为与现状等价", () => {
  freshDb("no-perpack");
  writeHarnessConfig({ limits: { total: 11 } });

  // 旧调用形状：没有 pack，也没有 maxPackSessions（既有调用方原样）
  for (const id of ["legacy-1", "legacy-2", "legacy-3"]) {
    const r = admitSession({ sessionId: id, parentId: "mgr", agent: "doubao", limits: WIDE });
    assert.equal(r.ok, true, `${id} 在未配置 perPack 时必须通过（单 pack 不回归）`);
  }
  // packLimitFor 对未配置的 pack 是 Infinity，不是 0
  assert.equal(packLimitFor({ pack: "tide", config: loadHarnessConfig() }), Infinity);

  const legacyRows = rows("SELECT session_id, parent_id, agent, pack, closed_at FROM session_budget ORDER BY session_id");
  assert.deepEqual(legacyRows.map((r) => r.session_id), ["legacy-1", "legacy-2", "legacy-3"]);
  assert.ok(legacyRows.every((r) => r.pack === null), "旧调用不传 pack ⇒ 列值为 null");
  assert.ok(legacyRows.every((r) => r.agent === "doubao" && r.closed_at === null));

  // 读取面不破：旧字段一个不少，新增 packs 只是增量
  const status = sessionBudgetStatus({ limits: WIDE, parentId: "mgr" });
  assert.equal(status.live, 3);
  assert.equal(status.children, 3);
  assert.equal(status.free, 96);
  assert.deepEqual(status.packs, {});
  for (const key of ["free", "perHourRemaining", "childrenRemaining", "limits", "live", "openedInWindow", "children", "parentId"]) {
    assert.ok(key in status, `读取面缺字段 ${key}`);
  }
});

test("负例②：tide 配额满而 other 空闲 ⇒ tide 被拒且不吃 other 份额；other 用自己的份额", () => {
  freshDb("mutual-exclusion");
  writeHarnessConfig({ limits: { perPack: { tide: 2, other: 2 } } });

  assert.equal(admitAsPack({ sessionId: "t1", pack: "tide" }).ok, true);
  assert.equal(admitAsPack({ sessionId: "t2", pack: "tide" }).ok, true);

  // 连试两次：配额满不是一次性拒绝，to other 的份额一次也不该被 tide 吃掉
  const firstTry = admitAsPack({ sessionId: "t3", pack: "tide" });
  const secondTry = admitAsPack({ sessionId: "t4", pack: "tide" });
  assert.equal(firstTry.ok, false);
  assert.equal(secondTry.ok, false);
  assert.equal(firstTry.reason, "max-pack-sessions");
  assert.equal(rows("SELECT COUNT(*) AS n FROM session_budget WHERE pack = 'tide'").at(0).n, 2);

  // other 的份额完整：2 个都能进，第 3 个按它自己的名字被拒
  assert.equal(admitAsPack({ sessionId: "o1", pack: "other" }).ok, true);
  assert.equal(admitAsPack({ sessionId: "o2", pack: "other" }).ok, true);
  const otherRefused = admitAsPack({ sessionId: "o3", pack: "other" });
  assert.equal(otherRefused.ok, false);
  assert.equal(otherRefused.reason, "max-pack-sessions");
  assert.equal(otherRefused.pack, "other");

  const byPack = rows("SELECT pack, COUNT(*) AS n FROM session_budget WHERE closed_at IS NULL GROUP BY pack ORDER BY pack");
  assert.deepEqual(byPack, [{ pack: "other", n: 2 }, { pack: "tide", n: 2 }]);
  const refusals = rows("SELECT reason, pack FROM session_budget_refusals ORDER BY id");
  assert.deepEqual(refusals, [
    { reason: "max-pack-sessions", pack: "tide" },
    { reason: "max-pack-sessions", pack: "tide" },
    { reason: "max-pack-sessions", pack: "other" },
  ]);
});

test("归属：行可回答 pack；status 读到每 pack 活会话数；关闭后不再占额", () => {
  freshDb("attribution");
  writeHarnessConfig({ limits: { perPack: { tide: 1, other: 1 } } });

  const admitted = admitAsPack({ sessionId: "t1", pack: " tide " }); // 标签两端空白不是另一个 pack
  assert.equal(admitted.ok, true);
  assert.equal(admitted.pack, "tide");
  assert.equal(rows("SELECT pack FROM session_budget WHERE session_id = 't1'").at(0).pack, "tide");

  assert.equal(admitAsPack({ sessionId: "o1", pack: "other" }).ok, true);
  assert.deepEqual(sessionBudgetStatus({ limits: WIDE }).packs, { other: 1, tide: 1 });

  // 关闭一个 tide 会话 ⇒ tide 的 1 个槽位归还，other 的份额不受影响
  closeSession({ sessionId: "t1" });
  assert.equal(admitAsPack({ sessionId: "t2", pack: "tide" }).ok, true);
  assert.deepEqual(sessionBudgetStatus({ limits: WIDE }).packs, { other: 1, tide: 1 });
});

test("兜底池：claude-acp + codex-acp 合计 live 最多 8，非成员不占池额", () => {
  freshDb("harness-pool");
  writeHarnessConfig({
    limits: { perHarnessPools: { "big-card-fallback": { members: ["codex-acp", "claude-acp"], maxLive: 8 } } },
  });
  const config = loadHarnessConfig();
  const pool = harnessPoolFor({ id: "big-card-fallback", config });
  assert.deepEqual(pool, { id: "big-card-fallback", members: ["codex-acp", "claude-acp"], maxLive: 8 });

  for (let i = 0; i < 3; i++) {
    const r = admitSession({ sessionId: `cx-${i}`, parentId: "mgr", agent: "codex-acp", limits: WIDE, harnessPool: pool });
    assert.equal(r.ok, true, `codex #${i + 1} 应通过`);
  }
  for (let i = 0; i < 5; i++) {
    const r = admitSession({ sessionId: `cl-${i}`, parentId: "mgr", agent: "claude-acp", limits: WIDE, harnessPool: pool });
    assert.equal(r.ok, true, `claude #${i + 1} 应通过`);
  }

  for (const agent of ["codex-acp", "claude-acp"]) {
    const refused = admitSession({ sessionId: `over-${agent}`, parentId: "mgr", agent, limits: WIDE, harnessPool: pool });
    assert.equal(refused.ok, false, `${agent} 第 9 个必须被池上限拒绝`);
    assert.equal(refused.reason, "max-harness-pool-live");
  }
  assert.equal(rows("SELECT COUNT(*) AS n FROM session_budget WHERE agent IN ('codex-acp','claude-acp')").at(0).n, 8);
  const refusals = rows("SELECT reason FROM session_budget_refusals ORDER BY id");
  assert.deepEqual(refusals.map((r) => r.reason), ["max-harness-pool-live", "max-harness-pool-live"]);

  // 非成员不受池限制、也不占池额
  const nonMember = admitSession({ sessionId: "d1", parentId: "mgr", agent: "doubao-cdp", limits: WIDE, harnessPool: pool });
  assert.equal(nonMember.ok, true);
  assert.equal(rows("SELECT COUNT(*) AS n FROM session_budget WHERE closed_at IS NULL AND agent IN ('codex-acp','claude-acp')").at(0).n, 8);

  // 关闭一个成员 ⇒ 池释放一格，可再 admit 成员
  closeSession({ sessionId: "cx-0" });
  const again = admitSession({ sessionId: "cx-new", parentId: "mgr", agent: "codex-acp", limits: WIDE, harnessPool: pool });
  assert.equal(again.ok, true);
  assert.equal(rows("SELECT COUNT(*) AS n FROM session_budget WHERE closed_at IS NULL AND agent IN ('codex-acp','claude-acp')").at(0).n, 8);
  const status = sessionBudgetStatus({ limits: WIDE });
  assert.equal(status.live, 9, "8 个池成员 + 1 个 doubao-cdp 非成员");
});

test("升级路径：老库（无 pack 列）打开即补列，历史行为 null、新行为带标签", () => {
  const legacyFile = path.join(dir, "legacy.db");
  // 真·老形状：session_budget / session_budget_refusals 都没有 pack 列
  const legacy = new Database(legacyFile);
  legacy.exec(`CREATE TABLE session_budget (
    session_id TEXT PRIMARY KEY,
    task_id TEXT,
    parent_id TEXT,
    agent TEXT,
    opened_at INTEGER NOT NULL,
    closed_at INTEGER
  )`);
  legacy.exec(`CREATE TABLE session_budget_refusals (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    wave_id TEXT,
    session_id TEXT,
    task_id TEXT,
    parent_id TEXT,
    reason TEXT NOT NULL,
    live INTEGER NOT NULL,
    opened_in_window INTEGER NOT NULL,
    children INTEGER NOT NULL,
    at INTEGER NOT NULL
  )`);
  legacy.prepare("INSERT INTO session_budget (session_id, task_id, parent_id, agent, opened_at) VALUES (?, ?, ?, ?, ?)")
    .run("old-1", null, "mgr", "doubao", Date.now());
  legacy.prepare("INSERT INTO session_budget_refusals (reason, live, opened_in_window, children, at) VALUES (?, ?, ?, ?, ?)")
    .run("max-live-sessions", 7, 7, 0, Date.now());
  legacy.close();

  closeWaveDb();
  configureWaveLedgerDb(legacyFile);
  writeHarnessConfig({ limits: { perPack: { tide: 1 } } });

  // 打开即补列：老行仍有 pack 值（null），且新 admit 能带标签
  assert.equal(rows("SELECT pack FROM session_budget WHERE session_id = 'old-1'").at(0).pack, null);
  assert.equal(rows("SELECT pack FROM session_budget_refusals WHERE reason = 'max-live-sessions'").at(0).pack, null);
  const fresh = admitAsPack({ sessionId: "new-1", pack: "tide" });
  assert.equal(fresh.ok, true, "补列后新 admit 必须正常落行");
  assert.equal(rows("SELECT pack FROM session_budget WHERE session_id = 'new-1'").at(0).pack, "tide");
  // 历史行照旧计数（不因补列被读漏）
  assert.equal(sessionBudgetStatus({ limits: WIDE }).live, 2);

  // 纯函数面：迁移计划只对缺列出 ALTER
  assert.deepEqual(sessionBudgetPackColumnPlan([]), ["ALTER TABLE session_budget ADD COLUMN pack TEXT"]);
  assert.deepEqual(sessionBudgetPackColumnPlan(["session_id", "pack"]), []);
});
