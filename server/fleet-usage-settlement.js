// ── Settleable usage read model (us-yz-usage-settleable) ──────────────────────
//
// "按角色与时间周期汇总 usage，得到可直接对账的结算读数" — the bill-shaped
// projection over the permanent daily rollup (`member_turn_daily`).
//
// Why the daily table and not `member_turn_events`: the event rows are pruned
// (newest-N per member + retention window), while the daily rollup is the
// long-range accounting truth (same seam, same columns, PERMANENT retention).
// The summary's `details` are the daily rows folded into bill line items and
// `total` is computed by summing those EXACT detail rows, so
//   total === Σ details
// holds by construction — never two independently drifting queries.
//
// Time granularity is the UTC calendar day (the day key the rollup writes).
// Periods accept named windows (day/week/month/7d/30d/…), calendar keys
// (YYYY-MM-DD, YYYY-MM, YYYY-Www, A..B) and explicit from/to (or since/until)
// epoch-ms / ISO-date bounds.
//
// Zero-record discipline (A2): an empty period is a normal 200 answer with
// explicit zeros + note「无记录」— not a 404 and not an error. A partially
// missing usage field in a daily row still contributes zero (the rollup
// itself only accumulates measured values; absence inside a record is not a
// reason to turn the whole settlement into an error).

const DAY_MS = 86_400_000;
const DAY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const MONTH_RE = /^(\d{4})-(\d{2})$/;
const WEEK_RE = /^(\d{4})-W(\d{2})$/i;

const DEFAULT_SCHEMA = "fleet-usage-settlement/v1";

function utcDay(ms) {
  return new Date(ms).toISOString().slice(0, 10);
}

function dayStartMs(day) {
  return Date.parse(`${day}T00:00:00.000Z`);
}

function addDays(day, n) {
  return utcDay(dayStartMs(day) + n * DAY_MS);
}

function validDay(year, month, date) {
  if (month < 1 || month > 12 || date < 1 || date > 31) return null;
  const day = `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(date).padStart(2, "0")}`;
  const ms = dayStartMs(day);
  if (!Number.isFinite(ms) || utcDay(ms) !== day) return null;
  return day;
}

function parseDayString(s) {
  const m = DAY_RE.exec(String(s ?? "").trim());
  if (!m) return null;
  return validDay(Number(m[1]), Number(m[2]), Number(m[3]));
}

function monthRange(day) {
  const [y, m] = day.split("-").map(Number);
  const first = `${day.slice(0, 7)}-01`;
  const lastDate = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return { fromDay: first, toDay: `${day.slice(0, 7)}-${String(lastDate).padStart(2, "0")}` };
}

function isoWeekRange(day) {
  const ms = dayStartMs(day);
  const dow = (new Date(ms).getUTCDay() + 6) % 7; // Monday = 0
  const monday = addDays(day, -dow);
  return { fromDay: monday, toDay: addDays(monday, 6) };
}

function isoWeekMonday(year, week) {
  if (!Number.isInteger(year) || year < 1 || !Number.isInteger(week) || week < 1) return null;
  // ISO week 1 contains Jan 4 (Thursday rule); Dec 28 is always in the last week.
  const jan4 = `${String(year).padStart(4, "0")}-01-04`;
  const jan4dow = (new Date(dayStartMs(jan4)).getUTCDay() + 6) % 7;
  const week1Monday = addDays(jan4, -jan4dow);
  const monday = addDays(week1Monday, (week - 1) * 7);
  // Reject week 53 in years that only have 52 ISO weeks.
  const check = isoWeekRange(monday);
  if (check.fromDay !== monday) return null;
  const dec28 = `${String(year).padStart(4, "0")}-12-28`;
  const lastWeek = Number(isoWeekKey(dec28).split("-W")[1]);
  if (week > lastWeek) return null;
  return monday;
}

function isoWeekKey(day) {
  const d = new Date(dayStartMs(day));
  const target = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  const dayNum = (target.getUTCDay() + 6) % 7; // Mon = 0
  target.setUTCDate(target.getUTCDate() - dayNum + 3); // Thursday of this week
  const year = target.getUTCFullYear();
  const firstThursday = new Date(Date.UTC(year, 0, 4));
  const firstDayNum = (firstThursday.getUTCDay() + 6) % 7;
  firstThursday.setUTCDate(firstThursday.getUTCDate() - firstDayNum + 3);
  const week = 1 + Math.round((target.getTime() - firstThursday.getTime()) / (7 * DAY_MS));
  return `${year}-W${String(week).padStart(2, "0")}`;
}

function previousMonthRange(day) {
  const first = `${day.slice(0, 7)}-01`;
  const prevLast = addDays(first, -1);
  return monthRange(prevLast);
}

function resolveRangePoint(value) {
  if (value == null || value === "") return null;
  if (typeof value === "number" && Number.isFinite(value)) return utcDay(value);
  const s = String(value).trim();
  if (!s) return null;
  if (DAY_RE.test(s)) return parseDayString(s);
  if (/^\d+(\.\d+)?$/.test(s)) {
    const n = Number(s);
    return Number.isFinite(n) ? utcDay(n) : null;
  }
  const ms = Date.parse(s);
  if (!Number.isFinite(ms)) return null;
  return utcDay(ms);
}

