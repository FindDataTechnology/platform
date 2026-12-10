// wire-tide-gate-verdict-into-settle 5.1/5.2 — one source of truth for tide task fields.
// Run: node --test scripts/test-tide-task-fields.mjs
//
// Green: the vocabulary module pins the eight names, the card→ledger→gate chain
// carries one fileWhitelist under those names, and the prompt prints it.
// Red witness: a hand-written spelling drift (the snake_case column name
// pasted onto the card) is refused by name at the card boundary and can never
// reach a gate `pass` — that is what the shared constant buys.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { TASK_FIELDS, TASK_ID_FIELD, CARD_TO_LEDGER } from "../server/tide-task-fields.js";
import { buildTideTaskCard, readTideTaskCard, buildTidePrompt } from "../server/tide-task-card.js";
import { registerTideCard } from "../server/tide-dispatch.js";
import { runTideGate } from "../server/tide-gate.js";
import { configureWaveLedgerDb, createWave, getTask } from "../lib/wave-ledger.js";

// Pinned independently of the module: if the module renames a wire field, this
// list is the tripwire (a test that reads only the module could not notice).
const CANONICAL = [
  "waveId",
  "clusterId",
  "changeId",
  "repo",
  "baseSha",
  "branch",
  "fileWhitelist",
  "acceptance",
  "deliverable",
];

let waveSeq = 0;

function freshWave() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tide-fields-"));
  configureWaveLedgerDb(path.join(dir, "fleets.db"));
  waveSeq += 1;
  const wave = createWave({ capacity: 2, customId: `wave-fields-${Date.now()}-${waveSeq}` });
  return { dir, wave };
}

function sampleCard(waveId, overrides = {}) {
  return buildTideTaskCard({
    taskId: "task-fields-1",
    prompt: "只改白名单里的文件",
    waveId,
    changeId: "wire-tide-gate-verdict-into-settle",
    repo: "/private/tmp/paas-subagent",
    baseSha: "314dfab78",
    branch: "feat/subagent",
    fileWhitelist: ["server/tide-task-card.js", "server/tide-gate.js"],
    acceptance: [{ kind: "command-succeeds", target: "node --test scripts/test-tide-task-fields.mjs" }],
    deadlineSeconds: 600,
    ...overrides,
  });
}

const PASS_PROBES = {
  ci: async () => ({ status: "pass" }),
  acceptance: async () => [{ id: "a1", status: "pass" }],
  openspecValidate: async () => ({ status: "pass" }),
};

test("5.1 TASK_FIELDS pins exactly the 9 canonical names (incl deliverable, tide-turn-convergence) and cannot be edited", () => {
  assert.deepEqual(Object.keys(TASK_FIELDS), CANONICAL);
  assert.equal(Object.keys(TASK_FIELDS).length, 9);
  // Key === value on purpose: the safe reference and the string on the wire.
  assert.deepEqual(Object.values(TASK_FIELDS), CANONICAL);
  assert.equal(Object.isFrozen(TASK_FIELDS), true);
  assert.throws(() => {
    TASK_FIELDS.fileWhitelist = "file_white_list";
  }, TypeError);
  assert.equal(TASK_FIELDS.fileWhitelist, "fileWhitelist");
});

test("5.1 card→ledger mapping: every field has one snake_case column and no drift slot", () => {
  assert.equal(CARD_TO_LEDGER[TASK_ID_FIELD], "task_id");
  for (const field of CANONICAL) {
    const column = CARD_TO_LEDGER[field];
    assert.ok(column, `CARD_TO_LEDGER has no column for ${field}`);
    assert.match(column, /^[a-z][a-z0-9]*(_[a-z0-9]+)*$/, `${field} -> '${column}' is not a snake_case column`);
  }
  assert.equal(Object.isFrozen(CARD_TO_LEDGER), true);
  // A misspelling finds nothing in the map: there is no second spelling to
  // silently fall back to.
  assert.equal(CARD_TO_LEDGER.file_whitelist, undefined);
  assert.equal(CARD_TO_LEDGER.base_sha, undefined);
});

