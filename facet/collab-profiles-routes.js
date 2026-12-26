// ── Interaction profile HTTP faces (collab-profile/1) ───────────────────────
//
// GET  /api/collab/profiles?tenantId=&includeVersions=1
// GET  /api/collab/profiles/resolve?profileId=&profileVersion=&tenantId=&role=&generation=
// GET  /api/collab/profiles/audit?tenantId=&profileId=
// GET  /api/collab/profiles/diff?left=<id>[@vN]&right=<id>[@vN]
// GET  /api/collab/profiles/digest?profileId=&profileVersion=&now=&format=md|json
// POST /api/collab/profiles/validate
// POST /api/collab/profiles
// GET  /api/collab/profiles/:id?tenantId=&version=
//
// Auth posture matches /api/work-narratives and /api/collab/attention:
// anonymous 401, missing PG 503, invalid config 400 with fieldErrors, cross
// tenant 403 (never silent coercion), missing profile resolves system-default
// with profileFallback=true (never pretends a custom profile exists).

import { createCollabProfilesStore } from "../lib/collab-profiles-store.js";
import { createWorkNarrativeStore } from "../lib/work-narrative-store.js";
import { createCollabAttentionStore } from "../lib/collab-attention-store.js";
import {
  COLLAB_PROFILE_API_SCHEMA,
  CollabProfileError,
  NOTIFICATION_CADENCES,
  NOTIFICATION_CHANNELS,
  SYSTEM_DEFAULT_PROFILE,
  buildProfileDigest,
  compareProfiles,
  normalizeProfileActor,
  normalizeProfileDraft,
  parseProfileVersion,
  profileDescriptorMeta,
  profileWriteAuthorization,
  systemDefaultResolvedProfile,
} from "../lib/collab-profiles.js";
import { collaborationOwnersFromEnv } from "../lib/collab-attention.js";
import { buildDigestNotificationInput } from "../lib/collab-notifications.js";
import { emitNotificationSafe } from "../lib/collab-notifications-store.js";

export { COLLAB_PROFILE_API_SCHEMA };

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "content-type, authorization, x-facet-token, x-facet-user",
  "Access-Control-Allow-Credentials": "false",
};

function errorStatus(err) {
  const code = err?.code ?? "";
  if (code === "COLLAB_PROFILE_NOT_FOUND") return 404;
  if (code === "COLLAB_PROFILE_PG_REQUIRED") return 503;
  if (code === "COLLAB_PROFILE_CROSS_TENANT" || code === "COLLAB_PROFILE_FORBIDDEN") return 403;
  if (code === "COLLAB_PROFILE_ACTOR_REQUIRED") return 401;
  if (code === "COLLAB_PROFILE_INVALID") return 400;
  if (code === "COLLAB_PROFILE_VERSION_CONFLICT") return 409;
  return 500;
}

function sendError(res, err) {
  res.status(errorStatus(err)).json({
    ok: false,
    schema: COLLAB_PROFILE_API_SCHEMA,
    error: err?.code ?? "COLLAB_PROFILES_FAILED",
    message: err?.message ?? String(err),
    ...(err?.details ? { details: err.details } : {}),
  });
}

function actorFromUser(user, env = process.env) {
  if (!user) return null;
  const groups = Array.isArray(user.groups)
    ? user.groups
    : typeof user.groups === "string"
      ? user.groups.split(",").map((s) => s.trim()).filter(Boolean)
      : [];
  const tenantId = String(user.tenantId ?? user.tenant ?? env?.FACET_COLLAB_TENANT_ID ?? "").trim() || null;
  const email = user.email ?? null;
  const id = email ?? (user.id !== undefined ? String(user.id) : user.name ? String(user.name) : null);
  if (!id) return null;
  return { id, email: email ?? (id.includes("@") ? id : null), name: user.name ?? id, tenantId, groups };
}

function parseProfileRef(raw) {
  const s = String(raw ?? "").trim();
  if (!s) return { profileId: null, version: null };
  const at = s.lastIndexOf("@");
  if (at > 0) {
    const v = parseProfileVersion(s.slice(at + 1));
    if (v !== null) return { profileId: s.slice(0, at), version: v };
  }
  return { profileId: s, version: null };
}

