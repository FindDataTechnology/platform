// lib/commitment-chain-write.js —— tide-commitment-chain-write：承诺链写面（纯函数）
//
// 契约本体：openspec/changes/tide-commitment-chain-write/specs/commitment-chain/spec.md。
// 与判定内核 `lib/commitment-chain.js` 同构：零 IO、不读文件、不写文件；每个函数吃一份
// 链文档 + 一条输入，返回新文档（不就地改入参）。
//
//   - initChainDoc(input)             建骨架（schema + change，三段空数组）
//   - appendVerifyCondition(doc, in)  追加判定标准；同 id 拒绝（改判据用 @n 新版本）
//   - appendEvidence(doc, in)         追加 Evidence；内容寻址，同内容重复写入幂等（added:false）
//   - appendDecision(doc, in, opts)   追加裁决；编号从 dec:<change-id>/1 自动递增
//   - setChangeState(doc, in)         改 change.state / head / ancestors
//
// 非法输入一律抛 Error（调用方拒绝写入）；写面不代判 ok——写后读数交给 lintChain。
import {
  CHANGE_STATES,
  DECISION_STATES,
  OBSERVED_VALUES,
  REASON_CODES,
  SCHEMA,
  VC_KINDS,
  VC_STATES,
  VERDICT_VALUES,
  isChangeId,
  isDecisionId,
  isEvidenceId,
  isSpecId,
  isVcId,
  makeEvidenceId,
} from "./commitment-chain.js";

function fail(message) {
  throw new Error(message);
}

function nonEmpty(value, name) {
  if (typeof value !== "string" || value.trim() === "") fail(`${name} 不能为空`);
  return value.trim();
}

function optionalString(value, name) {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string" || value.trim() === "") fail(`${name} 必须是非空字符串`);
  return value;
}

function changeKeyOf(doc, opts = {}) {
  const raw = opts.changeId ?? doc?.change?.id;
  if (typeof raw !== "string" || raw.trim() === "") return null;
  const key = raw.trim().replace(/^change:/, "");
  return isChangeId(`change:${key}`) ? key : null;
}

/** 建一份空链骨架：{ schema, change, verifyConditions: [], evidence: [], decisions: [] }。 */
export function initChainDoc(input = {}) {
  const rawId = nonEmpty(input.changeId, "changeId");
  const id = rawId.startsWith("change:") ? rawId : `change:${rawId}`;
  if (!isChangeId(id)) fail(`change id 非法：${rawId}`);
  const specs = Array.isArray(input.specs) ? input.specs : [];
  if (specs.length === 0) fail("init 至少需要 1 个 spec（A1：Change 必须引用 ≥1 个 Spec）");
  specs.forEach((s, i) => {
    if (!isSpecId(s)) fail(`specs[${i}] 非法：${String(s)}（形态 spec:<capability>）`);
  });
  const state = input.state ?? "proposed";
  if (!CHANGE_STATES.includes(state)) fail(`change.state 非法：${String(state)}`);
  const change = { id, specs: [...specs], state };
  if (typeof input.head === "string" && input.head.trim() !== "") change.head = input.head.trim();
  const ancestors = Array.isArray(input.ancestors)
    ? input.ancestors.filter((a) => typeof a === "string" && a.trim() !== "")
    : [];
  if (ancestors.length > 0) change.ancestors = [...new Set(ancestors)];
  return { schema: SCHEMA, change, verifyConditions: [], evidence: [], decisions: [] };
}

