import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { openFacetDatabase } from "./facet-pg-store.js";
import { createAbilityStore, EMPTY_ABILITY_SET_DIGEST, NO_ABILITY_MOUNT_ID } from "./ability-store.js";
import { validatePackManifest } from "./pack-manifest.js";

function manifest(version, extra = {}) {
  return {
    schema: "ability/1",
    id: "legal-research",
    name: "法律检索",
    description: "检索法律法规与案例并核验效力",
    version,
    skills: [{ name: "research", content: `v${version} 检索指引` }],
    ...extra,
  };
}

function freshStore() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ability-store-"));
  const file = path.join(dir, "packs.db");
  const { db } = openFacetDatabase({ file, label: "packs" });
  let tick = 0;
  const store = createAbilityStore({ db, now: () => `2026-12-29T00:00:${String(++tick).padStart(2, "0")}.000Z` });
  return { db, store, file };
}

test("publish stores immutable versions and pointer metadata", () => {
  const { store } = freshStore();
  const r1 = store.publish({ manifest: manifest("1.0.0"), publishedBy: "owner@example.com" });
  assert.equal(r1.ok, true);
  assert.equal(r1.unchanged, false);
  const same = store.publish({ manifest: manifest("1.0.0") });
  assert.equal(same.unchanged, true);
  assert.throws(() => store.publish({ manifest: manifest("1.0.0", { description: "changed" }) }), (e) => e.code === "ABILITY_VERSION_IMMUTABLE" && e.status === 409);
  store.publish({ manifest: manifest("1.1.0") });
  store.publish({ manifest: manifest("2.0.0-beta.1", { compatibility: { breaking: true, notes: "next major preview" } }), channel: "canary" });
  const got = store.getAbility("legal-research");
  assert.equal(got.version, "1.1.0");
  assert.equal(got.stableVersion, "1.1.0");
  assert.equal(got.latestVersion, "2.0.0-beta.1");
  assert.equal(got.channels.canary, "2.0.0-beta.1");
  assert.equal(got.versions.length, 3);
  assert.equal(store.getAbility("legal-research", { version: "1.0.0" }).manifest.skills[0].content, "v1.0.0 检索指引");
  assert.equal(store.getVersion("legal-research", "1.0.0").digest, r1.digest);
  assert.equal(store.getAbility("missing"), null);
});

test("resolve pins stable channel and refresh follows updates without pack changes", () => {
  const { store } = freshStore();
  store.publish({ manifest: manifest("1.0.0") });
  const resolved = store.resolve({ bindings: [{ id: "legal-research", range: "^1.0.0" }], agentId: "a1", mode: "spawn" });
  assert.equal(resolved.snapshot.abilities[0].version, "1.0.0");
  const mountId = resolved.mountId;
  const noChange = store.refreshMount(mountId);
  assert.equal(noChange.changed, false);

  store.publish({ manifest: manifest("1.1.0", { skills: [{ name: "research", content: "v1.1.0 新增类案检索" }] }) });
  const changed = store.refreshMount(mountId);
  assert.equal(changed.changed, true);
  assert.equal(changed.snapshot.abilities[0].version, "1.1.0");
  assert.match(changed.snapshot.abilities[0].skills[0].content, /1\.1\.0/);
  const mount = store.getMount(mountId);
  assert.equal(mount.digest, changed.digest);
  assert.ok(mount.events.map((e) => e.kind).includes("refreshed"));
});

test("outside range keeps pinned version; channel binding follows channel pointer", () => {
  const { store } = freshStore();
  store.publish({ manifest: manifest("1.0.0") });
  store.publish({ manifest: manifest("2.0.0", { compatibility: { breaking: true, notes: "major bump" } }) });
  const pinned = store.resolve({ bindings: [{ id: "legal-research", range: "^1.0.0" }], record: false });
  assert.equal(pinned.snapshot.abilities[0].version, "1.0.0");
  const floating = store.resolve({ bindings: [{ id: "legal-research", channel: "canary" }], record: false });
  assert.equal(floating.snapshot.abilities[0].version, "2.0.0", "unpublished channel falls back to stable pointer");
  store.publish({ manifest: manifest("1.2.0", { channel: "canary" }) });
  const next = store.resolve({ bindings: [{ id: "legal-research", channel: "canary" }], record: false });
  assert.equal(next.snapshot.abilities[0].version, "1.2.0");
});

test("resolve accepts packId via latest pack manifest abilityRefs", () => {
  const { db, store } = freshStore();
  db.exec("CREATE TABLE IF NOT EXISTS packs (id TEXT PRIMARY KEY, visibility TEXT, unlisted INTEGER DEFAULT 0)");
  db.exec("CREATE TABLE IF NOT EXISTS pack_versions (pack_id TEXT, version INTEGER, name TEXT, manifest TEXT, published_at INTEGER)");
  db.prepare("INSERT INTO packs (id, visibility, unlisted) VALUES (?, ?, ?)").run("pack-legal", "public", 0);
  db.prepare("INSERT INTO pack_versions (pack_id, version, name, manifest, published_at) VALUES (?, ?, ?, ?, ?)").run(
    "pack-legal", 1, "识律工作台", JSON.stringify({ abilityRefs: [{ id: "legal-research", range: "^1.0.0" }] }), 100,
  );
  store.publish({ manifest: manifest("1.0.0") });
  const r = store.resolvePack("pack-legal", { agentId: "workbench", mode: "resident" });
  assert.equal(r.snapshot.mode, "resident");
  assert.equal(r.snapshot.abilities[0].version, "1.0.0");
  assert.throws(() => store.resolvePack("missing"), (e) => e.code === "ABILITY_PACK_NOT_FOUND" && e.status === 404);
});

test("invalid ability publish is rejected with details", () => {
  const { store } = freshStore();
  assert.throws(() => store.publish({ manifest: { schema: "ability/1", id: "x", name: "x", description: "x", version: "1.0.0" } }), (e) => e.code === "ABILITY_INVALID" && e.details.length > 0);
});


test("pack manifest accepts valid abilityRefs and rejects malformed or duplicate refs", () => {
  const base = { name: "Pack", description: "desc", skills: [], agents: [] };
  const valid = validatePackManifest({ ...base, abilityRefs: [{ id: "legal-research", range: "^1.0.0", channel: "stable" }] });
  assert.equal(valid.filter((e) => String(e.code || "").startsWith("ABILITY_REF")).length, 0);
  const bad = validatePackManifest({ ...base, abilityRefs: [{ id: "Bad ID" }] });
  assert.ok(bad.some((e) => e.code === "ABILITY_REF_INVALID"));
  const dup = validatePackManifest({ ...base, abilityRefs: ["legal-research", { id: "legal-research", range: "1.0.0" }] });
  assert.ok(dup.some((e) => e.code === "ABILITY_REF_DUPLICATE"));
});

test("ability lineage relations are append-only and link exact immutable versions", () => {
  const { store } = freshStore();
  store.publish({ manifest: manifest("1.0.0") });
  store.publish({ manifest: manifest("1.1.0") });
  store.publish({ manifest: manifest("1.0.0", { id: "legal-search", name: "法规检索" }) });
  store.publish({ manifest: manifest("1.0.0", { id: "case-search", name: "类案检索" }) });

  const split1 = store.recordRelation({
    from: { abilityId: "legal-research", version: "1.0.0" },
    to: { abilityId: "legal-search", version: "1.0.0" },
    relation: "split",
    reason: "拆分法规检索能力",
    createdBy: "owner@example.com",
  });
  assert.equal(split1.unchanged, false);
  assert.equal(split1.relation.relation, "split");
  assert.match(split1.relation.from.digest, /^[0-9a-f]{64}$/);
  assert.match(split1.relation.to.digest, /^[0-9a-f]{64}$/);

  const duplicate = store.recordRelation({
    from: "legal-research@1.0.0",
    to: "legal-search@1.0.0",
    relation: "split",
  });
  assert.equal(duplicate.unchanged, true);
  assert.equal(duplicate.relation.id, split1.relation.id);

  const split2 = store.recordRelation({
    from: "legal-research@1.0.0",
    to: "case-search@1.0.0",
    relation: "split",
  });
  assert.equal(split2.unchanged, false);

  const dep = store.recordRelation({
    from: "legal-research@1.0.0",
    relation: "deprecate",
    reason: "已拆分为两个新能力",
  });
  assert.equal(dep.relation.to, null);
  assert.equal(dep.relation.relation, "deprecate");

  const fromList = store.listRelations({ abilityId: "legal-research", version: "1.0.0", direction: "from" });
  assert.equal(fromList.length, 3);
  assert.ok(fromList.every((r) => r.from.abilityId === "legal-research" && r.from.version === "1.0.0"));
  const both = store.listRelations({ abilityId: "case-search" });
  assert.equal(both.length, 1);
  assert.equal(both[0].relation, "split");
  const onlyDep = store.listRelations({ abilityId: "legal-research", relation: "deprecate" });
  assert.equal(onlyDep.length, 1);

  assert.throws(() => store.recordRelation({ from: "legal-research@1.0.0", to: "legal-search@1.0.0", relation: "unknown" }), (e) => e.code === "ABILITY_RELATION_INVALID");
  assert.throws(() => store.recordRelation({ from: "legal-research@1.0.0", to: "legal-research@1.0.0", relation: "rename" }), (e) => e.code === "ABILITY_RELATION_INVALID");
  assert.throws(() => store.recordRelation({ from: "legal-research@9.9.9", relation: "deprecate" }), (e) => e.code === "ABILITY_VERSION_NOT_FOUND");
});

