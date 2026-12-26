// ── Tide execution flow templates ───────────────────────────────────────────
//
// First concrete catalog on top of lib/flow-template.js. Templates are versioned
// data: state facts stay in task_ledger/changes; nodes declare role capabilities,
// execution modes, exit gates and the documents each node must leave behind.
//
// Selection is deterministic (no AI in the loop):
//   explicit flow_template -> landed -> quick tier -> review_verify: combined
//   -> env-gated -> default tide-standard

import {
  deepFreeze,
  deriveFlowDecision,
  docsContractOf,
  selectFlowTemplate,
  validateFlowCatalog,
} from "./flow-template.js";
import { admitMissingOwners } from "./task-state.js";
import { isBlockingDisposition, normalizeDisposition } from "./direction-evolution.js";

export const TIDE_FLOW_GATES = Object.freeze({
  "implement-gate": "implement 卡的 gate 通过（四检查齐全：file-whitelist/ci/acceptance/openspec）",
  "review-pass": "review 判词 pass",
  "verify-pass": "verify 判词 pass",
  "combined-judge-pass": "review_verify: combined 的合并 judge 判词 pass",
  "admit-ok": "tide admit 实时读取通过",
  "worktree-clean": "merge worktree 洁净，无 pre_existing_dirt",
  "ci-covered": "CI 快照已覆盖当前交付 sha",
  "env-evidence": "真实环境证据已回填",
  "landed-main": "交付提交已在 main 祖先链",
  "archive-complete": "change 已归档且台账收口",
  "direction-plan-ready": "tide direction plan 已产出完整 disposition 表（无阻断性读取/解析错误）",
  "direction-plan-approved": "人工/主理人已审阅 disposition 表并批准 apply",
  "direction-applied": "tide direction apply 已把计划落库，终态 change 目录已归档/隔离",
  "direction-residue-clean": "方向变化后的残留 worktree 已盘点并按 disposition×liveness 冻结或留档清理（含 opt-in merged-orphan 留档；无失败/越界动作）",
  "alignment-clean": "tide align 无未处置的方向漂移（允许保留的 legacy 行已 pin）",
});

export const TIDE_FLOW_GATE_IDS = Object.freeze(Object.keys(TIDE_FLOW_GATES));

export const TIDE_CAPABILITY_ROLES = Object.freeze({
  "code-implement": "tide-implementer",
  "code-review": "tide-reviewer",
  "code-review-verify": "tide-reviewer",
  verify: "tide-verifier",
  merge: "tide-steward",
  closeout: "tide-reconciler",
  "env-round": "env-runner",
  "ci-watch": "ci-reader",
  "direction-plan": "tide-steward",
  "direction-apply": "tide-steward",
  "direction-residue": "tide-steward",
  "direction-verify": "tide-reviewer",
});

const RUNTIME_LLM_SLOT = Object.freeze({
  usesLlm: true,
  occupiesSlot: true,
  worktree: "lane",
  resume: "session",
});

const RUNTIME_DETERMINISTIC = Object.freeze({
  usesLlm: false,
  occupiesSlot: false,
  worktree: "none",
  resume: "none",
});

const RUNTIME_ENV = Object.freeze({
  usesLlm: true,
  occupiesSlot: false,
  worktree: "none",
  resume: "none",
});

function node(definition) {
  return {
    ...definition,
    runtime: { ...definition.runtime },
    after: [...(definition.after ?? [])],
    gates: [...(definition.gates ?? [])],
    docs: [...(definition.docs ?? [])],
    onBlocked: { ...definition.onBlocked },
  };
}

const IMPLEMENT_NODE = node({
  id: "implement",
  title: "实现",
  capability: "code-implement",
  defaultRole: "tide-implementer",
  mode: "pool",
  runtime: RUNTIME_LLM_SLOT,
  after: [],
  gates: ["implement-gate"],
  docs: ["code-change", "test-evidence"],
  onBlocked: {
    defaultRole: "tide-implementer",
    capability: "code-implement",
    mode: "rework",
    releaseCondition: "new-tree-version",
  },
});

