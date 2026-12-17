// 自建 desk 桥（替换 Chatwoot，2026-12-17）：
// 契约与原 chatwoot-bridge 同形；后端从 Chatwoot API 换成 facet 线程面。
import test from "node:test";
import assert from "node:assert/strict";
import { ensureContact, openConversation, handoffToChatwoot } from "./desk-bridge.js";

const mkFetch = (routes) => async (url, init = {}) => {
  for (const [re, handler] of routes) {
    if (re.test(url)) {
      const r = handler(url, init);
      return { ok: r.status < 400, status: r.status, text: async () => JSON.stringify(r.body) };
    }
  }
  return { ok: false, status: 404, text: async () => JSON.stringify({ error: "no route" }) };
};

test("ensureContact：缺 identifier → fail-closed（不猜访客）", async () => {
  await assert.rejects(() => ensureContact({ fetchImpl: mkFetch([]) }), /identifier 为空/);
});

test("ensureContact：有线程 → contactId 用宿主 taskId；无线程 → synthetic", async () => {
  const withThread = mkFetch([[/\/api\/tide\/threads\?origin=/, () => ({ status: 200, body: { threads: [{ taskId: "bl-x--1.1" }] } })]]);
  const a = await ensureContact({ identifier: "wx:u1", fetchImpl: withThread });
  assert.equal(a.contactId, "bl-x--1.1");
  assert.equal(a.exists, true);

  const empty = mkFetch([[/\/api\/tide\/threads\?origin=/, () => ({ status: 200, body: { threads: [] } })]]);
  const b = await ensureContact({ identifier: "wx:u2", fetchImpl: empty });
  assert.equal(b.contactId, "visitor:wx:u2");
  assert.equal(b.exists, false);
});

test("openConversation：缺 taskId → 拒绝（自建 desk 以卡为宿主）", async () => {
  await assert.rejects(() => openConversation({ identifier: "wx:u1", fetchImpl: mkFetch([]) }), /缺支撑卡 taskId/);
});

test("openConversation：POST 到 /api/tide/tasks/:id/thread，summary 作首条 human 消息", async () => {
  let seen = null;
  const f = mkFetch([[/\/api\/tide\/tasks\/bl-x--1\.1\/thread$/, (url, init) => {
    seen = JSON.parse(init.body);
    return { status: 200, body: { message: { id: 42 } } };
  }]]);
  const r = await openConversation({ taskId: "bl-x--1.1", identifier: "wx:u1", summary: "AI 已知：客户问退款", fetchImpl: f });
  assert.equal(r.conversationId, "bl-x--1.1");
  assert.equal(r.messageId, 42);
  assert.equal(seen.message.kind, "human");
  assert.match(seen.message.body, /退款/);
  assert.equal(seen.message.meta.origin, "wx:u1");
});

test("handoffToChatwoot：开线程 + 认领，ownership=human，backend=facet-desk", async () => {
  const f = mkFetch([
    [/\/thread$/, () => ({ status: 200, body: { message: { id: 7 } } })],
    [/\/thread\/claim$/, (url, init) => {
      const b = JSON.parse(init.body);
      assert.equal(b.owner, "human");
      return { status: 200, body: { ownership: "human" } };
    }],
  ]);
  const r = await handoffToChatwoot({ taskId: "bl-x--1.1", identifier: "wx:u1", fetchImpl: f });
  assert.equal(r.conversationId, "bl-x--1.1");
  assert.equal(r.ownership, "human");
  assert.equal(r.backend, "facet-desk");
});

test("HTTP 非 2xx → 抛错并带状态与后端 detail（不静默降级）", async () => {
  const f = mkFetch([[/\/api\/tide\/threads/, () => ({ status: 500, body: { error: "db down" } })]]);
  await assert.rejects(() => ensureContact({ identifier: "x", fetchImpl: f }), /500.*db down/);
});
