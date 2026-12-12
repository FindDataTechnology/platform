// electrify-tide-gate 2.1/2.2 — whitelist derivation from change docs.
// Run: node --test scripts/test-tide-whitelist-derive.mjs
//
// The derivation lives in the real CLI (scripts/tide-run-backlog.mjs), so these
// fixtures spawn it with --dry-run and read the TIDE_WHITELIST dump. Nothing is
// dispatched; only the same function the backlog runner uses is exercised.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync, spawnSync } from "node:child_process";

const SCRIPT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "tide-run-backlog.mjs");
const CHANGE = "whitelist-fixture";
const dirs = [];

function fixture(tasksMd) {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), "tide-whitelist-"));
  dirs.push(repo);
  const changeDir = path.join(repo, "openspec", "changes", CHANGE);
  fs.mkdirSync(changeDir, { recursive: true });
  fs.writeFileSync(path.join(changeDir, "tasks.md"), tasksMd);
  const git = (...args) => execFileSync("git", ["-C", repo, ...args], { encoding: "utf8" });
  git("init", "-q");
  git("config", "user.email", "tide@example.test");
  git("config", "user.name", "tide");
  git("add", "-A");
  git("commit", "-qm", "base");
  return { repo, changeDir };
}

function derive(repo) {
  const r = spawnSync(process.execPath, [
    SCRIPT, "--changes", CHANGE, "--repo", repo, "--cwd", repo,
    "--db", path.join(repo, "tide-test.db"), "--dry-run", "--no-role",
  ], {
    encoding: "utf8",
    env: { ...process.env, TIDE_WHITELIST_DUMP: "1" },
  });
  assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`);
  const line = r.stdout.split("\n").find((l) => l.startsWith("TIDE_WHITELIST "));
  assert.ok(line, `no whitelist dump in: ${r.stdout}`);
  return JSON.parse(line.slice("TIDE_WHITELIST ".length));
}
test.after(() => {
  for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
});

test("2.1 prose is not a file list: Next.js / index.d.ts / package-lock.json make zero paths", () => {
  const { repo } = fixture(
    "# Tasks\n\nWe use Next.js and index.d.ts here; package-lock.json pins the lockfile.\n"
    + "Edit src/visible.js by hand.\n",
  );
  const list = derive(repo);
  // Only the change-dir scope entry survives; no prose token became a path.
  assert.deepEqual(list, [`openspec/changes/${CHANGE}/`]);
});

test("2.1 fenced code paths are collected", () => {
  const { repo } = fixture(
    "# Tasks\n\n```js\nimport { x } from \"scripts/tide.mjs\";\n```\n\nProse mentions Next.js only.\n",
  );
  const list = derive(repo);
  assert.ok(list.includes("scripts/tide.mjs"), JSON.stringify(list));
  assert.equal(list.some((p) => p.includes("Next")), false);
});

test("2.1 Impact lists are all collected; 2.2 extensions expand only inside a directory path", () => {
  const { repo } = fixture([
    "# Tasks",
    "",
    "## Impact",
    "",
    "- Code: `server/tide-gate.ts` and lib/wave-ledger.js",
    "* Tests: scripts/probe-tide-gate.mjs",
    "1. Config: openspec/changes/ignored.md is skipped",
    "",
    "```text",
    "framework: Next.js",
    "```",
    "",
  ].join("\n"));
  const list = derive(repo);
  for (const p of ["server/tide-gate.ts", "server/tide-gate.tsx", "server/tide-gate.js", "server/tide-gate.jsx",
    "lib/wave-ledger.js", "scripts/probe-tide-gate.mjs"]) {
    assert.ok(list.includes(p), `missing ${p}: ${JSON.stringify(list)}`);
  }
  // Next.js is in a fence, so the base token is visible — but a bare filename
  // must not sprout four extension variants.
  assert.ok(list.includes("Next.js"));
  for (const p of ["Next.ts", "Next.tsx", "Next.jsx"]) {
    assert.equal(list.includes(p), false, `${p} is a bogus variant of a framework name`);
  }
  assert.equal(list.some((p) => p.startsWith("openspec/changes/ignored.md")), false);
});
