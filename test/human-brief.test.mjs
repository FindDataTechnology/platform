import test from "node:test";
import assert from "node:assert/strict";
import {
  HUMAN_BRIEF_ERROR_CODES as C,
  applyHumanBriefAction,
  deriveNeedsHuman,
  filterHumanBriefs,
  humanBriefCounts,
  humanBriefLoad,
  summarizeHumanBrief,
  validateHumanBrief,
} from "../lib/human-brief.js";

const NOW = Date.parse("2026-12-27T08:00:00.000Z");

function baseBrief(overrides = {}) {
  return {
    schema: "human-brief/1",
    briefId: "brief-001",
    dedupeKey: "contract-102-expiry",
    kind: "decision",
    title: "合同 #C-102 下月到期，建议续签但账期要改",
    summary: ["原合同 2027-01-31 到期，客户已口头同意续签。", "对方要求账期从 30 天改为 45 天。"],
    whyMe: "续签条款变更需要你拍板，金额超过 50 万。",
    source: { type: "topic", id: "topic-contract-102" },
    evidence: [{ kind: "excerpt", ref: "doc-889#L12", label: "客户邮件" }],
    asks: {
      what: "decide",
      deadline: "2026-12-29T12:00:00.000Z",
      options: [
        { id: "renew", label: "按 45 天账期续签" },
        { id: "reject", label: "不续签" },
      ],
    },
    priority: "high",
    urgencyReason: "合同到期前 5 天必须给出答复",
    estSeconds: 120,
    recipient: { owner: "boss@example.com", watchers: [] },
    producedBy: { agent: "contract-scout", runId: "run-1" },
    producedAt: "2026-12-27T07:00:00.000Z",
    ...overrides,
  };
}

test("valid human-brief/1 passes and normalizes defaults", () => {
  const v = validateHumanBrief(baseBrief(), { now: NOW });
  assert.equal(v.ok, true, JSON.stringify(v.errors));
  assert.equal(v.errors.length, 0);
  assert.equal(v.brief.needsHuman, true);
  assert.equal(v.brief.version, 1);
  assert.equal(v.brief.state, "delivered");
  assert.equal(v.brief.schema, "human-brief/1");
  assert.equal(v.brief.priority, "high");
  assert.equal(v.brief.supersedes, null);
  // needsHuman 也可由 asks.what 推导（read/none → false）
  assert.equal(deriveNeedsHuman("decide"), true);
  assert.equal(deriveNeedsHuman("do"), true);
  assert.equal(deriveNeedsHuman("reply"), true);
  assert.equal(deriveNeedsHuman("read"), false);
  assert.equal(deriveNeedsHuman("none"), false);

  const info = validateHumanBrief(
    baseBrief({ kind: "report", asks: { what: "none" }, priority: "normal", urgencyReason: undefined }),
    { now: NOW },
  );
  assert.equal(info.ok, true, JSON.stringify(info.errors));
  assert.equal(info.brief.needsHuman, false);
});

test("validate rejects each contract gate with the designed error code", () => {
  const cases = [
    [{ briefId: "" }, C.BRIEF_FIELD_MISSING],
    [{ kind: "urgent" }, C.UNKNOWN_KIND],
    [{ title: "通知" }, C.TITLE_NOT_A_CLAIM],
    [{ summary: [] }, C.BRIEF_FIELD_MISSING],
    [{ summary: ["x".repeat(281)] }, C.SUMMARY_TOO_LONG],
    [{ summary: ["1", "2", "3", "4"] }, C.SUMMARY_TOO_LONG],
    [{ whyMe: " " }, C.BRIEF_FIELD_MISSING],
    [{ source: { type: "topic" } }, C.WRITEBACK_TARGET_MISSING],
    [{ evidence: [] }, C.NO_EVIDENCE],
    [{ evidence: [{}] }, C.NO_EVIDENCE],
    [{ asks: { what: "decide" } }, C.DECISION_OPTIONS_MISSING],
    [{ needsHuman: false }, C.NEEDS_HUMAN_MISMATCH],
    [{ priority: "high", urgencyReason: "" }, C.URGENT_REQUIRES_REASON],
    [{ estSeconds: 900 }, C.ITEM_TOO_HEAVY],
    [{ estSeconds: 0 }, C.BRIEF_FIELD_MISSING],
    [{ recipient: { owner: "" } }, C.RECIPIENT_MISSING],
    [{ producedBy: {} }, C.BRIEF_FIELD_MISSING],
    [{ expiresAt: "2026-12-01T00:00:00.000Z" }, C.EXPIRED_ALREADY],
  ];
  for (const [patch, code] of cases) {
    const v = validateHumanBrief(baseBrief(patch), { now: NOW });
    assert.equal(v.ok, false, `expected fail for ${JSON.stringify(patch)}`);
    assert.ok(
      v.errors.some((e) => e.code === code),
      `expected code ${code} for ${JSON.stringify(patch)}; got ${JSON.stringify(v.errors)}`,
    );
  }
});

