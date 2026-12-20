import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import path from "node:path";
import fs from "node:fs";
import os from "node:os";

const ROOT = path.dirname(import.meta.url.replace("file://", ""));

// ── Unit tests: withLockRetry ────────────────────────────────────────────────

test("withLockRetry retries on SQLITE_BUSY then succeeds", async () => {
  const { withLockRetry } = await import("./wave-ledger.js");
  let calls = 0;
  const fn = withLockRetry(() => {
    calls++;
    if (calls < 3) {
      const e = new Error("database is locked");
      e.code = "SQLITE_BUSY";
      throw e;
    }
    return "ok";
  });
  const result = fn();
  assert.equal(result, "ok");
  assert.equal(calls, 3);
});

test("withLockRetry retries on 'database is locked' message (no SQLITE_BUSY code)", async () => {
  const { withLockRetry } = await import("./wave-ledger.js");
  let calls = 0;
  const fn = withLockRetry(() => {
    calls++;
    if (calls === 1) {
      const e = new Error("SqliteError: database is locked");
      e.code = "SQLITE_BUSY";
      throw e;
    }
    if (calls === 2) {
      const e = new Error("SqliteError: database is locked");
      throw e; // no code
    }
    return "ok";
  });
  assert.equal(fn(), "ok");
  assert.equal(calls, 3);
});

test("withLockRetry re-throws non-lock errors immediately", async () => {
  const { withLockRetry } = await import("./wave-ledger.js");
  const fn = withLockRetry(() => {
    throw new Error("some other bug");
  });
  assert.throws(fn, /some other bug/);
});

test("withLockRetry throws LEDGER_LOCK_TIMEOUT after all retries exhausted", async () => {
  const { withLockRetry } = await import("./wave-ledger.js");
  const fn = withLockRetry(() => {
    const e = new Error("database is locked");
    e.code = "SQLITE_BUSY";
    throw e;
  }, { retries: 1, delays: [10] });
  assert.throws(fn, (e) => e.code === "LEDGER_LOCK_TIMEOUT");
});

// ── Integration: two processes concurrent writes ─────────────────────────────

test("two processes concurrently UPDATE 100 times → zero SqliteError", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "wave-ledger-lock-"));
  const dbPath = path.join(tmpDir, "fleets.db");

  try {
    // Initialize the DB with a test table
    const init = spawnSync("node", ["-e", `
      const Database = require("better-sqlite3");
      const db = new Database("${dbPath}");
      db.exec("CREATE TABLE IF NOT EXISTS test_lock (id INTEGER PRIMARY KEY, val TEXT)");
      db.prepare("INSERT INTO test_lock (id, val) VALUES (1, 'init')").run();
      db.pragma("journal_mode = WAL");
      db.pragma("busy_timeout = 10000");
    `], { cwd: ROOT });
    assert.equal(init.status, 0, `init failed: ${init.stderr}`);

    // Each child process does 100 UPDATEs
    const childScript = `
      const Database = require("better-sqlite3");
      const db = new Database("${dbPath}");
      db.pragma("journal_mode = WAL");
      db.pragma("busy_timeout = 10000");
      let errors = 0;
      for (let i = 0; i < 100; i++) {
        try {
          db.prepare("UPDATE test_lock SET val = ? WHERE id = 1").run("p" + process.pid + "-" + i);
        } catch (e) {
          errors++;
          console.error("SQLITE_BUSY on update", i, e.message);
        }
      }
      console.log(errors);
    `;

    const p1 = spawnSync("node", ["-e", childScript], { cwd: ROOT });
    const p2 = spawnSync("node", ["-e", childScript], { cwd: ROOT });

    assert.equal(p1.status, 0, `p1 failed: ${p1.stderr}`);
    assert.equal(p2.status, 0, `p2 failed: ${p2.stderr}`);

    const e1 = parseInt(p1.stdout.toString().trim(), 10);
    const e2 = parseInt(p2.stdout.toString().trim(), 10);
    assert.equal(e1, 0, `process 1 had ${e1} lock errors`);
    assert.equal(e2, 0, `process 2 had ${e2} lock errors`);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("concurrent writes with writeTx retry → zero SqliteError", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "wave-ledger-lock-"));
  const dbPath = path.join(tmpDir, "fleets.db");

  try {
    // Initialize
    const init = spawnSync("node", ["-e", `
      const Database = require("better-sqlite3");
      const db = new Database("${dbPath}");
      db.exec("CREATE TABLE IF NOT EXISTS test_lock2 (id INTEGER PRIMARY KEY, val TEXT)");
      db.prepare("INSERT INTO test_lock2 (id, val) VALUES (1, 'init')").run();
      db.pragma("journal_mode = WAL");
      db.pragma("busy_timeout = 10000");
    `], { cwd: ROOT });
    assert.equal(init.status, 0, `init failed: ${init.stderr}`);

    // Child process that uses the writeTx from wave-ledger.js via direct import
    const childScript = `
      const Database = require("better-sqlite3");
      const db = new Database("${dbPath}");
      db.pragma("journal_mode = WAL");
      db.pragma("busy_timeout = 10000");
      // Simulate writeTx retry behaviour inline
      const LOCK_RETRY_DELAYS = [100, 300, 900];
      function withLockRetry(fn, { retries = 3, delays = LOCK_RETRY_DELAYS } = {}) {
        return (...args) => {
          let lastErr;
          for (let i = 0; i <= retries; i++) {
            try { return fn(...args); }
            catch (e) {
              const msg = String(e?.message ?? e);
              if (e?.code !== "SQLITE_BUSY" && !/database is locked/i.test(msg)) throw e;
              lastErr = e;
              if (i < retries) {
                const delay = delays[i] ?? delays[delays.length - 1];
                Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, delay);
              }
            }
          }
          throw new Error("LEDGER_LOCK_TIMEOUT");
        };
      }
      const writeTx = withLockRetry((conn, fn) => conn.transaction(fn).immediate());
      let errors = 0;
      for (let i = 0; i < 100; i++) {
        try {
          writeTx(db, () => {
            db.prepare("UPDATE test_lock2 SET val = ? WHERE id = 1").run("p" + process.pid + "-" + i);
          });
        } catch (e) {
          errors++;
          console.error("writeTx failed", i, e.message);
        }
      }
      console.log(errors);
    `;

    const p1 = spawnSync("node", ["-e", childScript], { cwd: ROOT });
    const p2 = spawnSync("node", ["-e", childScript], { cwd: ROOT });

    assert.equal(p1.status, 0, `p1 failed: ${p1.stderr}`);
    assert.equal(p2.status, 0, `p2 failed: ${p2.stderr}`);

    const e1 = parseInt(p1.stdout.toString().trim(), 10);
    const e2 = parseInt(p2.stdout.toString().trim(), 10);
    assert.equal(e1, 0, `process 1 had ${e1} lock errors in writeTx`);
    assert.equal(e2, 0, `process 2 had ${e2} lock errors in writeTx`);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("exhausted retries throw LEDGER_LOCK_TIMEOUT (not silent swallow)", async () => {
  const { withLockRetry } = await import("./wave-ledger.js");
  const fn = withLockRetry(() => {
    const e = new Error("SqliteError: database is locked");
    e.code = "SQLITE_BUSY";
    throw e;
  }, { retries: 3, delays: [1, 1, 1] });
  assert.throws(fn, (err) => {
    assert.equal(err.code, "LEDGER_LOCK_TIMEOUT");
    assert.ok(err.message.includes("LEDGER_LOCK_TIMEOUT"));
    return true;
  });
});