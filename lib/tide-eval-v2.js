// lib/tide-eval-v2.js —— Tide 评测 v2（tide-eval/v2）：指标口径的唯一实现。
//
// 与 tide-eval/v1（lib/eval-baseline.js，14 个计数/中位指标、按自然日整桶）的差别：
//   1. 同刻对齐（done_cards_aligned）：今天桶只过了 N 分钟，直接和完整日比必然
//      "产能崩了"。每个历史日也只取 [00:00, 今天此刻) 的同窗才可比。
//   2. 质量拆分：verdict≠pass 时看 ci 检查是否 unknown/fail —— 那是 CI 快照/镜像
//      基础设施问题，不是代码质量。gate_pass_code = pass / (total − infra_red)。
//   3. 节拍分解：queue_wait（created→首次 claim）/ exec（首 claim→末 claim 关闭，
//      只取 ≥60s 的 claim，剔 no-op）/ gate_wait（claim 关闭→gate_settled）/ cycle。
//   4. 成本：会话才是工作单元（claim 只覆盖一段）。slot_hours_per_card =
//      Σ会话分钟 / 60 / done_cards；slot_util_pct = Σ会话分钟 / (槽数 × 已过分钟)。
//
// 纯读 + 纯函数，零 IO 依赖；方言（pg / sqlite）由调用方给，禁止两套 SQL 各写一遍。
// 只读看板/报表走 computeEvalV2Range；小时快照写 tide_eval_v2_snapshots（bucket PK）。

export const EVAL_V2_SCHEMA = "tide-eval/v2";
export const EVAL_V2_TABLE = "tide_eval_v2_snapshots";
export const EVAL_V2_TABLE_SQL = `CREATE TABLE IF NOT EXISTS tide_eval_v2_snapshots (
  bucket TEXT PRIMARY KEY,
  taken_at BIGINT NOT NULL,
  schema TEXT NOT NULL,
  payload TEXT NOT NULL
)`;

const DAY_MS = 86_400_000;
const SH_OFFSET_MS = 8 * 3600 * 1000; // Asia/Shanghai，无夏令时

function num(value) {
  if (value == null) return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}
function round1(x) { return Number.isFinite(x) ? Math.round(x * 10) / 10 : null; }
function round2(x) { return Number.isFinite(x) ? Math.round(x * 100) / 100 : null; }
function median(values) {
  if (!values || !values.length) return null;
  const sorted = values.slice().sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}
export function dayIndexOf(ms) { return Math.floor((Number(ms) + SH_OFFSET_MS) / DAY_MS); }
export function idxToBucket(idx) { return new Date(Number(idx) * DAY_MS).toISOString().slice(0, 10); }
export function shanghaiBucketOf(ms) { return idxToBucket(dayIndexOf(ms)); }
function minuteOfDay(ms) { return Math.floor(((Number(ms) + SH_OFFSET_MS) % DAY_MS) / 60000); }

// ── 方言片段（只在这三个地方分叉）─────────────────────────────────────────────
function jsonText(dialect, column, key) {
  return dialect === "sqlite" ? `json_extract(${column}, '$.${key}')` : `${column}->>'${key}'`;
}
function verdictExpr(dialect) { return jsonText(dialect, "detail", "verdict"); }
function ciBadExpr(dialect) {
  return dialect === "sqlite"
    ? "EXISTS (SELECT 1 FROM json_each(COALESCE(detail, '{}'), '$.checks') c WHERE json_extract(c.value, '$.id') = 'ci' AND json_extract(c.value, '$.status') IN ('unknown', 'fail'))"
    : "EXISTS (SELECT 1 FROM jsonb_array_elements(COALESCE(detail->'checks', '[]'::jsonb)) c WHERE c->>'id' = 'ci' AND c->>'status' IN ('unknown', 'fail'))";
}

export function dialectOf(db) {
  if (!db) return "pg";
  if (db.kind === "sqlite" || db.kind === "sqlite-native") return "sqlite";
  if (db.kind === "pg") return "pg";
  if (typeof db.connectionString === "string" && db.connectionString) return "pg";
  if (typeof db.file === "string" && db.file) return "sqlite";
  return "pg";
}

function allOf(db, sql, params = []) {
  if (typeof db.all === "function") return db.all(sql, params) ?? [];
  if (typeof db.prepare === "function") return db.prepare(sql).all(...params) ?? [];
  throw new Error("tide-eval-v2: db handle unavailable");
}
function safeAll(db, sql, params = []) {
  try { return allOf(db, sql, params); } catch (err) {
    if (/no such table|does not exist|undefined table/i.test(String(err?.message ?? err))) return [];
    throw err;
  }
}
function runOf(db, sql, params = []) {
  if (typeof db.run === "function") return db.run(sql, params);
  if (typeof db.prepare === "function") return db.prepare(sql).run(...params);
  throw new Error("tide-eval-v2: db handle unavailable");
}
function execOf(db, sql) {
  if (typeof db.exec === "function") return db.exec(sql);
  if (typeof db.run === "function") return db.run(sql, []);
  if (typeof db.prepare === "function") return db.prepare(sql).run();
  throw new Error("tide-eval-v2: db handle unavailable");
}

function blankRow(bucket) {
  return {
    bucket,
    done_cards: 0, done_merges: 0, done_cards_aligned: 0,
    queue_wait_p50: null, exec_p50: null, gate_wait_p50: null, cycle_p50: null, cycle_cards: 0,
    gate_total: 0, gate_pass: 0, gate_infra_red: 0, gate_code_fail: 0, gate_pass_raw: null, gate_pass_code: null,
    gate_infra_red_share: null,
    sessions: 0, session_p50_min: null, stale_reap: 0, stale_reap_pct: null,
    stale_reap_minutes: 0, stale_reap_minutes_pct: null,
    harness_minutes: 0, harness_min_per_done: null, sessions_per_done: null,
    claims: 0, noop_claims: 0, noop_minutes: 0, invalid_claims: 0, noop_pct: null, refusals: 0,
    ci_pending_cards: 0, forced_closed_cards: 0,
    attributed_cards: 0, attributed_session_minutes: 0, attributed_stale_reap_minutes: 0,
    slot_hours_per_card_attributed: null, slot_hours_per_card_attributed_effective: null, attributed_stale_reap_pct: null,
    slot_util_pct: null, slot_hours_per_card: null, effective_slot_hours_per_card: null,
  };
}

