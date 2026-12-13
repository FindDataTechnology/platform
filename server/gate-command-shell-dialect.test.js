// ── tasks.yaml `!` negation: two-state test (gate-command-shell-dialect 1.1) ──
//
// The defect this pins (measured 2026-12-12, openspec/changes/
// gate-command-shell-dialect/notes/patch-1797055915.md):
// `command: ! grep -q 'residue' f` is NOT a negated shell line. In YAML `!`
// opens a TAG, so js-yaml consumes it and hands back `grep -q 'residue' f` —
// the negation is dropped and the criterion INVERTS: a correct delivery is
// judged `fail`. `!` is a POSIX reserved word and `sh -c '! …'` exits 0, so the
// shell is not the fault; the YAML spelling is.
//
// The guard must not enumerate spellings (the first two rounds did, and each
// round leaked: review M1 found wrapped/flow missed, S1 found `&anchor` and
// explicit `? command` missed, while comments / block scalars / wrapped quoted
// values were false positives). It observes the ACTUAL parse instead: js-yaml
// reports every node it resolved with the non-specific `!` tag to the `listener`
// hook, so a bare tag is seen wherever and however it was written — and never in
// a quoted scalar, block scalar or comment, where no tag exists.
//
// RED   (refused table): every spelling that really swallows the `!` (premise
//       asserted first) is refused by name (`acceptance_bang_unquoted`) with
//       the line that carries the `!` — same-line, wrapped, flow, compact dash,
//       quoted key, space before colon, anchor (same line / split / comment
//       between), explicit key, multi-line plain scalar.
// GREEN (legal table): quoted values (single / double / multi-line), block
//       scalars (`|` / `>`), comments, mid-value `!`, `!!str` load normally;
//       `!=` is still js-yaml's own `yaml_invalid`, not a mislabelled bang.
// GREEN (case 10):  the quoted spelling loads and the evaluator answers
//                   pass / fail correctly on real files — proof the fix did not
//                   turn the criterion into a tautology.
// PIN   (case 11):  `sh -c '! …'` exits 0 — the dialect premise. If the executor
//                   ever stops honouring POSIX `!`, this goes red before a card does.
// PIN   (oracle):   if a future js-yaml drops the `listener` hook, the refused
//                   table goes red (finder returns null → plan loads) before a card inverts.
//
// Run: node --test server/gate-command-shell-dialect.test.js
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import yaml from "js-yaml";

import { findUnquotedBangCommand, loadTaskPlan } from "./tide-task-plan.js";
import { evaluateAcceptance } from "../facet/acceptance/acceptance.js";
import { readAcceptanceDecl } from "../lib/story-evidence-decl.js";

// Header of a minimal valid plan; the acceptance entry opens on line 7, so an
// entry body line at index k of the array is on plan line 7 + k.
const planHeader = () => [
  "tasks:",
  "  - id: '1.1'",
  "    kind: implement",
  "    role: tide-implementer",
  "    change: demo",
  // 2026-12-13 files_required 闸：夹具补一个最小 files 声明（判点是 `!` 方言，
  // 不是 files 校验）。
  "    files: [server/tide-task-plan.js]",
  "    acceptance:",
];
const plan = (...entryLines) => [...planHeader(), ...entryLines, ""].join("\n");
const entry = (...lines) => plan("      - id: no-residue", "        kind: command-succeeds", ...lines);

