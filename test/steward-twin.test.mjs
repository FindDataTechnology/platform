// facet-steward-team 1.6 — steward digital-twin brain: cross-session memory
// recall with citations + 「未采集」 honesty, and the three-state personal
// mandate verdict (unconfigured domain → advise / act-notify → execute+notify
// / out-of-authority → denied + audit).
//
// Pure contract tests: no DB, no server. Every gate is exercised on a real
// negative input (empty/stale profile field, unknown topic, non-revocable
// action, destructive risk, cost without ceiling, quota exhausted, expired
// mandate, out-of-scope disclosure/read, malformed mandate) so the refusals
// can actually fire red — not just pass on happy data.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  AUDIT_KIND,
  AUDIT_LEDGER,
  DENIAL_REASONS,
  FIELD_LABELS,
  MANDATE_CONTRACT,
  NOTIFICATION_CHANNEL,
  UNCOLLECTED,
  decideByMandate,
  recallProfile,
  recallTokens,
} from "../lib/steward-twin.js";

// Shapes follow the existing read faces:
//   - profile:   server/steward-profile.js { goals, constraints, pains, assets, note }
//   - mandate:   lib/personal-mandate.js   { version: 2, domains: { ops: {...} } }
const PROFILE = {
  goals: ["把寻数科技做到 10 家付费客户"],
  constraints: ["不接需要驻场超过 2 天的项目", "代码优先于文档"],
  pains: [],
  assets: ["已有 3 个开源模板"],
  note: "当前聚焦企业数据检索",
};

const PREFERENCES = [
  { id: "pref_lang", topic: "回复语言", value: "中文" },
  { id: "pref_budget", topic: "预算", value: "每月模型预算 5000 元" },
  "每周一早上看周报",
];

const DECISIONS = [
  { id: "dec_001", question: "是否把晨报团队加岗到内容部？", choice: "驳回", decidedAt: 1797660000000 },
  { id: "dec_002", summary: "团队模板统一走官方 starter 序列", decidedAt: 1797650000000 },
];

const MEMORIES = [
  { id: "page_review_51", title: "W51 复盘", text: "数据标注团队下周试点", as_of: "2026-12-15" },
];

function actNotifyMandate(overrides = {}) {
  return {
    version: 2,
    domains: {
      ops: {
        mode: "act-notify",
        limits: { count: 5, amount: 1000 },
        ...overrides,
      },
    },
  };
}