/**
 * 计算最近 days 个自然日（Asia/Shanghai，含今天部分日）的 v2 指标行。
 * 一个窗口按日分组做 6 条查询，全部在 JS 里聚合（跨日只查一次，与 days 无关）。
 */
export function computeEvalV2Range(db, { days = 7, now = Date.now(), slotTarget = 18, dialect = null } = {}) {
  const dia = dialect ?? dialectOf(db);
  const nDays = Math.max(1, Math.min(31, Math.trunc(Number(days) || 7)));
  const todayIdx = dayIndexOf(now);
  const fromIdx = todayIdx - (nDays - 1);
  const fromMs = fromIdx * DAY_MS - SH_OFFSET_MS;
  const untilMs = now + 1;
  const todayMinute = minuteOfDay(now);
  const todayBucket = idxToBucket(todayIdx);

  const rows = new Map();
  const aux = new Map();
  for (let i = fromIdx; i <= todayIdx; i += 1) {
    const b = idxToBucket(i);
    rows.set(b, blankRow(b));
    aux.set(b, { queue: [], exec: [], gate: [], cycle: [] });
  }
  const rowFor = (ms) => rows.get(idxToBucket(dayIndexOf(ms))) || null;

  // 1) 产出：task.transition → done（merge 单列）
  const doneEvents = safeAll(db,
    `SELECT task_id, at FROM task_events WHERE kind = 'task.transition' AND ${jsonText(dia, "detail", "to")} = 'done' AND at >= ? AND at < ?`,
    [fromMs, untilMs]);
  const doneByTask = new Map(); // task_id -> { at, bucket }
  for (const r of doneEvents) {
    const at = num(r.at);
    const taskId = String(r.task_id ?? "");
    if (at == null) continue;
    const row = rowFor(at);
    if (!row) continue;
    const isMerge = taskId.endsWith("--merge");
    if (isMerge) row.done_merges += 1;
    else row.done_cards += 1;
    if (minuteOfDay(at) < todayMinute) {
      if (!isMerge) row.done_cards_aligned += 1;
    }
    if (!isMerge) {
      const prev = doneByTask.get(taskId);
      // 同一张卡可能多次 transition→done（reopen 后再 done）：取最早一次，与口径一致。
      if (!prev || at < prev.at) doneByTask.set(taskId, { at, bucket: row.bucket });
    }
  }

  // 2) 认领：按 started_at 分桶计 noop；按 task 建索引供节拍分解
  const claimRows = safeAll(db,
    "SELECT task_id, started_at, closed_at FROM task_claims WHERE closed_at IS NOT NULL AND closed_at >= ?",
    [fromMs - DAY_MS]);
  const claimsByTask = new Map();
  for (const r of claimRows) {
    const started = num(r.started_at);
    const closed = num(r.closed_at);
    if (started == null || closed == null) continue;
    if (closed < started) {
      // 脏行（closed_at < started_at，并发写覆盖）：不计入 noop/时长，单独计数。
      const bad = rowFor(started);
      if (bad) bad.invalid_claims += 1;
      continue;
    }
    const row = rowFor(started);
    if (row) {
      row.claims += 1;
      if (closed - started < 60000) {
        row.noop_claims += 1;
        row.noop_minutes += (closed - started) / 60000;
      }
    }
    const tid = String(r.task_id ?? "");
    let list = claimsByTask.get(tid);
    if (!list) { list = []; claimsByTask.set(tid, list); }
    list.push({ started, closed });
  }

  // 3) 台账创建时间（cycle 的起点）
  const ledgerRows = safeAll(db, "SELECT task_id, created_at FROM task_ledger");
  const createdByTask = new Map();
  for (const r of ledgerRows) {
    const c = num(r.created_at);
    if (c != null) createdByTask.set(String(r.task_id ?? ""), c);
  }

  // 4) gate 判定：pass / infra_red（ci unknown|fail）/ code_fail
  const gateRows = safeAll(db,
    `SELECT task_id, at, ${verdictExpr(dia)} AS verdict, CASE WHEN ${ciBadExpr(dia)} THEN 1 ELSE 0 END AS ci_bad
     FROM task_events WHERE kind = 'task.gate_settled' AND at >= ? AND at < ?`,
    [fromMs, untilMs]);
  const firstGateByTask = new Map();
  for (const g of gateRows) {
    const at = num(g.at);
    if (at == null) continue;
    const row = rowFor(at);
    const pass = String(g.verdict ?? "") === "pass";
    const ciBad = Number(g.ci_bad) === 1;
    if (row) {
      row.gate_total += 1;
      if (pass) row.gate_pass += 1;
      else if (ciBad) row.gate_infra_red += 1;
      else row.gate_code_fail += 1;
    }
    const tid = String(g.task_id ?? "");
    if (tid) {
      const prev = firstGateByTask.get(tid);
      if (prev == null || at < prev) firstGateByTask.set(tid, at);
    }
  }

  // 5) 会话：opened 桶内计数/回收/时长（排除 closed < opened 的孤儿脏行）
  const sessionRows = safeAll(db,
    `SELECT opened_at, closed_at, close_reason FROM session_budget
     WHERE opened_at >= ? AND opened_at < ? AND (closed_at IS NULL OR closed_at >= opened_at)`,
    [fromMs, untilMs]);
  const sessionDurations = new Map();
  for (const s of sessionRows) {
    const opened = num(s.opened_at);
    if (opened == null) continue;
    const closed = s.closed_at == null ? now : num(s.closed_at);
    const row = rowFor(opened);
    if (!row) continue;
    row.sessions += 1;
    if (String(s.close_reason ?? "") === "stale_reap") row.stale_reap += 1;
    if (closed != null && closed >= opened) {
      const minutes = (closed - opened) / 60000;
      row.harness_minutes += minutes;
      if (String(s.close_reason ?? "") === "stale_reap") row.stale_reap_minutes += minutes;
      let arr = sessionDurations.get(row.bucket);
      if (!arr) { arr = []; sessionDurations.set(row.bucket, arr); }
      arr.push(minutes);
    }
  }

  // 6) 预算拒绝
  const refusalRows = safeAll(db, "SELECT at FROM session_budget_refusals WHERE at >= ? AND at < ?", [fromMs, untilMs]);
  for (const r of refusalRows) {
    const at = num(r.at);
    const row = at == null ? null : rowFor(at);
    if (row) row.refusals += 1;
  }

  // 6b) 干扰源：CI 冻结卡（skip_ci_pending 事件按卡去重）与强制关波遗留卡（wave_forced_closed），
  //     用来解释「完成卡腰斩 / 单卡槽时飙升」是外部阻塞还是工程变慢，而不是只给一个尖峰数字。
  const driverRows = safeAll(db,
    `SELECT task_id, kind, at FROM task_events
     WHERE kind IN ('task.skip_ci_pending', 'task.wave_forced_closed') AND at >= ? AND at < ?`,
    [fromMs, untilMs]);
  const ciCardsByBucket = new Map();
  const forcedCardsByBucket = new Map();
  for (const ev of driverRows) {
    const at = num(ev.at);
    const tid = String(ev.task_id ?? "");
    if (at == null || !tid) continue;
    const row = rowFor(at);
    if (!row) continue;
    const bag = ev.kind === "task.skip_ci_pending" ? ciCardsByBucket : forcedCardsByBucket;
    let set = bag.get(row.bucket);
    if (!set) { set = new Set(); bag.set(row.bucket, set); }
    set.add(tid);
  }
  for (const [bucket, set] of ciCardsByBucket.entries()) {
    const row = rows.get(bucket);
    if (row) row.ci_pending_cards = set.size;
  }
  for (const [bucket, set] of forcedCardsByBucket.entries()) {
    const row = rows.get(bucket);
    if (row) row.forced_closed_cards = set.size;
  }

  // 6c) 归因成本：按「当天完成的卡」汇总这张卡自己的全部会话（跨日），消除 flow 口径里
  //     「同日会话分钟 / 同日 done」在 CI 红、合并积压时因分母腰斩造成的虚高。
  const attributedRows = safeAll(db,
    `SELECT task_id, opened_at, closed_at, close_reason FROM session_budget
     WHERE opened_at < ? AND (closed_at IS NULL OR closed_at >= opened_at)
       AND task_id IN (
         SELECT task_id FROM task_events
         WHERE kind = 'task.transition' AND ${jsonText(dia, "detail", "to")} = 'done' AND at >= ? AND at < ?
       )`,
    [untilMs, fromMs, untilMs]);
  const cardMinutes = new Map();
  const cardStaleMinutes = new Map();
  for (const s of attributedRows) {
    const tid = String(s.task_id ?? "");
    if (!doneByTask.has(tid)) continue;
    const opened = num(s.opened_at);
    if (opened == null) continue;
    const closed = s.closed_at == null ? now : num(s.closed_at);
    if (closed == null || closed < opened) continue;
    const minutes = (closed - opened) / 60000;
    cardMinutes.set(tid, (cardMinutes.get(tid) ?? 0) + minutes);
    if (String(s.close_reason ?? "") === "stale_reap") cardStaleMinutes.set(tid, (cardStaleMinutes.get(tid) ?? 0) + minutes);
  }
  for (const [tid, minutes] of cardMinutes.entries()) {
    const info = doneByTask.get(tid);
    const row = info ? rows.get(info.bucket) : null;
    if (!row) continue;
    row.attributed_cards += 1;
    row.attributed_session_minutes += minutes;
    row.attributed_stale_reap_minutes += cardStaleMinutes.get(tid) ?? 0;
  }

  // 7) 节拍分解：每张 done 卡四段（只用 ≥60s 的 claim，别把 5s no-op 当执行）
  for (const [taskId, info] of doneByTask) {
    const row = rows.get(info.bucket);
    const a = aux.get(info.bucket);
    if (!row || !a) continue;
    const created = createdByTask.get(taskId);
    const claims = (claimsByTask.get(taskId) ?? []).filter((c) => c.closed - c.started >= 60000);
    // cycle 只在「确实干过活」的卡上算（有 ≥60s claim），否则 5s no-op 卡会把中位拉到几分钟。
    if (!claims.length) continue;
    if (created != null && info.at >= created) a.cycle.push((info.at - created) / 60000);
    let firstStart = Infinity;
    let lastClose = -Infinity;
    for (const c of claims) {
      if (c.started < firstStart) firstStart = c.started;
      if (c.closed > lastClose) lastClose = c.closed;
    }
    if (created != null && firstStart >= created) a.queue.push((firstStart - created) / 60000);
    a.exec.push((lastClose - firstStart) / 60000);
    const gateAt = firstGateByTask.get(taskId);
    if (gateAt != null) a.gate.push((gateAt - lastClose) / 60000);
  }

  // 8) 收口成每行指标
  const out = [];
  for (let i = fromIdx; i <= todayIdx; i += 1) {
    const b = idxToBucket(i);
    const row = rows.get(b);
    const a = aux.get(b);
    const elapsedMin = b === todayBucket ? Math.max(1, todayMinute) : 1440;
    row.queue_wait_p50 = round1(median(a.queue));
    row.exec_p50 = round1(median(a.exec));
    row.gate_wait_p50 = round1(median(a.gate));
    row.cycle_p50 = round1(median(a.cycle));
    row.cycle_cards = a.cycle.length;
    row.gate_pass_raw = row.gate_total > 0 ? round1((row.gate_pass / row.gate_total) * 100) : null;
    row.gate_infra_red_share = row.gate_total > 0 ? round1((row.gate_infra_red / row.gate_total) * 100) : null;
    const codeDenom = row.gate_total - row.gate_infra_red;
    row.gate_pass_code = codeDenom > 0 ? round1((row.gate_pass / codeDenom) * 100) : null;
    row.sessions_per_done = row.done_cards > 0 ? round1(row.sessions / row.done_cards) : null;
    row.stale_reap_pct = row.sessions > 0 ? round1((row.stale_reap / row.sessions) * 100) : null;
    row.stale_reap_minutes_pct = row.harness_minutes > 0 ? round1((row.stale_reap_minutes / row.harness_minutes) * 100) : null;
    row.session_p50_min = round1(median(sessionDurations.get(b) ?? []));
    row.harness_min_per_done = row.done_cards > 0 ? Math.round(row.harness_minutes / row.done_cards) : null;
    row.noop_pct = row.claims > 0 ? round1((row.noop_claims / row.claims) * 100) : null;
    row.noop_minutes = round1(row.noop_minutes);
    row.attributed_stale_reap_pct = row.attributed_session_minutes > 0 ? round1((row.attributed_stale_reap_minutes / row.attributed_session_minutes) * 100) : null;
    row.attributed_session_minutes = round1(row.attributed_session_minutes);
    row.attributed_stale_reap_minutes = round1(row.attributed_stale_reap_minutes);
    row.slot_hours_per_card_attributed = row.attributed_cards > 0 ? round2(row.attributed_session_minutes / 60 / row.attributed_cards) : null;
    row.slot_hours_per_card_attributed_effective = row.attributed_cards > 0
      ? round2(Math.max(0, row.attributed_session_minutes - row.attributed_stale_reap_minutes) / 60 / row.attributed_cards)
      : null;
    row.stale_reap_minutes = round1(row.stale_reap_minutes);
    row.harness_minutes = Math.round(row.harness_minutes);
    row.slot_util_pct = round1((row.harness_minutes / (Math.max(1, Number(slotTarget) || 18) * elapsedMin)) * 100);
    row.slot_hours_per_card = row.done_cards > 0 ? round2(row.harness_minutes / 60 / row.done_cards) : null;
    row.effective_slot_hours_per_card = row.done_cards > 0
      ? round2(Math.max(0, row.harness_minutes - row.stale_reap_minutes) / 60 / row.done_cards)
      : null;
    row.slot_target = Number(slotTarget) || 18;
    row.partial_day = b === todayBucket;
    out.push(row);
  }
  return { ok: true, schema: EVAL_V2_SCHEMA, generatedAt: now, slots: Number(slotTarget) || 18, days: out };
}


