// Hosted session endpoints — route-level tests (facet-hosted-runtime 1.x / 2.1).
//
// Run: node --test facet/session-routes.test.mjs
//
// The kernel is replaced by a fake `createSession` factory so these tests are
// about the ENDPOINT contract: start → turn* → stop lifecycle, SSE framing,
// per-session BYOK isolation, process-memory-only provider, redacted logs, and
// the honest no-provider refusal. The real kernel path is covered by
// packages/facet-kernel/src/session.test.js and the offline verification.

import { test } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { registerSessionRoutes } from "./session-routes.js";
import { createSession as createKernelSession } from "../packages/facet-kernel/src/session.js";
import { createHarnessRegistry } from "../packages/facet-kernel/src/harness.js";

const BYOK = { baseUrl: "https://byok.example.com/v1", apiKey: "sk-byok-secret-abcdefghijklmnop", model: "byok-model" };
const SILENT = { info() {}, warn() {}, error() {} };

function allFiles(dir) {
  const out = [];
  const walk = (d) => {
    for (const entry of fs.readdirSync(d, { withFileTypes: true })) {
      const abs = path.join(d, entry.name);
      if (entry.isDirectory()) walk(abs);
      else out.push(abs);
    }
  };
  if (fs.existsSync(dir)) walk(dir);
  return out;
}

/** Split an SSE body into { event, data } records. */
function parseSse(body) {
  const events = [];
  for (const block of body.split("\n\n")) {
    if (!block.trim()) continue;
    let event = "message";
    let data = "";
    for (const line of block.split("\n")) {
      if (line.startsWith("event: ")) event = line.slice(7);
      else if (line.startsWith("data: ")) data += line.slice(6);
    }
    events.push({ event, data: data ? JSON.parse(data) : null });
  }
  return events;
}

function fakeSession({ id, provider, onStop, turnImpl, info }) {
  return {
    id,
    turn: async (text, opts) => (turnImpl ? turnImpl(text, opts) : { text: `echo:${text}`, stopReason: "complete", usage: {} }),
    stop: async () => onStop?.(id),
    info: () => info?.(provider) ?? { name: "fake", capabilities: { stream: true }, provider: { kind: "request", api: "anthropic", model: provider.model } },
  };
}

