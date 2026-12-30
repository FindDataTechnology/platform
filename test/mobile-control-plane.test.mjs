// Pure-rule tests for the phone's read-only control plane.
//
// The two failures these tests exist to prevent are both silent on a phone:
//   1. a goal with no `stats` block rendered as "0/12" — the screen says
//      "nothing is running" when the truth is "we do not know";
//   2. 503 ("this instance has no ledger DB") collapsed into an empty list.
// Both look fine in a screenshot and both are wrong, so they are pinned here.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SRC = readFileSync(path.join(ROOT, "packages/core/src/mobile-control-plane.ts"), "utf8");

const TIME_SRC = readFileSync(path.join(ROOT, "packages/core/src/mobile-time.ts"), "utf8");
const TIME_INLINE = TIME_SRC.replace(/^import .*$/gm, "").replace(/export function /g, "function ");

async function loadModule() {
  // Same approach as test/mobile-projects.test.mjs: Node erases the TS itself,
  // only the extensionless imports (`./api/http`, `./mobile-time`) are handled
  // here. The http stub reads a per-test responder so the fetch mapping
  // (404/503/200) can be exercised; the time helper is INLINED from the real
  // source so this test cannot pass against a stale copy.
  let body = SRC.replace(
    /^import \{ http \} from "\.\/api\/http";$/m,
    'const http = async (url) => globalThis.__cpHttp(url);',
  );
  assert.ok(!body.includes("./api/http"), "the http import must be stubbed out");
  assert.ok(body.includes('from "./mobile-time"'), "the kernel is expected to read timestamps through ./mobile-time");
  body = body.replace(/^import \{ readTimestamp \} from "\.\/mobile-time";$/m, TIME_INLINE);
  const dir = mkdtempSync(path.join(tmpdir(), "mobile-control-plane-"));
  const file = path.join(dir, "mobile-control-plane.mts");
  writeFileSync(file, body);
  return import(pathToFileURL(file).href);
}

const m = await loadModule();

// 时间戳助手单独加载（真源码，不是抄一份）：内核用它，测试也直接验它。
async function loadTime() {
  const dir = mkdtempSync(path.join(tmpdir(), "mobile-time-"));
  const file = path.join(dir, "mobile-time.mts");
  writeFileSync(file, TIME_SRC.replace(/^import .*$/gm, ""));
  return import(pathToFileURL(file).href);
}
const t = await loadTime();

function respondWith(status, payload) {
  globalThis.__cpHttp = async () => ({ ok: status >= 200 && status < 300, status, async json() { return payload; } });
}

test("normalizeGoalSummaries: goals with an open round come first, then newest", () => {
  const rows = m.normalizeGoalSummaries({
    goals: [
      { goalId: "idle-old", status: "completed", updatedAt: "2026-01-01T00:00:00Z" },
      { goalId: "idle-new", status: "completed", updatedAt: "2026-06-01T00:00:00Z" },
      {
        goalId: "running",
        status: "open",
        updatedAt: "2026-02-01T00:00:00Z",
        openRound: { roundNumber: 5, status: "open" },
      },
      { goalId: "paused", status: "paused", updatedAt: "2026-03-01T00:00:00Z", pauseReason: "额度用尽" },
    ],
  });
  assert.deepEqual(rows.map((g) => g.id), ["running", "paused", "idle-new", "idle-old"]);
  assert.equal(rows[0].openRound.number, 5);
  assert.equal(rows[1].pauseReason, "额度用尽");
});

test("normalizeGoalSummaries: a missing stats block is null, never 0/0", () => {
  const [withStats, without] = m.normalizeGoalSummaries([
    { goalId: "a", stats: { totalRounds: 4, maxRounds: 12, verifiedRounds: 4, openRounds: 0, roundsRemaining: 8 } },
    { goalId: "b" },
  ]);
  assert.equal(withStats.rounds.total, 4);
  assert.equal(m.goalRoundsLabel(withStats), "4/12");
  assert.equal(without.rounds, null, "no stats ⇒ unknown, not zero");
  assert.equal(m.goalRoundsLabel(without), "", "the phone must show nothing rather than 0/0");
});

test("normalizeGoalSummaries: drops rows with no id, falls back title to id", () => {
  const rows = m.normalizeGoalSummaries([{ title: "no id" }, { goalId: "" }, { goalId: "x" }]);
  assert.deepEqual(rows.map((g) => g.id), ["x"]);
  assert.equal(rows[0].title, "x");
});

