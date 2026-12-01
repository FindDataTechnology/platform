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
// rewire the deployment.

export const GUARD_TIMEOUT_MS = 10_000;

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

  const result = await probeOnce(creds.baseUrl, creds.apiKey, target.id, { fetchImpl });
  if (!isDefinitivelyDark(result)) {
    if (result?.status !== "serving") {
      console.warn(
        `[llm-guard] default probe inconclusive (${result.status}): ${result.error || "no detail"} — keeping ${target.id}`
      );
    }
    return { action: "kept", probe: result.status };
  }

  // Probe the candidates rather than trusting the discovery map: a fallback
  // that is also dead just moves the outage to a new id (2026-12-01: the map
  // still ranked two retired `:free` models as serving). Bounded: three probes.
  let fallback = null;
  for (const candidate of (await fallbackCandidates(ctx, target.id)).slice(0, 3)) {
    const probe = await probeOnce(creds.baseUrl, creds.apiKey, candidate.id, { fetchImpl });
    if (probe?.status === "serving") {
      fallback = candidate;
      break;
    }
    console.warn(`[llm-guard] fallback candidate ${candidate.id} is not serving (${probe?.status}) — trying the next`);
  }
  if (!fallback) {
    console.warn(
      `[llm-guard] default ${target.id} is dark and no serving fallback is known — keeping it surfaced`
    );
    return { action: "kept", probe: result.status, noFallback: true };
  }

  try {
    const llmProviders = await import("../llm-providers.js");
    llmProviders.setDefault({ providerId: fallback.provider, modelId: fallback.id });
  } catch (err) {
    console.error(`[llm-guard] could not persist fallback default: ${err.message}`);
    return { action: "kept", probe: result.status, persistFailed: true };
  }
  const previous = target.id;
  ctx.defaultModel = { id: fallback.id, provider: fallback.provider, name: fallback.name || fallback.id };
  ctx.broadcast?.({ type: "model_fallback", from: previous, to: fallback.id, reason: reason || "probe" });
  console.warn(`[llm-guard] default lane ${previous} is dark (${result.status}) — fell back to ${fallback.id}`);
  return { action: "fell_back", from: previous, to: fallback.id, probe: result.status };
}