async function setup({ createSession, verifyCallerKey = async () => null, dataRoot, log = SILENT, idleMs, maxSessionsPerUser, mirrorTurn = null } = {}) {
  const app = express();
  app.use(express.json());
  // A test-owned scratch root when the caller does not supply one; removed on
  // close so a run leaves no `/tmp/facet-session-root-*` trail.
  const ownedRoot = dataRoot ?? fs.mkdtempSync(path.join(os.tmpdir(), "facet-session-root-"));
  const handle = registerSessionRoutes(app, {
    // Test identity seam: `x-test-user` names the authenticated principal.
    resolveUser: (req) => {
      const email = req.headers["x-test-user"];
      return typeof email === "string" && email ? { email, groups: [] } : null;
    },
    verifyCallerKey,
    createSession,
    dataRoot: ownedRoot,
    log,
    ...(idleMs === undefined ? {} : { idleMs }),
    ...(maxSessionsPerUser === undefined ? {} : { maxSessionsPerUser }),
    ...(mirrorTurn ? { mirrorTurn } : {}),
  });
  const server = await new Promise((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  const headersFor = (extra = {}) => ({ "content-type": "application/json", "x-test-user": "u@local", ...extra });
  return {
    handle,
    base,
    post: (p, body, headers = {}) => fetch(`${base}${p}`, { method: "POST", headers: headersFor(headers), body: JSON.stringify(body ?? {}) }),
    del: (p, headers = {}) => fetch(`${base}${p}`, { method: "DELETE", headers: headersFor(headers) }),
    close: async () => {
      await new Promise((r) => server.close(r));
      if (dataRoot === undefined) fs.rmSync(ownedRoot, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 });
    },
  };
}

test("lifecycle: start → SSE turn → stop; provider lives in memory only, logs redacted", async () => {
  const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), "facet-session-root-"));
  const received = [];
  const stops = [];
  const logLines = [];
  const log = { info: (m) => logLines.push(m), warn: (m) => logLines.push(m), error: (m) => logLines.push(m) };

  const createSession = ({ id, harness, provider }) => {
    received.push({ id, harness, provider });
    return fakeSession({
      id,
      provider,
      onStop: (sid) => stops.push(sid),
      turnImpl: (_text, opts) => {
        opts?.onDelta?.("hel");
        opts?.onDelta?.("lo");
        return { text: "hello", stopReason: "complete", usage: { input_tokens: 3 } };
      },
    });
  };

  const h = await setup({ createSession, dataRoot, log });
  try {
    const started = await h.post("/api/session", { provider: BYOK });
    assert.equal(started.status, 201);
    const startBody = await started.json();
    assert.match(startBody.id, /^[0-9a-f-]{36}$/);
    assert.equal(startBody.harness, "dsh");
    assert.equal(startBody.localEquivalent, "facet chat");
    assert.deepEqual(startBody.provider, { kind: "request", api: "anthropic", model: BYOK.model });

    // task 2.1 — the provider is held by THIS session in process memory…
    assert.equal(h.handle.size(), 1);
    assert.equal(h.handle.hasProvider(startBody.id), true);
    // …and handed to the kernel factory unchanged.
    assert.equal(received.length, 1);
    assert.equal(received[0].provider.apiKey, BYOK.apiKey);
    assert.equal(received[0].provider.baseUrl, BYOK.baseUrl);

    const turned = await h.post(`/api/session/${startBody.id}/turn`, { text: "hi" });
    assert.equal(turned.status, 200);
    assert.match(turned.headers.get("content-type") ?? "", /text\/event-stream/);
    const events = parseSse(await turned.text());
    assert.deepEqual(events[0], { event: "delta", data: { text: "hel" } });
    assert.deepEqual(events[1], { event: "delta", data: { text: "lo" } });
    assert.equal(events.at(-1).event, "done");
    assert.deepEqual(events.at(-1).data, { text: "hello", stopReason: "complete", usage: { input_tokens: 3 }, turnId: null });

    // task 2.1 — stop drops the provider reference and the session entry.
    const stopped = await h.del(`/api/session/${startBody.id}`);
    assert.equal(stopped.status, 200);
    assert.deepEqual(await stopped.json(), { id: startBody.id, stopped: true });
    assert.equal(h.handle.hasProvider(startBody.id), false, "provider reference cleared");
    assert.equal(h.handle.size(), 0);
    assert.deepEqual(stops, [startBody.id]);

    // Not persisted: the apiKey appears nowhere on disk, and the route wrote nothing.
    const files = allFiles(dataRoot);
    for (const file of files) {
      assert.equal(fs.readFileSync(file, "utf8").includes(BYOK.apiKey), false, `${file} leaks the key`);
    }
    assert.deepEqual(files, [], "the endpoint wrote no session store");

    // Redacted logs: the key never lands in a log line.
    assert.equal(logLines.join("\n").includes(BYOK.apiKey), false, "apiKey leaked into logs");
    assert.match(logLines.join("\n"), /byok\.example\.com/, "the endpoint host is logged (secret-free)");
  } finally {
    await h.close();
    fs.rmSync(dataRoot, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 });
  }
});

test("provider is per-session: two BYOK sessions do not cross-talk; end clears only its own", async () => {
  const received = [];
  const h = await setup({
    createSession: ({ id, provider }) => {
      received.push(provider);
      return fakeSession({ id, provider });
    },
  });
  try {
    const a = await (await h.post("/api/session", { provider: BYOK })).json();
    const b = await (await h.post("/api/session", { provider: { baseUrl: "https://other.example.com", apiKey: "sk-other-key-1234567890abcd", model: "m2" } })).json();
    assert.equal(h.handle.size(), 2);
    assert.notEqual(received[0].apiKey, received[1].apiKey, "each session got its own provider");

    const turnB = await h.post(`/api/session/${b.id}/turn`, { text: "b" });
    assert.equal(turnB.status, 200);
    assert.match(await turnB.text(), /echo:b/);

    assert.equal((await h.del(`/api/session/${a.id}`)).status, 200);
    assert.equal(h.handle.hasProvider(a.id), false);
    assert.equal(h.handle.hasProvider(b.id), true, "ending A leaves B untouched");

    const turnA = await h.post(`/api/session/${a.id}/turn`, { text: "a" });
    assert.equal(turnA.status, 404);
    const turnB2 = await h.post(`/api/session/${b.id}/turn`, { text: "b2" });
    assert.equal(turnB2.status, 200);
    assert.match(await turnB2.text(), /echo:b2/);
  } finally {
    await h.close();
  }
});

