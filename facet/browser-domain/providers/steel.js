// Steel provider adapter for the browser capability domain.
//
// Steel (github.com/steel-dev/steel-browser, Apache-2.0) is the self-hosted
// runtime. Its REST API is the contract we speak:
//   POST /v1/sessions                  → { id, websocketUrl, debugUrl }  (B handle)
//   POST /v1/sessions/:id/commands     → { results[] }                    (A steps)
//   POST /v1/sessions/:id/release
//   GET  /v1/sessions/:id/live-details → { sessionViewerUrl, wsUrl }      (live view)
//
// Login state is carried by Steel "sessionContext" (exported cookies/storage
// the caller keeps itself), so the broker's context-store is the sole owner of
// each owner's login — Steel never persists anything across our sessions.
// This keeps isolation on our side: owner A's context JSON never enters a
// session created for owner B unless the broker hands it over.

const DEFAULT_TIMEOUT_MS = 30_000;

export function createSteelProvider({ baseUrl, apiKey = null, fetchImpl = globalThis.fetch, timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
  if (!baseUrl) throw new Error("STEEL_BASE_URL_REQUIRED");
  const root = String(baseUrl).replace(/\/+$/, "");

  async function request(method, path, body) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const res = await fetchImpl(`${root}${path}`, {
        method,
        headers: {
          "content-type": "application/json",
          ...(apiKey ? { "steel-api-key": apiKey } : {}),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: ctrl.signal,
      });
      const text = await res.text();
      const json = text ? safeJson(text) : {};
      return { ok: res.ok, status: res.status, json };
    } finally {
      clearTimeout(timer);
    }
  }

  // B form: create a session and hand back the CDP handle. `context` (Steel
  // sessionContext) seeds the login state the broker loaded for this owner.
  async function acquire({ context = null, dimensions, headless = true } = {}) {
    const body = {};
    if (headless !== undefined) body.headless = headless;
    if (dimensions) body.dimensions = dimensions;
    if (context) body.sessionContext = context;
    const r = await request("POST", "/v1/sessions", body);
    if (!r.ok) return unavailable(r, "create session");
    const s = r.json ?? {};
    return {
      ok: true,
      sessionId: s.id,
      cdpEndpoint: s.websocketUrl ?? null,
      liveViewUrl: s.debugUrl ?? null,
      raw: s,
    };
  }

  // A form: run the broker's fixed step vocabulary against one session and
  // return a verdict. Action steps (goto/click/fill/screenshot) batch into one
  // Steam commands call; ASSERT steps (assertText/assertVisible) are evaluated
  // here from a snapshot / wait result, because Steel's `wait{text}` is
  // unreliable across versions but `snapshot` reliably returns page text.
  async function run({ sessionId, steps = [] } = {}) {
    if (!sessionId) return { status: "unknown", reason: "steel run needs a sessionId" };
    if (!Array.isArray(steps) || steps.length === 0) return { status: "unknown", reason: "no recognizable steps" };

    const send = async (commands) => {
      const r = await request("POST", `/v1/sessions/${sessionId}/commands`, { commands });
      if (!r.ok) return { err: unavailable(r, "run commands") };
      return { results: Array.isArray(r.json?.results) ? r.json.results : [], page: r.json?.page ?? null };
    };

    let lastPage = null;
    let executed = 0; // steps that actually did something (command or assertion)
    const artifacts = []; // visual evidence harvested from screenshot steps
    // Page text for assertions: `eval` of innerText is the reliable read on a
    // real Steel (the accessibility snapshot intermittently returns an empty
    // page); snapshot stays the fallback when eval is unavailable.
    const readPageText = async () => {
      const ev = await send([{ command: "eval", script: "document.body ? document.body.innerText : ''" }]);
      if (!ev.err) {
        const r0 = ev.results[0] ?? {};
        // An `ok` eval WITHOUT a value is not page text — a provider that
        // answers eval with a bare ack (the fake, older Steel builds) must not
        // short-circuit the snapshot fallback, or every assertText reads "".
        const text = r0.value == null ? "" : String(r0.value);
        if (r0.ok !== false && text !== "") {
          lastPage = ev.page ?? lastPage;
          return { ok: true, text, page: ev.page ?? null };
        }
      }
      const snap = await send([{ command: "snapshot" }]);
      if (snap.err) return { ok: false, err: snap.err };
      lastPage = snap.page ?? lastPage;
      return { ok: true, text: snap.results.map((x) => String(x?.snapshot ?? "")).join("\n"), page: snap.page ?? null };
    };
    for (let i = 0; i < steps.length; i++) {
      const step = steps[i];
      if (step?.op === "assertText") {
        const needle = String(step.text ?? "");
        if (!needle) return { status: "unknown", reason: `assertText step ${i} has no text` };
        // SPA pages render after `navigate` resolves (goto answers about:blank
        // or the pre-hydration document), so a single read races the render.
        // Poll the page text until the needle appears or the bounded budget
        // (default 10s) expires — a miss after the budget is a real fail.
        const deadline = Date.now() + Number(step.timeout ?? 10_000);
        let page;
        for (;;) {
          page = await readPageText();
          if (!page.ok) return page.err;
          if (page.text.includes(needle)) break;
          if (Date.now() >= deadline) {
            executed += 1;
            return { status: "fail", failedStep: i, reason: `assertText: ${JSON.stringify(needle)} not found in page text`, evidence: { page: lastPage, artifacts } };
          }
          await new Promise((r) => setTimeout(r, 250));
        }
        executed += 1;
        continue;
      }
      if (step?.op === "assertVisible") {
        const page = await readPageText();
        if (!page.ok) return page.err;
        executed += 1;
        if (step.target && !page.text.includes(String(step.target))) {
          return { status: "fail", failedStep: i, reason: `assertVisible: target ${JSON.stringify(step.target)} not visible`, evidence: { page: lastPage, artifacts } };
        }
        continue;
      }
      const cmd = toSteelCommand(step);
      if (!cmd) continue;
      const res = await send([cmd]);
      if (res.err) return res.err;
      executed += 1;
      lastPage = res.page ?? lastPage;
      // Harvest visual evidence: a screenshot command answers {format, data(base64)}.
      // Collect it so the caller (broker → gate → dashboard) can persist and show
      // it. Without this the step "ran" but its artifact was dropped (the exact
      // gap the 验证岗截图证据 requirement exposed, 2026-12-11).
      for (const r of res.results ?? []) {
        if (r && r.command === "screenshot" && r.ok !== false && typeof r.data === "string" && r.data) {
          artifacts.push({ kind: "screenshot", format: r.format || "png", data: r.data, step: i });
        }
      }
      const failed = res.results.find((x) => x && x.ok === false);
      if (failed) {
        const err = failed.error;
        const reason = typeof err === "string" ? err : (err?.message ?? err?.code ?? failed.effect ?? "command failed");
        const page = res.page ?? lastPage;
        // An expired login announces itself as the site bouncing to a sign-in
        // page; surface it as needs_reauth (the broker offers live-view
        // re-login) instead of a generic step failure (6.4).
        if (looksLikeLoginWall(res, page)) {
          return { status: "needs_reauth", failedStep: i, reason: "site redirected to sign-in (session expired)", evidence: { command: failed.command, page, artifacts } };
        }
        return { status: "fail", failedStep: i, reason: String(reason), evidence: { command: failed.command, page, artifacts } };
      }
    }
    // Nothing expressible ran → unknown, never a silent pass.
    if (executed === 0) return { status: "unknown", reason: "no recognizable steps" };
    return { status: "pass", evidence: { page: lastPage, ran: steps.length, artifacts } };
  }

  async function release(sessionId) {
    if (!sessionId) return { ok: false, reason: "no sessionId" };
    const r = await request("POST", `/v1/sessions/${sessionId}/release`);
    return { ok: r.ok, status: r.status };
  }

  // The live view for human takeover (CAPTCHA/2FA). Owner-authed by the broker;
  // Steel's URL itself is the interactive canvas.
  async function liveView(sessionId) {
    if (!sessionId) return { ok: false };
    const r = await request("GET", `/v1/sessions/${sessionId}/live-details`);
    if (!r.ok) return unavailable(r, "live view");
    return {
      ok: true,
      url: r.json?.sessionViewerUrl ?? r.json?.wsUrl ?? null,
      wsUrl: r.json?.wsUrl ?? null,
    };
  }

  async function health() {
    // Self-host answers /v1/health (and /health in older images); treat 200 as alive.
    for (const p of ["/v1/health", "/health"]) {
      try {
        const r = await request("GET", p);
        if (r.ok) return { ok: true, status: r.status };
      } catch {
        /* try next */
      }
    }
    return { ok: false };
  }

  return { name: "steel", capabilities: { liveView: true, headless: true, cdp: true, screenshots: true, contextReuse: true }, acquire, run, release, liveView, health };
}

