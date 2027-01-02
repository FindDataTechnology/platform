// Fleet bridge — AG-UI run-lifecycle stream for FACET (facet-agui-run-and-review).
//
// FACET already reads run facts via GET /api/fleets/run-readout (facet-fleet-run-
// readout). This adds the ONE thing a snapshot cannot: a live, AG-UI-typed event
// stream of the fleet's run LIFECYCLE.
//
//   GET /api/fleet-bridge/stream?owner=&packId=   SSE, AG-UI run events
//   GET /api/fleet-bridge/run?owner=&packId=      run snapshot: fleet id
//
// Trust model matches /api/trial-exec and /run-readout: service channel, shared
// FACET_INTERNAL_TOKEN (x-facet-token) timing-safe compared. The token names any
// owner, so the fleet is resolved by (owner, packId) — never "any fleet".
//
// Fidelity: the cell broadcasts fleet_turn_started / fleet_turn_ended (server/
// fleet-runs.js). Token/tool deltas for fleet turns do NOT reach broadcast (they
// go to the trace store), so this stream carries LIFECYCLE only (RUN_STARTED /
// RUN_FINISHED / RUN_ERROR). Content frames need a runtime tap — out of scope,
// and not faked here.

import { timingSafeEqual } from "node:crypto";
import { getFleetDatabase } from "./fleets-db.js";
import { fleetItem } from "../owner-inbox.js";

function authorized(req) {
  const expected = String(process.env.FACET_INTERNAL_TOKEN || "");
  const got = String(req.headers["x-facet-token"] || "");
  if (!expected || !got || got.length !== expected.length) return false;
  return timingSafeEqual(Buffer.from(got), Buffer.from(expected));
}

// One gate + one (owner, packId) lookup for both endpoints — a second copy of
// either is how the two doors' security semantics drift apart.
function resolveFleetFromQuery(req, res) {
  if (!authorized(req)) {
    res.status(401).json({ error: "fleet-bridge is a service channel (x-facet-token required)", code: "fleet_bridge_unauthorized" });
    return null;
  }
  const owner = String(req.query?.owner || "").trim();
  const packId = String(req.query?.packId || "").trim();
  if (!owner || !packId) {
    res.status(400).json({ error: "owner and packId are required", code: "fleet_bridge_params" });
    return null;
  }
  // us-yz-workspace-lifecycle: restore needs to address an archived row (the
  // default lookup stays live-only so an archived team never blocks a fresh
  // instantiation). Opt-in per request.
  const includeArchived = req.query?.includeArchived === "1" || req.query?.includeArchived === "true";
  const fleet = getFleetDatabase().findFleetByTemplate(packId, owner, { includeArchived });
  if (!fleet) {
    res.status(404).json({ error: "no run-domain fleet for this (owner, packId)", code: "no_run_domain_fleet" });
    return null;
  }
  return fleet;
}

// Map a cell broadcast to an AG-UI lifecycle frame, member-tagged, or null.
export function toAgui(event) {
  if (!event || typeof event !== "object") return null;
  switch (event.type) {
    case "fleet_turn_started":
      return {
        type: "RUN_STARTED",
        memberId: event.memberId ?? null,
        turnId: event.turnId ?? null,
        runId: event.runId ?? null,
        at: Date.now(),
      };
    case "fleet_turn_ended": {
      const status = event.status ?? event.outcome?.status ?? null;
      if (status === "failed" || event.outcome?.ok === false) {
        return {
          type: "RUN_ERROR",
          memberId: event.memberId ?? null,
          runId: event.runId ?? null,
          message: event.reason ?? "turn failed",
          at: Date.now(),
        };
      }
      return {
        type: "RUN_FINISHED",
        memberId: event.memberId ?? null,
        runId: event.runId ?? null,
        outcome: { type: "success" },
        at: Date.now(),
      };
    }
    default:
      return null;
  }
}

