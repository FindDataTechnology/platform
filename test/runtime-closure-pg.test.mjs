// Runtime closure tests (round 2):
//   · sandbox boundary → real env filtering + OS sandbox write confinement
//   · capability ledger → runtime assembly enforcement + auto reuse events
//   · runtime lifecycle → per-attempt audit, checkpoint, idempotent replay,
//     same-session lease contention → deterministic fork lane
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import {
  compileSandboxPolicy,
  filterSandboxEnv,
  buildSandboxSpawnSpec,
  resolveSrtCliPath,
  srtOsSandboxAvailable,
} from "../lib/runtime-sandbox.js";
import {
  capabilityAtomsFromManifest,
  validateCapabilityDeclarations,
  resolveCapabilitySet,
} from "../packages/facet-kernel/src/capability-assembly.js";
import {
  buildRuntimeAssembly,
  verifyRuntimeAssembly,
  runtimeAssemblySummary,
} from "../lib/capability-runtime.js";
import { createHarnessLayerStore } from "../lib/harness-layer-store.js";
import { openWorkHarnessSession } from "../facet/cli/work-session.mjs";

const PG_READY = Boolean(process.env.TIDE_ALLOW_PG_IN_TESTS || process.env.FACET_NARRATIVE_DATABASE_URL);

test("sandbox policy: secrets by reference filters ambient credentials, keeps safe + declared keys", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "facet-sbx-policy-"));
  const policy = compileSandboxPolicy(
    { workspaceWrites: "task-cwd-only", hostWrites: "forbidden", secrets: "by-reference", secretRefs: ["DECLARED_TOKEN"] },
    { cwd: dir, platform: "linux", allowOsSandbox: false },
  );
  const filtered = filterSandboxEnv(
    {
      PATH: "/usr/bin",
      HOME: "/Users/tester",
      GITHUB_TOKEN: "ambient-leak",
      AWS_SECRET_ACCESS_KEY: "ambient-leak",
      DECLARED_TOKEN: "explicit-ok",
      SOME_RANDOM_FLAG: "kept",
    },
    { explicitEnv: { PROVIDER_API_KEY: "provider-ok" }, policy },
  );
  assert.equal(filtered.PATH, "/usr/bin");
  assert.equal(filtered.HOME, "/Users/tester");
  assert.equal(filtered.GITHUB_TOKEN, undefined);
  assert.equal(filtered.AWS_SECRET_ACCESS_KEY, undefined);
  assert.equal(filtered.DECLARED_TOKEN, "explicit-ok");
  assert.equal(filtered.PROVIDER_API_KEY, "provider-ok");
  assert.equal(filtered.SOME_RANDOM_FLAG, "kept");
});

test("sandbox policy: host writes outside task cwd are denied by srt", { skip: process.platform === "win32" || !srtOsSandboxAvailable() }, () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "facet-sbx-os-"));
  const ws = path.join(root, "ws");
  // A sibling under os.tmpdir would itself be inside the sandbox's temp
  // allowlist; use a scratch dir directly under HOME (not one of the allowed
  // agent-state subdirs) to prove host-write confinement.
  const denied = fs.mkdtempSync(path.join(os.homedir(), "facet-sbx-denied-"));
  fs.mkdirSync(ws);
  const script = `echo ok > ${JSON.stringify(path.join(ws, "ok.txt"))}; echo no > ${JSON.stringify(path.join(denied, "no.txt"))}`;
  const spec = buildSandboxSpawnSpec({
    command: "/bin/sh",
    args: ["-c", script],
    env: { PATH: "/usr/bin:/bin", HOME: os.homedir() },
    cwd: ws,
    boundary: { workspaceWrites: "task-cwd-only", hostWrites: "forbidden", secrets: "by-reference" },
  });
  assert.equal(spec.command, process.execPath);
  assert.equal(spec.args[0], resolveSrtCliPath());
  assert.equal(spec.enforcement.workspaceWrites, "os-sandbox");
  assert.equal(spec.enforcement.hostWrites, "os-sandbox");
  const r = spawnSync(spec.command, spec.args, { cwd: ws, env: spec.env, encoding: "utf8" });
  try {
    assert.notEqual(r.status, 0, `outside write must fail (stdout=${r.stdout} stderr=${r.stderr})`);
    assert.equal(fs.existsSync(path.join(ws, "ok.txt")), true, "inside-cwd write must succeed");
    assert.equal(fs.existsSync(path.join(denied, "no.txt")), false, "outside-cwd write must be denied");
  } finally {
    fs.rmSync(denied, { recursive: true, force: true });
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("runtime sandbox boundary: cwd escaping workspaceRoot fails closed", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "facet-sbx-root-"));
  const ws = path.join(root, "root");
  const outside = path.join(root, "outside");
  fs.mkdirSync(ws);
  fs.mkdirSync(outside);
  assert.throws(
    () => buildSandboxSpawnSpec({
      command: "/bin/sh",
      args: [],
      cwd: outside,
      boundary: { workspaceWrites: "task-cwd-only", hostWrites: "forbidden", workspaceRoot: ws },
      allowOsSandbox: false,
    }),
    (err) => err?.code === "SANDBOX_CWD_ESCAPE",
  );
});

