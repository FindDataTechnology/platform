// Route-level tests for /api/collab/profiles (collab-profiles-api/1).
import test from "node:test";
import assert from "node:assert/strict";
import { registerCollabProfilesRoutes } from "./collab-profiles-routes.js";
import {
  COLLAB_PROFILE_SCHEMA,
  COLLAB_PROFILE_EVENT_SCHEMA,
  CollabProfileError,
  SYSTEM_DEFAULT_PROFILE_CONFIG,
  actorIdOf,
  compareProfiles,
  normalizeProfileActor,
  normalizeProfileDraft,
  profileDraftHash,
  profileEventId,
  profileVersionLabel,
  resolveProfileFromCandidates,
} from "../lib/collab-profiles.js";

const NOW = 1_800_000_000_000;
const clone = (v) => JSON.parse(JSON.stringify(v));

function makeApp() {
  const routes = [];
  const app = {
    get: (p, h) => routes.push({ method: "GET", path: p, handler: h }),
    post: (p, h) => routes.push({ method: "POST", path: p, handler: h }),
    options: (p, h) => routes.push({ method: "OPTIONS", path: p, handler: h }),
    routes,
  };
  app.call = async (method, path, { params = {}, query = {}, body = {}, hostname = "127.0.0.1", headers = {} } = {}) => {
    const handler = routes.find((r) => r.method === method && r.path === path)?.handler;
    assert.ok(handler, `route not registered: ${method} ${path}`);
    const res = {
      statusCode: 200,
      headers: {},
      body: null,
      sent: null,
      ended: false,
      setHeader(k, v) { this.headers[k.toLowerCase()] = v; },
      status(code) { this.statusCode = code; return this; },
      json(obj) { this.body = obj; this.ended = true; return this; },
      send(text) { this.sent = text; this.ended = true; return this; },
      sendStatus(code) { this.statusCode = code; this.ended = true; return this; },
    };
    await handler({ method, params, query, body, hostname, headers }, res);
    return res;
  };
  return app;
}

