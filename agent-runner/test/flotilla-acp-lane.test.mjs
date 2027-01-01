// acp.js flotilla lane: the durable, task-addressed journal behind the SAME ACP
// wire, one positive resume (same agent process) and three refusals (new agent
// process, agent without loadSession, missing identity).
// Run: node --test agent-runner/test/flotilla-acp-lane.test.mjs

import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { AcpHarnessAdapter } from "../harness/acp.js";
import { SessionResumeRequiredError, createSessionJournal, sessionKey } from "../flotilla/index.mjs";
import { createSqliteStore } from "../flotilla/store.mjs";

const FAKE = new URL("../../scripts/lib/dsh-contracts/fake-acp-agent.mjs", import.meta.url).pathname;
const ADDR = "platform|cell:0123456789abcdef|wave:alpha|task#9";
const KEY = sessionKey({ tenantId: "tenant-a", cellId: "0123456789abcdef", taskAddress: ADDR });

function harness({ mode = "normal", sessionJournal = null, env = {}, cwd, args = [] } = {}) {
  return new AcpHarnessAdapter({
    key: `flotilla-lane-${mode}`,
    spawnSpec: {
      command: process.execPath,
      args: [FAKE, `--mode=${mode}`, ...args],
      cwd,
      env: { ...process.env, FAKE_ACP_REPLY: "flotilla lane ok" },
      provider: "fake",
      model: "fake-model",
    },
    log: { log() {}, warn() {}, error() {} },
    sessionJournal,
    env,
  });
}

