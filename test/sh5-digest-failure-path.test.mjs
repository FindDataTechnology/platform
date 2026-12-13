// sh5-tail 验证实现 — account-for-digest-delivery 5.4 + classify-turn-errors 4.1/5.3
//
// 本文件钉两件事：
//   A. digest 失败路径（真库 + 真订阅行 + stub chatHistory）：
//      ① canMirror()=false → failed=1、lastSentAt/lastRunAt 都不前移、每条订阅恰一条 warn；
//      ② 下一 tick 恢复可写 → sent=1、两个时点前移、内容真落进 stub chatHistory；
//      ③ recordMessage 抛错 → failed=1 + warn + 两个时点都不推进。
//   B. 错误码优先分类（5.3）：-32005 空回合带码 → model_upstream（≠ business_refused）；
//      同文本无码也不再落 business_refused。
//   C. UI 读面源码扫描（5.4「尚未投递」）：本机 web/ 无 node_modules、无 tsx，按
//      web/src/components/recruitment/RecruitmentApplyModal.render.test.ts 的范式做
//      源码静态断言，不挂载 React；真实渲染验证见文件末注释的未解项。
//
// 运行（单文件，禁全量）：
//   node --test test/sh5-digest-failure-path.test.mjs

import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const tmpRoot = mkdtempSync(path.join(tmpdir(), "sh5-digest-"));
// db.js 在模块加载时读 DB_PATH（db.js:20），必须在 import 之前设好。
process.env.DB_PATH = path.join(tmpRoot, "app.db");
process.env.PLATFORM_DATA_DIR = tmpRoot;

const dbModule = await import("../db.js");
const { createFleetDatabase } = await import("../server/routes/fleets-db.js");
const { runDueDigests, determineDueSubscriptions } = await import("../server/fleet-digest.js");
const { classifyErrorKind, shapeTurnOutcome } = await import("../server/fleet-events.js");

await dbModule.initDb();

after(() => {
  rmSync(tmpRoot, { recursive: true, force: true });
});

const NOW = 1_800_000_000_000;

/** 真 fleet 库（临时 sqlite 文件），返回 db 句柄。 */
function makeFleetDb(tag) {
  return createFleetDatabase({ file: path.join(tmpRoot, `f-${tag}-${Math.random().toString(36).slice(2, 8)}.db`) });
}

function makeFleet(db, id, ownerEmail = "owner@test.example") {
  return db.createFleet({ id, name: `验证集群 ${id}`, ownerEmail, state: "active" });
}

/** 捕获 warn 的 log 注入：与生产 `log.warn?.(...)` 同形。 */
function captureLog() {
  const warns = [];
  return { warns, log: { warn: (msg) => warns.push(String(msg)) } };
}

const EMPTY_TURN_TEXT = "turn ended without any assistant output (model unavailable or refused)";

// ── A① 不可写（canMirror=false）：失败记账、不前移时点、每订阅一条 warn ────────