test("spawn executions pin mount snapshot, allow multiple abilities and expose task linkage", () => {
  const { store } = freshStore();
  store.publish({ manifest: manifest("1.0.0") });
  store.publish({ manifest: manifest("1.0.0", { id: "case-search", name: "类案检索" }) });
  const resolved = store.resolve({
    bindings: [{ id: "legal-research", range: "^1.0.0" }, { id: "case-search", range: "^1.0.0" }],
    agentId: "task-1",
    mode: "spawn",
  });
  const execution = store.recordSpawnExecution({
    mountId: resolved.mountId,
    agentId: "task-1",
    taskId: "task-1",
    sessionId: "session-1",
    harness: "acp",
    model: "test-model",
    runtime: { schema: "spawn-runtime/1", mcpServers: ["tool-a"], promptDigest: "abc" },
    task: { id: "task-1", title: "双能力任务" },
  });
  assert.equal(execution.schema, "ability-spawn-execution/1");
  assert.equal(execution.executionId.length > 0, true);
  assert.equal(execution.abilityCount, 2);
  assert.equal(execution.abilitySetDigest, resolved.snapshot.digest);
  assert.deepEqual(execution.abilities.map((a) => a.id), ["case-search", "legal-research"]);
  assert.equal(execution.runtime.mcpServers[0], "tool-a");
  assert.equal(execution.task.title, "双能力任务");

  const got = store.getSpawnExecution(execution.executionId);
  assert.deepEqual(got, execution);
  assert.equal(store.listSpawnExecutions({ taskId: "task-1" }).length, 1);
  assert.equal(store.listSpawnExecutions({ mountId: resolved.mountId }).length, 1);
  assert.throws(() => store.recordSpawnExecution({ mountId: "missing" }), (e) => e.code === "ABILITY_MOUNT_NOT_FOUND" && e.status === 404);

  const ordinary = store.recordSpawnExecution({ mountId: NO_ABILITY_MOUNT_ID, taskId: "ordinary-task", harness: "acp" });
  assert.equal(ordinary.mountId, NO_ABILITY_MOUNT_ID);
  assert.equal(ordinary.abilityCount, 0);
  assert.deepEqual(ordinary.abilities, []);
  assert.equal(ordinary.abilitySetDigest, EMPTY_ABILITY_SET_DIGEST);
  assert.equal(store.listSpawnExecutions({ mountId: NO_ABILITY_MOUNT_ID }).length, 1);
});

test("channel promotion and rollback move pointers without republishing and append audit events", () => {
  const { store } = freshStore();
  store.publish({ manifest: manifest("1.0.0") });
  store.publish({ manifest: manifest("1.1.0") });
  store.publish({ manifest: manifest("2.0.0-beta.1", { compatibility: { breaking: true, notes: "next major preview" } }), channel: "canary" });
  const mount = store.resolve({ bindings: [{ id: "legal-research" }], agentId: "chat-1", mode: "resident" });
  assert.equal(mount.snapshot.abilities[0].version, "1.1.0");

  assert.throws(
    () => store.setChannel({ abilityId: "legal-research", channel: "stable", version: "2.0.0-beta.1" }),
    (e) => e.code === "ABILITY_CHANNEL_PRERELEASE" && e.status === 400,
  );
  assert.throws(
    () => store.setChannel({ abilityId: "legal-research", channel: "latest", version: "1.1.0" }),
    (e) => e.code === "ABILITY_CHANNEL_INVALID" && e.status === 400,
  );
  assert.throws(
    () => store.setChannel({ abilityId: "legal-research", channel: "stable", version: "9.9.9" }),
    (e) => e.code === "ABILITY_VERSION_NOT_FOUND" && e.status === 404,
  );

  const rollback = store.setChannel({ abilityId: "legal-research", channel: "stable", version: "1.0.0", reason: "回滚到已验证版本", actor: "owner@example.com" });
  assert.equal(rollback.unchanged, false);
  assert.equal(rollback.fromVersion, "1.1.0");
  assert.equal(rollback.version, "1.0.0");
  assert.equal(rollback.ability.stableVersion, "1.0.0");
  assert.equal(rollback.ability.channels.stable, "1.0.0");
  assert.equal(rollback.event.channel, "stable");
  assert.equal(rollback.event.fromVersion, "1.1.0");
  assert.equal(rollback.event.toVersion, "1.0.0");
  assert.equal(rollback.event.actor, "owner@example.com");

  const refreshed = store.refreshMount(mount.mountId);
  assert.equal(refreshed.changed, true);
  assert.equal(refreshed.snapshot.abilities[0].version, "1.0.0");

  const same = store.setChannel({ abilityId: "legal-research", channel: "stable", version: "1.0.0" });
  assert.equal(same.unchanged, true);
  const events = store.listChannelEvents({ abilityId: "legal-research", channel: "stable" });
  assert.equal(events.length, 1);
  assert.equal(events[0].toVersion, "1.0.0");

  const promote = store.setChannel({ abilityId: "legal-research", channel: "stable", version: "1.1.0", reason: "重新晋级" });
  assert.equal(promote.fromVersion, "1.0.0");
  assert.equal(store.listChannelEvents({ abilityId: "legal-research" }).length, 2);
});

test("listMounts reports recorded consumers filtered by ability", () => {
  const { store } = freshStore();
  store.publish({ manifest: manifest("1.0.0") });
  store.publish({ manifest: manifest("1.0.0", { id: "case-search", name: "类案检索" }) });
  const legal = store.resolve({ bindings: [{ id: "legal-research" }], agentId: "chat-legal", mode: "resident" });
  store.resolve({ bindings: [{ id: "case-search" }], agentId: "spawn-case", mode: "spawn" });
  const mounts = store.listMounts({ abilityId: "legal-research" });
  assert.equal(mounts.length, 1);
  assert.equal(mounts[0].mountId, legal.mountId);
  assert.equal(mounts[0].agentId, "chat-legal");
  assert.equal(mounts[0].mode, "resident");
  assert.deepEqual(mounts[0].abilities.map((a) => `${a.id}@${a.version}`), ["legal-research@1.0.0"]);
  assert.equal(store.listMounts().length, 2);
});

test("mounts pagination filters stale markers and batch refresh dry-run", () => {
  const { store } = freshStore();
  store.publish({ manifest: manifest("1.0.0") });
  store.publish({ manifest: manifest("1.0.0", { id: "case-search", name: "类案检索" }) });
  const m1 = store.resolve({ bindings: [{ id: "legal-research", range: "1.0.0" }], agentId: "chat-1", mode: "resident" });
  const m2 = store.resolve({ bindings: [{ id: "legal-research" }], agentId: "spawn-1", mode: "spawn" });
  store.publish({ manifest: manifest("1.1.0") });

  const all = store.listMounts();
  assert.equal(all.length, 2);
  assert.equal(store.countMounts(), 2);
  const stale = store.listMounts({ abilityId: "legal-research" });
  const staleOne = stale.find((m) => m.mountId === m1.mountId);
  assert.equal(staleOne.stale, true);
  assert.deepEqual(staleOne.staleAbilities, [{ id: "legal-research", mountedVersion: "1.0.0", currentStableVersion: "1.1.0" }]);

  const page = store.listMounts({ agentId: "spawn-1", mode: "spawn", limit: 1, offset: 0 });
  assert.equal(page.length, 1);
  assert.equal(page[0].mountId, m2.mountId);
  assert.equal(store.countMounts({ version: "1.0.0" }), 2);
  assert.equal(store.countMounts({ version: "1.1.0" }), 0);

  const before = store.getMount(m1.mountId).digest;
  const dry = store.refreshMounts({ abilityId: "legal-research", dryRun: true });
  assert.equal(dry.total, 2);
  assert.equal(dry.changed, 1, "pinned 1.0.0 mount is unchanged, wildcard mount advances to 1.1.0");
  assert.equal(dry.unchanged, 1);
  assert.equal(store.getMount(m1.mountId).digest, before, "dryRun must not write");
  assert.equal(store.getMount(m1.mountId).events.length, 1, "dryRun must not append events");

  const applied = store.refreshMounts({ abilityId: "legal-research" });
  assert.equal(applied.changed, 1);
  const after = store.getMount(m2.mountId);
  assert.equal(after.snapshot.abilities[0].version, "1.1.0");
  const listAfter = store.listMounts({ agentId: "spawn-1" });
  assert.equal(listAfter[0].stale, false);
  assert.deepEqual(listAfter[0].staleAbilities, []);
});

