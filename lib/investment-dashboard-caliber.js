// ── 投研看板读数与 fd-daas-mcp 系列取数同口径（product-blueprints/investment-research.yaml
// us-inv-dashboard-caliber）──
//
// 看板由 fd-daas-mcp `alerts_list_series` 返回的系列构建：每个格子/读数带
// `source`（如 astock）、`latest_date` 与 `refresh_time`（= 系列 latest_date，
// KPIRow 显示的刷新时间），可选叠加 `alerts_get_series_latest` 的最新行读数
// （value + value_date）。本模块产出可被 facet-components 直接消费的视图数据：
//   · `readings`  —— 格子读数（含 source 标识与 latest_date / refresh_time）
//   · `kpi`       —— KPIRow props（metrics[].hint = `刷新时间 <latest_date>`）
//   · `grid`      —— DashboardGrid props（widgets[] 每格绑定一条 reading）
//   · `filters`   —— FilterBar props（indicator / source 两个筛选维度）
// 以及对照最新 `alerts_list_series` 的逐点校准 `calibrate`：
//   · 逐点核对每条读数的 latest_date / refresh_time / source / indicator（及
//     value_date、row_count）与系列返回一致；
//   · 任何一点不一致都列进 `mismatches`（带原因），`all_match=false`——绝不把
//     不一致读成通过。
//
// 纪律：不采集上游数据、不编造读数。refresh 必须由调用方传入真实的
// alerts_list_series 系列清单；latest 行若给了，最新行日期与系列 latest_date
// 不一致时如实标 `value_date_matches_latest=false` 并在校准里判为不一致。
// 未 refresh 就读看板/做校准一律报 DASHBOARD_NOT_BUILT。

export const SCHEMA = "investment-dashboard-caliber/1";
export const SERIES_TOOL = "fd-daas-mcp · alerts_list_series";
export const LATEST_TOOL = "fd-daas-mcp · alerts_get_series_latest";
export const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export class DashboardCaliberValidationError extends Error {
  constructor(code, message, extra = {}) {
    super(message);
    this.name = "DashboardCaliberValidationError";
    this.code = code;
    Object.assign(this, extra);
  }

  toJSON() {
    return {
      code: this.code,
      message: this.message,
      ...(this.field ? { field: this.field } : {}),
    };
  }
}

const isBlank = (value) => value === undefined || value === null || String(value).trim() === "";
const cmpStr = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

function nowMsOf(now) {
  let value;
  if (typeof now === "function") value = now();
  else if (now !== undefined) value = now;
  else value = Date.now();
  if (value instanceof Date) value = value.getTime();
  if (typeof value === "string") value = Date.parse(value);
  return Number.isFinite(value) ? value : Date.now();
}

function isoOf(now) {
  return new Date(nowMsOf(now)).toISOString();
}

function cleanNumber(raw) {
  if (raw === undefined || raw === null || raw === "") return null;
  const n = typeof raw === "number" ? raw : Number(String(raw).trim());
  return Number.isFinite(n) ? n : null;
}

function requireNonEmptyString(raw, field, code = "INVALID_SERIES") {
  if (typeof raw !== "string" || !raw.trim()) {
    throw new DashboardCaliberValidationError(code, `${field} 必须是非空字符串：${JSON.stringify(raw)}`, { field });
  }
  return raw.trim();
}

export function normalizeDate(raw, field = "latest_date", code = "INVALID_SERIES") {
  if (typeof raw !== "string" || !DATE_RE.test(raw.trim())) {
    throw new DashboardCaliberValidationError(code, `${field} 必须是 YYYY-MM-DD：${JSON.stringify(raw)}`, { field });
  }
  const value = raw.trim();
  if (!Number.isFinite(Date.parse(`${value}T00:00:00Z`))) {
    throw new DashboardCaliberValidationError(code, `${field} 不是有效日期：${JSON.stringify(raw)}`, { field });
  }
  return value;
}

