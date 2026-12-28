import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { TOOL_RISK_BY_SERVER } from "../lib/wire-tool-risk.js";
import {
  ErpPostingGapError,
  GAP_REASON_NO_MATCHING_RULE,
  appendJournalEntry,
  confirmGapRule,
  formatAmount,
  ingestEvent,
  ingestEvents,
  listPostingGaps,
} from "../lib/erp-posting-gap-queue.js";

const loadJson = (rel) => JSON.parse(readFileSync(new URL(`../${rel}`, import.meta.url), "utf8"));
const fixture = () => loadJson("test/fixtures/erp/posting-gap-queue.json");
const freshLedger = () => structuredClone(fixture().ledger);

const expectCode = (fn, code) => {
  assert.throws(fn, (err) => err instanceof ErpPostingGapError && err.code === code);
};

test("口径锚在册：dossier how_it_works 第一/二条、工具契约与风险面一致", () => {
  const dom = loadJson("web/public/domains.json");
  const erp = (dom.domains ?? []).find((d) => d?.id === "erp");
  assert.ok(erp, "domains.json 缺 erp 域条目");
  const how = (erp.dossier?.how_it_works ?? []).map((h) => h?.zh ?? "");
  assert.equal(how[0], "订单与外部事实进入事件流，缺过账规则就挂待补");
  assert.equal(how[1], "规则确认后生成复式分录，借贷平衡由数据库约束");

  const catalog = loadJson("market-catalog.json");
  const entry = (catalog.mcpServers ?? []).find((s) => s?.name === "fd-erp-ledger-mcp");
  assert.ok(entry, "market-catalog.json 缺 fd-erp-ledger-mcp");
  assert.match(entry.description, /借贷必平由数据库约束强制/);
  assert.match(entry.description, /写路径只出 proposal，确认门唯一落账/);
  assert.match(entry.description, /已落账分录 append-only/);

  const annotations = loadJson("market-annotations.json");
  const tools = annotations?.entries?.["fd-erp-ledger-mcp"]?.annotation?.tools ?? {};
  assert.match(String(tools.list_posting_gaps?.canonical?.brief ?? ""), /gap list: which subjects are waiting and which rule they wait for/);
  assert.equal(tools.list_posting_gaps?.human?.zh?.name, "待补过账清单");
  assert.match(String(tools.list_posting_gaps?.human?.zh?.summary ?? ""), /谁在等规则、等哪条规则/);
  assert.match(String(tools.list_posting_rules?.canonical?.brief ?? ""), /draft \/ active \/ retired/);
  assert.match(String(tools.submit_posting_rule?.canonical?.brief ?? ""), /drafts do not post and must be approved to take effect/);
  assert.match(String(tools.approve_posting_rule?.canonical?.brief ?? ""), /version changes never rewrite past entries/);
  assert.match(String(tools.post_event?.canonical?.brief ?? ""), /idempotent — an event is posted at most once/);
  const confirmBrief = String(tools.confirm_proposal?.canonical?.brief ?? "");
  assert.match(confirmBrief, /DB trigger enforces balance, append-only/);
  assert.match(confirmBrief, /an unbalanced entry is rejected wholesale/);
  assert.match(confirmBrief, /No other path posts to the journal/);

  const risks = TOOL_RISK_BY_SERVER?.["fd-erp-ledger-mcp"] ?? {};
  for (const [name, expected] of [
    ["list_posting_gaps", "read"],
    ["list_posting_rules", "read"],
    ["submit_posting_rule", "write"],
    ["approve_posting_rule", "write"],
    ["post_event", "write"],
    ["confirm_proposal", "destructive"],
  ]) {
    assert.equal(risks[name], expected, name);
  }

  const fx = fixture();
  const note = String(fx.source?.fixture_note ?? "");
  assert.match(note, /不是线上 fd-erp-ledger-mcp 实测回执/);
  assert.match(note, /status 保持 draft/);
});