test("A① canMirror=false: failed=1、时点不前移、每条订阅恰一条 warn（5.4 失败也要记账）", async () => {
  const db = makeFleetDb("ro");
  const f1 = makeFleet(db, "fleet-ro-1");
  const f2 = makeFleet(db, "fleet-ro-2");
  db.upsertDigestSub({ id: "dg_sh5_ro1", fleetId: f1.id, ownerEmail: f1.ownerEmail, cadence: "daily" });
  db.upsertDigestSub({ id: "dg_sh5_ro2", fleetId: f2.id, ownerEmail: f2.ownerEmail, cadence: "daily" });

  const readonlyHistory = {
    canMirror: () => false,
    sessionExists: () => false,
    createSession: () => {},
    recordMessage: () => {},
    setTitle: () => {},
  };
  const { warns, log } = captureLog();

  const out = await runDueDigests({ db, chatHistory: readonlyHistory, now: NOW, log });

  assert.equal(out.due, 2);
  assert.equal(out.sent, 0);
  assert.equal(out.skipped, 0);
  assert.equal(out.failed, 2);

  for (const sub of db.listDigestSubscriptions({})) {
    assert.equal(sub.lastSentAt, null, `${sub.id}: lastSentAt 不得前移`);
    assert.equal(sub.lastRunAt, null, `${sub.id}: lastRunAt 不得前移`);
  }
  // 每条订阅恰一条 warn（warn 在 per-sub 循环内，不是每 tick 全局一条）。
  assert.equal(warns.length, 2, `warn 应按订阅各一条，实际 ${warns.length}`);
  assert.ok(warns.some((w) => w.includes("dg_sh5_ro1") && /not writable|cannot mirror/i.test(w)), "warn 含 sub.id 与不可写原因");
  assert.ok(warns.some((w) => w.includes("dg_sh5_ro2") && /not writable|cannot mirror/i.test(w)), "warn 含 sub.id 与不可写原因");

  // 下一轮 tick 仍被判为到期（周期不推进 → 重试）。
  assert.equal(determineDueSubscriptions({ db, now: NOW + 1000 }).length, 2);
});

// ── A② 恢复可写：下一 tick 成功投递，时点前移，内容真落进 chatHistory ──────────

test("A② 恢复可写后下一 tick: sent=1、时点前移、内容落入 stub chatHistory", async () => {
  const db = makeFleetDb("rw");
  const fleet = makeFleet(db, "fleet-rw-1");
  db.upsertDigestSub({ id: "dg_sh5_rw", fleetId: fleet.id, ownerEmail: fleet.ownerEmail, cadence: "daily" });

  // 第一个 tick：不可写（与 A① 同路径，留一个失败前置状态）。
  const readonlyHistory = { canMirror: () => false, createSession: () => {}, recordMessage: () => {} };
  const first = await runDueDigests({ db, chatHistory: readonlyHistory, now: NOW, log: { warn() {} } });
  assert.equal(first.failed, 1);
  assert.equal(db.listDigestSubscriptions({})[0].lastSentAt, null);

  // 第二个 tick：恢复可写。
  const delivered = [];
  const writableHistory = {
    canMirror: () => true,
    sessionExists: () => false,
    createSession: () => {},
    recordMessage: (sid, role, body, _blocks, owner) => delivered.push({ sid, role, body, owner }),
    setTitle: () => {},
  };
  const { warns, log } = captureLog();
  const NOW2 = NOW + 3600_000;
  const out = await runDueDigests({ db, chatHistory: writableHistory, now: NOW2, log });

  assert.equal(out.due, 1);
  assert.equal(out.sent, 1);
  assert.equal(out.failed, 0);
  assert.equal(warns.length, 0, "成功路径不得出 warn");

  const row = db.listDigestSubscriptions({})[0];
  assert.equal(row.lastSentAt, NOW2, "lastSentAt 前移到本次时刻");
  assert.equal(row.lastRunAt, NOW2, "lastRunAt 前移到本次时刻");

  assert.equal(delivered.length, 1);
  assert.equal(delivered[0].sid, "fleet-digest:dg_sh5_rw");
  assert.equal(delivered[0].role, "assistant");
  assert.equal(delivered[0].owner, fleet.ownerEmail);
  assert.match(delivered[0].body, /集群日报/);
  assert.match(delivered[0].body, /验证集群 fleet-rw-1/);

  // 窗口克制：刚投递，下一 tick 不再到期。
  assert.equal(determineDueSubscriptions({ db, now: NOW2 + 1000 }).length, 0);
});

// ── A③ recordMessage 抛错：失败记账 + warn，两个时点都不推进 ──────────────────

