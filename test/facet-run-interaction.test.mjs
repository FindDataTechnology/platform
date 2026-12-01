// facet-agui-run-and-review — client write/stream contract: op allowlist,
// owner header, idempotent replay, start/pause routing, anchored selection
// validation, and unconfigured = zero requests.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createRunDomainClient, validateSelections } from "../facet/run-domain-client.js";

const ENV = { RUN_DOMAIN_BASE_URL: "http://rd", FACET_INTERNAL_TOKEN: "t" };
const viewWithFleet = (id) => ({ blocks: [{ block: "decisions", state: "ready" }], fleet: { id } });

function res(status, body) {
  return { status, ok: status >= 200 && status < 300, json: () => Promise.resolve(body) };
}

describe("run-domain client — anchored selections", () => {
  it("empty ok; missing quote refused (原文已变更); over-cap refused", () => {
    assert.deepEqual(validateSelections(undefined), { ok: true, selections: [] });
    assert.equal(validateSelections([{ comment: "x" }]).ok, false);
    assert.match(validateSelections([{ comment: "x" }]).error, /原文已变更/);
    const big = Array.from({ length: 20 }, () => ({ quote: "x".repeat(200) }));
    assert.equal(validateSelections(big, { maxBytes: 100 }).ok, false);
    assert.deepEqual(validateSelections([{ quote: " 原文 ", comment: " 改 " }]).selections[0], { quote: "原文", comment: "改" });
  });
});

describe("run-domain client — controlled write", () => {
  it("unconfigured: answerDecision/ setState make zero requests", async () => {
    let called = 0;
    const c = createRunDomainClient({ env: {}, fetchImpl: () => { called++; return Promise.resolve(res(200, {})); } });
    assert.equal((await c.answerDecision({ ownerEmail: "o", packId: "p", decisionId: "D", op: "approve", choice: "x" })).status, "unconfigured");
    assert.equal((await c.setState({ ownerEmail: "o", packId: "p", state: "active" })).status, "unconfigured");
    assert.equal(called, 0);
  });

  it("answerDecision posts to the run fleet with x-facet-owner + folded note", async () => {
    const calls = [];
    const fetchImpl = (url, opt) => {
      calls.push({ url, opt });
      if (url.includes("/run-readout")) return Promise.resolve(res(200, viewWithFleet("F1")));
      return Promise.resolve(res(200, { decision: { id: "D1" } }));
    };
    const c = createRunDomainClient({ env: ENV, fetchImpl });
    const r = await c.answerDecision({ ownerEmail: "a@x", packId: "p", decisionId: "D1", op: "approve", choice: "yes", selections: [{ quote: "原文", comment: "改这里" }] });
    assert.equal(r.status, "ok");
    const post = calls.find((x) => x.opt.method === "POST");
    assert.match(post.url, /\/api\/fleets\/F1\/decisions\/D1\/approve$/);
    assert.equal(post.opt.headers["x-facet-owner"], "a@x");
    const body = JSON.parse(post.opt.body);
    assert.equal(body.choice, "yes");
    assert.match(body.note, /原文/);
    assert.match(body.note, /改这里/);
  });

  it("answerDecision: 409 already → idempotent ok; op outside allowlist refused", async () => {
    const fetchImpl = (url) => (url.includes("/run-readout") ? Promise.resolve(res(200, viewWithFleet("F1"))) : Promise.resolve(res(409, { error: "already resolved" })));
    const c = createRunDomainClient({ env: ENV, fetchImpl });
    const r = await c.answerDecision({ ownerEmail: "a", packId: "p", decisionId: "D1", op: "approve", choice: "x" });
    assert.equal(r.status, "ok");
    assert.equal(r.idempotent, true);
    const bad = await c.answerDecision({ ownerEmail: "a", packId: "p", decisionId: "D1", op: "execute-now" });
    assert.equal(bad.status, "error");
    assert.equal(bad.code, "op_not_allowed");
  });

  it("setState: active→POST /start, paused→PATCH state; forwards idempotency key", async () => {
    const calls = [];
    const fetchImpl = (url, opt) => {
      calls.push({ url, opt });
      return url.includes("/run-readout") ? Promise.resolve(res(200, viewWithFleet("F1"))) : Promise.resolve(res(200, {}));
    };
    const c = createRunDomainClient({ env: ENV, fetchImpl });
    await c.setState({ ownerEmail: "a", packId: "p", state: "active", idempotencyKey: "k1" });
    await c.setState({ ownerEmail: "a", packId: "p", state: "paused" });
    const writes = calls.filter((x) => x.opt.method !== "GET");
    assert.equal(writes[0].opt.method, "POST");
    assert.match(writes[0].url, /\/api\/fleets\/F1\/start$/);
    assert.equal(writes[0].opt.headers["x-facet-idempotency-key"], "k1");
    assert.equal(writes[1].opt.method, "PATCH");
    assert.equal(JSON.parse(writes[1].opt.body).state, "paused");
  });
});