test("publish requires compatibility.breaking for cross-major versions only", () => {
  const { store } = freshStore();
  store.publish({ manifest: manifest("1.0.0") });
  store.publish({ manifest: manifest("1.1.0") });

  for (const extra of [{}, { compatibility: { breaking: false } }]) {
    assert.throws(
      () => store.publish({ manifest: manifest("2.0.0", extra) }),
      (e) => e.code === "ABILITY_BREAKING_CHANGE_UNDECLARED"
        && e.status === 400
        && Array.isArray(e.details?.prevMajors)
        && e.details.prevMajors.join(",") === "1"
        && e.details?.nextVersion === "2.0.0",
    );
  }
  assert.equal(store.getVersion("legal-research", "2.0.0"), null, "rejected major version must not be persisted");

  const declared = store.publish({
    manifest: manifest("2.0.0", { compatibility: { breaking: true, notes: "技能契约升级" } }),
  });
  assert.equal(declared.ok, true);
  assert.deepEqual(declared.compatibility, { breaking: true, notes: "技能契约升级" });

  // Same major after the bump stays ungated.
  const minor = store.publish({ manifest: manifest("2.1.0") });
  assert.equal(minor.compatibility, null);

  // First publish of a brand-new ability never needs a declaration.
  const fresh = store.publish({ manifest: manifest("3.0.0", { id: "fresh-ability", name: "新能力" }) });
  assert.equal(fresh.ok, true);
  assert.equal(fresh.version, "3.0.0");
});

test("getStats aggregates abilities, versions, channels, mounts, executions and lineage read-only", () => {
  const { db, store } = freshStore();
  store.publish({ manifest: manifest("1.0.0", { domain: "legal" }) });
  store.publish({ manifest: manifest("1.1.0", { domain: "legal" }) });
  store.publish({ manifest: manifest("1.0.0", { id: "case-search", name: "类案检索", domain: "research" }) });
  store.publish({ manifest: manifest("2.0.0", { domain: "legal", deprecated: true, compatibility: { breaking: true } }) });

  const legalMount = store.resolve({ bindings: [{ id: "legal-research", range: "^1.0.0" }], agentId: "agent-1", mode: "resident" });
  const caseMount = store.resolve({ bindings: [{ id: "case-search" }], agentId: "agent-2", mode: "spawn" });
  store.resolve({ bindings: [{ id: "legal-research", range: "^1.0.0" }, { id: "case-search" }], agentId: "agent-3", mode: "spawn" });

  store.recordSpawnExecution({
    mountId: legalMount.mountId,
    agentId: "agent-1",
    harness: "acp",
    createdAt: "2026-12-20T00:00:00.000Z",
  });
  store.recordSpawnExecution({
    mountId: caseMount.mountId,
    agentId: "agent-2",
    harness: "cli",
    createdAt: "2026-11-01T00:00:00.000Z",
  });
  store.setChannel({ abilityId: "legal-research", channel: "canary", version: "1.1.0", reason: "预览" });
  store.recordRelation({ from: "legal-research@1.0.0", to: "case-search@1.0.0", relation: "split" });

  const before = {
    abilities: db.prepare("SELECT COUNT(*) AS n FROM abilities").get().n,
    versions: db.prepare("SELECT COUNT(*) AS n FROM ability_versions").get().n,
    channels: db.prepare("SELECT COUNT(*) AS n FROM ability_channels").get().n,
    mounts: db.prepare("SELECT COUNT(*) AS n FROM ability_mounts").get().n,
    executions: db.prepare("SELECT COUNT(*) AS n FROM ability_spawn_executions").get().n,
    events: db.prepare("SELECT COUNT(*) AS n FROM ability_channel_events").get().n,
    relations: db.prepare("SELECT COUNT(*) AS n FROM ability_relations").get().n,
  };

  const stats = store.getStats({ now: "2026-12-29T00:00:00.000Z" });
  assert.equal(stats.abilities.total, 2);
  assert.equal(stats.abilities.deprecated, 1);
  assert.deepEqual(stats.abilities.byDomain, { legal: 1, research: 1 });
  assert.equal(stats.versions.total, 4);
  assert.equal(stats.channels.total, 3);
  assert.deepEqual(stats.channels.byChannel, { stable: 2, canary: 1 });
  assert.equal(stats.mounts.total, 3);
  assert.equal(stats.mounts.resident, 1);
  assert.equal(stats.mounts.spawn, 2);
  assert.deepEqual(stats.mounts.byAbility, [
    { id: "case-search", mounts: 2 },
    { id: "legal-research", mounts: 2 },
  ]);
  assert.equal(stats.executions.total, 2);
  assert.equal(stats.executions.last30d, 1);
  assert.deepEqual(stats.executions.byHarness, { acp: 1, cli: 1 });
  assert.equal(stats.channelEvents, 1);
  assert.equal(stats.relations, 1);

  const after = {
    abilities: db.prepare("SELECT COUNT(*) AS n FROM abilities").get().n,
    versions: db.prepare("SELECT COUNT(*) AS n FROM ability_versions").get().n,
    channels: db.prepare("SELECT COUNT(*) AS n FROM ability_channels").get().n,
    mounts: db.prepare("SELECT COUNT(*) AS n FROM ability_mounts").get().n,
    executions: db.prepare("SELECT COUNT(*) AS n FROM ability_spawn_executions").get().n,
    events: db.prepare("SELECT COUNT(*) AS n FROM ability_channel_events").get().n,
    relations: db.prepare("SELECT COUNT(*) AS n FROM ability_relations").get().n,
  };
  assert.deepEqual(after, before, "getStats must be read-only");
});

test("getStats returns empty aggregates on an empty registry", () => {
  const { store } = freshStore();
  const stats = store.getStats({ now: "2026-12-29T00:00:00.000Z" });
  assert.deepEqual(stats, {
    abilities: { total: 0, deprecated: 0, byDomain: {} },
    versions: { total: 0 },
    channels: { total: 0, byChannel: {} },
    mounts: { total: 0, resident: 0, spawn: 0, stale: 0, byAbility: [] },
    mountEvents: { total: 0, byKind: {} },
    executions: { total: 0, last30d: 0, byHarness: {} },
    contract: { events: 0, ok: 0, blocked: 0, violations: 0, byCode: {} },
    grants: { total: 0, byScope: {} },
    channelEvents: 0,
    relations: 0,
  });
});

