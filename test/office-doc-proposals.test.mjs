// 5.1/5.2：AI 提案 → 人审 → 提交（纯后端，本机可跑）。
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createOfficeDocs } from "../server/office-docs.js";
import { createOfficeProposals } from "../lib/office-doc-proposals.js";
import { emptyModel } from "../lib/office-doc-model.js";

function setup() {
  const dir = mkdtempSync(path.join(tmpdir(), "office-prop-"));
  const docs = createOfficeDocs({ dir });
  const props = createOfficeProposals({ docs });
  const doc = docs.save({ kind: "sheet", title: "价格表", model: emptyModel("sheet") });
  return { dir, docs, props, docId: doc.id, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

test("提案不落库：propose 后文档一个字节都没动", () => {
  const s = setup();
  try {
    const before = s.docs.read(s.docId);
    const p = s.props.propose({ docId: s.docId, ops: [{ op: "set_cell", cell: "A1", value: 128 }] });
    assert.equal(p.previewModel.sheets[0].cells.A1.v, 128, "预览里有");
    const after = s.docs.read(s.docId);
    assert.deepEqual(after.model, before.model, "落库的没变");
    assert.equal(after.rev, before.rev);
  } finally { s.cleanup(); }
});

test("拒绝：模型不变，提案消失", () => {
  const s = setup();
  try {
    const p = s.props.propose({ docId: s.docId, ops: [{ op: "set_cell", cell: "A1", value: 1 }] });
    const r = s.props.decide(p.id, { approve: false });
    assert.equal(r.approved, false);
    assert.equal(s.docs.read(s.docId).model.sheets[0].cells.A1, undefined);
    assert.equal(s.props.get(p.id), null);
  } finally { s.cleanup(); }
});

test("批准：模型变化、rev 前进、提案消失", () => {
  const s = setup();
  try {
    const p = s.props.propose({ docId: s.docId, ops: [{ op: "set_cell", cell: "A1", value: 42 }] });
    const r = s.props.decide(p.id, { approve: true, by: "platform-test@findmail.com" });
    assert.equal(r.approved, true);
    assert.equal(r.rev, 2);
    const doc = s.docs.read(s.docId);
    assert.equal(doc.model.sheets[0].cells.A1.v, 42);
    assert.equal(doc.meta.lastApprovedBy, "platform-test@findmail.com");
    assert.equal(s.props.get(p.id), null);
  } finally { s.cleanup(); }
});

test("非法操作：propose 直接失败，不产生提案（不给人看假预览）", () => {
  const s = setup();
  try {
    assert.throws(() => s.props.propose({ docId: s.docId, ops: [{ op: "set_cell", cell: "坏", value: 1 }] }));
    assert.equal(s.props.list(s.docId).length, 0);
  } finally { s.cleanup(); }
});

test("断链提案：引用不存在的工作表/样式时 propose 失败且不留提案", () => {
  const s = setup();
  try {
    assert.throws(() => s.props.propose({
      docId: s.docId,
      ops: [{ op: "set_cell", cell: "B1", formula: "Ghost!A1+1" }],
    }), (e) => e.code === "BAD_MODEL" && /Ghost/.test(e.message));
    assert.equal(s.props.list(s.docId).length, 0);
    assert.deepEqual(s.docs.read(s.docId).model.sheets[0].cells, {}, "原模型不动");
  } finally { s.cleanup(); }
});

test("文档不存在：propose 报 NO_DOC", () => {
  const s = setup();
  try {
    assert.throws(() => s.props.propose({ docId: "sheet_nonexist000", ops: [{ op: "add_slide" }] }),
      (e) => e.code === "NO_DOC");
  } finally { s.cleanup(); }
});

test("人先手改过（rev 变了）：批准时重放，不静默冲掉人的改动", () => {
  const s = setup();
  try {
    const p = s.props.propose({ docId: s.docId, ops: [{ op: "set_cell", cell: "B1", value: "AI" }] });
    // 人在审批前手改 A1 并存盘 → rev 2
    const cur = s.docs.read(s.docId);
    s.docs.save({ id: s.docId, kind: "sheet", model: { ...cur.model, sheets: [{ name: "Sheet1", cells: { A1: { v: "人的改动" } } }] } });
    assert.equal(s.props.get(p.id).stale, true, "提案标记为过期");
    const r = s.props.decide(p.id, { approve: true });
    assert.equal(r.rebased, true);
    const doc = s.docs.read(s.docId);
    assert.equal(doc.model.sheets[0].cells.A1.v, "人的改动", "人的改动保留");
    assert.equal(doc.model.sheets[0].cells.B1.v, "AI", "AI 的改动也进来");
  } finally { s.cleanup(); }
});

test("过期提案：不再可审", () => {
  const s = setup();
  try {
    let clock = 0;
    const props = createOfficeProposals({ docs: s.docs, now: () => clock, ttlMs: 1000 });
    const p = props.propose({ docId: s.docId, ops: [{ op: "set_cell", cell: "A1", value: 1 }] });
    clock = 5000;
    assert.throws(() => props.decide(p.id, { approve: true }), (e) => e.code === "NO_PROPOSAL");
  } finally { s.cleanup(); }
});

test("list 带摘要，不带预览全文", () => {
  const s = setup();
  try {
    s.props.propose({ docId: s.docId, ops: [{ op: "set_cell", cell: "A1", value: 1 }] });
    const rows = s.props.list(s.docId);
    assert.equal(rows.length, 1);
    assert.deepEqual(rows[0].summary, ["A1 = 1"]);
    assert.equal(rows[0].previewModel, undefined, "列表不背大对象");
  } finally { s.cleanup(); }
});