test("normalizeGoalSummaries: accepts a bare array and snake_case", () => {
  const rows = m.normalizeGoalSummaries([{ goal_id: "s", space: "mobile", updated_at: "2026-02-02T00:00:00Z" }]);
  assert.equal(rows[0].id, "s");
  assert.equal(rows[0].updatedAt, "2026-02-02T00:00:00Z");
});

test("normalizeAbilities: drops id-less rows, alphabetical by id, flags deprecated", () => {
  const rows = m.normalizeAbilities({
    schema: "ability-catalog/2",
    abilities: [
      { id: "zeta", name: "Zeta", stableVersion: "2.0.0", latestVersion: "2.1.0" },
      { id: "alpha" },
      { name: "no id" },
      { id: "beta", deprecated: true },
    ],
  });
  assert.deepEqual(rows.map((a) => a.id), ["alpha", "beta", "zeta"]);
  assert.equal(rows[0].name, "alpha", "name falls back to id");
  assert.equal(rows[1].deprecated, true);
  assert.equal(m.abilityVersionLabel(rows[2]), "2.0.0", "stable channel wins over latest");
  assert.equal(m.abilityVersionLabel(rows[0]), "", "no version ⇒ empty, not 'undefined'");
});

test("groupAbilitiesByDomain: sorted domains, absent domain last", () => {
  const groups = m.groupAbilitiesByDomain([
    { id: "a", name: "a", domain: null },
    { id: "b", name: "b", domain: "legal" },
    { id: "c", name: "c", domain: "finance" },
  ]);
  assert.deepEqual(groups.map((g) => g.domain), ["finance", "legal", null]);
});

test("fetch mapping: 503 is unavailable, 404 is absent — neither is an empty list", async () => {
  respondWith(503, { ok: false, error: "GOAL_LOOP_PG_REQUIRED" });
  await assert.rejects(m.fetchGoalSummaries(), (err) => m.isControlPlaneUnavailable(err));
  respondWith(404, { err: "not found" });
  await assert.rejects(m.fetchAbilities(), (err) => m.isControlPlaneAbsent(err));
  assert.equal(m.isControlPlaneAbsent(new m.ControlPlaneUnavailableError("/x")), false);
  assert.equal(m.isControlPlaneUnavailable(new m.ControlPlaneAbsentError("/x")), false);
});

test("fetch mapping: 200 flows through the normalizer, and ?space= is forwarded", async () => {
  let seen = null;
  globalThis.__cpHttp = async (url) => {
    seen = url;
    return { ok: true, status: 200, async json() { return { ok: true, goals: [{ goalId: "mobile-clients-v1", space: "mobile" }] }; } };
  };
  const goals = await m.fetchGoalSummaries({ space: "mobile" });
  assert.equal(goals[0].id, "mobile-clients-v1");
  assert.equal(seen, "/api/goal/loops?space=mobile");
});

// ── 第 19 轮：真连实例抓到的缺陷——epoch 毫秒被 readString 丢掉 ───────────────
//
// 真实实例 /api/goal/loops 的 updatedAt 是毫秒数（number），不是 ISO 字符串。
// 内核当时用 readString 读它，于是 9 个目标的 updatedAt 全是 null：手机上看不到
// 任何时间，「最近更新排前面」也静默退化成服务器给什么顺序就是什么顺序。
// 下面这份样本是从 127.0.0.1:3155 的真实响应里裁出来的（原样保留字段与类型）。
const LIVE_SAMPLE = JSON.parse(readFileSync(path.join(ROOT, "test/fixtures/goal-loops-live-sample.json"), "utf8"));

test("真响应样本：epoch 毫秒的 updatedAt 被认下来（不是 null），时间才算得出来", () => {
  const rows = m.normalizeGoalSummaries(LIVE_SAMPLE);
  assert.equal(rows.length, 3);
  for (const g of rows) {
    assert.ok(g.updatedAt, `${g.id} 的 updatedAt 又丢了——手机上不会显示时间`);
  }
  const byId = new Map(rows.map((g) => [g.id, g]));
  assert.equal(byId.get("mobile-clients-v2").updatedAt, new Date(1798652249257).toISOString());
});

test("真响应样本：最近更新的排在前面（不是「服务器给什么顺序就是什么」）", () => {
  // 样本里 paused 排最前是按既有规则（paused 优先于 idle），其余按 updatedAt 新→旧。
  const rows = m.normalizeGoalSummaries(LIVE_SAMPLE);
  assert.deepEqual(rows.map((g) => g.id), ["tutorial-video-long-term-v1", "mobile-clients-v2", "mobile-clients-v1"]);
});

