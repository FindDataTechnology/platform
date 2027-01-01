// ── Task state kernel: state × role × execution mode ───────────────────────
//
// 2026-12-25：把「任务状态是事实、角色是权责、执行模式是运行形态」收敛成
// 纯函数，供派发前闸门、台账结算与流程模板共用。
//
// 设计边界：
//   · 不维护自己的数据库，不执行 IO；只做确定性裁决。
//   · agent 的结论文本只是 verdict 输入；blocked 必须带分类、owner 与解除
//     条件，否则系统视为非法状态（invalid_state）交 reconciler。
//   · 这里的角色是 Tide 岗位名（tide-implementer 等），不是具体 agent/harness。

export const TASK_ROLES = Object.freeze({
  IMPLEMENTER: "tide-implementer",
  REVIEWER: "tide-reviewer",
  VERIFIER: "tide-verifier",
  STEWARD: "tide-steward",
  ENV_RUNNER: "env-runner",
  CI_READER: "ci-reader",
  RECONCILER: "tide-reconciler",
  OPERATOR: "operator",
});

export const BLOCKED_KINDS = Object.freeze({
  CODEABLE: "codeable",
  WAITING_EXTERNAL: "waiting_external",
  INVALID_STATE: "invalid_state",
});

/**
 * Map `tide admit --json` missing segments to the role that owns the gap.
 * A bare "review" segment comes from admission normalisation, not from a task
 * id; it is still the reviewer's gap. Only a merge placeholder's own review
 * row stays with the steward (the one allowed pre-merge admission gap).
 */
export function admitMissingOwners(missing = []) {
  const list = Array.isArray(missing) ? missing.map((s) => String(s ?? "").trim()).filter(Boolean) : [];
  return list.map((segment) => {
    if (segment === "review" || segment.endsWith(":review")) {
      const ownMergeReview = /--merge:review$/.test(segment);
      return {
        segment,
        ownerRole: ownMergeReview ? TASK_ROLES.STEWARD : TASK_ROLES.REVIEWER,
        mode: ownMergeReview ? "merge" : "review",
      };
    }
    if (segment === "verify" || segment.endsWith(":verify")) {
      return { segment, ownerRole: TASK_ROLES.VERIFIER, mode: "verify" };
    }
    if (segment.endsWith(":gate")) {
      return { segment, ownerRole: TASK_ROLES.IMPLEMENTER, mode: "rework" };
    }
    return { segment, ownerRole: TASK_ROLES.RECONCILER, mode: "reconcile" };
  });
}

const TAG_RE = /(?:^|\n)\s*(?:\*\*)?(BLOCKED|STOP)\(([^)]*)\)/i;
const CODE_RE = /\b(blocked|stop):([a-z0-9_-]+)/i;

function blockedTagOf(text) {
  const raw = String(text ?? "");
  const tag = TAG_RE.exec(raw);
  if (tag) return tag[2].trim().toLowerCase().replace(/[_\s]+/g, "-");
  const code = CODE_RE.exec(raw);
  if (code) return code[2].trim().toLowerCase().replace(/[_\s]+/g, "-");
  return "";
}

/**
 * Classify a blocked verdict into one of three actionable kinds:
 *   codeable          → back to implementer with a new tree version
 *   waiting_external  → ci-reader / env-runner / operator, not a normal slot
 *   invalid_state     → deterministic reconciler (never an LLM round)
 */