const REVIEW_NODE = node({
  id: "review",
  title: "审核",
  capability: "code-review",
  defaultRole: "tide-reviewer",
  mode: "review",
  runtime: RUNTIME_LLM_SLOT,
  after: ["implement"],
  gates: ["review-pass"],
  docs: ["review-notes"],
  onBlocked: {
    defaultRole: "tide-implementer",
    capability: "code-implement",
    mode: "rework",
    releaseCondition: "review-findings-addressed",
  },
});

const VERIFY_NODE = node({
  id: "verify",
  title: "验证",
  capability: "verify",
  defaultRole: "tide-verifier",
  mode: "verify",
  runtime: RUNTIME_LLM_SLOT,
  after: ["review"],
  gates: ["verify-pass", "ci-covered"],
  // CI/GitHub Actions 原始材料必须先落成受管映射（verify-evidence-map/1）再映射为
  // verify-evidence-bundle；流程读面把映射文件列入验证节点交付物，避免只写笔记无证据。
  docs: ["verify-notes", "verify-evidence-map"],
  onBlocked: {
    defaultRole: "tide-implementer",
    capability: "code-implement",
    mode: "rework",
    releaseCondition: "verify-findings-addressed",
  },
});

const COMBINED_JUDGE_NODE = node({
  id: "review-verify",
  title: "审核与验证（合并判词）",
  capability: "code-review-verify",
  defaultRole: "tide-reviewer",
  mode: "combined-judge",
  runtime: RUNTIME_LLM_SLOT,
  after: ["implement"],
  gates: ["combined-judge-pass"],
  docs: ["review-notes", "verify-notes", "verify-evidence-map"],
  onBlocked: {
    defaultRole: "tide-implementer",
    capability: "code-implement",
    mode: "rework",
    releaseCondition: "findings-addressed",
  },
});

const ENV_ROUND_NODE = node({
  id: "env-round",
  title: "环境轮",
  capability: "env-round",
  defaultRole: "env-runner",
  mode: "env-round",
  runtime: RUNTIME_ENV,
  after: ["implement"],
  gates: ["env-evidence"],
  docs: ["env-evidence"],
  onBlocked: {
    defaultRole: "env-runner",
    capability: "env-round",
    mode: "env-round",
    releaseCondition: "environment-evidence",
  },
});

const MERGE_NODE = node({
  id: "merge",
  title: "合并",
  capability: "merge",
  defaultRole: "tide-steward",
  mode: "merge",
  runtime: RUNTIME_LLM_SLOT,
  after: ["verify"],
  gates: ["admit-ok", "worktree-clean"],
  docs: ["steward-merge-notes"],
  onBlocked: {
    defaultRole: "tide-reconciler",
    capability: "merge",
    mode: "reconcile",
    releaseCondition: "admit-pass",
  },
});

const CLOSEOUT_NODE = node({
  id: "closeout",
  title: "归档收口",
  capability: "closeout",
  defaultRole: "tide-reconciler",
  mode: "closeout",
  runtime: RUNTIME_DETERMINISTIC,
  after: ["merge"],
  gates: ["landed-main", "archive-complete"],
  docs: ["archive-record"],
  onBlocked: {
    defaultRole: "tide-reconciler",
    capability: "closeout",
    mode: "reconcile",
    releaseCondition: "closeout-complete",
  },
});

function withAfter(base, id, title, after, overrides = {}) {
  return node({
    ...base,
    id,
    title,
    after,
    ...overrides,
    onBlocked: { ...base.onBlocked, ...(overrides.onBlocked ?? {}) },
  });
}

const STANDARD_TEMPLATE = deepFreeze({
  id: "tide-standard",
  version: 1,
  name: "完整开发流程（Tide Full）",
  description: "implement → review → verify → merge → closeout；核心能力与跨模块改动的默认流程",
  aliases: ["tide-full", "full"],
  kind: "development",
  weight: "full",
  whenToUse: "核心能力、跨模块、改动调度/判据/公开接口或需要审核与验证分开取证的任务",
  default: true,
  nodes: [
    IMPLEMENT_NODE,
    REVIEW_NODE,
    VERIFY_NODE,
    MERGE_NODE,
    CLOSEOUT_NODE,
  ],
});

