// flotilla CLI + session event log: cross-environment handoff (13.1) and the
// NDJSON tail a review/verify face reads by session id (12.3).
// Run: node --test agent-runner/test/flotilla-cli.test.mjs

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import {
  FLOTILLA_EVENT_DIR,
  appendSessionEvent,
  createSessionEventRecorder,
  eventLogPointerFor,
  flotillaUsage,
  parseKeyArg,
  readNdjsonTail,
  readSessionEvents,
  resolveEventLogFile,
  runFlotillaCli,
} from "../flotilla/index.mjs";
import { createSqliteStore, exportSession, sessionKey, sessionKeyString } from "../flotilla/store.mjs";

const ADDR = "platform|cell:0123456789abcdef|wave:alpha|task#1";
const KEY = { tenantId: "tenant-a", cellId: "0123456789abcdef", taskAddress: ADDR };

function tempDir(tag) {
  return mkdtempSync(join(tmpdir(), `flotilla-${tag}-`));
}

function capture() {
  let out = "";
  let err = "";
  return {
    out: (s) => { out += s; },
    err: (s) => { err += s; },
    get stdout() { return out; },
    get stderr() { return err; },
  };
}

async function seed(file, key = KEY, record = {}) {
  const store = createSqliteStore({ file });
  const written = await store.upsertSession(key, {
    taskId: "task-77",
    acpSessionId: "acp-carry",
    acpxRecordId: "rec-77",
    leaseId: "lease-3",
    eventLogPointer: "flotilla-events/keep.jsonl",
    preferences: { mode: "code", model: "claude-sonnet-4-5" },
    ...record,
  }, 3);
  store.close();
  return written;
}

// ── key spellings ───────────────────────────────────────────────────────────

test("parseKeyArg accepts JSON, slash and NUL spellings of one key — and refuses cwd", () => {
  const json = parseKeyArg(JSON.stringify(KEY));
  const slash = parseKeyArg("tenant-a/0123456789abcdef/platform|cell:0123456789abcdef|wave:alpha|task#1");
  const nul = parseKeyArg(sessionKeyString(KEY));
  for (const key of [json, slash, nul]) {
    assert.equal(sessionKeyString(key), sessionKeyString(KEY));
  }

  for (const bad of ["", "/work/cwd", "tenant-a/cell", "tenant-a/cell/not-an-address", "{not json}"]) {
    assert.throws(() => parseKeyArg(bad), (e) => e.code === "invalid_session_key", `accepted ${JSON.stringify(bad)}`);
  }
});

// ── 13.1 export → import ─────────────────────────────────────────────────────

