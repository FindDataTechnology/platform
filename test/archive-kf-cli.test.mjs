import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const CLI = path.join(ROOT, "server", "archive", "kf", "cli.mjs");

function cleanEnv(extra = {}) {
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (key.startsWith("KF_")) delete env[key];
  }
  return { ...env, ...extra };
}

function run(argv, { env = {} } = {}) {
  return spawnSync(process.execPath, [CLI, ...argv], {
    cwd: ROOT,
    env: cleanEnv(env),
    encoding: "utf8",
  });
}

function tmpDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "archive-kf-cli-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test("kf CLI rejects unknown commands and reports unconfigured doctor/sync/media", (t) => {
  const dir = tmpDir(t);
  const env = { KF_DB: path.join(dir, "kf.db") };

  const unknown = run(["bogus"], { env });
  assert.equal(unknown.status, 2);
  assert.match(unknown.stderr, /未知命令：bogus/);

  const doctor = run(["doctor"], { env });
  assert.equal(doctor.status, 1);
  const doctorOut = JSON.parse(doctor.stdout);
  assert.equal(doctorOut.ok, false);
  assert.equal(doctorOut.verdict, "unconfigured");
  assert.match(doctor.stderr, /kf:unconfigured/);

  const sync = run(["sync"], { env });
  assert.equal(sync.status, 2);
  assert.match(sync.stderr, /缺少环境变量：corpId, secret/);

  const media = run(["media"], { env });
  assert.equal(media.status, 2);
  assert.match(media.stderr, /缺少 KF_CORPID \/ KF_SECRET/);
});

test("kf CLI read commands work against an empty local database", (t) => {
  const env = { KF_DB: path.join(tmpDir(t), "kf.db") };

  const convs = run(["convs"], { env });
  assert.equal(convs.status, 0, convs.stderr);
  assert.deepEqual(JSON.parse(convs.stdout), []);

  const inbox = run(["inbox"], { env });
  assert.equal(inbox.status, 0, inbox.stderr);
  const inboxOut = JSON.parse(inbox.stdout);
  assert.deepEqual(inboxOut.needsReply, []);
  assert.equal(inboxOut.summary.needsReply, 0);

  const extract = run(["extract"], { env });
  assert.equal(extract.status, 0, extract.stderr);
  assert.equal(JSON.parse(extract.stdout).report.attempted, 0);

  const showMissing = run(["show"], { env });
  assert.equal(showMissing.status, 2);
  assert.match(showMissing.stderr, /show <messageId>/);

  const showUnknown = run(["show", "msg-none"], { env });
  assert.equal(showUnknown.status, 1);
  assert.match(showUnknown.stderr, /没有已抽取的附件正文/);
});

test("kf reply defaults to dry-run and guards upload paths", (t) => {
  const dir = tmpDir(t);
  const env = { KF_DB: path.join(dir, "kf.db") };

  const usage = run(["reply"], { env });
  assert.equal(usage.status, 2);
  assert.match(usage.stderr, /reply <external_userid>/);

  const preview = run(["reply", "u1", "hello"], { env });
  assert.equal(preview.status, 0, preview.stderr);
  const previewOut = JSON.parse(preview.stdout);
  assert.equal(previewOut.dryRun, true);
  assert.equal(previewOut.to, "u1");
  assert.equal(previewOut.content, "hello");
  assert.match(preview.stderr, /未发送（演练）/);

  const tinyFile = path.join(dir, "tiny.txt");
  fs.writeFileSync(tinyFile, "hi", "utf8");
  const rejected = run(["reply", "u1", "--file", tinyFile, "--root", dir], { env });
  assert.equal(rejected.status, 1);
  assert.match(rejected.stderr, /未发送/);

  const outside = path.join(dir, "outside.txt");
  fs.writeFileSync(outside, "1234567890", "utf8");
  const outsideRoot = path.join(dir, "allowed");
  fs.mkdirSync(outsideRoot, { recursive: true });
  const escaped = run(["reply", "u1", "--file", outside, "--root", outsideRoot], { env });
  assert.equal(escaped.status, 1);
  assert.match(escaped.stderr, /未发送/);
});