test("state machine: seen → read → decide, with resolution and history", () => {
  const brief = validateHumanBrief(baseBrief(), { now: NOW }).brief;
  let r = applyHumanBriefAction(brief, { action: "seen" }, { now: NOW + 1000, actor: "u1" });
  assert.equal(r.ok, true);
  assert.equal(r.brief.state, "seen");
  assert.equal(r.brief.history.length, 1);

  r = applyHumanBriefAction(r.brief, { action: "read" }, { now: NOW + 2000, actor: "u1" });
  assert.equal(r.brief.state, "read");

  r = applyHumanBriefAction(r.brief, { action: "decide", option: "renew" }, { now: NOW + 3000, actor: "u1" });
  assert.equal(r.ok, true);
  assert.equal(r.brief.state, "decided");
  assert.equal(r.brief.resolution.option, "renew");
  assert.equal(r.brief.resolution.by, "u1");

  // 终态后不能再动作
  const again = applyHumanBriefAction(r.brief, { action: "dismiss", reason: "later" }, { now: NOW + 4000 });
  assert.equal(again.ok, false);
  assert.equal(again.errors[0].code, C.BAD_STATE_TRANSITION);
});

test("state machine: option/reply/dismiss/snooze/delegate/ask_back guards", () => {
  const brief = validateHumanBrief(baseBrief(), { now: NOW }).brief;

  let r = applyHumanBriefAction(brief, { action: "decide", option: "bogus" }, { now: NOW });
  assert.equal(r.errors[0].code, C.OPTION_INVALID);

  r = applyHumanBriefAction(brief, { action: "reply" }, { now: NOW });
  assert.equal(r.errors[0].code, C.ACTION_FIELD_MISSING);

  r = applyHumanBriefAction(brief, { action: "dismiss", reason: "no-thanks" }, { now: NOW });
  assert.equal(r.errors[0].code, C.ACTION_FIELD_MISSING);

  r = applyHumanBriefAction(brief, { action: "snooze" }, { now: NOW });
  assert.equal(r.errors[0].code, C.ACTION_FIELD_MISSING);

  r = applyHumanBriefAction(brief, { action: "snooze", until: "2026-12-27T07:00:00.000Z" }, { now: NOW });
  assert.equal(r.errors[0].code, C.ACTION_FIELD_MISSING);

  r = applyHumanBriefAction(brief, { action: "snooze", until: "2026-12-28T08:00:00.000Z" }, { now: NOW });
  assert.equal(r.ok, true);
  assert.equal(r.brief.state, "snoozed");
  // snoozed 属于打开态，仍可 decide
  const decided = applyHumanBriefAction(r.brief, { action: "decide", option: "reject" }, { now: NOW + 10 });
  assert.equal(decided.ok, true);
  assert.equal(decided.brief.state, "decided");

  r = applyHumanBriefAction(brief, { action: "delegate", to: "deputy@example.com" }, { now: NOW });
  assert.equal(r.ok, true);
  assert.equal(r.brief.recipient.owner, "deputy@example.com");
  assert.equal(r.brief.state, "delivered");
  assert.equal(r.brief.delegations.at(-1).to, "deputy@example.com");

  r = applyHumanBriefAction(brief, { action: "ask_back", text: "账期为什么改？" }, { now: NOW });
  assert.equal(r.ok, true);
  assert.equal(r.brief.state, "read");
  assert.equal(r.brief.askBacks.length, 1);

  r = applyHumanBriefAction(brief, { action: "reply", text: "已确认，可续签" }, { now: NOW });
  assert.equal(r.ok, true);
  assert.equal(r.brief.state, "replied");
  assert.equal(r.brief.resolution.text, "已确认，可续签");

  r = applyHumanBriefAction(brief, { action: "dismiss", reason: "too_deep" }, { now: NOW });
  assert.equal(r.ok, true);
  assert.equal(r.brief.state, "dismissed");
  assert.equal(r.brief.resolution.reason, "too_deep");

  r = applyHumanBriefAction(brief, { action: "do", note: "已核对原件" }, { now: NOW });
  assert.equal(r.ok, true);
  assert.equal(r.brief.state, "acted");

  r = applyHumanBriefAction(brief, { action: "nonsense" }, { now: NOW });
  assert.equal(r.errors[0].code, C.UNKNOWN_ACTION);
});