const FAST_FIX_TEMPLATE = deepFreeze({
  id: "tide-fast-fix",
  version: 1,
  name: "简易开发流程（Tide Simple）",
  description: "implement → review-verify → merge → closeout；审核与验证合并为一个 judge 节点",
  aliases: ["tide-simple", "simple"],
  kind: "development",
  weight: "simple",
  whenToUse: "中小改动或单点修复：一个合并判词节点覆盖审核+验证，仍需合并与收口",
  match: { all: [{ key: "reviewVerify", eq: "combined" }] },
  nodes: [
    IMPLEMENT_NODE,
    COMBINED_JUDGE_NODE,
    withAfter(MERGE_NODE, "merge", "合并", ["review-verify"]),
    withAfter(CLOSEOUT_NODE, "closeout", "归档收口", ["merge"]),
  ],
});

const ENV_GATED_TEMPLATE = deepFreeze({
  id: "tide-env-gated",
  version: 1,
  name: "环境依赖开发流程（Tide Env）",
  description: "implement → env-round → verify → merge → closeout；需要真机/集群证据时插入不占普通槽位的环境轮",
  aliases: ["tide-env", "env-gated"],
  kind: "development",
  weight: "full",
  whenToUse: "验收依赖真机、集群、线上或外部环境证据的任务（tasks 全部为 env-gated 时自动命中）",
  match: { all: [{ key: "envGated", eq: true }] },
  nodes: [
    IMPLEMENT_NODE,
    ENV_ROUND_NODE,
    withAfter(VERIFY_NODE, "verify", "验证", ["env-round"], {
      onBlocked: {
        defaultRole: "env-runner",
        capability: "env-round",
        mode: "env-round",
        releaseCondition: "environment-evidence",
      },
    }),
    withAfter(MERGE_NODE, "merge", "合并", ["verify"]),
    withAfter(CLOSEOUT_NODE, "closeout", "归档收口", ["merge"]),
  ],
});

const QUICK_TEMPLATE = deepFreeze({
  id: "tide-quick",
  version: 1,
  name: "快速修复流程（Tide Hotfix）",
  description: "quick-implement → closeout；tier: quick 的单 implement 卡薄路径，无 review/verify/merge 卡",
  aliases: ["tide-hotfix", "hotfix", "quick"],
  kind: "development",
  weight: "hotfix",
  whenToUse: "极小范围内的快速修复；不要用于调度、合并闸门、判据或公开接口（这些走完整或简易流程）",
  match: { all: [{ key: "tier", eq: "quick" }] },
  nodes: [
    withAfter(IMPLEMENT_NODE, "quick-implement", "快速实现", [], {
      onBlocked: {
        defaultRole: "tide-implementer",
        capability: "code-implement",
        mode: "rework",
        releaseCondition: "new-tree-version",
      },
    }),
    withAfter(CLOSEOUT_NODE, "closeout", "归档收口", ["quick-implement"]),
  ],
});

const CLOSEOUT_TEMPLATE = deepFreeze({
  id: "tide-closeout",
  version: 1,
  name: "确定性收口流程（Tide Closeout）",
  description: "已 landed 的 change 只做确定性归档收口，不需要 admit 或 LLM 回合",
  aliases: ["closeout"],
  kind: "system",
  weight: "deterministic",
  whenToUse: "仅用于已 landed 的 change 归档收口（tide closeout --apply），不选作开发流程",
  match: { all: [{ key: "landed", eq: true }] },
  nodes: [
    withAfter(CLOSEOUT_NODE, "closeout", "归档收口", []),
  ],
});

