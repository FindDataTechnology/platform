// lib/office-doc-proposals.js
//
// AI 改文档的「提案 → 人审 → 提交」（openspec: ai-editable-office-docs 5.1/5.2）。
//
// 为什么单独一层而不是直接复用 AG-UI 审批：AG-UI 审批是给**远程 agent 服务**用的
// （要打 HTTP、要 resume run）。文档改动是本地的一次结构化操作集，没有任何远程
// 副作用需要 resume —— 生搬过来只会多绕一圈，还引入"没配端点就不能审批"的假依赖。
//
// 纪律（对应 spec）：
//   · AI 只能产出**提案**，提案不落库；
//   · 人批准才提交，拒绝时模型一个字节都不动；
//   · 预览就是「把操作集跑一遍得到的模型」，与提交走同一条路径（不会看一套、存另一套）。

import { applyOperations, validateModel, emptyModel } from "./office-doc-model.js";

const ID_RE = /^pr_[A-Za-z0-9_-]{6,64}$/;
const PROPOSAL_TTL_MS = 60 * 60 * 1000; // 1 小时，过期作废（内存态，重启即失，见 D3）

export function createOfficeProposals({ docs, now = Date.now, ttlMs = PROPOSAL_TTL_MS } = {}) {
  if (!docs) throw new Error("createOfficeProposals 需要 docs 仓库");
  const store = new Map(); // proposalId -> { id, docId, ops, summary, preview, createdAt, by }

  function prune() {
    const t = now();
    for (const [id, p] of store) if (t - p.createdAt > ttlMs) store.delete(id);
  }

  /**
   * AI 提一个改动。**不改文档**，只算出预览模型并记住提案。
   * source 可选："new" 表示从空文档起（尚未建文档时）。
   */
  function propose({ docId, ops, by = "ai", title = "" }) {
    prune();
    const existing = docs.read(docId);
    if (!existing) throw Object.assign(new Error(`文档不存在: ${docId}`), { code: "NO_DOC" });
    // 先在**副本**上跑，失败就不存在提案（拿不到预览的人审是假审）
    const { model, summary } = applyOperations(existing.model, ops);
    validateModel(model);
    const id = `pr_${Math.random().toString(36).slice(2, 10)}${Date.now().toString(36)}`;
    const proposal = {
      id,
      docId,
      baseRev: existing.rev,
      ops,
      summary,
      preview: model,
      by,
      title: title || existing.title,
      createdAt: now(),
    };
    store.set(id, proposal);
    return publicView(proposal, existing);
  }

  /** 读一个提案（含预览模型的摘要，不含全文，避免大对象满天飞）。 */
  function get(id) {
    prune();
    const p = store.get(id);
    if (!p) return null;
    const doc = docs.read(p.docId);
    return publicView(p, doc);
  }

  function list(docId = null) {
    prune();
    return [...store.values()]
      .filter((p) => !docId || p.docId === docId)
      .sort((a, b) => b.createdAt - a.createdAt)
      .map((p) => ({ id: p.id, docId: p.docId, summary: p.summary, by: p.by, createdAt: p.createdAt }));
  }

  /**
   * 人审。approve=true 时**重新以当前模型为基底**跑一遍操作再落库：
   * 若人在这期间手改过文档（rev 变了），不能拿旧预览直接覆盖——要么重放成功，
   * 要么明确报冲突，绝不静默冲掉人的改动。
   */
  function decide(id, { approve, by = "human" } = {}) {
    prune();
    const p = store.get(id);
    if (!p) throw Object.assign(new Error(`提案不存在或已过期: ${id}`), { code: "NO_PROPOSAL" });
    const doc = docs.read(p.docId);
    if (!doc) throw Object.assign(new Error("文档已不存在"), { code: "NO_DOC" });
    if (!approve) {
      store.delete(id);
      return { approved: false, docId: p.docId, rev: doc.rev };
    }
    if (doc.rev !== p.baseRev) {
      // 人在审之前改过文档：重放操作到最新模型上，冲突就报，不覆盖
      let reapplied;
      try {
        reapplied = applyOperations(doc.model, p.ops);
      } catch (e) {
        throw Object.assign(new Error(`文档已被修改且该提案无法重放: ${e.message}`),
          { code: "CONFLICT" });
      }
      const saved = docs.save({ id: p.docId, kind: reapplied.model.kind, title: p.title, model: reapplied.model, meta: { ...(doc.meta || {}), lastApprovedBy: by } });
      store.delete(id);
      return { approved: true, docId: saved.id, rev: saved.rev, rebased: true, summary: p.summary };
    }
    const saved = docs.save({ id: p.docId, kind: doc.kind, title: p.title, model: p.preview, meta: { ...(doc.meta || {}), lastApprovedBy: by } });
    store.delete(id);
    return { approved: true, docId: saved.id, rev: saved.rev, summary: p.summary };
  }

  function publicView(p, doc) {
    return {
      id: p.id,
      docId: p.docId,
      title: p.title,
      summary: p.summary,
      by: p.by,
      createdAt: p.createdAt,
      baseRev: p.baseRev,
      stale: !!doc && doc.rev !== p.baseRev,
      previewModel: p.preview,
    };
  }

  return { propose, get, list, decide, _store: store };
}

export function isValidProposalId(id) {
  return typeof id === "string" && ID_RE.test(id);
}

export { emptyModel };