test("version lifecycle derives from append-only relations with retired > archived > deprecated > active priority", () => {
  const { store } = freshStore();
  store.publish({ manifest: manifest("1.0.0") });
  store.publish({ manifest: manifest("1.1.0") });
  store.publish({ manifest: manifest("1.0.0", { id: "legacy-ability", name: "旧能力", deprecated: true }) });

  assert.equal(store.getVersionLifecycle("legal-research", "1.0.0").status, "active");
  assert.equal(store.getVersionLifecycle("legal-research", "9.9.9"), null);
  const manifestDeprecated = store.getVersionLifecycle("legacy-ability", "1.0.0");
  assert.equal(manifestDeprecated.status, "deprecated");
  assert.equal(manifestDeprecated.replacedBy, null);
  assert.equal(manifestDeprecated.relationId, null);

  const dep = store.setVersionLifecycle({
    abilityId: "legal-research",
    version: "1.0.0",
    status: "deprecated",
    replacedBy: { abilityId: "legal-research", version: "1.1.0" },
    reason: "1.1.0 已替代",
    actor: "owner@example.com",
  });
  assert.equal(dep.ok, true);
  assert.equal(dep.unchanged, false);
  assert.equal(dep.lifecycle.status, "deprecated");
  assert.deepEqual(dep.lifecycle.replacedBy, { abilityId: "legal-research", version: "1.1.0" });
  assert.equal(dep.lifecycle.reason, "1.1.0 已替代");
  assert.ok(dep.lifecycle.at);
  assert.ok(dep.lifecycle.relationId);
  assert.equal(dep.relation.createdBy, "owner@example.com");
  assert.equal(dep.ability.version, "1.0.0");
  assert.equal(dep.ability.lifecycle, "deprecated");
  assert.deepEqual(dep.ability.replacedBy, { abilityId: "legal-research", version: "1.1.0" });
  assert.equal(dep.ability.versions.find((v) => v.version === "1.0.0").lifecycle, "deprecated");
  assert.equal(dep.ability.versions.find((v) => v.version === "1.1.0").lifecycle, "active");
  const versionRecord = store.getVersion("legal-research", "1.0.0");
  assert.equal(versionRecord.lifecycle, "deprecated");
  assert.deepEqual(versionRecord.replacedBy, { abilityId: "legal-research", version: "1.1.0" });

  const again = store.setVersionLifecycle({ abilityId: "legal-research", version: "1.0.0", status: "deprecated", replacedBy: "legal-research@1.1.0" });
  assert.equal(again.unchanged, true);

  store.setVersionLifecycle({ abilityId: "legal-research", version: "1.0.0", status: "archived" });
  assert.equal(store.getVersionLifecycle("legal-research", "1.0.0").status, "archived");
  store.setVersionLifecycle({ abilityId: "legal-research", version: "1.0.0", status: "deprecated", reason: "更晚但更低优先级" });
  assert.equal(store.getVersionLifecycle("legal-research", "1.0.0").status, "archived");
  store.setVersionLifecycle({ abilityId: "legal-research", version: "1.0.0", status: "retired" });
  assert.equal(store.getVersionLifecycle("legal-research", "1.0.0").status, "retired");

  assert.throws(() => store.setVersionLifecycle({ abilityId: "legal-research", version: "1.0.0", status: "active" }), (e) => e.code === "ABILITY_LIFECYCLE_INVALID" && e.status === 400);
  assert.throws(() => store.setVersionLifecycle({ abilityId: "legal-research", version: "9.9.9", status: "deprecated" }), (e) => e.code === "ABILITY_VERSION_NOT_FOUND" && e.status === 404);
  assert.throws(() => store.setVersionLifecycle({ abilityId: "legal-research", version: "1.0.0", status: "deprecated", replacedBy: "legal-research@9.9.9" }), (e) => e.code === "ABILITY_VERSION_NOT_FOUND" && e.status === 404);
  assert.throws(() => store.setVersionLifecycle({ abilityId: "legal-research", version: "1.0.0", status: "deprecated", replacedBy: "bad" }), (e) => e.code === "ABILITY_RELATION_INVALID");
});

test("lifecycle relations accept archive/retire and deprecate with optional replacement target", () => {
  const { store } = freshStore();
  store.publish({ manifest: manifest("1.0.0") });
  store.publish({ manifest: manifest("1.1.0") });
  const dep = store.recordRelation({ from: "legal-research@1.0.0", to: "legal-research@1.1.0", relation: "deprecate", reason: "替代" });
  assert.equal(dep.relation.to.abilityId, "legal-research");
  assert.equal(dep.relation.to.version, "1.1.0");
  assert.equal(store.getVersionLifecycle("legal-research", "1.0.0").status, "deprecated");
  const noTarget = store.recordRelation({ from: "legal-research@1.1.0", relation: "deprecate" });
  assert.equal(noTarget.relation.to, null);
  const archived = store.recordRelation({ from: "legal-research@1.0.0", to: "legal-research@1.1.0", relation: "archive" });
  assert.equal(archived.relation.relation, "archive");
  const retired = store.recordRelation({ from: "legal-research@1.0.0", relation: "retire" });
  assert.equal(retired.relation.to, null);
  assert.equal(store.getVersionLifecycle("legal-research", "1.0.0").status, "retired");
  assert.equal(store.listRelations({ abilityId: "legal-research", relation: "archive" }).length, 1);
  assert.throws(() => store.recordRelation({ from: "legal-research@1.0.0", relation: "split" }), (e) => e.code === "ABILITY_RELATION_INVALID");
});

test("lifecycle gates block non-active resolution, retain deprecated mounts and reject non-active channels", () => {
  const { store } = freshStore();
  store.publish({ manifest: manifest("1.0.0") });
  const resolved = store.resolve({ bindings: [{ id: "legal-research", range: "^1.0.0" }], agentId: "chat-1", mode: "resident" });
  const mountId = resolved.mountId;
  assert.equal(resolved.snapshot.abilities[0].version, "1.0.0");

  store.setVersionLifecycle({ abilityId: "legal-research", version: "1.0.0", status: "deprecated", reason: "准备升级" });
  assert.throws(
    () => store.resolve({ bindings: [{ id: "legal-research", range: "^1.0.0" }], record: false }),
    (e) => e.code === "ABILITY_RESOLVE_FAILED" && e.details[0].lifecycle.status === "deprecated",
  );
  assert.throws(
    () => store.resolve({ bindings: [{ id: "legal-research", range: "^1.0.0" }], record: false }),
    (e) => e.details[0].replacedBy === null,
  );

  const retained = store.refreshMount(mountId);
  assert.equal(retained.retained, true);
  assert.equal(retained.changed, false);
  assert.equal(retained.digest, resolved.snapshot.digest);
  assert.equal(retained.snapshot.abilities[0].version, "1.0.0");
  assert.match(retained.warning, /deprecated/);
  assert.ok(store.getMount(mountId).events.some((e) => e.kind === "retained"));

  assert.throws(
    () => store.setChannel({ abilityId: "legal-research", channel: "canary", version: "1.0.0" }),
    (e) => e.code === "ABILITY_VERSION_UNAVAILABLE" && e.status === 409,
  );
  assert.throws(
    () => store.setChannel({ abilityId: "legal-research", channel: "stable", version: "1.0.0" }),
    (e) => e.code === "ABILITY_VERSION_UNAVAILABLE" && e.status === 409,
  );

  store.publish({ manifest: manifest("1.1.0", { skills: [{ name: "research", content: "v1.1.0 新检索" }] }) });
  const upgraded = store.refreshMount(mountId);
  assert.equal(upgraded.changed, true);
  assert.equal(upgraded.retained, undefined);
  assert.equal(upgraded.snapshot.abilities[0].version, "1.1.0");

  store.setVersionLifecycle({ abilityId: "legal-research", version: "1.1.0", status: "archived", reason: "归档" });
  assert.throws(
    () => store.refreshMount(mountId),
    (e) => e.code === "ABILITY_RESOLVE_FAILED" && e.details[0].lifecycle.status === "archived",
  );

  // retired also hard-fails refresh on a snapshot still pinned to the retired version
  store.publish({ manifest: manifest("2.0.0", { compatibility: { breaking: true } }) });
  const mount2 = store.resolve({ bindings: [{ id: "legal-research", range: "2.0.0" }], agentId: "chat-2", mode: "resident" });
  store.setVersionLifecycle({ abilityId: "legal-research", version: "2.0.0", status: "retired" });
  assert.throws(
    () => store.refreshMount(mount2.mountId),
    (e) => e.code === "ABILITY_RESOLVE_FAILED" && e.details[0].lifecycle.status === "retired",
  );
  assert.throws(() => store.setChannel({ abilityId: "legal-research", channel: "stable", version: "2.0.0" }), (e) => e.code === "ABILITY_VERSION_UNAVAILABLE" && e.status === 409);
});