// ── cohort 归因（按 sysSha 分组：哪版代码跑出的卡，质量/成本如何）──────────────

function parseDetail(value) {
  if (value == null) return {};
  if (typeof value === "object") return value;
  try { const p = JSON.parse(String(value)); return p && typeof p === "object" ? p : {}; } catch { return {}; }
}
function usageTokens(usage) {
  if (!usage || typeof usage !== "object") return null;
  const pick = (...keys) => { for (const k of keys) { const n = num(usage[k]); if (n != null) return n; } return 0; };
  const tokenIn = pick("input_tokens", "inputTokens", "prompt_tokens", "promptTokens");
  const tokenOut = pick("output_tokens", "outputTokens", "completion_tokens", "completionTokens");
  if (!tokenIn && !tokenOut) return null;
  return { tokenIn, tokenOut };
}
function blankCohort(sysSha) {
  return {
    sys_sha: sysSha ?? "unknown",
    done_cards: 0, sessions: 0, harness_minutes: 0,
    slot_hours_per_card: null, sessions_per_done: null,
    gate_total: 0, gate_pass: 0, gate_infra_red: 0, gate_code_fail: 0, gate_pass_code: null,
    usage_cards: 0, tokens_in: 0, tokens_out: 0,
    harness_mix: {}, models: [],
    first_done_at: null, last_done_at: null,
    _sess: 0,
  };
}

