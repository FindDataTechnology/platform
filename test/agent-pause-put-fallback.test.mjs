// agent-pause-put-fallback — setAgentPaused / upsert recovers on PUT 422.
//
// The registry's PUT validates a NARROWER shape than its own GET returns, so the
// GET-merge-PUT that setAgentPaused performs is rejected with 422
// (model_attributes_type, live finding 2026-10-07). upsert must fall back to the
// create-side register twin on 422 (like it already does on 404), but must NOT
// mask auth failures (401/403). Exercised through setAgentPaused with an injected
// fetchImpl — no network, no registry.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { setAgentPaused } from "../lib/agent-serving.js";

const ENTRY = { name: "svc", metadata: { paused: false } };
const ok = (body) => ({ ok: true, status: 200, json: () => Promise.resolve(body) });
const fail = (status) => ({ ok: false, status, json: () => Promise.resolve({ detail: "x" }) });

// route fake fetch by (method, path)
function makeFetch({ get, put, register }) {
  const calls = [];
  const f = (path, init = {}) => {
    const method = (init.method || "GET").toUpperCase();
    calls.push(`${method} ${path}`);
    if (method === "GET") return Promise.resolve(get);
    if (method === "PUT") return Promise.resolve(typeof put === "function" ? put() : put);
    if (method === "POST" && path === "/api/agents/register") return Promise.resolve(typeof register === "function" ? register() : register);
    return Promise.resolve(fail(500));
  };
  f.calls = calls;
  return f;
}

const base = { registryUrl: "http://r", token: "t", agentPath: "/svc-abc" };

describe("setAgentPaused — upsert PUT fallback", () => {
  it("PUT 422 (shape reject) falls back to register and succeeds", async () => {
    const fetchImpl = makeFetch({ get: ok(ENTRY), put: fail(422), register: ok({ ok: true }) });
    const out = await setAgentPaused({ ...base, fetchImpl, paused: true });
    assert.equal(out.paused, true);
    assert.ok(fetchImpl.calls.includes("PUT /api/agents/svc-abc"));
    assert.ok(fetchImpl.calls.includes("POST /api/agents/register"), "must fall back to register on 422");
  });

  it("PUT 404 (not created) still falls back to register (regression)", async () => {
    const fetchImpl = makeFetch({ get: ok(ENTRY), put: fail(404), register: ok({ ok: true }) });
    const out = await setAgentPaused({ ...base, fetchImpl, paused: false });
    assert.equal(out.paused, false);
    assert.ok(fetchImpl.calls.includes("POST /api/agents/register"));
  });

  it("PUT ok: succeeds without register", async () => {
    const fetchImpl = makeFetch({ get: ok(ENTRY), put: ok({ ok: true }) });
    const out = await setAgentPaused({ ...base, fetchImpl, paused: true });
    assert.equal(out.paused, true);
    assert.ok(!fetchImpl.calls.includes("POST /api/agents/register"));
  });

  it("PUT 401 (auth) does NOT fall back — throws with 401", async () => {
    const fetchImpl = makeFetch({ get: ok(ENTRY), put: fail(401) });
    await assert.rejects(
      () => setAgentPaused({ ...base, fetchImpl, paused: true }),
      (err) => /registry PUT .* failed \(401\)/.test(err.message),
    );
    assert.ok(!fetchImpl.calls.includes("POST /api/agents/register"), "auth failure must not be masked as shape");
  });

  it("register also fails → honest error carries both statuses", async () => {
    const fetchImpl = makeFetch({ get: ok(ENTRY), put: fail(422), register: fail(409) });
    await assert.rejects(
      () => setAgentPaused({ ...base, fetchImpl, paused: true }),
      (err) => /registry POST \/api\/agents\/register failed \(409\)/.test(err.message),
    );
  });
});
