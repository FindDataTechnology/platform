// lib/change-approval.test.mjs —— change-proposal-review-gate 1.1 验收 approval-pure。
// 读：缺 approval 键=approved（存量兼容）、三态可读；写：三态+by/at/note 写回且只动
// approval 块；负例：非法状态值在读写两侧都具名拒绝（门不能因写坏而敞开）。
// 跑：node --test lib/change-approval.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import yaml from "js-yaml";

import {
  CHANGE_APPROVAL_STATUSES,
  readChangeApproval,
  writeChangeApproval,
  approvalSkipReason,
  ChangeApprovalError,
} from "./change-approval.js";

const STOCK = "schema: spec-driven\ncreated: 2026-12-15\n";

test("a change with no approval key reads as approved (stock changes are not frozen)", () => {
  const approval = readChangeApproval(STOCK);
  assert.equal(approval.status, "approved");
  assert.equal(approval.by, null);
  assert.equal(approval.at, null);
  assert.equal(approval.note, null);
  assert.equal(readChangeApproval("").status, "approved", "empty file is stock too");
});

test("all three statuses round-trip through the yaml", () => {
  for (const status of CHANGE_APPROVAL_STATUSES) {
    const text = writeChangeApproval(STOCK, { status, by: "chengsishi@example.com", note: "带: 号与 # 的备注" });
    const parsed = yaml.load(text); // 真 yaml 解析，不只是读回自己的字符串
    assert.equal(parsed.schema, "spec-driven", "existing keys survive");
    assert.ok(text.includes("created: 2026-12-15\n"), "unquoted date-ish stock value untouched in text");
    assert.equal(parsed.approval.status, status);
    assert.equal(parsed.approval.by, "chengsishi@example.com");
    assert.match(parsed.approval.at, /^\d{4}-\d{2}-\d{2}T/, "at is written as an ISO string, not a Date");
    assert.equal(readChangeApproval(text).status, status);
    assert.equal(readChangeApproval(text).note, "带: 号与 # 的备注");
  }
});

test("the gate reason is named per status, and approved has none", () => {
  assert.equal(approvalSkipReason("proposed"), "change_awaiting_review");
  assert.equal(approvalSkipReason("changes_requested"), "change_changes_requested");
  assert.equal(approvalSkipReason("approved"), null);
  assert.equal(approvalSkipReason({ status: "proposed" }), "change_awaiting_review");
});

test("rewriting replaces only the approval block, byte-for-byte elsewhere", () => {
  const original = `${STOCK}approval:\n  status: proposed\n  at: "2026-12-15T00:00:00.000Z"\n# 尾部注释\ngoal: keep me\n`;
  const rewritten = writeChangeApproval(original, { status: "approved", by: "reviewer", at: "2026-12-16T01:02:03.000Z" });
  assert.doesNotMatch(rewritten, /status: proposed/, "old block gone");
  const doc = yaml.load(rewritten);
  assert.equal(doc.approval.status, "approved");
  assert.equal(doc.approval.at, "2026-12-16T01:02:03.000Z");
  assert.equal(doc.goal, "keep me", "keys after the block survive");
  assert.match(rewritten, /# 尾部注释/, "comments outside the block survive");
  assert.ok(rewritten.includes("schema: spec-driven\ncreated: 2026-12-15\n"), "prefix untouched");
});

test("an approve→request-changes→approve cycle lands on the last status", () => {
  let text = STOCK;
  for (const status of ["proposed", "changes_requested", "approved"]) {
    text = writeChangeApproval(text, { status, by: "owner", note: status });
  }
  assert.equal(readChangeApproval(text).status, "approved");
  assert.equal((text.match(/^approval:/gm) ?? []).length, 1, "exactly one approval block");
});

test("illegal status values are refused by name on both sides", () => {
  for (const bad of ["reviewed", "APPROVED", "", null, 7]) {
    assert.throws(
      () => writeChangeApproval(STOCK, { status: bad }),
      (e) => e instanceof ChangeApprovalError && e.code === "change_approval_status_invalid",
      `write must refuse ${JSON.stringify(bad)}`,
    );
    if (bad !== null && bad !== 7) {
      assert.throws(
        () => readChangeApproval(`approval:\n  status: ${bad === "" ? '""' : bad}\n`),
        (e) => e instanceof ChangeApprovalError && e.code === "change_approval_status_invalid",
        `read must refuse ${JSON.stringify(bad)}`,
      );
    }
  }
  // 形状坏掉也拒绝，不静默放行——门敞开比报错贵。
  assert.throws(
    () => readChangeApproval("approval:\n  - proposed\n"),
    (e) => e instanceof ChangeApprovalError && e.code === "change_approval_unreadable",
  );
  // 状态值合法但 dated：js-yaml 把裸 ISO 读成 Date，读面要给出字符串。
  const dated = readChangeApproval("approval:\n  status: approved\n  at: 2026-12-15T08:00:00.000Z\n");
  assert.equal(typeof dated.at, "string");
  assert.equal(dated.at, "2026-12-15T08:00:00.000Z");
});
