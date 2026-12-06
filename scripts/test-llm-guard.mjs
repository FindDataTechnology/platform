// Unit tests for the default-lane guard (add-editable-llm-route, task 3.1):
//   - definitive dark (the gateway's model_not_found body) → default pointer
//     switches to the first known-serving model, ctx.defaultModel updates,
//     `model_fallback` broadcasts
//   - network error / timeout → default kept, no broadcast
//   - no serving model known → default kept, outcome surfaced (noFallback)
//   - both route shapes resolve credentials: the reserved env route
//     (override-aware base URL) and a user-managed provider record
//
// Stores are redirected to a temp dir so real user data is never touched.

import { test } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import os from "node:os";
import fs from "node:fs";
import http from "node:http";

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "llm-guard-"));
process.env.LLM_PROVIDERS_STORE = path.join(tmpRoot, "llm-providers.json");
process.env.LLM_DEFAULT_STORE = path.join(tmpRoot, "llm-default.json");
process.env.LLM_API_KEY = "sk-guard";
// Probe cache: off by default so the legacy cases always exercise the network.
// Cache cases opt in per-test.
process.env.LLM_GUARD_CACHE_SECS = "0";
process.env.LLM_GUARD_CACHE_PATH = path.join(tmpRoot, "guard-cache.json");

const llm = await import("../llm-providers.js");
const { guardDefaultLane } = await import("../server/llm-guard.js");

// ── Mock gateway ─────────────────────────────────────────────────────────────
const mock = await new Promise((resolve) => {
  const behavior = {};
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      if (req.method === "POST" && req.url === "/v1/chat/completions") {
        const model = JSON.parse(Buffer.concat(chunks).toString()).model;
        if (behavior[model] === "hang") {
          // Let the caller's AbortController fire; the budget test relies on it.
          return;
        }
        if (behavior[model] === "retired") {
          res.writeHead(404, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ error: { message: `${model} is no longer available on OpenRouter: no provider serves this model anymore.`, type: "no_provider_available" } }));
          return;
        }
        if (behavior[model] === "ok") {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ choices: [{ message: { role: "assistant", content: "ok" } }] }));
        } else {
          res.writeHead(404, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify({
              error: {
                message: `Model "${model}" is not supported by any configured account in this group`,
                type: "model_not_found",
              },
            })
          );
        }
        return;
      }
      res.writeHead(404).end();
    });
  });
  server.listen(0, "127.0.0.1", () => resolve({ server, behavior, url: `http://127.0.0.1:${server.address().port}` }));
});
test.after(() => mock.server.close());
const setBehavior = (map) => {
  for (const k of Object.keys(mock.behavior)) delete mock.behavior[k];
  Object.assign(mock.behavior, map);
};

const ctxFixture = (dshModels, defaultModel) => {
  const events = [];
  return {
    ctx: { dshModels, defaultModel, broadcast: (e) => events.push(e) },
    events,
  };
};

test("dark default falls back to the first known-serving model and broadcasts", async () => {
  // The reserved route's discovery lives on the override; the env lane serves glm.
  llm.setVolcesOverride({
    baseUrl: mock.url,
    models: [
      { id: "deepseek-v4.1-flash", name: "DeepSeek V4.1 Flash", contextWindow: 128000, maxTokens: 32768 },
      { id: "glm-5.3-flash", name: "GLM 5.3 Flash", contextWindow: 128000, maxTokens: 32768 },
    ],
    discovery: {
      "deepseek-v4.1-flash": { status: "serving" },
      "glm-5.3-flash": { status: "serving" },
    },
  });
  setBehavior({ "deepseek-v4.1-flash": "unauthorized", "glm-5.3-flash": "ok" });

  const { ctx, events } = ctxFixture(
    [
      { id: "deepseek-v4.1-flash", name: "DeepSeek V4.1 Flash", provider: "volces" },
      { id: "glm-5.3-flash", name: "GLM 5.3 Flash", provider: "volces" },
    ],
    { id: "deepseek-v4.1-flash", provider: "volces", name: "DeepSeek V4.1 Flash" }
  );
  const outcome = await guardDefaultLane(ctx, { reason: "boot" });
  assert.equal(outcome.action, "fell_back");
  assert.equal(outcome.from, "deepseek-v4.1-flash");
  assert.equal(outcome.to, "glm-5.3-flash");
  assert.equal(ctx.defaultModel.id, "glm-5.3-flash");
  assert.equal(llm.getDefault().modelId, "glm-5.3-flash");
  assert.equal(llm.getDefault().providerId, "volces");
  assert.equal(events.length, 1);
  assert.equal(events[0].type, "model_fallback");
  assert.equal(events[0].from, "deepseek-v4.1-flash");
  assert.equal(events[0].to, "glm-5.3-flash");
  llm.clearVolcesOverride();
});