/**
 * cohort 归因：窗口内 done 卡按 sysSha（tide-run-backlog 派发时写的 task.eval_ctx）
 * 分组，顺带把该组的 gate 通过率、槽时/卡、token 用量一起归到同一组。
 * 老卡没有 task.eval_ctx → 归到 sys_sha="unknown"（不猜版本）。
 */
export function computeEvalV2Cohorts(db, { days = 14, now = Date.now(), dialect = null } = {}) {
  const dia = dialect ?? dialectOf(db);
  const nDays = Math.max(1, Math.min(60, Math.trunc(Number(days) || 14)));
  const fromMs = (dayIndexOf(now) - (nDays - 1)) * DAY_MS - SH_OFFSET_MS;
  const untilMs = now + 1;

  // 1) 窗口内 done 卡（非 merge，取最早 done）
  const doneEvents = safeAll(db,
    `SELECT task_id, at FROM task_events WHERE kind = 'task.transition' AND ${jsonText(dia, "detail", "to")} = 'done' AND at >= ? AND at < ?`,
    [fromMs, untilMs]);
  const doneByTask = new Map();
  for (const r of doneEvents) {
    const taskId = String(r.task_id ?? "");
    if (!taskId || taskId.endsWith("--merge")) continue;
    const at = num(r.at);
    if (at == null) continue;
    const prev = doneByTask.get(taskId);
    if (!prev || at < prev) doneByTask.set(taskId, at);
  }

  // 2) eval_ctx 事件（回看 3 天：跨天跑的长卡前一条在窗口外）
  const ctxRows = safeAll(db, "SELECT task_id, at, detail FROM task_events WHERE kind = 'task.eval_ctx' AND at >= ? AND at < ?", [fromMs - 3 * DAY_MS, untilMs]);
  const ctxByTask = new Map();
  for (const r of ctxRows) {
    const taskId = String(r.task_id ?? "");
    const at = num(r.at);
    if (!taskId || at == null) continue;
    let list = ctxByTask.get(taskId);
    if (!list) { list = []; ctxByTask.set(taskId, list); }
    list.push({ at, detail: parseDetail(r.detail) });
  }
  for (const list of ctxByTask.values()) list.sort((a, b) => a.at - b.at);
  const ctxAt = (taskId, at) => {
    const list = ctxByTask.get(String(taskId ?? ""));
    if (!list) return null;
    let hit = null;
    for (const c of list) { if (c.at <= at) hit = c; else break; }
    return hit ? hit.detail : null;
  };
  // 先取「事件时刻之前最近一条 ctx」；没有则退到该任务在窗口内的最近一条
  // （会话 opened_at 早于 claim 时的 eval_ctx，按任务归属版本组，不丢会话）。
  const ctxForTask = (taskId, at) => ctxAt(taskId, at) ?? ctxAt(taskId, Number.MAX_SAFE_INTEGER);
  const shaOf = (taskId, at) => {
    const d = ctxForTask(taskId, at);
    return d?.sysSha ? String(d.sysSha) : null;
  };

  const cohorts = new Map();
  const cohortFor = (sysSha) => {
    const key = sysSha ?? "unknown";
    let c = cohorts.get(key);
    if (!c) { c = blankCohort(sysSha); cohorts.set(key, c); }
    return c;
  };

  // 3) done 卡 + harness 构成
  for (const [taskId, at] of doneByTask) {
    const c = cohortFor(shaOf(taskId, at));
    c.done_cards += 1;
    const hd = ctxForTask(taskId, at);
    const h = hd?.harness ? String(hd.harness) : "unknown";
    c.harness_mix[h] = (c.harness_mix[h] ?? 0) + 1;
    if (c.first_done_at == null || at < c.first_done_at) c.first_done_at = at;
    if (c.last_done_at == null || at > c.last_done_at) c.last_done_at = at;
  }

  // 4) gate 结果归到版本组（按 gate 时刻前最近一条 eval_ctx）
  const gateRows = safeAll(db,
    `SELECT task_id, at, ${verdictExpr(dia)} AS verdict, CASE WHEN ${ciBadExpr(dia)} THEN 1 ELSE 0 END AS ci_bad
     FROM task_events WHERE kind = 'task.gate_settled' AND at >= ? AND at < ?`,
    [fromMs, untilMs]);
  for (const g of gateRows) {
    const at = num(g.at);
    if (at == null) continue;
    const c = cohortFor(shaOf(g.task_id, at));
    c.gate_total += 1;
    if (String(g.verdict ?? "") === "pass") c.gate_pass += 1;
    else if (Number(g.ci_bad) === 1) c.gate_infra_red += 1;
    else c.gate_code_fail += 1;
  }

  // 5) 会话时长归到版本组（按 opened_at 时刻的版本）
  const sessionRows = safeAll(db,
    `SELECT task_id, opened_at, closed_at FROM session_budget
     WHERE opened_at >= ? AND opened_at < ? AND (closed_at IS NULL OR closed_at >= opened_at)`,
    [fromMs, untilMs]);
  for (const s of sessionRows) {
    const opened = num(s.opened_at);
    if (opened == null) continue;
    const closed = s.closed_at == null ? now : num(s.closed_at);
    if (closed == null || closed < opened) continue;
    const c = cohortFor(shaOf(s.task_id, opened));
    c.sessions += 1;
    c.harness_minutes += (closed - opened) / 60000;
  }

  // 6) token/模型：task.session 事件补的 usage/model（老事件没有 → 记 0）
  const sessEvRows = safeAll(db, "SELECT task_id, at, detail FROM task_events WHERE kind = 'task.session' AND at >= ? AND at < ?", [fromMs - 3 * DAY_MS, untilMs]);
  const usageTasks = new Set();
  for (const r of sessEvRows) {
    const at = num(r.at);
    if (at == null) continue;
    const det = parseDetail(r.detail);
    const c = cohortFor(shaOf(r.task_id, at + 1));
    if (det.model) {
      const m = String(det.model);
      if (!c.models.includes(m)) c.models.push(m);
    }
    const tok = usageTokens(det.usage);
    if (tok) {
      c.tokens_in += tok.tokenIn;
      c.tokens_out += tok.tokenOut;
      usageTasks.add(`${c.sys_sha}::${r.task_id}`);
    }
  }

  // 7) 收口
  const out = [];
  for (const c of cohorts.values()) {
    const done = c.done_cards;
    const codeDenom = c.gate_total - c.gate_infra_red;
    c.gate_pass_code = codeDenom > 0 ? round1((c.gate_pass / codeDenom) * 100) : null;
    c.harness_minutes = Math.round(c.harness_minutes);
    c.slot_hours_per_card = done > 0 ? round2(c.harness_minutes / 60 / done) : null;
    c.sessions_per_done = done > 0 ? round1(c.sessions / done) : null;
    c.usage_cards = Array.from(usageTasks).filter((k) => k.startsWith(`${c.sys_sha}::`)).length;
    delete c._sess;
    out.push(c);
  }
  // 完成多的在前；同数按最近活跃
  out.sort((a, b) => (b.done_cards - a.done_cards) || ((b.last_done_at ?? 0) - (a.last_done_at ?? 0)));
  return { ok: true, schema: EVAL_V2_SCHEMA, generatedAt: now, cohorts: out };
}

