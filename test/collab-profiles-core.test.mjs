// Pure core tests for collab-profile/1 interaction profiles.
import test from "node:test";
import assert from "node:assert/strict";
import {
  COLLAB_PROFILE_DIFF_SCHEMA,
  COLLAB_PROFILE_DIGEST_SCHEMA,
  SYSTEM_DEFAULT_PROFILE_CONFIG,
  SYSTEM_DEFAULT_PROFILE_ID,
  buildProfileDigest,
  compareProfiles,
  evaluateQuietHours,
  normalizeProfileDraft,
  planProfileNotifications,
  profileWriteAuthorization,
  resolveProfileFromCandidates,
  systemDefaultResolvedProfile,
  validateProfileConfig,
} from "../lib/collab-profiles.js";

const clone = (v) => JSON.parse(JSON.stringify(v));
const baseConfig = () => clone(SYSTEM_DEFAULT_PROFILE_CONFIG);

function validDraft(profileId, patch = {}) {
  return normalizeProfileDraft({
    profileId,
    tenantId: "default",
    scope: { role: "ops", generation: "g1" },
    name: profileId,
    description: "test",
    config: baseConfig(),
    ...patch,
  }, { actorTenantId: "default" });
}

function resolvedFromDraft(draft, version) {
  const base = systemDefaultResolvedProfile({ tenantId: draft.tenantId });
  return {
    ...base,
    profileId: draft.profileId,
    profileVersion: `v${version}`,
    version,
    profileFallback: false,
    profileSource: "store",
    active: true,
    scope: draft.scope,
    config: draft.config,
    contentHash: draft.contentHash,
  };
}

test("validateProfileConfig accepts the system default and rejects bad fields by path", () => {
  assert.deepEqual(validateProfileConfig(baseConfig()), []);
  const bad = baseConfig();
  bad.notifications.channels = ["in_app", "carrier_pigeon"];
  bad.notifications.cadence = "every_second";
  delete bad.escalationSlaByKind.manual_request;
  bad.escalationSlaByKind.goal_decision = 0;
  bad.context.tokenBudget = 50;
  bad.context.language = "fr-FR";
  bad.board.density = "ultra";
  bad.board.visibleFields = ["summary"];
  bad.board.unknownFlag = true;
  const errors = validateProfileConfig(bad);
  const codes = new Set(errors.map((e) => e.code));
  for (const code of [
    "UNKNOWN_CHANNEL", "INVALID_CADENCE", "MISSING_SLA", "INVALID_SLA",
    "INVALID_CONTEXT_BUDGET", "UNKNOWN_LANGUAGE", "INVALID_DENSITY",
    "MISSING_TITLE_FIELD", "UNKNOWN_FIELD",
  ]) assert.ok(codes.has(code), `expected ${code} in ${JSON.stringify(errors)}`);
  assert.ok(errors.some((e) => e.path === "config.notifications.channels[1]"));
  assert.ok(errors.some((e) => e.path === "config.escalationSlaByKind.goal_decision"));
});

test("normalizeProfileDraft rejects reserved id, cross-tenant writes and keeps field errors", () => {
  const reserved = normalizeProfileDraft({ profileId: "system-default", config: baseConfig() }, { actorTenantId: "default" });
  assert.equal(reserved.valid, false);
  assert.ok(reserved.fieldErrors.some((e) => e.code === "RESERVED_ID"));

  const cross = normalizeProfileDraft({
    profileId: "t1-ops",
    tenantId: "tenant-a",
    config: baseConfig(),
  }, { actorTenantId: "tenant-b" });
  assert.equal(cross.valid, false);
  assert.ok(cross.fieldErrors.some((e) => e.path === "scope.tenantId" && e.code === "CROSS_TENANT"));

  const platform = normalizeProfileDraft({
    profileId: "t1-ops",
    tenantId: "tenant-a",
    config: baseConfig(),
  }, { actorTenantId: "tenant-b", isPlatformAdmin: true });
  assert.equal(platform.valid, true);
  assert.equal(platform.draft.tenantId, "tenant-a");

  const authTenant = profileWriteAuthorization({ actor: { id: "owner@local", tenantId: "tenant-b" }, targetTenantId: "tenant-a" });
  assert.equal(authTenant.allowed, false);
  assert.equal(authTenant.reason, "cross_tenant");
  const authAdmin = profileWriteAuthorization({ actor: { id: "admin@local", groups: ["platform-admin"] }, targetTenantId: "tenant-a" });
  assert.equal(authAdmin.allowed, true);
});