test("v2 store: grants lifecycle, contract events aggregation, stale mount stats, patrol events", () => {
  const { store } = freshStore();
  store.publish({ manifest: manifest("1.0.0") });
  const mount = store.resolve({ bindings: [{ id: "legal-research", range: "*" }], agentId: "agent-v2", mode: "resident" });
  store.publish({ manifest: manifest("1.1.0") });

  let stats = store.getStats();
  assert.equal(stats.mounts.stale, 1);
  assert.equal(stats.mounts.total, 1);

  assert.equal(store.getGrant({ agentId: "agent-v2" }), null);
  assert.equal(store.getGrantedPermissions({ agentId: "agent-v2" }), null);
  const saved = store.setGrant({ agentId: "agent-v2", permissions: [" network:read ", "network:read", "file:write"], updatedBy: "ops@example.com" });
  assert.deepEqual(saved.permissions, ["file:write", "network:read"]);
  assert.deepEqual(store.getGrantedPermissions({ agentId: "agent-v2" }), ["file:write", "network:read"]);
  store.setGrant({ packId: "legal-pack", permissions: ["memory:read"] });
  assert.deepEqual(store.getGrantedPermissions({ agentId: "agent-v2", packId: "legal-pack" }), ["file:write", "memory:read", "network:read"]);
  assert.deepEqual(store.getGrantedPermissions({ agentId: "unknown" }), null);
  assert.throws(() => store.setGrant({ agentId: "a", packId: "p", permissions: [] }), /provide exactly one/);

  const grantStats = store.getStats();
  assert.deepEqual(grantStats.grants, { total: 2, byScope: { agent: 1, pack: 1 } });

  const blocked = store.recordContractEvent({
    mountId: mount.mountId,
    agentId: "agent-v2",
    sessionId: "s1",
    harness: "doubao-acp",
    mode: "resident",
    abilities: [{ id: "legal-research", version: "1.0.0" }, "other"],
    ok: false,
    violations: [{ code: "ability_permission_denied", message: "missing permission" }, { code: "missing_skill", message: "missing" }],
    error: "blocked",
  });
  assert.equal(blocked.ok, false);
  const okEvent = store.recordContractEvent({ agentId: "agent-v2", abilities: ["legal-research"], ok: true, contract: { ok: true, violations: [] } });
  assert.equal(okEvent.ok, true);
  assert.deepEqual(store.listContractEvents({ abilityId: "legal-research" }).map((e) => e.id).sort(), [blocked.id, okEvent.id].sort());
  assert.deepEqual(store.listContractEvents({ code: "ability_permission_denied" }).map((e) => e.id), [blocked.id]);
  assert.deepEqual(store.listContractEvents({ ok: false }).map((e) => e.id), [blocked.id]);
  assert.deepEqual(store.listContractEvents({ mountId: mount.mountId }).map((e) => e.id), [blocked.id]);

  stats = store.getStats();
  assert.deepEqual(stats.contract, {
    events: 2,
    ok: 1,
    blocked: 1,
    violations: 2,
    byCode: { ability_permission_denied: 1, missing_skill: 1 },
  });

  const dryRefresh = store.refreshMounts({ abilityId: "legal-research", dryRun: true });
  assert.equal(dryRefresh.changed, 1);
  assert.equal(store.getMount(mount.mountId).snapshot.abilities[0].version, "1.0.0");
  assert.equal(store.getStats().mounts.stale, 1, "dry-run mount refresh must not mutate mounts");

  const refresh = store.refreshMounts({ abilityId: "legal-research" });
  assert.equal(refresh.changed, 1);
  assert.equal(store.getMount(mount.mountId).snapshot.abilities[0].version, "1.1.0");
  stats = store.getStats();
  assert.equal(stats.mounts.stale, 0);
  assert.ok(stats.mountEvents.total >= 2, "refresh records mount events");
});

test("v2 store: contract event validation requires contract/violations/ok", () => {
  const { store } = freshStore();
  assert.throws(() => store.recordContractEvent({ agentId: "a" }), /contract event requires/);
  assert.deepEqual(store.listContractEvents(), []);
});

test("v3 store: getAbilityDiff compares immutable versions and reports missing versions", () => {
  const { store } = freshStore();
  store.publish({ manifest: manifest("1.0.0", { permissions: ["network:read"], contract: { inputs: ["q"], outputs: "brief" } }) });
  store.publish({ manifest: manifest("1.1.0", { permissions: ["network:read", "file:write"], contract: { inputs: ["q", "jurisdiction"], outputs: "brief" }, skills: [{ name: "research", content: "v1.1 指引" }, { name: "cite-check", content: "引证核验" }] }) });
  const diff = store.getAbilityDiff("legal-research", "1.0.0", "1.1.0");
  assert.equal(diff.schema, "ability-diff/1");
  assert.equal(diff.bump, "minor");
  assert.equal(diff.changed, true);
  assert.deepEqual(diff.contract.fields.map((f) => f.field), ["inputs"]);
  assert.deepEqual(diff.skills.added, ["cite-check"]);
  assert.deepEqual(diff.permissions.added, ["file:write"]);
  assert.ok(diff.warnings.some((w) => w.code === "contract_changed"));
  assert.throws(
    () => store.getAbilityDiff("legal-research", "1.0.0", "9.9.9"),
    (e) => e.code === "ABILITY_VERSION_NOT_FOUND" && e.status === 404 && e.details?.version === "9.9.9",
  );
  assert.throws(
    () => store.getAbilityDiff("missing", "1.0.0", "1.1.0"),
    (e) => e.code === "ABILITY_VERSION_NOT_FOUND" && e.status === 404,
  );
});

test("v3 store: previewChannelMove is read-only and classifies affected, unchanged and blocked mounts", () => {
  const { store } = freshStore();
  store.publish({ manifest: manifest("1.0.0") });
  store.publish({ manifest: manifest("1.1.0", { skills: [{ name: "research", content: "v1.1 指引" }] }) });
  store.publish({
    manifest: manifest("2.0.0", { compatibility: { breaking: true, notes: "next major" }, skills: [{ name: "research", content: "v2 指引" }] }),
    channel: "canary",
  });
  store.publish({ manifest: manifest("1.0.0", { id: "other-ability", name: "其他能力" }) });
  const stableMount = store.resolve({ bindings: [{ id: "legal-research", range: "*", channel: "stable" }], agentId: "agent-stable", mode: "resident" });
  const rangedMount = store.resolve({ bindings: [{ id: "legal-research", range: "^1.0.0", channel: "stable" }], agentId: "agent-range", mode: "resident" });
  const canaryMount = store.resolve({ bindings: [{ id: "legal-research", range: "*", channel: "canary" }], agentId: "agent-canary", mode: "spawn" });
  store.resolve({ bindings: [{ id: "other-ability", range: "*" }], agentId: "agent-other", mode: "spawn" });
  assert.equal(store.getMount(stableMount.mountId).snapshot.abilities[0].version, "1.1.0");
  assert.equal(store.getMount(rangedMount.mountId).snapshot.abilities[0].version, "1.1.0");
  assert.equal(store.getMount(canaryMount.mountId).snapshot.abilities[0].version, "2.0.0");
  const channelEventsBefore = store.listChannelEvents({ abilityId: "legal-research" }).length;

  const preview = store.previewChannelMove({ abilityId: "legal-research", channel: "stable", version: "2.0.0" });
  assert.equal(preview.schema, "ability-channel-impact/1");
  assert.equal(preview.abilityId, "legal-research");
  assert.equal(preview.channel, "stable");
  assert.equal(preview.fromVersion, "1.1.0");
  assert.equal(preview.toVersion, "2.0.0");
  assert.equal(preview.unchanged, false);
  assert.equal(preview.mounts.totalConsumers, 3, "other-ability mount is not a consumer of this ability");
  assert.equal(preview.mounts.affectedCount, 1);
  assert.equal(preview.mounts.unchangedCount, 2, "range-pinned and canary consumers are unaffected by the stable pointer");
  assert.equal(preview.mounts.blockedCount, 0);
  assert.equal(preview.mounts.affected[0].mountId, stableMount.mountId);
  assert.equal(preview.mounts.affected[0].before.version, "1.1.0");
  assert.equal(preview.mounts.affected[0].after.version, "2.0.0");
  assert.equal(preview.mounts.affected[0].digestChanged, true);

  // Read-only: neither channel pointer, event log nor recorded mounts changed.
  assert.equal(store.getAbility("legal-research").stableVersion, "1.1.0");
  assert.equal(store.listChannelEvents({ abilityId: "legal-research" }).length, channelEventsBefore);
  assert.equal(store.getMount(stableMount.mountId).snapshot.abilities[0].version, "1.1.0");
  assert.equal(store.getMount(rangedMount.mountId).snapshot.abilities[0].version, "1.1.0");

  const noop = store.previewChannelMove({ abilityId: "legal-research", channel: "stable", version: "1.1.0" });
  assert.equal(noop.unchanged, true);
  assert.equal(noop.mounts.affectedCount, 0);
  assert.equal(noop.mounts.blockedCount, 0);
  assert.equal(noop.mounts.unchangedCount, 3);

  assert.throws(
    () => store.previewChannelMove({ abilityId: "legal-research", channel: "stable", version: "9.9.9" }),
    (e) => e.code === "ABILITY_VERSION_NOT_FOUND" && e.status === 404,
  );
  assert.throws(
    () => store.previewChannelMove({ abilityId: "legal-research", channel: "stable", version: "2.0.0-beta.1" }),
    (e) => e.code === "ABILITY_VERSION_NOT_FOUND" || e.code === "ABILITY_CHANNEL_PRERELEASE",
  );
});

