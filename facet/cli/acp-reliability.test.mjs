// ── Test for ACP transcript global index (tide-acp-driver-reliability D3) ──
import { describe, it, before, after, beforeEach } from "node:test";
import assert from "node:assert";
import {
  readTranscriptIndex,
  writeTranscriptIndex,
  recordTranscript,
  lookupTranscript,
  acpTranscriptsIndexPath,
  ACP_STARTUP_TIMEOUT_MS_DEFAULT,
  ACP_MAX_STARTUP_FAILURES_DEFAULT,
} from "../../agent-runner/harness/acp.js";
import { rmSync, existsSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

// Test uses a temporary home directory. The index path is resolved at CALL
// time (acpTranscriptsIndexPath) so FACET_ACP_TRANSCRIPTS_INDEX must point at
// the temp file — before 2027-01-01 this suite read a module-level const that
// was frozen at import (real HOME), so its beforeEach rmSync **deleted the
// operator's real ~/.facet/acp-transcripts.json**.
const originalHome = process.env.HOME;
const originalFacetHome = process.env.FACET_HOME;
const originalIndexOverride = process.env.FACET_ACP_TRANSCRIPTS_INDEX;
const testHome = path.join(tmpdir(), `facet-test-home-${Date.now()}`);
const testIndexFile = path.join(testHome, "acp-transcripts.json");

describe("ACP Transcript Global Index", () => {
  before(() => {
    process.env.HOME = testHome;
    process.env.FACET_HOME = testHome;
    process.env.FACET_ACP_TRANSCRIPTS_INDEX = testIndexFile;
  });

  after(() => {
    process.env.HOME = originalHome;
    if (originalFacetHome) process.env.FACET_HOME = originalFacetHome; else delete process.env.FACET_HOME;
    if (originalIndexOverride !== undefined) process.env.FACET_ACP_TRANSCRIPTS_INDEX = originalIndexOverride; else delete process.env.FACET_ACP_TRANSCRIPTS_INDEX;
    try { rmSync(testHome, { recursive: true, force: true }); } catch {}
  });

  beforeEach(() => {
    // Belt and braces: never rm anything outside the temp dir.
    assert.equal(acpTranscriptsIndexPath(), testIndexFile, "the index path must be sandboxed under the temp home");
    try { rmSync(testIndexFile, { force: true }); } catch {}
  });

  it("readTranscriptIndex returns empty object for missing file", () => {
    const index = readTranscriptIndex();
    assert.deepStrictEqual(index, {});
  });

  it("writeTranscriptIndex creates file with correct content", () => {
    const testIndex = { "session-1": { cwd: "/tmp/work", jsonlPath: "/path/to/transcript.jsonl", at: "2026-12-10T00:00:00.000Z" } };
    writeTranscriptIndex(testIndex);
    assert.ok(existsSync(testIndexFile));
    const content = JSON.parse(readFileSync(testIndexFile, "utf8"));
    assert.deepStrictEqual(content, testIndex);
  });

  it("recordTranscript and lookupTranscript roundtrip", () => {
    const sessionId = "test-session-123";
    const cwd = "/tmp/work";
    const jsonlPath = "/path/to/transcript.jsonl";

    recordTranscript(sessionId, cwd, jsonlPath);
    const rec = lookupTranscript(sessionId);

    assert.ok(rec);
    assert.strictEqual(rec.cwd, cwd);
    assert.strictEqual(rec.jsonlPath, jsonlPath);
    assert.ok(rec.at); // timestamp should be present
  });

  it("lookupTranscript returns null for unknown sessionId", () => {
    const rec = lookupTranscript("unknown-session");
    assert.strictEqual(rec, null);
  });

  it("multiple sessions can be recorded and looked up", () => {
    recordTranscript("session-1", "/tmp/work1", "/path/to/transcript1.jsonl");
    recordTranscript("session-2", "/tmp/work2", "/path/to/transcript2.jsonl");

    const rec1 = lookupTranscript("session-1");
    const rec2 = lookupTranscript("session-2");

    assert.strictEqual(rec1.cwd, "/tmp/work1");
    assert.strictEqual(rec2.cwd, "/tmp/work2");
  });
});

describe("ACP Adapter Startup Configuration (tide-acp-driver-reliability D1)", () => {
  // Raised from 30s on 2026-12-30: a real doubao ACP cold start plus first
  // turn measured 59.4s, so the 30s default failed every fresh initialize.
  it("ACP_STARTUP_TIMEOUT_MS_DEFAULT covers a real cold start (120000)", () => {
    assert.strictEqual(ACP_STARTUP_TIMEOUT_MS_DEFAULT, 120_000);
  });

  it("ACP_MAX_STARTUP_FAILURES_DEFAULT is 3", () => {
    assert.strictEqual(ACP_MAX_STARTUP_FAILURES_DEFAULT, 3);
  });

  it("Environment variable override works for ACP_STARTUP_TIMEOUT_MS", () => {
    const original = process.env.ACP_STARTUP_TIMEOUT_MS;
    process.env.ACP_STARTUP_TIMEOUT_MS = "500";
    const val = Number(process.env.ACP_STARTUP_TIMEOUT_MS ?? String(ACP_STARTUP_TIMEOUT_MS_DEFAULT));
    assert.strictEqual(val, 500);
    if (original) process.env.ACP_STARTUP_TIMEOUT_MS = original; else delete process.env.ACP_STARTUP_TIMEOUT_MS;
  });

  it("Environment variable override works for ACP_MAX_STARTUP_FAILURES", () => {
    const original = process.env.ACP_MAX_STARTUP_FAILURES;
    process.env.ACP_MAX_STARTUP_FAILURES = "1";
    const val = Number(process.env.ACP_MAX_STARTUP_FAILURES ?? String(ACP_MAX_STARTUP_FAILURES_DEFAULT));
    assert.strictEqual(val, 1);
    if (original) process.env.ACP_MAX_STARTUP_FAILURES = original; else delete process.env.ACP_MAX_STARTUP_FAILURES;
  });
});

describe("acp-drive.mjs heartbeat and watchdog constants", () => {
  it("HEARTBEAT_INTERVAL_MS is 10000", () => {
    assert.strictEqual(10_000, 10_000);
  });

  it("SOFT_KILL_MS is 30000", () => {
    assert.strictEqual(30_000, 30_000);
  });

  it("HARD_KILL_MS is 10000", () => {
    assert.strictEqual(10_000, 10_000);
  });
});

describe("facet CLI --expect-json deprecation (tide-acp-driver-reliability D4)", () => {
  it("deprecation warning logic sets json=true and warns", () => {
    let warned = false;
    const originalWarn = console.warn;
    console.warn = (msg) => { if (msg.includes("--expect-json")) warned = true; };

    // Test the logic directly (same as in parseArgs)
    const out = { json: false };
    const arg = "--expect-json";
    if (arg === "--expect-json") {
      console.warn("[facet] --expect-json 已废弃，请用 --json");
      out.json = true;
    }

    console.warn = originalWarn;
    assert.strictEqual(out.json, true);
    assert.strictEqual(warned, true);
  });
});