// Every spelling below was measured (node v26.13.0 / js-yaml 4.3.2) to parse
// into a `command` with the `!` gone. `line` is where the `!` sits.
const refused = {
  "same-line `command: ! …`": { text: entry("        command: ! grep -q 'residue' f.txt"), line: 10 },
  "wrapped value on the next line": { text: entry("        command:", "          ! grep -q 'residue' f.txt"), line: 11 },
  "flow mapping `{…, command: ! …}`": { text: plan("      - {id: no-residue, kind: command-succeeds, command: ! grep -q 'residue' f.txt}"), line: 8 },
  "dash plus wrapped value": { text: plan("      - command:", "          ! grep -q 'residue' f.txt"), line: 9 },
  "compact dash `- command: ! …`": { text: plan("      - command: ! grep -q 'residue' f.txt", "        id: no-residue", "        kind: command-succeeds"), line: 8 },
  "quoted key `'command': ! …`": { text: entry("        'command': ! grep -q 'residue' f.txt"), line: 10 },
  "space before colon `command : ! …`": { text: entry("        command : ! grep -q 'residue' f.txt"), line: 10 },
  "anchor on the same line `command: &a ! …`": { text: entry("        command: &a ! grep -q 'residue' f.txt"), line: 10 },
  "anchor split from its value": { text: entry("        command: &a", "          ! grep -q 'residue' f.txt"), line: 11 },
  "anchor with a comment between": { text: entry("        command: &a", "          # note", "          ! grep -q x f"), line: 12 },
  "explicit key `? command` / `: ! …`": { text: entry("        ? command", "        : ! grep -q 'residue' f.txt"), line: 11 },
  "multi-line plain scalar starting with `!`": { text: entry("        command: ! grep -q x", "          f.txt"), line: 10 },
};

const parsedTarget = (text) => {
  const e = yaml.load(text).tasks[0].acceptance[0];
  return e.command ?? e.target;
};

test("the finder's premise holds: each refused spelling really loses the `!` through the parser", () => {
  for (const [name, { text }] of Object.entries(refused)) {
    assert.ok(
      !String(parsedTarget(text)).startsWith("!"),
      `${name}: js-yaml must drop the leading \`!\` — that is the bug the guard exists for`,
    );
  }
});

test("every swallowed spelling is refused by name on the line that carries the `!`", () => {
  for (const [name, { text, line }] of Object.entries(refused)) {
    assert.deepEqual(
      findUnquotedBangCommand(text),
      { line, source: text.split(/\r?\n/)[line - 1].trim() },
      `${name}: the finder must report the evidence line`,
    );
    assert.throws(
      () => loadTaskPlan(text),
      (err) =>
        err.code === "TASK_PLAN_INVALID" &&
        err.errors[0].code === "acceptance_bang_unquoted" &&
        err.errors[0].field === "acceptance.target" &&
        new RegExp(`line ${line}\\b`).test(err.message),
      `${name}: an unquoted \`!\` must be a named registration refusal carrying line ${line}`,
    );
  }
});

test("legal containers never fire: quotes, block scalars, comments, `!!str`, mid-value `!`", () => {
  const legal = {
    "double-quoted value": { text: entry('        command: "! grep -q x f"'), target: "! grep -q x f" },
    "single-quoted value": { text: entry("        command: '! grep -q x f'"), target: "! grep -q x f" },
    "block scalar `|`": { text: entry("        command: |", "          ! grep -q x f"), target: "! grep -q x f\n" },
    "block scalar `>`": { text: entry("        command: >", "          ! grep -q x f"), target: "! grep -q x f\n" },
    "comment that shows the flow shape": {
      text: entry("        command: grep -q x f", "        # example of the bug: {id: y, command: ! grep -q residue f}"),
      target: "grep -q x f",
    },
    "flow mapping with a quoted value": { text: plan('      - {id: no-residue, kind: command-succeeds, command: "! grep -q x f"}'), target: "! grep -q x f" },
    "wrapped quoted value": { text: entry('        command: "echo foo', '        command: ! grep -q x f"'), target: "echo foo command: ! grep -q x f" },
    "explicit standard tag `!!str`": { text: entry("        command: !!str foo"), target: "foo" },
    "`!` in the middle of a plain value": { text: entry("        command: echo ! foo"), target: "echo ! foo" },
  };
  for (const [name, { text, target }] of Object.entries(legal)) {
    assert.equal(findUnquotedBangCommand(text), null, `${name}: must not be mistaken for a swallowed tag`);
    assert.equal(loadTaskPlan(text).tasks[0].acceptance[0].target, target, `${name}: must load with its value intact`);
  }
  // `!=` is not a YAML tag at all: js-yaml refuses the document itself, and the
  // guard must not mislabel that refusal as a bang.
  assert.equal(findUnquotedBangCommand(entry("        command: != foo")), null);
  assert.throws(
    () => loadTaskPlan(entry("        command: != foo")),
    (err) => err.errors[0].code === "yaml_invalid",
    "`!=` keeps its existing yaml_invalid verdict",
  );
});

