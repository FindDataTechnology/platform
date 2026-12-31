// PostgreSQL integration tests for collab-profile/1 (shared 5432, logical tenant scope).
import test from "node:test";
import assert from "node:assert/strict";
import { createCollabProfilesStore } from "../lib/collab-profiles-store.js";
import { createWorkNarrativeStore, resolveWorkNarrativePgUrl } from "../lib/work-narrative-store.js";
import { profileNarrativeId, SYSTEM_DEFAULT_PROFILE_CONFIG } from "../lib/collab-profiles.js";

const clone = (v) => JSON.parse(JSON.stringify(v));
const pgUrl = resolveWorkNarrativePgUrl({ env: process.env });
const skip = !process.env.TIDE_ALLOW_PG_IN_TESTS || !pgUrl ? "TIDE_ALLOW_PG_IN_TESTS=1 + shared PG required" : false;

function draft(tenantId, profileId, patch = {}) {
  const config = clone(SYSTEM_DEFAULT_PROFILE_CONFIG);
  config.board.density = "compact";
  config.board.layout = "cards";
  config.board.defaultFilters = { kind: "non_standard", status: "all", onlyMine: false };
  config.notifications.cadence = "15m";
  config.context.language = "zh-CN";
  const { configPatch = {}, ...rest } = patch;
  Object.assign(config.board, configPatch.board ?? {});
  Object.assign(config.notifications, configPatch.notifications ?? {});
  Object.assign(config.context, configPatch.context ?? {});
  return {
    profileId,
    tenantId,
    scope: { role: "ops", generation: "g1" },
    name: profileId,
    description: "pg test",
    config,
    ...rest,
  };
}