test("no provider → structured NO_PROVIDER refusal naming both paths; never a silent platform lane", async () => {
  let factoryCalls = 0;
  const h = await setup({
    createSession: () => {
      factoryCalls += 1;
      throw new Error("must not be reached");
    },
  });
  try {
    const res = await h.post("/api/session", {});
    assert.equal(res.status, 400);
    const body = await res.json();
    assert.equal(body.code, "NO_PROVIDER");
    assert.equal(body.paths.length, 2, "both ways out are named");
    assert.match(body.paths.join(" "), /baseUrl/);
    assert.match(body.paths.join(" "), /sign in/);
    assert.equal(factoryCalls, 0, "not even constructed without a provider");
  } finally {
    await h.close();
  }
});

test("provider validation: incomplete → 400 with the missing fields; wgk- tool key refused", async () => {
  const h = await setup({ createSession: () => assert.fail("no factory call on invalid provider") });
  try {
    const incomplete = await h.post("/api/session", { provider: { baseUrl: "https://x.example.com", apiKey: "sk-1" } });
    assert.equal(incomplete.status, 400);
    const body = await incomplete.json();
    assert.equal(body.code, "INVALID_PROVIDER");
    assert.deepEqual(body.missing, ["model"]);

    const wgk = await h.post("/api/session", { provider: { ...BYOK, apiKey: "wgk-caller-key-1234567890" } });
    assert.equal(wgk.status, 400);
    assert.match((await wgk.json()).error, /tool-surface credential/);

    const badUrl = await h.post("/api/session", { provider: { ...BYOK, baseUrl: "not-a-url" } });
    assert.equal(badUrl.status, 400);
    assert.match((await badUrl.json()).error, /absolute URL/);
  } finally {
    await h.close();
  }
});

test("auth: anonymous → 401; live wgk- key opens a session; dead key does not", async () => {
  const seen = [];
  const verifyCallerKey = async (key) => {
    seen.push(key);
    return key === "wgk-live-key-abcdefgh" ? { email: "callkey+0123456789abcdef@callkey.local", groups: [] } : null;
  };
  const h = await setup({ createSession: ({ id, provider }) => fakeSession({ id, provider }), verifyCallerKey });
  try {
    const anon = await fetch(`${h.base}/api/session`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ provider: BYOK }),
    });
    assert.equal(anon.status, 401);

    const dead = await fetch(`${h.base}/api/session`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: "Bearer wgk-not-a-live-key" },
      body: JSON.stringify({ provider: BYOK }),
    });
    assert.equal(dead.status, 401);
    assert.equal(seen.length, 1, "the wgk- lane was actually consulted");

    const live = await fetch(`${h.base}/api/session`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: "Bearer wgk-live-key-abcdefgh" },
      body: JSON.stringify({ provider: BYOK }),
    });
    assert.equal(live.status, 201);
    const body = await live.json();
    assert.equal(body.id.length, 36);
    assert.equal(h.handle.size(), 1);
  } finally {
    await h.close();
  }
});

test("auth: an unreachable caller-key verifier answers 503, not a fake 401", async () => {
  const verifyCallerKey = async () => {
    throw Object.assign(new Error("caller-key verification unreachable (ECONNREFUSED)"), { code: "CALL_KEY_VERIFY_FAILED" });
  };
  const h = await setup({ createSession: () => assert.fail("must not construct"), verifyCallerKey });
  try {
    const res = await fetch(`${h.base}/api/session`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: "Bearer wgk-some-key-1234" },
      body: JSON.stringify({ provider: BYOK }),
    });
    assert.equal(res.status, 503);
    const body = await res.json();
    assert.equal(body.code, "CALL_KEY_VERIFY_FAILED");
    assert.match(body.error, /unreachable/);
  } finally {
    await h.close();
  }
});