function makeMockStore() {
  const versions = new Map(); // `${tenant}:${id}` -> [profiles]
  const events = [];
  let clock = NOW;
  const keyOf = (t, id) => `${t}:${id}`;
  const activeOf = (t, id) => {
    const list = versions.get(keyOf(t, id)) ?? [];
    return list.find((p) => p.active) ?? null;
  };
  return {
    state: { versions, events },
    async listProfiles({ tenantId = "default" } = {}) {
      const all = [];
      for (const [k, list] of versions.entries()) {
        if (k.startsWith(`${tenantId}:`)) {
          const a = list.find((p) => p.active);
          if (a) all.push(a);
        }
      }
      return all;
    },
    async listVersions({ tenantId = "default", profileId } = {}) {
      return [...(versions.get(keyOf(tenantId, profileId)) ?? [])];
    },
    async listEvents({ tenantId = null, profileId = null } = {}) {
      return events.filter((e) => (!tenantId || e.tenantId === tenantId) && (!profileId || e.profileId === profileId));
    },
    async getProfile({ tenantId = "default", profileId, version = null, includeVersions = false, includeEvents = false } = {}) {
      const list = versions.get(keyOf(tenantId, profileId)) ?? [];
      let found = version ? list.find((p) => p.version === Number(version)) ?? null : list.find((p) => p.active) ?? null;
      if (!found) return null;
      found = { ...found };
      if (includeVersions) found.versions = [...list];
      if (includeEvents) found.events = events.filter((e) => e.tenantId === tenantId && e.profileId === profileId);
      return found;
    },
    async resolveProfile({ profileId = null, profileVersion = null, tenantId = "default", role = null, generation = null } = {}) {
      const candidates = [];
      for (const list of versions.values()) candidates.push(...list);
      return resolveProfileFromCandidates(candidates, { profileId, profileVersion, tenantId, role, generation });
    },
    async compareProfiles({ leftTenantId = "default", leftProfileId, leftVersion = null, rightTenantId = "default", rightProfileId, rightVersion = null } = {}) {
      const left = await this.getProfile({ tenantId: leftTenantId, profileId: leftProfileId, version: leftVersion });
      const right = await this.getProfile({ tenantId: rightTenantId, profileId: rightProfileId, version: rightVersion });
      if (!left) throw new CollabProfileError("COLLAB_PROFILE_NOT_FOUND", `交互 profile 不存在：${leftProfileId}`);
      if (!right) throw new CollabProfileError("COLLAB_PROFILE_NOT_FOUND", `交互 profile 不存在：${rightProfileId}`);
      return compareProfiles(left, right);
    },
    async saveProfile({ profile: input, actor, now = clock, narrativeStore = null } = {}) {
      clock = now;
      const principal = normalizeProfileActor(actor);
      if (!principal) throw new CollabProfileError("COLLAB_PROFILE_ACTOR_REQUIRED", "需要操作者");
      const actorTenant = principal.tenantId || "default";
      const targetTenant = String(input?.tenantId ?? input?.scope?.tenantId ?? actorTenant).trim() || "default";
      if (targetTenant !== actorTenant && !principal.groups.includes("platform-admin")) {
        throw new CollabProfileError("COLLAB_PROFILE_CROSS_TENANT", "cross tenant", {
          fieldErrors: [{ path: "scope.tenantId", code: "CROSS_TENANT", message: "cross" }],
        });
      }
      const normalized = normalizeProfileDraft(input, { actorTenantId: actorTenant, isPlatformAdmin: principal.groups.includes("platform-admin") });
      if (!normalized.valid) {
        throw new CollabProfileError("COLLAB_PROFILE_INVALID", "校验失败", { fieldErrors: normalized.fieldErrors });
      }
      const d = normalized.draft;
      const hash = profileDraftHash(d);
      const key = keyOf(d.tenantId, d.profileId);
      const list = versions.get(key) ?? [];
      const existing = activeOf(d.tenantId, d.profileId);
      if (existing && existing.contentHash === hash) {
        return { unchanged: true, profile: existing, previousVersion: existing.version, eventId: null, narrativeId: null, diff: [] };
      }
      const nextVersion = (list.at(-1)?.version ?? 0) + 1;
      for (const p of list) p.active = false;
      const row = {
        schema: COLLAB_PROFILE_SCHEMA,
        profileId: d.profileId,
        tenantId: d.tenantId,
        version: nextVersion,
        profileVersion: profileVersionLabel(nextVersion),
        activeVersion: nextVersion,
        active: true,
        status: "active",
        name: d.name,
        description: d.description,
        scope: d.scope,
        config: d.config,
        contentHash: hash,
        createdBy: actorIdOf(principal),
        createdAt: existing?.createdAt ?? now,
        updatedAt: now,
      };
      list.push(row);
      versions.set(key, list);
      const previousVersion = existing?.version ?? 0;
      const action = previousVersion > 0 ? "profile_updated" : "profile_created";
      const eventId = profileEventId(d.tenantId, d.profileId, nextVersion, action);
      events.push({
        schema: COLLAB_PROFILE_EVENT_SCHEMA,
        eventId,
        tenantId: d.tenantId,
        profileId: d.profileId,
        version: nextVersion,
        profileVersion: `v${nextVersion}`,
        previousVersion: previousVersion || null,
        action,
        actor: actorIdOf(principal),
        diff: existing ? compareProfiles(existing, row).diffs : [],
        metadata: {},
        createdAt: now,
      });
      let narrativeId = null;
      if (narrativeStore) {
        narrativeId = `profile:${d.tenantId}:${d.profileId}`;
        await narrativeStore.upsertNarrative({ narrativeId, kind: "profile", subjectId: `${d.tenantId}:${d.profileId}`, title: d.profileId, status: "active", phase: `v${nextVersion}`, createdAt: now, updatedAt: now });
        await narrativeStore.appendEvent({ narrativeId, eventId, kind: action, title: `${action} ${d.profileId}`, occurredAt: now });
      }
      return { unchanged: false, profile: row, previousVersion: previousVersion || null, eventId, narrativeId, diff: existing ? compareProfiles(existing, row).diffs : [] };
    },
    async close() {},
  };
}

function sampleProfile(profileId, patch = {}) {
  const config = clone(SYSTEM_DEFAULT_PROFILE_CONFIG);
  config.board.density = "compact";
  config.board.layout = "cards";
  config.notifications.cadence = "hourly";
  config.context.language = "en";
  config.context.tokenBudget = 1800;
  return {
    profileId,
    tenantId: "default",
    scope: { role: "ops", generation: "g1" },
    name: profileId,
    description: "route test",
    config,
    ...patch,
  };
}

