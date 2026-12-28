// ── 投研数据系列登记册（product-blueprints/investment-research.yaml us-inv-series-registry）──
//
// 研究员像查目录一样浏览所有可用数据系列：每个系列列出名称、口径说明、更新频率与来源，
// 并可按关键词过滤（acc-inv-reg-1）。
//   · 登记：POST /api/investment-research/series-registry/register（单条或 series 数组），
//     按 source:indicator 幂等 upsert；口径说明、更新频率、来源、最后更新时间必填。
//   · 浏览：GET /api/investment-research/series-registry?q=&source=&frequency=&status=
//     每个系列返回 name / caliber_description / frequency(+label) / source / last_updated /
//     status / status_label / on_shelf；q 关键词按空白分词，逐词在名称、口径说明、
//     频率与来源里做大小写不敏感的包含匹配（多词 AND）。
//
// 过期判定（acc-inv-reg-2）：来源已标记停更（source_status=stopped）或最后更新时间距
// 评估时刻超过 stale_after_days（默认 30 天）即判为过期——该系列标注「来源停更」与
// 最后更新时间（status=source_stopped、status_label=来源停更、stale=true、on_shelf=false），
// 绝不以正常在架（active/on_shelf=true）呈现；status=active 过滤不会包含它。
//
// 纪律：本模块只做登记与浏览（纯内存），不采集上游数据，也不替调用方编造口径、频率或来源。

export const SCHEMA = "investment-series-registry/1";
export const DAY_MS = 24 * 60 * 60 * 1000;
export const DEFAULT_STALE_AFTER_DAYS = 30;
export const STALE_LABEL = "来源停更";
export const ACTIVE_LABEL = "在架";

const DATE_ONLY_RE = /^\d{4}-\d{2}-\d{2}$/;