test("acc-erp-6 未匹配事件进入事件流：挂待补、不生成分录、待补条数=未匹配数、不静默丢弃", () => {
  const fx = fixture();
  const ledger = structuredClone(fx.ledger);
  const entriesBefore = JSON.stringify(ledger.entries);
  const summary = ingestEvents(ledger, fx.events);

  const expectedGapEvents = fx.events.filter((e) => e.expect === "gap");
  const expectedPostedEvents = fx.events.filter((e) => e.expect === "posted");
  assert.equal(summary.schema, "erp-posting-gap-ingest/v1");
  assert.equal(summary.total, fx.events.length);
  assert.equal(summary.gapCount, expectedGapEvents.length);
  assert.equal(summary.postedCount, expectedPostedEvents.length);
  assert.equal(summary.gapCount + summary.postedCount, fx.events.length, "每条事件都要有归宿，不静默丢弃");
  assert.equal(ledger.postingGaps.length, expectedGapEvents.length);
  assert.equal(ledger.events.length, fx.events.length);
  assert.equal(ledger.entries.length, fx.ledger.entries.length + expectedPostedEvents.length);

  // 既有分录不被改写；新增分录全部来自已匹配事件。
  assert.equal(JSON.stringify(ledger.entries.slice(0, fx.ledger.entries.length)), entriesBefore);
  for (const event of expectedPostedEvents) {
    const entry = ledger.entries.find((e) => e.eventId === event.id);
    assert.ok(entry, `已匹配事件 ${event.id} 应生成分录`);
    assert.equal(entry.balanced, true);
    assert.equal(entry.debitTotal, entry.creditTotal);
    assert.equal(entry.debitTotal, event.amount);
  }

  const list = listPostingGaps(ledger);
  assert.equal(list.schema, "erp-posting-gaps/v1");
  assert.equal(list.gapCount, expectedGapEvents.length);
  for (const event of expectedGapEvents) {
    const gap = list.gaps.find((g) => g.eventId === event.id);
    assert.ok(gap, `未匹配事件 ${event.id} 应出现在待补清单`);
    assert.equal(gap.action, event.action);
    assert.equal(gap.amount, event.amount);
    assert.equal(gap.status, "open");
    assert.equal(gap.reason, GAP_REASON_NO_MATCHING_RULE);
    assert.equal(gap.hasJournalEntry, false, `待补事件 ${event.id} 不得生成任何分录`);
    assert.equal(ledger.entries.some((e) => e.eventId === event.id), false);
    const record = ledger.events.find((e) => e.id === event.id);
    assert.equal(record.status, "pending_rule");
    assert.equal(record.entryId, null);
    assert.equal(record.gapId, gap.id);
    assert.ok(Array.isArray(gap.candidateRules));
    if (event.expect_candidate_rule_id) {
      assert.ok(gap.waitingFor.includes(event.expect_candidate_rule_id));
      assert.ok(gap.candidateRules.some((r) => r.id === event.expect_candidate_rule_id));
    } else {
      assert.deepEqual(gap.waitingFor, []);
    }
  }
  // 草稿规则不参与过账：inventory.outbound 只有 draft 规则 → 挂待补而非硬过账。
  const outboundGap = list.gaps.find((g) => g.action === "inventory.outbound");
  assert.ok(outboundGap);
  assert.equal(outboundGap.waitingFor[0], "rule-crossborder-inventory-outbound-draft");
  // 跨模板 active 规则不匹配当前租户模板 → inventory.inbound 仍挂待补，不挑别的模板科目。
  const inboundGap = list.gaps.find((g) => g.action === "inventory.inbound");
  assert.ok(inboundGap);
  assert.deepEqual(inboundGap.waitingFor, []);
});

test("acc-erp-6 负例：仅含未匹配事件的事件流不改动账本分录，待补条数随事件数精确增加", () => {
  const ledger = freshLedger();
  const entriesBefore = JSON.stringify(ledger.entries);
  const gapEvents = fixture().events.filter((e) => e.expect === "gap");
  for (const event of gapEvents) {
    const result = ingestEvent(ledger, event);
    assert.equal(result.status, "pending_rule");
    assert.equal(result.entry, null);
  }
  assert.equal(ledger.postingGaps.length, gapEvents.length);
  assert.equal(ledger.entries.length, fixture().ledger.entries.length);
  assert.equal(JSON.stringify(ledger.entries), entriesBefore, "未匹配事件不得生成或改写任何分录");
  assert.equal(listPostingGaps(ledger).gapCount, gapEvents.length);
  assert.equal(listPostingGaps(ledger).gaps.every((g) => g.hasJournalEntry === false), true);
});

