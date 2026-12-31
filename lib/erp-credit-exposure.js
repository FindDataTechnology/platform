// lib/erp-credit-exposure.js — 仓内故事判据用的 ERP 客户信用额度口径器。
//
// 边界：信用额度与账本内核本体在 fd-erp-ledger-mcp（credit.py / credit_position /
// reserve_credit）；本模块不是内核替代品，只把蓝图故事 `us-erp-credit-exposure`
// 的两条场景（acc-erp-8 / acc-erp-9）变成可复跑的确定性判据：
//   - evaluateCreditPosition(credit)：读额度位（limit / ar_balance / reserved /
//     available），用 BigInt 微元精确重算 available = limit − AR − 占用，逐字段报与
//     读数差异；不自洽 fail-closed，不以读数冒充推导值。
//   - checkCreditOrder(position, orderAmount)：赊销准入判断——AR + 占用 + 新单 >
//     额度时明确拒绝（decision=reject / code=CREDIT_EXCEEDED）并给出缺口额 gap，
//     绝不静默放行；额度内返回 allow 与下单后剩余可用。
//   - assertCreditOrderAllowed(position, orderAmount)：拒绝时抛 ErpCreditError。
//
// 口径锚（在册，判据脚本逐条核验）：
//   - market-annotations.json fd-erp-ledger-mcp.query_credit：READ，customer credit
//     position: limit, AR balance recomputed from journal entries, reserved, available；
//   - market-annotations.json fd-erp-ledger-mcp.reserve_credit：refuses with
//     CREDIT_EXCEEDED and a breakdown when insufficient；memo-tracking only, never
//     journal lines；list_credit_reservations 只读派生状态；release_credit 可追溯释放；
//   - lib/wire-tool-risk.js：query_credit=read / reserve_credit=write /
//     release_credit=write / list_credit_reservations=read；
//   - web/public/domains.json erp demo sample / dossier.example_exchange（2026-11-30）：
//     acme 额度 100,000 / AR 0 / 占用 7.50 / 可用 99,992.50。

const MICRO = 1_000_000n;

export class ErpCreditError extends Error {
  constructor(code, message, detail = null) {
    super(message);
    this.name = "ErpCreditError";
    this.code = code;
    this.detail = detail;
  }
}

/** Exact decimal string → micro units (BigInt); rejects malformed amounts rather than guessing. */
function parseAmount(raw, what) {
  if (typeof raw === "number" && !Number.isFinite(raw)) {
    throw new ErpCreditError("INVALID_AMOUNT", `${what} 不是有限数字：${raw}`);
  }
  if (raw === null || raw === undefined || typeof raw === "boolean") {
    throw new ErpCreditError("INVALID_AMOUNT", `${what} 缺失或非法：${JSON.stringify(raw)}`);
  }
  const s = String(raw).trim();
  const m = /^(-?)(\d+)(?:\.(\d{1,6}))?$/.exec(s);
  if (!m) throw new ErpCreditError("INVALID_AMOUNT", `${what} 不是合法金额：${JSON.stringify(raw)}`);
  const frac = (m[3] ?? "").padEnd(6, "0");
  const value = BigInt(m[2]) * MICRO + BigInt(frac);
  return m[1] === "-" ? -value : value;
}

export function formatAmount(micro) {
  const neg = micro < 0n;
  const abs = neg ? -micro : micro;
  const whole = abs / MICRO;
  const frac = String(abs % MICRO).padStart(6, "0").replace(/0+$/, "").padEnd(2, "0");
  return `${neg ? "-" : ""}${whole}.${frac}`;
}

function readField(credit, keys, what) {
  for (const key of keys) {
    const value = credit?.[key];
    if (value !== undefined && value !== null && String(value).trim() !== "") return value;
  }
  throw new ErpCreditError("INVALID_CREDIT", `额度读数缺字段 ${what}`);
}

/**
 * 读额度位并按口径重算：available = limit − ar_balance − reserved。
 * 读数与重算不一致时 consistent=false 并逐字段报差异（仍保留 reported 与 recomputed 对照）。
 */
export function evaluateCreditPosition(credit, options = {}) {
  if (!credit || typeof credit !== "object" || Array.isArray(credit)) {
    throw new ErpCreditError("INVALID_CREDIT", "额度读数缺失或形状非法");
  }
  const limitMicro = parseAmount(readField(credit, ["limit"], "limit"), "limit");
  const arMicro = parseAmount(readField(credit, ["ar_balance", "arBalance", "ar"], "ar_balance"), "ar_balance");
  const reservedMicro = parseAmount(readField(credit, ["reserved"], "reserved"), "reserved");
  const availableMicro = parseAmount(readField(credit, ["available"], "available"), "available");
  if (limitMicro < 0n) {
    throw new ErpCreditError("INVALID_CREDIT", `额度不得为负：${formatAmount(limitMicro)}`);
  }
  if (reservedMicro < 0n) {
    throw new ErpCreditError("INVALID_CREDIT", `占用不得为负：${formatAmount(reservedMicro)}`);
  }

  const recomputedMicro = limitMicro - arMicro - reservedMicro;
  const differences = [];
  if (availableMicro !== recomputedMicro) {
    differences.push({
      field: "available",
      reported: formatAmount(availableMicro),
      recomputed: formatAmount(recomputedMicro),
      delta: formatAmount(recomputedMicro - availableMicro),
      formula: "available = limit − ar_balance − reserved",
    });
  }
  const consistent = differences.length === 0;
  const limit = formatAmount(limitMicro);
  const ar = formatAmount(arMicro);
  const reserved = formatAmount(reservedMicro);
  const available = formatAmount(availableMicro);
  const recomputed = formatAmount(recomputedMicro);
  return {
    schema: "erp-credit-exposure/v1",
    customer_id: options.customerId ?? credit.customer_id ?? credit.customerId ?? null,
    currency: String(credit.currency ?? options.currency ?? "CNY"),
    limit,
    ar_balance: ar,
    reserved,
    available,
    recomputed_available: recomputed,
    formula: "available = limit − ar_balance − reserved",
    consistent,
    differences,
    verdict: consistent ? "自洽" : "不自洽",
    breakdown: { limit, ar_balance: ar, reserved, available, recomputed_available: recomputed },
    summary: consistent
      ? `额度位自洽：额度 ${limit} / AR ${ar} / 占用 ${reserved} / 可用 ${available}（= 额度 − AR − 占用）`
      : `额度位不自洽：读数可用 ${available} ≠ 重算 ${recomputed}（额度 ${limit} − AR ${ar} − 占用 ${reserved}）`,
  };
}

