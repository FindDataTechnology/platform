// Mobile release sync (add-mobile-distribution 2.1; per-ABI from
// slim-and-automate-android-release 2.2): the manifest is the only thing the
// app reads, so its shape and its promise (every url answers) are the contract.
//
// The entry shape itself lives in mobile-dl-apply.mjs (one builder for the
// automatic and the manual path); this suite pins the sync-specific parts: tag
// normalization, per-ABI asset selection, legacy flat compatibility, and the
// url gate that runs before a manifest write.

import test from "node:test";
import assert from "node:assert/strict";
import {
  assertFormalVersion,
  buildEntry,
  compareSemver,
  deadLinks,
  manifestUrls,
  mergeManifest,
  pickApkAssets,
  releaseTagFor,
  versionFromTag,
} from "./mobile-release-sync.mjs";

const apks = (version = "0.3.0") => [
  { name: `yizuo-${version}-armeabi-v7a.apk`, size: 30 },
  { name: `yizuo-${version}-arm64-v8a.apk`, size: 40 },
];

// The pre-split entry still sitting in the live manifest (0.2.0, 2026-11-29):
// one universal APK, flat fields only.
const legacyFlat = {
  version: "0.2.0",
  released_at: "2026-11-29",
  prerelease: false,
  filename: "yizuo-0.2.0.apk",
  size: 124_800_000,
  sha256: "ab".repeat(32),
  url: "https://dl/app/0.2.0/yizuo-0.2.0.apk",
};

test("formal versions only", () => {
  assert.doesNotThrow(() => assertFormalVersion("0.2.0"));
  assert.throws(() => assertFormalVersion("0.2.0-beta"), /pre-releases must not reach/);
  assert.throws(() => assertFormalVersion("0.2"), /not a formal/);
});

test("tag aliases resolve to the app-v release tag (v* is the desktop lane)", () => {
  assert.equal(versionFromTag("app-v0.3.0"), "0.3.0");
  assert.equal(versionFromTag("v0.3.0"), "0.3.0");
  assert.equal(versionFromTag("0.3.0"), "0.3.0");
  assert.equal(releaseTagFor("0.3.0"), "app-v0.3.0");
  assert.throws(() => versionFromTag("app-v0.3"), /is not app-v/);
  assert.throws(() => versionFromTag("0.3.0-beta"), /is not app-v/);
  assert.throws(() => versionFromTag(""), /is not app-v/);
});

test("per-ABI assets: both formal ABIs are picked, order follows the release", () => {
  const picked = pickApkAssets(apks().map((a) => ({ ...a })), "0.3.0");
  assert.deepEqual(picked.map((p) => p.abi), ["armeabi-v7a", "arm64-v8a"]);
  assert.throws(() => pickApkAssets([], "0.3.0"), /carries no \.apk asset/);
  assert.throws(() => pickApkAssets([{ name: "a.dmg" }], "0.3.0"), /carries no \.apk asset/);
});

test("the test lane and a universal package are refused, not published", () => {
  assert.throws(() => pickApkAssets([{ name: "yizuo-0.3.0-x86_64.apk" }], "0.3.0"), /TEST-lane/);
  assert.throws(() => pickApkAssets(apks("0.3.0").concat([{ name: "yizuo-0.3.0-x86.apk" }]), "0.3.0"), /TEST-lane/);
  // A single un-suffixed APK is the pre-split shape: nobody may sync it into a
  // formal version, or the manifest would advertise a 124MB all-ABI package.
  assert.throws(() => pickApkAssets([{ name: "yizuo-0.3.0.apk" }], "0.3.0"), /no ABI suffix/);
  assert.throws(() => pickApkAssets([{ name: "app-release.apk" }], "0.3.0"), /no ABI suffix/);
});

