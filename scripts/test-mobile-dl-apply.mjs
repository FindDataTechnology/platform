// Host bundle applier / entry emitter contract (app-build.yml dl-publish).
//
// The tag-build lane runs `mobile-dl-apply.mjs --emit-entry` and copies the
// same file alone into the bundle image as /bundle/apply.mjs. Pinning both CLI
// shapes here keeps the image self-contained (no relative imports) and
// fail-closed (a dead URL or tampered APK never advances app-releases.json).

import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { applyBundle, emitEntry, mergeManifest, sha256OfBuffer } from "./mobile-dl-apply.mjs";

const SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), "mobile-dl-apply.mjs");
const BASE = "https://dl.example.test/dl";

function tempDir() {
  return mkdtempSync(path.join(os.tmpdir(), "mobile-dl-apply-"));
}

function fakeApks(dir, version = "0.3.0") {
  mkdirSync(dir, { recursive: true });
  const arm64 = path.join(dir, `yizuo-${version}-arm64-v8a.apk`);
  const armv7 = path.join(dir, `yizuo-${version}-armeabi-v7a.apk`);
  writeFileSync(arm64, `arm64-bytes-${version}`);
  writeFileSync(armv7, `armv7-bytes-${version}`);
  return { arm64, armv7, arm64Bytes: readFileSync(arm64), armv7Bytes: readFileSync(armv7) };
}

test("emit-entry writes the shared entry shape with sizes + sha256", () => {
  const dir = tempDir();
  const apkDir = path.join(dir, "apks");
  const out = path.join(dir, "out", "entry.json");
  const { arm64Bytes, armv7Bytes } = fakeApks(apkDir);
  const entry = emitEntry({ apkDir, version: "0.3.0", base: `${BASE}/`, releasedAt: "2026-12-26", out });
  assert.deepEqual(entry.artifacts.map((a) => a.abi), ["arm64-v8a", "armeabi-v7a"]);
  assert.equal(entry.artifacts[0].size, arm64Bytes.length);
  assert.equal(entry.artifacts[0].sha256, sha256OfBuffer(arm64Bytes));
  assert.equal(entry.artifacts[1].sha256, sha256OfBuffer(armv7Bytes));
  assert.equal(entry.artifacts[0].url, `${BASE}/app/0.3.0/yizuo-0.3.0-arm64-v8a.apk`);
  assert.equal(entry.url, entry.artifacts[0].url);
  assert.equal(entry.released_at, "2026-12-26");
  assert.deepEqual(JSON.parse(readFileSync(out, "utf8")), entry);
});

test("emit-entry refuses a partial or test-lane APK set", () => {
  const dir = tempDir();
  const apkDir = path.join(dir, "apks");
  mkdirSync(apkDir);
  writeFileSync(path.join(apkDir, "yizuo-0.3.0-arm64-v8a.apk"), "only-one");
  assert.throws(
    () => emitEntry({ apkDir, version: "0.3.0", base: BASE, out: path.join(dir, "e.json") }),
    /missing ABI\(s\): armeabi-v7a/,
  );
  writeFileSync(path.join(apkDir, "yizuo-0.3.0-x86_64.apk"), "test");
  writeFileSync(path.join(apkDir, "yizuo-0.3.0-armeabi-v7a.apk"), "v7");
  assert.throws(
    () => emitEntry({ apkDir, version: "0.3.0", base: BASE, out: path.join(dir, "e.json") }),
    /TEST-lane package/,
  );
});

test("dry-run merges over the existing manifest and writes/copies/fetches nothing", async () => {
  const dir = tempDir();
  const apkDir = path.join(dir, "apks");
  const root = path.join(dir, "dl");
  const { arm64, armv7 } = fakeApks(apkDir);
  const entry = emitEntry({ apkDir, version: "0.3.0", base: BASE, releasedAt: "2026-12-26", out: path.join(dir, "entry.json") });
  const legacy = { schema: 1, releases: [{ version: "0.2.0", released_at: "2026-11-29", url: "https://dl.example.test/dl/app/0.2.0/yizuo-0.2.0.apk" }] };
  mkdirSync(path.join(root, "app"), { recursive: true });
  writeFileSync(path.join(root, "app", "app-releases.json"), JSON.stringify(legacy));
  let fetched = 0;
  const result = await applyBundle({
    root,
    entry,
    apkDir,
    dryRun: true,
    urlCheck: () => {
      fetched += 1;
      return true;
    },
  });
  assert.deepEqual(result.manifest, mergeManifest(legacy, entry));
  assert.equal(fetched, 0);
  assert.equal(existsSync(path.join(root, "app", "0.3.0", path.basename(arm64))), false);
  assert.equal(existsSync(path.join(root, "app", "0.3.0", path.basename(armv7))), false);
  assert.deepEqual(JSON.parse(readFileSync(path.join(root, "app", "app-releases.json"), "utf8")), legacy);
});