function normalizePosition(position, options) {
  let exposure;
  if (position?.schema === "erp-credit-exposure/v1") {
    exposure = {
      ...position,
      customer_id: options.customerId ?? position.customer_id ?? null,
      currency: String(position.currency ?? options.currency ?? "CNY"),
    };
    if (exposure.consistent !== true) {
      throw new ErpCreditError(
        "INCONSISTENT_EXPOSURE",
        `额度位读数不自洽（可用 ${exposure.available} ≠ 重算 ${exposure.recomputed_available}），不能据此做赊销判断`,
        { differences: exposure.differences ?? [] },
      );
    }
  } else {
    exposure = evaluateCreditPosition(position, options);
    if (!exposure.consistent) {
      throw new ErpCreditError(
        "INCONSISTENT_EXPOSURE",
        `额度位读数不自洽：${exposure.summary}`,
        { differences: exposure.differences },
      );
    }
  }
  return exposure;
}

/**
 * 赊销下单准入：AR + 占用 + 新单 > 额度 → 明确拒绝并给出缺口额；否则放行。
 * 新单金额缺省/非法/非正数 fail-closed。
 */
export function checkCreditOrder(position, orderAmount, options = {}) {
  const exposure = normalizePosition(position, options);
  const limitMicro = parseAmount(exposure.limit, "limit");
  const arMicro = parseAmount(exposure.ar_balance, "ar_balance");
  const reservedMicro = parseAmount(exposure.reserved, "reserved");
  const orderMicro = parseAmount(orderAmount, "orderAmount");
  if (orderMicro <= 0n) {
    throw new ErpCreditError("INVALID_AMOUNT", `新单金额必须为正数：${formatAmount(orderMicro)}`);
  }

  const availableMicro = limitMicro - arMicro - reservedMicro;
  const exposureBefore = arMicro + reservedMicro;
  const exposureAfter = exposureBefore + orderMicro;
  const exceeded = exposureAfter > limitMicro;
  const gapMicro = exceeded ? exposureAfter - limitMicro : 0n;
  const remainingAfter = exceeded ? 0n : limitMicro - exposureAfter;

  const limit = formatAmount(limitMicro);
  const ar = formatAmount(arMicro);
  const reserved = formatAmount(reservedMicro);
  const available = formatAmount(availableMicro);
  const requested = formatAmount(orderMicro);
  const before = formatAmount(exposureBefore);
  const after = formatAmount(exposureAfter);
  const gap = formatAmount(gapMicro);
  const remaining = formatAmount(remainingAfter);
  const message = exceeded
    ? `超额度：AR ${ar} + 占用 ${reserved} + 新单 ${requested} = ${after} > 额度 ${limit}，缺口 ${gap}（可用 ${available}）`
    : `额度内：AR ${ar} + 占用 ${reserved} + 新单 ${requested} = ${after} ≤ 额度 ${limit}，下单后剩余可用 ${remaining}`;

  const breakdown = {
    limit,
    ar_balance: ar,
    reserved,
    available,
    requested,
    exposure_before: before,
    exposure_after: after,
    gap,
    remaining_after: remaining,
  };
  return {
    schema: "erp-credit-order-check/v1",
    decision: exceeded ? "reject" : "allow",
    allowed: !exceeded,
    exceeded,
    code: exceeded ? "CREDIT_EXCEEDED" : null,
    customer_id: exposure.customer_id ?? null,
    currency: exposure.currency ?? "CNY",
    ...breakdown,
    formula: "AR + 占用 + 新单 ≤ 额度",
    breakdown,
    message,
  };
}

/** 拒绝时抛 ErpCreditError（code=CREDIT_EXCEEDED，detail 带缺口额与额度明细）。 */
export function assertCreditOrderAllowed(position, orderAmount, options = {}) {
  const decision = checkCreditOrder(position, orderAmount, options);
  if (!decision.allowed) {
    throw new ErpCreditError("CREDIT_EXCEEDED", decision.message, {
      ...decision.breakdown,
      decision: decision.decision,
      exceeded: decision.exceeded,
    });
  }
  return decision;
}