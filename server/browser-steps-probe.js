// Browser-steps acceptance probe (facet-browser-capability-domain 4.1).
//
// tide gate has no browser; the browser capability domain's broker does. This
// module turns a `browser-steps` assertion into a broker A-form call and maps
// its verdict back. The honesty contract is unchanged: a provider that is down
// or a page that never loads answers `unknown`, and `unknown` never counts as
// pass — the gate already treats a non-pass acceptance item as blocking.
//
// The broker lives in the facet process; tide runs in the server process, so
// the runner speaks HTTP to the broker. The owner (the identity the steps run
// as) comes from the task, and the internal token authenticates the call.

// A runner: async (assertion) → "pass" | "fail" | "unknown".
export function buildBrowserStepsRunner({ baseUrl, token = null, fetchImpl = globalThis.fetch, owner = null, timeoutMs = 120_000 } = {}) {
  if (!baseUrl) throw new Error("BROWSER_STEPS_RUNNER_BASE_URL_REQUIRED");
  const root = String(baseUrl).replace(/\/+$/, "");
  return async function runBrowserSteps(assertion) {
    const steps = Array.isArray(assertion?.steps) ? assertion.steps : [];
    if (steps.length === 0) return "unknown";
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const res = await fetchImpl(`${root}/api/browser/run`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          ...(token ? { "x-facet-token": token } : {}),
          // Forwarded identity (same header the proxy channel reads): only
          // honoured WITH the token, per identity.js — a forged header without
          // the token is ignored. The owner is the task's own identity.
          ...(owner ? { "x-facet-user": Buffer.from(JSON.stringify({ email: owner, groups: [] })).toString("base64url") } : {}),
        },
        body: JSON.stringify({ steps, provider: assertion.provider ?? undefined }),
        signal: ctrl.signal,
      });
      const json = await res.json().catch(() => ({}));
      const status = json?.status;
      return status === "pass" || status === "fail" ? status : "unknown";
    } catch {
      return "unknown"; // unreachable broker / timeout is not a code fail
    } finally {
      clearTimeout(timer);
    }
  };
}

// Pre-resolve every browser-steps assertion into a `{ id: verdict }` map that
// the synchronous evaluator reads via facts.browserSteps. Non-browser kinds are
// skipped (their evidence is the executor's). Run sequentially: the broker is
// the capacity-bounded resource, and a burst of browsers is rarely what a card
// meant.
export async function resolveBrowserSteps(declared, runner) {
  const map = {};
  if (typeof runner !== "function") return map;
  for (const a of Array.isArray(declared) ? declared : []) {
    if (a?.kind !== "browser-steps") continue;
    map[a.id ?? "(unnamed)"] = await runner(a);
  }
  return map;
}