test("network error keeps the default, no broadcast", async () => {
  llm.setVolcesOverride({
    baseUrl: "http://127.0.0.1:9/v1", // nothing listens here
    models: [{ id: "deepseek-v4.1-flash", name: "DeepSeek V4.1 Flash", contextWindow: 128000, maxTokens: 32768 }],
  });
  const { ctx, events } = ctxFixture(
    [{ id: "deepseek-v4.1-flash", name: "DeepSeek V4.1 Flash", provider: "volces" }],
    { id: "deepseek-v4.1-flash", provider: "volces", name: "DeepSeek V4.1 Flash" }
  );
  const outcome = await guardDefaultLane(ctx);
  assert.equal(outcome.action, "kept");
  assert.equal(outcome.probe, "network_error");
  assert.equal(events.length, 0);
  assert.equal(ctx.defaultModel.id, "deepseek-v4.1-flash");
  llm.clearVolcesOverride();
});

test("no serving model known keeps the default surfaced", async () => {
  llm.setVolcesOverride({
    baseUrl: mock.url,
    models: [{ id: "deepseek-v4.1-flash", name: "DeepSeek V4.1 Flash", contextWindow: 128000, maxTokens: 32768 }],
    discovery: { "deepseek-v4.1-flash": { status: "unauthorized" } },
  });
  setBehavior({ "deepseek-v4.1-flash": "unauthorized" });
  const { ctx, events } = ctxFixture(
    [{ id: "deepseek-v4.1-flash", name: "DeepSeek V4.1 Flash", provider: "volces" }],
    { id: "deepseek-v4.1-flash", provider: "volces", name: "DeepSeek V4.1 Flash" }
  );
  const outcome = await guardDefaultLane(ctx);
  assert.equal(outcome.action, "kept");
  assert.equal(outcome.noFallback, true);
  assert.equal(events.length, 0);
  llm.clearVolcesOverride();
});

test("user-provider default resolves its own credentials and falls back across routes", async () => {
  llm.setVolcesOverride({
    baseUrl: mock.url,
    models: [{ id: "glm-5.3-flash", name: "GLM 5.3 Flash", contextWindow: 128000, maxTokens: 32768 }],
    discovery: { "glm-5.3-flash": { status: "serving" } },
  });
  setBehavior({ "user-dark": "unauthorized", "glm-5.3-flash": "ok" });
  const created = llm.createProvider({ name: "Guard Aux", baseUrl: mock.url, apiKey: "sk-aux" });
  llm.updateProvider(created.id, {
    models: [{ id: "user-dark" }],
  });
  // Seed the user provider's discovery so the fallback scan sees the volces lane.
  const doc = JSON.parse(fs.readFileSync(process.env.LLM_PROVIDERS_STORE, "utf8"));
  const rec = doc.providers.find((p) => p.id === created.id);
  rec.discovery = { "user-dark": { status: "unauthorized" }, "glm-5.3-flash": { status: "serving" } };
  fs.writeFileSync(process.env.LLM_PROVIDERS_STORE, JSON.stringify(doc));

  const { ctx, events } = ctxFixture(
    [
      { id: "user-dark", name: "User Dark", provider: created.id },
      { id: "glm-5.3-flash", name: "GLM 5.3 Flash", provider: "volces" },
    ],
    { id: "user-dark", provider: created.id, name: "User Dark" }
  );
  const outcome = await guardDefaultLane(ctx);
  assert.equal(outcome.action, "fell_back");
  assert.equal(outcome.to, "glm-5.3-flash");
  assert.equal(llm.getDefault().providerId, "volces");
  assert.equal(events[0].type, "model_fallback");
  llm.clearVolcesOverride();
});

