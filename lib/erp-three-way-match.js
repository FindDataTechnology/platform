// lib/erp-three-way-match.js — 仓内故事判据用的 ERP 三方对账查询与模板过账口径器。
//
// 边界：ERP 产品本体在 erp.finddatatech.cloud / fd-erp-ledger-mcp / fd-erp-vertical-templates，
// 本模块不是账本内核替代品；它只把蓝图故事 `us-erp-three-way-match` 的两条场景
// （acc-erp-3 / acc-erp-4）变成可复跑的确定性判据：
//   - reconcileThreeWay(tenant)：订单金额 / 已收 / 库存变动价值 三方对照 + 逐条差异清单，
//     零差异明确报「对平」（空数据报「无数据」，不把没核对当成对平）；差异四类沿用
//     fd-erp-vertical-templates recon/three_way 口径：missing_in_right / extra_in_right /
//     amount_mismatch / status_mismatch，每条带双侧原始单号引用。
//   - postBusinessEvent(tenant, event)：下单 / 收款 / 入库 / 出库任一动作自动生成借贷
//     分录，科目来自租户所选行业模板（跨境 crossborder / 餐饮 restaurant / 仓配 warehousing）。
//
// 行业科目映射取自 fd-erp-vertical-templates@20edf96 的三套 account-mapping pack
// （test/fixtures/erp/industry-account-mappings.json 逐项对账）；展示口径不改外部模板。

const MICRO = 1_000_000n;

export class ErpQueryError extends Error {
  constructor(code, message, detail = null) {
    super(message);
    this.name = "ErpQueryError";
    this.code = code;
    this.detail = detail;
  }
}

export const ACTIONS = Object.freeze([
  "order.placed",
  "payment.received",
  "inventory.inbound",
  "inventory.outbound",
]);

const ACTION_ALIASES = new Map([
  ["order.placed", "order.placed"],
  ["order", "order.placed"],
  ["order.created", "order.placed"],
  ["下单", "order.placed"],
  ["payment.received", "payment.received"],
  ["payment", "payment.received"],
  ["receipt", "payment.received"],
  ["收款", "payment.received"],
  ["inventory.inbound", "inventory.inbound"],
  ["inbound", "inventory.inbound"],
  ["入库", "inventory.inbound"],
  ["inventory.outbound", "inventory.outbound"],
  ["outbound", "inventory.outbound"],
  ["出库", "inventory.outbound"],
]);

