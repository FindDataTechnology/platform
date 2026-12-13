// acpx upgrade gate: pin equality + contracts verdict, conformance never faked.
// Run: node --test agent-runner/test/flotilla-upgrade-check.test.mjs
//
// The fake runner is a real child process (node <temp script>), so the test
// exercises the same spawn path the gate uses in CI. It proves either red side
// — a drifted pin or a red contracts suite — makes the process non-zero.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const SCRIPT = join(REPO, "scripts", "acpx-upgrade-check.mjs");
const MANIFEST = join(REPO, "agent-runner", "flotilla", "flotilla-manifest.json");

test("package.json exposes the acpx:upgrade-check entry (task 8.2)", () => {
  const pkg = JSON.parse(readFileSync(join(REPO, "package.json"), "utf8"));
  assert.equal(pkg.scripts["acpx:upgrade-check"], "node scripts/acpx-upgrade-check.mjs");
});

function runGate(args = []) {
  const proc = spawnSync(process.execPath, [SCRIPT, "--json", ...args], {
    cwd: REPO,
    encoding: "utf8",
    timeout: 30_000,
  });
  let json = null;
  try {
    json = JSON.parse(proc.stdout);
  } catch {
    json = null;
  }
  return { status: proc.status, signal: proc.signal, stdout: proc.stdout, stderr: proc.stderr, json };
}

function withTempDir(fn) {
  const dir = mkdtempSync(join(tmpdir(), "acpx-gate-"));
  try {
    return fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function fakeRunner(dir, { exitCode }) {
  const file = join(dir, `contracts-${exitCode}.mjs`);
  writeFileSync(file, `console.${exitCode === 0 ? "log" : "error"}("fake contracts ${exitCode}");\nprocess.exit(${exitCode});\n`);
  return `"${process.execPath}" "${file}"`;
}

test("green pin + green contracts → exit 0, conformance recorded-pass (never re-run here)", () => {
  withTempDir((dir) => {
    const result = runGate(["--contracts-cmd", fakeRunner(dir, { exitCode: 0 })]);
    assert.equal(result.status, 0, result.stderr);
    assert.ok(result.json, `stdout was not JSON: ${result.stdout}`);
    assert.equal(result.json.ok, true);
    assert.equal(result.json.code, "ok");
    assert.equal(result.json.acpx.pinned, "0.23.0");
    // The public snapshot prunes openspec/changes/ by design, so the change-side
    // pin is null there (the gate reports the carve-out in changePinNote). In the
    // real checkout both sides are pinned and equal.
    if (result.json.acpx.changePin === null) {
      assert.match(result.json.acpx.changePinNote ?? "", /pruned/);
    } else {
      assert.equal(result.json.acpx.changePin, "0.23.0");
      assert.equal(result.json.acpx.match, true);
    }
    assert.equal(result.json.contracts.ok, true);
    assert.equal(result.json.contracts.exitCode, 0);
    // flotilla 8.2 (2026-12-12): the gate now VALIDATES the recorded verdict
    // (manifest record + change x-acpx_conformance_* keys) instead of the old
    // bare "requires-real-machine" placeholder — the record itself is the proof
    // that conformance ran elsewhere; the gate must still never claim to run it.
    assert.equal(result.json.conformance.status, "recorded-pass");
    assert.equal(result.json.conformance.run, false, "the gate must never claim it ran conformance");
    assert.match(result.json.conformance.command, /conformance:run/);
  });
});

test("red contracts → non-zero, even when the pin agrees", () => {
  withTempDir((dir) => {
    const result = runGate(["--contracts-cmd", fakeRunner(dir, { exitCode: 1 })]);
    assert.notEqual(result.status, 0);
    assert.equal(result.json.ok, false);
    assert.equal(result.json.code, "contracts_failed");
    assert.equal(result.json.contracts.ok, false);
    assert.equal(result.json.contracts.exitCode, 1);
    // match is null when the snapshot pruned the change file; the contract here
    // is only that the pin is NOT what failed, so either "agreed" or "not
    // checked" passes — a false would mean the pin leg failed too.
    assert.notEqual(result.json.acpx.match, false, "the pin was fine; the contracts leg is what failed");
  });
});

test("pin drift → non-zero before the contracts verdict matters", () => {
  withTempDir((dir) => {
    const manifest = JSON.parse(readFileSync(MANIFEST, "utf8"));
    manifest.acpx.version = "0.24.0";
    manifest.acpx.specifier = "acpx@0.24.0";
    const manifestFile = join(dir, "flotilla-manifest.json");
    writeFileSync(manifestFile, JSON.stringify(manifest, null, 2));
    const yamlFile = join(dir, ".openspec.yaml");
    writeFileSync(yamlFile, 'schema: spec-driven\nx-acpx_version: "0.23.0"\n');

    const result = runGate([
      "--manifest", manifestFile,
      "--openspec", yamlFile,
      "--contracts-cmd", fakeRunner(dir, { exitCode: 0 }),
    ]);
    assert.notEqual(result.status, 0);
    assert.equal(result.json.ok, false);
    assert.equal(result.json.code, "acpx_pin_drift");
    assert.equal(result.json.acpx.pinned, "0.24.0");
    assert.equal(result.json.acpx.changePin, "0.23.0");
    assert.equal(result.json.acpx.match, false);
    assert.match(result.json.error, /manifest says 0\.24\.0/);
  });
});

test("a change file without acpx_version is a hard config failure, not a pass", () => {
  withTempDir((dir) => {
    const yamlFile = join(dir, ".openspec.yaml");
    writeFileSync(yamlFile, "schema: spec-driven\n");
    const result = runGate(["--openspec", yamlFile, "--contracts-cmd", fakeRunner(dir, { exitCode: 0 })]);
    assert.notEqual(result.status, 0);
    assert.equal(result.json.code, "acpx_pin_missing");
  });
});

test("a floated manifest pin is refused before anything runs", () => {
  withTempDir((dir) => {
    const manifest = JSON.parse(readFileSync(MANIFEST, "utf8"));
    manifest.acpx.version = "^0.23.0";
    manifest.acpx.specifier = "acpx@^0.23.0";
    const manifestFile = join(dir, "flotilla-manifest.json");
    writeFileSync(manifestFile, JSON.stringify(manifest, null, 2));
    const result = runGate(["--manifest", manifestFile, "--contracts-cmd", fakeRunner(dir, { exitCode: 0 })]);
    assert.notEqual(result.status, 0);
    assert.equal(result.json.code, "manifest_invalid");
    assert.match(result.json.error, /exact semver/);
  });
});