export function classifyBlockedState(input, { missing = [] } = {}) {
  const text = String(input ?? "");
  const tag = blockedTagOf(text);
  const haystack = `${tag} ${text}`.toLowerCase();

  if (tag === "no-admit" || /no[-_\s]?admit/.test(haystack)) {
    const owners = admitMissingOwners(missing);
    const first = owners[0] ?? null;
    return {
      kind: BLOCKED_KINDS.INVALID_STATE,
      code: "blocked:no-admit",
      ownerRole: first?.ownerRole ?? TASK_ROLES.RECONCILER,
      mode: first?.mode ?? "reconcile",
      releaseCondition: "admit-pass",
      missing: owners,
    };
  }
  if (tag === "pre-existing-dirt" || /pre[_-\s]?existing[_-\s]?dirt/.test(haystack)) {
    return {
      kind: BLOCKED_KINDS.INVALID_STATE,
      code: "blocked:pre-existing-dirt",
      ownerRole: TASK_ROLES.RECONCILER,
      mode: "worktree-clean",
      releaseCondition: "merge-worktree-clean",
      missing: [],
    };
  }
  if (tag === "needs-environment" || /needs[-_\s]?environment/.test(haystack)) {
    return {
      kind: BLOCKED_KINDS.WAITING_EXTERNAL,
      code: "blocked:needs-environment",
      ownerRole: TASK_ROLES.ENV_RUNNER,
      mode: "env-round",
      releaseCondition: "environment-evidence",
      missing: [],
    };
  }
  if (tag === "needs-ci" || /needs[-_\s]?ci\b|waiting[-_\s]?(?:for[-_\s]+)?ci\b/.test(haystack)) {
    return {
      kind: BLOCKED_KINDS.WAITING_EXTERNAL,
      code: "blocked:needs-ci",
      ownerRole: TASK_ROLES.CI_READER,
      mode: "ci-watch",
      releaseCondition: "ci-snapshot",
      missing: [],
    };
  }
  if (tag === "needs-human" || /needs[-_\s]?(human|decision|approval)/.test(haystack)) {
    return {
      kind: BLOCKED_KINDS.WAITING_EXTERNAL,
      code: "blocked:needs-human",
      ownerRole: TASK_ROLES.OPERATOR,
      mode: "human-gate",
      releaseCondition: "human-approval",
      missing: [],
    };
  }
  return {
    kind: BLOCKED_KINDS.CODEABLE,
    code: `blocked:${tag || "unknown"}`,
    ownerRole: TASK_ROLES.IMPLEMENTER,
    mode: "rework",
    releaseCondition: "new-tree-version",
    missing: [],
  };
}

function taskKindOf(task, taskId) {
  const explicit = task?.kind;
  if (explicit === "merge" || taskId.endsWith("--merge")) return "merge";
  if (explicit === "review" || explicit === "verify" || explicit === "operate") return explicit;
  return explicit ?? "implement";
}

const ACTIVE = new Set(["offered", "running", "leased"]);
const TERMINAL_PHASES = new Set(["archived", "cancelled"]);

/**
 * Single pure decision for one task row: what role/mode owns it next, can it be
 * dispatched now, and if not what releases it.
 *
 * `blockedConclusion` is only a verdict input; classification is derived here
 * so blocked rows always carry an owner + release condition.
 */
