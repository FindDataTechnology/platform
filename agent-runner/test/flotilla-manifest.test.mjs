// flotilla-manifest: the pin is a contract, the extension table is a route.
// Run: node --test agent-runner/test/flotilla-manifest.test.mjs

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import {
  credentialEnvFor,
  flotillaEnabled,
  flotillaLane,
  loadFlotillaManifest,
  parseFlotillaManifest,
  pinMatches,
  profileArgvString,
  resolveProfile,
  validateConformanceRecord,
  validateFlotillaManifest,
} from "../flotilla/manifest.mjs";

const repoManifestText = readFileSync(new URL("../flotilla/flotilla-manifest.json", import.meta.url), "utf8");
const base = JSON.parse(repoManifestText);
const manifest = loadFlotillaManifest();

test("shipped manifest validates and pins acpx exactly", () => {
  assert.deepEqual(validateFlotillaManifest(base), []);
  assert.equal(manifest.acpx.package, "acpx");
  assert.equal(manifest.acpx.version, "0.23.0");
  assert.equal(manifest.acpx.specifier, "acpx@0.23.0");
  assert.equal(manifest.acpx.pinPolicy, "exact");
  assert.ok(manifest.profiles["claude-code"]);
  assert.equal(manifest.defaultProfile, "claude-code");
});

test("the doubao extension declares argv + the BYOK env channel", () => {
  assert.deepEqual(base.extensions.doubao.argv, ["doubao", "acp", "serve"]);
  assert.deepEqual(base.extensions.doubao.credentialEnv, ["ACPX_AUTH_ANTHROPIC"]);
  assert.equal(base.extensions.doubao.verified, null, "unverified must stay null until the real gun runs");
});

test("package.json declares the same exact acpx pin as the manifest (task 1.2)", () => {
  const pkg = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8"));
  assert.equal(pkg.dependencies.acpx, manifest.acpx.version, "package.json and the manifest must pin the same exact version");
  assert.equal(/^[~^]/.test(pkg.dependencies.acpx), false, "the dependency must be exact, not a range");
});

test("a range/tag/wildcard pin is refused, not rounded to something", () => {
  for (const bad of ["^0.23.0", "~0.23.0", "latest", "0.23.x", "*"]) {
    const broken = { ...base, acpx: { ...base.acpx, version: bad, specifier: `acpx@${bad}` } };
    const errors = validateFlotillaManifest(broken);
    assert.ok(errors.some((e) => /exact semver/.test(e)), `pin '${bad}' should be refused, got ${JSON.stringify(errors)}`);
  }
});

test("a pinned version whose specifier drifted is refused", () => {
  const broken = { ...base, acpx: { ...base.acpx, specifier: "acpx@^0.23.0" } };
  assert.ok(validateFlotillaManifest(broken).some((e) => /specifier/.test(e)));
});

test("a non-ACPX_AUTH credential env is refused (no whole-env passthrough)", () => {
  const broken = { ...base, extensions: { doubao: { ...base.extensions.doubao, credentialEnv: ["ANTHROPIC_API_KEY"] } } };
  assert.ok(validateFlotillaManifest(broken).some((e) => /ACPX_AUTH_\*/.test(e)));
});

test("a credential-less extension is valid, a argv-less one is not", () => {
  const noEnv = { ...base, extensions: { doubao: { ...base.extensions.doubao, credentialEnv: undefined } } };
  assert.deepEqual(validateFlotillaManifest(noEnv), []);
  const noArgv = { ...base, extensions: { doubao: { ...base.extensions.doubao, argv: [] } } };
  assert.ok(validateFlotillaManifest(noArgv).some((e) => /argv/.test(e)));
});

test("malformed JSON fails with a named error, not a SyntaxError from deep inside", () => {
  assert.throws(
    () => parseFlotillaManifest("{ not json"),
    (e) => e.code === "FLOTILLA_MANIFEST_NOT_JSON",
  );
});

