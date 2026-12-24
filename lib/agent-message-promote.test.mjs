// ── resolved → 永忆晋升契约（openspec: add-facet-comm-center 2.2）─────────────
//
// 全用注入的假 memory client（记录调用、可抛错），不连 MCP、不连网、不碰真永忆。
// 负例对照在每段末尾：把被测的那条判据抽掉，断言应能变红——这就是「判据有区分力」。
import test from "node:test";
import assert from "node:assert/strict";

import {
  PROMOTABLE_FORMS,
  promotionCandidate,
  promoteResolvedMessage,
  queryHits,
  toolResultJson,
} from "./agent-message-promote.js";

const T0 = 1_700_000_000_000;

function msg(over = {}) {
  return {
    id: "amsg_fixed_1",
    threadId: "thr_fixed_1",
    from: { kind: "role", id: "tide-worker" },
    to: { kind: "role", id: "tide-steward" },
    form: "request",
    title: "旧 sqlite 影子台账 vs PG 真台账",
    body: "按卡给的 --db 跑 ok:false",
    refs: ["task:card-1", "change:foo"],
    state: "resolved",
    resolution: "已修：走 PG 台账（TIDE_PG_*）",
    ...over,
  };
}

/** 假 memory client：记录每次调用；`hit` 模拟已存在锚，`fail` 模拟写失败。 */
function fakeMemory({ hit = false, failWrite = null, failQuery = null } = {}) {
  const calls = { query: [], write: [] };
  return {
    calls,
    async query(args) {
      calls.query.push(args);
      if (failQuery) throw failQuery;
      return hit ? { results: [{ path: "note/promoted.md" }] } : { results: [] };
    },
    async writePage(args) {
      calls.write.push(args);
      if (failWrite) throw failWrite;
      return { path: `note/${args.metadata?.message_id}.md`, type: args.type };
    },
  };
}

// ── A1：候选判定（纯函数，无 IO）────────────────────────────────────────────

test("A1 promotionCandidate: request/ask/handoff/delegate + resolved + 非空 resolution → 候选", () => {
  for (const form of PROMOTABLE_FORMS) {
    const c = promotionCandidate(msg({ form }), { now: T0 });
    assert.ok(c, `${form} resolved with resolution must be a candidate`);
    assert.equal(c.metadata.form, form);
    assert.equal(c.metadata.message_id, "amsg_fixed_1");
    assert.equal(c.metadata.thread_id, "thr_fixed_1");
    assert.equal(c.metadata.source, "agent_messages");
    assert.deepEqual(c.metadata.refs, ["task:card-1", "change:foo"]);
    assert.equal(c.metadata.as_of, new Date(T0).toISOString());
    assert.ok(c.title.startsWith("[交流中心] "), c.title);
    assert.ok(c.body.includes("已修：走 PG 台账（TIDE_PG_*）"), "body carries the resolution");
    assert.ok(c.body.includes("role:tide-worker → role:tide-steward"), "body carries from → to");
    assert.ok(c.body.includes("thr_fixed_1"), "body carries the thread");
  }
});

test("A1 负例：notice / open / 空 resolution / 非对象 一律 null", () => {
  assert.equal(promotionCandidate(msg({ form: "notice" })), null);
  assert.equal(promotionCandidate(msg({ form: "topic" })), null);
  assert.equal(promotionCandidate(msg({ form: "alert" })), null);
  assert.equal(promotionCandidate(msg({ state: "open" })), null);
  assert.equal(promotionCandidate(msg({ state: "acked" })), null);
  assert.equal(promotionCandidate(msg({ resolution: "" })), null);
  assert.equal(promotionCandidate(msg({ resolution: "   " })), null);
  assert.equal(promotionCandidate(msg({ resolution: null })), null);
  assert.equal(promotionCandidate(null), null);
  // 负例对照：把 state 放回 resolved，同一份对象立刻成为候选——
  // 说明上面的 null 不是「函数永远返回 null」，而是这条判据真的在判。
  assert.ok(promotionCandidate(msg({ state: "resolved" })));
});

test("A1 截断：title ≤ 80、body ≤ 4000、refs 只取前 8 条", () => {
  const longTitle = "卡".repeat(200);
  const longResolution = "结".repeat(5000);
  const manyRefs = Array.from({ length: 12 }, (_, i) => `task:t${i}`);
  const c = promotionCandidate(msg({ title: longTitle, resolution: longResolution, refs: manyRefs }));
  assert.ok(c.title.length <= 80, `title length ${c.title.length}`);
  assert.ok(c.body.length <= 4000, `body length ${c.body.length}`);
  assert.equal(c.metadata.refs.length, 8);
  assert.equal(c.metadata.refs[0], "task:t0");
});