export function registerCollabProfilesRoutes(
  app,
  {
    resolveUser,
    env = process.env,
    now = () => Date.now(),
    createStore = () => createCollabProfilesStore({ env }),
    createNarrativeStore = () => createWorkNarrativeStore({ env }),
    createAttentionStore = () => createCollabAttentionStore({ env }),
    createNotificationsStore = null,
    collaborationOwners = null,
    adminIds = null,
  } = {},
) {
  if (typeof resolveUser !== "function") {
    throw new TypeError("registerCollabProfilesRoutes requires resolveUser(req)");
  }
  const owners = Array.isArray(collaborationOwners) ? collaborationOwners : collaborationOwnersFromEnv(env);
  const admins = Array.isArray(adminIds)
    ? adminIds
    : String(env?.FACET_COLLAB_PROFILE_ADMINS ?? "").split(",").map((s) => s.trim()).filter(Boolean);

  const optionsHandler = (_req, res) => {
    for (const [k, v] of Object.entries(CORS_HEADERS)) res.setHeader(k, v);
    res.sendStatus(204);
  };
  for (const route of [
    "/api/collab/profiles",
    "/api/collab/profiles/resolve",
    "/api/collab/profiles/validate",
    "/api/collab/profiles/audit",
    "/api/collab/profiles/diff",
    "/api/collab/profiles/digest",
    "/api/collab/profiles/:id",
  ]) {
    app.options(route, optionsHandler);
  }

  const setHeaders = (res) => {
    for (const [k, v] of Object.entries(CORS_HEADERS)) res.setHeader(k, v);
    res.setHeader("Cache-Control", "no-store");
  };

  const requireUser = (req, res) => {
    setHeaders(res);
    const user = resolveUser(req);
    if (!user) {
      res.status(401).json({ ok: false, error: "Authentication required", loginUrl: "/auth/login" });
      return null;
    }
    return user;
  };

  function resolveTenant(req, user, body = null) {
    const principal = normalizeProfileActor(actorFromUser(user, env));
    const actorTenant = principal?.tenantId || String(env?.FACET_COLLAB_TENANT_ID ?? "").trim() || "default";
    const requested = String(body?.tenantId ?? req.query?.tenantId ?? req.query?.tenant_id ?? actorTenant).trim() || actorTenant;
    const isPlatformAdmin = Boolean(principal && (principal.groups.includes("platform-admin") || admins.includes(principal.id) || (principal.email && admins.includes(principal.email))));
    if (!isPlatformAdmin && principal?.tenantId && requested !== principal.tenantId) {
      throw new CollabProfileError("COLLAB_PROFILE_CROSS_TENANT", `不可读取其他租户的 profile：actor=${principal.tenantId} requested=${requested}`, {
        fieldErrors: [{ path: "tenantId", code: "CROSS_TENANT", message: `actor=${principal.tenantId} requested=${requested}` }],
      });
    }
    return { tenantId: requested, actorTenant, principal };
  }

  async function withStores(fn, { narrative = false, attention = false } = {}) {
    let store = null;
    let narrativeStore = null;
    let attentionStore = null;
    try {
      store = createStore();
      if (narrative) {
        try { narrativeStore = createNarrativeStore(); } catch { narrativeStore = null; }
      }
      if (attention) {
        try { attentionStore = createAttentionStore(); } catch { attentionStore = null; }
      }
      return await fn({ store, narrativeStore, attentionStore });
    } finally {
      try { await store?.close?.(); } catch { /* best-effort */ }
      try { await narrativeStore?.close?.(); } catch { /* best-effort */ }
      try { await attentionStore?.close?.(); } catch { /* best-effort */ }
    }
  }

  function validateRequestDraft(req, user, input) {
    const actor = actorFromUser(user, env);
    const principal = normalizeProfileActor(actor);
    const actorTenant = principal?.tenantId || String(env?.FACET_COLLAB_TENANT_ID ?? "").trim() || "default";
    const targetTenant = String(input?.tenantId ?? input?.scope?.tenantId ?? actorTenant ?? "default").trim() || "default";
    const authz = profileWriteAuthorization({
      actor: principal ?? { id: null, tenantId: actorTenant, groups: [] },
      targetTenantId: targetTenant,
      collaborationOwners: owners,
      adminIds: admins,
    });
    const normalized = normalizeProfileDraft(input, {
      actorTenantId: authz.actorTenantId,
      isPlatformAdmin: authz.isPlatformAdmin,
    });
    return { actor, principal, authz, normalized };
  }

  app.get("/api/collab/profiles", async (req, res) => {
    const user = requireUser(req, res);
    if (!user) return;
    try {
      const { tenantId } = resolveTenant(req, user);
      const includeVersions = ["1", "true", "yes"].includes(String(req.query?.includeVersions ?? "").toLowerCase());
      const result = await withStores(async ({ store }) => {
        const profiles = await store.listProfiles({ tenantId, includeVersions, limit: req.query?.limit });
        return { profiles };
      });
      res.json({
        ok: true,
        schema: COLLAB_PROFILE_API_SCHEMA,
        now: now(),
        tenantId,
        total: result.profiles.length,
        profiles: result.profiles,
        systemDefault: {
          ...profileDescriptorMeta(systemDefaultResolvedProfile({ tenantId })),
          name: SYSTEM_DEFAULT_PROFILE.name,
          description: SYSTEM_DEFAULT_PROFILE.description,
          config: SYSTEM_DEFAULT_PROFILE.config,
        },
        channels: NOTIFICATION_CHANNELS,
        cadences: NOTIFICATION_CADENCES,
      });
    } catch (err) {
      sendError(res, err);
    }
  });

  app.get("/api/collab/profiles/resolve", async (req, res) => {
    const user = requireUser(req, res);
    if (!user) return;
    try {
      const { tenantId } = resolveTenant(req, user);
      const profileId = String(req.query?.profileId ?? req.query?.profile_id ?? "").trim() || null;
      const profileVersion = req.query?.profileVersion ?? req.query?.profile_version ?? req.query?.version ?? null;
      const role = String(req.query?.role ?? "").trim() || null;
      const generation = String(req.query?.generation ?? "").trim() || null;
      const resolved = await withStores(async ({ store }) =>
        store.resolveProfile({ profileId, profileVersion, tenantId, role, generation }),
      );
      res.json({
        ok: true,
        schema: COLLAB_PROFILE_API_SCHEMA,
        now: now(),
        resolved,
        meta: profileDescriptorMeta(resolved),
      });
    } catch (err) {
      sendError(res, err);
    }
  });

  app.post("/api/collab/profiles/validate", async (req, res) => {
    const user = requireUser(req, res);
    if (!user) return;
    try {
      const body = req.body && typeof req.body === "object" ? req.body : {};
      const { normalized } = validateRequestDraft(req, user, body);
      res.json({
        ok: true,
        schema: COLLAB_PROFILE_API_SCHEMA,
        now: now(),
        valid: normalized.valid,
        fieldErrors: normalized.fieldErrors,
        ...(normalized.valid ? { draft: normalized.draft, contentHash: normalized.contentHash } : {}),
      });
    } catch (err) {
      sendError(res, err);
    }
  });

  app.post("/api/collab/profiles", async (req, res) => {
    const user = requireUser(req, res);
    if (!user) return;
    try {
      const body = req.body && typeof req.body === "object" ? req.body : {};
      const actor = actorFromUser(user, env);
      const ts = now();
      const result = await withStores(
        async ({ store, narrativeStore }) => store.saveProfile({ profile: body, actor, now: ts, narrativeStore }),
        { narrative: true },
      );
      const status = !result.unchanged && !result.previousVersion ? 201 : 200;
      res.status(status).json({
        ok: true,
        schema: COLLAB_PROFILE_API_SCHEMA,
        now: ts,
        ...result,
        meta: profileDescriptorMeta({ ...result.profile, profileFallback: false, profileSource: "store" }),
      });
    } catch (err) {
      sendError(res, err);
    }
  });

  app.get("/api/collab/profiles/audit", async (req, res) => {
    const user = requireUser(req, res);
    if (!user) return;
    try {
      const { tenantId } = resolveTenant(req, user);
      const profileId = String(req.query?.profileId ?? req.query?.profile_id ?? "").trim() || null;
      const events = await withStores(async ({ store }) => store.listEvents({ tenantId, profileId, limit: req.query?.limit }));
      res.json({ ok: true, schema: COLLAB_PROFILE_API_SCHEMA, now: now(), tenantId, profileId, total: events.length, events });
    } catch (err) {
      sendError(res, err);
    }
  });

  app.get("/api/collab/profiles/diff", async (req, res) => {
    const user = requireUser(req, res);
    if (!user) return;
    try {
      const { tenantId } = resolveTenant(req, user);
      const left = parseProfileRef(req.query?.left ?? req.query?.leftProfileId);
      const right = parseProfileRef(req.query?.right ?? req.query?.rightProfileId);
      if (!left.profileId || !right.profileId) {
        throw new CollabProfileError("COLLAB_PROFILE_INVALID", "diff 需要 left 与 right（profileId 或 profileId@vN）");
      }
      const result = await withStores(async ({ store }) =>
        store.compareProfiles({
          leftTenantId: String(req.query?.leftTenantId ?? tenantId),
          leftProfileId: left.profileId,
          leftVersion: left.version ?? req.query?.leftVersion ?? null,
          rightTenantId: String(req.query?.rightTenantId ?? tenantId),
          rightProfileId: right.profileId,
          rightVersion: right.version ?? req.query?.rightVersion ?? null,
        }),
      );
      res.json({ ok: true, schema: COLLAB_PROFILE_API_SCHEMA, now: now(), ...result });
    } catch (err) {
      sendError(res, err);
    }
  });

  async function handleDigest(req, res) {
    const user = requireUser(req, res);
    if (!user) return;
    try {
      const body = req.method === "POST" && req.body && typeof req.body === "object" ? req.body : {};
      const { tenantId } = resolveTenant(req, user, body);
      const profileId = String(body.profileId ?? req.query?.profileId ?? req.query?.profile_id ?? "").trim() || null;
      const profileVersion = body.profileVersion ?? body.version ?? req.query?.profileVersion ?? req.query?.profile_version ?? req.query?.version ?? null;
      const role = String(body.role ?? req.query?.role ?? "").trim() || null;
      const generation = String(body.generation ?? req.query?.generation ?? "").trim() || null;
      const ts = Number.isFinite(Number(body.now ?? req.query?.now)) ? Number(body.now ?? req.query?.now) : now();
      const result = await withStores(async ({ store, narrativeStore, attentionStore }) => {
        const profile = await store.resolveProfile({ profileId, profileVersion, tenantId, role, generation });
        let narratives = [];
        let attentionItems = [];
        let actions = [];
        let escalations = [];
        if (narrativeStore) {
          try { narratives = await narrativeStore.listNarratives({ limit: 500 }); } catch { narratives = []; }
        }
        if (attentionStore) {
          try { attentionItems = await attentionStore.listAllItems(); } catch { attentionItems = []; }
          try { actions = await attentionStore.listActions({ limit: 500 }); } catch { actions = []; }
          try { escalations = await attentionStore.listEscalations({ limit: 500 }); } catch { escalations = []; }
        }
        const digest = buildProfileDigest({ profile, narratives, attentionItems, actions, escalations, now: ts });
        return { profile: profileDescriptorMeta(profile), digest, resolvedProfile: profile };
      }, { narrative: true, attention: true });
      const wantNotifyPost = req.method === "POST" && (body.notify === true || ["1", "true", "yes"].includes(String(body.notify ?? req.query?.notify ?? "").toLowerCase()));
      let notification = null;
      if (wantNotifyPost && typeof createNotificationsStore === "function") {
        let notificationStore = null;
        try {
          notificationStore = createNotificationsStore();
          const recipient = String(body.recipient ?? req.query?.recipient ?? "").trim() || user.email || (user.id !== undefined && user.id !== null ? String(user.id) : "") || "owner@local";
          const emitted = await emitNotificationSafe({
            store: notificationStore,
            profile: result.resolvedProfile,
            immediate: Boolean(body.immediate),
            now: ts,
            input: buildDigestNotificationInput({ digest: result.digest, tenantId, recipient }),
          });
          notification = emitted.ok
            ? { notificationId: emitted.notificationId, created: emitted.created, receiptsCreated: emitted.receiptsCreated, plan: emitted.plan }
            : { error: emitted.error };
        } catch (err) {
          notification = { error: { code: err?.code ?? "COLLAB_NOTIFICATION_FAILED", message: String(err?.message ?? err).slice(0, 300) } };
        } finally {
          try { await notificationStore?.close?.(); } catch { /* best-effort close */ }
        }
      }
      const format = String(body.format ?? req.query?.format ?? "json").toLowerCase();
      if (format === "md" || format === "markdown") {
        res.setHeader("Content-Type", "text/markdown; charset=utf-8");
        res.send(result.digest.text);
        return;
      }
      const { resolvedProfile: _resolvedProfile, ...publicResult } = result;
      res.json({ ok: true, schema: COLLAB_PROFILE_API_SCHEMA, now: ts, ...publicResult, ...(notification ? { notification } : {}) });
    } catch (err) {
      sendError(res, err);
    }
  }

  app.get("/api/collab/profiles/digest", handleDigest);
  app.post("/api/collab/profiles/digest", handleDigest);

  app.get("/api/collab/profiles/:id", async (req, res) => {
    const user = requireUser(req, res);
    if (!user) return;
    try {
      const { tenantId } = resolveTenant(req, user);
      const version = req.query?.version ?? req.query?.profileVersion ?? null;
      const profile = await withStores(async ({ store }) =>
        store.getProfile({ tenantId, profileId: req.params?.id, version, includeVersions: true, includeEvents: true }),
      );
      if (!profile) throw new CollabProfileError("COLLAB_PROFILE_NOT_FOUND", `交互 profile 不存在：${req.params?.id}`);
      res.json({
        ok: true,
        schema: COLLAB_PROFILE_API_SCHEMA,
        now: now(),
        profile,
        meta: profileDescriptorMeta({ ...profile, profileFallback: false, profileSource: "store" }),
      });
    } catch (err) {
      sendError(res, err);
    }
  });
}

export { compareProfiles };