test("v4 store: getAbilityHealth aggregates per-version mounts, executions, contract outcomes and window", () => {
  const { store } = freshStore();
  store.publish({ manifest: manifest("1.0.0") });
  store.publish({ manifest: manifest("1.1.0", { skills: [{ name: "research", content: "v1.1 指引" }] }), channel: "canary" });
  const stableMount = store.resolve({ bindings: [{ id: "legal-research", range: "*", channel: "stable" }], agentId: "agent-stable", mode: "resident" });
  const canaryMount = store.resolve({ bindings: [{ id: "legal-research", range: "*", channel: "canary" }], agentId: "agent-canary", mode: "spawn" });
  assert.equal(store.getMount(stableMount.mountId).snapshot.abilities[0].version, "1.0.0");
  assert.equal(store.getMount(canaryMount.mountId).snapshot.abilities[0].version, "1.1.0");

  store.recordSpawnExecution({ mountId: canaryMount.mountId, harness: "acp", createdAt: "2026-12-20T00:00:00.000Z" });
  store.recordSpawnExecution({ mountId: canaryMount.mountId, harness: "doubao-acp", createdAt: "2026-10-01T00:00:00.000Z" });
  store.recordContractEvent({
    agentId: "agent-stable",
    abilities: [{ id: "legal-research", version: "1.0.0" }],
    ok: true,
    contract: { ok: true, violations: [] },
    createdAt: "2026-12-28T00:00:00.000Z",
  });
  store.recordContractEvent({
    agentId: "agent-stable",
    abilities: [{ id: "legal-research", version: "1.0.0" }],
    ok: false,
    violations: [{ code: "mcp_unresolved", message: "missing mcp" }, { code: "permission_missing", message: "missing permission" }],
    createdAt: "2026-11-01T00:00:00.000Z",
  });
  store.recordContractEvent({
    agentId: "other",
    abilities: [{ id: "other-ability", version: "1.0.0" }],
    ok: false,
    violations: [{ code: "missing_skill", message: "other" }],
    createdAt: "2026-12-28T00:00:00.000Z",
  });

  const health = store.getAbilityHealth({ abilityId: "legal-research", now: "2026-12-29T00:00:00.000Z", windowDays: 30 });
  assert.equal(health.schema, "ability-health/1");
  assert.equal(health.abilityId, "legal-research");
  assert.equal(health.generatedAt, "2026-12-29T00:00:00.000Z");
  assert.equal(health.windowDays, 30);
  assert.equal(health.stableVersion, "1.0.0");
  assert.equal(health.latestVersion, "1.1.0");
  assert.deepEqual(health.channels, { stable: "1.0.0", canary: "1.1.0" });
  assert.deepEqual(health.mounts, { total: 2, resident: 1, spawn: 1, stale: 1, byVersion: { "1.0.0": 1, "1.1.0": 1 } });
  assert.equal(health.executions.total, 2);
  assert.equal(health.executions.window, 1);
  assert.equal(health.executions.lastAt, "2026-12-20T00:00:00.000Z");
  assert.deepEqual(health.executions.byHarness, { "doubao-acp": 1, acp: 1 });
  assert.deepEqual(health.executions.byVersion, { "1.1.0": 2 });
  assert.deepEqual(health.contract, {
    events: 2,
    window: 1,
    windowOk: 1,
    windowBlocked: 0,
    windowViolations: 0,
    ok: 1,
    blocked: 1,
    violations: 2,
    byCode: { mcp_unresolved: 1, permission_missing: 1 },
    okRate: 0.5,
    blockedRate: 0.5,
    windowOkRate: 1,
    windowBlockedRate: 0,
    windowViolationRate: 0,
    lastAt: "2026-12-28T00:00:00.000Z",
    unattributed: 0,
  });
  assert.equal(health.lastActivityAt, "2026-12-28T00:00:00.000Z");

  const stable = health.versions.find((v) => v.version === "1.0.0");
  const canary = health.versions.find((v) => v.version === "1.1.0");
  assert.deepEqual(stable.channels, ["stable"]);
  assert.deepEqual(stable.mounts, { total: 1, resident: 1, spawn: 0 });
  assert.deepEqual(stable.executions, { total: 0, window: 0, lastAt: null });
  assert.deepEqual(stable.contract, {
    events: 2,
    window: 1,
    windowOk: 1,
    windowBlocked: 0,
    windowViolations: 0,
    ok: 1,
    blocked: 1,
    violations: 2,
    byCode: { mcp_unresolved: 1, permission_missing: 1 },
    okRate: 0.5,
    blockedRate: 0.5,
    windowOkRate: 1,
    windowBlockedRate: 0,
    windowViolationRate: 0,
    lastAt: "2026-12-28T00:00:00.000Z",
  });
  assert.deepEqual(canary.channels, ["canary"]);
  assert.deepEqual(canary.mounts, { total: 1, resident: 0, spawn: 1 });
  assert.deepEqual(canary.executions, { total: 2, window: 1, lastAt: "2026-12-20T00:00:00.000Z" });
  assert.deepEqual(canary.contract, {
    events: 0,
    window: 0,
    windowOk: 0,
    windowBlocked: 0,
    windowViolations: 0,
    ok: 0,
    blocked: 0,
    violations: 0,
    byCode: {},
    okRate: null,
    blockedRate: null,
    windowOkRate: null,
    windowBlockedRate: null,
    windowViolationRate: null,
    lastAt: null,
  });

  // A wider window counts the older execution and contract event; empty DB returns null rates.
  const wide = store.getAbilityHealth({ abilityId: "legal-research", now: "2026-12-29T00:00:00.000Z", windowDays: 120 });
  assert.equal(wide.executions.window, 2);
  assert.equal(wide.contract.window, 2);

  store.publish({ manifest: manifest("1.0.0", { id: "empty-ability", name: "空能力" }) });
  const empty = store.getAbilityHealth({ abilityId: "empty-ability", now: "2026-12-29T00:00:00.000Z" });
  assert.equal(empty.contract.events, 0);
  assert.equal(empty.contract.okRate, null);
  assert.equal(empty.contract.blockedRate, null);
  assert.equal(empty.contract.unattributed, 0);
  assert.equal(empty.lastActivityAt, null);

  assert.throws(
    () => store.getAbilityHealth({ abilityId: "legal-research", windowDays: 0 }),
    (e) => e.code === "ABILITY_HEALTH_WINDOW_INVALID" && e.status === 400,
  );
  assert.throws(
    () => store.getAbilityHealth({ abilityId: "legal-research", windowDays: 366 }),
    (e) => e.code === "ABILITY_HEALTH_WINDOW_INVALID" && e.status === 400,
  );
  assert.throws(
    () => store.getAbilityHealth({ abilityId: "missing" }),
    (e) => e.code === "ABILITY_NOT_FOUND" && e.status === 404,
  );
});


test("v5 store: contract events persist per-ability versions, filter by version, and attribute health", () => {
  const { store } = freshStore();
  store.publish({ manifest: manifest("1.0.0") });
  store.publish({ manifest: manifest("1.1.0", { skills: [{ name: "research", content: "v1.1 指引" }] }), channel: "canary" });
  const d1 = store.getVersion("legal-research", "1.0.0").digest;
  const d2 = store.getVersion("legal-research", "1.1.0").digest;

  const v1Ok = store.recordContractEvent({
    agentId: "agent-v1",
    abilities: [{ id: "legal-research", version: "1.0.0", digest: d1 }],
    ok: true,
    contract: { ok: true, violations: [] },
    createdAt: "2026-12-28T01:00:00.000Z",
  });
  assert.deepEqual(v1Ok.abilityEntries, [{ id: "legal-research", version: "1.0.0", digest: d1 }]);
  assert.deepEqual(v1Ok.abilities, ["legal-research"]);

  const v2Blocked = store.recordContractEvent({
    agentId: "agent-v2",
    abilities: [{ id: "legal-research", version: "1.1.0", digest: d2 }],
    ok: false,
    violations: [{ code: "mcp_unresolved", message: "missing mcp" }],
    createdAt: "2026-12-28T02:00:00.000Z",
  });
  const legacy = store.recordContractEvent({
    agentId: "agent-legacy",
    abilities: ["legal-research"],
    ok: true,
    createdAt: "2026-12-28T03:00:00.000Z",
  });
  assert.deepEqual(legacy.abilityEntries, [{ id: "legal-research", version: null, digest: null }]);
  const multi = store.recordContractEvent({
    agentId: "agent-multi",
    abilities: [
      { id: "legal-research", version: "1.1.0", digest: d2 },
      { id: "other-ability", version: "9.9.9", digest: "other" },
    ],
    ok: true,
    createdAt: "2026-12-28T04:00:00.000Z",
  });

  assert.deepEqual(store.listContractEvents({ abilityId: "legal-research", version: "1.0.0" }).map((e) => e.id), [v1Ok.id]);
  assert.deepEqual(store.listContractEvents({ abilityId: "legal-research", version: "1.1.0" }).map((e) => e.id).sort(), [v2Blocked.id, multi.id].sort());
  assert.deepEqual(store.listContractEvents({ abilityId: "legal-research", version: "1.1.0", ok: false }).map((e) => e.id), [v2Blocked.id]);
  assert.deepEqual(store.listContractEvents({ version: "1.1.0" }).map((e) => e.id).sort(), [v2Blocked.id, multi.id].sort());
  assert.deepEqual(store.listContractEvents({ abilityId: "legal-research", version: "9.9.9" }), [], "version filter must match the same ability entry");
  assert.ok(store.listContractEvents({ abilityId: "legal-research" }).some((e) => e.id === legacy.id));

  const health = store.getAbilityHealth({ abilityId: "legal-research", now: "2026-12-29T00:00:00.000Z", windowDays: 30 });
  assert.equal(health.contract.events, 4);
  assert.equal(health.contract.unattributed, 1);
  const v1 = health.versions.find((v) => v.version === "1.0.0");
  const v2 = health.versions.find((v) => v.version === "1.1.0");
  assert.equal(v1.contract.events, 1);
  assert.equal(v1.contract.ok, 1);
  assert.equal(v1.contract.okRate, 1);
  assert.equal(v2.contract.events, 2);
  assert.equal(v2.contract.ok, 1);
  assert.equal(v2.contract.blocked, 1);
  assert.equal(v2.contract.violations, 1);
  assert.deepEqual(v2.contract.byCode, { mcp_unresolved: 1 });
  assert.equal(v2.contract.okRate, 0.5);
  assert.equal(v2.contract.blockedRate, 0.5);
});