test("A1 metadata 只含 scalar / array-of-scalar（永忆 write_page 的约束）", () => {
  const c = promotionCandidate(msg());
  for (const [k, v] of Object.entries(c.metadata)) {
    const ok = typeof v === "string" || typeof v === "number" || typeof v === "boolean"
      || (Array.isArray(v) && v.every((x) => typeof x === "string" || typeof x === "number" || typeof x === "boolean"));
    assert.ok(ok, `metadata.${k} must be scalar or array-of-scalar (got ${JSON.stringify(v)})`);
  }
});

// ── A2：首次晋升写一次 ─────────────────────────────────────────────────────

test("A2 首次：memory_query 一次（查锚），随后 memory_write_page 一次，参数 type=note + 全套 metadata", async () => {
  const memory = fakeMemory();
  const res = await promoteResolvedMessage(msg(), { memory, env: {}, now: T0 });
  assert.equal(res.ok, true, JSON.stringify(res));
  assert.equal(memory.calls.query.length, 1);
  assert.equal(memory.calls.write.length, 1);

  const q = memory.calls.query[0];
  assert.equal(q.filter.metadata.source, "agent_messages");
  assert.equal(q.filter.metadata.message_id, "amsg_fixed_1");
  assert.equal(q.q, "amsg_fixed_1");

  const w = memory.calls.write[0];
  assert.equal(w.type, "note");
  assert.ok(w.title.startsWith("[交流中心] "));
  assert.ok(w.body.includes("已修：走 PG 台账（TIDE_PG_*）"));
  for (const key of ["source", "message_id", "thread_id", "form", "refs", "as_of"]) {
    assert.ok(key in w.metadata, `write metadata missing ${key}`);
  }
  assert.equal(w.metadata.message_id, "amsg_fixed_1");
  assert.equal(w.metadata.thread_id, "thr_fixed_1");
  assert.equal(w.metadata.form, "request");
  assert.equal(w.metadata.as_of, new Date(T0).toISOString());
});

// ── A3：幂等 ───────────────────────────────────────────────────────────────

test("A3 幂等：memory_query 命中锚 → 不再 write，返回 {ok:true, skipped:'already_promoted'}", async () => {
  const memory = fakeMemory({ hit: true });
  const res = await promoteResolvedMessage(msg(), { memory, env: {}, now: T0 });
  assert.deepEqual(res, { ok: true, skipped: "already_promoted" });
  assert.equal(memory.calls.write.length, 0, "an existing anchor must not be written again");
});

test("A3 负例对照：去掉幂等（client 永远查无）时同一消息晋升两次会写两次——所以上面的断言有区分力", async () => {
  const memory = fakeMemory({ hit: false });
  await promoteResolvedMessage(msg(), { memory, env: {}, now: T0 });
  await promoteResolvedMessage(msg(), { memory, env: {}, now: T0 });
  assert.equal(memory.calls.write.length, 2, "without idempotency the second call writes again (that is what A3 catches)");
});

// ── A4：非候选 / 无配置 / 写失败 都不抛 ─────────────────────────────────────

test("A4 非候选：{ok:false, skipped:'not_eligible'} 且完全不触碰 memory", async () => {
  for (const over of [{ form: "notice" }, { state: "open" }, { resolution: "" }]) {
    const memory = fakeMemory();
    const res = await promoteResolvedMessage(msg(over), { memory, env: {}, now: T0 });
    assert.deepEqual(res, { ok: false, skipped: "not_eligible" });
    assert.equal(memory.calls.query.length + memory.calls.write.length, 0, JSON.stringify(over));
  }
});

test("A4 CELL_MEMORY_* 未设：{ok:false, skipped:'no_memory_config'}，不抛、不碰网络", async () => {
  const res = await promoteResolvedMessage(msg(), { env: {}, now: T0 });
  assert.deepEqual(res, { ok: false, skipped: "no_memory_config" });
});

test("A4 负例对照：CELL_MEMORY_* 齐全但没注入 client 时会去铸令牌——用它证明上面那条是「配置判据」而不是「函数永远 skip」", async () => {
  const env = {
    CELL_MEMORY_ENABLED: "1",
    CELL_MEMORY_URL: "http://127.0.0.1:1",
    CELL_MEMORY_PLATFORM_TOKEN: "test-platform-token",
    CELL_MEMORY_DATA: "/tmp/never-used",
  };
  const res = await promoteResolvedMessage(msg(), { env, now: T0 });
  assert.equal(res.ok, false);
  assert.notEqual(res.skipped, "no_memory_config", "with a full config the no_memory_config branch must not fire");
  assert.ok(String(res.error ?? "").length > 0, JSON.stringify(res));
});