test("capability ledger: manifest ledgerId survives capability-set snapshot and runtime assembly enforces ready", { skip: !PG_READY }, async () => {
  const env = { ...process.env, TIDE_ALLOW_PG_IN_TESTS: "1" };
  const store = createHarnessLayerStore({ env });
  await store.ensureSchema();
  const stamp = `${Date.now().toString(36)}${Math.floor(Math.random() * 1e4).toString(36)}`;
  const tenantId = `test-runtime-${stamp}`;
  const projectId = "proj-closure";
  const ledgerId = `cap.test.ledger.${stamp}`;
  try {
    const cap = await store.upsertCapability({
      id: ledgerId,
      name: "ledger closed-loop capability",
      kind: "skill",
      status: "ready",
      contract: "skill must be bound to ready ledger capability",
      owner: "test",
      version: "1.2.0",
      sourceRefs: ["test/runtime-closure-pg.test.mjs"],
      tests: ["node --test test/runtime-closure-pg.test.mjs"],
      tenantId,
    });
    assert.equal(cap.status, "ready");
    const manifest = {
      id: "pack-closure",
      skills: [{ name: "skill-a", description: "skill a" }],
      capabilities: [{ id: "skill-a", kind: "skill", ref: "skill-a", ledgerId }],
    };
    assert.deepEqual(validateCapabilityDeclarations(manifest.capabilities, { manifest }), []);
    const atoms = capabilityAtomsFromManifest(manifest, { packId: "pack-closure" });
    assert.equal(atoms[0].ledgerId, ledgerId);
    const capabilitySet = resolveCapabilitySet({
      goal: "run skill a",
      required: ["pack-closure:skill-a"],
      catalog: atoms,
      permissions: [],
    });
    assert.equal(capabilitySet.selected[0].ledgerId, ledgerId);
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "facet-ledger-"));
    const assembly = buildRuntimeAssembly({
      goal: "run skill a",
      capabilitySet,
      ledgerCapabilities: [cap],
      requireLedgerReady: true,
      session: { key: "goal:ledger-closure" },
      sandbox: { cwd: dir, hostWrites: "forbidden", secrets: "by-reference" },
      tenantId,
      projectId,
      changeId: "change-runtime-closure",
    });
    assert.equal(assembly.persistentLayers.capability.ledger.checked, true);
    assert.equal(assembly.persistentLayers.capability.ledger.required, true);
    assert.equal(assembly.persistentLayers.capability.ledger.bound, 1);
    assert.equal(assembly.persistentLayers.capability.ledger.unbound.length, 0);
    assert.equal(assembly.persistentLayers.capability.ledger.bindings[0].ledgerId, ledgerId);
    assert.equal(verifyRuntimeAssembly(assembly).ok, true);
    assert.equal(runtimeAssemblySummary(assembly).ledger.bound, 1);
    const saved = await store.saveRuntimeAssembly(assembly, { tenantId, projectId });
    assert.equal(saved.assemblyId, assembly.assemblyId);
    const events = await store.listCapabilityReuseEvents({ capabilityId: ledgerId });
    assert.ok(events.some((ev) => ev.evidenceRef === `runtime-assembly:${assembly.assemblyId}` && ev.outcome === "reused"), "saving a ledger-bound assembly records a deterministic reuse event");
    // Saving again is idempotent (same evidenceRef → one event).
    await store.saveRuntimeAssembly(assembly, { tenantId, projectId });
    const events2 = await store.listCapabilityReuseEvents({ capabilityId: ledgerId });
    assert.equal(events2.length, events.length);

    // Not-ready ledger binding fails closed.
    assert.throws(
      () => buildRuntimeAssembly({
        goal: "run skill a",
        capabilitySet,
        ledgerCapabilities: [{ ...cap, status: "draft" }],
        requireLedgerReady: true,
      }),
      (err) => err?.code === "RUNTIME_CAPABILITY_NOT_READY",
    );
    // Unbound required atom fails closed.
    assert.throws(
      () => buildRuntimeAssembly({
        goal: "run skill a",
        capabilitySet,
        ledgerCapabilities: [],
        requireLedgerReady: true,
      }),
      (err) => err?.code === "RUNTIME_CAPABILITY_NOT_BOUND",
    );
    // Ledger checked without required mode records unbound atom but allows legacy snapshots.
    const loose = buildRuntimeAssembly({
      goal: "run skill a",
      capabilitySet: resolveCapabilitySet({
        goal: "run skill a",
        required: ["pack-closure:skill-a"],
        catalog: [{ id: "pack-closure:skill-a", kind: "skill", ref: "skill-a", summary: "legacy" }],
      }),
      ledgerCapabilities: [],
      requireLedgerReady: false,
    });
    assert.equal(loose.persistentLayers.capability.ledger.unbound.length, 1);
    assert.equal(verifyRuntimeAssembly(loose).ok, true);
  } finally {
    await store.close();
  }
});