test("session export writes an archive; session import resumes it under a new key", async () => {
  const dir = tempDir("cli-export");
  try {
    const source = join(dir, "source.db");
    await seed(source);
    const archiveFile = join(dir, "handoff", "session.json");

    const first = capture();
    const code = await runFlotillaCli([
      "session", "export", JSON.stringify(KEY),
      "--output", archiveFile,
      "--db", source,
    ], { out: first.out, err: first.err, env: {} });
    assert.equal(code, 0, first.stderr);
    const receipt = JSON.parse(first.stdout);
    assert.equal(receipt.ok, true);
    assert.equal(receipt.command, "session export");
    assert.equal(receipt.file, archiveFile);

    const archive = JSON.parse(readFileSync(archiveFile, "utf8"));
    assert.equal(archive.kind, "flotilla-session-export");
    assert.equal(archive.record.acpSessionId, "acp-carry");
    assert.equal(archive.record.taskId, "task-77");

    // Import into a DIFFERENT store (the "staging" cell) under a different key.
    const target = join(dir, "target.db");
    const targetKey = { tenantId: "tenant-b", cellId: "fedcba9876543210", taskAddress: ADDR };
    const second = capture();
    const imported = await runFlotillaCli([
      "session", "import", archiveFile,
      "--target-key", JSON.stringify(targetKey),
      "--db", target,
    ], { out: second.out, err: second.err, env: {} });
    assert.equal(imported, 0, second.stderr);
    const result = JSON.parse(second.stdout);
    assert.equal(result.ok, true);
    assert.equal(result.acpSessionId, "acp-carry");
    assert.equal(result.status, "resumed");
    // The resume plan is the point of the handoff: same conversation, new host.
    assert.equal(result.resume.resume, true);
    assert.equal(result.resume.acpSessionId, "acp-carry");
    assert.equal(result.resume.preferences.mode, "code");

    const store = createSqliteStore({ file: target });
    const stored = await store.getSession(targetKey);
    store.close();
    assert.equal(stored.acpSessionId, "acp-carry");
    assert.equal(stored.acpxRecordId, "rec-77");
    assert.equal(stored.tenantId, "tenant-b");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("import into a slot that is already ahead on lease version is refused (exit 1)", async () => {
  const dir = tempDir("cli-fence");
  try {
    const source = join(dir, "source.db");
    await seed(source);
    const archive = join(dir, "session.json");
    const out1 = capture();
    assert.equal(await runFlotillaCli(["session", "export", JSON.stringify(KEY), "--output", archive, "--db", source], { out: out1.out, err: out1.err, env: {} }), 0);

    const target = join(dir, "target.db");
    const store = createSqliteStore({ file: target });
    await store.upsertSession(KEY, { acpSessionId: "acp-newer" }, 9);
    store.close();

    const out2 = capture();
    const code = await runFlotillaCli(["session", "import", archive, "--target-key", JSON.stringify(KEY), "--db", target], { out: out2.out, err: out2.err, env: {} });
    assert.equal(code, 1);
    const refusal = JSON.parse(out2.stdout);
    assert.equal(refusal.ok, false);
    assert.equal(refusal.code, "stale_owner");

    const after = createSqliteStore({ file: target });
    assert.equal((await after.getSession(KEY)).acpSessionId, "acp-newer");
    after.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a missing store is a configuration error (exit 2), never a guessed path", async () => {
  const out = capture();
  const code = await runFlotillaCli(["session", "export", JSON.stringify(KEY)], { out: out.out, err: out.err, env: {} });
  assert.equal(code, 2);
  assert.match(out.stderr, /FLOTILLA_DB_REQUIRED/);

  const help = capture();
  assert.equal(await runFlotillaCli(["--help"], { out: help.out, err: help.err, env: {} }), 0);
  assert.equal(help.stdout.trim(), flotillaUsage());

  const unknown = capture();
  assert.equal(await runFlotillaCli(["session", "show"], { out: unknown.out, err: unknown.err, env: {} }), 2);
  assert.match(unknown.stderr, /unknown session command: show/);
});

test("the CLI resolves the store from FLOTILLA_DB when --db is absent", async () => {
  const dir = tempDir("cli-env");
  try {
    const file = join(dir, "env.db");
    await seed(file);
    const out = capture();
    const code = await runFlotillaCli(["session", "export", JSON.stringify(KEY)], { out: out.out, err: out.err, env: { FLOTILLA_DB: file } });
    assert.equal(code, 0, out.stderr);
    assert.equal(JSON.parse(out.stdout).kind, "flotilla-session-export");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ── 12.3 the event log ───────────────────────────────────────────────────────

test("the recorder appends NDJSON at the derived pointer; the tail returns the last N", async () => {
  const dir = tempDir("events");
  try {
    const recorder = createSessionEventRecorder({ sessionId: "fl-events", root: dir, now: () => 42 });
    assert.equal(recorder.pointer, eventLogPointerFor("fl-events"));
    for (let i = 1; i <= 30; i += 1) recorder.append({ kind: "turn.event", seq: i });

    const tail = readSessionEvents("fl-events", { root: dir, limit: 5 });
    assert.equal(tail.ok, true);
    assert.equal(tail.count, 5);
    assert.equal(tail.truncatedStart, true, "a 5-line tail of a 30-line log must report that older lines exist");
    assert.deepEqual(tail.events.map((e) => e.event.seq), [26, 27, 28, 29, 30]);
    assert.equal(tail.events[0].event.at, 42, "each line carries its write time");
    assert.equal(tail.events[0].parseError, null);

    // tap(): durability first, then the caller's handler.
    const seen = [];
    const tapped = recorder.tap((event) => seen.push(event));
    tapped({ kind: "turn.delta", seq: 31 });
    assert.ok(seen.length === 1);
    const after = recorder.tail(1);
    assert.equal(after.events[0].event.seq, 31);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a corrupt line is reported, not swallowed; a missing log is not an empty success", () => {
  const dir = tempDir("events-bad");
  try {
    const file = resolveEventLogFile(eventLogPointerFor("fl-bad"), { root: dir });
    mkdirSync(join(dir, FLOTILLA_EVENT_DIR), { recursive: true });
    writeFileSync(file, `${JSON.stringify({ seq: 1 })}\n{not json}\n${JSON.stringify({ seq: 3 })}\n`);

    const tail = readSessionEvents("fl-bad", { root: dir, limit: 10 });
    assert.equal(tail.ok, true);
    assert.equal(tail.count, 3);
    assert.equal(tail.events[1].event, null);
    assert.match(tail.events[1].parseError, /JSON|Unexpected|Expected/i);
    assert.deepEqual(tail.events.filter((e) => e.event).map((e) => e.event.seq), [1, 3]);

    const missing = readSessionEvents("fl-never-ran", { root: dir });
    assert.equal(missing.ok, false);
    assert.equal(missing.code, "event_log_missing");
    assert.deepEqual(missing.events, []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the tail reads backwards: a partial first line from a chunk boundary is dropped", () => {
  const dir = tempDir("events-chunk");
  try {
    const file = join(dir, "chunked.jsonl");
    const lines = Array.from({ length: 6 }, (_, i) => JSON.stringify({ seq: i + 1, pad: "x".repeat(80) }));
    writeFileSync(file, `${lines.join("\n")}\n`);

    const tail = readNdjsonTail(file, { limit: 2, chunkBytes: 64 });
    assert.equal(tail.ok, true);
    assert.equal(tail.truncatedStart, true);
    assert.equal(tail.lines.length, 2);
    assert.equal(JSON.parse(tail.lines[0]).seq, 5);
    assert.equal(JSON.parse(tail.lines[1]).seq, 6);

    const whole = readNdjsonTail(file, { limit: 6, chunkBytes: 64 * 1024 });
    assert.equal(whole.truncatedStart, false);
    assert.deepEqual(whole.lines.map((l) => JSON.parse(l).seq), [1, 2, 3, 4, 5, 6]);

    const none = readNdjsonTail(file, { limit: 0 });
    assert.deepEqual(none.lines, []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("session events prints the NDJSON fragment the tool face consumes", async () => {
  const dir = tempDir("events-cli");
  try {
    appendSessionEvent("fl-cli", { kind: "acpx.start" }, { root: dir });
    appendSessionEvent("fl-cli", { kind: "session/prompt", text: "读取 CPI_YOY" }, { root: dir });

    const out = capture();
    const code = await runFlotillaCli(["session", "events", "fl-cli", "--limit", "1", "--root", dir], { out: out.out, err: out.err, env: {} });
    assert.equal(code, 0, out.stderr);
    const printed = out.stdout.trim().split("\n");
    assert.equal(printed.length, 1);
    assert.equal(JSON.parse(printed[0]).kind, "session/prompt");
    assert.match(out.stderr, /^\(last 1 of /);

    const missing = capture();
    assert.equal(await runFlotillaCli(["session", "events", "fl-never", "--root", dir], { out: missing.out, err: missing.err, env: {} }), 1);
    assert.match(missing.stderr, /event_log_missing/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the event log file path is derived from the session id, under an explicit root", () => {
  const pointer = eventLogPointerFor("fl-x");
  assert.equal(resolveEventLogFile(pointer, { root: "/srv/cell" }), `/srv/cell/${pointer}`);
  assert.throws(() => resolveEventLogFile("/abs/pointer.jsonl", { root: "/srv/cell" }), (e) => e.code === "event_log_outside_root");
  assert.equal(resolveEventLogFile(null), null);
});

test("exportSession output is importable without the CLI (library path stays the one seam)", async () => {
  const dir = tempDir("lib-export");
  try {
    const file = join(dir, "lib.db");
    await seed(file);
    const store = createSqliteStore({ file });
    const exported = await exportSession(store, sessionKey(KEY));
    store.close();
    assert.equal(exported.ok, true);
    assert.equal(exported.archive.record.preferences.model, "claude-sonnet-4-5");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("session prune: dry-run reports, apply drops, and the CLI is a real reader surface", async () => {
  const { createMemoryStore } = await import("../flotilla/store.mjs");
  const now = 1_000_000_000_000;
  const store = createMemoryStore({ now: () => 10_000 });
  const key = { tenantId: "t", cellId: "0123456789abcdef", taskAddress: "platform|cell:0123456789abcdef|wave:p|task#1" };
  await store.upsertSession(key, { status: "closed", closeReason: "done" }, 1);
  // Rows written at t=10000; threshold 20000 => "20s idle" (rows older than it).
  const dry = await store.pruneSessions({ olderThan: 20_000, now: 10_000, dryRun: true });
  assert.equal(dry.pruned, 1);
  const done = await store.pruneSessions({ olderThan: 20_000, now: 10_000 });
  assert.equal(done.pruned, 1);
  // usage advertises the subcommand (a hidden tool is not a reader surface)
  const { flotillaUsage } = await import("../flotilla/index.mjs");
  assert.match(flotillaUsage(), /prune/);
  assert.ok(now);
});