/** 追加一条 VerifyCondition。同 id 拒绝（不覆盖历史判据；改判据换 @n 版本号）。 */
export function appendVerifyCondition(doc, input = {}) {
  if (!doc || typeof doc !== "object" || Array.isArray(doc)) fail("链文档必须是对象");
  const id = nonEmpty(input.id, "vc.id");
  if (!isVcId(id)) fail(`vc id 非法：${id}（形态 vc:<scope>/<key>）`);
  const vcs = Array.isArray(doc.verifyConditions) ? doc.verifyConditions : [];
  if (vcs.some((vc) => vc && vc.id === id)) {
    fail(`VerifyCondition 已存在：${id}（改判据请换 @n 版本号，不覆盖旧判据）`);
  }
  const kind = nonEmpty(input.kind, "vc.kind");
  if (!VC_KINDS.includes(kind)) fail(`vc.kind 非法：${kind}（${VC_KINDS.join("|")}）`);
  const target = nonEmpty(input.target, "vc.target");
  const expect = nonEmpty(input.expect, "vc.expect");
  const boundTo = nonEmpty(input.bound_to, "vc.bound_to");
  if (!(isSpecId(boundTo) || isChangeId(boundTo))) {
    fail(`vc.bound_to 必须是 spec: 或 change: ID：${boundTo}`);
  }
  const state = input.state ?? "active";
  if (!VC_STATES.includes(state)) fail(`vc.state 非法：${String(state)}`);
  const vc = { id, kind, target, expect, bound_to: boundTo, state };
  const statement = optionalString(input.statement, "vc.statement");
  if (statement !== undefined) vc.statement = statement;
  return { doc: { ...doc, verifyConditions: [...vcs, vc] }, vc };
}

/**
 * 追加一条 Evidence：内容寻址（`makeEvidenceId`），同内容重复写入幂等（added:false，doc 原样返回）。
 * 绑定必须指向文档里已存在的 VerifyCondition。
 */
export function appendEvidence(doc, input = {}) {
  if (!doc || typeof doc !== "object" || Array.isArray(doc)) fail("链文档必须是对象");
  const vcs = Array.isArray(doc.verifyConditions) ? doc.verifyConditions : [];
  const vc = nonEmpty(input.vc, "evidence.vc");
  if (!vcs.some((item) => item && item.id === vc)) {
    fail(`找不到 VerifyCondition：${vc}（先 vc-add 再加 Evidence）`);
  }
  const commit = nonEmpty(input.commit, "evidence.commit");
  const runId = nonEmpty(input.run_id, "evidence.run_id");
  const reproduce = nonEmpty(input.reproduce, "evidence.reproduce");
  if (!OBSERVED_VALUES.includes(input.observed)) {
    fail(`evidence.observed 必须是 ${OBSERVED_VALUES.join("|")}：${String(input.observed)}`);
  }
  const content = { vc, commit, run_id: runId, observed: input.observed, reproduce };
  for (const key of ["harness", "at", "result", "note"]) {
    const value = optionalString(input[key], `evidence.${key}`);
    if (value !== undefined) content[key] = value;
  }
  const id = makeEvidenceId(content);
  const evidence = Array.isArray(doc.evidence) ? doc.evidence : [];
  if (evidence.some((ev) => ev && ev.id === id)) {
    return { doc, evidence: { id, ...content }, added: false };
  }
  const full = { id, ...content };
  return { doc: { ...doc, evidence: [...evidence, full] }, evidence: full, added: true };
}

/**
 * 追加一条 Decision：编号按 `dec:<change-id>/<n>` 自动递增（n = 已有序号最大值 + 1）。
 * `opts.changeId` 用于文档省略 `change.id` 时（由调用方传 change 目录 id）。
 */