function periodResult(kind, label, fromDay, toDay) {
  const fromMs = dayStartMs(fromDay);
  const toMs = dayStartMs(toDay) + DAY_MS - 1;
  return {
    ok: true,
    period: {
      kind,
      label,
      fromDay,
      toDay,
      fromMs,
      toMs,
      timezone: "UTC",
      granularity: "day",
    },
  };
}

/**
 * Resolve the requested period to an inclusive UTC day range.
 *
 * Accepts:
 *   period: day|today|yesterday|week|this-week|last-week|month|this-month|
 *           last-month|7d|30d|24h|all|all-time|YYYY-MM-DD|YYYY-MM|YYYY-Www|
 *           YYYY-MM-DD..YYYY-MM-DD
 *   from/since/start + to/until/end: epoch ms or ISO date (YYYY-MM-DD or
 *           any Date-parseable timestamp)
 *
 * No period and no range → the current UTC day. Invalid input returns
 * `{ ok: false, error }` so the route can answer 400 with a clear reason.
 */
export function resolveUsagePeriod(input = {}, { now = Date.now() } = {}) {
  const anchor = Number.isFinite(Number(now)) ? Number(now) : Date.now();
  const today = utcDay(anchor);
  const rawPeriod = typeof input.period === "string" ? input.period.trim() : "";
  const rawFrom = input.from ?? input.since ?? input.start ?? input.periodStart ?? null;
  const rawTo = input.to ?? input.until ?? input.end ?? input.periodEnd ?? null;
  const hasRange = (rawFrom != null && rawFrom !== "") || (rawTo != null && rawTo !== "");

  if (rawPeriod && !hasRange) {
    const p = rawPeriod.toLowerCase();
    if (p === "day" || p === "today" || p === "24h") return periodResult("day", today, today, today);
    if (p === "yesterday") {
      const d = addDays(today, -1);
      return periodResult("day", d, d, d);
    }
    if (p === "week" || p === "this-week") {
      const r = isoWeekRange(today);
      return periodResult("week", isoWeekKey(today), r.fromDay, r.toDay);
    }
    if (p === "last-week") {
      const prev = addDays(today, -7);
      const r = isoWeekRange(prev);
      return periodResult("week", isoWeekKey(prev), r.fromDay, r.toDay);
    }
    if (p === "month" || p === "this-month") {
      const r = monthRange(today);
      return periodResult("month", today.slice(0, 7), r.fromDay, r.toDay);
    }
    if (p === "last-month") {
      const r = previousMonthRange(today);
      return periodResult("month", r.fromDay.slice(0, 7), r.fromDay, r.toDay);
    }
    if (p === "7d") return periodResult("rolling", "7d", addDays(today, -6), today);
    if (p === "30d") return periodResult("rolling", "30d", addDays(today, -29), today);
    if (p === "all" || p === "all-time" || p === "alltime") {
      return periodResult("all", "all-time", "0000-01-01", "9999-12-31");
    }
    if (DAY_RE.test(rawPeriod)) {
      const day = parseDayString(rawPeriod);
      if (!day) return { ok: false, error: `invalid period date '${rawPeriod}'` };
      return periodResult("date", day, day, day);
    }
    if (MONTH_RE.test(rawPeriod)) {
      const [, y, m] = MONTH_RE.exec(rawPeriod).map(Number);
      if (m < 1 || m > 12) return { ok: false, error: `invalid period month '${rawPeriod}'` };
      const r = monthRange(`${String(y).padStart(4, "0")}-${String(m).padStart(2, "0")}-01`);
      return periodResult("month", rawPeriod, r.fromDay, r.toDay);
    }
    const wm = WEEK_RE.exec(rawPeriod);
    if (wm) {
      const year = Number(wm[1]);
      const week = Number(wm[2]);
      const monday = isoWeekMonday(year, week);
      if (!monday) return { ok: false, error: `invalid period week '${rawPeriod}'` };
      return periodResult("week", `W${String(week).padStart(2, "0")}`, monday, addDays(monday, 6));
    }
    if (rawPeriod.includes("..") || rawPeriod.includes("~")) {
      const parts = rawPeriod.split(/\.\.|~/).map((s) => s.trim());
      if (parts.length === 2) {
        const a = parseDayString(parts[0]);
        const b = parseDayString(parts[1]);
        if (!a || !b) return { ok: false, error: `invalid period range '${rawPeriod}'` };
        if (a > b) return { ok: false, error: `period range starts after it ends ('${rawPeriod}')` };
        return periodResult("range", rawPeriod, a, b);
      }
    }
    return { ok: false, error: `unknown period '${rawPeriod}' (use day|week|month|7d|30d|YYYY-MM-DD|YYYY-MM|YYYY-Www|from/to)` };
  }

  if (hasRange) {
    let fromDay = rawFrom != null && rawFrom !== "" ? resolveRangePoint(rawFrom) : null;
    let toDay = rawTo != null && rawTo !== "" ? resolveRangePoint(rawTo) : null;
    if (rawFrom != null && rawFrom !== "" && !fromDay) return { ok: false, error: "from must be epoch ms or an ISO date" };
    if (rawTo != null && rawTo !== "" && !toDay) return { ok: false, error: "to must be epoch ms or an ISO date" };
    if (!fromDay && toDay) fromDay = toDay;
    if (fromDay && !toDay) toDay = today >= fromDay ? today : fromDay;
    if (fromDay > toDay) return { ok: false, error: `from (${fromDay}) must not be after to (${toDay})` };
    const kind = fromDay === toDay ? "date" : "range";
    return periodResult(kind, fromDay === toDay ? fromDay : `${fromDay}..${toDay}`, fromDay, toDay);
  }

  return periodResult("day", today, today, today);
}

