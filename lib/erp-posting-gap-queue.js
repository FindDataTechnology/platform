// lib/erp-posting-gap-queue.js — 仓内故事判据用的 ERP 待补过账清单口径器。
//
// 边界：ERP 账本内核本体在 erp.finddatatech.cloud / fd-erp-ledger-mcp；本模块不是账本内核
// 替代品，只把蓝图故事 `us-erp-posting-gap-queue` 的两条场景（acc-erp-6 / acc-erp-7）
// 变成可复跑的确定性判据：
//   - ingestEvent / ingestEvents(ledger, events)：事件进入账本事件流；按状态为 active 的
//     过账规则匹配（动作 + 可选模板；draft / pending / retired 规则不参与过账）。匹配到
//     唯一生效规则时经唯一落账门 appendJournalEntry 生成复式分录；没有匹配规则就把事件
//     挂进待补清单（postingGaps）——不生成任何分录、不静默丢弃、不默认猜科目硬过账；
//     待补条数等于未匹配事件数。重复事件 id / 非法事件 / 多条生效规则歧义均 fail-closed。
//   - listPostingGaps(ledger)：待补清单快照（谁在等规则、等哪条候选规则、是否已有分录）。
//   - confirmGapRule(ledger, gapId, rule)：操作者确认待补事件与候选过账规则——按确认规则
//     生成复式分录（借贷各一行，金额取事件金额）并把该事件移出待补清单；规则动作/模板
//     不匹配、已退役、缺科目或分录不平衡时整笔拒绝，待补条目保留、账本逐字节不变。
//   - appendJournalEntry(ledger, entry)：唯一落账门，按借贷相等约束校验整笔分录，不平衡
//     即整笔拒绝（对应 dossier「借贷平衡由数据库约束」与 confirm_proposal 契约）；通过后
//     append-only 追加，重复 entry id fail-closed，不申请重写既有分录。
//
// 口径锚（在册，判据脚本逐条核验）：
//   - web/public/domains.json erp dossier.how_it_works 第一条「订单与外部事实进入事件流，
//     缺过账规则就挂待补」、第二条「规则确认后生成复式分录，借贷平衡由数据库约束」；
//   - market-annotations.json fd-erp-ledger-mcp.list_posting_gaps：待补过账清单——
//     「待补清单：谁在等规则、等哪条规则」/ "The gap list: which subjects are waiting and
//     which rule they wait for."；
//   - market-annotations.json fd-erp-ledger-mcp.confirm_proposal：确认门唯一落账；
//     DB 约束强制借贷平衡，不平衡整笔拒绝；append-only；
//   - market-annotations.json fd-erp-ledger-mcp.submit_posting_rule / approve_posting_rule：
//     草稿不参与过账，必须审批生效；升版不重写历史分录；
//   - market-annotations.json fd-erp-ledger-mcp.post_event：同一事件最多过账一次（幂等）；
//   - lib/wire-tool-risk.js：list_posting_gaps=read / list_posting_rules=read /
//     submit_posting_rule=write / approve_posting_rule=write / post_event=write /
//     confirm_proposal=destructive。

const MICRO = 1_000_000n;

export class ErpPostingGapError extends Error {
  constructor(code, message, detail = null) {
    super(message);
    this.name = "ErpPostingGapError";
    this.code = code;
    this.detail = detail;
  }
}

export const GAP_REASON_NO_MATCHING_RULE = "NO_MATCHING_POSTING_RULE";

