// Unit tests — platform side of the zhiyu comm adapter (add-zhiyu-agent-comm-adapter 1.2).
// Run: node --test lib/zhiyu-comm-adapter.test.mjs
//
// Pure mapping + injected fetch (no network, no ledger):
//   A1 roomIdFromRefs only accepts zhiyu_room:<id>
//   A2 buildZhiyuCommRequest: skipped reasons, URL, headers, body
//   A3 deliverMessageToZhiyu: 500 / network throw → {ok:false,error} (never throws);
//      success JSON → {ok:true,roomId,messageId,seq,duplicate}
//   A5 garbage inputs never throw and never fake success

import test from "node:test";
import assert from "node:assert/strict";

import {
  roomIdFromRefs,
  buildZhiyuCommRequest,
  deliverMessageToZhiyu,
} from "./zhiyu-comm-adapter.js";

const ENV = {
  CELL_GATEWAY_SECRET: "cell-token-for-tests",
  CELL_USER_EMAIL: "alice@example.com",
  GATEWAY_INTERNAL_URL: "http://127.0.0.1:3999/",
};

const msg = (over = {}) => ({
  id: "amsg_1",
  threadId: "thr_1",
  from: { kind: "role", id: "tide-worker" },
  to: { kind: "role", id: "tide-steward" },
  form: "request",
  title: "卡点",
  body: "请看",
  refs: ["task:t1", "zhiyu_room:zyroom_1", "change:c1"],
  ...over,
});

test("A1 roomIdFromRefs：只认 zhiyu_room:<id>，多个取第一个，脏数据返回 null", () => {
  assert.equal(roomIdFromRefs(["task:t1", "zhiyu_room:zyroom_1", "change:c1"]), "zyroom_1");
  assert.equal(roomIdFromRefs(["zhiyu_room:first", "zhiyu_room:second"]), "first");
  assert.equal(roomIdFromRefs(["task:t1", "change:c1"]), null);
  assert.equal(roomIdFromRefs([]), null);
  assert.equal(roomIdFromRefs(null), null);
  assert.equal(roomIdFromRefs("zhiyu_room:zyroom_1"), null);
  assert.equal(roomIdFromRefs(["zhiyu_room:"]), null, "空 id 不猜");
  assert.equal(roomIdFromRefs(["zhiyu_room:zy room"]), null, "含空白不猜");
  assert.equal(roomIdFromRefs([123, null, "zhiyu_room:zyroom_2"]), "zyroom_2");
});

test("A2 buildZhiyuCommRequest：无 ref / 缺身份 skipped；合法请求 URL/headers/body 正确", () => {
  const noRef = buildZhiyuCommRequest(msg({ refs: ["task:t1"] }), ENV);
  assert.deepEqual(noRef, { ok: false, skipped: "no_zhiyu_room_ref" });

  const noSecret = buildZhiyuCommRequest(msg(), { ...ENV, CELL_GATEWAY_SECRET: "" });
  assert.deepEqual(noSecret, { ok: false, skipped: "no_zhiyu_identity" });
  const noEmail = buildZhiyuCommRequest(msg(), { ...ENV, CELL_USER_EMAIL: " " });
  assert.deepEqual(noEmail, { ok: false, skipped: "no_zhiyu_identity" });

  const ok = buildZhiyuCommRequest(msg(), ENV);
  assert.equal(ok.ok, true);
  assert.equal(ok.roomId, "zyroom_1");
  assert.ok(ok.url.endsWith("/api/zhiyu/comm/rooms/zyroom_1/messages"), ok.url);
  assert.equal(ok.headers["x-cloud-gateway-secret"], ENV.CELL_GATEWAY_SECRET);
  assert.equal(ok.headers["x-actor-email"], ENV.CELL_USER_EMAIL);
  assert.equal(ok.headers["content-type"], "application/json");
  assert.equal(ok.body.messageId, "amsg_1");
  assert.equal(ok.body.threadId, "thr_1");
  assert.equal(ok.body.from, "role:tide-worker");
  assert.equal(ok.body.content, "卡点\n\n请看");
  assert.equal(ok.body.form, "request");
  assert.deepEqual(ok.body.refs, ["task:t1", "zhiyu_room:zyroom_1", "change:c1"]);

  // 无 GATEWAY_INTERNAL_URL 时回退到本机网关端口
  const fallback = buildZhiyuCommRequest(msg(), { CELL_GATEWAY_SECRET: "s", CELL_USER_EMAIL: "a@b.c", GATEWAY_PORT: "3081" });
  assert.equal(fallback.url, "http://127.0.0.1:3081/api/zhiyu/comm/rooms/zyroom_1/messages");
});