test("匹配 active 规则的事件经唯一落账门生成平衡分录；草稿/跨模板/未知动作不硬过账", () => {
  const ledger = freshLedger();
  const result = ingestEvent(ledger, {
    id: "EVT-CONTROL-1",
    action: "下单",
    amount: "120.00",
    occurredAt: "2026-12-20",
    ref: "SO-1",
  });
  assert.equal(result.status, "posted");
  assert.equal(result.gap, null);
  assert.equal(result.entry.id, "JE-EVT-CONTROL-1");
  assert.equal(result.entry.balanced, true);
  assert.equal(result.entry.debitTotal, "120.00");
  assert.equal(result.entry.creditTotal, "120.00");
  assert.deepEqual(
    result.entry.lines.map((l) => [l.accountCode, l.direction, l.amount]),
    [
      ["X-0005", "debit", "120.00"],
      ["X-0001", "credit", "120.00"],
    ],
  );
  assert.equal(ledger.postingGaps.length, 0);

  // 未知动作进入事件流：不抛错丢弃，挂待补等规则。
  const unknown = ingestEvent(ledger, {
    id: "EVT-CONTROL-2",
    action: "inventory.adjust",
    amount: "12.00",
    occurredAt: "2026-12-21",
  });
  assert.equal(unknown.status, "pending_rule");
  assert.equal(unknown.gap.action, "inventory.adjust");
  assert.equal(ledger.entries.length, fixture().ledger.entries.length + 1);
});

test("acc-erp-7 确认候选规则：按规则生成复式分录、离开待补清单、借贷相等", () => {
  const fx = fixture();
  const ledger = structuredClone(fx.ledger);
  ingestEvents(ledger, fx.events);
  const plan = fx.confirm_plan;
  const initialEntriesJson = JSON.stringify(ledger.entries);
  const initialEntryCount = ledger.entries.length;
  const gapsBefore = listPostingGaps(ledger);
  assert.ok(gapsBefore.gaps.some((g) => g.id === plan.gap_id));

  const result = confirmGapRule(ledger, plan.gap_id, plan.rule_id);
  assert.equal(result.schema, "erp-posting-gap-confirm/v1");
  assert.equal(result.gapId, plan.gap_id);
  assert.equal(result.eventId, plan.event_id);
  assert.equal(result.ruleId, plan.rule_id);
  assert.equal(result.ruleStatus, "active");
  assert.equal(result.gapRemoved, true);
  assert.equal(result.remainingGapCount, gapsBefore.gapCount - 1);
  assert.equal(ledger.entries.length, initialEntryCount + 1);
  assert.equal(ledger.postingGaps.length, gapsBefore.gapCount - 1);
  assert.ok(!ledger.postingGaps.some((g) => g.id === plan.gap_id), "事件应离开待补清单");

  const entry = result.entry;
  assert.equal(entry.eventId, plan.event_id);
  assert.equal(entry.ruleId, plan.rule_id);
  assert.equal(entry.lines.length, 2);
  assert.equal(entry.debitTotal, plan.expected.amount);
  assert.equal(entry.creditTotal, plan.expected.amount);
  assert.equal(entry.balanced, true);
  assert.equal(entry.debitTotal, entry.creditTotal, "借贷相等");
  assert.deepEqual(entry.lines, [
    {
      accountCode: plan.expected.debit_account,
      direction: "debit",
      amount: plan.expected.amount,
      currency: plan.expected.currency,
    },
    {
      accountCode: plan.expected.credit_account,
      direction: "credit",
      amount: plan.expected.amount,
      currency: plan.expected.currency,
    },
  ]);
  // 既有分录 append-only 不改写，新分录历史值保留在末尾。
  assert.equal(JSON.stringify(ledger.entries.slice(0, initialEntryCount)), initialEntriesJson);

  const record = ledger.events.find((e) => e.id === plan.event_id);
  assert.equal(record.status, "posted");
  assert.equal(record.entryId, entry.id);
  assert.equal(record.ruleId, plan.rule_id);
  const rule = ledger.postingRules.find((r) => r.id === plan.rule_id);
  assert.equal(rule.status, "active");

  const gapsAfter = listPostingGaps(ledger);
  assert.equal(gapsAfter.gapCount, gapsBefore.gapCount - 1);
  assert.ok(gapsAfter.gaps.every((g) => g.id !== plan.gap_id));
  assert.ok(gapsAfter.gaps.every((g) => g.hasJournalEntry === false));
  for (const gapId of result.remainingGapIds) {
    assert.ok(gapsAfter.gaps.some((g) => g.id === gapId));
  }

  // 确认后的规则对未来同动作事件生效（active），且不重写历史分录。
  const next = ingestEvent(ledger, {
    id: "EVT-AFTER-CONFIRM",
    action: "inventory.outbound",
    amount: "10.00",
    occurredAt: "2026-12-26",
  });
  assert.equal(next.status, "posted");
  assert.equal(next.entry.lines[0].accountCode, plan.expected.debit_account);
  assert.equal(next.entry.lines[1].accountCode, plan.expected.credit_account);
});