// 2026-12-01: OpenRouter retired every `:free` id the roster carried; the 404
// body is terminal but classified as a plain error, so boot "kept" the dead
// lane forever. With the retirement shapes classified as unauthorized the
// guard moves the default — and when no discovery map exists it uses the
// deployment's declared DEFAULT_MODEL instead of keeping the corpse.
test("retired-model 404 falls back, using the declared DEFAULT_MODEL when no discovery exists", async () => {
  llm.setVolcesOverride({
    baseUrl: mock.url,
    models: [
      { id: "cohere/north-mini-code:free", name: "Cohere", contextWindow: 128000, maxTokens: 8192 },
      { id: "deepseek-v4.1-flash", name: "DeepSeek V4.1 Flash", contextWindow: 128000, maxTokens: 32768 },
    ],
  });
  setBehavior({ "cohere/north-mini-code:free": "retired", "deepseek-v4.1-flash": "ok" });
  process.env.DEFAULT_MODEL = "deepseek-v4.1-flash";
  try {
    const { ctx, events } = ctxFixture(
      [
        { id: "cohere/north-mini-code:free", name: "Cohere", provider: "volces" },
        { id: "deepseek-v4.1-flash", name: "DeepSeek V4.1 Flash", provider: "volces" },
      ],
      { id: "cohere/north-mini-code:free", provider: "volces", name: "Cohere" }
    );
    const outcome = await guardDefaultLane(ctx, { reason: "boot" });
    assert.equal(outcome.action, "fell_back");
    assert.equal(outcome.to, "deepseek-v4.1-flash");
    assert.equal(llm.getDefault().modelId, "deepseek-v4.1-flash");
    assert.equal(events.length, 1);
  } finally {
    delete process.env.DEFAULT_MODEL;
    llm.clearVolcesOverride();
  }
});

test("a stale discovery map cannot point the fallback at another dead id", async () => {
  // 2026-12-01: the sync map still ranked two retired `:free` models as
  // serving, so "first known-serving" picked a second corpse. Candidates are
  // probed; the first one that actually answers wins.
  llm.setVolcesOverride({
    baseUrl: mock.url,
    models: [
      { id: "cohere/north-mini-code:free", name: "Cohere", contextWindow: 128000, maxTokens: 8192 },
      { id: "dots-studio/dots-3-note-preview:free", name: "Dots", contextWindow: 128000, maxTokens: 8192 },
      { id: "deepseek-v4.1-flash", name: "DeepSeek V4.1 Flash", contextWindow: 128000, maxTokens: 32768 },
    ],
    discovery: {
      "cohere/north-mini-code:free": { status: "serving" },
      "dots-studio/dots-3-note-preview:free": { status: "serving" },
    },
  });
  setBehavior({
    "cohere/north-mini-code:free": "retired",
    "dots-studio/dots-3-note-preview:free": "retired",
    "deepseek-v4.1-flash": "ok",
  });
  try {
    const { ctx } = ctxFixture(
      [
        { id: "cohere/north-mini-code:free", name: "Cohere", provider: "volces" },
        { id: "dots-studio/dots-3-note-preview:free", name: "Dots", provider: "volces" },
        { id: "deepseek-v4.1-flash", name: "DeepSeek V4.1 Flash", provider: "volces" },
      ],
      { id: "cohere/north-mini-code:free", provider: "volces", name: "Cohere" }
    );
    const outcome = await guardDefaultLane(ctx, { reason: "boot" });
    assert.equal(outcome.action, "fell_back");
    assert.equal(outcome.to, "deepseek-v4.1-flash");
    assert.equal(llm.getDefault().modelId, "deepseek-v4.1-flash");
  } finally {
    llm.clearVolcesOverride();
  }
});