test("resolution: system default / explicit missing / version missing / best scope matching", () => {
  const def = systemDefaultResolvedProfile({ requestedProfileId: "missing", tenantId: "default" });
  assert.equal(def.profileId, SYSTEM_DEFAULT_PROFILE_ID);
  assert.equal(def.profileVersion, "v1");
  assert.equal(def.profileFallback, true);
  assert.equal(def.profileSource, "system-default");
  assert.equal(def.fallbackReason, "profile_not_found");

  const ops = validDraft("ops-concise", { scope: { role: "ops", generation: "g1" } });
  const exec = validDraft("exec-weekly", { scope: { role: "executive", generation: null } });
  const candidates = [resolvedFromDraft(ops.draft, 1), resolvedFromDraft(exec.draft, 1)];

  const byScope = resolveProfileFromCandidates(candidates, { profileId: null, tenantId: "default", role: "ops", generation: "g1" });
  assert.equal(byScope.profileId, "ops-concise");
  assert.equal(byScope.profileFallback, false);

  const fallbackRole = resolveProfileFromCandidates(candidates, { profileId: null, tenantId: "default", role: "unknown", generation: null });
  assert.equal(fallbackRole.profileFallback, true);
  assert.equal(fallbackRole.profileId, SYSTEM_DEFAULT_PROFILE_ID);

  const explicitVersionMissing = resolveProfileFromCandidates(candidates, { profileId: "ops-concise", profileVersion: "v9", tenantId: "default" });
  assert.equal(explicitVersionMissing.profileFallback, true);
  assert.equal(explicitVersionMissing.fallbackReason, "version_not_found");
  assert.equal(explicitVersionMissing.profileId, SYSTEM_DEFAULT_PROFILE_ID);

  const badVersion = resolveProfileFromCandidates(candidates, { profileId: "ops-concise", profileVersion: "abc", tenantId: "default" });
  assert.equal(badVersion.profileFallback, true);
  assert.equal(badVersion.fallbackReason, "invalid_profile_version");
});

test("compareProfiles emits auditable path diffs", () => {
  const left = validDraft("ops-concise").draft;
  const rightConfig = baseConfig();
  rightConfig.board.density = "executive";
  rightConfig.board.visibleFields = ["title", "status"];
  rightConfig.notifications.cadence = "daily";
  rightConfig.context.language = "en";
  rightConfig.escalationSlaByKind.fleet_escalation = 60_000;
  const right = validDraft("ops-concise", { config: rightConfig }).draft;
  const diff = compareProfiles(
    resolvedFromDraft(left, 1),
    resolvedFromDraft(right, 2),
  );
  assert.equal(diff.schema, COLLAB_PROFILE_DIFF_SCHEMA);
  assert.equal(diff.changed, true);
  const paths = diff.diffs.map((d) => d.path);
  for (const p of ["config.board.density", "config.board.visibleFields", "config.notifications.cadence", "config.context.language", "config.escalationSlaByKind.fleet_escalation"]) {
    assert.ok(paths.includes(p), `expected diff path ${p} in ${paths.join(",")}`);
  }
  assert.equal(diff.diffCount, diff.diffs.length);
  assert.equal(compareProfiles(resolvedFromDraft(left, 1), resolvedFromDraft(left, 1)).changed, false);
});