test("A4 MCP isError 不是「静默成功」：toolResultJson 抛错，写被拒时 promote 返回 {ok:false, error}", async () => {
  // MCP 的业务失败形状：content 里有文本、isError=true，**不 throw**。
  const mcpErr = {
    isError: true,
    content: [{ type: "text", text: "forbidden_project: not allowed to write" }],
  };
  assert.throws(() => toolResultJson(mcpErr), /forbidden_project/);

  // 端到端：writePage 走真实包装（toolResultJson）→ 被拒的写必须变成 ok:false。
  const calls = { query: [], write: [] };
  const memory = {
    async query(args) {
      calls.query.push(args);
      return toolResultJson({ content: [{ type: "text", text: '{"results":[]}' }] });
    },
    async writePage(args) {
      calls.write.push(args);
      return toolResultJson(mcpErr);
    },
  };
  const res = await promoteResolvedMessage(msg(), { memory, env: {}, now: T0 });
  assert.equal(res.ok, false, JSON.stringify(res));
  assert.match(res.error, /forbidden_project/);
  assert.equal(calls.write.length, 1);

  // 负例对照：同一条 MCP 结果去掉 isError 后是成功文本——所以上面的 red 来自 isError 判据，
  // 不是「toolResultJson 永远抛错」。
  assert.deepEqual(
    toolResultJson({ content: [{ type: "text", text: '{"ok":true,"path":"note/x.md"}' }] }),
    { ok: true, path: "note/x.md" },
  );
  assert.equal(toolResultJson({ content: [] }), null);

  // query 被拒同理：不写、返回 error。
  const qOnly = {
    async query() {
      return toolResultJson(mcpErr);
    },
    async writePage() {
      throw new Error("must not be called");
    },
  };
  const qres = await promoteResolvedMessage(msg(), { memory: qOnly, env: {}, now: T0 });
  assert.equal(qres.ok, false);
  assert.match(qres.error, /forbidden_project/);
});

test("A4 有界等待：永忆挂住时 resolve 不被一起挂住——超时降级 {ok:false, error:'timed out'}", async () => {
  // 一个永不返回的 client（undici 的 fetch 没有整体超时，真实永忆挂住就是这个形状）。
  const hung = {
    async query() {
      return new Promise(() => {});
    },
    async writePage() {
      return new Promise(() => {});
    },
  };
  const started = Date.now();
  const res = await promoteResolvedMessage(msg(), {
    memory: hung,
    env: { FACET_MSG_PROMOTE_TIMEOUT_MS: "50" },
    now: T0,
  });
  const elapsed = Date.now() - started;
  assert.equal(res.ok, false, JSON.stringify(res));
  assert.match(res.error, /timed out after 50ms/);
  assert.ok(elapsed < 1000, `must not wait on a hung memory (took ${elapsed}ms)`);

  // 负例对照：同一个 50ms 预算下，一个 5ms 就返回的 client 仍然是 ok:true——
  // 所以上面的 red 来自「挂住」，不是「超时预算总是判红」。
  const fast = fakeMemory();
  const okRes = await promoteResolvedMessage(msg(), {
    memory: fast,
    env: { FACET_MSG_PROMOTE_TIMEOUT_MS: "50" },
    now: T0,
  });
  assert.equal(okRes.ok, true, JSON.stringify(okRes));
  assert.equal(fast.calls.write.length, 1);
});

test("A4 write 抛错：{ok:false, error} 不抛", async () => {
  const memory = fakeMemory({ failWrite: new Error("fd-memory 500") });
  const res = await promoteResolvedMessage(msg(), { memory, env: {}, now: T0 });
  assert.equal(res.ok, false);
  assert.match(res.error, /fd-memory 500/);
  assert.equal(memory.calls.query.length, 1);
});

test("A4 query 抛错：{ok:false, error} 不抛，且不写", async () => {
  const memory = fakeMemory({ failQuery: new Error("query timeout") });
  const res = await promoteResolvedMessage(msg(), { memory, env: {}, now: T0 });
  assert.equal(res.ok, false);
  assert.match(res.error, /query timeout/);
  assert.equal(memory.calls.write.length, 0);
});

test("A4 回滚闸 FACET_MSG_PROMOTE=0：{ok:false, skipped:'disabled'}，零调用", async () => {
  const memory = fakeMemory();
  const res = await promoteResolvedMessage(msg(), { memory, env: { FACET_MSG_PROMOTE: "0" }, now: T0 });
  assert.deepEqual(res, { ok: false, skipped: "disabled" });
  assert.equal(memory.calls.query.length + memory.calls.write.length, 0);
});

// ── queryHits：几种真实返回形状 ─────────────────────────────────────────────

test("queryHits 统一 memory_query 的返回形状（数组 / results / count / found / 空）", () => {
  assert.equal(queryHits(null), 0);
  assert.equal(queryHits([]), 0);
  assert.equal(queryHits([{ path: "x" }]), 1);
  assert.equal(queryHits({ results: [] }), 0);
  assert.equal(queryHits({ results: [{ path: "x" }, { path: "y" }] }), 2);
  assert.equal(queryHits({ pages: [{ path: "x" }] }), 1);
  assert.equal(queryHits({ count: 3 }), 3);
  assert.equal(queryHits({ found: true }), 1);
  assert.equal(queryHits({ error: "forbidden_project" }), 0);
});