test("acc-erp-7 借贷平衡由唯一落账门强制：不平衡分录整笔拒绝、账本不变", () => {
  const fx = fixture();
  const ledger = structuredClone(fx.ledger);
  ingestEvents(ledger, fx.events);
  const entriesBefore = JSON.stringify(ledger.entries);
  const gapsBefore = JSON.stringify(ledger.postingGaps);

  assert.throws(
    () => appendJournalEntry(ledger, fx.unbalanced_negative.entry),
    (err) => {
      assert.ok(err instanceof ErpPostingGapError);
      assert.equal(err.code, "UNBALANCED_ENTRY");
      assert.equal(err.detail.entryId, "ACME-JE-UNBALANCED");
      assert.equal(err.detail.debitTotal, "100.00");
      assert.equal(err.detail.creditTotal, "90.00");
      assert.match(err.message, /借贷不平衡/);
      assert.match(err.message, /数据库约束拒绝整笔分录/);
      return true;
    },
  );
  assert.equal(JSON.stringify(ledger.entries), entriesBefore, "不平衡分录被拒后账本分录逐字节不变");
  assert.equal(JSON.stringify(ledger.postingGaps), gapsBefore, "不平衡分录被拒后待补清单不变");
  assert.equal(ledger.entries.some((e) => e.id === "ACME-JE-UNBALANCED"), false);

  // 重复 entry id 被拒（append-only，不重写既有分录）。
  const existing = ledger.entries[0];
  expectCode(() => appendJournalEntry(ledger, structuredClone(existing)), "DUPLICATE_ENTRY_ID");
  assert.equal(JSON.stringify(ledger.entries), entriesBefore);

  // 混合币种 / 非法方向 / 非正金额 / 缺行 fail-closed，不改账本。
  expectCode(
    () =>
      appendJournalEntry(ledger, {
        id: "JE-MIXED",
        date: "2026-12-25",
        memo: "混合币种负例",
        lines: [
          { accountCode: "X-0005", direction: "debit", amount: "10.00", currency: "CNY" },
          { accountCode: "X-0001", direction: "credit", amount: "10.00", currency: "USD" },
        ],
      }),
    "ENTRY_CURRENCY_MIXED",
  );
  expectCode(
    () =>
      appendJournalEntry(ledger, {
        id: "JE-BAD-DIRECTION",
        date: "2026-12-25",
        memo: "方向负例",
        lines: [
          { accountCode: "X-0005", direction: "debit", amount: "10.00", currency: "CNY" },
          { accountCode: "X-0001", direction: "sideways", amount: "10.00", currency: "CNY" },
        ],
      }),
    "INVALID_DIRECTION",
  );
  expectCode(
    () =>
      appendJournalEntry(ledger, {
        id: "JE-ZERO",
        date: "2026-12-25",
        memo: "零金额负例",
        lines: [
          { accountCode: "X-0005", direction: "debit", amount: "0", currency: "CNY" },
          { accountCode: "X-0001", direction: "credit", amount: "0", currency: "CNY" },
        ],
      }),
    "INVALID_AMOUNT",
  );
  expectCode(
    () => appendJournalEntry(ledger, { id: "JE-EMPTY", date: "2026-12-25", memo: "缺行", lines: [] }),
    "INVALID_ENTRY",
  );
  assert.equal(JSON.stringify(ledger.entries), entriesBefore);
});