const DIRECTION_TEMPLATE = deepFreeze({
  id: "tide-direction",
  version: 2,
  name: "方向演进治理流程（Tide Direction）",
  description: "direction-plan(确定性) → direction-apply(主理人审阅执行) → direction-residue(残留 worktree 盘点/冻结/留档清理) → direction-verify(对齐校验)；处理蓝图 story 退役/替代与存量 change 处置",
  aliases: ["tide-direction-evolution", "direction"],
  kind: "governance",
  weight: "governance",
  whenToUse: "仅显式用于产品方向/蓝图 story 变化导致的存量 change 批量失配收口；不自动匹配普通开发任务",
  nodes: [
    node({
      id: "direction-plan",
      title: "方向盘点与处置计划",
      capability: "direction-plan",
      defaultRole: "tide-steward",
      mode: "align",
      runtime: RUNTIME_DETERMINISTIC,
      after: [],
      gates: ["direction-plan-ready"],
      docs: ["direction-plan"],
      onBlocked: {
        defaultRole: "tide-steward",
        capability: "direction-plan",
        mode: "align",
        releaseCondition: "blueprint-and-ledger-readable",
      },
    }),
    node({
      id: "direction-apply",
      title: "审阅并批量落库方向处置",
      capability: "direction-apply",
      defaultRole: "tide-steward",
      mode: "governance",
      runtime: { usesLlm: true, occupiesSlot: true, worktree: "none", resume: "session" },
      after: ["direction-plan"],
      gates: ["direction-plan-approved", "direction-applied"],
      docs: ["direction-apply-record"],
      onBlocked: {
        defaultRole: "tide-steward",
        capability: "direction-apply",
        mode: "governance",
        releaseCondition: "user-decision",
      },
    }),
    node({
      id: "direction-residue",
      title: "残留代码与工作树清收",
      capability: "direction-residue",
      defaultRole: "tide-steward",
      mode: "align",
      runtime: RUNTIME_DETERMINISTIC,
      after: ["direction-apply"],
      gates: ["direction-residue-clean"],
      docs: ["residue-audit-record"],
      onBlocked: {
        defaultRole: "tide-steward",
        capability: "direction-residue",
        mode: "align",
        releaseCondition: "residue-clean",
      },
    }),
    node({
      id: "direction-verify",
      title: "对齐校验",
      capability: "direction-verify",
      defaultRole: "tide-reviewer",
      mode: "align",
      runtime: RUNTIME_DETERMINISTIC,
      after: ["direction-residue"],
      gates: ["alignment-clean"],
      docs: ["alignment-report"],
      onBlocked: {
        defaultRole: "tide-steward",
        capability: "direction-apply",
        mode: "governance",
        releaseCondition: "alignment-clean",
      },
    }),
  ],
});

/** Ordered catalog: first matching template wins; exactly one default. */
export const TIDE_FLOW_TEMPLATES = deepFreeze([
  CLOSEOUT_TEMPLATE,
  DIRECTION_TEMPLATE,
  QUICK_TEMPLATE,
  FAST_FIX_TEMPLATE,
  ENV_GATED_TEMPLATE,
  STANDARD_TEMPLATE,
]);

export const TIDE_FLOW_CATALOG_VALIDATION = Object.freeze(
  validateFlowCatalog(TIDE_FLOW_TEMPLATES, { allowedGates: TIDE_FLOW_GATE_IDS }),
);

export function flowTemplateById(id, version = null) {
  const raw = String(id ?? "").trim();
  const at = raw.lastIndexOf("@");
  const wantId = at > 0 ? raw.slice(0, at) : raw;
  const wantVersion = version ?? (at > 0 ? raw.slice(at + 1) : null);
  return TIDE_FLOW_TEMPLATES.find((t) => {
    const names = [t.id, ...(Array.isArray(t.aliases) ? t.aliases : [])];
    return names.includes(wantId) && (wantVersion == null || t.version === Number(wantVersion));
  }) ?? null;
}

/** Deterministic template selection for Tide tasks. */
export function selectTideFlowTemplate({ traits = {}, explicitId = null } = {}) {
  return selectFlowTemplate(TIDE_FLOW_TEMPLATES, traits, { explicitId });
}