export function appendDecision(doc, input = {}, opts = {}) {
  if (!doc || typeof doc !== "object" || Array.isArray(doc)) fail("链文档必须是对象");
  const changeKey = changeKeyOf(doc, opts);
  if (!changeKey) fail("无法确定 change id（文档缺 change.id 时请传 --change）");
  nonEmpty(input.issuer, "decision.issuer");
  if (!VERDICT_VALUES.includes(input.verdict)) {
    fail(`decision.verdict 非法：${String(input.verdict)}（${VERDICT_VALUES.join("|")}）`);
  }
  const rationale = nonEmpty(input.rationale, "decision.rationale");
  const cites = Array.isArray(input.cites) ? [...new Set(input.cites)] : [];
  const evidence = Array.isArray(doc.evidence) ? doc.evidence : [];
  for (const cite of cites) {
    if (!isEvidenceId(cite)) fail(`cites 必须是 ev:sha256:<12hex>：${String(cite)}`);
    if (!evidence.some((ev) => ev && ev.id === cite)) {
      fail(`cites 引用了不存在的 Evidence：${cite}`);
    }
  }
  if (input.verdict === "approve" && cites.length === 0) {
    fail("approve 必须引用 ≥1 条 Evidence（A5）");
  }
  if (input.verdict === "reject" && !REASON_CODES.includes(input.reason_code)) {
    fail(`reject 必须带合法 reason_code（${REASON_CODES.join("|")}）：${String(input.reason_code)}`);
  }
  if (input.reason_code !== undefined && !REASON_CODES.includes(input.reason_code)) {
    fail(`reason_code 非法：${String(input.reason_code)}（${REASON_CODES.join("|")}）`);
  }
  const decisions = Array.isArray(doc.decisions) ? doc.decisions : [];
  let revokes;
  if (input.revokes !== undefined) {
    revokes = nonEmpty(input.revokes, "decision.revokes");
    if (!decisions.some((dec) => dec && dec.id === revokes)) {
      fail(`revokes 指向的 Decision 不存在：${revokes}`);
    }
  }
  if (input.verdict === "revoke" && revokes === undefined) {
    fail("revoke 必须带 --revokes 指向被撤销的 Decision（A8）");
  }
  const issuedAt = optionalString(input.issued_at, "decision.issued_at") ?? new Date().toISOString();
  const state = input.state ?? "active";
  if (!DECISION_STATES.includes(state)) fail(`decision.state 非法：${String(state)}`);
  let expiresAt;
  if (input.expires_at !== undefined) {
    expiresAt = nonEmpty(input.expires_at, "decision.expires_at");
    if (!Number.isFinite(Date.parse(expiresAt))) fail(`decision.expires_at 不是合法时间：${expiresAt}`);
  }

  const prefix = `dec:${changeKey}/`;
  let max = 0;
  for (const dec of decisions) {
    if (!dec || typeof dec.id !== "string" || !dec.id.startsWith(prefix)) continue;
    const n = Number(dec.id.slice(prefix.length));
    if (Number.isInteger(n) && n > max) max = n;
  }
  const id = `${prefix}${max + 1}`;
  if (!isDecisionId(id)) fail(`decision id 非法：${id}`);

  const decision = { id, issuer: input.issuer.trim(), verdict: input.verdict, cites, rationale };
  if (input.reason_code !== undefined) decision.reason_code = input.reason_code;
  if (revokes !== undefined) decision.revokes = revokes;
  decision.issued_at = issuedAt;
  if (expiresAt !== undefined) decision.expires_at = expiresAt;
  decision.state = state;
  return { doc: { ...doc, decisions: [...decisions, decision] }, decision };
}

/** 改 change.state（以及可选地记交付点 head / ancestors）。 */
export function setChangeState(doc, input = {}) {
  if (!doc || typeof doc !== "object" || Array.isArray(doc)) fail("链文档必须是对象");
  const change = doc.change && typeof doc.change === "object" ? doc.change : null;
  if (!change) fail("链文档缺少 change 对象");
  const state = input.state;
  if (!CHANGE_STATES.includes(state)) {
    fail(`change.state 非法：${String(state)}（${CHANGE_STATES.join("|")}）`);
  }
  const next = { ...change, state };
  if (input.head !== undefined) next.head = nonEmpty(input.head, "change.head");
  const added = Array.isArray(input.ancestors)
    ? input.ancestors.filter((a) => typeof a === "string" && a.trim() !== "")
    : [];
  if (added.length > 0) {
    const set = new Set(Array.isArray(change.ancestors) ? change.ancestors : []);
    for (const a of added) set.add(a);
    next.ancestors = [...set];
  }
  return { doc: { ...doc, change: next } };
}