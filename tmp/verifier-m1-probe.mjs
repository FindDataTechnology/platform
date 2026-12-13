// Repro probe for gate-command-shell-dialect (review M1 + S3).
// Run from the repo root:  node tmp/verifier-m1-probe.mjs
// Writes REAL files to a temp dir and goes through the REAL entry points
// (`loadTaskPlanFile`, `readAcceptanceDecl`) — no in-memory shortcuts.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { loadTaskPlanFile } from "../server/tide-task-plan.js";
import { readAcceptanceDecl } from "../lib/story-evidence-decl.js";
import { evaluateAcceptance } from "../facet/acceptance/acceptance.js";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gate-dialect-probe-"));
const tasksYaml = (entryLines) =>
  ["tasks:", "  - id: '1.1'", "    kind: implement", "    acceptance:", ...entryLines, ""].join("\n");

const plans = {
  "same-line": ["      - id: x", "        kind: command-succeeds", "        command: ! grep -q 'residue' f.txt"],
  "next-line": ["      - id: x", "        kind: command-succeeds", "        command:", "          ! grep -q 'residue' f.txt"],
  flow: ["      - {id: x, kind: command-succeeds, command: ! grep -q 'residue' f.txt}"],
  "dash-wrapped": ["      - command:", "          ! grep -q 'residue' f.txt"],
  quoted: ["      - id: x", "        kind: command-succeeds", '        command: "! grep -q residue f.txt"'],
  plain: ["      - id: x", "        kind: command-succeeds", "        command: grep -q residue f.txt"],
};

for (const [name, lines] of Object.entries(plans)) {
  const file = path.join(dir, `tasks-${name}.yaml`);
  fs.writeFileSync(file, tasksYaml(lines));
  try {
    const plan = loadTaskPlanFile(file);
    console.log("tasks.yaml", name, JSON.stringify({ accepted: true, target: plan.tasks[0].acceptance[0].target ?? plan.tasks[0].acceptance[0].command }));
  } catch (err) {
    console.log("tasks.yaml", name, JSON.stringify({ accepted: false, code: err.code, first: err.errors?.[0]?.code, message: err.message }));
  }
}

const decl = (entryLines) => ["scenarios:", "  - story: us-demo-add-only-diff", "    scenario: ac-demo-1", "    kind: command-succeeds", ...entryLines, ""].join("\n");
const decls = {
  "same-line": ["    command: ! grep -q 'residue' f.txt"],
  "next-line": ["    command:", "      ! grep -q 'residue' f.txt"],
  quoted: ['    command: "! grep -q residue f.txt"'],
};
for (const [name, lines] of Object.entries(decls)) {
  const d = fs.mkdtempSync(path.join(dir, `decl-${name}-`));
  fs.writeFileSync(path.join(d, "acceptance.yaml"), decl(lines));
  const r = readAcceptanceDecl(d);
  console.log("acceptance.yaml", name, JSON.stringify({ ok: r.ok, first: r.errors[0]?.code ?? null, target: r.scenarios[0]?.target ?? null }));
}
console.log("probe dir:", dir);

// 判据 3 — the pack-dashboard-lint-fix form (a real plan, a real evaluator, a
// real `sh -c`) must still judge normally; the guard must not block it.
try {
  const pack = loadTaskPlanFile("openspec/changes/pack-dashboard-lint-fix/tasks.yaml");
  const acc = pack.tasks.flatMap((t) => t.acceptance ?? []).filter((a) => a.id === "no-prototype-builtin");
  const res = evaluateAcceptance(acc, { facts: { runCommand: true, workspace: process.cwd() }, success: false, artifacts: [], output: "" });
  console.log("pack-form no-prototype-builtin", JSON.stringify(res.machine.map((m) => ({ id: m.id, outcome: m.outcome }))));
} catch (err) {
  console.log("pack-form", JSON.stringify({ error: String(err?.message ?? err) }));
}