test("profiles routes: auth, validate field errors, save/version/audit/diff/fallback/digest", async () => {
  const app = makeApp();
  const store = makeMockStore();
  const narratives = new Map();
  const narrativeStore = {
    async upsertNarrative(n) { narratives.set(n.narrativeId, { ...(narratives.get(n.narrativeId) ?? {}), ...n }); return n; },
    async appendEvent(e) { return e; },
    async listNarratives() { return [...narratives.values()]; },
    async close() {},
  };
  let signedIn = true;
  registerCollabProfilesRoutes(app, {
    resolveUser: (req) => (signedIn && req.headers.authorization === "ok" ? { email: "owner@local", tenantId: "default" } : null),
    now: () => NOW,
    env: {},
    createStore: () => store,
    createNarrativeStore: () => narrativeStore,
    createAttentionStore: () => ({ async listAllItems() { return []; }, async listActions() { return []; }, async listEscalations() { return []; }, async close() {} }),
    collaborationOwners: ["owner@local"],
  });

  const anon = await app.call("GET", "/api/collab/profiles", { query: {} });
  assert.equal(anon.statusCode, 401);

  const headers = { authorization: "ok" };
  const bad = sampleProfile("ops-concise");
  bad.config.notifications.channels = ["in_app", "pigeon"];
  bad.config.notifications.cadence = "sometimes";
  const validate = await app.call("POST", "/api/collab/profiles/validate", { headers, body: bad });
  assert.equal(validate.statusCode, 200);
  assert.equal(validate.body.valid, false);
  assert.ok(validate.body.fieldErrors.some((e) => e.path === "config.notifications.channels[1]" && e.code === "UNKNOWN_CHANNEL"));
  assert.ok(validate.body.fieldErrors.some((e) => e.path === "config.notifications.cadence" && e.code === "INVALID_CADENCE"));

  const saveBad = await app.call("POST", "/api/collab/profiles", { headers, body: bad });
  assert.equal(saveBad.statusCode, 400);
  assert.equal(saveBad.body.error, "COLLAB_PROFILE_INVALID");
  assert.ok(saveBad.body.details.fieldErrors.length >= 2);

  const created = await app.call("POST", "/api/collab/profiles", { headers, body: sampleProfile("ops-concise") });
  assert.equal(created.statusCode, 201);
  assert.equal(created.body.profile.profileVersion, "v1");
  assert.equal(created.body.narrativeId, "profile:default:ops-concise");
  assert.ok(narratives.has("profile:default:ops-concise"));

  const unchanged = await app.call("POST", "/api/collab/profiles", { headers, body: sampleProfile("ops-concise") });
  assert.equal(unchanged.statusCode, 200);
  assert.equal(unchanged.body.unchanged, true);
  assert.equal(unchanged.body.profile.version, 1);

  const updatedBody = sampleProfile("ops-concise");
  updatedBody.config.board.density = "executive";
  updatedBody.config.board.visibleFields = ["title", "status", "summary"];
  updatedBody.config.notifications.cadence = "daily";
  const updated = await app.call("POST", "/api/collab/profiles", { headers, body: updatedBody });
  assert.equal(updated.statusCode, 200);
  assert.equal(updated.body.profile.profileVersion, "v2");
  assert.ok(updated.body.diff.some((d) => d.path === "config.board.density"));

  const detail = await app.call("GET", "/api/collab/profiles/:id", { headers, params: { id: "ops-concise" }, query: {} });
  assert.equal(detail.statusCode, 200);
  assert.equal(detail.body.profile.versions.length, 2);
  assert.equal(detail.body.profile.events.length, 2);
  assert.equal(detail.body.profile.versions[0].config.board.density, "compact");

  const pinned = await app.call("GET", "/api/collab/profiles/resolve", { headers, query: { profileId: "ops-concise", profileVersion: "v1" } });
  assert.equal(pinned.statusCode, 200);
  assert.equal(pinned.body.resolved.profileVersion, "v1");
  assert.equal(pinned.body.resolved.profileFallback, false);
  assert.equal(pinned.body.resolved.config.board.density, "compact");

  const missing = await app.call("GET", "/api/collab/profiles/resolve", { headers, query: { profileId: "ghost" } });
  assert.equal(missing.statusCode, 200);
  assert.equal(missing.body.resolved.profileId, "system-default");
  assert.equal(missing.body.resolved.profileFallback, true);
  assert.equal(missing.body.meta.profileFallback, true);

  const diff = await app.call("GET", "/api/collab/profiles/diff", { headers, query: { left: "ops-concise@v1", right: "ops-concise@v2" } });
  assert.equal(diff.statusCode, 200);
  assert.equal(diff.body.changed, true);
  assert.ok(diff.body.diffs.some((d) => d.path === "config.board.density"));

  const audit = await app.call("GET", "/api/collab/profiles/audit", { headers, query: { profileId: "ops-concise" } });
  assert.equal(audit.statusCode, 200);
  assert.equal(audit.body.total, 2);

  // Digest includes the profile narrative created during save.
  narratives.get("profile:default:ops-concise").updatedAt = NOW;
  narratives.get("profile:default:ops-concise").kind = "profile";
  const digest = await app.call("POST", "/api/collab/profiles/digest", { headers, body: { profileId: "ops-concise", now: NOW } });
  assert.equal(digest.statusCode, 200);
  assert.equal(digest.body.digest.language, "en");
  assert.equal(digest.body.digest.profileVersion, "v2");
  assert.ok(digest.body.digest.citations.includes("profile:default:ops-concise"));
  assert.match(digest.body.digest.text, /Work digest · ops-concise@v2/);
  const md = await app.call("GET", "/api/collab/profiles/digest", { headers, query: { profileId: "ops-concise", now: String(NOW), format: "md" } });
  assert.equal(md.statusCode, 200);
  assert.match(md.headers["content-type"], /text\/markdown/);
  assert.match(md.sent, /## Narrative sources/);

  // Cross-tenant read is rejected; platform admin would be allowed.
  const cross = await app.call("GET", "/api/collab/profiles", { headers, query: { tenantId: "tenant-b" } });
  assert.equal(cross.statusCode, 403);
  assert.equal(cross.body.error, "COLLAB_PROFILE_CROSS_TENANT");

  signedIn = false;
  const loggedOut = await app.call("GET", "/api/collab/profiles", { headers, query: {} });
  assert.equal(loggedOut.statusCode, 401);
});