// ── Probe cache + total budget (2026-12-02, cut-cold-wake-latency B1/B2) ─────
const cacheFile = process.env.LLM_GUARD_CACHE_PATH;
const resetCache = () => {
  try { fs.unlinkSync(cacheFile); } catch { /* none */ }
};
const seedServing = () => {
  llm.setVolcesOverride({
    baseUrl: mock.url,
    models: [{ id: "cached-model", name: "Cached", contextWindow: 128000, maxTokens: 8192 }],
    discovery: { "cached-model": { status: "serving" } },
  });
  setBehavior({ "cached-model": "ok" });
  return ctxFixture(
    [{ id: "cached-model", name: "Cached", provider: "volces" }],
    { id: "cached-model", provider: "volces", name: "Cached" }
  );
};

test("serving result is cached and the next boot skips the probe", async () => {
  resetCache();
  process.env.LLM_GUARD_CACHE_SECS = "1800";
  try {
    const first = await guardDefaultLane(seedServing().ctx, { reason: "boot" });
    assert.equal(first.probe, "serving");

    let calls = 0;
    const second = await guardDefaultLane(seedServing().ctx, {
      reason: "boot",
      fetchImpl: async () => { calls += 1; throw new Error("cache miss"); },
    });
    assert.equal(second.probe, "cached");
    assert.equal(calls, 0);
  } finally {
    process.env.LLM_GUARD_CACHE_SECS = "0";
    llm.clearVolcesOverride();
    resetCache();
  }
});

test("expired cache entry re-probes", async () => {
  resetCache();
  process.env.LLM_GUARD_CACHE_SECS = "1";
  try {
    assert.equal((await guardDefaultLane(seedServing().ctx, { reason: "boot" })).probe, "serving");
    const doc = JSON.parse(fs.readFileSync(cacheFile, "utf8"));
    for (const entry of Object.values(doc)) entry.at = Date.now() - 5000;
    fs.writeFileSync(cacheFile, JSON.stringify(doc));

    let calls = 0;
    const outcome = await guardDefaultLane(seedServing().ctx, {
      fetchImpl: async (...args) => { calls += 1; return fetch(...args); },
    });
    assert.equal(outcome.probe, "serving");
    assert.equal(calls, 1);
  } finally {
    process.env.LLM_GUARD_CACHE_SECS = "0";
    llm.clearVolcesOverride();
    resetCache();
  }
});

test("credential change invalidates the cache", async () => {
  resetCache();
  process.env.LLM_GUARD_CACHE_SECS = "1800";
  try {
    assert.equal((await guardDefaultLane(seedServing().ctx, { reason: "boot" })).probe, "serving");
    process.env.LLM_API_KEY = "sk-rotated";
    let calls = 0;
    const outcome = await guardDefaultLane(seedServing().ctx, {
      fetchImpl: async (...args) => { calls += 1; return fetch(...args); },
    });
    assert.equal(outcome.probe, "serving");
    assert.equal(calls, 1);
  } finally {
    process.env.LLM_API_KEY = "sk-guard";
    process.env.LLM_GUARD_CACHE_SECS = "0";
    llm.clearVolcesOverride();
    resetCache();
  }
});