export class SeriesRegistryValidationError extends Error {
  constructor(code, message, extra = {}) {
    super(message);
    this.name = "SeriesRegistryValidationError";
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

function requireNonEmptyString(raw, field, code = "INVALID_SERIES") {
  if (typeof raw !== "string" || !raw.trim()) {
    throw new SeriesRegistryValidationError(code, `${field} 必须是非空字符串：${JSON.stringify(raw)}`, { field });
  }
  return raw.trim();
}

// 更新频率：别名归一化到标准 id + 中文标签；未收录的自由文本（如「每交易日 15:30」）
// 仍接受，原样作为 frequency 与 frequency_label 展示，不替调用方改口径。
export const FREQUENCIES = Object.freeze({
  intraday: Object.freeze({ id: "intraday", label: "实时" }),
  daily: Object.freeze({ id: "daily", label: "每日" }),
  weekly: Object.freeze({ id: "weekly", label: "每周" }),
  monthly: Object.freeze({ id: "monthly", label: "每月" }),
  quarterly: Object.freeze({ id: "quarterly", label: "每季度" }),
  yearly: Object.freeze({ id: "yearly", label: "每年" }),
});

const FREQUENCY_ALIASES = new Map();
for (const [id, meta] of Object.entries(FREQUENCIES)) {
  FREQUENCY_ALIASES.set(id, id);
  FREQUENCY_ALIASES.set(meta.label, id);
}
for (const [alias, id] of [
  ["realtime", "intraday"],
  ["real-time", "intraday"],
  ["实时", "intraday"],
  ["盘中", "intraday"],
  ["day", "daily"],
  ["日", "daily"],
  ["日更", "daily"],
  ["日频", "daily"],
  ["每个交易日", "daily"],
  ["交易日", "daily"],
  ["week", "weekly"],
  ["周", "weekly"],
  ["周更", "weekly"],
  ["周频", "weekly"],
  ["month", "monthly"],
  ["月", "monthly"],
  ["月更", "monthly"],
  ["月频", "monthly"],
  ["quarter", "quarterly"],
  ["季", "quarterly"],
  ["季更", "quarterly"],
  ["季频", "quarterly"],
  ["季度", "quarterly"],
  ["year", "yearly"],
  ["annual", "yearly"],
  ["annually", "yearly"],
  ["年", "yearly"],
  ["年更", "yearly"],
  ["年频", "yearly"],
]) {
  FREQUENCY_ALIASES.set(alias, id);
}

export function normalizeFrequency(raw, field = "frequency", code = "INVALID_FREQUENCY") {
  if (typeof raw !== "string" || !raw.trim()) {
    throw new SeriesRegistryValidationError(code, `${field}（更新频率）必须是非空字符串：${JSON.stringify(raw)}`, { field });
  }
  const trimmed = raw.trim();
  const id = FREQUENCY_ALIASES.get(trimmed) ?? FREQUENCY_ALIASES.get(trimmed.toLowerCase());
  if (id && Object.hasOwn(FREQUENCIES, id)) {
    return { frequency: id, frequency_label: FREQUENCIES[id].label, frequency_known: true };
  }
  return { frequency: trimmed, frequency_label: trimmed, frequency_known: false };
}

export function normalizeSourceStatus(raw, field = "source_status", code = "INVALID_SOURCE_STATUS") {
  if (raw === undefined || raw === null || raw === "") return "active";
  if (typeof raw !== "string") {
    throw new SeriesRegistryValidationError(code, `${field} 必须是 active 或 stopped：${JSON.stringify(raw)}`, { field });
  }
  const value = raw.trim().toLowerCase();
  if (["active", "normal", "ok", "on", "正常", "在架"].includes(value)) return "active";
  if (["stopped", "stop", "paused", "offline", "stale", "停更", "来源停更", "已停更"].includes(value)) return "stopped";
  throw new SeriesRegistryValidationError(code, `${field} 只能是 active 或 stopped：${JSON.stringify(raw)}`, { field });
}

export function parseTimestamp(raw, field = "last_updated", code = "INVALID_LAST_UPDATED") {
  if (typeof raw !== "string" || !raw.trim()) {
    throw new SeriesRegistryValidationError(code, `${field}（最后更新时间）必须是非空字符串：${JSON.stringify(raw)}`, { field });
  }
  const trimmed = raw.trim();
  if (DATE_ONLY_RE.test(trimmed)) {
    const ms = Date.parse(`${trimmed}T00:00:00Z`);
    if (!Number.isFinite(ms)) {
      throw new SeriesRegistryValidationError(code, `${field} 不是有效日期：${JSON.stringify(raw)}`, { field });
    }
    const back = new Date(ms).toISOString().slice(0, 10);
    if (back !== trimmed) {
      throw new SeriesRegistryValidationError(code, `${field} 不是有效日期：${JSON.stringify(raw)}`, { field });
    }
    return { value: trimmed, ms };
  }
  const ms = Date.parse(trimmed);
  if (!Number.isFinite(ms)) {
    throw new SeriesRegistryValidationError(
      code,
      `${field} 必须是 YYYY-MM-DD 或 ISO 时间：${JSON.stringify(raw)}`,
      { field },
    );
  }
  return { value: trimmed, ms };
}

function optionalString(raw, field) {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== "string") {
    throw new SeriesRegistryValidationError("INVALID_SERIES", `${field} 必须是字符串：${JSON.stringify(raw)}`, { field });
  }
  const trimmed = raw.trim();
  return trimmed ? trimmed : null;
}

export function seriesKeyOf(source, indicator) {
  return `${source}:${indicator}`;
}

/** 归一化一条系列登记：名称、口径说明、更新频率、来源、最后更新时间必填。 */
export function normalizeSeriesEntry(raw, { index = null, defaultStaleAfterDays = DEFAULT_STALE_AFTER_DAYS } = {}) {
  const at = index === null ? "series" : `series[${index}]`;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new SeriesRegistryValidationError("INVALID_SERIES", `${at} 不是对象`, { field: at });
  }
  const indicatorRaw = raw.indicator ?? raw.id;
  const indicator = requireNonEmptyString(indicatorRaw, `${at}.indicator`);
  const source = requireNonEmptyString(raw.source, `${at}.source`);
  // 名称缺省时退回系列标识（indicator），保证每条登记都有可读名称。
  let name;
  if (isBlank(raw.name)) name = indicator;
  else name = requireNonEmptyString(raw.name, `${at}.name`);

  const caliberRaw = raw.caliber_description ?? raw.caliber ?? raw.definition;
  const caliber_description = requireNonEmptyString(caliberRaw, `${at}.caliber_description`, "INVALID_CALIBER");

  const freq = normalizeFrequency(raw.frequency, `${at}.frequency`);

  const updatedRaw = raw.last_updated ?? raw.latest_date ?? raw.updated_at;
  const updated = parseTimestamp(updatedRaw, `${at}.last_updated`);

  const source_status = normalizeSourceStatus(raw.source_status, `${at}.source_status`);

  let staleAfter = defaultStaleAfterDays;
  if (raw.stale_after_days !== undefined && raw.stale_after_days !== null) {
    if (!Number.isInteger(raw.stale_after_days) || raw.stale_after_days <= 0) {
      throw new SeriesRegistryValidationError(
        "INVALID_SERIES",
        `${at}.stale_after_days 必须是正整数：${JSON.stringify(raw.stale_after_days)}`,
        { field: `${at}.stale_after_days` },
      );
    }
    staleAfter = raw.stale_after_days;
  }