test("待补确认失败路径 fail-closed：未知条目/未知规则/已退役/动作或模板不匹配都保留待补条目且账本不变", () => {
  const fx = fixture();
  const ledger = structuredClone(fx.ledger);
  ingestEvents(ledger, fx.events);
  const snapshot = JSON.stringify(ledger);

  expectCode(() => confirmGapRule(ledger, "gap:NOT-EXIST", "rule-crossborder-inventory-outbound-draft"), "GAP_NOT_FOUND");
  assert.equal(JSON.stringify(ledger), snapshot);

  expectCode(() => confirmGapRule(ledger, "gap:EVT-ACME-0003", "rule-not-exist"), "RULE_NOT_FOUND");
  assert.equal(JSON.stringify(ledger), snapshot);

  // 动作不匹配：用 order.placed 规则确认 inventory.outbound 待补。
  expectCode(() => confirmGapRule(ledger, "gap:EVT-ACME-0003", "rule-crossborder-order-placed-v1"), "RULE_ACTION_MISMATCH");
  assert.equal(JSON.stringify(ledger), snapshot);

  // 模板不匹配：餐饮模板 active 规则不能确认跨境租户待补。
  expectCode(
    () => confirmGapRule(ledger, "gap:EVT-ACME-0002", "rule-restaurant-inventory-inbound-active"),
    "RULE_TEMPLATE_MISMATCH",
  );
  assert.equal(JSON.stringify(ledger), snapshot);

  // 已退役规则不能确认。
  ledger.postingRules.push({
    id: "rule-retired",
    template: "crossborder",
    action: "inventory.outbound",
    debit: "X-0002",
    credit: "X-0007",
    memo: "已退役规则",
    status: "retired",
  });
  const withRetired = JSON.stringify(ledger);
  expectCode(() => confirmGapRule(ledger, "gap:EVT-ACME-0003", "rule-retired"), "RULE_RETIRED");
  assert.equal(JSON.stringify(ledger), withRetired);

  // 缺科目规则不能确认（不猜科目过账）。
  expectCode(
    () => confirmGapRule(ledger, "gap:EVT-ACME-0003", { id: "rule-bad", debit: "X-0002", credit: "" }),
    "INVALID_POSTING_RULE",
  );
  assert.equal(JSON.stringify(ledger), withRetired);
  assert.ok(ledger.postingGaps.some((g) => g.id === "gap:EVT-ACME-0003"));
  assert.equal(ledger.entries.some((e) => e.eventId === "EVT-ACME-0003"), false);
});

test("确认后重复确认/重复投递同一事件 fail-closed：同一事件最多过账一次", () => {
  const fx = fixture();
  const ledger = structuredClone(fx.ledger);
  ingestEvents(ledger, fx.events);
  const plan = fx.confirm_plan;
  confirmGapRule(ledger, plan.gap_id, plan.rule_id);
  const entriesAfter = JSON.stringify(ledger.entries);
  const eventsAfter = JSON.stringify(ledger.events);

  expectCode(() => confirmGapRule(ledger, plan.gap_id, plan.rule_id), "GAP_NOT_FOUND");
  assert.equal(JSON.stringify(ledger.entries), entriesAfter);
  assert.equal(JSON.stringify(ledger.events), eventsAfter);

  const confirmedEvent = fx.events.find((e) => e.id === plan.event_id);
  expectCode(() => ingestEvent(ledger, confirmedEvent), "DUPLICATE_EVENT_ID");
  assert.equal(JSON.stringify(ledger.entries), entriesAfter);

  // 列表里不再出现该事件，且没有第二条对应分录。
  assert.ok(!listPostingGaps(ledger).gaps.some((g) => g.id === plan.gap_id));
  assert.equal(ledger.entries.filter((e) => e.eventId === plan.event_id).length, 1);
});