test("entry: one version, one artifact per ABI, flat back-compat fields on arm64", () => {
  const entry = buildEntry({
    version: "0.3.0",
    apks: apks().map((a) => ({ ...a, sha256: `${a.size}`.padStart(64, "0") })),
    base: "https://dl",
    releasedAt: "2026-12-09",
  });
  assert.deepEqual(entry.artifacts.map((a) => a.abi), ["arm64-v8a", "armeabi-v7a"]);
  assert.equal(entry.url, "https://dl/app/0.3.0/yizuo-0.3.0-arm64-v8a.apk");
  assert.equal(entry.filename, "yizuo-0.3.0-arm64-v8a.apk");
  assert.equal(entry.size, 40);
  assert.equal(entry.sha256, "0".repeat(62) + "40");
  assert.equal(entry.prerelease, false);
  assert.deepEqual(entry.artifacts.map((a) => a.url), [
    "https://dl/app/0.3.0/yizuo-0.3.0-arm64-v8a.apk",
    "https://dl/app/0.3.0/yizuo-0.3.0-armeabi-v7a.apk",
  ]);
});

test("entry refuses a missing ABI: formal releases are split, not partial", () => {
  assert.throws(
    () => buildEntry({ version: "0.3.0", apks: [{ name: "yizuo-0.3.0-arm64-v8a.apk", size: 1, sha256: "a" }], releasedAt: "2026-12-09" }),
    /missing ABI\(s\): armeabi-v7a/,
  );
});

test("manifest: newest-first, same version replaces, pre-releases never land", () => {
  const mk = (v, pre = false) => ({ version: v, released_at: "2026-12-09", prerelease: pre, filename: `yizuo-${v}.apk`, size: 1, sha256: "x", url: `https://dl/app/${v}/a.apk` });
  let m = mergeManifest(null, mk("0.1.0"));
  m = mergeManifest(m, mk("0.3.0"));
  assert.deepEqual(m.releases.map((r) => r.version), ["0.3.0", "0.1.0"]);

  m = mergeManifest(m, mk("0.3.0"));
  assert.equal(m.releases.filter((r) => r.version === "0.3.0").length, 1, "a re-run replaces");

  m = mergeManifest(m, mk("0.4.0", true));
  assert.deepEqual(m.releases.map((r) => r.version), ["0.3.0", "0.1.0"], "a pre-release is not published");
});

test("legacy flat entries survive the merge and stay readable next to artifacts[]", () => {
  const entry = buildEntry({
    version: "0.3.0",
    apks: apks().map((a) => ({ ...a, sha256: "f".repeat(64) })),
    base: "https://dl",
    releasedAt: "2026-12-09",
  });
  const m = mergeManifest({ schema: 1, releases: [legacyFlat] }, entry);
  assert.deepEqual(m.releases.map((r) => r.version), ["0.3.0", "0.2.0"]);
  const old = m.releases.find((r) => r.version === "0.2.0");
  assert.equal(old.url, legacyFlat.url, "the pre-ABI entry is not rewritten");
  assert.equal(old.artifacts, undefined);
});

test("dead links cover artifacts[] and legacy flat url alike", () => {
  const entry = buildEntry({
    version: "0.3.0",
    apks: apks().map((a) => ({ ...a, sha256: "f".repeat(64) })),
    base: "https://dl",
    releasedAt: "2026-12-09",
  });
  const manifest = { schema: 1, releases: [entry, legacyFlat] };
  assert.deepEqual(manifestUrls(entry), [
    "https://dl/app/0.3.0/yizuo-0.3.0-arm64-v8a.apk",
    "https://dl/app/0.3.0/yizuo-0.3.0-armeabi-v7a.apk",
  ]);
  assert.deepEqual(manifestUrls(legacyFlat), [legacyFlat.url]);

  const dead = deadLinks(manifest, (u) => u.includes("arm64-v8a"));
  assert.deepEqual(dead, [
    "https://dl/app/0.3.0/yizuo-0.3.0-armeabi-v7a.apk",
    "https://dl/app/0.2.0/yizuo-0.2.0.apk",
  ]);
});

test("semver ordering across minor/patch", () => {
  assert.ok(compareSemver("0.10.0", "0.9.0") > 0);
  assert.equal(compareSemver("0.3.0", "0.3.0"), 0);
});
