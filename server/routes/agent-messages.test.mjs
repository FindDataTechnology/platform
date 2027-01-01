// ── agent message center read API (openspec: add-facet-comm-center 1.1) ─────
// Real express + real HTTP + temp-dir sqlite fixture (`openAgentMessageDb({sqlitePath})`).
// Never touches PG or the network.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import express from "express";
import { createEnvelope } from "../../lib/agent-message.js";
import {
  openAgentMessageDb,
  createAgentMessageStore,
  resetAgentMessageDbCache,
} from "../../lib/agent-message-store.js";
import { registerAgentMessageRoutes } from "./agent-messages.js";

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "agent-messages-route-"));
test.after(() => {
  resetAgentMessageDbCache();
  fs.rmSync(TMP, { recursive: true, force: true });
});

let n = 0;
function freshStore() {
  n += 1;
  const file = path.join(TMP, `route-${n}.db`);
  const { db } = openAgentMessageDb({ sqlitePath: file });
  const store = createAgentMessageStore(db);
  store.ensureSchema();
  return { store, db, file };
}

async function serve(app) {
  const server = await new Promise((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  const close = () => new Promise((resolve) => server.close(resolve));
  return { base, close };
}

async function harness(store, ctx = {}, { user = null } = {}) {
  const app = express();
  app.use(express.json());
  if (user) app.use((req, _res, next) => { req.user = user; next(); });
  registerAgentMessageRoutes(app, { store, ...ctx });
  const { base, close } = await serve(app);
  const json = async (method, url, body) => {
    const res = await fetch(`${base}${url}`, {
      method,
      headers: body === undefined ? {} : { "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    let parsed;
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = text;
    }
    return { status: res.status, body: parsed };
  };
  return { base, close, json };
}

function env(over = {}) {
  return createEnvelope(
    {
      from: "role:tide-worker",
      to: "role:tide-steward",
      form: "request",
      title: "旧 sqlite 影子台账 vs PG 真台账",
      body: "正文",
      ...over,
    },
    { now: over.now ?? 1_000_000 },
  );
}

test("A1: ?to= filters recipient, createdAt desc; invalid to → 400 invalid_address", async () => {
  const { store } = freshStore();
  const open = env({ title: "open one", now: 1_000_000 });
  const acked = env({ title: "acked one", now: 2_000_000 });
  const done = env({ title: "resolved one", now: 3_000_000 });
  const other = env({ to: "user:owner", title: "someone else's", now: 4_000_000 });
  for (const m of [open, acked, done, other]) store.insert(m);
  store.transition(acked.id, "acked", { now: 2_500_000, by: "role:tide-steward" });
  store.transition(done.id, "resolved", { now: 3_500_000, by: "role:tide-steward", note: "x" });

  const h = await harness(store);
  try {
    const r = await h.json("GET", "/api/agent-messages?to=role:tide-steward");
    assert.equal(r.status, 200);
    assert.equal(r.body.ok, true);
    assert.equal(r.body.count, 3);
    assert.deepEqual(
      r.body.messages.map((m) => m.title),
      ["resolved one", "acked one", "open one"],
      "createdAt desc",
    );
    assert.ok(r.body.messages.every((m) => m.to.kind === "role" && m.to.id === "tide-steward"));

    const bad = await h.json("GET", "/api/agent-messages?to=not-an-address");
    assert.equal(bad.status, 400);
    assert.equal(bad.body.error, "invalid_address");
  } finally {
    await h.close();
  }
});

test("A2: ?state=open excludes resolved/expired; invalid state → 400 invalid_state", async () => {
  const { store } = freshStore();
  const open = env({ title: "open", now: 1_000_000 });
  const acked = env({ title: "acked", now: 2_000_000 });
  const done = env({ title: "resolved", now: 3_000_000 });
  const expired = env({ title: "expired", now: 4_000_000 });
  for (const m of [open, acked, done, expired]) store.insert(m);
  store.transition(acked.id, "acked", { now: 2_500_000, by: "role:tide-steward" });
  store.transition(done.id, "resolved", { now: 3_500_000, by: "role:tide-steward", note: "x" });
  store.transition(expired.id, "expired", { now: 4_500_000 });

  const h = await harness(store);
  try {
    const scalar = await h.json("GET", "/api/agent-messages?to=role:tide-steward&state=open");
    assert.equal(scalar.status, 200);
    assert.equal(scalar.body.ok, true);
    assert.equal(scalar.body.count, 1);
    assert.deepEqual(scalar.body.messages.map((m) => m.title), ["open"]);

    const onlyOpen = await h.json("GET", "/api/agent-messages?state=open");
    assert.deepEqual(onlyOpen.body.messages.map((m) => m.title), ["open"]);

    const bad = await h.json("GET", "/api/agent-messages?state=pending");
    assert.equal(bad.status, 400);
    assert.equal(bad.body.error, "invalid_state");
  } finally {
    await h.close();
  }
});

test("A3: ?overdue=1 only returns still-owed, due-past items (not fresh, not resolved)", async () => {
  const { store } = freshStore();
  const now = Date.now();
  const late = env({ title: "late", now: now - 2 * 3600_000, dueAt: now - 60_000 });
  const fresh = env({ title: "fresh", now: now, dueAt: now + 3600_000 });
  const resolved = env({ title: "resolved past due", now: now - 2 * 3600_000, dueAt: now - 60_000 });
  const notice = env({ form: "notice", title: "notice neither owed", now: now - 3600_000, dueAt: now - 60_000 });
  for (const m of [late, fresh, resolved, notice]) store.insert(m);
  store.transition(resolved.id, "resolved", { now: now - 30_000, by: "role:tide-steward", note: "x" });

  const h = await harness(store);
  try {
    const r = await h.json("GET", "/api/agent-messages?overdue=1");
    assert.equal(r.status, 200);
    assert.equal(r.body.ok, true);
    assert.deepEqual(r.body.messages.map((m) => m.title), ["late"]);
    assert.equal(r.body.count, 1);

    // to filter narrows the overdue set too
    const narrowed = await h.json("GET", "/api/agent-messages?overdue=1&to=user:owner");
    assert.equal(narrowed.body.count, 0);
  } finally {
    await h.close();
  }
});

test("A4: ?q= hits title/body case-insensitively (CJK); ?thread= returns the thread ascending", async () => {
  const { store } = freshStore();
  const root = env({ title: "卡点：ledger 不一致", body: "详见 Blocker 细节", now: 1_000_000 });
  store.insert(root);
  const r1 = env({
    form: "notice",
    from: "role:tide-steward",
    to: "role:tide-worker",
    title: "Re: 卡点：ledger 不一致",
    body: "已看",
    replyTo: root.id,
    threadId: root.threadId,
    now: 1_000_100,
  });
  const r2 = env({
    form: "notice",
    from: "role:tide-steward",
    to: "role:tide-worker",
    title: "Re: 卡点：ledger 不一致",
    body: "补充：卡点在于表名",
    replyTo: root.id,
    threadId: root.threadId,
    now: 1_000_200,
  });
  store.insert(r1);
  store.insert(r2);
  const unrelated = env({ title: "其他事项", body: "无关", now: 1_000_300 });
  store.insert(unrelated);

  const h = await harness(store);
  try {
    const cjk = await h.json("GET", `/api/agent-messages?q=${encodeURIComponent("卡点")}`);
    assert.equal(cjk.status, 200);
    assert.ok(cjk.body.messages.some((m) => m.id === root.id));
    assert.ok(cjk.body.messages.some((m) => m.id === r2.id), "body substring hit");
    assert.ok(!cjk.body.messages.some((m) => m.id === unrelated.id));

    const ascii = await h.json("GET", "/api/agent-messages?q=blocker");
    assert.ok(ascii.body.messages.some((m) => m.id === root.id), "case-insensitive title/body search");

    const thread = await h.json("GET", `/api/agent-messages?thread=${encodeURIComponent(root.threadId)}`);
    assert.equal(thread.status, 200);
    assert.equal(thread.body.count, 3);
    assert.deepEqual(
      thread.body.messages.map((m) => m.id),
      [root.id, r1.id, r2.id],
      "thread ascending by createdAt",
    );
  } finally {
    await h.close();
  }
});

test("A5: GET /:id → {ok, message, thread} ascending; unknown id → 404 not_found", async () => {
  const { store } = freshStore();
  const root = env({ title: "root", now: 1_000_000 });
  store.insert(root);
  const reply = env({
    form: "notice",
    from: "role:tide-steward",
    to: "role:tide-worker",
    title: "Re: root",
    replyTo: root.id,
    threadId: root.threadId,
    now: 1_000_500,
  });
  store.insert(reply);

  const h = await harness(store);
  try {
    const r = await h.json("GET", `/api/agent-messages/${encodeURIComponent(reply.id)}`);
    assert.equal(r.status, 200);
    assert.equal(r.body.ok, true);
    assert.equal(r.body.message.id, reply.id);
    assert.deepEqual(r.body.thread.map((m) => m.id), [root.id, reply.id]);

    const missing = await h.json("GET", "/api/agent-messages/amsg_missing_404");
    assert.equal(missing.status, 404);
    assert.equal(missing.body.error, "not_found");
  } finally {
    await h.close();
  }
});

test("A6: ack then resolve writes audit fields; resolve on expired → 409 and row untouched", async () => {
  const { store } = freshStore();
  const open = env({ title: "to resolve", now: 1_000_000 });
  const expired = env({ title: "already expired", now: 1_000_000 });
  store.insert(open);
  store.insert(expired);
  store.transition(expired.id, "expired", { now: 1_500_000 });

  const h = await harness(store);
  try {
    const acked = await h.json("POST", `/api/agent-messages/${open.id}/ack`);
    assert.equal(acked.status, 200);
    assert.equal(acked.body.ok, true);
    assert.equal(acked.body.message.state, "acked");
    assert.ok(acked.body.message.ackedBy);

    const resolved = await h.json("POST", `/api/agent-messages/${open.id}/resolve`, { note: "已修" });
    assert.equal(resolved.status, 200);
    assert.equal(resolved.body.message.state, "resolved");
    assert.equal(resolved.body.message.resolution, "已修");
    assert.ok(resolved.body.message.resolvedBy, "resolvedBy written");

    const again = await h.json("POST", `/api/agent-messages/${open.id}/resolve`, { note: "再修" });
    assert.equal(again.status, 409);
    assert.equal(again.body.error, "illegal_transition");

    const onExpired = await h.json("POST", `/api/agent-messages/${expired.id}/resolve`, { note: "强改" });
    assert.equal(onExpired.status, 409);
    assert.equal(onExpired.body.error, "illegal_transition");
    const row = store.getById(expired.id);
    assert.equal(row.state, "expired", "illegal transition must not touch the row");
    assert.equal(row.resolution, null);

    const missing = await h.json("POST", "/api/agent-messages/amsg_nope/resolve", {});
    assert.equal(missing.status, 404);
    assert.equal(missing.body.error, "not_found");
  } finally {
    await h.close();
  }
});

test("A7: POST /:id/reply creates child (replyTo/threadId/to/form) and sets parent answered", async () => {
  const { store } = freshStore();
  const ask = env({ form: "ask", title: "这样办行吗", body: "请回", now: 1_000_000 });
  store.insert(ask);

  const h = await harness(store);
  try {
    const r = await h.json("POST", `/api/agent-messages/${ask.id}/reply`, { body: "这样办" });
    assert.equal(r.status, 200);
    assert.equal(r.body.ok, true);
    assert.equal(r.body.reply.replyTo, ask.id);
    assert.equal(r.body.reply.threadId, ask.threadId);
    assert.deepEqual(r.body.reply.to, ask.from);
    assert.equal(r.body.reply.form, "notice");
    assert.equal(r.body.reply.body, "这样办");
    assert.equal(r.body.parent.state, "answered");
    assert.equal(store.getById(ask.id).state, "answered");

    const detail = await h.json("GET", `/api/agent-messages/${ask.id}`);
    assert.deepEqual(detail.body.thread.map((m) => m.id), [ask.id, r.body.reply.id]);

    // replying to an answered parent → 409, no extra row
    const before = store.countByState();
    const again = await h.json("POST", `/api/agent-messages/${ask.id}/reply`, { body: "重复" });
    assert.equal(again.status, 409);
    assert.equal(again.body.error, "illegal_transition");
    assert.deepEqual(store.countByState(), before);

    // missing body → 400
    const ask2 = env({ form: "ask", title: "第二问" });
    store.insert(ask2);
    const empty = await h.json("POST", `/api/agent-messages/${ask2.id}/reply`, {});
    assert.equal(empty.status, 400);
    assert.equal(empty.body.error, "invalid_body");
  } finally {
    await h.close();
  }
});

test("A8: authEnabled + no req.user → 401 on GET and every POST; route creates no table / copies no rows", async () => {
  const { store, db } = freshStore();
  const e = env({ title: "auth guarded", now: 1_000_000 });
  store.insert(e);

  const h = await harness(store, { authEnabled: true });
  try {
    const getList = await h.json("GET", "/api/agent-messages");
    assert.equal(getList.status, 401);
    const getOne = await h.json("GET", `/api/agent-messages/${e.id}`);
    assert.equal(getOne.status, 401);
    for (const action of ["ack", "resolve", "reply"]) {
      const r = await h.json("POST", `/api/agent-messages/${e.id}/${action}`, { body: "x", note: "y" });
      assert.equal(r.status, 401, `${action} must require auth`);
    }
    assert.equal(store.getById(e.id).state, "open", "401 must not mutate");
  } finally {
    await h.close();
  }

  // A8 (read-only projection): only the ledger table exists, and GETs don't change rows.
  const h2 = await harness(store);
  try {
    const before = db.prepare("SELECT COUNT(*) AS n FROM agent_messages").get().n;
    await h2.json("GET", "/api/agent-messages");
    await h2.json("GET", `/api/agent-messages/${e.id}`);
    const after = db.prepare("SELECT COUNT(*) AS n FROM agent_messages").get().n;
    assert.equal(after, before, "reads must not duplicate rows");
    const tables = db
      .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'")
      .all()
      .map((r) => r.name);
    assert.deepEqual(tables, ["agent_messages"], "no second message table");
  } finally {
    await h2.close();
  }
});

test("A9: authenticated user drives audit addresses (resolve/resolvedBy, reply.from) and limit caps the list", async () => {
  const { store } = freshStore();
  const toResolve = env({ title: "resolve me", now: 1_000_000 });
  const toReply = env({ form: "ask", title: "answer me", now: 2_000_000 });
  store.insert(toResolve);
  store.insert(toReply);

  const h = await harness(store, { authEnabled: true }, { user: { email: "steward@example.com" } });
  try {
    const resolved = await h.json("POST", `/api/agent-messages/${toResolve.id}/resolve`, { note: "好了" });
    assert.equal(resolved.status, 200);
    assert.equal(resolved.body.message.resolvedBy, "user:steward@example.com");

    const replied = await h.json("POST", `/api/agent-messages/${toReply.id}/reply`, { body: "收到" });
    assert.equal(replied.status, 200);
    assert.deepEqual(replied.body.reply.from, { kind: "user", id: "steward@example.com" });
    assert.equal(replied.body.parent.answeredBy, "user:steward@example.com");

    const limited = await h.json("GET", "/api/agent-messages?limit=1");
    assert.equal(limited.status, 200);
    assert.equal(limited.body.count, 1);
    assert.equal(limited.body.messages.length, 1);
  } finally {
    await h.close();
  }
});

test("A10: q treats LIKE wildcards literally; filters compose with state/overdue/thread; limit applies", async () => {
  const { store } = freshStore();
  const now = Date.now();
  const pct = env({ title: "100% 完成", body: "a_b", now: now - 3 * 3600_000, dueAt: now - 60_000 });
  const other = env({ title: "1000 完成", body: "axb", now: now - 2 * 3600_000, dueAt: now + 3600_000 });
  const done = env({ title: "100% 完成 resolved", body: "a_b", now: now - 3600_000, dueAt: now - 60_000 });
  const threadRoot = env({ title: "thread root 100%", body: "a_b", now: now - 4 * 3600_000, dueAt: now - 60_000 });
  for (const m of [pct, other, done, threadRoot]) store.insert(m);
  store.transition(done.id, "resolved", { now: now - 30_000, by: "role:tide-steward", note: "x" });

  const h = await harness(store);
  try {
    const wild = await h.json("GET", `/api/agent-messages?q=${encodeURIComponent("100%")}`);
    assert.equal(wild.status, 200);
    assert.deepEqual(wild.body.messages.map((m) => m.id), [done.id, pct.id, threadRoot.id], "literal %, not wildcard match-all");

    const underscore = await h.json("GET", `/api/agent-messages?q=${encodeURIComponent("a_b")}`);
    assert.deepEqual(
      underscore.body.messages.map((m) => m.id).sort(),
      [pct.id, done.id, threadRoot.id].sort(),
      "literal _, must not match axb",
    );

    const composed = await h.json("GET", `/api/agent-messages?q=${encodeURIComponent("100%")}&state=open&to=role:tide-steward&limit=1`);
    assert.equal(composed.status, 200);
    assert.equal(composed.body.count, 1);
    assert.equal(composed.body.messages[0].id, pct.id, "newest matching open row only");

    const overdueThread = await h.json("GET", `/api/agent-messages?overdue=1&thread=${encodeURIComponent(threadRoot.threadId)}`);
    assert.deepEqual(overdueThread.body.messages.map((m) => m.id), [threadRoot.id]);
    const overdueOther = await h.json("GET", `/api/agent-messages?overdue=1&to=user:owner`);
    assert.equal(overdueOther.body.count, 0);
  } finally {
    await h.close();
  }
});

test("A11: reply to a resolved parent → 409 with no new row; reply to unknown parent → 404", async () => {
  const { store } = freshStore();
  const closed = env({ form: "ask", title: "已结", now: 1_000_000 });
  store.insert(closed);
  store.transition(closed.id, "resolved", { now: 1_500_000, by: "role:tide-steward", note: "done" });

  const h = await harness(store);
  try {
    const before = store.countByState();
    const refused = await h.json("POST", `/api/agent-messages/${closed.id}/reply`, { body: "还能回吗" });
    assert.equal(refused.status, 409);
    assert.equal(refused.body.error, "illegal_transition");
    assert.deepEqual(store.countByState(), before, "refused reply must not insert a child row");

    const missing = await h.json("POST", "/api/agent-messages/amsg_missing/reply", { body: "在吗" });
    assert.equal(missing.status, 404);
    assert.equal(missing.body.error, "not_found");
  } finally {
    await h.close();
  }
});

test("A12: q/state/to/thread narrow inside SQL for overdue and thread reads (pushdown, literal wildcards)", async () => {
  const { store } = freshStore();
  const now = Date.now();
  const overdueHit = env({ title: "卡点 100% overdue", now: now - 3600_000, dueAt: now - 60_000 });
  const overdueMiss = env({ title: "普通事项 overdue", now: now - 3600_000, dueAt: now - 90_000 });
  const threadRoot = env({ title: "线程根 卡点", now: now - 7200_000, dueAt: now - 60_000 });
  const threadReply = env({
    form: "notice",
    from: "role:tide-steward",
    to: "role:tide-worker",
    title: "Re: 线程根",
    body: "不是关键词",
    replyTo: threadRoot.id,
    threadId: threadRoot.threadId,
    now: now - 7100_000,
  });
  for (const m of [overdueHit, overdueMiss, threadRoot, threadReply]) store.insert(m);

  // Store-level pushdown: listThread accepts to/states/q/limit; overdue accepts q.
  assert.deepEqual(store.listThread(threadRoot.threadId, { q: "卡点" }).map((m) => m.id), [threadRoot.id]);
  assert.deepEqual(store.listThread(threadRoot.threadId, { q: "Re:" }).map((m) => m.id), [threadReply.id]);
  assert.deepEqual(store.listThread(threadRoot.threadId, { limit: 1 }).map((m) => m.id), [threadRoot.id]);
  assert.deepEqual(store.overdue(now, { q: "卡点" }).map((m) => m.id).sort(), [overdueHit.id, threadRoot.id].sort());
  assert.deepEqual(store.overdue(now, { q: "thread" }).map((m) => m.id), [], "q is literal, not a column match");

  const seen = { overdue: [], thread: [] };
  const spy = {
    ...store,
    overdue: (nowArg, opts) => {
      seen.overdue.push(opts);
      return store.overdue(nowArg, opts);
    },
    listThread: (id, opts) => {
      seen.thread.push({ id, opts });
      return store.listThread(id, opts);
    },
  };

  const h = await harness(spy);
  try {
    const overdue = await h.json(
      "GET",
      `/api/agent-messages?overdue=1&q=${encodeURIComponent("卡点")}&state=open&to=role:tide-steward&thread=${encodeURIComponent(threadRoot.threadId)}`,
    );
    assert.equal(overdue.status, 200);
    assert.deepEqual(overdue.body.messages.map((m) => m.id), [threadRoot.id]);
    assert.equal(seen.overdue.at(-1).q, "卡点", "route must hand q to store.overdue");
    assert.deepEqual(seen.overdue.at(-1).states, ["open"], "route must hand state to store.overdue");
    assert.equal(seen.overdue.at(-1).to, "role:tide-steward");
    assert.equal(seen.overdue.at(-1).thread, threadRoot.threadId);

    const wildcard = await h.json("GET", `/api/agent-messages?overdue=1&q=${encodeURIComponent("100%")}`);
    assert.deepEqual(wildcard.body.messages.map((m) => m.id), [overdueHit.id], "% stays literal in the SQL pushdown");

    const thread = await h.json(
      "GET",
      `/api/agent-messages?thread=${encodeURIComponent(threadRoot.threadId)}&q=${encodeURIComponent("卡点")}&state=open&to=role:tide-steward`,
    );
    assert.equal(thread.status, 200);
    assert.deepEqual(thread.body.messages.map((m) => m.id), [threadRoot.id]);
    assert.equal(seen.thread.at(-1).id, threadRoot.threadId);
    assert.equal(seen.thread.at(-1).opts.q, "卡点", "route must hand q to store.listThread");
    assert.deepEqual(seen.thread.at(-1).opts.states, ["open"]);
    assert.equal(seen.thread.at(-1).opts.to, "role:tide-steward");
    assert.equal(typeof seen.thread.at(-1).opts.limit, "number");
  } finally {
    await h.close();
  }
});

test("server.js mounts registerAgentMessageRoutes(app, ctx)", () => {
  const src = readFileSync(fileURLToPath(new URL("../../server.js", import.meta.url)), "utf8");
  assert.match(src, /import \{ registerAgentMessageRoutes \} from "\.\/server\/routes\/agent-messages\.js"/);
  assert.match(src, /registerAgentMessageRoutes\(app, ctx\)/);
});

test("ctx.resolveUser（facet 应用口径）：判不出人=401，不回落 cell 主人；判出人=200", async () => {
  const { store } = freshStore();
  const denied = await harness(store, { resolveUser: () => null, authEnabled: true });
  try {
    const r = await denied.json("GET", "/api/agent-messages");
    assert.equal(r.status, 401, "anonymous on a resolveUser host must be refused, not treated as owner");
  } finally {
    await denied.close();
  }
  const allowed = await harness(store, { resolveUser: () => ({ email: "owner@local", groups: [] }), authEnabled: true });
  try {
    const r = await allowed.json("GET", "/api/agent-messages");
    assert.equal(r.status, 200);
    assert.equal(r.body.ok, true);
  } finally {
    await allowed.close();
  }
});

test("ctx.resolveUser actor：facet 口径下 ack/reply/resolve 审计地址取自 resolveUser（不写 req.user）", async () => {
  const { store } = freshStore();
  const ask = env({ form: "ask", title: "本地 /comm 回复", body: "请看", now: 1_000_000 });
  store.insert(ask);
  const h = await harness(store, { resolveUser: () => ({ email: "owner@local", groups: [] }), authEnabled: true });
  try {
    const ack = await h.json("POST", `/api/agent-messages/${ask.id}/ack`, {});
    assert.equal(ack.status, 200);
    assert.equal(ack.body.message.ackedBy, "user:owner@local");

    const ask2 = env({ form: "ask", title: "本地 /comm 回复 2", body: "请看", now: 1_000_001 });
    store.insert(ask2);
    const replied = await h.json("POST", `/api/agent-messages/${ask2.id}/reply`, { body: "收到，已处理" });
    assert.equal(replied.status, 200, JSON.stringify(replied.body));
    assert.deepEqual(replied.body.reply.from, { kind: "user", id: "owner@local" });
    assert.equal(replied.body.parent.answeredBy, "user:owner@local");

    const resolved = await h.json("POST", `/api/agent-messages/${ask2.id}/resolve`, { note: "done" });
    assert.equal(resolved.status, 200);
    assert.equal(resolved.body.message.resolvedBy, "user:owner@local");
  } finally {
    await h.close();
  }
});

test("facet 可见面接线：facet/index.js 挂同一份路由（facet 库），薄 SPA 有 #/comm 视图", () => {
  const src = readFileSync(fileURLToPath(new URL("../../facet/index.js", import.meta.url)), "utf8");
  // facet 侧经 facet-runtime 的统一边界取路由；runtime 再 re-export 根 server/routes（不复制实现）。
  assert.match(src, /import \{ registerAgentMessageRoutes \} from "\.\.\/packages\/facet-runtime\/src\/index\.js"/);
  assert.match(src, /registerAgentMessageRoutes\(app, \{/);
  assert.match(src, /authEnabled: true/);
  assert.match(src, /FACET_AGENT_MSG_DATABASE_URL: process\.env\.FACET_PG_URI/);
  const runtime = readFileSync(fileURLToPath(new URL("../../packages/facet-runtime/src/runtime.js", import.meta.url)), "utf8");
  assert.match(runtime, /registerAgentMessageRoutes,[\s\S]{0,160}from "\.\.\/\.\.\/\.\.\/server\/routes\/agent-messages\.js"/);
  const app = readFileSync(fileURLToPath(new URL("../../facet/web/src/App.tsx", import.meta.url)), "utf8");
  // facet 薄壳路由已按路由懒加载拆分（tide/facet-web-lazy）：共享页以 lazy(() => import(...)) 引用。
  assert.match(app, /lazy\(\(\) =>\s*\n?\s*import\("@platform\/core\/shared\/pages\/CommCenterPage"\)/);
  assert.match(app, /if \(path === "#\/comm"\) return user \? "comm" : "intro"/);
  assert.match(app, /view === "comm" &&/);
});