test("extension profile resolves to argv; builtin profile has none", () => {
  const doubao = resolveProfile(manifest, "doubao");
  assert.equal(doubao.builtin, false);
  assert.deepEqual(doubao.argv, ["doubao", "acp", "serve"]);
  assert.equal(profileArgvString(manifest, "doubao"), "doubao acp serve");

  const cc = resolveProfile(manifest, "claude-code");
  assert.equal(cc.builtin, true);
  assert.equal(cc.argv, null);
  assert.throws(() => profileArgvString(manifest, "claude-code"), /built-in/);
});

test("unknown profile names the known set instead of guessing", () => {
  assert.throws(
    () => resolveProfile(manifest, "not-a-profile"),
    (e) => e.code === "FLOTILLA_PROFILE_UNKNOWN" && /doubao/.test(e.message),
  );
});

test("credential channel injects only the declared ACPX_AUTH_* vars", () => {
  const env = { ACPX_AUTH_ANTHROPIC: "sk-test", HOME: "/root", PATH: "/usr/bin" };
  const { injected, missing, declared } = credentialEnvFor(manifest, "doubao", env);
  assert.deepEqual(injected, { ACPX_AUTH_ANTHROPIC: "sk-test" });
  assert.deepEqual(missing, []);
  assert.deepEqual(declared, ["ACPX_AUTH_ANTHROPIC"]);
  assert.equal(injected.HOME, undefined);
  assert.equal(injected.PATH, undefined);

  const absent = credentialEnvFor(manifest, "doubao", {});
  assert.deepEqual(absent.injected, {});
  assert.deepEqual(absent.missing, ["ACPX_AUTH_ANTHROPIC"]);
});

test("pin comparison is exact and says which side is wrong", () => {
  assert.equal(pinMatches(manifest, "0.23.0").ok, true);
  const mismatch = pinMatches(manifest, "0.23.1");
  assert.equal(mismatch.ok, false);
  assert.equal(mismatch.code, "FLOTILLA_ACPX_VERSION_MISMATCH");
  assert.equal(mismatch.pinned, "0.23.0");
  assert.equal(pinMatches(manifest, null).code, "FLOTILLA_ACPX_VERSION_UNREADABLE");
});

test("the shipped conformance record is green and belongs to the pin (task 8.2)", () => {
  const verdict = validateConformanceRecord(base);
  assert.equal(verdict.ok, true, verdict.errors.join("; "));
  const record = base.acpx.conformance;
  assert.equal(record.version, base.acpx.version);
  assert.equal(record.result, "pass");
  assert.equal(record.failed, 0);
  assert.equal(record.passed, record.total);
  assert.match(record.source, /tasks\.md/, "provenance must name where the run is written down");
});

test("a conformance record for another version is refused, not rounded", () => {
  const broken = { ...base, acpx: { ...base.acpx, conformance: { ...base.acpx.conformance, version: "0.22.0" } } };
  const verdict = validateConformanceRecord(broken);
  assert.equal(verdict.ok, false);
  assert.equal(verdict.code, "conformance_version_drift");
  assert.ok(verdict.errors.some((e) => /0\.22\.0/.test(e)));
});

test("a change-side record that disagrees with the manifest is refused", () => {
  const changeRecord = { version: "0.23.0", result: "pass", passed: 14, failed: 0, exitCode: 0 };
  assert.equal(validateConformanceRecord(base, { changeRecord }).ok, true);
  const verdict = validateConformanceRecord(base, { changeRecord: { ...changeRecord, failed: 1 } });
  assert.equal(verdict.ok, false);
  assert.equal(verdict.code, "conformance_change_mismatch");
});

test("lane switch: default off, explicit values parse, junk is refused", () => {
  assert.equal(flotillaEnabled({}), false);
  assert.equal(flotillaLane({}), "legacy");
  for (const on of ["1", "true", "on", "YES"]) assert.equal(flotillaEnabled({ FLOTILLA_ENABLED: on }), true, on);
  for (const off of ["0", "false", "off", "no"]) assert.equal(flotillaEnabled({ FLOTILLA_ENABLED: off }), false, off);
  assert.equal(flotillaLane({ FLOTILLA_ENABLED: "1" }), "flotilla");
  assert.throws(() => flotillaEnabled({ FLOTILLA_ENABLED: "maybe" }), /must be 0\|1/);
});
