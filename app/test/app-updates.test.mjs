// In-app update check (add-mobile-distribution 3.1/3.2): version comparison,
// formal-only selection, and the "unreachable manifest is quiet" contract.
// Extended for add-self-hosted-ota-updates 1.4: the in-app release check
// (app-releases.json) and the expo-updates OTA channel are two separate reads
// of the same version — pin both so a config change cannot silently retarget
// one at the other, and so the OTA runtime stays equal to expo.version.

import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { judgeUpdate, newestRelease, checkForUpdate, compareVersions, DEFAULT_MANIFEST_URL } from "../src/lib/app-updates.ts";

const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const appJson = JSON.parse(readFileSync(path.join(appDir, "app.json"), "utf8")).expo;
const appPkg = JSON.parse(readFileSync(path.join(appDir, "package.json"), "utf8"));

const manifest = (versions) => ({ schema: 1, releases: versions.map((v) => ({ version: v, url: `https://dl/app/${v}/yizuo-${v}.apk` })) });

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

test("OTA runtimeVersion is pinned to expo.version (policy appVersion)", () => {
  assert.deepEqual(appJson.runtimeVersion, { policy: "appVersion" });
  // With appVersion the runtime the client sends IS expo.version, so a binary
  // update that bumps the version also moves the OTA directory — one source.
  assert.match(appJson.version, /^\d+\.\d+\.\d+$/);
});

test("OTA reads its own endpoint, not the APK release manifest", () => {
  assert.equal(appJson.updates.enabled, true);
  assert.ok(appJson.updates.fallbackToCacheTimeout > 0, "startup must not wait forever on the update endpoint");
  assert.match(appJson.updates.url, /^https:\/\/platform\.finddatatech\.cloud\/dl\/app\/updates\/manifest$/);
  assert.equal(DEFAULT_MANIFEST_URL, "https://platform.finddatatech.cloud/dl/app/app-releases.json");
  assert.ok(!appJson.updates.url.includes("app-releases.json"), "the in-app APK check must keep reading app-releases.json");
  assert.ok(appJson.updates.url.includes("/updates/"), "OTA bundles live under dl/app/updates/<runtime>/");
});

test("expo-updates is installed at the SDK 57 line (runtime module present in the binary)", () => {
  const dep = appPkg.dependencies["expo-updates"];
  assert.ok(dep, "expo-updates must be a runtime dependency, not a devDependency");
  assert.match(dep, /^~?57\./);
});
