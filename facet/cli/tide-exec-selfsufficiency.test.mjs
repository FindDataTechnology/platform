// ── facet-cli-tide-script-selfsufficiency regression tests ───────────────────
//
// The defect these pin (measured on the published 0.5.4): every exec-type tide
// subcommand died on a clean install with
//   Cannot find module '<pkg>/facet/cli/scripts/tide-run-backlog.mjs'
// because the bundle exec'd `path.join(HOME_DIR, "scripts", …)` — a directory
// that exists neither in git nor in the tarball. Three properties replace it:
//
//   1. the scripts expose `main(argv)` and are IMPORT-safe (importing one must
//      not run a dispatch) — the bundle calls them in process;
//   2. `resolveTideScript` is a transitional file fallback whose four states are
//      pinned here (HOME hit / env override / REPO hit / all-miss lists every
//      path it tried);
//   3. the built bundle must CONTAIN the three modules and must not exec a
//      package-external path — checked statically here (and by a real run in
//      scripts/build-facet-cli.mjs after every build).
//
//   node --test facet/cli/tide-exec-selfsufficiency.test.mjs
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { bundleSelfSufficiencyProblems, smokeFailure, undeclaredBundleDependencies } from "../../scripts/build-facet-cli.mjs";
import { buildDispatchArgv, buildPairRepairArgv, resolveTideScript, runTideScript } from "../../scripts/tide.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, "..", "..");
const BUNDLE = path.join(REPO, "facet", "cli", "dist", "facet.js");

const tmp = () => mkdtempSync(path.join(tmpdir(), "tide-exec-"));
const withScript = (dir, name) => {
  mkdirSync(path.join(dir, "scripts"), { recursive: true });
  writeFileSync(path.join(dir, "scripts", name), "// stub\n");
  return dir;
};

// ── 1. resolveTideScript: the four states ───────────────────────────────────

test("resolveTideScript: HOME_DIR/scripts hit wins", () => {
  const home = withScript(tmp(), "tide-run-backlog.mjs");
  const repo = tmp();
  const found = resolveTideScript("tide-run-backlog.mjs", { homeDir: home, repo, env: {} });
  assert.equal(found, path.join(home, "scripts", "tide-run-backlog.mjs"));
});

test("resolveTideScript: TIDE_SCRIPTS_DIR overrides the REPO fallback", () => {
  const home = tmp(); // no package copy
  const repo = withScript(tmp(), "tide-pair-repair.mjs"); // cwd guess exists
  const envDir = tmp(); // explicit override points AT the script dir itself
  writeFileSync(path.join(envDir, "tide-pair-repair.mjs"), "// stub\n");
  const found = resolveTideScript("tide-pair-repair.mjs", {
    homeDir: home,
    repo,
    env: { TIDE_SCRIPTS_DIR: envDir },
  });
  assert.equal(found, path.join(envDir, "tide-pair-repair.mjs"), "explicit override must beat the cwd heuristic");
});

test("resolveTideScript: REPO/scripts hit when nothing else has the file", () => {
  const home = tmp();
  const repo = withScript(tmp(), "tide-env-round.mjs");
  const found = resolveTideScript("tide-env-round.mjs", { homeDir: home, repo, env: {} });
  assert.equal(found, path.resolve(repo, "scripts", "tide-env-round.mjs"));
});

test("resolveTideScript: all-miss throws and NAMES EVERY path it tried", () => {
  const home = tmp();
  const repo = tmp();
  const envDir = tmp();
  assert.throws(
    () => resolveTideScript("tide-run-backlog.mjs", { homeDir: home, repo, env: { TIDE_SCRIPTS_DIR: envDir } }),
    (err) => {
      assert.equal(err.code, "TIDE_SCRIPT_NOT_FOUND");
      assert.equal(err.tried.length, 3);
      // The original bug was a bare "Cannot find module <one guess>". Every
      // attempted absolute path must be in the message, or an operator cannot
      // tell which of the three impossible-looking paths was checked.
      for (const tried of err.tried) assert.ok(err.message.includes(tried), `message omits ${tried}`);
      assert.doesNotMatch(err.message, /^Cannot find module/);
      return true;
    },
  );
});