test("时间戳两种写法都认：ISO 原样保留、epoch 毫秒转 ISO、坏值给 null（不编 1970）", () => {
  assert.equal(t.readTimestamp("2026-02-02T00:00:00Z"), "2026-02-02T00:00:00Z");
  assert.equal(t.readTimestamp(1798652249257), new Date(1798652249257).toISOString());
  assert.equal(t.readTimestamp(new Date("2026-03-01T00:00:00Z")), "2026-03-01T00:00:00.000Z");
  assert.equal(t.readTimestamp(null, "", "not a date", 0, Number.NaN, -5), null);
  assert.equal(t.readTimestamp(undefined, 1798652249257, "2026-01-01T00:00:00Z"), new Date(1798652249257).toISOString(), "取第一个有效值");
  assert.equal(t.timestampMs(1798652249257), 1798652249257);
  assert.equal(t.timestampMs("nope"), null);
});

test("真响应样本：能力目录（字符串时间）在同一个内核里不被误伤", () => {
  const rows = m.normalizeAbilities({
    abilities: [{ id: "civil-litigation", name: "民事诉讼九步", updatedAt: "2026-12-29T13:54:54.654Z" }],
  });
  assert.equal(rows[0].updatedAt, "2026-12-29T13:54:54.654Z");
});

// ── 门的规则（第 19 轮）：不允许再用 readString 读时间戳 ─────────────────────
import {
  MOBILE_CONTROL_PLANE_CLIENTS,
  MOBILE_TIME_CORE_REL,
  MOBILE_TIME_LIVE_SAMPLE_REL,
  evaluateMobileControlPlane,
} from "../scripts/mobile-parity-gate.mjs";

const realInput = () => ({
  coreSource: readFileSync(path.join(ROOT, "packages/core/src/mobile-control-plane.ts"), "utf8"),
  timeSource: readFileSync(path.join(ROOT, MOBILE_TIME_CORE_REL), "utf8"),
  liveSample: JSON.parse(readFileSync(path.join(ROOT, MOBILE_TIME_LIVE_SAMPLE_REL), "utf8")),
  clients: {
    miniapp: readFileSync(path.join(ROOT, MOBILE_CONTROL_PLANE_CLIENTS.miniapp.file), "utf8"),
    app: readFileSync(path.join(ROOT, MOBILE_CONTROL_PLANE_CLIENTS.app.file), "utf8"),
  },
  miniappPages: [MOBILE_CONTROL_PLANE_CLIENTS.miniapp.route],
  appRoutes: [MOBILE_CONTROL_PLANE_CLIENTS.app.route],
});

test("门：真实文件通过（schema mobile-control-plane-parity/2，时间戳规则入段）", () => {
  const r = evaluateMobileControlPlane(realInput());
  assert.equal(r.ok, true, r.problems.join(" ; "));
  assert.equal(r.schema, "mobile-control-plane-parity/2");
  assert.equal(r.time.sampleGoals, 3);
});

test("门：内核若退回 readString 读 updatedAt，判红并说清后果", () => {
  const inp = realInput();
  inp.coreSource = inp.coreSource.replace(
    /updatedAt: readTimestamp\([^)]*\),/,
    "updatedAt: readString(r.updatedAt, r.updated_at, r.updated),",
  );
  assert.match(inp.coreSource, /readString\(r\.updatedAt/);
  const r = evaluateMobileControlPlane(inp);
  assert.equal(r.ok, false);
  assert.ok(r.problems.some((x) => x.includes("readString")));
});

test("门：时间戳助手不认数字（epoch 毫秒）判红", () => {
  const inp = realInput();
  inp.timeSource = inp.timeSource.replace('typeof v === "number"', 'typeof v === "not-a-number"');
  const r = evaluateMobileControlPlane(inp);
  assert.equal(r.ok, false);
  assert.ok(r.problems.some((x) => x.includes("不认数字")));
});

test("门：真响应样本被改成 ISO 字符串判红（回归又看不见了）", () => {
  const inp = realInput();
  inp.liveSample = { ...inp.liveSample, goals: inp.liveSample.goals.map((g) => ({ ...g, updatedAt: new Date(g.updatedAt).toISOString() })) };
  const r = evaluateMobileControlPlane(inp);
  assert.equal(r.ok, false);
  assert.ok(r.problems.some((x) => x.includes("不是数字")));
});

test("门：真响应样本缺失判红", () => {
  const r = evaluateMobileControlPlane({ ...realInput(), liveSample: undefined });
  assert.equal(r.ok, false);
  assert.ok(r.problems.some((x) => x.includes("样本缺失")));
});