export const POSTING_ACTIONS = Object.freeze([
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

function normalizeAction(raw) {
  const key = String(raw ?? "").trim();
  if (!key) return "";
  return ACTION_ALIASES.get(key) ?? ACTION_ALIASES.get(key.toLowerCase()) ?? key;
}

/** Exact decimal string → micro units (BigInt); rejects malformed amounts rather than guessing. */
function parseAmount(raw, what) {
  const s = String(raw ?? "").trim();
  const m = /^(-?)(\d+)(?:\.(\d{1,6}))?$/.exec(s);
  if (!m) throw new ErpPostingGapError("INVALID_AMOUNT", `${what} 不是合法金额：${JSON.stringify(raw)}`);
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

function assertLedger(ledger) {
  if (!ledger || typeof ledger !== "object" || Array.isArray(ledger)) {
    throw new ErpPostingGapError("INVALID_LEDGER", "账本状态缺失或形状非法");
  }
  for (const key of ["entries", "events", "postingRules", "postingGaps"]) {
    if (!Array.isArray(ledger[key])) {
      throw new ErpPostingGapError("INVALID_LEDGER", `ledger.${key} 必须是数组`);
    }
  }
}

function normalizeEvent(raw, ledger) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new ErpPostingGapError("INVALID_EVENT", "事件缺失或形状非法");
  }
  const id = String(raw.id ?? "").trim();
  if (!id) throw new ErpPostingGapError("INVALID_EVENT", "事件缺 id");
  const actionRaw = String(raw.action ?? "").trim();
  if (!actionRaw) throw new ErpPostingGapError("INVALID_EVENT", `事件 ${id} 缺 action`);
  const action = normalizeAction(actionRaw);
  const amountMicro = parseAmount(raw.amount, `event(${id}).amount`);
  if (amountMicro <= 0n) {
    throw new ErpPostingGapError("INVALID_AMOUNT", `事件 ${id} 金额必须为正数：${JSON.stringify(raw.amount)}`);
  }
  const currency = String(raw.currency ?? ledger.currency ?? "CNY").trim() || "CNY";
  const occurredAt = String(raw.occurredAt ?? raw.date ?? "").trim();
  if (!occurredAt) throw new ErpPostingGapError("INVALID_EVENT", `事件 ${id} 缺发生日期（occurredAt/date）`);
  return {
    id,
    action,
    amountMicro,
    amount: formatAmount(amountMicro),
    currency,
    occurredAt,
    ref: raw.ref ?? null,
    memo: raw.memo ?? null,
  };
}

function sameTemplateScope(rule, ledger) {
  const ruleTemplate = rule?.template == null ? "" : String(rule.template).trim();
  const ledgerTemplate = ledger?.template == null ? "" : String(ledger.template).trim();
  if (!ruleTemplate || !ledgerTemplate) return true;
  return ruleTemplate === ledgerTemplate;
}

function ruleMatchesEvent(rule, ledger, event) {
  if (!rule || typeof rule !== "object" || Array.isArray(rule)) return false;
  if (String(rule.status ?? "").trim() !== "active") return false;
  if (!String(rule.action ?? "").trim()) return false;
  if (normalizeAction(rule.action) !== event.action) return false;
  return sameTemplateScope(rule, ledger);
}

function candidateRulesFor(ledger, event) {
  const action = normalizeAction(event?.action);
  return ledger.postingRules
    .filter((rule) => {
      if (!rule || typeof rule !== "object" || Array.isArray(rule)) return false;
      const status = String(rule.status ?? "").trim();
      if (status !== "draft" && status !== "pending" && status !== "pending_approval") return false;
      if (!String(rule.action ?? "").trim()) return false;
      if (normalizeAction(rule.action) !== action) return false;
      return sameTemplateScope(rule, ledger);
    })
    .map((rule) => ({
      id: rule.id ?? null,
      action: normalizeAction(rule.action),
      template: rule.template ?? null,
      debit: rule.debit ?? null,
      credit: rule.credit ?? null,
      memo: rule.memo ?? null,
      status: String(rule.status).trim(),
      version: rule.version ?? null,
    }));
}

function normalizeEntryForAppend(raw, ledger) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new ErpPostingGapError("INVALID_ENTRY", "分录缺失或形状非法");
  }
  const id = String(raw.id ?? "").trim();
  if (!id) throw new ErpPostingGapError("INVALID_ENTRY", "分录缺 id");
  const date = String(raw.date ?? raw.postedAt ?? raw.occurredAt ?? "").trim();
  if (!date) throw new ErpPostingGapError("INVALID_ENTRY", `分录 ${id} 缺日期`);
  const memo = String(raw.memo ?? raw.summary ?? "").trim();
  if (!memo) throw new ErpPostingGapError("INVALID_ENTRY", `分录 ${id} 缺摘要`);
  if (!Array.isArray(raw.lines) || raw.lines.length === 0) {
    throw new ErpPostingGapError("INVALID_ENTRY", `分录 ${id} 缺 lines[]`);
  }
  const lines = raw.lines.map((line, lineIndex) => {
    if (!line || typeof line !== "object" || Array.isArray(line)) {
      throw new ErpPostingGapError("INVALID_ENTRY", `分录 ${id} lines[${lineIndex}] 不是对象`);
    }
    const accountCode = String(line.accountCode ?? line.account_code ?? "").trim();
    if (!accountCode) {
      throw new ErpPostingGapError("INVALID_ENTRY", `分录 ${id} lines[${lineIndex}] 缺 accountCode`);
    }
    const direction = String(line.direction ?? "").trim().toLowerCase();
    if (direction !== "debit" && direction !== "credit") {
      throw new ErpPostingGapError(
        "INVALID_DIRECTION",
        `分录 ${id} 科目 ${accountCode} 借贷方向非法：${JSON.stringify(line.direction)}（应 debit / credit）`,
      );
    }
    const amountMicro = parseAmount(line.amount, `分录 ${id} 科目 ${accountCode} 金额`);
    if (amountMicro <= 0n) {
      throw new ErpPostingGapError("INVALID_AMOUNT", `分录 ${id} 科目 ${accountCode} 金额必须为正数`);
    }
    const currency = String(line.currency ?? raw.currency ?? ledger?.currency ?? "CNY").trim() || "CNY";
    return { accountCode, direction, amountMicro, currency };
  });
  // 复式约束：单笔分录统一币种；混合币种缺折算口径无法判平，fail-closed。
  const currencies = new Set(lines.map((line) => line.currency));
  if (currencies.size > 1) {
    throw new ErpPostingGapError(
      "ENTRY_CURRENCY_MIXED",
      `分录 ${id} 混合币种（${[...currencies].sort().join(" / ")}），缺折算口径不能判平`,
    );
  }
  let debitTotal = 0n;
  let creditTotal = 0n;
  for (const line of lines) {
    if (line.direction === "debit") debitTotal += line.amountMicro;
    else creditTotal += line.amountMicro;
  }
  return {
    id,
    date,
    memo,
    ref: raw.ref ?? null,
    source: raw.source ?? null,
    eventId: raw.eventId ?? null,
    ruleId: raw.ruleId ?? null,
    reversalOf: raw.reversalOf ?? raw.reversal_of ?? null,
    lines,
    debitTotal,
    creditTotal,
  };
}

