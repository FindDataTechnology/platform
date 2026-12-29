import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { openFacetDatabase } from "./facet-pg-store.js";
import { createAbilityStore } from "./ability-store.js";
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

test("lifecycle gates block new resolution while retaining existing deprecated mounts", () => {
  const { store } = freshStore();
  store.publish({ manifest: manifest("1.0.0") });
  store.publish({ manifest: manifest("1.1.0") });
  const mount = store.resolve({ bindings: [{ id: "legal-research", range: "1.0.0" }], agentId: "chat-old", mode: "spawn" });
  assert.equal(mount.snapshot.abilities[0].version, "1.0.0");

  const dep = store.setVersionLifecycle({ abilityId: "legal-research", version: "1.0.0", status: "deprecated", replacedBy: "1.1.0", reason: "升级", actor: "owner@example.com" });
  assert.equal(dep.lifecycle.status, "deprecated");
  assert.deepEqual(dep.lifecycle.replacedBy, { abilityId: "legal-research", version: "1.1.0" });
  assert.equal(store.getVersion("legal-research", "1.0.0").lifecycle.status, "deprecated");
  assert.equal(store.getAbility("legal-research").versions[1].lifecycle?.status, "deprecated");

  assert.throws(
    () => store.resolve({ bindings: [{ id: "legal-research", range: "1.0.0" }], record: false }),
    (e) => e.code === "ABILITY_VERSION_UNAVAILABLE" && e.status === 409 && e.details[0].replacedBy?.version === "1.1.0",
  );
  assert.equal(store.resolve({ bindings: [{ id: "legal-research", range: "^1.0.0" }], record: false }).snapshot.abilities[0].version, "1.1.0");

  const retained = store.refreshMount(mount.mountId);
  assert.equal(retained.retained, true);
  assert.equal(retained.changed, false);
  assert.equal(retained.snapshot.abilities[0].version, "1.0.0");
  assert.equal(retained.warning.code, "ABILITY_DEPRECATED_RETAINED");

  assert.throws(
    () => store.setChannel({ abilityId: "legal-research", channel: "canary", version: "1.0.0" }),
    (e) => e.code === "ABILITY_VERSION_UNAVAILABLE" && e.status === 409,
  );
  store.setVersionLifecycle({ abilityId: "legal-research", version: "1.0.0", status: "archived", reason: "下线" });
  assert.throws(
    () => store.refreshMount(mount.mountId),
    (e) => e.code === "ABILITY_RESOLVE_FAILED" && e.details.some((d) => d.lifecycle === "archived"),
  );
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

test("cross-major publish requires compatibility.breaking declaration", () => {
  const { store } = freshStore();
  store.publish({ manifest: manifest("1.0.0") });
  store.publish({ manifest: manifest("1.2.0") });
  assert.throws(
    () => store.publish({ manifest: manifest("2.0.0") }),
    (e) => e.code === "ABILITY_BREAKING_CHANGE_UNDECLARED" && e.status === 400 && e.details.nextVersion === "2.0.0",
  );
  assert.throws(
    () => store.publish({ manifest: manifest("2.0.0", { compatibility: { breaking: false } }) }),
    (e) => e.code === "ABILITY_BREAKING_CHANGE_UNDECLARED",
  );
  const ok = store.publish({ manifest: manifest("2.0.0", { compatibility: { breaking: true, notes: "contract v2" } }) });
  assert.equal(ok.ok, true);
  assert.equal(ok.compatibility.breaking, true);
});

test("getStats aggregates abilities channels mounts executions", () => {
  const { store } = freshStore();
  store.publish({ manifest: manifest("1.0.0") });
  store.publish({ manifest: manifest("1.0.0", { id: "case-search", name: "类案检索" }) });
  const resident = store.resolve({ bindings: [{ id: "legal-research" }], agentId: "chat-1", mode: "resident" });
  const spawn = store.resolve({ bindings: [{ id: "legal-research" }, { id: "case-search" }], agentId: "task-1", mode: "spawn" });
  store.recordSpawnExecution({
    mountId: spawn.mountId,
    agentId: "task-1",
    taskId: "task-1",
    sessionId: "session-1",
    harness: "claude-code",
    model: "test-model",
    runtime: { schema: "spawn-runtime/1", mcpServers: [] },
    task: { id: "task-1", title: "检索任务" },
  });
  store.recordSpawnExecution({
    mountId: spawn.mountId,
    agentId: "task-2",
    taskId: "task-2",
    sessionId: "session-2",
    harness: "doubao-acp",
    model: "test-model",
    runtime: { schema: "spawn-runtime/1", mcpServers: [] },
    task: { id: "task-2", title: "另一任务" },
  });
  const stats = store.getStats({ now: "2026-12-29T12:00:00.000Z" });
  assert.equal(stats.abilities.total, 2);
  assert.equal(stats.abilities.byDomain.unassigned, 2);
  assert.equal(stats.versions.total, 2);
  assert.equal(stats.channels.total, 2);
  assert.equal(stats.channels.byChannel.stable, 2);
  assert.equal(stats.mounts.total, 2);
  assert.equal(stats.mounts.resident, 1);
  assert.equal(stats.mounts.spawn, 1);
  assert.deepEqual(stats.mounts.byAbility, [
    { id: "legal-research", mounts: 2 },
    { id: "case-search", mounts: 1 },
  ]);
  assert.equal(stats.executions.total, 2);
  assert.equal(stats.executions.byHarness["claude-code"], 1);
  assert.equal(stats.executions.byHarness["doubao-acp"], 1);
  assert.equal(stats.executions.last30d, 2);
  assert.equal(store.getStats({ now: "2027-03-01T00:00:00.000Z" }).executions.last30d, 0, "executions older than 30 days are excluded");
  assert.equal(stats.relations, 0);
  assert.equal(stats.channelEvents, 0);
  assert.equal(resident.changed, true);
});
