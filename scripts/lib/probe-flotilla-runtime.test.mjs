// The flotilla runtime probe's acpx check is itself a criterion, and it was
// broken for three review rounds: `import("acpx/package.json")` needs an import
// attribute on Node >=22, its bare catch turned the throw into "not installed",
// and the probe exited 2 on machines that HAD acpx — so "probe turns green" was
// unreachable everywhere. This pins the two facts the fix rests on, plus the
// probe's actual end-to-end verdict.
//
// Skips where acpx is not installed: there the probe SHOULD be red/unknown.
// Run: node --test scripts/lib/probe-flotilla-runtime.test.mjs
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const require = createRequire(path.join(REPO, "package.json"));

function installedVersion() {
  try {
    return require("acpx/package.json").version ?? null;
  } catch {
    return null;
  }
}

const PIN = JSON.parse(readFileSync(path.join(REPO, "agent-runner", "flotilla", "flotilla-manifest.json"), "utf8"))?.acpx?.version ?? null;

test("dynamic import of package.json still throws, so the probe must not use it", async () => {
  // Guards the trap, not the fix: if a future Node makes this work, the comment
  // in the probe can be relaxed — until then this assert is why require() is there.
  await assert.rejects(
    () => import("acpx/package.json"),
    (e) => e.code === "ERR_IMPORT_ATTRIBUTE_MISSING" || e.code === "ERR_MODULE_NOT_FOUND",
  );
});

test("createRequire reads the installed acpx version (skip: acpx not installed)", { skip: installedVersion() == null && "acpx not installed" }, () => {
  const version = installedVersion();
  assert.equal(typeof version, "string");
  assert.equal(version, PIN, "installed acpx must match the manifest pin");
});

test("the probe exits 0 with acpxPin.ok when acpx matches the pin (skip: acpx not installed)", { skip: installedVersion() == null && "acpx not installed" }, () => {
  const out = execFileSync(process.execPath, ["scripts/probe-flotilla-runtime.mjs", "--json"], {
    cwd: REPO,
    encoding: "utf8",
    env: { ...process.env, FLOTILLA_ENABLED: "1" },
  });
  const result = JSON.parse(out);
  assert.equal(result.code, 0, `${result.reason}: ${JSON.stringify(result.evidence)}`);
  assert.equal(result.evidence.acpxPin.ok, true);
  assert.equal(result.evidence.acpxPin.installedVersion, PIN);
});

test("the probe is skipped, not red, when the lane is off", () => {
  let stdout = "";
  try {
    stdout = execFileSync(process.execPath, ["scripts/probe-flotilla-runtime.mjs", "--json"], {
      cwd: REPO,
      encoding: "utf8",
      env: { ...process.env, FLOTILLA_ENABLED: "0" },
    });
  } catch (e) {
    // exit 3 is the documented "skipped" state; execFileSync throws on it.
    assert.equal(e.status, 3, `expected skipped (3), got ${e.status}: ${e.stdout}`);
    stdout = e.stdout;
  }
  assert.equal(JSON.parse(stdout).code, 3);
});