test("quiet hours are timezone/cross-midnight aware and notification plan follows cadence/digest", () => {
  // 2026-12-26T15:00:00Z == 23:00 Asia/Shanghai
  const inQuiet = evaluateQuietHours({ start: "22:00", end: "07:00", timezone: "Asia/Shanghai" }, Date.UTC(2026, 11, 26, 15, 0, 0));
  assert.equal(inQuiet.inQuietHours, true);
  assert.ok(inQuiet.nextAllowedAt > Date.UTC(2026, 11, 26, 15, 0, 0));
  const outside = evaluateQuietHours({ start: "22:00", end: "07:00", timezone: "Asia/Shanghai" }, Date.UTC(2026, 11, 26, 2, 0, 0));
  assert.equal(outside.inQuietHours, false);
  assert.equal(outside.nextAllowedAt, Date.UTC(2026, 11, 26, 2, 0, 0));
  const disabled = evaluateQuietHours({ start: "00:00", end: "00:00", timezone: "Asia/Shanghai" }, Date.UTC(2026, 11, 26, 18, 0, 0));
  assert.equal(disabled.enabled, false);

  const draft = validDraft("exec-weekly", {
    config: (() => {
      const c = baseConfig();
      c.board.density = "executive";
      c.board.layout = "digest";
      c.notifications.cadence = "daily";
      c.notifications.digestPeriod = "weekly";
      c.notifications.channels = ["in_app", "agent_message"];
      c.context.language = "en";
      c.context.tokenBudget = 1600;
      return c;
    })(),
  }).draft;
  const profile = resolvedFromDraft(draft, 2);
  const quietNow = Date.UTC(2026, 11, 26, 15, 30, 0);
  const plan = planProfileNotifications({ profile, now: quietNow });
  assert.equal(plan.cadence, "daily");
  assert.equal(plan.cadenceIntervalMs, 86_400_000);
  assert.equal(plan.digestPeriod, "weekly");
  assert.equal(plan.digestWindow.windowMs, 7 * 86_400_000);
  assert.equal(plan.deliverNow, true, "default quiet hours disabled");

  const quietConfig = clone(draft.config);
  quietConfig.notifications.quietHours = { start: "22:00", end: "07:00", timezone: "Asia/Shanghai" };
  const quietProfile = { ...profile, config: quietConfig };
  const suppressed = planProfileNotifications({ profile: quietProfile, now: quietNow });
  assert.equal(suppressed.deliverNow, false);
  assert.equal(suppressed.suppressedReason, "quiet_hours");
});

test("profile digest is deterministic, bilingual and cites narratives + attention", () => {
  const draft = validDraft("exec-weekly", {
    config: (() => {
      const c = baseConfig();
      c.context.language = "en";
      c.notifications.digestPeriod = "daily";
      c.notifications.quietHours = { start: "00:00", end: "00:00", timezone: "Asia/Shanghai" };
      return c;
    })(),
  }).draft;
  const profile = resolvedFromDraft(draft, 1);
  const now = Date.UTC(2026, 11, 26, 12, 0, 0);
  const input = {
    profile,
    now,
    narratives: [
      { narrativeId: "goal:g1", kind: "goal", title: "Goal one", status: "active", updatedAt: now - 3_600_000 },
      { narrativeId: "profile:default:ops-concise", kind: "profile", title: "Profile", status: "active", updatedAt: now - 1_000 },
    ],
    attentionItems: [
      { itemId: "manual:m1", kind: "manual_request", title: "Approve", status: "pending", deadlineAt: now - 60_000 },
    ],
    actions: [{ action: "approve", itemId: "manual:m0", createdAt: now - 2_000 }],
    escalations: [{ escalationId: "esc:1" }],
  };
  const a = buildProfileDigest(input);
  const b = buildProfileDigest(input);
  assert.equal(a.schema, COLLAB_PROFILE_DIGEST_SCHEMA);
  assert.equal(JSON.stringify(a), JSON.stringify(b));
  assert.equal(a.language, "en");
  assert.ok(a.text.startsWith("# Work digest · exec-weekly@v1"));
  assert.ok(a.citations.includes("goal:g1"));
  assert.ok(a.citations.includes("manual:m1"));
  assert.equal(a.counts.narrativesInWindow, 2);
  assert.equal(a.counts.pendingAttention, 1);
  assert.equal(a.counts.overdueAttention, 1);
  assert.equal(a.counts.decisionsInWindow, 1);
  assert.equal(a.counts.escalations, 1);
  assert.ok(a.text.includes("[nar:goal:g1]"));
  assert.ok(a.text.includes("[att:manual:m1]"));

  const zhDraft = validDraft("ops-concise").draft;
  const zh = buildProfileDigest({ ...input, profile: resolvedFromDraft(zhDraft, 1) });
  assert.equal(zh.language, "zh-CN");
  assert.ok(zh.text.startsWith("# 持续工作摘要 · ops-concise@v1"));
});