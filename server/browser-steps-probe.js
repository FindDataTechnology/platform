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

// Cards write steps in the natural YAML shorthand (`- goto: url`,
// `- assertText: hi`, `- screenshot: true`), while the broker/provider speak
// the canonical `{op: "goto", url}` shape. Left untranslated every shorthand
// step fell through toSteelCommand → null → "no recognizable steps" → unknown:
// the evidence chain silently never produced a screenshot (measured 2026-12-14
// on tide-board-usable 3.1's declaration). Normalize here, at the single entry
// point, so both callers and older broker versions keep working.
const SHORTHAND_OPS = new Set(["goto", "assertText", "assertVisible", "click", "fill", "screenshot", "waitFor"]);
const SHORTHAND_KEYS = { goto: "url", assertText: "text", assertVisible: "target", click: "target", fill: "target", waitFor: "text" };

export function normalizeBrowserSteps(steps) {
  if (!Array.isArray(steps)) return [];
  return steps.map((step) => {
    if (!step || typeof step !== "object" || step.op) return step;
    const key = Object.keys(step).find((k) => SHORTHAND_OPS.has(k));
    if (!key) return step;
    const out = { op: key };
    const primary = SHORTHAND_KEYS[key];
    // `- screenshot: true` carries no payload; `- goto: <url>` hands the value
    // straight to the op's primary field. Explicit fields win over the probe.
    if (primary && step[key] !== true && step[key] !== false) out[primary] = step[key];
    for (const [k, v] of Object.entries(step)) {
      if (k !== key) out[k] = v;
    }
    if (key === "fill" && step.value !== undefined && out.value === undefined) out.value = step.value;
    return out;
  });
}

// A runner: async (assertion) → { status: "pass"|"fail"|"unknown", evidence }.
export function buildBrowserStepsRunner({ baseUrl, token = null, fetchImpl = globalThis.fetch, owner = null, timeoutMs = 120_000 } = {}) {
  if (!baseUrl) throw new Error("BROWSER_STEPS_RUNNER_BASE_URL_REQUIRED");
  const root = String(baseUrl).replace(/\/+$/, "");
  return async function runBrowserSteps(assertion) {
    const steps = normalizeBrowserSteps(assertion?.steps);
    if (steps.length === 0) return { status: "unknown", evidence: null };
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
      const verdict = status === "pass" || status === "fail" ? status : "unknown";
      // Carry the broker's evidence (page + screenshot artifact paths) so the
      // gate verdict and dashboard can show PROOF, not just a word. The
      // evaluator still reads a bare status; evidence rides in a side map.
      return { status: verdict, evidence: json?.evidence ?? null };
    } catch {
      return { status: "unknown", evidence: null }; // unreachable broker / timeout is not a code fail
    } finally {
      clearTimeout(timer);
    }
  };
}

/**
 * Resolve every browser-steps assertion ONCE and return both faces the
 * acceptance probe needs — the status map (facts.browserSteps) and the
 * evidence side map (facts.browserEvidence).
 *
 * These used to be two functions each calling the runner, so every assertion
 * ran the browser TWICE (two sessions, two screenshots, double capacity). One
 * call now serves both; the shapes returned are unchanged so the evaluator's
 * `map[id] === "pass"` contract and the orderedVerdicts evidence attachment
 * keep reading what they always read. Runs sequentially: the broker is the
 * capacity-bounded resource, and a burst of browsers is rarely what a card
 * meant.
 */
export async function resolveBrowserAssertions(declared, runner) {
  const statuses = {};
  const evidence = {};
  if (typeof runner !== "function") return { statuses, evidence };
  for (const a of Array.isArray(declared) ? declared : []) {
    if (a?.kind !== "browser-steps") continue;
    const id = a.id ?? "(unnamed)";
    const r = await runner(a);
    // Accept both the {status, evidence} shape and a bare status string
    // (older runners / tests), so this stays backward-compatible.
    const status = typeof r === "object" && r !== null ? r.status : r;
    statuses[id] = status;
    if (typeof r === "object" && r !== null) evidence[id] = { status, evidence: r.evidence ?? null };
  }
  return { statuses, evidence };
}

// Back-compat wrappers (tests and any out-of-tree caller): each still works
// alone, but the acceptance probe should prefer resolveBrowserAssertions so a
// declaration is never executed twice.
export async function resolveBrowserSteps(declared, runner) {
  return (await resolveBrowserAssertions(declared, runner)).statuses;
}

/** The evidence half: browser-steps assertion id → {status, evidence}. */
export async function resolveBrowserEvidence(declared, runner) {
  return (await resolveBrowserAssertions(declared, runner)).evidence;
}
