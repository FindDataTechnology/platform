import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const CLI = path.join(ROOT, "server", "archive", "cli.mjs");

function cleanEnv(extra = {}) {
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (key.startsWith("ARCHIVE_")) delete env[key];
  }
  return { ...env, ...extra };
}

function run(argv, { env = {}, input = "" } = {}) {
  return spawnSync(process.execPath, [CLI, ...argv], {
    cwd: ROOT,
    env: cleanEnv(env),
    input,
    encoding: "utf8",
  });
}

function tmpDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "archive-cli-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test("archive CLI rejects unknown commands and missing export argument", () => {
  const unknown = run(["bogus"], { env: { ARCHIVE_DB: ":memory:" } });
  assert.equal(unknown.status, 2);
  assert.match(unknown.stderr, /未知命令：bogus/);

  const missingDir = run(["export"], { env: { ARCHIVE_DB: ":memory:" } });
  assert.equal(missingDir.status, 2);
  assert.match(missingDir.stderr, /export --dir/);
});

test("archive CLI integrity, export, deactivate and acceptance keep stable JSON contracts", (t) => {
  const dir = tmpDir(t);
  const env = {
    ARCHIVE_DB: path.join(dir, "archive.db"),
    ARCHIVE_PATROL_STATE: path.join(dir, "patrol.json"),
  };

  const integrity = run(["integrity"], { env });
  assert.equal(integrity.status, 0, integrity.stderr);
  assert.deepEqual(JSON.parse(integrity.stdout), { ok: true, integrity: "ok" });

  const exportDir = path.join(dir, "export");
  const exported = run(["export", "--dir", exportDir], { env });
  assert.equal(exported.status, 0, exported.stderr);
  const manifest = JSON.parse(exported.stdout);
  assert.equal(manifest.integrity, "ok");
  assert.equal(manifest.counts.messages, 0);
  assert.ok(fs.existsSync(path.join(exportDir, "manifest.json")));
  assert.ok(fs.existsSync(path.join(exportDir, "messages.jsonl")));

  const deactivate = run(["deactivate"], { env });
  assert.equal(deactivate.status, 0, deactivate.stderr);
  const receipt = JSON.parse(deactivate.stdout);
  assert.equal(receipt.action, "deactivate");
  assert.equal(receipt.deletesAnything, false);
  assert.equal(receipt.integrity, "ok");
  assert.equal(receipt.counts.messages, 0);

  const acceptance = run(["acceptance", "--days", "7"], { env });
  assert.equal(acceptance.status, 1);
  const report = JSON.parse(acceptance.stdout);
  assert.equal(report.seats.purchased, null);
  assert.ok(acceptance.stderr.includes("验收未通过"));

  const patrol = run(["patrol"], { env });
  assert.equal(patrol.status, 1);
  const patrolOut = JSON.parse(patrol.stdout);
  assert.equal(patrolOut.verdict.level, "warn");
  assert.equal(patrolOut.statePath, env.ARCHIVE_PATROL_STATE);
});

test("archive CLI activate --check reports blockers and pull refuses unconfigured runs", () => {
  const activate = run(["activate", "--check"], { env: { ARCHIVE_DB: ":memory:" } });
  assert.equal(activate.status, 1);
  const payload = JSON.parse(activate.stdout);
  assert.equal(payload.ok, false);
  assert.ok(payload.blockers.includes("archive_not_enabled"));
  assert.ok(payload.blockers.includes("secret_missing"));
  assert.match(activate.stderr, /未就绪/);

  const pull = run(["pull"], { env: { ARCHIVE_DB: ":memory:" } });
  assert.equal(pull.status, 2);
  assert.match(pull.stderr, /ARCHIVE_CORPID 与 ARCHIVE_SECRET/);
});

test("archive CLI consent-event distinguishes empty, unrelated and malformed input", () => {
  const empty = run(["consent-event"], { env: { ARCHIVE_DB: ":memory:" }, input: "  " });
  assert.equal(empty.status, 2);
  assert.match(empty.stderr, /回调 XML/);

  const unrelated = run(["consent-event"], {
    env: { ARCHIVE_DB: ":memory:" },
    input: "<xml><Event>other</Event></xml>",
  });
  assert.equal(unrelated.status, 0);
  const out = JSON.parse(unrelated.stdout);
  assert.equal(out.handled, false);
  assert.equal(out.reason, "not_approval_event");

  const malformed = run(["consent-event"], {
    env: { ARCHIVE_DB: ":memory:" },
    input: "<xml><Event>msg_audit_approved</Event></xml>",
  });
  assert.equal(malformed.status, 1);
  assert.equal(JSON.parse(malformed.stdout).handled, false);
});