function normalizeIsoTimestamp(raw, field = "refreshed_at", code = "INVALID_REFRESHED_AT") {
  if (typeof raw !== "string" || !Number.isFinite(Date.parse(raw))) {
    throw new DashboardCaliberValidationError(code, `${field} 必须是 ISO 时间：${JSON.stringify(raw)}`, { field });
  }
  return new Date(Date.parse(raw)).toISOString();
}

export function seriesKeyOf(source, indicator) {
  return `${source}:${indicator}`;
}

/** 归一化 alerts_list_series 系列清单（每条含 indicator / source / latest_date）。 */
export function normalizeSeries(raw) {
  if (!Array.isArray(raw) || raw.length === 0) {
    throw new DashboardCaliberValidationError("INVALID_SERIES", "series 必须是非空数组（alerts_list_series 返回的系列清单）", { field: "series" });
  }
  const byKey = new Map();
  raw.forEach((entry, i) => {
    const at = `series[${i}]`;
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
      throw new DashboardCaliberValidationError("INVALID_SERIES", `${at} 不是对象`, { field: at });
    }
    const indicator = requireNonEmptyString(entry.indicator, `${at}.indicator`);
    const source = requireNonEmptyString(entry.source, `${at}.source`);
    const latest_date = normalizeDate(entry.latest_date, `${at}.latest_date`);
    const table = entry.table === undefined || entry.table === null ? "observations" : requireNonEmptyString(entry.table, `${at}.table`);
    const functionName =
      entry.function_name === undefined || entry.function_name === null || entry.function_name === ""
        ? null
        : String(entry.function_name);
    let rowCount = null;
    if (entry.row_count !== undefined && entry.row_count !== null) {
      if (!Number.isInteger(entry.row_count) || entry.row_count < 0) {
        throw new DashboardCaliberValidationError("INVALID_SERIES", `${at}.row_count 必须是非负整数：${JSON.stringify(entry.row_count)}`, { field: `${at}.row_count` });
      }
      rowCount = entry.row_count;
    }
    const key = seriesKeyOf(source, indicator);
    const prev = byKey.get(key);
    if (prev) {
      if (prev.latest_date !== latest_date || prev.row_count !== rowCount) {
        throw new DashboardCaliberValidationError("INVALID_SERIES", `系列 ${key} 重复且 latest_date/row_count 冲突`, { field: at });
      }
      return;
    }
    byKey.set(key, {
      series_key: key,
      indicator,
      source,
      latest_date,
      table,
      function_name: functionName,
      row_count: rowCount,
    });
  });
  return [...byKey.values()].sort((a, b) => cmpStr(a.series_key, b.series_key));
}

/** 归一化 alerts_get_series_latest 的最新行（每条 {date, value}），按 series_key 建 Map。 */
export function normalizeLatestEntries(raw) {
  const out = new Map();
  if (raw === undefined || raw === null) return out;
  if (!Array.isArray(raw)) {
    throw new DashboardCaliberValidationError("INVALID_READINGS", "latest 必须是数组（每条 {indicator, source, rows}）", { field: "latest" });
  }
  raw.forEach((entry, i) => {
    const at = `latest[${i}]`;
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
      throw new DashboardCaliberValidationError("INVALID_READINGS", `${at} 不是对象`, { field: at });
    }
    const indicator = requireNonEmptyString(entry.indicator, `${at}.indicator`, "INVALID_READINGS");
    const source = requireNonEmptyString(entry.source, `${at}.source`, "INVALID_READINGS");
    const key = seriesKeyOf(source, indicator);
    if (out.has(key)) {
      throw new DashboardCaliberValidationError("INVALID_READINGS", `latest 里系列 ${key} 重复`, { field: at });
    }
    const rowsRaw = Array.isArray(entry.rows) ? entry.rows : entry.rows === undefined || entry.rows === null ? [] : null;
    if (!rowsRaw) {
      throw new DashboardCaliberValidationError("INVALID_READINGS", `${at}.rows 必须是数组`, { field: `${at}.rows` });
    }
    const rows = rowsRaw.map((row, j) => {
      const rowAt = `${at}.rows[${j}]`;
      if (!row || typeof row !== "object" || Array.isArray(row)) {
        throw new DashboardCaliberValidationError("INVALID_READINGS", `${rowAt} 不是对象`, { field: rowAt });
      }
      const date = normalizeDate(row.date, `${rowAt}.date`, "INVALID_READINGS");
      const value = cleanNumber(row.value);
      if (value === null) {
        throw new DashboardCaliberValidationError("INVALID_READINGS", `${rowAt}.value 不是有限数值：${JSON.stringify(row.value)}`, { field: `${rowAt}.value` });
      }
      return { date, value, raw_value: String(row.value) };
    });
    rows.sort((a, b) => cmpStr(b.date, a.date));
    out.set(key, rows);
  });
  return out;
}

