// Default-lane guard (add-editable-llm-route, design D5).
//
// A dark default model plus the boot-time re-anchor (writeLlmProfile resolves
// the active model from the default pointer) leaves every new session failing
// its first turn — the 2026-10-01 outage class. The guard verifies the default
// actually serves before the platform relies on it: one minimal chat
// completion, classified with the sync taxonomy. A definitive dark answer
// (the gateway's model_not_found / not-supported-in-group class) switches the
// default to the first known-serving model (last sync classification,
// ctx.dshModels order) and broadcasts `model_fallback`. Network errors and
// timeouts never move the default — a flapping gateway must not silently
// rewire the deployment. On such a transient failure, a bounded last-good
// "serving" verdict (probe cache) is reused so boot neither blocks for the
// whole budget nor flips the lane.

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { storeDir } from "../paths.js";
import { atomicWriteJsonSync } from "../lib/persistence.js";

export const GUARD_TIMEOUT_MS = 10_000;
// 2026-12-02: the single-probe timeout is NOT the guard's bound — a dark default
// probes up to three fallback candidates too, so the boot path could pay 40s.
// This is the bound for the whole round; probes use whatever budget is left.
export const GUARD_TOTAL_BUDGET_MS = 6_000;
const CACHE_FILE = "llm-guard-cache.json";
const CACHE_DEFAULT_SECS = 1800;
// A serving verdict stays reusable as "last-good" long after its fresh TTL:
// a transient network blip must not cost the boot path a full probe nor flip
// a known-serving lane. Bounded so a genuinely dead lane still re-probes.
const LAST_GOOD_DEFAULT_SECS = 86_400;
// When a last-good verdict exists, the refresh probe is capped to this window:
// the boot path pays at most this long before falling back to the last-good
// verdict, instead of burning the whole guard budget on a flapping gateway.
const VERIFY_TIMEOUT_DEFAULT_MS = 1_500;

function totalBudgetMs() {
  const n = Number(process.env.LLM_GUARD_TOTAL_BUDGET_MS);
  return Number.isFinite(n) && n > 0 ? n : GUARD_TOTAL_BUDGET_MS;
}

function cacheTtlSecs() {
  const raw = process.env.LLM_GUARD_CACHE_SECS;
  if (raw === undefined || raw === "") return CACHE_DEFAULT_SECS;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? n : CACHE_DEFAULT_SECS;
}

function lastGoodSecs() {
  const n = Number(process.env.LLM_GUARD_LAST_GOOD_SECS);
  return Number.isFinite(n) && n >= 0 ? n : LAST_GOOD_DEFAULT_SECS;
}

function verifyTimeoutMs() {
  const n = Number(process.env.LLM_GUARD_VERIFY_TIMEOUT_MS);
  return Number.isFinite(n) && n > 0 ? n : VERIFY_TIMEOUT_DEFAULT_MS;
}

function cachePath() {
  return process.env.LLM_GUARD_CACHE_PATH || storeDir(CACHE_FILE);
}

// The cache earns its keep only if it invalidates on every input that can make
// a serving lane dark: route, model, and the credential itself. Keying on
// (provider, baseUrl) alone would survive a rotated/revoked key.
function laneKey(provider, baseUrl, modelId, apiKey) {
  return createHash("sha256")
    .update([provider || "", String(baseUrl || ""), modelId || "", apiKey || ""].join("\n"))
    .digest("hex");
}

function readCache() {
  try {
    const doc = JSON.parse(readFileSync(cachePath(), "utf8"));
    return doc && typeof doc === "object" ? doc : {};
  } catch {
    return {};
  }
}

// Only "serving" is ever cached. A dark or inconclusive answer must be
// re-probed next boot — caching it would turn a transient outage into a
// self-inflicted permanent verdict.
function cacheHit(key) {
  if (cacheTtlSecs() <= 0) return false;
  const entry = readCache()[key];
  if (!entry || typeof entry.at !== "number") return false;
  return Date.now() - entry.at < cacheTtlSecs() * 1000;
}

// The last-good serving verdict for a lane, even after the fresh TTL expired.
// Reused ONLY when the refresh probe is inconclusive (network/timeout), never
// in place of probing: a definitive dark answer still moves the default.
function lastGoodEntry(key) {
  if (cacheTtlSecs() <= 0 || lastGoodSecs() <= 0) return null;
  const entry = readCache()[key];
  if (!entry || typeof entry.at !== "number") return null;
  const age = Date.now() - entry.at;
  return age < lastGoodSecs() * 1000 ? { entry, age } : null;
}

function cacheDelete(key) {
  try {
    const doc = readCache();
    if (!(key in doc)) return;
    delete doc[key];
    atomicWriteJsonSync(cachePath(), doc);
  } catch (err) {
    console.warn(`[llm-guard] could not update probe cache: ${err?.message || err}`);
  }
}

