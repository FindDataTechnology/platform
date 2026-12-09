// In-app update check (add-mobile-distribution 3.1/3.2; per-ABI from
// slim-and-automate-android-release 2.3): version comparison, formal-only
// selection, ABI-aware artifact choice, and the "unreachable manifest is quiet"
// contract.

import test from "node:test";
import assert from "node:assert/strict";
import {
  checkForUpdate,
  compareVersions,
  judgeUpdate,
  newestRelease,
  pickArtifact,
} from "../src/lib/app-updates.ts";

const manifest = (versions) => ({ schema: 1, releases: versions.map((v) => ({ version: v, url: `https://dl/app/${v}/yizuo-${v}.apk` })) });

// The new shape: one version, one artifact per ABI, no flat url/sha256.
const abiManifest = () => ({
  schema: 1,
  releases: [
    {
      version: "0.3.0",
      released_at: "2026-12-09",
      prerelease: false,
      artifacts: [
        { abi: "arm64-v8a", filename: "yizuo-0.3.0-arm64-v8a.apk", size: 40, sha256: "a".repeat(64), url: "https://dl/app/0.3.0/yizuo-0.3.0-arm64-v8a.apk" },
        { abi: "armeabi-v7a", filename: "yizuo-0.3.0-armeabi-v7a.apk", size: 30, sha256: "b".repeat(64), url: "https://dl/app/0.3.0/yizuo-0.3.0-armeabi-v7a.apk" },
      ],
    },
  ],
});

test("semver compare handles multi-digit segments", () => {
  assert.ok(compareVersions("0.10.0", "0.9.0") > 0);
  assert.ok(compareVersions("1.0.0", "0.99.99") > 0);
  assert.equal(compareVersions("0.2.0", "0.2.0"), 0);
});

test("newest formal release is picked; pre-releases are ignored", () => {
  const m = { schema: 1, releases: [
    { version: "0.3.0", url: "u3", prerelease: true },
    { version: "0.2.0", url: "u2" },
    { version: "0.1.0", url: "u1" },
  ] };
  assert.equal(newestRelease(m).version, "0.2.0");
});

test("a newer manifest version means an update is available, with its url", () => {
  const r = judgeUpdate("0.1.0", manifest(["0.2.0", "0.1.0"]));
  assert.equal(r.status, "available");
  assert.equal(r.latest.version, "0.2.0");
  assert.equal(r.latest.url, "https://dl/app/0.2.0/yizuo-0.2.0.apk");
});

test("an equal or older manifest version is 'current'", () => {
  assert.equal(judgeUpdate("0.2.0", manifest(["0.2.0"])).status, "current");
  assert.equal(judgeUpdate("0.3.0", manifest(["0.2.0"])).status, "current");
});

test("an artifacts-only entry is normalized to the arm64 package", () => {
  const latest = newestRelease(abiManifest());
  assert.equal(latest.version, "0.3.0");
  assert.equal(latest.url, "https://dl/app/0.3.0/yizuo-0.3.0-arm64-v8a.apk");
  assert.equal(latest.filename, "yizuo-0.3.0-arm64-v8a.apk");
  assert.equal(latest.size, 40);
});

test("device ABIs decide the artifact: arm64 first, armeabi-v7a for old devices", () => {
  const [entry] = abiManifest().releases;
  assert.equal(pickArtifact(entry, ["arm64-v8a", "armeabi-v7a"]).abi, "arm64-v8a");
  assert.equal(pickArtifact(entry, ["armeabi-v7a"]).abi, "armeabi-v7a");
  assert.equal(pickArtifact(entry, []).abi, "arm64-v8a", "unknown device: dominant ABI");
  assert.equal(pickArtifact({ version: "0.2.0", url: "u" }, ["arm64-v8a"]), null, "legacy flat entry has no artifacts");

  const r = judgeUpdate("0.2.0", abiManifest(), { supportedAbis: ["armeabi-v7a"] });
  assert.equal(r.status, "available");
  assert.equal(r.latest.url, "https://dl/app/0.3.0/yizuo-0.3.0-armeabi-v7a.apk", "32-bit device must not be handed an arm64 package");
  assert.equal(r.latest.size, 30);

  const arm = judgeUpdate("0.2.0", abiManifest(), { supportedAbis: ["arm64-v8a", "armeabi-v7a"] });
  assert.equal(arm.latest.url, "https://dl/app/0.3.0/yizuo-0.3.0-arm64-v8a.apk");
});

test("legacy flat entries and new artifacts[] coexist in one manifest", () => {
  const m = {
    schema: 1,
    releases: [
      ...abiManifest().releases,
      { version: "0.2.0", released_at: "2026-11-29", filename: "yizuo-0.2.0.apk", size: 124_800_000, sha256: "ab".repeat(32), url: "https://dl/app/0.2.0/yizuo-0.2.0.apk" },
    ],
  };
  assert.equal(newestRelease(m).version, "0.3.0");
  const old = newestRelease({ schema: 1, releases: [m.releases[1]] });
  assert.equal(old.url, "https://dl/app/0.2.0/yizuo-0.2.0.apk", "the pre-split release is still readable");
  assert.equal(judgeUpdate("0.2.0", { schema: 1, releases: [m.releases[1]] }).status, "current");
});

test("malformed artifacts are ignored rather than crashing the check", () => {
  const m = { schema: 1, releases: [{ version: "0.3.0", artifacts: [{ abi: "arm64-v8a" }, null, { abi: "x", url: "" }] }] };
  assert.equal(newestRelease(m), null, "no artifact carries a url → no release to offer");
});

test("an unreachable manifest yields 'unknown' with a recorded error, never a throw", async () => {
  const r = await checkForUpdate({ currentVersion: "0.1.0", fetchImpl: async () => { throw new Error("ECONNREFUSED"); } });
  assert.equal(r.status, "unknown");
  assert.match(r.error, /ECONNREFUSED/);
});

test("a non-200 manifest yields 'unknown' rather than pretending to be current", async () => {
  const r = await checkForUpdate({ currentVersion: "0.1.0", fetchImpl: async () => ({ ok: false, status: 503, json: async () => ({}) }) });
  assert.equal(r.status, "unknown");
  assert.match(r.error, /503/);
});

test("a malformed manifest body is 'unknown'", async () => {
  const r = await checkForUpdate({ currentVersion: "0.1.0", fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ nope: true }) }) });
  assert.equal(r.status, "unknown");
});

test("checkForUpdate threads the device ABIs through to the artifact choice", async () => {
  const r = await checkForUpdate({
    currentVersion: "0.2.0",
    supportedAbis: ["armeabi-v7a"],
    fetchImpl: async () => ({ ok: true, status: 200, json: async () => abiManifest() }),
  });
  assert.equal(r.status, "available");
  assert.equal(r.latest.url, "https://dl/app/0.3.0/yizuo-0.3.0-armeabi-v7a.apk");
});
