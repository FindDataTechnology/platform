#!/usr/bin/env node
// ── verifier probe: one real judge per spec Scenario ─────────────────────────
//
// Runs the change's own modules (store / lease-binding / adapter / binder)
// against REAL artifacts: SQLite files on disk, a separate OS process for the
// "other host" read, the real flotilla manifest, and the real acpx package.
// No fake store, no fake sqlite — the adapter runtime is the only injected piece
// and it is labelled as such (the production wiring is judged separately by
// `openAcpxRuntime` in the verdict note).
//
// USAGE  node openspec/changes/flotilla-multi-device-session-layer/notes/verify-probe.mjs
// OUTPUT one JSON line per scenario: {scenario, verdict, detail}

import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("../../../../", import.meta.url));
const MOD = (rel) => new URL(rel, `file://${ROOT}agent-runner/flotilla/`).href;

const {
  createSqliteStore,
  openSqlite,
  sessionKey,
  exportSession,
  importSession,
} = await import(MOD("store.mjs"));
const { createLeaseBinding } = await import(MOD("lease-binding.mjs"));
const { FlotillaAcpxAdapter, SessionResumeRequiredError } = await import(MOD("adapter.mjs"));
const { createTurnSessionBinder } = await import(MOD("index.mjs"));
const { loadFlotillaManifest, resolveProfile, profileArgvString, credentialEnvFor } = await import(MOD("manifest.mjs"));

const T0 = 1_767_000_000_000;
const out = (scenario, verdict, detail) => console.log(JSON.stringify({ scenario, verdict, detail }));

const tmp = mkdtempSync(join(tmpdir(), "flotilla-verify-"));
const dbHostA = join(tmp, "host-a.db");
const dbHostB = join(tmp, "host-b.db");
const dbIsolation = join(tmp, "isolation.db");

function openStore(file, now = () => T0) {
  return createSqliteStore({ file, now });
}

const KEY = sessionKey({
  tenantId: "tenant-a",
  cellId: "cell-1",
  taskAddress: "drive/flotilla-multi|neuron-1|run-41|turn-2",
});

