// ── agent-message-center pure helpers (openspec: add-facet-comm-center 1.1) ──
// No IO, no DB: query normalisation, ordering, overdue filter and reply envelope.
import test from "node:test";
import assert from "node:assert/strict";
import { createEnvelope, transition } from "./agent-message.js";
import {
  parseListQuery,
  sortForList,
  sortForThread,
  assembleThread,
  matchesQuery,
  filterOverdue,
  buildReplyEnvelope,
  DEFAULT_LIST_LIMIT,
  MAX_LIST_LIMIT,
} from "./agent-message-center.js";

function env(over = {}) {
  return createEnvelope(
    {
      from: "role:tide-worker",
      to: "role:tide-steward",
      form: "request",
      title: "旧 sqlite 影子台账 vs PG 真台账",
      body: "body text",
      ...over,
    },
    { now: over.now ?? 1_000_000 },
  );
}

test("parseListQuery: empty query → defaults (limit 50, no filters)", () => {
  const q = parseListQuery({});
  assert.deepEqual(q, {
    to: null,
    state: null,
    states: null,
    overdue: false,
    thread: null,
    q: null,
    limit: DEFAULT_LIST_LIMIT,
  });
  assert.equal(DEFAULT_LIST_LIMIT, 50);
  assert.equal(MAX_LIST_LIMIT, 200);
});

test("parseListQuery: normalises to/state/overdue/thread/q/limit", () => {
  const q = parseListQuery({
    to: "role:tide-steward",
    state: "open",
    overdue: "1",
    thread: "amsg_1",
    q: "卡点",
    limit: "25",
  });
  assert.deepEqual(q, {
    to: "role:tide-steward",
    state: "open",
    states: ["open"],
    overdue: true,
    thread: "amsg_1",
    q: "卡点",
    limit: 25,
  });
  // limit clamps at 200; overdue accepts "true" as well as "1"
  assert.equal(parseListQuery({ limit: "500" }).limit, 200);
  assert.equal(parseListQuery({ overdue: "true" }).overdue, true);
  assert.equal(parseListQuery({ overdue: "0" }).overdue, false);
});

test("parseListQuery: invalid address / state / limit throw the API error codes", () => {
  assert.throws(() => parseListQuery({ to: "not-an-address" }), (e) => e.code === "invalid_address");
  assert.throws(() => parseListQuery({ to: "bogus:someone" }), (e) => e.code === "invalid_address");
  assert.throws(() => parseListQuery({ state: "pending" }), (e) => e.code === "invalid_state");
  assert.throws(() => parseListQuery({ limit: "abc" }), (e) => e.code === "invalid_limit");
  assert.throws(() => parseListQuery({ limit: "0" }), (e) => e.code === "invalid_limit");
  assert.throws(() => parseListQuery({ limit: "1.5" }), (e) => e.code === "invalid_limit");
  for (const s of ["open", "acked", "answered", "resolved", "expired"]) {
    assert.equal(parseListQuery({ state: s }).state, s);
  }
});

test("sortForList is createdAt desc; sortForThread/assembleThread is createdAt asc", () => {
  const a = { id: "a", createdAt: 100 };
  const b = { id: "b", createdAt: 300 };
  const c = { id: "c", createdAt: 200 };
  assert.deepEqual(sortForList([a, b, c]).map((m) => m.id), ["b", "c", "a"]);
  assert.deepEqual(sortForThread([b, a, c]).map((m) => m.id), ["a", "c", "b"]);
  assert.deepEqual(assembleThread([b, a, c]).map((m) => m.id), ["a", "c", "b"]);
});

test("matchesQuery: to / state / thread / case-insensitive q on title+body (CJK works)", () => {
  const msg = env({ title: "Blocker 卡点 in ledger", body: "详情：另一个卡点" });
  assert.equal(matchesQuery(msg, { to: "role:tide-steward" }), true);
  assert.equal(matchesQuery(msg, { to: "role:tide-implementer" }), false);
  assert.equal(matchesQuery(msg, { state: "open" }), true);
  assert.equal(matchesQuery(msg, { state: "resolved" }), false);
  assert.equal(matchesQuery(msg, { q: "卡点" }), true);
  assert.equal(matchesQuery(msg, { q: "blocker" }), true, "case-insensitive");
  assert.equal(matchesQuery(msg, { q: "不存在的词" }), false);
  assert.equal(matchesQuery(msg, { thread: msg.threadId }), true);
  assert.equal(matchesQuery(msg, { thread: "other" }), false);
  const bodyOnly = env({ title: "无关标题", body: "这里才有 关键字XYZ" });
  assert.equal(matchesQuery(bodyOnly, { q: "关键字xyz" }), true);
});

test("filterOverdue: only still-owed, due-past messages; resolved / not-yet-due excluded", () => {
  const now = 10_000_000;
  const late = env({ title: "late", now: 1_000_000, dueAt: 2_000_000 });
  const fresh = env({ title: "fresh", now: 9_000_000, dueAt: 20_000_000 });
  const done = transition(env({ title: "done", now: 1_000_000, dueAt: 2_000_000 }), "resolved", {
    now: 3_000_000,
    by: "role:tide-steward",
    note: "fixed",
  });
  const notice = env({ form: "notice", title: "notice", now: 1_000_000, dueAt: 2_000_000 });
  const hits = filterOverdue([late, fresh, done, notice], { now });
  assert.deepEqual(hits.map((m) => m.title), ["late"]);
  // to filter narrows further
  assert.equal(filterOverdue([late], { now, to: "user:owner" }).length, 0);
  assert.equal(filterOverdue([late], { now, to: "role:tide-steward" }).length, 1);
  // exact dueAt boundary is not overdue
  assert.equal(filterOverdue([late], { now: late.dueAt }).length, 0);
});

test("buildReplyEnvelope: notice reply to parent.from, same thread, replyTo parent, parent answered-able", () => {
  const parent = env({ form: "ask", title: "这样办行吗", now: 1_000_000 });
  const reply = buildReplyEnvelope(parent, {
    from: "user:owner",
    body: "这样办",
    now: 2_000_000,
    newId: () => "amsg_reply_1",
  });
  assert.equal(reply.id, "amsg_reply_1");
  assert.equal(reply.form, "notice");
  assert.deepEqual(reply.from, { kind: "user", id: "owner" });
  assert.deepEqual(reply.to, parent.from);
  assert.equal(reply.replyTo, parent.id);
  assert.equal(reply.threadId, parent.threadId);
  assert.equal(reply.title, "Re: 这样办行吗");
  assert.equal(reply.body, "这样办");
  assert.equal(reply.state, "open");
  // refused when the parent cannot move to answered (resolved / acked / answered)
  const resolved = transition(parent, "resolved", { now: 1_500_000, by: "user:owner", note: "done" });
  assert.throws(() => buildReplyEnvelope(resolved, { from: "user:owner", body: "x" }), (e) => e.code === "illegal_transition");
  assert.throws(() => buildReplyEnvelope(null, { from: "user:owner", body: "x" }), (e) => e.code === "not_found");
});