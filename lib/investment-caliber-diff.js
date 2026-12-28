// ── 投研同一指标两口径并排对比（product-blueprints/investment-research.yaml us-inv-caliber-diff）──
//
// 投研分析师指定一个指标，把「对账」与「快报」两个口径的读数并排比较：
//   · acc-inv-cd-1：两个口径都有读数时，返回两口径数值与差值（delta），每条读数各自带
//     出处（source）与时点（as_of）。
//   · acc-inv-cd-2：某口径缺数据时，明示「该口径缺报」（missing=true、value=null），
//     差值不计算（delta=null、comparable=false），绝不以零值参与对比。
//
// 纪律：缺报与真实的 0 严格区分——只有显式写入的有限数值（含 0）才算读数；
// 没有读数就是缺报，比较结果不把缺报折算成 0。本模块只做读数登记与对比（纯内存），
// 不采集上游数据，也不替调用方编造出处或时点（落库时 source/as_of 必填且校验）。

export const SCHEMA = "investment-caliber-diff/1";
export const MISSING_LABEL = "该口径缺报";
export const DEFAULT_CALIBERS = Object.freeze(["reconcile", "flash"]);

export const CALIBERS = Object.freeze({
  reconcile: Object.freeze({
    id: "reconcile",
    label: "对账",
    aliases: Object.freeze(["reconcile", "reconciliation", "reconciled", "account", "对账"]),
  }),
  flash: Object.freeze({
    id: "flash",
    label: "快报",
    aliases: Object.freeze(["flash", "flash-report", "flash_report", "preliminary", "快报"]),
  }),
});

const CALIBER_ALIASES = new Map();
for (const [id, meta] of Object.entries(CALIBERS)) {
  CALIBER_ALIASES.set(id, id);
  for (const alias of meta.aliases) CALIBER_ALIASES.set(alias.toLowerCase(), id);
}

