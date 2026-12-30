import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { openTideReadDb, tideReadTarget } from "./tide-read-db.js";

test("tide read faces fail closed without a Postgres URL at runtime", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tide-read-pgonly-"));
  const file = path.join(dir, "tide.db");
  try {
    assert.throws(
      () => tideReadTarget(file, {}),
      (err) => err?.code === "TIDE_PG_REQUIRED",
      "runtime without PG env must throw TIDE_PG_REQUIRED instead of opening SQLite",
    );
    assert.throws(
      () => openTideReadDb(file, { env: {}, openDatabase: () => { throw new Error("must not open sqlite"); } }),
      (err) => err?.code === "TIDE_PG_REQUIRED",
    );
    assert.equal(fs.existsSync(file), false, "no tide.db file is created");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("tide read faces use the PG URL at runtime and ignore an explicit local path", () => {
  const env = { TIDE_PG_HOST: "127.0.0.1", TIDE_PG_PORT: "1", TIDE_PG_DATABASE: "tide" };
  const target = tideReadTarget("/tmp/legacy-tide.db", env);
  assert.equal(target.backend, "pg");
  assert.equal(target.explicitSqlite, false);
  assert.match(target.pgUrl, /^postgresql:\/\/127\.0\.0\.1:1\/tide$/);
});

test("explicit test fixtures may still open SQLite readonly", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tide-read-fixture-"));
  const file = path.join(dir, "tide.db");
  try {
    const env = { NODE_TEST_CONTEXT: "child-v8" };
    const target = tideReadTarget(file, env);
    assert.equal(target.backend, "sqlite");
    let calls = 0;
    function FakeDatabase(filePath, opts) {
      calls += 1;
      assert.equal(filePath, file);
      assert.equal(opts.readonly, true);
      return { close() {} };
    }
    const opened = openTideReadDb(file, { env, openDatabase: FakeDatabase });
    assert.equal(opened.backend, "sqlite");
    assert.equal(calls, 1);
    opened.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});