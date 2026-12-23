// ── lib/agent-message.js contract (openspec: facet-agent-comm 1.1) ──────────
// Pure domain: address, envelope, forms, state machine, obligation, dedupe,
// inbox rendering. No IO.
import test from "node:test";
import assert from "node:assert/strict";
import {
  SCHEMA,
  ADDRESS_KINDS,
  MESSAGE_FORMS,
  STATES,
  AgentMessageError,
  parseAddress,
  formatAddress,
  createEnvelope,
  transition,
  obligationOf,
  dedupeFingerprint,
  normalizeForDedupe,
  renderInboxBlock,
  summarizeInbox,
} from "./agent-message.js";

const HOUR = 3600_000;
const DAY = 24 * HOUR;

function req(over = {}, now = 1_000) {
  return createEnvelope(
    {
      from: "role:tide-worker",
      to: "role:tide-steward",
      form: "request",
      title: "旧 sqlite 影子台账 vs PG 真台账",
      ...over,
    },
    { now },
  );
}

test("schema + address kinds + parse/format roundtrip", () => {
  assert.equal(SCHEMA, "facet-agent-message/v0");
  assert.deepEqual([...ADDRESS_KINDS], ["user", "agent", "role", "team", "topic"]);
  for (const s of ["role:tide-steward", "user:owner", "topic:tide.blockers", "team:tide", "agent:tide-implementer"]) {
    const a = parseAddress(s);
    assert.equal(formatAddress(a), s);
  }
  assert.deepEqual(parseAddress({ kind: "role", id: "tide-steward" }), { kind: "role", id: "tide-steward" });
});

test("invalid addresses are rejected with a code (never silently dropped)", () => {
  assert.throws(() => parseAddress("session:abc"), (e) => e instanceof AgentMessageError && e.code === "invalid_address_kind");
  assert.throws(() => parseAddress("role:"), (e) => e.code === "invalid_address_id");
  assert.throws(() => parseAddress("role:has space"), (e) => e.code === "invalid_address_id");
  assert.throws(() => parseAddress("nocolon"), (e) => e.code === "invalid_address");
});

test("seven forms each carry an obligation + default due + default priority", () => {
  assert.deepEqual(Object.keys(MESSAGE_FORMS).sort(), ["alert", "ask", "delegate", "handoff", "notice", "request", "topic"]);
  assert.equal(MESSAGE_FORMS.notice.obligation, "none");
  assert.equal(MESSAGE_FORMS.topic.obligation, "none");
  assert.equal(MESSAGE_FORMS.alert.obligation, "ack");
  assert.equal(MESSAGE_FORMS.alert.defaultDueMs, 30 * 60_000);
  assert.equal(MESSAGE_FORMS.alert.defaultPriority, "high");
  assert.equal(MESSAGE_FORMS.request.obligation, "ack");
  assert.equal(MESSAGE_FORMS.request.defaultDueMs, DAY);
  assert.equal(MESSAGE_FORMS.ask.obligation, "reply");
  assert.equal(MESSAGE_FORMS.ask.defaultDueMs, HOUR);
  assert.equal(MESSAGE_FORMS.handoff.obligation, "ack");
  assert.equal(MESSAGE_FORMS.handoff.defaultDueMs, 4 * HOUR);
  assert.equal(MESSAGE_FORMS.delegate.obligation, "result");
  assert.equal(MESSAGE_FORMS.delegate.defaultDueMs, 4 * HOUR);
});

test("createEnvelope validates and stamps the one envelope shape", () => {
  const m = req();
  assert.equal(m.schema, SCHEMA);
  assert.equal(m.state, "open");
  assert.equal(m.form, "request");
  assert.equal(m.dueAt, 1_000 + DAY);
  assert.equal(m.occurrences, 1);
  assert.equal(m.threadId, m.id);
  assert.equal(m.priority, "normal");
  assert.deepEqual(m.refs, []);

  assert.equal(req({ form: "notice", title: "FYI" }).dueAt, null);
  assert.equal(req({ priority: "high" }).priority, "high");

  assert.throws(() => req({ title: "" }), (e) => e.code === "missing_title");
  assert.throws(() => req({ form: "nope" }), (e) => e.code === "unknown_form");
  assert.throws(() => req({ to: "session:x" }), (e) => e.code === "invalid_address_kind");
  assert.throws(() => req({ priority: "warp" }), (e) => e.code === "invalid_priority");
  assert.throws(() => req({ dueAt: "soon" }), (e) => e.code === "invalid_due_at");
});

test("createEnvelope normalises refs, dedupes and caps them", () => {
  const m = req({ refs: ["task:bl-x--1.1", "change:foo", { kind: "sha", id: "abc1234" }, "task:bl-x--1.1"] });
  assert.deepEqual(m.refs, ["task:bl-x--1.1", "change:foo", "sha:abc1234"]);
});

