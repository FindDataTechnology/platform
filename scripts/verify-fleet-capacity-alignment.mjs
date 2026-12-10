#!/usr/bin/env node
// ── verify-fleet-capacity-alignment: the three parallelism numbers agree ────
//
//   node scripts/verify-fleet-capacity-alignment.mjs   # exit 0 aligned / 1 drifted
//
// tide's fan-out is governed by three numbers that MUST agree (spec:
// tide-fleet-capacity): the `--limit` default on `tide dispatch` /
// `tide-run-backlog`, and the session budget's `maxChildrenPerSession`. This
// script reads the flag default straight from the source literals (the values a
// user actually gets) and compares them to sessionBudgetLimits(). A drift means
// the operator believes one fan-out and gets another.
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
console.log(JSON.stringify({ maxChildrenPerSession: children, limitDefaults: found, maxLive: limits.maxLive, aligned: drifted.length === 0 }, null, 2));
if (drifted.length > 0) {
  console.error(`verify-fleet-capacity: DRIFT — --limit default(s) ${[...new Set(drifted)].join(", ")} != maxChildrenPerSession ${children}; change the flag default, the env (TIDE_SESSION_MAX_CHILDREN) and the deployment config together`);
  process.exit(1);
}
console.log("verify-fleet-capacity: OK — --limit default == maxChildrenPerSession");
