// Facet → run-domain client (facet-agui-run-and-review).
//
// Facet owns the ORGANIZATION of a team; the run domain owns whether it runs.
// This client is the one read+controlled-write surface 千面 uses across the
// shared service credential (RUN_DOMAIN_BASE_URL + FACET_INTERNAL_TOKEN):
//
//   read           run blocks (full ConsoleViewModel) for a linked fleet
//   fetchRun       linked snapshot (fleet id) for (owner, packId)
//   resolveFleetId the run-domain fleet id for (owner, packId)
//   answerDecision approve/reject/reopen/amend, folded anchored notes
//   setState       active/paused/archived
//   openStream     AG-UI-typed run lifecycle SSE, parsed frame by frame
//
// It never throws — every outcome is a status the caller can render honestly.
// `x-facet-owner` names the owner the token acts for; the run domain still
// enforces fleet.ownerEmail === that owner.

const enc = encodeURIComponent;
import { validateSelections } from "./run-selections.js";
import { FLEET_STATES } from "./fleets-db.js";

export { validateSelections };

export function createRunBridgeClient({
  baseUrl = process.env.RUN_DOMAIN_BASE_URL,
  token = process.env.FACET_INTERNAL_TOKEN,
  fetchImpl = globalThis.fetch,
  timeoutMs = 3000,
} = {}) {
  const base = String(baseUrl || "").replace(/\/+$/, "");
  const configured = Boolean(base && token);

  function headers(owner, json = true) {
    const h = { "x-facet-token": token };
    if (owner) h["x-facet-owner"] = owner;
    if (json) h["Content-Type"] = "application/json";
    return h;
  }

  async function req(path, { method = "GET", owner = null, body = null, timeout = timeoutMs, idempotencyKey = null } = {}) {
    const ctrl = typeof AbortController === "function" ? new AbortController() : null;
    const timer = ctrl ? setTimeout(() => ctrl.abort(), timeout) : null;
    const h = headers(owner, body != null);
    if (idempotencyKey) h["x-facet-idempotency-key"] = idempotencyKey;
    try {
      const res = await fetchImpl(`${base}${path}`, {
        method,
        headers: h,
        body: body != null ? JSON.stringify(body) : undefined,
        signal: ctrl?.signal,
      });
      let json = null;
      try {
        json = await res.json();
      } catch {
        /* non-JSON body is fine */
      }
      return { httpStatus: res.status, ok: res.ok, body: json };
    } catch (e) {
      return { httpStatus: 0, ok: false, error: e && e.name === "AbortError" ? "timeout" : "unreachable" };
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  async function fetchRun({ ownerEmail, packId } = {}) {
    if (!configured) return { status: "unconfigured" };
    if (!ownerEmail || !packId) return { status: "no_run_domain_fleet" };
    const r = await req(`/api/fleet-bridge/run?owner=${enc(ownerEmail)}&packId=${enc(packId)}`);
    if (r.httpStatus === 401) return { status: "unreachable", code: "unauthorized" };
    if (r.httpStatus === 404) {
      // Distinguish "the run domain looked and found no such fleet" (the route
      // answers its own code) from "the resolution endpoint is not there" — a
      // deployment/route mismatch. The second MUST NOT read as "no entity":
      // deleting a linked fleet on that answer leaves the run domain running.
      return r.body?.code === "no_run_domain_fleet"
        ? { status: "no_run_domain_fleet" }
        : { status: "resolution_unavailable" };
    }
    if (!r.ok) return { status: "unreachable", code: `http_${r.httpStatus}` };
    if (!r.body || r.body.linked !== true) return { status: "no_run_domain_fleet" };
    return { status: "ok", run: r.body.run ?? null, fleetId: r.body.fleetId ?? null };
  }

  async function resolveFleetId({ ownerEmail, packId } = {}) {
    const r = await fetchRun({ ownerEmail, packId });
    return r.status === "ok" ? r.fleetId : null;
  }

  // Read the run domain's console view for the SAME (owner, pack) fleet
  // (facet-fleet-run-readout). Shorter-lived cache so a briefly-down run
  // domain cannot serve stale positives for long. Honest failure classes were
  // carried over verbatim from the retired run-domain client.
  const READ_TTL_MS = 30_000;
  const readCache = new Map(); // `${owner}\u0000${packId}` → { at, result }

  async function read({ ownerEmail, packId } = {}) {
    if (!configured) return { ok: false, reason: "unconfigured" };
    if (!ownerEmail || !packId) return { ok: false, reason: "no_fleet" };
    const key = `${ownerEmail}\u0000${packId}`;
    const hit = readCache.get(key);
    if (hit && Date.now() - hit.at < READ_TTL_MS) return hit.result;
    const r = await req(`/api/fleets/run-readout?packId=${enc(packId)}&owner=${enc(ownerEmail)}`);
    let result;
    if (r.httpStatus === 404) {
      result = { ok: false, reason: "no_fleet" };
    } else if (r.httpStatus === 410 && r.body?.code === "workspace_archived") {
      result = {
        ok: false,
        reason: "archived",
        code: "workspace_archived",
        message: r.body?.error ?? "该 workspace 已归档",
        fleet: r.body?.fleet ?? null,
      };
    } else if (!r.ok) {
      result = { ok: false, reason: "unreachable" };
    } else {
      const view = r.body && Array.isArray(r.body.blocks) ? r.body : null;
      result = view ? { ok: true, view } : { ok: false, reason: "unreachable" };
    }
    readCache.set(key, { at: Date.now(), result });
    return result;
  }

  // Fold anchored selections (plannotator model) into the note the delivery
  // lane reads. Bounded to the run domain's 1000-char note cap; over-limit is
  // refused at the caller (see validateSelections), not silently truncated
  // here for the whole payload — this is a last-resort trim.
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
    if (!configured) return { status: "unconfigured" };
    if (!["approve", "reject", "reopen", "amend"].includes(op)) {
      return { status: "error", code: "op_not_allowed", error: `op '${op}' is not in the answer allowlist` };
    }
    const fleetId = await resolveFleetId({ ownerEmail, packId });
    if (!fleetId) return { status: "no_run_domain_fleet" };
    const body = {};
    if (choice !== undefined && choice !== null) body.choice = choice;
    const folded = foldNote(note, selections);
    if (folded) body.note = folded;
    const r = await req(`/api/fleets/${enc(fleetId)}/decisions/${enc(decisionId)}/${enc(op)}`, {
      method: "POST",
      owner: ownerEmail,
      body,
      idempotencyKey,
    });
    if (r.ok) return { status: "ok", decision: r.body?.decision ?? null };
    // Idempotent replay: the run domain's first-resolution-wins returns 409 once
    // the item already carries the target verdict. Treat that as done.
    if (r.httpStatus === 409 && /already|first resolution|no longer/i.test(String(r.body?.error ?? ""))) {
      return { status: "ok", idempotent: true };
    }
    return { status: "error", httpStatus: r.httpStatus, error: r.body?.error ?? r.error ?? "answer failed" };
  }

  async function setState({ ownerEmail, packId, state, idempotencyKey = null } = {}) {
    if (!configured) return { status: "unconfigured" };
    if (!FLEET_STATES.includes(state)) return { status: "error", code: "state_not_allowed", error: `state '${state}' not allowed` };
    const fleetId = await resolveFleetId({ ownerEmail, packId });
    if (!fleetId) return { status: "no_run_domain_fleet" };
    const r =
      state === "active"
        ? await req(`/api/fleets/${enc(fleetId)}/start`, { method: "POST", owner: ownerEmail, body: {}, idempotencyKey })
        : await req(`/api/fleets/${enc(fleetId)}`, { method: "PATCH", owner: ownerEmail, body: { state }, idempotencyKey });
    if (r.ok) return { status: "ok", state };
    // Archived is terminal in the run domain; a repeat archive is already done.
    if (r.httpStatus === 409 && /archived/i.test(String(r.body?.error ?? ""))) return { status: "ok", state, idempotent: true };
    return { status: "error", httpStatus: r.httpStatus, error: r.body?.error ?? r.error ?? "state change failed" };
  }

  // us-yz-workspace-lifecycle: restore an archived linked workspace. Resolve
  // the archived row explicitly (the default resolver only sees live fleets),
  // then call the run domain's dedicated restore door — PATCH stays terminal.
  async function restore({ ownerEmail, packId, state = "paused", idempotencyKey = null } = {}) {
    if (!configured) return { status: "unconfigured" };
    if (!ownerEmail || !packId) return { status: "no_run_domain_fleet" };
    const r0 = await req(
      `/api/fleet-bridge/run?owner=${enc(ownerEmail)}&packId=${enc(packId)}&includeArchived=1`,
    );
    if (r0.httpStatus === 401) return { status: "unreachable", code: "unauthorized" };
    if (r0.httpStatus === 404) return { status: "no_run_domain_fleet" };
    if (!r0.ok || !r0.body?.linked || !r0.body?.fleetId) {
      return { status: "unreachable", code: `http_${r0.httpStatus}` };
    }
    const fleetId = r0.body.fleetId;
    if (r0.body.state && r0.body.state !== "archived") {
      return { status: "ok", state: r0.body.state, alreadyLive: true };
    }
    const r = await req(`/api/fleets/${enc(fleetId)}/restore`, {
      method: "POST",
      owner: ownerEmail,
      body: { state },
      idempotencyKey,
    });
    if (r.httpStatus === 401) return { status: "unreachable", code: "unauthorized" };
    if (r.ok) return { status: "ok", state: r.body?.fleet?.state ?? state, fleetId };
    if (r.httpStatus === 409 && r.body?.code === "workspace_not_archived") {
      return { status: "ok", state: r.body?.fleet?.state ?? null, alreadyLive: true, fleetId };
    }
    return { status: "error", httpStatus: r.httpStatus, error: r.body?.error ?? r.error ?? "restore failed" };
  }

  function streamUrl({ ownerEmail, packId } = {}) {
    if (!configured || !ownerEmail || !packId) return null;
    return `${base}/api/fleet-bridge/stream?owner=${enc(ownerEmail)}&packId=${enc(packId)}`;
  }

  // Parse an AG-UI SSE body, invoking onFrame per `data:` event. Resolves when
  // the stream ends. Caller aborts via the returned controller.
  async function openStream({ ownerEmail, packId, onFrame, onError, signal } = {}) {
    const url = streamUrl({ ownerEmail, packId });
    if (!url) {
      onError?.({ status: "unconfigured" });
      return { abort() {} };
    }
    const ctrl = typeof AbortController === "function" ? new AbortController() : null;
    if (signal && ctrl) signal.addEventListener("abort", () => ctrl.abort(), { once: true });
    try {
      const res = await fetchImpl(url, { headers: headers(null, false), signal: ctrl?.signal });
      if (!res.ok || !res.body) {
        onError?.({ status: "unreachable", httpStatus: res.status });
        return { abort() { ctrl?.abort(); } };
      }
      const reader = res.body.getReader();
      const dec = new TextDecoder();
      let buf = "";
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        for (;;) {
          const idx = buf.indexOf("\n\n");
          if (idx < 0) break;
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
        }
      }
      return { abort() { ctrl?.abort(); } };
    } catch (e) {
      onError?.({ status: e && e.name === "AbortError" ? "aborted" : "unreachable" });
      return { abort() { ctrl?.abort(); } };
    }
  }

  // Owner-only inbox (facet-mobile-dispatch 3.1/3.3): the run domain's
  // owner-routed OPEN decisions, with the count it derives from the very same
  // `countOwnerOpenDecisions` the web badge reads. One service read; the facet
  // never re-derives this from the console overlay, whose decisions block
  // carries every route (owner + deputy) and would inflate the badge.
  async function ownerInbox({ ownerEmail } = {}) {
    if (!configured) return { status: "unconfigured" };
    if (!ownerEmail) return { status: "unconfigured" };
    const r = await req(`/api/fleet-bridge/inbox?owner=${enc(ownerEmail)}`);
    if (r.httpStatus === 401) return { status: "unreachable", code: "unauthorized" };
    if (!r.ok) return { status: "unreachable", code: `http_${r.httpStatus}` };
    if (!r.body || !Number.isFinite(r.body.count) || !Array.isArray(r.body.items)) {
      return { status: "unreachable", code: "bad_payload" };
    }
    return { status: "ok", count: r.body.count, items: r.body.items, sampledAt: r.body.sampledAt ?? null };
  }

  async function deleteFleet({ ownerEmail, packId } = {}) {
    if (!configured) return { status: "unconfigured" };
    if (!ownerEmail || !packId) return { status: "no_run_domain_fleet" };
    // Carry the resolver's OWN status through: no_run_domain_fleet (looked,
    // found nothing), resolution_unavailable (endpoint missing), unreachable.
    // Flattening them to null is how a still-running fleet would get deleted.
    const found = await fetchRun({ ownerEmail, packId });
    if (found.status !== "ok") return { status: found.status, code: found.code };
    const r = await req(`/api/fleets/${enc(found.fleetId)}`, { method: "DELETE", owner: ownerEmail });
    if (r.httpStatus === 401) return { status: "unreachable", code: "unauthorized" };
    if (r.httpStatus === 404) return { status: "no_run_domain_fleet" };
    if (!r.ok) return { status: "error", code: r.httpStatus >= 500 ? "server_error" : `http_${r.httpStatus}` };
    return { status: "ok" };
  }

  // Apply an organization edit to a LINKED fleet's run-domain authority. The
  // draft is the run domain's own shape ({mode, fleet, members:[{op,ref,...}]});
  // the route injects fleetId. Never throws; four states so the caller can tell
  // a genuine conflict (409 = the run draft drifted) from "unreachable".
  async function applyOrchestration({ ownerEmail, packId, draft, idempotencyKey = null } = {}) {
    if (!configured) return { status: "unconfigured" };
    if (!ownerEmail || !packId) return { status: "unconfigured" };
    const found = await fetchRun({ ownerEmail, packId });
    if (found.status !== "ok") return { status: "unreachable", code: found.code ?? found.status };
    const r = await req(`/api/fleets/${enc(found.fleetId)}/orchestration/apply`, {
      method: "POST",
      owner: ownerEmail,
      body: draft,
      idempotencyKey,
    });
    if (r.httpStatus === 401) return { status: "unreachable", code: "unauthorized" };
    if (r.httpStatus === 409) return { status: "conflict", code: r.body?.code ?? "conflict", error: r.body?.error ?? "conflict" };
    if (r.httpStatus === 404) return { status: "unreachable", code: "no_run_domain_fleet" };
    if (!r.ok) return { status: "unreachable", code: `http_${r.httpStatus}`, error: r.body?.error ?? null };
    return { status: "ok", result: r.body ?? null };
  }

  // Cast a run-domain fleet from the SAME pack (idempotent by (owner, pack) on
  // the run domain: /from-template dedupes). 200/201 = linked; a 4xx that says
  // the pack is not installed here means nothing was deployed — honest
  // "not-deployed", never an error pretending it ran.
  async function castFromTemplate({ ownerEmail, packId, params = null, version = null, workspace = null } = {}) {
    if (!configured) return { status: "unconfigured" };
    if (!ownerEmail || !packId) return { status: "not-deployed", code: "pack_missing" };
    const body = { packId };
    if (params && typeof params === "object") body.params = params;
    if (version != null) body.version = version;
    if (workspace) body.workspace = workspace;
    const r = await req("/api/fleets/from-template", { method: "POST", owner: ownerEmail, body });
    if (r.httpStatus === 401) return { status: "unreachable", code: "unauthorized" };
    if (r.ok) return { status: "linked", fleetId: r.body?.fleet?.id ?? null };
    if (r.httpStatus === 400 || r.httpStatus === 404 || r.httpStatus === 422) {
      return { status: "not-deployed", code: r.body?.code ?? `http_${r.httpStatus}`, error: r.body?.error ?? null };
    }
    return { status: "unreachable", code: `http_${r.httpStatus}` };
  }

  // read is the real method above (run-readout view); overlayRunBlocks and
  // forwardCadence call it directly — no alias between two method names.
  return {
    configured,
    fetchRun,
    read,
    resolveFleetId,
    answerDecision,
    setState,
    restore,
    streamUrl,
    openStream,
    ownerInbox,
    deleteFleet,
    applyOrchestration,
    castFromTemplate,
  };
}