test("5.2 card → ledger → gate round-trips one fileWhitelist under the shared names", async () => {
  const { dir, wave } = freshWave();
  try {
    const card = sampleCard(wave.waveId);
    const readBack = readTideTaskCard(card);
    registerTideCard(card);
    const row = getTask("task-fields-1");

    // Ledger row keeps every canonical field — nothing was dropped on the way
    // across the snake_case boundary.
    for (const field of CANONICAL) assert.ok(field in row, `ledger row dropped ${field}`);
    assert.deepEqual(row[TASK_FIELDS.fileWhitelist], readBack[TASK_FIELDS.fileWhitelist]);
    assert.deepEqual(row[TASK_FIELDS.fileWhitelist], card.source.tide[TASK_FIELDS.fileWhitelist]);
    assert.equal(row[TASK_FIELDS.waveId], wave.waveId);
    assert.equal(row[TASK_FIELDS.baseSha], "314dfab78");
    assert.equal(row[TASK_FIELDS.branch], "feat/subagent");

    // The map is only load-bearing if every column it names really exists in
    // the table the same repo declares — pin it to the live DDL.
    const raw = new Database(path.join(dir, "fleets.db"), { readonly: true });
    const columns = raw.prepare("PRAGMA table_info(task_ledger)").all().map((c) => c.name);
    raw.close();
    for (const field of CANONICAL) {
      assert.ok(columns.includes(CARD_TO_LEDGER[field]), `task_ledger has no column '${CARD_TO_LEDGER[field]}' for ${field}`);
    }
    assert.ok(columns.includes(CARD_TO_LEDGER[TASK_ID_FIELD]), "task_ledger has no task_id column");

    // The gate reads the ledger projection and judges the same whitelist the
    // worker is told to stay inside.
    const inside = await runTideGate({
      task: row,
      evidence: { changedFiles: ["server/tide-gate.js"] },
      probes: PASS_PROBES,
    });
    assert.equal(inside.verdict, "pass", JSON.stringify(inside.checks));
    assert.equal(inside.checks.find((c) => c.id === "file-whitelist").status, "pass");

    // A CHANGE-BOUND card (this fixture carries changeId) touching a file the
    // docs never enumerated is a PASS with a note: the derived whitelist is not
    // exhaustive, so the outside path is recorded as evidence, not a verdict
    // (electrify-tide-gate 3.1; measured 33/34 false-unknowns on b5's ledger).
    const outsideChangeBound = await runTideGate({
      task: row,
      evidence: { changedFiles: ["lib/wave-ledger.js"] },
      probes: PASS_PROBES,
    });
    assert.equal(outsideChangeBound.verdict, "pass", JSON.stringify(outsideChangeBound.checks));
    const whitelistCheck = outsideChangeBound.checks.find((c) => c.id === "file-whitelist");
    assert.equal(whitelistCheck.status, "pass");
    assert.match(whitelistCheck.reason, /1 path\(s\) outside derived scope — recorded, not blocking/);
    assert.deepEqual(whitelistCheck.evidence.outside, ["lib/wave-ledger.js"]);

    // A NON-change-bound card with an exhaustive whitelist is still strictly
    // judged: outside its files is a hard block. Both semantics are pinned.
    const loose = { ...row };
    delete loose[TASK_FIELDS.changeId];
    const outsideStrict = await runTideGate({
      task: loose,
      evidence: { changedFiles: ["lib/wave-ledger.js"] },
      probes: PASS_PROBES,
    });
    assert.equal(outsideStrict.verdict, "block");
    assert.match(outsideStrict.checks.find((c) => c.id === "file-whitelist").reason, /lib\/wave-ledger\.js/);

    // Fourth surface: the prompt prints the same whitelist, field for field.
    const prompt = buildTidePrompt(card);
    assert.match(prompt, new RegExp(`基线: ${row[TASK_FIELDS.baseSha]}`));
    for (const f of row[TASK_FIELDS.fileWhitelist]) assert.match(prompt, new RegExp(`- ${f}`));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("negative: a spelling drift at the card boundary is refused by its canonical name", () => {
  const card = sampleCard("wave-fields-local");
  const tide = card.source.tide;
  // The exact drift this change exists to stop: the ledger's snake_case
  // column gets hand-written onto the card.
  tide[CARD_TO_LEDGER[TASK_FIELDS.fileWhitelist]] = tide[TASK_FIELDS.fileWhitelist];
  delete tide[TASK_FIELDS.fileWhitelist];

  assert.throws(
    () => readTideTaskCard(card),
    new RegExp(`TIDE_CARD_FIELD_REQUIRED: ${TASK_FIELDS.fileWhitelist}`),
    "the refusal must name the canonical field, not repeat the misspelling",
  );
});

test("negative: a task carrying only the ledger spelling can never reach a gate pass", async () => {
  const drifted = { taskId: "t-drift", [CARD_TO_LEDGER[TASK_FIELDS.fileWhitelist]]: ["lib/a.js"] };
  const gate = await runTideGate({
    task: drifted,
    evidence: { changedFiles: ["lib/a.js"] },
    probes: PASS_PROBES,
  });
  // The changed file is inside the drifted list, yet the gate refuses to judge
  // a whitelist it cannot find: unknown, never pass.
  assert.equal(gate.checks.find((c) => c.id === "file-whitelist").status, "unknown");
  assert.equal(gate.verdict, "unknown");
  assert.equal(gate.ok, false);
});