function cacheStore(key) {
  const ttl = cacheTtlSecs();
  if (ttl <= 0) return;
  try {
    const now = Date.now();
    const doc = readCache();
    // Prune at the last-good bound, not the fresh TTL: an expired-but-reusable
    // verdict must survive for the transient-fallback path above.
    const keepMs = Math.max(ttl, lastGoodSecs()) * 1000;
    for (const [k, v] of Object.entries(doc)) {
      if (!v || typeof v.at !== "number" || now - v.at >= keepMs) delete doc[k];
    }
    doc[key] = { at: now };
    atomicWriteJsonSync(cachePath(), doc);
  } catch (err) {
    console.warn(`[llm-guard] could not persist probe cache: ${err?.message || err}`);
  }
}

// Resolve { baseUrl, apiKey } for a provider route, or null when the route has
// no usable key (nothing to probe with).
async function resolveRouteCredentials(providerId) {
  const llmProviders = await import("../llm-providers.js");
  if (llmProviders.canonicalProviderId(providerId) === "ciyuan") {
    const apiKey = process.env.LLM_API_KEY?.trim();
    if (!apiKey) return null;
    const dshProfile = await import("../dsh-profile.js");
    const { baseURL } = await dshProfile.effectiveCiyuanRoute();
    return { baseUrl: baseURL, apiKey };
  }
  const record = llmProviders.getProviderRecord(providerId);
  if (!record?.apiKey) return null;
  return { baseUrl: record.baseUrl, apiKey: record.apiKey };
}

// Last-sync classification for a model id, from wherever its provider persists
// the discovery map (the reserved route: the override doc; user routes: the
// provider record). null when no sync has ever classified it.
async function discoveryStatusFor(model) {
  const llmProviders = await import("../llm-providers.js");
  if (llmProviders.canonicalProviderId(model.provider) === "ciyuan") {
    return llmProviders.getCiyuanOverride()?.discovery?.[model.id]?.status || null;
  }
  return llmProviders.getProviderRecord(model.provider)?.discovery?.[model.id]?.status || null;
}

async function probeOnce(baseUrl, apiKey, modelId, { fetchImpl = global.fetch, timeoutMs = GUARD_TIMEOUT_MS }) {
  const url = String(baseUrl).replace(/\/+$/, "") + "/chat/completions";
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetchImpl(url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify({
        model: modelId,
        messages: [{ role: "user", content: "只回复ok" }],
        max_tokens: 1,
        stream: false,
      }),
      signal: controller.signal,
    });
    let body = "";
    try { body = await res.text(); } catch { /* ignore */ }
    const { classifyResponse } = await import("../llm-providers.js");
    return classifyResponse(res.status, body, apiKey);
  } catch (err) {
    const msg = err?.name === "AbortError" ? `probe timed out after ${timeoutMs / 1000}s` : err?.message || "request failed";
    return { status: "network_error", error: msg };
  } finally {
    clearTimeout(timer);
  }
}

// The only probe result class that may move the default: a definitive
// "this lane does not serve" answer (`unauthorized` covers the gateway's
// model_not_found / not-supported-by-any-account body).
function isDefinitivelyDark(result) {
  return result?.status === "unauthorized";
}

// Ordered candidates for a dark default. The deployment's declared
// DEFAULT_MODEL goes first (an operator assertion), then whatever the last
// sync classified as serving, then the rest of the roster. The declared entry
// leads because a stale discovery map is exactly the 2026-12-01 failure: it
// still said `:free` ids were serving hours after upstream retired them, so
// "first known-serving" pointed at another corpse.
async function fallbackCandidates(ctx, skipId) {
  const out = [];
  const seen = new Set([skipId]);
  const push = (m) => {
    if (m && m.id && !seen.has(m.id)) {
      seen.add(m.id);
      out.push(m);
    }
  };
  const declared = String(process.env.DEFAULT_MODEL || "").trim();
  if (declared) push((ctx.dshModels || []).find((x) => x.id === declared));
  for (const m of ctx.dshModels || []) if ((await discoveryStatusFor(m)) === "serving") push(m);
  for (const m of ctx.dshModels || []) push(m);
  return out;
}