describe("recallProfile — 全景记忆召回并引用", () => {
  it("recalls constraints by field keyword and quotes each with a citable reference", () => {
    const r = recallProfile({ query: "我有哪些约束？", profile: PROFILE });
    assert.equal(r.ok, true);
    assert.equal(r.query, "我有哪些约束？");
    assert.equal(r.recalled.length, 2);
    assert.deepEqual(
      r.recalled.map((x) => x.citation),
      ["business-profile#constraints[0]", "business-profile#constraints[1]"],
    );
    assert.deepEqual(r.citations, [
      "business-profile#constraints[0]",
      "business-profile#constraints[1]",
    ]);
    const first = r.recalled[0];
    assert.equal(first.kind, "constraint");
    assert.equal(first.field, "constraints");
    assert.equal(first.text, "不接需要驻场超过 2 天的项目");
    assert.deepEqual(first.source, { store: "business-profile", field: "constraints", index: 0 });
    assert.match(r.answer, /不接需要驻场超过 2 天的项目/);
    assert.match(r.answer, /business-profile#constraints\[0\]/);
    assert.match(r.answer, /无需重复询问/);
    assert.equal(r.askAgain, false);
    assert.deepEqual(r.missing, []);
    assert.equal(r.uncollected, false);
    assert.equal(r.complete, true);
  });

  it("recalls historical decisions across sessions and quotes the decision text + citation", () => {
    const r = recallProfile({ query: "我之前定过什么决定？", decisions: DECISIONS });
    assert.equal(r.ok, true);
    assert.equal(r.recalled.length, 2);
    const d1 = r.recalled.find((x) => x.id === "dec_001");
    assert.ok(d1);
    assert.equal(d1.kind, "decision");
    assert.equal(d1.text, "是否把晨报团队加岗到内容部？ → 驳回");
    assert.equal(d1.choice, "驳回");
    assert.equal(d1.as_of, 1797660000000);
    assert.equal(d1.citation, "decisions#dec_001");
    assert.match(r.answer, /驳回/);
    assert.match(r.answer, /引用：decisions#dec_001/);
    assert.equal(r.askAgain, false);
    assert.deepEqual(r.missing, []);
  });

  it("recalls preferences by topic tokens even when the query names no field keyword", () => {
    const r = recallProfile({ query: "我的预算大概是多少？", preferences: PREFERENCES });
    assert.equal(r.ok, true);
    assert.equal(r.recalled.length, 1);
    const p = r.recalled[0];
    assert.equal(p.kind, "preference");
    assert.equal(p.text, "预算：每月模型预算 5000 元");
    assert.equal(p.citation, "preferences#pref_budget");
    assert.match(r.answer, /5000 元/);
    assert.match(r.answer, /preferences#pref_budget/);
    assert.deepEqual(r.missing, []);
  });

  it("recalls 永忆 memory pages with their page id as citation and as_of", () => {
    const r = recallProfile({ query: "数据标注团队的试点进展", memories: MEMORIES });
    assert.equal(r.ok, true);
    assert.equal(r.recalled.length, 1);
    const m = r.recalled[0];
    assert.equal(m.kind, "memory");
    assert.equal(m.citation, "yongyi#page_review_51");
    assert.equal(m.title, "W51 复盘");
    assert.equal(m.as_of, "2026-12-15");
    assert.match(m.text, /数据标注团队下周试点/);
    assert.match(r.answer, /yongyi#page_review_51/);
  });

  it("returns a whole-profile snapshot when no query is given and cites every section", () => {
    const r = recallProfile({
      profile: PROFILE,
      preferences: PREFERENCES,
      decisions: DECISIONS,
      memories: MEMORIES,
    });
    assert.equal(r.ok, true);
    assert.equal(r.query, null);
    assert.ok(r.recalled.some((x) => x.citation === "business-profile#goals[0]"));
    assert.ok(r.recalled.some((x) => x.citation === "business-profile#note"));
    assert.ok(r.recalled.some((x) => x.citation === "preferences#pref_lang"));
    assert.ok(r.recalled.some((x) => x.citation === "decisions#dec_002"));
    assert.ok(r.recalled.some((x) => x.citation === "yongyi#page_review_51"));
    // pains is empty → marked 未采集, never silently omitted
    assert.deepEqual(r.missing, [
      { field: "pains", label: FIELD_LABELS.pains, status: UNCOLLECTED },
    ]);
    assert.match(r.answer, /未采集/);
    assert.match(r.answer, /\[痛点\] 未采集/);
    assert.equal(r.askAgain, false);
  });

  it("treats a 全景 question as a whole-profile snapshot too", () => {
    const r = recallProfile({ query: "给我看看记忆全景", profile: { goals: ["一个目标"] } });
    assert.equal(r.ok, true);
    assert.ok(r.recalled.some((x) => x.citation === "business-profile#goals[0]"));
    assert.ok(r.missing.some((m) => m.field === "constraints" && m.status === UNCOLLECTED));
  });

  it("accepts a plain { topic: value } preferences map and string decision/memory rows", () => {
    const r = recallProfile({
      query: "我的偏好、历史决定和记忆",
      preferences: { 回复语言: "中文", 周报: "周一早上" },
      decisions: ["去年决定不做外包"],
      memories: ["曾经复盘过模型成本"],
    });
    assert.equal(r.ok, true);
    assert.ok(r.recalled.some((x) => x.text === "回复语言：中文" && x.citation === "preferences#0"));
    assert.ok(r.recalled.some((x) => x.citation === "decisions#0"));
    assert.ok(r.recalled.some((x) => x.citation === "yongyi#0"));
    assert.deepEqual(r.missing, []);
  });

  it("recallTokens drops stopwords and yields CJK bigrams + ASCII words", () => {
    const tokens = recallTokens("我的约束是什么 goal");
    assert.ok(tokens.has("约束"));
    assert.ok(tokens.has("goal"));
    assert.ok(!tokens.has("什么"));
    assert.ok(!tokens.has("我的"));
  });
});

describe("recallProfile — 缺项标「未采集」不臆测", () => {
  it("marks an uncollected asked field as 未采集 with no invented content", () => {
    const r = recallProfile({
      query: "我的约束是什么",
      profile: { goals: ["年营收 500 万"], constraints: [] },
    });
    assert.equal(r.ok, true);
    assert.deepEqual(r.recalled, []);
    assert.deepEqual(r.citations, []);
    assert.equal(r.missing.length, 1);
    assert.equal(r.missing[0].field, "constraints");
    assert.equal(r.missing[0].status, UNCOLLECTED);
    assert.equal(r.missing[0].status, "未采集");
    assert.equal(r.missing[0].asked, "我的约束是什么");
    assert.match(r.answer, /未采集/);
    assert.match(r.answer, /\[约束\] 未采集/);
    // neighbour field (goals) must NOT be used to fill the uncollected constraint
    assert.doesNotMatch(r.answer, /500 万/);
    assert.equal(r.uncollected, true);
    assert.equal(r.complete, false);
    assert.equal(r.askAgain, false);
  });

  it("marks an uncollected field as 未采集 when no profile was read at all", () => {
    const r = recallProfile({ query: "我的偏好是什么" });
    assert.equal(r.ok, true);
    assert.deepEqual(r.recalled, []);
    assert.equal(r.missing.length, 1);
    assert.equal(r.missing[0].field, "preferences");
    assert.equal(r.missing[0].status, UNCOLLECTED);
    assert.match(r.answer, /未采集/);
  });

  it("marks an unknown topic as 未采集 (field=query) instead of fabricating an answer", () => {
    const r = recallProfile({ query: "我的年度旅行计划", profile: PROFILE });
    assert.equal(r.ok, true);
    assert.deepEqual(r.recalled, []);
    assert.equal(r.missing.length, 1);
    assert.equal(r.missing[0].field, "query");
    assert.equal(r.missing[0].topic, "我的年度旅行计划");
    assert.equal(r.missing[0].status, UNCOLLECTED);
    assert.match(r.answer, /「我的年度旅行计划」：未采集/);
    assert.doesNotMatch(r.answer, /年营收/);
  });

  it("lists every uncollected field in a snapshot (no silent omission)", () => {
    const r = recallProfile({ profile: { goals: ["一个目标"] } });
    assert.equal(r.ok, true);
    const missingFields = r.missing.map((m) => m.field);
    assert.deepEqual(missingFields, [
      "constraints",
      "pains",
      "assets",
      "note",
      "preferences",
      "decisions",
      "memories",
    ]);
    for (const m of r.missing) assert.equal(m.status, UNCOLLECTED);
    assert.match(r.answer, /未采集/);
  });

  it("refuses malformed memory inputs with an explicit error instead of guessing", () => {
    assert.equal(recallProfile(null).ok, false);
    assert.equal(recallProfile("profile").ok, false);
    assert.equal(recallProfile([]).ok, false);

    const badQuery = recallProfile({ query: 42 });
    assert.equal(badQuery.ok, false);
    assert.match(badQuery.error, /query must be a string/);

    const badProfile = recallProfile({ profile: "not-an-object" });
    assert.equal(badProfile.ok, false);
    assert.match(badProfile.error, /profile must be an object/);

    const badGoals = recallProfile({ profile: { goals: "not-an-array" } });
    assert.equal(badGoals.ok, false);
    assert.match(badGoals.error, /profile\.goals must be an array/);

    const badGoalItem = recallProfile({ profile: { goals: [42] } });
    assert.equal(badGoalItem.ok, false);
    assert.match(badGoalItem.error, /profile\.goals\[0\] must be a string/);

    const badNote = recallProfile({ profile: { note: 42 } });
    assert.equal(badNote.ok, false);
    assert.match(badNote.error, /profile\.note must be a string/);

    const badPreferences = recallProfile({ preferences: "nope" });
    assert.equal(badPreferences.ok, false);
    assert.match(badPreferences.error, /preferences must be an array/);

    const badPrefItem = recallProfile({ preferences: [42] });
    assert.equal(badPrefItem.ok, false);
    assert.match(badPrefItem.error, /preferences\[0\] must be a string or/);

    const emptyPref = recallProfile({ preferences: [{}] });
    assert.equal(emptyPref.ok, false);
    assert.match(emptyPref.error, /preferences\[0\] is empty/);

    const dupPref = recallProfile({
      preferences: [
        { id: "p1", value: "a" },
        { id: "p1", value: "b" },
      ],
    });
    assert.equal(dupPref.ok, false);
    assert.match(dupPref.error, /duplicate preference id: p1/);

    const badDecisions = recallProfile({ decisions: { id: "d1" } });
    assert.equal(badDecisions.ok, false);
    assert.match(badDecisions.error, /decisions must be an array/);

    const emptyDecision = recallProfile({ decisions: [{}] });
    assert.equal(emptyDecision.ok, false);
    assert.match(emptyDecision.error, /decisions\[0\] is empty/);

    const dupDecision = recallProfile({
      decisions: [
        { id: "d1", summary: "a" },
        { id: "d1", summary: "b" },
      ],
    });
    assert.equal(dupDecision.ok, false);
    assert.match(dupDecision.error, /duplicate decision id: d1/);

    const badMemories = recallProfile({ memories: "pages" });
    assert.equal(badMemories.ok, false);
    assert.match(badMemories.error, /memories must be an array/);

    const emptyMemory = recallProfile({ memories: [{}] });
    assert.equal(emptyMemory.ok, false);
    assert.match(emptyMemory.error, /memories\[0\] is empty/);

    const dupMemory = recallProfile({
      memories: [
        { id: "m1", text: "a" },
        { id: "m1", text: "b" },
      ],
    });
    assert.equal(dupMemory.ok, false);
    assert.match(dupMemory.error, /duplicate memory id: m1/);
  });
});

describe("decideByMandate — 未配置域回落 advise（只给建议、零执行额度）", () => {
  it("falls back to advise for a known domain with no mandate block", () => {
    const r = decideByMandate({
      mandate: actNotifyMandate(), // only ops is configured
      domain: "research",
      action: { id: "draft-brief", revocable: true },
      now: 1000,
    });
    assert.equal(r.ok, true);
    assert.equal(r.verdict, "advise");
    assert.equal(r.mode, "advise");
    assert.equal(r.requestedMode, null);
    assert.equal(r.allowed, false);
    assert.equal(r.executed, false);
    assert.equal(r.notified, false);
    assert.equal(r.notify, false);
    assert.equal(r.adviseOnly, true);
    assert.equal(r.zeroQuota, true);
    assert.deepEqual(r.reasons, ["no_policy"]);
    assert.deepEqual(r.audit, []);
    assert.equal(r.auditRecord, null);
    assert.match(r.message, /未配置/);
    assert.match(r.message, /advise/);
    assert.match(r.message, /无执行额度/);
  });

  it("falls back to advise when no mandate exists at all (null / omitted)", () => {
    for (const mandate of [null, undefined]) {
      const r = decideByMandate({
        mandate,
        domain: "ops",
        action: "send-digest",
        now: 1000,
      });
      assert.equal(r.ok, true);
      assert.equal(r.verdict, "advise");
      assert.equal(r.zeroQuota, true);
      assert.equal(r.executed, false);
      assert.equal(r.requestedMode, null);
    }
  });

  it("a configured domain whose mode is advise also gives advice only, with zero quota", () => {
    const r = decideByMandate({
      mandate: { version: 2, domains: { ops: { mode: "advise" } } },
      domain: "ops",
      action: { id: "send-digest", revocable: true },
      now: 1000,
    });
    assert.equal(r.ok, true);
    assert.equal(r.verdict, "advise");
    assert.equal(r.mode, "advise");
    assert.equal(r.requestedMode, "advise");
    assert.equal(r.executed, false);
    assert.equal(r.zeroQuota, true);
    assert.equal(r.adviseOnly, true);
    assert.ok(r.reasons.includes("mode_advise"));
    assert.deepEqual(r.audit, []);
  });

  it("a non-agent principal has no mandate and falls back to advise", () => {
    const r = decideByMandate({
      mandate: actNotifyMandate(),
      domain: "ops",
      action: { id: "send-digest", revocable: true },
      principal: { kind: "copilot" },
      now: 1000,
    });
    assert.equal(r.ok, true);
    assert.equal(r.verdict, "advise");
    assert.equal(r.executed, false);
    assert.equal(r.zeroQuota, true);
    assert.ok(r.reasons.includes("not_agent"));
  });
});

describe("decideByMandate — act-notify 授权范围内执行并即时通报", () => {
  it("executes inside the authorized range and emits an immediate owner notification", () => {
    const r = decideByMandate({
      mandate: actNotifyMandate(),
      domain: "ops",
      action: { id: "send-daily-digest", risk: "write", revocable: true },
      usage: { count: 1, amount: 100 },
      now: 2000,
    });
    assert.equal(r.ok, true);
    assert.equal(r.verdict, "execute");
    assert.equal(r.allowed, true);
    assert.equal(r.executed, true);
    assert.equal(r.notified, true);
    assert.equal(r.notify, true);
    assert.equal(r.zeroQuota, false);
    assert.equal(r.mode, "act-notify");
    assert.equal(r.requestedMode, "act-notify");
    assert.equal(r.tier, "auto");
    assert.deepEqual(r.audit, []);
    assert.equal(r.auditRecord, null);
    assert.match(r.message, /即时通报/);

    assert.equal(r.notification.channel, NOTIFICATION_CHANNEL);
    assert.equal(r.notification.immediate, true);
    assert.equal(r.notification.at, 2000);
    assert.equal(r.notification.domain, "ops");
    assert.equal(r.notification.action, "send-daily-digest");
    assert.match(r.notification.message, /send-daily-digest/);
    assert.match(r.notification.message, /即时通报/);
    assert.equal(r.mandateRef.domain, "ops");
    assert.equal(r.mandateRef.actionId, "send-daily-digest");
  });

  it("executes with no usage/limits when the domain has act-notify and the action is revocable", () => {
    const r = decideByMandate({
      mandate: { version: 2, domains: { ops: { mode: "act-notify" } } },
      domain: "ops",
      action: { id: "send-digest", revocable: true },
      now: 1500,
    });
    assert.equal(r.ok, true);
    assert.equal(r.verdict, "execute");
    assert.equal(r.executed, true);
    assert.equal(r.notified, true);
    assert.equal(r.notification.immediate, true);
  });

  it("honours a per-action act-notify rule with its own amount ceiling", () => {
    const mandate = {
      version: 2,
      domains: {
        ops: {
          mode: "advise",
          actions: {
            "costly-call": {
              mode: "act-notify",
              limits: { amount: 50, count: 5 },
            },
          },
        },
      },
    };
    const within = decideByMandate({
      mandate,
      domain: "ops",
      action: { id: "costly-call", risk: "cost", revocable: true },
      usage: { amount: 10, count: 1 },
      now: 3000,
    });
    assert.equal(within.ok, true);
    assert.equal(within.verdict, "execute");
    assert.equal(within.requestedMode, "act-notify");
    assert.equal(within.notification.immediate, true);
  });

  it("an action-specific draft rule limits that action to draft (no execution, no audit)", () => {
    const r = decideByMandate({
      mandate: {
        version: 2,
        domains: {
          ops: {
            mode: "act-notify",
            limits: { count: 5 },
            actions: { "auto-draft-only": { mode: "draft" } },
          },
        },
      },
      domain: "ops",
      action: { id: "auto-draft-only", revocable: true },
      now: 3000,
    });
    assert.equal(r.ok, true);
    assert.equal(r.verdict, "draft");
    assert.equal(r.mode, "draft");
    assert.equal(r.requestedMode, "draft");
    assert.equal(r.allowed, false);
    assert.equal(r.executed, false);
    assert.equal(r.notified, false);
    assert.equal(r.zeroQuota, true);
    assert.deepEqual(r.reasons, []);
    assert.deepEqual(r.audit, []);
    assert.equal(r.auditRecord, null);
  });

  it("outbound disclosure inside discloseScope executes; an act-silent mandate still notifies the owner", () => {
    const inScope = decideByMandate({
      mandate: actNotifyMandate({ discloseScope: ["internal"] }),
      domain: "ops",
      action: { id: "send-email", outbound: true, revocable: true, contentArgs: ["body"] },
      args: { body: "本周进展" },
      declaredSources: [{ level: "internal", ref: "report#w51" }],
      now: 4000,
    });
    assert.equal(inScope.ok, true);
    assert.equal(inScope.verdict, "execute");
    assert.equal(inScope.disclosure.ok, true);

    const silent = decideByMandate({
      mandate: { version: 2, domains: { ops: { mode: "act-silent" } } },
      domain: "ops",
      action: { id: "send-digest", revocable: true },
      now: 4000,
    });
    assert.equal(silent.ok, true);
    assert.equal(silent.verdict, "execute");
    assert.equal(silent.mode, "act-silent");
    assert.equal(silent.executed, true);
    // steward team never executes silently toward the owner — immediate notify
    assert.equal(silent.notified, true);
    assert.equal(silent.notification.immediate, true);
  });
});

describe("decideByMandate — 越权动作被拒并记审计", () => {
  function expectedDenial(r, reason) {
    assert.equal(r.ok, true);
    assert.equal(r.verdict, "denied");
    assert.equal(r.allowed, false);
    assert.equal(r.executed, false);
    assert.equal(r.notified, false);
    assert.equal(r.notify, false);
    assert.ok(r.violations.includes(reason), `violations ${JSON.stringify(r.violations)} should include ${reason}`);
    assert.ok(r.reasons.includes(reason), `reasons ${JSON.stringify(r.reasons)} should include ${reason}`);
    assert.match(r.message, /越权/);
    assert.match(r.message, /审计/);
    assert.equal(r.audit.length, 1);
    const rec = r.auditRecord;
    assert.deepEqual(r.audit[0], rec);
    assert.equal(rec.ledger, AUDIT_LEDGER);
    assert.equal(rec.ledger, "mandate_audit");
    assert.equal(rec.contract, MANDATE_CONTRACT);
    assert.equal(rec.kind, AUDIT_KIND);
    assert.equal(rec.outcome, "denied");
    assert.ok(rec.reasons.includes(reason));
    return rec;
  }

  it("refuses an action that exceeds the count quota and records an audit entry", () => {
    const r = decideByMandate({
      mandate: actNotifyMandate({ limits: { count: 2, amount: null } }),
      domain: "ops",
      action: { id: "send-digest", revocable: true },
      usage: { count: 2, amount: 0 },
      now: 5000,
    });
    const rec = expectedDenial(r, "quota_exhausted");
    assert.equal(rec.at, 5000);
    assert.equal(rec.domain, "ops");
    assert.equal(rec.action, "send-digest");
    assert.equal(rec.requestedMode, "act-notify");
    assert.equal(rec.resolvedMode, "draft");
    assert.deepEqual(rec.usage, { count: 2, amount: 0 });
    assert.deepEqual(rec.limits, { count: 2, amount: null });
    assert.equal(rec.mandateRef.domain, "ops");
    assert.equal(rec.mandateRef.actionId, "send-digest");
  });

  it("refuses an action whose amount exceeds a per-action ceiling and records the effective limits", () => {
    const r = decideByMandate({
      mandate: {
        version: 2,
        domains: {
          ops: {
            mode: "act-notify",
            limits: { count: 10 },
            actions: { "costly-call": { mode: "act-notify", limits: { amount: 50, count: 5 } } },
          },
        },
      },
      domain: "ops",
      action: { id: "costly-call", risk: "cost", revocable: true },
      usage: { amount: 50, count: 1 },
      now: 5100,
    });
    const rec = expectedDenial(r, "quota_exhausted");
    assert.deepEqual(rec.limits, { count: 5, amount: 50 });
  });

  it("refuses an expired mandate and allows execution just before expiry", () => {
    const mandate = actNotifyMandate({ expiresAt: 1000 });
    const expired = decideByMandate({
      mandate,
      domain: "ops",
      action: { id: "send-digest", revocable: true },
      now: 2000,
    });
    const rec = expectedDenial(expired, "expired");
    assert.equal(rec.at, 2000);

    const fresh = decideByMandate({
      mandate,
      domain: "ops",
      action: { id: "send-digest", revocable: true },
      now: 500,
    });
    assert.equal(fresh.verdict, "execute");
    assert.equal(fresh.executed, true);
  });

  it("refuses a non-revocable action (missing or false revocable) and records an audit entry", () => {
    for (const revocable of [undefined, false]) {
      const action = revocable === undefined ? { id: "delete-record" } : { id: "delete-record", revocable };
      const r = decideByMandate({
        mandate: actNotifyMandate(),
        domain: "ops",
        action,
        now: 6000,
      });
      expectedDenial(r, "not_revocable");
    }
  });

  it("refuses destructive / publish risk actions under an act-notify mandate", () => {
    for (const risk of ["destructive", "publish"]) {
      const r = decideByMandate({
        mandate: actNotifyMandate(),
        domain: "ops",
        action: { id: "do-risky-thing", risk, revocable: true },
        now: 6100,
      });
      expectedDenial(r, "non_downgradable");
    }
  });

  it("refuses a cost action when the mandate declares no amount ceiling", () => {
    const r = decideByMandate({
      mandate: actNotifyMandate({ limits: { count: 5, amount: null } }),
      domain: "ops",
      action: { id: "buy-tokens", risk: "cost", revocable: true },
      usage: { count: 1, amount: 10 },
      now: 6200,
    });
    expectedDenial(r, "cost_limit_missing");
  });

  it("refuses an outbound action whose declared source is outside discloseScope", () => {
    const r = decideByMandate({
      mandate: actNotifyMandate({ discloseScope: ["internal"] }),
      domain: "ops",
      action: { id: "send-email", outbound: true, revocable: true, contentArgs: ["body"] },
      args: { body: "本周财务摘要：营收 12 万" },
      declaredSources: [{ level: "finance", ref: "ledger#q4" }],
      now: 6300,
    });
    expectedDenial(r, "disclose_out_of_scope");
  });

  it("refuses a read outside readScope even when the domain mode is draft", () => {
    const r = decideByMandate({
      mandate: { version: 2, domains: { ops: { mode: "draft", readScope: ["public"] } } },
      domain: "ops",
      action: { id: "read-payroll", risk: "read", revocable: true },
      requestLevels: ["finance"],
      now: 6400,
    });
    const rec = expectedDenial(r, "read_out_of_scope");
    assert.equal(rec.requestedMode, "draft");
    assert.equal(rec.resolvedMode, "advise");

    const readAllowed = decideByMandate({
      mandate: { version: 2, domains: { ops: { mode: "draft", readScope: ["public"] } } },
      domain: "ops",
      action: { id: "read-public-page", risk: "read", revocable: true },
      requestLevels: ["public"],
      now: 6400,
    });
    assert.equal(readAllowed.verdict, "draft");
    assert.deepEqual(readAllowed.audit, []);
  });

  it("declares the full denial reason vocabulary as a frozen constant", () => {
    for (const reason of [
      "non_downgradable",
      "not_revocable",
      "expired",
      "quota_exhausted",
      "cost_limit_missing",
      "disclose_out_of_scope",
      "read_out_of_scope",
    ]) {
      assert.ok(DENIAL_REASONS.includes(reason), `DENIAL_REASONS should include ${reason}`);
    }
    assert.equal(Object.isFrozen(DENIAL_REASONS), true);
  });
});

describe("decideByMandate — 输入校验与边界", () => {
  it("refuses malformed inputs explicitly (never silently grants or guesses a domain)", () => {
    assert.equal(decideByMandate(null).ok, false);
    assert.equal(decideByMandate("request").ok, false);
    assert.equal(decideByMandate([]).ok, false);

    const noDomain = decideByMandate({ action: "send-digest" });
    assert.equal(noDomain.ok, false);
    assert.match(noDomain.error, /domain is required/);

    const unknownDomain = decideByMandate({ domain: "travel", action: "send-digest" });
    assert.equal(unknownDomain.ok, false);
    assert.match(unknownDomain.error, /unknown mandate domain: travel/);

    const noAction = decideByMandate({ domain: "ops" });
    assert.equal(noAction.ok, false);
    assert.match(noAction.error, /action must be/);

    const blankAction = decideByMandate({ domain: "ops", action: "   " });
    assert.equal(blankAction.ok, false);
    assert.match(blankAction.error, /action id is required/);

    const missingActionId = decideByMandate({ domain: "ops", action: { revocable: true } });
    assert.equal(missingActionId.ok, false);
    assert.match(missingActionId.error, /action\.id is required/);

    const badRisk = decideByMandate({ domain: "ops", action: { id: "x", risk: 42 } });
    assert.equal(badRisk.ok, false);
    assert.match(badRisk.error, /action\.risk must be/);

    const badContentArgs = decideByMandate({
      domain: "ops",
      action: { id: "x", contentArgs: [1] },
    });
    assert.equal(badContentArgs.ok, false);
    assert.match(badContentArgs.error, /action\.contentArgs must be/);

    const badUsage = decideByMandate({ domain: "ops", action: "x", usage: "many" });
    assert.equal(badUsage.ok, false);
    assert.match(badUsage.error, /usage must be an object/);

    const badPrincipal = decideByMandate({ domain: "ops", action: "x", principal: "agent" });
    assert.equal(badPrincipal.ok, false);
    assert.match(badPrincipal.error, /principal must be an object/);

    const badArgs = decideByMandate({ domain: "ops", action: "x", args: [] });
    assert.equal(badArgs.ok, false);
    assert.match(badArgs.error, /args must be an object/);
  });

  it("refuses a malformed mandate policy instead of treating it as unconfigured", () => {
    const badShape = decideByMandate({ mandate: "oops", domain: "ops", action: "x" });
    assert.equal(badShape.ok, false);
    assert.match(badShape.error, /mandate policy must be an object/);

    const unknownMandateDomain = decideByMandate({
      mandate: { version: 2, domains: { travel: { mode: "act-notify" } } },
      domain: "ops",
      action: "x",
    });
    assert.equal(unknownMandateDomain.ok, false);
    assert.match(unknownMandateDomain.error, /unknown mandate domain: travel/);

    const badPolicyArray = decideByMandate({ mandate: [], domain: "ops", action: "x" });
    assert.equal(badPolicyArray.ok, false);
  });

  it("accepts the legacy flat ops mandate shape (reused from lib/personal-mandate.js)", () => {
    // Legacy flat shape is the ops domain; enabled:false → advise.
    const r = decideByMandate({
      mandate: { enabled: false, routes: { daily: true } },
      domain: "ops",
      action: { id: "send-digest", revocable: true },
      now: 7000,
    });
    assert.equal(r.ok, true);
    assert.equal(r.verdict, "advise");
    assert.equal(r.requestedMode, "advise");
    assert.equal(r.zeroQuota, true);
  });

  it("does not mutate the caller's mandate policy or usage object", () => {
    const mandate = actNotifyMandate();
    const snapshot = JSON.stringify(mandate);
    const usage = { count: 1, amount: 10 };
    decideByMandate({
      mandate,
      domain: "ops",
      action: { id: "send-digest", revocable: true },
      usage,
      now: 8000,
    });
    assert.equal(JSON.stringify(mandate), snapshot);
    assert.deepEqual(usage, { count: 1, amount: 10 });
  });
});