function publicEntry(normalized) {
  return {
    id: normalized.id,
    date: normalized.date,
    memo: normalized.memo,
    ref: normalized.ref,
    source: normalized.source,
    eventId: normalized.eventId,
    ruleId: normalized.ruleId,
    reversalOf: normalized.reversalOf,
    lines: normalized.lines.map((line) => ({
      accountCode: line.accountCode,
      direction: line.direction,
      amount: formatAmount(line.amountMicro),
      currency: line.currency,
    })),
    debitTotal: formatAmount(normalized.debitTotal),
    creditTotal: formatAmount(normalized.creditTotal),
    balanced: normalized.debitTotal === normalized.creditTotal,
  };
}

function assertBalancedConstraint(normalized, context) {
  if (normalized.debitTotal === normalized.creditTotal) return;
  const suffix = context === "confirm" ? "待补条目保留、账本不变" : "账本不变";
  throw new ErpPostingGapError(
    "UNBALANCED_ENTRY",
    `分录 ${normalized.id} 借贷不平衡：借 ${formatAmount(normalized.debitTotal)} / 贷 ${formatAmount(normalized.creditTotal)}（数据库约束拒绝整笔分录，${suffix}）`,
    {
      entryId: normalized.id,
      debitTotal: formatAmount(normalized.debitTotal),
      creditTotal: formatAmount(normalized.creditTotal),
    },
  );
}