/**
 * Derive selection traits from a `changes` row (PG or decoded shape).
 * `review_verify` and `tier` come from acceptance.meta when present; `envGated`
 * may be supplied by the dispatcher's plan analysis.
 */
export function tideTraitsFromChangeRow(row, { envGatedOnly = null, tier = null } = {}) {
  const acc = row?.acceptance && typeof row.acceptance === "object" && !Array.isArray(row.acceptance)
    ? row.acceptance
    : {};
  const meta = acc.meta && typeof acc.meta === "object" && !Array.isArray(acc.meta) ? acc.meta : {};
  const tasks = Array.isArray(acc.tasks) ? acc.tasks : [];
  const envGated = envGatedOnly == null
    ? (tasks.length > 0 && tasks.every((t) => t?.cls === "env-gated"))
    : Boolean(envGatedOnly);
  const flowTier = tier ?? (typeof meta.tier === "string" ? meta.tier : null) ?? (typeof row?.tier === "string" ? row.tier : null);
  return {
    landed: row?.phase === "landed",
    tier: flowTier === "quick" ? "quick" : null,
    reviewVerify: meta.review_verify === "combined" ? "combined" : null,
    envGated,
  };
}

/** Row → traits → selected template (explicit flow_template still fails closed). */
export function flowSelectionFromChangeRow(row, { envGatedOnly = null, tier = null } = {}) {
  const acc = row?.acceptance && typeof row.acceptance === "object" && !Array.isArray(row.acceptance)
    ? row.acceptance
    : {};
  const meta = acc.meta && typeof acc.meta === "object" && !Array.isArray(acc.meta) ? acc.meta : {};
  const explicitId = meta.flow_template ?? row?.flow_template ?? null;
  const traits = tideTraitsFromChangeRow(row, { envGatedOnly, tier });
  const selection = selectTideFlowTemplate({ traits, explicitId });
  return { ...selection, traits, explicitId };
}

/**
 * Deterministic flow distribution over a list of `changes` rows. Shared by
 * `tide flow summary`, `/api/tide/runtime` and steward-duty so monitoring and
 * CLI never grow separate counting rules. Unknown explicit templates are
 * counted under `explicit-unknown` and named in `unknownChanges` (fail-closed).
 */
export function summarizeFlowSelections(rows = [], opts = {}) {
  const counts = {};
  const byPhase = {};
  const unknownChanges = [];
  let total = 0;
  let explicit = 0;
  for (const row of Array.isArray(rows) ? rows : []) {
    if (!row) continue;
    total += 1;
    const selection = flowSelectionFromChangeRow(row, opts);
    const flowId = selection.template?.id ?? "explicit-unknown";
    counts[flowId] = (counts[flowId] ?? 0) + 1;
    const phase = String(row.phase ?? "unknown");
    if (!byPhase[phase]) byPhase[phase] = {};
    byPhase[phase][flowId] = (byPhase[phase][flowId] ?? 0) + 1;
    if (selection.explicitId != null && String(selection.explicitId).trim() !== "") explicit += 1;
    if (!selection.template) {
      unknownChanges.push({
        changeId: row.change_id ?? row.changeId ?? null,
        phase,
        reason: selection.reason,
        requested: selection.requested ?? selection.explicitId ?? null,
      });
    }
  }
  return { total, counts, byPhase, explicit, unknown: unknownChanges.length, unknownChanges };
}

function taskIdOfCard(card) {
  return String(card?.taskId ?? card?.task_id ?? "");
}

function cardKindOf(card) {
  const explicit = card?.kind;
  if (explicit) return explicit;
  const id = taskIdOfCard(card);
  if (id.endsWith("--merge")) return "merge";
  if (id.endsWith("--review-verify")) return "review";
  if (id.endsWith("--review")) return "review";
  if (id.endsWith("--verify")) return "verify";
  return "implement";
}