test("apply copies APKs, checks every URL 200, and advances the manifest atomically", async () => {
  const dir = tempDir();
  const apkDir = path.join(dir, "apks");
  const root = path.join(dir, "dl");
  const { arm64Bytes, armv7Bytes } = fakeApks(apkDir);
  const entry = emitEntry({ apkDir, version: "0.3.0", base: BASE, releasedAt: "2026-12-26", out: path.join(dir, "entry.json") });
  const checked = [];
  const result = await applyBundle({
    root,
    entry,
    apkDir,
    urlCheck: (url) => {
      checked.push(url);
      return true;
    },
  });
  assert.equal(result.verified, 2);
  assert.deepEqual(checked.sort(), entry.artifacts.map((a) => a.url).sort());
  assert.deepEqual(readFileSync(path.join(root, "app", "0.3.0", "yizuo-0.3.0-arm64-v8a.apk")), arm64Bytes);
  assert.deepEqual(readFileSync(path.join(root, "app", "0.3.0", "yizuo-0.3.0-armeabi-v7a.apk")), armv7Bytes);
  assert.deepEqual(JSON.parse(readFileSync(path.join(root, "app", "app-releases.json"), "utf8")), result.manifest);
  assert.equal(existsSync(path.join(root, "app", "app-releases.json.tmp")), false);
});

test("a dead URL fails closed: previous manifest stays byte-identical", async () => {
  const dir = tempDir();
  const apkDir = path.join(dir, "apks");
  const root = path.join(dir, "dl");
  fakeApks(apkDir);
  const entry = emitEntry({ apkDir, version: "0.3.0", base: BASE, releasedAt: "2026-12-26", out: path.join(dir, "entry.json") });
  const previous = `${JSON.stringify({ schema: 1, releases: [{ version: "0.2.0", url: "https://dl.example.test/dl/app/0.2.0/yizuo-0.2.0.apk" }] }, null, 2)}\n`;
  mkdirSync(path.join(root, "app"), { recursive: true });
  writeFileSync(path.join(root, "app", "app-releases.json"), previous);
  await assert.rejects(
    () =>
      applyBundle({
        root,
        entry,
        apkDir,
        urlCheck: (url) => !url.includes("armeabi-v7a"),
      }),
    /NOT advanced: .*armeabi-v7a\.apk/,
  );
  assert.equal(readFileSync(path.join(root, "app", "app-releases.json"), "utf8"), previous);
  assert.equal(existsSync(path.join(root, "app", "app-releases.json.tmp")), false);
});

test("tampered bundled APK is rejected before any copy or manifest write", async () => {
  const dir = tempDir();
  const apkDir = path.join(dir, "apks");
  const root = path.join(dir, "dl");
  const { arm64 } = fakeApks(apkDir);
  const entry = emitEntry({ apkDir, version: "0.3.0", base: BASE, releasedAt: "2026-12-26", out: path.join(dir, "entry.json") });
  writeFileSync(arm64, "tampered");
  await assert.rejects(
    () => applyBundle({ root, entry, apkDir, urlCheck: () => true }),
    /arm64-v8a\.apk is .* bytes, entry says|sha256 mismatch/,
  );
  assert.equal(existsSync(path.join(root, "app", "app-releases.json")), false);
});

test("bundle CLI is self-contained: copied alone, --help and --dry-run succeed", () => {
  const dir = tempDir();
  const bundle = path.join(dir, "bundle");
  mkdirSync(path.join(bundle, "apks"), { recursive: true });
  copyFileSync(SCRIPT, path.join(bundle, "apply.mjs"));
  fakeApks(path.join(bundle, "apks"));
  execFileSync(process.execPath, [SCRIPT, "--emit-entry", "--apk-dir", path.join(bundle, "apks"), "--version", "0.3.0", "--base", BASE, "--released-at", "2026-12-26", "--out", path.join(bundle, "entry.json")], { stdio: "pipe" });
  const help = spawnSync(process.execPath, [path.join(bundle, "apply.mjs"), "--help"], { encoding: "utf8" });
  assert.equal(help.status, 0);
  assert.match(help.stdout, /--emit-entry/);
  const root = path.join(dir, "dl");
  const dry = spawnSync(process.execPath, [path.join(bundle, "apply.mjs"), "--root", root, "--dry-run"], { encoding: "utf8" });
  assert.equal(dry.status, 0, dry.stderr);
  assert.match(dry.stdout, /"version": "0\.3\.0"/);
  assert.match(dry.stdout, /dry-run: would advance/);
  assert.equal(existsSync(path.join(root, "app", "app-releases.json")), false);
});