try {
  // ── S1: the same task address resolves to the same record on another host ──
  {
    const storeA = openStore(dbHostA);
    const rec = {
      acpSessionId: "acp-host-a-777",
      acpxRecordId: "rec-host-a-777",
      leaseId: "lease-1",
      status: "active",
      eventLogPointer: join(tmp, "flotilla-events", "fl-s1.ndjson"),
      preferences: { mode: "code" },
      taskId: "bl-flotilla-multi-device-session-layer--verify",
    };
    const wrote = storeA.upsertSession(KEY, rec, 3);
    storeA.close();
    // host-B is a SEPARATE PROCESS opening the same file: real cross-process read.
    const child = `
      const { createSqliteStore, sessionKey } = await import(${JSON.stringify(MOD("store.mjs"))});
      const s = createSqliteStore({ file: ${JSON.stringify(dbHostA)} });
      const r = s.getSession(sessionKey(${JSON.stringify(KEY)}));
      console.log(JSON.stringify({ acpSessionId: r?.acpSessionId, acpxRecordId: r?.acpxRecordId, leaseVersion: r?.leaseVersion, eventLogPointer: r?.eventLogPointer }));
    `;
    const stdout = execFileSync(process.execPath, ["--input-type=module", "-e", child], { encoding: "utf8", timeout: 30_000 }).trim();
    const seen = JSON.parse(stdout);
    out("S1 same task address on host-B resolves to host-A's record", wrote.ok && seen.acpSessionId === "acp-host-a-777" ? "PASS" : "FAIL", { wrote: wrote.ok, hostBSeen: seen, pidSeparated: true });
  }

  // ── S2: two tenants with the same task address never see each other ───────
  {
    const store = openStore(dbIsolation);
    const kA = sessionKey({ tenantId: "tenant-a", cellId: "cell-1", taskAddress: KEY.taskAddress });
    const kB = sessionKey({ tenantId: "tenant-b", cellId: "cell-1", taskAddress: KEY.taskAddress });
    store.upsertSession(kA, { acpSessionId: "acp-tenant-a", status: "active" }, 1);
    store.upsertSession(kB, { acpSessionId: "acp-tenant-b", status: "active" }, 1);
    const a = store.getSession(kA);
    const b = store.getSession(kB);
    const listA = store.listSessions("tenant-a");
    const listB = store.listSessions("tenant-b");
    store.close();
    const ok = a?.acpSessionId === "acp-tenant-a" && b?.acpSessionId === "acp-tenant-b" && listA.length === 1 && listB.length === 1;
    out("S2 two tenants sharing a task address are isolated", ok ? "PASS" : "FAIL", { tenantA: a?.acpSessionId, tenantB: b?.acpSessionId, listALen: listA.length, listBLen: listB.length });
  }

  // ── S3: lease expiry flips the session to interrupted, keeps resumables ───
  {
    const store = openStore(dbHostA);
    const lease = createLeaseBinding(store, { now: () => T0, host: "host-a" });
    const bound = await lease.bindSessionToLease(KEY, { leaseId: "lease-2", leaseVersion: 5, record: { acpSessionId: "acp-keep-me", acpxRecordId: "rec-keep-me", eventLogPointer: join(tmp, "flotilla-events", "fl-s3.ndjson") } });
    const expired = await lease.onLeaseExpired(KEY, { leaseId: "lease-2" });
    const rec = await store.getSession(KEY);
    store.close();
    const ok = bound.ok && expired.ok && rec.status === "interrupted" && rec.acpSessionId === "acp-keep-me" && Boolean(rec.eventLogPointer);
    out("S3 lease expiry => status interrupted, acp_session_id + event log kept", ok ? "PASS" : "FAIL", { status: rec?.status, acpSessionId: rec?.acpSessionId, eventLogPointer: rec?.eventLogPointer });
  }

  // ── S4: takeover on host-B => resumed + resume plan; adapter issues resume ─
  {
    const storeB = openStore(dbHostA);
    const leaseB = createLeaseBinding(storeB, { now: () => T0 + 60_000, host: "host-b" });
    const takeover = await leaseB.bindSessionToLease(KEY, { leaseId: "lease-3", leaseVersion: 6, record: { preferences: { mode: "code", model: "m-1" } } });
    const manifest = loadFlotillaManifest();
    const calls = [];
    const fakeRuntime = {
      createSession: async () => ({ sessionId: "rt-1", recordId: "rec-1", acpSessionId: "acp-1" }),
      sendPrompt: async () => ({ stopReason: "end_turn" }),
      cancel: async () => ({}),
      setMode: async (sid, m) => { calls.push(["setMode", sid, m]); return {}; },
      setConfig: async (sid, k, v) => { calls.push(["setConfig", sid, k, v]); return {}; },
      probe: async () => ({ ok: true }),
      subscribe: () => () => {},
      resumeSession: async (sid, args) => { calls.push(["resumeSession", sid, args]); return { ok: true }; },
    };
    const adapter = new FlotillaAcpxAdapter({ runtime: fakeRuntime, manifest, log: { warn() {} }, env: {}, store: storeB, key: KEY });
    const plan = takeover.resumePlan;
    let resumed = null;
    let err = null;
    try {
      resumed = await adapter.resume(plan?.sessionId ?? takeover.record.flotillaSessionId, { acpSessionId: plan?.acpSessionId, preferences: plan?.preferences ?? {} });
    } catch (e) {
      err = `${e.name}: ${e.message}`;
    }
    storeB.close();
    const resumeCall = calls.find((c) => c[0] === "resumeSession");
    const ok = takeover.ok && takeover.resumed === true && plan?.acpSessionId === "acp-keep-me" && resumed?.resumed === true && resumeCall?.[2]?.acpSessionId === "acp-keep-me";
    out("S4 takeover => resumed + adapter sends session/resume with the saved id", ok ? "PASS" : "FAIL", {
      takeoverResumed: takeover.resumed, plan, adapterResumed: resumed, resumeCall: resumeCall ?? null, replayed: resumed?.replayed ?? null, err,
      caveat: "adapter runtime here is an injected fake; the production acpx wiring is judged by `openAcpxRuntime` separately (see verdict note)",
    });
  }

  // ── S5: agent cannot resume => SessionResumeRequiredError, no silent new ──
  {
    const manifest = loadFlotillaManifest();
    const base = {
      createSession: async () => ({ sessionId: "rt-2" }),
      sendPrompt: async () => ({}), cancel: async () => ({}), setMode: async () => ({}),
      setConfig: async () => ({}), probe: async () => ({ ok: true }), subscribe: () => () => {},
    };
    const without = new FlotillaAcpxAdapter({ runtime: { ...base }, manifest, log: { warn() {} }, env: {} });
    let noResume = null;
    try { await without.resume("fl-x", { acpSessionId: "acp-x" }); } catch (e) { noResume = e; }
    const rejected = new FlotillaAcpxAdapter({ runtime: { ...base, resumeSession: async () => { throw new Error("session not found on agent"); } }, manifest, log: { warn() {} }, env: {} });
    let resumeRejected = null;
    try { await rejected.resume("fl-x", { acpSessionId: "acp-x" }); } catch (e) { resumeRejected = e; }
    const ok = noResume instanceof SessionResumeRequiredError && noResume.reason === "runtime_has_no_resume"
      && resumeRejected instanceof SessionResumeRequiredError && resumeRejected.reason === "resume_rejected";
    out("S5 resume impossible => SessionResumeRequiredError (runtime_has_no_resume / resume_rejected)", ok ? "PASS" : "FAIL", {
      noResume: noResume ? { name: noResume.name, code: noResume.code, reason: noResume.reason } : null,
      rejected: resumeRejected ? { name: resumeRejected.name, code: resumeRejected.code, reason: resumeRejected.reason, message: resumeRejected.message } : null,
    });
  }

  // ── S6: late heartbeat at a lower lease version is refused ────────────────
  {
    const store = openStore(dbHostB);
    store.upsertSession(KEY, { acpSessionId: "acp-v5", status: "active" }, 5);
    const late = store.upsertSession(KEY, { acpSessionId: "acp-v4-late-heartbeat", status: "active" }, 4);
    const after = store.getSession(KEY);
    store.close();
    const ok = late.ok === false && late.code === "stale_owner" && after.acpSessionId === "acp-v5" && after.leaseVersion === 5;
    out("S6 stale-owner write (v4 vs record v5) refused, record not overwritten", ok ? "PASS" : "FAIL", { lateWrite: late, recordAfter: { acpSessionId: after?.acpSessionId, leaseVersion: after?.leaseVersion } });
  }

  // ── S7: a normal renewal at v6 passes and advances the record ─────────────
  {
    const store = openStore(dbHostB);
    store.upsertSession(KEY, { acpSessionId: "acp-v6", status: "active" }, 6);
    const rec = store.getSession(KEY);
    store.close();
    out("S7 renewal at v6 passes and the record advances", rec?.leaseVersion === 6 ? "PASS" : "FAIL", { leaseVersion: rec?.leaseVersion });
  }

  // ── S8: export on host-A, import on host-B, resume carries the id ────────
  {
    const A = openStore(dbHostA);
    const exported = await exportSession(A, KEY);
    A.close();
    const B = openStore(dbHostB);
    const importedKey = sessionKey({ tenantId: "tenant-a", cellId: "cell-1", taskAddress: "drive/flotilla-multi|neuron-2|run-9|turn-1" });
    const imported = await importSession(B, exported.archive, importedKey);
    const manifest = loadFlotillaManifest();
    const calls = [];
    const rt = {
      createSession: async () => ({ sessionId: "rt-3" }), sendPrompt: async () => ({}), cancel: async () => ({}),
      setMode: async () => ({}), setConfig: async () => ({}), probe: async () => ({ ok: true }), subscribe: () => () => {},
      resumeSession: async (sid, args) => { calls.push(args); return {}; },
    };
    const adapter = new FlotillaAcpxAdapter({ runtime: rt, manifest, log: { warn() {} }, env: {}, store: B, key: importedKey });
    const resumed = await adapter.resume(importedKey ? imported.record.flotillaSessionId : "x", { acpSessionId: imported.record.acpSessionId });
    B.close();
    const ok = exported.ok === true && imported?.ok === true && calls[0]?.acpSessionId === imported.record.acpSessionId;
    out("S8 export -> import on another store -> resume carries the imported acp_session_id", ok ? "PASS" : "FAIL", {
      importedAcpSessionId: imported?.record?.acpSessionId, resumeArgs: calls[0] ?? null, resumed,
      caveat: "import + adapter resume are real; `session/resume` succeeding against a live agent is NOT proven (production wiring fails, see note)",
    });
  }

  // ── S9 evidence: pin values in both declared places ──────────────────────
  {
    const manifest = loadFlotillaManifest();
    const { readFileSync } = await import("node:fs");
    const yaml = readFileSync(join(ROOT, "openspec/changes/flotilla-multi-device-session-layer/.openspec.yaml"), "utf8");
    const m = yaml.match(/acpx_version:\s*"?([0-9.]+)"?/);
    const yamlPin = m ? m[1] : null;
    const conformance = manifest.acpx?.conformance ?? null;
    out("S9/R5 acpx pin declared in flotilla-manifest.json and .openspec.yaml", manifest.acpx?.version === yamlPin ? "PASS" : "FAIL", {
      manifestPin: manifest.acpx?.version ?? null, openspecYamlPin: yamlPin, conformanceRecord: conformance,
      caveat: "the upgrade gate only validates the conformance RECORD; this run did not execute the upstream suite",
    });
  }

  // ── T4: doubao (not an acpx builtin) is registered in the extension table ─
  {
    const manifest = loadFlotillaManifest();
    const doubao = resolveProfile(manifest, "doubao");
    const cred = credentialEnvFor(manifest, "doubao", {});
    const acpxReg = await import(new URL("../../../../node_modules/acpx/dist/agent-registry.js", import.meta.url).href);
    const builtins = acpxReg.listBuiltInAgents ? acpxReg.listBuiltInAgents() : [];
    const names = (Array.isArray(builtins) ? builtins : []).map((b) => (typeof b === "string" ? b : b?.name));
    out("T4 flotilla:doubao is an extension-table profile (not an acpx builtin)", profileArgvString(manifest, "doubao") === "doubao acp serve" && !names.includes("doubao") ? "PASS" : "FAIL", {
      argv: doubao?.argv ?? null, argvString: profileArgvString(manifest, "doubao"), builtin: doubao?.builtin ?? null,
      credentialEnv: doubao?.credentialEnv ?? null, credentialInjected: Object.keys(cred?.injected ?? {}), acpxBuiltinCount: names.length, doubaoIsBuiltin: names.includes("doubao"),
    });
  }

  // ── T2a: the REAL ledger task cannot address a session ───────────────────
  {
    const ledger = await import(new URL("../../../../lib/wave-ledger.js", import.meta.url).href);
    ledger.configureWaveLedgerDb(process.env.TIDE_DB ?? join(process.env.HOME ?? "", ".facet", "tide.db"));
    const t = ledger.getTask("bl-flotilla-multi-device-session-layer--verify");
    const { sessionKeyForTask } = await import(MOD("index.mjs"));
    const keyed = sessionKeyForTask(t, { tenantId: "tenant-a", cellId: "cell-1", env: {} });
    const fields = t ? Object.keys(t).sort() : [];
    out("T2a real ledger task carries no four-segment address => binder refuses (no_task_address)", keyed.ok ? "PASS" : "FAIL", {
      taskFields: fields,
      hasTurnRef: fields.includes("turnRef"), hasDriver: fields.includes("driver"), hasRunId: fields.includes("runId"), hasTurnId: fields.includes("turnId"),
      keyed: { ok: keyed.ok, code: keyed.code ?? null, error: keyed.error ?? null },
      why: "worker-slots.js:314 把该形状直接交给 binder.begin；rowToTask 不带地址字段，task-engine 的任务对象也不带（grep turnRef task-engine.js => 0）",
    });
  }

  // ── T2b: even WITH an address, the pool's record has no acpx/ACP ids ─────
  {
    const store = openStore(join(tmp, "turn.db"));
    const binder = createTurnSessionBinder({ store, now: () => T0, host: "host-a", env: { FLOTILLA_TENANT_ID: "tenant-a", FLOTILLA_CELL_ID: "cell-1" } });
    const task = {
      id: "bl-flotilla-multi-device-session-layer--verify",
      attempt: 2,
      heartbeatAt: T0,
      turnRef: "drive/flotilla-multi|neuron-1|run-41|turn-2",
      runCwd: ROOT,
      changeId: "flotilla-multi-device-session-layer",
      waveId: "backlog-1797085208001-kc2shi",
    };
    const bound = await binder.begin(task, { tenantId: "tenant-a", cellId: "cell-1" });
    const settled = await binder.settle(bound, { ok: true });
    store.close();
    const ev = bound.evidence ?? null;
    out("T2b pool turn evidence: flotilla id present, acpx record / ACP session null", ev?.sessionId && !ev?.acpxRecordId && !ev?.acpSessionId ? "FAIL" : "PASS", {
      boundOk: bound.ok, evidence: ev, settleStatus: settled?.status ?? null,
      why: "spec 要求回合记录带 flotilla session id + acpx record id + ACP session id；生产 binder 以 adapter:null 构造（index.mjs:252），后两者恒为 null",
    });
  }
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
