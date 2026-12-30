// ── Facet capability loop read + revision decision faces ───────────────────
//
// GET /api/capability/loop?days=7 — one read-only JSON face for the
// verification-driven growth loop (attribution + draft proposals merged with
// the revision ledger), served by the same lib/capability-loop.js the CLI/
// collector/patrol use. Four postures:
//   readable        → 200 { ok:true, schema, days, since, until, attribution, proposals, revisions, ... }
//   unreadable book → 503 { ok:false, error:"capability_loop_unreadable", detail } (no zeroed numbers)
//   anonymous       → 401 { error, loginUrl }
//   unknown method  → express handles
// CORS read is open without credentials, exactly like the tide read faces.
//
// Revision decisions (interactive approval from the observability dashboard /
// API clients) live on fixed POST routes — deliberately same-origin, auth via
// resolveUser (anonymous 401) and the global rbacMiddleware write gate:
//   POST /api/capability/revisions/approve   { id, reviewBy?, note? }
//   POST /api/capability/revisions/reject    { id, reason? }
//   POST /api/capability/revisions/apply     { id, patch? }
//   POST /api/capability/revisions/autoapply { allow:[...], dryRun? }
// The actor is always derived from the authenticated user (never trusted from
// the body). New-draft generation stays pure: nothing here approves a draft
// implicitly; verification-system drafts still require a distinct reviewBy.

import { readCapabilityLoop } from "../lib/capability-loop.js";
import {
  applyCapabilityRevision,
  approveCapabilityRevision,
  autoApplyRevisions,
  readRevisionLedger,
  rejectCapabilityRevision,
  resolveRevisionsFile,
  summarizeRevision,
} from "../lib/capability-revisions.js";

export const CAPABILITY_LOOP_API_SCHEMA = "capability-loop-api/1";
export const CAPABILITY_REVISIONS_API_SCHEMA = "capability-revisions-api/1";
export const CAPABILITY_LOOP_DEFAULT_DAYS = 7;
export const CAPABILITY_LOOP_MAX_DAYS = 90;

const ERROR_STATUS = {
  PROPOSAL_NOT_FOUND: 404,
  INVALID_ACTOR: 400,
  INVALID_PROPOSAL: 400,
  PATCH_REQUIRED: 400,
  PATCH_INVALID: 400,
  INVALID_CAPABILITY_ID: 400,
  INVALID_AUTO_APPLY_ALLOWLIST: 400,
  INVALID_REVISION_LEDGER: 400,
  INVALID_REVISION_STATUS: 400,
  INVALID_PROFILE: 400,
  INVALID_PACK_MANIFEST: 400,
  UNSUPPORTED_REVISION_TARGET: 400,
  UNSUPPORTED_REVISION_ACTION: 400,
  REVISION_STATE_INVALID: 409,
  REVISION_NOT_APPROVED: 409,
  INDEPENDENT_REVIEW_REQUIRED: 409,
  REVIEWER_MUST_DIFFER_FROM_APPROVER: 409,
  CAPABILITY_NOT_FOUND: 409,
  PACK_NOT_FOUND: 409,
  PROFILE_TARGET_NOT_FOUND: 409,
  PROFILE_TARGET_AMBIGUOUS: 409,
  PROFILE_NOT_FOUND: 409,
  PROFILE_APPLY_FAILED: 409,
  PROFILES_DIR_NOT_FOUND: 409,
};

export const CAPABILITY_REVISION_ROUTES = Object.freeze([
  { path: "/api/capability/revisions/approve", kind: "approve" },
  { path: "/api/capability/revisions/reject", kind: "reject" },
  { path: "/api/capability/revisions/apply", kind: "apply" },
  { path: "/api/capability/revisions/autoapply", kind: "autoapply" },
]);

export function clampCapabilityLoopDays(raw) {
  const text = String(raw ?? "").trim();
  if (!/^-?\d+$/.test(text)) return CAPABILITY_LOOP_DEFAULT_DAYS;
  const n = Number.parseInt(text, 10);
  return Math.min(CAPABILITY_LOOP_MAX_DAYS, Math.max(1, n));
}

function actorOf(user) {
  const raw = user?.email ?? user?.name ?? user?.id ?? user?.sub ?? "local-user";
  return String(raw).trim() || "local-user";
}