function cardStatusOf(card) {
  const s = String(card?.status ?? "ready");
  if (s === "done" || s === "blocked" || s === "failed") return s;
  if (s === "running" || s === "offered" || s === "leased") return "running";
  if (s === "queued" || s === "ready") return "ready";
  return "pending";
}

function groupEvidence(group, {
  doneGates = [],
  blockedRole = "tide-implementer",
  blockedMode = "rework",
  blockedRelease = "new-tree-version",
  allowExternalWait = false,
} = {}) {
  if (group.length === 0) return { node: { status: "pending" }, gates: {} };
  const blocked = group.find((c) => cardStatusOf(c) === "blocked" || c?.gateVerdict === "block");
  if (blocked) {
    const waiting = allowExternalWait && blocked?.gateVerdict === "env_gated_pending";
    return {
      node: waiting
        ? {
          status: "blocked",
          blockedKind: "waiting_external",
          ownerRole: "env-runner",
          ownerCapability: "env-round",
          mode: "env-round",
          reason: "environment-evidence",
          releaseCondition: "environment-evidence",
        }
        : {
          status: "blocked",
          blockedKind: "codeable",
          ownerRole: blockedRole,
          ownerCapability: blockedRole === "tide-implementer" ? "code-implement" : undefined,
          mode: blockedMode,
          releaseCondition: blockedRelease,
        },
      gates: {},
    };
  }
  if (group.every((c) => cardStatusOf(c) === "done")) {
    return {
      node: { status: "done" },
      gates: Object.fromEntries(doneGates.map((g) => [g, true])),
    };
  }
  if (group.some((c) => cardStatusOf(c) === "running")) return { node: { status: "running" }, gates: {} };
  if (group.some((c) => cardStatusOf(c) === "failed")) return { node: { status: "failed" }, gates: {} };
  return { node: { status: "ready" }, gates: {} };
}

/**
 * Adapter: Tide card face + phase + admission → node evidence/gates for the
 * generic flow kernel. This does not write state; it exists so selection,
 * node identity, owner role and docs contract can be read from one decision.
 */
