// Team-builder build snapshot story (us-tb-build-snapshot-prefetch):
// A1 provision/upgrade leaves a structured snapshot readable by team id with all
//    member declarations + pack/bench version & digest.
// A2 validation names the missing field / undeclared external service and passes
//    when only internal components (no external services) are referenced.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { provisionFleetFromTemplate, upgradeFleetFromTemplate } from "../server/fleet-provisioner.js";
import { createFleetDatabase } from "../server/routes/fleets-db.js";
import {
  buildTeamBuildSnapshot,
  manifestDigest,
  validateTeamBuildSnapshot,
  BUILD_SNAPSHOT_SCHEMA,
} from "../lib/team-build-snapshot.js";

const BENCH_DIGEST_1 = "b".repeat(64);
const BENCH_DIGEST_2 = "c".repeat(64);

function manifest(overrides = {}) {
  return {
    domain: ["ops", "knowledge"],
    memory: { store: { home: "member" }, read: { scope: "own+shared" } },
    knowledge: { memory: { scope: "own+shared" } },
    bench: {
      mode: "use",
      assets: ["ontology", "eval-suite"],
      source: { tier: "pack", name: "team-bench", version: 3, digest: BENCH_DIGEST_1 },
      store: { home: "platform" },
      domain: "team-builder",
    },
    mcpServers: [{ registryName: "fd-memory", allowTools: ["memory_query"] }],
    fleet: {
      name: "Snapshot Team",
      members: [
        {
          ref: "lead",
          title: "Lead",
          target: { kind: "existing-persona", id: "p1" },
          memory: { guidance: "记得团队目标" },
          rbac: [{ action: "call", resource: "tool:memory_query" }],
        },
        {
          ref: "writer",
          title: "Writer",
          target: { kind: "existing-persona", id: "p2" },
        },
      ],
      rbac: {
        userPreferences: [{ action: "call", resource: "tool:memory_query" }],
        teamGrants: [{ action: "call", resource: "tool:*" }],
      },
    },
    ...overrides,
  };
}

function depsFor(db) {
  return {
    db,
    resolveExisting: () => true,
    catalogAgentIds: () => new Set(),
    reconcile: async () => {},
    syncMemoryPolicy: async () => ({ ok: true, action: "landed" }),
  };
}