  const unit = optionalString(raw.unit, `${at}.unit`);
  const notes = optionalString(raw.notes, `${at}.notes`);

  return {
    series_key: seriesKeyOf(source, indicator),
    indicator,
    name,
    caliber_description,
    frequency: freq.frequency,
    frequency_label: freq.frequency_label,
    source,
    last_updated: updated.value,
    last_updated_ms: updated.ms,
    source_status,
    stale_after_days: staleAfter,
    unit,
    notes,
  };
}

/** 评估一条登记在评估时刻是否「来源停更」：来源停更标记优先，其次最后更新时间超限。 */
export function evaluateSeriesStatus(entry, { nowMs, defaultStaleAfterDays = DEFAULT_STALE_AFTER_DAYS } = {}) {
  const threshold = entry.stale_after_days ?? defaultStaleAfterDays;
  const ageDays = Math.floor((nowMs - entry.last_updated_ms) / DAY_MS);
  const stoppedBySource = entry.source_status === "stopped";
  const staleByAge = Number.isFinite(ageDays) && ageDays > threshold;
  const stale = stoppedBySource || staleByAge;
  const stale_reason = stoppedBySource ? "source_stopped" : staleByAge ? "stale_last_updated" : null;
  let stale_message = null;
  if (stoppedBySource) {
    stale_message = `${STALE_LABEL}：来源标记为已停更（最后更新 ${entry.last_updated}）`;
  } else if (staleByAge) {
    stale_message = `${STALE_LABEL}：最后更新时间 ${entry.last_updated} 距今 ${ageDays} 天，超过 ${threshold} 天上限`;
  }
  return {
    status: stale ? "source_stopped" : "active",
    status_label: stale ? STALE_LABEL : ACTIVE_LABEL,
    stale,
    on_shelf: !stale,
    stale_reason,
    stale_message,
    days_since_update: Number.isFinite(ageDays) ? ageDays : null,
  };
}

/** 浏览视图：每条登记带口径、频率、来源、最后更新时间与在架状态（过期即标「来源停更」）。 */
export function buildRegistryView(entry, { nowMs, defaultStaleAfterDays = DEFAULT_STALE_AFTER_DAYS } = {}) {
  const status = evaluateSeriesStatus(entry, { nowMs, defaultStaleAfterDays });
  return {
    series_key: entry.series_key,
    indicator: entry.indicator,
    name: entry.name,
    caliber: entry.caliber_description,
    caliber_description: entry.caliber_description,
    frequency: entry.frequency,
    frequency_label: entry.frequency_label,
    source: entry.source,
    last_updated: entry.last_updated,
    unit: entry.unit,
    notes: entry.notes,
    ...status,
  };
}

function keywordTokensOf(query) {
  const raw = query.q ?? query.keyword;
  if (raw === undefined || raw === null) return [];
  if (typeof raw !== "string") {
    throw new SeriesRegistryValidationError("INVALID_FILTER", "q 关键词必须是非空字符串", { field: "q" });
  }
  return raw
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean);
}

function filterStringOf(query, field) {
  const raw = query[field];
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== "string") {
    throw new SeriesRegistryValidationError("INVALID_FILTER", `${field} 筛选必须是非空字符串`, { field });
  }
  const trimmed = raw.trim();
  return trimmed ? trimmed : null;
}

function statusFilterOf(query) {
  const raw = query.status;
  if (raw === undefined || raw === null || raw === "") return "all";
  if (typeof raw !== "string") {
    throw new SeriesRegistryValidationError("INVALID_FILTER", "status 筛选必须是 active/stopped/all", { field: "status" });
  }
  const value = raw.trim().toLowerCase();
  if (["", "all", "全部"].includes(value)) return "all";
  if (["active", "on_shelf", "on-shelf", "在架", "正常"].includes(value)) return "active";
  if (["stopped", "stale", "source_stopped", "来源停更", "停更"].includes(value)) return "stopped";
  throw new SeriesRegistryValidationError("INVALID_FILTER", `不支持的 status 筛选：${JSON.stringify(raw)}`, { field: "status" });
}

function matchesTokens(view, tokens) {
  if (tokens.length === 0) return true;
  const haystack = [
    view.indicator,
    view.name,
    view.caliber_description,
    view.frequency,
    view.frequency_label,
    view.source,
  ]
    .filter(Boolean)
    .join("\n")
    .toLowerCase();
  return tokens.every((token) => haystack.includes(token));
}