export function tideFlowEvidenceOf({
  template,
  phase = null,
  cards = [],
  planGaps = [],
  admitOk = false,
  admitMissing = [],
} = {}) {
  const list = Array.isArray(cards) ? cards.filter(Boolean) : [];
  const nodeIds = new Set((template?.nodes ?? []).map((n) => n.id));
  const nodes = {};
  const gates = {};
  const mergeCards = list.filter((c) => taskIdOfCard(c).endsWith("--merge") || cardKindOf(c) === "merge");
  const nonMerge = list.filter((c) => !mergeCards.includes(c));
  const implement = nonMerge.filter((c) => cardKindOf(c) === "implement");
  const reviews = nonMerge.filter((c) => cardKindOf(c) === "review");
  const verifies = nonMerge.filter((c) => cardKindOf(c) === "verify");

  const implementNodeId = template?.nodes?.find((n) => n.capability === "code-implement")?.id ?? "implement";
  if (nodeIds.has(implementNodeId)) {
    if (planGaps.length > 0 && implement.length === 0) {
      nodes[implementNodeId] = { status: "pending" };
    } else {
      const ev = groupEvidence(implement, { doneGates: ["implement-gate"] });
      nodes[implementNodeId] = ev.node;
      Object.assign(gates, ev.gates);
    }
  }

  if (nodeIds.has("review-verify")) {
    const ev = groupEvidence([...reviews, ...verifies], {
      doneGates: ["combined-judge-pass"],
      blockedRole: "tide-implementer",
      blockedMode: "rework",
      blockedRelease: "findings-addressed",
      allowExternalWait: true,
    });
    nodes["review-verify"] = ev.node;
    Object.assign(gates, ev.gates);
  }
  if (nodeIds.has("review")) {
    const ev = groupEvidence(reviews, {
      doneGates: ["review-pass"],
      blockedRole: "tide-implementer",
      blockedMode: "rework",
      blockedRelease: "review-findings-addressed",
    });
    nodes.review = ev.node;
    Object.assign(gates, ev.gates);
  }
  if (nodeIds.has("env-round")) {
    const envCards = verifies.filter((c) => c?.cls === "env-gated" || c?.gateVerdict === "env_gated_pending");
    const ev = groupEvidence(envCards, {
      doneGates: ["env-evidence"],
      blockedRole: "env-runner",
      blockedMode: "env-round",
      blockedRelease: "environment-evidence",
      allowExternalWait: true,
    });
    nodes["env-round"] = ev.node;
    Object.assign(gates, ev.gates);
  }
  if (nodeIds.has("verify")) {
    const ev = groupEvidence(verifies, {
      doneGates: ["verify-pass", "ci-covered"],
      blockedRole: "tide-implementer",
      blockedMode: "rework",
      blockedRelease: "verify-findings-addressed",
      allowExternalWait: true,
    });
    nodes.verify = ev.node;
    Object.assign(gates, ev.gates);
  }
  if (nodeIds.has("merge")) {
    if (admitOk) {
      const mergeDone = mergeCards.length > 0 && mergeCards.every((c) => cardStatusOf(c) === "done");
      nodes.merge = mergeDone ? { status: "done" } : { status: mergeCards.length > 0 ? "ready" : "ready" };
      gates["admit-ok"] = true;
      gates["worktree-clean"] = true;
    } else {
      const owners = admitMissingOwners(admitMissing);
      const first = owners[0] ?? null;
      nodes.merge = {
        status: "blocked",
        blockedKind: "invalid_state",
        ownerRole: first?.ownerRole ?? "tide-reconciler",
        mode: first?.mode ?? "reconcile",
        reason: "admit-required",
        releaseCondition: "admit-pass",
      };
      gates["admit-ok"] = false;
      gates["worktree-clean"] = true;
    }
  }
  if (nodeIds.has("closeout")) {
    if (phase === "archived") {
      nodes.closeout = { status: "done" };
      gates["landed-main"] = true;
      gates["archive-complete"] = true;
    } else if (phase === "landed") {
      nodes.closeout = { status: "ready" };
      gates["landed-main"] = true;
      gates["archive-complete"] = false;
    } else {
      nodes.closeout = { status: "pending" };
    }
  }
  return { nodes, gates };
}

/** One Tide flow decision from row/card facts (read-only). */
export function deriveTideFlowDecision({
  template,
  phase = null,
  cards = [],
  planGaps = [],
  admitOk = false,
  admitMissing = [],
  treeChangedSinceBlock = null,
} = {}) {
  const { nodes, gates } = tideFlowEvidenceOf({
    template,
    phase,
    cards,
    planGaps,
    admitOk,
    admitMissing,
  });
  return deriveFlowDecision({ template, evidence: { nodes }, gates, treeChangedSinceBlock });
}

export { docsContractOf };
export const TIDE_FLOW_DOCS_CONTRACT = Object.freeze(
  Object.fromEntries(TIDE_FLOW_TEMPLATES.map((t) => [t.id, deepFreeze(docsContractOf(t))])),
);
/**
 * Claim-time preflight for one plan round: turn the plan specs + live ledger
 * cards + change row into the same flow decision the pull-plan surface shows.
 * Pure: no DB/git access here; the runner passes the fresh facts in.
 */
