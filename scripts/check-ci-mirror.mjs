#!/usr/bin/env node
// Is the PUBLIC CI repo judging the same code we are working on?
//
// WHY THIS EXISTS
// ---------------
// GitHub Actions run on the public mirror (FindDataTechnology/platform), but the
// work lands on Gitee. Nothing connects the two, so between 2026-11-13 and
// 11-17 the repo accumulated four days of commits while CI / miniapp-ci /
// app-build never executed once. Every gate read "green" because it never ran.
//
// This command answers ONE question and exits non-zero when the answer is bad:
//   does the public repo's snapshot contain the current gitee/main?
//
//   node scripts/check-ci-mirror.mjs            # human output, exit 0/1
//   node scripts/check-ci-mirror.mjs --json     # machine output
//
// Exit codes: 0 = in sync · 1 = behind (needs publish-ci-mirror.mjs) · 2 = could
// not determine (gh/auth/network) — 2 must never be read as "fine".
//
// Being cheap and read-only is the point: this is safe to run on every session
// start and inside any gate.

import { execFileSync } from "node:child_process";

const REPO = "FindDataTechnology/platform";
const JSON_OUT = process.argv.includes("--json");

const run = (cmd, args) =>
  execFileSync(cmd, args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

function report(state, detail) {
  if (JSON_OUT) {
    console.log(JSON.stringify({ state, ...detail }, null, 2));
  } else if (state === "ok") {
    console.log(`✓ CI mirror is current — public repo base ${detail.base.slice(0, 9)} = gitee/main`);
  } else if (state === "behind") {
    console.log(`✗ CI mirror is BEHIND by ${detail.ahead} commit(s)`);
    console.log(`    public repo base : ${detail.base.slice(0, 9)}`);
    console.log(`    gitee/main       : ${detail.head.slice(0, 9)}`);
    console.log(`    gates not judging current code: CI, miniapp-ci, app-build, app-e2e`);
    console.log(`\n  fix: node scripts/make-public-snapshot.mjs --init && node scripts/publish-ci-mirror.mjs`);
  } else {
    console.log(`? could not determine CI mirror state: ${detail.reason}`);
    console.log(`  (this is NOT "fine" — treat it as unknown)`);
  }
  process.exit(state === "ok" ? 0 : state === "behind" ? 1 : 2);
}

// The public repo records the private commit it was cut from. That number IS
// the answer — no local clone of the public repo is needed.
let base;
try {
  const raw = run("gh", ["api", `repos/${REPO}/contents/BUILD-INFO.json`, "--jq", ".content"]);
  base = JSON.parse(Buffer.from(raw, "base64").toString("utf8")).baseCommit;
} catch (e) {
  report("unknown", { reason: `could not read ${REPO}/BUILD-INFO.json (${String(e.message).split("\n")[0].slice(0, 90)})` });
}
if (!base) report("unknown", { reason: "BUILD-INFO.json has no baseCommit" });

// The private head. `gitee/main` is the development truth; origin mirrors it.
let head;
try {
  run("git", ["fetch", "-q", "gitee", "main"]);
  head = run("git", ["rev-parse", "gitee/main"]);
} catch (e) {
  report("unknown", { reason: `could not resolve gitee/main (${String(e.message).split("\n")[0].slice(0, 90)})` });
}

if (base === head) report("ok", { base, head });

// How far behind? Count the commits on main that the snapshot does not contain.
try {
  run("git", ["cat-file", "-e", `${base}^{commit}`]);
} catch {
  // The base commit is not in this clone at all — the mirror is from another
  // line entirely. Still "behind", just for a bigger reason.
  report("behind", { base, head, ahead: "?" });
}

let ahead;
try {
  ahead = Number(run("git", ["rev-list", "--count", `${base}..${head}`]));
} catch {
  report("behind", { base, head, ahead: "?" });
}

report("behind", { base, head, ahead });