/**
 * 唯一落账门：校验整笔分录（形状/币种/借贷平衡约束/唯一 id）后 append-only 追加。
 * 借贷不平衡由「数据库约束」语义整笔拒绝：不追加、不改账本；重复 id 拒绝重写既有分录。
 */
export function appendJournalEntry(ledger, entry) {
  assertLedger(ledger);
  const normalized = normalizeEntryForAppend(entry, ledger);
  if (ledger.entries.some((e) => String(e?.id ?? "").trim() === normalized.id)) {
    throw new ErpPostingGapError(
      "DUPLICATE_ENTRY_ID",
      `分录 id 重复：${normalized.id}（append-only，不重写既有分录）`,
    );
  }
  assertBalancedConstraint(normalized, "append");
  const stored = publicEntry(normalized);
  ledger.entries.push(stored);
  return stored;
}

function buildEntryFromRule(rule, event, options = {}) {
  const debit = String(rule?.debit ?? "").trim();
  const credit = String(rule?.credit ?? "").trim();
  if (!debit || !credit) {
    throw new ErpPostingGapError(
      "INVALID_POSTING_RULE",
      `过账规则 ${rule?.id ?? "(无 id)"} 缺借方/贷方科目（debit/credit），不猜科目过账`,
    );
  }
  const id = String(options.entryId ?? `JE-${event.id}`).trim();
  const memo = String(rule.memo ?? "").trim() || `${event.action} 事件过账`;
  return {
    id,
    date: event.occurredAt,
    memo,
    ref: event.ref ?? event.id,
    source: options.source ?? "posting-rule",
    eventId: event.id,
    ruleId: rule.id ?? null,
    lines: [
      { accountCode: debit, direction: "debit", amount: event.amount, currency: event.currency },
      { accountCode: credit, direction: "credit", amount: event.amount, currency: event.currency },
    ],
  };
}

/**
 * 一条事件进入账本事件流：
 *   - 匹配到唯一 active 过账规则 → 经 appendJournalEntry 生成复式分录（事件 status=posted）；
 *   - 没有匹配规则 → 挂进待补清单（事件 status=pending_rule，gap 记等待的候选规则），
 *     不生成分录、不静默丢弃、不默认硬过账；
 *   - 重复事件 id / 多条 active 规则歧义 / 非法事件 fail-closed。
 */
export function ingestEvent(ledger, event, options = {}) {
  assertLedger(ledger);
  const normalized = normalizeEvent(event, ledger);
  if (ledger.events.some((e) => String(e?.id ?? "").trim() === normalized.id)) {
    throw new ErpPostingGapError("DUPLICATE_EVENT_ID", `事件 id 重复：${normalized.id}`);
  }
  const matches = ledger.postingRules.filter((rule) => ruleMatchesEvent(rule, ledger, normalized));
  if (matches.length > 1) {
    throw new ErpPostingGapError(
      "AMBIGUOUS_POSTING_RULE",
      `事件 ${normalized.id}（${normalized.action}）匹配到 ${matches.length} 条生效过账规则，拒绝猜规则`,
      { eventId: normalized.id, ruleIds: matches.map((rule) => rule?.id ?? null) },
    );
  }
  const baseRecord = {
    id: normalized.id,
    action: normalized.action,
    amount: normalized.amount,
    currency: normalized.currency,
    occurredAt: normalized.occurredAt,
    ref: normalized.ref,
  };
  if (matches.length === 1) {
    const rule = matches[0];
    const entry = appendJournalEntry(
      ledger,
      buildEntryFromRule(rule, normalized, { entryId: options.entryId, source: "posting-rule" }),
    );
    const record = { ...baseRecord, status: "posted", entryId: entry.id, ruleId: rule.id ?? null, gapId: null };
    ledger.events.push(record);
    return { schema: "erp-posting-gap-ingest-event/v1", status: "posted", event: record, entry, gap: null };
  }
  const gapId = `gap:${normalized.id}`;
  const candidates = candidateRulesFor(ledger, normalized);
  const gap = {
    id: gapId,
    eventId: normalized.id,
    action: normalized.action,
    amount: normalized.amount,
    currency: normalized.currency,
    occurredAt: normalized.occurredAt,
    ref: normalized.ref,
    status: "open",
    reason: GAP_REASON_NO_MATCHING_RULE,
    waitingFor: candidates.map((rule) => rule.id),
  };
  const record = { ...baseRecord, status: "pending_rule", entryId: null, ruleId: null, gapId };
  ledger.events.push(record);
  ledger.postingGaps.push(gap);
  return { schema: "erp-posting-gap-ingest-event/v1", status: "pending_rule", event: record, entry: null, gap };
}

