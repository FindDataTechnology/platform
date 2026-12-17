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

// ── Remote steel preferred (verify-evidence-required 2.1) ───────────────────
//
// The judge's browser is the CLUSTER steel — not a laptop's temporary steel
// process (user ruling 2026-12-16). fd-prod/steel runs steel-browser (amd64)
// at ClusterIP 10.43.132.107:9223; it is reached through the cluster network
// or a kubectl port-forward svc/steel 19223:9223. A local broker/steel on
// 127.0.0.1:3155 is only a FALLBACK, and every fallback logs a warning line:
// its evidence is not cluster-browser evidence.
//
// Resolution order (resolveBrowserBaseUrl):
//   1. FACET_BROWSER_BASE_URL explicitly set → honoured verbatim (env override)
//   2. cluster steel candidates — FACET_BROWSER_CLUSTER_URL if set, else
//      ClusterIP:9223, svc DNS, port-forward 127.0.0.1:19223 — first reachable
//      wins (source: "cluster-steel", remote: true)
//   3. local fallback 127.0.0.1:3155 — logger.warn(...) is MANDATORY here
//      (source: "local-fallback", remote: false)
//   4. neither reachable → baseUrl null (source: "unreachable") and the
//      browser-steps assertion answers unknown — never a fake pass.
export const CLUSTER_STEEL = Object.freeze({
  namespace: "fd-prod",
  service: "steel",
  port: 9223,
  clusterIp: "10.43.132.107",
  image: "steel-browser:amd64-20261210",
});

export const CLUSTER_STEEL_URLS = Object.freeze([
  `http://${CLUSTER_STEEL.clusterIp}:${CLUSTER_STEEL.port}`,
  `http://${CLUSTER_STEEL.service}.${CLUSTER_STEEL.namespace}.svc.cluster.local:${CLUSTER_STEEL.port}`,
  "http://127.0.0.1:19223", // kubectl -n fd-prod port-forward svc/steel 19223:9223
]);

export const LOCAL_STEEL_FALLBACK_URL = "http://127.0.0.1:3155";

function logWarning(logger, line) {
  try {
    if (logger && typeof logger.warn === "function") logger.warn(line);
    else if (typeof logger === "function") logger(line);
  } catch {
    // logging must never break the gate
  }
}

// Default reachability probe: any HTTP response proves something is listening
// at that base URL (`/v1/health` answers 200 on steel; a broker answers 404,
// which still means the socket is alive). Connection errors / timeouts = false.
export function createHttpReachabilityProbe({
  fetchImpl = globalThis.fetch,
  // 2026-12-17 实测：Mac 经 kubectl port-forward 连 steel 每包 ~1.1s，原
  // 500ms 让三候选全判不可达（真因不是 steel 挂了，是首包跨了隧道）。
  // 阈值放到 5000：still bounded，但不再把「隧道慢」误判成「服务不可达」。
  timeoutMs = 5000,
  healthPath = "/v1/health",
} = {}) {
  return async function isReachable(baseUrl) {
    const root = String(baseUrl ?? "").trim().replace(/\/+$/, "");
    if (!root || typeof fetchImpl !== "function") return false;
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const res = await fetchImpl(`${root}${healthPath}`, { method: "GET", signal: ctrl.signal });
      return Boolean(res) && typeof res.status === "number";
    } catch {
      return false;
    } finally {
      clearTimeout(timer);
    }
  };
}

/**
 * Resolve which browser base URL the acceptance probe should use. Pure-ish:
 * every side effect (network probe, logger) is injectable, so the order and
 * the fallback warning are directly testable with `node --test`.
 */
export async function resolveBrowserBaseUrl({
  env = process.env,
  logger = console,
  isReachable = createHttpReachabilityProbe(),
  clusterUrls = null,
} = {}) {
  const explicit = String(env?.FACET_BROWSER_BASE_URL ?? "").trim();
  if (explicit) {
    return { baseUrl: explicit, source: "env", remote: false, warning: null };
  }

  const candidates = [
    ...new Set(
      [
        String(env?.FACET_BROWSER_CLUSTER_URL ?? "").trim() || null,
        ...(Array.isArray(clusterUrls) ? clusterUrls : CLUSTER_STEEL_URLS),
      ].filter(Boolean),
    ),
  ];
  // Probe candidates in parallel, then pick in preference order so one dead
  // ClusterIP does not serialise every regate on a timeout.
  const checks = await Promise.all(candidates.map(async (url) => ({ url, ok: await isReachable(url) })));
  const remoteHit = checks.find((c) => c.ok);
  if (remoteHit) {
    return { baseUrl: remoteHit.url, source: "cluster-steel", remote: true, warning: null };
  }

  const localUrl = String(env?.FACET_BROWSER_LOCAL_FALLBACK_URL ?? "").trim() || LOCAL_STEEL_FALLBACK_URL;
  if (await isReachable(localUrl)) {
    const warning = `[browser-steps] WARNING: cluster steel (fd-prod/steel ${CLUSTER_STEEL.clusterIp}:${CLUSTER_STEEL.port}) unreachable — falling back to LOCAL ${localUrl}; evidence is NOT from the cluster browser`;
    logWarning(logger, warning);
    return { baseUrl: localUrl, source: "local-fallback", remote: false, warning };
  }

  const warning = `[browser-steps] no browser base URL reachable: cluster steel (fd-prod/steel :${CLUSTER_STEEL.port}) and local fallback ${localUrl} both failed — browser-steps will answer unknown (never pass)`;
  logWarning(logger, warning);
  return { baseUrl: null, source: "unreachable", remote: false, warning };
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