function toSteelCommand(step) {
  if (!step || typeof step !== "object") return null;
  switch (step.op) {
    case "goto":
      return { command: "navigate", url: step.url };
    case "waitFor":
      return { command: "wait", ...(step.text ? { text: step.text } : {}), ...(step.state ? { state: step.state, target: step.target } : {}), ...(step.ms ? { ms: step.ms } : {}), ...(step.timeout ? { timeout: step.timeout } : {}) };
    // assertText / assertVisible are NOT commands — run() evaluates them from a
    // snapshot (Steel's wait{text} is unreliable). Falling through to null here.
    case "click":
      return { command: "click", target: step.target };
    case "fill":
      return { command: "type", target: step.target, text: String(step.value ?? ""), clear: true };
    case "screenshot":
      return { command: "screenshot", ...(step.fullPage ? { fullPage: true } : {}) };
    default:
      return null;
  }
}

function unavailable(r, what) {
  const reason = r.json?.message ?? r.json?.error ?? `steel ${what} failed (${r.status})`;
  return { ok: false, status: "unknown", reason: String(reason).slice(0, 300) };
}

// Login-wall heuristic: the current URL path or page text names a sign-in
// surface. A false negative costs a plain step failure (same as today); a false
// positive only offers a re-login link, it never fakes a pass.
const LOGIN_WALL_HINTS = /(^|\/)(login|signin|sign-in|auth|sso)([/?#]|$)/i;
function looksLikeLoginWall(result, page) {
  const href = String(page?.url ?? "");
  if (href && LOGIN_WALL_HINTS.test(href)) return true;
  const text = (result?.results ?? []).map((x) => String(x?.snapshot ?? "")).join("\n");
  return /sign in|log in|登录|登陆/i.test(text) && /(password|密码)/i.test(text);
}

// Steel command args are case-sensitive strings; a body that isn't JSON at all
// is a provider fault (unknown), never a page-level fail.
function safeJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    return { raw: text.slice(0, 500) };
  }
}
