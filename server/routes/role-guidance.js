// Role versions + guidance patches over HTTP (agent-as-employee-model 1.4 / 2.2 / 2.3).
//
// Decision authority = fleet owner (same rule as every other fleet write).
// The author of a human-submitted patch is the request identity, never a body
// field: a body-supplied author would let any caller sign as anyone.

import { Router } from "express";
import { getFleetDatabase } from "./fleets-db.js";

export function createRoleGuidanceRoutes(app, ctx = null, { mount = "/api/fleets" } = {}) {
  const resolveUser = (req) =>
    req.user ?? (ctx?.authEnabled ? null : { email: ctx?.cellUserEmail || "owner@local", groups: [] });
  const router = Router();

  const owned = (req, res) => {
    const user = resolveUser(req);
    if (!user) { res.status(401).json({ error: "Authentication required" }); return null; }
    const fleet = getFleetDatabase().getFleet(req.params.id);
    if (!fleet) { res.status(404).json({ error: "Fleet not found" }); return null; }
    if (fleet.ownerEmail !== user.email) { res.status(403).json({ error: "Not your fleet" }); return null; }
    return { user, fleet };
  };
  const status = (r) => (r.error === "not found" ? 404 : r.code === "stale-base" || r.code === "self-approval" ? 409 : 400);

  router.get("/:id/members/:memberId/role/versions", (req, res) => {
    const o = owned(req, res); if (!o) return;
    const source = typeof req.query.source === "string" ? req.query.source : null;
    const db = getFleetDatabase();
    res.json({
      current: db.currentRoleVersion(o.fleet.id, req.params.memberId),
      versions: db.listRoleVersions(o.fleet.id, req.params.memberId, { source }),
    });
  });

  router.post("/:id/members/:memberId/guidance", (req, res) => {
    const o = owned(req, res); if (!o) return;
    const b = req.body ?? {};
    const r = getFleetDatabase().submitGuidancePatch({
      fleetId: o.fleet.id, memberId: req.params.memberId,
      baseVersion: b.baseVersion, organ: b.organ, content: b.content, reason: b.reason,
      author: { kind: "human", id: o.user.email },
    });
    if (r.error) return res.status(status(r)).json(r);
    res.status(201).json(r);
  });

  router.get("/:id/guidance", (req, res) => {
    const o = owned(req, res); if (!o) return;
    const state = typeof req.query.state === "string" ? req.query.state : null;
    res.json({ patches: getFleetDatabase().listGuidancePatches({ fleetId: o.fleet.id, state }) });
  });

  const patchInFleet = (o, id, res) => {
    const p = getFleetDatabase().getGuidancePatch(id);
    if (!p || p.fleetId !== o.fleet.id) { res.status(404).json({ error: "not found" }); return null; }
    return p;
  };

  router.post("/:id/guidance/:patchId/merge", (req, res) => {
    const o = owned(req, res); if (!o) return;
    if (!patchInFleet(o, req.params.patchId, res)) return;
    const r = getFleetDatabase().mergeGuidancePatch(req.params.patchId, { by: { kind: "human", id: o.user.email } });
    if (r.error) return res.status(status(r)).json(r);
    res.json(r);
  });

  router.post("/:id/guidance/:patchId/reject", (req, res) => {
    const o = owned(req, res); if (!o) return;
    if (!patchInFleet(o, req.params.patchId, res)) return;
    const r = getFleetDatabase().rejectGuidancePatch(req.params.patchId, { by: { kind: "human", id: o.user.email }, reason: req.body?.reason });
    if (r.error) return res.status(status(r)).json(r);
    res.json(r);
  });

  // Bind / unbind a member's tenure to a task (agent-as-employee-model 4.3).
  router.put("/:id/members/:memberId/bound-task", (req, res) => {
    const o = owned(req, res); if (!o) return;
    const db = getFleetDatabase();
    const m = db.getMember(req.params.memberId);
    if (!m || m.fleetId !== o.fleet.id) return res.status(404).json({ error: "member not found" });
    const taskId = req.body?.taskId ?? null;
    if (taskId !== null && (typeof taskId !== "string" || !taskId.trim())) return res.status(400).json({ error: "taskId must be a non-empty string or null" });
    db.updateMember(m.id, { boundTaskId: taskId });
    res.json({ member: db.getMember(m.id) });
  });

  app.use(mount, router);
}