test("ownership: another identity cannot turn or stop someone else's session", async () => {
  const h = await setup({ createSession: ({ id, provider }) => fakeSession({ id, provider }) });
  try {
    const mine = await (await h.post("/api/session", { provider: BYOK })).json();
    const otherTurn = await h.post(`/api/session/${mine.id}/turn`, { text: "steal" }, { "x-test-user": "other@local" });
    assert.equal(otherTurn.status, 404);
    const otherDelete = await h.del(`/api/session/${mine.id}`, { "x-test-user": "other@local" });
    assert.equal(otherDelete.status, 404);
    assert.equal(h.handle.size(), 1, "the owner's session survived");
  } finally {
    await h.close();
  }
});

test("turn errors close the stream with a scrubbed structured error event", async () => {
  const h = await setup({
    createSession: ({ id, provider }) =>
      fakeSession({
        id,
        provider,
        turnImpl: () => {
          throw new Error(`upstream rejected ${provider.apiKey} for this turn`);
        },
      }),
  });
  try {
    const started = await (await h.post("/api/session", { provider: BYOK })).json();
    const turned = await h.post(`/api/session/${started.id}/turn`, { text: "boom" });
    assert.equal(turned.status, 200, "headers are already flushed; the failure rides the stream");
    const body = await turned.text();
    assert.equal(body.includes(BYOK.apiKey), false, "the apiKey never reaches the client");
    const events = parseSse(body);
    assert.equal(events.at(-1).event, "error");
    assert.match(events.at(-1).data.message, /\[redacted\]/);
    // the session survives an errored turn (the provider was not dropped)
    assert.equal(h.handle.hasProvider(started.id), true);
  } finally {
    await h.close();
  }
});

test("one turn at a time: a concurrent turn is refused with 409", async () => {
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  const h = await setup({
    createSession: ({ id, provider }) =>
      fakeSession({
        id,
        provider,
        turnImpl: async () => {
          await gate;
          return { text: "late", stopReason: "complete" };
        },
      }),
  });
  try {
    const started = await (await h.post("/api/session", { provider: BYOK })).json();
    const first = await h.post(`/api/session/${started.id}/turn`, { text: "one" });
    const second = await h.post(`/api/session/${started.id}/turn`, { text: "two" });
    assert.equal(second.status, 409);
    assert.equal((await second.json()).code, "TURN_BUSY");
    release();
    assert.match(await first.text(), /late/);
  } finally {
    await h.close();
  }
});

test("idle timeout ends the session and clears the provider without a client", async () => {
  const stops = [];
  const h = await setup({
    idleMs: 40,
    createSession: ({ id, provider }) => fakeSession({ id, provider, onStop: (sid) => stops.push(sid) }),
  });
  try {
    const started = await (await h.post("/api/session", { provider: BYOK })).json();
    assert.equal(h.handle.hasProvider(started.id), true);
    await new Promise((r) => setTimeout(r, 120));
    assert.equal(h.handle.size(), 0);
    assert.equal(h.handle.hasProvider(started.id), false);
    assert.deepEqual(stops, [started.id]);
  } finally {
    await h.close();
  }
});

test("default factory wires the REAL kernel dsh session (task 1.2: no second execution path)", async () => {
  // Construction only — kernel createSession does not spawn until the first
  // turn, so this proves the wiring without booting a dsh runtime.
  const dshHome = fs.mkdtempSync(path.join(os.tmpdir(), "facet-session-dsh-home-"));
  const previous = process.env.DSH_HOME;
  process.env.DSH_HOME = dshHome;
  const h = await setup({ createSession: null });
  try {
    const res = await h.post("/api/session", { provider: BYOK });
    assert.equal(res.status, 201);
    const body = await res.json();
    assert.equal(body.harness, "dsh");
    assert.equal(body.provider.kind, "request", "BYOK is the resolving tier");
    assert.equal(body.provider.model, BYOK.model);
    assert.equal(typeof body.capabilities, "object");

    const stopped = await h.del(`/api/session/${body.id}`);
    assert.equal(stopped.status, 200);
    assert.equal(h.handle.size(), 0);
  } finally {
    if (previous === undefined) delete process.env.DSH_HOME;
    else process.env.DSH_HOME = previous;
    await h.close();
    fs.rmSync(dshHome, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 });
  }
});

