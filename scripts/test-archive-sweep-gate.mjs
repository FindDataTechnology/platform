#!/usr/bin/env node
// ── 归档判定（tide-archive-sweep 闸）回归测试 ─────────────────────────────────
//
// Story: us-tide-archive-when-done (acceptance.yaml scenario A1 binds
// `node --test scripts/test-archive-sweep-gate.mjs`).
//
// 判定契约（scripts/tide-archive-sweep.mjs::archiveDecisionFor，实跑入口也用同一函数）：
//   1. 无台账行 → 不归档（no ledger rows）
//   2. 任一卡非终态 → 不归档（cards not terminal）
//   3. 非 cancelled 卡里有非 done（如 failed）→ 不归档（non-cancelled card not done）
//   4. openspec validate --strict 红 → 不归档（openspec strict red）
//   5. ①+② 都满足 → ready（可归档）
// 另：归档前必须先备份 specs 再 openspec archive（防归档错改不可回退）。
//
//   node --test scripts/test-archive-sweep-gate.mjs

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { ARCHIVE_TERMINAL_STATUSES, archiveDecisionFor } from "./tide-archive-sweep.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SOURCE = readFileSync(path.join(HERE, "tide-archive-sweep.mjs"), "utf8");

test("ready: all cards terminal, non-cancelled done, strict green", () => {
  assert.deepEqual(archiveDecisionFor({ cardStatuses: ["done", "done"], strictOk: true }), { ready: true, reason: null });
  // cancelled 卡是合法终态，不要求它是 done
  assert.deepEqual(
    archiveDecisionFor({ cardStatuses: ["done", "cancelled"], strictOk: true }),
    { ready: true, reason: null },
  );
  assert.deepEqual(ARCHIVE_TERMINAL_STATUSES, ["done", "failed", "cancelled"]);
});

test("rejects: no ledger rows", () => {
  const d = archiveDecisionFor({ cardStatuses: [], strictOk: true });
  assert.equal(d.ready, false);
  assert.equal(d.reason, "no ledger rows");
});

test("rejects: any card non-terminal", () => {
  for (const bad of ["running", "ready", "queued", "offered", "blocked"]) {
    const d = archiveDecisionFor({ cardStatuses: ["done", bad], strictOk: true });
    assert.equal(d.ready, false, `${bad} must not be archivable`);
    assert.equal(d.reason, "cards not terminal");
  }
});

test("rejects: terminal but non-cancelled card is not done (e.g. failed)", () => {
  const d = archiveDecisionFor({ cardStatuses: ["done", "failed"], strictOk: true });
  assert.equal(d.ready, false);
  assert.equal(d.reason, "non-cancelled card not done");
});

test("rejects: openspec strict red even when every card is terminal+done", () => {
  const d = archiveDecisionFor({ cardStatuses: ["done"], strictOk: false });
  assert.equal(d.ready, false);
  assert.equal(d.reason, "openspec strict red");
});

test("rejects: open change leaves story scenarios undeclared (BDD coverage gate)", () => {
  const d = archiveDecisionFor({
    cardStatuses: ["done"],
    strictOk: true,
    acceptanceOk: false,
    acceptanceReason: "acceptance coverage missing: change 声明了故事但缺场景 A1",
  });
  assert.equal(d.ready, false);
  assert.match(d.reason, /acceptance coverage missing/);
  // Default keeps existing card/strict callers unchanged.
  assert.deepEqual(archiveDecisionFor({ cardStatuses: ["done"], strictOk: true, acceptanceOk: true }), { ready: true, reason: null });
});

test("rejects: open change has unresolved harness contract (Spec-Driven Harness gate)", () => {
  const d = archiveDecisionFor({
    cardStatuses: ["done"],
    strictOk: true,
    contractOk: false,
    contractReason: "harness contract unresolved: 缺少 harness-contract.yaml",
  });
  assert.equal(d.ready, false);
  assert.match(d.reason, /harness contract unresolved/);
  assert.deepEqual(archiveDecisionFor({ cardStatuses: ["done"], strictOk: true, contractOk: true }), { ready: true, reason: null });
});

test("negative control: a buggy 'all terminal ⇒ ready' shortcut is caught by the matrix", () => {
  // 坏实现会把 failed 卡放行；本条断言让那种实现必红。
  const buggyReady = ["done", "failed"].every((s) => ARCHIVE_TERMINAL_STATUSES.includes(s));
  assert.equal(buggyReady, true, "precondition of the negative control");
  assert.equal(archiveDecisionFor({ cardStatuses: ["done", "failed"], strictOk: true }).ready, false);

  // 坏实现会把 strict 红的放行；同样必红。
  assert.equal(archiveDecisionFor({ cardStatuses: ["done"], strictOk: true }).ready, true);
  assert.equal(archiveDecisionFor({ cardStatuses: ["done"], strictOk: false }).ready, false);
});

test("backup of openspec/specs happens BEFORE openspec archive (source order)", () => {
  const backupAt = SOURCE.search(/openspec-backup-\$\{stamp\}-\$\{cid\}/);
  const archiveAt = SOURCE.indexOf('"openspec", "archive", cid');
  assert.ok(backupAt > 0, "backup cpSync(...openspec-backup...) must exist");
  assert.ok(archiveAt > 0, 'openspec archive invocation must exist');
  assert.ok(backupAt < archiveAt, "backup must precede openspec archive (备份先于移动)");
});

test("main() actually uses archiveDecisionFor (pure gate is the single source of truth)", () => {
  assert.match(SOURCE, /archiveDecisionFor\(\{ cardStatuses, strictOk: true \}\)/);
  assert.match(SOURCE, /archiveDecisionFor\(\{\s*cardStatuses,\s*strictOk,\s*acceptanceOk,/);
  assert.match(SOURCE, /evaluateChangeAcceptanceGate\(REPO,/);
  assert.match(SOURCE, /evaluateChangeHarnessContractGate\(REPO,/);
});