test("runtime lifecycle: per-attempt audit, checkpoint, idempotent replay and fork lane on lease contention", { skip: !PG_READY }, async () => {
  const env = { ...process.env, TIDE_ALLOW_PG_IN_TESTS: "1" };
  const store = createHarnessLayerStore({ env });
  await store.ensureSchema();
  const stamp = `${Date.now().toString(36)}${Math.floor(Math.random() * 1e4).toString(36)}`;
  const tenantId = `test-runtime-life-${stamp}`;
  const projectId = "proj-life";
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "facet-runtime-life-"));
  const sessionKey = `goal:life-${stamp}`;
  const baseEnv = {
    ...process.env,
    FACET_WORK_ACP_SPEC: JSON.stringify({ command: process.execPath, args: ["-e", "process.exit(0)"], harness: "acp", cwd: dir }),
    FACET_WORK_MEMORY_CONTEXT: "0",
    FACET_WORK_CAPSET_CONTEXT: "0",
    FACET_RUNTIME_AUDIT: "1",
    FACET_SANDBOX_OS: "0",
  };
  delete baseEnv.FACET_NARRATIVE_DATABASE_URL;
  delete baseEnv.TIDE_PG_HOST;
  delete baseEnv.TIDE_PG_URL;
  const catalog = [{ id: "pack:tool-a", kind: "tool", ref: "verify-cli", summary: "auto audit tool", roles: ["worker"], triggers: ["audit"], permissions: [] }];
  const makeTask = (id) => ({
    id,
    card: {
      schema: "run-card/1",
      id,
      title: `life ${id}`,
      input: { prompt: "do the thing", cwd: dir, sessionKey, tenantId, projectId, harnessRetry: { maxAttempts: 2, baseDelayMs: 1, maxDelayMs: 5 } },
      capabilitySet: resolveCapabilitySet({ goal: "auto audit goal", role: "worker", catalog, permissions: [] }),
      allowed_harnesses: ["acp"],
    },
  });
  let turnCalls = 0;
  let stopCalls = 0;
  const acp = {
    openAcpSession: async ({ sessionId, work, sandbox }) => {
      assert.equal(work, dir);
      assert.ok(sandbox && sandbox.boundary, "sandbox boundary is passed to the ACP host");
      return {
        session: {
          async turn() {
            turnCalls += 1;
            return { text: `done:${turnCalls}`, stopReason: "end_turn", resumed: "new" };
          },
          async stop() { stopCalls += 1; },
        },
        agent: { harness: "acp" },
        sessionId,
        sandboxEnforcement: { backend: "test-policy", workspaceWrites: "process-cwd", hostWrites: "policy-only", secrets: "env-allowlist", network: "declared-allowlist-audit-only" },
      };
    },
  };
  try {
    const task1 = makeTask(`task-${stamp}-1`);
    const opened1 = await openWorkHarnessSession(task1, { env: baseEnv, cwd: dir, harnessLayerStore: store, acp });
    assert.equal(opened1.sessionLane, "base");
    assert.equal(opened1.runtimeAudit.attempt, 1);
    assert.equal(opened1.runtimeAudit.sandboxEnforcement.backend, "test-policy");
    let result1;
    try {
      result1 = await opened1.session.turn("do the thing", { taskId: task1.id });
    } finally {
      await opened1.session.stop();
    }
    assert.equal(result1.text, "done:1");
    assert.equal(result1.runtimeAudit.checkpointSaved, true);
    assert.equal(turnCalls, 1);
    let execs = await store.listRuntimeExecutions({ tenantId, projectId, sessionKey });
    assert.equal(execs.length, 1);
    assert.equal(execs[0].status, "succeeded");
    assert.equal(execs[0].attempt, 1);
    assert.equal(execs[0].assemblyId, opened1.runtimeAssembly.assemblyId);
    assert.equal(execs[0].harness, "acp");
    let ckpts = await store.listRuntimeCheckpoints({ tenantId, projectId, sessionKey });
    assert.equal(ckpts.length, 1);
    assert.match(ckpts[0].summary, /done:1/);
    let turns = await store.listRuntimeTurns({ tenantId, projectId, sessionKey });
    assert.equal(turns.length, 1);
    assert.equal(turns[0].status, "completed");
    assert.equal((await store.listRuntimeLeases({ tenantId, sessionKey })).length, 0);

    // Same task + same prompt again → idempotent replay, no second ACP turn.
    const openedReplay = await openWorkHarnessSession(task1, { env: baseEnv, cwd: dir, harnessLayerStore: store, acp });
    let replay;
    try {
      replay = await openedReplay.session.turn("do the thing", { taskId: task1.id });
    } finally {
      await openedReplay.session.stop();
    }
    assert.equal(replay.idempotentReplay, true);
    assert.equal(replay.resumed, "idempotent-replay");
    assert.equal(replay.text, "done:1");
    assert.equal(turnCalls, 1, "completed turn must not re-execute side effects");
    execs = await store.listRuntimeExecutions({ tenantId, projectId, sessionKey });
    assert.ok(execs.some((e) => e.status === "idempotent_replay"));
    assert.ok(replay.runtimeAudit && replay.runtimeAudit.idempotentReplay === true);

    // Lease contention: hold base lane with task A, task B forks deterministically.
    const taskA = makeTask(`task-${stamp}-A`);
    const taskB = makeTask(`task-${stamp}-B`);
    const openedA = await openWorkHarnessSession(taskA, { env: baseEnv, cwd: dir, harnessLayerStore: store, acp });
    assert.equal(openedA.sessionLane, "base");
    const openedB = await openWorkHarnessSession(taskB, { env: baseEnv, cwd: dir, harnessLayerStore: store, acp });
    try {
      assert.equal(openedB.sessionLane, "fork");
      assert.match(openedB.sessionKey, /#lane-[0-9a-f]{8}$/);
      assert.equal(openedB.lease.lane, "fork");
      assert.ok(openedB.lease.contendedBy, "fork names the base lease holder");
      const bRes = await openedB.session.turn("do the thing", { taskId: taskB.id });
      assert.equal(bRes.text, "done:2");
      assert.equal(turnCalls, 2);
    } finally {
      await openedB.session.stop();
      await openedA.session.stop();
    }
    assert.equal(stopCalls, 4);
    assert.equal((await store.listRuntimeLeases({ tenantId })).length, 0);
  } finally {
    await store.close();
  }
});