export function renderEvalV2CohortTable(report) {
  const pad = (v, w) => { const t = v == null ? "–" : String(v); return t.length >= w ? t : t + " ".repeat(w - t.length); };
  const head = ["版本", "完成", "会话/卡", "槽时/卡", "代码过%", "溶CI", "gate总", "用量卡", "tokIn", "tokOut", "harness"];
  const lines = [`cohort 归因（按 sysSha；窗口 ${(report.cohorts ?? []).length} 组）`];
  lines.push(head.map((h, i) => pad(h, i === 0 ? 12 : 10)).join(""));
  for (const c of report.cohorts ?? []) {
    const mix = Object.entries(c.harness_mix ?? {}).map(([k, v]) => `${k}×${v}`).join(",") || "–";
    lines.push([
      pad(c.sys_sha, 12), pad(c.done_cards, 10), pad(c.sessions_per_done, 10), pad(c.slot_hours_per_card, 10),
      pad(c.gate_pass_code, 10), pad(c.gate_infra_red, 10), pad(c.gate_total, 10), pad(c.usage_cards, 10),
      pad(c.tokens_in, 10), pad(c.tokens_out, 10), mix,
    ].join(""));
  }
  return lines.join("\n");
}

// ── 快照表（PG + 本机 sqlite 镜像；与 tide_retro_snapshots 同一模式）────────────

export function ensureEvalV2Table(db) {
  execOf(db, EVAL_V2_TABLE_SQL);
}

export function writeEvalV2Snapshot(db, { bucket, takenAt = Date.now(), row }) {
  const payload = JSON.stringify(row);
  runOf(db,
    `INSERT INTO ${EVAL_V2_TABLE} (bucket, taken_at, schema, payload) VALUES (?, ?, ?, ?)
     ON CONFLICT(bucket) DO UPDATE SET taken_at = excluded.taken_at, schema = excluded.schema, payload = excluded.payload`,
    [String(bucket), Number(takenAt), EVAL_V2_SCHEMA, payload]);
  return { bucket: String(bucket), takenAt: Number(takenAt), schema: EVAL_V2_SCHEMA };
}

export function readEvalV2Snapshots(db, { days = null, now = Date.now() } = {}) {
  let list;
  try {
    list = allOf(db, `SELECT bucket, taken_at, payload FROM ${EVAL_V2_TABLE} ORDER BY bucket ASC`);
  } catch {
    return [];
  }
  const parsed = list.map((r) => {
    let p = {};
    try { p = JSON.parse(r.payload) ?? {}; } catch { p = {}; }
    return { ...p, bucket: r.bucket, takenAt: Number(r.taken_at) };
  });
  if (days != null && Number.isFinite(Number(days))) {
    const cutoff = idxToBucket(dayIndexOf(now) - (Math.trunc(Number(days)) - 1));
    return parsed.filter((p) => String(p.bucket) >= cutoff);
  }
  return parsed;
}