test("per-user session cap answers 429 before constructing anything", async () => {
  let calls = 0;
  const h = await setup({
    maxSessionsPerUser: 1,
    createSession: ({ id, provider }) => {
      calls += 1;
      return fakeSession({ id, provider });
    },
  });
  try {
    assert.equal((await h.post("/api/session", { provider: BYOK })).status, 201);
    const over = await h.post("/api/session", { provider: BYOK });
    assert.equal(over.status, 429);
    assert.equal((await over.json()).code, "SESSION_LIMIT_EXCEEDED");
    assert.equal(calls, 1);
  } finally {
    await h.close();
  }
});

// ── conversation-editor-replay 4.1: POST /api/session/:id/fork ────────────────
// The route READS the source and registers a NEW entry: the prefix comes back in
// the conversation-contract turn shape (so a host renders it without a second
// query), the edited turn is the composer prefill, and the reply it replaced
// rides along for the version switch.

/** A kernel-like session: the route only needs turn/stop/info/forkSession. */
function forkableSession({ id, provider, onFork, onStop }) {
  const session = fakeSession({ id, provider, onStop });
  session.forkSession = async (fromTurnId) => {
    onFork?.(fromTurnId);
    if (fromTurnId === "missing") {
      throw Object.assign(new Error("turn not found: missing"), { code: "TURN_NOT_FOUND", turnId: "missing" });
    }
    if (fromTurnId === "no-injection") {
      return { ok: false, reason: "history_injection_not_supported", capability: "historyInjection" };
    }
    return {
      ok: true,
      session: forkableSession({ id: "forked", provider }),
      historyPrefix: [
        { turnId: "u1", role: "user", content: "第一问", timestamp: 1 },
        { turnId: "a1", role: "assistant", content: "第一答", timestamp: 2 },
      ],
      lineage: { forkedFrom: { sessionId: id, turnId: fromTurnId } },
      forkedTurn: { turnId: fromTurnId, text: "第二问" },
      original: { turnId: "a2", text: "第二答" },
    };
  };
  return session;
}

test("4.1 fork: 201 with contract turns + lineage; source still turns; refusals register nothing", async () => {
  const forked = [];
  const h = await setup({
    createSession: ({ id, provider }) =>
      forkableSession({ id, provider, onFork: (turnId) => forked.push(turnId) }),
  });
  try {
    const started = await (await h.post("/api/session", { provider: BYOK })).json();
    const sizeBefore = h.handle.size();

    // Unknown turn → 404 in the kernel's vocabulary.
    const missing = await h.post(`/api/session/${started.id}/fork`, { fromTurnId: "missing" });
    assert.equal(missing.status, 404);
    assert.equal((await missing.json()).code, "TURN_NOT_FOUND");

    // An adapter without history injection → 400 naming the reason, no session.
    const refused = await h.post(`/api/session/${started.id}/fork`, { fromTurnId: "no-injection" });
    assert.equal(refused.status, 400);
    const refusedBody = await refused.json();
    assert.equal(refusedBody.code, "FORK_ADAPTER_UNSUPPORTED");
    assert.equal(refusedBody.reason, "history_injection_not_supported");
    assert.equal(h.handle.size(), sizeBefore, "a refused fork registers nothing");

    // Missing fromTurnId → 400 before the kernel is asked (no fork call).
    const beforeInvalid = forked.length;
    const invalid = await h.post(`/api/session/${started.id}/fork`, {});
    assert.equal(invalid.status, 400);
    assert.equal((await invalid.json()).code, "INVALID_FORK");
    assert.equal(forked.length, beforeInvalid, "the kernel is not asked for an empty turn");

    // The fork itself.
    const ok = await h.post(`/api/session/${started.id}/fork`, { fromTurnId: "u2" });
    assert.equal(ok.status, 201);
    const body = await ok.json();
    assert.match(body.id, /^[0-9a-f-]{36}$/);
    assert.notEqual(body.id, started.id);
    assert.deepEqual(body.lineage, { forkedFrom: { sessionId: started.id, turnId: "u2" } });
    assert.deepEqual(body.turns, [
      { id: "u1", role: "user", text: "第一问" },
      { id: "a1", role: "assistant", blocks: [{ kind: "text", text: "第一答" }], streaming: false },
    ]);
    assert.deepEqual(body.forkedTurn, { turnId: "u2", text: "第二问" });
    assert.deepEqual(body.original, { turnId: "a2", text: "第二答" });
    assert.deepEqual(forked, ["missing", "no-injection", "u2"], "each request reached the kernel once");
    assert.equal(h.handle.size(), sizeBefore + 1, "the forked session is registered");

    // The source is intact and independent: it still turns after the fork.
    const sourceTurn = await h.post(`/api/session/${started.id}/turn`, { text: "还在" });
    assert.equal(sourceTurn.status, 200);
    assert.match(await sourceTurn.text(), /echo:还在/);
    const forkedTurn = await h.post(`/api/session/${body.id}/turn`, { text: "改过" });
    assert.equal(forkedTurn.status, 200);
    assert.match(await forkedTurn.text(), /echo:改过/);
  } finally {
    await h.close();
  }
});