function parseAmount(raw, what) {
  const s = String(raw ?? "").trim();
  const m = /^(-?)(\d+)(?:\.(\d{1,6}))?$/.exec(s);
  if (!m) throw new ErpQueryError("INVALID_AMOUNT", `${what} 不是合法金额：${JSON.stringify(raw)}`);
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

function normalizeAction(raw) {
  const key = String(raw ?? "").trim();
  const action = ACTION_ALIASES.get(key) ?? ACTION_ALIASES.get(key.toLowerCase());
  if (!action) {
    throw new ErpQueryError(
      "UNKNOWN_ACTION",
      `未知业务动作：${JSON.stringify(raw)}（可选：${ACTIONS.join(" / ")}，或 下单/收款/入库/出库）`,
    );
  }
  return action;
}

// ── 行业模板（账号映射原样取自 fd-erp-vertical-templates account-mapping packs） ──

const TEMPLATE_ACCOUNTS = {
  crossborder: [
    { code: "X-0001", name_zh: "平台销售收入", name_en: "Platform sales revenue", maps_to: "4000", kind: "revenue" },
    { code: "X-0002", name_zh: "销货成本", name_en: "Cost of goods sold", maps_to: "5000", kind: "expense" },
    { code: "X-0003", name_zh: "平台佣金与收款手续费", name_en: "Platform commission and payment fees", maps_to: "5100", kind: "expense" },
    { code: "X-0004", name_zh: "跨境物流费用", name_en: "Cross-border logistics costs", maps_to: "5200", kind: "expense" },
    { code: "X-0005", name_zh: "应收平台款", name_en: "Platform receivables", maps_to: "1100", kind: "asset" },
    { code: "X-0006", name_zh: "平台在途回款", name_en: "Platform settlements in transit", maps_to: "1300", kind: "asset" },
    { code: "X-0007", name_zh: "商品库存", name_en: "Merchandise inventory", maps_to: "1200", kind: "asset" },
    { code: "X-0008", name_zh: "供应商应付", name_en: "Supplier payables", maps_to: "2000", kind: "liability" },
  ],
  restaurant: [
    { code: "R-0001", name_zh: "门店营业收入", name_en: "Store dining revenue", maps_to: "4000", kind: "revenue" },
    { code: "R-0002", name_zh: "门店营业成本", name_en: "Store cost of sales", maps_to: "5000", kind: "expense" },
    { code: "R-0003", name_zh: "平台佣金", name_en: "Platform commissions", maps_to: "5100", kind: "expense" },
    { code: "R-0004", name_zh: "其他经营费用", name_en: "Other operating expenses", maps_to: "5200", kind: "expense" },
    { code: "R-0005", name_zh: "渠道在途结算款", name_en: "Channel settlements in transit", maps_to: "1300", kind: "asset" },
    { code: "R-0006", name_zh: "应收账款", name_en: "Accounts receivable", maps_to: "1100", kind: "asset" },
    { code: "R-0007", name_zh: "应付账款", name_en: "Accounts payable", maps_to: "2000", kind: "liability" },
    { code: "K-1401", name_zh: "生产成本（在制品）", name_en: "Work in progress", maps_to: "1200", kind: "asset" },
  ],
  warehousing: [
    { code: "SC-0001", name_zh: "商品销售收入", name_en: "Merchandise sales revenue", maps_to: "4000", kind: "revenue" },
    { code: "SC-0002", name_zh: "商品销售成本", name_en: "Cost of merchandise sold", maps_to: "5000", kind: "expense" },
    { code: "SC-0003", name_zh: "仓储与配送费用", name_en: "Warehousing and distribution costs", maps_to: "5200", kind: "expense" },
    { code: "SC-0004", name_zh: "应收客户款", name_en: "Customer receivables", maps_to: "1100", kind: "asset" },
    { code: "SC-0005", name_zh: "库存商品", name_en: "Merchandise inventory", maps_to: "1200", kind: "asset" },
    { code: "SC-0006", name_zh: "在途结算款", name_en: "Settlements in transit", maps_to: "1300", kind: "asset" },
    { code: "SC-0007", name_zh: "应付供应商款", name_en: "Supplier payables", maps_to: "2000", kind: "liability" },
    { code: "SC-0008", name_zh: "预收客户款", name_en: "Customer advances", maps_to: "2100", kind: "liability" },
  ],
};

const POSTING_RULES = {
  crossborder: {
    "order.placed": { debit: "X-0005", credit: "X-0001", memo: "下单：应收平台款 / 平台销售收入" },
    "payment.received": { debit: "X-0006", credit: "X-0005", memo: "收款：平台在途回款 / 应收平台款" },
    "inventory.inbound": { debit: "X-0007", credit: "X-0008", memo: "入库：商品库存 / 供应商应付" },
    "inventory.outbound": { debit: "X-0002", credit: "X-0007", memo: "出库：销货成本 / 商品库存" },
  },
  restaurant: {
    "order.placed": { debit: "R-0006", credit: "R-0001", memo: "下单：应收账款 / 门店营业收入" },
    "payment.received": { debit: "R-0005", credit: "R-0006", memo: "收款：渠道在途结算款 / 应收账款" },
    "inventory.inbound": { debit: "K-1401", credit: "R-0007", memo: "入库：存货（在制品）/ 应付账款" },
    "inventory.outbound": { debit: "R-0002", credit: "K-1401", memo: "出库：门店营业成本 / 存货（在制品）" },
  },
  warehousing: {
    "order.placed": { debit: "SC-0004", credit: "SC-0001", memo: "下单：应收客户款 / 商品销售收入" },
    "payment.received": { debit: "SC-0006", credit: "SC-0004", memo: "收款：在途结算款 / 应收客户款" },
    "inventory.inbound": { debit: "SC-0005", credit: "SC-0007", memo: "入库：库存商品 / 应付供应商款" },
    "inventory.outbound": { debit: "SC-0002", credit: "SC-0005", memo: "出库：商品销售成本 / 库存商品" },
  },
};

export const INDUSTRY_TEMPLATES = Object.freeze({
  crossborder: Object.freeze({
    id: "crossborder",
    label: "跨境",
    vertical: "crossborder",
    version: "1.1.2",
    accounts: TEMPLATE_ACCOUNTS.crossborder,
    postingRules: POSTING_RULES.crossborder,
  }),
  restaurant: Object.freeze({
    id: "restaurant",
    label: "餐饮",
    vertical: "restaurant-chain",
    version: "1.0.0",
    accounts: TEMPLATE_ACCOUNTS.restaurant,
    postingRules: POSTING_RULES.restaurant,
  }),
  warehousing: Object.freeze({
    id: "warehousing",
    label: "仓配",
    vertical: "supply-chain",
    version: "1.0.0",
    accounts: TEMPLATE_ACCOUNTS.warehousing,
    postingRules: POSTING_RULES.warehousing,
  }),
});

function accountByCode(template, code) {
  const account = template.accounts.find((a) => a.code === code);
  if (!account) throw new ErpQueryError("POSTING_RULE_INVALID", `模板 ${template.id} 科目表缺 ${code}`);
  return account;
}

// 模块加载即校验：规则必须齐四动作，且借贷科目都在本模板科目表内（模板缺规则不猜科目）。
for (const template of Object.values(INDUSTRY_TEMPLATES)) {
  const codes = new Set(template.accounts.map((a) => a.code));
  if (codes.size !== template.accounts.length) {
    throw new Error(`erp-three-way-match: 模板 ${template.id} 科目编码重复`);
  }
  for (const action of ACTIONS) {
    const rule = template.postingRules[action];
    if (!rule) throw new Error(`erp-three-way-match: 模板 ${template.id} 缺动作 ${action} 的过账规则`);
    accountByCode(template, rule.debit);
    accountByCode(template, rule.credit);
  }
}

function requireTemplate(tenant) {
  const templateId = tenant?.template;
  if (!templateId) {
    throw new ErpQueryError(
      "UNKNOWN_TEMPLATE",
      `租户未选择行业模板（可选：${Object.keys(INDUSTRY_TEMPLATES).join(" / ")}）`,
    );
  }
  const template = INDUSTRY_TEMPLATES[templateId];
  if (!template) {
    throw new ErpQueryError(
      "UNKNOWN_TEMPLATE",
      `未知行业模板：${JSON.stringify(templateId)}（可选：${Object.keys(INDUSTRY_TEMPLATES).join(" / ")}）`,
    );
  }
  return template;
}

/**
 * 下单 / 收款 / 出入库任一动作 → 自动生成复式分录（借贷各一行，等额平衡）。
 * 科目映射来自租户所选行业模板；未知模板/未知动作/非法金额 fail-closed，不猜科目。
 */
export function postBusinessEvent(tenant, event = {}) {
  const template = requireTemplate(tenant);
  const action = normalizeAction(event?.action);
  const rule = template.postingRules[action];
  const amountMicro = parseAmount(event?.amount, `event(${action}).amount`);
  if (amountMicro <= 0n) {
    throw new ErpQueryError("INVALID_AMOUNT", `${action} 金额必须为正数：${JSON.stringify(event?.amount)}`);
  }
  const currency = String(event?.currency ?? tenant?.currency ?? "CNY");
  const amount = formatAmount(amountMicro);
  const debit = accountByCode(template, rule.debit);
  const credit = accountByCode(template, rule.credit);
  const line = (account, direction) => ({
    accountCode: account.code,
    accountName: account.name_zh,
    mapsTo: account.maps_to,
    kind: account.kind,
    direction,
    amount,
    currency,
  });
  return {
    entryId: `${tenant?.id ?? "tenant"}:${action}${event?.ref ? `:${event.ref}` : ""}`,
    tenantId: tenant?.id ?? null,
    template: template.id,
    templateLabel: template.label,
    action,
    ref: event?.ref ?? null,
    occurredAt: event?.occurredAt ?? null,
    currency,
    memo: rule.memo,
    lines: [line(debit, "debit"), line(credit, "credit")],
    debitTotal: amount,
    creditTotal: amount,
    balanced: true,
  };
}

function readRecords(value, what) {
  if (value == null) return [];
  if (!Array.isArray(value)) throw new ErpQueryError("INVALID_RECORD", `${what} 必须是数组`);
  return value;
}

function recordId(rec, what, index) {
  const id = String(rec?.id ?? "").trim();
  if (!id) throw new ErpQueryError("INVALID_RECORD", `${what}[${index}].id 为空`);
  return id;
}

function collectCurrency(tenant, groups) {
  const currencies = new Set();
  if (tenant?.currency != null && String(tenant.currency).trim()) {
    currencies.add(String(tenant.currency).trim());
  }
  for (const records of groups) {
    for (const rec of records) {
      if (rec?.currency != null && String(rec.currency).trim()) currencies.add(String(rec.currency).trim());
    }
  }
  if (currencies.size > 1) {
    throw new ErpQueryError(
      "CURRENCY_MISMATCH",
      `三方流水币种不一致：${[...currencies].sort().join(" / ")}（不能直接相减）`,
      { currencies: [...currencies].sort() },
    );
  }
  return [...currencies][0] ?? "CNY";
}

/**
 * 三方对账查询：输出 订单金额 / 已收 / 库存变动价值 对照与逐条差异清单。
 * 差异为 0 明确报 verdict="对平"；全空数据报 verdict="无数据"（不把没核对说成对平）。
 */
export function reconcileThreeWay(tenant) {
  if (!tenant || typeof tenant !== "object") {
    throw new ErpQueryError("INVALID_TENANT", "租户对账数据缺失");
  }
  if (tenant.template != null) requireTemplate(tenant);
  const orders = readRecords(tenant.orders, "orders");
  const payments = readRecords(tenant.payments, "payments");
  const movements = readRecords(tenant.inventoryMovements ?? tenant.inventory, "inventoryMovements");
  const currency = collectCurrency(tenant, [orders, payments, movements]);

  const ordersById = new Map();
  const orderIds = [];
  let orderTotal = 0n;
  const seenOrderIds = new Set();
  orders.forEach((raw, i) => {
    const id = recordId(raw, "orders", i);
    if (seenOrderIds.has(id)) throw new ErpQueryError("DUPLICATE_RECORD_ID", `订单 id 重复：${id}`);
    seenOrderIds.add(id);
    const amountMicro = parseAmount(raw.amount, `orders[${id}].amount`);
    if (amountMicro <= 0n) throw new ErpQueryError("INVALID_AMOUNT", `订单 ${id} 金额必须为正数`);
    orderIds.push(id);
    ordersById.set(id, { ...raw, id, amountMicro, status: raw.status ?? null });
    orderTotal += amountMicro;
  });

  const paymentsByOrder = new Map();
  const extraPayments = [];
  const seenPaymentIds = new Set();
  let receivedTotal = 0n;
  payments.forEach((raw, i) => {
    const id = recordId(raw, "payments", i);
    if (seenPaymentIds.has(id)) throw new ErpQueryError("DUPLICATE_RECORD_ID", `收款 id 重复：${id}`);
    seenPaymentIds.add(id);
    const amountMicro = parseAmount(raw.amount, `payments[${id}].amount`);
    if (amountMicro <= 0n) throw new ErpQueryError("INVALID_AMOUNT", `收款 ${id} 金额必须为正数`);
    const orderId = String(raw.orderId ?? "").trim() || null;
    const parsed = { id, orderId, amountMicro, status: raw.status ?? null };
    receivedTotal += amountMicro;
    if (!orderId || !ordersById.has(orderId)) {
      extraPayments.push(parsed);
    } else {
      const list = paymentsByOrder.get(orderId) ?? [];
      list.push(parsed);
      paymentsByOrder.set(orderId, list);
    }
  });

  const movementsByOrder = new Map();
  const extraMovements = [];
  const seenMovementIds = new Set();
  let inventoryTotal = 0n;
  movements.forEach((raw, i) => {
    const id = recordId(raw, "inventoryMovements", i);
    if (seenMovementIds.has(id)) throw new ErpQueryError("DUPLICATE_RECORD_ID", `库存流水 id 重复：${id}`);
    seenMovementIds.add(id);
    const direction = raw.direction == null ? null : String(raw.direction).trim();
    if (direction != null && !["inbound", "outbound", "in", "out"].includes(direction)) {
      throw new ErpQueryError("INVALID_RECORD", `库存流水 ${id} direction 非法：${JSON.stringify(raw.direction)}`);
    }
    const valueMicro = parseAmount(raw.value ?? raw.amount, `inventoryMovements[${id}].value`);
    if (valueMicro < 0n) throw new ErpQueryError("INVALID_AMOUNT", `库存流水 ${id} 变动价值不能为负`);
    const orderId = String(raw.orderId ?? "").trim() || null;
    const parsed = { id, orderId, valueMicro, status: raw.status ?? null };
    inventoryTotal += valueMicro;
    if (!orderId || !ordersById.has(orderId)) {
      extraMovements.push(parsed);
    } else {
      const list = movementsByOrder.get(orderId) ?? [];
      list.push(parsed);
      movementsByOrder.set(orderId, list);
    }
  });

  const differences = [];
  const addDiff = (diff) => differences.push(diff);

  for (const orderId of orderIds) {
    const order = ordersById.get(orderId);
    const orderAmount = formatAmount(order.amountMicro);

    const pays = paymentsByOrder.get(orderId) ?? [];
    if (!pays.length) {
      addDiff({
        kind: "missing_in_right",
        pair: "order-payments",
        orderId,
        refs: { orderId, paymentIds: [] },
        amounts: { orderAmount, receivedAmount: "0.00", delta: orderAmount },
        message: `订单 ${orderId} 缺收款：订单金额 ${orderAmount}，已收 0.00`,
      });
    } else {
      const receivedMicro = pays.reduce((sum, p) => sum + p.amountMicro, 0n);
      if (receivedMicro !== order.amountMicro) {
        addDiff({
          kind: "amount_mismatch",
          pair: "order-payments",
          orderId,
          refs: { orderId, paymentIds: pays.map((p) => p.id) },
          amounts: {
            orderAmount,
            receivedAmount: formatAmount(receivedMicro),
            delta: formatAmount(order.amountMicro - receivedMicro),
          },
          message: `订单 ${orderId} 收款金额不符：订单 ${orderAmount} vs 已收 ${formatAmount(receivedMicro)}（差额 ${formatAmount(order.amountMicro - receivedMicro)}）`,
        });
      } else if (order.status && pays.some((p) => p.status && p.status !== order.status)) {
        const bad = pays.filter((p) => p.status && p.status !== order.status);
        addDiff({
          kind: "status_mismatch",
          pair: "order-payments",
          orderId,
          refs: { orderId, paymentIds: bad.map((p) => p.id) },
          statuses: { order: order.status, payments: bad.map((p) => ({ id: p.id, status: p.status })) },
          message: `订单 ${orderId} 收款状态不符：订单 ${order.status} vs 收款 ${bad.map((p) => `${p.id}=${p.status}`).join(", ")}`,
        });
      }
    }

    const movs = movementsByOrder.get(orderId) ?? [];
    if (!movs.length) {
      addDiff({
        kind: "missing_in_right",
        pair: "order-inventory",
        orderId,
        refs: { orderId, inventoryMovementIds: [] },
        amounts: { orderAmount, inventoryChangeValue: "0.00", delta: orderAmount },
        message: `订单 ${orderId} 缺库存变动：订单金额 ${orderAmount}，库存变动价值 0.00`,
      });
    } else {
      const inventoryMicro = movs.reduce((sum, m) => sum + m.valueMicro, 0n);
      if (inventoryMicro !== order.amountMicro) {
        addDiff({
          kind: "amount_mismatch",
          pair: "order-inventory",
          orderId,
          refs: { orderId, inventoryMovementIds: movs.map((m) => m.id) },
          amounts: {
            orderAmount,
            inventoryChangeValue: formatAmount(inventoryMicro),
            delta: formatAmount(order.amountMicro - inventoryMicro),
          },
          message: `订单 ${orderId} 库存变动价值不符：订单 ${orderAmount} vs 库存变动 ${formatAmount(inventoryMicro)}（差额 ${formatAmount(order.amountMicro - inventoryMicro)}）`,
        });
      } else if (order.status && movs.some((m) => m.status && m.status !== order.status)) {
        const bad = movs.filter((m) => m.status && m.status !== order.status);
        addDiff({
          kind: "status_mismatch",
          pair: "order-inventory",
          orderId,
          refs: { orderId, inventoryMovementIds: bad.map((m) => m.id) },
          statuses: { order: order.status, inventoryMovements: bad.map((m) => ({ id: m.id, status: m.status })) },
          message: `订单 ${orderId} 库存状态不符：订单 ${order.status} vs 库存 ${bad.map((m) => `${m.id}=${m.status}`).join(", ")}`,
        });
      }
    }
  }

  for (const payment of extraPayments) {
    addDiff({
      kind: "extra_in_right",
      pair: "order-payments",
      orderId: payment.orderId,
      refs: { orderId: payment.orderId, paymentIds: [payment.id] },
      amounts: { orderAmount: null, receivedAmount: formatAmount(payment.amountMicro) },
      message: `收款 ${payment.id} 无对应订单${payment.orderId ? ` ${payment.orderId}` : ""}（多出 ${formatAmount(payment.amountMicro)}）`,
    });
  }
  for (const movement of extraMovements) {
    addDiff({
      kind: "extra_in_right",
      pair: "order-inventory",
      orderId: movement.orderId,
      refs: { orderId: movement.orderId, inventoryMovementIds: [movement.id] },
      amounts: { orderAmount: null, inventoryChangeValue: formatAmount(movement.valueMicro) },
      message: `库存流水 ${movement.id} 无对应订单${movement.orderId ? ` ${movement.orderId}` : ""}（多出 ${formatAmount(movement.valueMicro)}）`,
    });
  }

  const empty = orders.length === 0 && payments.length === 0 && movements.length === 0;
  const diffCount = differences.length;
  const verdict = empty ? "无数据" : diffCount === 0 ? "对平" : "有差异";
  const summary = empty
    ? "无订单/收款/库存流水：不可判定"
    : diffCount === 0
      ? "差异 0 条：三方对平"
      : `差异 ${diffCount} 条：有差异`;

  return {
    schema: "erp-three-way-match/v1",
    tenant: tenant.id ?? null,
    template: tenant.template ?? null,
    currency,
    threeWay: {
      orderAmount: formatAmount(orderTotal),
      receivedAmount: formatAmount(receivedTotal),
      inventoryChangeValue: formatAmount(inventoryTotal),
      difference: {
        orderVsReceived: formatAmount(orderTotal - receivedTotal),
        orderVsInventory: formatAmount(orderTotal - inventoryTotal),
      },
    },
    comparison: [
      { side: "orders", label: "订单金额", count: orders.length, amount: formatAmount(orderTotal), currency },
      { side: "payments", label: "已收", count: payments.length, amount: formatAmount(receivedTotal), currency },
      { side: "inventory", label: "库存变动价值", count: movements.length, amount: formatAmount(inventoryTotal), currency },
    ],
    differences,
    diffCount,
    verdict,
    summary,
  };
}