/** 单条看板读数的格子结构。 */
export function buildReading(series, { latestRows = null, refreshedAt } = {}) {
  const rows = Array.isArray(latestRows) ? latestRows : [];
  const newest = rows[0] ?? null;
  const hasReading = Boolean(newest);
  return {
    cell_id: `cell:${series.series_key}`,
    indicator: series.indicator,
    source: series.source,
    series_key: series.series_key,
    table: series.table,
    row_count: series.row_count,
    function_name: series.function_name,
    value: hasReading ? newest.value : null,
    value_display: hasReading ? newest.raw_value : null,
    value_date: hasReading ? newest.date : null,
    value_date_matches_latest: hasReading ? newest.date === series.latest_date : null,
    latest_date: series.latest_date,
    refresh_time: series.latest_date,
    refreshed_at: refreshedAt,
    source_label: hasReading ? `${SERIES_TOOL} + alerts_get_series_latest` : SERIES_TOOL,
    source_tool: SERIES_TOOL,
    latest_tool: hasReading ? LATEST_TOOL : null,
  };
}

function buildKpiMetrics(readings) {
  return readings.map((r) => ({
    key: r.series_key,
    label: r.indicator,
    value: r.value_display ?? "—",
    hint: `刷新时间 ${r.refresh_time}`,
    source: r.source,
  }));
}

function buildGridWidgets(readings) {
  return readings.map((r) => ({
    id: `widget:${r.series_key}`,
    title: `${r.indicator} · ${r.source}`,
    colSpan: 1,
    testId: `dashboard-cell-${r.series_key}`,
    data: {
      cell_id: r.cell_id,
      indicator: r.indicator,
      source: r.source,
      series_key: r.series_key,
      value: r.value,
      value_display: r.value_display,
      latest_date: r.latest_date,
      refresh_time: r.refresh_time,
      source_label: r.source_label,
    },
  }));
}

function buildFilterDefs(readings) {
  const sources = [...new Set(readings.map((r) => r.source))].sort(cmpStr);
  return [
    {
      key: "indicator",
      label: "指标",
      type: "text",
      placeholder: "按指标筛选（如 000001_close）",
      testId: "inv-dash-filter-indicator",
    },
    {
      key: "source",
      label: "来源",
      type: "select",
      options: sources.map((source) => ({ label: source, value: source })),
      testId: "inv-dash-filter-source",
    },
  ];
}

/** 按 FilterBar 的 values（indicator / source）过滤看板读数。 */
export function filterReadings(readings, query = {}) {
  if (!query || typeof query !== "object" || Array.isArray(query)) {
    throw new DashboardCaliberValidationError("INVALID_FILTER", "筛选参数必须是对象", { field: "query" });
  }
  let indicator = null;
  let source = null;
  if (!isBlank(query.indicator)) {
    if (typeof query.indicator !== "string") {
      throw new DashboardCaliberValidationError("INVALID_FILTER", "indicator 筛选必须是非空字符串", { field: "indicator" });
    }
    indicator = query.indicator.trim().toLowerCase();
  }
  if (!isBlank(query.source)) {
    if (typeof query.source !== "string") {
      throw new DashboardCaliberValidationError("INVALID_FILTER", "source 筛选必须是非空字符串", { field: "source" });
    }
    source = query.source.trim().toLowerCase();
  }
  return readings.filter((r) => {
    if (indicator && !r.indicator.toLowerCase().includes(indicator)) return false;
    if (source && r.source.toLowerCase() !== source) return false;
    return true;
  });
}

