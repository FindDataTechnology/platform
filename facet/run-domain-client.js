// Run-domain read client (facet-fleet-run-readout).
//
// The facet is the supply domain (organize-only); truth about whether a fleet
// actually runs — its turns, reports, open decisions — lives in the run domain
// (壹座). This module lets the facet READ that truth for the SAME team, keyed by
// (owner, source pack), through a service channel:
//   GET {RUN_DOMAIN_BASE_URL}/api/fleets/run-readout?packId=&owner=
//   header x-facet-token: FACET_INTERNAL_TOKEN
// The run domain returns the SAME ConsoleViewModel its own /console serves, so
// the facet overlays its runtime blocks without a second wire format.
//
// FAILURE IS HONEST, NEVER FAKE: every failure class is distinct and the caller
// renders "unavailable" — never a 0, never "running". And it is READ-ONLY: only
// GET is ever sent; no write, no dispatch, no decision mutation.

const DEFAULT_TIMEOUT_MS = 3000;
const DEFAULT_TTL_MS = 30_000;

export function createRunDomainClient({ env = process.env, fetchImpl = globalThis.fetch, now = () => Date.now() } = {}) {
  const base = String(env.RUN_DOMAIN_BASE_URL || "").replace(/\/+$/, "");
  const token = String(env.FACET_INTERNAL_TOKEN || "");
  const timeoutMs = Number(env.RUN_READOUT_TIMEOUT_MS) || DEFAULT_TIMEOUT_MS;
  const ttlMs = Number(env.RUN_READOUT_TTL_MS) || DEFAULT_TTL_MS;
  const cache = new Map(); // key `${owner}\u0000${packId}` → { at, result }

  // Result kinds:
  //   { ok:true, view }                         — runtime console view
  //   { ok:false, reason:"unconfigured" }       — no base/token; zero request sent
  //   { ok:false, reason:"no_fleet" }           — run domain has no fleet for this pair
  //   { ok:false, reason:"unreachable" }        — connect error / timeout / 5xx
  async function read({ ownerEmail, packId } = {}) {
    if (!ownerEmail || !packId) return { ok: false, reason: "no_fleet" };
    if (!base || !token) return { ok: false, reason: "unconfigured" };
    const key = `${ownerEmail}\u0000${packId}`;
    const hit = cache.get(key);
    if (hit && now() - hit.at < ttlMs) return hit.result;

    const url = `${base}/api/fleets/run-readout?packId=${encodeURIComponent(packId)}&owner=${encodeURIComponent(ownerEmail)}`;
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    let result;
    try {
      const r = await fetchImpl(url, { method: "GET", headers: { "x-facet-token": token }, signal: ctrl.signal });
      if (r.status === 404) {
        result = { ok: false, reason: "no_fleet" };
      } else if (!r.ok) {
        result = { ok: false, reason: "unreachable" };
      } else {
        const view = await r.json().catch(() => null);
        result = view && Array.isArray(view.blocks) ? { ok: true, view } : { ok: false, reason: "unreachable" };
      }
    } catch {
      result = { ok: false, reason: "unreachable" };
    } finally {
      clearTimeout(timer);
    }
    // Cache negative results briefly too (avoid hammering a down run domain),
    // but never let a stale positive hide a now-down domain for long — ttl is small.
    cache.set(key, { at: now(), result });
    return result;
  }

  // ── Controlled write + live stream (facet-agui-run-and-review) ─────────────
  // Read stays above; these add the write half and the AG-UI lifecycle stream.
  // Every outcome is a status, never a throw. `x-facet-owner` names the owner
  // the token acts for; the run domain enforces fleet.ownerEmail === that.

  async function writeReq(path, { method, owner = null, body = null, idempotencyKey = null } = {}) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    const headers = { "x-facet-token": token, "Content-Type": "application/json" };
    if (owner) headers["x-facet-owner"] = owner;
    if (idempotencyKey) headers["x-facet-idempotency-key"] = idempotencyKey;
    try {
      const r = await fetchImpl(`${base}${path}`, {
        method,
        headers,
        body: body != null ? JSON.stringify(body) : undefined,
        signal: ctrl.signal,
      });
      let json = null;
      try {
        json = await r.json();
      } catch {
        /* non-JSON is fine */
      }
      return { ok: r.ok, status: r.status, body: json };
    } catch (e) {
      return { ok: false, status: 0, error: e && e.name === "AbortError" ? "timeout" : "unreachable" };
    } finally {
      clearTimeout(timer);
    }
  }

  async function resolveFleetId({ ownerEmail, packId } = {}) {
    const r = await read({ ownerEmail, packId });
    return r.ok ? (r.view?.fleet?.id ?? null) : null;
  }

  function foldNote(note, selections) {
    let full = typeof note === "string" ? note : "";
    if (Array.isArray(selections) && selections.length) {
      const seg = selections
        .map((s) => `「${String(s.quote ?? "").slice(0, 200)}」${s.comment ? `：${String(s.comment).slice(0, 300)}` : ""}`)
        .join("\n");
      full = [full, seg].filter(Boolean).join("\n");
    }
    return full.slice(0, 1000);
  }

  async function answerDecision({ ownerEmail, packId, decisionId, op, choice, note, selections, idempotencyKey = null } = {}) {
    if (!base || !token) return { status: "unconfigured" };
    if (!["approve", "reject", "reopen", "amend"].includes(op)) {
      return { status: "error", code: "op_not_allowed", error: `op '${op}' is not in the answer allowlist` };
    }
    const fleetId = await resolveFleetId({ ownerEmail, packId });
    if (!fleetId) return { status: "no_run_domain_fleet" };
    const body = {};
    if (choice !== undefined && choice !== null) body.choice = choice;
    const folded = foldNote(note, selections);
    if (folded) body.note = folded;
    const r = await writeReq(`/api/fleets/${encodeURIComponent(fleetId)}/decisions/${encodeURIComponent(decisionId)}/${encodeURIComponent(op)}`, {
      method: "POST",
      owner: ownerEmail,
      body,
      idempotencyKey,
    });
    if (r.ok) return { status: "ok", decision: r.body?.decision ?? null };
    if (r.status === 409 && /already|first resolution|no longer/i.test(String(r.body?.error ?? ""))) {
      return { status: "ok", idempotent: true };
    }
    return { status: "error", httpStatus: r.status, error: r.body?.error ?? r.error ?? "answer failed" };
  }

  async function setState({ ownerEmail, packId, state, idempotencyKey = null } = {}) {
    if (!base || !token) return { status: "unconfigured" };
    if (!["active", "paused"].includes(state)) return { status: "error", code: "state_not_allowed", error: `state '${state}' not allowed` };
    const fleetId = await resolveFleetId({ ownerEmail, packId });
    if (!fleetId) return { status: "no_run_domain_fleet" };
    const r =
      state === "active"
        ? await writeReq(`/api/fleets/${encodeURIComponent(fleetId)}/start`, { method: "POST", owner: ownerEmail, body: {}, idempotencyKey })
        : await writeReq(`/api/fleets/${encodeURIComponent(fleetId)}`, { method: "PATCH", owner: ownerEmail, body: { state: "paused" }, idempotencyKey });
    if (r.ok) return { status: "ok", state };
    return { status: "error", httpStatus: r.status, error: r.body?.error ?? r.error ?? "state change failed" };
  }

  function streamUrl({ ownerEmail, packId } = {}) {
    if (!base || !token || !ownerEmail || !packId) return null;
    return `${base}/api/fleet-bridge/stream?owner=${encodeURIComponent(ownerEmail)}&packId=${encodeURIComponent(packId)}`;
  }

  async function openStream({ ownerEmail, packId, onFrame, onError, signal } = {}) {
    const url = streamUrl({ ownerEmail, packId });
    if (!url) {
      onError?.({ status: "unconfigured" });
      return { abort() {} };
    }
    const ctrl = new AbortController();
    if (signal) signal.addEventListener("abort", () => ctrl.abort(), { once: true });
    try {
      const res = await fetchImpl(url, { headers: { "x-facet-token": token }, signal: ctrl.signal });
      if (!res.ok || !res.body) {
        onError?.({ status: "unreachable", httpStatus: res.status });
        return { abort() { ctrl.abort(); } };
      }
      const reader = res.body.getReader();
      const dec = new TextDecoder();
      let buf = "";
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        let idx = buf.indexOf("\n\n");
        while (idx >= 0) {
          const chunk = buf.slice(0, idx);
          buf = buf.slice(idx + 2);
          for (const line of chunk.split("\n")) {
            if (line.startsWith("data: ")) {
              try {
                onFrame?.(JSON.parse(line.slice(6)));
              } catch {
                /* ignore malformed frame */
              }
            }
          }
          idx = buf.indexOf("\n\n");
        }
      }
      return { abort() { ctrl.abort(); } };
    } catch (e) {
      onError?.({ status: e && e.name === "AbortError" ? "aborted" : "unreachable" });
      return { abort() { ctrl.abort(); } };
    }
  }

  return { read, answerDecision, setState, streamUrl, openStream, resolveFleetId, _cache: cache };
}

// Validate anchored selections (plannotator model) before folding them into an
// answer. Bad anchors are refused, never silently dropped.
export function validateSelections(selections, { maxBytes = 2000 } = {}) {
  if (selections === undefined || selections === null) return { ok: true, selections: [] };
  if (!Array.isArray(selections)) return { ok: false, error: "selections must be an array" };
  const out = [];
  let bytes = 0;
  for (const s of selections) {
    if (!s || typeof s !== "object") return { ok: false, error: "each selection must be an object" };
    const quote = typeof s.quote === "string" ? s.quote.trim() : "";
    if (!quote) return { ok: false, error: "a selection needs the quoted text — 原文已变更" };
    const comment = typeof s.comment === "string" ? s.comment.trim() : "";
    const item = { quote: quote.slice(0, 200), comment: comment.slice(0, 300) };
    bytes += item.quote.length + item.comment.length;
    if (bytes > maxBytes) return { ok: false, error: "selections exceed the size cap — trim the batch", cap: maxBytes };
    out.push(item);
  }
  return { ok: true, selections: out };
}