test("PG profiles: immutable versions, audit events, narrative kind profile, fallback and field errors", { skip }, async () => {
  const env = process.env;
  const tenantId = `o5t${Date.now().toString(36)}`;
  const store = createCollabProfilesStore({ env, collaborationOwners: ["owner@local"] });
  const narrativeStore = createWorkNarrativeStore({ env });
  const actor = { id: "owner@local", email: "owner@local", tenantId };
  const t0 = Date.UTC(2026, 11, 26, 10, 0, 0);
  const narrativeId = profileNarrativeId(tenantId, "ops-concise");
  let pool = null;
  try {
    const created = await store.saveProfile({ profile: draft(tenantId, "ops-concise"), actor, now: t0, narrativeStore });
    assert.equal(created.unchanged, false);
    assert.equal(created.profile.version, 1);
    assert.equal(created.profile.profileVersion, "v1");
    assert.equal(created.previousVersion, null);
    assert.equal(created.eventId, `profile-event:${tenantId}:ops-concise:v1:profile_created`);
    assert.equal(created.narrativeId, narrativeId);
    assert.equal(created.narrativeError, undefined);

    const same = await store.saveProfile({ profile: draft(tenantId, "ops-concise"), actor, now: t0 + 1000, narrativeStore });
    assert.equal(same.unchanged, true);
    assert.equal(same.profile.version, 1);

    const updated = await store.saveProfile({
      profile: draft(tenantId, "ops-concise", {
        configPatch: {
          board: { density: "executive", layout: "digest" },
          notifications: { cadence: "daily" },
          context: { language: "en" },
        },
      }),
      actor,
      now: t0 + 2000,
      narrativeStore,
    });
    assert.equal(updated.unchanged, false);
    assert.equal(updated.profile.version, 2);
    assert.equal(updated.profile.profileVersion, "v2");
    assert.equal(updated.previousVersion, 1);
    assert.ok(updated.diff.some((d) => d.path === "config.board.density"));
    assert.equal(updated.eventId, `profile-event:${tenantId}:ops-concise:v2:profile_updated`);

    const versions = await store.listVersions({ tenantId, profileId: "ops-concise" });
    assert.equal(versions.length, 2);
    const v1 = versions.find((v) => v.version === 1);
    const v2 = versions.find((v) => v.version === 2);
    assert.equal(v1.status, "superseded");
    assert.equal(v2.status, "active");
    assert.equal(v1.config.board.density, "compact", "historical version config is never overwritten");
    assert.equal(v2.config.board.density, "executive");
    assert.equal(v2.config.context.language, "en");

    const detail = await store.getProfile({ tenantId, profileId: "ops-concise", includeVersions: true, includeEvents: true });
    assert.equal(detail.version, 2);
    assert.equal(detail.versions.length, 2);
    assert.equal(detail.events.length, 2);
    assert.ok(detail.events.some((e) => e.action === "profile_updated" && e.previousVersion === 1 && e.diff.length > 0));

    const pinnedV1 = await store.resolveProfile({ profileId: "ops-concise", profileVersion: "v1", tenantId });
    assert.equal(pinnedV1.profileVersion, "v1");
    assert.equal(pinnedV1.profileFallback, false);
    assert.equal(pinnedV1.config.board.density, "compact");

    const byRole = await store.resolveProfile({ tenantId, role: "ops", generation: "g1" });
    assert.equal(byRole.profileId, "ops-concise");
    assert.equal(byRole.profileVersion, "v2");
    assert.equal(byRole.profileFallback, false);

    const missing = await store.resolveProfile({ profileId: "nope", tenantId });
    assert.equal(missing.profileId, "system-default");
    assert.equal(missing.profileVersion, "v1");
    assert.equal(missing.profileFallback, true);
    assert.equal(missing.fallbackReason, "profile_not_found");

    const bad = draft(tenantId, "ops-concise", {
      configPatch: { notifications: { cadence: "every_second" } },
      name: "should-not-land",
    });
    bad.config.notifications.channels = ["in_app", "carrier_pigeon"];
    await assert.rejects(
      store.saveProfile({ profile: bad, actor, now: t0 + 3000 }),
      (err) => {
        assert.equal(err.code, "COLLAB_PROFILE_INVALID");
        assert.ok(Array.isArray(err.details?.fieldErrors));
        assert.ok(err.details.fieldErrors.some((e) => e.code === "INVALID_CADENCE" && e.path === "config.notifications.cadence"));
        assert.ok(err.details.fieldErrors.some((e) => e.code === "UNKNOWN_CHANNEL" && e.path === "config.notifications.channels[1]"));
        return true;
      },
    );
    const afterBad = await store.getProfile({ tenantId, profileId: "ops-concise", includeVersions: true });
    assert.equal(afterBad.version, 2, "invalid save must not change active version");
    assert.equal(afterBad.name, "ops-concise");
    assert.equal(afterBad.versions.length, 2);

    const crossActor = { id: "owner@local", tenantId: "other-tenant" };
    await assert.rejects(
      store.saveProfile({ profile: draft(tenantId, "cross-attempt"), actor: crossActor, now: t0 + 4000 }),
      (err) => err.code === "COLLAB_PROFILE_CROSS_TENANT",
    );

    const narrative = await narrativeStore.getNarrative(narrativeId);
    assert.ok(narrative, "legal saves create a profile work narrative");
    assert.equal(narrative.kind, "profile");
    assert.equal(narrative.phase, "v2");
    const events = await narrativeStore.listEvents(narrativeId, { limit: 20 });
    assert.ok(events.some((e) => e.kind === "profile_created"));
    assert.ok(events.some((e) => e.kind === "profile_updated" && e.evidence.some((ev) => ev.label === "diff")));

    const eventsCount = await store.listEvents({ tenantId, profileId: "ops-concise" });
    assert.equal(eventsCount.length, 2);
  } finally {
    await store.close();
    await narrativeStore.close();
    try {
      const { default: pg } = await import("pg");
      pool = new pg.Pool({ connectionString: pgUrl, max: 1 });
      await pool.query("DELETE FROM collab_profile_events WHERE tenant_id = $1", [tenantId]);
      await pool.query("DELETE FROM collab_profile_versions WHERE tenant_id = $1", [tenantId]);
      await pool.query("DELETE FROM collab_profiles WHERE tenant_id = $1", [tenantId]);
      await pool.query("DELETE FROM work_narrative_events WHERE narrative_id = $1", [narrativeId]);
      await pool.query("DELETE FROM work_narratives WHERE narrative_id = $1", [narrativeId]);
    } catch { /* best-effort cleanup */ }
    await pool?.end?.().catch(() => {});
  }
});