test("A3 deliverMessageToZhiyu：500 / 网络异常都返回 {ok:false,error} 不抛；成功解析 seq/duplicate", async () => {
  let seen = null;
  const okFetch = async (url, init) => {
    seen = { url, init, body: JSON.parse(init.body) };
    return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true, seq: 7, messageId: "amsg_1", duplicate: false }) };
  };
  const ok = await deliverMessageToZhiyu(msg(), { env: ENV, fetchImpl: okFetch });
  assert.equal(ok.ok, true);
  assert.equal(ok.roomId, "zyroom_1");
  assert.equal(ok.messageId, "amsg_1");
  assert.equal(ok.seq, 7);
  assert.equal(ok.duplicate, false);
  assert.equal(seen.init.method, "POST");
  assert.ok(seen.url.endsWith("/api/zhiyu/comm/rooms/zyroom_1/messages"));
  assert.equal(seen.body.messageId, "amsg_1");

  const dup = await deliverMessageToZhiyu(msg(), {
    env: ENV,
    fetchImpl: async () => ({ ok: true, status: 200, text: async () => JSON.stringify({ ok: true, seq: 7, duplicate: true }) }),
  });
  assert.equal(dup.ok, true);
  assert.equal(dup.duplicate, true);

  const http500 = await deliverMessageToZhiyu(msg(), {
    env: ENV,
    fetchImpl: async () => ({ ok: false, status: 500, text: async () => JSON.stringify({ error: "projection failed" }) }),
  });
  assert.equal(http500.ok, false);
  assert.equal(http500.status, 500);
  assert.equal(http500.error, "projection failed");

  const networkThrow = await deliverMessageToZhiyu(msg(), {
    env: ENV,
    fetchImpl: async () => {
      throw new Error("connect ECONNREFUSED");
    },
  });
  assert.equal(networkThrow.ok, false);
  assert.match(networkThrow.error, /ECONNREFUSED/);

  const noFetch = await deliverMessageToZhiyu(msg(), { env: ENV, fetchImpl: null });
  assert.equal(noFetch.ok, false);
  assert.ok(noFetch.error);

  // skipped paths never reach fetch
  let called = 0;
  const skip = await deliverMessageToZhiyu(msg({ refs: ["task:t1"] }), {
    env: ENV,
    fetchImpl: async () => {
      called += 1;
      return { ok: true, status: 200, text: async () => "{}" };
    },
  });
  assert.deepEqual(skip, { ok: false, skipped: "no_zhiyu_room_ref" });
  assert.equal(called, 0, "skipped must not initiate a request");
});

test("A5 垃圾输入（null/空对象）不抛、不伪造成功", async () => {
  const outNull = await deliverMessageToZhiyu(null, {
    env: ENV,
    fetchImpl: async () => ({ ok: true, status: 200, text: async () => "{}" }),
  });
  assert.equal(outNull.ok, false);
  assert.equal(outNull.skipped, "no_zhiyu_room_ref");

  const outEmpty = await deliverMessageToZhiyu({}, { env: ENV, fetchImpl: async () => ({ ok: true, status: 200, text: async () => "{}" }) });
  assert.equal(outEmpty.ok, false);
  assert.equal(outEmpty.skipped, "no_zhiyu_room_ref");

  // 非 2xx 的空响应体：结构化 error，不抛
  const emptyFail = await deliverMessageToZhiyu(msg(), {
    env: ENV,
    fetchImpl: async () => ({ ok: false, status: 502, text: async () => "" }),
  });
  assert.equal(emptyFail.ok, false);
  assert.equal(emptyFail.error, "http_502");
});