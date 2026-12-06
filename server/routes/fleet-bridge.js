// Fleet bridge — AG-UI run-lifecycle stream for 谦面 (facet-agui-run-and-review).
//
// 谦面 already reads run facts via GET /api/fleets/run-readout (facet-fleet-run-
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
  const fleet = getFleetDatabase().findFleetByTemplate(packId, owner);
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

export function createFleetBridgeRoutes(app, ctx) {
  // Snapshot half of the pair: resolve (owner, packId) → fleet id. No run
  // summary is emitted because no caller reads one; fetchRun forwards `run` as
  // null (honest empty, never a fabricated object).
  app.get("/api/fleet-bridge/run", (req, res) => {
    const fleet = resolveFleetFromQuery(req, res);
    if (!fleet) return;
    res.json({ linked: true, fleetId: fleet.id, run: null });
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
