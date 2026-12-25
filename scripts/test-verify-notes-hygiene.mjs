#!/usr/bin/env node
// ── verify 笔记卫生（us-tide-notes-evidence-hygiene）回归测试 ──────────────────
//
// Story acceptance A1：一个跑过多轮的 change / 列其 notes/ 与台账 task.gate 事件 /
//   每份 verify-<ts>.md 有对应的 gate 事件（或明确标注为历史存档）；同卡同轮不出现
//   内容相同的两份。
//
// 被测实现 = lib/tide-verify-notes.js（tide-regate 的 verify note 落盘路径改用它）：
//   writeVerifyNoteOnce  同卡同轮同内容不重复落盘
//   auditVerifyNotes     note ↔ ledger task.gate 事件对拍 + 重复检测
//
//   node --test scripts/test-verify-notes-hygiene.mjs

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  auditVerifyNotes,
  listVerifyNotes,
  normalizeVerifyNote,
  parseVerifyNote,
  renderVerifyNote,
  writeVerifyNoteOnce,
} from "../lib/tide-verify-notes.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REGATE_SOURCE = fs.readFileSync(path.join(HERE, "tide-regate.mjs"), "utf8");

function tmpNotes() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "verify-notes-"));
  return { root, notesDir: path.join(root, "notes") };
}
const CHECKS = [
  { id: "tests", status: "pass" },
  { id: "ci", status: "pass", reason: "run 123 green" },
];

test("same card + same round + same content → one note only (第二次不落盘)", () => {
  const { root, notesDir } = tmpNotes();
  try {
    const first = writeVerifyNoteOnce({
      notesDir,
      taskId: "bl-x--1.1",
      verdict: "pass",
      checks: CHECKS,
      at: "2026-12-26T01:00:00.000Z",
    });
    assert.equal(first.written, true);
    const second = writeVerifyNoteOnce({
      notesDir,
      taskId: "bl-x--1.1",
      verdict: "pass",
      checks: CHECKS,
      at: "2026-12-26T01:05:00.000Z", // 不同时刻、同内容
    });
    assert.equal(second.written, false, "identical content must NOT write a second note");
    assert.equal(second.duplicateOf, first.path);
    assert.deepEqual(listVerifyNotes(notesDir), [path.basename(first.path)]);

    // 内容归一化确实只抹掉 at 行：verdict / checks 变了就不算重复
    assert.equal(
      normalizeVerifyNote(renderVerifyNote({ taskId: "bl-x--1.1", verdict: "pass", checks: CHECKS, at: "A" })),
      normalizeVerifyNote(renderVerifyNote({ taskId: "bl-x--1.1", verdict: "pass", checks: CHECKS, at: "B" })),
    );
    const diff = writeVerifyNoteOnce({
      notesDir,
      taskId: "bl-x--1.1",
      verdict: "block",
      checks: CHECKS,
      at: "2026-12-26T01:10:00.000Z",
    });
    assert.equal(diff.written, true, "different verdict is new evidence, not a duplicate");
    assert.equal(listVerifyNotes(notesDir).length, 2);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("audit: every note matches a ledger task.gate event → ok", () => {
  const { root, notesDir } = tmpNotes();
  try {
    const w = writeVerifyNoteOnce({
      notesDir,
      taskId: "bl-x--1.1",
      verdict: "pass",
      checks: CHECKS,
      at: "2026-12-26T01:00:00.000Z",
    });
    const parsed = parseVerifyNote(fs.readFileSync(w.path, "utf8"));
    assert.deepEqual(parsed, { taskId: "bl-x--1.1", verdict: "pass" });

    const audit = auditVerifyNotes({
      notesDir,
      gateEvents: [{ taskId: "bl-x--1.1", verdict: "pass" }],
    });
    assert.equal(audit.ok, true, JSON.stringify(audit));
    assert.equal(audit.duplicates.length, 0);
    assert.equal(audit.orphans.length, 0);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("negative: a note with NO corresponding gate event must fail the audit (真红)", () => {
  const { root, notesDir } = tmpNotes();
  try {
    writeVerifyNoteOnce({
      notesDir,
      taskId: "bl-x--1.1",
      verdict: "pass",
      checks: CHECKS,
      at: "2026-12-26T01:00:00.000Z",
    });
    // 台账里没有这条卡的 task.gate 事件（或只有另一张卡的）
    const audit = auditVerifyNotes({
      notesDir,
      gateEvents: [{ taskId: "bl-other--1.1", verdict: "pass" }],
    });
    assert.equal(audit.ok, false);
    assert.equal(audit.orphans.length, 1);
    assert.equal(audit.orphans[0].taskId, "bl-x--1.1");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("negative: two notes with identical content must fail the audit (重复真红)", () => {
  const { root, notesDir } = tmpNotes();
  try {
    const w = writeVerifyNoteOnce({
      notesDir,
      taskId: "bl-x--1.1",
      verdict: "pass",
      checks: CHECKS,
      at: "2026-12-26T01:00:00.000Z",
    });
    // 模拟历史遗留：同内容复制成第二个文件（绕过 writeVerifyNoteOnce 的去重）
    fs.copyFileSync(w.path, path.join(notesDir, "verify-1798300000001.md"));
    const audit = auditVerifyNotes({
      notesDir,
      gateEvents: [{ taskId: "bl-x--1.1", verdict: "pass" }],
    });
    assert.equal(audit.ok, false);
    assert.equal(audit.duplicates.length, 1);
    assert.equal(audit.duplicates[0].duplicateOf, path.basename(w.path));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("historical notes explicitly marked 历史存档 are exempt from the gate-event join", () => {
  const { root, notesDir } = tmpNotes();
  try {
    fs.mkdirSync(notesDir, { recursive: true });
    fs.writeFileSync(
      path.join(notesDir, "verify-1700000000000.md"),
      renderVerifyNote({ taskId: "bl-old--1.1", verdict: "pass", checks: [], at: "2026-12-01T00:00:00.000Z" }) +
        "\n> 历史存档：早于 task.gate 记账规范\n",
    );
    const audit = auditVerifyNotes({ notesDir, gateEvents: [] });
    assert.equal(audit.ok, true, JSON.stringify(audit));
    assert.equal(audit.notes.length, 1);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("tide-regate writes verify notes through writeVerifyNoteOnce (no ad-hoc duplicate writer)", () => {
  assert.match(REGATE_SOURCE, /import \{ writeVerifyNoteOnce \} from "\.\.\/lib\/tide-verify-notes\.js"/);
  assert.match(REGATE_SOURCE, /writeVerifyNoteOnce\(\{\s*notesDir: root,/);
  assert.doesNotMatch(REGATE_SOURCE, /verify-\$\{Date\.now\(\)\}\.md/, "ad-hoc note filename template must be gone");
});