function toNumber(v) {
  const n = Number(v ?? 0);
  return Number.isFinite(n) ? n : 0;
}

const SUM_FIELDS = Object.freeze([
  "turns",
  "okTurns",
  "failedTurns",
  "skippedTurns",
  "inputTokens",
  "outputTokens",
  "cachedInputTokens",
  "cacheWriteTokens",
  "reasoningTokens",
  "billedInputTokens",
  "totalTokens",
  "pricedTurns",
  "costUsd",
]);

function zeroTotals() {
  return Object.fromEntries(SUM_FIELDS.map((k) => [k, 0]));
}

function cmp(a, b) {
  const av = a == null ? "" : String(a);
  const bv = b == null ? "" : String(b);
  return av < bv ? -1 : av > bv ? 1 : 0;
}

/**
 * Fold raw `member_turn_daily` rows into settlement line items. Pure.
 * Handles both snake_case DB rows and camelCase rows (tests / callers).
 */
export function usageDetailRows(rows = []) {
  const out = rows.map((r) => {
    const turns = toNumber(r.turns);
    const inputTokens = toNumber(r.usage_input ?? r.inputTokens);
    const outputTokens = toNumber(r.usage_output ?? r.outputTokens);
    const cachedInputTokens = toNumber(r.usage_cached_input ?? r.cachedInputTokens);
    const cacheWriteTokens = toNumber(r.usage_cache_write ?? r.cacheWriteTokens);
    const reasoningTokens = toNumber(r.usage_reasoning ?? r.reasoningTokens);
    const billedInputTokens = inputTokens + cachedInputTokens + cacheWriteTokens;
    const costUsd =
      toNumber(r.cost_input_usd) +
      toNumber(r.cost_output_usd) +
      toNumber(r.cost_cache_write_usd) +
      toNumber(r.cost_cache_read_usd);
    const pricingAt = r.pricing_at ?? r.pricingAt ?? null;
    return {
      day: String(r.day),
      memberId: r.member_id ?? r.memberId ?? null,
      carrier: r.carrier ?? null,
      provider: r.provider ?? null,
      model: r.model ?? null,
      turns,
      okTurns: toNumber(r.ok_count ?? r.okTurns),
      failedTurns: toNumber(r.failed_count ?? r.failedTurns),
      skippedTurns: toNumber(r.skipped_count ?? r.skippedTurns),
      inputTokens,
      outputTokens,
      cachedInputTokens,
      cacheWriteTokens,
      reasoningTokens,
      billedInputTokens,
      // Billed token volume: uncached input + cached input + cache write + output.
      totalTokens: billedInputTokens + outputTokens,
      pricedTurns: pricingAt != null ? turns : 0,
      costUsd,
    };
  });
  out.sort(
    (a, b) =>
      cmp(a.day, b.day) ||
      cmp(a.memberId, b.memberId) ||
      cmp(a.carrier, b.carrier) ||
      cmp(a.provider, b.provider) ||
      cmp(a.model, b.model),
  );
  return out;
}

/** Total is the literal sum of the exact detail array returned alongside it. */
export function sumUsageDetails(details = []) {
  const total = zeroTotals();
  for (const d of details) {
    for (const f of SUM_FIELDS) total[f] += d[f] ?? 0;
  }
  return total;
}

/**
 * Build the settleable usage response for one role (or the whole team when
 * `role` is null). `details` and `total` always satisfy total === Σ details.
 */
export function buildUsageSummary({
  fleetId,
  role = null,
  period,
  rows = [],
  detailUrl = null,
  schema = DEFAULT_SCHEMA,
  now = Date.now(),
} = {}) {
  const details = usageDetailRows(rows);
  const total = sumUsageDetails(details);
  const empty = details.length === 0;
  return {
    ok: true,
    schema,
    fleetId: fleetId ?? null,
    role: role ?? null,
    period: period ?? null,
    generatedAt: now,
    empty,
    status: empty ? "no_records" : "ok",
    note: empty ? "无记录" : null,
    recordCount: details.length,
    total,
    details,
    detailUrl: detailUrl ?? null,
    detailEntry: detailUrl ? { method: "GET", url: detailUrl } : null,
    basis: {
      source: "member_turn_daily",
      timezone: "UTC",
      granularity: "day",
      totalEqualsDetailSum: true,
    },
  };
}

export { DEFAULT_SCHEMA, SUM_FIELDS };