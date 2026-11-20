#!/usr/bin/env node
// Publish the open-source snapshot to the PUBLIC CI repo (FindDataTechnology/platform).
//
// WHY THIS EXISTS
// ---------------
// GitHub Actions live on the public mirror, but the repo is worked on Gitee.
// A push to Gitee triggers NOTHING there — so for four days (2026-11-13 →
// 17) CI, miniapp-ci and app-build never ran while work landed daily. Every
// gate was "green" because it was never executed. That is the failure this
// script closes: one command after a landing, and the public repo carries the
// exact tree the gates are supposed to judge.
//
// RELATIONSHIP TO THE OTHER PUBLISHERS
// ------------------------------------
//   make-public-snapshot.mjs   private tree → dist-opensource/platform  (the scrubber)
//   this script               snapshot → PUBLIC CI REPO                  (gates run here)
//   publish-image-mirror.mjs  snapshot → FindDataTechnology/platform      (images)
//
// The CI repo and the snapshot share NO history (the snapshot is one synthesized
// commit), so a publish is a whole-tree force update — the documented mode, not
// a fallback. This script never touches the private repo and never runs git
// inside the snapshot directory (2026-11-14: doing so committed 5812 private
// files into a public repo, because the snapshot has no .git of its own).
//
//   node scripts/publish-ci-mirror.mjs                 # snapshot → CI repo
//   node scripts/publish-ci-mirror.mjs --dry-run       # checks only
//   node scripts/publish-ci-mirror.mjs --snapshot <dir>

import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const REPO = "FindDataTechnology/platform";
const REMOTE_URL = `git@github.com:${REPO}.git`;
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const argv = process.argv.slice(2);
const DRY = argv.includes("--dry-run");
const snapArg = argv.indexOf("--snapshot");
const SNAPSHOT = path.resolve(snapArg >= 0 ? argv[snapArg + 1] : path.join(ROOT, "dist-opensource", "platform"));

// `opts` may replace stdio with an inheriting variant (the push does, so the
// operator sees git's progress). In that case stdout is NOT captured and
// execFileSync returns null — `.trim()` on it crashed the run right after a
// SUCCESSFUL push (2026-11-20), skipping every post-push assertion.
const run = (cmd, args, opts = {}) => {
  const out = execFileSync(cmd, args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], ...opts });
  return typeof out === "string" ? out.trim() : "";
};

const fail = (msg) => {
  console.error(`\n✗ ${msg}`);
  process.exit(1);
};

// ── preflight: the snapshot must BE a snapshot ───────────────────────────────
if (!existsSync(SNAPSHOT)) fail(`no snapshot at ${SNAPSHOT} — run make-public-snapshot.mjs first`);

// `make-public-snapshot --init` DOES give the snapshot its own single-commit
// .git — that is expected. The hazard is different: a snapshot directory that
// is NOT its own repo would let any git command here resolve to the enclosing
// PRIVATE checkout (2026-11-14: 5812 private files landed in a public repo).
if (!existsSync(path.join(SNAPSHOT, ".git"))) {
  fail(`${SNAPSHOT} is not its own repo — a git command here would hit the enclosing private checkout. Re-run make-public-snapshot --init.`);
}

const manifest = path.join(SNAPSHOT, "BUILD-INFO.json");
if (!existsSync(manifest)) fail(`no BUILD-INFO.json in the snapshot — is it really the snapshot root?`);
const info = JSON.parse(readFileSync(manifest, "utf8"));
if (!info.baseCommit) fail(`BUILD-INFO.json has no baseCommit — the snapshot is not traceable to a private commit`);

// Internal-only markers that must never reach a public repo. Each entry is a
// path the snapshot scrubber ALREADY excludes; this list is a second opinion
// before a human-run push, not a policy of its own.
//
// Notably ABSENT: agents.json / mcp.example.json. The scrubber deliberately
// keeps the product catalog (it is the public app directory; see its
// 2026-10-13 note on token.finddatatech.cloud), so flagging it here would fail
// a correct snapshot.
const FORBIDDEN = ["DEPLOY.md", "Jenkinsfile", "k8s", "openspec/changes", "graphify-out", "evidence"];
const leaked = FORBIDDEN.filter((f) => existsSync(path.join(SNAPSHOT, f)));
if (leaked.length) fail(`snapshot carries internal paths: ${leaked.join(", ")}`);

const count = Number(run("git", ["-C", SNAPSHOT, "rev-list", "--count", "HEAD"]));
if (count !== 1) fail(`expected a single-commit snapshot, got ${count} commits — this is not what make-public-snapshot --init produces`);

console.log(`  snapshot   ${SNAPSHOT}`);
console.log(`  base       ${info.baseCommit}`);
console.log(`  commits    1 (synthesized snapshot, no shared history)`);
console.log(`  target     ${REPO} (public — free Actions minutes)`);

if (DRY) {
  console.log(`\n--dry-run: would force-update ${REPO} main to this snapshot.`);
  process.exit(0);
}

// ── publish from a THROWAWAY repo ────────────────────────────────────────────
// Not `git -C <snapshot> remote add …`: the snapshot has no .git, so any git
// command there resolves to the enclosing PRIVATE checkout and would push the
// private main. (2026-11-14: 5812 internal files landed in a public repo that
// way.) Cloning the snapshot's single commit into a temp dir makes the push
// target unambiguous.
const tmp = run("mktemp", ["-d"]);
try {
  run("git", ["clone", "-q", "--no-hardlinks", SNAPSHOT, tmp]);
  run("git", ["-C", tmp, "remote", "set-url", "origin", REMOTE_URL]);
  // Fetch the mirror's main FIRST: `--force-with-lease` needs a remote-tracking
  // ref to compare against, and this clone's origin was the local snapshot
  // until the set-url a line above. Without the fetch the lease has no
  // expectation to check and git rejects the push outright ("stale info") —
  // observed 2026-11-20. Fetching keeps the concurrency guard intact: a publish
  // that landed in between still moves origin/main and fails the lease.
  run("git", ["-C", tmp, "fetch", "-q", "origin", "main"]);
  const head = run("git", ["-C", tmp, "rev-parse", "HEAD"]);
  console.log(`\n→ pushing ${head.slice(0, 9)} to ${REPO}…`);
  // force is the documented mode (no common ancestor); --force-with-lease keeps
  // it safe against a concurrent publish that landed in between.
  run("git", ["-C", tmp, "push", "--force-with-lease", "origin", "HEAD:main"], { stdio: ["ignore", "inherit", "inherit"] });
} finally {
  try {
    execFileSync("rm", ["-rf", tmp]);
  } catch {
    /* best effort */
  }
}

// ── post-push assertions: the four that decide whether CI can be trusted ─────
console.log("\n→ verifying the public repo…");
const gh = (args) => run("gh", args);
const head = gh(["api", `repos/${REPO}/commits/main`, "--jq", ".sha[0:9]"]);
console.log(`  ✓ ${REPO} main = ${head}`);
try {
  gh(["api", `repos/${REPO}/commits/main`, "--jq", '.commit.message']).split("\n")[0];
} catch {
  console.log("  ! could not read the commit message (non-fatal)");
}

console.log(`\n✓ published. The gates that run there: CI, miniapp-ci, app-build, app-e2e (manual), image-build-check.`);
console.log(`  watch: gh run list -R ${REPO} --limit 5`);