test("v5 store: old ability_contract_events tables gain ability_entries on init and keep legacy rows readable", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ability-store-v5-migrate-"));
  const { db } = openFacetDatabase({ file: path.join(dir, "packs.db"), label: "packs" });
  db.exec(`CREATE TABLE ability_contract_events (
    id TEXT PRIMARY KEY,
    mount_id TEXT,
    agent_id TEXT,
    session_id TEXT,
    task_id TEXT,
    harness TEXT,
    mode TEXT,
    digest TEXT,
    ability_ids TEXT NOT NULL,
    contract TEXT,
    ok INTEGER NOT NULL,
    violations TEXT NOT NULL,
    error TEXT,
    created_at TEXT NOT NULL
  )`);
  db.prepare(`INSERT INTO ability_contract_events
    (id, mount_id, agent_id, session_id, task_id, harness, mode, digest, ability_ids, contract, ok, violations, error, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
    "legacy-event", null, "legacy-agent", null, null, null, null, null,
    JSON.stringify(["legal-research"]), null, 1, JSON.stringify([]), null, "2026-12-28T00:00:00.000Z",
  );
  const store = createAbilityStore({ db });
  const columns = db.prepare("PRAGMA table_info(ability_contract_events)").all().map((col) => col.name);
  assert.ok(columns.includes("ability_entries"));
  const legacy = store.listContractEvents({ abilityId: "legal-research" });
  assert.equal(legacy.length, 1);
  assert.deepEqual(legacy[0].abilityEntries, [{ id: "legal-research", version: null, digest: null }]);
  const fresh = store.recordContractEvent({
    abilities: [{ id: "legal-research", version: "1.0.0", digest: "abc" }],
    ok: true,
    createdAt: "2026-12-28T01:00:00.000Z",
  });
  assert.deepEqual(fresh.abilityEntries, [{ id: "legal-research", version: "1.0.0", digest: "abc" }]);
});

test("v6 store: promotion gate blocks degraded candidates, requires high-risk confirmation and supports rollback", () => {
  const { store } = freshStore();
  store.publish({ manifest: manifest("1.0.0") });
  store.publish({ manifest: manifest("1.1.0", { skills: [{ name: "research", content: "v1.1.0 指引" }] }), channel: "canary" });
  assert.equal(store.getAbility("legal-research").stableVersion, "1.0.0");

  // Minor change without gate thresholds promotes directly and records the move.
  const promoted = store.promoteChannel({ abilityId: "legal-research", channel: "stable", version: "1.1.0" });
  assert.equal(promoted.ability.stableVersion, "1.1.0");
  assert.equal(promoted.promotion.decision, "allow");
  assert.equal(promoted.promotion.fromVersion, "1.0.0");
  assert.equal(store.listChannelEvents({ abilityId: "legal-research", channel: "stable" }).length >= 1, true);

  // Major bump is high-risk: blocked with confirmation_required until confirm:true.
  store.publish({ manifest: manifest("2.0.0", { compatibility: { breaking: true, notes: "major bump" } }), channel: "canary" });
  assert.throws(
    () => store.promoteChannel({ abilityId: "legal-research", channel: "stable", version: "2.0.0" }),
    (e) => e.code === "ABILITY_PROMOTION_CONFIRM_REQUIRED" && e.status === 409 && e.details.evaluation.decision === "confirmation_required"
      && e.details.evaluation.highRisk.some((item) => item.code === "major_version_bump"),
  );
  const evaluation = store.evaluateChannelPromotion({ abilityId: "legal-research", channel: "stable", version: "2.0.0" });
  assert.equal(evaluation.decision, "confirmation_required");
  assert.equal(evaluation.requiresConfirmation, true);
  assert.equal(evaluation.toVersion, "2.0.0");
  const confirmed = store.promoteChannel({ abilityId: "legal-research", channel: "stable", version: "2.0.0", confirm: true });
  assert.equal(confirmed.ability.stableVersion, "2.0.0");

  // Record blocked contract samples for 2.0.0 so thresholds trip.
  store.recordContractEvent({
    agentId: "agent-x",
    abilities: [{ id: "legal-research", version: "2.0.0" }],
    ok: false,
    violations: [{ code: "mcp_unresolved", message: "missing mcp" }],
    createdAt: "2026-12-28T00:00:00.000Z",
  });
  assert.throws(
    () => store.promoteChannel({ abilityId: "legal-research", channel: "canary", version: "2.0.0", policy: { minContractSamples: 5 } }),
    (e) => e.code === "ABILITY_PROMOTION_BLOCKED" && e.status === 409 && e.details.evaluation.blockers.some((b) => b.code === "insufficient_contract_samples"),
  );
  assert.throws(
    () => store.promoteChannel({ abilityId: "legal-research", channel: "canary", version: "2.0.0", policy: { minContractSamples: 1, maxBlockedRate: 0.1 } }),
    (e) => e.code === "ABILITY_PROMOTION_BLOCKED" && e.status === 409 && e.details.evaluation.blockers.some((b) => b.code === "blocked_rate_exceeded"),
  );
  assert.throws(
    () => store.promoteChannel({ abilityId: "legal-research", channel: "canary", version: "2.0.0", policy: { windowDays: 0 } }),
    (e) => e.code === "ABILITY_PROMOTION_POLICY_INVALID" && e.status === 400,
  );

  // Guard sees the blocked window on stable and auto-rolls back to the previous predecessor (1.1.0).
  const guard = store.evaluateChannelGuard({ abilityId: "legal-research", channel: "stable", policy: { minContractSamples: 1, maxBlockedRate: 0.1 }, now: "2026-12-29T00:00:00.000Z" });
  assert.equal(guard.schema, "ability-channel-guard/1");
  assert.equal(guard.healthy, false);
  assert.equal(guard.degraded, true);
  assert.equal(guard.version, "2.0.0");
  const rolled = store.autoRollbackChannel({ abilityId: "legal-research", channel: "stable", policy: { minContractSamples: 1, maxBlockedRate: 0.1 }, now: "2026-12-29T00:00:00.000Z" });
  assert.equal(rolled.schema, "ability-rollback/1");
  assert.equal(rolled.rolledBack, true);
  assert.equal(rolled.rollback.rolledBackFrom, "2.0.0");
  assert.equal(rolled.rollback.ability.stableVersion, "1.1.0");
  const healthy = store.evaluateChannelGuard({ abilityId: "legal-research", channel: "stable", policy: {}, now: "2026-12-29T00:00:00.000Z" });
  assert.equal(healthy.healthy, true);

  // Explicit rollback when only one version exists has no target.
  store.publish({ manifest: manifest("0.1.0", { id: "solo-ability" }) });
  assert.throws(
    () => store.rollbackChannel({ abilityId: "solo-ability", channel: "stable" }),
    (e) => e.code === "ABILITY_ROLLBACK_TARGET_NOT_FOUND" && e.status === 404,
  );
});

test("v7 store: rollout overlays split cohorts deterministically and validate inputs", () => {
  const { store } = freshStore();
  store.publish({ manifest: manifest("1.0.0") });
  store.publish({ manifest: manifest("1.1.0", { skills: [{ name: "research", content: "v1.1.0 指引" }] }), channel: "canary" });
  const saved = store.setRollout({ abilityId: "legal-research", channel: "stable", version: "1.1.0", percentage: 50, baselineVersion: "1.0.0" });
  assert.equal(saved.rollout.schema, "ability-rollout/1");
  assert.equal(saved.rollout.percentage, 50);
  assert.equal(store.listRollouts({ abilityId: "legal-research" }).length, 1);
  assert.equal(store.getRollout({ abilityId: "legal-research", channel: "stable" }).version, "1.1.0");

  // Find one cohort on each side of the deterministic bucket split.
  let low = null;
  let high = null;
  for (let i = 0; i < 500 && (low == null || high == null); i += 1) {
    const id = `cohort-${i}`;
    const mount = store.resolve({ bindings: [{ id: "legal-research", range: "*", channel: "stable" }], agentId: id, mode: "spawn", record: false });
    const version = mount.snapshot.abilities[0].version;
    if (version === "1.1.0" && low == null) low = id;
    if (version === "1.0.0" && high == null) high = id;
  }
  assert.ok(low && high, "expected both rollout cohorts to be observed");
  const lowMount = store.resolve({ bindings: [{ id: "legal-research", range: "*", channel: "stable" }], agentId: low, mode: "spawn", record: false });
  const highMount = store.resolve({ bindings: [{ id: "legal-research", range: "*", channel: "stable" }], agentId: high, mode: "spawn", record: false });
  assert.equal(lowMount.snapshot.abilities[0].version, "1.1.0");
  assert.equal(highMount.snapshot.abilities[0].version, "1.0.0");
  const noCohort = store.resolve({ bindings: [{ id: "legal-research", range: "*", channel: "stable" }], mode: "spawn", record: false });
  assert.equal(noCohort.snapshot.abilities[0].version, "1.0.0");

  // 100% routes everyone to the target; explicit range bindings ignore rollouts.
  store.setRollout({ abilityId: "legal-research", channel: "stable", version: "1.1.0", percentage: 100, baselineVersion: "1.0.0" });
  const all = store.resolve({ bindings: [{ id: "legal-research", range: "*", channel: "stable" }], agentId: high, mode: "spawn", record: false });
  assert.equal(all.snapshot.abilities[0].version, "1.1.0");
  const pinned = store.resolve({ bindings: [{ id: "legal-research", range: "1.0.0", channel: "stable" }], agentId: low, mode: "spawn", record: false });
  assert.equal(pinned.snapshot.abilities[0].version, "1.0.0");

  assert.throws(
    () => store.setRollout({ abilityId: "legal-research", channel: "stable", version: "1.1.0", percentage: 101, baselineVersion: "1.0.0" }),
    (e) => e.code === "ABILITY_ROLLOUT_INVALID" && e.status === 400,
  );
  assert.throws(
    () => store.setRollout({ abilityId: "legal-research", channel: "stable", version: "1.0.0", percentage: 10, baselineVersion: "1.0.0" }),
    (e) => e.code === "ABILITY_ROLLOUT_INVALID" && e.status === 400,
  );

  // Moving the channel pointer drops the overlay to avoid a stale split.
  store.setChannel({ abilityId: "legal-research", channel: "stable", version: "1.1.0", reason: "promote" });
  assert.equal(store.getRollout({ abilityId: "legal-research", channel: "stable" }), null);
  const cleared = store.clearRollout({ abilityId: "legal-research", channel: "stable" });
  assert.equal(cleared.cleared, false);
});

test("v8 store: spawn outcomes aggregate per version and reject invalid observations", () => {
  const { store } = freshStore();
  store.publish({ manifest: manifest("1.0.0") });
  const mount = store.resolve({ bindings: [{ id: "legal-research", range: "*", channel: "stable" }], agentId: "agent-outcome", mode: "spawn" });
  const first = store.recordSpawnExecution({ mountId: mount.mountId, harness: "acp", createdAt: "2026-12-28T00:00:00.000Z" });
  const second = store.recordSpawnExecution({ mountId: mount.mountId, harness: "doubao-acp", createdAt: "2026-12-28T00:00:01.000Z" });
  assert.ok(first.executionId);

  const updated = store.recordSpawnOutcome(first.executionId, { outcome: "success", durationMs: 1000, tokens: 100, costUsd: 0.02, turnCount: 2 });
  assert.equal(updated.outcome, "success");
  assert.equal(updated.tokens, 100);
  assert.equal(updated.costUsd, 0.02);
  store.recordSpawnOutcome(second.executionId, { outcome: "failed", durationMs: 500, tokens: 50, costUsd: 0.01, turnCount: 1, error: "model timeout" });

  assert.throws(
    () => store.recordSpawnOutcome(first.executionId, { outcome: "bogus" }),
    (e) => e.code === "ABILITY_OUTCOME_INVALID" && e.status === 400,
  );
  assert.throws(
    () => store.recordSpawnOutcome(first.executionId, { outcome: "success", tokens: -1 }),
    (e) => e.code === "ABILITY_OUTCOME_INVALID" && e.status === 400,
  );
  assert.throws(
    () => store.recordSpawnOutcome(first.executionId, { outcome: "success", turnCount: 1.5 }),
    (e) => e.code === "ABILITY_OUTCOME_INVALID" && e.status === 400,
  );
  assert.throws(
    () => store.recordSpawnOutcome("missing-execution", { outcome: "success" }),
    (e) => e.code === "ABILITY_EXECUTION_NOT_FOUND" && e.status === 404,
  );

  const health = store.getAbilityHealth({ abilityId: "legal-research", now: "2026-12-29T00:00:00.000Z" });
  assert.equal(health.outcomes.total, 2);
  assert.equal(health.outcomes.withOutcome, 2);
  assert.equal(health.outcomes.success, 1);
  assert.equal(health.outcomes.failed, 1);
  assert.equal(health.outcomes.successRate, 0.5);
  assert.equal(health.outcomes.failureRate, 0.5);
  assert.deepEqual(health.outcomes.tokens, { observed: 2, total: 150, avg: 75 });
  assert.equal(health.outcomes.costUsd.observed, 2);
  assert.equal(health.outcomes.costUsd.total, 0.03);
  assert.equal(health.outcomes.costUsd.avg, 0.015);
  assert.equal(health.outcomes.durationMs.avg, 750);
  assert.equal(health.outcomes.turns.avg, 1.5);
  const versionHealth = health.versions.find((entry) => entry.version === "1.0.0");
  assert.equal(versionHealth.outcomes.total, 2);
  assert.equal(versionHealth.outcomes.withOutcome, 2);
  assert.equal(versionHealth.outcomes.success, 1);

  // Outcome observation without tokens/cost keeps those metrics unobserved rather than fabricating zeros.
  const third = store.recordSpawnExecution({ mountId: mount.mountId, harness: "acp", createdAt: "2026-12-28T00:00:02.000Z" });
  store.recordSpawnOutcome(third.executionId, { outcome: "cancelled" });
  const health2 = store.getAbilityHealth({ abilityId: "legal-research", now: "2026-12-29T00:00:00.000Z" });
  assert.equal(health2.outcomes.total, 3);
  assert.equal(health2.outcomes.withOutcome, 3);
  assert.equal(health2.outcomes.cancelled, 1);
  assert.equal(health2.outcomes.tokens.observed, 2);
  assert.equal(health2.outcomes.costUsd.observed, 2);
});

test("deprecated flag is derived from lifecycle relations, never a second source of truth", () => {
  const { store } = freshStore();
  store.publish({ manifest: manifest("1.0.0") });
  store.publish({ manifest: manifest("1.0.0", { id: "old-ability", name: "旧能力" }) });
  store.setVersionLifecycle({
    abilityId: "old-ability",
    version: "1.0.0",
    status: "deprecated",
    replacedBy: { abilityId: "legal-research", version: "1.0.0" },
  });

  const shown = store.getAbility("old-ability");
  assert.equal(shown.lifecycle, "deprecated");
  assert.deepEqual(shown.replacedBy, { abilityId: "legal-research", version: "1.0.0" });
  assert.equal(shown.deprecated, true, "show 的 deprecated 必须跟随生命周期，不能仍是 false");

  const listed = store.listAbilities().find((entry) => entry.id === "old-ability");
  assert.equal(listed.deprecated, true);
  assert.equal(listed.lifecycle, "deprecated");

  const active = store.listAbilities().find((entry) => entry.id === "legal-research");
  assert.equal(active.deprecated, false);
  assert.equal(active.lifecycle, "active");
});