/** 按关键词、来源、频率、在架状态过滤登记视图。 */
export function filterRegistrySeries(views, query = {}) {
  if (!query || typeof query !== "object" || Array.isArray(query)) {
    throw new SeriesRegistryValidationError("INVALID_FILTER", "筛选参数必须是对象", { field: "query" });
  }
  const tokens = keywordTokensOf(query);
  const sourceFilter = filterStringOf(query, "source");
  const frequencyRaw = filterStringOf(query, "frequency");
  let frequencyFilter = null;
  if (frequencyRaw) {
    const lower = frequencyRaw.toLowerCase();
    frequencyFilter = FREQUENCY_ALIASES.get(frequencyRaw) ?? FREQUENCY_ALIASES.get(lower) ?? lower;
  }
  const statusFilter = statusFilterOf(query);
  return views.filter((view) => {
    if (!matchesTokens(view, tokens)) return false;
    if (sourceFilter && view.source.toLowerCase() !== sourceFilter.toLowerCase()) return false;
    if (frequencyFilter) {
      const same =
        view.frequency.toLowerCase() === frequencyFilter ||
        view.frequency_label.toLowerCase() === frequencyFilter.toLowerCase();
      if (!same) return false;
    }
    if (statusFilter === "active" && !view.on_shelf) return false;
    if (statusFilter === "stopped" && view.on_shelf) return false;
    return true;
  });
}

export function createSeriesRegistryService({
  now = Date.now,
  defaultStaleAfterDays = DEFAULT_STALE_AFTER_DAYS,
} = {}) {
  const entries = new Map();

  const viewAt = (entry, ms) => buildRegistryView(entry, { nowMs: ms, defaultStaleAfterDays });

  function evaluateAsOf(query) {
    if (query.as_of === undefined || query.as_of === null || query.as_of === "") return nowMsOf(now);
    const parsed = parseTimestamp(query.as_of, "as_of", "INVALID_FILTER");
    return parsed.ms;
  }

  return {
    /** 登记（或更新）系列：支持单条对象或 { series: [...] } 批量；按 source:indicator 幂等 upsert。 */
    register(input = {}) {
      let list;
      if (Array.isArray(input.series)) list = input.series;
      else if (Array.isArray(input.entries)) list = input.entries;
      else if (input && typeof input === "object" && !Array.isArray(input) && (input.indicator !== undefined || input.id !== undefined)) {
        list = [input];
      } else {
        throw new SeriesRegistryValidationError(
          "INVALID_SERIES",
          "register 需要单条系列对象或 { series: [...] } 非空数组",
          { field: "series" },
        );
      }
      if (list.length === 0) {
        throw new SeriesRegistryValidationError("INVALID_SERIES", "series 不能是空数组", { field: "series" });
      }
      // 先整体校验再落库：任一条不合法则整批不写入，避免半批登记。
      const normalized = list.map((raw, index) =>
        normalizeSeriesEntry(raw, { index, defaultStaleAfterDays }),
      );
      let registered = 0;
      let updated = 0;
      for (const entry of normalized) {
        if (entries.has(entry.series_key)) updated += 1;
        else registered += 1;
        entries.set(entry.series_key, entry);
      }
      const ms = nowMsOf(now);
      const stored = [...entries.values()].sort((a, b) => cmpStr(a.series_key, b.series_key));
      return {
        ok: true,
        schema: SCHEMA,
        registered_at: isoOf(now),
        received: normalized.length,
        registered,
        updated,
        total: stored.length,
        series: stored.map((entry) => viewAt(entry, ms)),
      };
    },

    /** 浏览登记册：返回每条系列的名称、口径说明、更新频率、来源与在架状态，可按关键词过滤。 */
    browse(query = {}) {
      if (!query || typeof query !== "object" || Array.isArray(query)) {
        throw new SeriesRegistryValidationError("INVALID_FILTER", "筛选参数必须是对象", { field: "query" });
      }
      const ms = evaluateAsOf(query);
      const views = [...entries.values()]
        .map((entry) => viewAt(entry, ms))
        .sort((a, b) => {
          if (a.on_shelf !== b.on_shelf) return a.on_shelf ? -1 : 1;
          return cmpStr(a.series_key, b.series_key);
        });
      const selected = filterRegistrySeries(views, query);
      const tokens = keywordTokensOf(query);
      const activeCount = selected.filter((v) => v.on_shelf).length;
      const staleCount = selected.length - activeCount;
      return {
        ok: true,
        schema: SCHEMA,
        as_of: isoOf(ms),
        total: views.length,
        count: selected.length,
        active_count: activeCount,
        stale_count: staleCount,
        filter: {
          q: tokens.length ? String(query.q ?? query.keyword).trim() : null,
          source: filterStringOf(query, "source"),
          frequency: filterStringOf(query, "frequency"),
          status: statusFilterOf(query),
        },
        series: selected,
      };
    },

    reset() {
      entries.clear();
    },
  };
}

export const defaultSeriesRegistryService = createSeriesRegistryService();