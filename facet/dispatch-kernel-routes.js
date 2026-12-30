// ── FACET dispatch kernel visible surface ────────────────────────────────────
//
// FACET owns the pack-agnostic dispatch kernel (slots, leases, heartbeat,
// convergence, gate, settle, ledger). Packs register an adapter there; Tide is
// the first (coding) adapter. This read-only route lets the console/CLI answer
// "which packs can be dispatched here and how much shared capacity is left"
// without importing a pack's private modules.
//
//   GET /api/facet/dispatch/packs  — registered pack adapters + their hooks
//   GET /api/facet/dispatch/slots  — global slot pool + landing lock status
//
// Same identity door as every other facet mount: anonymous → 401.

import { Router } from "express";
import {
  getDispatchPack,
  globalSlotStatus,
  landLockStatus,
  listDispatchPacks,
  resolveDispatchDir,
} from "../packages/facet-runtime/src/index.js";

export const DISPATCH_KERNEL_PACKS_ROUTE = "/api/facet/dispatch/packs";
export const DISPATCH_KERNEL_SLOTS_ROUTE = "/api/facet/dispatch/slots";

function packSummaryOf(pack) {
  const fn = (key) => typeof pack?.[key] === "function";
  return {
    id: pack.id,
    aliases: Array.isArray(pack.aliases) ? [...pack.aliases] : [],
    defaultAgent: pack.defaultAgent ?? null,
    defaultConvergenceRounds: pack.defaultConvergenceRounds ?? null,
    maxConvergenceRounds: pack.maxConvergenceRounds ?? null,
    gateChecks: Array.isArray(pack.gateChecks) ? [...pack.gateChecks] : [],
    envGatedPending: pack.envGatedPending ?? null,
    hooks: {
      buildPrompt: fn("buildPrompt"),
      buildContinuePrompt: fn("buildContinuePrompt"),
      declarationOf: fn("declarationOf"),
      classifyConvergence: fn("classifyConvergence"),
      probeDeliverable: fn("probeDeliverable"),
      turnDeadlineFromEnv: fn("turnDeadlineFromEnv"),
      convergenceRoundsFromEnv: fn("convergenceRoundsFromEnv"),
      settleReasonLabel: fn("settleReasonLabel"),
      taskRoleOf: fn("taskRoleOf"),
      gateWireEnabled: fn("gateWireEnabled"),
      collectGateEvidence: fn("collectGateEvidence"),
      gateProbesOf: fn("gateProbesOf"),
      runGate: fn("runGate"),
    },
    gate: fn("runGate"),
  };
}

export function registerDispatchKernelRoutes(app, {
  resolveUser,
  packs = listDispatchPacks,
  slots = ({ env: e } = {}) => globalSlotStatus({ dispatchDir: resolveDispatchDir(e) }),
  landLock = ({ env: e } = {}) => landLockStatus({ dispatchDir: resolveDispatchDir(e) }),
  env = process.env,
  now = () => Date.now(),
} = {}) {
  if (typeof resolveUser !== "function") throw new TypeError("registerDispatchKernelRoutes requires resolveUser(req)");
  const router = Router();

  router.get("/packs", (req, res) => {
    const user = resolveUser(req);
    if (!user) return res.status(401).json({ error: "Authentication required", loginUrl: "/auth/login" });
    try {
      const rows = (packs() ?? []).map(packSummaryOf);
      res.json({ ok: true, v: 1, at: new Date(now()).toISOString(), packs: rows });
    } catch (err) {
      res.status(503).json({ ok: false, code: "DISPATCH_PACKS_UNAVAILABLE", error: String(err?.message ?? err).slice(0, 300) });
    }
  });

  router.get("/slots", (req, res) => {
    const user = resolveUser(req);
    if (!user) return res.status(401).json({ error: "Authentication required", loginUrl: "/auth/login" });
    try {
      res.json({
        ok: true,
        v: 1,
        at: new Date(now()).toISOString(),
        slots: slots({ env }),
        landLock: landLock({ env }),
      });
    } catch (err) {
      res.status(503).json({ ok: false, code: "DISPATCH_SLOTS_UNAVAILABLE", error: String(err?.message ?? err).slice(0, 300) });
    }
  });

  app.use("/api/facet/dispatch", router);
  return { mounted: true, routes: [DISPATCH_KERNEL_PACKS_ROUTE, DISPATCH_KERNEL_SLOTS_ROUTE] };
}

export { getDispatchPack };