export function planRoundPreflight({
  changeRow = null,
  taskPlan = null,
  specs = [],
  mergeSpec = null,
  ledgerTasks = [],
  admit = null,
  admitMissing = [],
  isMergeRound = false,
  planGaps = null,
  envGatedOnly = null,
  tier = null,
  storyGate = null,
} = {}) {
  const row = changeRow && typeof changeRow === "object" ? changeRow : { phase: null, acceptance: {} };
  // Direction disposition / stale story contract: fail-closed BEFORE any flow
  // selection or session creation. Quarantine refuses without touching the
  // LLM/slot plane; a terminal disposition must have been written with its
  // cancelled phase by `setChangeDirection`, so a mismatch is also refused.
  const disposition = normalizeDisposition(row.disposition);
  if (isBlockingDisposition(disposition)) {
    return {
      ok: false,
      reason: `direction-${disposition}`,
      selection: null,
      decision: null,
      cards: [],
      direction: { disposition },
    };
  }
  if (storyGate && storyGate.ok === false) {
    return {
      ok: false,
      reason: `direction-stale${Array.isArray(storyGate.codes) && storyGate.codes.length ? `:${storyGate.codes.join(",")}` : ""}`,
      selection: null,
      decision: null,
      cards: [],
      direction: { codes: storyGate.codes ?? [] },
    };
  }
  const tasks = Array.isArray(taskPlan?.tasks) ? taskPlan.tasks : [];
  const envOnly = envGatedOnly != null
    ? Boolean(envGatedOnly)
    : (tasks.length > 0 && tasks.every((t) => t?.cls === "env-gated"));
  const selection = flowSelectionFromChangeRow(row, { envGatedOnly: envOnly, tier });
  if (!selection?.template) {
    return { ok: false, reason: selection?.reason ?? "flow-template-unknown", selection, decision: null, cards: [] };
  }
  const ledgerById = new Map();
  for (const t of Array.isArray(ledgerTasks) ? ledgerTasks : []) {
    const id = t?.taskId ?? t?.task_id;
    if (id && !ledgerById.has(id)) ledgerById.set(id, t);
  }
  const cards = [];
  for (const spec of Array.isArray(specs) ? specs : []) {
    const id = spec?.taskId ?? spec?.id;
    if (!id) continue;
    const t = ledgerById.get(id);
    cards.push({
      taskId: id,
      kind: spec?.kind ?? "implement",
      cls: spec?.cls ?? null,
      status: t?.status ?? "pending",
      gateVerdict: t?.evidenceRef?.gateVerdict ?? null,
    });
  }
  if (mergeSpec?.taskId) {
    const t = ledgerById.get(mergeSpec.taskId);
    cards.push({
      taskId: mergeSpec.taskId,
      kind: "merge",
      status: t?.status ?? "pending",
      gateVerdict: t?.evidenceRef?.gateVerdict ?? null,
    });
  }
  const gaps = Array.isArray(planGaps)
    ? planGaps
    : (Array.isArray(specs) ? specs : [])
      .map((s) => s?.taskId ?? s?.id)
      .filter((id) => id && !ledgerById.has(id));
  const decision = deriveTideFlowDecision({
    template: selection.template,
    phase: row.phase ?? null,
    cards,
    planGaps: gaps,
    admitOk: admit?.code === 0,
    admitMissing,
  });
  return {
    ok: true,
    selection,
    templateId: selection.template.id,
    templateVersion: selection.template.version,
    flowId: selection.template.id,
    flowVersion: selection.template.version,
    decision,
    cards,
    isMergeRound: Boolean(isMergeRound),
  };
}

function escapeRegExp(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * 2/8 clean guard, pure form. Returns the porcelain lines that would stop a
 * steward merge round. Runtime noise (the ACP session registry, historical
 * notes, the current change's seeded directory) is ignored; anything else is
 * pre-existing dirt the round must not clean up.
 */
export function stewardPreExistingDirt(porcelain, { change = "", openspecRoot = "openspec" } = {}) {
  const lines = String(porcelain ?? "").split("\n").map((l) => l.replace(/\r$/, "")).filter(Boolean);
  const root = escapeRegExp(openspecRoot || "openspec");
  const ch = escapeRegExp(change || "__no_change__");
  const notesRe = new RegExp(`^\\?\\? ${root}/changes/[^/]+/notes/`);
  const changeRe = new RegExp(`^[ MARC?!]{1,2} +${root}/changes/${ch}/`);
  const sessionsRe = /^.. \.facet-acp-sessions\.json$/;
  return lines.filter((line) => {
    if (sessionsRe.test(line)) return false;
    if (notesRe.test(line)) return false;
    if (changeRe.test(line)) return false;
    return true;
  });
}