test("a dark probe is not cached", async () => {
  resetCache();
  process.env.LLM_GUARD_CACHE_SECS = "1800";
  try {
    llm.setVolcesOverride({
      baseUrl: mock.url,
      models: [{ id: "dark-model", name: "Dark", contextWindow: 128000, maxTokens: 8192 }],
      discovery: { "dark-model": { status: "unauthorized" } },
    });
    setBehavior({ "dark-model": "unauthorized" });
    const ctxFixtureDark = () => ctxFixture(
      [{ id: "dark-model", name: "Dark", provider: "volces" }],
      { id: "dark-model", provider: "volces", name: "Dark" }
    );
    const first = await guardDefaultLane(ctxFixtureDark().ctx, { reason: "boot" });
    assert.equal(first.action, "kept");
    assert.ok(!fs.existsSync(cacheFile), "dark result must not create a cache entry");

    setBehavior({ "dark-model": "ok" });
    const second = await guardDefaultLane(ctxFixtureDark().ctx, { reason: "boot" });
    assert.equal(second.probe, "serving");
  } finally {
    process.env.LLM_GUARD_CACHE_SECS = "0";
    llm.clearVolcesOverride();
    resetCache();
  }
});

test("total budget bounds the whole guard round", async () => {
  process.env.LLM_GUARD_TOTAL_BUDGET_MS = "80";
  try {
    llm.setVolcesOverride({
      baseUrl: mock.url,
      models: [
        { id: "budget-dark", name: "Dark", contextWindow: 128000, maxTokens: 8192 },
        { id: "budget-hang-1", name: "Hang 1", contextWindow: 128000, maxTokens: 8192 },
        { id: "budget-hang-2", name: "Hang 2", contextWindow: 128000, maxTokens: 8192 },
        { id: "budget-hang-3", name: "Hang 3", contextWindow: 128000, maxTokens: 8192 },
      ],
      discovery: {
        "budget-dark": { status: "unauthorized" },
        "budget-hang-1": { status: "serving" },
        "budget-hang-2": { status: "serving" },
        "budget-hang-3": { status: "serving" },
      },
    });
    setBehavior({
      "budget-dark": "unauthorized",
      "budget-hang-1": "hang",
      "budget-hang-2": "hang",
      "budget-hang-3": "hang",
    });
    const { ctx } = ctxFixture(
      [
        { id: "budget-dark", name: "Dark", provider: "volces" },
        { id: "budget-hang-1", name: "Hang 1", provider: "volces" },
        { id: "budget-hang-2", name: "Hang 2", provider: "volces" },
        { id: "budget-hang-3", name: "Hang 3", provider: "volces" },
      ],
      { id: "budget-dark", provider: "volces", name: "Dark" }
    );
    const startedAt = Date.now();
    const outcome = await guardDefaultLane(ctx, { reason: "boot" });
    const elapsed = Date.now() - startedAt;
    assert.equal(outcome.action, "kept");
    assert.equal(outcome.budgetMs, 80);
    assert.ok(elapsed < 2000, `guard should return near the budget, took ${elapsed}ms`);
    assert.ok(outcome.budgetLeftMs <= 80);
  } finally {
    delete process.env.LLM_GUARD_TOTAL_BUDGET_MS;
    llm.clearVolcesOverride();
  }
});

// ── Last-good reuse on transient failures (2026-12-02, cut-cold B1 residual) ──
// A stale-but-bounded serving verdict is reused when the refresh probe is
// inconclusive (network/timeout). This is what keeps a flapping gateway from
// costing boot a full 6s probe AND from flipping a known-serving lane.
const ageCache = (ms) => {
  const doc = JSON.parse(fs.readFileSync(cacheFile, "utf8"));
  for (const entry of Object.values(doc)) entry.at = Date.now() - ms;
  fs.writeFileSync(cacheFile, JSON.stringify(doc));
};

