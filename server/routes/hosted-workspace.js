// Hosted workspace volumes + claim forwarding (openspec: hosted-workspace-on-platform).
//
// Two jobs, both server-side and deliberately thin:
//
//   · POST /api/workspaces/hosted — create a per-owner directory under
//     WORKSPACE_ROOT and record a workspace row. Unlike POST /api/projects the
//     caller passes NO name and gets NO absolute path back: the path lives only
//     on the server and in a claim handle. When WORKSPACE_ROOT is unset the
//     route answers 501 and creates nothing, so an unconfigured deployment is
//     byte-identical to before this change (design: 回滚).
//
//   · claim / renew / release / status — forward to the workspace host (the
//     fd-workspace-mcp HTTP service) through the SAME lease semantics the runner
//     already uses (agent-runner/shared-workspace-claim.js). This route does NOT
//     implement a second claim protocol: the atomic .claims/<unit> mkdir happens
//     on the host, never here (spec: "SHALL NOT implement a second claim
//     protocol"). With no WORKSPACE_SERVICE_URL the claim face answers 501 too.
//
// Identity: the owner is the caller's principal. Under forward_auth that is
// req.user.email (the tenant is the email — 自助注册, tenant-isolated); the
// route never trusts a client-supplied owner id when auth is on, so one tenant
// cannot claim another's workspace.

import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { publicError } from "../../lib/error-redaction.js";

// ── metering (spec: claim attributed + metered on existing planes) ──────────
// A successful claim emits ONE `lease.claimed` event through the existing
// Wanxing fleet ingest; `release` emits `lease.expired` so the interval (holder
// seconds) is computable. Both kinds are already registered by the observer
// (fd-wanxing fleet-observer store.js), whose shape is
// { id, source, agent, kind, ts, payload }. No new billing table. Inert without
// FLEET_INGEST_URL/TOKEN — the same ships-dark posture as the runner
// (agent-runner/fleet.js) and the cell reporter (gateway/fleet-cells.js).
async function emitLease(kind, { tenant, unit, holder, principal }, env = process.env) {
  const base = String(env.FLEET_INGEST_URL || "").trim().replace(/\/+$/, "");
  const token = String(env.FLEET_INGEST_TOKEN || "").trim();
  if (!base || !token) return false;
  try {
    const r = await fetch(`${base}/ingest`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({
        events: [{
          id: crypto.randomUUID(),
          source: "platform:hosted-workspace",
          agent: `workspace:${tenant}`,
          kind,
          ts: Date.now(),
          payload: { unit, holder, tenant, ...(principal ? { principal } : {}) },
        }],
      }),
      signal: AbortSignal.timeout(5000),
    });
    if (!r.ok) console.warn(`[hosted-workspace] meter ingest ${r.status}`);
    return r.ok;
  } catch (e) {
    // Metering must never change the claim verdict.
    console.warn(`[hosted-workspace] meter emit failed: ${e?.message || e}`);
    return false;
  }
}

// ── env resolution (read at call time, so tests and live configs can flip it) ─
function workspaceRoot() {
  const v = process.env.WORKSPACE_ROOT;
  return v ? path.resolve(v) : null;
}
function serviceCfg() {
  // Same two env names the runner's claim client accepts; workspace host wins,
  // FD_-prefixed alias is the BYO/local fallback (one upstream, one rule).
  const base = process.env.WORKSPACE_SERVICE_URL || process.env.FD_WORKSPACE_SERVICE;
  if (!base) return null;
  const token = process.env.WORKSPACE_SERVICE_TOKEN || process.env.FD_WORKSPACE_TOKEN || "";
  return { base: base.replace(/\/+$/, ""), token };
}

// Accept only owner-kind/owner-id values we can safely use as a single path
// segment. Owner ids are tenant emails under 自助注册 (alice@test), so `@` and
// `.` are allowed — but path separators, "..", and control chars are refused
// rather than sanitized: a caller that sends traversal must not silently get a
// different workspace. Leading dot is blocked (no hidden dirs).
const SEGMENT = /^[A-Za-z0-9_][A-Za-z0-9._@+-]{0,127}$/;
const isSegment = (s) =>
  typeof s === "string" && SEGMENT.test(s) && !s.includes("..") && !s.includes("/") && !s.includes("\\");

// Workspace id: deterministic from (ownerKind, ownerId) so re-entry is idempotent
// without a lookup — the same owner always maps to the same id and directory.
function workspaceId(ownerKind, ownerId) {
  const h = crypto.createHash("sha256").update(`${ownerKind}\u0000${ownerId}`).digest("hex");
  return `ws_${h.slice(0, 24)}`;
}

// The claim handle is an opaque token the client presents when it later claims a
// unit; it is NOT the path. Derive it from the workspace id + a server secret so
// it cannot be guessed from the public id alone (a leaked id ≠ a claim grant).
function claimHandle(id, secret) {
  return crypto.createHmac("sha256", secret).update(id).digest("hex").slice(0, 32);
}