function viewOf(state, query, now) {
  const selected = filterReadings(state.readings, query);
  const filter = {
    indicator: isBlank(query?.indicator) ? null : String(query.indicator).trim(),
    source: isBlank(query?.source) ? null : String(query.source).trim(),
  };
  return {
    ok: true,
    schema: SCHEMA,
    generated_at: isoOf(now),
    refreshed_at: state.refreshed_at,
    refresh_date: state.refreshed_at.slice(0, 10),
    total: state.readings.length,
    count: selected.length,
    filter,
    filters: buildFilterDefs(state.readings),
    readings: selected,
    kpi: { metrics: buildKpiMetrics(selected) },
    grid: { widgets: buildGridWidgets(selected) },
    calibration: state.calibration,
  };
}

/** 逐点校准：看板读数的 latest_date / refresh_time / source / indicator（及可用时的
 *  value_date、row_count）必须与最新 alerts_list_series 系列返回一致。 */
export function compareDashboardToSeries(readings, freshSeries, { calibratedAt } = {}) {
  const byKey = new Map(freshSeries.map((s) => [s.series_key, s]));
  const points = readings.map((r) => {
    const fresh = byKey.get(r.series_key) ?? null;
    const reasons = [];
    if (!fresh) {
      reasons.push("系列不在最新 alerts_list_series 返回中");
    } else {
      if (r.indicator !== fresh.indicator) reasons.push(`indicator 不一致：看板 ${r.indicator} vs 系列 ${fresh.indicator}`);
      if (r.source !== fresh.source) reasons.push(`source 不一致：看板 ${r.source} vs 系列 ${fresh.source}`);
      if (r.latest_date !== fresh.latest_date) {
        reasons.push(`latest_date 不一致：看板 ${r.latest_date} vs 系列 ${fresh.latest_date}`);
      }
      if (r.refresh_time !== fresh.latest_date) {
        reasons.push(`刷新时间不一致：看板 ${r.refresh_time} vs 系列 latest_date ${fresh.latest_date}`);
      }
      if (r.value_date != null && r.value_date !== fresh.latest_date) {
        reasons.push(`最新行日期不一致：读数 ${r.value_date} vs 系列 latest_date ${fresh.latest_date}`);
      }
      if (r.value_date != null && r.value_date !== r.latest_date) {
        reasons.push(`读数内部不一致：value_date ${r.value_date} vs latest_date ${r.latest_date}`);
      }
      if (fresh.row_count != null && r.row_count != null && r.row_count !== fresh.row_count) {
        reasons.push(`row_count 不一致：看板 ${r.row_count} vs 系列 ${fresh.row_count}`);
      }
    }
    return {
      series_key: r.series_key,
      indicator: r.indicator,
      source: r.source,
      dashboard_latest_date: r.latest_date,
      dashboard_refresh_time: r.refresh_time,
      series_latest_date: fresh ? fresh.latest_date : null,
      match: reasons.length === 0,
      ...(reasons.length ? { reasons } : {}),
    };
  });
  const mismatches = points
    .filter((p) => !p.match)
    .map((p) => ({
      series_key: p.series_key,
      indicator: p.indicator,
      source: p.source,
      dashboard_latest_date: p.dashboard_latest_date,
      dashboard_refresh_time: p.dashboard_refresh_time,
      series_latest_date: p.series_latest_date,
      reasons: p.reasons,
    }));
  const matched = points.length - mismatches.length;
  // 最新系列清单里若出现看板没有的系列，同源校准同样不能判通过：
  // 看板已落后于取数口径，如实列入 untracked_series 并令 all_match=false。
  const readingKeys = new Set(readings.map((r) => r.series_key));
  const untracked = freshSeries
    .filter((s) => !readingKeys.has(s.series_key))
    .map((s) => ({
      series_key: s.series_key,
      indicator: s.indicator,
      source: s.source,
      series_latest_date: s.latest_date,
    }));
  return {
    ok: true,
    schema: SCHEMA,
    calibrated_at: calibratedAt ?? isoOf(Date.now),
    checked: points.length,
    matched,
    mismatched: mismatches.length,
    fresh_series_count: freshSeries.length,
    untracked_count: untracked.length,
    untracked_series: untracked,
    all_match: mismatches.length === 0 && points.length > 0 && untracked.length === 0,
    mismatches,
    points,
  };
}

