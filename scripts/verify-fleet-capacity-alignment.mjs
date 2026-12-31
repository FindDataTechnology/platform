#!/usr/bin/env node
// ── verify-fleet-capacity-alignment: the numbers agree AND they are consumed ─
//
//   node scripts/verify-fleet-capacity-alignment.mjs   # exit 0 aligned / 1 drifted
//
// tide's fan-out is governed by three numbers that MUST agree (spec:
// tide-fleet-capacity): the `--limit` default on `tide dispatch` /
// `tide-run-backlog`, and the session budget's `maxChildrenPerSession`. This
// script reads the flag default straight from the source literals (the values a
// user actually gets) and compares them to sessionBudgetLimits(). A drift means
// the operator believes one fan-out and gets another.
//
// Numbers alone are only arithmetic: the gate ALSO asserts that run-backlog
// calls admitSession/closeSession, so "aligned" cannot be green while the
// dispatch path ignores the budget (tide-budget-enforcement).
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const { sessionBudgetLimits } = await import(path.join(REPO, "lib/wave-ledger.js"));

function limitDefaultsIn(file) {
  const src = readFileSync(path.join(REPO, file), "utf8");
  const out = [];
  const re = /arg\("limit",\s*"(\d+)"\)/g;
  for (;;) {
    const m = re.exec(src);
    if (m === null) break;
    out.push(Number(m[1]));
  }
  return out;
}

// The name of this gate is "capacity alignment", not "capacity arithmetic":
// matching numbers are worthless if the dispatch path never consumes the
// budget table. So the wiring itself is asserted — comments stripped first, or
// `// admitSession(...)` (the exact way someone disables it) would read as a
// live call.
function stripComments(src) {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:\\])\/\/.*$/gm, "$1");
}

function missingBudgetWiring(file) {
  const src = stripComments(readFileSync(path.join(REPO, file), "utf8"));
  return [
    /\badmitSession\s*\(/.test(src) ? null : "admitSession",
    /\bcloseSession\s*\(/.test(src) ? null : "closeSession",
  ].filter(Boolean);
}

const limits = sessionBudgetLimits();
const children = limits.maxChildrenPerSession;
const found = [
  ...limitDefaultsIn("scripts/tide-run-backlog.mjs"),
  // `tide dispatch` delegates to tide-run-backlog, so the single source of the
  // default literal is the backlog driver; a dispatch-side literal (if one ever
  // appears) is checked the same way.
  ...limitDefaultsIn("scripts/tide.mjs"),
];

if (found.length === 0) {
  console.error("verify-fleet-capacity: no `arg(\"limit\", \"<n>\")` default found — the flag moved; update this script");
  process.exit(1);
}
const drifted = found.filter((n) => n !== children);
const wiringMissing = missingBudgetWiring("scripts/tide-run-backlog.mjs");
console.log(JSON.stringify({
  maxChildrenPerSession: children,
  limitDefaults: found,
  maxLive: limits.maxLive,
  budgetWiring: { file: "scripts/tide-run-backlog.mjs", missing: wiringMissing },
  aligned: drifted.length === 0 && wiringMissing.length === 0,
}, null, 2));
if (drifted.length > 0) {
  console.error(`verify-fleet-capacity: DRIFT — --limit default(s) ${[...new Set(drifted)].join(", ")} != maxChildrenPerSession ${children}; change the flag default, the env (TIDE_SESSION_MAX_CHILDREN) and the deployment config together`);
  process.exit(1);
}
if (wiringMissing.length > 0) {
  console.error(`verify-fleet-capacity: WIRING MISSING — scripts/tide-run-backlog.mjs no longer calls ${wiringMissing.join(", ")}; the numbers align but tide dispatch does not consume the budget (tide-budget-enforcement)`);
  process.exit(1);
}
console.log("verify-fleet-capacity: OK — --limit default == maxChildrenPerSession and run-backlog consumes the budget");
