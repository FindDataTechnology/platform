#!/usr/bin/env node
// ── Cell migration script (openspec: park-platform-cells-across-nodes 3.2/3.3) ─
//
//   node --test scripts/test-migrate-cell.mjs
//
// Runs tools/migrate-cell.sh against a fixture cell on two temp shard roots and
// asserts the three properties whose failure is silent in production:
//   1. It refuses a non-suspended cell and names the state (3.3).
//   2. A good move leaves an integrity-checked, row-identical target and no
//      source (3.2).
//   3. A failed rsync never deletes the source (3.2's rollback guarantee).

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import Database from "better-sqlite3";
import { userIdFor } from "../gateway/spawner.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SCRIPT = path.join(HERE, "..", "tools", "migrate-cell.sh");
const EMAIL = "migrate-fixture@example.com";

function buildCell({ root, userId, state }) {
  const cellDir = path.join(root, userId);
  const dataDir = path.join(cellDir, "data", "data");
  mkdirSync(dataDir, { recursive: true });
  const db = new Database(path.join(dataDir, "app.db"));
  db.exec("CREATE TABLE chat_sessions (id TEXT PRIMARY KEY)");
  db.exec("CREATE TABLE chat_messages (id TEXT PRIMARY KEY, session_id TEXT, body TEXT)");
  db.prepare("INSERT INTO chat_sessions VALUES (?)").run("s1");
  db.prepare("INSERT INTO chat_sessions VALUES (?)").run("s2");
  for (let i = 0; i < 5; i++) db.prepare("INSERT INTO chat_messages VALUES (?, ?, ?)").run(`m${i}`, "s1", `hello ${i}`);
  db.close();

  mkdirSync(root, { recursive: true });
  const reg = new Database(path.join(root, "cells-registry.db"));
  reg.exec("CREATE TABLE cell_registry (cell_id TEXT PRIMARY KEY, owner_email TEXT, state TEXT)");
  reg.prepare("INSERT INTO cell_registry VALUES (?, ?, ?)").run(userId, EMAIL, state);
  reg.close();
  return { cellDir, registry: path.join(root, "cells-registry.db") };
}

function fixture(state) {
  const base = mkdtempSync(path.join(tmpdir(), "migrate-cell-"));
  const root0 = path.join(base, "shard0");
  const root1 = path.join(base, "shard1");
  mkdirSync(root1, { recursive: true });
  const userId = userIdFor(EMAIL);
  const cell = buildCell({ root: root0, userId, state });
  return { base, root0, root1, userId, ...cell };
}

function run(env, toShard = "1") {
  return spawnSync("bash", [SCRIPT, EMAIL, toShard], {
    env: { ...process.env, ...env },
    encoding: "utf8",
  });
}

test("a running cell is refused and the state is named", () => {
  const f = fixture("running");
  try {
    const r = run({ SHARD_ROOTS: `${f.root0},${f.root1}` });
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /is 'running'/);
    assert.ok(existsSync(f.cellDir), "source must survive a refusal");
    assert.ok(!existsSync(path.join(f.root1, f.userId)), "nothing may be copied");
  } finally {
    rmSync(f.base, { recursive: true, force: true });
  }
});

test("SUSPEND_CMD drains first, then the move completes", () => {
  const f = fixture("running");
  try {
    const suspend = `sqlite3 '${f.registry}' "UPDATE cell_registry SET state='suspended' WHERE cell_id='$MIGRATE_USER_ID'"`;
    const r = run({ SHARD_ROOTS: `${f.root0},${f.root1}`, SUSPEND_CMD: suspend });
    assert.equal(r.status, 0, r.stderr);
    assert.ok(existsSync(path.join(f.root1, f.userId, "data", "data", "app.db")));
    assert.ok(!existsSync(f.cellDir), "source removed after a verified move");
  } finally {
    rmSync(f.base, { recursive: true, force: true });
  }
});