test("filter/search, counts and daily budget load", () => {
  const a = validateHumanBrief(baseBrief(), { now: NOW }).brief;
  const b = validateHumanBrief(
    baseBrief({
      briefId: "brief-002",
      dedupeKey: "k2",
      kind: "report",
      title: "本周内容数据：播放量上涨 18%",
      summary: ["本周内容播放量上涨 18%。"],
      whyMe: "你是内容负责人，需要知道本周表现。",
      asks: { what: "read" },
      priority: "low",
      urgencyReason: undefined,
      recipient: { owner: "other@example.com" },
      estSeconds: 60,
    }),
    { now: NOW },
  ).brief;
  const c = validateHumanBrief(
    baseBrief({
      briefId: "brief-003",
      dedupeKey: "k3",
      kind: "task",
      title: "请把发票寄给财务",
      summary: ["报销发票已收到，请寄给财务。", "纸质件需在周五前寄出。"],
      whyMe: "你是报销人，需要你寄出纸质发票。",
      asks: { what: "do" },
      priority: "normal",
      urgencyReason: undefined,
      recipient: { owner: "boss@example.com" },
      estSeconds: 200,
    }),
    { now: NOW },
  ).brief;
  c.state = "decided";
  const all = [a, b, c];

  assert.equal(filterHumanBriefs(all, { q: "合同" }).length, 1);
  assert.equal(filterHumanBriefs(all, { q: "合同" })[0].briefId, "brief-001");
  assert.equal(filterHumanBriefs(all, { needsHuman: true }).length, 2);
  assert.equal(filterHumanBriefs(all, { owner: "boss@example.com" }).length, 2);
  assert.equal(filterHumanBriefs(all, { includeClosed: false }).length, 2);
  assert.equal(filterHumanBriefs(all, { state: "decided" }).length, 1);
  assert.equal(filterHumanBriefs(all, { kind: "report" }).length, 1);

  const counts = humanBriefCounts(all, { now: NOW });
  assert.equal(counts.total, 3);
  assert.equal(counts.open, 2);
  assert.equal(counts.needsHuman, 1); // 只统计打开中的条目（c 已 decided）
  assert.equal(counts.byState.decided, 1);

  const load = humanBriefLoad(all, { now: NOW, dailyBudgetMinutes: 3 });
  assert.equal(load.openCount, 2);
  assert.equal(load.openSeconds, 180);
  assert.equal(load.overBudget, false);
  const tight = humanBriefLoad(all, { now: NOW, dailyBudgetMinutes: 2 });
  assert.equal(tight.overBudget, true);

  const summary = summarizeHumanBrief(a, { now: NOW });
  assert.equal(summary.briefId, "brief-001");
  assert.equal(summary.needsHuman, true);
  assert.equal(summary.expired, false);
});