export function registerCapabilityRoutes(
  app,
  { resolveUser, readLoop = readCapabilityLoop, now = () => Date.now(), env = process.env, readRevisions = readRevisionLedger } = {},
) {
  if (typeof resolveUser !== "function") {
    throw new TypeError("registerCapabilityRoutes requires resolveUser(req)");
  }
  const corsRead = (res) => {
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Access-Control-Allow-Methods", "GET, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "content-type, authorization, x-facet-token, x-facet-user");
    res.setHeader("Access-Control-Allow-Credentials", "false");
  };
  app.options("/api/capability/loop", (_req, res) => {
    corsRead(res);
    res.sendStatus(204);
  });
  app.get("/api/capability/loop", (req, res) => {
    corsRead(res);
    res.setHeader("Cache-Control", "no-store");
    const user = resolveUser(req);
    if (!user) {
      res.status(401).json({ error: "Authentication required", loginUrl: "/auth/login" });
      return;
    }
    const days = clampCapabilityLoopDays(req.query?.days);
    const until = now();
    const since = until - days * 24 * 3600 * 1000;
    try {
      const loop = readLoop({ since, until, env });
      res.json({
        ok: true,
        schema: CAPABILITY_LOOP_API_SCHEMA,
        days,
        since,
        until,
        root: loop.root,
        space: loop.space,
        backend: loop.backend,
        packsDir: loop.packsDir,
        packs: loop.packs,
        skipped: loop.skipped,
        attribution: loop.attribution,
        proposals: loop.proposals,
        revisions: loop.revisions ?? null,
      });
    } catch (err) {
      res.status(503).json({
        ok: false,
        schema: CAPABILITY_LOOP_API_SCHEMA,
        error: "capability_loop_unreadable",
        detail: String(err?.message ?? err).slice(0, 300),
        days,
        since,
        until,
      });
    }
  });

  const writeHandler = (kind) => (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    const user = resolveUser(req);
    if (!user) {
      res.status(401).json({ error: "Authentication required", loginUrl: "/auth/login" });
      return;
    }
    const actor = actorOf(user);
    const body = req.body && typeof req.body === "object" && !Array.isArray(req.body) ? req.body : {};
    let loop;
    try {
      loop = readLoop({ env });
    } catch (err) {
      res.status(503).json({
        ok: false,
        schema: CAPABILITY_REVISIONS_API_SCHEMA,
        error: "capability_loop_unreadable",
        detail: String(err?.message ?? err).slice(0, 300),
      });
      return;
    }
    const file = resolveRevisionsFile({ root: loop.root, env });
    try {
      if (kind === "autoapply") {
        const allow = Array.isArray(body.allow) ? body.allow : typeof body.allow === "string" ? body.allow.split(",") : [];
        const result = autoApplyRevisions({
          file,
          loop,
          by: actor,
          allow,
          dryRun: body.dryRun === true,
          packsDir: loop.packsDir,
          env,
          now: now(),
        });
        res.json({ ok: result.ok, schema: CAPABILITY_REVISIONS_API_SCHEMA, ...result });
        return;
      }
      const id = typeof body.id === "string" ? body.id.trim() : "";
      if (!id) {
        res.status(400).json({ ok: false, schema: CAPABILITY_REVISIONS_API_SCHEMA, error: "PROPOSAL_ID_REQUIRED", detail: "body.id is required" });
        return;
      }
      const live = (loop?.proposals?.proposals ?? []).find((p) => p.id === id) ?? null;
      let proposal = live;
      if (!proposal && kind !== "approve") {
        const ledger = readRevisions(file);
        proposal = ledger.revisions?.[id]?.proposal ?? null;
      }
      if (!proposal) {
        res.status(404).json({ ok: false, schema: CAPABILITY_REVISIONS_API_SCHEMA, error: "PROPOSAL_NOT_FOUND", detail: `proposal '${id}' not found` });
        return;
      }
      let rec;
      if (kind === "approve") {
        rec = approveCapabilityRevision({
          file,
          proposal,
          by: actor,
          reviewBy: body.reviewBy ?? null,
          note: body.note ?? null,
          now: now(),
        });
      } else if (kind === "reject") {
        rec = rejectCapabilityRevision({ file, proposal, by: actor, reason: body.reason ?? null, now: now() });
      } else if (kind === "apply") {
        rec = applyCapabilityRevision({
          file,
          proposal,
          by: actor,
          patch: body.patch ?? null,
          now: now(),
          packsDir: loop.packsDir,
          env,
        });
      } else {
        throw Object.assign(new Error(`unknown revision action '${kind}'`), { code: "UNSUPPORTED_REVISION_ACTION" });
      }
      res.json({ ok: true, schema: CAPABILITY_REVISIONS_API_SCHEMA, revision: summarizeRevision(rec) });
    } catch (err) {
      const code = typeof err?.code === "string" && err.code ? err.code : "CAPABILITY_REVISION_ERROR";
      const status = ERROR_STATUS[code] ?? (code === "CAPABILITY_REVISION_ERROR" ? 500 : 400);
      res.status(status).json({
        ok: false,
        schema: CAPABILITY_REVISIONS_API_SCHEMA,
        error: code,
        detail: String(err?.message ?? err).slice(0, 500),
        ...(err?.details && typeof err.details === "object" ? { details: err.details } : {}),
      });
    }
  };

  for (const { path, kind } of CAPABILITY_REVISION_ROUTES) {
    app.post(path, writeHandler(kind));
  }
}