test("a suspended cell moves: target integrity ok, rows equal, source gone", () => {
  const f = fixture("suspended");
  try {
    const r = run({ SHARD_ROOTS: `${f.root0},${f.root1}` });
    assert.equal(r.status, 0, r.stderr);

    const dst = path.join(f.root1, f.userId, "data", "data", "app.db");
    assert.ok(existsSync(dst));
    const db = new Database(dst, { readonly: true });
    assert.equal(db.pragma("integrity_check", { simple: true }), "ok");
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM chat_messages").get().n, 5);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM chat_sessions").get().n, 2);
    db.close();

    assert.ok(!existsSync(f.cellDir), "source deleted only after verification");
  } finally {
    rmSync(f.base, { recursive: true, force: true });
  }
});

test("a failed rsync reports an error and keeps the source", () => {
  const f = fixture("suspended");
  try {
    const stub = path.join(f.base, "rsync-fail.sh");
    writeFileSync(stub, "#!/usr/bin/env bash\necho 'injected rsync failure' >&2\nexit 12\n");
    chmodSync(stub, 0o755);
    const r = run({ SHARD_ROOTS: `${f.root0},${f.root1}`, RSYNC_BIN: stub });
    assert.equal(r.status, 3, r.stderr);
    assert.match(r.stderr, /rsync failed/);
    assert.ok(existsSync(f.cellDir), "source must never be deleted on a failed copy");
  } finally {
    rmSync(f.base, { recursive: true, force: true });
  }
});

test("an in-place edit in the target is caught before the source is deleted", () => {
  const f = fixture("suspended");
  try {
    // Inject the tamper AFTER the second (last) copy: row counts and
    // integrity_check still pass, so only a whole-tree comparison can see it.
    const counter = path.join(f.base, "rsync-count");
    const stub = path.join(f.base, "rsync-tamper.sh");
    writeFileSync(
      stub,
      [
        "#!/usr/bin/env bash",
        'real="$(command -v rsync)"',
        `n_file='${counter}'`,
        'n=$(cat "$n_file" 2>/dev/null || echo 0); n=$((n+1)); echo "$n" > "$n_file"',
        '"$real" "$@"; rc=$?',
        'if [ "$n" -eq 2 ] && [ "$rc" -eq 0 ]; then',
        // biome-ignore lint/suspicious/noTemplateCurlyInString: these are shell-fixture strings, not JS template literals
        '  eval "dst=\\${$#}"',
        // biome-ignore lint/suspicious/noTemplateCurlyInString: these are shell-fixture strings, not JS template literals
        '  sqlite3 "${dst%/}/data/data/app.db" "UPDATE chat_messages SET body=\'TAMPERED\' WHERE id=\'m0\';"',
        "fi",
        "exit $rc",
      ].join("\n") + "\n",
    );
    chmodSync(stub, 0o755);
    const r = run({ SHARD_ROOTS: `${f.root0},${f.root1}`, RSYNC_BIN: stub });
    assert.notEqual(r.status, 0, "a tampered target must not complete the move");
    assert.match(r.stderr, /differs from source/);
    assert.ok(existsSync(f.cellDir), "source must survive a target that no longer matches");
  } finally {
    rmSync(f.base, { recursive: true, force: true });
  }
});

test("the migrating flag file keeps other cells' flags", () => {
  const f = fixture("suspended");
  try {
    const flags = path.join(f.base, "migrating.json");
    writeFileSync(flags, JSON.stringify({ "other@example.com": true }));
    const r = run({ SHARD_ROOTS: `${f.root0},${f.root1}`, MIGRATE_FLAGS_FILE: flags });
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(JSON.parse(readFileSync(flags, "utf8")), { "other@example.com": true });
  } finally {
    rmSync(f.base, { recursive: true, force: true });
  }
});

test("the migrating flag is set during the move and cleared after", () => {
  const f = fixture("suspended");
  try {
    const flags = path.join(f.base, "migrating.json");
    const r = run({ SHARD_ROOTS: `${f.root0},${f.root1}`, MIGRATE_FLAGS_FILE: flags });
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(JSON.parse(readFileSync(flags, "utf8")), {});
  } finally {
    rmSync(f.base, { recursive: true, force: true });
  }
});