export function deriveNextActionForTask({
  task = {},
  changePhase = null,
  admitOk = false,
  admitMissing = [],
  envGated = false,
  waitingReason = null,
  depsSatisfied = true,
  treeChangedSinceBlock = null,
  blockedConclusion = null,
} = {}) {
  const taskId = String(task?.taskId ?? task?.task_id ?? "").trim();
  if (!taskId) {
    return { taskId: "", role: TASK_ROLES.RECONCILER, mode: "reconcile", eligible: false, reason: "missing-task-id" };
  }
  const kind = taskKindOf(task, taskId);
  const status = String(task?.status ?? "ready");
  const phase = changePhase ?? task?.changePhase ?? null;

  const out = (role, mode, eligible, reason, extra = {}) => ({
    taskId, role, mode, eligible, reason, ...extra,
  });

  if (phase && TERMINAL_PHASES.has(phase)) return out(null, "none", false, "change-terminal");
  if (status === "done" || status === "cancelled") return out(null, "none", false, "task-terminal");
  if (ACTIVE.has(status)) return out(null, "none", false, "active");
  if (phase === "landed") {
    return out(TASK_ROLES.RECONCILER, "closeout", false, "landed-closeout", { releaseCondition: "landed-main" });
  }
  if (envGated || waitingReason === "environment") {
    return out(TASK_ROLES.ENV_RUNNER, "env-round", false, "env-gated", { releaseCondition: "environment-evidence" });
  }
  if (waitingReason === "ci" || waitingReason === "ci-only") {
    return out(TASK_ROLES.CI_READER, "ci-watch", false, "waiting-ci", { releaseCondition: "ci-snapshot" });
  }
  if (status === "failed") {
    return out(TASK_ROLES.RECONCILER, "retry", false, "task-failed", { releaseCondition: "retry-backoff" });
  }

  if (kind === "merge") {
    if (admitOk) {
      return out(TASK_ROLES.STEWARD, "merge", true, "admit-ok", { releaseCondition: "admit-pass" });
    }
    const owners = admitMissingOwners(admitMissing);
    const first = owners[0] ?? null;
    return out(
      first?.ownerRole ?? TASK_ROLES.RECONCILER,
      first?.mode ?? "reconcile",
      false,
      owners.length > 0 ? "admit-missing" : "admit-refused",
      { releaseCondition: "admit-pass", missing: owners },
    );
  }

  if (kind === "review" || kind === "verify") {
    const role = kind === "verify" ? TASK_ROLES.VERIFIER : TASK_ROLES.REVIEWER;
    const mode = taskId.includes("--review-verify") ? "combined-judge" : kind;
    if (status === "blocked") {
      const cls = classifyBlockedState(blockedConclusion ?? task?.blockedConclusion ?? task?.waitingReason ?? "", {
        missing: admitMissing,
      });
      if (cls.kind !== BLOCKED_KINDS.CODEABLE) {
        return out(cls.ownerRole, cls.mode, false, cls.releaseCondition, { releaseCondition: cls.releaseCondition });
      }
      // A blocking review/verify verdict is findings for the implementer.
      return out(TASK_ROLES.IMPLEMENTER, "rework", false, "blocked-findings", {
        releaseCondition: "new-tree-version",
      });
    }
    if (status === "queued") return out(role, mode, false, "deps-unmet", { releaseCondition: "needs-satisfied" });
    if (!depsSatisfied) return out(role, mode, false, "deps-unmet", { releaseCondition: "needs-satisfied" });
    if (status === "ready") return out(role, mode, true, "ready");
    return out(role, mode, false, "unclassified");
  }

  // implement / operate
  if (status === "blocked") {
    const cls = classifyBlockedState(blockedConclusion ?? task?.blockedConclusion ?? task?.waitingReason ?? "", {
      missing: admitMissing,
    });
    if (cls.kind !== BLOCKED_KINDS.CODEABLE) {
      return out(cls.ownerRole, cls.mode, false, cls.releaseCondition, {
        releaseCondition: cls.releaseCondition,
        blockedKind: cls.kind,
      });
    }
    if (treeChangedSinceBlock === false) {
      return out(TASK_ROLES.IMPLEMENTER, "rework", false, "tree-unchanged", {
        releaseCondition: "new-tree-version",
        blockedKind: cls.kind,
      });
    }
    return out(TASK_ROLES.IMPLEMENTER, "rework", true, "blocked-codeable", {
      releaseCondition: cls.releaseCondition,
      blockedKind: cls.kind,
    });
  }
  if (status === "queued") return out(TASK_ROLES.IMPLEMENTER, "pool", false, "deps-unmet", { releaseCondition: "needs-satisfied" });
  if (!depsSatisfied) return out(TASK_ROLES.IMPLEMENTER, "pool", false, "deps-unmet", { releaseCondition: "needs-satisfied" });
  if (status === "ready") return out(TASK_ROLES.IMPLEMENTER, "pool", true, "ready");
  return out(TASK_ROLES.IMPLEMENTER, "pool", false, "unclassified");
}