test("A③ recordMessage 抛错: failed=1 + warn、lastRunAt/lastSentAt 都不前移、下轮仍 due", async () => {
  const db = makeFleetDb("throw");
  const fleet = makeFleet(db, "fleet-throw-1");
  db.upsertDigestSub({ id: "dg_sh5_thr", fleetId: fleet.id, ownerEmail: fleet.ownerEmail, cadence: "daily" });

  const throwingHistory = {
    canMirror: () => true,
    sessionExists: () => false,
    createSession: () => {},
    recordMessage: () => { throw new Error("db locked"); },
    setTitle: () => {},
  };
  const { warns, log } = captureLog();

  const out = await runDueDigests({ db, chatHistory: throwingHistory, now: NOW, log });

  assert.equal(out.sent, 0);
  assert.equal(out.failed, 1);
  assert.equal(warns.length, 1);
  assert.ok(warns[0].includes("dg_sh5_thr"));
  assert.match(warns[0], /db locked/);

  const row = db.listDigestSubscriptions({})[0];
  assert.equal(row.lastRunAt, null, "抛错分支不得 touchDigestRun");
  assert.equal(row.lastSentAt, null);
  assert.equal(determineDueSubscriptions({ db, now: NOW + 1000 }).length, 1);
});

// ── B 5.3：码优先 — -32005 空回合落 model_upstream，不落 business_refused ─────

test("B5.3: -32005 空回合带码 → model_upstream；同文本无码也不是 business_refused", () => {
  const shaped = shapeTurnOutcome({ ok: false, error: EMPTY_TURN_TEXT, code: -32005 });
  assert.equal(shaped.errorKind, "model_upstream");
  assert.notEqual(shaped.errorKind, "business_refused");

  // 无码：正则已收窄，真实落点不得是 business_refused；该文案不命中上游词表，
  // 按兜底落 other（与既有测试 line 234 的 notEqual 口径一致，这里钉住真实落点）。
  const textOnly = shapeTurnOutcome({ ok: false, error: EMPTY_TURN_TEXT });
  assert.notEqual(textOnly.errorKind, "business_refused", "裸 refused 不再被业务拒绝正则收走");
  assert.equal(textOnly.errorKind, "other", "无码空回合文本兜底落 other");

  // 码表其余折叠位的 sanity（与 fleet-events.js ERROR_CODE_KIND 对齐）。
  assert.equal(classifyErrorKind("agent runtime exited mid-turn", { code: -32002 }), "other");
  assert.equal(classifyErrorKind("outbound withheld by disclosure gate", { code: -32013 }), "business_refused");
});

// ── C UI 读面源码扫描：lastSentAt==null → 尚未投递（中英双 locale）────────────
// 限制：本机 web/ 无 node_modules、无 tsx，未做真实组件渲染；以下为源码静态断言。
// 解除条件：在 web/ 安装依赖后，把本断言升级为 React 挂载渲染测试（参考
// RecruitmentApplyModal.render.test.ts 的范式），跑 `npm test` 对应组件用例。

test("C UI 源码: lastSentAt==null 分支渲染 digestNeverSent，非空渲染 digestLastSent（中英 copy 在）", () => {
  const strip = readFileSync(path.join(here, "../web/src/components/fleet/OwnerBoardStrip.tsx"), "utf8");
  assert.match(strip, /digest\[0\]\.lastSentAt == null/, "存在 lastSentAt == null 的空态分支");
  assert.match(strip, /digestNeverSent/, "空态绑定 digestNeverSent");
  assert.match(strip, /digestLastSent/, "已投递绑定 digestLastSent");
  assert.match(strip, /toLocaleString\(/, "已投递时刻经 toLocaleString 格式化");

  for (const [locale, zh] of [["en", false], ["zh-CN", true]]) {
    const bundle = JSON.parse(readFileSync(path.join(here, `../web/src/locales/${locale}/common.json`), "utf8"));
    const copy = bundle.fleets?.board ?? {};
    assert.ok(copy.digestNeverSent?.trim(), `${locale}: digestNeverSent 非空`);
    assert.ok(copy.digestLastSent?.trim(), `${locale}: digestLastSent 非空`);
    if (zh) assert.match(copy.digestNeverSent, /尚未投递/);
  }
});