export class CaliberDiffValidationError extends Error {
  constructor(code, message, extra = {}) {
    super(message);
    this.name = "CaliberDiffValidationError";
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

function cleanNumber(n) {
  if (!Number.isFinite(n)) return null;
  const rounded = Number.parseFloat(n.toPrecision(15));
  return Object.is(rounded, -0) ? 0 : rounded;
}

export function normalizeIndicator(raw, field = "indicator") {
  if (typeof raw !== "string" || !raw.trim()) {
    throw new CaliberDiffValidationError(
      "INVALID_INDICATOR",
      `indicator 必须是非空字符串：${JSON.stringify(raw)}`,
      { field },
    );
  }
  return raw.trim();
}

export function normalizeCaliber(raw, field = "caliber") {
  if (typeof raw !== "string" || !raw.trim()) {
    throw new CaliberDiffValidationError("INVALID_CALIBER", `${field} 缺失`, { field });
  }
  const id = CALIBER_ALIASES.get(raw.trim().toLowerCase());
  if (!id || !Object.hasOwn(CALIBERS, id)) {
    throw new CaliberDiffValidationError(
      "INVALID_CALIBER",
      `不支持的指标口径：${JSON.stringify(raw)}（允许 reconcile/对账、flash/快报）`,
      { field },
    );
  }
  return id;
}

/** 归一化两个待对比口径：缺省 [对账, 快报]；支持 calibers 数组/逗号串或 left/right。 */
export function resolveCaliberPair(input = {}) {
  const raw = input.calibers;
  let list;
  if (raw === undefined || raw === null) {
    if (input.left !== undefined || input.right !== undefined) {
      list = [input.left, input.right];
    } else {
      return [...DEFAULT_CALIBERS];
    }
  } else if (typeof raw === "string") {
    list = raw.split(/[,，\s]+/).filter(Boolean);
  } else if (Array.isArray(raw)) {
    list = raw;
  } else if (typeof raw === "object") {
    if (raw.left !== undefined || raw.right !== undefined) list = [raw.left, raw.right];
    else throw new CaliberDiffValidationError("INVALID_CALIBER", "calibers 必须是两个口径", { field: "calibers" });
  } else {
    throw new CaliberDiffValidationError("INVALID_CALIBER", "calibers 必须是两个口径", { field: "calibers" });
  }
  if (list.length !== 2) {
    throw new CaliberDiffValidationError(
      "INVALID_CALIBER",
      `并排对比需要恰好两个口径，收到 ${list.length} 个`,
      { field: "calibers" },
    );
  }
  const pair = list.map((item, index) => normalizeCaliber(item, `calibers[${index}]`));
  if (pair[0] === pair[1]) {
    throw new CaliberDiffValidationError("INVALID_CALIBER", `两个口径不能相同：${pair[0]}`, {
      field: "calibers",
    });
  }
  return pair;
}

function normalizeValue(raw) {
  let value;
  if (typeof raw === "number") value = raw;
  else if (typeof raw === "string" && raw.trim() !== "") value = Number(raw.trim());
  else {
    throw new CaliberDiffValidationError(
      "INVALID_VALUE",
      `读数必须是有限数值（缺数据请不登记该口径，不要用 null/0 代替）：${JSON.stringify(raw)}`,
      { field: "value" },
    );
  }
  if (!Number.isFinite(value)) {
    throw new CaliberDiffValidationError(
      "INVALID_VALUE",
      `读数必须是有限数值：${JSON.stringify(raw)}`,
      { field: "value" },
    );
  }
  return Object.is(value, -0) ? 0 : value;
}

function normalizeSource(raw) {
  if (typeof raw !== "string" || !raw.trim()) {
    throw new CaliberDiffValidationError(
      "INVALID_SOURCE",
      `source（出处）必须是非空字符串：${JSON.stringify(raw)}`,
      { field: "source" },
    );
  }
  return raw.trim();
}

function normalizeAsOf(raw) {
  if (raw instanceof Date) {
    const ms = raw.getTime();
    if (Number.isFinite(ms)) return raw.toISOString();
  } else if (typeof raw === "number") {
    if (Number.isFinite(raw)) return new Date(raw).toISOString();
  } else if (typeof raw === "string" && raw.trim()) {
    const text = raw.trim();
    if (Number.isFinite(Date.parse(text))) return text;
  }
  throw new CaliberDiffValidationError(
    "INVALID_AS_OF",
    `as_of（时点）缺失或不可解析：${JSON.stringify(raw)}`,
    { field: "as_of" },
  );
}

export function normalizeCaliberReading(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new CaliberDiffValidationError("INVALID_READING", "口径读数必须是对象", { field: "reading" });
  }
  const indicator = normalizeIndicator(raw.indicator);
  const caliber = normalizeCaliber(raw.caliber ?? raw.caliber_id, "caliber");
  const value = normalizeValue(raw.value);
  const source = normalizeSource(raw.source);
  const as_of = normalizeAsOf(raw.as_of ?? raw.asOf);
  return { indicator, caliber, caliber_label: CALIBERS[caliber].label, value, source, as_of };
}

function normalizeReadingBatch(input) {
  if (Array.isArray(input)) return input;
  if (input && typeof input === "object" && Array.isArray(input.readings)) {
    const outerIndicator = input.indicator;
    return input.readings.map((item) => {
      if (item && typeof item === "object" && !Array.isArray(item) && item.indicator === undefined && outerIndicator !== undefined) {
        return { ...item, indicator: outerIndicator };
      }
      return item;
    });
  }
  return [input];
}

function buildDiff(indicator, pair, lookup) {
  const entries = pair.map((caliber, index) => {
    const meta = CALIBERS[caliber];
    const reading = lookup(caliber);
    const side = index === 0 ? "left" : "right";
    if (!reading) {
      // 缺报：value/source/as_of 必须为 null，绝不能造一个 0 值顶上去。
      return {
        side,
        caliber,
        label: meta.label,
        status: "missing",
        present: false,
        missing: true,
        value: null,
        source: null,
        as_of: null,
        message: MISSING_LABEL,
      };
    }
    return {
      side,
      caliber,
      label: meta.label,
      status: "present",
      present: true,
      missing: false,
      value: reading.value,
      source: reading.source,
      as_of: reading.as_of,
    };
  });

  const [left, right] = entries;
  const missing = entries
    .filter((entry) => entry.missing)
    .map((entry) => ({ caliber: entry.caliber, label: entry.label, message: MISSING_LABEL }));
  const comparable = missing.length === 0;
  const delta_definition = `${left.label} − ${right.label}`;

  let delta = null;
  let delta_abs = null;
  let delta_pct = null;
  if (comparable) {
    delta = cleanNumber(left.value - right.value);
    delta_abs = cleanNumber(Math.abs(delta));
    delta_pct = right.value === 0 ? null : cleanNumber((delta / Math.abs(right.value)) * 100);
  }

  const describe = (entry) => {
    if (entry.missing) return `${entry.label}：${MISSING_LABEL}`;
    return `${entry.label} ${entry.value}（出处：${entry.source}；时点：${entry.as_of}）`;
  };
  const missing_message = comparable
    ? null
    : `${missing.map((item) => item.label).join("、")}口径：${MISSING_LABEL}，不以零值参与对比`;
  const summary = comparable
    ? `${describe(left)} vs ${describe(right)}；差值（${delta_definition}）= ${delta}`
    : `${describe(left)} vs ${describe(right)}；差值不计算（${missing_message}）`;

  return {
    ok: true,
    schema: SCHEMA,
    indicator,
    calibers: entries,
    comparable,
    delta,
    delta_abs,
    delta_pct,
    delta_definition,
    missing,
    missing_calibers: missing.map((item) => item.caliber),
    missing_message,
    summary,
  };
}

/** 纯函数：直接用传入的读数数组并排对比，不经过内存登记表。 */
export function compareCaliberReadings(input = {}) {
  const indicator = normalizeIndicator(input.indicator);
  const pair = resolveCaliberPair(input);
  const readings = Array.isArray(input.readings) ? input.readings : [];
  const byCaliber = new Map();
  for (const raw of readings) {
    const reading = normalizeCaliberReading(raw);
    if (reading.indicator === indicator) byCaliber.set(reading.caliber, reading);
  }
  return buildDiff(indicator, pair, (caliber) => byCaliber.get(caliber) ?? null);
}

/** 内存口径读数登记 + 并排对比服务；同一 indicator + caliber 后写入覆盖先写入。 */
export function createCaliberDiffService({ now = Date.now } = {}) {
  const store = new Map();

  return {
    record(input) {
      const rawList = normalizeReadingBatch(input);
      if (rawList.length === 0) {
        throw new CaliberDiffValidationError("INVALID_READING", "至少需要一条口径读数", {
          field: "readings",
        });
      }
      const recordedAt = new Date(nowMsOf(now)).toISOString();
      const recorded = rawList.map((raw) => {
        const reading = normalizeCaliberReading(raw);
        let byCaliber = store.get(reading.indicator);
        if (!byCaliber) {
          byCaliber = new Map();
          store.set(reading.indicator, byCaliber);
        }
        const stored = { ...reading, recorded_at: recordedAt };
        byCaliber.set(reading.caliber, stored);
        return stored;
      });
      return { ok: true, schema: SCHEMA, recorded: recorded.length, readings: recorded };
    },

    readings(query = {}) {
      const indicator =
        query.indicator === undefined || query.indicator === null ? null : normalizeIndicator(query.indicator);
      const caliber = isBlank(query.caliber) ? null : normalizeCaliber(query.caliber, "caliber");
      const out = [];
      for (const [ind, byCaliber] of store) {
        if (indicator && ind !== indicator) continue;
        for (const [cal, reading] of byCaliber) {
          if (caliber && cal !== caliber) continue;
          out.push({ ...reading });
        }
      }
      out.sort((a, b) => cmpStr(a.indicator, b.indicator) || cmpStr(a.caliber, b.caliber));
      return { ok: true, schema: SCHEMA, count: out.length, readings: out };
    },

    compare(input = {}) {
      const indicator = normalizeIndicator(input.indicator);
      const pair = resolveCaliberPair(input);
      const byCaliber = store.get(indicator);
      const result = buildDiff(indicator, pair, (caliber) => byCaliber?.get(caliber) ?? null);
      result.compared_at = new Date(nowMsOf(now)).toISOString();
      return result;
    },

    reset() {
      store.clear();
    },
  };
}

export const defaultCaliberDiffService = createCaliberDiffService();