export function registerHostedWorkspaceRoutes(ctx) {
  const app = ctx.app;
  const handleSecret =
    process.env.WORKSPACE_CLAIM_SECRET || process.env.PLATFORM_CLAIM_SECRET || "hosted-workspace-claim";

  // 自助注册 = the caller's own identity is the tenant. When auth is off (dev)
  // there is no principal, so the workspace is unscoped ("local") — the same
  // graceful-degrade posture every other route takes with auth off.
  const principalOf = (req) => (ctx.authEnabled ? req.user?.email ?? null : null);

  // ── create ────────────────────────────────────────────────────────────────
  app.post("/api/workspaces/hosted", (req, res) => {
    const root = workspaceRoot();
    if (!root) {
      // Unconfigured deployment: create nothing, record nothing (design 回滚).
      return res.status(501).json({ error: "WORKSPACE_ROOT 未配置，托管卷未启用" });
    }
    const ownerKind = req.body?.ownerKind;
    const ownerId = req.body?.ownerId;
    if (!isSegment(ownerKind) || !isSegment(ownerId)) {
      return res.status(400).json({ error: "ownerKind / ownerId 必须是安全路径段（字母数字 _ . -）" });
    }
    // Tenant admission (自助注册): when auth is on, a non-admin caller may only
    // create under their OWN tenant. Admin (or auth off) may name any owner.
    const principal = principalOf(req);
    if (principal && principal !== ownerId && !ctx.isAdminUser?.(req.user)) {
      return res.status(403).json({ error: "只能创建自己租户下的托管卷" });
    }

    const id = workspaceId(ownerKind, ownerId);
    const dir = path.join(root, ownerKind, ownerId);
    try {
      fs.mkdirSync(dir, { recursive: true });
      if (!fs.statSync(dir).isDirectory()) {
        return res.status(409).json({ error: "同名路径已存在且不是目录" });
      }
    } catch (err) {
      return res.status(500).json(publicError(err, { message: "创建托管卷目录失败", code: "workspace_mkdir_failed", label: "hosted-workspace" }));
    }
    // Record the workspace in the same projects store the container uses, with
    // owner = the tenant, so it shows up wherever projects do. Idempotent by path.
    try {
      ctx.db?.upsertProjectByName?.(`${ownerKind}/${ownerId}`, dir, principal ?? ownerId);
    } catch {
      // A missing/readonly DB must not fail the create: the directory is the
      // deliverable; the row is bookkeeping. Report the handle either way.
    }
    // NEVER return dir. Only the opaque id + handle.
    res.json({ id, handle: claimHandle(id, handleSecret), ownerKind, ownerId });
  });

  // ── claim face (forward to the workspace host) ──────────────────────────────
  // The workspace id in the path is informational; the (tenant, unit, holder) in
  // the body is what the host arbitrates. We forward faithfully and pass the
  // host's verdict through — a claim is never "confirmed" by us.
  const forward = async (action, req, res) => {
    const c = serviceCfg();
    if (!c) {
      return res.status(501).json({ error: "WORKSPACE_SERVICE_URL 未配置，认领面未启用" });
    }
    const tenant = req.body?.tenant;
    const unit = req.body?.unit;
    const holder = req.body?.holder;
    if (!isSegment(tenant) || !isSegment(unit) || !holder) {
      return res.status(400).json({ error: "tenant / unit / holder 必填且 tenant/unit 须为安全段" });
    }
    // Tenant admission: a non-admin may only claim within their own tenant.
    const principal = principalOf(req);
    if (principal && principal !== tenant && !ctx.isAdminUser?.(req.user)) {
      return res.status(403).json({ error: "只能在自租户内认领" });
    }
    const auth = c.token ? { Authorization: `Bearer ${c.token}` } : {};
    try {
      const r = await fetch(`${c.base}/v1/tenants/${encodeURIComponent(tenant)}/${action}/${encodeURIComponent(unit)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...auth },
        // `principal` rides along as the caller identity (the host ignores extra
        // fields); the durable record of it is the metering payload below.
        body: JSON.stringify({ holder, ...(principal ? { principal } : {}) }),
      });
      const body = await r.json().catch(() => ({}));
      // Attribution + metering (spec req 3): only a claim the host actually
      // granted is metered; release closes the interval. Failures emit nothing.
      if (r.status === 200 && body.ok === true) {
        if (action === "claim") await emitLease("lease.claimed", { tenant, unit, holder, principal });
        else if (action === "release") await emitLease("lease.expired", { tenant, unit, holder, principal });
      }
      // Pass the host's status through unchanged: 200 ok / 409 claimed are the
      // host's verdicts, not ours to reinterpret.
      return res.status(r.status === 200 ? 200 : r.status).json(body);
    } catch (err) {
      // Transport failure → the claim is UNCONFIRMED. Never report ok.
      return res.status(502).json({ ok: false, reason: "service-unreachable", error: String(err?.message || err) });
    }
  };

  app.post("/api/workspaces/hosted/:id/claim", (req, res) => forward("claim", req, res));
  app.post("/api/workspaces/hosted/:id/renew", (req, res) => forward("renew", req, res));
  app.post("/api/workspaces/hosted/:id/release", (req, res) => forward("release", req, res));

  // Read-only status of a unit (in flight / suspected stall / dead) — proxied so
  // the web never learns the host URL. GET, no body.
  app.get("/api/workspaces/hosted/:id/status", async (req, res) => {
    const c = serviceCfg();
    if (!c) return res.status(501).json({ error: "WORKSPACE_SERVICE_URL 未配置，认领面未启用" });
    const tenant = req.query?.tenant;
    const unit = req.query?.unit;
    if (!isSegment(tenant) || !isSegment(unit)) {
      return res.status(400).json({ error: "tenant / unit 必填且须为安全段" });
    }
    const principal = principalOf(req);
    if (principal && principal !== tenant && !ctx.isAdminUser?.(req.user)) {
      return res.status(403).json({ error: "只能读取自租户的认领状态" });
    }
    const auth = c.token ? { Authorization: `Bearer ${c.token}` } : {};
    try {
      const r = await fetch(`${c.base}/v1/tenants/${encodeURIComponent(tenant)}/status/${encodeURIComponent(unit)}`, {
        headers: auth,
      });
      const body = await r.json().catch(() => ({}));
      return res.status(r.status === 200 ? 200 : r.status).json(body);
    } catch (err) {
      return res.status(502).json({ state: "unreachable", error: String(err?.message || err) });
    }
  });
}