/** 读面（GET /api/tide/eval）：从快照表读最近 days 个桶；没有快照 → ok:false + empty。 */
export function readEvalV2Report(db, { days = 7, now = Date.now() } = {}) {
  const nDays = Math.max(1, Math.min(31, Math.trunc(Number(days) || 7)));
  const snaps = readEvalV2Snapshots(db, { days: nDays, now });
  if (!snaps.length) {
    return { ok: false, empty: { reason: "no_eval_snapshot", hint: "跑 tide-eval-report.mjs --snapshot 或等 cloud.finddata.tide-eval 小时任务" }, schema: EVAL_V2_SCHEMA, days: [] };
  }
  const latest = snaps[snaps.length - 1];
  return {
    ok: true,
    schema: EVAL_V2_SCHEMA,
    generatedAt: latest.takenAt,
    slots: latest.slot_target ?? null,
    latest,
    days: snaps,
  };
}

export function renderEvalV2Table(report) {
  const pad = (v, w) => { const t = v == null ? "–" : String(v); return t.length >= w ? t : t + " ".repeat(w - t.length); };
  const head = ["日期", "完成", "同刻", "排队", "执行", "判据等", "周期", "原始%", "溶CI", "代码过%", "会话", "stale%", "槽时/卡", "利用%", "noop%", "拒绝"];
  const lines = [];
  const stamp = new Date((report.generatedAt ?? Date.now()) + SH_OFFSET_MS).toISOString().slice(11, 16);
  lines.push(`Tide 评测 v2（Asia/Shanghai，生成于 ${stamp}；含今天部分日）`);
  lines.push(head.map((h, i) => pad(h, i === 0 ? 11 : 8)).join(""));
  for (const r of report.days ?? []) {
    lines.push([
      pad(r.bucket, 11), pad(r.done_cards, 8), pad(r.done_cards_aligned, 8), pad(r.queue_wait_p50, 8),
      pad(r.exec_p50, 8), pad(r.gate_wait_p50, 8), pad(r.cycle_p50, 8), pad(r.gate_pass_raw, 8),
      pad(r.gate_infra_red, 8), pad(r.gate_pass_code, 8), pad(r.sessions, 8), pad(r.stale_reap_pct, 8),
      pad(r.slot_hours_per_card, 8), pad(r.slot_util_pct, 8), pad(r.noop_pct, 8), pad(r.refusals, 8),
    ].join(""));
  }
  const last = (report.days ?? [])[(report.days ?? []).length - 1];
  if (last) {
    lines.push("");
    lines.push(`今天：槽位有效占用 ${last.slot_util_pct ?? "–"}%（${last.slot_target ?? report.slots ?? "–"} 槽），单卡 ${last.slot_hours_per_card ?? "–"} 槽时，完成 ${last.done_cards ?? 0} 张（同刻 ${last.done_cards_aligned ?? 0} 张），代码级 gate 通过率 ${last.gate_pass_code ?? "–"}%`);
  }
  return lines.join("\n");
}
// ── change 事务化设计（batch）指标：滚动窗口，写进快照 payload.batch_metrics ────
// 口径见 docs/tide-change-batch-design.md §「4 项度量」：
//   1) 批内并行度      intra_change_concurrency / intra_change_parallel_share
//   2) 落地等待占比    landing_wait_share_p50 / landing_wait_weighted_share / p50,p90_min
//   3) CI 连带冻结     ci_collateral_wait_hours（+ ongoing / cards）
//   4) rework 占比     rework_settled_ratio（事件）/ rework_claim_share（claimed.mode）/ rework_slot_share（pull-slots.log）
// 7d 滚动窗口，与自然日行独立；只读，任何一块失败只置 null 不影响其他块。
function pctOf(part, whole) {
  return whole > 0 ? round1((100 * part) / whole) : null;
}
function percentile(sortedAsc, p) {
  if (!sortedAsc.length) return null;
  const idx = Math.min(sortedAsc.length - 1, Math.max(0, Math.ceil(p * sortedAsc.length) - 1));
  return sortedAsc[idx];
}
const OPEN_CI_WAIT_STATUSES = new Set(["ready", "queued", "blocked", "offered"]);
const CI_WAIT_CLOSERS = new Set(["running", "leased", "done", "cancelled", "blocked", "offered"]);

/** 纯函数：解析 pull-slots 日志文本中按 plan 模式累计的「跑完 Ns」时长。 */
export function parsePullSlotsModes(text) {
  const seconds = { steward: 0, first_dispatch: 0, rework: 0, pool: 0 };
  const counts = { steward: 0, first_dispatch: 0, rework: 0, pool: 0 };
  const re = /(steward|first_dispatch|rework|pool)\|[^\s]+ 跑完 (\d+)s/g;
  for (const m of String(text ?? "").matchAll(re)) {
    seconds[m[1]] += Number(m[2]) || 0;
    counts[m[1]] += 1;
  }
  const total = Object.values(seconds).reduce((a, b) => a + b, 0);
  return {
    seconds,
    counts,
    total_seconds: total,
    rework_share: pctOf(seconds.rework, total),
    pool_share: pctOf(seconds.pool, total),
  };
}

