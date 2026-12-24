// ── test-tide-admit-dedup.mjs ──────────────────────────────────────────────
//
// openspec change `tide-admit-write-dedup-pg` (1.1)：`tide admit` 的
// write-on-change 折叠必须键序无关。
//
// 背景（2026-12-20 巡检实测）：PG 后端读回 jsonb 时键会按规范序重排，旧的
// `JSON.stringify({ ...prev, waveId: undefined }) === JSON.stringify({ ...detail,
// waveId: undefined })` 对键序敏感 → 每拍为每个 open change 追加一条
// `task.merge_admission`（4511 条/小时）。
//
// 两层证据：
//   1. 单测 `sameAdmissionDetail` / `canonicalAdmissionJson`：键序无关、忽略
//      waveId 与 undefined；任一字段变化/数组顺序变化判不同。
//   2. 真线测（真 sqlite 台账 + 真 `tide admit` 子进程）：把已落账的
//      `task.merge_admission` detail 改写成键排序后的 JSON（模拟 PG jsonb 读回
//      序）→ 重跑 admit 不得追加；判词翻转（review 改 block）→ 必须追加一行
//      （同一条测试里的红绿对照，证明这条断言会红）。
//
//   node --test scripts/test-tide-admit-dedup.mjs

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import Database from "better-sqlite3";

import * as ledger from "../lib/wave-ledger.js";
import { TIDE_GATE_CHECKS } from "../server/tide-task-fields.js";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const TIDE = path.join(REPO, "scripts", "tide.mjs");
// 台账里的夹具 change id——刻意不用本仓真实 change 名，避免依赖 openspec 目录
// （公开快照会剪掉 openspec/changes/，见 test/tide-admit.test.mjs 的夹具注释）。
const CHANGE = "tide-admit-dedup-fixture";

const tmpDirs = [];
after(() => {
  for (const dir of tmpDirs) rmSync(dir, { recursive: true, force: true });
});

