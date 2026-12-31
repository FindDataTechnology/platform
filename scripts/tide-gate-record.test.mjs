import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const dirs = [];
const tmp = (prefix) => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  dirs.push(d);
  return d;
};
process.on("exit", () => {
  for (const d of dirs) { try { fs.rmSync(d, { recursive: true, force: true }); } catch {} }
});

function writeChange(root, changeId, scenarios) {
  const dir = path.join(root, "openspec", "changes", changeId);
  fs.mkdirSync(dir, { recursive: true });
  const lines = ["scenarios:", ...scenarios.flatMap((s) => [
    `  - story: ${s.story}`,
    `    scenario: ${s.scenario}`,
    `    kind: ${s.kind ?? "command-succeeds"}`,
    `    target: '${String(s.target).replace(/'/g, "''")}'`,
    "    expect: pass",
  ])];
  fs.writeFileSync(path.join(dir, "acceptance.yaml"), `${lines.join("\n")}\n`);
  return path.join(dir, "acceptance.yaml");
}

test("tide-gate-record: 真跑 acceptance 命令写 receipt，pass/fail 都如实记录", async () => {
  const { recordChangeGates } = await import("./tide-gate-record.mjs");
  const root = tmp("tide-gate-record-");
  writeChange(root, "demo-change", [
    { story: "us-demo", scenario: "acc-demo-pass", target: `${process.execPath} -e "process.exit(0)"` },
  ]);
  const pass = recordChangeGates({ changeId: "demo-change", root });
  assert.equal(pass.verdict, "pass");
  assert.equal(pass.checks[0].id, "acceptance");
  assert.equal(pass.checks[0].evidence.items.length, 1);
  assert.equal(pass.checks[0].evidence.items[0].id, "us-demo.acc-demo-pass");
  assert.equal(pass.checks[0].evidence.items[0].status, "pass");
  assert.equal(pass.checks[0].evidence.items[0].evidence.exitCode, 0);

  writeChange(root, "demo-fail", [
    { story: "us-demo", scenario: "acc-demo-fail", target: `${process.execPath} -e "process.exit(3)"` },
  ]);
  const fail = recordChangeGates({ changeId: "demo-fail", root });
  assert.equal(fail.verdict, "fail");
  assert.equal(fail.checks[0].status, "fail");
  assert.equal(fail.checks[0].evidence.items[0].status, "fail");
  assert.equal(fail.checks[0].evidence.items[0].evidence.exitCode, 3);
});

test("tide-gate-record CLI: 写 receipt 可被 gatesFromLedger 读回，供 board 判 verified", async () => {
  const { gatesFromLedger, readGateReceipts } = await import("./tide-blueprint.mjs");
  const ledger = await import("../lib/wave-ledger.js");
  const dir = tmp("tide-gate-receipts-");
  const root = tmp("tide-gate-receipts-root-");
  const receipts = path.join(dir, "blueprint-gate-receipts.json");
  const dbPath = path.join(dir, "tide.db");
  writeChange(root, "demo-change", [
    { story: "us-demo", scenario: "acc-demo-1", target: `${process.execPath} -e "process.exit(0)"` },
  ]);
  execFileSync(process.execPath, [
    path.join(ROOT, "scripts", "tide-gate-record.mjs"),
    "--change", "demo-change", "--root", root, "--receipts", receipts, "--json",
  ], { encoding: "utf8" });
  const many = readGateReceipts(receipts);
  assert.equal(many.length, 1);
  assert.equal(many[0].verdict, "pass");

  ledger.configureWaveLedgerDb(dbPath, { explicit: true });
  try {
    const result = await gatesFromLedger({ dbPath, root, self: "paas-tide", receiptsPath: receipts });
    assert.equal(result.ok, true, result.reason);
    assert.equal(result.receipts.count, 1);
    const row = result.changes.get("demo-change");
    assert.ok(row, "receipt change should appear on the board gate map");
    assert.equal(row.gateVerdict, "pass");
    assert.equal(row.verdict, "pass");
    const ev = result.storyEvidence.find((e) => e.storyId === "us-demo" && e.scenarioId === "acc-demo-1");
    assert.ok(ev, "receipt acceptance evidence should be harvested for the story");
    assert.equal(ev.changeId, "demo-change");
  } finally {
    ledger.closeWaveDb();
  }
});

test("tide-gate-record CLI: 失败退出码 1，且不伪造 pass", async () => {
  const { readGateReceipts } = await import("./tide-blueprint.mjs");
  const dir = tmp("tide-gate-cli-fail-");
  const root = tmp("tide-gate-cli-fail-root-");
  const receipts = path.join(dir, "receipts.json");
  writeChange(root, "demo-fail", [
    { story: "us-demo", scenario: "acc-demo-fail", target: `${process.execPath} -e "process.exit(1)"` },
  ]);
  let code = 0;
  try {
    execFileSync(process.execPath, [
      path.join(ROOT, "scripts", "tide-gate-record.mjs"),
      "--change", "demo-fail", "--root", root, "--receipts", receipts,
    ], { encoding: "utf8", stdio: "pipe" });
  } catch (err) {
    code = err.status;
  }
  assert.equal(code, 1);
  const rows = readGateReceipts(receipts);
  assert.equal(rows[0].verdict, "fail");
  assert.equal(rows[0].checks[0].evidence.items[0].status, "fail");
});