export function computeBatchDesignMetrics(db, { days = 7, now = Date.now(), dialect = null, reworkSlotShare = null } = {}) {
  const dia = dialect ?? dialectOf(db);
  const nDays = Math.max(1, Math.min(31, Math.trunc(Number(days) || 7)));
  const fromMs = now - nDays * DAY_MS;
  const out = {
    window_days: nDays,
    intra_change_concurrency: null,
    intra_change_parallel_share: null,
    intra_change_active_changes: 0,
    landing_wait_share_p50: null,
    landing_wait_weighted_share: null,
    landing_wait_p50_min: null,
    landing_wait_p90_min: null,
    landing_wait_n: 0,
    merge_backlog_cards: 0,
    merge_backlog_hours: null,
    ci_collateral_wait_hours: null,
    ci_wait_ongoing_hours: null,
    ci_wait_cards: 0,
    ci_skip_events: 0,
    ci_skip_cards: 0,
    rework_settled_ratio: null,
    rework_claim_share: null,
    rework_slot_share: reworkSlotShare,
    forced_closed_events: 0,
    forced_closed_cards: 0,
    stale_reap_slot_hours: null,
    stale_reap_slot_share: null,
  };

  // 1) 批内并行度：同 change 非 merge 卡 claim 区间的时间加权并发（Σ n·dt / ∪dt）。
  try {
    const claims = safeAll(db, `
      SELECT c.task_id AS task_id, c.started_at AS started_at, COALESCE(c.closed_at, ?) AS closed_at,
             COALESCE(l.change_id, '') AS change_id
      FROM task_claims c LEFT JOIN task_ledger l ON l.task_id = c.task_id
      WHERE COALESCE(c.closed_at, ?) > ? AND c.started_at < ?`, [now, now, fromMs, now]);
    const spansByChange = new Map();
    for (const r of claims) {
      const tid = String(r.task_id ?? "");
      // 只认 change 作用域卡（'<change>--<n>.<m>'）；task-<hex>/wip-* 等夹具任务无 '--'，剔除。
      if (!tid || !tid.includes("--") || tid.endsWith("--merge")) continue;
      const cid = String(r.change_id ?? "");
      if (!cid) continue;
      const s = Number(r.started_at);
      const e = Number(r.closed_at);
      if (!Number.isFinite(s) || !Number.isFinite(e) || e <= s) continue;
      const a = Math.max(s, fromMs);
      const b = Math.min(e, now);
      if (b <= a) continue;
      if (!spansByChange.has(cid)) spansByChange.set(cid, []);
      spansByChange.get(cid).push([a, b]);
    }
    let weightedSum = 0;
    let activeTime = 0;
    let parallelTime = 0;
    for (const spans of spansByChange.values()) {
      const pts = [];
      for (const [s, e] of spans) { pts.push([s, 1]); pts.push([e, -1]); }
      pts.sort((x, y) => x[0] - y[0] || x[1] - y[1]);
      let n = 0;
      let prev = null;
      for (const [t, d] of pts) {
        if (prev != null && t > prev && n > 0) {
          const dt = t - prev;
          activeTime += dt;
          weightedSum += n * dt;
          if (n >= 2) parallelTime += dt;
        }
        n += d;
        prev = t;
      }
    }
    out.intra_change_active_changes = spansByChange.size;
    if (activeTime > 0) {
      out.intra_change_concurrency = round2(weightedSum / activeTime);
      out.intra_change_parallel_share = round1((100 * parallelTime) / activeTime);
    }
  } catch { /* block skipped */ }

  // 2) 落地等待：merge 卡 done 前等待最后一张非 merge 卡 done 的时长 / cycle。
  try {
    const ledger = safeAll(db, "SELECT task_id, COALESCE(change_id, '') AS change_id, status, created_at, updated_at, waiting_since FROM task_ledger");
    // done 时间一律取 task.transition→done 事件（聚合每个 task 的最后一次）；台账
    // updated_at 在 PG 导入窗口被批量刷过（2026-12-21T13:47Z），只在无事件时兜底。
    const doneRows = safeAll(db, `
      SELECT task_id, MAX(at) AS done_at FROM task_events
      WHERE kind = 'task.transition' AND ${jsonText(dia, "detail", "to")} = 'done'
      GROUP BY task_id`);
    const createdEvs = safeAll(db, `
      SELECT task_id, at, COALESCE(${jsonText(dia, "detail", "change")}, '') AS change_field
      FROM task_events
      WHERE kind = 'task.created' AND at >= ? AND at < ?`, [fromMs, now + 1]);
    const doneAtByTask = new Map();
    for (const r of doneRows) {
      const t = String(r.task_id ?? "");
      const at = Number(r.done_at);
      if (t && Number.isFinite(at) && at > 0) doneAtByTask.set(t, at);
    }
    const ledgerByTask = new Map();
    const firstByChange = new Map();
    const lastDoneByChange = new Map();
    const mergeDoneByTask = new Map();
    for (const r of ledger) {
      const tid = String(r.task_id ?? "");
      const cid = String(r.change_id ?? "");
      ledgerByTask.set(tid, r);
      if (!cid || !tid.includes("--")) continue;
      const cAt = Number(r.created_at);
      if (Number.isFinite(cAt) && cAt > 0 && (!firstByChange.has(cid) || cAt < firstByChange.get(cid))) firstByChange.set(cid, cAt);
      const evDone = doneAtByTask.get(tid);
      const uAt = Number(r.updated_at);
      const doneAt = Number.isFinite(evDone) && evDone > 0
        ? evDone
        : (String(r.status ?? "") === "done" && Number.isFinite(uAt) && uAt > 0 ? uAt : null);
      if (doneAt == null) continue;
      if (tid.endsWith("--merge")) {
        if (doneAt >= fromMs) mergeDoneByTask.set(tid, Math.max(mergeDoneByTask.get(tid) ?? 0, doneAt));
      } else if (!lastDoneByChange.has(cid) || doneAt > lastDoneByChange.get(cid)) {
        lastDoneByChange.set(cid, doneAt);
      }
    }
    for (const ev of createdEvs) {
      const tid = String(ev.task_id ?? "");
      if (!tid.includes("--")) continue;
      const at = Number(ev.at);
      if (!Number.isFinite(at)) continue;
      const row = ledgerByTask.get(tid);
      const cid = String(ev.change_field || "") || (row ? String(row.change_id ?? "") : "");
      if (cid && (!firstByChange.has(cid) || at < firstByChange.get(cid))) firstByChange.set(cid, at);
    }
    const shares = [];
    const waits = [];
    let sumLw = 0;
    let sumCyc = 0;
    for (const [tid, tmd] of mergeDoneByTask.entries()) {
      const row = ledgerByTask.get(tid);
      const cid = row ? String(row.change_id ?? "") : "";
      if (!cid) continue;
      const tlast = lastDoneByChange.get(cid);
      const tfirst = firstByChange.get(cid);
      if (!Number.isFinite(tlast) || !Number.isFinite(tfirst) || tmd <= tfirst) continue;
      const cyc = tmd - tfirst;
      if (cyc < 5 * 60_000) continue; // 瞬时收口不算
      const lw = Math.max(0, tmd - tlast);
      if (lw <= 0) continue;
      shares.push((100 * lw) / cyc);
      waits.push(lw);
      sumLw += lw;
      sumCyc += cyc;
    }
    if (shares.length) {
      const sortedW = waits.slice().sort((a, b) => a - b);
      out.landing_wait_n = shares.length;
      out.landing_wait_share_p50 = round1(median(shares));
      out.landing_wait_weighted_share = pctOf(sumLw, sumCyc);
      out.landing_wait_p50_min = round1(median(waits) / 60_000);
      out.landing_wait_p90_min = round1(percentile(sortedW, 0.9) / 60_000);
    }
    let backlogCards = 0;
    let backlogMs = 0;
    for (const r of ledger) {
      const tid = String(r.task_id ?? "");
      if (!tid.endsWith("--merge")) continue;
      // Only `ready`/`offered` merge cards are actually waiting to land. A `queued`
// merge placeholder is created with the change at plan time and waits for its
// upstream implement/review/verify cards, so counting it inflated the backlog
// to 41 cards / 330h on 2026-12-25 (40 were placeholders; 2 were truly ready).
      if (!["ready", "offered"].includes(String(r.status ?? ""))) continue;
      backlogCards += 1;
      const since = Number(r.waiting_since) || Number(r.updated_at) || Number(r.created_at) || now;
      backlogMs += Math.max(0, now - since);
    }
    out.merge_backlog_cards = backlogCards;
    out.merge_backlog_hours = round1(backlogMs / 3_600_000);
  } catch { /* block skipped */ }

  // 3) CI 连带冻结：task.skip_ci_pending → 下一次 transition 关闭 / 仍挂起算到 now。
  try {
    const ciEvs = safeAll(db, `
      SELECT task_id, kind, at, COALESCE(${jsonText(dia, "detail", "to")}, '') AS to_status
      FROM task_events
      WHERE at >= ? AND at < ? AND kind IN ('task.skip_ci_pending', 'task.transition')
      ORDER BY task_id ASC, at ASC, id ASC`, [fromMs, now + 1]);
    const statusRows = safeAll(db, "SELECT task_id, COALESCE(status, '') AS status FROM task_ledger");
    const statusOf = new Map(statusRows.map((r) => [String(r.task_id ?? ""), String(r.status ?? "")]));
    const closed = new Map();
    const openStart = new Map();
    const skipCards = new Set();
    let skipEvents = 0;
    let curTask = null;
    let ws = null;
    const flush = () => {
      if (curTask != null && ws != null) openStart.set(curTask, ws);
      ws = null;
    };
    for (const ev of ciEvs) {
      const tid = String(ev.task_id ?? "");
      if (!tid.includes("--")) continue; // 夹具任务不参与
      if (tid !== curTask) { flush(); curTask = tid; ws = null; }
      const at = Number(ev.at);
      if (!Number.isFinite(at)) continue;
      if (ev.kind === "task.skip_ci_pending") {
        skipEvents += 1;
        skipCards.add(tid);
        if (ws == null) ws = at;
      } else if (CI_WAIT_CLOSERS.has(String(ev.to_status ?? ""))) {
        if (ws != null && at > ws) closed.set(tid, (closed.get(tid) ?? 0) + (at - ws));
        ws = null;
      }
    }
    flush();
    let closedMs = 0;
    const cards = new Set();
    for (const [tid, ms] of closed.entries()) { closedMs += ms; if (ms > 0) cards.add(tid); }
    let ongoingMs = 0;
    for (const [tid, start] of openStart.entries()) {
      if (!OPEN_CI_WAIT_STATUSES.has(statusOf.get(tid) ?? "")) continue;
      if (now > start) { ongoingMs += now - start; cards.add(tid); }
    }
    out.ci_collateral_wait_hours = round1(closedMs / 3_600_000);
    out.ci_wait_ongoing_hours = round1(ongoingMs / 3_600_000);
    out.ci_wait_cards = cards.size;
    out.ci_skip_events = skipEvents;
    out.ci_skip_cards = skipCards.size;
  } catch { /* block skipped */ }

  // 4) rework 占比：forced_redo / settled（事件）；claimed.mode=rework 占比（策略归因上线后才有值）。
  try {
    const redoN = Number(safeAll(db, "SELECT count(*) AS n FROM task_events WHERE kind = 'task.forced_redo' AND at >= ? AND at < ?", [fromMs, now + 1])[0]?.n ?? 0);
    const settledN = Number(safeAll(db, "SELECT count(*) AS n FROM task_events WHERE kind = 'task.settled' AND at >= ? AND at < ?", [fromMs, now + 1])[0]?.n ?? 0);
    out.rework_settled_ratio = settledN > 0 ? round1((100 * redoN) / settledN) : null;
    const modeRows = safeAll(db, `
      SELECT ${jsonText(dia, "detail", "mode")} AS mode, count(*) AS n
      FROM task_events WHERE kind = 'task.claimed' AND at >= ? AND at < ?
      GROUP BY 1`, [fromMs, now + 1]);
    let withMode = 0;
    let rework = 0;
    for (const r of modeRows) {
      if (r.mode == null || r.mode === "") continue;
      const n = Number(r.n) || 0;
      withMode += n;
      if (String(r.mode) === "rework") rework += n;
    }
    out.rework_claim_share = withMode > 0 ? round1((100 * rework) / withMode) : null;
  } catch { /* block skipped */ }

  // 5) 强制关波遗留：closeWave --force 只记事件、不清卡，遗留卡反复重领是成本尖峰常见来源。
  try {
    const fcRows = safeAll(db, "SELECT task_id FROM task_events WHERE kind = 'task.wave_forced_closed' AND at >= ? AND at < ?", [fromMs, now + 1]);
    out.forced_closed_events = fcRows.length;
    out.forced_closed_cards = new Set(fcRows.map((r) => String(r.task_id ?? "")).filter(Boolean)).size;
  } catch { /* block skipped */ }

  // 6) stale_reap 回收槽时（窗口内开的会话）：用来把「真实执行成本」与「回收泄漏成本」分开。
  try {
    const sessRows = safeAll(db, `SELECT opened_at, closed_at, close_reason FROM session_budget
      WHERE opened_at >= ? AND opened_at < ? AND (closed_at IS NULL OR closed_at >= opened_at)`, [fromMs, now + 1]);
    let totalMin = 0;
    let staleMin = 0;
    for (const s of sessRows) {
      const opened = Number(s.opened_at);
      const closed = s.closed_at == null ? now : Number(s.closed_at);
      if (!Number.isFinite(opened) || !Number.isFinite(closed) || closed < opened) continue;
      const minutes = (closed - opened) / 60000;
      totalMin += minutes;
      if (String(s.close_reason ?? "") === "stale_reap") staleMin += minutes;
    }
    out.stale_reap_slot_hours = round1(staleMin / 60);
    out.stale_reap_slot_share = totalMin > 0 ? round1((100 * staleMin) / totalMin) : null;
  } catch { /* block skipped */ }

  return out;
}