function workspace() {
  const dir = mkdtempSync(join(tmpdir(), "flotilla-acp-"));
  return {
    dir,
    cwd: dir,
    store: createSqliteStore({ file: join(dir, "flotilla.db") }),
    cleanup(store) {
      try { store?.close(); } catch { /* already closed */ }
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

test("legacy lane is untouched: no journal, no flotilla ref, turn works", async () => {
  const ws = workspace();
  const adapter = harness({ cwd: ws.cwd, env: { FLOTILLA_ENABLED: "0" } });
  try {
    assert.equal(adapter.capabilities().sessionLayer, "legacy");
    assert.equal(adapter.flotillaRef(), null);
    await adapter.start();
    const turn = await adapter.turn("ctx-legacy", "hello");
    assert.match(turn.text, /flotilla lane ok/);
    assert.equal(turn.resumed, "new");
  } finally {
    await adapter.stop().catch(() => {});
    ws.cleanup(ws.store);
  }
});

test("flotilla lane: the journal survives the in-memory map and resume actually resumes", async () => {
  const ws = workspace();
  const journal = createSessionJournal({ store: ws.store, key: KEY });
  const adapter = harness({ cwd: ws.cwd, sessionJournal: journal });
  try {
    assert.equal(adapter.capabilities().sessionLayer, "flotilla");
    assert.deepEqual(adapter.flotillaRef(), {
      sessionId: journal.flotillaSessionId,
      taskAddress: ADDR,
      tenantId: "tenant-a",
      cellId: "0123456789abcdef",
    });

    await adapter.start();
    const first = await adapter.turn("ctx-flotilla-1", "hello");
    assert.equal(first.resumed, "new");

    // The durable record exists and names the agent-side uuid.
    const stored = await ws.store.getSession(KEY);
    assert.equal(stored.acpSessionId, first.text ? stored.acpSessionId : null);
    assert.match(String(stored.acpSessionId), /^fake-session-\d+$/);
    assert.equal(stored.preferences.acpSessions["ctx-flotilla-1"], stored.acpSessionId);

    // Drop the in-memory map the way a process restart would (the local cwd
    // file is forgotten too), then ask for the same context again.
    const released = await adapter.releaseSession("ctx-flotilla-1");
    assert.equal(released.ok, true);
    const second = await adapter.turn("ctx-flotilla-1", "still there?");
    assert.equal(second.resumed, "resume", "the journal id must reach session/resume, not session/new");
    assert.match(second.text, /flotilla lane ok/);
  } finally {
    await adapter.stop().catch(() => {});
    ws.cleanup(ws.store);
  }
});

test("flotilla lane: a NEW agent process cannot resume → SessionResumeRequiredError, never a fresh session", async () => {
  const ws = workspace();
  const journal = createSessionJournal({ store: ws.store, key: KEY });
  const first = harness({ cwd: ws.cwd, sessionJournal: journal });
  try {
    await first.start();
    const turn = await first.turn("ctx-flotilla-1", "hello");
    assert.equal(turn.resumed, "new");
    const saved = (await ws.store.getSession(KEY)).acpSessionId;
    assert.ok(saved);
  } finally {
    await first.stop().catch(() => {});
  }

  // A second adapter = a second fake agent process: its in-memory session table
  // is empty, which is exactly what a worker restart looks like from the agent's
  // side when the agent does not persist sessions itself.
  const second = harness({ cwd: ws.cwd, sessionJournal: journal });
  try {
    await second.start();
    await assert.rejects(
      () => second.turn("ctx-flotilla-1", "resume me"),
      (e) => {
        assert.ok(e instanceof SessionResumeRequiredError, `expected SessionResumeRequiredError, got ${e?.name}: ${e?.message}`);
        assert.equal(e.reason, "resume_rejected");
        return true;
      },
    );
    // The refusal must not have replaced the saved conversation.
    const after = await ws.store.getSession(KEY);
    assert.match(String(after.acpSessionId), /^fake-session-\d+$/, "the journal keeps the original agent uuid");
  } finally {
    await second.stop().catch(() => {});
    ws.cleanup(ws.store);
  }
});

test("flotilla lane: an agent that does not advertise loadSession refuses instead of starting fresh", async () => {
  const ws = workspace();
  const journal = createSessionJournal({ store: ws.store, key: KEY });
  const first = harness({ cwd: ws.cwd, sessionJournal: journal });
  try {
    await first.start();
    await first.turn("ctx-flotilla-1", "hello");
  } finally {
    await first.stop().catch(() => {});
  }

  const noResume = harness({ mode: "noresume", cwd: ws.cwd, sessionJournal: journal });
  try {
    await noResume.start();
    assert.equal(noResume.capabilities().resume, true, "the adapter's claim stays honest: it refuses, it does not lie");
    await assert.rejects(
      () => noResume.turn("ctx-flotilla-1", "continue"),
      (e) => e instanceof SessionResumeRequiredError && e.reason === "agent_does_not_support_resume",
    );
  } finally {
    await noResume.stop().catch(() => {});
    ws.cleanup(ws.store);
  }
});

test("FLOTILLA_ENABLED=1 without an identity refuses at construction (no cwd-keyed session)", () => {
  const ws = workspace();
  try {
    assert.throws(
      () => harness({ cwd: ws.cwd, env: { FLOTILLA_ENABLED: "1", FLOTILLA_DB: join(ws.dir, "x.db") } }),
      (e) => e.code === "FLOTILLA_SESSION_IDENTITY_REQUIRED" && /will not key a session on cwd/.test(e.message),
    );
    assert.throws(
      () => harness({ cwd: ws.cwd, env: { FLOTILLA_ENABLED: "1" } }),
      (e) => e.code === "FLOTILLA_SESSION_IDENTITY_REQUIRED",
    );
  } finally {
    ws.cleanup(ws.store);
  }
});

test("FLOTILLA_ENABLED=1 with identity opens the store and reports the lane", async () => {
  const ws = workspace();
  const dbFile = join(ws.dir, "env-lane.db");
  const adapter = new AcpHarnessAdapter({
    key: "env-lane",
    spawnSpec: {
      command: process.execPath,
      args: [FAKE, "--mode=normal"],
      cwd: ws.cwd,
      env: { ...process.env, FAKE_ACP_REPLY: "env lane ok" },
      provider: "fake",
      model: "fake-model",
      flotilla: { tenantId: "tenant-env", cellId: "cell-env", taskAddress: ADDR },
    },
    log: { log() {}, warn() {}, error() {} },
    env: { FLOTILLA_ENABLED: "1", FLOTILLA_DB: dbFile },
  });
  try {
    assert.equal(adapter.capabilities().sessionLayer, "flotilla");
    const ref = adapter.flotillaRef();
    assert.equal(ref.tenantId, "tenant-env");
    assert.equal(ref.taskAddress, ADDR);
    await adapter.start();
    await adapter.turn("ctx-env", "hello");
    // The env-opened store is process-wide; read it back through its file.
    const reopened = createSqliteStore({ file: dbFile });
    const stored = await reopened.getSession(sessionKey({ tenantId: "tenant-env", cellId: "cell-env", taskAddress: ADDR }));
    assert.match(String(stored.acpSessionId), /^fake-session-\d+$/);
    reopened.close();
  } finally {
    await adapter.stop().catch(() => {});
    ws.cleanup(ws.store);
  }
});