/**
 * 批量事件进入事件流：每条事件要么过账（posted）要么挂待补（pending_rule），
 * 不静默丢弃；返回待补条数与逐条结果。
 */
export function ingestEvents(ledger, events, options = {}) {
  assertLedger(ledger);
  if (!Array.isArray(events)) {
    throw new ErpPostingGapError("INVALID_EVENTS", "事件流必须是数组");
  }
  const seen = new Set();
  for (let i = 0; i < events.length; i += 1) {
    const id = String(events[i]?.id ?? "").trim();
    if (!id) throw new ErpPostingGapError("INVALID_EVENT", `events[${i}].id 为空`);
    if (seen.has(id)) throw new ErpPostingGapError("DUPLICATE_EVENT_ID", `事件 id 在批次内重复：${id}`);
    seen.add(id);
  }
  const results = events.map((event) => ingestEvent(ledger, event, options));
  const posted = results.filter((r) => r.status === "posted");
  const gaps = results.filter((r) => r.status === "pending_rule");
  return {
    schema: "erp-posting-gap-ingest/v1",
    total: results.length,
    postedCount: posted.length,
    gapCount: gaps.length,
    postedEntryIds: posted.map((r) => r.entry.id),
    gapIds: gaps.map((r) => r.gap.id),
    results,
    ledgerEntryCount: ledger.entries.length,
    ledgerEventCount: ledger.events.length,
    ledgerGapCount: ledger.postingGaps.length,
    summary: `事件流 ${results.length} 条：已过账 ${posted.length} 条，挂待补 ${gaps.length} 条（待补清单共 ${ledger.postingGaps.length} 条；未匹配事件不生成分录、不静默丢弃）`,
  };
}

/**
 * 待补清单快照：谁在等规则、等哪条候选规则、是否已有分录。
 * 待补条数等于未匹配事件数；清单为空明确报 0 条。
 */
export function listPostingGaps(ledger) {
  assertLedger(ledger);
  const gaps = ledger.postingGaps.map((gap) => {
    const event = ledger.events.find((e) => String(e?.id ?? "").trim() === String(gap?.eventId ?? "").trim()) ?? null;
    const candidates = event ? candidateRulesFor(ledger, event) : [];
    const hasJournalEntry = ledger.entries.some(
      (entry) => String(entry?.eventId ?? "").trim() === String(gap?.eventId ?? "").trim(),
    );
    return {
      ...gap,
      waitingFor: candidates.map((rule) => rule.id),
      candidateRules: candidates,
      eventStatus: event?.status ?? null,
      hasJournalEntry,
    };
  });
  return {
    schema: "erp-posting-gaps/v1",
    tenant: ledger.tenant ?? null,
    gaps,
    gapCount: gaps.length,
    summary:
      gaps.length === 0
        ? "待补清单 0 条（无待补事件）"
        : `待补清单 ${gaps.length} 条：${gaps
            .map((gap) => `${gap.eventId}(${gap.action} ${gap.amount}) 等 ${gap.waitingFor.join("/") || "规则"}`)
            .join("；")}`,
  };
}