// Owner-only pending decisions for the mobile inbox (facet-mobile-dispatch
// 3.1/3.3). This is the ONE source of the phone's badge number: it sums the
// run domain's own `countOwnerOpenDecisions` — `state='open' AND route='owner'`,
// exactly the caliber the web badge reads — and lists only those rows. Deputy
// and triage items belong to the deputy's queue and MUST NOT inflate this.
//
// Consequence text and the approve/amend suppression come from owner-inbox.js's
// own `fleetItem`, so the phone and the web face cannot drift into two readings
// of the same item. Only the action endpoints are rewritten: a phone calls the
// facet's mobile lane, never a browser session route on this host.
export function buildOwnerDecisionsInbox({ db, ownerEmail, now = Date.now() } = {}) {
  const items = [];
  let count = 0;
  for (const fleet of db.listFleets({ ownerEmail })) {
    const open = db.listDecisions({ fleetId: fleet.id, state: "open", route: "owner" });
    count += db.countOwnerOpenDecisions(fleet.id);
    if (!open.length) continue;
    const members = new Map(db.listMembers(fleet.id).map((m) => [m.id, m]));
    const expiryHours = fleet.decisionPolicy?.expiryHours ?? 72;
    for (const item of open) {
      const member = members.get(item.memberId) ?? null;
      const memberTitle = member?.title ?? null;
      const packId = fleet.sourceTemplate?.packId ?? null;
      const projected = fleetItem({
        fleet,
        item: { ...item, memberTitle },
        member,
        bucket: "waiting",
        memberDeleted: !member,
      });
      items.push({
        ...projected,
        source: "run",
        state: "open",
        // The badge caliber travels with every row: a client that re-filters
        // locally can only narrow, never widen, the owner's queue.
        route: "owner",
        fleetId: fleet.id,
        fleetName: fleet.name,
        // The phone answers through the facet by (packId, decisionId); without
        // this the mobile lane could not address the run domain's fleet.
        packId,
        // A cell-created fleet has no pack anchor, and the run domain's answer
        // lane is addressed by (owner, packId). Advertising an approve button
        // there would be a dead control, so the item is listed read-only and
        // says why instead.
        answerable: Boolean(packId),
        memberId: item.memberId ?? null,
        memberTitle,
        itemRef: item.id,
        title: item.question ?? projected.title,
        submittedAt: item.submittedAt ?? null,
        expiresAt:
          expiryHours > 0 && Number.isFinite(item.submittedAt) ? item.submittedAt + expiryHours * 3600_000 : null,
        actions: packId
          ? (projected.actions ?? []).map((action) => ({
              op: action.op,
              label: action.label,
              endpoint: `/api/facet/mobile/decisions/${encodeURIComponent(item.id)}/${encodeURIComponent(action.op)}`,
              method: "POST",
              bodyShape: { packId: "string", choice: "string?", note: "string?" },
              safe: action.safe,
            }))
          : [],
      });
    }
  }
  return { v: 1, count, items, sampledAt: now };
}

export function createFleetBridgeRoutes(app, ctx) {
  // Snapshot half of the pair: resolve (owner, packId) → fleet id. No run
  // summary is emitted because no caller reads one; fetchRun forwards `run` as
  // null (honest empty, never a fabricated object).
  app.get("/api/fleet-bridge/run", (req, res) => {
    const fleet = resolveFleetFromQuery(req, res);
    if (!fleet) return;
    res.json({
      linked: true,
      fleetId: fleet.id,
      run: null,
      state: fleet.state,
      ...(fleet.state === "archived"
        ? {
            archived: true,
            code: "workspace_archived",
            notice: `该 workspace 已归档（archived）：${fleet.name ?? fleet.id}`,
            restore: { method: "POST", path: `/api/fleets/${fleet.id}/restore` },
          }
        : {}),
    });
  });

  // Owner-only inbox read (facet-mobile-dispatch 3.1/3.3): READ-ONLY, service
  // channel, resolved by the named owner. Never writes, never expires rows on
  // read (the web badge counts state='open' as-is).
  app.get("/api/fleet-bridge/inbox", (req, res) => {
    if (!authorized(req)) {
      return res.status(401).json({ error: "fleet-bridge is a service channel (x-facet-token required)", code: "fleet_bridge_unauthorized" });
    }
    const owner = String(req.query?.owner || "").trim();
    if (!owner) return res.status(400).json({ error: "owner is required", code: "fleet_bridge_params" });
    try {
      res.json(buildOwnerDecisionsInbox({ db: getFleetDatabase(), ownerEmail: owner }));
    } catch (err) {
      console.error("[fleet-bridge] owner inbox failed:", err?.message ?? err);
      res.status(500).json({ error: "inbox build failed" });
    }
  });

  app.get("/api/fleet-bridge/stream", (req, res) => {
    const fleet = resolveFleetFromQuery(req, res);
    if (!fleet) return;

    res.set({
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    });
    res.flushHeaders?.();

    const write = (frame) => {
      try {
        res.write(`data: ${JSON.stringify(frame)}\n\n`);
      } catch {
        /* client gone; close handler cleans up */
      }
    };
    write({ type: "RUN_READY", fleetId: fleet.id, at: Date.now() });

    const unsubscribe = ctx?.subscribe
      ? ctx.subscribe((event) => {
          if (!event || event.fleetId !== fleet.id) return;
          const frame = toAgui(event);
          if (frame) write(frame);
        })
      : () => {};

    const beat = setInterval(() => {
      try {
        res.write(": ping\n\n");
      } catch {
        /* ignore */
      }
    }, 15_000);
    if (beat.unref) beat.unref();

    const close = () => {
      clearInterval(beat);
      unsubscribe();
      try {
        res.end();
      } catch {
        /* ignore */
      }
    };
    req.on("close", close);
    req.on("aborted", close);
  });
}