test("A1: provisioning records a structured snapshot with member declarations and pack/bench version+digest", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "team-build-snapshot-"));
  const db = createFleetDatabase({ file: path.join(dir, "fleets.db") });
  try {
    const m = manifest();
    const out = await provisionFleetFromTemplate({
      packId: "pack-snap",
      version: "2.0.0",
      manifest: m,
      ownerEmail: "owner@example.com",
      now: 1700000000000,
      deps: depsFor(db),
    });
    assert.equal(out.ok, true);

    const snapshot = db.getBuildSnapshot(out.fleet.id);
    assert.ok(snapshot, "snapshot readable by team id");
    assert.equal(snapshot.schema, BUILD_SNAPSHOT_SCHEMA);
    assert.equal(snapshot.teamId, out.fleet.id);
    assert.equal(snapshot.teamName, "Snapshot Team");
    assert.equal(snapshot.trigger, "provision");
    assert.equal(snapshot.revision, 1);
    assert.ok(Number.isFinite(Date.parse(snapshot.capturedAt)), "capturedAt is a timestamp");
    assert.deepEqual(snapshot.capabilityDomains, ["knowledge", "ops", "team-builder"]);

    // Team-level declarations: every required key present (explicit null when undeclared).
    for (const key of ["memory", "notification", "knowledge", "rbac", "bench"]) {
      assert.equal(Object.hasOwn(snapshot.declarations, key), true, `declarations.${key} present`);
    }
    assert.equal(snapshot.declarations.memory.store.home, "member");
    assert.equal(snapshot.declarations.knowledge.memory.scope, "own+shared");
    assert.equal(snapshot.declarations.notification, null);
    assert.equal(snapshot.declarations.rbac.userPreferences.length, 1);
    assert.equal(snapshot.declarations.bench.mode, "use");

    // All members present with per-member declarations.
    assert.equal(snapshot.members.length, 2);
    const lead = snapshot.members.find((x) => x.ref === "lead");
    const writer = snapshot.members.find((x) => x.ref === "writer");
    assert.ok(lead && writer);
    for (const mbr of snapshot.members) {
      for (const key of ["memory", "notification", "knowledge", "rbac"]) {
        assert.equal(Object.hasOwn(mbr.declarations, key), true, `${mbr.ref} declarations.${key}`);
      }
      assert.equal(mbr.target.kind, "persona");
    }
    assert.equal(lead.declarations.memory.guidance, "记得团队目标");
    assert.deepEqual(
      lead.declarations.rbac.permissions.map((p) => `${p.action} ${p.resource}`),
      ["call tool:memory_query"],
    );
    assert.equal(writer.declarations.memory, null);
    assert.equal(writer.declarations.notification, null);
    assert.equal(writer.declarations.knowledge, null);
    // 建队期编译好的团队 RBAC 会落到每个成员上；快照原样记录，不省略。
    assert.equal(typeof writer.declarations.rbac, "object");
    assert.equal(writer.declarations.rbac.version, 1);

    // Referenced versions: pack version+digest and bench version+digest.
    assert.equal(snapshot.references.pack.id, "pack-snap");
    assert.equal(snapshot.references.pack.version, "2.0.0");
    assert.match(snapshot.references.pack.digest, /^[0-9a-f]{64}$/);
    assert.equal(snapshot.references.pack.digest, manifestDigest(m));
    assert.equal(snapshot.references.bench.version, 3);
    assert.equal(snapshot.references.bench.digest, BENCH_DIGEST_1);

    // Only internal components referenced -> validation passes (negative control).
    assert.equal(snapshot.services.every((s) => s.origin === "internal"), true);
    const validation = validateTeamBuildSnapshot(snapshot);
    assert.equal(validation.ok, true, JSON.stringify(validation.errors));
    assert.deepEqual(validation.errors, []);
    assert.deepEqual(snapshot.buildChain.external, []);

    // Stored history is append-only and addressable by revision.
    assert.equal(db.listBuildSnapshots(out.fleet.id).length, 1);
    assert.equal(db.getBuildSnapshot(out.fleet.id, { revision: 1 }).trigger, "provision");
  } finally {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("A1: upgrade (改队) appends a new revision with updated references and declarations", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "team-build-snapshot-up-"));
  const db = createFleetDatabase({ file: path.join(dir, "fleets.db") });
  try {
    const first = await provisionFleetFromTemplate({
      packId: "pack-snap",
      version: "2.0.0",
      manifest: manifest(),
      ownerEmail: "owner@example.com",
      now: 1700000000000,
      deps: depsFor(db),
    });
    assert.equal(first.ok, true);
    const rev1 = db.getBuildSnapshot(first.fleet.id);

    const nextManifest = manifest({
      bench: {
        mode: "use",
        assets: ["ontology", "eval-suite"],
        source: { tier: "pack", name: "team-bench", version: 4, digest: BENCH_DIGEST_2 },
        store: { home: "platform" },
        domain: "team-builder",
      },
    });
    nextManifest.fleet = {
      ...nextManifest.fleet,
      name: "Snapshot Team v2",
      members: [
        ...nextManifest.fleet.members,
        { ref: "qa", title: "QA", target: { kind: "existing-persona", id: "p3" } },
      ],
    };
    const upgraded = await upgradeFleetFromTemplate({
      existingFleet: first.fleet,
      version: "3.0.0",
      manifest: nextManifest,
      now: 1700000005000,
      deps: depsFor(db),
    });
    assert.equal(upgraded.ok, true);

    const rev2 = db.getBuildSnapshot(first.fleet.id);
    assert.equal(rev2.revision, 2);
    assert.equal(rev2.trigger, "upgrade");
    assert.equal(rev2.members.length, 3);
    assert.ok(rev2.members.find((m) => m.ref === "qa"));
    assert.equal(rev2.references.pack.version, "3.0.0");
    assert.equal(rev2.references.pack.digest, manifestDigest(nextManifest));
    assert.notEqual(rev2.references.pack.digest, rev1.references.pack.digest);
    assert.equal(rev2.references.bench.version, 4);
    assert.equal(rev2.references.bench.digest, BENCH_DIGEST_2);
    assert.equal(validateTeamBuildSnapshot(rev2).ok, true);

    assert.equal(db.listBuildSnapshots(first.fleet.id).length, 2);
    assert.equal(db.getBuildSnapshot(first.fleet.id, { revision: 1 }).trigger, "provision");
    assert.equal(db.getBuildSnapshot(first.fleet.id, { revision: 1 }).members.length, 2);
  } finally {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("A2: validation names missing fields and undeclared external services; internal-only passes", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "team-build-snapshot-val-"));
  const db = createFleetDatabase({ file: path.join(dir, "fleets.db") });
  try {
    const out = await provisionFleetFromTemplate({
      packId: "pack-snap",
      version: "2.0.0",
      manifest: manifest(),
      ownerEmail: "owner@example.com",
      now: 1700000000000,
      deps: depsFor(db),
    });
    const valid = db.getBuildSnapshot(out.fleet.id);
    assert.equal(validateTeamBuildSnapshot(valid).ok, true);

    const clone = () => JSON.parse(JSON.stringify(valid));

    // Missing pack digest -> names references.pack.digest.
    const noPackDigest = clone();
    delete noPackDigest.references.pack.digest;
    const r1 = validateTeamBuildSnapshot(noPackDigest);
    assert.equal(r1.ok, false);
    assert.equal(r1.errors.some((e) => e.field === "references.pack.digest"), true, JSON.stringify(r1.errors));
    assert.match(r1.errors.map((e) => e.error).join(" "), /references\.pack\.digest/);

    // Missing team declaration key -> named, never silently omitted.
    const noBench = clone();
    delete noBench.declarations.bench;
    const r2 = validateTeamBuildSnapshot(noBench);
    assert.equal(r2.ok, false);
    assert.equal(r2.errors.some((e) => e.field === "declarations.bench"), true, JSON.stringify(r2.errors));

    // Bench declared but references.bench removed -> named.
    const noBenchRef = clone();
    noBenchRef.references.bench = null;
    const r3 = validateTeamBuildSnapshot(noBenchRef);
    assert.equal(r3.ok, false);
    assert.equal(r3.errors.some((e) => e.field === "references.bench"), true, JSON.stringify(r3.errors));

    // Missing member declaration key -> names member + field.
    const noMemberDecl = clone();
    delete noMemberDecl.members[0].declarations.memory;
    const r4 = validateTeamBuildSnapshot(noMemberDecl);
    assert.equal(r4.ok, false);
    assert.equal(r4.errors.some((e) => e.field === "members[0].declarations.memory"), true, JSON.stringify(r4.errors));
    assert.match(r4.errors.map((e) => e.error).join(" "), /memory/);

    // External undeclared service -> named by service id, not omitted.
    const external = clone();
    external.services.push({ id: "stripe-payments", kind: "webhook", origin: "external" });
    const r5 = validateTeamBuildSnapshot(external);
    assert.equal(r5.ok, false);
    const svcErr = r5.errors.find((e) => e.code === "snapshot_external_service_undeclared");
    assert.ok(svcErr, JSON.stringify(r5.errors));
    assert.equal(svcErr.service, "stripe-payments");
    assert.equal(svcErr.field, `services[${external.services.length - 1}].id`);
    assert.match(svcErr.error, /stripe-payments/);

    // Same external service explicitly declared -> passes.
    const declared = clone();
    declared.services.push({ id: "erp", kind: "connector", origin: "external", declared: true });
    assert.equal(validateTeamBuildSnapshot(declared).ok, true);

    // Missing buildChain -> named, never silently skipped.
    const noChain = clone();
    delete noChain.buildChain;
    const r6 = validateTeamBuildSnapshot(noChain);
    assert.equal(r6.ok, false);
    assert.equal(r6.errors.some((e) => e.field === "buildChain"), true, JSON.stringify(r6.errors));

    // External service referenced in buildChain.external without declaration -> named.
    const chainExternal = clone();
    chainExternal.buildChain.external.push({ id: "crm-saas", kind: "connector", origin: "external" });
    const r7 = validateTeamBuildSnapshot(chainExternal);
    assert.equal(r7.ok, false);
    const chainSvcErr = r7.errors.find((e) => e.code === "snapshot_external_service_undeclared");
    assert.ok(chainSvcErr, JSON.stringify(r7.errors));
    assert.equal(chainSvcErr.service, "crm-saas");
    assert.match(chainSvcErr.error, /crm-saas/);

    // Internal-only component list in buildChain passes (negative control).
    const chainInternal = clone();
    chainInternal.buildChain.components.push({ id: "local-store", kind: "internal" });
    assert.equal(validateTeamBuildSnapshot(chainInternal).ok, true);

    // Pristine snapshot (internal components only, no external services) passes.
    assert.equal(validateTeamBuildSnapshot(clone()).ok, true);

    // A snapshot with no services at all also passes (negative control).
    const noServices = clone();
    noServices.services = [];
    assert.equal(validateTeamBuildSnapshot(noServices).ok, true);
  } finally {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("A2 negative control: connector_bindings declaration is captured as a declared external service", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "team-build-snapshot-ext-"));
  const db = createFleetDatabase({ file: path.join(dir, "fleets.db") });
  try {
    const m = manifest({
      connector_bindings: [{ key: "erp-read", provider: "erp", operations: ["read"] }],
    });
    const out = await provisionFleetFromTemplate({
      packId: "pack-snap",
      version: "2.0.0",
      manifest: m,
      ownerEmail: "owner@example.com",
      now: 1700000000000,
      deps: depsFor(db),
    });
    assert.equal(out.ok, true);
    const snapshot = db.getBuildSnapshot(out.fleet.id);
    const erp = snapshot.services.find((s) => s.id === "erp");
    assert.ok(erp);
    assert.equal(erp.origin, "external");
    assert.equal(erp.declared, true);
    assert.equal(erp.bindingKey, "erp-read");
    assert.equal(validateTeamBuildSnapshot(snapshot).ok, true);
  } finally {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("A1: team-level memory/knowledge grants from fleet declarations are captured, not dropped", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "team-build-snapshot-grants-"));
  const db = createFleetDatabase({ file: path.join(dir, "fleets.db") });
  try {
    const grantManifest = {
      domain: ["ops"],
      fleet: {
        name: "Grant Team",
        memory: {
          grants: { stores: ["member", "fleet"], scopes: ["own", "shared"], writeAuthorities: ["private"] },
        },
        knowledge: { grants: [{ audience: "team-kb", permissions: ["read", "write"] }] },
        members: [
          {
            ref: "lead",
            title: "Lead",
            target: { kind: "existing-persona", id: "p1" },
            memory: {
              store: { home: "member" },
              read: { scope: "own" },
              write: { authority: "private" },
            },
            knowledge: { audience: "team-kb", permissions: ["read", "write"] },
            notification: { channel: "inbox", tier: "exceptions" },
            rbac: [{ action: "call", resource: "tool:memory_query" }],
          },
        ],
        rbac: {
          userPreferences: [{ action: "call", resource: "tool:memory_query" }],
          teamGrants: [{ action: "call", resource: "tool:*" }],
        },
      },
    };
    const out = await provisionFleetFromTemplate({
      packId: "pack-grant",
      version: "1.0.0",
      manifest: grantManifest,
      ownerEmail: "owner@example.com",
      now: 1700000000000,
      deps: {
        ...depsFor(db),
        channelAvailability: {
          websocket: { available: true, reason: null },
          sse: { available: true, reason: null },
          inbox: { available: true, reason: null },
          email: { available: true, reason: null },
          webhook: { available: true, reason: null },
        },
      },
    });
    assert.equal(out.ok, true);
    const snapshot = db.getBuildSnapshot(out.fleet.id);
    assert.ok(snapshot);
    assert.deepEqual(snapshot.declarations.memory.grants, {
      stores: ["member", "fleet"],
      scopes: ["own", "shared"],
      writeAuthorities: ["private"],
    });
    assert.deepEqual(snapshot.declarations.knowledge.grants, [
      { audience: "team-kb", permissions: ["read", "write"] },
    ]);
    assert.equal(snapshot.members.length, 1);
    const lead = snapshot.members[0];
    assert.deepEqual(lead.declarations.knowledge, { audience: "team-kb", permissions: ["read", "write"] });
    assert.equal(lead.declarations.notification.channel, "inbox");
    assert.equal(lead.declarations.notification.tier, "exceptions");
    assert.equal(lead.declarations.memory.store.home, "member");
    const validation = validateTeamBuildSnapshot(snapshot);
    assert.equal(validation.ok, true, JSON.stringify(validation.errors));
  } finally {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("A1: snapshot keeps persisted member knowledge/notification declarations when source manifest is unavailable", () => {
  const snapshot = buildTeamBuildSnapshot({
    fleet: {
      id: "fleet_fallback",
      name: "Fallback Team",
      knowledgeGrants: [{ audience: "team-kb", permissions: ["read"] }],
      memoryGrants: { stores: ["member"], scopes: ["own"] },
    },
    members: [
      {
        id: "m_knowledge",
        ref: "lead",
        title: "Lead",
        targetKind: "persona",
        targetId: "p1",
        knowledge: { audience: "team-kb", permissions: ["read"] },
        memory: { store: { home: "member" }, read: { scope: "own" }, write: { authority: "none" } },
        notification: { channel: "email", tier: "all" },
        rbac: { version: 1, permissions: [] },
      },
    ],
    manifest: null,
    now: 1700000000000,
  });
  assert.deepEqual(snapshot.declarations.knowledge.grants, [{ audience: "team-kb", permissions: ["read"] }]);
  assert.deepEqual(snapshot.declarations.memory.grants, { stores: ["member"], scopes: ["own"] });
  const lead = snapshot.members[0];
  assert.deepEqual(lead.declarations.knowledge, { audience: "team-kb", permissions: ["read"] });
  assert.deepEqual(lead.declarations.notification, { channel: "email", tier: "all" });
  assert.equal(lead.declarations.memory.store.home, "member");
  assert.deepEqual(lead.declarations.rbac, { version: 1, permissions: [] });
  const validation = validateTeamBuildSnapshot(snapshot);
  assert.equal(validation.ok, true, JSON.stringify(validation.errors));
});