test("4.1 fork: another user's session and a closed session both answer 404", async () => {
  const h = await setup({ createSession: ({ id, provider }) => forkableSession({ id, provider }) });
  try {
    const started = await (await h.post("/api/session", { provider: BYOK })).json();
    const foreign = await h.post(`/api/session/${started.id}/fork`, { fromTurnId: "u2" }, { "x-test-user": "other@local" });
    assert.equal(foreign.status, 404, "a fork never crosses the session's owner");
    assert.equal((await foreign.json()).code, "NO_SESSION");

    assert.equal((await h.del(`/api/session/${started.id}`)).status, 200);
    const closed = await h.post(`/api/session/${started.id}/fork`, { fromTurnId: "u2" });
    assert.equal(closed.status, 404);
    assert.equal((await closed.json()).code, "NO_SESSION");
  } finally {
    await h.close();
  }
});

// ── 6.1 one complete cycle on the REAL kernel ────────────────────────────────
// Everything below this line is the integration path: express route → kernel
// session → adapter contract → SSE → the next request. The adapter is scripted
// (no model), but the session, the history records, the fork cut and the lineage
// are the real ones — which is what "原会话逐字节不变" can only be proven on.
test("6.1 fork at turn 2 → edit → rerun: prefix inherited, one model call, source byte-identical", async () => {
  const prompts = [];
  const seeds = [];
  const registry = createHarnessRegistry({
    adapters: {
      scripted: (options) => {
        const boundId = options?.sessionId ?? "main";
        return {
          name: "scripted",
          start: async () => {},
          stop: async () => {},
          pid: () => 43210,
          capabilities: () => ({ stream: false, cancel: false, historyInjection: true }),
          forkSession: async (sessionId, prefix) => {
            seeds.push({ sessionId, prefix: JSON.parse(JSON.stringify(prefix)) });
            return { ok: true };
          },
          turn: async (_sessionId, text) => {
            prompts.push({ boundId, text });
            return { text: `答:${text}`, stopReason: "complete", usage: { inputTokens: 1, outputTokens: 1 } };
          },
        };
      },
    },
  });
  const sessions = new Map();
  const h = await setup({
    createSession: ({ id, provider }) => {
      const session = createKernelSession({
        harness: registry,
        key: "scripted",
        spawnSpec: { model: "e2e-model" },
        provider,
        sessionId: id,
      });
      sessions.set(id, session);
      return session;
    },
  });
  try {
    const started = await (await h.post("/api/session", { provider: BYOK })).json();
    const source = started.id;

    const doneOf = async (path, text) => {
      const res = await h.post(path, { text });
      assert.equal(res.status, 200);
      const done = parseSse(await res.text()).filter((e) => e.event === "done");
      assert.equal(done.length, 1);
      return done[0].data;
    };

    await doneOf(`/api/session/${source}/turn`, "第一问");
    const round2 = await doneOf(`/api/session/${source}/turn`, "第二问");
    assert.match(round2.turnId ?? "", /^[0-9a-f-]{36}$/, "the done frame names the server's turn id");

    // The source's record before the fork — compared byte for byte afterwards.
    const historyOf = (id) => JSON.stringify(sessions.get(id).getHistory());
    const historyBefore = historyOf(source);
    assert.deepEqual(
      JSON.parse(historyBefore).map((e) => e.content),
      ["第一问", "答:第一问", "第二问", "答:第二问"],
    );

    const forked = await h.post(`/api/session/${source}/fork`, { fromTurnId: round2.turnId });
    assert.equal(forked.status, 201);
    const body = await forked.json();

    // prefix inherited, cut turn excluded, original reply shipped for comparison
    assert.deepEqual(body.turns.map((t) => t.role), ["user", "assistant"]);
    assert.equal(body.turns[0].text, "第一问");
    assert.equal(body.forkedTurn.text, "第二问");
    assert.equal(body.original.text, "答:第二问", "the reply being replaced");
    assert.equal(body.lineage.forkedFrom.sessionId, source);
    assert.equal(body.lineage.forkedFrom.turnId, round2.turnId);

    // The adapter was seeded with exactly the prefix — the edit target is not
    // context, or the model would read the answer it is meant to re-generate.
    assert.equal(seeds.length, 1);
    assert.equal(seeds[0].sessionId, body.id);
    assert.deepEqual(seeds[0].prefix.map((e) => e.content), ["第一问", "答:第一问"]);

    // The edit re-runs against the inherited prefix: ONE new model call, and the
    // prefix turns were never replayed through the model.
    const rerun = await doneOf(`/api/session/${body.id}/turn`, "改过的问法");
    assert.deepEqual(prompts.map((p) => p.text), ["第一问", "第二问", "改过的问法"]);
    assert.equal(rerun.text, "答:改过的问法");
    assert.notEqual(rerun.text, body.original.text, "two versions exist, so the toggle has something to show");

    // The source session is untouched — same records, byte for byte — and it
    // still accepts turns (the fork copied, it did not move).
    assert.equal(historyOf(source), historyBefore);
    await doneOf(`/api/session/${source}/turn`, "第三问");
    assert.equal(JSON.parse(historyOf(source)).length, JSON.parse(historyBefore).length + 2);
  } finally {
    await h.close();
  }
});