test("case 10 (GREEN): quoted `!` loads and judges both states correctly", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bang-dialect-"));
  fs.writeFileSync(path.join(dir, "clean.txt"), "Object.hasOwn(files, entry)\n");
  fs.writeFileSync(path.join(dir, "dirty.txt"), "hasOwnProperty.call(files, entry)\n");

  // The grep input must be a file that EXISTS in the workspace: `grep` exits 2
  // on a missing file and `!` turns that into 0, which would make this case
  // pass for the wrong reason.
  const text = entry('        command: "! grep -q hasOwnProperty.call clean.txt"');
  const target = loadTaskPlan(text).tasks[0].acceptance[0].target;
  assert.equal(target, "! grep -q hasOwnProperty.call clean.txt", "quoting must keep the `!` through the parse");

  const judge = (workspace) =>
    evaluateAcceptance(
      [{ id: "no-residue", kind: "command-succeeds", target }],
      { facts: { runCommand: true, workspace }, success: false, artifacts: [], output: "" },
    ).machine[0].outcome;

  assert.equal(judge(dir), "pass"); // no residue → negation holds → pass
  fs.copyFileSync(path.join(dir, "dirty.txt"), path.join(dir, "clean.txt"));
  assert.equal(judge(dir), "fail"); // residue present → fail (criterion still points the right way)
});

test("case 11 (PIN): POSIX sh honours `!`", () => {
  const r = spawnSync("sh", ["-c", "! grep -q __definitely_absent__ /etc/hosts"], { encoding: "utf8" });
  assert.equal(r.status, 0, "`!` is POSIX; an executor that loses it must go red here first");
});

test("case 12 (RED): the acceptance.yaml lane refuses the same spelling", () => {
  // Review S3: `lib/story-evidence-decl.js` parses acceptance.yaml through the
  // same js-yaml, so `command: ! …` would invert there too. One guard, both lanes.
  const decl = (...commandLines) =>
    ["scenarios:", "  - story: us-demo-add-only-diff", "    scenario: ac-demo-1", "    kind: command-succeeds", ...commandLines, ""].join("\n");

  const badDir = fs.mkdtempSync(path.join(os.tmpdir(), "bang-decl-bad-"));
  fs.writeFileSync(path.join(badDir, "acceptance.yaml"), decl("    command: ! grep -q 'residue' f.txt"));
  const bad = readAcceptanceDecl(badDir);
  assert.equal(bad.ok, false);
  assert.equal(bad.errors[0].code, "acceptance_bang_unquoted");
  assert.match(bad.errors[0].message, /第 5 行/);

  const goodDir = fs.mkdtempSync(path.join(os.tmpdir(), "bang-decl-good-"));
  fs.writeFileSync(path.join(goodDir, "acceptance.yaml"), decl('    command: "! grep -q residue f.txt"'));
  const good = readAcceptanceDecl(goodDir);
  assert.equal(good.ok, true);
  assert.equal(good.scenarios[0].target, "! grep -q residue f.txt", "the quoted spelling keeps the `!` through this lane too");

  // Same wrapped spelling as the tasks.yaml lane: still refused.
  const wrappedDir = fs.mkdtempSync(path.join(os.tmpdir(), "bang-decl-wrapped-"));
  fs.writeFileSync(path.join(wrappedDir, "acceptance.yaml"), decl("    command:", "      ! grep -q 'residue' f.txt"));
  const wrapped = readAcceptanceDecl(wrappedDir);
  assert.equal(wrapped.ok, false);
  assert.equal(wrapped.errors[0].code, "acceptance_bang_unquoted");
});