// ── 2. argv builders: the in-process call must look like the old exec ───────

test("buildDispatchArgv carries changes/repo/cwd/db and the passthrough flags", () => {
  const argv = ["dispatch", "--changes", "a,b", "--repo", ".", "--cwd", ".", "--runner", "acp", "--model", "m1", "--dry-run", "--allow-in-flight"];
  const out = buildDispatchArgv(argv, "/tmp/x.db");
  assert.deepEqual(out, [
    "--changes", "a,b",
    "--repo", path.resolve("."),
    "--cwd", path.resolve("."),
    "--db", "/tmp/x.db",
    "--runner", "acp",
    "--model", "m1",
    "--dry-run",
    "--allow-in-flight",
  ]);
});

test("buildPairRepairArgv leads with the change id and keeps --status/--json/--dry-run", () => {
  const argv = ["pair-repair", "some-change", "--wave", "w1", "--dry-run", "--json", "--status"];
  const out = buildPairRepairArgv(argv, "some-change", "/tmp/x.db");
  assert.deepEqual(out, [
    "some-change",
    "--repo", path.resolve("."),
    "--cwd", path.resolve("."),
    "--db", "/tmp/x.db",
    "--wave", "w1",
    "--dry-run",
    "--json",
    "--status",
  ]);
});

// ── 3. main(argv) exists and importing a script runs NOTHING ────────────────
// If a script re-gained top-level execution, importing it here would exit the
// test process with the script's code (2: --changes missing, 3: refused) — the
// file-level red is the evidence, not a mock.

test("all three worker scripts export main(argv) and import without side effects", async () => {
  const db = path.join(tmp(), "import.db");
  process.env.TIDE_DB = db;
  const modules = await Promise.all([
    import("../../scripts/tide-run-backlog.mjs"),
    import("../../scripts/tide-pair-repair.mjs"),
    import("../../scripts/tide-env-round.mjs"),
  ]);
  for (const mod of modules) assert.equal(typeof mod.main, "function");
  assert.equal(existsSync(db), false, "importing the scripts must not open a ledger or create a wave");
});

test("runTideScript runs the module IN PROCESS (no package-external file)", async () => {
  const logs = [];
  const original = console.log;
  console.log = (...args) => logs.push(args.join(" "));
  try {
    // `--help` returns 0 without touching the ledger. The pre-fix path exec'd
    // <pkg>/facet/cli/scripts/tide-env-round.mjs → ENOENT throw.
    const code = await runTideScript("tide-env-round.mjs", ["--help"]);
    assert.equal(code, 0);
  } finally {
    console.log = original;
  }
  assert.match(logs.join("\n"), /用法: tide env-round/);
});

test("runTideScript keeps the file fallback for a name the bundle does not inline", async () => {
  const calls = [];
  const exec = (command, args, options) => calls.push({ command, args, options });
  const code = await runTideScript("not-inlined.mjs", ["--x"], {
    cwd: "/tmp",
    exec,
    resolve: (name) => `/resolved/${name}`,
  });
  assert.equal(code, 0);
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].args, ["/resolved/not-inlined.mjs", "--x"]);
  assert.equal(calls[0].options.cwd, "/tmp");
});

// ── 4. build gate: judge + static bundle shape ──────────────────────────────

const okCase = { expectCode: 0, expectText: "card(s) planned" };

test("smokeFailure passes a clean run", () => {
  assert.equal(smokeFailure({ name: "tide dispatch", status: 0, output: "1 card(s) planned, nothing dispatched." }, okCase), null);
});

test("smokeFailure goes red on the ORIGINAL defect's error text", () => {
  const failure = smokeFailure(
    { name: "tide dispatch", status: 1, output: "Error: Cannot find module '/pkg/facet/cli/scripts/tide-run-backlog.mjs'" },
    okCase,
  );
  assert.match(failure, /module missing/);
});