test("stale last-good verdict is reused on a transient network failure", async () => {
  resetCache();
  process.env.LLM_GUARD_CACHE_SECS = "1";
  process.env.LLM_GUARD_LAST_GOOD_SECS = "3600";
  try {
    const served = seedServing();
    assert.equal((await guardDefaultLane(served.ctx, { reason: "boot" })).probe, "serving");
    ageCache(5000); // past the 1s fresh TTL, inside the last-good bound

    let calls = 0;
    const outcome = await guardDefaultLane(served.ctx, {
      reason: "boot",
      fetchImpl: async () => { calls += 1; throw new Error("gateway flapped"); },
    });
    assert.equal(calls, 1, "still probes to verify, but only within the short window");
    assert.equal(outcome.action, "kept");
    assert.equal(outcome.probe, "cached_last_good");
    assert.equal(outcome.reusedLastGood, true);
  } finally {
    process.env.LLM_GUARD_CACHE_SECS = "0";
    delete process.env.LLM_GUARD_LAST_GOOD_SECS;
    llm.clearVolcesOverride();
    resetCache();
  }
});

test("a definitive dark answer retires the last-good verdict", async () => {
  resetCache();
  process.env.LLM_GUARD_CACHE_SECS = "1";
  process.env.LLM_GUARD_LAST_GOOD_SECS = "3600";
  try {
    const served = seedServing();
    assert.equal((await guardDefaultLane(served.ctx, { reason: "boot" })).probe, "serving");
    ageCache(5000);
    setBehavior({ "cached-model": "unauthorized" });

    const outcome = await guardDefaultLane(served.ctx, { reason: "boot" });
    assert.equal(outcome.action, "kept");
    assert.equal(outcome.probe, "unauthorized");
    assert.notEqual(outcome.reusedLastGood, true, "a dark answer must not reuse last-good");
    const doc = JSON.parse(fs.readFileSync(cacheFile, "utf8"));
    assert.equal(Object.keys(doc).length, 0, "the retired lane's cache entry is deleted");
  } finally {
    process.env.LLM_GUARD_CACHE_SECS = "0";
    delete process.env.LLM_GUARD_LAST_GOOD_SECS;
    llm.clearVolcesOverride();
    resetCache();
  }
});

test("a credential change has no last-good entry and gets a real probe", async () => {
  resetCache();
  process.env.LLM_GUARD_CACHE_SECS = "1";
  process.env.LLM_GUARD_LAST_GOOD_SECS = "3600";
  try {
    const served = seedServing();
    assert.equal((await guardDefaultLane(served.ctx, { reason: "boot" })).probe, "serving");
    ageCache(5000);
    process.env.LLM_API_KEY = "sk-rotated";

    const outcome = await guardDefaultLane(served.ctx, {
      reason: "boot",
      fetchImpl: async () => { throw new Error("gateway flapped"); },
    });
    assert.equal(outcome.action, "kept");
    assert.equal(outcome.probe, "network_error");
    assert.notEqual(outcome.reusedLastGood, true, "a rotated credential must not inherit the old lane's verdict");
  } finally {
    process.env.LLM_API_KEY = "sk-guard";
    process.env.LLM_GUARD_CACHE_SECS = "0";
    delete process.env.LLM_GUARD_LAST_GOOD_SECS;
    llm.clearVolcesOverride();
    resetCache();
  }
});

test("a last-good verdict older than its bound is not reused", async () => {
  resetCache();
  process.env.LLM_GUARD_CACHE_SECS = "1";
  process.env.LLM_GUARD_LAST_GOOD_SECS = "1";
  try {
    const served = seedServing();
    assert.equal((await guardDefaultLane(served.ctx, { reason: "boot" })).probe, "serving");
    ageCache(5000); // beyond the 1s last-good bound

    const outcome = await guardDefaultLane(served.ctx, {
      reason: "boot",
      fetchImpl: async () => { throw new Error("gateway flapped"); },
    });
    assert.equal(outcome.action, "kept");
    assert.equal(outcome.probe, "network_error");
    assert.notEqual(outcome.reusedLastGood, true);
  } finally {
    process.env.LLM_GUARD_CACHE_SECS = "0";
    delete process.env.LLM_GUARD_LAST_GOOD_SECS;
    llm.clearVolcesOverride();
    resetCache();
  }
});