test("内联候选规则对象可直接确认并登记为 active；多条生效规则歧义与非法事件 fail-closed", () => {
  const fx = fixture();
  const ledger = structuredClone(fx.ledger);
  ingestEvents(ledger, fx.events);
  const result = confirmGapRule(ledger, "gap:EVT-ACME-0002", {
    id: "rule-inline-inbound",
    action: "inventory.inbound",
    debit: "X-0007",
    credit: "X-0008",
    memo: "入库：商品库存 / 供应商应付",
  });
  assert.equal(result.ruleId, "rule-inline-inbound");
  assert.equal(result.entry.debitTotal, "80.00");
  assert.equal(result.entry.creditTotal, "80.00");
  assert.equal(ledger.entries.some((e) => e.eventId === "EVT-ACME-0002"), true);
  assert.equal(ledger.postingRules.find((r) => r.id === "rule-inline-inbound").status, "active");

  // 两条 active 同动作同模板规则 → 拒绝猜规则，不静默过账。
  const ambiguous = freshLedger();
  ambiguous.postingRules.push({
    id: "rule-crossborder-order-placed-v2",
    template: "crossborder",
    action: "order.placed",
    debit: "X-0005",
    credit: "X-0001",
    memo: "重复生效规则",
    status: "active",
    version: "2.0.0",
  });
  const entriesBefore = JSON.stringify(ambiguous.entries);
  expectCode(
    () => ingestEvent(ambiguous, { id: "EVT-AMB", action: "order.placed", amount: "1.00", occurredAt: "2026-12-20" }),
    "AMBIGUOUS_POSTING_RULE",
  );
  assert.equal(JSON.stringify(ambiguous.entries), entriesBefore);
  assert.equal(ambiguous.events.length, 0);
  assert.equal(ambiguous.postingGaps.length, 0);

  // 非法事件 fail-closed（不静默丢弃、不挂待补）。
  const bad = freshLedger();
  expectCode(
    () => ingestEvent(bad, { id: "EVT-BAD-AMOUNT", action: "order.placed", amount: "-5", occurredAt: "2026-12-20" }),
    "INVALID_AMOUNT",
  );
  expectCode(
    () => ingestEvent(bad, { id: "EVT-BAD-ACTION", amount: "5", occurredAt: "2026-12-20" }),
    "INVALID_EVENT",
  );
  expectCode(
    () => ingestEvent(bad, { id: "EVT-BAD-DATE", action: "order.placed", amount: "5" }),
    "INVALID_EVENT",
  );
  assert.equal(bad.events.length, 0);
  assert.equal(bad.postingGaps.length, 0);

  // 批次内重复事件 id 在变更前整体拒绝。
  const batch = freshLedger();
  const snapshot = JSON.stringify(batch);
  expectCode(
    () =>
      ingestEvents(batch, [
        { id: "DUP", action: "order.placed", amount: "1.00", occurredAt: "2026-12-20" },
        { id: "DUP", action: "order.placed", amount: "2.00", occurredAt: "2026-12-21" },
      ]),
    "DUPLICATE_EVENT_ID",
  );
  assert.equal(JSON.stringify(batch), snapshot);
});

test("待补清单摘要与金额精度：空清单 0 条、微元无损格式化", () => {
  const ledger = freshLedger();
  assert.equal(listPostingGaps(ledger).gapCount, 0);
  assert.match(listPostingGaps(ledger).summary, /待补清单 0 条/);
  assert.equal(formatAmount(0n), "0.00");
  assert.equal(formatAmount(45_500_000n), "45.50");
  assert.equal(formatAmount(-60_000_000n), "-60.00");
});