test("smokeFailure goes red on a wrong exit code and on a missing feature string", () => {
  assert.match(smokeFailure({ name: "tide dispatch", status: 3, output: "" }, okCase), /exit 3, expected 0/);
  assert.match(smokeFailure({ name: "tide dispatch", status: 0, output: "nothing here" }, okCase), /missing "card\(s\) planned"/);
});

test("bundleSelfSufficiencyProblems accepts a bundle that inlines all three", () => {
  const text = [
    'var tide_run_backlog = __esm({ "scripts/tide-run-backlog.mjs"() {} });',
    'var tide_pair_repair = __esm({ "scripts/tide-pair-repair.mjs"() {} });',
    'var tide_env_round = __esm({ "scripts/tide-env-round.mjs"() {} });',
  ].join("\n");
  assert.deepEqual(bundleSelfSufficiencyProblems(text), []);
});

test("bundleSelfSufficiencyProblems goes red on exec'ing HOME_DIR/scripts or a missing inline", () => {
  const execs = 'const args = [path.join(HOME_DIR, "scripts", "tide-run-backlog.mjs")];';
  assert.match(bundleSelfSufficiencyProblems(execs).join("\n"), /HOME_DIR/);

  const missing = bundleSelfSufficiencyProblems('"scripts/tide-run-backlog.mjs"()').join("\n");
  assert.match(missing, /does not inline scripts\/tide-pair-repair\.mjs/);
  assert.match(missing, /does not inline scripts\/tide-env-round\.mjs/);
});

test("scripts/tide.mjs no longer execs a package-external path as the primary call", () => {
  const source = readFileSync(path.join(REPO, "scripts", "tide.mjs"), "utf8");
  assert.doesNotMatch(source, /join\(HOME_DIR,\s*"scripts"/, "the removed primary exec path came back");
  // The three subcommands must go through the in-process runner.
  assert.match(source, /runTideScript\("tide-run-backlog\.mjs"/);
  assert.match(source, /runTideScript\("tide-pair-repair\.mjs"/);
  assert.match(source, /runTideScript\("tide-env-round\.mjs"/);
});

// Post-build evidence, when a dist exists (CI builds before unit shards; a bare
// checkout has no dist and this skips rather than pretending to have checked).
test("built bundle contains the three inlined modules and no HOME_DIR exec", { skip: !existsSync(BUNDLE) }, () => {
  const problems = bundleSelfSufficiencyProblems(readFileSync(BUNDLE, "utf8"));
  assert.deepEqual(problems, []);
});

test("undeclaredBundleDependencies finds external imports missing from package.json", () => {
  const pkg = { dependencies: { express: "^4.21.0", "pg": "^8.23.1" }, peerDependencies: { "@scope/peer": "^1.0.0" } };
  const text = [
    'import path from "node:path";',
    'import express from "express";',
    'import multer from "multer";',
    'import ws from "ws";',
    'import peer from "@scope/peer";',
  ].join("\n");
  assert.deepEqual(undeclaredBundleDependencies(text, pkg), ["multer", "ws"]);
  assert.deepEqual(undeclaredBundleDependencies(text, { dependencies: { express: "1", multer: "1", ws: "1" }, peerDependencies: { "@scope/peer": "1" } }), []);
});

test("built bundles declare every external package they import", { skip: !existsSync(BUNDLE) }, () => {
  const pkg = JSON.parse(readFileSync(path.join(HERE, "package.json"), "utf8"));
  const built = [BUNDLE];
  if (process.env.FACET_BUILD_BOARD === "1") built.push(path.join(HERE, "dist", "board", "index.js"));
  for (const file of built) {
    assert.ok(existsSync(file), `missing built bundle ${file}`);
    assert.deepEqual(undeclaredBundleDependencies(readFileSync(file, "utf8"), pkg), [], `${file} imports undeclared runtime deps`);
  }
});