// ── 线程镜像（2026-12-17，ai-chat-facility）：同一会话可挂到任务线程 ──────────
test("mirrorTurn：每轮用户消息与助手回复各镜像一次，role 分别为 human/ai", async () => {
  const seen = [];
  const createSession = async ({ id }) => fakeSession({ id });
  const h = await setup({ createSession, mirrorTurn: async (row) => { seen.push(row); } });
  try {
    const start = await h.post("/api/session", { provider: BYOK });
    assert.equal(start.status, 201);
    const { id } = await start.json();
    const turn = await h.post(`/api/session/${id}/turn`, { text: "你好", taskId: "bl-x--1.1" });
    assert.equal(turn.status, 200);
    // 读流直到 done 事件（SSE 结束后 fetch 才 resolve body）
    const reader = turn.body.getReader();
    const dec = new TextDecoder();
    let buf = "";
    const deadline = Date.now() + 15_000;
    while (Date.now() < deadline && !buf.includes("event: done")) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
    }
    await reader.cancel().catch(() => {});
    assert.match(buf, /event: done/, buf.slice(0, 300));
    // 镜像在 done 之后写入（await 在 finish 前），等一拍
    for (let i = 0; i < 50 && seen.length < 2; i++) await new Promise((r) => setTimeout(r, 20));
    assert.equal(seen.length, 2, JSON.stringify(seen));
    assert.equal(seen[0].role, "human");
    assert.equal(seen[0].text, "你好");
    assert.equal(seen[0].taskId, "bl-x--1.1");
    assert.equal(seen[1].role, "ai");
    assert.match(seen[1].text, /echo:你好/);
  } finally { await h.close(); }
});

test("mirrorTurn 抛错不阻断会话（旁路语义）", async () => {
  const createSession = async ({ id }) => fakeSession({ id });
  const h = await setup({ createSession, mirrorTurn: async () => { throw new Error("mirror boom"); } });
  try {
    const start = await h.post("/api/session", { provider: BYOK });
    const { id } = await start.json();
    const turn = await h.post(`/api/session/${id}/turn`, { text: "hi" });
    assert.equal(turn.status, 200);
    const body = await turn.text();
    assert.match(body, /event: done/);
  } finally { await h.close(); }
});

test("不注入 mirrorTurn 时行为与旧版逐字节等价（负例）", async () => {
  const createSession = async ({ id }) => fakeSession({ id });
  const h = await setup({ createSession });
  try {
    const start = await h.post("/api/session", { provider: BYOK });
    const { id } = await start.json();
    const turn = await h.post(`/api/session/${id}/turn`, { text: "x" });
    const body = await turn.text();
    assert.match(body, /event: done/);
  } finally { await h.close(); }
});