// Probe the current default; on a definitive dark answer switch to the first
// known-serving model. Returns the outcome for callers that log or surface it.
// Never throws — a guard failure is information, not an error path.
export async function guardDefaultLane(ctx, { reason, fetchImpl = global.fetch } = {}) {
  const target = ctx.defaultModel || (ctx.dshModels || [])[0];
  if (!target) return { action: "noop", reason: "no default model" };
  const creds = await resolveRouteCredentials(target.provider);
  if (!creds) return { action: "noop", reason: "no route credentials" };

  const startedAt = Date.now();
  const budgetMs = totalBudgetMs();
  const remaining = () => Math.max(0, budgetMs - (Date.now() - startedAt));
  const key = laneKey(target.provider, creds.baseUrl, target.id, creds.apiKey);
  if (cacheHit(key)) {
    console.log(`[llm-guard] cache hit for ${target.id} (ttl ${cacheTtlSecs()}s) — skipping probe`);
    return { action: "kept", probe: "cached", budgetMs, budgetLeftMs: remaining() };
  }
  // An expired but still-bounded serving verdict. The refresh probe is capped
  // to a short verify window; a transient failure reuses this verdict instead
  // of blocking boot for the whole budget. A credential change changes the
  // key, so it correctly finds no last-good entry and pays a real probe.
  const lastGood = lastGoodEntry(key);

  const result = await probeOnce(creds.baseUrl, creds.apiKey, target.id, {
    fetchImpl,
    timeoutMs: Math.max(1, Math.min(lastGood ? verifyTimeoutMs() : GUARD_TIMEOUT_MS, remaining())),
  });
  if (!isDefinitivelyDark(result)) {
    if (result?.status === "serving") cacheStore(key);
    else if (lastGood) {
      // Transient (network_error / timeout / inconclusive): keep the last-good
      // serving verdict for this exact lane. Do NOT refresh `at` — the verdict
      // stays within its bounded reuse window and is re-verified next boot.
      console.warn(
        `[llm-guard] default probe inconclusive (${result.status}): ${result.error || "no detail"} — ` +
          `reusing last-good serving verdict for ${target.id} (age ${lastGood.age}ms, budget_left=${remaining()}ms)`
      );
      return { action: "kept", probe: "cached_last_good", reusedLastGood: true, budgetMs, budgetLeftMs: remaining() };
    } else {
      console.warn(
        `[llm-guard] default probe inconclusive (${result.status}): ${result.error || "no detail"} — keeping ${target.id} (budget_left=${remaining()}ms)`
      );
    }
    return { action: "kept", probe: result.status, budgetMs, budgetLeftMs: remaining() };
  }
  // Definitive dark retires the lane: a stale serving verdict must not be
  // reusable after the gateway itself says the model does not serve.
  cacheDelete(key);

  // Probe the candidates rather than trusting the discovery map: a fallback
  // that is also dead just moves the outage to a new id (2026-12-01: the map
  // still ranked two retired `:free` models as serving). Bounded: three probes
  // AND the round's total budget.
  let fallback = null;
  for (const candidate of (await fallbackCandidates(ctx, target.id)).slice(0, 3)) {
    const left = remaining();
    if (left <= 0) {
      console.warn(`[llm-guard] total budget ${budgetMs}ms exhausted before fallback ${candidate.id} — keeping ${target.id}`);
      break;
    }
    const probe = await probeOnce(creds.baseUrl, creds.apiKey, candidate.id, {
      fetchImpl,
      timeoutMs: Math.max(1, Math.min(GUARD_TIMEOUT_MS, left)),
    });
    if (probe?.status === "serving") {
      fallback = candidate;
      cacheStore(laneKey(candidate.provider, creds.baseUrl, candidate.id, creds.apiKey));
      break;
    }
    console.warn(`[llm-guard] fallback candidate ${candidate.id} is not serving (${probe?.status}) — trying the next`);
  }
  if (!fallback) {
    console.warn(
      `[llm-guard] default ${target.id} is dark and no serving fallback is known — keeping it surfaced (budget_left=${remaining()}ms)`
    );
    return { action: "kept", probe: result.status, noFallback: true, budgetMs, budgetLeftMs: remaining() };
  }

  try {
    const llmProviders = await import("../llm-providers.js");
    llmProviders.setDefault({ providerId: fallback.provider, modelId: fallback.id });
  } catch (err) {
    console.error(`[llm-guard] could not persist fallback default: ${err.message}`);
    return { action: "kept", probe: result.status, persistFailed: true, budgetMs, budgetLeftMs: remaining() };
  }
  const previous = target.id;
  ctx.defaultModel = { id: fallback.id, provider: fallback.provider, name: fallback.name || fallback.id };
  ctx.broadcast?.({ type: "model_fallback", from: previous, to: fallback.id, reason: reason || "probe" });
  console.warn(`[llm-guard] default lane ${previous} is dark (${result.status}) — fell back to ${fallback.id} (budget_left=${remaining()}ms)`);
  return { action: "fell_back", from: previous, to: fallback.id, probe: result.status, budgetMs, budgetLeftMs: remaining() };
}