export function createDashboardCaliberService({ now = Date.now } = {}) {
  let state = null;

  return {
    /** 由真实 alerts_list_series 系列清单（可叠加 alerts_get_series_latest 最新行）刷新看板。 */
    refresh(input = {}) {
      const seriesList = normalizeSeries(input.series);
      const latestMap = normalizeLatestEntries(input.latest);
      const known = new Set(seriesList.map((s) => s.series_key));
      for (const key of latestMap.keys()) {
        if (!known.has(key)) {
          throw new DashboardCaliberValidationError("INVALID_READINGS", `latest 里的系列 ${key} 不在 series 清单中`, { field: "latest" });
        }
      }
      const refreshedAt =
        input.refreshed_at === undefined || input.refreshed_at === null
          ? isoOf(now)
          : normalizeIsoTimestamp(input.refreshed_at);
      const readings = seriesList.map((series) =>
        buildReading(series, { latestRows: latestMap.get(series.series_key) ?? null, refreshedAt }),
      );
      state = { refreshed_at: refreshedAt, readings, calibration: null };
      return viewOf(state, {}, now);
    },

    /** 读看板（支持 FilterBar 的 indicator / source 筛选）：每条读数带 source 标识与 latest_date。 */
    dashboard(query = {}) {
      if (!state) {
        throw new DashboardCaliberValidationError(
          "DASHBOARD_NOT_BUILT",
          "看板尚未刷新：先 POST /api/investment-research/dashboard/refresh 传入 alerts_list_series 系列清单",
          { field: "dashboard" },
        );
      }
      return viewOf(state, query, now);
    },

    /** 对照最新 alerts_list_series 系列做逐点校准（latest_date / refresh_time / source 一致）。 */
    calibrate(input = {}) {
      if (!state) {
        throw new DashboardCaliberValidationError(
          "DASHBOARD_NOT_BUILT",
          "看板尚未刷新：先 POST /api/investment-research/dashboard/refresh 再做校准",
          { field: "dashboard" },
        );
      }
      const freshSeries = normalizeSeries(input.series);
      const result = compareDashboardToSeries(state.readings, freshSeries, { calibratedAt: isoOf(now) });
      result.refreshed_at = state.refreshed_at;
      state.calibration = result;
      return result;
    },

    /** 读回最近一次校准结果。 */
    calibration() {
      if (!state) {
        throw new DashboardCaliberValidationError(
          "DASHBOARD_NOT_BUILT",
          "看板尚未刷新：没有可读的校准结果",
          { field: "dashboard" },
        );
      }
      if (!state.calibration) {
        return { ok: true, schema: SCHEMA, calibrated: false, refreshed_at: state.refreshed_at };
      }
      return { ok: true, schema: SCHEMA, calibrated: true, refreshed_at: state.refreshed_at, calibration: state.calibration };
    },

    reset() {
      state = null;
    },
  };
}

export const defaultDashboardCaliberService = createDashboardCaliberService();