test("state machine: legal paths pass, illegal transitions throw", () => {
  const open = req();
  const acked = transition(open, "acked", { now: 2_000, by: "role:tide-steward" });
  assert.equal(acked.state, "acked");
  assert.equal(acked.ackedAt, 2_000);
  assert.equal(acked.ackedBy, "role:tide-steward");
  const resolved = transition(acked, "resolved", { now: 3_000, by: "role:tide-steward", note: "fixed" });
  assert.equal(resolved.state, "resolved");
  assert.equal(resolved.resolution, "fixed");

  // open → answered → resolved
  const answered = transition(open, "answered", { now: 2_000, by: "role:tide-steward" });
  assert.equal(transition(answered, "resolved", { now: 3_000 }).state, "resolved");

  // illegal: resolved → resolved
  assert.throws(() => transition(resolved, "resolved"), (e) => e instanceof AgentMessageError && e.code === "illegal_transition");
  // illegal: acked → answered
  assert.throws(() => transition(acked, "answered"), (e) => e.code === "illegal_transition");

  // reopen: resolved → open increments reopenCount and clears closing stamps
  const reopened = transition(resolved, "open", { now: 4_000 });
  assert.equal(reopened.state, "open");
  assert.equal(reopened.reopenCount, 1);
  assert.equal(reopened.resolvedAt, null);
  assert.equal(reopened.resolution, null);
  assert.equal(resolved.state, "resolved", "pure transition never mutates its input");
});

test("obligationOf: request owes ack until acknowledged, overdue after dueAt", () => {
  const m = req();
  const o0 = obligationOf(m, 1_000);
  assert.equal(o0.owed, true);
  assert.equal(o0.kind, "ack");
  assert.equal(o0.overdue, false);
  const late = obligationOf(m, m.dueAt + 1);
  assert.equal(late.overdue, true);
  assert.equal(late.overdueMs, 1);
  const acked = transition(m, "acked", { now: 2_000, by: "role:tide-steward" });
  assert.equal(obligationOf(acked, m.dueAt + 1).owed, false, "ack obligation met — not overdue anymore");
});

test("obligationOf: notice/topic owe nothing; ask answered clears; delegate stays owed after ack", () => {
  const notice = req({ form: "notice" });
  assert.equal(obligationOf(notice, 9e15).owed, false);
  assert.equal(obligationOf(notice, 9e15).overdue, false);

  const ask = req({ form: "ask" });
  assert.equal(obligationOf(ask, 1_000).kind, "reply");
  const answered = transition(ask, "answered", { now: 2_000, by: "role:tide-steward" });
  assert.equal(obligationOf(answered, 9e15).owed, false);

  const del = req({ form: "delegate" });
  const acked = transition(del, "acked", { now: 2_000, by: "role:tide-steward" });
  assert.equal(obligationOf(acked, del.dueAt + 1).owed, true);
  assert.equal(obligationOf(acked, del.dueAt + 1).overdue, true);
});

test("dedupeFingerprint normalises case/whitespace/sha/numbers", () => {
  const a = "旧 sqlite 影子 台账 commit b533d62c96 缺 3 段";
  const b = "旧  SQLITE   影子 台账 commit 8bd6380e34 缺 5 段";
  assert.equal(dedupeFingerprint(a), dedupeFingerprint(b));
  assert.ok(dedupeFingerprint(a).startsWith("fp_"));
  assert.notEqual(dedupeFingerprint(a), dedupeFingerprint("另一个完全不同的问题"));
  assert.equal(normalizeForDedupe("ABC 123 abcdef12345"), "abc <n> <sha>");
});

test("renderInboxBlock: empty list is empty string; open items render with tags and one-line titles", () => {
  assert.equal(renderInboxBlock([], { now: 1_000 }), "");
  assert.equal(renderInboxBlock(null, { now: 1_000 }), "");
  assert.equal(renderInboxBlock([transition(req(), "resolved", { now: 5 })], { now: 1_000 }), "");

  const msg = req({ title: "关键坑\n必须走 PG 台账", refs: ["task:bl-x--1.1", "change:foo"] });
  const block = renderInboxBlock([msg], { now: 1_000 });
  assert.match(block, /## 未读收件箱/);
  assert.match(block, /\[request\/normal\/open\]/);
  assert.match(block, new RegExp(msg.id));
  assert.match(block, /from role:tide-worker/);
  assert.match(block, /refs=task:bl-x--1\.1,change:foo/);
  assert.ok(!block.includes("关键坑\n必须"), "title newlines are flattened into one line");

  const overdueBlock = renderInboxBlock([msg], { now: msg.dueAt + 1 });
  assert.match(overdueBlock, /overdue/);
});

test("summarizeInbox returns counts + top rows", () => {
  const a = req({ priority: "normal" });
  const b = req({ title: "更高优", priority: "high" }, 2_000);
  const s = summarizeInbox([a, b], { now: Math.max(a.dueAt, b.dueAt) + 1 });
  assert.equal(s.open, 2);
  assert.equal(s.overdue, 2);
  assert.equal(s.top[0].priority, "high");
  assert.equal(s.top[0].title, "更高优");
  assert.equal(s.top[0].overdue, true);
  assert.equal(s.top.length, 2);
});

test("STATES is the closed enum the store persists", () => {
  assert.deepEqual([...STATES], ["open", "acked", "answered", "resolved", "expired"]);
});