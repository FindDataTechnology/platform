// Independent probe for gate-command-shell-dialect round 4 (listener-based finder).
// Re-checks the exact M1 / S1 / N1 cases the round-3 review raised against the
// old regex implementation, plus a repo-wide negative control on real data.
//
// Run: node tmp/probe-bang.mjs
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { findUnquotedBangCommand, loadTaskPlan } from "../server/tide-task-plan.js";

const mk = (entryLines) =>
  ["tasks:", "  - id: '1.1'", "    kind: implement", "    role: tide-implementer", "    change: demo", "    acceptance:", ...entryLines, ""].join("\n");

const base = ["      - id: x", "        kind: command-succeeds"];

// ---- M1: legal containers that must NOT fire ----
const legal = {
  "M1 comment carrying flow shape": mk([...base, "        command: grep -q x f", "        # example of the bug: {id: y, command: ! grep -q residue f}"]),
  "M1 block scalar carrying flow shape": mk([...base, "        command: |", "          {a, command: ! grep -q x f}"]),
  "M1 wrapped double-quoted value": mk([...base, '        command: "echo foo', '        command: ! grep -q x f"']),
  "legal block scalar body": mk([...base, "        command: |", "          ! grep -q x f"]),
  "legal mid-value bang": mk([...base, "        command: echo ! foo"]),
};

// ---- S1: swallowed spellings that MUST be refused ----
const swallowed = {
  "S1 anchor same line": mk([...base, "        command: &a ! grep -q 'residue' f.txt"]),
  "S1 anchor split": mk([...base, "        command: &a", "          ! grep -q 'residue' f.txt"]),
  "S1 explicit key": mk([...base, "        ? command", "        : ! grep -q 'residue' f.txt"]),
  "S1 anchor + comment between": mk([...base, "        command: &a", "          # note", "          ! grep -q x f"]),
};

// ---- N1: target lane, error wording ----
const n1 = mk([
  "      - id: x",
  "        kind: file-contains",
  "        target: ! grep -q residue f.txt",
]);

for (const [name, text] of Object.entries(legal)) {
  const hit = findUnquotedBangCommand(text);
  let loaded = "load:ok";
  try { loadTaskPlan(text); } catch (e) { loaded = `load:REJECTED ${e.errors?.[0]?.code}`; }
  console.log(`${name} -> finder:${hit ? JSON.stringify(hit) : "null"} ${loaded}`);
}

for (const [name, text] of Object.entries(swallowed)) {
  const hit = findUnquotedBangCommand(text);
  let verdict = "ACCEPTED(silent inversion!)";
  try { loadTaskPlan(text); } catch (e) { verdict = `REJECTED ${e.errors?.[0]?.code} line ${hit?.line}`; }
  console.log(`${name} -> finder:${hit ? JSON.stringify(hit) : "null"} ${verdict}`);
}

try {
  loadTaskPlan(n1);
  console.log("N1 target: -> ACCEPTED (BAD)");
} catch (e) {
  console.log(`N1 target: -> REJECTED ${e.errors?.[0]?.code} msg=${JSON.stringify(e.errors[0].message)}`);
}

// ---- negative control on real data: every *.yaml in the repo ----
const skip = new Set([".git", "node_modules", "_repo_import", "repos"]);
const files = [];
const walk = (dir) => {
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    if (ent.name.startsWith(".") && ent.name !== ".") {
      if (ent.name === ".git") continue;
      continue;
    }
    if (skip.has(ent.name)) continue;
    const p = path.join(dir, ent.name);
    if (ent.isDirectory()) walk(p);
    else if (ent.isFile() && /\.ya?ml$/.test(ent.name)) files.push(p);
  }
};
walk(path.resolve(import.meta.dirname, ".."));
let yamlHits = 0;
const hitFiles = [];
for (const f of files) {
  const text = fs.readFileSync(f, "utf8");
  if (findUnquotedBangCommand(text)) { yamlHits += 1; hitFiles.push(f); }
}
console.log(`\nrepo yaml files: ${files.length}, finder hits: ${yamlHits}`);
for (const f of hitFiles) console.log("  hit:", f);

// real tasks.yaml + acceptance.yaml load through the real entry points
const plans = files.filter((f) => f.endsWith("tasks.yaml"));
let planOk = 0;
const planBad = [];
for (const f of plans) {
  try { loadTaskPlan(fs.readFileSync(f, "utf8")); planOk += 1; }
  catch (e) { planBad.push([path.relative(process.cwd(), f), e.errors?.[0]?.code]); }
}
console.log(`real tasks.yaml: ${plans.length}, loaded: ${planOk}, rejected: ${JSON.stringify(planBad)}`);

const { readAcceptanceDecl } = await import("../lib/story-evidence-decl.js");
const decls = files.filter((f) => f.endsWith("acceptance.yaml"));
const declBad = [];
for (const f of decls) {
  const r = readAcceptanceDecl(path.dirname(f));
  if (!r.ok) declBad.push([path.relative(process.cwd(), f), r.errors[0].code]);
}
console.log(`real acceptance.yaml: ${decls.length}, rejected: ${JSON.stringify(declBad)}`);

// ---- dialect pin ----
const r = execFileSync("sh", ["-c", "! grep -q __definitely_absent__ /etc/hosts; echo rc=$?"], { encoding: "utf8" }).trim();
console.log(`dialect pin: ${r}`);