function validateConfirmRule(ledger, gap, ruleInput) {
  let rule;
  let ruleIndex = -1;
  if (typeof ruleInput === "string") {
    const id = ruleInput.trim();
    if (!id) throw new ErpPostingGapError("INVALID_POSTING_RULE", "候选过账规则 id 为空");
    ruleIndex = ledger.postingRules.findIndex((r) => String(r?.id ?? "").trim() === id);
    if (ruleIndex < 0) {
      throw new ErpPostingGapError("RULE_NOT_FOUND", `账本里没有候选过账规则 ${id}`);
    }
    rule = ledger.postingRules[ruleIndex];
  } else if (ruleInput && typeof ruleInput === "object" && !Array.isArray(ruleInput)) {
    const id = String(ruleInput.id ?? "").trim() || `rule-confirmed:${gap.id}`;
    ruleIndex = ledger.postingRules.findIndex((r) => String(r?.id ?? "").trim() === id);
    rule = { ...ruleInput, id };
  } else {
    throw new ErpPostingGapError(
      "INVALID_POSTING_RULE",
      "候选过账规则缺失或形状非法（需规则 id 或 { debit, credit } 对象）",
    );
  }
  if (!rule || typeof rule !== "object" || Array.isArray(rule)) {
    throw new ErpPostingGapError("INVALID_POSTING_RULE", "候选过账规则形状非法");
  }
  const status = String(rule.status ?? "draft").trim();
  if (status === "retired") {
    throw new ErpPostingGapError("RULE_RETIRED", `过账规则 ${rule.id} 已退役，不能确认过账`);
  }
  const gapAction = normalizeAction(gap.action);
  const ruleAction = normalizeAction(rule.action ?? gap.action);
  if (ruleAction !== gapAction) {
    throw new ErpPostingGapError(
      "RULE_ACTION_MISMATCH",
      `候选规则 ${rule.id} 动作 ${rule.action} 与待补事件 ${gap.eventId} 动作 ${gap.action} 不一致`,
    );
  }
  const ruleTemplate = rule.template == null ? "" : String(rule.template).trim();
  const ledgerTemplate = ledger.template == null ? "" : String(ledger.template).trim();
  if (ruleTemplate && ledgerTemplate && ruleTemplate !== ledgerTemplate) {
    throw new ErpPostingGapError(
      "RULE_TEMPLATE_MISMATCH",
      `候选规则 ${rule.id} 模板 ${ruleTemplate} 与租户模板 ${ledgerTemplate} 不一致`,
    );
  }
  const debit = String(rule.debit ?? "").trim();
  const credit = String(rule.credit ?? "").trim();
  if (!debit || !credit) {
    throw new ErpPostingGapError(
      "INVALID_POSTING_RULE",
      `候选规则 ${rule.id} 缺借方/贷方科目（debit/credit），不猜科目过账`,
    );
  }
  return {
    ruleIndex,
    rule: {
      ...rule,
      id: rule.id,
      action: ruleAction,
      template: rule.template ?? null,
      debit,
      credit,
      memo: String(rule.memo ?? "").trim() || `${ruleAction} 事件过账`,
      status: "active",
      version: rule.version ?? null,
    },
  };
}

/**
 * 操作者确认待补清单上的一条事件与一条候选过账规则：
 *   - 按确认规则生成复式分录（借/贷各一行，金额取事件金额）并 append-only 落账；
 *   - 事件离开待补清单，状态转 posted；确认规则转为 active（同动作同模板旧生效规则退役，
 *     不重写任何历史分录）；
 *   - 规则/事件/分录校验失败或借贷不平衡时整笔拒绝：待补条目保留、账本逐字节不变；
 *   - 已离开待补清单的条目再次确认 fail-closed（同一事件最多过账一次）。
 */
