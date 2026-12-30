// facet-runtime — facet 与 paas 共用的运行时面（re-export 收拢，不重实现）。
//
// facet 是本体、paas 是它的一个实现（用户 2026-12-15 判词）：两侧都要的
// 台账/卡片/闸/字段/认领/会话/登录模块目前仍住在 paas 根 lib/ 与 server/，
// 本包把它们以同一个 specifier 收拢，供 facet 侧与 paas 侧共同消费，两侧
// 不再互指源码根。导出集合 = 两向消费方在真实 import 点实际用到的符号并集
// （runtime.test.mjs 从全仓 import 点重算并逐条断言）。
//
// 本包只 re-export 根 lib/ 与 server/，不引 facet/ 或 gateway/ —— 那两处
// 的边界由 facet-market-boundary 包承担。阶段 3 把模块搬进包里之后，这里
// 的 re-export 指针原地变成本地模块，消费方无感。

// 波次台账（wave_ledger / wave_clusters / wave_claims / wave_escalations + task ledger） — lib/wave-ledger.js
export {
  MERGE_CARD_SUFFIX,
  NODE_LEASE_MS,
  TASK_ACTIVE_STATES,
  TASK_LEDGER_KINDS,
  TASK_LEDGER_STATES,
  TASK_LEDGER_TRANSITIONS,
  TASK_STATES,
  admitSession,
  assignTask,
  cancelTask,
  claimCluster,
  claimTask,
  closeSession,
  closeWave,
  closeWaveDb,
  completeTask,
  configureWaveLedgerDb,
  createTask,
  createWave,
  deleteTask,
  gateBlockTransitionOf,
  getActiveTaskClaim,
  getTask,
  getWaveDb,
  getWaveLedger,
  heartbeatTask,
  imageGateRequestFor,
  isMergeAdmissionCard,
  latestImageGateVerdict,
  linkClaimSession,
  listOpenEscalations,
  listReviews,
  listTaskEvents,
  listTaskEventsSince,
  listTaskLedger,
  listTaskLedgerByChange,
  listTaskOffers,
  listOfferedTasksForAgent,
  listWaveClaims,
  listWaveClusters,
  listWaves,
  offerTask,
  planNodeLeaseReclaim,
  reapStaleBudgetSessions,
  reapStaleTasks,
  reclaimNodeLeases,
  recordAskEvent,
  recordReview,
  recordTaskEvent,
  recordWaveEvent,
  refreshEvidenceGate,
  releaseCluster,
  requeueTask,
  sessionBudgetLimits,
  sessionBudgetStatus,
  sessionReapWindowMs,
  setWaveClusters,
  settleGateBlock,
  settleTask,
  startTask,
  taskEventById,
  taskLedgerColumnPlan,
  taskLedgerEnabled,
  taskTransitionById,
  truncateAskPrompt,
  waveReviewColumnPlan,
} from "../../../lib/wave-ledger.js";

// 任务卡：构卡、读卡、跨仓子卡、run cwd — server/tide-task-card.js
export {
  PAIR_ID_FIELD,
  PARENT_TASK_ID_FIELD,
  REPOS_FIELD,
  RUN_CWD_FIELD,
  TASK_CLASS_KEYS,
  buildTideContinuePrompt,
  buildTidePrompt,
  buildTideTaskCard,
  normalizeRepos,
  parseReposSpec,
  planCrossRepoChildren,
  readTideTaskCard,
  runCwdOf,
  taskClassOf,
} from "../../../server/tide-task-card.js";

// 闸判：runTideGate / 证据采集 / 跨仓配对 / 合并准入 — server/tide-gate.js
export {
  ENV_GATED_PENDING,
  EVAL_DELTA_CHECK_ID,
  TIDE_CODE_ORIGIN,
  TIDE_GATE_CHECKS,
  UNPAIRED_CROSS_REPO,
  assertMergeAllowed,
  assertReviewAttempt,
  buildLintProbe,
  changedFilesFromDeliverable,
  codeOriginOf,
  collectGateEvidence,
  evaluateCrossRepoPairing,
  exitCodeOf,
  gateCheckSatisfied,
  gateEventDetail,
  gateEvidenceComplete,
  mergeTideTask,
  parseEvalDelta,
  runTideGate,
} from "../../../server/tide-gate.js";

// 卡与台账之间的字段映射真源 — server/tide-task-fields.js
export {
  CARD_TO_LEDGER,
  DEFAULT_DELIVERABLE,
  DELIVERABLE_DECLARATIONS,
  TASK_FIELDS,
  TASK_ID_FIELD,
} from "./task-fields.js";

// 回合认领：租约时钟与终态原因（台账与 claim store 共用一套口径） — lib/turn-claim.js
export {
  HEARTBEAT_MS,
  HEARTBEAT_WRITE_MS,
  LEASE_MS,
  TERMINAL_REASONS,
  cellSourceFor,
  contractEpochMs,
  countsAsFailure,
  deriveClaimState,
  isTerminalReason,
  turnRefFor,
} from "../../../lib/turn-claim.js";

// 签名 cookie 会话 — server/session.js
export {
  STATE_TTL_MS,
  clearCookie,
  parseCookies,
  resolveSessionSecret,
  sessionCookie,
  signSession,
  verifySessionCookie,
  verifySignedCookie,
} from "../../../server/session.js";

// Logto 登录中间件与组映射 — server/logto-auth.js
export {
  createLogtoAuth,
  healthIdentity,
  mapGroups,
} from "../../../server/logto-auth.js";

// facet 侧路由/入口直接消费的其他根模块 — 同样经本包收拢（facet-own-repo 1.2）。
export {
  readChangeApproval,
} from "../../../lib/change-approval.js";

export {
  sendDomainsCatalog,
} from "../../../lib/domains-catalog.js";

export {
  facetPgUrl,
} from "../../../lib/facet-pg-store.js";

export {
  getFacadeAnnotation,
  getRepoAnnotation,
  getRepoSkillAnnotation,
  loadRepoAnnotations,
} from "../../../lib/market-annotations.js";

export {
  readJsonOr,
} from "../../../lib/persistence.js";

export {
  decisionRecord,
  evaluate,
} from "../../../lib/rbac-decision.js";

export {
  applyPoolPolicyUpdate,
  readPoolPolicy,
} from "../../../lib/task-pool.mjs";

export {
  readEvalV2Report,
} from "../../../lib/tide-eval-v2.js";

export {
  buildCustomerView,
  validateCustomerView,
  validateVerifyEvidenceBundle,
  verifyBundleIntegrity,
  verifyEvidenceProvenance,
} from "../../../lib/verify-evidence-bundle.js";

export {
  availableLocalHarnesses,
  localAcpSpawnSpec,
} from "../../../server/acp-local-harnesses.js";

export {
  registerAgentMessageRoutes,
} from "../../../server/routes/agent-messages.js";

// Generic dispatch kernel + global slot pool (owned by facet-runtime).
export * from "./slot-pool.js";
export * from "./dispatch.js";


export {
  loadTaskPlanFile,
} from "../../../server/tide-task-plan.js";

export {
  buildTaskPanel,
} from "../../../server/workbench/index.js";