function freshLedger() {
  const dir = mkdtempSync(path.join(tmpdir(), "tide-admit-dedup-"));
  tmpDirs.push(dir);
  const db = path.join(dir, "tide.db");
  ledger.configureWaveLedgerDb(db);
  return { dir, db };
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function passingGate() {
  return {
    verdict: "pass",
    checks: TIDE_GATE_CHECKS.map((id) => ({ id, status: "pass", reason: null, evidence: {} })),
    missing: [],
  };
}

function newTask(waveId, { taskId, kind = "implement" }) {
  return ledger.createTask({
    taskId,
    waveId,
    changeId: CHANGE,
    kind,
    repo: REPO,
    baseSha: "bcccb831eae305e7c85406c8c64a69df966e0500",
    branch: "tide/dogfood",
    fileWhitelist: ["scripts/tide.mjs"],
    acceptance: [{ id: "a1", kind: "command-succeeds" }],
    deliverable: kind === "implement" ? "required" : "none",
  });
}

function toReady(taskId, agent = "w1") {
  ledger.offerTask(taskId);
  ledger.claimTask(taskId, { agent });
  ledger.startTask(taskId, { agent });
  const settled = ledger.settleTask(taskId, { agent, reason: "ok" });
  assert.equal(settled.ok, true, `settleTask(${taskId}): ${settled.code ?? settled.error ?? ""}`);
  assert.equal(ledger.getTask(taskId).status, "ready");
}

function doneImplement(waveId, taskId) {
  newTask(waveId, { taskId, kind: "implement" });
  toReady(taskId);
  const done = ledger.completeTask(taskId, { gate: passingGate() });
  assert.equal(done.ok, true, `completeTask(${taskId}): ${done.code ?? done.error ?? ""}`);
  assert.equal(ledger.getTask(taskId).status, "done");
}

function reviewVerdict(waveId, taskId, verdict = "pass") {
  newTask(waveId, { taskId, kind: "review" });
  ledger.recordReview(waveId, {
    changeId: CHANGE,
    reviewer: "tide-reviewer",
    verdict,
    reasons: verdict === "block" ? ["2.1 与 spec 不符（夹具）"] : [],
    taskId,
  });
}

function verifyPass(waveId, taskId) {
  newTask(waveId, { taskId, kind: "verify" });
  ledger.recordReview(waveId, { changeId: CHANGE, reviewer: "tide-verifier", verdict: "pass", taskId });
}

function runAdmit(args, dbFile) {
  // 明确剥掉 PG 环境变量：本测试用的是真 sqlite 临时库，不能被外部 PG 配置劫持。
  const env = { ...process.env };
  for (const k of ["TIDE_PG_HOST", "TIDE_PG_PORT", "TIDE_PG_DATABASE", "TIDE_PG_USER"]) delete env[k];
  return spawnSync(process.execPath, [TIDE, "admit", ...args, "--db", dbFile], {
    cwd: REPO,
    encoding: "utf8",
    timeout: 60_000,
    env,
  });
}

const admissionEvents = (taskId) =>
  ledger.listTaskEvents(taskId).filter((e) => e.kind === "task.merge_admission");

let tideModule = null;
const tide = async () => (tideModule ??= await import("../scripts/tide.mjs"));

// ── 1. 单测：键序无关深比较 ─────────────────────────────────────────────────

test("同内容不同键序 → 判相同（PG jsonb 规范序 vs 代码构造序）", async () => {
  const { sameAdmissionDetail } = await tide();
  // 代码构造序（server/tide-task-plan.js mergeGateFor 的 detail + recordEvent 加 waveId）
  const constructed = {
    changeId: "chg-1",
    ok: false,
    missing: ["bl-x--2.1:review"],
    evidence: { implement: [{ taskId: "bl-x--1.1", gate: "pass" }], review: [], verify: [] },
    envGatedPending: [],
    verifySource: "verify-row",
    nextActions: [],
    gateDowngrades: [],
    waveId: "wave-1",
  };
  // PG jsonb 读回的规范序（proposal 实测：ok, waveId, missing, changeId, ...）
  const pgRead = {
    ok: false,
    waveId: "wave-1",
    missing: ["bl-x--2.1:review"],
    changeId: "chg-1",
    evidence: { implement: [{ taskId: "bl-x--1.1", gate: "pass" }], review: [], verify: [] },
    nextActions: [],
    verifySource: "verify-row",
    gateDowngrades: [],
    envGatedPending: [],
  };
  assert.notEqual(JSON.stringify(constructed), JSON.stringify(pgRead), "夹具前提：裸 JSON.stringify 必须不同（否则测不到键序）");
  assert.equal(sameAdmissionDetail(pgRead, constructed), true, "同内容不同键序必须判相同");
  assert.equal(sameAdmissionDetail(constructed, pgRead), true, "方向反过来也必须判相同");

  // 仍忽略 waveId
  assert.equal(sameAdmissionDetail({ ...pgRead, waveId: "wave-old" }, constructed), true, "waveId 是溯源不是判据，不参与比较");
  // undefined 值照旧忽略
  assert.equal(sameAdmissionDetail({ ...pgRead, extra: undefined }, constructed), true, "undefined 字段等同不存在");
});

test("任何字段变化 → 判不同（missing 多一项 / ok 翻转 / 值变）", async () => {
  const { sameAdmissionDetail } = await tide();
  const base = {
    changeId: "chg-1",
    ok: false,
    missing: ["bl-x--2.1:review"],
    evidence: { implement: [{ taskId: "bl-x--1.1", gate: "pass" }], review: [], verify: [] },
    envGatedPending: [],
    verifySource: "verify-row",
    nextActions: [],
    gateDowngrades: [],
    waveId: "wave-1",
  };
  assert.equal(sameAdmissionDetail(base, { ...base, missing: [...base.missing, "verify"] }), false, "missing 多一项必须判不同");
  assert.equal(sameAdmissionDetail(base, { ...base, ok: !base.ok }), false, "ok 翻转必须判不同");
  assert.equal(sameAdmissionDetail(base, { ...base, verifySource: "missing" }), false, "标量字段变化必须判不同");
  assert.equal(sameAdmissionDetail(null, base), false, "没有上一条 → 必须写");
  assert.equal(sameAdmissionDetail(base, null), false, "没有本次 detail → 必须写");
});

test("嵌套对象键序不同仍判相同；数组元素顺序不同判不同", async () => {
  const { sameAdmissionDetail, canonicalAdmissionJson } = await tide();
  const a = {
    ok: true,
    missing: ["bl-x--1.1:gate", "verify"],
    evidence: {
      implement: [{ taskId: "bl-x--1.1", gate: "pass", missing: [] }, { taskId: "bl-x--1.2", gate: "pass", missing: [] }],
      review: [{ taskId: "bl-x--2.1", verdict: "pass" }],
      verify: [{ taskId: "bl-x--3.1", verdict: "pass" }],
    },
    waveId: "w1",
  };
  const nestedReordered = {
    evidence: {
      verify: [{ verdict: "pass", taskId: "bl-x--3.1" }],
      review: [{ verdict: "pass", taskId: "bl-x--2.1" }],
      implement: [{ missing: [], gate: "pass", taskId: "bl-x--1.1" }, { gate: "pass", taskId: "bl-x--1.2", missing: [] }],
    },
    missing: ["bl-x--1.1:gate", "verify"],
    ok: true,
    waveId: "w2",
  };
  assert.equal(sameAdmissionDetail(a, nestedReordered), true, "嵌套对象（含数组内对象）键序不同仍判相同");

  // 数组顺序敏感：missing 顺序变、evidence.implement 顺序变都判不同
  assert.equal(sameAdmissionDetail(a, { ...a, missing: [...a.missing].reverse() }), false, "数组元素顺序不同必须判不同");
  assert.equal(
    sameAdmissionDetail(a, { ...a, evidence: { ...a.evidence, implement: [...a.evidence.implement].reverse() } }),
    false,
    "嵌套数组元素顺序不同必须判不同",
  );
  // canonical 输出对键序稳定
  assert.equal(canonicalAdmissionJson({ b: 1, a: [1, { d: 2, c: 3 }] }), canonicalAdmissionJson({ a: [1, { c: 3, d: 2 }], b: 1 }));
});

test("undefined 语义照 JSON.stringify：对象键丢弃、数组元素落 null——与 PG 读回逐字对齐", async () => {
  const { sameAdmissionDetail, canonicalAdmissionJson } = await tide();
  // 不变式（本 change 的核心）：规范化结果 == 「先 JSON.stringify 落库、再按 PG
  // jsonb 规范键序读回」的序列化。不等就等于每拍重写。
  //  · 对象里的 undefined 键：JSON.stringify 丢弃 → 读回也没有该键 → 判相同；
  //  · 数组里的 undefined 元素：JSON.stringify 写 `null` → 读回 `null` →
  //    因此 MUST 规范成 `null`，而不是「丢掉这个元素」。
  assert.equal(
    sameAdmissionDetail({ missing: ["a"], extra: undefined, n: 1 }, { n: 1, missing: ["a"] }),
    true,
    "对象里 undefined 键必须忽略（与 JSON.stringify 一致），不得因此判不同",
  );
  // 数组 undefined → null：与「读回的 [null]」相同，与「没有这个元素」不同。
  assert.equal(canonicalAdmissionJson(["a", undefined, "b"]), canonicalAdmissionJson(["a", null, "b"]));
  assert.notEqual(
    sameAdmissionDetail({ missing: ["a", "b"] }, { missing: ["a", undefined, "b"] }),
    true,
    "数组内 undefined 落 null 后是多一个元素，不得与「没有这个元素」判相同",
  );
  // 返回类型恒为字符串（旧实现顶层 undefined 会返回 undefined 值，join 里会漏）。
  assert.equal(typeof canonicalAdmissionJson(undefined), "string");
  assert.equal(canonicalAdmissionJson(undefined), "null");
  // null 与字符串 "null" 不能混。
  assert.notEqual(canonicalAdmissionJson(null), canonicalAdmissionJson("null"));
  // 类型漂移（数字 ↔ 字符串）保守判不同：多写一条，不漏写。
  assert.equal(sameAdmissionDetail({ ok: true, n: 1 }, { ok: true, n: "1" }), false, "数字与字符串必须判不同");
});

test("稀疏数组空洞照 JSON.stringify 落成 null（.map 跳洞会让规范形与读回永不等）", async () => {
  const { sameAdmissionDetail, canonicalAdmissionJson } = await tide();
  // 夹具前提：这就是旧实现 `.map` + `join` 的破口——空洞被 map 跳过、join 拼成
  // 空串（`[,1]`），而 JSON.stringify 落库再读回是 `[null,1]` → 永判不同 → 每拍重写。
  // 用赋值造空洞（不写 `[, 1]` 字面量，biome noSparseArray 会判红），并断言它真是空洞。
  const sparse = [];
  sparse[1] = 1;
  assert.equal(0 in sparse, false, "夹具前提：下标 0 是不存在的空洞，不是显式 undefined");
  assert.equal(JSON.stringify(sparse), "[null,1]", "夹具前提：JSON.stringify 把空洞落成 null");
  assert.equal(canonicalAdmissionJson(sparse), "[null,1]", "规范形必须与 JSON.stringify 读回逐字一致（空洞 → null）");
  assert.equal(canonicalAdmissionJson(sparse), canonicalAdmissionJson([null, 1]), "空洞与显式 null 判相同");
  assert.equal(sameAdmissionDetail({ missing: JSON.parse(JSON.stringify(sparse)) }, { missing: sparse }), true, "读回的 [null,1] 与含空洞的构造必须判相同");
  // 负例：空洞不是「没有元素」，长度不同仍判不同。
  assert.equal(sameAdmissionDetail({ missing: [1] }, { missing: sparse }), false, "空洞占位，不得与更短数组判相同");
  // 嵌套数组同样走 Array.from（同样用赋值造空洞）。
  const nestedSparse = [];
  nestedSparse[1] = { b: undefined };
  assert.equal(0 in nestedSparse, false, "夹具前提：嵌套数组下标 0 也是空洞");
  assert.equal(canonicalAdmissionJson({ a: nestedSparse }), '{"a":[null,{}]}', "嵌套稀疏数组/undefined 键同样对齐 JSON.stringify");
});

test("规范化 == 落库再按 PG 键序读回（往返不变式，含 undefined 与嵌套）", async () => {
  const { canonicalAdmissionJson } = await tide();
  // 与第 2 节同一个 sortedJson：模拟 jsonb 读回时的键序。
  const samples = [
    { changeId: "c", ok: false, missing: ["a:review", "b:verify"], evidence: { implement: [{ taskId: "a", gate: "pass" }], review: [], verify: [] }, envGatedPending: [], verifySource: "missing", nextActions: [], gateDowngrades: [] },
    { ok: true, missing: [], nested: { z: 1, a: { y: [1, 2], b: null }, m: [{ q: 1, p: 2 }] } },
    // undefined 出现在对象键与数组元素里
    { ok: false, gone: undefined, missing: ["x", undefined], tail: [undefined, { k: undefined, v: 1 }] },
  ];
  for (const sample of samples) {
    const stored = JSON.parse(JSON.stringify(sample)); // 落库：undefined 键消失、数组 undefined→null
    assert.equal(
      canonicalAdmissionJson(sample),
      sortedJson(stored),
      `往返不变式破了：${JSON.stringify(sample)} 规范化后必须与读回再规范化一致`,
    );
  }
});

test("去重对着最新一条 merge_admission（不是最老一条）", async () => {
  const { newestMergeAdmissionDetail } = await tide();
  // `listTaskEvents` 是 id 升序；同一个 target 的判词会来回翻转（ok → blocked →
  // ok …），历史里因此同时躺着不同的 detail。拿最老一条比 = 判词第二次翻转后
  // 每拍都写一条（本 change 要根治的病复发），所以这一跳必须是「末位」。
  const rows = [
    { id: 1, kind: "task.merge_admission", detail: { ok: true, missing: [] } },
    { id: 2, kind: "task.review", detail: { verdict: "pass" } },
    { id: 3, kind: "task.merge_admission", detail: { ok: false, missing: ["bl-x--3.1:review"] } },
  ];
  const newest = newestMergeAdmissionDetail(rows);
  assert.deepEqual(newest, { ok: false, missing: ["bl-x--3.1:review"] }, "必须取最后一条 merge_admission，且跳过别的 kind");
  assert.notDeepEqual(newest, rows[0].detail, "夹具前提：最老一条与最新一条内容必须不同（否则这条测不到新旧之别）");

  // 其它形态：没有 merge_admission → null（= must write）；detail 缺失 → null。
  assert.equal(newestMergeAdmissionDetail([]), null, "空历史 → null（没有可比的，必须写）");
  assert.equal(newestMergeAdmissionDetail([{ id: 1, kind: "task.review", detail: { verdict: "pass" } }]), null, "只有别的 kind → null");
  assert.equal(newestMergeAdmissionDetail([{ id: 1, kind: "task.merge_admission", detail: null }]), null, "detail 为空 → null（读不出就重写，不假设没变）");
  assert.equal(newestMergeAdmissionDetail(undefined), null, "非数组入参不炸，按无可比处理");

  // 与比较器串起来：最新一条 == 本次构造（键序不同）→ 判相同；最老一条 != 构造。
  const { sameAdmissionDetail } = await tide();
  const constructed = { ok: false, missing: ["bl-x--3.1:review"] };
  assert.equal(sameAdmissionDetail(newest, constructed), true, "对着最新一条必须判相同（去重命中）");
  assert.equal(sameAdmissionDetail(rows[0].detail, constructed), false, "对着最老一条会判不同（= 旧实现的写法，每拍重写）");
});

test("折叠 scope：只有 task.merge_admission 会折叠，其它 kind 的写入行为不变", async () => {
  const { shouldFoldTaskEvent } = await tide();
  const pgRead = { ok: false, waveId: "w1", missing: ["a:review"], changeId: "chg-1" };
  const constructed = { changeId: "chg-1", ok: false, missing: ["a:review"], waveId: "w2" };
  // merge_admission：同内容仅键序/waveId 不同 → 折叠（不写）
  assert.equal(shouldFoldTaskEvent("task.merge_admission", pgRead, constructed), true, "键序不同应折叠");
  // merge_admission：内容变化 → 不折叠（必须写）
  assert.equal(shouldFoldTaskEvent("task.merge_admission", pgRead, { ...constructed, ok: true }), false, "内容变化不得折叠");
  // merge_admission：没有上一条 → 不折叠（必须写）
  assert.equal(shouldFoldTaskEvent("task.merge_admission", null, constructed), false, "首条不得折叠");
  // 其它 kind：即使 detail 逐字相同也不得折叠（proposal：其它 kind 写入行为不变）
  for (const kind of ["task.gate", "task.skip_ci_pending", "task.review", "task.requeue"]) {
    assert.equal(shouldFoldTaskEvent(kind, constructed, constructed), false, `${kind} 不得被折叠`);
    assert.equal(shouldFoldTaskEvent(kind, null, constructed), false, `${kind} 无前置也不得折叠`);
  }
});

// ── 2. 真线测：真 sqlite 台账 + 真 CLI 子进程 ──────────────────────────────
/** 深键排序序列化：模拟 PG jsonb 读回时的规范键序（与代码构造序必然不同）。 */
function sortedJson(value) {
  if (Array.isArray(value)) return `[${value.map(sortedJson).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.keys(value).sort().map((k) => `${JSON.stringify(k)}:${sortedJson(value[k])}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

test("tide admit 线测：PG 键序重排后不再追加 merge_admission；判词翻转必须追加", async () => {
  const { db } = freshLedger();
  const w = ledger.createWave({ customId: "wave-admit-dedup" });
  doneImplement(w.waveId, "bl-x--1.1");
  reviewVerdict(w.waveId, "bl-x--3.1", "pass");
  verifyPass(w.waveId, "bl-x--4.1");

  // 第一拍：三证据齐 → ok，写一条 merge_admission
  const first = runAdmit(["--change", CHANGE, "--json"], db);
  assert.equal(first.status, 0, `首次 admit 应 exit 0，实得 ${first.status}；stderr=${first.stderr}`);
  let events = admissionEvents("bl-x--1.1");
  assert.equal(events.length, 1, "一次求值写一条");
  const originalDetail = events[0].detail;
  const originalRowId = events[0].id;

  // 把库里的 detail 文本改写成「键排序后的 JSON」：模拟 PG jsonb 读回序。
  // 内容逐字段不变，只有顶层/嵌套键序与代码构造序不同。
  const storedOriginal = JSON.stringify(originalDetail);
  const reordered = sortedJson(originalDetail);
  assert.notEqual(reordered, storedOriginal, "夹具前提：改序后的序列化必须与代码构造序不同（否则本测试测不到键序）");
  assert.deepEqual(JSON.parse(reordered), originalDetail, "夹具前提：改序只改键序，内容不变");
  const conn = new Database(db);
  try {
    conn.prepare("UPDATE task_events SET detail = ? WHERE id = ?").run(reordered, originalRowId);
  } finally {
    conn.close();
  }
  // 读回确认库里的 detail 键序真的变了（首个键不再是 changeId）
  const reread = ledger.listTaskEvents("bl-x--1.1").find((e) => e.id === originalRowId);
  assert.deepEqual(reread.detail, originalDetail, "改序后内容仍与原 detail 深相等");
  assert.notEqual(JSON.stringify(reread.detail), storedOriginal, "库里的 detail 键序确实变了");

  // 第二拍：判词未变（只键序不同）→ 去重命中 → 不追加
  // 旧实现（裸 JSON.stringify）在这里会写第 2 条 → 本断言红。
  const second = runAdmit(["--change", CHANGE, "--json"], db);
  assert.equal(second.status, 0, `二次 admit 应 exit 0，实得 ${second.status}；stderr=${second.stderr}`);
  events = admissionEvents("bl-x--1.1");
  assert.equal(events.length, 1, "同内容仅键序不同：不得再写 merge_admission");

  // 第三拍：判词真的翻了（review 改 block）→ 必须写新事件（红绿对照）
  await sleep(5);
  ledger.recordReview(w.waveId, {
    changeId: CHANGE,
    reviewer: "tide-reviewer",
    verdict: "block",
    reasons: ["2.1 与 spec 不符（判词翻转夹具）"],
    taskId: "bl-x--3.1",
  });
  const third = runAdmit(["--change", CHANGE, "--json"], db);
  assert.equal(third.status, 1, `判词翻转后 admit 应 exit 1，实得 ${third.status}；stderr=${third.stderr}`);
  events = admissionEvents("bl-x--1.1");
  assert.equal(events.length, 2, "判词变化必须追加一条 task.merge_admission");
  const latest = events[events.length - 1].detail;
  assert.equal(latest.ok, false);
  assert.ok(latest.missing.includes("bl-x--3.1:review"), `missing 应点名翻转的 review 段，实得 ${JSON.stringify(latest.missing)}`);
});

// ── 3. PG 读面形状：比较器拿到的必须是对象，不是 jsonb 原样 ─────────────────
//
// 上面第 2 节用 sqlite 文本模拟了「键序不同」，但线上台账是 PG：pg 驱动把 jsonb
// 交回成**对象**，适配层 `normalizeRow` 再把它还原成 JSON 文本，`wave-ledger` 的
// `safeParseJson` 才解析回对象给比较器。这条链断在任何一环，比较器都会拿到空
// detail（`JSON.parse(<object>)` 抛 SyntaxError → `detail` 落成 `{}` → 每次都判
// 不同 → 每拍写一条，原病复发）。所以这条把跨边界那一跳也钉住。

test("PG 读面：jsonb 对象经 normalizeRow 还原为文本，解析后比较器仍判相同", async () => {
  const { sameAdmissionDetail } = await tide();
  const { normalizeRow } = await import("../lib/pg-sync-result.js");

  const constructed = {
    changeId: "chg-1",
    ok: false,
    missing: ["bl-x--2.1:review"],
    evidence: { implement: [{ taskId: "bl-x--1.1", gate: "pass" }], review: [], verify: [] },
    envGatedPending: [],
    verifySource: "verify-row",
    nextActions: [],
    gateDowngrades: [],
    waveId: "wave-1",
  };

  // PG 驱动交回的 jsonb 是对象（键序为规范序）；适配层必须还原成文本。
  const pgRow = normalizeRow({ task_id: "bl-x--1.1", kind: "task.merge_admission", detail: JSON.parse(sortedJson(constructed)) });
  assert.equal(typeof pgRow.detail, "string", "normalizeRow 必须把 jsonb 对象还原为 JSON 文本（台账读者自己 JSON.parse）");

  // 台账读面：文本 → 对象，键序即 PG 规范序，与代码构造序不同。
  const prev = JSON.parse(pgRow.detail);
  assert.notEqual(JSON.stringify(prev), JSON.stringify(constructed), "夹具前提：PG 规范序必须与代码构造序不同（否则测不到这一跳）");
  assert.equal(sameAdmissionDetail(prev, constructed), true, "PG 读回的 detail 与本次构造必须判相同（去重命中）");

  // 反例：不还原（把 jsonb 对象直接喂给 JSON.parse）就退化成 SyntaxError →
  // 读面拿到空 detail → 比较器永远判不同 → 每拍一条。这条钉的是「还原」这一步。
  assert.throws(() => JSON.parse(JSON.parse(sortedJson(constructed))), SyntaxError, "jsonb 对象未还原成文本时必须解析失败（这条链缺一环即复发）");
});

// ── 4. 真线测：判词来回翻转后，「对着最新一条比」才不复发 ────────────────────
//
// 上面第 2 节只有「一条历史」：老实现（对着最老/唯一一条比）也能通过。真台账里
// 一个 target 的历史是稀疏而多样的（ok → blocked → ok …），一旦有多条，就可能
// 出现「最老那条恰好等于本次判词、最新那条不等」的拍——此时对着最老比会漏写一次
// 判定变更，对着最新比才既不漏写也不重写。这条把那个分支钉死。

test("判词来回翻转：对着最新一条判相同即不写，对着最老一条会重写", async () => {
  const { db } = freshLedger();
  const w = ledger.createWave({ customId: "wave-admit-dedup-newest" });
  doneImplement(w.waveId, "bl-x--1.1");
  reviewVerdict(w.waveId, "bl-x--3.1", "pass");
  verifyPass(w.waveId, "bl-x--4.1");

  const admit = (label, expectedStatus) => {
    const r = runAdmit(["--change", CHANGE, "--json"], db);
    assert.equal(r.status, expectedStatus, `${label}：admit 应 exit ${expectedStatus}，实得 ${r.status}；stderr=${r.stderr}`);
    return r;
  };
  const flip = (verdict) => ledger.recordReview(w.waveId, {
    changeId: CHANGE,
    reviewer: "tide-reviewer",
    verdict,
    reasons: verdict === "block" ? ["2.1 与 spec 不符（判词翻转夹具）"] : [],
    taskId: "bl-x--3.1",
  });

  admit("第 1 拍 三证据齐（ok）", 0);
  assert.equal(admissionEvents("bl-x--1.1").length, 1, "第一次求值写一条");

  await sleep(5); flip("block");
  admit("第 2 拍 判词翻 block", 1);
  assert.equal(admissionEvents("bl-x--1.1").length, 2, "判词变更必须写");

  // 翻回 ok：这一次的 detail 内容与第 1 条相同，但最新一条是 blocked。
  // 对着最新一条比 → 不同 → 必须写；对着最老一条比（== 第 1 条）→ 会漏写。
  await sleep(5); flip("pass");
  admit("第 3 拍 翻回 ok", 0);
  assert.equal(admissionEvents("bl-x--1.1").length, 3, "翻回来又是一次判定变更，必须写（拿最老一条比会漏写）");

  await sleep(5); flip("block");
  admit("第 4 拍 再翻 block", 1);
  assert.equal(admissionEvents("bl-x--1.1").length, 4, "第二次翻转必须写");

  // 夹具前提：此刻历史里最老一条 ok=true、最新一条 ok=false——两者内容不同，
  // 所以下面这一拍「对着最老比」必然判变化（写第 5 条），「对着最新比」判相同。
  let events = admissionEvents("bl-x--1.1");
  assert.equal(events.length, 4);
  assert.equal(events[0].detail.ok, true, "夹具前提：最老一条是 ok=true");
  assert.equal(events[events.length - 1].detail.ok, false, "夹具前提：最新一条是 ok=false");
  assert.ok(events[events.length - 1].id > events[0].id, "listTaskEvents 是 id 升序（末端即最新）");

  // 把最新一条改写成键排序后的 JSON（模拟 PG jsonb 读回序），第 5 拍判词不变。
  const newest = events[events.length - 1];
  const conn = new Database(db);
  try {
    conn.prepare("UPDATE task_events SET detail = ? WHERE id = ?").run(sortedJson(newest.detail), newest.id);
  } finally {
    conn.close();
  }
  admit("第 5 拍 判词未变（键序不同）", 1);
  events = admissionEvents("bl-x--1.1");
  assert.equal(events.length, 4, "对着最新一条判相同：不写第 5 条（抓不到的旧写法会写）");

  // 再证这一拍确实还活着（不是「永远不写」）：判词再变照样写。
  await sleep(5); flip("pass");
  admit("第 6 拍 又翻回 ok", 0);
  assert.equal(admissionEvents("bl-x--1.1").length, 5, "判词再变必须写（去重不等于不再留痕）");
});

test("未改序的连续同判词拍：admit 跑三拍只留一条 merge_admission", () => {
  const { db } = freshLedger();
  const w = ledger.createWave({ customId: "wave-admit-dedup-repeat" });
  doneImplement(w.waveId, "bl-x--1.1");
  reviewVerdict(w.waveId, "bl-x--3.1", "pass");
  verifyPass(w.waveId, "bl-x--4.1");

  for (let i = 1; i <= 3; i += 1) {
    const r = runAdmit(["--change", CHANGE, "--json"], db);
    assert.equal(r.status, 0, `第 ${i} 拍 admit 应 exit 0，实得 ${r.status}；stderr=${r.stderr}`);
  }
  assert.equal(admissionEvents("bl-x--1.1").length, 1, "判词与键序都不变的连续拍：只写第一条");
});