export function confirmGapRule(ledger, gapId, ruleInput, options = {}) {
  assertLedger(ledger);
  const gid = String(gapId ?? "").trim();
  if (!gid) throw new ErpPostingGapError("INVALID_GAP", "待补条目 id 必填");
  const gapIndex = ledger.postingGaps.findIndex((g) => String(g?.id ?? "").trim() === gid);
  if (gapIndex < 0) {
    throw new ErpPostingGapError("GAP_NOT_FOUND", `待补清单没有 ${gid}（可能已确认过账或已离开清单）`);
  }
  const gap = ledger.postingGaps[gapIndex];
  const eventIndex = ledger.events.findIndex(
    (e) => String(e?.id ?? "").trim() === String(gap?.eventId ?? "").trim(),
  );
  if (eventIndex < 0) {
    throw new ErpPostingGapError("INVALID_LEDGER", `待补条目 ${gid} 对应事件 ${gap?.eventId} 不在事件流`);
  }
  const eventRecord = ledger.events[eventIndex];
  if (eventRecord.status === "posted" || eventRecord.entryId) {
    throw new ErpPostingGapError("EVENT_ALREADY_POSTED", `事件 ${eventRecord.id} 已过账，同一事件最多过账一次`);
  }
  const event = normalizeEvent(eventRecord, ledger);
  const { ruleIndex, rule } = validateConfirmRule(ledger, gap, ruleInput);
  const entryDraft = buildEntryFromRule(rule, event, { entryId: options.entryId, source: "posting-gap-confirm" });
  const normalizedEntry = normalizeEntryForAppend(entryDraft, ledger);
  if (ledger.entries.some((e) => String(e?.id ?? "").trim() === normalizedEntry.id)) {
    throw new ErpPostingGapError(
      "DUPLICATE_ENTRY_ID",
      `分录 id 重复：${normalizedEntry.id}（append-only，不重写既有分录）`,
    );
  }
  assertBalancedConstraint(normalizedEntry, "confirm");

  // 全部校验通过后才提交：分录 append-only 追加 → 规则生效 → 事件离开待补清单。
  const storedEntry = publicEntry(normalizedEntry);
  ledger.entries.push(storedEntry);
  if (ruleIndex >= 0) {
    for (let i = 0; i < ledger.postingRules.length; i += 1) {
      if (i === ruleIndex) continue;
      const other = ledger.postingRules[i];
      if (!other || typeof other !== "object" || Array.isArray(other)) continue;
      if (String(other.status ?? "").trim() !== "active") continue;
      if (normalizeAction(other.action) !== rule.action) continue;
      const otherTemplate = other.template == null ? "" : String(other.template).trim();
      const ruleTemplate = rule.template == null ? "" : String(rule.template).trim();
      if (otherTemplate !== ruleTemplate) continue;
      ledger.postingRules[i] = { ...other, status: "retired" };
    }
    ledger.postingRules[ruleIndex] = rule;
  } else {
    ledger.postingRules.push(rule);
  }
  ledger.postingGaps.splice(gapIndex, 1);
  ledger.events[eventIndex] = {
    ...eventRecord,
    status: "posted",
    entryId: storedEntry.id,
    ruleId: rule.id,
  };
  return {
    schema: "erp-posting-gap-confirm/v1",
    tenant: ledger.tenant ?? null,
    gapId: gap.id,
    eventId: event.id,
    ruleId: rule.id,
    ruleStatus: rule.status,
    entry: storedEntry,
    gapRemoved: true,
    remainingGapCount: ledger.postingGaps.length,
    remainingGapIds: ledger.postingGaps.map((g) => g.id),
    summary: `待补条目 ${gap.id} 已确认规则 ${rule.id}：事件 ${event.id} 按规则生成复式分录 ${storedEntry.id}（借 ${rule.debit} ${storedEntry.debitTotal} / 贷 ${rule.credit} ${storedEntry.creditTotal}，借贷相等），事件离开待补清单，剩余待补 ${ledger.postingGaps.length} 条`,
  };
}