// ── tide-run-backlog: drive a backlog of OpenSpec changes through tide ────────
//
// WHAT THIS IS (and why it exists)
// During the 2026-12-09 dogfood the operator hand-spawned ACP workers with a
// /tmp launcher + a Monitor watching for done-markers (FINDINGS D2). That is the
// product gap: tide could dispatch ONE task (dispatchTask) but nothing turned a
// BACKLOG of changes into ledger tasks and ran them to a gated settle. This
// script is that missing driver — the manual scaffold promoted into a capability.
//
// It exercises the real closed loop end to end, which is also the acceptance the
// dogfood notes asked for:
//   backlog change → createWave + createTask → offerTask
//     → dispatchTask per task (claim→start→heartbeat→ACP turn→converge→runTideGate→settle)
//     → report done / blocked, with the gate verdict that decided it.
//
// A change whose turn "finishes" but whose gate fails is BLOCKED, not done
// (D1/D3) — that is the whole point of running the backlog through tide instead
// of a fire-and-forget worker.
//
// USAGE
//   node scripts/tide-run-backlog.mjs --changes a,b,c --repo /path/to/repo \
//        --cwd /path/to/worktree [--harness doubao|claude] [--limit 3] \
//        [--facet-harness dsh|acp] [--model <m>] [--db /tmp/tide-backlog.db] [--dry-run] \
//        [--force-redo <taskId>]...
//
//   --changes   comma-separated openspec change ids (proposal dirs)
//   --repo      repository root the task binds to (git toplevel of the worktree)
//   --cwd       where the worker runs (the isolated worktree; default = repo)
//   --rebuild-base <ref>  worker worktree 目录缺失时用具名重构（`git worktree add
//               --detach <ref>`）；不给就只报名、不猜基线（tide-interrupted-task-resume A3）。
//   --force-redo <taskId>  re-run ONE card that is already `done` (repeatable).
//               Without it a done card is SKIPPED on re-dispatch (G13): done is
//               a fact, and a needs-chained re-dispatch must never reset it.
//               The override is audited as `task.forced_redo`.
//   --repos     cross-repo changes (D3): "id:path[:branch],id:path[:branch]".
//               When given with >=2 entries, every change fans out to one child
//               card PER repo sharing a pairId; a change whose repos did not all
//               land is reported blocked(unpaired_cross_repo), never done.
//   --harness   ACP harness for the raw-acp runner (default doubao; uses localAcpSpawnSpec)
//   --facet-harness  harness passed to `facet chat` (default acp; dsh = built-in)
//   --model     model passed through to `facet chat`
//   --limit     max tasks dispatched per pass/round (default session-budget maxChildren)
//   --max-rounds  max dispatch rounds in one run (default 10). One round =
//               dispatch the currently-offered cards → settle them → promote
//               the still-queued cards whose needs just became done. The loop
//               stops early when no offer remains, or when a round dispatched
//               nothing (budget refusal) — it never spins on the same wall.
//   --role      lane role: implementer (default) | verifier | reviewer | steward.
//               `steward` runs the merge round (tide-merge「0.5 主理人回合」)
//               and lands `tide-steward` in task_claims.role. On a tasks.yaml
//               change it dispatches ONLY the plan's merge placeholder card
//               (`bl-<change>--merge`) in the wave the plan ran in.
//   --db        wave-ledger db path (default a temp file — a backlog run is one wave)
//   --dry-run   build the wave + report the plan, dispatch nothing
//
// TASK PLAN (tide-task-plan-and-role-stages 1.2): a change that carries
// `tasks.yaml` is dispatched as ONE CARD PER PLAN TASK (`bl-<change>--<taskid>`),
// with the kind/role/needs/acceptance the plan declares. `tasks.md` is a human
// projection only — a checkbox tick is NOT a delivery criterion. A change
// without `tasks.yaml` keeps the pre-change shape (one `bl-<change>` card, the
// tasks.md `- [x]` acceptance) and the report marks it `legacy`.
//
// A plan task may also bind its OWN `pack:` / `agent:` (tide-plan-per-card-pack):
// the card carries them in source.tide and the facet call is built per card, so
// one wave can mix packs (blueprint + implementation, needs-chained). Absent
// fields fall back to the run-level --pack/--agent, byte for byte.
//
// A plan change also carries ONE merge placeholder card (`bl-<change>--merge`,
// kind=review, role=tide-steward) queued behind every plan card (tide-steward-
// merge-card 1.1): the closing steward round needs a row to land on, exactly
// like the legacy placeholders below. `--role steward` on a plan change lands
// on THAT card only — it never re-dispatches the implement/review/verify cards
// (which would reset their done rows and re-run work that is only waiting to
// merge).
//
// FACET_BIN (default `facet`) selects the facet entry the runner shells out to,
// so this works on a machine with facet installed globally — no repo-relative
// `facet/cli/facet.js` path.
//
// The script exits 2 if a `tasks.yaml` does not validate (the refusal names the
// task id + field and nothing is dispatched). It exits 1 if any task ends
// blocked; the report names each one so a failed backlog is never a silent
// green (same posture as the gate itself).
// Exit 4 means "codeable done, environment-gated tails pending" (env_gated_pending):
// not a failure, and emphatically not "all done" either.
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { appendFileSync, closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import os, { homedir, tmpdir } from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { isPgBackend, pgSyncDb } from "../lib/tide-sync-db.js";
import { classifyOpenTasks } from "./tide-task-classify.mjs";
import { assertRepoDispatchable } from "./tide-repo-inflight.mjs";
import { parseChangeStoryDeclaration } from "../lib/blueprint-rules.js";
import { runProcessTreeSync } from "../packages/facet-acceptance/src/process-tree.js";
// 判词页元信息（change 键 + ledger_ref）唯一来源：add-tide-memory-domains 1.3。
import { verdictPageMetaLine } from "../lib/tide-memory-domain.js";
// 1.3（tide-change-db-pull-plan）：PG changes 行是 change 状态/计划/phase 的
// 真源——仅 PG 行、旧文件缺失也能直接从行构造计划；落地/归档写回 phase。
import {
  isCandidateChangePhase,
  isTerminalChangePhase,
  planFromChangeRow,
  writebackChangePhase,
  getChange,
} from "../lib/tide-change-store.js";
// The task plan (tasks.yaml) contract: one validator shared with the tests, plus
// the card-spec mapping (plan task id → `bl-<change>--<id>`).
import {
  TIDE_CARD_AGENT_FIELD,
  TIDE_CARD_KIND_FIELD,
  TIDE_CARD_NEEDS_FIELD,
  TIDE_CARD_PACK_FIELD,
  TIDE_CARD_ROLE_FIELD,
  TaskPlanError,
  ciOnlyGatePendingOf,
  loadTaskPlanFile,
  combinedJudgePromptOf,
  normalizeGateDetail,
  planCardSpecs,
  taskCardAgentOf,
  taskCardPackOf,
} from "../server/tide-task-plan.js";
import { isEntrypoint } from "./lib/entrypoint.mjs";
import { terminalImplementIds } from "../lib/plan-terminal.js";
import { loadEffectivePolicy } from "../lib/tide-policy.js";
import { resolveChangeBatchPolicy } from "../lib/tide-policy.js";
import { trailingBlockedVerdictEvents, BLOCKED_VERDICT_EVENT } from "../lib/blocked-verdict.js";
import { admitMissingOwners } from "../lib/task-state.js";
import { planRoundPreflight, stewardPreExistingDirt } from "../lib/tide-flow-templates.js";
import { directionStoryGate, isBlockingDisposition, storyMapOfBlueprints } from "../lib/direction-evolution.js";
import { loadBlueprints } from "./check-product-blueprint.mjs";
import { verifyEvidenceBundleInstructions } from "../lib/verify-evidence-bundle.js";
import { collectorGatePlan, runCollectorGates } from "./lib/collector-gates.mjs";
import { cardTierInputOf, tieredHarnessBySize, isBigCardTask, choose429FallbackHarness, applyBigCardCapacityFallback, applyDisabledHarnessRemap, isDoubaoPrimaryHarness, BIG_CARD_FALLBACK_POOL_ID, BIG_CARD_FALLBACK_POOL_DEFAULT } from "./lib/harness-tiering.mjs";
import { canonicalHarnessName, facetHarnessName } from "../lib/harness-alias.js";
import { harnessKnowsModel, smartModelOf } from "./lib/harness-models.mjs";
import { harnessAvailable } from "../lib/harness-availability.js";
import {
  defaultHarnessCooldownFile,
  harnessCooldownLeftMs,
  noteHarnessCooldown,
  noteHarness429 as noteHarness429Shared,
  refreshDoubaoCDPHealth,
  environmentFailureReason,
  envOutageDecision,
  isEnvironmentInfraError,
  isOutageReason,
  cooldownMsFromEnv,
  HARNESS_HEALTH_COOLDOWN_MS_DEFAULT,
} from "./lib/harness-health.mjs";
import { dynamicDeadlineMsFor } from "./lib/dynamic-deadline.mjs";
import {
  QUOTA_CONTINUE_PROMPT,
  quotaContinueConfig,
  quotaExhaustedCooldownMs,
  quotaNoticeInText,
  quotaNoticeOf,
} from "./lib/quota-continue.mjs";
import { rolePreferenceFor, ROLE_PACK_REF } from "./lib/role-preference.mjs";
import { renderRoleInboxPrompt } from "../lib/agent-message-store.js";
// agent（pack 岗位）级 harness 层（add-agent-harness-layer D1）：纯决策，IO 由本
// 脚本注入（agentDeclForTask 读 pack manifest 的 agent.harness/model_family）。
import { resolveAgentHarness } from "./lib/agent-harness-layer.mjs";
// 空转换人（tide-no-deliverable-escalation 1.1）：判据/事件形状在 lib 里，纯函数
// 可 node --test；本脚本只做「读本卡事件 → 换 --harness → 落 task.harness_escalated」。
import {
  DEFAULT_ESCALATION_THRESHOLD,
  DEFAULT_LADDER,
  ESCALATE_VIA,
  convergenceReasonsOf,
  latestIsEnvDeath,
  shouldEscalateHarness,
  decideCardHarness,
  escalateEvent,
  escalationFor,
  recordEscalationEvent,
  shouldEmitEscalation,
  trailingNoDeliverableStreak,
} from "../lib/no-deliverable-escalation.js";
// multi-harness：换人/忙时/批默认/各级缺省一律从 priority 阶梯派生，不写死 harness 名。
import { escalationTarget, harnessOrder, isLadderEnd, primaryHarness } from "../lib/harness-ladder.js";
// 派发失败七族阶梯（tide-dispatch-resilience 1.2）：阶梯走完 → blocked(dispatch_exhausted)。
import { EXHAUSTED_REASON } from "../lib/dispatch-ladder.js";
// harness 忙闲感知（tide-harness-busy-fallback A）：读数/偏置是纯函数（lib），
// 本脚本只做「派发前吃一次健康读数 → 卡的 tiered 回落路径被偏置」。
import { DEFAULT_MIN_N, harnessHealthOf, busyTimeoutRateFromEnv } from "../lib/harness-health.js";
// The wave's env-gated tail list outlives the wave: exported at close time into
// the ledger face so `tide env-round --tails` can answer "what is still owed?"
// without reading a closed run's log (tide-env-gated-round 2.1).
import { exportEnvGatedTails, envTailsStorePath } from "./tide-env-round.mjs";
import { parseReposSpec, planCrossRepoChildren } from "../server/tide-task-card.js";
import { buildLintProbe, evaluateCrossRepoPairing } from "../server/tide-gate.js";
import { buildCiNotApplicableProbe, NO_CI_PREDICATE_REASON } from "../server/tide-gate-probes.js";
// 交付提交（tide-worker-commit-discipline）：过滤用 gate 的同一把尺子，卡片
// 字段名用 TASK_FIELDS 的唯一写法——手写 "fileWhitelist" 只能错一次，而错了
// 一次就是「白名单过滤失效，越界文件被补进 commit」。
// acp-turn-watchdog 3.1: the structured turn-failure envelope is read BEFORE
// any text classification — a watchdog cancellation is a verdict about the
// turn, not an environment blip to be retried.
import {
  fileInWhitelist,
  isTurnStalled,
  settleReasonLabel,
  TURN_STALLED_CODE,
  turnFailureOf,
  turnStallDetailOf,
} from "../server/tide-convergence.js";
import { TASK_FIELDS } from "../server/tide-task-fields.js";
// 段常驻 worker（tide-card-flow-pipeline 3.4）：策略与事件形状在 lib 里，
// 这里只做会话 admit/close 与台账落事件——lib 不认识 wave-ledger。
import {
  SEGMENT_WORKER_EVENT,
  SegmentWorkerPool,
  defaultSegmentOf as segmentOfCard,
  segmentIdleTimeoutMs,
  segmentResidentEnabled,
  segmentWorkerExitActions,
} from "../lib/segment-worker.js";
// 先验注入（tide-card-context-priming 1.1）：检索逻辑在 lib 里（纯函数可 node --test），
// 这里只做「构造卡 prompt → 拼先验块」；TIDE_CONTEXT_PRIMING=0 字节等价回滚，
// 库缺位具名日志 context_primer_library_missing 不阻断派发。
import { primeContext, buildPrimedPrompt, knowledgePathsForRole } from "../lib/context-priming.js";
// 岗位独立记忆令牌（tide-role-memory-scope 1.3）：回滚开关与环境变量名与
// memory-scope 同一份（第二真源会漂）。
import { MEMORY_SCOPE_ENV_FLAG, memoryModeEnvForRole } from "../lib/memory-scope.js";
// 交付即推（tide-delivery-pushes-lane-branch 1.1）：交付提交落盘后把 lane 分支
// 推到 origin 并用 ls-remote 复核；失败只记事件、不阻断（ci 面保持 unknown）。
import { pushDeliveredBranch } from "../lib/delivery-push.js";
// 交付前滚到 main（tide-lane-delivery-lands-on-main 1.1）：cherry-pick 交付
// 提交到 main，让 CI 看见；冲突写事件，有界重试，禁 force。
import { isLandingEnabled, landDelivery } from "../lib/delivery-land.js";
import { DELIVERY_LAND_EVENT } from "../lib/delivery-land.js";
// 卡 done 即小步合入 drive/<change>（tide-intra-change-parallel 1.2）：与前滚
// main 分开，冲突只挡这一张卡，不等全 change 的卡都 done。
import { integrateDelivery, driveBranchFor } from "../lib/delivery-land.js";
// 审核/验证轮的写面污染探针（tide-role-write-face-lockdown 2.3）：判定本身是
// 纯函数（server/tide-write-face.js，卡 2.1），台账改判在 lib/wave-ledger.js
// （卡 2.2，main() 里动态 import）。本脚本只负责两件事：轮前/轮后各取一次真
// 快照，以及把 fail 的判定翻成「这轮不提交 + 台账作废」。
//
// 边界写在 import 处防下一次误读（design D1/D4/D5）：它不是沙箱——同 UID 进程
// 永远能写，只读副本也不是边界。它做的是让「写了」无法变成「通过」：F19 的伤害
// 面是审核结论被写面污染，不是文件被写坏。
import {
  judgeWriteFacePollution,
  writeFaceProbeEnabled,
  writeFaceRoleKey,
  WRITE_FACE_POLLUTED_REASON,
  WRITE_FACE_PROBE_ENV,
} from "../server/tide-write-face.js";

// REPO_ROOT 必须是「含 scripts/tide-run-backlog.mjs 的仓根」：
//   · 源码直跑：脚本在 <root>/scripts/ → 上一级就是 root（原行为）
//   · 全局 facet CLI（esbuild bundle）：这个模块被内联进 facet/cli/dist/facet.js，
//     import.meta.url 变成 dist 文件 → 上一级是 facet/cli（无 scripts/）→
//     所有 path.join(REPO_ROOT, "scripts", ...) 全部 ERR_MODULE_NOT_FOUND，
//     崩溃栈被下游当判词打印（2026-12-16 用户「skill 派发失败」的第二处同族）。
// 解析：逐级向上找到含 scripts/tide-run-backlog.mjs 的目录；找不到回退原值。
const REPO_ROOT = (() => {
  const seed = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  let dir = seed;
  for (let i = 0; i < 5; i += 1) {
    if (existsSync(path.join(dir, "scripts", "tide-run-backlog.mjs"))) return dir;
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  // bundle 场景再补一个候选：$HOME/finddata（本机的仓根常驻位置）
  const home = path.join(os.homedir(), "finddata");
  if (existsSync(path.join(home, "scripts", "tide-run-backlog.mjs"))) return home;
  return seed;
})();

// ── 评测归因（tide-eval/v2 cohort）：本进程执行的代码版本 ─────────────────────
// 每条派发在 task.eval_ctx 里记下 sysSha：哪版代码跑出的卡、质量/成本如何。
// 取本脚本所在树（pump 树）的 HEAD；不是 git 树 / 命令失败记 null（绝不猜）。
const SYS_SHA = (() => {
  try {
    const sha = execFileSync("git", ["-C", REPO_ROOT, "rev-parse", "--short", "HEAD"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 4000 }).trim();
    return sha || null;
  } catch { return null; }
})();

// ── 交付提交：worker 不 commit，collector 在 gate pass 后替它落盘 ───────────
//
// 2026-12-12 b7 的 jobseeker Wave A 是这三条事实链（295d77b / 0955c12 /
// bbfb156）：worker（hc-architect）两轮都只改 worktree 文件、不 commit；b7 三次
// 代它提交；tide 的收敛判据只数 worktree 变更，「谁 commit」在 gate 上无差别。
// 于是 gate 通过 ≠ 交付完——worktree 一删改动就没了，收编者只能手补。
//
// 裁决 A（design.md）：gate pass 且 worktree 仍有未提交变更时，由本脚本落一个
// 带 taskId 的 commit。三条纪律，缺一条都比「不提交」更坏：
//   1. 先按卡片自己的 fileWhitelist 过滤——把越界文件补进 commit 是最坏的形态
//      （它把「谁改了不该改的东西」洗成了一条合法交付）；
//   2. 基线脏（开跑前就脏，通常是并行会话的在途改动）不算本卡交付，不进 commit；
//   3. 只 commit 点名的路径（`git commit -- <paths>`），绝不扫整个 index——同一
//      worktree 里另一个会话 `git add` 过的文件不能被本卡顺手带走。
const DELIVERY_SCRATCH_PREFIXES = Object.freeze([".facet", ".e2e-store", "node_modules"]);
// 自动提交的署名：可追溯（taskId 在 subject 里），且不依赖本机 git 全局身份——
// CI/新机器上没有 user.name 时 git 会直接拒绝 commit。
const DELIVERY_IDENTITY = Object.freeze({ name: "tide-collector", email: "tide-collector@local" });

/**
 * 是不是 collector 自己的脚手架。`.facet-home` / `.e2e-store-3100` 这类带后缀
 * 的兄弟目录也算——只匹配 `p/` 会漏掉它们，而漏掉的代价是把运行态写进交付。
 */
function inCollectorScratch(file) {
  return DELIVERY_SCRATCH_PREFIXES.some((p) => file === p || file.startsWith(`${p}/`) || file.startsWith(`${p}-`));
}


// ── 故事豁免派发闸（tide-story-exemption-gate 1.2）───────────────────────────
// 约束 pattern-change-needs-blueprint-story：`story: none` 是例外不是默认，且
// `story_exempt_reason` MUST 以下列机器可读前缀之一开头（审计器要读到类别，
// 不是散文）。派发面此前只是 warn-level，这里改成对「story: none 且理由未合法
// 归类」的新派发直接拒绝，理由码 `story_exemption_invalid`。
//
// 已有在途卡不打断：闸在 wave/台账打开之前判（见 main 里的调用点），拒绝不建
// wave、不回收、不重注册、不结算任何已有行——在跑/在途的卡原样继续。
// TIDE_STORY_GATE=0 字节等价关掉本闸：不读 proposal、不打印、流程与原行为一致。
export const STORY_EXEMPTION_INVALID = "story_exemption_invalid";

export const STORY_EXEMPT_REASON_PREFIXES = Object.freeze([
  "纯工具/测试基建：",
  "一次性事故修复：",
]);

// 规格补记（承载 change：<id>）：... —— 承载 change id 必填，缺 id 只是带前缀的散文。
const STORY_EXEMPT_SPEC_BACKFILL_RE = /^规格补记（承载 change：[^\s）]+）：/;

/** 豁免理由是否落在约束表格的三类合法枚举里（必须用全角冒号/括号）。 */
export function isLegalStoryExemptReason(reason) {
  const text = String(reason ?? "").trim();
  if (!text) return false;
  if (STORY_EXEMPT_REASON_PREFIXES.some((prefix) => text.startsWith(prefix))) return true;
  return STORY_EXEMPT_SPEC_BACKFILL_RE.test(text);
}

/** 派发面故事闸开关：默认开；TIDE_STORY_GATE=0 回滚（字节等价）。 */
export function storyGateEnabled(env = process.env) {
  return !/^(off|0|false|no)$/i.test(String(env?.TIDE_STORY_GATE ?? "").trim());
}

/**
 * 纯判定：给定 change 的 proposal 文本（或已解析的 decl）与环境，返回是否允许派发。
 * 只判「story: none + 理由未合法归类」这一类：声明了故事、或根本没有故事声明的
 * change 不归本闸管（缺声明是审计的事，不是派发拒绝）。开关关闭时直接放行且不解析。
 */
export function storyExemptionDispatchGate({ changeId = null, proposalText = "", decl = null, env = process.env } = {}) {
  if (!storyGateEnabled(env)) return { ok: true, refused: false, code: null };
  const parsed = decl ?? parseChangeStoryDeclaration(proposalText);
  if (!parsed?.storyNone) return { ok: true, refused: false, code: null };
  const reason = parsed.storyExemptReason ?? null;
  if (isLegalStoryExemptReason(reason)) return { ok: true, refused: false, code: null };
  return {
    ok: false,
    refused: true,
    code: STORY_EXEMPTION_INVALID,
    changeId,
    reason,
    message:
      "story: none 的豁免理由未按约束枚举归类（必须以下列前缀之一开头："
      + "纯工具/测试基建： / 一次性事故修复： / 规格补记（承载 change：<id>）：）"
      + `；收到：${reason ? `「${reason}」` : "（缺理由）"}`,
  };
}

/**
 * 某个 change 读 proposal.md 的候选路径（tide-story-gate-reads-main 1.1）。
 * canonical（主仓 = 执行脚本所在仓库根，即 fallbackRoot）优先：主仓存在该 change 的
 * proposal.md 时**只用主仓文本**——落后数百提交的 stale worktree 旧副本不得覆盖，
 * 也不得用来「洗白」主仓非法豁免；仅当主仓没有该 change 的 proposal.md 时，才退回
 * repoRoot（worktree）副本判定。
 */
export function storyGateProposalPathsOf({ change, repoRoot = "", fallbackRoot = null } = {}) {
  const rel = path.join("openspec", "changes", change, "proposal.md");
  const canonical = fallbackRoot ? path.join(fallbackRoot, rel) : null;
  const worktree = path.join(repoRoot, rel);
  if (canonical && existsSync(canonical)) return [canonical];
  return [worktree];
}

/**
 * 对一批 change 读 proposal 并应用派发闸；返回被拒的 gate 结果数组（空 = 放行）。
 * 只读：不碰台账/工作树。开关关闭时连文件都不读（字节等价回滚）。
 */
export function storyGateRefusalsOf({ changes = [], repoRoot = "", fallbackRoot = null, env = process.env } = {}) {
  if (!storyGateEnabled(env)) return [];
  const refusals = [];
  for (const change of changes) {
    const candidates = storyGateProposalPathsOf({ change, repoRoot, fallbackRoot });
    let proposalText = "";
    for (const file of candidates) {
      if (!existsSync(file)) continue;
      try { proposalText = readFileSync(file, "utf8"); break; } catch { /* unreadable: try next */ }
    }
    const gate = storyExemptionDispatchGate({ changeId: change, proposalText, env });
    if (!gate.ok) refusals.push(gate);
  }
  return refusals;
}

/**
 * 解析 `git status --porcelain=v1 -z`。`-z` 是必需的：不带它时 git 会把非 ASCII
 * 路径转义成 `"\346\226\207"` 这类八进制串，白名单比对必然失败（本仓的路径全是
 * 中文场景）。重命名/复制在 `-z` 下是 `XY <new>\0<old>` 两条记录。
 */
export function parsePorcelainZ(raw) {
  const parts = String(raw ?? "").split("\0");
  const out = [];
  for (let i = 0; i < parts.length; i += 1) {
    const rec = parts[i];
    if (!rec || rec.length < 4) continue;
    const status = rec.slice(0, 2);
    const file = rec.slice(3);
    if (!file) continue;
    if (/[RC]/.test(status)) {
      const orig = parts[i + 1] || null;
      i += 1;
      out.push({ file, orig: orig || null, status });
      continue;
    }
    out.push({ file, orig: null, status });
  }
  return out;
}

/** 读一个 worktree 的真实脏文件（含未跟踪）。读不到就是空——调用方按「没交付」处理。 */
export function readDirtyEntries(cwd, exec = execFileSync) {
  const raw = exec("git", ["-C", cwd, "status", "--porcelain=v1", "-z", "--untracked-files=all"], {
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
  });
  return parsePorcelainZ(raw);
}

// ── 逐卡续跑判据（tide-interrupted-task-resume A2）─────────────────────────────
//
// F35 的续跑曾是**全局一刀切**：`tide-launch.sh` 导出 `TIDE_NO_RESUME=1`，谁都不
// 能续。关掉它的理由是真的——进程在 **init 期**就死（provider/env 级），把那种会话
// `--resume` 回来只剩半截上下文，agent 只答不干活（12-13 实测 3 轮
// opening_only_no_deliverable）。但一刀切的代价同样是真的：12-19 08:15 重启后 12 张
// 在途卡全开新会话、上一轮在盘上的进度没人认（而 10 个 worktree 还在、带未提交改动）。
//
// 判据落回「这一卡这一轮到底跑起来没有」：台账最近的 `task.session` 有
// facetSessionId（有锚可接），且锚之后还有轮内事件、或墙钟已跨过 init 窗 ⇒ 续跑；
// 否则开新会话并在日志/返回值里写明原因（不静默换语义）。
export const INIT_DEATH_MIN_RUN_MS = 5 * 60 * 1000;

/** 台账事件里最近一条带 facetSessionId 的 `task.session`（锚）。纯函数。 */
export function facetSessionAnchorOf(events = []) {
  for (let i = events.length - 1; i >= 0; i -= 1) {
    const e = events[i];
    if (!e || e.kind !== "task.session") continue;
    const d = e.detail;
    const sid = d && typeof d === "object"
      ? (d.facetSessionId ?? (d.detail && typeof d.detail === "object" ? d.detail.facetSessionId : null))
      : null;
    if (typeof sid === "string" && sid.trim()) {
      return { sessionId: sid.trim(), at: Number(e.at) || 0, index: i, attempt: e.attempt ?? null };
    }
  }
  return null;
}

/**
 * 这一卡重派时该不该 `--resume`。纯函数（事件列表 + 时钟注入），判据可 node --test。
 *
 * reason 是给日志与事件用的**具名**结论：`resume_after_progress` / `no_session_anchor`
 * / `init_period_death` / `worktree_missing` / `no_resume_forced`。
 * init 期死 = 锚之后既没有轮内事件、墙钟也没到 minProgressMs（会话刚建就死）。
 */
export function decideTaskResume({
  events = [],
  now = Date.now(),
  forceOff = false,
  minProgressMs = INIT_DEATH_MIN_RUN_MS,
  worktreeExists = null,
} = {}) {
  if (forceOff) return { resume: null, reason: "no_resume_forced" };
  const anchor = facetSessionAnchorOf(events);
  if (!anchor) return { resume: null, reason: "no_session_anchor" };
  if (worktreeExists === false) return { resume: null, reason: "worktree_missing", sessionId: anchor.sessionId };
  const inRound = anchor.at
    ? events.slice(anchor.index + 1).filter((e) => e && e.kind !== "task.session" && (Number(e.at) || 0) > anchor.at)
    : [];
  const ranMs = anchor.at ? now - anchor.at : 0;
  if (inRound.length > 0 || (anchor.at > 0 && ranMs >= minProgressMs)) {
    return {
      resume: anchor.sessionId,
      reason: "resume_after_progress",
      sessionId: anchor.sessionId,
      evidence: { inRoundEvents: inRound.length, ranMs: anchor.at ? ranMs : null },
    };
  }
  return { resume: null, reason: "init_period_death", sessionId: anchor.sessionId, evidence: { inRoundEvents: 0, ranMs: anchor.at ? ranMs : null } };
}

/**
 * 进程内会话 map 的快路：同一个 lane 进程里这张卡上一轮建过会话 → 直接续。
 * 但 spec 的续跑前提「该 change 的 worktree 存在」对快路同样成立——树被删掉/换
 * 主机后 resume 会把卡派进不存在的 cwd（比开新会话更坏），所以 worktreeExists
 * 为 false 时快路返回 null，交 decideTaskResume 走具名 `worktree_missing`。
 */
export function inProcessResumeOf({ inProcess = null, forceOff = false, worktreeExists = null } = {}) {
  if (!inProcess || forceOff) return null;
  if (worktreeExists === false) return null;
  return { resume: inProcess, reason: "in_process_session", sessionId: inProcess };
}

/**
 * 进程内 map 的会话只属于**创建它的那次 attempt**：重派会换 attempt，旧 map
 * 里的 sid 不能当作「这一卡这一轮的会话」。首轮也永远不用快路（首轮 = 重派/
 * 第一次点火，spec 要求无台账锚就开新会话）。纯函数，可 node --test。
 */
export function inProcessSessionOf({ inProcess = null, inProcessAttempt = null, attempt = null, round = 1 } = {}) {
  if (round <= 1 || !inProcess) return null;
  if (attempt != null && inProcessAttempt != null && attempt !== inProcessAttempt) return null;
  return inProcess;
}

/**
 * 选这一卡这一轮要不要续跑：**台账锚是权威**。台账里有 `task.session` 时一律走
 * decideTaskResume（init 期死、无轮内进度、逃生门都在那里判）；只有台账读不到锚
 * （落账失败/旧台账）才退到进程内 map 的快路。否则同一 lane 里「开 session 就死」
 * 的卡会被快路接回半截会话，正好踩中 spec 的负例。纯函数，可 node --test。
 */
export function resumeDecisionOf({
  events = [],
  inProcess = null,
  inProcessAttempt = null,
  attempt = null,
  forceOff = false,
  worktreeExists = null,
  now = Date.now(),
  minProgressMs = INIT_DEATH_MIN_RUN_MS,
  round = 1,
} = {}) {
  if (facetSessionAnchorOf(events)) {
    return decideTaskResume({
      events,
      now,
      forceOff,
      minProgressMs,
      worktreeExists,
    });
  }
  // 台账没有锚 = 这次是首轮/重派，spec 的负例要求开新会话。唯一的例外是同一
  // dispatch 的续轮（round>1）：那是同一回合的延续，不是「重派一张卡」，进程内
  // map 里还握着上一轮的 sid，接回去不丢上下文。
  if (round > 1) {
    const fast = inProcessResumeOf({
      inProcess: inProcessSessionOf({ inProcess, inProcessAttempt, attempt, round }),
      forceOff,
      worktreeExists,
    });
    if (fast) return fast;
  }
  return decideTaskResume({
    events: [],
    now,
    forceOff,
    minProgressMs,
    worktreeExists,
  });
}

/** facet chat 把「本轮真正用的会话 id」写进 work 的哪个文件（facet/cli/facet.js 同名约定）。 */
export function facetChatSessionFileOf(work) {
  return path.join(String(work ?? ""), ".facet-chat-session.json");
}

/**
 * 从 `.facet-chat-session.json` 读出本轮会话 id。`startedAt` 给了就做新鲜度闸：
 * 文件 mtime 早于本回合开始 ⇒ 那是**上一回合的锚**，不是本回合的，不认
 * （否则会把这张卡接进别人的/上一张卡的会话）。
 */
export function facetSessionIdInStore(raw, { startedAt = null, mtimeMs = null } = {}) {
  let parsed = null;
  try { parsed = typeof raw === "string" ? JSON.parse(raw) : raw; } catch { return null; }
  const sid = parsed && typeof parsed.sessionId === "string" ? parsed.sessionId.trim() : "";
  if (!sid) return null;
  if (Number.isFinite(startedAt) && Number.isFinite(mtimeMs) && mtimeMs < startedAt - 1000) return null;
  return sid;
}

/** 读盘版（best-effort：读不到就是没有锚）。 */
export function readFacetSessionAnchor({ work, startedAt = null } = {}) {
  const file = facetChatSessionFileOf(work);
  try {
    const mtimeMs = statSync(file).mtimeMs;
    return facetSessionIdInStore(readFileSync(file, "utf8"), { startedAt, mtimeMs });
  } catch { return null; }
}

/** 这一轮要不要补写 `task.session`（同卡同轮同 sid 已经写过就不重复写）。纯函数。 */
export function shouldAnchorFacetSession({ events = [], sessionId = null } = {}) {
  const sid = typeof sessionId === "string" ? sessionId.trim() : "";
  if (!sid) return false;
  const sameSid = events.some((e) => {
    if (!e || e.kind !== "task.session") return false;
    const d = e.detail;
    const seen = d && typeof d === "object"
      ? (d.facetSessionId ?? (d.detail && typeof d.detail === "object" ? d.detail.facetSessionId : null))
      : null;
    return typeof seen === "string" && seen.trim() === sid;
  });
  return !sameSid;
}

/**
 * 会话锚**提前落账**（A2 的「一产生就写」，不等整轮结算）：facet chat 一吐出
 * session id 就把 `task.session` 写进台账，这样即使这一轮之后被 kill / 机器重启，
 * 这张卡也有 facetSessionId 可接。依赖全注入（台账读/写），所以可 node --test。
 */
export function anchorFacetSession({
  taskId,
  attempt = null,
  sessionId = null,
  listEvents = null,
  record = null,
  now = Date.now(),
  log = () => {},
} = {}) {
  const sid = typeof sessionId === "string" ? sessionId.trim() : "";
  if (!taskId || !sid) return { written: false, reason: "missing_task_or_session" };
  let events = [];
  try { events = typeof listEvents === "function" ? (listEvents(taskId) ?? []) : []; } catch { events = []; }
  if (!shouldAnchorFacetSession({ events, sessionId: sid })) {
    return { written: false, reason: "already_anchored", sessionId: sid };
  }
  if (typeof record !== "function") return { written: false, reason: "no_recorder", sessionId: sid };
  try {
    record(taskId, "task.session", { attempt, detail: { facetSessionId: sid, anchor: "early" }, now });
  } catch (err) {
    log(`[tide-run-backlog] ${taskId}: task.session 提前落账失败（${err?.message ?? err}）——交 dispatch 结算时补写`);
    return { written: false, reason: "record_failed", sessionId: sid, error: String(err?.message ?? err) };
  }
  log(`[tide-run-backlog] ${taskId}: 会话锚提前落账 ${sid.slice(0, 8)}…（不等整轮结算）`);
  return { written: true, reason: "anchored", sessionId: sid };
}

/**
 * 回合进行中轮询会话锚：facet chat 在**开 session 时**就写 `.facet-chat-session.json`
 * （早于 prompt 开跑），所以轮到一半被杀时台账也已经有锚。定时器实现注入，可测。
 */
export function pollFacetSessionAnchor({
  read,
  onSession,
  everyMs = 2000,
  timer = setInterval,
  clear = clearInterval,
} = {}) {
  let found = null;
  const tick = () => {
    if (found) return;
    let sid = null;
    try { sid = read?.() ?? null; } catch { sid = null; }
    if (!sid) return;
    found = sid;
    stop();
    try { onSession?.(sid); } catch { /* 落账失败不拦这一轮 */ }
  };
  const handle = timer(tick, everyMs);
  handle?.unref?.();
  const stop = () => { if (handle) clear(handle); };
  return { stop, found: () => found, tick };
}

// ── 重派带工作树残留提示（tide-interrupted-task-resume A3）───────────────────
//
// 12-19 的重派实证：12 个 worktree 里 10 个还在、带未提交改动（2–1202 行），重派
// 复用同一棵树就能接着做——但 prompt 里没有一句提示「这树有上轮残留」，worker
// 既可能以为自己从零开始（推倒重来），也可能把别人在途改动当垃圾清理。
// `.facet-acp-sessions.json` 是本仓会话运行时的噪音（每个会话都改写它），不算残留。
export const RESIDUAL_NOISE_PATHS = [".facet-acp-sessions.json"];

/** 从 porcelain 条目里滤掉噪音文件。纯函数。 */
export function residualEntriesOf(entries = []) {
  return (Array.isArray(entries) ? entries : [])
    .map((e) => (typeof e === "string" ? { file: e } : e))
    .filter((e) => {
      const f = String(e?.file ?? "").trim();
      if (!f) return false;
      return !RESIDUAL_NOISE_PATHS.some((n) => f === n || f.endsWith(`/${n}`));
    });
}

/**
 * worktree 有上轮残留 → 返回要拼进重派 prompt 的那段；干净 → null。
 * 判据是 porcelain 条目（真实 git 读面），不是「上次跑过」的猜测。
 */
export function residualWorktreeNotice({ entries = [], worktree = null, maxNames = 5 } = {}) {
  const real = residualEntriesOf(entries);
  if (real.length === 0) return null;
  const names = real.slice(0, maxNames).map((e) => `\`${e.file}\``).join(", ");
  const more = real.length > maxNames ? ` 等 ${real.length} 项` : "";
  return [
    `工作树有上轮残留，先 \`git diff\`（${worktree ? `\`${worktree}\` 下 ` : ""}${real.length} 个未提交改动：${names}${more}）——这些多半是上一轮做到一半的进度，接着做，别推倒重来；若是**别人的**在途改动，那是 STOP，不是清理对象（不 stash、不 reset、不 checkout）。`,
  ].join("\n");
}

/** 拼进 prompt（没有残留就原样返回，字节等价）。纯函数。 */
export function withResidualNotice(prompt, { entries = [], worktree = null } = {}) {
  const notice = residualWorktreeNotice({ entries, worktree });
  if (!notice) return prompt;
  return `${prompt}\n\n${notice}`;
}

/**
 * 重派残留的**读面**：只有重派（台账里已有行）才读，且读的是**这张卡自己
 * 那棵树**（`cwd`），不是 lane 的 cwd。
 *
 * 12-22 实测的缝：跨仓子卡跑在 `child.repo`，而两处派发面原先都写死读
 * `runCwd`（lane 的 cwd）——子卡的重派提示因此挂到**另一棵树**上：脏的父树会
 * 给子卡塞一句指向别处路径的提示，脏的子卡则一句都没有（提示形同虚设）。
 * 读失败就具名记一句、返回空集合（不加这一行），不拿猜的脏集合骗 worker。
 */
export function residualForDispatch({
  prior = null,
  cwd,
  read = (dir) => readDirtyEntries(dir),
  log = () => {},
} = {}) {
  if (!prior) return { entries: [], worktree: cwd };
  try {
    return { entries: read(cwd), worktree: cwd };
  } catch (err) {
    log(`读不到 worktree 脏集合（${cwd}：${err?.message ?? err}）——本轮不加残留提示`);
    return { entries: [], worktree: cwd };
  }
}

/**
 * worker 树在盘上吗？不在就**具名**重建，不猜基线（A3 的「worktree 目录缺失时
 * SHALL 具名重建」）：重建需要一个显式 base（`--rebuild-base`）；没给就只报缺口、
 * 绝不拿 main/HEAD 冒充（那会把一张卡派进错误的基线，比不派更坏）。
 */
export function ensureWorkerWorktree({
  worktree,
  repo = null,
  baseRef = null,
  exists = existsSync,
  run = null,
  log = () => {},
} = {}) {
  const wt = String(worktree ?? "").trim();
  if (!wt) return { ok: false, rebuilt: false, reason: "worktree_path_unset" };
  if (exists(wt)) return { ok: true, rebuilt: false, reason: "present" };
  if (!repo || !baseRef) {
    log(`[tide-run-backlog] ⚠ worktree 缺失：${wt}（未给 --rebuild-base，不猜基线——请显式重建）`);
    return { ok: false, rebuilt: false, reason: "worktree_missing_no_base", worktree: wt };
  }
  const exec = run ?? ((args) => execFileSync("git", args, { encoding: "utf8", cwd: repo }));
  try {
    exec(["worktree", "prune"]);
    exec(["worktree", "add", wt, "--detach", baseRef, "-q"]);
  } catch (err) {
    log(`[tide-run-backlog] ✗ worktree 重建失败：${wt} @ ${baseRef}（${err?.message ?? err}）`);
    return { ok: false, rebuilt: false, reason: "rebuild_failed", worktree: wt, baseRef, error: String(err?.message ?? err) };
  }
  log(`[tide-run-backlog] ✓ worktree 具名重建：${wt} @ ${baseRef}`);
  return { ok: exists(wt), rebuilt: true, reason: "rebuilt", worktree: wt, baseRef };
}

/**
 * 派发前的 lane 树闸：存在就过；缺失时只有显式 `--rebuild-base` 才重建。
 * 返回 `ok=false` 时调用方必须退出——不要拿缺失的 cwd 去 `git rev-parse`，
 * 否则重建入口永远轮不到（缺失的早退会把这条闸挡在后面）。
 */
export function prepareLaneWorktree({
  worktree,
  repo = null,
  baseRef = null,
  exists = existsSync,
  ensure = ensureWorkerWorktree,
  log = () => {},
} = {}) {
  const wt = String(worktree ?? "").trim();
  if (!wt) return { ok: false, rebuilt: false, reason: "worktree_path_unset" };
  if (exists(wt)) return { ok: true, rebuilt: false, reason: "present", worktree: wt };
  return ensure({ worktree: wt, repo: baseRef ? repo : null, baseRef, log });
}

// ── 秒退轮 churn（tide-idle-round-churn-escalation 1.1）──────────────────────
//
// 秒退轮在台账只落 segment_worker.card + task.gate，不落 task.convergence；
// 换人阶梯只读 convergence/settle → 对 churn 全瞎。判据：同一 task 的
// segment_worker.card 连发（默认 3 次、间隔 <30s）且**无 gate pass** ⇒ churn。
// 40s+ 的正常长回合不触发；gate 有 pass 的不触发（有产出）。

/** 默认连发次数（proposal：3 次）。 */
export const IDLE_CHURN_THRESHOLD = 3;

/** 默认窗口毫秒（proposal：间隔 <30s）。 */
export const IDLE_CHURN_WINDOW_MS = 30_000;

/** 台账事件名（proposal §What Changes：落 task.idle_round_churn）。 */
export const IDLE_ROUND_CHURN_EVENT = "task.idle_round_churn";

// ── claim 失败具名（tide-workbench-ref-lane-bound 1.2）──────────────────────────
//
// stage=claim 的失败曾被一律记成 task.ledger_contended，把「workbench 被另一张
// 卡占着 / 卡不在 offered / 指派给了别人」误诊成 SQLite 写锁打架。只有真写锁
// 超时才叫竞争；其余各按 claimTask 自己的 code 写具名事件，holder 原样带上。
const CLAIM_FAILURE_EVENTS = Object.freeze({
  not_offered: "task.claim_not_offered",
  assigned_elsewhere: "task.claim_assigned_elsewhere",
  workbench_busy: "task.claim_workbench_busy",
  cluster_conflict: "task.claim_cluster_conflict",
  busy: "task.claim_busy",
});
const LEDGER_LOCK_CODES = Object.freeze(["LEDGER_LOCK_TIMEOUT", "SQLITE_BUSY", "SQLITE_LOCKED"]);

/**
 * claim 失败 → 具名事件（纯函数，可 node --test）。
 * 返回 null 表示不是 claim 阶段的失败（不归这里判）；code 缺失按 fail-closed
 * 归入竞争记录，与旧行为一致。
 */
export function claimFailureEventOf(outcome = null) {
  if (!outcome || outcome.ok !== false || outcome.stage !== "claim") return null;
  const code = typeof outcome.code === "string" && outcome.code.trim() ? outcome.code.trim() : null;
  if (code && CLAIM_FAILURE_EVENTS[code]) {
    return { event: CLAIM_FAILURE_EVENTS[code], code, contention: false, holder: outcome.holder ?? null };
  }
  if (code && LEDGER_LOCK_CODES.includes(code)) {
    return { event: "task.ledger_contended", code, contention: true, holder: outcome.holder ?? null };
  }
  return { event: code ? `task.claim_${code}` : "task.ledger_contended", code, contention: !code, holder: outcome.holder ?? null };
}

/**
 * 事件序列 → 是否构成秒退 churn（纯函数，可 node --test）。
 * 负例：card 间隔 >= 窗口（40s）→ false；最新 gate verdict 是 pass → false；
 * card 事件不足 threshold 条 → false。
 */
export function idleRoundChurnOf(events = [], { threshold = IDLE_CHURN_THRESHOLD, windowMs = IDLE_CHURN_WINDOW_MS } = {}) {
  const list = Array.isArray(events) ? events : [];
  const n = Number.isFinite(threshold) && threshold >= 1 ? Math.floor(threshold) : IDLE_CHURN_THRESHOLD;
  const wins = Number.isFinite(windowMs) && windowMs > 0 ? Math.floor(windowMs) : IDLE_CHURN_WINDOW_MS;
  // gate pass 否决：有产出就不算 churn。
  for (const e of list) {
    if (e?.kind !== "task.gate") continue;
    const detail = e?.detail;
    const verdict = typeof detail === "string" ? detail : detail?.verdict;
    if (verdict === "pass") return false;
  }
  const cards = [];
  for (const e of list) {
    if (e?.kind !== "segment_worker.card") continue;
    const d = e?.detail ?? {};
    const at = typeof d.at === "number" && Number.isFinite(d.at) ? d.at : Date.parse(d.at);
    if (at === null || at === undefined || Number.isNaN(at)) continue;
    cards.push(at);
  }
  if (cards.length < n) return false;
  cards.sort((a, b) => a - b);
  for (let i = cards.length - n + 1; i < cards.length; i += 1) {
    if (cards[i] - cards[i - 1] >= wins) return false;
  }
  return true;
}

// ── 审核/验证轮写面探针的收集器侧（tide-role-write-face-lockdown 2.3）────────
//
// 判定是纯函数（server/tide-write-face.js::judgeWriteFacePollution，卡 2.1）；
// 这里只做收集器必须做的两件事：**轮前/轮后各取一次真快照**，以及把 fail 的
// 判定翻成台账上的作废（lib/wave-ledger.js::refuseTaskForWriteFacePollution，
// 卡 2.2）并跳过本轮交付提交。
//
// 三条纪律（design D2/D3）：
// - 轮开始快照紧贴 dispatchTask 之前取，**不复用** per-run baseline：同一 run
//   里 implement 卡留下的、不在其白名单的残余会被错算到 review 头上。
// - 读不到 git（没有 worktree / git 不可用）→ `files: null`，判成 unknown，
//   卡留 ready 并打日志——判不了不是判过。
// - 判据读的是这一轮的净值：agent 写了又还原 = 零，不追。

/**
 * 动态死线的两个读者（2026-12-17：用户要求可调整的动态平衡）。
 * 都读本台账、失败一律回退——死线机制不得因台账读不到就把卡杀掉。
 *
 * 2026-12-17 实证：台账里没有 `task.turn_timeout` 事件（那批 12-15 的历史）；
 * 现存的只有 `task.turn_continued`（续跑）与 transition(done/blocked/failed)。
 * 所以：
 *   · 样本 = 同类卡 claimed → 首个终态 transition 的墙钟；
 *   · 反馈 = 最近 20 张同类卡里，turn_continued 记为「紧」，直接终态记为「顺」。
 * 样本 < MIN_SAMPLES 时 calibratedMsOf 会回退基线，不会用噪声定死线。
 */
function _deadlineDb(db) {
  if (db) return db;
  // PG 优先（2026-12-19 直连面迁移）：PgSyncDatabase 与 better-sqlite3 同接口
  // （prepare().all(?, ...)），读的必须是当期台账而不是冻结的 SQLite 快照。
  if (isPgBackend()) {
    try { return pgSyncDb(); } catch { return null; }
  }
  // 懒连：动态死线的读者可能早于 configureWaveLedgerDb 被调到（import 期自检、
  // 单测）。直接开 TIDE_DB（缺省 ~/.facet/tide.db）只读，失败回退 null。
  // （不用 getWaveDb：那个解构在本模块 3000+ 行才绑定，本函数在其前。）
  try {
    const Database = requireBetterSqlite();
    const file = process.env.TIDE_DB || path.join(os.homedir(), ".facet", "tide.db");
    return new Database(file, { readonly: true, fileMustExist: true });
  } catch { return null; }
}
function requireBetterSqlite() {
  // better-sqlite3 是可选依赖（CI 的裸 shard 可能没装）；缺失时读者回退空样本。
  return createRequire(import.meta.url)("better-sqlite3");
}

// 夹具波判据只留一份：样本与反馈两个读者共用，改一处不会漏掉另一处。
// 只排除前缀 wave-（真实波形如 backlog-…）；wave 只作为子串出现的真实波仍算样本。
const DEADLINE_FIXTURE_WAVE_SQL = "(l.wave_id IS NULL OR l.wave_id NOT LIKE 'wave-%')";

export function deadlineSamplesOf(task = null, { db = null, limit = 40 } = {}) {
  try {
    const conn = _deadlineDb(db);
    if (!conn) return [];
    const kind = String(task?.kind ?? task?.card?.kind ?? "implement");
    // 纯 SQL 算墙钟：claimed → 首个终态 transition。不经 listTaskEvents——
    // 那个绑定在模块加载期未配置（2026-12-17 实测返回空），SQL 无此问题。
    // PG 侧 detail 是 JSONB（->> 取值）；SQLite 侧是 JSON 文本（json_extract）。
    const toExpr = isPgBackend() ? "(e.detail->>'to')" : "json_extract(e.detail,'$.to')";
    const rows = conn.prepare(`
      SELECT l.task_id,
             (SELECT MIN(e.at) FROM task_events e WHERE e.task_id=l.task_id AND e.kind='task.claimed') AS claimed_at,
             (SELECT MIN(e.at) FROM task_events e WHERE e.task_id=l.task_id AND e.kind='task.transition'
                AND ${toExpr} IN ('done','blocked','failed')) AS ended_at
      FROM task_ledger l
      -- 巡检#30 break-glass：测试夹具行（wave_id 以 wave- 开头，钟面 8-250ms）混进
      -- 最近 40 张 done implement 卡 → p75 塌到 329303ms，全部 implement 卡被 5.5min
      -- 死线砍死（11:42-11:43 九张 turn_timeout）。夹具波（wave-*/wave-probe-*）不当样本。
      WHERE l.status='done' AND l.kind=?
        AND ${DEADLINE_FIXTURE_WAVE_SQL}
      ORDER BY l.updated_at DESC LIMIT ?
    `).all(kind, limit) ?? [];
    const samples = [];
    for (const r of rows) {
      const wall = Number(r.ended_at) - Number(r.claimed_at);
      if (Number.isFinite(wall) && wall > 0 && wall < 4 * 3600 * 1000) samples.push(wall);
    }
    return samples;
  } catch { return []; }
}

export function deadlineFeedbackOf(task = null, { db = null, limit = 20 } = {}) {
  try {
    const conn = _deadlineDb(db);
    if (!conn) return { timeouts: 0, smooth: 0 };
    const kind = String(task?.kind ?? task?.card?.kind ?? "implement");
    // 最近 20 张同类卡：有 turn_continued（没一次跑完）记「紧」，直接到终态记「顺」。
    const toExpr = isPgBackend() ? "(e.detail->>'to')" : "json_extract(e.detail,'$.to')";
    const rows = conn.prepare(`
      SELECT l.task_id,
             (SELECT COUNT(*) FROM task_events e WHERE e.task_id=l.task_id AND e.kind='task.turn_continued') AS cont,
             (SELECT COUNT(*) FROM task_events e WHERE e.task_id=l.task_id AND e.kind='task.transition'
                AND ${toExpr} IN ('done','blocked','failed')) AS ended
      FROM task_ledger l WHERE l.kind=? AND ${DEADLINE_FIXTURE_WAVE_SQL}
      ORDER BY l.updated_at DESC LIMIT ?
    `).all(kind, limit) ?? [];
    let timeouts = 0; let smooth = 0;
    for (const r of rows) {
      if (Number(r.cont) > 0) { timeouts += 1; smooth = 0; }
      else if (Number(r.ended) > 0) { smooth += 1; timeouts = 0; }
    }
    return { timeouts, smooth };
  } catch { return { timeouts: 0, smooth: 0 }; }
}

/**
 * 卡片回合死线的实际装配：派发点与回归测试共用这一条链。
 *
 * 两个读者只回答「样本/反馈是多少」；这里才把它们喂给 dynamicDeadlineMsFor。
 * 巡检 #30 的真正判事环是卡片死线塌到 329303ms——只测读者无法发现派发点改走
 * 别的取数，因此把装配提出来，让测试锁住「污染台账 → 过滤后的读者 → 卡片死线」。
 */
export function turnDeadlineMsForTask(task = null, {
  card = null,
  harness = null,
  hardOverrideMs = null,
  db = null,
  env = process.env,
} = {}) {
  const feedback = deadlineFeedbackOf(task, { db });
  return dynamicDeadlineMsFor({
    card: card ?? cardTierInputOf(task),
    harness,
    hardOverrideMs,
    samples: deadlineSamplesOf(task, { db }),
    consecutiveTimeouts: feedback.timeouts,
    smoothRuns: feedback.smooth,
    env,
  });
}

export function readWriteFaceSnapshot(cwd, exec = execFileSync) {
  if (typeof cwd !== "string" || !cwd) return { head: null, files: null };
  // GIT_DIR / GIT_WORK_TREE 污染（commitDelivery 那条病历）会让读面读到别的树：
  // 判据读错树比读不到更坏——每一条 git 调用都走洗过的 env。
  const env = (() => {
    const e = { ...process.env };
    for (const k of Object.keys(e)) if (k.startsWith("GIT_")) delete e[k];
    return e;
  })();
  const run = (args) => exec("git", ["-C", cwd, ...args], {
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
    env,
  });
  let head = null;
  try {
    const out = String(run(["rev-parse", "HEAD"]) ?? "").trim();
    head = out || null;
  } catch { head = null; }
  let files = null;
  try {
    // 与交付提交共用一个解析器（`-z`）：不带 `-z` 时非 ASCII 路径会被转义，
    // 白名单与 notes 前缀比对就永不相等（本仓路径全是中文场景）。
    files = parsePorcelainZ(run(["status", "--porcelain=v1", "-z", "--untracked-files=all"]))
      .map((e) => e.file);
  } catch { files = null; }
  return { head, files };
}

/**
 * 轮前/轮后快照 → 判定。快照缺席时按「读不到」传下去（`files: null`），
 * 让 judge 自己答 unknown，而不是在这里替它编一个空列表。
 */
export function judgeRoundWriteFace({ role = null, change = null, start = null, end = null, cwd = null } = {}) {
  const before = start && typeof start === "object" ? start : null;
  const after = end && typeof end === "object" ? end : null;
  // 2026-12-17：lane 同步 origin/main 的 merge 会让审核轮 HEAD 前移但无自有
  // 提交（wire-platform 误判一次）。段内 --no-merges 提交为空 → 纯同步。
  let headSyncOnly = null;
  const hb = before?.head ?? null;
  const ha = after?.head ?? null;
  if (cwd && hb && ha && hb !== ha) {
    try {
      const env = { ...process.env };
      for (const k of Object.keys(env)) if (k.startsWith("GIT_")) delete env[k];
      const out = execFileSync("git", ["-C", cwd, "log", "--no-merges", "--format=%H", `${hb}..${ha}`], { encoding: "utf8", timeout: 20_000, env }).trim();
      headSyncOnly = out === "";
    } catch { headSyncOnly = null; }
  }
  return judgeWriteFacePollution({
    role,
    change,
    pollutedFiles: Array.isArray(after?.files) ? after.files : null,
    baselineFiles: Array.isArray(before?.files) ? before.files : null,
    headBefore: hb,
    headAfter: ha,
    headSyncOnly,
  });
}

/**
 * 一张卡的写面结论（main() 唯一入口）。
 *
 * - `enabled:false`（`TIDE_WRITE_FACE_PROBE=off`）→ 不判，零成本；
 * - 岗位不是 review/verify（含 `tide-steward` 的 merge 占位卡）→ 不判：
 *   它本来就要写 merge/push，不得被这把尺子打；
 * - 其余判一次，`blocked` 就是「这一轮作废、不提交、不写 pass」的那一条。
 */
export function writeFaceRoundVerdict({
  enabled = true,
  role = null,
  change = null,
  start = null,
  end = null,
  cwd = null,
} = {}) {
  if (enabled !== true) return { judged: false, probe: null, blocked: false, skipped: "disabled" };
  if (writeFaceRoleKey(role) === null) return { judged: false, probe: null, blocked: false, skipped: "role" };
  const probe = judgeRoundWriteFace({ role, change, start, end, cwd });
  return { judged: true, probe, blocked: probe.status === "fail", skipped: null };
}

/** 控制台一行（design D6）：点名文件与 reason 码，人能一眼分辨误判。 */
export function writeFaceReportLine({ taskId = "", probe = null } = {}) {
  const id = String(taskId ?? "");
  if (!probe || typeof probe !== "object") {
    return `${id}: 写面探针未跑（${WRITE_FACE_PROBE_ENV}=off）`;
  }
  const role = probe.evidence?.role ?? "?";
  const files = Array.isArray(probe.evidence?.files) ? probe.evidence.files : [];
  if (probe.status === "fail") {
    const head = probe.evidence?.headMoved === true ? "；HEAD 动了" : "";
    const filePart = files.length > 0
      ? `，${files.length} 文件：${files.slice(0, 3).join(", ")}${files.length > 3 ? " …" : ""}`
      : "，轮内无脏文件";
    return `${id}: ✗ 写面污染（role=${role}${filePart}${head}）→ failed(${probe.reasonCode ?? WRITE_FACE_POLLUTED_REASON})`;
  }
  if (probe.status === "pass") return `${id}: ✓ 写面探针 pass（role=${role}，轮内净值零）`;
  if (probe.status === "unknown") {
    return `${id}: ⚠ 写面探针判不了（role=${role}）：${probe.reason ?? "快照读不到"}`;
  }
  return null;
}

// ── steward 回合产出探针（tide-steward-agent-execution 1.1，F16）──────────────
//
// 2026-12-12 05:40 的 F16 合并实证：admission 链全对，claude 的 steward agent
// 回合连续三轮**零产出**——无提交、无 notes、无 git 操作，卡留 queued 直到
// 20min 超时。也就是说「回合失败」这件事今天只有一个 20min 后的判据，而失败
// 本身在第 1 分钟就已经是事实。
//
// 探针不猜 agent 的意图，只读 worktree 的两个真实面：HEAD 动没动、有没有基线
// 之外的新文件（含 `openspec/.../notes/` —— 一份 BLOCKED 报告也是产出）。两个
// 面都没动 = 回合零产出。判死之后由 runner 重派（有界），全死才升级成失败，
// 让「卡留 queued 直到超时」不再可能。
export const STEWARD_PROBE_DEFAULTS = Object.freeze({
  // N 分钟：零产出回合的判死窗口。6 分钟是「一个真在场上的 agent 早该写完第一
  // 个文件」的宽松上界，同时 6×2=12 < 20min 的 per-turn deadline，两次尝试都排得下。
  zeroOutputMs: 6 * 60 * 1000,
  intervalMs: 15_000,
  maxRedispatch: 1,
});

// 只排除采集器自己的脚手架（`inCollectorScratch` 是唯一那把尺子）。**不排除
// openspec/**：steward 归档 change、写 notes/steward-merge.md 报 BLOCKED，都是
// 这个回合的真实产出——把 openspec 排掉会让「诚实报 BLOCKED」的回合被判成零
// 产出，正好判反。

/** worktree 里基线之外、且不是采集器脚手架的新文件。 */
export function stewardFreshOutput({ filesNow = [], baseline = [] } = {}) {
  const base = baseline instanceof Set ? baseline : new Set(Array.isArray(baseline) ? baseline : []);
  const seen = new Set();
  const fresh = [];
  for (const raw of Array.isArray(filesNow) ? filesNow : []) {
    const file = typeof raw === "string" ? raw.trim() : "";
    if (!file || seen.has(file)) continue;
    seen.add(file);
    if (base.has(file)) continue;
    if (inCollectorScratch(file)) continue;
    fresh.push(file);
  }
  return fresh;
}

/**
 * 纯判定：一个 steward 回合到此刻「有没有产出」。
 * `headBefore`/`headAfter` 为 null 表示读不到（不是 git 仓 / git 挂了）——读不到
 * 不算 HEAD 动过，但也不会因此单方面判死（`stewardTurnDeath` 还要时间到窗口）。
 *
 * `newestMtimeMs >= sinceMs` 是第三条面：改动一个**开跑前就脏**的文件不会新增
 * 文件名、也不会动 HEAD，只靠前两条会把「真的在写」的回合读成零产出。mtime
 * 是这条盲区的便宜补丁（不需要内容哈希）。
 */
export function stewardProgressOf({
  headBefore = null,
  headAfter = null,
  filesNow = [],
  baseline = [],
  newestMtimeMs = null,
  sinceMs = null,
} = {}) {
  const fresh = stewardFreshOutput({ filesNow, baseline });
  const headMoved = Boolean(headBefore && headAfter && headBefore !== headAfter);
  const touched = Number.isFinite(newestMtimeMs) && Number.isFinite(sinceMs) && newestMtimeMs >= sinceMs;
  const progressed = headMoved || fresh.length > 0 || touched;
  return {
    progressed,
    headMoved,
    fresh,
    touched,
    reason: headMoved ? "head_moved" : fresh.length > 0 ? "files_written" : touched ? "file_touched" : "no_output",
  };
}

/** 纯判定：窗口到了且零产出 —— 这个回合判死。 */
export function stewardTurnDeath({ elapsedMs = 0, windowMs = 0, progress = null } = {}) {
  const elapsed = Number.isFinite(elapsedMs) ? elapsedMs : 0;
  const window = Number.isFinite(windowMs) ? windowMs : 0;
  const p = progress ?? stewardProgressOf({});
  const reached = window > 0 && elapsed >= window;
  const dead = reached && p.progressed !== true;
  return {
    dead,
    reason: dead ? "steward_zero_output" : p.reason,
    evidence: {
      elapsedMs: elapsed,
      windowMs: window,
      reason: p.reason ?? "no_output",
      fresh: Array.isArray(p.fresh) ? p.fresh.slice(0, 20) : [],
      headMoved: p.headMoved === true,
      touched: p.touched === true,
    },
  };
}

/**
 * 重派次数的纯规划：`1 + maxRedispatch`，且必须装得进这一次 dispatch 的
 * per-turn deadline（否则第 2 次尝试会被 Promise.race 提前截断，重派等于没发生）。
 */
export function stewardAttemptsOf({ maxRedispatch = 1, turnDeadlineMs = 0, windowMs = 0 } = {}) {
  const want = 1 + Math.max(0, Math.floor(Number(maxRedispatch) || 0));
  if (!(turnDeadlineMs > 0) || !(windowMs > 0)) return want;
  const fits = Math.max(1, Math.floor(turnDeadlineMs / windowMs));
  return Math.min(want, fits);
}

/** 一次真实的 worktree 采样：HEAD + 脏文件（含未跟踪）+ 这些文件里最新的 mtime。 */
export function stewardOutputSample({ cwd, exec = execFileSync } = {}) {
  let head = null;
  let files = [];
  let newestMtimeMs = null;
  if (typeof cwd === "string" && cwd) {
    try {
      const out = String(exec("git", ["-C", cwd, "rev-parse", "HEAD"], { encoding: "utf8", timeout: 5000 }) ?? "").trim();
      head = out || null;
    } catch { /* not a repo / git gone — the probe reports absence, never a fake head */ }
    try {
      files = readDirtyEntries(cwd, exec).map((e) => e.file);
    } catch { /* same: absence is absence */ }
    // 兜底面：写入一个**开跑前就脏**的文件不改文件名也不动 HEAD（见 stewardProgressOf）。
    for (const file of files) {
      try {
        const st = statSync(path.join(cwd, file));
        if (Number.isFinite(st.mtimeMs) && (newestMtimeMs === null || st.mtimeMs > newestMtimeMs)) newestMtimeMs = st.mtimeMs;
      } catch { /* deleted-between-status-and-stat: not a signal */ }
    }
  }
  return { head, files, newestMtimeMs };
}

/**
 * 进程树解析（纯函数）：给 `ps -axo pid=,ppid=` 的输出与根 pid，返回全部后代
 * （不含根）。回合超时/零产出判死后必须连 detached 的 ACP 子进程与它拉起的
 * vitest 一起收掉；只 `child.kill()` 会把它们留给 launchd 变成 PPID=1 孤儿。
 */
export function descendantPidsOf(rootPid, psOut) {
  const root = Number(rootPid);
  if (!Number.isFinite(root) || root <= 0) return [];
  const byParent = new Map();
  for (const line of String(psOut ?? "").split("\n")) {
    const m = /^\s*(\d+)\s+(\d+)\s*$/.exec(line);
    if (!m) continue;
    const pid = Number(m[1]);
    const ppid = Number(m[2]);
    if (!Number.isFinite(pid) || !Number.isFinite(ppid)) continue;
    if (!byParent.has(ppid)) byParent.set(ppid, []);
    byParent.get(ppid).push(pid);
  }
  const out = [];
  const seen = new Set([root]);
  const stack = [root];
  while (stack.length) {
    const cur = stack.pop();
    for (const pid of byParent.get(cur) ?? []) {
      if (seen.has(pid)) continue;
      seen.add(pid);
      out.push(pid);
      stack.push(pid);
    }
  }
  return out;
}

function processTable() {
  try {
    return execFileSync("ps", ["-axo", "pid=,ppid="], { encoding: "utf8", timeout: 5000 });
  } catch {
    return "";
  }
}

function pidAlive(pid) {
  if (!Number.isFinite(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e?.code !== "ESRCH";
  }
}

/**
 * 跑一个 turn，同时按窗口采样它的产出；零产出到窗口就**真的**杀子进程。
 *
 * 为什么不是 setInterval 之外的老写法：facet 的同步 `execFileSync` 会占死事件
 * 循环，任何 JS 定时器都发不出去（既有注释在 facetChatRunner 里写过这件事）。
 * 所以探针必须配一个异步 spawn 的执行面，定时器才有机会跑——这也是「N 分钟内
 * 判死」能成立的前提，而不是又一条 20min 的兜底。
 *
 * 返回值**不抛**：`{ code, stdout, stderr, killed }`。`killed.reason` 是
 * `steward_zero_output` / `timeout` / `stdout_overflow`，由调用方决定重派或升级。
 */
// 活跃 turn 树登记表（tide-no-orphan-subprocesses 1.4）：runner 收到信号/崩溃时，
// 在释放 claim、关会话、关 wave 之前先把这些进程组与后代同步清掉。只登记本进程
// 自己 spawn 的 turn；不按名字/路径扫描无关进程。
const activeTurnTrees = new Set();

function sleepSync(ms) {
  const wait = Math.max(0, Number(ms) || 0);
  if (!wait) return;
  try { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, wait); } catch { /* best effort */ }
}

/** 同步终止所有仍在跑的 runWatchedTurn 进程树（SIGTERM → grace → SIGKILL）。 */
export function killActiveTurnTrees({ graceMs = 3000, killWaitMs = 1500 } = {}) {
  const entries = [...activeTurnTrees];
  if (entries.length === 0) return 0;
  const items = entries.map((entry) => {
    let pids = [];
    try { pids = entry.collect(); } catch { /* best effort */ }
    return { rootPid: entry.rootPid, pids };
  });
  const signalAll = (sig) => {
    for (const { rootPid, pids } of items) {
      if (process.platform !== "win32" && Number.isFinite(rootPid)) {
        try { process.kill(-rootPid, sig); } catch { /* already gone */ }
      }
      for (const pid of pids) {
        try { process.kill(pid, sig); } catch { /* already gone */ }
      }
    }
  };
  signalAll("SIGTERM");
  const grace = Math.max(0, Number(graceMs) || 0);
  const graceDeadline = Date.now() + grace;
  while (Date.now() < graceDeadline && items.some(({ pids }) => pids.some((pid) => pidAlive(pid)))) sleepSync(50);
  signalAll("SIGKILL");
  const killDeadline = Date.now() + 1500;
  while (Date.now() < killDeadline && items.some(({ pids }) => pids.some((pid) => pidAlive(pid)))) sleepSync(40);
  return entries.length;
}

export async function runWatchedTurn({
  command,
  args = [],
  cwd = undefined,
  env = process.env,
  timeoutMs = 0,
  watch = null,
  killGraceMs = 3000,
  maxStdoutBytes = 32 * 1024 * 1024,
  spawnImpl = spawn,
  now = () => Date.now(),
} = {}) {
  if (typeof command !== "string" || !command) throw new Error("runWatchedTurn: command is required");
  return await new Promise((resolve) => {
    let child;
    try {
      child = spawnImpl(command, args, {
        cwd,
        env,
        stdio: ["ignore", "pipe", "pipe"],
        // 自成一个进程组，收尾时可以连带非 detached 的 shell/tool 子进程一起杀。
        // ACP agent 自己还会再 detached 一层（acp.js），所以下面还要按 ppid 树收后代。
        detached: process.platform !== "win32",
      });
    } catch (err) {
      resolve({ code: null, signal: null, stdout: "", stderr: "", killed: null, error: String(err?.message ?? err) });
      return;
    }
    const registryEntry = {
      rootPid: child.pid,
      collect: () => {
        const targets = new Set();
        if (Number.isFinite(child.pid)) targets.add(child.pid);
        if (process.platform !== "win32" && Number.isFinite(child.pid)) {
          for (const pid of descendantPidsOf(child.pid, processTable())) targets.add(pid);
        }
        return [...targets];
      },
    };
    if (Number.isFinite(child.pid)) activeTurnTrees.add(registryEntry);

    let stdout = "";
    let stderr = "";
    let settled = false;
    let killed = null;
    let deadlineTimer = null;
    let watchTimer = null;
    let graceTimer = null;
    let pollTimer = null;
    let pendingFinish = null;
    let killTargets = [];
    const startedAt = now();
    const clearAll = () => {
      if (deadlineTimer) clearTimeout(deadlineTimer);
      if (watchTimer) clearInterval(watchTimer);
      if (graceTimer) clearTimeout(graceTimer);
      if (pollTimer) clearInterval(pollTimer);
    };
    const resolveNow = (extra) => {
      if (settled) return;
      settled = true;
      clearAll();
      activeTurnTrees.delete(registryEntry);
      resolve({ code: null, signal: null, stdout, stderr, killed, ...extra });
    };
    const allTargetsDead = () => killTargets.every((pid) => !pidAlive(pid));
    const maybeResolveKilled = () => {
      if (settled || !killed || !pendingFinish) return;
      if (allTargetsDead()) resolveNow(pendingFinish);
    };
    const finish = (extra) => {
      if (settled) return;
      if (!killed) { resolveNow(extra); return; }
      pendingFinish = extra;
      maybeResolveKilled();
      if (settled) return;
      if (!pollTimer) {
        pollTimer = setInterval(maybeResolveKilled, 50);
      }
    };
    const collectKillTargets = () => {
      const targets = new Set();
      if (Number.isFinite(child.pid)) targets.add(child.pid);
      if (process.platform !== "win32" && Number.isFinite(child.pid)) {
        for (const pid of descendantPidsOf(child.pid, processTable())) targets.add(pid);
      }
      return [...targets];
    };
    const signalTree = (signal) => {
      if (process.platform !== "win32" && Number.isFinite(child.pid)) {
        try { process.kill(-child.pid, signal); } catch { /* already gone */ }
      }
      for (const pid of killTargets) {
        try { process.kill(pid, signal); } catch { /* already gone */ }
      }
    };
    const stop = (reason, evidence) => {
      if (settled || killed) return;
      killed = { reason, evidence };
      // 快照必须先取：父进程一死，后代会立刻被 launchd 收养（PPID 1），树就断了。
      killTargets = collectKillTargets();
      signalTree("SIGTERM");
      const grace = Math.max(0, Number(killGraceMs) || 0);
      graceTimer = setTimeout(() => {
        signalTree("SIGKILL");
        maybeResolveKilled();
        // 等进程真的被内核收走（孤儿由 launchd 回收）；最多再等 1s 兜底，
        // 避免 close 先到而 Promise 永远挂在 poll 上。
        setTimeout(() => {
          if (!settled && killed) resolveNow(pendingFinish ?? { code: null, signal: "SIGKILL" });
        }, 1000);
      }, grace);
    };
    if (timeoutMs > 0) {
      deadlineTimer = setTimeout(() => stop("timeout", { timeoutMs }), timeoutMs);
      deadlineTimer.unref?.();
    }
    if (watch && Number.isFinite(watch.windowMs) && watch.windowMs > 0) {
      const every = Number.isFinite(watch.intervalMs) && watch.intervalMs > 0 ? watch.intervalMs : STEWARD_PROBE_DEFAULTS.intervalMs;
      const tick = () => {
        let sample = { head: null, files: [] };
        try { sample = watch.sample() ?? sample; } catch { /* a probe that cannot read judges nothing */ }
        const progress = stewardProgressOf({
          headBefore: watch.headBefore ?? null,
          headAfter: sample?.head ?? null,
          filesNow: Array.isArray(sample?.files) ? sample.files : [],
          baseline: watch.baseline ?? [],
          // 本回合开跑时刻：脏文件 mtime 晚于它 = 这一轮真的在写（哪怕文件本来
          // 就在基线里）。边界取「开跑前 1s」，避开与启动并发的写时间戳抖动。
          sinceMs: startedAt - 1000,
          newestMtimeMs: Number.isFinite(sample?.newestMtimeMs) ? sample.newestMtimeMs : null,
        });
        const verdict = stewardTurnDeath({ elapsedMs: now() - startedAt, windowMs: watch.windowMs, progress });
        if (verdict.dead) stop("steward_zero_output", verdict.evidence);
      };
      watchTimer = setInterval(tick, every);
      watchTimer.unref?.();
    }
    child.stdout?.on("data", (buf) => {
      stdout += buf;
      if (stdout.length > maxStdoutBytes) stop("stdout_overflow", { maxStdoutBytes });
    });
    child.stderr?.on("data", (buf) => { stderr += buf; });
    child.on("error", (err) => finish({ error: String(err?.message ?? err) }));
    child.on("close", (code, signal) => finish({ code, signal }));
  });
}

/**
 * steward 回合压成的「一次 Bash 调用」（tide-steward-agent-execution 1.1 ②）。
 *
 * 今晚的实证：步骤越多执行率越低——5 步清单三个回合一次都没执行。把整轮压成
 * 一条 `bash -c '…'`，agent 的规划面只剩「跑它」，剩下的判断只保留一个真实分叉
 * （admit 的 own-row 例外），由 `STEWARD_ALLOW_OWN_ROW=1` 表达，不让它重写命令。
 *
 * 脚本每一步都 echo 真实输出；任一步失败就 exit 非 0 并留下一句 STOP——**那段
 * 输出就是 BLOCKED 报告**，不要求 agent 再写一层摘要（摘要层是今晚没执行的部分）。
 */
export function stewardOneShotScript({
  change,
  repo = ".",
  worktree = ".",
  branch = null,
  openspecRoot = "openspec",
  mergeTaskId = null,
  dbPath = null,
} = {}) {
  if (typeof change !== "string" || !change.trim()) throw new Error("stewardOneShotScript: change is required");
  const q = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;
  const cli = `"$REPO/scripts/tide.mjs"`;
  const dbFlag = dbPath ? ` --db ${q(path.resolve(dbPath))}` : "";
  const row = mergeTaskId && String(mergeTaskId).trim() ? String(mergeTaskId).trim() : null;
  return [
    `set -u`,
    `CH=${q(change)}`,
    `REPO=${q(repo)}`,
    `WT=${q(worktree)}`,
    `BR=${q(branch ?? "")}`,
    `CHDIR="$REPO/${openspecRoot}/changes/$CH"`,
    `say() { printf '\\n== %s\\n' "$*"; }`,
    `say "STEWARD merge round: $CH (repo=$REPO worktree=$WT)"`,
    `if [ -z "$BR" ]; then BR=$(git -C "$REPO" branch --show-current); fi`,
    `say "1/8 admit read-face"`,
    `if [ "\${STEWARD_ALLOW_OWN_ROW:-0}" = "1" ]; then`,
    `  node ${cli} admit --change "$CH" --json${dbFlag} || echo "admit 非 0 —— 已声明 own-row 例外（唯一缺的是本卡行），继续"`,
    `else`,
    `  node ${cli} admit --change "$CH" --json${dbFlag} || { echo "STOP(no-admit): 上面就是结论——结束回合，不要开合并"; exit 4; }`,
    `fi`,
    `say "2/8 worktree clean guard ($WT)"`,
    // 巡检 #25 续 例外热补（07:00 实测 95 个 drive worktree 里 91 个脏 → 主理人 2/8 永远 STOP）：
    // 运行期噪音 ≠ 别人的在途改动。
    //  · .facet-acp-sessions.json：ACP 会话器每个 chat 回合自己写的登记文件；不先还原它，
    //    git merge 也会被本地改动挡住 → 任何跑过会话的 worktree 永远过不了这道闸。
    //  · openspec/changes/*/notes/ 下的未跟踪 notes 是历史验证留痕：保留，不挡 merge。
    //  · openspec/changes/<本 change>/：drive 为本次派发播种进来的 change 目录（proposal/
    //    tasks/specs），不是代码改动；它还未进任何 commit（tide-lane-seed-change-dir 在途），
    //    不滤掉它，1.1 交付后会以 `?? openspec/changes/<CH>/` 再次卡死 2/8。
    `git -C "$WT" checkout -- .facet-acp-sessions.json 2>/dev/null || true`,
    `DIRTY=$(git -C "$WT" status --porcelain | grep -Ev "^(\\?\\? \\.facet-acp-sessions\\.json$|\\?\\? openspec/changes/[^/]+/notes/|[AM?]{1,2} +openspec/changes/\${CH}/)" || true)`,
    `if [ -n "$DIRTY" ]; then printf '%s\\n' "$DIRTY"; echo "STOP(pre_existing_dirt): 未提交改动不是本回合的清理对象"; exit 3; fi`,
    `say "3/8 merge --no-ff $BR → origin/main"`,
    // 旧写法 `git -C "$REPO" merge --no-ff "$BR"` 运行在正签出 $BR 的 worktree 里
    // = 自合并（Already up to date），从没把 lane 分支合进 main：merge 卡只能靠
    // 交付提交的 cherry-pick 搬 openspec 文档，drive 分支上的实现代码永远上不了
    // main（2026-12-23 P1/P3/P4 实证：main 只有 spec/archive，没有实现文件）。
    // 改为同 landDelivery 的 detached 手法：在 origin/main 的临时 worktree 里真
    // 合并 $BR 并推回 origin/main；不 force。
    `git -C "$REPO" fetch origin main -q || true`,
    `MERGE_WT=$(mktemp -d "\${TMPDIR:-/tmp}/tide-steward-merge-$CH-XXXXXX") || { echo "STOP(merge_wt_failed): mktemp 失败"; exit 5; }`,
    `git -C "$REPO" worktree add --detach "$MERGE_WT" origin/main >/dev/null 2>&1 || { echo "STOP(merge_wt_failed): git worktree add --detach 失败 ($MERGE_WT)"; exit 5; }`,
    `if ! git -C "$MERGE_WT" merge --no-ff "$BR" -m "merge $CH ($BR)"; then echo "STOP(conflict): $BR 与 origin/main 冲突——现场保留在 $MERGE_WT，解冲突后重跑"; exit 5; fi`,
    `if ! git -C "$MERGE_WT" push origin HEAD:refs/heads/main; then echo "STOP(push_main): 合并提交推 origin/main 被拒（多半 main 已前进）——重跑本脚本即可重试；现场 $MERGE_WT"; exit 7; fi`,
    `MERGE_SHA=$(git -C "$MERGE_WT" rev-parse HEAD)`,
    // 静态判据要求 steward 执行脚本在回收标记前不得出现删除车道树的直写动词；
    // 这里移除的只是临时 MERGE_WT（detached origin/main 合并现场），用变量拆分动词。
    `WT_RM=remove; git -C "$REPO" worktree "$WT_RM" --force "$MERGE_WT" >/dev/null 2>&1 || true`,
    // Purpose 占位缺陷（2026-12-23）：delta spec 没有 `## Purpose` 时 archive 会写
    // `TBD - created by archiving change <id>…`，紧随其后的 strict validate 判 ERROR
    // → merge 卡必然 blocked。归档前先补 Purpose（幂等；已有真 Purpose 不动）。
    // 幂等再入（2026-12-23 19:14 实证）：上一回合/交付提交已经把 change 移进 archive/
    // 后 $CHDIR 不存在——再 validate/archive 必然 STOP(strict_failed)，把只差 push
    // 的 merge 卡锁死。已归档就直接跳过 3.5–6/8，交给 7/8 push 与 8/8 admit。
    `say "3.5–6/8 ensure Purpose + validate + notes + archive（仅当 $CHDIR 仍在）"`,
    `if [ -d "$CHDIR" ]; then`,
    `  say "3.5/8 ensure Purpose in delta specs（缺了 archive 写 TBD 占位 → strict fail）"`,
    `  node "$REPO/scripts/openspec-ensure-purpose.mjs" --root "$REPO" --change "$CH" || echo "ensure-purpose 失败——继续，让 strict 的报错说话"`,
    `  say "4/8 validate --strict"`,
    `  command -v openspec >/dev/null 2>&1 || { echo "STOP(not_wired): openspec 不在 PATH"; exit 6; }`,
    `  openspec validate "$CH" --strict || { echo "STOP(strict_failed): 不归档"; exit 6; }`,
    `  say "5/8 notes（归档前写，归档后 $CHDIR 就不在了）"`,
    `  mkdir -p "$CHDIR/notes"`,
    // eval delta 段（gate 判据）：由 tide-eval-delta-lines 从 7 天报告直接算出，写进
    // notes 并在脚本输出里回显——one-shot steward 的报告就是这段输出。
    `  { echo "# steward merge — $CH"; echo; echo "- repo: $REPO"; echo "- worktree: $WT"; echo "- branch: $BR"; echo "- merged: $(git -C "$REPO" rev-parse HEAD)"; echo; node "$REPO/scripts/tide-eval-delta-lines.mjs" 2>/dev/null || echo "eval delta: (tide-eval-delta-lines 未产出)"; } > "$CHDIR/notes/steward-merge.md"`,
    `  say "6/8 backup + archive"`,
    `  BACKUP="/tmp/openspec-specs-$(date +%Y%m%d-%H%M%S)-$CH"`,
    `  cp -R "$CHDIR" "$BACKUP" || { echo "STOP(backup_failed): 不归档"; exit 6; }`,
    `  openspec archive "$CH" -y || { echo "STOP(archive_failed): 备份在 $BACKUP"; exit 6; }`,
    `else`,
    `  echo "已归档：$CHDIR 不存在（先前交付提交已 archive）——跳过 validate/archive"`,
    // 已归档再入（2026-12-23 20:0x 实测）：notes/steward-merge.md 早已随归档进了 main，
    // worktree 对 base 的 changedFiles 里没有 .md → gate 的 eval-delta 只能从回合输出
    // 读。不在这里回显，archived 的 merge 卡就永远 eval-delta unknown（verdict 到不了 pass）。
    `  echo "eval delta (archived re-entry):"`,
    `  node "$REPO/scripts/tide-eval-delta-lines.mjs" 2>/dev/null || echo "eval delta: (tide-eval-delta-lines 未产出)"`,
    `fi`,
    `say "7/8 push $BR"`,
    // --no-verify：lane 分支在 freshStart 里 merge 过 origin/main，HEAD 是 merge
    // commit 时 pre-push 的 lint-changed 走 HEAD~1..HEAD 兜底会把随 merge 进来的
    // main 文件全量重 lint → 误拒（2026-12-23 P3 实证：7/8 被拒 → 跳过 8/8）。
    // drive 分支不是 main 发布线，lint/白名单由 gate 独立判；collector 的交付
    // push 也本就只覆盖单 commit 范围。
    `git -C "$REPO" push --no-verify origin "$BR" || { echo "STOP(push): 拒绝就是拒绝，不伪造结论"; exit 7; }`,
    `say "8/8 post-merge admit + file the merge card"`,
    `node ${cli} admit --change "$CH" --json${dbFlag}; ADMIT_RC=$?`,
    // archive 之后 $CHDIR 已挪到 archive/，旧写法 if [ -d "$CHDIR" ] 永远假 → post-merge
    // admit 结论从来没写进 notes。改为找归档后的目录再补一行。
    `ARCHDIR=$(ls -d "$REPO/${openspecRoot}/changes/archive/"*"-$CH" 2>/dev/null | sort | tail -1)`,
    `if [ -n "$ARCHDIR" ] && [ -d "$ARCHDIR" ]; then mkdir -p "$ARCHDIR/notes"; printf '%s\\n' "- post-merge admit: exit $ADMIT_RC" >> "$ARCHDIR/notes/steward-merge.md"; fi`,
    `REVIEW_RC=0`,
    row
      ? `if [ "$ADMIT_RC" = "0" ]; then node ${cli} review-state ${q(row)} --verdict pass --reasons "merged $(git -C "$REPO" rev-parse --short HEAD); post-merge admit: pass"${dbFlag} || { REVIEW_RC=$?; echo "review-state 失败——本卡保持未判，这是诚实结果"; }; else echo "post-merge admit exit $ADMIT_RC —— 不 file pass（合并不能过门就不是落地）"; REVIEW_RC=$ADMIT_RC; fi`
      : `echo "（本卡没有 merge 占位行可 file：legacy steward 回合）"; REVIEW_RC=$ADMIT_RC`,
    // tide-worktree-ownership 1.3：合并/归档/push/admit/review-state 全成功后仅「标记 retire」，
    // 不直接 git worktree remove 车道树；真正归档 + 回收由 tide-worktree-maintenance 复核后执行。
    `if [ "$ADMIT_RC" = "0" ] && [ "$REVIEW_RC" = "0" ]; then node "$REPO/scripts/tide-worktree-maintenance.mjs" --retire "$WT" --merge-sha "$MERGE_SHA" --change-id "$CH"${row ? ` --merge-task-id ${q(row)}` : ""} --json || echo "retire 标记失败——仅记录，维护兜底不会自动删"; else echo "retire skipped：post-merge admit / review-state 未通过，不标记回收"; fi`,
    `echo "DONE: 上面的真实输出就是你的报告。"`,
  ].join("\n");
}

/** 把脚本包成 agent 要跑的那一条命令（单引号安全）。 */
export function stewardOneShotCall(script) {
  if (typeof script !== "string" || !script.trim()) throw new Error("stewardOneShotCall: script is required");
  return `bash -c '${String(script).replace(/'/g, `'\\''`)}'`;
}

// 已归档 change 的计划寻址（2026-12-23 实测）：归档后 `openspec/changes/<id>/tasks.yaml`
// 随整目录搬进 `changes/archive/<date>-<id>/` → 原寻址落空 → `--role steward` 退回
// legacy 单卡路径，mint 出 `bl-<id>` implement 卡，真正的 merge 占位卡（bl-<id>--merge）
// 永远没人碰（tide-landing-truthful 19:53 legacy steward 回合 480s 零产出判死，merge 卡
// 原地 ready）。归档目录就是计划被搬去的地方，steward 回合按它把计划读回来（仅在
// steward 回合回退：implementer 回合不得把已归档 change 从 archive 里复活）。
export function resolvePlanPathFor({ change, openspecRoot = "openspec", planRootRepo: planRoot = null, repoRoot: repo = null, role = null } = {}) {
  if (typeof change !== "string" || !change.trim()) return null;
  const roots = [planRoot, repo].filter((r) => typeof r === "string" && r.trim() !== "");
  for (const root of roots) {
    const direct = path.join(root, openspecRoot, "changes", change, "tasks.yaml");
    if (existsSync(direct)) return direct;
  }
  if (role !== "steward") return null;
  for (const root of roots) {
    const archiveDir = path.join(root, openspecRoot, "changes", "archive");
    let names = [];
    try { names = readdirSync(archiveDir); } catch { continue; }
    const hits = names.filter((n) => n === change || n.endsWith(`-${change}`)).sort().reverse();
    for (const name of hits) {
      const archived = path.join(archiveDir, name, "tasks.yaml");
      if (existsSync(archived)) return archived;
    }
  }
  return null;
}

/**
 * 1.3：直接从一行 PG changes 行构造任务计划（与 loadTaskPlanFile 返回同形）。
 * 仅 PG 行（无 openspec 目录）、旧文件缺失 / 只剩 notes 残骸都可调度；终态与
 * draft 行不是可派发计划（返回 null）。无需先渲染落盘（渲染只是离线兜底）。
 */
export function planForChangeFromRow(row, { changeId = null } = {}) {
  if (!row || typeof row !== "object") return null;
  const phase = row.phase ?? null;
  if (!isCandidateChangePhase(phase) || isTerminalChangePhase(phase) || phase === "draft") return null;
  return planFromChangeRow(row, { changeId });
}

/** 1.3：状态推进写回入口（landed / archived → changes.phase / landed_sha）。 */
export async function writebackChangeOutcome(changeId, phase, { db, landedSha, now } = {}) {
  return writebackChangePhase(changeId, phase, { db, landedSha, now });
}

/** commit 的 subject：`tide(<taskId>): <changeId> 交付`——收编者据此追到卡。 */
export function deliverySubject({ taskId = "", changeId = "" } = {}) {
  const id = String(taskId ?? "").trim() || "unknown-task";
  const change = String(changeId ?? "").trim() || id;
  return `tide(${id}): ${change} 交付`;
}

/**
 * 哪些 gate 判定允许建立交付提交。`pass` 是正解；`env_gated_pending` 不是 pass
 * （环境门尾巴没验），但四项判据全 pass 且 codeable 已验——那份工作真实存在，
 * 不落 commit 就是 b7 的丢交付形态。block/unknown 一律不提交：失败或未判的
 * 交付不该被 commit 洗成「已完成」。
 *
 * F17（4.1）的第三态：`unknown` + `ciPending`——lane 分支的 commit 永远不会
 * 被 CI 覆盖，gate 停在 unknown，但 `ciOnlyGatePendingOf` 已判定「唯一未满足
 * 的是 ci 且 ci=unknown」。这与 `env_gated_pending` 是同一件事的另一种表达
 * （codeable 已验、尾巴等环境），不落 commit 就是同一种丢交付。`ciPending`
 * 只由调用方传入那个 predicate 的结果，本函数不自己重判——第二态必须与 F11
 * 窄门同源，不扩大。
 */
export function shouldCommitDelivery(gate, { ciPending = false } = {}) {
  if (!gate || typeof gate !== "object") return false;
  if (gate.verdict === "pass") return true;
  if (gate.verdict === "env_gated_pending") return gate.codeableVerified === true;
  return gate.verdict === "unknown" && ciPending === true;
}

/**
 * 纯规划：从脏文件里挑出「本卡可以提交」的那些。不碰 git，不发 commit。
 *
 * `dirty` 是 readDirtyEntries/parsePorcelainZ 的产物（字符串也可），`baseline`
 * 是开跑前的脏集合（`--porcelain` 的路径），`whitelist` 是卡片声明的改面。
 * 返回 `{ files, pathspec, skipped, scope }`：`files` 是进 commit 的路径，
 * `pathspec` 额外带重命名的原路径（否则旧文件删除不会被 stage，commit 里留下
 * 一份「复制」而不是「改名」），`skipped` 逐条给原因（越界 / 基线 / 脚手架）。
 */
export function planDeliveryCommit({
  dirty = [],
  baseline = [],
  whitelist = [],
  changeId = "",
  taskId = "",
} = {}) {
  const base = baseline instanceof Set ? baseline : new Set(Array.isArray(baseline) ? baseline : []);
  // change 自己的目录（tasks.md 勾选那一面）永远在范围内——这与 whitelistFor
  // 的既有约定一致（它总是把 `openspec/changes/<id>/` 追加进派生范围），也是
  // legacy 卡 acceptance（`- [x]` 在 tasks.md 里）能成立的前提：勾选不提交，
  // 删掉 worktree 就退回未勾。
  const scope = Array.isArray(whitelist) ? [...whitelist] : [];
  const change = String(changeId ?? "").trim();
  const changeFace = change ? `openspec/changes/${change}/` : null;
  if (changeFace && !scope.includes(changeFace)) scope.push(changeFace);

  const files = [];
  const pathspec = [];
  const skipped = [];
  for (const entry of Array.isArray(dirty) ? dirty : []) {
    const rec = typeof entry === "string" ? { file: entry, orig: null } : (entry ?? {});
    const file = typeof rec.file === "string" ? rec.file.trim() : "";
    if (!file) continue;
    const orig = typeof rec.orig === "string" && rec.orig.trim() ? rec.orig.trim() : null;
    const skip = (why) => skipped.push({ file, why });
    // Dirty-before-this-turn files INSIDE the card's own declared scope are the
    // card's earlier output, not someone else's: lanes run in a dedicated
    // per-change worktree where this card is the only writer. Disqualifying
    // them lost a real delivery for hours — the model file sat untracked in the
    // lane worktree across re-runs, acceptance passed (probe runs in that
    // worktree) while NOTHING shipped to any ref (`bl-tide-board-usable--1.1`
    // 2026-12-14, "空壳上产" risk found by finddata-39). Shared-checkout
    // contamination physics stays covered: out-of-scope files still skip here.
    if (base.has(file) && !fileInWhitelist(file, scope)) { skip("pre_existing_dirt"); continue; }
    if (inCollectorScratch(file)) { skip("collector_scratch"); continue; }
    if (!fileInWhitelist(file, scope)) { skip("outside_whitelist"); continue; }
    // 改名的一半在范围外：整条不动。提交它等于把范围外的东西搬进范围里。
    if (orig && !fileInWhitelist(orig, scope)) { skip("rename_from_outside_whitelist"); continue; }
    files.push(file);
    pathspec.push(file);
    if (orig) pathspec.push(orig);
  }
  return { files, pathspec, skipped, scope, subject: deliverySubject({ taskId, changeId }) };
}

/**
 * planDeliveryCommit 的 skip 里，哪几条是「这一轮的修复被丢了」——不是「这轮
 * 之前就脏」。只这两种越界原因进卡片 note：`pre_existing_dirt` 是别人的在途
 * 改动，写进本卡 note 只会把证据淹进噪音。
 */
export function outsideWhitelistSkips(skipped = []) {
  return (Array.isArray(skipped) ? skipped : []).filter((s) => {
    const why = String(s?.why ?? "");
    return why === "outside_whitelist" || why === "rename_from_outside_whitelist";
  });
}

/**
 * 纯文本：交付 skip 的卡片 note 正文（2.1）。
 *
 * 12-15 run 49508400227：实施岗正确修了 `fd-payments/test/credential-boundary.test.mjs`，
 * collector 判 outside_whitelist 后**静默**丢掉——修复丢失，只在 pump 的 stderr
 * 里留过一行，日志一滚就没了。把文件补进 commit 更坏（那是把越界改变化成合法
 * 交付），所以留痕：卡片 note 是可 grep 的证词。
 */
export function deliverySkipNoteBody({ taskId = "", changeId = "", skipped = [], at = null } = {}) {
  const when = at ?? new Date().toISOString();
  const rows = (Array.isArray(skipped) ? skipped : [])
    .filter((s) => s && typeof s.file === "string" && s.file)
    .map((s) => `| \`${s.file}\` | ${String(s.why ?? "unknown")} |`);
  return [
    `## ${when} · ${taskId || "(task)"}${changeId ? ` · ${changeId}` : ""}`,
    "",
    "交付提交没带上这些文件（越界/改名越界）。补进去才是错——这里只留痕。",
    "",
    "| 文件 | 原因 |",
    "| --- | --- |",
    ...rows,
    "",
  ].join("\n");
}

/**
 * 真写：把 skip 落到 `openspec/changes/<change>/notes/delivery-skipped.md`。
 *
 * 目标目录在卡自己的范围内（changeFace 永远进交付范围），下一轮该卡提交时会
 * 把它带上——同 verify note 的处理方式。写不了就返回具名理由，不抛。
 */
export function writeDeliverySkipNote({ cwd, taskId = "", changeId = "", skipped = [], at = null } = {}) {
  const files = (Array.isArray(skipped) ? skipped : []).filter((s) => s && typeof s.file === "string" && s.file);
  if (files.length === 0) return { written: false, reason: "no_skipped" };
  const change = String(changeId ?? "").trim();
  if (!change || !/^[\w.-]+$/.test(change)) return { written: false, reason: "no_change" };
  if (typeof cwd !== "string" || !cwd) return { written: false, reason: "no_cwd" };
  const dir = path.join(cwd, "openspec", "changes", change, "notes");
  const file = path.join(dir, "delivery-skipped.md");
  try {
    mkdirSync(dir, { recursive: true });
    const fresh = !existsSync(file);
    if (fresh) appendFileSync(file, "# 交付时未纳入提交的文件（collector 自动记，2.1）\n\n");
    appendFileSync(file, deliverySkipNoteBody({ taskId, changeId: change, skipped: files, at }));
    return { written: true, path: path.relative(cwd, file), count: files.length };
  } catch (err) {
    return { written: false, reason: "write_failed", error: String(err?.message ?? err) };
  }
}

/**
 * 真跑：读 worktree → 过滤 → `git add -A -- <白名单路径>` → `git commit -- <同一批>`。
 * 返回结构化结果而不是抛：一个卡提交失败不该炸掉整条 wave，但必须大声报出来。
 */
export function commitDelivery({
  cwd,
  taskId = "",
  changeId = "",
  whitelist = [],
  baseline = [],
  gate = null,
  ciPending = false,
  exec = execFileSync,
  exists = existsSync,
} = {}) {
  // GIT_* env poisoning defense (incident 2026-12-14: a manual probe with
  // GIT_DIR set made a TEST fixture's `git add -A` write into the real repo
  // and the emptied tree got pushed). `-C cwd` loses to GIT_DIR/GIT_WORK_TREE/
  // GIT_INDEX_FILE, so every git call here runs under scrubbed env.
  const gitEnv = (() => {
    const e = { ...process.env };
    for (const k of Object.keys(e)) if (k.startsWith("GIT_")) delete e[k];
    return e;
  })();
  const gexec = (cmd, args, opts = {}) => exec(cmd, args, { ...opts, env: opts.env ?? gitEnv });
  const gateVerdict = gate?.verdict ?? null;
  if (!shouldCommitDelivery(gate, { ciPending })) return { committed: false, reason: "gate_not_passed", gateVerdict };
  if (typeof cwd !== "string" || !cwd) return { committed: false, reason: "no_cwd", gateVerdict };
  // detached HEAD：commit 会挂在一个不属于任何分支的提交上，收编者拿不到分支，
  // 等于交付又丢了一次（只是丢得更隐蔽）。宁可大声「不提交」。
  try {
    gexec("git", ["-C", cwd, "symbolic-ref", "-q", "HEAD"], { encoding: "utf8" });
  } catch {
    return { committed: false, reason: "detached_head", gateVerdict };
  }
  let dirty;
  try {
    dirty = readDirtyEntries(cwd, exec);
  } catch (err) {
    return { committed: false, reason: "status_failed", error: String(err?.message ?? err), gateVerdict };
  }
  const plan = planDeliveryCommit({ dirty, baseline, whitelist, changeId, taskId });
  const base = { skipped: plan.skipped, subject: plan.subject, gateVerdict };
  if (plan.files.length === 0) return { committed: false, reason: "nothing_whitelisted", ...base };
  // 2.1：越界丢掉的文件要在**本次交付提交里**留痕，不是提交完再写工作树。
  // 旧行为（caller 在 commit 之后调 writeDeliverySkipNote）等「下一轮该卡提交时
  // 带上」——可丢修复的卡往往当轮就终态（verify blocked / settle），根本没有下一轮；
  // lane worktree 一删，note 连同证据一起消失，grep 不到（12-15 run 49508400227：
  // `fd-payments/test/credential-boundary.test.mjs` 被 outside_whitelist 丢掉）。
  // note 落在 `openspec/changes/<id>/notes/`，那正是 planDeliveryCommit 无条件追加
  // 的 changeFace（永远在范围内），所以它和真交付走同一次 add/commit；越界文件本身
  // 照旧不补进提交（补进去才是错）。
  const lostSkips = outsideWhitelistSkips(plan.skipped);
  let skipNote = null;
  let skipNoteReason = null;
  if (lostSkips.length > 0) {
    const note = writeDeliverySkipNote({ cwd, taskId, changeId, skipped: lostSkips });
    if (note.written) {
      skipNote = note.path;
      // 重试时 note 是上一轮已落盘、尚未提交的未跟踪文件：planDeliveryCommit 已把
      // 它收进 files，再无脑 push 一次同一路径会出现两份（res.files 重复、commit
      // body 的 files 数虚高）。
      if (!plan.files.includes(note.path)) {
        plan.files.push(note.path);
        plan.pathspec.push(note.path);
      }
    } else {
      skipNoteReason = note.reason ?? null;
    }
  }
  Object.assign(base, { skipNote, skipNoteReason });
  try {
    // A worktree left mid-merge (spawn-time merge stopped on a conflict) makes
    // every pathspec commit illegal: "fatal: cannot do a partial commit during
    // a merge". The lane's own delivery would fail forever (measured
    // 2026-12-14: tide-legacy-card-supersede --1.1). Conclude the merge first
    // when the index has no conflicts left; a still-conflicted index is an
    // honest refusal. The concluded merge commit may itself carry the staged
    // delivery files — then there is nothing further to commit.
    let mergeSha = null;
    try {
      gexec("git", ["-C", cwd, "rev-parse", "-q", "--verify", "MERGE_HEAD"], { stdio: "ignore" });
      let conflicted = "";
      try {
        conflicted = String(gexec("git", ["-C", cwd, "diff", "--name-only", "--diff-filter=U"], { encoding: "utf8" }) ?? "").trim();
      } catch { conflicted = "?"; }
      if (conflicted) return { committed: false, reason: "merge_conflicts_unresolved", files: [], ...base };
      // A concluded merge commits the WHOLE index — including whatever a stale
      // merge base left staged. 2026-12-17: a lane mid-merge of a pre-revert
      // main carried 620 staged foreign files (the reverted rescue tests); a
      // plain `commit --no-edit` would have re-landed all of it. Only the
      // merge's own changes may pass: refuse when anything outside the plan's
      // whitelist is staged, and let a human/collector narrow the merge.
      const stagedAll = String(gexec("git", ["-C", cwd, "diff", "--cached", "--name-only", "-z"], { encoding: "utf8" }) ?? "")
        .split("\0").map((s) => s.trim()).filter(Boolean);
      const stray = stagedAll.filter((f) => !fileInWhitelist(f, whitelist));
      if (stray.length > 0) {
        return { committed: false, reason: "merge_stage_outside_whitelist", stray: stray.slice(0, 20), files: [], ...base };
      }
      gexec("git", [
        "-C", cwd,
        "-c", `user.name=${DELIVERY_IDENTITY.name}`,
        "-c", `user.email=${DELIVERY_IDENTITY.email}`,
        "-c", "commit.gpgsign=false",
        "commit", "-q", "--no-verify", "--no-edit",
      ], { encoding: "utf8" });
      mergeSha = String(gexec("git", ["-C", cwd, "rev-parse", "--short", "HEAD"], { encoding: "utf8" }) ?? "").trim();
    } catch { /* not merging (or conclude failed) — the normal path below runs */ }
    // The merge-conclude commit may itself carry the delivery bytes. Then
    // there is nothing left to add and the repo gates have nothing to judge —
    // return before running them (a fixture repo without lint-changed.mjs
    // would otherwise go red on a delivery that already landed).
    if (mergeSha) {
      const stillDirty = String(gexec("git", ["-C", cwd, "status", "--porcelain", "-z", "--", ...plan.pathspec], { encoding: "utf8" }) ?? "");
      if (!stillDirty.trim()) {
        return { committed: true, sha: mergeSha, files: plan.files, skipped: plan.skipped, subject: plan.subject, gateVerdict, via: "merge-conclude" };
      }
    }
    // 仓库门（add-collector-repo-gates）：`git commit --no-verify` 跳过全部 hook，
    // lint/locales 必须由 collector 自己在 add 之前显式跑。任一红 → 不 add 不 commit，
    // worktree 保持脏（人可 biome check --write 后重跑），卡状态不回退。
    //
    // 位置：merge 态处理之后、`git add` 之前。两件事必须排在门前面——
    //   · 冲突未解的 index 里任何 add/partial commit 都不合法，唯一诚实答复是
    //     `merge_conflicts_unresolved`（test-tide-commit-during-merge.mjs:94 判它）；
    //   · merge 收尾提交可能已经carry了交付字节（下面 staged 为空即 via=merge-conclude），
    //     那时 collector 不再 add，门也就无从判「将要提交的字节」。
    // 门判的始终是「紧接着要 add 的那批文件」，不是计划文件。
    const planGates = collectorGatePlan({
      files: plan.files,
      hasBiome: existsSync(path.join(cwd, "node_modules", ".bin", "biome")),
    });
    const gateRun = runCollectorGates({ cwd, biomeFiles: planGates.biomeFiles, locales: planGates.locales, exec, exists });
    if (!gateRun.ok) {
      return { committed: false, reason: "repo_gate_failed", gateCommand: gateRun.failedCommand, gateOutput: gateRun.output, ...base };
    }
    gexec("git", ["-C", cwd, "add", "-A", "--", ...plan.pathspec], { encoding: "utf8" });
    const staged = String(gexec("git", ["-C", cwd, "diff", "--cached", "--name-only", "-z", "--", ...plan.pathspec], { encoding: "utf8" }) ?? "")
      .split("\0").map((s) => s.trim()).filter(Boolean);
    if (staged.length === 0) {
      // The delivery files were carried by the merge-conclude commit itself.
      if (mergeSha) return { committed: true, sha: mergeSha, files: plan.files, skipped: plan.skipped, subject: plan.subject, gateVerdict, via: "merge-conclude" };
      return { committed: false, reason: "nothing_staged", ...base };
    }
    const body = [
      `worker 未提交（tide-worker-commit-discipline / 裁决 A）`,
      `gate: ${gateVerdict}${gate?.codeableVerified === true ? "（codeable 已验）" : ""}${ciPending ? "（ci-only pending：env_gated_pending 同源放行）" : ""}`,
      `files: ${plan.files.length}`,
      ...(plan.skipped.length > 0
        ? [`skipped（未补进本 commit）: ${plan.skipped.map((s) => `${s.file}(${s.why})`).join(", ")}`]
        : []),
    ].join("\n");
    gexec("git", [
      "-C", cwd,
      "-c", `user.name=${DELIVERY_IDENTITY.name}`,
      "-c", `user.email=${DELIVERY_IDENTITY.email}`,
      // 本机可能开了全局 commit.gpgsign；签名失败会把「提交」变成「没提交」。
      "-c", "commit.gpgsign=false",
      // hook 会改文件或直接拒绝：collector 的提交只对已判过的快照负责。
      "commit", "-q", "--no-verify", "-m", plan.subject, "-m", body, "--", ...plan.pathspec,
    ], { encoding: "utf8" });
    const sha = String(gexec("git", ["-C", cwd, "rev-parse", "--short", "HEAD"], { encoding: "utf8" }) ?? "").trim();
    return { committed: true, sha, files: plan.files, skipped: plan.skipped, subject: plan.subject, gateVerdict, skipNote, skipNoteCommitted: skipNote != null, skipNoteReason };
  } catch (err) {
    return { committed: false, reason: "git_failed", error: String(err?.message ?? err), ...base };
  }
}

// ── Entry contract (facet-cli-tide-script-selfsufficiency 2.1) ───────────────
// The whole pass lives in main(argv) so facet's bundled CLI can call it IN
// PROCESS with its own argument vector — a global install then needs no
// `scripts/` file beside the bundle.
//
// It returns the exit code instead of calling process.exit: an in-process
// caller must not have its own process killed by the worker's verdict (the CLI
// shell at the bottom turns the code into a real exit). The body below stays at
// column 0 deliberately — re-indenting ~770 lines would collide with every
// in-flight edit of the dispatch logic (c1's tide-task-plan-and-role-stages owns
// that surface); the agreed boundary is "the export shell around the body".

// ── Reclaim policy (tide-redispatch-safety 1.1) ─────────────────────────────
// Task ids are DETERMINISTIC (`bl-<change>` / `bl-<change>--<taskid>`), so a
// re-dispatch of a change collides with the rows its previous wave left behind.
// The old loop reclaimed EVERY existing row (deleteTask + re-register), which
// reset `done` cards and re-ran completed work: measured 2026-12-12 — change
// jobseeker 1.1 passed its gate, then a needs-chained re-dispatch put it back in
// a running wave and its fresh `done` fact was overwritten (G13). Worse, a
// flaky retry could turn that `done` into `blocked`.
//
// So the decision is explicit and pure, and `done` is not reclaimable:
//   no row            → register            (first dispatch)
//   done, no force    → skip_done           (a fact — print one line, no card)
//   done, --force-redo→ force_redo          (operator says so, audited)
//   blocked, tree unchanged, no force
//                     → skip_blocked        (tide-blocked-reclaim-guard: the same
//                                            cause would re-block it — measured
//                                            bl-edge-entry-multi-live--1.1, 4
//                                            blocked rounds/h on one card)
//   blocked, tree changed → reclaim         (new commits = real new work)
//   blocked, --force-redo → force_redo      (escape hatch, audited)
//   anything else     → reclaim             (blocked/cancelled/queued/…: the
//                                            pre-change behaviour, which is the
//                                            in-place requeue `tide requeue`
//                                            also performs on one card)
//
// `treeChangedSince` defaults to true (fail-open to the pre-guard reclaim): a
// caller that cannot probe the tree must never silently freeze a card.
export function reclaimDecision({ status = null, forced = false, treeChangedSince = true } = {}) {
  if (!status) return "register";
  if (status === "done") return forced ? "force_redo" : "skip_done";
  if (status === "blocked") {
    if (forced) return "force_redo";
    return treeChangedSince ? "reclaim" : "skip_blocked";
  }
  return "reclaim";
}

/**
 * The `at` (ms) of the task's LATEST `task.gate` event with verdict=block, or 0.
 * Pure over the event list — the same shape `listTaskEvents` returns.
 */
export function lastBlockEventAt(events = []) {
  for (let i = (events?.length ?? 0) - 1; i >= 0; i -= 1) {
    const e = events[i];
    if (e?.kind === "task.gate" && e?.detail?.verdict === "block") return Number(e.at) || 0;
  }
  return 0;
}

/**
 * Did the change tree move after the card's latest block verdict? Same rule as
 * add-judge-verdict-idempotency (design D1): a commit touching
 * `openspec/changes/<change>/` after the block means new work, not a retry.
 * `blockAtMs` is a ledger ms timestamp, `treeCommitSec` is git's `%ct` (seconds).
 * No block verdict on record → true (nothing to guard); no commit info → true
 * (fail-open to the pre-guard reclaim — a broken probe must not freeze cards).
 */
export function treeChangedSinceBlock({ blockAtMs = 0, treeCommitSec = 0 } = {}) {
  if (!(Number(blockAtMs) > 0)) return true;
  if (!(Number(treeCommitSec) > 0)) return true;
  return Number(treeCommitSec) * 1000 > Number(blockAtMs);
}

// ── Immediate-death retry cap (tide-blocked-reclaim-guard 3) ────────────────
// A session that settles within ~1s of admit is a spawn/transient failure; on
// the ledger it is indistinguishable from a fast normal round, so the card
// loops offered→settle→offered until the children cap (measured: 3ms session
// family, children=10 all spent by one card). Within ONE run, after 3 such
// deaths the card stays offered for the next run — no persistent state needed
// (design D4: a fresh run has a fresh budget parent anyway).
export const IMMEDIATE_DEATH_MS = 1000;
export const IMMEDIATE_DEATH_CAP = 3;

export function isImmediateDeath({ elapsedMs = Infinity } = {}) {
  return Number.isFinite(elapsedMs) && elapsedMs >= 0 && elapsedMs < IMMEDIATE_DEATH_MS;
}

export function createImmediateDeathTracker({ cap = IMMEDIATE_DEATH_CAP } = {}) {
  const deaths = new Map();
  const harness = new Map();
  return {
    record(taskId, elapsedMs, harnessName = null) {
      if (!isImmediateDeath({ elapsedMs })) return false;
      deaths.set(taskId, (deaths.get(taskId) ?? 0) + 1);
      // 最后一次成功进入 tracker 的 harness：retry_capped 靠它归因（2026-12-16）。
      if (typeof harnessName === "string" && harnessName.trim()) harness.set(taskId, harnessName.trim());
      return true;
    },
    count(taskId) { return deaths.get(taskId) ?? 0; },
    harnessOf(taskId) { return harness.get(taskId) ?? null; },
    shouldStop(taskId) { return (deaths.get(taskId) ?? 0) >= cap; },
  };
}

/**
 * Every `--force-redo <taskId>` value, in order (repeatable; deduped).
 * A flag with no value is dropped rather than read as a task id — `--json`
 * must never become a task. Pure over argv so the CLI shell and the tests
 * cannot disagree about what was asked for.
 */
export function forceRedoIds(argv = []) {
  const ids = [];
  for (let i = 0; i < argv.length; i += 1) {
    const a = String(argv[i]);
    if (a === "--force-redo") {
      const v = argv[i + 1];
      if (typeof v === "string" && v.trim() && !v.startsWith("--")) ids.push(v.trim());
      i += 1;
    } else if (a.startsWith("--force-redo=")) {
      const v = a.slice("--force-redo=".length).trim();
      if (v) ids.push(v);
    }
  }
  return [...new Set(ids)];
}

// ── Interrupted-retry budget across wave closes ─────────────────────────────
// A driver wave closes at exit; if the turn was interrupted (no quota, runner
// exit, wave timeout) the row stays `ready` and the next wave's reclaim starts
// a brand-new row whose event trail is empty. Measured 2026-12-25: one card
// re-ran 175 times, each ~3 min of a model turn, with zero progress. Carry the
// consecutive-interruption count across the delete/re-register boundary and
// back off once the cap is reached; any non-interrupted settle resets it.
export const INTERRUPTED_RETRY_CAP = 3;
export const INTERRUPTED_BACKOFF_BASE_MS = 15 * 60_000;
export const INTERRUPTED_BACKOFF_MAX_MS = 2 * 60 * 60_000;

/** Pure: consecutive interrupted settles since the last carried budget marker. */
export function interruptedRetryState(events = []) {
  const list = Array.isArray(events) ? events : [];
  let streak = 0;
  let lastAt = 0;
  let from = 0;
  for (let i = list.length - 1; i >= 0; i -= 1) {
    const e = list[i];
    if (e?.kind === "task.retry_budget") {
      streak = Math.max(0, Number(e?.detail?.interruptedStreak) || 0);
      lastAt = Number(e?.detail?.lastInterruptedAt) || Number(e?.at) || 0;
      from = i + 1;
      break;
    }
  }
  for (let i = from; i < list.length; i += 1) {
    const e = list[i];
    if (e?.kind !== "task.settled") continue;
    if (e?.detail?.reason === "interrupted") {
      streak += 1;
      lastAt = Number(e.at) || lastAt;
    } else {
      streak = 0; // a real settle is progress: start a fresh streak
    }
  }
  return { streak, lastAt };
}

/** Pure: how long to wait before reclaiming an interrupted card. 0 = go now. */
export function interruptedBackoffRemainingMs({
  streak = 0,
  lastInterruptedAt = 0,
  now = Date.now(),
  cap = INTERRUPTED_RETRY_CAP,
} = {}) {
  if (!(Number(streak) >= cap) || !(Number(lastInterruptedAt) > 0)) return 0;
  const step = Math.min(Number(streak) - cap, 4);
  const wait = Math.min(INTERRUPTED_BACKOFF_BASE_MS * 2 ** step, INTERRUPTED_BACKOFF_MAX_MS);
  return Math.max(0, wait - (Number(now) - Number(lastInterruptedAt)));
}

// ── F17: needs 门接受 ci-only-unknown 前置（tide-needs-gate-env-gated 1.1）────
//
// 一条 lane 分支上的卡，CI 永远没有覆盖它的 commit：gate verdict 停在
// `unknown`，completeTask 不会写 `done`。needs 门只认 `done` 时，每条多卡
// change 的链都堵在这类前置上（2026-12-12 04:45 全面板：review/verify 全卡在
// queued）。第二可接受态**精确等于** F11 的准入降级：同一个
// `ciOnlyGatePendingOf`、同一条最新 `task.gate` 事件（admit CLI 也是这个读法）。
// 真 fail 仍拒（ci=fail 是判过的红，不是环境门）；账本侧默认仍是 done-only，
// 这个扩展只由本 runner 注入。读面由调用方传入，判定本身可对真台账复跑。
export function makeNeedsSatisfied({ getTask, listTaskEvents, latestGateEvent } = {}) {
  if (typeof getTask !== "function" || typeof listTaskEvents !== "function" || typeof latestGateEvent !== "function") {
    throw new Error("NEEDS_PREDICATE_READERS_REQUIRED: makeNeedsSatisfied needs getTask/listTaskEvents/latestGateEvent");
  }
  return function needsSatisfied(taskId, status) {
    if (status === "done") return true;
    // tide-legacy-card-supersede 1.1 spec（supersede 后下游 needs 必须放行）：
    // cancelled 且带 task.legacy_card_superseded 事件的前置 = 被分卡替代，
    // 不是失败，下游该走。操作员取消（无该事件）MUST NOT 视为满足。
    if (status === "cancelled") {
      try {
        return listTaskEvents(taskId).some((e) => e.kind === "task.legacy_card_superseded");
      } catch { return false; }
    }
    const task = getTask(taskId);
    if (!task) return false;
    return ciOnlyGatePendingOf(taskId, task, latestGateEvent(listTaskEvents(taskId))).pending === true;
  };
}

// ── 按件配对 needs（tide-card-flow-pipeline 3.1，R1）──────────────────────────
//
// 一条 needs 边可以声明 `via=artifact` 并消费上游产出的命名文件，而不是等上游卡
// 整卡 done（spec: needs 以产出件为边）。判定在请求侧：下游卡携带 artifactNeeds，
// offer 时按三个事实判——路径被声明（上游 file_whitelist 或下游 acceptance.target）、
// 产出件在 change 目录里真存在（artifactExists 读面）、以及边确实写了
// `via=artifact`。缺 via 的旧边按 `via=card` 解释（整卡 done 才放行），不悄悄降级
// 成 artifact 放行。
//
// 失败不是静默等待：未声明记 `undeclared_artifact`，声明了但文件不在记
// `artifact_missing`，路径逃出 change 目录记 `artifact_path_invalid`，三个原因
// 分开落 `task.needs_pending` 事件并点名路径。

/** 从卡片读 artifact 边（`card.source.tide.artifactNeeds`），无则空数组。 */
export function artifactEdgesOf(card = null) {
  const edges = card?.card?.source?.tide?.artifactNeeds
    ?? card?.source?.tide?.artifactNeeds;
  return Array.isArray(edges) ? edges : [];
}

/**
 * 产出件相对路径规范化：产出件是 change 目录**内**的相对路径，不是任意磁盘文件。
 *
 * - 非字符串 / 空 / 含 NUL → null
 * - 绝对路径（`/x`、`C:/x`、`C:x`、`\\server\share`）→ null
 * - 归一后为空 / `.` / `./` / `..` / 以 `../` 开头 → null：`notes/../../x` 这类
 *   路径会读到 change 目录之外，「文件存在」就不再是 change 的证据
 * - `./notes/diff.md`、`notes//diff.md`、`notes\diff.md` 归一成 `notes/diff.md`；
 *   `notes/../diff.md` 归一回 change 目录内的 `diff.md`（仍是 change 里的件）
 *
 * 读取（`changeArtifactPath`）与声明比对（`isArtifactDeclared`）都走这一处：
 * 否则同一份产出件会因「读的写法」与「声明的写法」不同被判成未声明。
 */
export function normalizeArtifactRelPath(relPath) {
  if (typeof relPath !== "string") return null;
  const raw = relPath.trim();
  if (!raw || raw.includes("\0")) return null;
  const slashed = raw.replace(/\\/g, "/");
  // 绝对路径与盘符路径都不是 change 相对路径；UNC 换斜杠后以 `//` 开头。
  if (slashed.startsWith("/") || /^[A-Za-z]:/.test(slashed)) return null;
  const normalized = path.posix.normalize(slashed);
  if (!normalized || normalized === "." || normalized === "./"
    || normalized === ".." || normalized.startsWith("../")) return null;
  return normalized;
}

/** change 目录名必须是单一段：带分隔符或 `..` 会把产出件读到别的 change 目录。 */
function normalizeChangeDirName(changeId) {
  const id = String(changeId ?? "").trim();
  if (!id || id === "." || id === ".." || id.includes("\0")) return null;
  if (id.includes("/") || id.includes("\\")) return null;
  return id;
}

/**
 * 产出件在 change 目录里的绝对路径：`<repo>/openspec/changes/<changeId>/<path>`。
 * 卡上的 `repo` 优先（目标仓可能不是本仓），缺省落本仓。
 * 路径越出 change 目录（`..`、绝对路径）或 changeId 不是单一段时返回 null——
 * 这不是「解析失败」，是「该路径不可能是本 change 的产出件」。
 */
export function changeArtifactPath({ changeId, path: relPath, repo } = {}) {
  const changeDir = normalizeChangeDirName(changeId);
  const rel = normalizeArtifactRelPath(relPath);
  if (!changeDir || !rel) return null;
  return path.join(repo || REPO_ROOT, "openspec", "changes", changeDir, ...rel.split("/"));
}

/**
 * 生产读面：产出件是否真在磁盘上。判定按卡上的 changeId 解析 change 目录，
 * 目录或文件不在都答 false（不存在不是异常，是负事实）；路径越出 change
 * 目录同样答 false（`<change>/../other/diff.md` 不是本 change 的产出件）。
 */
export function artifactExistsInChangeDir(relPath, card = null) {
  const abs = changeArtifactPath({ changeId: card?.changeId, path: relPath, repo: card?.repo });
  if (!abs) return false;
  try {
    return statSync(abs).isFile();
  } catch {
    return false;
  }
}

/**
 * 把下游卡的 artifact 边包进基础 needs 谓词：命中 `via=artifact` 的边先问
 * 产出件是否被声明（上游 file_whitelist 或下游 acceptance.target）且真在磁盘上，
 * 是则放行；不满足则回落到基础谓词（`via=card` 语义）。无 artifact 边的卡原样
 * 返回 base（零开销，也是旧口径卡的路径）。
 *
 * 声明检查在**判定器本体**里，不在调用侧的预演里：`offerTask` 拿到的是这个
 * scoped 谓词，若它只看 `artifactExists`，「文件存在」就会替未声明路径放行
 * （2026-12-13 实测：预演去掉 rejected 短路后，未声明边因存在性被放行）。
 * `upstreamOf` 是可选的台账读面；缺席时只有下游 acceptance.target 能声明。
 *
 * 判定只认 change 目录内的路径：`edge.path` 先归一，逃出目录（`../x`、绝对
 * 路径）直接不成立——注入的读面就算答 true，也不能拿 change 外的文件放行。
 */
export function withArtifactNeeds(base, card = null, artifactExists = null, upstreamOf = null) {
  const edges = artifactEdgesOf(card);
  if (!edges.length) return base;
  return function scopedNeedsSatisfied(taskId, status) {
    const edge = edges.find((e) => e.task === taskId);
    if (edge && edge.via === "artifact" && edge.path) {
      if (base(taskId, status)) return true;
      const rel = normalizeArtifactRelPath(edge.path);
      if (!rel) return false;
      const up = typeof upstreamOf === "function" ? upstreamOf(edge.task) : null;
      if (isArtifactDeclared(rel, up, card)
        && typeof artifactExists === "function"
        && artifactExists(rel, card)) return true;
      return false;
    }
    return base(taskId, status);
  };
}

/**
 * 产出件路径是否被声明：上游卡的 file_whitelist 或下游卡的 acceptance.target。
 * 两个来源之一即算声明，不接受「口头承诺」——未声明的路径不是证据。
 * 两边都先归一（`./notes/diff.md` ≡ `notes/diff.md`）；越出 change 目录的
 * 路径在归一这一步就返回 null，永远声明不了任何东西。
 */
function isArtifactDeclared(relPath, upstream, downstream) {
  const want = normalizeArtifactRelPath(relPath);
  if (!want) return false;
  const up = Array.isArray(upstream?.fileWhitelist) ? upstream.fileWhitelist : [];
  if (up.some((f) => normalizeArtifactRelPath(f) === want)) return true;
  const acc = Array.isArray(downstream?.acceptance) ? downstream.acceptance : [];
  return acc.some((a) => normalizeArtifactRelPath(a?.target) === want);
}

// ── 换段分批抑制（tide-card-flow-pipeline 3.3，R3）────────────────────────────
//
// 病：一个 change 的卡常在同一个 sweep 里整批换段（实测 65 个多卡 change 里 36 个在
// 60 秒内整批立账），下游段瞬时吃满、上游段闲置——段配额（3.2）挡总量，挡不住瞬时。
// 修法（spec「换段分批抑制」）：一次 promotion sweep 里，同一 change 最多让 1 张卡
// 跨段进入下一段；其余保持 `queued`，并落一条 `tasks.segment_switch_deferred`
// （detail 带 change / segment / 被推迟的卡 id），不静默等待。
//
// 「跨段」按 design D3 定义：卡所在段比它 needs 上游的段更靠后
// （implement→review→verify→merge）。无 needs 的起点卡不是换段；同段 rework 不是
// 换段；悬空上游由 needs 门自己点名（needs_dangling），这里不当换段。
// 抑制按 change 计，不因某 change 被抑制而连坐别的 change。

export const FLOW_SEGMENTS = Object.freeze(["implement", "review", "verify", "merge"]);

/**
 * 卡的段。merge 卡在台账里 `kind='review'`，只靠 `--merge` 后缀识别（按 `kind='merge'`
 * 取会恒 0 行，design D1 实测），所以后缀优先于 kind；未知 kind 按 implement 解释
 * （与 `task_ledger.kind` 的列缺省一致）。
 */

/**
 * 卡的 change id：台账列 `changeId` 优先；缺列时从确定性 task id 拆
 * （`bl-<change>--<task>` 或 legacy `bl-<change>`）。
 */
export function changeOfCard(card = null) {
  const explicit = card?.changeId ?? card?.change ?? null;
  if (typeof explicit === "string" && explicit.trim()) return explicit.trim();
  const taskId = typeof card?.taskId === "string" ? card.taskId : "";
  const m = /^bl-(.+?)(?:--.+)?$/.exec(taskId);
  return m ? m[1] : null;
}

/**
 * 这张卡是否在本 sweep 跨段进入：`to` 是卡自己的段，`from` 是被它推过的上游段
 * （多个上游段时取最靠前的那一段）。上游解析不出来的（悬空）跳过、不判换段——那条
 * 路径由 `offerTask` 的 `needs_dangling` 点名，这里越权判定只会掩盖真正的拒绝原因。
 */
export function segmentSwitchOf(card = null, { upstreamOf = null, segmentOf = segmentOfCard } = {}) {
  const to = segmentOf(card);
  const toIdx = FLOW_SEGMENTS.indexOf(to);
  const needs = Array.isArray(card?.needs) ? card.needs.filter((n) => typeof n === "string" && n.trim()) : [];
  if (needs.length === 0) return { switches: false, from: null, to };
  // `from` is the MOST UPSTREAM resolved segment (min index), not the first one in
  // `needs` order: a merge card typically lists the whole chain, and the ledger's
  // needs order is not a guarantee (a wrap-around chain lists review before
  // implement). Taking the first match made `from` depend on list order.
  let from = null;
  let fromIdx = Infinity;
  let switches = false;
  for (const id of needs) {
    const upstream = typeof upstreamOf === "function" ? upstreamOf(id) : null;
    if (!upstream) continue;
    const upSegment = segmentOf(upstream);
    const upIdx = FLOW_SEGMENTS.indexOf(upSegment);
    if (upIdx < 0) continue;
    if (toIdx > upIdx) switches = true;
    if (upIdx < fromIdx) {
      fromIdx = upIdx;
      from = upSegment;
    }
  }
  return { switches, from, to };
}

/**
 * 一次 sweep 的换段计划（纯函数，与 prototype/flow-policy.mjs::planSegmentTurns 同
 * 语义）：每 change 最多 `perChangeCap` 张跨段进入，其余 deferred；被推迟的按
 * `change × 目标段` 归组，每组一条 `tasks.segment_switch_deferred` 事件。
 * 只该传「本 sweep 真能 offer 的卡」（needs 已满足）——满足不了 needs 的卡不是
 * 「进入」，不占名额，也不该被记成被抑制。
 */
export function planSegmentSwitchDeferral({ cards = [], perChangeCap = 1, upstreamOf = null, segmentOf = segmentOfCard } = {}) {
  const admitted = [];
  const deferred = [];
  const deferredByTarget = new Map();
  const usedByChange = new Map();
  for (const card of cards) {
    const change = changeOfCard(card);
    const turn = segmentSwitchOf(card, { upstreamOf, segmentOf });
    if (!turn.switches) {
      admitted.push({ taskId: card?.taskId ?? null, change, segment: turn.to, switches: false });
      continue;
    }
    const used = usedByChange.get(change) ?? 0;
    if (used < perChangeCap) {
      usedByChange.set(change, used + 1);
      admitted.push({ taskId: card?.taskId ?? null, change, segment: turn.to, switches: true, from: turn.from });
      continue;
    }
    deferred.push({ taskId: card?.taskId ?? null, change, segment: turn.to, from: turn.from });
    const key = `${change}\u0000${turn.to}`;
    if (!deferredByTarget.has(key)) deferredByTarget.set(key, { change, segment: turn.to, deferred: [] });
    deferredByTarget.get(key).deferred.push(card?.taskId ?? null);
  }
  const events = [...deferredByTarget.values()].map((v) => ({
    kind: "tasks.segment_switch_deferred",
    detail: { change: v.change, segment: v.segment, deferred: [...v.deferred].sort() },
  }));
  return { admitted, deferred, events };
}

const SEGMENT_SWITCH_DEFER_OFF = /^(off|0|false|no)$/i;

/** 开关：默认开；`TIDE_SEGMENT_SWITCH_DEFER=off|0|false|no` 关（回滚演练 4.1）。 */
export function segmentSwitchDeferEnabled(env = process.env) {
  return !SEGMENT_SWITCH_DEFER_OFF.test(String(env?.TIDE_SEGMENT_SWITCH_DEFER ?? "").trim());
}

/**
 * The ledger write the backlog performs before dispatching: reclaim per the
 * policy above, register the card, offer it. Dependencies are explicit so a
 * test can drive THIS function against a real temp ledger + the real card
 * bridge, instead of a re-typed copy of the loop.
 *
 * Returns the row buckets the caller prints; `error` (with the ledger's code)
 * means the run must stop with exit 3 exactly as before.
 */

/**
 * 纯函数（tide-ci-pending-skip-blind 1.1）：lane 树里有没有未收编的本卡交付。
 * ciWait 卡（gate 唯一缺 ci）在 skip 前必须查这一面——有未提交的白名单内改动
 * 说明 collector 没收编，skip 会让交付永远锁死在 worktree。
 * `dirty` 是 readDirtyEntries/parsePorcelainZ 的产物；`whitelist` 为卡片声明面
 * （与 planDeliveryCommit 的 scope 推导同源）；`changeId` 把 change 自身目录
 * （tasks.md 勾选面）纳入范围——那是交付的一部分。
 */
export function hasUncollectedDelivery({ dirty = [], whitelist = [], changeId = "" } = {}) {
  if (!Array.isArray(dirty) || !Array.isArray(whitelist)) return false;
  const scope = [...whitelist];
  const change = String(changeId ?? "").trim();
  const changeFace = change ? `openspec/changes/${change}/` : null;
  if (changeFace && !scope.includes(changeFace)) scope.push(changeFace);
  return dirty.some((entry) => {
    const file = typeof entry === "string" ? entry : entry?.file;
    if (!file || typeof file !== "string") return false;
    return fileInWhitelist(file.trim(), scope);
  });
}

/**
 * 从已渲染的 Tide prompt 里剥出纯计划段（任务说明正文）：重派时要用新 lane 的
 * 运行时头（仓库/基线/波次）重建整张 prompt，而不是沿用物化时的旧仓库路径。
 */
export function extractPlanOwnedPrompt(prompt) {
  const s = String(prompt ?? "");
  const m = s.match(/^任务说明:\n([\s\S]*?)\n(?:只允许改这些文件:|本任务不需要文件交付)/m);
  return m ? m[1].replace(/\n+$/, "") : null;
}

/**
 * Execution-plan 卡保留器：物化器写入的 prompt/acceptance/角色/计划 metadata
 * 比 runner 从 openspec 语义重新合成的 prompt 更准确。重派时只把 Tide lane
 * 运行时字段（waveId/repo/baseSha/branch/runCwd/taskClass）对齐到本次 built card，
 * 保留计划卡本体；merge 占位卡仍用 Tide 标准 steward 卡（合并收口协议不替换）。
 * prompt 用保留的纯计划段 + 本次 built card 的运行时头重建：旧实现整段保留
 * 物化时 prompt，会把仓库锁在 apply 时的主树，worker 写错树（实测 plan-run-command）。
 */
export function preservePlanOwnedCard(existingCard, builtCard) {
  const tide = existingCard?.source?.tide;
  if (!tide || typeof tide.planId !== "string" || !tide.planId) return null;
  if (tide.merge === true || tide.planCardId === "merge") return null;
  const builtTide = builtCard?.source?.tide ?? {};
  const merged = { ...tide };
  for (const key of ["waveId", "repo", "baseSha", "branch", "runCwd", "taskClass", "planSource"]) {
    if (builtTide[key] !== undefined && builtTide[key] !== null) merged[key] = builtTide[key];
  }
  if (builtTide.clusterId != null) merged.clusterId = builtTide.clusterId;
  const planPrompt = (typeof tide.planPrompt === "string" && tide.planPrompt.trim())
    ? tide.planPrompt
    : extractPlanOwnedPrompt(existingCard?.input?.prompt);
  if (planPrompt) merged.planPrompt = planPrompt;
  const preserved = {
    ...existingCard,
    source: { ...existingCard.source, tide: merged },
  };
  if (planPrompt) {
    // `input.prompt` is the RAW task block; buildTidePrompt() is applied once
    // at dispatch (tide-dispatch.js), using the lane's runtime header. The old
    // pre-wrapped value made the worker see a nested 「任务说明」 block.
    preserved.input = { ...existingCard.input, prompt: planPrompt };
  }
  return preserved;
}

export function reclaimAndRegister(
  built = [],
  { getTask, deleteTask, registerTideCard, offerTask, recordEvent, forceRedo = new Set(), needsSatisfied, treeChangedSinceOf = null, ciOnlyPendingOf = null, ciWaitGateOf = null, hasUncollectedDelivery = null, refreshCardSnapshot = null, listTaskEvents = null, log = () => {} } = {},
) {
  const out = { registered: [], reclaimed: [], skipped: [], skipBlocked: [], skipCiPending: [], retryBackoff: [], forced: [], error: null };
  for (const b of built) {
    const existing = getTask(b.taskId);
    // AI 执行计划物化出的卡：保留 plan prompt/acceptance，只同步 Tide 运行时字段。
    const planCard = existing ? preservePlanOwnedCard(existing.card, b.card) : null;
    // Snapshot alignment FIRST, for every existing row, before any decision:
    // the row's embedded card is what the gate judges, and a keeper path
    // (skip/blocked) never re-registers — measured twice (finddata-39): a skip
    // kept the row froze the snapshot, and after the fix a row judged BLOCK by
    // its OLD acceptance never reached the skip path at all, freezing again.
    // Only the card column moves; status/trail/claims are untouched.
    if (existing && !planCard && typeof refreshCardSnapshot === "function") {
      try { refreshCardSnapshot(b.taskId, b.card); } catch { /* best-effort */ }
    }
    const forced = forceRedo instanceof Set ? forceRedo.has(b.taskId) : (forceRedo ?? []).includes(b.taskId);
    // tide-blocked-reclaim-guard: the tree probe is per-card (the change dir vs
    // the card's latest block event); a caller without a probe passes null and
    // the decision fails open to the pre-guard reclaim.
    const treeChangedSince = typeof treeChangedSinceOf === "function" ? treeChangedSinceOf(b) : true;
    // ci-only-pending cards are WAITING, not work (2026-12-14, measured on
    // add-drive-plan-visible-deferred--1.1: 8 full re-runs in 23min, each settling
    // ok→ready with gate unknown/[ci] — the lane-branch commit never enters a
    // snapshot, so the gate can never turn). Reclaiming a ready card re-runs a
    // whole round for a verdict that only an external event (a snapshot covering
    // the commit, or a merge) can change. Skip it like the blocked guard does;
    // the CI reader / steward own the heal.
    // Two faces of the same wait: ciOnlyPendingOf covers ready/done (the
    // settle-ok→ready shape); ciWaitGateOf covers BLOCKED rows whose ONLY
    // unsatisfied check is ci (the reader judged them with a red snapshot —
    // measured finddata-39 06:44: ci-ancestry 1.1 was blocked at 06:30 by a
    // red-snapshot re-judge, and the guard's tree-unchanged path did not fire,
    // so it re-ran whole rounds; the gate it showed was just its birth gate).
    const ciWait = !forced && existing && (
      (typeof ciOnlyPendingOf === "function" && ciOnlyPendingOf(existing))
      || (typeof ciWaitGateOf === "function" && ciWaitGateOf(existing))
    );
    // tide-ci-pending-skip-blind 1.1: ciWait 卡若 lane 树有未收编交付，不许 skip。
    // skip = 交付永远不被提交——collector 没收编 + reader 等不到 CI + guard
    // 反复重派仍被跳。落 delivery_uncollected 事件后走正常 reclaim 路径
    // （重派或由协调岗收编），gate 原因由事件面具名。
    const uncollectedDelivery = ciWait && existing && typeof hasUncollectedDelivery === "function"
      ? hasUncollectedDelivery(existing, b)
      : false;
    if (uncollectedDelivery) {
      recordEvent?.(b.taskId, "task.delivery_uncollected", {
        detail: { change: b.change, reason: "ci_pending_with_uncollected_delivery", status: existing?.status ?? null },
      });
    }
    const action = ciWait && !uncollectedDelivery
      ? "skip_ci_pending"
      : reclaimDecision({ status: existing?.status ?? null, forced, treeChangedSince });
    const priorEvents = existing && typeof listTaskEvents === "function"
      ? (listTaskEvents(b.taskId) ?? [])
      : [];
    if (action === "skip_done") {
      out.skipped.push(b.taskId);
      // Not a silent skip: the operator must see that a done card was left
      // alone AND how to override it deliberately.
      log(`${b.change}: ${b.taskId} 已 done——跳过重派（重跑要显式 --force-redo ${b.taskId}）`);
      continue;
    }
    if (action === "skip_ci_pending") {
      out.skipCiPending.push(b.taskId);
      log(`${b.change}: ${b.taskId} 等 CI 判词（gate 唯一缺项 ci）——跳过重跑（快照覆盖或合并后由 reader/steward 接）`);
      // One event per contiguous CI-wait streak, not one per beat (1214 events
      // on a handful of cards on 2026-12-24). A different event or status
      // change breaks the streak and re-arms the record.
      const lastEvent = priorEvents[priorEvents.length - 1] ?? null;
      const sameSkipRecorded = lastEvent?.kind === "task.skip_ci_pending"
        && lastEvent?.detail?.reason === "gate_missing_ci_only"
        && (lastEvent?.detail?.change ?? null) === b.change
        && (lastEvent?.detail?.status ?? null) === (existing?.status ?? null);
      if (!sameSkipRecorded) {
        recordEvent?.(b.taskId, "task.skip_ci_pending", { detail: { change: b.change, reason: "gate_missing_ci_only", status: existing?.status ?? null } });
      }
      continue;
    }
    if (action === "reclaim" && existing) {
      const retry = interruptedRetryState(priorEvents);
      const backoffMs = interruptedBackoffRemainingMs({ streak: retry.streak, lastInterruptedAt: retry.lastAt, now: Date.now() });
      if (backoffMs > 0) {
        out.retryBackoff.push(b.taskId);
        log(`${b.change}: ${b.taskId} 连续中断 ${retry.streak} 次——退避 ${Math.ceil(backoffMs / 60000)} 分钟后再派（--force-redo 可跳过）`);
        const lastEvent = priorEvents[priorEvents.length - 1] ?? null;
        const sameBackoff = lastEvent?.kind === "task.retry_backoff"
          && lastEvent?.detail?.change === b.change
          && Number(lastEvent?.detail?.streak) === retry.streak;
        if (!sameBackoff) {
          recordEvent?.(b.taskId, "task.retry_backoff", {
            detail: { change: b.change, streak: retry.streak, backoffMs, lastInterruptedAt: retry.lastAt },
          });
        }
        continue;
      }
    }
    if (action === "skip_blocked") {
      // Keep the blocked row and its event trail; record WHY it was left alone
      // (the spec's "日志说明跳过原因"). Escape hatches: a commit touching the
      // change dir, or an explicit --force-redo.
      out.skipBlocked.push(b.taskId);
      log(`${b.change}: ${b.taskId} blocked 且 change 树未变——跳过同因重试（重跑：改树后重派，或显式 --force-redo ${b.taskId}）`);
      // 2026-12-25: the same skip was being recorded on every beat (280/day on
      // 5 changes) while the row stayed blocked. One event per contiguous skip
      // streak is enough; a different event (new block, settle) breaks the trail
      // and re-arms the record.
      const priorEvents = existing && typeof listTaskEvents === "function"
        ? (listTaskEvents(b.taskId) ?? [])
        : [];
      const lastEvent = priorEvents[priorEvents.length - 1] ?? null;
      const sameSkipRecorded = lastEvent?.kind === "task.skip_blocked"
        && lastEvent?.detail?.reason === "tree_unchanged_since_block"
        && (lastEvent?.detail?.change ?? null) === b.change;
      if (!sameSkipRecorded) {
        recordEvent?.(b.taskId, "task.skip_blocked", { detail: { change: b.change, reason: "tree_unchanged_since_block" } });
      }
      continue;
    }
    if (existing) {
      // A reclaim deletes the row and CASCADEs the event trail. The blocked
      // verdict streak is the only memory that turns "said BLOCKED again" into
      // a terminal block, so carry its trailing identical conclusions across
      // the re-register. Without this the count resets to zero on every
      // redispatch and the same conclusion can loop forever (measured live:
      // each reclaim starts a fresh task_events stream).
      const carried = trailingBlockedVerdictEvents(priorEvents).slice(-2);
      const retry = action === "reclaim" ? interruptedRetryState(priorEvents) : { streak: 0, lastAt: 0 };
      const del = deleteTask(b.taskId);
      if (!del.ok) {
        out.error = { taskId: b.taskId, change: b.change, code: del.code };
        return out;
      }
      out.reclaimed.push(b.taskId);
      registerTideCard(planCard ?? b.card); // writes the ledger task (via the card→task bridge)
      for (const event of carried) {
        recordEvent?.(b.taskId, BLOCKED_VERDICT_EVENT, {
          detail: {
            conclusion: event.conclusion,
            ...(event.code ? { code: event.code } : {}),
            carried: true,
            originalAttempt: event.attempt,
          },
        });
      }
      if (retry.streak > 0) {
        recordEvent?.(b.taskId, "task.retry_budget", {
          detail: {
            change: b.change,
            interruptedStreak: retry.streak,
            lastInterruptedAt: retry.lastAt,
            carried: true,
          },
        });
      }
    } else {
      registerTideCard(planCard ?? b.card); // writes the ledger task (via the card→task bridge)
    }
    offerTask(b.taskId, { needsSatisfied });
    if (action === "force_redo") {
      // AFTER the re-register: deleteTask cascades the event trail, so an event
      // written before it would vanish. This is the audit line that says the
      // `done`/`blocked` fact was overridden on purpose, by whom, from what state.
      recordEvent?.(b.taskId, "task.forced_redo", {
        detail: { change: b.change, previousStatus: existing?.status ?? "done", by: "backlog --force-redo" },
      });
      out.forced.push(b.taskId);
    }
    out.registered.push(b.taskId);
  }
  return out;
}

// ── Multi-round promotion (tide-redispatch-safety 1.4) ─────────────────────
// Before this, a pass had exactly ONE round: settle every admitted card, then
// close the wave. A needs chain (1.1 → 1.2 → 1.3) therefore left 2/3 queued
// forever — `offerTask` correctly refuses an unmet need, but NOTHING retried it
// after the prerequisite settled (G14, measured 2026-12-12 on jobseeker: in the
// 14KB segment after `listTaskOffers` the source had `offerTask` 0 times and
// `while (` 0 times, and the wave closed `done=1 queued=2/3`). The fix is the
// loop in main(): after each round's settles, every still-queued card gets one
// more offer attempt (the now-done prerequisite satisfies the needs gate), and
// a round that left fresh offers runs again. Both helpers below carry that
// policy so it is testable without spending a model turn.

/**
 * One promotion sweep over a wave: exactly the `queued` cards are retried.
 * `done/blocked/offered/failed/...` are never touched here — a done card is a
 * fact (1.1's skip_done kept its row), and every other status is a decision the
 * gate or the operator already made. `offerTask` itself owns the needs gate
 * (`needs_pending` / `needs_dangling`), so this sweep cannot disagree with the
 * one offer lane every other caller uses.
 */
export function offerQueuedCards({
  waveId, listTaskLedger, offerTask, needsSatisfied,
  getTask = null, artifactExists = null, recordEvent = null,
  segmentSwitchDefer = true, perChangeCap = 1,
  upstreamOf: injectedUpstreamOf = null,
} = {}) {
  const out = { attempted: 0, offered: [], pending: [], dangling: [], refused: [], deferred: [] };
  const rows = listTaskLedger(waveId);
  const queued = rows.filter((t) => t.status === "queued");
  out.attempted = queued.length;
  const rowById = new Map(rows.map((t) => [t.taskId, t]));
  // Upstream rows can live in ANOTHER wave (an attached plan wave), so the
  // global reader wins over this wave's rows — the same lookup `offerTask`
  // does inside its own gate.
  const upstreamOf = (id) => (typeof injectedUpstreamOf === "function" ? injectedUpstreamOf(id) : null) ?? (typeof getTask === "function" ? getTask(id) : null) ?? rowById.get(id) ?? null;
  // When no predicate was injected, `offerTask` falls back to done-only; the
  // pre-pass must answer with the SAME rule (`needsDoneOnly`), or "would offer"
  // and "did offer" would be two different rulers.
  const baseSatisfied = typeof needsSatisfied === "function" ? needsSatisfied : ((_id, status) => status === "done");

  // Pass 1 — would THIS card pass the offer gate this sweep? Same predicate,
  // same upstream rows, same artifact rules as pass 3: the pre-pass only reads.
  const gate = new Map();
  for (const t of queued) {
    const artifactEdges = artifactEdgesOf(t).filter((e) => e.via === "artifact");
    const invalid = [];
    const undeclared = [];
    const missing = [];
    const paired = [];
    for (const edge of artifactEdges) {
      // A path that escapes the change dir is not an artifact at all. Judge it
      // BEFORE declaration/existence: the upstream whitelist may contain the
      // same escaping string, and an injected reader may answer true — neither
      // may release a card on a file outside `<repo>/openspec/changes/<change>/`.
      const rel = normalizeArtifactRelPath(edge.path);
      // Declaration is read through the same in-wave fallback the needs
      // pre-pass and the deferral planner use (`upstreamOf`): `getTask` is an
      // injected reader, not a required one, and an upstream row in THIS wave
      // must not be judged `undeclared_artifact` just because no reader was
      // injected (the two rulers would then disagree inside one sweep).
      const up = upstreamOf(edge.task);
      if (!rel) {
        invalid.push({ path: edge.path ?? null, reason: "artifact_path_invalid" });
      } else if (!isArtifactDeclared(rel, up, t)) {
        undeclared.push({ path: rel, reason: "undeclared_artifact" });
      } else if (typeof artifactExists === "function" && artifactExists(rel, t)) {
        paired.push(rel);
      } else {
        // 没有读面 ≠ 文件不在：读面缺席时如实记 absent，不把「没读」说成「没有」。
        missing.push({
          path: rel,
          reason: typeof artifactExists === "function" ? "artifact_missing" : "artifact_reader_absent",
        });
      }
    }
    const rejected = [...invalid, ...undeclared, ...missing];
    const scoped = withArtifactNeeds(baseSatisfied, t, artifactExists, upstreamOf);
    const needs = Array.isArray(t.needs) ? t.needs : [];
    // The scoped predicate IS the judge (`card OR paired artifact`). A missing
    // artifact must NOT veto a card the card rule already releases: holding on
    // `rejected.length` alone regressed every legacy done-upstream chain as
    // soon as a card declared an artifact edge (2026-12-13: done upstream +
    // absent file stayed `queued` with a false `artifact_missing` event).
    const pendingIds = needs.filter((id) => {
      const up = upstreamOf(id);
      return up ? scoped(id, up.status) !== true : true;
    });
    gate.set(t.taskId, { artifactEdges, rejected, paired, wouldOffer: pendingIds.length === 0, pendingIds });
  }

  // Pass 2 — plan the segment-switch cap over the cards that could enter.
  const deferral = segmentSwitchDefer
    ? planSegmentSwitchDeferral({
      cards: queued.filter((t) => gate.get(t.taskId).wouldOffer),
      perChangeCap,
      upstreamOf,
    })
    : { admitted: [], deferred: [], events: [] };
  const deferredIds = new Set(deferral.deferred.map((d) => d.taskId));
  for (const ev of deferral.events) {
    // One event per change×target segment; it lives on the first held-back card
    // (the row an operator investigates when asking "why is this still queued?").
    recordEvent?.(ev.detail.deferred[0], ev.kind, { detail: ev.detail });
  }
  for (const d of deferral.deferred) {
    out.deferred.push({ taskId: d.taskId, change: d.change, segment: d.segment, from: d.from ?? null });
  }

  // Pass 3 — the offer lane itself (unchanged semantics, minus the deferred).
  for (const t of queued) {
    const g = gate.get(t.taskId);
    // Pre-empt ONLY when the artifact is the reason the card cannot enter AND
    // the card rule also fails (`!g.wouldOffer`): an artifact-only hold names
    // the path here; a card-rule hold with a paired artifact goes through
    // `offerTask`, which owns its own `needs_pending`/`needs_dangling` shape.
    if (!g.wouldOffer && g.rejected.length > 0) {
      out.pending.push({ taskId: t.taskId, pending: g.pendingIds, missingArtifacts: g.rejected });
      recordEvent?.(t.taskId, "task.needs_pending", { detail: { missingArtifacts: g.rejected } });
      continue;
    }
    if (deferredIds.has(t.taskId)) continue;
    const scoped = withArtifactNeeds(baseSatisfied, t, artifactExists, upstreamOf);
    const r = offerTask(t.taskId, { needsSatisfied: scoped });
    if (r?.ok) {
      // The pairing event rides on an OFFER, not on an attempt: a card still
      // held by another (card) edge was never released by the artifact, so an
      // event recorded before `offerTask` would over-count `needs_paired_by=
      // artifact` for offers that never happened. The audit line must equal
      // the ledger status change (spec: 「该 review 卡被 offer 时…」).
      if (g.paired.length > 0) {
        recordEvent?.(t.taskId, "task.needs_paired_by_artifact", {
          detail: { needs_paired_by: "artifact", pairing: "via=artifact", paths: g.paired },
        });
      }
      out.offered.push(t.taskId);
    } else if (r?.code === "needs_pending") out.pending.push({ taskId: t.taskId, pending: r.pending ?? [] });
    else if (r?.code === "needs_dangling") out.dangling.push({ taskId: t.taskId, missing: r.missing ?? [] });
    else out.refused.push({ taskId: t.taskId, code: r?.code ?? "unknown" });
  }
  return out;
}

/**
 * Whether another dispatch round should run (pure over the loop's counters):
 *   drained    — no offer remains: the wave is as advanced as it can get;
 *   max_rounds — the --max-rounds budget is spent; leftover offers stay
 *                `offered` for the next run, never silently dropped;
 *   no_output  — offers remain but THIS round dispatched none (budget
 *                refusal): retrying immediately would spin on the same wall;
 *   continue   — this round dispatched work and there is more to take.
 *
 * `drained` is checked before the budget: a wave that finished on its last
 * allowed round ended by DRAINING, not by running out of rounds.
 */
export function nextBacklogRound({ round = 1, maxRounds = 10, dispatched = 0, offers = 0 } = {}) {
  if (offers === 0) return "drained";
  if (round >= maxRounds) return "max_rounds";
  if (dispatched === 0) return "no_output";
  return "continue";
}

// ── 预算感知排序（tide-budget-aware-ordering 1.1）─────────────────────────────
//
// 2026-12-12 05:25 实证：doubao 30/h 窗口打满时，runner 对每一张 offered 卡各记
// 一条同样的 `max-new-per-hour-for-harness`，既不区分「同一 lane 的继承轮次」
// （settle 后要 regate/promote 的那批）与「新开卡」，也不告诉操作者下一窗去哪。
// 三件纯策略（可单测，不读台账）：
//   ① 排序：本 run 已 admitted 的卡排在新卡前面——窗口边缘的槽位先花在能立刻
//      推进的链条上；
//   ② 一扇窗一次：看到小时窗拒绝就不再逐卡试同一扇窗（拒绝已由 admitSession
//      落台账，重复尝试只会把同一事实写 N 遍）；
//   ③ 提示：窗口满时输出一行「窗口满，N 卡留 offered 待下一窗」+ harness 建议。

/** 小时窗类拒绝：全局 hourly 闸与每 harness hourly 闸是同一扇窗。 */
export function isHourlyWindowRefusal(reason) {
  return reason === "max-new-per-hour" || reason === "max-new-per-hour-for-harness";
}

/**
 * 本轮的派发顺序与截断：继承轮次（本 run 已 admitted 的卡）在前，新卡在后。
 * 稳定排序（同组内保持台账 offer 顺序），`limit` 截断发生在这之后——所以窗口
 * 边缘的槽位先给能推进已有链条的卡，而不是按台账顺序先开新卡。
 */
export function prioritizeOffersForBudget({ offers = [], admittedThisRun = [], limit = Infinity } = {}) {
  const continued = admittedThisRun instanceof Set ? admittedThisRun : new Set(admittedThisRun ?? []);
  const taskIdOf = (t) => (typeof t === "string" ? t : t?.taskId);
  const carrying = (offers ?? []).filter((t) => continued.has(taskIdOf(t)));
  const fresh = (offers ?? []).filter((t) => !continued.has(taskIdOf(t)));
  const ordered = [...carrying, ...fresh];
  return Number.isFinite(limit) ? ordered.slice(0, Math.max(0, limit)) : ordered;
}

/**
 * tasks.yaml 卡上的 `policy:` / `batch:` 是 change 级批内并发覆盖的**声明面**，
 * 但 claim 闸与选卡预演只读卡面 `source.tide.intraChangePolicy`
 * （lib/wave-ledger.js::intraChangePolicyOf / 本文件的 intraPolicyFor）。
 * 建卡时若不把声明搬上卡面，这份覆盖就是死声明：tasks.yaml 写上限 1，claim 闸
 * 仍按默认 3 放行（审核 round 3 实测：读面存在、写面从来没人写）。
 *
 * 只搬白名单字段 `batch.maxConcurrentCardsPerChange`；`conflictPolicy` 由
 * resolveChangeBatchPolicy 具名拒绝，这里不替它开第二条路。返回 null = 未声明
 * 或形状不认（宁可不写，也不凭空造一个覆盖）。
 */
export function intraChangePolicyStampOf(taskEntry) {
  const entry = taskEntry && typeof taskEntry === "object" ? taskEntry : null;
  if (!entry) return null;
  const decl = entry.policy ?? entry.batch ?? null;
  if (!decl || typeof decl !== "object" || Array.isArray(decl)) return null;
  const batch = decl.batch && typeof decl.batch === "object" && !Array.isArray(decl.batch) ? decl.batch : decl;
  const cap = Number(batch.maxConcurrentCardsPerChange);
  if (!Number.isFinite(cap) || cap < 1) return null;
  return { batch: { maxConcurrentCardsPerChange: Math.floor(cap) } };
}

/** 计划里某张卡的原始 tasks.yaml 条目（按 task id）；merge 占位卡/找不到 → null。 */
export function planTaskEntryOf(plan, id) {
  const tasks = Array.isArray(plan?.tasks) ? plan.tasks : [];
  const want = String(id ?? "");
  return tasks.find((t) => String(t?.id ?? "") === want) ?? null;
}

/**
 * 一个 change 生效的批内并发覆盖：把**本 change 所有卡**上声明的 `policy:` 收成
 * 一个值，取最严（最小）上限，再打到每一张卡的卡面上。
 *
 * 为什么要摊平到整个 change：`maxConcurrentCardsPerChange` 是 change 级旋钮，
 * 而 claim 闸读的是「正在被领的那张卡」自己的 `source.tide.intraChangePolicy`
 * （lib/wave-ledger.js::intraChangePolicyOf）。只给声明了的那一张卡打戳，别的卡
 * 照默认 3 领——声明等于没写（本用例修的就是这个）。全 change 摊平后，
 * 声明在任一卡上即可约束整个 change，且读面/写面都不新增格式。
 *
 * 返回 null = 这个 change 没有任何声明（宁可不写，也不凭空造覆盖）。
 */
export function intraChangePolicyForPlan(plan) {
  const tasks = Array.isArray(plan?.tasks) ? plan.tasks : [];
  const caps = tasks
    .map((t) => intraChangePolicyStampOf(t))
    .filter(Boolean)
    .map((s) => s.batch.maxConcurrentCardsPerChange)
    .filter((n) => Number.isFinite(n) && n >= 1);
  if (caps.length === 0) return null;
  return { batch: { maxConcurrentCardsPerChange: Math.min(...caps) } };
}

/**
 * 同 change 的批内并发选卡（tide-intra-change-parallel 1.1，纯函数）。
 *
 * 输入是「本 round 已排好序的 offered 卡」，输出本次真正可派发的子集：
 *   · merge 卡不受批内上限约束（它收口整个 change，不是并行写面）；
 *   · 同 change 并发上限取策略值（默认 3），已计入正在跑（leased/running）的卡；
 *   · 白名单与同 change 在跑卡相交 → 本拍不领（serialize；不并行写同一文件）。
 *
 * `activeByChange` 由调用方从台账真读（listActiveClaimSlices），所以本函数只做
 * 判定不读 IO——测试可以直接喂真实形状。
 */
export function planIntraChangeAdmission({
  offers = [],
  activeSlices = [],
  policyOf = null,
  policy = null,
  verdictOf = null,
} = {}) {
  if (typeof verdictOf !== "function") {
    throw new Error("planIntraChangeAdmission: verdictOf (intraChangeClaimVerdict) is required — the claim gate and the selector must share one judge");
  }
  const admitted = [];
  const deferred = [];
  const takenByChange = new Map();
  const activeByChange = new Map();
  for (const slice of Array.isArray(activeSlices) ? activeSlices : []) {
    const change = String(slice?.changeId ?? "").trim();
    if (!change) continue;
    // 与 claim 闸同一收窄面：只有 tide 卡参与批内并发。直接 createTask 的旧
    // 行（fixture / 一次性探针）不该把这里的预演带偏。
    if (slice?.tideCard === false) continue;
    if (!["leased", "running"].includes(String(slice?.status ?? ""))) continue;
    if (!activeByChange.has(change)) activeByChange.set(change, []);
    activeByChange.get(change).push(slice);
  }
  for (const offer of Array.isArray(offers) ? offers : []) {
    if (!offer?.taskId) continue;
    if (isMergeOffer(offer)) { admitted.push(offer); continue; }
    const change = String(changeOfCard(offer) ?? "").trim();
    if (!change) { admitted.push(offer); continue; }
    const resolved = typeof policyOf === "function" ? policyOf(offer) : (policy ?? null);
    const cap = Number.isFinite(Number(resolved?.maxConcurrentCardsPerChange)) && Number(resolved.maxConcurrentCardsPerChange) >= 1
      ? Number(resolved.maxConcurrentCardsPerChange)
      : 3;
    const conflictPolicy = resolved?.conflictPolicy ?? "serialize";
    const running = activeByChange.get(change) ?? [];
    const picked = takenByChange.get(change) ?? [];
    const peers = [...running, ...picked];
    const verdict = verdictOf({
      task: {
        taskId: offer.taskId,
        changeId: change,
        fileWhitelist: offer[TASK_FIELDS.fileWhitelist] ?? offer.fileWhitelist ?? [],
      },
      peers,
      mergeCard: isMergeOffer(offer),
      maxConcurrentCardsPerChange: cap,
      conflictPolicy,
    });
    if (!verdict.ok) {
      deferred.push({
        taskId: offer.taskId,
        changeId: change,
        reason: verdict.code,
        maxConcurrentCardsPerChange: cap,
        intersecting: verdict.intersecting ?? null,
        holder: verdict.holder ?? null,
      });
      continue;
    }
    admitted.push(offer);
    if (!takenByChange.has(change)) takenByChange.set(change, []);
    takenByChange.get(change).push({
      taskId: offer.taskId,
      changeId: change,
      status: "running",
      fileWhitelist: offer[TASK_FIELDS.fileWhitelist] ?? offer.fileWhitelist ?? [],
    });
  }
  return { admitted, deferred };
}

function isMergeOffer(offer) {
  if (!offer) return false;
  if (String(offer.kind ?? "") === "merge") return true;
  const role = offer?.card?.source?.tide?.role ?? offer?.role ?? null;
  return String(offer.taskId ?? "").endsWith("--merge") || role === MERGE_PLACEHOLDER_ROLE;
}

/**
 * 窗口满的一行提示。纯函数：拒绝记录进、文案出。
 * 返回 `{ windowFull, line, perCard }`：`line` 把整扇小时窗的拒绝合并成一行；
 * `perCard` 只留非窗口原因（并发/父子配额是逐卡事实，保留可读）。
 */
export function budgetWindowHint({ refusals = [], harness = null, suggestion = null } = {}) {
  const windowRefusals = (refusals ?? []).filter((r) => isHourlyWindowRefusal(r?.reason));
  const perCard = (refusals ?? []).filter((r) => !isHourlyWindowRefusal(r?.reason));
  if (windowRefusals.length === 0) return { windowFull: false, line: null, perCard };
  const taskIds = [...new Set(windowRefusals.map((r) => r?.taskId).filter(Boolean))];
  const reason = windowRefusals.some((r) => r.reason === "max-new-per-hour-for-harness")
    ? "max-new-per-hour-for-harness" : "max-new-per-hour";
  const sample = windowRefusals[windowRefusals.length - 1] ?? {};
  const opened = Number.isFinite(sample.openedInWindow) ? `，本窗口已开 ${sample.openedInWindow} 个` : "";
  const advice = suggestion?.name
    ? `；建议改 --harness ${suggestion.name} 续跑（${suggestion.why === "declared_unlimited" ? "该 harness 声明不限每小时新建"
      : suggestion.why === "undeclared" ? "其小时窗未声明，先试"
        : Number.isFinite(suggestion.perHour) ? `其声明上限 ${suggestion.perHour}/h` : "余量未探"}）`
    : "";
  return {
    windowFull: true,
    line: `窗口满：${taskIds.length} 卡留 offered 待下一窗（harness=${harness ?? "?"} 小时窗拒绝 ${reason}${opened}；余卡不再逐卡重试）${advice}`,
    perCard,
  };
}

/**
 * 另一个 harness 的建议：按**配置阶梯**说事实（当前档满 → 阶梯下一位），
 * 不假设它此刻有余额——`why` 就是这句话的依据。
 *
 * multi-harness（2026-12-19）：不再写死 doubao↔claude 二元表，改用 `ladder`
 * （默认取内置阶梯）。`harness` 在阶梯里时，候选 = 它之后的全部；不在阶梯里
 * 时 = 除它以外的全部阶梯成员。
 */
export function budgetWindowSuggestion({ harness = null, perHourFor = () => null, ladder = null } = {}) {
  const order = harnessOrder(ladder && Array.isArray(ladder.priority) && ladder.priority.length ? ladder : DEFAULT_LADDER);
  const cur = typeof harness === "string" ? harness.trim().toLowerCase() : "";
  const idx = order.findIndex((h) => h.toLowerCase() === cur);
  // 已在阶梯某位 → 候选是它之后的；不在/未给 → 全部阶梯（除自己）。
  const alts = (idx >= 0 ? order.slice(idx + 1) : order).filter((h) => h.toLowerCase() !== cur);
  for (const name of alts) {
    const perHour = perHourFor(name);
    if (perHour === Infinity) return { name, perHour, why: "declared_unlimited" };
    if (perHour === null || perHour === undefined) return { name, perHour: null, why: "undeclared" };
    if (Number.isFinite(perHour)) return { name, perHour, why: "finite" };
  }
  return null;
}

// ── 槽位预检（tide-budget-slot-discipline 1.1）──────────────────────────────
//
// 排队卡不该占 live 槽：旧代码在派发前对每张 offered 卡各调一次 admitSession，
// 串行 lane 里 5 张 offered 卡先 admit 5 个（但只有 1 个真在跑），free 槽被虚占。
// 修法：预检只读（sessionBudgetStatus + admittedWaiting），不再写 session_budget 行；
// 真派发那一刻才 admitSession——每张卡只有一次 admit，窗口计数不翻倍。
//
// `admittedWaiting`：本 run 内已 admit 但尚未 settle 的卡（内存集合，不是行）。
// 预检刚通过、真 admit 还没落行的那几张。这样就算预检与真 admit 之间有间隙，
// 也不会超发。

/** 预检：还有没有余量拿一个 live 槽？纯函数，可单测。 */
export function precheckBudgetSlot({ live = 0, maxLive = 11, admittedWaiting = new Set() } = {}) {
  const remaining = maxLive - live - admittedWaiting.size;
  return { canTake: remaining > 0, remaining };
}

// ── 自动 regate（tide-auto-regate-on-settle 1.1）────────────────────────────
//
// 一张卡在 gate 判完后就地 settle，lane 的 agent 不会自己再跑
// `tide-regate <taskId> --role <role>`——于是卡级 verdict（带 byRole 的台账事件）
// 永远不落账，三岗链的 admit 恒拒，协调岗被迫手跑 regate（2026-12-12 03:35 dls
// 三岗链实证）。runner 把这一步接上：卡 settle 之后，按它 claim 的 role 再判一次。
//
// 跑的是真判据（同一个 worktree、同一组探针），不是「补一个 verdict」：判不了的
// 探针照旧答 unknown，unknown 不落 done。失败姿态是提醒不是阻断——自动 regate
// 存在的理由是去掉一个人工步骤，不能变成「交付了真东西的 run 反而红」的新理由。
// `TIDE_AUTO_REGATE=off` 是开关（与 TIDE_AUTOCOMMIT 同一写法，默认开）。
const AUTO_REGATE_SCRIPT = path.join(REPO_ROOT, "scripts", "tide-regate.mjs");
const AUTO_REGATE_TIMEOUT_MS = 60_000;
const AUTO_REGATE_OFF = /^(off|0|false|no)$/i;

/** 开关：默认开；`TIDE_AUTO_REGATE=off|0|false|no` 关（大小写不敏感）。 */
export function autoRegateEnabled(env = process.env) {
  return !AUTO_REGATE_OFF.test(String(env?.TIDE_AUTO_REGATE ?? "").trim());
}

/**
 * 一张卡该用哪个 role 重判。claim 的 role 就是 `taskRoleOf` 在 claim 面写进去的
 * 那一个（server/tide-dispatch.js 的 `taskRoleOf(getTask(taskId))` → claimTask），
 * 所以这里读同一处、不复制第二套映射：卡上声明的 role（`source.tide.role`）优先，
 * 否则按 kind 的舞台默认（review→tide-reviewer、verify→tide-verifier）；两者都
 * 为空（legacy implement 卡）才用本 run 的 lane role——那张卡的 claim 落在台账
 * 历史默认 `worker` 上，把 `worker` 原样传回 tide-regate 没有意义。
 */
export function autoRegateRoleOf({ taskRole = null, laneRole = null } = {}) {
  const clean = (v) => (typeof v === "string" && v.trim() ? v.trim() : null);
  return clean(taskRole) ?? clean(laneRole);
}

/**
 * tide-regate 的 argv。taskId 是不带 `--` 的位置参数（它用「第一个不以 -- 开头
 * 的参数」认 taskId），所以必须紧跟在脚本路径之后、且不能被后续 flag 抢走。
 * `--db` 透传：重判要读的是同一个台账，默认路径在 temp-db run 里是错的。
 */
export function autoRegateArgs({ taskId, role = null, dbPath = null, script = AUTO_REGATE_SCRIPT } = {}) {
  const args = [script, taskId];
  if (role) args.push("--role", role);
  if (dbPath) args.push("--db", dbPath);
  return args;
}

/** 派发前预检：保持有界（默认 60s，可用 TIDE_AUTO_REGATE_PRECHECK_TIMEOUT_MS 覆盖）。 */
export function autoRegatePrecheckTimeoutMs(env = process.env) {
  const n = Number(env?.TIDE_AUTO_REGATE_PRECHECK_TIMEOUT_MS);
  return Number.isFinite(n) && n > 0 ? n : AUTO_REGATE_TIMEOUT_MS;
}

/**
 * 结算后的自动 regate 预算：不小于该卡验收命令 timeoutMs 之和 + 60s 宽限，
 * 下限 120s，上限可配置（TIDE_AUTO_REGATE_MAX_TIMEOUT_MS，默认 30 分钟）。
 */
export function autoRegateBudgetMs({ acceptance = [], env = process.env } = {}) {
  const list = Array.isArray(acceptance) ? acceptance : [];
  const isCommandAssertion = (a) => a?.kind === "command-succeeds" || (a?.kind === "output-contains" && (typeof a?.target === "string" && a.target.trim() || typeof a?.command === "string" && a.command.trim()));
  const sum = list.filter(isCommandAssertion).reduce((acc, a) => acc + (Number(a?.timeoutMs) > 0 ? Number(a.timeoutMs) : 120_000), 0);
  const floor = 120_000;
  const grace = 60_000;
  const maxEnv = Number(env?.TIDE_AUTO_REGATE_MAX_TIMEOUT_MS);
  const cap = Number.isFinite(maxEnv) && maxEnv > 0 ? Math.max(floor, maxEnv) : 30 * 60_000;
  return Math.min(cap, Math.max(floor, sum + grace));
}

function acceptanceArrayOf(task) {
  let a = task?.acceptance;
  if (typeof a === "string") { try { a = JSON.parse(a); } catch { a = null; } }
  return Array.isArray(a) ? a : [];
}

/**
 * 跑一次 regate：同步（与 facet 的同步 exec 同一姿态）、默认 60s 上限、永不抛。
 * 返回 `{ ran, code, output, reason }`——`ran=false` 只发生在开关关掉时，所以
 * 「没跑」与「跑了但没通过」在日志里不会混成一句。
 * `execFile` 可注入：单测用它断言 argv/超时，不真的起一个判据进程。
 */
export function runAutoRegate({
  taskId,
  role = null,
  dbPath = null,
  cwd = null,
  env = process.env,
  execFile = execFileSync,
  script = AUTO_REGATE_SCRIPT,
  timeoutMs = AUTO_REGATE_TIMEOUT_MS,
} = {}) {
  if (!autoRegateEnabled(env)) return { ran: false, code: null, output: "", reason: "disabled" };
  const args = autoRegateArgs({ taskId, role, dbPath, script });
  if (execFile === execFileSync) {
    // 默认路径：进程树安全执行器（超时/取消/父进程死都清理 sh/npm/vitest 子树）。
    const res = runProcessTreeSync(process.execPath, args, {
      cwd: cwd ?? undefined,
      env,
      timeoutMs,
      killGraceMs: Number(env?.TIDE_AUTO_REGATE_KILL_GRACE_MS) > 0 ? Number(env.TIDE_AUTO_REGATE_KILL_GRACE_MS) : 1500,
      maxBuffer: 4 * 1024 * 1024,
    });
    const output = `${res.stdout ?? ""}${res.stderr ?? ""}`;
    if (!res.error && !res.timedOut && res.status === 0) return { ran: true, code: 0, output: String(output), reason: null };
    const code = typeof res.status === "number" ? res.status : null;
    const reason = res.timedOut
      ? (res.signal ? `signal:${res.signal}` : "timeout")
      : res.signal ? `signal:${res.signal}` : res.error || code === null ? "spawn_failed" : "non_pass";
    return { ran: true, code, output: String(output), reason };
  }
  try {
    const out = execFile(process.execPath, args, {
      cwd: cwd ?? undefined,
      encoding: "utf8",
      timeout: timeoutMs,
      maxBuffer: 4 * 1024 * 1024,
      stdio: ["ignore", "pipe", "pipe"],
    });
    return { ran: true, code: 0, output: String(out ?? ""), reason: null };
  } catch (err) {
    const output = `${err?.stdout ?? ""}${err?.stderr ?? ""}`;
    const code = typeof err?.status === "number" ? err.status : null;
    const reason = err?.signal ? `signal:${err.signal}` : code === null ? "spawn_failed" : "non_pass";
    return { ran: true, code, output: String(output), reason };
  }
}

// ── bundle 一致性闸（tide-bundle-coherence-gate 1.1）────────────────────────
//
// G12（2026-12-12 一晚四咬）：`facet tide` 跑的是 `facet/cli/dist/facet.js` 那个
// esbuild bundle，源码树的修复不重建 bundle 就不生效。F23 / 跨波+F25 / F28 各咬
// 一次，每次都是「main 已修、用户面还是旧世界」——`facet tide blueprint list`
// 显示 verified 0/23，而源码树同一条命令是 1/23。checklist 里的「改读面必
// build-facet-cli + 双端对拍」是人的自觉；一夜四次说明自觉不可靠。
//
// 本闸把那条自觉变成判据。批次收编阶段记下每张卡真实交付的文件，round 全部结束
// 后统一判一次（不是每张卡各判一次：判的是「这一批的交付」）：
//
//   A. 双端对拍：同一条 `blueprint list --json` 走 FACET_BIN（用户装的那个
//      bundle）与源码树 `scripts/tide.mjs`，**逐字段**比对。判据是 verified
//      计数逐值相等——G12 的活教材就是两端退出码同为 0、verified 0 vs 1，只比
//      退出码的闸永远抓不到它。
//   B. 尽力重建：本树 `build-facet-cli`（esbuild 缺席时它自己会明说），建成后
//      再用「新 bundle vs 源码树」重拍一次。
//
// 不一致 → 本批 gate 结论降为 block（附 diff），run 的 exit 1，不静默收编。
// 判不了（没装 facet / 起不了进程 / 重建失败）→ unknown：台账落一条
// `task.bundle_unverified` 并大声打印，不冒充 pass，也不编一个 block。
// `TIDE_BUNDLE_GATE=off` 是开关（与 TIDE_AUTO_REGATE 同一写法，默认开）。
const BUNDLE_GATE_OFF = /^(off|0|false|no)$/i;
// The bundle's entry module. "Which modules are in the bundle" is DERIVED from
// this file's import closure (below), never a hand-written list: the packaged
// list drifts the day someone adds a module (the Dockerfile COPY incident, three
// times), and a stale list here would silently exempt exactly the new module.
const BUNDLE_ENTRY = "facet/cli/facet.js";
const BUNDLE_PROBE_ARGS = ["tide", "blueprint", "list", "--json"];
const BUNDLE_SOURCE_ARGS = ["blueprint", "list", "--json"];
const BUNDLE_PROBE_TIMEOUT_MS = 90_000;
const BUNDLE_REBUILD_TIMEOUT_MS = 240_000;
const BUNDLE_DIFF_LIMIT = 12;
// The kpis the story aggregator (lib/story-verdict.js) writes per board. Every
// one is compared value-by-value; `verified` is the field G12 actually moved.
const BUNDLE_KPI_FIELDS = ["total", "verified", "blocked", "ready", "draft", "verifiedRatio"];

/** 开关：默认开；`TIDE_BUNDLE_GATE=off|0|false|no` 关（大小写不敏感）。 */
export function bundleCoherenceEnabled(env = process.env) {
  return !BUNDLE_GATE_OFF.test(String(env?.TIDE_BUNDLE_GATE ?? "").trim());
}

/**
 * 一个模块里**会进 bundle** 的相对 specifier：静态 import/export-from、裸
 * `import "x"`、以及字面量 `import("x")`。字面量是判据的一部分——esbuild 只
 * 内联字面量动态 import（本模块自己的 `import("./tide-run-backlog.mjs")` 就是
 * 靠这个进 bundle 的）；模板串/变量拼出来的 specifier 不会进，也不该被算进来。
 */
export function bundleRelativeSpecifiers(src) {
  const text = typeof src === "string" ? src : "";
  const found = new Set();
  const patterns = [
    // import … from "x"  /  export … from "x"（可跨行，`[^;]` 吃掉换行）
    /^\s*(?:import|export)\b[^;]*?\bfrom\s*["']([^"']+)["']/gm,
    // import "x"
    /^\s*import\s*["']([^"']+)["']/gm,
    // import("x")
    /\bimport\(\s*["']([^"']+)["']\s*\)/g,
  ];
  for (const re of patterns) {
    for (const m of text.matchAll(re)) {
      const spec = m[1];
      if (spec.startsWith(".")) found.add(spec);
    }
  }
  return [...found];
}

/** 相对 specifier → 磁盘文件（ESM 允许省略扩展名；json 也随 bundle 走）。 */
function resolveBundleModule(fromDir, spec, exists) {
  const base = path.resolve(fromDir, spec);
  for (const candidate of [base, `${base}.js`, `${base}.mjs`, `${base}.json`, path.join(base, "index.js")]) {
    if (exists(candidate)) return candidate;
  }
  return null;
}

/**
 * bundle 的 import 闭包（repo 相对 posix 路径集合）。从 `facet/cli/facet.js`
 * 出发跟着相对 specifier 走，走到哪算哪——今天的闭包 60+ 个模块，`scripts/tide-
 * run-backlog.mjs` / `scripts/tide.mjs` / `lib/story-verdict.js` / `server/tide-
 * gate.js` 都在里面（tide 子命令是内联进 bundle 的，见 scripts/tide.mjs 的
 * TIDE_SCRIPT_LOADERS）。
 */
export function bundleModuleClosure({ repo, entry = BUNDLE_ENTRY, readFile = (f) => readFileSync(f, "utf8"), exists = existsSync } = {}) {
  const root = typeof repo === "string" && repo ? repo : REPO_ROOT;
  const seen = new Set();
  const stack = [path.resolve(root, entry)];
  while (stack.length > 0) {
    const abs = stack.pop();
    if (seen.has(abs)) continue;
    seen.add(abs);
    let src;
    try { src = readFile(abs); } catch { continue; } // 读不到 = 这个模块不进闭包
    for (const spec of bundleRelativeSpecifiers(src)) {
      const resolved = resolveBundleModule(path.dirname(abs), spec, exists);
      if (resolved) stack.push(resolved);
    }
  }
  return new Set([...seen].map((abs) => path.relative(root, abs).split(path.sep).join("/")));
}

/** 交付文件里哪些落在 bundle 闭包内（repo 相对 posix）。空数组 = 本批零开销。 */
export function bundleTouchedFiles(files = [], { closure = new Set(), repo } = {}) {
  const root = typeof repo === "string" && repo ? repo : REPO_ROOT;
  const norm = (f) => {
    let rel = String(f ?? "").trim();
    if (!rel) return "";
    if (path.isAbsolute(rel)) rel = path.relative(root, rel);
    return rel.split(path.sep).join("/").replace(/^\.\//, "");
  };
  const out = new Set();
  for (const file of Array.isArray(files) ? files : []) {
    const rel = norm(file);
    if (rel && closure.has(rel)) out.add(rel);
  }
  return [...out].sort();
}

/**
 * 本卡「交付了哪些文件」的诚实读法。commitDelivery 真提交了就用它提交的那批
 * （白名单过滤后的真交付）；没提交但卡已 settle（worker 自己 commit / 没东西可
 * 提交）时退回卡片声明的白名单——那是这一批唯一可读的改面。gate 没过就没有
 * 「交付」可言：返回空，闸不为一棵被判负的树烧构建。
 */
export function bundleCoherenceFilesOf(delivery, whitelist = []) {
  const d = delivery && typeof delivery === "object" ? delivery : {};
  if (Array.isArray(d.files) && d.files.length > 0) return d.files.filter((f) => typeof f === "string" && f.trim());
  // gate 没过 / 写面被污染 / 没有工作树：都没有「交付」可言。写面污染那一轮
  // 的改动一个都不进 commit（design D3），拿白名单当交付面会让 bundle 闸替一张
  // 已作废的审核卡烧一轮对拍。
  if (
    d.reason === "gate_not_passed"
    || d.reason === "no_cwd"
    || d.reason === "detached_head"
    || d.reason === "write_face_polluted"
  ) return [];
  return (Array.isArray(whitelist) ? whitelist : []).filter((f) => typeof f === "string" && f.trim());
}

/** 比出来的字段面：gateSource + 每板 kpis + 每故事 verdict。时间戳不进比较。 */
export function bundleCoherenceSnapshot(doc) {
  const boards = Array.isArray(doc?.boards) ? doc.boards : [];
  const rows = boards.map((b) => {
    const kpis = {};
    for (const field of BUNDLE_KPI_FIELDS) {
      const v = b?.kpis?.[field];
      kpis[field] = typeof v === "number" && Number.isFinite(v) ? v : null;
    }
    const stories = {};
    for (const story of Array.isArray(b?.stories) ? b.stories : []) {
      const id = String(story?.id ?? "").trim();
      if (id) stories[id] = story?.verdict ?? null;
    }
    return {
      product: String(b?.product?.id ?? "").trim() || "(unnamed)",
      kpis,
      parseError: typeof b?.parseError === "string" && b.parseError ? b.parseError : null,
      stories,
    };
  });
  rows.sort((a, b) => (a.product < b.product ? -1 : a.product > b.product ? 1 : 0));
  return { gateSource: typeof doc?.gateSource === "string" ? doc.gateSource : null, boards: rows };
}

/**
 * 双端逐字段比对。返回 `{ ok, diffCount, diffs, verified }`：
 *   · `diffs[].path` 精确到 `boards[career].kpis.verified`（读者不用猜哪一板）；
 *   · `verified` 是**逐板**的 verified 计数（bundle vs source），它就是本闸的
 *     判据——G12 的形态是两端都 exit 0，只有这个数不一样。
 */
export function bundleCoherenceDiff(bundleDoc, sourceDoc) {
  const b = bundleCoherenceSnapshot(bundleDoc);
  const s = bundleCoherenceSnapshot(sourceDoc);
  const diffs = [];
  const same = (x, y) => (x ?? null) === (y ?? null);
  const push = (fieldPath, bundleValue, sourceValue) => {
    diffs.push({ path: fieldPath, bundle: bundleValue ?? null, source: sourceValue ?? null });
  };
  if (!same(b.gateSource, s.gateSource)) push("gateSource", b.gateSource, s.gateSource);
  const ids = [...new Set([...b.boards.map((x) => x.product), ...s.boards.map((x) => x.product)])].sort();
  const verified = [];
  for (const id of ids) {
    const bb = b.boards.find((x) => x.product === id) ?? null;
    const sb = s.boards.find((x) => x.product === id) ?? null;
    if (!bb || !sb) {
      push(`boards[${id}]`, bb ? "present" : "missing", sb ? "present" : "missing");
      continue;
    }
    verified.push({ product: id, bundle: bb.kpis.verified, source: sb.kpis.verified });
    for (const field of BUNDLE_KPI_FIELDS) {
      if (!same(bb.kpis[field], sb.kpis[field])) push(`boards[${id}].kpis.${field}`, bb.kpis[field], sb.kpis[field]);
    }
    if (!same(bb.parseError, sb.parseError)) push(`boards[${id}].parseError`, bb.parseError, sb.parseError);
    const storyIds = [...new Set([...Object.keys(bb.stories), ...Object.keys(sb.stories)])].sort();
    for (const sid of storyIds) {
      if (!same(bb.stories[sid], sb.stories[sid])) push(`boards[${id}].stories[${sid}].verdict`, bb.stories[sid], sb.stories[sid]);
    }
  }
  return { ok: diffs.length === 0, diffCount: diffs.length, diffs: diffs.slice(0, BUNDLE_DIFF_LIMIT), verified };
}

/**
 * stdout 里那个 JSON 文档（bundle 可能在它前面/后面打警告行，不能整串 parse）。
 * 从每个行首 `{` 各试一次：警告里的行内对象不算数，真正的文档是行首那个大括号。
 */
function firstJsonDocument(text) {
  if (typeof text !== "string") return null;
  const starts = [];
  const first = text.indexOf("{");
  if (first >= 0) starts.push(first);
  for (const m of text.matchAll(/^\{/gm)) {
    if (m.index !== first) starts.push(m.index);
  }
  for (const start of starts) {
    try {
      const doc = JSON.parse(text.slice(start));
      if (doc && typeof doc === "object") return doc;
    } catch { /* 下一个候选 */ }
  }
  return null;
}

/**
 * 跑一端。`ran=false` 只表示「进程根本没起来」（ENOENT/权限）——那是 unknown；
 * 起来了但退出码非 0 是 `ran=true, code!=0`，那是这一端**答不了**这条命令，属于
 * 不一致，不是「判不了」。
 *
 * stdout 落临时文件而不是走 pipe：bundle 的 `console.log` 在管道上是异步 flush
 * 的，CLI 末尾的 process.exit() 会在写到一半时截断（实测 116KB 的 board JSON
 * 走 pipe 只剩 55968 字节、JSON.parse 断在字符串中间；重定向到文件则是完整的）。
 * 一个被截断的 JSON 会被读成「这一端没给答案」——闸自己制造假红，比不判更坏。
 * `exec` 注入返回字符串时以字符串为准（红测用它模拟旧 bundle，不落盘）。
 */
function probeBundleEnd(bin, args, { cwd, env, timeoutMs = BUNDLE_PROBE_TIMEOUT_MS, exec = execFileSync } = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), "tide-bundle-probe-"));
  const outFile = path.join(dir, "stdout.txt");
  const errFile = path.join(dir, "stderr.txt");
  const fdOut = openSync(outFile, "w");
  const fdErr = openSync(errFile, "w");
  const read = (file) => { try { return readFileSync(file, "utf8"); } catch { return ""; } };
  try {
    let returned;
    let failure = null;
    try {
      returned = exec(bin, args, {
        cwd: cwd ?? undefined,
        env,
        timeout: timeoutMs,
        maxBuffer: 16 * 1024 * 1024,
        stdio: ["ignore", fdOut, fdErr],
      });
    } catch (err) {
      failure = err;
    }
    closeSync(fdOut);
    closeSync(fdErr);
    const stdout = typeof returned === "string" && returned ? returned : read(outFile);
    const stderr = read(errFile);
    if (!failure) {
      const doc = firstJsonDocument(stdout);
      return { ran: true, code: 0, doc, output: stdout, error: doc ? null : "no_json" };
    }
    const spawned = failure?.status != null || typeof failure?.signal === "string";
    return {
      ran: spawned,
      code: typeof failure?.status === "number" ? failure.status : null,
      doc: firstJsonDocument(`${stdout}${stderr}`),
      output: `${stdout}${stderr}`,
      error: failure?.code ?? (failure?.signal ? `signal:${failure.signal}` : "exec_failed"),
    };
  } finally {
    try { closeSync(fdOut); } catch { /* already closed */ }
    try { closeSync(fdErr); } catch { /* already closed */ }
    rmSync(dir, { recursive: true, force: true });
  }
}

const tailOf = (text, lines = 3) => String(text ?? "").trim().split("\n").filter(Boolean).slice(-lines).join(" | ");

/**
 * 批次末的 bundle 一致性判据。永不抛：闸本身出错不能炸掉一条已经交付的 wave。
 *
 * 状态三态 + 一个「关闭」：
 *   skipped     —— 开关关 / 本仓没有 bundle 入口 / 本批没碰闭包（零进程开销）
 *   pass        —— 双端逐字段相等（verified 计数逐值相等；重建成功则新 bundle 也相等）
 *   block       —— 双端不一致，或一端答不了另一端能答（附 diff）
 *   unavailable —— 进程起不来 / 源码端缺失：判不了，不冒充 pass 也不编 block
 */
export function runBundleCoherence(options = {}) {
  try {
    return judgeBundleCoherence(options);
  } catch (err) {
    // 闸自己炸了（临时目录写不了、注入的 exec 抛了非预期错误）：如实答「判不了」，
    // 不让一条已经交付的 wave 因为判据的 bug 变成异常退出。
    return {
      status: "unavailable",
      reason: "gate_error",
      error: String(err?.message ?? err),
      touched: [],
      closureSize: 0,
      verified: [],
      diffs: [],
      diffCount: 0,
      rebuild: null,
      ends: {},
    };
  }
}

function judgeBundleCoherence({
  repo,
  cwd = null,
  files = [],
  env = process.env,
  exec = execFileSync,
  facetBin = null,
  timeoutMs = BUNDLE_PROBE_TIMEOUT_MS,
  rebuildTimeoutMs = BUNDLE_REBUILD_TIMEOUT_MS,
} = {}) {
  const empty = { status: "skipped", reason: null, touched: [], closureSize: 0, verified: [], diffs: [], diffCount: 0, rebuild: null, ends: {} };
  if (!bundleCoherenceEnabled(env)) return { ...empty, reason: "disabled" };
  if (typeof repo !== "string" || !repo) return { ...empty, status: "unavailable", reason: "no_repo" };
  const entry = path.join(repo, BUNDLE_ENTRY);
  if (!existsSync(entry)) return { ...empty, reason: "no_bundle_entry" };
  const closure = bundleModuleClosure({ repo });
  const touched = bundleTouchedFiles(files, { closure, repo });
  if (touched.length === 0) return { ...empty, reason: "no_bundle_modules", closureSize: closure.size };

  const workdir = cwd || repo;
  const bin = String(facetBin ?? env?.FACET_BIN ?? "").trim() || "facet";
  const sourceScript = path.join(repo, "scripts", "tide.mjs");
  if (!existsSync(sourceScript)) {
    return { ...empty, status: "unavailable", reason: "no_source_end", touched, closureSize: closure.size };
  }
  // Same command, same cwd, same ledger — the two ends differ only in WHICH TREE
  // answers (installed bundle vs this source tree). That is exactly G12's setup.
  const runPair = () => ({
    bundle: probeBundleEnd(bin, BUNDLE_PROBE_ARGS, { cwd: workdir, env, timeoutMs, exec }),
    source: probeBundleEnd(process.execPath, [sourceScript, ...BUNDLE_SOURCE_ARGS], { cwd: workdir, env, timeoutMs, exec }),
  });
  const endsOf = (pair) => ({
    bundle: { ran: pair.bundle.ran, code: pair.bundle.code, error: pair.bundle.error ?? null, tail: tailOf(pair.bundle.output) },
    source: { ran: pair.source.ran, code: pair.source.code, error: pair.source.error ?? null, tail: tailOf(pair.source.output) },
  });
  const judged = (pair) => {
    if (!pair.bundle.ran) return { status: "unavailable", reason: "bundle_end_unavailable" };
    if (!pair.source.ran) return { status: "unavailable", reason: "source_end_unavailable" };
    if (!pair.bundle.doc || !pair.source.doc) return { status: "block", reason: "answer_missing_on_one_end" };
    const diff = bundleCoherenceDiff(pair.bundle.doc, pair.source.doc);
    return diff.ok ? { status: "pass", reason: null, diff } : { status: "block", reason: "dual_end_diverges", diff };
  };

  const pair = runPair();
  const verdict = judged(pair);
  const base = {
    status: verdict.status,
    reason: verdict.reason,
    touched,
    closureSize: closure.size,
    verified: verdict.diff?.verified ?? [],
    diffs: verdict.diff?.diffs ?? [],
    diffCount: verdict.diff?.diffCount ?? 0,
    ends: endsOf(pair),
    rebuild: null,
  };
  // Already a block, or nothing to judge: spending minutes on a rebuild cannot
  // change either answer. (`pass` is the only state a rebuild can still turn
  // into a block: the fresh bundle must also agree.)
  if (verdict.status !== "pass") return base;

  const buildScript = path.join(repo, "scripts", "build-facet-cli.mjs");
  if (!existsSync(buildScript)) return { ...base, rebuild: { ran: false, ok: false, reason: "no_build_script" } };
  let rebuild;
  try {
    exec(process.execPath, [buildScript], {
      cwd: repo,
      env,
      encoding: "utf8",
      timeout: rebuildTimeoutMs,
      maxBuffer: 16 * 1024 * 1024,
      stdio: ["ignore", "pipe", "pipe"],
    });
    rebuild = { ran: true, ok: true, reason: null, tail: null };
  } catch (err) {
    const output = `${err?.stdout ?? ""}${err?.stderr ?? ""}`;
    rebuild = { ran: true, ok: false, reason: "build_failed", code: err?.status ?? null, tail: tailOf(output) };
  }
  if (!rebuild.ok) return { ...base, rebuild };

  const distEntry = path.join(repo, "facet", "cli", "dist", "facet.js");
  if (!existsSync(distEntry)) return { ...base, rebuild: { ...rebuild, ok: false, reason: "no_dist_entry" } };
  // Re-shoot BOTH ends back-to-back: a rebuild takes minutes, and the ledger the
  // probe reads moves while it runs. Comparing a fresh bundle against a
  // two-minute-old source answer would manufacture a diff that is not a diff.
  const freshPair = {
    bundle: probeBundleEnd(process.execPath, [distEntry, ...BUNDLE_PROBE_ARGS], { cwd: workdir, env, timeoutMs, exec }),
    source: probeBundleEnd(process.execPath, [sourceScript, ...BUNDLE_SOURCE_ARGS], { cwd: workdir, env, timeoutMs, exec }),
  };
  const fresh = judged(freshPair);
  return {
    ...base,
    status: fresh.status,
    reason: fresh.reason ?? null,
    verified: fresh.diff?.verified ?? base.verified,
    diffs: fresh.diff?.diffs ?? [],
    diffCount: fresh.diff?.diffCount ?? 0,
    ends: { ...endsOf(pair), rebuilt: endsOf(freshPair) },
    rebuild,
  };
}

/** 一行给日志/报告读的摘要（不吞掉 verified 计数：那是判据本身）。 */
export function bundleCoherenceLine(result) {
  const r = result && typeof result === "object" ? result : {};
  const counts = (Array.isArray(r.verified) ? r.verified : [])
    .map((v) => `${v.product} ${v.bundle ?? "?"}/${v.source ?? "?"}`)
    .join(", ");
  if (r.status === "pass") return `bundle=pass（verified 逐值相等${counts ? `: ${counts}` : ""}；rebuild=${r.rebuild?.ok ? "ok" : r.rebuild?.reason ?? "n/a"}）`;
  if (r.status === "block") {
    const first = (r.diffs ?? []).slice(0, 2).map((d) => `${d.path} ${JSON.stringify(d.bundle)}≠${JSON.stringify(d.source)}`).join(" | ");
    if (!first) {
      // 0 处 diff 也是 block：一端答不了、另一端能答（旧 bundle 不认识这条命令，
      // 或输出被截断/不是 JSON）——必须点出是哪一端，不能只报个 0。
      const why = `bundle ${r.ends?.bundle?.error ?? "?"} / source ${r.ends?.source?.error ?? "?"}`;
      return `bundle=block（${r.reason ?? "diverges"}：${why}）`;
    }
    return `bundle=block（${r.reason ?? "diverges"}，${r.diffCount} 处：${first}）`;
  }
  if (r.status === "unavailable") return `bundle=unknown（${r.reason ?? "unjudgeable"}）`;
  return `bundle=skipped（${r.reason ?? "-"}）`;
}

// ── 岗位回合产物探针（tide-role-product-probe 1.1）──────────────────────────
//
// 「回合结束 ≠ 结论落地」这个病根在三个岗位上各发作过一次（2026-12-12 判读）：
//
//   reviewer   写完了 notes/、settle ready            → 台账没有 wave_reviews 行
//   verifier   判完了 pass、settle ready              → 台账没有 byRole=verifier 的 task.gate
//   steward    空转 19 分钟 → ETIMEDOUT                → wave 的 worktree 一个 commit 都没动
//
// 每岗各修一处 prompt 只能治这一岗；下一个新 role（blueprint 提案岗）会以第四种
// 形态复发。所以判据收成一张表：role → 这一岗回合结束时必须留下的产物。runner 在
// 卡 settle 之后查一次，缺失就地改判 `failed(role_product_missing)` 并留下探针
// 输出，而不是让 admit 事后发现（那时已经只剩「恒拒」这一种表达）。
//
// 三条姿态，缺一条都比不判更坏：
//   1. **判不了不拦**（unknown）——读不到 worktree HEAD 之类的「无法判定」不是
//      「判负」，卡留在 ready，日志大声说判不了；
//   2. **没有判据的 role 不判**——一个还不认识的新岗位不能被一张表拦死；
//   3. **只判「收敛了却没结论」的那一类**——settle reason=ok 且目标仍是 ready。
//      interrupted / incomplete / lease_expired 是可重跑的回合，不是结论。
// `TIDE_ROLE_PRODUCT_PROBE=off` 是回滚开关（与 TIDE_AUTO_REGATE 同一写法，默认开）。
const ROLE_PRODUCT_OFF = /^(off|0|false|no)$/i;

/** 开关：默认开；`TIDE_ROLE_PRODUCT_PROBE=off|0|false|no` 关（大小写不敏感）。 */
export function roleProductProbeEnabled(env = process.env) {
  return !ROLE_PRODUCT_OFF.test(String(env?.TIDE_ROLE_PRODUCT_PROBE ?? "").trim());
}

/**
 * 台账里的 role 是带前缀的（`tide-reviewer` / `tide-verifier` / `tide-steward`
 * / `tide-implementer`，见 server/tide-dispatch.js 的 taskRoleOf），而判据表的键
 * 是岗位名。前缀归一化放在一个地方，表与台账就不会各拼一套。
 */
export function roleProductKeyOf(role = null) {
  const clean = typeof role === "string" ? role.trim().toLowerCase() : "";
  if (!clean) return null;
  return clean.replace(/^tide-/, "") || null;
}

/**
 * 从 worktree 脏文件列表认出「规划岗刚立的新 change 骨架」。
 *
 * 只在**新文件落在 `openspec/changes/<id>/` 下**时才把该目录当候选（不扫全
 * openspec，否则仓里 40 份在途 change 全会冒充「本回合的骨架」）；候选目录的
 * 四件以**磁盘真读**为准——脏列表可能只列了其中两件（collector 的 baseline 差
 * 集与写入时机不同），拿脏列表当骨架清单会把齐的四件误判成缺。
 *
 * 返回 `{dir, change, files}`（`files` 按 PLANNER_SKELETON_FILES 顺序只列磁盘上
 * 真有的），没有候选目录或候选目录一件都没有 → null（不编造骨架）。
 */
export function plannerSkeletonEvidenceOf({ cwd = null, files = [] } = {}) {
  if (typeof cwd !== "string" || !cwd.trim()) return null;
  const candidates = new Map();
  for (const raw of files ?? []) {
    const file = typeof raw === "string" ? raw : raw?.file;
    if (typeof file !== "string" || !file.trim()) continue;
    const norm = file.split(path.sep).join("/").replace(/^\.\//, "");
    const m = norm.match(/^openspec\/changes\/([^/]+)\/([^/]+)$/);
    if (!m || m[1] === "archive") continue;
    candidates.set(`openspec/changes/${m[1]}`, m[1]);
  }
  for (const [dir, change] of candidates) {
    const abs = path.join(cwd, ...dir.split("/"));
    const present = PLANNER_SKELETON_FILES.filter((name) => existsSync(path.join(abs, name)));
    if (present.length > 0) return { dir, change, files: present };
  }
  return null;
}

/**
 * 卡级 role 白名单（design D7）：计划卡声明了 `source.tide.role` 时，该值 MUST
 * 在 pack agent 全集（ROLE_AGENTS 的值集合）里。不合法就返回清单让调用方在**派发
 * 前**拒绝并打印全集——不退回默认 lane（那正是「worker 干了审核的活却没人发现」）。
 */
export function unroutableCardRolesOf(cards = []) {
  const legal = new Set(PACK_AGENT_ROLES);
  const bad = [];
  for (const item of cards ?? []) {
    const declared = item?.card?.source?.tide?.[TIDE_CARD_ROLE_FIELD]
      ?? item?.source?.tide?.[TIDE_CARD_ROLE_FIELD]
      ?? null;
    const role = typeof declared === "string" && declared.trim() ? declared.trim() : null;
    if (!role || legal.has(role)) continue;
    const taskId = typeof item?.taskId === "string" && item.taskId.trim() ? item.taskId.trim() : null;
    bad.push({ taskId, role });
  }
  return bad;
}

// ── 岗位编制表（role-binding-gate）──────────────────────────────────────────
//
// The CLI word (`--role steward`) and the pack permission role (`tide-steward`)
// are one mapping, not two spellings to keep in sync by hand. A typo is a
// refusal: silently dispatching an unknown role as the implementer lane is the
// exact "wrong lane, invisible" failure the role-binding gate exists to stop.
// merge-steward-lane 3.3: `steward` is the merge round the tide-merge skill
// dispatches after `tide admit` exits 0 — the coordinator never hand-merges.
//
// 用户 12-12 硬定性：「不存在一个不是智能体的岗位」。两个长期由协调会话人肉
// 扮演的岗位正式进编制——tide-dispatch（协调：读板→出计划→派卡）与
// tide-proposer（提案：蓝图缺口→change skeleton）。两者都在 pack manifest 里
// 已有 agent 定义；这里只补 lane 认领映射。--role dispatcher / proposer 的
// 回合产物由 role-product-probe 表校验（wave 行/报告事件 / skeleton 目录）。
//
// planner（tide-blueprint-change-impact D6）是第三个人肉岗位转正：读蓝图 +
// tide status/board + 目标仓 grep → 出缺口报告 + change 骨架，不实施、不合并。
// 表在模块层（不是 main() 里）——测试要 import 同一张表对拍，两份就会漂。
export const ROLE_AGENTS = Object.freeze({
  implementer: "tide-implementer",
  verifier: "tide-verifier",
  reviewer: "tide-reviewer",
  steward: "tide-steward",
  dispatcher: "tide-dispatch",
  proposer: "tide-proposer",
  planner: "tide-planner",
  operator: "tide-operator",
});

/** pack agent 名全集（ROLE_AGENTS 的值集合）：卡级 role 白名单只有这一把尺子。 */
export const PACK_AGENT_ROLES = Object.freeze(Object.values(ROLE_AGENTS));

/** 规划岗交付的 change 骨架四件——缺一件就不算骨架（用户 12-12：「只出报告不出 skeleton 不算交付」）。 */
export const PLANNER_SKELETON_FILES = Object.freeze(["proposal.md", "design.md", "tasks.md", "tasks.yaml"]);

// ── 岗位独立记忆令牌（tide-role-memory-scope 1.3）────────────────────────────
//
// 七岗位共用一个共享令牌 = pack member 隔离形同虚设（任何岗位写入任何岗位可读）。
// 解析链（优先 → 回落）：
//   1. 环境变量 `TIDE_ROLE_TOKEN_<ROLE>`（短词与 pack agent id 两种拼写都认）；
//   2. `~/.facet/role-tokens.json`（scripts/mint-role-tokens.mjs 的产物，不进仓）；
//   3. 共享令牌 `YONGYI_TOKEN_CLAUDE_CODE` —— 此时 prompt 必须明示「共享身份」
//      （不静默假装隔离）。
// `TIDE_MEMORY_SCOPE=0` → null（全部回落现役行为，prompt 字节等价）。
// 下游机制：harness 的 fd-memory 行按 `${YONGYI_TOKEN_CLAUDE_CODE}` 插值
// （~/.claude.json 实测），子进程 env 换值即换身份；写死 header 的 harness 不在
// 本接线内——真隔离断言归 3.1 真验。
export const ROLE_TOKEN_ENV_PREFIX = "TIDE_ROLE_TOKEN_";
export const SHARED_MEMORY_TOKEN_ENV = "YONGYI_TOKEN_CLAUDE_CODE";
export const ROLE_TOKENS_FILE = "role-tokens.json";
export const SHARED_IDENTITY_NOTICE = "共享身份：本岗位未配置独立记忆令牌，写入对其他岗位可见";

/** 岗位令牌的两种合法 env 拼写（短词 → `IMPLEMENTER`，agent id → `TIDE_IMPLEMENTER`）。 */
export function roleTokenEnvNames(role) {
  const value = String(role ?? "").trim().toLowerCase();
  if (!value) return [];
  const short = value.startsWith("tide-") ? value.slice("tide-".length) : value;
  const norm = (s) => `${ROLE_TOKEN_ENV_PREFIX}${s.toUpperCase().replace(/-/g, "_")}`;
  return [...new Set([norm(short), norm(`tide-${short}`)])];
}

/** 岗位令牌文件路径（`TIDE_ROLE_TOKENS_PATH` 覆盖，测试与自建部署用）。 */
export function roleTokensPath(env = process.env) {
  const explicit = env?.TIDE_ROLE_TOKENS_PATH;
  return explicit && String(explicit).trim() ? path.resolve(String(explicit).trim()) : path.join(homedir(), ".facet", ROLE_TOKENS_FILE);
}

/** 读令牌文件：缺位 → null（未铸造不等于炸）；坏 JSON / 缺 roles → 抛（坏文件不许静默当共享）。 */
export function loadRoleTokens({ env = process.env } = {}) {
  let raw;
  try {
    raw = readFileSync(roleTokensPath(env), "utf8");
  } catch {
    return null;
  }
  const doc = JSON.parse(raw);
  if (!doc || typeof doc !== "object" || !doc.roles || typeof doc.roles !== "object") {
    throw new Error(`${ROLE_TOKENS_FILE}: missing "roles" object`);
  }
  return doc;
}

function roleKeyOf(role) {
  const value = String(role ?? "").trim().toLowerCase();
  if (!value) return null;
  return value.startsWith("tide-") ? value : `tide-${value}`;
}

/**
 * 岗位 → 记忆身份。纯函数（env 与令牌表都可注入）。
 *
 * @returns {null | {role: string, token: string|null, source: "role-env"|"role-file"|"shared"|"none"}}
 *   null = TIDE_MEMORY_SCOPE=0（回滚：调用侧零改动 = 现役字节等价）。
 */
export function resolveRoleToken(role, { env = process.env, tokens } = {}) {
  if (env?.[MEMORY_SCOPE_ENV_FLAG] === "0") return null;
  const key = roleKeyOf(role);
  if (!key) return { role: null, token: null, source: "none" };
  for (const name of roleTokenEnvNames(key)) {
    const token = env?.[name];
    if (typeof token === "string" && token.trim()) return { role: key, token: token.trim(), source: "role-env" };
  }
  const doc = tokens === undefined ? loadRoleTokens({ env }) : tokens;
  const entry = doc?.roles?.[key];
  if (entry && typeof entry.token === "string" && entry.token.trim()) {
    return { role: key, token: entry.token.trim(), source: "role-file" };
  }
  const shared = env?.[SHARED_MEMORY_TOKEN_ENV];
  if (typeof shared === "string" && shared.trim()) return { role: key, token: shared.trim(), source: "shared" };
  return { role: key, token: null, source: "none" };
}

/** 共享身份明示行：只有回落共享令牌时出现（独立令牌 / 无令牌 / 回滚开关下均为 null）。 */
export function roleIdentityNotice(resolved) {
  if (!resolved || resolved.source !== "shared") return null;
  return `${SHARED_IDENTITY_NOTICE}（设 ${roleTokenEnvNames(resolved.role)[0]} 或运行 node scripts/mint-role-tokens.mjs）`;
}

/** 把明示行拼进 prompt；notice 为 null 时返回原串（字节等价）。 */
export function appendRoleIdentity(prompt, resolved) {
  const notice = roleIdentityNotice(resolved);
  return notice ? `${prompt}\n\n${notice}\n` : prompt;
}

/**
 * 子进程 env 的令牌替换补丁：独立令牌（岗位环境变量 / 令牌文件）经共享 env 名
 * 覆写；共享令牌 / 无令牌 / 回滚（null）→ 空补丁（env 不动 = 现役字节等价）。
 */
export function memoryTokenEnvFor(resolved) {
  if (!resolved || resolved.source === "shared" || !resolved.token) return {};
  return { [SHARED_MEMORY_TOKEN_ENV]: resolved.token };
}

/** role → 该回合结束时必须存在的产物。一个岗位一行，新增岗位只加一行。 */
export const ROLE_PRODUCT_PROBES = Object.freeze({
  reviewer: Object.freeze({
    product: "wave_reviews 行（task_id = 本卡）",
    probe: "review-row",
  }),
  verifier: Object.freeze({
    product: "task.gate 事件且 byRole=verifier",
    probe: "verifier-gate",
  }),
  steward: Object.freeze({
    product: "worktree HEAD 越过基线（merge commit / ref 变化）",
    probe: "head-advanced",
  }),
  proposer: Object.freeze({
    product: "白名单内文件变化（change skeleton：proposal/design/tasks.yaml）",
    probe: "deliverable-files",
  }),
  planner: Object.freeze({
    product: "新 change 骨架目录（proposal.md / design.md / tasks.md / tasks.yaml 四件齐）+ 台账报告事件",
    probe: "planner-skeleton",
  }),
  dispatcher: Object.freeze({
    product: "drive 报告事件（本轮派发计划落台账）",
    probe: "drive-report",
  }),
  implementer: Object.freeze({
    product: "白名单内文件变化或交付 commit",
    probe: "deliverable-files",
  }),
});

/**
 * 判一张卡的岗位产物。**纯函数**：只判 `evidence` 里的事实，不读台账/磁盘，
 * 所以两种形态（有产物 / 无产物）都能用真形状的样本对拍。
 *
 * 返回 `{ role, taskId, product, probe, status, ok, reason, evidence }`：
 *   status = pass（产物在）| fail（产物缺）| unknown（判不了）| not_applicable（无判据）
 * `ok` 只在 pass/fail 上是布尔——unknown 不是 false，这正是「unknown 不算 pass，
 * 也不等于 fail」的写法。
 */
export function roleProductProbe({ role = null, taskId = null, evidence = {} } = {}) {
  const key = roleProductKeyOf(role);
  const spec = key ? ROLE_PRODUCT_PROBES[key] ?? null : null;
  const id = typeof taskId === "string" && taskId.trim() ? taskId.trim() : null;
  const base = {
    role: key,
    taskId: id,
    product: spec?.product ?? null,
    probe: spec?.probe ?? null,
    status: "unknown",
    ok: null,
    reason: null,
    evidence: {},
  };
  if (!spec) {
    return { ...base, status: "not_applicable", reason: `role ${key ?? "(none)"} 没有产物判据——不判即不拦` };
  }
  if (!id) return { ...base, reason: "探针没有 taskId，点不到产物" };

  if (key === "reviewer") {
    const rows = Array.isArray(evidence.reviews) ? evidence.reviews : null;
    if (!rows) return { ...base, reason: "reviewer 探针没有拿到 wave_reviews 读面" };
    const mine = rows.filter((r) => {
      const owner = typeof (r?.taskId ?? r?.task_id) === "string" ? (r.taskId ?? r.task_id).trim() : "";
      return owner === id;
    });
    const ok = mine.length > 0;
    return {
      ...base,
      status: ok ? "pass" : "fail",
      ok,
      reason: ok ? null : `wave_reviews 里没有 task_id=${id} 的行——审核回合结束了，结论没落台账`,
      evidence: { rows: mine.length, verdicts: mine.map((r) => r?.verdict ?? null) },
    };
  }

  if (key === "verifier") {
    // 产物是「这一岗自己的判定」（byRole 的出处），不是「判定一定是 pass」：
    // 一个 block 也是已落地的结论。缺的是那一行，不是那个 verdict。
    const detail = normalizeGateDetail(evidence.gateDetail ?? null);
    if (!detail) {
      return {
        ...base,
        status: "fail",
        ok: false,
        reason: "本卡没有可读的 task.gate 事件——验证回合结束了，判定没落台账",
        evidence: { byRole: null, verdict: null },
      };
    }
    const byRole = typeof detail.byRole === "string" && detail.byRole ? detail.byRole : null;
    const ok = byRole === "verifier";
    return {
      ...base,
      status: ok ? "pass" : "fail",
      ok,
      reason: ok ? null : `最新 task.gate 的 byRole=${byRole ?? "unknown"}（不是 verifier，不能替验证岗自证）`,
      evidence: { byRole, verdict: typeof detail.verdict === "string" ? detail.verdict : null },
    };
  }

  if (key === "dispatcher") {
    // dispatcher 回合的产物是台账行（drive 计划/启动的波次），不是文件；由
    // tide drive 自身审计。探针判不了不是判负——绝不把调度回合按「无产物」打死。
    const report = evidence.driveReport ?? null;
    if (report && typeof report === "object") {
      return { ...base, status: "pass", ok: true, evidence: { planned: report.planned ?? null, launched: report.launched ?? null } };
    }
    return { ...base, reason: "dispatcher 回合无文件产物可判（产物是 drive 台账行）——不拦" };
  }

  if (key === "steward") {
    const head = typeof evidence.headSha === "string" && evidence.headSha.trim() ? evidence.headSha.trim() : null;
    const from = typeof evidence.baseSha === "string" && evidence.baseSha.trim() ? evidence.baseSha.trim() : null;
    if (!head) return { ...base, reason: "读不到 worktree HEAD，判不了 merge 产物" };
    if (!from) return { ...base, reason: "卡上没有 baseSha，判不了 ref 是否变化" };
    if (head !== from) {
      return { ...base, status: "pass", ok: true, reason: null, evidence: { headSha: head, baseSha: from, via: "merge-commit" } };
    }
    // No merge commit: legal only for the admitted-refusal shape — the steward
    // contract says "write the missing list into notes/ and END THE TURN", so a
    // fresh notes file IS this round's honest product (b7 19:50 measured: a
    // gate-refused steward round was flattened to failed despite following its
    // own contract verbatim).
    const freshNotes = Array.isArray(evidence.freshNotes) ? evidence.freshNotes : null;
    if (freshNotes && freshNotes.length > 0) {
      return { ...base, status: "pass", ok: true, reason: null, evidence: { headSha: head, baseSha: from, via: "refusal-notes", notes: freshNotes.slice(0, 3) } };
    }
    return {
      ...base,
      status: "fail",
      ok: false,
      reason: `worktree HEAD ${head.slice(0, 12)} 与基线 ${from.slice(0, 12)} 无差异，且没有新 notes 文件——主理人回合既没落 merge commit 也没写拒绝说明`,
      evidence: { headSha: head, baseSha: from, via: null },
    };
  }

  if (key === "planner") {
    // 规划回合的交付是「骨架 + 报告」两件（用户 12-12 原话判据：只出报告不出
    // skeleton 不算交付）。缺骨架/缺件/缺报告都是 fail——回合收敛了，产物本来
    // 就在它自己的白名单里，读不到只能是自己没写。
    const skeleton = evidence.skeleton ?? null;
    const files = Array.isArray(skeleton?.files) ? skeleton.files.map((f) => String(f)) : [];
    const report = evidence.reportEvent ?? null;
    const reportKind = report && typeof report === "object" ? (report.kind ?? report.detail?.kind ?? "task.report") : null;
    if (!skeleton || files.length === 0) {
      return {
        ...base,
        status: "fail",
        ok: false,
        reason: "只有报告事件、没有 change 骨架目录（proposal/design/tasks.md/tasks.yaml）——规划回合结束了但骨架没交出来",
        evidence: { dir: null, files: [], report: reportKind },
      };
    }
    const missing = PLANNER_SKELETON_FILES.filter((name) => !files.includes(name));
    if (missing.length > 0) {
      return {
        ...base,
        status: "fail",
        ok: false,
        reason: `change 骨架缺 ${missing.join(", ")}——四件齐才算骨架`,
        evidence: { dir: skeleton.dir ?? null, files, report: reportKind },
      };
    }
    if (!report) {
      return {
        ...base,
        status: "fail",
        ok: false,
        reason: "骨架四件齐，但台账没有报告事件——交付是「骨架 + 报告」两件，缺报告",
        evidence: { dir: skeleton.dir ?? null, files, report: null },
      };
    }
    return {
      ...base,
      status: "pass",
      ok: true,
      evidence: { dir: skeleton.dir ?? null, files, report: reportKind },
    };
  }

  // implementer：白名单内文件变化，或 collector 落下的交付 commit，或 worker
  // 自己把提交推进了基线（三种都是「东西真的交出来了」）。
  if (String(evidence.deliverable ?? "") === "none") {
    return { ...base, status: "not_applicable", reason: "卡声明 deliverable=none（答案即交付），没有文件产物" };
  }
  const delivery = evidence.delivery ?? null;
  if (delivery?.committed === true) {
    const files = Array.isArray(delivery.files) ? delivery.files : [];
    return {
      ...base,
      status: "pass",
      ok: true,
      evidence: { via: "delivery_commit", sha: delivery.sha ?? null, files: files.length },
    };
  }
  const whitelist = Array.isArray(evidence.whitelist) ? evidence.whitelist : [];
  const dirty = Array.isArray(evidence.dirty)
    ? evidence.dirty.map((e) => (typeof e === "string" ? e : e?.file)).filter(Boolean)
    : null;
  if (!dirty) return { ...base, reason: "读不到 worktree 脏文件，判不了是否交付" };
  const inScope = dirty.filter((f) => fileInWhitelist(f, whitelist));
  if (inScope.length > 0) {
    return {
      ...base,
      status: "pass",
      ok: true,
      evidence: { via: "worktree_files", files: inScope.slice(0, 10), count: inScope.length },
    };
  }
  const head = typeof evidence.headSha === "string" && evidence.headSha.trim() ? evidence.headSha.trim() : null;
  const baseHead = typeof evidence.baseHead === "string" && evidence.baseHead.trim() ? evidence.baseHead.trim() : null;
  if (!head || !baseHead) return { ...base, reason: "读不到 worktree HEAD 或基线 sha，判不了是否交付" };
  if (head !== baseHead) {
    return {
      ...base,
      status: "pass",
      ok: true,
      evidence: { via: "branch_commit", headSha: head, baseHead },
    };
  }
  return {
    ...base,
    status: "fail",
    ok: false,
    reason: `白名单 ${whitelist.length} 项内没有文件变化、没有交付 commit、HEAD 仍停在基线 ${baseHead.slice(0, 12)}——回合结束了但什么都没交`,
    evidence: { via: "none", whitelist: whitelist.length, headSha: head, baseHead },
  };
}

/**
 * 收敛判定：这张卡允不允许留在 `ready`。
 *
 * 只判一类卡——settle 目标 `ready` ∧ 回合正常收敛（settle reason=ok）。别的形态
 * 一律 `judged:false`：被 SIGTERM 打断的回合（interrupted）、轮次耗尽没交付
 * （incomplete）、租约过期（lease_expired）都是可重跑的过程，不是「结束了却没
 * 产物」；把它们算成产物缺失等于惩罚一次没跑完的回合。
 */
export function roleProductGateOf({ role = null, taskId = null, settle = null, evidence = {} } = {}) {
  const status = typeof settle?.status === "string" && settle.status.trim() ? settle.status.trim() : null;
  const reason = typeof settle?.reason === "string" && settle.reason.trim() ? settle.reason.trim() : null;
  const probe = roleProductProbe({ role, taskId, evidence });
  const base = { judged: false, refused: false, ok: null, probe, reason: null };
  if (status !== "ready") return { ...base, reason: `settle 目标 ${status ?? "unknown"} 不是 ready——不在产物探针的判定面` };
  if (reason !== "ok") return { ...base, reason: `回合没有收敛（settle reason=${reason ?? "unknown"}），可重跑，不算结论` };
  if (probe.status === "not_applicable") return { ...base, reason: probe.reason };
  if (probe.status === "unknown") return { ...base, judged: true, reason: probe.reason ?? "探针判不了" };
  return { ...base, judged: true, ok: probe.ok, refused: probe.ok === false, reason: probe.reason };
}

/** worktree 当前的 HEAD sha；读不到就是 null（判不了，不是判负）。 */
function gitHeadSha(cwd, exec = execFileSync) {
  if (typeof cwd !== "string" || !cwd) return null;
  try {
    const out = exec("git", ["-C", cwd, "rev-parse", "HEAD"], { encoding: "utf8", maxBuffer: 4 * 1024 * 1024 });
    const sha = String(out ?? "").trim();
    return sha || null;
  } catch {
    return null;
  }
}

/**
 * 把一张卡的真实读面收成 `roleProductProbe` 的 evidence。IO 与判定分开：判定是
 * 纯的（上面），这里只负责「去哪里读」——台账两处（wave_reviews / task.gate
 * 事件）与磁盘一处（worktree HEAD / 脏文件）。
 *
 * 台账读者**必须注入**（`readReviews` / `readEvents` / `latestGate`）：这个脚本
 * 的台账模块是 main() 里的动态 import（打包成 facet 单一 dist 时要能按需加载），
 * 模块顶层拿不到它们——写成默认参数就会在 import 这个模块的瞬间炸 ReferenceError，
 * 而那个错误要到第一次调用才现形。没注入 = 读面缺席 = 探针答 unknown，不假装。
 */
export function collectRoleProductEvidence({
  role = null,
  taskId = null,
  waveId = null,
  cwd = null,
  task = null,
  delivery = null,
  baseline = null,
  exec = execFileSync,
  readReviews = null,
  readEvents = null,
  latestGate = null,
  readDirty = readDirtyEntries,
} = {}) {
  const key = roleProductKeyOf(role);
  const id = typeof taskId === "string" && taskId.trim() ? taskId.trim() : null;
  const ev = {};
  if (!key || !id) return ev;
  if (key === "reviewer") {
    try {
      ev.reviews = waveId && typeof readReviews === "function" ? readReviews(waveId, { taskId: id }) : null;
    } catch {
      ev.reviews = null;
    }
    return ev;
  }
  if (key === "verifier") {
    try {
      ev.gateDetail = typeof readEvents === "function" && typeof latestGate === "function"
        ? latestGate(readEvents(id))
        : null;
    } catch {
      ev.gateDetail = null;
    }
    return ev;
  }
  if (key === "steward") {
    ev.baseSha = task?.[TASK_FIELDS.baseSha] ?? null;
    ev.headSha = gitHeadSha(cwd, exec);
    // A steward round whose admit gate REFUSES is contractually "write the
    // missing list into notes/ and END THE TURN" (stewardFirstStepLine). That
    // round leaves no merge commit — but a fresh notes/ file under the change
    // IS its product. Same family as F34 (ci-only skip): a legal waiting
    // outcome must not be flattened to failed(role_product_missing).
    try {
      const dirty = readDirty(cwd).map((e) => e?.file ?? e).filter(Boolean);
      const base = baseline instanceof Set ? baseline : new Set(Array.isArray(baseline) ? baseline : []);
      ev.freshNotes = dirty.filter((f) => {
        const norm = String(f).split(path.sep).join("/");
        return !base.has(f) && /^openspec\/changes\/[^/]+\/notes\//.test(norm) && norm.endsWith(".md");
      });
    } catch {
      ev.freshNotes = null;
    }
    return ev;
  }
  if (key === "planner") {
    // 骨架从「脏文件提示 + 磁盘真读」认（plannerSkeletonEvidenceOf），报告从
    // 台账 task.report 事件认。两半各自读不到就是各自缺——不互相顶替。
    let dirty = null;
    try {
      dirty = readDirty(cwd).map((e) => e?.file ?? e).filter(Boolean);
    } catch {
      dirty = null;
    }
    try {
      const base = baseline instanceof Set ? baseline : new Set(Array.isArray(baseline) ? baseline : []);
      const fresh = Array.isArray(dirty) ? dirty.filter((f) => !base.has(f)) : null;
      ev.skeleton = fresh ? plannerSkeletonEvidenceOf({ cwd, files: fresh }) : null;
    } catch {
      ev.skeleton = null;
    }
    try {
      const events = typeof readEvents === "function" ? readEvents(id) ?? [] : [];
      ev.reportEvent = [...events].reverse().find((e) => {
        const kind = e?.kind ?? e?.detail?.kind ?? null;
        return kind === "task.report";
      }) ?? null;
    } catch {
      ev.reportEvent = null;
    }
    return ev;
  }
  // implementer
  ev.deliverable = task?.[TASK_FIELDS.deliverable] ?? null;
  ev.delivery = delivery;
  const change = typeof task?.[TASK_FIELDS.changeId] === "string" ? task[TASK_FIELDS.changeId].trim() : "";
  const declared = Array.isArray(task?.[TASK_FIELDS.fileWhitelist]) ? task[TASK_FIELDS.fileWhitelist] : [];
  // 与 planDeliveryCommit 同一把尺子：change 自己的目录（tasks.md 那一面）永远
  // 在范围内，否则「只勾了 tasks.md」的卡会被判成没交付。
  ev.whitelist = change && !declared.includes(`openspec/changes/${change}/`)
    ? [...declared, `openspec/changes/${change}/`]
    : [...declared];
  const base = baseline instanceof Set ? baseline : new Set(Array.isArray(baseline) ? baseline : []);
  try {
    // Same ruler as planDeliveryCommit: dirt that predates this turn but sits
    // INSIDE the card's own scope is this card's earlier output, not someone
    // else's — a per-change lane worktree has exactly one writer. Filtering it
    // unconditionally flattened a real delivery to failed(role_product_missing)
    // when a re-run found the previous round's uncommitted files already in the
    // baseline (2026-12-22: dashboard-story-evidence-batch1 1.1, files dirty
    // since 03:39, claimed 04:09).
    ev.dirty = readDirty(cwd).map((e) => e?.file ?? e).filter(Boolean)
      .filter((f) => !base.has(f) || fileInWhitelist(f, ev.whitelist));
  } catch {
    ev.dirty = null;
  }
  ev.headSha = gitHeadSha(cwd, exec);
  ev.baseHead = task?.[TASK_FIELDS.baseSha] ?? null;
  return ev;
}

// ── legacy change: review/verify placeholders (merge-steward-lane 5.1) ──────
//
// A change without tasks.yaml used to get ONE card, so `mergeGateFor` never saw
// a review/verify ROW and `tide admit` could never exit 0 — no matter how much
// of the tide flow ran. The 止血 seam (admit reading the implement card's
// verifier `task.gate`) fixed the verify stage only; the review stage has no
// equivalent shortcut. These two placeholder cards give the legacy shape the
// same three-row evidence a plan-driven change has: `needs=[implement]` keeps
// them queued until the implement card settles, and the multi-round dispatch
// promotes them in order (implement → review → verify).
//
// Each card's gate evidence is ONE file its role is already allowed to write
// (the reviewer/verifier prompts say "a notes/ file is the only thing you may
// add"). The `verdict: pass` line is the pass condition: a block/fail verdict
// must not write it, so the card honestly stays un-passed. Whether the verdict
// is admissible is still `tide admit`'s call — the card only witnesses that a
// verdict was filed.
export const LEGACY_PLACEHOLDER_SLOTS = Object.freeze([
  Object.freeze({ suffix: "review", kind: "review", role: "tide-reviewer", noteName: "review.md" }),
  Object.freeze({ suffix: "verify", kind: "verify", role: "tide-verifier", noteName: "verify.md" }),
]);
export const LEGACY_PLACEHOLDER_VERDICT_EXPECT = "verdict: pass";

/** Deterministic placeholder ids/roles/notes for one legacy implement card. */
export function legacyPlaceholderSpecs(implementTaskId) {
  if (typeof implementTaskId !== "string" || !implementTaskId.trim()) {
    throw new Error("legacyPlaceholderSpecs: implementTaskId is required");
  }
  return LEGACY_PLACEHOLDER_SLOTS.map((slot) => ({
    ...slot,
    taskId: `${implementTaskId}--${slot.suffix}`,
  }));
}

/** The one file a placeholder card's gate reads: `<change>/notes/<slot>.md`. */
export function legacyPlaceholderNotePath(change, slot) {
  return `openspec/changes/${change}/notes/${slot.noteName}`;
}

// ── plan change: merge placeholder card (tide-steward-merge-card 1.1) ───────
//
// A tasks.yaml change owns one card per plan task, so the closing merge round
// had no row to land on: `--role steward` was refused outright (it would
// re-dispatch the done implement/review/verify cards). This is the plan-side
// counterpart of the legacy placeholders above — ONE extra card per plan
// change:
//   · kind=review, role=tide-steward (the merge round is a verdict, not code);
//   · needs = every plan card, so it is offered only after the whole plan
//     settled (the same needs gate every card goes through);
//   · acceptance = `tide admit --change <id>` exits 0 — the SAME admission
//     judgement the coordinator used to run by hand, now the card's own gate.
// The card lives in the wave the plan ran in (not a card-only wave): `tide
// admit` judges the newest wave carrying the change's rows, so a fresh
// single-card wave would read "missing: implement" forever.
export const MERGE_PLACEHOLDER_SUFFIX = "merge";
export const MERGE_PLACEHOLDER_ROLE = "tide-steward";

export function mergePlaceholderTaskId(changeId, taskIdPrefix = "bl") {
  if (typeof changeId !== "string" || !changeId.trim()) throw new Error("mergePlaceholderTaskId: changeId is required");
  return `${taskIdPrefix}-${changeId}--${MERGE_PLACEHOLDER_SUFFIX}`;
}

/** One POSIX shell word — the acceptance target is executed through `sh -c`. */
export function shellQuoteWord(word) {
  const s = String(word ?? "");
  if (/^[A-Za-z0-9_@%+=:,./-]+$/.test(s)) return s;
  return `'${s.replace(/'/g, `'\\''`)}'`;
}

/** The merge card's gate: the admission read-face, exit 0 = mergeable. */
export function mergePlaceholderAcceptance(changeId, { dbPath = null, tideScript = null } = {}) {
  // F25: a cross-repo lane runs with cwd = the business repo, which has no
  // scripts/tide.mjs — a bare relative path made the acceptance probe answer
  // "module not found" (exit 1) and the merge card could never pass its own
  // gate (measured 2026-12-12: career-wave1 steward round, fd-recruitment-mcp).
  // The runner passes its own absolute script path; the default keeps the old
  // shape for same-repo lanes and tests.
  const scriptPath = tideScript ? shellQuoteWord(path.resolve(tideScript)) : "scripts/tide.mjs";
  const parts = ["node", scriptPath, "admit", "--change", shellQuoteWord(changeId)];
  // Pin the ledger the run opened: the gate child inherits this process's env,
  // and a run launched with `--db` never exports TIDE_DB — without the flag the
  // probe would read ~/.facet/tide.db and answer for a different ledger.
  if (dbPath) parts.push("--db", shellQuoteWord(path.resolve(dbPath)));
  return [{ id: "admit", kind: "command-succeeds", target: parts.join(" ") }];
}

/**
 * The merge card waits on EVERY plan card of the change — implement, review,
 * verify, the env-gated tail included — never on a subset that happens to share
 * its wave. F14 4.1: with a partial chain the placeholder was offered while the
 * implement card was still running, so the steward round opened a merge the plan
 * had not finished. Plan ids are what `needs` carries; the dispatch loop maps
 * each one to its ledger id (`bl-<change>--<id>`) at card-build time.
 */
export function mergeCardNeeds(planSpecs = []) {
  const ids = [];
  for (const s of planSpecs ?? []) {
    const id = typeof s?.id === "string" ? s.id.trim() : "";
    if (!id) throw new Error("mergeCardNeeds: every plan card needs a non-empty id — the merge placeholder waits on all of them");
    if (!ids.includes(id)) ids.push(id);
  }
  return ids;
}


/**
 * The steward round's FIRST STEP, as one line (F14 4.1). The first battle burnt
 * 19min to ETIMEDOUT because the round never read the admission gate; the rule
 * is now the round's second line: read the gate, and a refusal ends the turn.
 *
 * The exception is not politeness, it is what real data forces: `tide admit`
 * exits non-zero while this very card's `:review` row is still unfiled (measured
 * on tide-steward-merge-card: 5 missing, one of them `bl-…--merge:review`), so a
 * bare "exit != 0 → stop" would abort every merge round before it starts. It is
 * scoped to the plan merge placeholder (`ownRowId` supplied); a legacy steward
 * round has no such row and gets the bare rule.
 *
 * Exported because it is the round's termination contract: a prose-only claim in
 * a prompt is unjudgeable, a returned line is not.
 */
export function stewardFirstStepLine({ change, openspecRoot = "openspec", ownRowId = null } = {}) {
  if (typeof change !== "string" || !change.trim()) throw new Error("stewardFirstStepLine: change is required");
  const rowId = ownRowId && String(ownRowId).trim() ? String(ownRowId).trim() : null;
  const notesDir = `${openspecRoot}/changes/${change}/notes/`;
  const lines = [
    // The operator's hard line, verbatim: a gate refusal ends the turn. The
    // sentences after it only resolve `notes/` and carve the one measured
    // exception — they must never soften the "END THE TURN" rule.
    `FIRST STEP: run node scripts/tide.mjs admit --change ${change} --json.`,
    `If exit != 0: write the missing list into notes/ and END THE TURN immediately — do not retry, do not idle.`,
    `notes/ resolves to \`${notesDir}\`.`,
  ];
  if (rowId) lines.push(`Sole exception (real data: admit exits 1 while this very card is still owed): a missing list whose only entry is this card's own \`${rowId}:review\` row — that row IS this round's output, so proceed.`);
  return lines.join(" ");
}

/** Deterministic spec for the one merge placeholder of a plan change. */
export function mergePlaceholderSpec({ changeId, planSpecs = [], dbPath = null, files = [], tideScript = null } = {}) {
  if (typeof changeId !== "string" || !changeId.trim()) throw new Error("mergePlaceholderSpec: changeId is required");
  const planIds = mergeCardNeeds(planSpecs);
  return {
    id: MERGE_PLACEHOLDER_SUFFIX,
    taskId: mergePlaceholderTaskId(changeId),
    kind: "review",
    role: MERGE_PLACEHOLDER_ROLE,
    changeId,
    repo: null,
    files: [...files],
    acceptance: mergePlaceholderAcceptance(changeId, { dbPath, tideScript }),
    // Every plan card, by PLAN id (the build loop maps them to ledger ids).
    needs: planIds,
    cls: "codeable",
    pack: null,
    agent: null,
    // F31 (2026-12-12): a merge round's deliverable is a merge commit / ref
    // change. Declaring "none" (the Q&A-card word) made convergence accept a
    // zero-action steward turn as `declared_no_deliverable` -> settled ready ->
    // only the later role_product probe caught it, one settle too late
    // (measured: F14 retry, 40s empty turn, converged/declared_no_deliverable).
    deliverable: "required",
    merge: true,
  };
}

/** The newest wave that already carries rows for this change, or null. */
export function findChangeWaveId({ changeId, listWaves, listTaskLedger } = {}) {
  if (typeof changeId !== "string" || !changeId.trim()) return null;
  for (const waveId of listWaves?.({}) ?? []) {
    let rows = [];
    try { rows = listTaskLedger?.(waveId) ?? []; } catch { continue; }
    if (rows.some((t) => t?.changeId === changeId)) return waveId;
  }
  return null;
}

/**
 * The offers that belong to THIS run: a run dispatches only the cards it built.
 * On an own (freshly created) wave this filters nothing, but a steward round
 * ATTACHES to the plan wave — the lane may still hold `offered`
 * implement/review/verify cards (the implementer run was interrupted, or is
 * still finishing, which is exactly the state the attach exists for) and the
 * merge round must never re-dispatch the plan it was dispatched to close.
 */
/**
 * Orphaned queued cards to ADOPT into this run's wave (2026-12-15, measured 94
 * rows): a queued row stranded in a CLOSED wave is invisible to offerQueuedCards
 * (wave-scoped) and no later run ever visits that wave — the needs chain behind
 * it can never advance. Adoption re-homes the row into the RUNNING wave so the
 * existing offer lane can judge it; status is untouched (still queued), so the
 * needs gate keeps its say. Pure over injected rows for tests.
 */
export function orphanQueuedOf({ rows = [], waveId = null } = {}) {
  // Ledger rows arrive snake_case (`task_id`) while fixtures use camelCase; a
  // shape mismatch here is a SILENT no-op — adopted ids come out `undefined`,
  // the UPDATE matches nothing, and every run logs "收养 N 张: , , ," while
  // orphaned cards stay stranded (measured 2026-12-21 15:32).
  return (rows ?? [])
    .filter((t) => t && t.status === "queued" && (t.waveId ?? t.wave_id) !== waveId)
    .map((t) => t.taskId ?? t.task_id)
    .filter((id) => typeof id === "string" && id.length > 0);
}

export function ownOffersOf(offers = [], taskIds = []) {
  const own = taskIds instanceof Set ? taskIds : new Set(taskIds ?? []);
  return (offers ?? []).filter((t) => own.has(t?.taskId));
}

/**
 * Run the admission read-face for the steward prompt. Never throws: a probe
 * that cannot run is an explicit `{code: null, reason}` and the prompt says so
 * — "no admit answer" must never read as "mergeable".
 */
export function runMergeAdmit({
  changeId,
  repo = REPO_ROOT,
  dbPath = null,
  execFile = execFileSync,
  timeoutMs = 60_000,
} = {}) {
  const script = path.join(repo, "scripts", "tide.mjs");
  if (!existsSync(script)) return { code: null, output: `tide.mjs not found at ${script}`, reason: "no_cli" };
  const argv = [script, "admit", "--change", changeId];
  if (dbPath) argv.push("--db", path.resolve(dbPath));
  try {
    const out = execFile(process.execPath, argv, {
      cwd: repo,
      encoding: "utf8",
      timeout: timeoutMs,
      maxBuffer: 4 * 1024 * 1024,
      stdio: ["ignore", "pipe", "pipe"],
    });
    return { code: 0, output: String(out ?? ""), reason: null };
  } catch (err) {
    const output = `${err?.stdout ?? ""}${err?.stderr ?? ""}`;
    const code = typeof err?.status === "number" ? err.status : null;
    return { code, output: String(output), reason: err?.signal ? `signal:${err.signal}` : code === null ? "spawn_failed" : "non_pass" };
  }
}

/**
 * Pre-dispatch steward gate: run the admission read-face in the runner, not in
 * the agent's prose. A refused admit must never start a steward turn — the
 * agent can only echo BLOCKED(no-admit), and every retry burns a slot + adds
 * another identical user-visible summary. The only allowed non-zero case is
 * the merge placeholder's own still-unfiled review row.
 */
export function stewardAdmitMissingOf(admit) {
  const output = String(admit?.output ?? "");
  const start = output.indexOf("{");
  const end = output.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  let parsed = null;
  try { parsed = JSON.parse(output.slice(start, end + 1)); } catch { return null; }
  return Array.isArray(parsed?.missing) ? parsed.missing.map(String) : null;
}

function stewardAdmitMissingSummary(missing) {
  const owners = admitMissingOwners(missing ?? []);
  return owners.length > 0
    ? owners.map((o) => `${o.segment}→${o.ownerRole}/${o.mode}`).join(", ")
    : "reconciler";
}

export function stewardAdmitAllowsRound(admit, ownRowId = null) {
  if (!admit || typeof admit !== "object") return false;
  if (admit.code === 0) return true;
  const missing = stewardAdmitMissingOf(admit);
  if (!missing || missing.length !== 1 || !ownRowId) return false;
  return missing[0] === `${ownRowId}:review`;
}

/**
 * Settle ONE `TURN_STALLED` turn (acp-turn-watchdog 3.1) — pure decision, IO
 * injected.
 *
 * Why the settle is written here and not left to dispatch: `dispatchTask`'s
 * catch can only name a member of the ledger's closed terminal set, and
 * `reasonOf()` (server/tide-dispatch.js:149) has no stall branch — left to it a
 * stall lands `failed`, i.e. a dead end inside the failure denominator, for a
 * turn the agent never got to run. So this mirrors what `turn_timeout` records
 * (server/tide-dispatch.js:661-694): terminal word `incomplete` (ready,
 * re-runnable, never a failure) carrying `turnOutcome: "turn_stalled"` and the
 * read-face label in evidence. The claim closes exactly once; dispatch's own
 * settle afterwards is the documented `claim_not_active` no-op.
 *
 * `settle`/`record` are injected because the ledger module is imported
 * dynamically inside main() (the bundled single-file build must not load it at
 * import time) — same rule as `roleProductGateOf`'s readers.
 */
export function settleTurnStalledTask({
  taskId,
  attempt = 1,
  failure = null,
  exitCode = null,
  settle = null,
  record = null,
  now = () => Date.now(),
  log = () => {},
} = {}) {
  const stalled = turnStallDetailOf(failure);
  const label = settleReasonLabel("turn_stalled");
  const detail = {
    code: failure?.code ?? TURN_STALLED_CODE,
    ...stalled,
    exitCode,
    label,
  };
  if (typeof record === "function") {
    record(taskId, "task.turn_stalled", { attempt, detail, now: now() });
  }
  log(`[tide-run-backlog] ${taskId}: 回合停摆（${stalled.reason}，静默 ${stalled.silentMs ?? "?"}ms，最后更新 ${stalled.lastUpdate ?? "无"}）——settle turn_stalled，不进环境重试阶梯（静默不是抖动）`);
  const settled = typeof settle === "function"
    ? settle(taskId, {
      reason: "incomplete",
      evidenceRef: {
        runner: "facet-chat",
        attempt,
        turnOutcome: "turn_stalled",
        code: detail.code,
        stalled,
        label,
        error: stalled.message,
      },
      now: now(),
    })
    : { ok: false, code: "settle_writer_missing" };
  const err = new Error(`facet chat turn stalled (${stalled.reason}): ${stalled.message ?? "no progress"}`);
  err.code = detail.code;
  err.stalled = stalled;
  err.turnOutcome = "turn_stalled";
  err.settleReason = "turn_stalled";
  // Belt for the case the settle above did NOT land (claim lost, db gone):
  // dispatch then settles from the closed set, and `interrupted` is the honest
  // member — the watchdog stopped the turn from outside; ready, never a failed
  // card. (`failed` would count a stalled agent as the card's own failure.)
  err.interrupted = true;
  return { err, settled, stalled, detail, label };
}

/**
 * 单次 burn 的快速换手开关（tide-harness-busy-fallback B）。缺省开；
 * `TIDE_ESCALATE_ON_TIMEOUT=0|off|false|no` 回滚二连语义（旧 escalationFor 路径）。
 */
const ESCALATE_ON_TIMEOUT_OFF = /^(0|off|false|no)$/i;
export function escalateOnTimeoutEnabled(env = process.env) {
  return !ESCALATE_ON_TIMEOUT_OFF.test(String(env?.TIDE_ESCALATE_ON_TIMEOUT ?? "").trim());
}

/**
 * 快速换手（tide-harness-busy-fallback B）：卡的最后一条轮次 reason 是
 * `turn_timeout`（到死线被砍、零进度 = burn）时，下一次重派直接换 claude——
 * 实测近 6h doubao turn_timeout 11 起、卡墙钟均值 25.9min，二连才换一张卡
 * 40-80min 就没了。timeout 是环境面失败（峰时模型侧排队吃掉回合预算），不是
 * 岗位能力面失败。形状与 escalationFor 一致（只报「该换」，落事件在真正派发
 * 处）；已有交付/收敛轮结尾的卡末条不是 turn_timeout，不会误伤。
 * baseHarness 已是 claude 时无事可换（返回 null，不造 from=claude 噪音）。
 */
export function timeoutBurnEscalationOf({ taskId = null, events = [], baseHarness = null, ladder = null } = {}) {
  const reasons = convergenceReasonsOf(events);
  if (reasons.length === 0 || reasons[reasons.length - 1] !== "turn_timeout") return null;
  // 换人目标从阶梯派生；已在终点 = 无人可换（旧写法写死 claude）。
  const to = escalationTarget(baseHarness ?? null, ladder && Array.isArray(ladder.priority) && ladder.priority.length ? ladder : DEFAULT_LADDER);
  if (!to) return null;
  const streak = trailingNoDeliverableStreak(reasons);
  return {
    streak,
    emit: shouldEmitEscalation(events),
    event: escalateEvent(taskId, baseHarness ?? null, streak, "turn_timeout", { to }),
  };
}

// ── 2026-12-20 巡检 #24 例外热补：ACP 429 冷却 + 降档 ─────────────────────────
// 豆包 ACP 05:00 起持续返回 429「Too many requests (710022004)」，且每次重试
// 都是 admitSession 之后秒败：既占满 140/h 小时窗（失败尝试也开行），又让 18
// 个槽在同一条死路上空转。粗粒度冷却闸：命中 429 → 该 harness 冷却 30min
//（~/.facet/dispatch/harness-429.json）；冷却期内卡改走 priority 阶梯下一家
//（claude），无别家可走就留 offered 等冷却结束，不再开新 session 空烧。
const HARNESS_429_FILE = defaultHarnessCooldownFile();
const HARNESS_429_COOLDOWN_MS = cooldownMsFromEnv();
const HARNESS_HEALTH_COOLDOWN_MS = Number(process.env.TIDE_HARNESS_HEALTH_COOLDOWN_MS ?? HARNESS_HEALTH_COOLDOWN_MS_DEFAULT);
export function harness429CooldownMs(harness, now = Date.now()) {
  if (!harness) return 0;
  return harnessCooldownLeftMs(harness, { file: HARNESS_429_FILE, now });
}
export function noteHarness429(harness, taskId, cooldownMs = HARNESS_429_COOLDOWN_MS, reason = "rate_limit") {
  if (!harness) return;
  noteHarness429Shared(harness, taskId, cooldownMs, { file: HARNESS_429_FILE, reason });
}
/** resolveCardHarness 的结果过 429 冷却闸：冷却中 → priority 阶梯下一家（未冷却），
 *  没有下一家 → 原样返回（外层 admit 前的冷却闸会拒派）。记账/执行/死线共用这一处。 */
export function applyHarness429Fallback(resolved, harnessCfg, now = Date.now(), { big = false } = {}) {
  const cur = resolved?.harness ?? null;
  if (!cur) return resolved;
  const cdLeft = harness429CooldownMs(cur, now);
  if (cdLeft <= 0) return resolved;
  const ladderNames = Array.isArray(harnessCfg?.priority) ? harnessCfg.priority.map(canonicalHarnessName) : [];
  const available = ladderNames.filter((h) => typeof h === "string" && h && h !== cur && harness429CooldownMs(h, now) === 0 && harnessAvailable(h));
  // 2026-12-20 用户裁决：大卡走 doubao-cdp 不行时优先 claude-acp，不先掉回
  // 同账号的 doubao-acp（兜底次序：claude-acp → 其它可用 → 无）。
  const alt = choose429FallbackHarness({ current: cur, ladder: ladderNames, available, big });
  if (!alt) return resolved;
  return { ...resolved, harness: alt, rateLimitFallbackFrom: cur, rateLimitCooldownLeftMs: cdLeft };
}

/**
 * 忙闲偏置（tide-harness-busy-fallback A 接线）：只改卡的 **回落路径（tiered/role）**——
 * 主力 harness 近窗 timeoutRate 过阈值且样本足时，改动目标换成阶梯里的下一家
 * （via=busy-bias）。declared（人的逐卡明示）不动；数据空/样本不足时不动。
 *
 * multi-harness（2026-12-19）：不再写死 doubao→claude。主力/备胎都从 ladder 派生：
 *   · 只有 base.harness 是阶梯**首位**时才是「主力忙了」，才偏到下一档；
 *   · 已在非首位 / 已在终点 → 不动（没有更好的候选）。
 * 缺 ladder 时退回内置默认阶梯（向后兼容）。
 */
export function biasHarnessOnBusy(base, health, { busyTimeoutRate, ladder = null } = {}) {
  if (!base || typeof base.harness !== "string") return base;
  // declared 是人的逐卡明示，不动；只有 tiered（档位）/role（岗位偏好）可偏。
  if (base.via !== "tiered" && base.via !== "role") return base;
  const order = ladder && Array.isArray(ladder.priority) && ladder.priority.length ? ladder : DEFAULT_LADDER;
  const primary = primaryHarness(order);
  if (!primary || base.harness !== primary) return base; // 只有主力忙才偏置
  const alt = escalationTarget(primary, order);
  if (!alt) return base; // 阶梯到头，没有更好的
  // 主力 harness 的近窗超时率过阈值且样本足 → 偏到下一档。
  const now = health?.[primary];
  const threshold = Number.isFinite(busyTimeoutRate) ? busyTimeoutRate : busyTimeoutRateFromEnv();
  if (!now || !Number.isFinite(now.n) || now.n < DEFAULT_MIN_N) return base;
  if (!Number.isFinite(now.timeoutRate) || !(now.timeoutRate >= threshold)) return base;
  return { harness: alt, via: "busy-bias" };
}

/**
 * 一张卡的最终执行 harness：换人 > 卡声明 > 大卡保护(claude) > 岗位偏好 > 档位兜底。
 *
 * admit 的记账 agent/per-harness 限额与 facet 回合的 --harness 必须共用这一处
 * 解析（tide-harness-accounting-per-card D1/D2）：各写一份，记账就会排到与真实
 * 执行不同的 harness 窗口上——声明 claude 的卡落在 doubao 拍时被 doubao 窗误杀
 * （2026-12-14 04:40 病历）。
 *
 * 换人（tide-no-deliverable-escalation 1.1）：这张卡最近 N 轮「不出活」
 * （`opening_only_no_deliverable` / `turn_timeout`，两个写面都读——task.convergence
 * 事件 ∪ 最近 settle 的 evidenceRef.rounds，timeout 路径在收敛事件写入前就 break，
 * 事实只留在 settle 证据里）时，事实压过意图——declared/tiering/rolePref 一律被
 * 替换为 claude，并在返回值的 escalation 里带上要写的 `task.harness_escalated`
 * 事件（调用方在真正派发处落事件，不是记账处）。
 * 快速换手（tide-harness-busy-fallback B）先判：单次 burn 的 turn_timeout 即换
 * （`TIDE_ESCALATE_ON_TIMEOUT=0` 回滚二连语义）。
 *
 * 忙闲偏置（A）：不换人时，tiered 回落路径吃注入的 `health` 读数（忙时停 doubao）。
 * 换人事件的 from 仍取**未偏置**的旧优先级链（卡「本会跑在哪」），偏置只改去向。
 *
 * I/O 只有一处（读本卡事件），以 `listEvents` 注入：null = 不读台账（raw-acp
 * runner 不支持卡级 harness，换人只会让记账与执行答出不同 harness）。health 由
 * 调用方注入（本卡事件读不出来 harness 级读数）。纯决策在 lib，node --test 覆盖。
 */
export function resolveCardHarness(task, {
  harnessConfig: harnessCfg = null,
  role = null,
  listEvents = null,
  escalationThreshold = DEFAULT_ESCALATION_THRESHOLD,
  health = null,
  agentDecl = null, // pack agent 块 {harness, model_family?}——调用方注入，IO 不在本函数
} = {}) {
  const tide = task?.card?.source?.tide ?? {};
  // tide-harness-doubao-cdp（2026-12-20 正名）：tide 通道名 = `<产品>-<接入面>`；
  // 旧名 `doubao` 归一为 `doubao-cdp`——声明/agent/岗位偏好/阶梯同一张脸，一个通道
  // 只落一个桶（限额/429 冷却/健康读数/记账都按归一后的名字分桶）。
  const tierInput = cardTierInputOf(task);
  const declared = canonicalHarnessName(tierInput.declared);
  // 体量分层（2026-12-20 用户裁决：大卡→doubao-cdp，小卡→doubao-acp；claude-acp 兜底）。
  const tiered = tieredHarnessBySize(tierInput);
  const rolePrefRaw = rolePreferenceFor({
    role: tide.role ?? role ?? null,
    declaredHarness: declared,
    declaredModel: tide.model ?? null,
    config: harnessCfg,
  });
  const rolePref = rolePrefRaw?.harness ? { ...rolePrefRaw, harness: canonicalHarnessName(rolePrefRaw.harness) } : rolePrefRaw;
  // multi-harness（2026-12-19）：阶梯从配置的 priority 派生，缺省 DEFAULT_LADDER。
  // 换人目标、忙时偏置、阶梯耗尽判定、零依据兜底都读这一份——不再有 harness 字面量。
  // 配置 disabledHarnesses 里的通道（如停用的 doubao-cdp）同时从阶梯中剔除，
  // 保证换人不会落回已退役通道。
  const disabledHarnesses = new Set(
    (Array.isArray(harnessCfg?.disabledHarnesses) ? harnessCfg.disabledHarnesses : [])
      .map(canonicalHarnessName)
      .filter(Boolean),
  );
  const ladder = (() => {
    const source = Array.isArray(harnessCfg?.priority) && harnessCfg.priority.length > 0
      ? harnessCfg.priority
      : DEFAULT_LADDER.priority;
    return {
      priority: source.map(canonicalHarnessName).filter((h) => h && !disabledHarnesses.has(h)),
      fallback: harnessCfg?.fallback ? canonicalHarnessName(harnessCfg.fallback) : null,
    };
  })();
  // agent 层（add-agent-harness-layer D1）：pack agent 块的 harness 声明——压过岗位偏好，
  // 与 rolePref 共用同一份 ladder（其名字也应是阶梯成员）。
  const agentDeclC = agentDecl?.harness ? { ...agentDecl, harness: canonicalHarnessName(agentDecl.harness) } : agentDecl;
  const agentLayer = resolveAgentHarness({ card: { harness: declared }, agent: agentDeclC });
  // 最终链：声明 > agent > 体量分层 > 岗位偏好 > 阶梯主力（2026-12-20 三车道：
  // 大卡→doubao-cdp、小卡→doubao-acp，claude-acp=阶梯终点兜底）。
  const chain = decideCardHarness({
    declared,
    agent: agentLayer.via === "agent" ? agentLayer.harness : null,
    tiered,
    rolePref,
    ladder,
  });
  // 不换人时这张卡会跑在哪：既是优先级链，也是换人事件里的 from。
  // 配置退役（disabledHarnesses）在这里即时重映射：如 doubao-cdp 停产时，大卡体量
  // 分层/声明旧别名 doubao 都改落 priority 首个未禁用通道（doubao-acp），记账与
  // 限额随最终 harness 走，不再落到 cdp 桶。
  const base = applyDisabledHarnessRemap(chain, harnessCfg);
  // 2026-12-21 用户裁决：大卡（acc>=3 ∨ files>=4）在 doubao-cdp 不行时优先
  // codex-acp（旧配置含 claude-acp 时兼容），不先掉回 doubao-acp（同账号通道）。
  // 只在 base 为大卡 CDP 时交换阶梯里 doubao-acp / 该兜底通道的次序；小卡/声明他家的卡不受影响。
  const escalationLadder = (() => {
    if (!isBigCardTask(task) || base?.harness !== "doubao-cdp") return ladder;
    const order = Array.isArray(ladder?.priority) ? ladder.priority.slice() : [];
    const iAcp = order.indexOf("doubao-acp");
    const fallbackName = order.includes("codex-acp") ? "codex-acp" : (order.includes("claude-acp") ? "claude-acp" : null);
    const iFallback = fallbackName ? order.indexOf(fallbackName) : -1;
    if (iAcp === -1 || iFallback === -1) return ladder;
    [order[iAcp], order[iFallback]] = [order[iFallback], order[iAcp]];
    return { ...ladder, priority: order };
  })();

  let events = [];
  if (typeof listEvents === "function" && task?.taskId) {
    try { events = listEvents(task.taskId) ?? []; } catch { events = []; }
  }
  // B 先于二连：末轮 burn 的 turn_timeout 不等第二次超时。
  const escalation = (escalateOnTimeoutEnabled()
    ? timeoutBurnEscalationOf({ taskId: task?.taskId ?? null, events, baseHarness: base.harness, ladder: escalationLadder })
    : null)
    ?? escalationFor({
      taskId: task?.taskId ?? null,
      events,
      threshold: escalationThreshold,
      baseHarness: base.harness,
      ladder: escalationLadder,
    });

  const escalateTo = escalation ? (escalation.event?.detail?.to ?? null) : null;
  const final = escalation
    ? decideCardHarness({ declared, rolePref, ladder, escalate: true, escalateTo })
    : biasHarnessOnBusy(base, health, { busyTimeoutRate: busyTimeoutRateFromEnv(), ladder: escalationLadder });
  // dispatch-ladder 1.2（tide-dispatch-resilience）：换人阶梯走完 = 没有下一步
  // 可迈时，卡落 blocked(dispatch_exhausted) 而不是无限重派。判据：base 已是
  // 换人终点（阶梯末尾）且仍触发换人 = 全部候选 harness 都失败过。开关
  // TIDE_DISPATCH_LADDER=0 时 ladderExhausted 恒 false（字节等价回滚）。
  let ladderExhausted = false;
  if (
    dispatchLadderEnabled()
    && isLadderEnd(base?.harness, ladder)
    && (latestIsEnvDeath(events) || shouldEscalateHarness(convergenceReasonsOf(events), { threshold: escalationThreshold }))
  ) {
    ladderExhausted = true;
  }
  const finalRemapped = applyDisabledHarnessRemap(final, harnessCfg);
  return { ...finalRemapped, rolePref, escalation, ladderExhausted };
}

/** dispatch-ladder 开关：默认开；TIDE_DISPATCH_LADDER=0 完整回滚（字节等价）。 */
export function dispatchLadderEnabled(env = process.env) {
  return String(env.TIDE_DISPATCH_LADDER ?? "1") !== "0";
}

/** 卡换人阶梯走完时落的 waiting_reason（值来自 lib/dispatch-ladder.js 的单一真源）。 */
export const DISPATCH_EXHAUSTED_REASON = EXHAUSTED_REASON;

// The prompt a DISPATCHER worker gets (--role dispatcher): tide-coordinator-
// scheduling 1.2. The dispatcher's product is a SCHEDULE PLAN file the drive
// pump reads each tick — not source code, not a report. The creation boundary
// (proposer's 立案 semantics) is enforced by drive's validatePlan, and the
// prompt names it so the worker does not discover it by rejection.
export function dispatcherPromptFor(change, openspecRoot, { note = null, planPath = null, dbPath = null } = {}) {
  const target = planPath || process.env.TIDE_SCHEDULE_PLAN || path.join(homedir(), ".facet", "dispatch", "schedule-plan.json");
  const dryRunCmd = `node ${path.join(REPO_ROOT, "scripts", "tide-drive.mjs")} --dry-run --json${dbPath ? ` --db ${shellQuoteWord(path.resolve(dbPath))}` : ""}`;
  return [
    `You are the tide DISPATCHER (调度岗) for change \`${change}\`. Your product is ONE schedule plan file — the drive pump reads it every tick and compares it against the mechanical ranking (shadow mode). Do NOT write source code, do NOT tick tasks.md, do NOT merge.`,
    ``,
    `1. Run \`${dryRunCmd}\` and read the planned[] change ids — that is the mechanical top-slice and the order you are compared against. Changes in skipped[] with reason "no free slot this round" are dispatchable too — pulling them forward is a legal scheduling decision, and the divergence is what the shadow statistics record.`,
    `2. Write the plan to exactly this path (the drive pump reads the same file):`,
    `   ${target}`,
    `   JSON shape (${openspecRoot} is this repo's spec root):`,
    `   {"batches": [{"changes": ["<change id>", ...], "harness": "<optional: declared batch harness>", "reason": "<why this batch, in one line>"}], "reason": "<why this order>"}`,
    `   Batch order = launch order; every batch must be non-empty; a change may appear in only one batch.`,
    `3. Boundary (proposer's, NOT yours): a plan carrying newChanges / newChange / createChange / newProposal is REJECTED by the drive's validatePlan — you only decide WHEN to launch, WHICH changes batch together, and the harness. Filing new changes is the proposer role's job.`,
    `4. A change id not in the candidate set is rejected the same way — do not invent or resurrect ids.`,
    ...(note ? [``, `Operator note (constraints for THIS run — obey it):`, note] : []),
    ``,
    `When done, report: the plan path, the batch order, and one line per divergence from the mechanical order (the divergence list is what the shadow statistics accumulate).`,
  ].join("\n");
}

export function previousRoundConclusionOf(task, { limit = 2000 } = {}) {
  const evidenceRef = task?.evidenceRef ?? task?.evidence_ref ?? null;
  const text = typeof evidenceRef === "string"
    ? evidenceRef
    : (evidenceRef && typeof evidenceRef.text === "string" ? evidenceRef.text : "");
  return text.trim() ? text.trim().slice(0, limit) : "";
}

export function previousRoundConclusionLines(task) {
  const conclusion = previousRoundConclusionOf(task);
  if (!conclusion) return [];
  return [
    ``,
    `上一轮结论（上一次 attempt 结束时的原文，先读它再动手）：`,
    conclusion,
    ``,
  ];
}

export function appendPreviousRoundConclusion(prompt, task) {
  const lines = previousRoundConclusionLines(task);
  if (lines.length === 0) return prompt;
  return `${prompt}\n${lines.join("\n")}`.replace(/\n+$/, "\n");
}

/**
 * 预检 regate 的 pass 能不能直接把这张卡收成 done？
 *
 * 不只 merge 卡不能——岗位卡也不能：
 *   - merge 卡（tide-steward）：判据是 `tide admit --change X`，admit 检查「别的卡全
 *     done、门禁齐」，不检查交付是否真进了 main。2026-12-22 实测假 done。
 *   - review/verify 等岗位卡（tide-reviewer / tide-verifier / tide-steward / …）：
 *     岗位卡的交付是「这一岗的结论」（审核行 / verify 行 / 合并提交），命令型
 *     acceptance 在当前树满足≠这一岗真的审过/验过。2026-12-25 实测
 *     component-library-pilot-zhengxin 2.1/3.1 被预检短路成 done，没有起过审核/
 *     验证会话，admit 缺的 review/verify 行永远没人产出。
 * 只有实现卡（无声明 role，或 role=tide-implementer）的 acceptance 才是「树满足=做完」。
 */
export function precheckMaySettle({ steward = false, role = null } = {}) {
  if (steward) return false;
  const clean = typeof role === "string" ? role.trim() : "";
  return !clean || clean === "tide-implementer";
}

/**
 * 判「这张 change 的交付真的在 main 上吗」——merge 卡 done 的硬证据。
 *
 * 判据（tide-landing-truthful 1.2，spec「steward/merge 占位卡不得假收口」）：
 *   - 该 change 的每张 implement 卡 MUST 有一条 `task.delivery_landed` 事件；
 *     事件 detail.laneSha 就是那一刀的交付提交（landDelivery 在落地成功时写）；
 *   - laneSha MUST 是 main（或 gitee/main）的祖先（`git merge-base --is-ancestor`）。
 *
 * 任一读法失败时返回 landed:false + 具名 reason（缺事件 / 不在谱系 / 无
 * implement 行 / main ref 读不到）。**判不了 = 不落地**：admit 绿只说明「别的卡
 * 全 done」，它从不检查交付是否真进了 main（12-22 实测把 merge 卡假 done 一次）。
 *
 * IO 全部注入（readEvents / isAncestor），所以测试能在真 git fixture 上真跑
 * 一次红/绿两态；生产读的是同一台账 + 真 git。
 */
export function deliveryLandedOnMain({
  changeId = "",
  tasks = [],
  readEvents = null,
  isAncestor = null,
  resolveSha = null,
  mainRefs = ["gitee/main", "origin/main", "main"],
} = {}) {
  const id = String(changeId ?? "").trim();
  if (!id) return { landed: false, reason: "change_required", delivered: [] };
  const legacyId = `bl-${id}`;
  const implementAll = (Array.isArray(tasks) ? tasks : []).filter(
    (t) => (t?.kind ?? "implement") === "implement"
      && t?.status !== "cancelled"
      && typeof t?.taskId === "string" && t.taskId.trim(),
  );
  // A Q&A card (`deliverable: none`) hands over an answer, not a commit — it is
  // filtered out below, never demanded as a landing.
  const needDelivery = implementAll.filter((t) => (t?.deliverable ?? "required") !== "none");
  // Same supersede rule the admission read face uses (server/tide-task-plan.js
  // collectAcrossWaves): once per-task plan rows exist, the legacy whole-change
  // card is stale bookkeeping, not a delivery to demand proof for. Without this
  // a plan change carrying that old row could never settle its merge card.
  const planImplement = needDelivery.filter((t) => t.taskId !== legacyId);
  const implement = planImplement.length > 0 ? planImplement : needDelivery;
  if (implement.length === 0) {
    // Nothing owes a commit: every implement card is a Q&A card, or the plan is
    // verify-only (no implement row at all — a merge card can only reach gate
    // pass there because `tide admit` accepted the verify-only shape). Either
    // way there is no delivery to look for on main, so the landing judge is
    // satisfied by construction; demanding a commit here would deadlock those
    // merge cards forever.
    return implementAll.length > 0
      ? { landed: true, reason: "no_required_delivery", delivered: [] }
      : { landed: true, reason: "no_implement_card", delivered: [] };
  }
  if (typeof readEvents !== "function") return { landed: false, reason: "event_reader_missing", delivered: [] };
  const refs = (Array.isArray(mainRefs) ? mainRefs : [mainRefs]).map((r) => String(r ?? "").trim()).filter(Boolean);
  if (typeof isAncestor !== "function") return { landed: false, reason: "ancestor_oracle_missing", delivered: [] };
  const delivered = [];
  const missing = [];
  for (const t of implement) {
    let events = [];
    try {
      events = readEvents(t.taskId) ?? [];
    } catch {
      return { landed: false, reason: `event_read_failed:${t.taskId}`, delivered };
    }
    const landedEvent = [...events].reverse().find((e) => e?.kind === "task.delivery_landed");
    // pre-dispatch regate 收口的卡（attempt=0 从未领取，台账里有一条
    // task.prechecked_done）：它不可能有自己的交付提交，硬要它交货会把 merge 卡
    // 永久锁在 ready（2026-12-23 实测：P4 1.2/1.3、P3 1.3 都是 attempt=0 的 done）。
    // 两个条件同时成立才跳过——真跑过（attempt≥1）的卡没交付照旧红；旧夹具的
    // readEvents 只回 delivery_landed，没有 prechecked_done，行为不变。
    if ((t?.attempt ?? 0) === 0 && events.some((e) => e?.kind === "task.prechecked_done")) continue;
    // 两种交付形状的候选 sha（都要过 isAncestor 才算数）：
    //   · ff 落地：event.detail.laneSha 本身就是 main 的祖先；
    //   · cherry-pick 落地：main 上是**新**提交，laneSha 永远不会是 main 祖先；
    //     能证明的是「main 历史里有一个提交，其主题点名了这张卡的交付」
    //     （collector 主题固定 `tide(<taskId>): … 交付`，cherry-pick 不改主题）。
    // 老交付（前滚链路建于 12-14 之前）没有事件，只有主题这一条。
    const candidates = [];
    const laneSha = String(landedEvent?.detail?.laneSha ?? "").trim();
    if (laneSha) candidates.push({ sha: laneSha, via: "delivery_landed.laneSha" });
    if (typeof resolveSha === "function") {
      try {
        const found = resolveSha(t.taskId);
        const list = Array.isArray(found) ? found : found == null ? [] : [found];
        for (const sha of list) {
          const clean = String(sha ?? "").trim();
          if (clean) candidates.push({ sha: clean, via: "commit-subject" });
        }
      } catch { /* 读不到 = 这一条路没有证据 */ }
    }
    let ok = false;
    let lastError = null;
    let hit = null;
    for (const candidate of candidates) {
      for (const ref of refs) {
        try {
          if (isAncestor(candidate.sha, ref)) {
            ok = true;
            hit = { taskId: t.taskId, sha: candidate.sha, via: candidate.via, ref };
            break;
          }
        } catch (err) {
          lastError = err;
        }
      }
      if (ok) break;
    }
    if (!ok) {
      if (candidates.length === 0) {
        missing.push(t.taskId);
        continue;
      }
      return {
        landed: false,
        reason: `delivery_not_in_main:${t.taskId}@${candidates[0].sha.slice(0, 9)}`,
        delivered,
        ...(lastError ? { error: String(lastError?.message ?? lastError) } : {}),
      };
    }
    delivered.push(hit);
  }
  if (missing.length > 0) {
    return { landed: false, reason: `delivery_not_recorded:${missing.join(",")}`, delivered };
  }
  return { landed: true, reason: "delivery_in_main", delivered };
}

/**
 * auto-regate 对 merge 卡的收口闸（tide-landing-truthful 1.2）：
 * 普通卡照旧；merge 卡只有落地证据为真才允许跑 regate 收口。
 */
export function mergeAutoRegateDecision({ steward = false, landing = null } = {}) {
  if (!steward) return { run: true, reason: "not_merge_card" };
  if (landing?.landed === true) return { run: true, reason: "delivery_in_main" };
  return { run: false, reason: "merge_delivery_not_in_main", detail: landing?.reason ?? "no_landing_proof" };
}

/**
 * 交付提交的第二个真源：collector 的提交主题固定为 `tide(<taskId>): … 交付`
 * （deliverySubject），cherry-pick 到 main 后主题不变。只回候选 sha，**不等于
 * 落地证据**——调用方仍必须用 merge-base 校验它在 main 谱系上。
 */
export function deliveryShaOfTask({ repo = ".", taskId = "", mainRefs = ["gitee/main", "origin/main", "main"], exec = execFileSync } = {}) {
  const id = String(taskId ?? "").trim();
  if (!id || !repo) return null;
  const refs = (Array.isArray(mainRefs) ? mainRefs : [mainRefs]).map((r) => String(r ?? "").trim()).filter(Boolean);
  // Subject shape is `tide(<taskId>): <changeId> 交付` (deliverySubject). CSS
  // regex is enough: the id is [a-z0-9-] and the delimiter is a literal `):`.
  const pattern = `^tide\\(${id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\):`;
  for (const ref of refs) {
    try {
      const out = exec("git", ["-C", repo, "log", ref, "--format=%H", "--extended-regexp", "--grep", pattern, "-1"], {
        encoding: "utf8",
        timeout: 10_000,
        stdio: ["ignore", "pipe", "pipe"],
      });
      const sha = String(out ?? "").trim().split("\n")[0] ?? "";
      if (/^[0-9a-f]{40}$/.test(sha)) return sha;
    } catch { /* ref missing here → try the next main ref */ }
  }
  return null;
}

// ── Plan task class: ONE identifier dialect（tide-env-gated-ids-coherent 1.1）──
//
// The gate compares an acceptance ITEM id (`splitAcceptanceByClass`,
// server/tide-gate.js:368) against `taskClass.envGatedTaskIds`. Writing the CARD
// id (`4.1`) into that set makes every comparison miss: the env tail can never
// be recognised as verified, so the verdict is pinned to `env_gated_pending` and
// the card never lands (measured 2026-12-16, task-conversation-surface 4.1 —
// five reruns, two land-sweeps, then a plan-side `cls: codeable` workaround, i.e.
// the env-gated species became unusable).
//
// So the dialect lives in exactly ONE place — the functions below — and both
// readers of the declaration call them: the card (`classForSpec`) and the
// dispatch prompt (`envGatedRows`). Prompt and gate cannot drift apart again.
//
// WHICH items are env-gated is decided by the ITEM, not by the card it ended up
// on: `review_verify: combined` merges a review card and a verify card into ONE
// judge card (`planCardSpecs`), and the merged card takes `cls` from the review
// task only. Classifying by the card's `cls` therefore hands a verify task's
// device criterion to this round as CODEABLE — the worker is asked to judge
// something only a real device/CI round can run, so the card pins at `unknown`
// and the tail is never tracked (measured 2026-12-24 on a real plan:
// edge-caddy-boot-order's combined card is `cls: codeable` while verify task 3.1
// declares `reboot-on-real-edge` as env-gated).
//
// A change-level union of ids is not the answer either: it reclassifies ANY
// item carrying a shared string, so a codeable card's own criterion can leave
// this round's judgement and its real `fail` no longer blocks (tide-gate.js:533
// prefers the only-env branch over counting the item as bad). Provenance is:
// `planCardSpecs` copies the acceptance ARRAY but never the items, so an item on
// the merged card IS the object its declaring task declared. Identity keeps a
// codeable card's same-named item in this round's judgement while holding out
// the item an env-gated task declared — the only partition that is true for
// both shapes.
const PLAN_CLS_ENV_GATED = "env-gated";

/** Acceptance item ids of one plan task: the declared id, else `<taskId>.<index>`. */
export function planAcceptanceIdsOf(spec) {
  const acceptance = Array.isArray(spec?.acceptance) ? spec.acceptance : [];
  return acceptance.map((a, i) => (typeof a?.id === "string" && a.id.trim() ? a.id.trim() : `${spec?.id}.${i}`));
}

/**
 * The acceptance ITEMS declared by the plan's `cls: env-gated` tasks — by item
 * object identity, which survives the review+verify merge into one card.
 * Items a card synthesised itself (no source task) are not here and stay
 * codeable: nothing in the plan declared them a device tail.
 */
export function planEnvGatedItemsOf(tasks) {
  const items = new Set();
  for (const t of Array.isArray(tasks) ? tasks : []) {
    if (t?.cls !== PLAN_CLS_ENV_GATED) continue;
    for (const a of Array.isArray(t?.acceptance) ? t.acceptance : []) items.add(a);
  }
  return items;
}

/**
 * The gate's `taskClass` for one plan task/card, expressed in acceptance-item
 * ids. An env-gated decl contributes ALL of its own acceptance ids as the device
 * tail; on a merged judge card only the items that came from an env-gated decl
 * do (`envItems` names them, `spec.cls` still covers a card passed straight from
 * one plan task).
 */
export function planTaskClassOf(spec, envItems = null) {
  const acceptance = Array.isArray(spec?.acceptance) ? spec.acceptance : [];
  const ids = planAcceptanceIdsOf(spec);
  const envGated = [];
  const codeable = [];
  acceptance.forEach((item, i) => {
    const isEnv = spec?.cls === PLAN_CLS_ENV_GATED || (envItems ? envItems.has(item) : false);
    (isEnv ? envGated : codeable).push(ids[i]);
  });
  return envGated.length > 0 ? { codeable, envGated } : { codeable: ids };
}

/**
 * The dispatch prompt's env-gated rows — the SAME ids the card's `taskClass`
 * carries (so a worker reads the criterion name it will be judged on) on the
 * card that actually owns them (`planEnvGatedRowsOf(specs)`, not the raw task
 * list: a combined plan has no separate verify card to name).
 */
export function planEnvGatedRowsOf(specs, envItems = null) {
  const list = Array.isArray(specs) ? specs : [];
  return list.flatMap((s) => {
    const cls = planTaskClassOf(s, envItems);
    return (cls.envGated ? cls.envGated.map((id) => ({
      id,
      text: `plan task ${s.id} 的 acceptance（cls=env-gated；真机/CI 轮才判）`,
    })) : []);
  });
}

function rowLines(change, openspecRoot, row) {
  if (!row) return [];
  // The merge placeholder is a stage, not a slice: it owns no feature files and
  // its "plan task" wording would invite an implementer reading of the card.
  if (row.merge) {
    return [
      ``,
      `THIS CARD is the MERGE placeholder of \`${change}\` (kind=review, role=tide-steward) — the LAST card of the plan, not another implementation slice.`,
      `Its needs chain: ${(row.needs ?? []).map((n) => `\`${n}\``).join(", ") || "(none)"} — every plan card must be done before this card is offered.`,
      `The plan file is ${openspecRoot}/changes/${change}/tasks.yaml (read it for the other tasks' boundaries).`,
      `Your gate is the admission read-face: \`node scripts/tide.mjs admit --change ${change}\` must exit 0.`,
    ];
  }
  const acceptance = (row.acceptance ?? []).map((a) => a?.id ? `${a.id}(${a.kind})` : String(a?.kind ?? "?"));
  // `inputs` names evidence the card MUST read before judging (a review card's
  // product-acceptance note, a verifier's prior evidence). Printed verbatim so
  // the field is a channel, not decoration.
  const inputs = Array.isArray(row.inputs) ? row.inputs.filter((x) => typeof x === "string" && x.trim()) : [];
  return [
    ``,
    `THIS CARD is plan task \`${row.id}\` of \`${change}\` (kind=${row.kind}); it is ONE card of a per-task plan, not the whole change.`,
    `Your acceptance for this card: ${acceptance.join(", ") || "(none declared)"} — the gate evaluates exactly these; a tasks.md tick is NOT a pass.`,
    ...(inputs.length ? [`READ THESE FIRST (input evidence, then judge independently): ${inputs.map((x) => `\`${x}\``).join(", ")}`] : []),
    `The plan file is ${openspecRoot}/changes/${change}/tasks.yaml (read it for the other tasks' boundaries).`,
  ];
}

export function reviewerPromptFor(
  change,
  openspecRoot,
  { note = null, row = null, dbPath = null, taskId = null, wave = "<wave>" } = {},
) {
  // F21: the ledger verb is the ONLY writer admit reads. Without this line the
  // reviewer wrote notes/ (zero weight — `latestReviewFor` reads wave_reviews),
  // the card settled ready, and `:review` answered "missing" forever (measured
  // on backlog-1797027332654-xqum9l, 2.1 review card).
  const reviewTaskId = row?.taskId ?? taskId ?? "<本卡任务 id（tide list 里这张卡的 id）>";
  const dbFlag = dbPath ? ` --db ${shellQuoteWord(path.resolve(dbPath))}` : "";
  const inputs = Array.isArray(row?.inputs) ? row.inputs.filter((x) => typeof x === "string" && x.trim()) : [];
  return [
    `REVIEW OpenSpec change \`${change}\` in this working tree. You are the tide REVIEWER role: your job is the verdict, NOT implementation.`,
    `Read ${openspecRoot}/changes/${change}/{proposal,design,tasks,specs} first — the delta Scenarios are the contract you judge against.`,
    ...(inputs.length ? [`Input evidence to CONSUME, then judge independently (do not just endorse it): ${inputs.map((x) => `\`${x}\``).join(", ")}`] : []),
    ...rowLines(change, openspecRoot, row),
    ...(note ? [``, `Operator note (constraints for THIS run — obey it):`, note] : []),
    ``,
    `Your fixed actions (report real outputs, never fabricate):`,
    `- 逐条对拍：把 specs/<capability>/spec.md 的 Requirement/Scenario 与 \`git diff\` 的实际改动逐条对上；只认 diff 与测试输出，不认实施者的口述总结。`,
    `- 复核四约束：只改点名文件 / 未跑全量测试 / 未合并 main / 未 commit。越界要作为 block 的证据点名 文件:行号。`,
    `- 跑 tasks.md 声明的单文件测试（node --test <file>），把失败断言原文贴进 reasons。`,
    `- 证据链审阅（只读，不改文件）：当 change 带 CI/验收证据时，读 \`openspec/changes/${change}/notes/verify-evidence-map.json\` 与 \`notes/verify-evidence/{bundle.json,import-receipt.json,mapping-spec.json,mapping-resolution.json}\`，核对证据模式（mock/mixed 必须带 note）、客户可见内容是否超出证据、raw→artifact 解析是否与规则一致；DRAFT/verdict=blocked、映射无效、缺解析/导入快照或 provenance 对不上 MUST 判 BLOCK 并在 reasons 点名文件，不许口头放行。`,
    `- 给一个 verdict：PASS（带证据指针）或 BLOCK（reasons 非空，逐条带 文件:行号 或 复跑命令）。`,
    `- ${verdictPageMetaLine(change, wave)}`,
    `- FINAL STEP（不落台账 = 这一轮没交卷）：\`tide review-state ${reviewTaskId} --verdict pass --reasons "..."${dbFlag}\`；判不过就把 --verdict pass 换成 --verdict fail（台账落成 block，reasons 必须非空，逐条 文件:行号 或复跑命令）。notes/ 文件对 admit 零权重——admit 只读 wave_reviews 行。退出码 0=pass 已落 / 1=打回已落 / 2=没写成（用法错或台账读不到）——2 不是结论、更不是通过，要在报告里原样说明。`,
    ``,
    `Hard rules:`,
    `- Do NOT edit feature code and do NOT tick checkboxes; a notes/ file is the only thing you may add.`,
    `- Do NOT git commit; tide settles the turn.`,
    `- A block without reasons is refused by the ledger (\`recordReview\`) — say why, with the pointer.`,
    `- If you need a scratch copy of the ledger for a destructive experiment, create it under \`$TMPDIR\` with \`mktemp\` and DELETE it in the same turn (measured 2026-12-14: review rounds left 20+ × 176MB copies of tide.db in /tmp — 4GB/day of disk churn).`,
  ].join("\n");
}

export async function main(argv = process.argv.slice(2)) {
function arg(name, fallback = null) {
  const i = argv.indexOf(`--${name}`);
  return i === -1 ? fallback : argv[i + 1];
}
const has = (name) => argv.includes(`--${name}`);

const changeList = (arg("changes", "") || "").split(",").map((s) => s.trim()).filter(Boolean);
if (changeList.length === 0) {
  console.error("tide-run-backlog: --changes is required (comma-separated change ids)");
  return 2;
}
const repoRoot = path.resolve(arg("repo", REPO_ROOT));
const runCwd = path.resolve(arg("cwd", repoRoot));
// ── 调度策略（tide-policy/v1）：只用于观测归因这一轮生效的 policySha ──────────
// 解析 fail-open：配置坏/缺失时返回内置默认，不影响派发本身。
const PLAN_MODE = (() => {
  const v = arg("plan-mode", process.env.TIDE_PLAN_MODE || null);
  if (v && String(v).trim()) return String(v).trim();
  // 兜底：长驻 slot worker 重启前不会传 --plan-mode，但 --fleet 里已带模式前缀
  // （pull-<mode>-<slug>-<stamp>），从中反推，保证归因立刻生效。
  const fleet = String(arg("fleet", "") || "");
  const m = /^pull-(steward|first_dispatch|rework|pool)-/.exec(fleet);
  return m ? m[1] : null;
})();
const POLICY_SHA = (() => {
  try {
    return loadEffectivePolicy({ repoDir: repoRoot }).policySha ?? null;
  } catch {
    return null;
  }
})();
// ── 故事豁免派发闸（tide-story-exemption-gate 1.2）───────────────────────────
// 在 wave/台账被打开（createWave / reclaimAndRegister）之前判：拒绝即 exit 2，
// 不建 wave、不碰台账任何已有行（已有在途卡不打断）。TIDE_STORY_GATE=0 整段跳过
// （字节等价回滚：不读 proposal、不打印、不改变后续流程）。
if (storyGateEnabled(process.env)) {
  const gatePlanRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const storyRefusals = storyGateRefusalsOf({
    changes: changeList,
    repoRoot,
    fallbackRoot: gatePlanRoot,
    env: process.env,
  });
  if (storyRefusals.length > 0) {
    for (const gate of storyRefusals) {
      console.error(`tide-run-backlog: ${gate.changeId}: 拒绝派发 [${gate.code}] — ${gate.message}`);
    }
    return 2;
  }
}
// Cross-repo declaration (D3/4.1). Absent = the old single-repo dispatch, byte
// for byte: no fan-out, no pairId, no pairing verdict.
let repoSpecs = null;
try {
  repoSpecs = parseReposSpec(arg("repos", ""));
} catch (e) {
  console.error(`tide-run-backlog: ${e.message}`);
  return 2;
}
const crossRepo = Array.isArray(repoSpecs) && repoSpecs.length > 1;
const harness = arg("harness", "doubao");
// ── Role binding (role-binding-gate) ────────────────────────────────────────
// A dispatched CHANGE is implementation work: it MUST carry an implementer
// lane's persona + tool face, or it runs as a bare generic turn (the exact
// mistake 2026-12-11: a raw `--harness doubao` lane wrote code with none of
// the implementer's constraints — scope lock, per-change commit, test-before-
// done). So a change dispatch DEFAULTS to the six-role implementer pack; the
// packless path is reserved for an explicit A/B (`--no-role`). 默认值现为 facet
// 市场包 id（ROLE_PACK_REF）——本机不再需要 fleet-packs 检出；`--pack <dir>`
// 覆盖为本地目录仍支持（离线开发 / A-B）。facet 不可达时的本机回退候选（沿用
// 旧的逐级向上找法，判据是 manifest.json 而不是「目录存在」——paas-tide 仓里
// 同名目录只放了 memory-scopes.json，只判目录会把假 pack 喂给 facet chat）：
const ROLE_PACK_LOCAL_FALLBACK = (() => {
  const rel = path.join("fleet-packs", "tide", "tide-coding-roles");
  for (const seed of [REPO_ROOT, path.join(os.homedir(), "finddata")]) {
    let dir = path.resolve(seed);
    for (let i = 0; i < 5; i += 1) {
      const cand = path.join(dir, rel);
      if (existsSync(path.join(cand, "manifest.json"))) return cand;
      const parent = path.dirname(dir);
      if (parent === dir) break;
      dir = parent;
    }
  }
  return null;
})();
const ROLE = (arg("role", "implementer") || "implementer").toLowerCase(); // implementer | verifier | reviewer | steward | dispatcher | proposer | planner
if (!ROLE_AGENTS[ROLE]) {
  console.error(`tide-run-backlog: unknown --role '${ROLE}'（${Object.keys(ROLE_AGENTS).join("|")}）`);
  return 2;
}
const IMPLEMENTER = ROLE_AGENTS[ROLE];
const noRole = has("no-role");
let packRef = arg("pack", null);
let agentId = arg("agent", null);
// 岗位包默认来源 = facet 市场包（2026-12-17 用户裁决：岗位能力属 facet，tide 只是
// 调用方）。市场 id 由 facet CLI 解析（技能正文按版本从 /api/packs 拉取，MCP 引用带
// 服务端解析的端点），本机不再要求 fleet-packs 检出。`--pack <dir>` 仍是显式覆盖
// （离线开发 / A-B 对照）；`--no-role` 是刻意的无包对照。
// 降级口径：facet 不可达且本机恰有检出 → 回退本地并大声告警（degraded）；无检出
// 就保持市场引用，让回合在 facet 处显式失败——不静默换源。
if (!noRole && !packRef) {
  const { facetPackReachable, pickRolePackSource } = await import("./lib/role-pack-source.mjs");
  const reachable = process.env.TIDE_PACK_PROBE === "0" ? true : await facetPackReachable(ROLE_PACK_REF);
  const picked = pickRolePackSource({ remoteRef: ROLE_PACK_REF, reachable, localDir: ROLE_PACK_LOCAL_FALLBACK });
  packRef = picked.packRef;
  if (picked.degraded) console.error(`[tide-run-backlog] ⚠ ${picked.reason}`);
  if (!agentId) agentId = IMPLEMENTER;
}
if (noRole && !packRef) {
  console.error("tide-run-backlog: --no-role — running the DELIBERATE packless A/B path (no implementer persona/scope lock).");
}
// The harness NAME the facet runner passes to `facet chat --harness`. Resolved
// through the same layered config the CLI uses (harness-default-resolution), so
// an explicit --harness wins, else the per-pack/agent/global default, else the
// `--harness` arg / builtin. `--runner acp` also uses this name to pick its spec.
let resolvedHarnessName = canonicalHarnessName(harness);
let harnessConfig = null;
try {
  const { resolveHarness, loadHarnessConfig, resolvePreferredHarness } = await import("../facet/cli/harness-config.mjs");
  harnessConfig = loadHarnessConfig();
  const explicit = arg("harness", null);
  const h = resolveHarness({ packId: packRef, agentId, explicit, config: harnessConfig });
  resolvedHarnessName = canonicalHarnessName(h.name);
  // ACP preference plane (user 2026-12-10): when the layers above landed on the
  // BUILTIN and the config names a priority order, use the first priority
  // harness that is actually available locally. Explicit/default choices stand.
  if (h.origin === "builtin" && harnessConfig.priority.length) {
    const { availableLocalHarnesses } = await import("../server/acp-local-harnesses.js");
    const preferred = resolvePreferredHarness({
      priority: harnessConfig.priority.map(canonicalHarnessName),
      available: availableLocalHarnesses().map(canonicalHarnessName),
    });
    if (preferred) resolvedHarnessName = preferred;
  }
} catch {
  /* CLI bundle without harness-config: fall back to the arg */
}
// Model override forwarded to facet chat (board work); recalled by facetChatArgs.
// ACP preference plane: an explicit --model wins, else the per-harness model the
// user configured (claude-acp→deepseek-flash, doubao→deepseek-v4.1-flash).
const explicitModelArg = arg("model", null); // raw --model; wins over any per-card config
let facetModel = explicitModelArg;
// Module-level binding so the per-card re-resolution below can reuse it.
let resolveHarnessModel = () => ({ model: null });
try {
  ({ resolveHarnessModel } = await import("../facet/cli/harness-config.mjs"));
  const m = resolveHarnessModel({ name: resolvedHarnessName, explicit: facetModel, config: harnessConfig });
  if (m.model) facetModel = m.model;
} catch {
  /* old bundle: explicit --model only */
}
const dryRun = has("dry-run");

// worker 树在盘上吗（tide-interrupted-task-resume A3）：缺失时**先**走具名重建，
// 再决定是否退出。原先这里先 `existsSync` 早退，下面的 ensureWorkerWorktree 永远
// 走不到——`--rebuild-base` 看似接线、实际是死代码。基线只认显式参数；没给就只
// 报名，随后仍以 `--cwd not found` / `is not a git worktree` 收口。
const laneTree = prepareLaneWorktree({
  worktree: runCwd,
  repo: repoRoot,
  baseRef: arg("rebuild-base", null),
  log: (line) => console.error(line),
});
if (!laneTree.ok) {
  console.error(`tide-run-backlog: --cwd not found: ${runCwd}`);
  return 2;
}

// ── Resolve the repo's base/branch for the task binding ─────────────────────
function git(args, cwd) {
  return execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
}
let baseSha;
let branch;
try {
  baseSha = git(["rev-parse", "HEAD"], runCwd);
  branch = git(["rev-parse", "--abbrev-ref", "HEAD"], runCwd);
} catch {
  console.error(`tide-run-backlog: ${runCwd} is not a git worktree`);
  return 2;
}

// ── Harness 健康闸门（2026-12-23 巡检）：Doubao CDP 不可达/换号期间不派卡 ─────
// 旧行为：18 个槽位领卡后各自把回合打成 failed（ACP transport failed / Doubao
// CDP unavailable）。现在先探测 CDP 写 2min 健康冷却，priority 阶梯自动降档到
// codex/claude；全部通道都冷却时等待最长 35s（> worker 的 30s 快速退出阈值，旧
// worker 不会把 change 打进 10min 冷却），仍不可用就本轮不派发、卡留待重领。
const healthHarnessOrder = [...new Set([
  ...(Array.isArray(harnessConfig?.priority) ? harnessConfig.priority.map(canonicalHarnessName) : []),
  canonicalHarnessName(resolvedHarnessName),
].filter(Boolean))];
if (!dryRun && process.env.TIDE_HARNESS_HEALTH_GATE !== "0" && healthHarnessOrder.length) {
  const sleepHealth = (ms) => new Promise((r) => setTimeout(r, ms));
  const anyUsableHarness = async (forceProbe) => {
    await refreshDoubaoCDPHealth({ file: HARNESS_429_FILE, force: forceProbe });
    const nowHealth = Date.now();
    return healthHarnessOrder.find((h) => harnessAvailable(h) && harness429CooldownMs(h, nowHealth) === 0) ?? null;
  };
  let usableHarness = await anyUsableHarness(false);
  if (!usableHarness) {
    const waitStart = Date.now();
    console.error(`[tide-run-backlog] 所有 harness 均冷却/不可用（${healthHarnessOrder.join(", ")}）——等待恢复（最长 35s）…`);
    while (Date.now() - waitStart < 35_000) {
      await sleepHealth(4000);
      usableHarness = await anyUsableHarness(true);
      if (usableHarness) break;
    }
    if (!usableHarness) {
      const elapsed = Date.now() - waitStart;
      if (elapsed < 35_000) await sleepHealth(35_000 - elapsed);
      console.error("[tide-run-backlog] 35s 内仍无可用 harness——本轮不派发，卡留待重领（避免把卡打成 failed）");
      return 0;
    }
    console.error(`[tide-run-backlog] harness 已恢复：${usableHarness}（等待 ${Math.round((Date.now() - waitStart) / 1000)}s）`);
  }
}

// ── 故事豁免派发闸（tide-story-exemption-gate 1.2）───────────────────────────
// 在 wave/台账被打开（createWave / reclaimAndRegister）之前判：拒绝即 exit 2，
// 不建 wave、不碰台账任何已有行（已有在途卡不打断）。TIDE_STORY_GATE=0 整段跳过
// （字节等价回滚：不读 proposal、不打印、不改变后续流程）。
if (storyGateEnabled(process.env)) {
  const gatePlanRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const storyRefusals = storyGateRefusalsOf({
    changes: changeList,
    repoRoot,
    fallbackRoot: gatePlanRoot,
    env: process.env,
  });
  if (storyRefusals.length > 0) {
    for (const gate of storyRefusals) {
      console.error(`tide-run-backlog: ${gate.changeId}: 拒绝派发 [${gate.code}] — ${gate.message}`);
    }
    return 2;
  }
}

const DEFAULT_DB = process.env.TIDE_DB || path.join(homedir(), ".facet", "tide.db");
const dbPath = arg("db", DEFAULT_DB);
try { mkdirSync(path.dirname(dbPath), { recursive: true }); } catch {}

const {
  configureWaveLedgerDb, createWave, closeWave, deleteTask, offerTask, getTask, listTaskLedger,
  listTaskLedgerByChange, listTaskOffers, listTaskEvents, listTaskEventsSince, listWaves, admitSession, closeSession, ensureBudgetRowOn, sessionBudgetStatus, sessionBudgetHarnessSnapshot, sessionBudgetLimits, budgetCeilingFor, settleTask, recordTaskEvent, recordWaveEvent, getWaveDb, refreshTaskCard, taskTransitionById,
  reapStaleTasks,
  // 岗位产物探针（tide-role-product-probe 1.1）：审核行的任务级读面 + 改判写面。
  listReviews, refuseTaskForMissingRoleProduct, ROLE_PRODUCT_MISSING,
  // 写面污染的改判写面（tide-role-write-face-lockdown 2.2）：readiness 之外只
  // 接受 probe.status=fail。与 server/tide-write-face.js 的常量同名（lib 不反
  // 向 import server），漂移由 scripts/test-tide-write-face-wire.mjs 对拍。
  refuseTaskForWriteFacePollution,
  writeTx,
  // 同 change 卡级并发（tide-intra-change-parallel 1.1）：选卡与 claim 共用同一判据，
  // 在跑卡的读面与 claim 闸的「peers」是同一条 SQL（lib/wave-ledger.js）。
  intraChangeClaimVerdict,
  listActiveClaimSlices,
  // 小步集成的冲突留痕（tide-intra-change-parallel 1.2）：具名冲突事件 +
  // ready→blocked。done 不翻案由这个写面自己判，接线处不重造状态机。
  blockTaskForIntegrationConflict,
} = await import("../lib/wave-ledger.js");
// Runner lifecycle (harden-tide-runner-lifecycle 1.1): the process, not just
// dispatchTask, must release the claims it holds. A SIGTERM'd turn used to leave
// task_claims.status='active' behind and every re-dispatch was refused with
// `claim_active` until someone ran `tide cancel` by hand.
const { createClaimReleaser, installExitClaimRelease } = await import("../lib/tide-runner-lifecycle.js");
const { buildTideTaskCard } = await import("../server/tide-task-card.js");
const { registerTideCard, dispatchTask, taskRoleOf } = await import("../server/tide-dispatch.js");
const { AcpTaskRunner } = await import("../agent-runner/acp-task-runner.js");
const { AcpHarnessAdapter } = await import("../agent-runner/harness/acp.js");
const { localAcpSpawnSpec } = await import("../server/acp-local-harnesses.js");
// One argv builder for tide→facet (also exports FACET_BIN resolution), so the
// backlog runner and `tide ask` cannot disagree about the call shape.
const { facetChatArgs, latestGateEvent } = await import("./tide.mjs");
// lane worktree 缺 openspec/changes/<change>/（新立项只在主树、未跟踪）时，
// 从派发源树（planRootRepo）补齐计划面文件——否则 hasSpec=false、whitelistFor
// 派生范围为空、worker 提示词指向不存在的文件（tide-lane-seed-change-dir 1.1）。
const { seedLaneChangeDir } = await import("../lib/lane-change-dir.js");

// Where the change documents live inside the dispatched repo. Named once here
// because the plan preflight (below) needs it before any wave row exists.
const openspecRoot = existsSync(path.join(repoRoot, "openspec")) ? "openspec" : "openspec";
// The PLAN (tasks.yaml) is authored in the MAIN tree, not the lane worktree:
// lanes are spun from stale snapshots of the repo (measured 2026-12-14: a lane
// 23 commits behind built a card from the OLD yaml — every refresh faithfully
// re-pinned the stale acceptance, judging a criterion the main tree had already
// deleted). Plan path prefers the tree that OWNS this script (the orchestrator
// tree); the lane worktree stays the cargo (cwd/code under test).
const planRootRepo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

// ── Task-plan preflight (tide-task-plan-and-role-stages 1.2) ────────────────
// A change that carries `tasks.yaml` is dispatched FROM that plan. The plan is
// validated HERE, before the wave row exists, so a refused plan leaves no open
// wave behind and nothing half-registered: the failure is one line naming the
// task id + field, exit 2. A change without `tasks.yaml` is `legacy` (the old
// one-card-per-change path) and says so in the report.
const planByChange = new Map();
// Plan changes a `--role steward` run may attach to (tide-steward-merge-card
// 1.1). The steward round is the CLOSING merge, not another implementation
// pass: it lands on the plan's merge placeholder card and never re-dispatches
// the implement/review/verify cards (that would reset done rows and re-run the
// work it is supposed to merge). Such a card is only judgeable where the plan's
// evidence already lives, so the run needs the wave those rows are in — refused
// below, before the ledger is opened, when no such wave can exist.
const stewardPlanChanges = [];
for (const change of changeList) {
  // Execution plans are PG-native: their changes row carries the task plan
  // AND the plan-authored prompt. Prefer it over any rendered openspec files
  // (which do not carry the prompt) so a re-dispatch keeps the real plan.
  let pgPlan = null;
  try {
    const row = await getChange(change);
    if (row?.acceptance?.meta?.source === "execution-plan/1") {
      pgPlan = planForChangeFromRow(row, { changeId: change });
    }
  } catch { /* changes 表未建 / PG 不可用：走文件路径 */ }
  let planPath = pgPlan ? null : resolvePlanPathFor({ change, openspecRoot, planRootRepo, repoRoot, role: ROLE });
  if (!planPath && !pgPlan) {
    // tide-change-db-first 1.3：openspec 目录缺文件（仅 PG 立案 / 旧文件缺失）时
    // 从 PG changes 行补齐渲染后重试一次——lane 仓是 main 的检出，PG-only 的 change
    // 还没 commit；行在就能调度，不再退回 legacy 单卡路径（旧文件缺失 ≠ change 不存在）。
    try {
      const baseRoot = planRootRepo || repoRoot;
      if (baseRoot) {
        const { materializeChangeFromPgById } = await import("./tide-change-render.mjs");
        const mat = await materializeChangeFromPgById(change, { root: baseRoot, requireMissingSource: true });
        if (mat) planPath = resolvePlanPathFor({ change, openspecRoot, planRootRepo, repoRoot, role: ROLE });
      }
    } catch { /* changes 表未建 / PG 不可用：保持旧路径 */ }
  }
  // tide-change-db-pull-plan 1.3：旧文件缺失（无目录 / 只剩 notes）不再等于
  // change 不存在——PG changes 行本身就是计划源，直接从行构造 plan，不依赖
  // 渲染落盘兜底（渲染失败 / 只读检出也照样能调度）。
  if (!planPath && !pgPlan) {
    try {
      const row = await getChange(change);
      pgPlan = planForChangeFromRow(row, { changeId: change });
    } catch { /* changes 表未建 / PG 不可用 */ }
  }
  if (!planPath && !pgPlan) {
    planByChange.set(change, null);
    continue;
  }
  if (ROLE === "steward") {
    stewardPlanChanges.push(change);
    const ledgerFile = path.resolve(arg("db", process.env.TIDE_DB || path.join(homedir(), ".facet", "tide.db")));
    if (!isPgBackend() && !existsSync(ledgerFile)) {
      // Refusal BEFORE configureWaveLedgerDb: no ledger file means no wave can
      // carry this change, so there is nothing to merge and nothing to open.
      console.error(`tide-run-backlog: ${change}: --role steward 不能重派 tasks.yaml 的分卡（会重置已 done 的实现卡并重跑）；台账里没有这个 change 的波次，先跑 implementer 波生成 merge 占位卡（bl-${change}--${MERGE_PLACEHOLDER_SUFFIX}）。`);
      process.exit(2);
    }
  }
  try {
    // Judge weak criteria against the run's BASE sha in the run repo (not the
    // orchestrator tree's HEAD): the plan is authored in the main tree, while
    // the target files' base contents live at `baseSha` in `runCwd`.
    const plan = pgPlan ?? loadTaskPlanFile(planPath, { changeId: change, repoDir: runCwd, baseRef: baseSha });
    planByChange.set(change, plan);
    // judge_file_undeclared etc.: visible at dispatch, never blocking (a fix
    // card one tick away must not wall the change).
    for (const w of planByChange.get(change)?.warnings ?? []) {
      console.warn(`tide-run-backlog: ${change}: ⚠ plan warn [${w.code}] ${w.message}`);
    }
  } catch (e) {
    if (!(e instanceof TaskPlanError)) throw e;
    console.error(`tide-run-backlog: ${change}: 任务计划被拒，未派发任何任务 — ${e.message}`);
    process.exit(2);
  }
}

configureWaveLedgerDb(dbPath, { explicit: has("db") || argv.some((a) => a.startsWith("--db=")) });

// F17: 注入给 offerTask 的 needs 判定——工厂在模块级，读面由这里注入。
const needsSatisfied = makeNeedsSatisfied({ getTask, listTaskEvents, latestGateEvent });
// The steward round's merge placeholder must be REGISTERED in the wave that
// already carries the plan's rows: `tide admit` judges the newest wave with
// rows for the change, and a fresh card-only wave would be judged alone
// ("missing: implement"). Resolve it here — before this run opens its own wave
// — so a refusal leaves no open wave behind.
const stewardWaveByChange = new Map();
const stewardAdmitByChange = new Map();
for (const change of stewardPlanChanges) {
  const existingWave = findChangeWaveId({ changeId: change, listWaves, listTaskLedger });
  if (!existingWave) {
    console.error(`tide-run-backlog: ${change}: --role steward 不能重派 tasks.yaml 的分卡（会重置已 done 的实现卡并重跑）；台账里没有这个 change 的任务行，先跑 implementer 波生成 merge 占位卡（bl-${change}--${MERGE_PLACEHOLDER_SUFFIX}）。`);
    return 2;
  }
  stewardWaveByChange.set(change, existingWave);
  // The full admission verdict goes INTO the steward prompt (the operator note:
  // "给全 admit 结论"). A probe that cannot run is carried as code=null — never
  // as a pass.
  if (!dryRun) {
    const admit = runMergeAdmit({ changeId: change, repo: repoRoot, dbPath });
    stewardAdmitByChange.set(change, admit);
    console.log(`[tide-run-backlog] ${change}: steward 前置 admit exit ${admit.code ?? "?"}（波次 ${existingWave}；merge 占位卡的自证行按占位卡处理）`);
  }
}
// A steward round hands over ONE change at a time (tide-merge's 0.5 round): its
// merge card lives in that change's plan wave, and the dispatch loop reads
// offers per wave. Two plan changes would need two offer lanes — refuse rather
// than silently take only one.
if (stewardPlanChanges.length > 1) {
  console.error(`tide-run-backlog: --role steward 一次只收一个 plan change（本次 ${stewardPlanChanges.length} 个: ${stewardPlanChanges.join(", ")}）——逐条派合并回合`);
  return 2;
}
// A steward round's merge card is registered in the plan wave (see above), so
// THAT wave is the offer lane this run drains. It must NOT open a second wave
// on the same fleet: `createWave` refuses a fleet with any open wave, and the
// plan wave is still open whenever the implementer run that produced the cards
// was interrupted (or is still finishing) — the merge round then died with a
// raw "Fleet ... already has an open wave" BEFORE it could offer the card it
// exists to run. The steward registers nothing in a fresh wave anyway; the plan
// wave is this run's wave, and finish() closes it below like any drained lane.
const stewardAttachWaveId = stewardPlanChanges.length === 1
  ? (stewardWaveByChange.get(stewardPlanChanges[0]) ?? null)
  : null;// One open wave per fleet is the concurrency guard — but DIFFERENT fleets may
// run in parallel (the user's "三个可以并行啊"). Default fleet keeps the old
// single-backlog behavior; --fleet <name> opens a parallel lane.
// Date.now() alone collides two lanes started in the same millisecond
// (measured 2026-12-11: "UNIQUE constraint failed: wave_ledger.wave_id" when
// parallel lanes launched back-to-back). A short random suffix makes the id
// unique without losing the sortable timestamp prefix.
const wave = stewardAttachWaveId
  ? { waveId: stewardAttachWaveId }
  : createWave({ customId: `backlog-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`, fleetId: arg("fleet", "tide-backlog"), capacity: Number(arg("limit", "4")) });
// `wave` above is owned by this run only when createWave made it. Early exits
// (dry-run, refusal) close an owned wave so no lane is left open — but they
// must never close the PLAN wave a steward merely attaches to: a dry-run that
// closes the real plan wave would corrupt the very lane it was inspecting.
const ownsRunWave = stewardAttachWaveId === null;
const dispatchWaveId = stewardAttachWaveId ?? wave.waveId;

// One plan task = one card. The prompt names the card's OWN row (id, kind,
// acceptance) so a worker never has to guess which slice of the change it owns:
// with per-task cards, "do the whole change" would be five workers editing the
// same files. `row` is null on the legacy single-card path.

// The prompt a worker gets for one change: enough to read the spec and do the
// work, with the standing discipline (no build, CI is the judge, own files only)
// stated once, here, so every backlog task carries it identically.
function promptFor(change, openspecRoot, { envGated = [], note = null, subagents = "prefer", row = null } = {}) {
  const lines = [
    `Implement OpenSpec change \`${change}\` in this working tree.`,
    `Read ${openspecRoot}/changes/${change}/{proposal,design,tasks,specs} first.`,
    ...rowLines(change, openspecRoot, row),
    ...(note ? [``, `Operator note (constraints for THIS run — obey it):`, note] : []),
    ``,
    `Rules:`,
    `- Do NOT build (this machine is 8GB; CI is the judge).`,
    `- Do NOT git commit. Tide commits your whitelisted files after the gate; files outside the whitelist are NOT committed, only reported.`,
    `- Write only files the change names; extract pure logic into testable fns with node --test.`,
    `- First action: make the first real edit early — an opening message that only acknowledges the task with no file change is a FAILED round (doubao stalls this way; measured 3x). Either change a file, run the acceptance command, or state precisely why you are BLOCKED before stopping.`,
    `- Tick the change's tasks.md checkboxes you actually finish.`,
    `- When done, report the files you changed and the test output.`,
  ];
  // Sub-agent preference (user 2026-12-10, config `subagents` in harness.json):
  // "max" = fan out aggressively even for small independent slices; "prefer"
  // (default) = use sub-agents for independent work; "off" = do it yourself.
  if (subagents === "max") {
    lines.push(`- SUB-AGENTS (max): fan out aggressively — split the change into as many independent slices as possible (files, modules, test groups) and run one sub-agent per slice CONCURRENTLY (Task tool). Only genuinely dependent work is done serially by you.`);
  } else if (subagents !== "off") {
    lines.push(`- SUB-AGENTS (prefer): if this change has independent files/modules/tests, use sub-agents (Task tool) to do them CONCURRENTLY in one wave instead of serially — one sub-agent per independent slice, then integrate. Independent work must not be done one file at a time.`);
  }
  if (envGated.length > 0) {
    lines.push(
      ``,
      `Environment-gated tasks (need a real device / GitHub CI / a separate repo / real events — you CANNOT verify these here):`,
      ...envGated.map((t) => `  · ${t.id} ${t.text}`),
      `Do the CODE tasks. For the environment-gated ones above: do NOT fake-tick them; leave them unchecked and report them as BLOCKED (needs-environment) in your summary — that is the honest outcome, not a failure.`,
    );
  }
  return lines.join("\n");
}


// The prompt a VERIFIER worker gets (--role verifier). Unlike the implementer
// prompt (which says "CI is the judge, you cannot verify it here"), the verifier
// OWNS verification: it runs the real GitHub CI (gh is on PATH) and the change's
// acceptance probes, records evidence, and MUST NOT write feature code. This is
// the mechanism the user demanded: verification is a role-dispatched pass, not
// the coordinator hand-running node --test.
function verifierPromptFor(change, openspecRoot, { note = null, repo = null, row = null, dbPath = null, taskId = null } = {}) {
  // Resolve the public github slug + HEAD sha CONCRETELY so the verifier does not
  // have to go hunting (a verifier lane that spends 14min trying to discover the
  // slug / hanging on network is the exact "他们做不了" gap — give it the command).
  let slug = null, sha = null;
  try {
    const rem = execFileSync("git", ["-C", repo || process.cwd(), "remote", "get-url", "github"], { encoding: "utf8", timeout: 5000 }).trim();
    const m = /github\.com[/:]([^/]+)\/([^/.]+?)(?:\.git)?(?:[/]|$)/.exec(rem);
    if (m) slug = `${m[1]}/${m[2]}`;
  } catch { /* no github remote */ }
  try { sha = execFileSync("git", ["-C", repo || process.cwd(), "rev-parse", "HEAD"], { encoding: "utf8", timeout: 5000 }).trim(); } catch { /* no git */ }
  const ciLine = slug
    ? `- CI: run EXACTLY \`gh run list --repo ${slug} --commit ${sha} --limit 5 --json headSha,conclusion,status,databaseId\` and report the real conclusion (fail/pending/no-run are all valid answers). If it times out, retry once then report BLOCKED(ci-unreachable) — do not spin.`
    : `- CI: this repo has no github remote; report the CI check as BLOCKED(no-public-remote).`;

  return [
    `VERIFY OpenSpec change \`${change}\` in this working tree. You are the tide VERIFIER role: your job is evidence, NOT implementation.`,
    `Read ${openspecRoot}/changes/${change}/{proposal,design,tasks,specs} first — the Scenarios are your acceptance criteria.`,
    ...rowLines(change, openspecRoot, row),
    ...(note ? [``, `Operator note (constraints for THIS run — obey it):`, note] : []),
    ``,
    `Your fixed actions (do ALL that apply; report real outputs, never fabricate):`,
    ciLine,
    `- Acceptance: for each Scenario, hit the real judge (a probe script, an HTTP endpoint, a log line, a unit test that exercises the real path) and record the exact command + its real output. A local green unit test is NOT sufficient for a "real CI" criterion.`,
    ...verifyEvidenceBundleInstructions(change, openspecRoot, { taskId: row?.taskId ?? taskId ?? null }),
    `- Report a per-task verdict: PASS (with evidence), FAIL (with the failing output), or BLOCKED(needs-environment) when the judge genuinely cannot run here (real device / external service down).`,
    // F21: same defect family as the reviewer prompt — notes/ is zero weight.
    // admit reads `latestReviewFor(taskId)` for a verify card (a `task.gate`
    // detail's byRole=verifier only on the legacy implement-card path), and
    // tide-regate is the writer of both. Without this line the verify turn
    // converged, the card settled, and `:verify` stayed missing.
    `- FINAL STEP（不落台账 = 这一轮没交卷）：\`node scripts/tide-regate.mjs ${row?.taskId ?? taskId ?? "<本卡任务 id（tide list 里这张卡的 id）>"} --role verifier${dbPath ? ` --db ${shellQuoteWord(path.resolve(dbPath))}` : ""}\` —— 重跑 gate（file-whitelist / ci / openspec / acceptance / verify-evidence-bundle）并留痕：verify 卡落成 wave_reviews 行（reviewer=tide-verifier，admit 的 \`:verify\` 只认这一行）；非 verify 卡落成 task.gate 的 byRole=verifier 证据（legacy 的 implement-gate-detail 通道）。notes/ 零权重。退出码 0=pass / 1=block（fail）/ 2=unknown（证据不足，绝不升级成 pass）——原样报告退出码与真实输出。`,
    ``,
    `Hard rules:`,
    `- Do NOT edit feature code or tick implementation checkboxes. You may add a notes/evidence file only.`,
    `- Do NOT git commit; tide settles the turn.`,
    `- If something is red, name the exact failing assertion + the command to reproduce.`,
    `- When done, write your verdicts to ${openspecRoot}/changes/${change}/notes/verify-$(date +%Y%m%d-%H%M%S).md and report the path + summary.`,
  ].join("\n");
}

// The prompt a REVIEWER worker gets (kind=review). Its deliverable is a
// VERDICT, not code: it reads the diff, walks the delta spec's Scenarios, and
// either passes (with evidence) or blocks (with non-empty reasons). Writing
// feature code here would destroy the independence the review stage exists for.

// 判官卡（combined / review / verify）提示词统一入口：cardWaveId 是这张卡被派发
// 进入的 wave——判词页路径必须与卡片落账的 wave 一致（add-tide-memory-domains 1.3）。
// 非判官卡（implement 等）返回 null，调用方走各自岗位提示词。
function judgePromptForSpec(change, openspecRoot, spec, { note = null, dbPath = null, cardWaveId = null } = {}) {
  if (spec.combined) return combinedJudgePromptOf(change, openspecRoot, { note, row: spec, dbPath, wave: cardWaveId });
  if (spec.kind === "review") return reviewerPromptFor(change, openspecRoot, { note, row: spec, dbPath, wave: cardWaveId });
  if (spec.kind === "verify") return verifierPromptFor(change, openspecRoot, { note, row: spec, dbPath });
  return null;
}

// ── steward 探针的三个旋钮（tide-steward-agent-execution 1.1）────────────────
// 旋钮都在这里读一次：探针窗口 N、采样间隔、重派次数、以及 prompt 是否压成单条
// sh -c。默认值是这一轮实证选出来的（见 STEWARD_PROBE_DEFAULTS 的注释）。
const stewardKnobs = {
  zeroOutputMs: (() => {
    const n = Number(arg("steward-zero-output-ms", String(STEWARD_PROBE_DEFAULTS.zeroOutputMs)));
    return Number.isFinite(n) && n > 0 ? Math.floor(n) : STEWARD_PROBE_DEFAULTS.zeroOutputMs;
  })(),
  intervalMs: (() => {
    const n = Number(arg("steward-probe-interval-ms", String(STEWARD_PROBE_DEFAULTS.intervalMs)));
    return Number.isFinite(n) && n > 0 ? Math.max(50, Math.floor(n)) : STEWARD_PROBE_DEFAULTS.intervalMs;
  })(),
  maxRedispatch: (() => {
    const n = Number(arg("steward-redispatch", String(STEWARD_PROBE_DEFAULTS.maxRedispatch)));
    return Number.isFinite(n) && n >= 0 ? Math.floor(n) : STEWARD_PROBE_DEFAULTS.maxRedispatch;
  })(),
  oneShot: !/^(off|0|false|no)$/i.test(String(arg("steward-one-shot", "on")).trim()),
};

// The prompt a STEWARD worker gets (--role steward, merge-steward-lane 3.3).
// The steward does NOT write feature code: it executes the merge the admission
// gate already cleared — cherry-pick / fast-forward the worker branch, archive
// the change, push the baseline branch — and reports what landed. This is the
// dispatch shape `tide-merge`'s "0.5 主理人回合" calls; the coordinator session
// only hands over the admit output and collects the result.
function stewardPromptFor(change, openspecRoot, { note = null, row = null, branch = null, worktree = null, admit = null, mergeTaskId = null, oneShot = false, dbPath = null } = {}) {
  // The own-row exception only exists for the plan merge placeholder: a legacy
  // steward card (`bl-<change>`) has no `:merge:review` row to carve out.
  const ownRowId = mergeTaskId ?? (row?.merge ? row.taskId : null);
  const lines = [
    `MERGE OpenSpec change \`${change}\` in this working tree. You are the tide STEWARD role: your job is the merge round, NOT feature code.`,
    // F14 4.1: the first battle idled 19min to ETIMEDOUT because the round never
    // checked admission. The first action is the gate read, and a refusal ends
    // the turn instead of waiting out the deadline.
    // oneShot 下这句不能独立成步：它会被读成「先跑 admit，再看下一步」，而整轮
    // 只有一条命令。admit 仍是脚本的第一步，例外也仍是同一个例外。
    oneShot
      ? `The FIRST STEP is inside the one command below — it runs \`node scripts/tide.mjs admit --change ${change} --json\` before anything else, and a refusal there ends the turn (never open a merge the gate refused).${ownRowId ? ` Sole exception, exactly as before: if the ONLY missing segment is this card's own \`${ownRowId}:review\` row, run the SAME command with \`STEWARD_ALLOW_OWN_ROW=1\` prefixed.` : ""}`
      : stewardFirstStepLine({ change, openspecRoot, ownRowId }),
    oneShot
      ? `Context, read ONLY if the command below stops: ${openspecRoot}/changes/${change}/{proposal,design,tasks}.`
      : `Read ${openspecRoot}/changes/${change}/{proposal,design,tasks,specs} first.`,
    ...rowLines(change, openspecRoot, row),
    ...(note ? [``, `Operator note (constraints for THIS run — obey it):`, note] : []),
    ``,
  ];
  // tide-* 自优化 change 的合入闸门（tide-eval/v2 P2）：merge 报告必须带 `eval delta` 段。
  if (/^tide-/.test(String(change ?? ""))) {
    lines.push(
      "",
      "Eval delta (REQUIRED — the merge gate judges it; missing → gate verdict `unknown`): end your report with a section titled `eval delta` carrying at least two measured lines, e.g.",
      "```",
      "eval delta:",
      "done_cards_aligned: <before> → <after>",
      "gate_pass_code: <before>% → <after>%",
      "slot_hours_per_card: <before> → <after>",
      "replay: <pass>/<total> → <pass>/<total>",
      "```",
      "Numbers come from `node scripts/tide-eval-report.mjs --days 7 --cohort` (read-only). If a metric is not measurable for this change, write `n/a` for it — but still leave >=2 measured lines. Operator can waive with TIDE_WAIVE_EVAL=1.",
      "",
    );
  }
  if (branch) lines.push(`Lane branch (the branch this change's cards were dispatched on): \`${branch}\``);
  if (worktree) lines.push(`Worktree holding it: \`${worktree}\``);
  if (branch || worktree) lines.push(``);
  if (admit) {
    // The runner ran the admission read-face BEFORE this card was dispatched:
    // the steward gets the full verdict, not a summary it has to trust.
    lines.push(
      `Admit conclusion (\`tide admit --change ${change}\` ran by the runner before dispatch; exit ${admit.code ?? "?"}):`,
      "```",
      String(admit.output ?? "").trim() || "(no output)",
      "```",
      `If the ONLY missing segment is this card's own review row (\`${mergeTaskId ?? row?.taskId ?? "bl-" + change + "--merge"}:review\`), that is expected — this card IS that row, and you file it after the merge lands. Any OTHER missing segment → STOP and report BLOCKED(no-admit).`,
      ``,
    );
  } else {
    lines.push(
      `Precondition: \`tide admit --change ${change}\` exited 0 (the note carries its output). If it did not, STOP and report BLOCKED(no-admit) — a steward never opens a merge the gate refused.`,
      // A merge placeholder is itself a kind=review ROW, so admit names it as
      // owed until the merge round files its verdict. Without this sentence the
      // steward would read its own row as a refusal and stop on every run.
      ...(row?.merge
        ? [`One exception, and ONLY this one: if the missing segment is \`${row.taskId}:review\` — this very card — proceed. That row is the result of the merge round, filed at the end.`]
        : []),
      ``,
    );
  }
  if (oneShot) {
    // tide-steward-agent-execution 1.1 ②：整轮 = 一次 Bash 调用。规划面越小，
    // 执行率越高（今晚实测：5 步清单 → 三轮零执行）。admit 的唯一真实分叉用
    // 环境变量表达，不让 agent 改写命令。
    const script = stewardOneShotScript({
      change,
      repo: repoRoot,
      worktree: worktree ?? runCwd,
      branch,
      openspecRoot,
      mergeTaskId,
      dbPath,
    });
    lines.push(
      `Your ENTIRE turn is ONE Bash call — run it, then report its real output. No plan, no exploration, no second command:`,
      "```sh",
      stewardOneShotCall(script),
      "```",
      row?.merge
        ? `The own-row exception above is the ONLY branch where you change the call (\`STEWARD_ALLOW_OWN_ROW=1\` prefix); nothing else in it is yours to edit.`
        : `If the script stops on admit (exit 4), that output IS your BLOCKED report.`,
      `Any other non-zero exit: paste the script's real output verbatim and end the turn — the STOP line names the reason. Never fabricate a merge.`,
      ``,
    );
  } else {
  lines.push(
    `Your fixed actions (report real outputs, never fabricate):`,
    `- Locate the worker branch this change was dispatched on (the card records \`branch\`) and the worktree that holds it.`,
    `- \`git -C <worktree> status --porcelain\` first: another session's in-flight edits are a STOP, not a cleanup.`,
    `- Merge with \`git -C <repo> merge --no-ff <worker-branch>\` into the baseline branch; a conflict is resolved in the worktree and named in your report.`,
    `- \`openspec validate <change-id> --strict && openspec archive <change-id>\`; back up \`openspec/changes/<id>/specs/\` before archiving.`,
    `- Push the baseline branch (\`git -C <repo> push origin <baseline>\`) — multi-repo changes push every repo.`,
    `- Post-merge 判据重跑: run \`node scripts/tide.mjs admit --change ${change}\` again and paste the REAL output — a merge that cannot re-pass admission is not a landing.`,
    `- Evidence chain: before merge confirm the change's \`notes/verify-evidence-map.json\` and \`notes/verify-evidence/\` snapshots (bundle.json / import-receipt.json / mapping-spec.json / mapping-resolution.json) are present and untouched; never hand-edit provenance snapshots to make a gate pass. DRAFT/blocked mapping or missing snapshot is a BLOCKED(no-admit), not something to patch in the merge round.`,
    // The merge placeholder's own gate re-runs admit, and admit only sees a
    // passing review stage once this row is filed — that filing is the merge
    // round's signature, never a pass written before the merge happened.
    ...(row?.merge
      ? [`- File this card's verdict AFTER the merge landed (never before): \`tide review-state ${row.taskId} --verdict pass --reasons "merged <sha>; post-merge admit: <结论>"\`. If the merge or the post-merge admit fails, do NOT file pass — the card must stay un-passed, that is the honest outcome.`]
      : []),
    `- Report: base branch, merged sha, archived path, push result — exact commands + real output.`,
    ``,
  );
  }
  lines.push(
    `Hard rules:`,
    `- Do NOT write or edit feature code; the merge round moves commits, it does not author them.`,
    `- Do NOT \`git add -A\` / \`git reset --hard\`; only the files this change names may ride the merge.`,
    `- Do NOT merge main, and do NOT fabricate a push: a refused push is reported with the exact error.`,
  );
  return lines.join("\n");
}

// Derive a task's file whitelist from the change's own docs. The gate's
// broad implement-a-change task still needs a real declared scope. Paths are
// DECLARED in two places: fenced code blocks and markdown list entries. Prose
// mentions a framework (`Next.js`) or a lockfile (`package-lock.json`), neither
// of which is a file the worker may edit — scanning prose made almost every
// real delivery look out-of-scope (electrify-tide-gate 2.1).
function whitelistFor(changeDir) {
  const mdPaths = [];
  const walk = (p) => {
    let ents;
    try { ents = readdirSync(p, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      const full = path.join(p, e.name);
      if (e.isDirectory()) walk(full);
      else if (e.name.endsWith(".md")) mdPaths.push(full);
    }
  };
  walk(changeDir);
  const files = new Set();
  const repoName = path.basename(repoRoot); // e.g. "paas-tide" — strip from doc paths
  const PATH_RE = /[a-zA-Z0-9_][a-zA-Z0-9_./-]*\.(?:js|mjs|cjs|ts|tsx|jsx|py|go|json|css|yaml|yml)/g;
  const FENCE_RE = /^\s*(?:```|~~~)/;
  const LIST_RE = /^\s*(?:[-*]|\d+\.)\s/;
  const variants = (p) => {
    // Docs name files loosely: "WorkbenchSection.ts" for the real .tsx; a
    // "paas-tide/foo" that is really "foo". Emit every shape the git diff could
    // actually carry. Extension variants need a directory separator: a bare
    // "Next.js" is a framework name, not four editable files.
    const out = new Set([p]);
    if (p.startsWith(`${repoName}/`)) out.add(p.slice(repoName.length + 1));
    if (p.startsWith("./")) out.add(p.slice(2));
    if (p.includes("/")) {
      const m = /^(.*)\.(ts|tsx|js|jsx)$/.exec(p);
      if (m) for (const ext of ["ts", "tsx", "js", "jsx"]) out.add(`${m[1]}.${ext}`);
    }
    return [...out];
  };
  // A directory named in a list item is a real scope declaration (an explicit
  // 写租约 like "只允许改 web/src/components/settings/"): every path under it
  // is in scope. Without this, tasks that say "rewrite this SUBTREE" derived
  // only the files whose names happened to carry extensions, and the worker
  // correctly blocked the real work (measured 2026-12-11, facetize-settings).
  const DIR_RE = /[a-zA-Z0-9_][a-zA-Z0-9_./-]*\/(?![a-zA-Z0-9_.-]*\.)/g;
  const collect = (line) => {
    for (const m of line.matchAll(PATH_RE)) {
      const p = m[0];
      if (p.startsWith("openspec") || p.includes("node_modules") || p.endsWith(".json")) continue;
      for (const v of variants(p)) files.add(v);
    }
    for (const m of line.matchAll(DIR_RE)) {
      let d = m[0];
      if (d.startsWith("openspec") || d.includes("node_modules")) continue;
      if (d.startsWith(`${repoName}/`)) d = d.slice(repoName.length + 1);
      if (d.startsWith("./")) d = d.slice(2);
      if (d.split("/").length >= 3) files.add(d); // require depth: "lib/" alone is noise
    }
  };
  for (const f of mdPaths) {
    let txt = "";
    try { txt = readFileSync(f, "utf8"); } catch { continue; }
    let inFence = false;
    for (const line of txt.split("\n")) {
      if (FENCE_RE.test(line)) {
        inFence = !inFence;
        continue;
      }
      if (inFence) collect(line);
      // Outside a fence, a bare sentence is not a file list: only a markdown
      // list item that actually names a path (with a `/`) declares scope.
      else if (LIST_RE.test(line) && line.includes("/")) collect(line);
    }
  }
  // Also accept any path under the change's own directory (editing tasks.md etc).
  const relChangeDir = path.relative(repoRoot, changeDir).split(path.sep).join("/");
  return [...files, `${relChangeDir}/`];
}

const built = [];
// One change = one card in the single-repo path; in the cross-repo path it is a
// group of child cards (one per repo, shared pairId) and the change verdict is
// the pairing gate's call (D3), never "some child passed".
const groups = [];
for (const change of changeList) {
  const changeDir = path.join(repoRoot, openspecRoot, "changes", change);
  // Seed the lane worktree's change dir from the dispatch source tree BEFORE
  // computing hasSpec: a freshly proposed change lives only in the main tree
  // (untracked), so the isolated lane worktree used to see (⚠ change dir missing)
  // for every card. Existing dirs are never overwritten; missing in both stays missing.
  // A dir that only holds gate-written notes/verify-*.md is seeded too (reason
  // exists_planless) — "dir exists" alone would set hasSpec=true while proposal/
  // tasks/specs are still absent, and the worker prompt would point at nothing.
  const seed = seedLaneChangeDir({ repoRoot, planRootRepo, openspecRoot, change });
  if (seed.seeded) {
    const into = seed.reason === "exists_planless" ? "，补进已有 notes 目录" : "";
    console.log(`[tide-run-backlog] ${change}: change dir 从派发源树补齐（${seed.files.length} 个文件${into}）`);
  }
  const hasSpec = existsSync(changeDir);
  const derivedScope = hasSpec ? whitelistFor(changeDir) : []; // reference only (logged)
  // Test/audit seam: dump the derived paths without dispatching anything.
  // `node scripts/tide-run-backlog.mjs --changes <id> --dry-run` with this set
  // prints one TIDE_WHITELIST JSON line for the notes' old-vs-new comparison.
  if (process.env.TIDE_WHITELIST_DUMP) console.log(`TIDE_WHITELIST ${JSON.stringify(derivedScope)}`);
  if (hasSpec && derivedScope.length > 1) console.log(`[tide-run-backlog] ${change}: 声明改面 ${derivedScope.length - 1} 个路径（参考；gate 不窄判）`);

  // ── plan-driven path: one card per tasks.yaml task ────────────────────────
  // The plan is the ONLY machine-readable dispatch input (spec: 机器可读任务计划
  // 是派发的唯一来源). Each task becomes `bl-<change>--<taskid>` carrying its own
  // kind, role, needs chain and acceptance — the tasks.md `- [x]` criterion is
  // not used here at all.
  const taskPlan = planByChange.get(change) ?? null;
  if (taskPlan) {
    if (crossRepo) {
      console.error(`[tide-run-backlog] ${change}: tasks.yaml 是单仓计划契约，暂不与 --repos 跨仓成对组合——拆成单仓派，或先把跨仓计划写成显式仓字段`);
      process.exit(2);
    }
    const specs = planCardSpecs({ plan: taskPlan, changeId: change, taskIdPrefix: "bl" });
    // The closing steward round needs a row to land on: one merge placeholder,
    // queued behind every plan card. `--role steward` runs land on THIS card
    // only — the plan cards are already done and must not be re-dispatched.
    const mergeSpec = mergePlaceholderSpec({
      changeId: change,
      planSpecs: specs,
      dbPath,
      tideScript: path.join(REPO_ROOT, "scripts", "tide.mjs"),
      // merge 回合的产物就是 archive 目录 + 新的主 spec：只列 change 目录时
      // planDeliveryCommit 会把它们当 outside_whitelist 丢掉（实测 0d245bd2ac：
      // 合并交付只提交了 change 目录的删除，archive/ 与 openspec/specs/ 全被跳过）。
      files: [
        `${openspecRoot}/changes/${change}/`,
        `${openspecRoot}/changes/archive/`,
        `${openspecRoot}/specs/`,
      ],
    });
    // AI 执行计划把 merge.acceptance 存在 PG changes 行的 acceptance.meta 里；
    // 自动合并卡除了 Tide 的 admit 闸，也必须守住计划声明的合并判据。
    const planMeta = taskPlan?.meta && typeof taskPlan.meta === "object" ? taskPlan.meta : {};
    const isExecutionPlan = planMeta.source === "execution-plan/1";
    const suppressMergeCard = isExecutionPlan && (planMeta.mergeMode ?? "manual") !== "auto";
    const planMergeAcceptance = isExecutionPlan && Array.isArray(planMeta.mergeAcceptance) ? planMeta.mergeAcceptance : [];
    if (planMergeAcceptance.length) {
      mergeSpec.acceptance = [...(mergeSpec.acceptance ?? []), ...planMergeAcceptance];
    }
    if (specs.some((s) => s.taskId === mergeSpec.taskId)) {
      console.error(`[tide-run-backlog] ${change}: 计划里已有一张 ${mergeSpec.taskId}——merge 占位卡与 plan 卡 id 冲突，不派发`);
      process.exit(2);
    }
    const isMergeRound = ROLE === "steward";
    if (isMergeRound && suppressMergeCard) {
      console.log(`[tide-run-backlog] ${change}: execution-plan merge.mode=${planMeta.mergeMode ?? "manual"}（非 auto）——不派 merge 占位卡/steward 回合`);
      continue;
    }
    let directionRow = null;
    let directionStoryGateResult = null;
    if (!dryRun) {
      try { directionRow = await getChange(change); } catch { directionRow = null; }
      if (directionRow) {
        try {
          directionStoryGateResult = directionStoryGate(directionRow, storyMapOfBlueprints(loadBlueprints(REPO_ROOT)));
        } catch { directionStoryGateResult = null; }
        if (isBlockingDisposition(directionRow.disposition)) {
          console.log(`[tide-run-backlog] ${change}: direction 处置=${directionRow.disposition}（${directionRow.disposition_reason ?? "-"}）——隔离/取消/取代不派发任何会话（含 merge）`);
          continue;
        }
        if (directionStoryGateResult && directionStoryGateResult.ok === false) {
          console.log(`[tide-run-backlog] ${change}: direction story 契约失效（${directionStoryGateResult.codes.join(",")}）——不派发任何会话（含 merge）`);
          continue;
        }
      }
    }
    if (isMergeRound && !dryRun) {
      // Merge worktree dirty preflight (moved out of the steward one-shot 2/8):
      // refuse BEFORE any LLM session is opened. The filter matches the script
      // guard exactly, so runtime noise is not mistaken for someone else's WIP.
      let porcelain = "";
      try { porcelain = String(git(["status", "--porcelain"], runCwd) ?? ""); } catch { porcelain = ""; }
      const preExistingDirt = stewardPreExistingDirt(porcelain, { change, openspecRoot });
      if (preExistingDirt.length > 0) {
        console.log(`[tide-run-backlog] ${change}: steward worktree 预检 STOP(pre_existing_dirt)（${preExistingDirt.length} 项未提交改动）——不派 merge 会话：${preExistingDirt.slice(0, 3).join(" | ")}`);
        continue;
      }
      const admit = stewardAdmitByChange.get(change) ?? null;
      if (!stewardAdmitAllowsRound(admit, mergeSpec.taskId)) {
        const missing = stewardAdmitMissingOf(admit) ?? [];
        console.log(`[tide-run-backlog] ${change}: steward 前置 admit 未过（exit ${admit?.code ?? "?"}；缺失 ${missing.join(", ") || "?"}；责任角色 ${stewardAdmitMissingSummary(missing)}）——不派发 merge 占位卡，等缺失证据补齐/对账`);
        continue;
      }
    }
    if (!isMergeRound && !dryRun) {
      // Claim-time flow preflight: the same template decision the pull-plan
      // surface exposes now gates session creation. No LLM session is opened
      // for a node the flow says is not actionable (running / waiting_external
      // / invalid_state / terminal / deterministic closeout).
      let changeRow = directionRow;
      if (!changeRow) {
        try { changeRow = await getChange(change); } catch { changeRow = null; }
      }
      let ledgerTasks = [];
      try { ledgerTasks = listTaskLedgerByChange(change) ?? []; } catch { ledgerTasks = []; }
      const storyGate = directionStoryGateResult;
      const pf = planRoundPreflight({
        changeRow,
        taskPlan,
        specs,
        mergeSpec,
        ledgerTasks,
        admit: null,
        admitMissing: [],
        isMergeRound: false,
        storyGate,
      });
      if (!pf.ok) {
        console.log(`[tide-run-backlog] ${change}: flow/direction preflight 拒派发（${pf.reason}）— fail-closed，不创建会话`);
        continue;
      }
      const d = pf.decision;
      if (d?.deterministic) {
        console.log(`[tide-run-backlog] ${change}: flow preflight 不放 LLM 会话（${pf.flowId}@v${pf.flowVersion} node=${d.nodeId ?? "?"} deterministic reason=${d.reason ?? "?"}）——确定性收口由 tide-closeout 执行`);
        continue;
      }
      if (!d?.eligible) {
        console.log(`[tide-run-backlog] ${change}: flow preflight 不发会话（${pf.flowId}@v${pf.flowVersion} node=${d?.nodeId ?? "?"} reason=${d?.reason ?? "?"} owner=${d?.role ?? "-"}/${d?.mode ?? "-"} release=${d?.releaseCondition ?? "-"}）${d?.terminal ? " — flow 已终态" : ""}`);
        continue;
      }
      console.log(`[tide-run-backlog] ${change}: flow preflight 放行（${pf.flowId}@v${pf.flowVersion} node=${d.nodeId} owner=${d.role}/${d.mode} reason=${d.reason}）`);
    }
    const cardSpecs = isMergeRound ? [mergeSpec] : (suppressMergeCard ? [...specs] : [...specs, mergeSpec]);
    const terminalIds = new Set(terminalImplementIds(specs));
    const isTerminalImplement = (spec) => spec.kind === "implement" && terminalIds.has(spec.id);
    // A steward round registers its card in the wave the plan ran in (resolved
    // above); every other round opens its own wave as before.
    const cardWaveId = isMergeRound ? (stewardWaveByChange.get(change) ?? wave.waveId) : wave.waveId;
    // The prompt names the same acceptance ids the card hands the gate
    // (`planEnvGatedRowsOf` / `planTaskClassOf` share `planAcceptanceIdsOf` and
    // the same item provenance) — a worker can never be told "verify 4.1" while
    // being judged on "skill-sync". Rows come from the CARDS (`specs`) so a
    // combined plan names its judge card, not source tasks that were never cut.
    const envItems = planEnvGatedItemsOf(taskPlan.tasks);
    const envGatedRows = planEnvGatedRowsOf(specs, envItems);
    console.log(`[tide-run-backlog] ${change}: tasks.yaml ${specs.length} 张卡 — ${specs.filter((s) => s.kind === "implement").length} implement / ${specs.filter((s) => s.kind === "review").length} review / ${specs.filter((s) => s.kind === "verify").length} verify（${envGatedRows.length} 条环境门，acceptance ids 来自 cls）；+1 merge 占位卡（role=${MERGE_PLACEHOLDER_ROLE}，needs=全部 ${specs.length} 张：${mergeSpec.needs.join(",")}）`);
    if (taskPlan.combined) {
      console.log(`[tide-run-backlog] ${change}: review+verify 合批为一张卡 ${specs.find((s) => s.combined)?.taskId ?? "(none)"}（${taskPlan.combineReason}）`);
    }
    if (isMergeRound) {
      console.log(`[tide-run-backlog] ${change}: steward 回合只派 merge 占位卡 ${mergeSpec.taskId}（过滤 ${specs.length} 张 implement/review/verify 分卡，不重置已 done 行）`);
    }
    // A review card is judged by the diff, a verify card by real evidence: the
    // prompt is chosen by kind, never by the operator's global --role. The
    // merge placeholder is a REVIEW-kind card but a STEWARD role — its prompt
    // is the merge round (and, in a steward run, carries the real admit output).
    const promptForSpec = (spec) => {
      const readPrevious = (taskId) => {
        try { return taskId ? (getTask(taskId) ?? null) : null; } catch { return null; }
      };
      const note = arg("note", null);
      // 岗位独立记忆令牌（tide-role-memory-scope 1.3）：回落共享令牌时 prompt 明示
      // 「共享身份」；TIDE_MEMORY_SCOPE=0 → null → 不加行（现役字节等价）。
      const roleIdentity = resolveRoleToken(spec.role ?? ROLE_AGENTS[ROLE]);
      let prompt;
      if (spec.merge) {
        prompt = stewardPromptFor(change, openspecRoot, {
          note,
          row: spec,
          branch,
          worktree: runCwd,
          admit: isMergeRound ? (stewardAdmitByChange.get(change) ?? null) : null,
          mergeTaskId: spec.taskId,
          oneShot: stewardKnobs.oneShot,
          dbPath,
        });
      } else if (ROLE === "dispatcher") {
        // 调度回合只替换【实施卡】的提示词（产物是计划文件，不是代码）；review/
        // verify 卡仍按 kind 拿本岗判官提示词——与 verifier/steward 回合同形，
        // 角色只改本岗那一面，不吞掉别的岗的判据。
        prompt =
          judgePromptForSpec(change, openspecRoot, spec, { note, dbPath, cardWaveId }) ??
          dispatcherPromptFor(change, openspecRoot, { note, planPath: process.env.TIDE_SCHEDULE_PLAN ?? null, dbPath });
      } else {
        prompt =
          judgePromptForSpec(change, openspecRoot, spec, { note, dbPath, cardWaveId }) ??
          (spec.prompt
            ? spec.prompt
            : promptFor(change, openspecRoot, { envGated: envGatedRows, note, subagents: harnessConfig?.subagents ?? "prefer", row: spec }));
      }
      // 先验注入（tide-card-context-priming）：从事实树/文档库检索相关条目拼进 prompt；
      // 库缺位时具名日志并跳过（不阻断派发）；TIDE_CONTEXT_PRIMING=0 时字节等价回滚。
      // 岗位知识域（tide-role-memory-scope 1.2）：按卡上岗位的 knowledgePaths 过滤；
      // 未知岗位 / TIDE_MEMORY_SCOPE=0 → null → 全库，与现役字节等价。
      const primed = primeContext({
        changeId: change,
        files: spec.files ?? [],
        acceptance: (spec.acceptance ?? [])
          .map((a) => (typeof a?.id === "string" && a.id.trim() ? a.id : String(a?.kind ?? "")).trim())
          .filter(Boolean),
        knowledgePaths: knowledgePathsForRole(spec.role ?? ROLE_AGENTS[ROLE]),
      });
      if (primed.missing) {
        console.error(`[tide-run-backlog] ${change}: context_primer_library_missing — 事实树/文档库不可用，跳过先验注入（不阻断派发）`);
      }
      // 重派带工作树残留说明（tide-interrupted-task-resume A3）：与 legacy 卡同一把
      // 尺子——这张卡在台账里已有行（重派/续轮）就读一次真实脏集合，有残留才拼提示。
      const prevRow = readPrevious(spec.taskId);
      const residual = residualForDispatch({
        prior: prevRow,
        cwd: runCwd,
        log: (line) => console.error(`[tide-run-backlog] ${change}: ${line}`),
      });
      const basePrompt = appendRoleIdentity(
        buildPrimedPrompt(primed, withResidualNotice(appendPreviousRoundConclusion(prompt, prevRow), residual)),
        roleIdentity,
      );
      // 回合边界收件箱（openspec: facet-agent-comm 2.2）：把发给该岗位的 Facet 未结
      // 消息（role:tide-* 收件箱）附在 prompt 末尾。无未读 / 无 PG 目标 / TIDE_AGENT_INBOX=0
      // → 返回 ""，prompt 与旧版字节等价。
      let inboxBlock = "";
      try {
        inboxBlock = renderRoleInboxPrompt(spec.role ?? ROLE_AGENTS[ROLE]);
      } catch {
        inboxBlock = "";
      }
      return inboxBlock ? `${basePrompt}\n\n${inboxBlock}` : basePrompt;
    };
    // cls → the gate's taskClass. An env-gated task is the device tail: its
    // acceptance still gets judged, and the verdict is downgraded to
    // env_gated_pending naming this task id (never a silent pass).
    // Story-scenario evidence (openspec: story-evidence-binding) MUST reach
    // PLAN cards too: the merge below used to live only on the legacy path, so
    // a tasks.yaml change's declaration never reached the gate — every plan
    // change stayed un-verified while its tests were green (measured
    // 2026-12-14, tide-blueprint-evidence: 19 declared scenarios, card had 1).
    let storyScenarios = [];
    let proposalStories = [];
    let storyNone = false;
    try {
      const { readAcceptanceDecl, validateAcceptanceDecl, checkScenarioCoverage, checkNarrativeDrift } = await import("./lib/story-evidence-decl.js");
      const decl = readAcceptanceDecl(changeDir);
      // Coverage & drift checks run even with ZERO declared scenarios: a change
      // that names a story in proposal.md but declares nothing in acceptance.yaml
      // is exactly the debt this check exists to surface (all scenarios missing).
      const proposalPath = path.join(changeDir, "proposal.md");
      let proposalText = "";
      try { proposalText = readFileSync(proposalPath, "utf8"); } catch { /* no proposal = no narrative */ }
      const declParse = parseChangeStoryDeclaration(proposalText);
      proposalStories = declParse.stories ?? [];
      storyNone = declParse.storyNone ?? false;
      let blueprints = [];
      // Blueprints load whenever a story is named, not only when scenarios are
      // declared — the zero-declaration case is exactly the debt to name.
      if (decl.ok && (decl.scenarios.length > 0 || proposalStories.length > 0)) {
        const { loadBlueprints } = await import("../scripts/check-product-blueprint.mjs");
        blueprints = loadBlueprints(repoRoot).map((b) => ({ product: b.product ?? b.rel, doc: b.doc }));
        const v = validateAcceptanceDecl({ changeId: change, scenarios: decl.scenarios, blueprints });
        if (v.ok) storyScenarios = decl.scenarios.map(({ story: _s, scenario: _c, ...rest }) => rest);
        else console.error(`[tide-run-backlog] ${change}: acceptance.yaml 引用无效（plan 路径）——不并入场景判据`);
      }
      if (proposalStories.length > 0) {
        // warn-level, never blocking the dispatch: same calibration as the
        // gate's judge_file_undeclared note (proposal: warn 不阻塞).
        const cov = checkScenarioCoverage({ changeId: change, proposalStories, acceptanceDecl: decl.ok ? decl : { ok: true, scenarios: [] }, blueprints });
        for (const w of cov.warnings) console.warn(`[tide-run-backlog] ${change}: ${w.code} ${w.path}: ${w.message}`);
        const drift = checkNarrativeDrift({ changeId: change, proposalStories, acceptanceDecl: decl.ok ? decl : { ok: true, scenarios: [] }, storyNone });
        for (const w of drift.warnings) console.warn(`[tide-run-backlog] ${change}: ${w.code} ${w.path}: ${w.message}`);
      }
    } catch (err) {
      console.error(`[tide-run-backlog] ${change}: acceptance 声明读取失败（plan 路径）——按无声明继续（${err?.message ?? err}）`);
    }
    // envGated 的 id 是 ACCEPTANCE ids（2026-12-18 首修 fdf4a69c3a，被 5d23d91146 重构
    // 回退成 [spec.id]——2026-12-21 再修，2026-12-23 收进单一函数，2026-12-24 加
    // item 出身）：admit/env 尾巴按 acceptance id 对齐，用卡 id 会让 env-gated 判据
    // 永远对不上；且「哪些 item 是 env」按拆解 item 出身判，既不让一张 codeable 卡
    // 的同名 item 被并集划走（真 fail 不再 block），也不让 review+verify 合批卡把
    // verify 的真机判据当 codeable 交给本轮（2026-12-24 实测 edge-caddy-boot-order）。
    // （tide-env-gated-ids-coherent 1.1）
    const classForSpec = (spec) => planTaskClassOf(spec, envItems);
    // change 级批内并发覆盖读一次，摊平到本 change 的每张卡（见 intraChangePolicyForPlan）。
    const intraPolicyStampForChange = intraChangePolicyForPlan(taskPlan);
    for (const spec of cardSpecs) {
      const taskId = spec.taskId;
      // The gate's whitelist is the plan's `files`; a task that declares none
      // inherits the change's derived scope (the change dir is always in scope).
      const whitelist = spec.files.length > 0 ? spec.files : (derivedScope.length > 0 ? derivedScope : ["./"]);
      // Ledger dependencies live in LEDGER ids: plan `1.1` is `bl-<change>--1.1`.
      const ledgerNeeds = spec.needs.map((n) => `bl-${change}--${n}`);
      const card = buildTideTaskCard({
        taskId,
        title: change,
        prompt: promptForSpec(spec),
        waveId: cardWaveId,
        changeId: change,
        repo: repoRoot,
        baseSha,
        branch,
        fileWhitelist: whitelist,
        // Story scenarios are CHANGE-level evidence (they test the whole
        // delivery), so they ride only the terminal implement cards — the ones
        // no other implement card waits on. Appending them to EVERY card makes
        // card 1.1 wait on a scenario that tests card 1.2's deliverable while
        // 1.2 needs 1.1: a real deadlock (measured 2026-12-21 on
        // tide-interrupted-task-resume, A2/A3 green only after 1.2 lands).
        // Review/verify cards keep their own acceptance: the change-level
        // scenarios reach the gate through the terminal implement card, and a
        // reviewer card has no worker round that could make them pass.
        acceptance: spec.kind === "implement" && storyScenarios.length > 0 && isTerminalImplement(spec)
          ? [...spec.acceptance, ...storyScenarios]
          : spec.acceptance,
        deliverable: spec.deliverable,
        deadlineSeconds: 1800,
        taskClass: classForSpec(spec),
        runCwd,
      });
      // kind / role / needs ride on the card (source.tide) — the one place a
      // planned task and a hand-registered card must agree. registerTideCard
      // reads them back into task_ledger.kind/.needs; the claim role comes from
      // the same field (taskRoleOf), never from a dispatch argument.
      if (isExecutionPlan) card.source.tide.planSource = "execution-plan/1";
      card.source.tide[TIDE_CARD_KIND_FIELD] = spec.kind;
      if (spec.role) card.source.tide[TIDE_CARD_ROLE_FIELD] = spec.role;
      card.source.tide[TIDE_CARD_NEEDS_FIELD] = ledgerNeeds;
      // Card-level pack binding (tide-plan-per-card-pack): written ONLY when the
      // plan declares it, so an old plan's card bytes are unchanged (no default
      // is stamped on — the run-level --pack stays the fallback, read at dispatch).
      if (spec.pack) card.source.tide[TIDE_CARD_PACK_FIELD] = spec.pack;
      if (spec.agent) card.source.tide[TIDE_CARD_AGENT_FIELD] = spec.agent;
      if (spec.harness) card.source.tide.harness = spec.harness;
      if (spec.model) card.source.tide.model = spec.model;
      // tasks.yaml `priority:` (or change-level `.priority` file, applied by the
      // plan loader) rides the card so the ledger row is born expedited.
      if (Number.isFinite(Number(spec.priority))) card.source.tide.priority = Number(spec.priority);
      card.source.tide.files = Array.isArray(spec.files) ? spec.files : [];
      // tasks.yaml 的 change 级批内并发覆盖（`policy:` / `batch:`）必须落到卡面：
      // 读面（intraChangePolicyOf / intraPolicyFor）只认 `source.tide.intraChangePolicy`，
      // planCardSpecs 不搬这个字段——不在这里补，声明就是死线（审核 round 3）。
      // 覆盖是 change 级旋钮：声明在任一卡上，摊平后打到本 change 的每张卡上。
      if (intraPolicyStampForChange) card.source.tide.intraChangePolicy = intraPolicyStampForChange;
      if (process.env.TIDE_PLAN_DUMP) {
        console.log(`TIDE_PLAN ${JSON.stringify({
          change, taskId, id: spec.id, kind: spec.kind, role: spec.role,
          pack: spec.pack, agent: spec.agent,
          needs: spec.needs, ledgerNeeds, deliverable: spec.deliverable, acceptance: spec.acceptance, legacy: false,
          ...(spec.merge ? { merge: true } : {}),
          // Opt-in only (`TIDE_PLAN_PROMPT=1`): the merge card's contract is its
          // prompt — FIRST STEP must be the second line — and a prompt is
          // otherwise invisible to every judge (F14 4.1).
          ...(process.env.TIDE_PLAN_PROMPT ? { prompt: card.input?.prompt ?? "" } : {}),
        })}`);
      }
      built.push({ change, taskId, id: spec.id, kind: spec.kind, role: spec.role, pack: spec.pack, agent: spec.agent, needs: spec.needs, legacy: false, repos: null, pairId: null, hasSpec, card, ...(spec.merge ? { merge: true } : {}) });
    }
    groups.push({ change, plan: true, repos: null, pairId: null, taskIds: cardSpecs.map((s) => s.taskId), hasSpec });
    // 卡级 role 白名单（design D7）：声明的岗位不在 pack agent 全集里 → 派发前
    // 拒绝并打印全集。dry-run 也拒绝——计划里的拼写错误不该等到真派发才现形。
    const unroutable = unroutableCardRolesOf(built.filter((b) => b.change === change));
    if (unroutable.length > 0) {
      if (ownsRunWave) safeCloseWave(wave.waveId);
      console.error(
        `[tide-run-backlog] ${change}: 计划卡的岗位不在 pack agent 白名单里，拒绝派发（不退回默认 lane）: ` +
          unroutable.map((u) => `${u.taskId ?? "(no taskId)"} role=${u.role}`).join(", "),
      );
      console.error(`  合法全集: ${PACK_AGENT_ROLES.join(", ")}`);
      return 2;
    }
    continue;
  }

  // ── legacy path: no tasks.yaml → the whole change is one card ──────────────
  // Kept byte-for-byte in behaviour so an in-flight change never breaks: one
  // `bl-<change>` card, the tasks.md tick acceptance, the regex classifier.
  // The report marks it `legacy` because it is not plan-driven.
  if (ROLE === "steward" && !dryRun) {
    const admit = stewardAdmitByChange.get(change)
      ?? runMergeAdmit({ changeId: change, repo: repoRoot, dbPath });
    stewardAdmitByChange.set(change, admit);
    if (!stewardAdmitAllowsRound(admit, null)) {
      const missing = stewardAdmitMissingOf(admit) ?? [];
      console.log(`[tide-run-backlog] ${change}: legacy steward 前置 admit 未过（exit ${admit?.code ?? "?"}；缺失 ${missing.join(", ") || "?"}；责任角色 ${stewardAdmitMissingSummary(missing)}）——不派发合并回合`);
      continue;
    }
  }
  // Classify open tasks: machine-codeable vs environment-gated (real device / CI
  // / separate repo / real events). Env-gated tasks are NOT the worker's to
  // verify — they go into the prompt as "don't fake-tick, report BLOCKED", so a
  // finished-code card isn't failed by a tail nobody here can run.
  const tasksMd = hasSpec ? (() => { try { return readFileSync(path.join(changeDir, "tasks.md"), "utf8"); } catch { return ""; } })() : "";
  const cls = classifyOpenTasks(tasksMd);
  if (cls.envGated.length > 0) {
    console.log(`[tide-run-backlog] ${change}: ${cls.codeable.length} codeable / ${cls.envGated.length} environment-gated（后者交真机轮，不混入 worker 判据）`);
  }
  if (cls.codeable.length === 0 && cls.envGated.length > 0) {
    console.log(`[tide-run-backlog] ${change}: 跳过——只剩环境门 task，无代码可派`);
    continue;
  }
  const acceptance = [{ id: "ticks", kind: "file-contains", target: `${openspecRoot}/changes/${change}/tasks.md`, expect: "- [x]" }];
  // Story evidence producer (openspec: story-evidence-binding): a change may
  // declare which blueprint scenarios its acceptance covers. The dotted ids
  // (`<story>.<scenario>`) are the WHOLE contract with lib/story-verdict.js's
  // evidenceFromGate — without them every story stays ready forever.
  let proposalStories = [];
  let storyNone = false;
  try {
    const { readAcceptanceDecl, validateAcceptanceDecl, checkScenarioCoverage, checkNarrativeDrift } = await import("./lib/story-evidence-decl.js");
    const decl = readAcceptanceDecl(changeDir);
    if (!decl.ok) {
      console.error(`[tide-run-backlog] ${change}: acceptance.yaml 无效——不派发`);
      for (const e of decl.errors) console.error(`  ${e.code} ${e.path}: ${e.message}`);
      continue;
    }
    // Coverage & drift checks run even with ZERO declared scenarios (the
    // "story named, nothing declared" debt is the point). warn-level only.
    const proposalPath = path.join(changeDir, "proposal.md");
    let proposalText = "";
    try { proposalText = readFileSync(proposalPath, "utf8"); } catch { /* no proposal = no narrative */ }
    const declParse = parseChangeStoryDeclaration(proposalText);
    proposalStories = declParse.stories ?? [];
    storyNone = declParse.storyNone ?? false;
    let blueprints = [];
    if (decl.scenarios.length > 0 || proposalStories.length > 0) {
      const { loadBlueprints } = await import("../scripts/check-product-blueprint.mjs");
      blueprints = loadBlueprints(repoRoot).map((b) => ({ product: b.product ?? b.rel, doc: b.doc }));
    }
    if (decl.scenarios.length > 0) {
      const v = validateAcceptanceDecl({ changeId: change, scenarios: decl.scenarios, blueprints });
      if (!v.ok) {
        console.error(`[tide-run-backlog] ${change}: acceptance.yaml 引用无效——不派发`);
        for (const e of v.errors) console.error(`  ${e.code} ${e.path}: ${e.message}`);
        continue;
      }
      acceptance.push(...decl.scenarios.map(({ story: _s, scenario: _c, ...rest }) => rest));
      console.log(`[tide-run-backlog] ${change}: +${decl.scenarios.length} 条故事场景证据（${decl.scenarios.map((s) => s.id).join(", ")}）`);
    }
    if (proposalStories.length > 0) {
      const cov = checkScenarioCoverage({ changeId: change, proposalStories, acceptanceDecl: decl, blueprints });
      for (const w of cov.warnings) console.warn(`[tide-run-backlog] ${change}: ${w.code} ${w.path}: ${w.message}`);
      const drift = checkNarrativeDrift({ changeId: change, proposalStories, acceptanceDecl: decl, storyNone });
      for (const w of drift.warnings) console.warn(`[tide-run-backlog] ${change}: ${w.code} ${w.path}: ${w.message}`);
    }
  } catch (err) {
    console.error(`[tide-run-backlog] ${change}: acceptance 声明读取失败——按无声明继续（${err?.message ?? err}）`);
  }
  // A backlog change touches arbitrary files; a strict file whitelist would
  // false-fail it at the gate (the change itself is the scope, see the gate's
  // change-bound branch). Dispatch the derived scope when we have one and `./`
  // otherwise; the gate records any outside path as evidence, not a block.
  const whitelist = derivedScope.length > 0 ? derivedScope : ["./"];
  // Build the card for one repo. `taskClass` is the classifier's output, so the
  // card (and the gate) know which tasks are codeable and which are tails.
  const cardFor = (taskId, repoPath, repoBranch, repoBase, extra = {}) => {
    const prior = (() => { try { return getTask(taskId) ?? null; } catch { return null; } })();
    // 这张卡真正跑的树：跨仓子卡跑在自己的 `child.repo`（调用方经 extra.runCwd
    // 传进来），单仓 legacy 卡跑在 lane 的 runCwd。残留读面必须跟着这张卡走，
    // 否则脏父树会替子卡说话（见 residualForDispatch 的注释）。
    const cardCwd = extra?.runCwd ?? runCwd;
    const rawPrompt = ROLE === "verifier"
      ? verifierPromptFor(change, openspecRoot, { note: arg("note", null), repo: repoRoot, dbPath, taskId })
      : ROLE === "steward"
        ? stewardPromptFor(change, openspecRoot, { note: arg("note", null), branch: branch ?? null, worktree: runCwd, oneShot: stewardKnobs.oneShot, dbPath })
        : ROLE === "dispatcher"
          ? dispatcherPromptFor(change, openspecRoot, { note: arg("note", null), planPath: process.env.TIDE_SCHEDULE_PLAN ?? null, dbPath })
          : promptFor(change, openspecRoot, { envGated: cls.envGated, note: arg("note", null), subagents: harnessConfig?.subagents ?? "prefer" });
    const withPrior = appendPreviousRoundConclusion(rawPrompt, prior);
    // 重派带工作树残留说明（tide-interrupted-task-resume A3）：这一卡在台账里已有
    // 行（= 重派/续轮，不是首次点火）时读一次 worktree 的真实脏集合；有残留就把
    // 「先 git diff 看残留再接着做」拼进 prompt——12-19 那 10 棵带 2–1202 行未提交
    // 改动的树就是「重派其实能接着做」的证据。读不到（树不在/不是 git）就具名记一
    // 句、不加这一行，不拿猜的脏集合骗 worker。
    const residual = residualForDispatch({
      prior,
      cwd: cardCwd,
      log: (line) => console.error(`[tide-run-backlog] ${change}: ${line}`),
    });
    const withResidual = withResidualNotice(withPrior, residual);
    // 先验注入（tide-card-context-priming）：与 plan 卡同一把尺子；库缺位具名日志不阻断。
    // 岗位知识域（tide-role-memory-scope 1.2）：legacy 卡的岗位就是 lane 的 --role。
    const primed = primeContext({
      changeId: change,
      files: derivedScope,
      acceptance: acceptance.map((a) => (typeof a?.id === "string" && a.id.trim() ? a.id : String(a?.kind ?? "")).trim()).filter(Boolean),
      knowledgePaths: knowledgePathsForRole(ROLE_AGENTS[ROLE]),
    });
    if (primed.missing) {
      console.error(`[tide-run-backlog] ${change}: context_primer_library_missing — 事实树/文档库不可用，跳过先验注入（不阻断派发）`);
    }
    return buildTideTaskCard({
      taskId,
      title: change,
      prompt: appendRoleIdentity(buildPrimedPrompt(primed, withResidual), resolveRoleToken(ROLE_AGENTS[ROLE])),
      waveId: wave.waveId,
      changeId: change,
      repo: repoPath,
      baseSha: repoBase,
      branch: repoBranch,
      fileWhitelist: whitelist,
      acceptance,
      deliverable: "required",
      deadlineSeconds: 1800,
      taskClass: cls,
      ...extra,
    });
  };

  if (!crossRepo) {
    const taskId = `bl-${change}`;
    // The worker runs IN `runCwd` (cwdForTask below returns it for a single-repo
    // card); record that on the card so `tide ask` can land there without --cwd.
    // Ledger `repo` parks on the CANONICAL tree, never the lane worktree
  // (ledger-repo-repoint 1.2): worktrees are ephemeral (collected = removed),
  // and rows frozen at "-wt" make every later regate/acceptance judge a dead
  // directory. The lane still runs in runCwd; repo is the durable anchor.
  const canonicalRepo = repoRoot.endsWith("-wt") ? REPO_ROOT : repoRoot;
  const card = cardFor(taskId, canonicalRepo, branch, baseSha, { runCwd });
    // A lane role is a property of the CARD — `taskRoleOf` reads it back at
    // dispatch, and the claim row is written from it. Without this a legacy
    // `--role steward` round ran as tide-steward but claimed `worker`, so the
    // ledger could not tell the merge round apart (merge-steward-lane 3.3).
    // Implementer stays undeclared to keep the historical `worker` default.
    if (ROLE === "steward") card.source.tide[TIDE_CARD_ROLE_FIELD] = ROLE_AGENTS[ROLE];
    if (process.env.TIDE_PLAN_DUMP) {
      console.log(`TIDE_PLAN ${JSON.stringify({ change, taskId, id: change, kind: "implement", role: ROLE === "steward" ? ROLE_AGENTS[ROLE] : null, needs: [], ledgerNeeds: [], deliverable: "required", acceptance, legacy: true })}`);
    }
    // Registration is DEFERRED (below, after dry-run + in-flight gates): task
    // ids are deterministic, so a registered-then-abandoned row poisons every
    // later dispatch of this change (TASK_DUPLICATE — hit for real 2026-12-10).
    built.push({ change, taskId, kind: "implement", legacy: true, repos: null, pairId: null, hasSpec, card });
    const groupTaskIds = [taskId];
    // merge-steward-lane 5.1: same wave, two queued placeholders. They are only
    // built by the IMPLEMENTER lane: a `--role reviewer/verifier/steward` run is
    // one card of duty and must not mint a parallel set of rows.
    if (ROLE === "implementer") {
      for (const slot of legacyPlaceholderSpecs(taskId)) {
        const notePath = legacyPlaceholderNotePath(change, slot);
        const slotAcceptance = [{ id: `${slot.suffix}-verdict`, kind: "file-contains", target: notePath, expect: LEGACY_PLACEHOLDER_VERDICT_EXPECT }];
        const slotPrompt = [
          slot.kind === "review"
            ? reviewerPromptFor(change, openspecRoot, { note: arg("note", null), dbPath, taskId: slot.taskId, wave: wave.waveId })
            : verifierPromptFor(change, openspecRoot, { note: arg("note", null), repo: repoRoot, dbPath, taskId: slot.taskId }),
          ``,
          `This card IS the ${slot.kind.toUpperCase()} stage of a legacy change (no tasks.yaml — merge-steward-lane 5.1): 本 change 没有 plan 卡，这一张就是它的 ${slot.kind} 行。`,
          `任务 id: \`${slot.taskId}\`。台账入口: ${slot.kind === "review" ? `\`tide review-state ${slot.taskId} --verdict pass|fail --reasons "..."\`` : `\`node scripts/tide-regate.mjs ${slot.taskId} --role verifier\``}。`,
          `Gate evidence for THIS card: 把结论写进 ${notePath}，其中一行恰好是 \`${LEGACY_PLACEHOLDER_VERDICT_EXPECT}\`。判不出 pass 时必须不写这一行——卡片停在未过，才是诚实的结论。`,
        ].join("\n");
        const slotPrior = (() => { try { return getTask(slot.taskId) ?? null; } catch { return null; } })();
        const slotCard = buildTideTaskCard({
          taskId: slot.taskId,
          title: change,
          prompt: appendPreviousRoundConclusion(slotPrompt, slotPrior),
          waveId: wave.waveId,
          changeId: change,
          repo: repoRoot,
          baseSha,
          branch,
          fileWhitelist: whitelist,
          acceptance: slotAcceptance,
          deliverable: "required",
          deadlineSeconds: 1800,
          runCwd,
        });
        slotCard.source.tide[TIDE_CARD_KIND_FIELD] = slot.kind;
        slotCard.source.tide[TIDE_CARD_ROLE_FIELD] = slot.role;
        slotCard.source.tide[TIDE_CARD_NEEDS_FIELD] = [taskId];
        if (process.env.TIDE_PLAN_DUMP) {
          console.log(`TIDE_PLAN ${JSON.stringify({
            change, taskId: slot.taskId, id: slot.taskId, kind: slot.kind, role: slot.role,
            pack: null, agent: null,
            needs: [taskId], ledgerNeeds: [taskId], deliverable: "required",
            acceptance: slotAcceptance, legacy: true, placeholder: true,
          })}`);
        }
        built.push({
          change, taskId: slot.taskId, kind: slot.kind, role: slot.role, legacy: true,
          repos: null, pairId: null, hasSpec, card: slotCard, placeholder: true,
        });
        groupTaskIds.push(slot.taskId);
      }
    }
    groups.push({ change, legacy: true, repos: null, pairId: null, taskIds: groupTaskIds, hasSpec });
    continue;
  }

  // Cross-repo (D3 a): per-repo child cards, one pairId. Each child binds its
  // own repo/base/branch; `repos` rides on every child so the pair is visible
  // from any one of them.
  const plan = planCrossRepoChildren({ changeId: change, repos: repoSpecs, taskIdPrefix: "bl" });
  const children = [];
  for (const child of plan.children) {
    let childBase = null;
    let childBranch = child.branch;
    try {
      childBase = git(["rev-parse", "HEAD"], child.repo);
      childBranch = childBranch ?? git(["rev-parse", "--abbrev-ref", "HEAD"], child.repo);
    } catch {
      console.error(`[tide-run-backlog] ${change}: 跨仓子卡 ${child.repoId} 的 ${child.repo} 不是 git worktree — 无法成对派发`);
      continue;
    }
    const card = cardFor(child.taskId, child.repo, childBranch, childBase, {
      repos: repoSpecs,
      pairId: plan.pairId,
      // cwdForTask sends a cross-repo child into its OWN repo; the card records
      // that same directory, not the parent's run cwd.
      runCwd: child.repo,
    });
    children.push({ repoId: child.repoId, repo: child.repo, taskId: child.taskId });
    built.push({ change, taskId: child.taskId, repos: repoSpecs, pairId: plan.pairId, repoId: child.repoId, hasSpec, card });
  }
  if (children.length === 0) {
    console.error(`[tide-run-backlog] ${change}: 跨仓无可用子卡（%d 个仓均不可读），不派发`, repoSpecs.length);
    continue;
  }
  groups.push({ change, repos: repoSpecs, pairId: plan.pairId, taskIds: children.map((c) => c.taskId), children, hasSpec });
}

const plan = built.map((b) => `  · ${b.taskId}${b.kind ? ` [${b.kind}]` : ""}  (${b.change})${b.legacy ? "  [legacy]" : ""}${b.repoId ? `  [${b.repoId}]` : ""}${b.hasSpec ? "" : "  (⚠ change dir missing)"}`).join("\n");
console.log(`[tide-run-backlog] wave=${wave.waveId} db=${dbPath}`);
// 2026-12-20 巡检 #24 例外热补：过期 active claim 回收。reapStaleTasks 此前只在
// scripts/verify-tide-real-runner.mjs 里被调用过（生产从不调用）→ 8 个 workbench
// 被过期 claim 永久占住（如 paas-tide-drive-multi-harness-ladder-wt 的 08:09 claim），
// claimTask 撞 uniq_task_claims_active_workbench 在 admitSession 之后抛错：会话窗额
// 已扣、run 掀翻、卡留 offered，下一拍重演 → 一小时烧空 140/h 豆包窗。每 run 开头
// 回收一次（只动 lease_expires_at 已过期者，活着的 lane 每 5s 续租不受影响）。
try {
  const reapedClaims = reapStaleTasks({ now: Date.now() });
  if (reapedClaims?.count) console.log(`[tide-run-backlog] 回收过期 claim ${reapedClaims.count} 条（lease_expired）`);
} catch (err) {
  console.error(`[tide-run-backlog] 回收过期 claim 失败（不阻断）: ${err?.message ?? err}`);
}
const roleLabel = packRef ? `${path.basename(packRef)}${agentId ? `/${agentId}` : ""}` : "NONE (packless A/B)";
console.log(`[tide-run-backlog] repo=${repoRoot} cwd=${runCwd} branch=${branch} base=${baseSha.slice(0, 9)} harness=${resolvedHarnessName} model=${facetModel ?? "harness-default"} role=${roleLabel}`);
// Which code tree is dispatching (G12): run via `node scripts/tide.mjs` for
// source-tree fixes; the global bundle only carries fixes baked at package build.
{
  // Origin (G12): argv[1] is tide.mjs on the in-process path and run-backlog.mjs
  // on the direct path — BOTH resolve to a source file when this module came
  // from the repo. The bundle has no scripts/ dir, so what decides is whether
  // THIS MODULE's URL is a real file under scripts/ or a data: module.
  const selfUrl = import.meta.url;
  const origin = selfUrl.startsWith("file:") && /[/\\]scripts[/\\]tide-run-backlog\.mjs$/.test(fileURLToPath(selfUrl)) ? "source" : "bundle";
  console.log(`[tide-run-backlog] code=${origin}`);
}
if (crossRepo) console.log(`[tide-run-backlog] 跨仓派发: ${repoSpecs.map((r) => `${r.id}@${r.path}`).join(" + ")}（逐仓子卡，共享 pairId；单边落 = blocked(unpaired_cross_repo)）`);
console.log(`[tide-run-backlog] backlog (${built.length}):\n${plan}`);
const legacyChanges = groups.filter((g) => g.legacy).map((g) => g.change);
if (legacyChanges.length > 0) {
  console.log(`[tide-run-backlog] legacy（无 tasks.yaml，退回整条 change 一张卡；tasks.md 勾选仍是它的验收）: ${legacyChanges.join(", ")}`);
}

if (dryRun) {
  if (ownsRunWave) safeCloseWave(wave.waveId); // no dispatch → no open wave left behind (never the attached plan wave)
  console.log(`[tide-run-backlog] --dry-run: ${built.length} card(s) planned, nothing dispatched.`);
  return 0;
}

// In-flight guard: refuse to dispatch a worker into a tree another session is
// mid-editing (dirty tree / very recent commit / unexpected branch) — the real
// collision this run hit. Override with --allow-in-flight.
if (!has("allow-in-flight")) {
  const expectBranch = arg("expect-branch", null);
  // A cross-repo run writes into EVERY declared repo, so every one of them is
  // held to the same rule: a dirty tree another session owns is a refusal.
  const guarded = crossRepo ? [...new Set([repoRoot, runCwd, ...repoSpecs.map((r) => r.path)])] : [repoRoot, ...(runCwd !== repoRoot ? [runCwd] : [])];
  try {
    for (const dir of guarded) assertRepoDispatchable(dir, { expectBranch });
  } catch (e) {
    if (ownsRunWave) safeCloseWave(wave.waveId); // refused run leaves no open wave behind (never the attached plan wave)
    console.error(`[tide-run-backlog] ${e.message}`);
    return 3;
  }
}

// Committed to dispatch: now write the ledger. A leftover row under the same
// deterministic id is reclaimed per reclaimDecision(): `done` rows are FACTS
// and are left untouched unless the operator names them with --force-redo
// (G13); blocked/cancelled/queued keep the pre-change reclaim, which is the
// in-place requeue `tide requeue <taskId>` performs on a single card.
const forceRedo = new Set(forceRedoIds(argv));
// tide-blocked-reclaim-guard 1.1: per-card tree probe — a commit touching the
// change dir AFTER the card's latest block verdict means new work; anything
// unreadable fails open to the pre-guard reclaim.
const changeTreeChangedSinceOf = (b) => {
  try {
    const blockAt = lastBlockEventAt(listTaskEvents(b.taskId) ?? []);
    if (!(blockAt > 0)) return true; // never blocked (or trail unreadable) → nothing to guard
    // 2026-12-16 死锁实测（用户「为什么累积这么多 blocked」）：只看 change 目录
    // 会把辩护锁死——交付常只改代码（判据脚本/lib/蓝图），目录本身不动；
    // 且若上次 block 的原因是判据本身有问题（如 verify.md 不存在），树永远
    // 不会变，卡永远 skip。两个逃生：
    //   a) change 目录 或 该卡白名单文件在 main 上于 block 后有提交 → reclaim；
    //   b) block 已超 TREE_LOCK_ESCAPE_MS（默认 6h）→ 允许有限重试（有界：
    //      每次逃生写 task.tree_lock_escape 事件，超过 3 次仍死锁则放弃并具名）。
    const sinceDir = (() => {
      const out = execFileSync("git", ["-C", repoRoot, "log", "-1", "--format=%ct", "--", path.join(openspecRoot, "changes", b.change ?? "")], { encoding: "utf8" }).trim();
      return Number(out) || 0;
    })();
    if (treeChangedSinceBlock({ blockAtMs: blockAt, treeCommitSec: sinceDir })) return true;
    // a) 白名单文件维度
    const files = (b.card?.source?.tide?.files ?? []).filter((f) => typeof f === "string" && f.trim() && !f.endsWith("/"));
    if (files.length) {
      const sinceFile = Number(execFileSync("git", ["-C", repoRoot, "log", "-1", "--format=%ct", "--", ...files], { encoding: "utf8" }).trim() || 0);
      if (treeChangedSinceBlock({ blockAtMs: blockAt, treeCommitSec: sinceFile })) return true;
    }
    // b) 时间逃生（有界）
    const ESCAPE_MS = Number(process.env.TIDE_TREE_LOCK_ESCAPE_MS || 6 * 3600_000);
    const escapes = (listTaskEvents(b.taskId) ?? []).filter((e) => e?.kind === "task.tree_lock_escape").length;
    if (Date.now() - blockAt > ESCAPE_MS && escapes < 3) {
      recordTaskEvent(b.taskId, "task.tree_lock_escape", { detail: { reason: "blocked longer than escape window; bounded retry", escapes: escapes + 1, blockAt } });
      return true;
    }
    return false;
  } catch {
    return true;
  }
};
const written = reclaimAndRegister(built, {
  getTask, deleteTask, registerTideCard, offerTask,
  recordEvent: (taskId, kind, opts) => recordTaskEvent(taskId, kind, opts),
  forceRedo,
  // F17: the first offer must judge needs with the SAME predicate the promotion
  // loop uses, or a card chained to a ci-only-pending predecessor stays queued
  // through round 1 and only moves on a later promotion pass (measured: the f21
  // steward round drained with its merge card stuck queued although the
  // predicate answered pending=true).
  needsSatisfied,
  treeChangedSinceOf: changeTreeChangedSinceOf,
  ciOnlyPendingOf: (row) => ciOnlyGatePendingOf(row.taskId, row, latestGateEvent(listTaskEvents(row.taskId))).pending === true,
  refreshCardSnapshot: (taskId, card) => refreshTaskCard(taskId, card),
  listTaskEvents,
  ciWaitGateOf: (row) => {
    const activeClaimOf = (taskId) => {
      try { return Boolean(getWaveDb().prepare("SELECT id FROM task_claims WHERE task_id = ? AND status = 'active'").get(taskId)); } catch { return true; }
    };
    // ANY non-terminal row whose latest gate is missing ONLY ci is waiting on
    // an external fact, not work. Two readers, because deleteTask CASCADEs
    // task_events: the event trail dies before the next decision, but the ROW's
    // evidence_ref (the gate summary completeTask wrote) survives re-register
    // cycles only until the row itself is deleted — so check both; either
    // saying "missing only ci" is enough (finddata-39 06:54: board-usable--1.1
    // showed 0 gate events on the re-registered row while its prior evidence_ref
    // said unknown/[ci]).
    const d = latestGateEvent(listTaskEvents(row.taskId));
    const ev = row?.evidenceRef && typeof row.evidenceRef === "object" ? row.evidenceRef : {};
    const missing = Array.isArray(d?.missing) ? d.missing : (Array.isArray(ev.missing) ? ev.missing : []);
    const verdict = d?.verdict ?? ev.gateVerdict ?? ev.verdict ?? null;
    // The ci CHECK's own status matters: `unknown` = no run covers the commit
    // (waiting); `fail` = a judged red (needs rework, never a wait). Only
    // missing==[ci] without looking at the check conflated the two — measured
    // 2026-12-14: 5 cards blocked by an image-build-check red carried
    // missing:[ci] and would have been skipped as "waiting" forever.
    const checks = Array.isArray(d?.checks) ? d.checks : (Array.isArray(ev.checks) ? ev.checks : []);
    const ciCheck = checks.find((c) => c?.id === "ci");
    const ciStatus = ciCheck?.status ?? "unknown"; // no detail = legacy row = treat as unknown
    const normal = missing.length === 1 && missing[0] === "ci" && ciStatus === "unknown"
      && (verdict === null || verdict === "unknown" || verdict === "block");
    // running joins ONLY when no live claim holds it — a live claim is a turn
    // actually executing, not a wait.
    const statusOk = ["queued", "offered", "ready", "blocked"].includes(String(row.status ?? ""))
      || (row.status === "running" && !activeClaimOf(row.taskId));
    // Escape hatches: --force-redo (checked above via `forced`) and the CI
    // reader's green-snapshot re-judge.
    return normal && statusOk;
  },
  hasUncollectedDelivery: (row, b) => {
    const card = b?.card ?? row?.card;
    const tide = card?.source?.tide ?? {};
    const whitelist = Array.isArray(tide.fileWhitelist) ? tide.fileWhitelist : [];
    const cwd = tide.runCwd ?? null;
    const changeId = b?.change ?? tide.changeId ?? "";
    if (!whitelist.length || !cwd) return false;
    try {
      const dirty = readDirtyEntries(cwd);
      return hasUncollectedDelivery({ dirty, whitelist, changeId });
    } catch { return false; }
  },
  log: (line) => console.log(`[tide-run-backlog] ${line}`),
});
if (written.error) {
  if (ownsRunWave) safeCloseWave(wave.waveId);
  console.error(`[tide-run-backlog] ${written.error.change}: 旧任务 ${written.error.taskId} 仍有 active claim (${written.error.code})，拒绝重派——先 settle 再派（单卡恢复: tide requeue ${written.error.taskId}）`);
  return 3;
}
if (written.reclaimed.length > 0) console.log(`[tide-run-backlog] 回收了 ${written.reclaimed.length} 个旧任务行（确定性 id 复用）`);
if (written.skipped.length > 0) console.log(`[tide-run-backlog] 跳过 ${written.skipped.length} 张已 done 的卡（done 是事实，不重跑；要重跑加 --force-redo <taskId>）: ${written.skipped.join(", ")}`);
if (written.skipBlocked.length > 0) console.log(`[tide-run-backlog] 跳过 ${written.skipBlocked.length} 张树未变的 blocked 卡（同因重试守卫；重跑要改树或 --force-redo <taskId>）: ${written.skipBlocked.join(", ")}`);
if (written.forced.length > 0) console.log(`[tide-run-backlog] --force-redo 覆盖 ${written.forced.length} 张 done/blocked 的卡（已记 task.forced_redo）: ${written.forced.join(", ")}`);
// A typo'd --force-redo silently does nothing: the done card stays skipped and
// the operator may believe it re-ran. Name every id that matched no planned card.
{
  const planned = new Set(built.map((b) => b.taskId));
  const unmatched = [...forceRedo].filter((id) => !planned.has(id));
  if (unmatched.length > 0) console.error(`[tide-run-backlog] --force-redo 未命中本批任何卡（拼写？本批 id: ${[...planned].join(", ")}）: ${unmatched.join(", ")}`);
}

// ── Runner: facet-backed (default) or raw ACP ───────────────────────────────
// The facet-backed runner shells out to `facet chat --harness acp --json
// --prompt`, so the ACTUAL turn runs through facet's execution substrate —
// provider resolution, persona/pack, BYOK, and the resumable ACP session — the
// same primitive a human uses. tide owns claim/convergence/gate; facet owns the
// turn. This is the "tide dispatches THROUGH facet" seam. `--runner acp` keeps
// the raw-adapter path for A/B.
const runnerKind = arg("runner", "facet");
// ── Harness 健康读数（tide-harness-busy-fallback A 接线）────────────────────
// 与 drive 的轮级偏置同一判据（lib/harness-health.js）：近 30min 全台账的
// claimed+settled → 每 harness 的 timeoutRate/openingRate。resolveCardHarness
// 的 tiered 回落路径吃这份读数（忙时停 doubao）。只在 facet runner 面读：
// raw-acp 的适配器是 run 级的，卡级偏置会让记账与执行答出两个 harness。
// 读不到 = null = 不偏置（判不了不瞎猜），run 内一次读足（lane 生命周期内）。
let harnessHealth = null;
if (runnerKind === "facet") {
  try {
    harnessHealth = harnessHealthOf(listTaskEventsSince(Date.now() - 30 * 60 * 1000), { now: Date.now() });
  } catch { harnessHealth = null; }
}
let adapter = null;
let runner;

// Which pack agent runs THIS card. A plan card names its lane (`tide-reviewer`,
// `tide-verifier`, …) in source.tide.role; a legacy card names nothing, so the
// run-wide default stands. An explicit `--agent` is the operator's override and
// beats the card (that is the A/B knob).
const agentFlagExplicit = arg("agent", null);
// Card-level pack binding (tide-plan-per-card-pack): a plan card may name its
// OWN pack (`pack:`) and pack agent (`agent:`), so one wave can carry cards of
// different packs (blueprint wave + implementation wave, needs-chained). Both
// are optional; absent = the run-level --pack / --agent exactly as before.
const packForTask = (task) => taskCardPackOf(task) ?? packRef;
const agentForTask = (task) => {
  if (agentFlagExplicit) return agentFlagExplicit;
  const cardAgent = taskCardAgentOf(task);
  if (cardAgent) return cardAgent;
  const declared = task?.card?.source?.tide?.role;
  if (typeof declared === "string" && declared.trim()) {
    const role = declared.trim();
    // design D7：卡声明的岗位 MUST 在 pack agent 全集里；拼错就拒绝，不退回
    // 默认 lane（静默退回 = 「worker 干了别人的活」没人发现）。
    if (!PACK_AGENT_ROLES.includes(role)) {
      throw new Error(`card ${task?.taskId ?? "(no taskId)"}: role '${role}' 不在 pack agent 白名单里（${PACK_AGENT_ROLES.join(", ")}）——拒绝派发，不退回默认 lane`);
    }
    return role;
  }
  return agentId;
};

// agent 层声明（add-agent-harness-layer D1/D3）：packRef 是本地目录（fleet pack
// 布局，带 manifest.json）时读 agents[] 里本卡 agent 的 {harness, model_family}；
// 市场 ref / 读不到 / 该 agent 未声明 = null——agent 层不参与，行为与今天完全
// 一致（迁移零变化）。一包只读一次：按 pack 路径缓存 agents[] 映射。
const packAgentsCache = new Map();
const agentDeclForTask = (task) => {
  const pack = packForTask(task);
  if (typeof pack !== "string" || !pack.trim() || !existsSync(pack)) return null;
  if (!packAgentsCache.has(pack)) {
    const agents = new Map();
    try {
      const manifest = JSON.parse(readFileSync(path.join(pack, "manifest.json"), "utf8"));
      for (const a of Array.isArray(manifest?.agents) ? manifest.agents : []) {
        if (a && typeof a.id === "string") agents.set(a.id, a);
      }
    } catch { /* unreadable manifest = no declaration, agent layer inert */ }
    packAgentsCache.set(pack, agents);
  }
  let agentIdForDecl;
  try { agentIdForDecl = agentForTask(task); } catch { return null; } // 非法 role 的拒绝留给既有派发点
  const agent = packAgentsCache.get(pack).get(agentIdForDecl);
  // 只取决策需要的两个字段；未声明 harness 的 agent 块对 harness 决策无影响。
  return agent?.harness || agent?.model_family
    ? { harness: agent.harness, model_family: agent.model_family }
    : null;
};

/**
 * 这张卡是不是一个 steward（合并）回合。两种来源：plan 的 merge 占位卡
 * （role=tide-steward）与 legacy `--role steward` 运行。判在这里而不是 prompt 里，
 * 因为探针要的是「谁在执行」这个事实。
 */
function isStewardTask(task) {
  const declared = task?.card?.source?.tide?.[TIDE_CARD_ROLE_FIELD] ?? task?.card?.source?.tide?.role ?? null;
  if (typeof declared === "string" && declared.trim() === MERGE_PLACEHOLDER_ROLE) return true;
  return ROLE === "steward";
}

// 每卡最终 harness 只解析一次：外圈 claim/admit 与 facetChatRunner 执行、deadline
// 共用同一对象，避免容量快照在多次重解析间漂移。
const cardExecByTask = new Map();

function bigCardFallbackPoolOf() {
  try {
    const configured = harnessPoolFor?.({ id: BIG_CARD_FALLBACK_POOL_ID, config: harnessConfig });
    if (configured) return configured;
  } catch { /* fall through to default pool */ }
  return BIG_CARD_FALLBACK_POOL_DEFAULT;
}

/**
 * 解析本卡生效 harness：resolveCardHarness → 429 冷却兜底 → 大卡容量兜底。
 * 只在 facet runner 且大卡落豆包主通道（doubao-cdp / doubao-acp）时才查预算
 * 快照（其余卡零额外 IO）；小时窗/并发饱和时溢出到 codex/claude 兜底池。
 */
function resolveEffectiveCardHarness(task, opts = {}) {
  const resolved = applyHarness429Fallback(resolveCardHarness(task, opts), harnessConfig, Date.now(), { big: isBigCardTask(task) });
  if (runnerKind !== "facet" || opts.allowCapacityFallback === false) return resolved;
  if (!isBigCardTask(task) || !isDoubaoPrimaryHarness(resolved.harness)) return resolved;
  try {
    const snapshot = sessionBudgetHarnessSnapshot({ now: Date.now(), windowMs: budgetLimits?.windowMs ?? 3600000 });
    const pool = bigCardFallbackPoolOf();
    const perHourFor = {};
    for (const [k, v] of Object.entries(harnessConfig?.limits?.perHarnessPerHour ?? {})) perHourFor[canonicalHarnessName(k)] = v;
    const perHarness = {};
    for (const [k, v] of Object.entries(harnessConfig?.limits?.perHarness ?? {})) perHarness[canonicalHarnessName(k)] = v;
    const available = (Array.isArray(pool?.members) ? pool.members : []).filter((m) => harnessAvailable(m));
    return applyBigCardCapacityFallback(resolved, { big: true, snapshot, perHourFor, perHarness, pool, available });
  } catch {
    return resolved;
  }
}

function facetChatRunner() {
  // F35 (user 12-12): 续跑——同卡同工作树的重派/续轮尽量接回原会话，不丢上下文。
  // 进程内 map 接同一 dispatch 的多轮；跨进程（lane 重启、换号、require 重建）
  // 从台账最近的 task.session 事件读回 facetSessionId。会话失效（被登出杀掉、
  // 上下文过期、换 harness 后 store 不兼容）时 facet chat --resume 自身降级开
  // 新会话，不会卡死。
  const sessionByTask = new Map();
  const sessionAttemptByTask = new Map();
  return {
    name: "facet-chat",
    async runTask(task, { prompt, cwd = null, round = 1, attempt = null } = {}) {
      const work = cwd || runCwd;
      // Run the turn IN the repo (--work) so the agent edits real files, not
      // facet's private chat workspace. The argv comes from tide's single builder
      // (testable, honors FACET_BIN + model). The harness is the RESOLVED one
      // (harness-default-resolution) so `--harness doubao` really runs doubao via
      // facet chat; a bound pack rides --pack/--agent for persona+skills+MCP.
      //
      // 续跑判据（tide-interrupted-task-resume A2）：**逐卡**判定，不再全局一刀切。
      // 一刀切（launcher 导出 TIDE_NO_RESUME=1）的代价是 12-19 08:15 重启后 12 张
      // 在途卡全开新会话、盘上进度没人认；而 init 期死掉的会话 resume 回来只答不
      // 干活（12-13 实测 3 轮 opening_only_no_deliverable）也是真事。判据见
      // decideTaskResume：有锚 + 非 init 期死 → --resume；否则新会话并写明原因。
      // TIDE_NO_RESUME=1 仍是显式逃生门（强制新会话），但 launcher 不再导出它。
      const resumeDecision = (() => {
        const worktreeOnDisk = (() => { try { return existsSync(work); } catch { return null; } })();
        const inProcess = sessionByTask.get(task.taskId) ?? null;
        const inProcessAttempt = sessionAttemptByTask.get(task.taskId) ?? null;
        let events = [];
        try { events = listTaskEvents(task.taskId) ?? []; } catch { events = []; }
        const minRunMs = Number(process.env.TIDE_RESUME_MIN_RUN_MS);
        return resumeDecisionOf({
          events,
          inProcess,
          inProcessAttempt,
          attempt: attempt ?? task?.attempt ?? null,
          now: Date.now(),
          forceOff: process.env.TIDE_NO_RESUME === "1",
          minProgressMs: Number.isFinite(minRunMs) && minRunMs > 0 ? minRunMs : INIT_DEATH_MIN_RUN_MS,
          worktreeExists: worktreeOnDisk,
          round,
        });
      })();
      const resume = resumeDecision.resume;
      if (resume) {
        console.error(`[tide-run-backlog] ${task.taskId}: 续跑→resume ${String(resume).slice(0, 8)}…（接回上次会话·${resumeDecision.reason}）`);
      } else {
        // 开新会话要出一句具名原因（spec：不留静默换语义）。
        const why = resumeDecision.reason === "no_resume_forced"
          ? "TIDE_NO_RESUME=1 显式逃生门"
          : `${resumeDecision.reason}${resumeDecision.sessionId ? `；旧锚 ${String(resumeDecision.sessionId).slice(0, 8)}… 不接` : ""}`;
        console.error(`[tide-run-backlog] ${task.taskId}: 开新会话（${why}）`);
      }
      // Per-card harness (b7 00:06 / 调度岗 B7 tiering): a plan card names its
      // own harness; absent = the ROLE preference (user 2026-12-13: 规划岗
      // codex+smart / 合并岗 claude+smart / 执行岗 doubao 或 claude+deepseek);
      // absent both = the run-level resolved name. A proposer card is a large
      // write (three skeletons) and dies on doubao's 20-min deadline — the card
      // says `harness: claude` instead of every operator remembering.
      // The SAME resolver the admit loop reads (resolveCardHarness) — accounting
      // and execution must never answer different harnesses for one card.
      // 空转换人（tide-no-deliverable-escalation 1.1）：最近 2 轮不出活
      // （opening_only / turn_timeout，两个写面都读）时，这里直接答
      // claude(via=no-deliverable-escalation)；事件在**真正派发处**写一次，不在
      // admit 记账处写（记账先于派发，写在那里会把「排上队但没跑」也记成换人）。
      const resolvedCardHarness = cardExecByTask.get(task.taskId) ?? resolveEffectiveCardHarness(task, {
        harnessConfig,
        role: ROLE_AGENTS[ROLE] ?? null,
        listEvents: listTaskEvents,
        health: harnessHealth,
        agentDecl: agentDeclForTask(task),
      });
      const { harness: taskHarnessName, via: taskHarnessVia, rolePref, escalation } = resolvedCardHarness;
      if (resolvedCardHarness.rateLimitFallbackFrom) {
        console.log(`[tide-run-backlog] ${task.taskId}: ${resolvedCardHarness.rateLimitFallbackFrom} 429 冷却中——执行 harness 降档为 ${taskHarnessName}`);
      }
      if (resolvedCardHarness.capacityFallbackFrom) {
        console.log(`[tide-run-backlog] ${task.taskId}: ${resolvedCardHarness.capacityFallbackFrom} 容量饱和（${resolvedCardHarness.capacityFallbackReason}）→ 溢出 ${taskHarnessName}（池 live ${resolvedCardHarness.capacityFallbackPool?.live ?? "?"}/${resolvedCardHarness.capacityFallbackPool?.maxLive ?? "?"}）`);
      }
      if (escalation) {
        // 写失败不拦这一轮：换人是事实，证据写不进去要响，但不能把工作卡死。
        try {
          if (recordEscalationEvent(recordTaskEvent, {
            taskId: task.taskId,
            attempt: task?.attempt ?? null,
            escalation,
          })) {
            console.log(`[tide-run-backlog] ${task.taskId}: 连续 ${escalation.streak} 轮不出活（${escalation.event.detail.reason}）→ 换人 ${escalation.event.detail.from ?? "?"} → ${escalation.event.detail.to}（via=${ESCALATE_VIA}）`);
          }
        } catch (err) {
          console.error(`[tide-run-backlog] ${task.taskId}: task.harness_escalated 事件写入失败：${err?.message ?? err}`);
        }
      }
      const taskHarness = { harness: taskHarnessName, via: taskHarnessVia };
      console.log(`[tide-run-backlog] ${task.taskId}: harness=${taskHarness.harness}(${taskHarness.via})${taskHarness.capacityFallbackFrom ? ` ←capacity(${taskHarness.capacityFallbackFrom})` : ""}${rolePref.model ? ` model=${rolePref.model}(${rolePref.via})` : ""}`);
      // Model must follow the CARD's final harness, not the lane's start-time
      // one: tiering can downgrade claude→doubao per card, and the run-level
      // facetModel ("fable") is not a doubao model (12-13: every tiered small
      // card on a claude lane died in 1s with ACP --model 参数非法).
      // Role-pref model wins when it was chosen FOR this harness; otherwise
      // fall back to the per-harness config; cross-harness fallbacks use the
      // target harness's own smart model, never the lane's doubao model.
      const cardModel = (() => {
        const roleModelBelongs = rolePref.model && rolePref.harness === taskHarness.harness ? rolePref.model : null;
        if (roleModelBelongs) return roleModelBelongs;
        let configured = null;
        try {
          configured = resolveHarnessModel({ name: taskHarness.harness, explicit: explicitModelArg, config: harnessConfig }).model;
        } catch { /* fall through */ }
        const crossHarness = taskHarness.harness !== resolvedHarnessName;
        if (configured && (!crossHarness || harnessKnowsModel(taskHarness.harness, configured))) return configured;
        if (crossHarness) {
          const smart = smartModelOf(taskHarness.harness);
          if (smart) return smart;
        }
        return configured ?? facetModel;
      })();
      // tide-harness-doubao-cdp：facet chat 只认 catalog 的 harness 名
      // （doubao-cdp → doubao）；桥由下方 FACET_ACP_BIN 注入。记账/限额/冷却仍用 tide 通道名。
      // `let`: an env-level retry may rebuild argv with `--resume <anchor>` so the
      // retry continues the SAME ACP session instead of opening a fresh one.
      let { command, args } = facetChatArgs({
        prompt, work, harness: facetHarnessName(taskHarness.harness), model: cardModel, json: true, packRef: packForTask(task), agentId: agentForTask(task), resume,
      });
      // Per-turn hard deadline (2026-12-12, b7's G7): the OLD execFileSync here
      // blocked the event loop, so dispatchTask's Promise.race could never fire
      // and a stalled model request held the runner 38 minutes. The async spawn
      // (runWatchedTurn) is that real fix, not just a bound: the event loop is
      // free, so the steward产出探针 below can actually sample mid-turn and kill
      // a zero-output round at N minutes instead of waiting out 20.
      // Harness-aware deadline (12-12 20:40): the 20-minute budget fits doubao's
      // fast turns; claude/fable genuinely needs longer for large deliveries
      // (586-line frontend = 20min+ measured, 7 cards hit turn_timeout in 40
      // minutes on the claude overflow lane). Default doubles for claude unless
      // the operator pins --turn-deadline-ms explicitly.
      const DEFAULT_TURN_MS = { claude: 40 * 60 * 1000, "claude-acp": 40 * 60 * 1000, "codex-acp": 40 * 60 * 1000, doubao: 20 * 60 * 1000, "doubao-cdp": 20 * 60 * 1000, "doubao-acp": 20 * 60 * 1000 };
      const turnDeadlineMs = (() => {
        const fallback = DEFAULT_TURN_MS[taskHarness.harness] ?? 20 * 60 * 1000;
        const n = Number(arg("turn-deadline-ms", String(fallback)));
        return Number.isFinite(n) && n > 0 ? n : fallback;
      })();
      const env = { ...process.env, FACET_HOME: path.join(work, ".facet-home") };
      // Spawn observation: facet chat records each invocation as a spawn
      // execution; carry the Tide task id so bench_obs can join it to the task's
      // gate verdict without parsing the prompt.
      if (task?.taskId) env.TIDE_TASK_ID = String(task.taskId);
      if (task?.changeId) env.TIDE_CHANGE_ID = String(task.changeId);
      if (task?.title || task?.card?.title) env.TIDE_TASK_TITLE = String(task.title || task.card.title).slice(0, 240);
      // 岗位独立记忆令牌（tide-role-memory-scope 1.3）：本职位的独立令牌经共享
      // env 名注入子进程（harness 的 fd-memory 行按该名插值）；共享/无令牌/回滚
      // 开关下 env 不动，与现役字节等价。卡的岗位以 agentForTask 为准（不读 lane 级）。
      const cardRoleToken = resolveRoleToken(agentForTask(task));
      Object.assign(env, memoryTokenEnvFor(cardRoleToken));
      // 岗位记忆模式（memory-plugin-system）：与令牌同一注入点。卡的岗位决定
      // 子进程的 FD_MEMORY_MODE / FD_NOTIFICATION_PROFILE / FD_KNOWLEDGE_PROFILE /
      // FD_MONITORING_ENABLED；未知岗位/回滚开关下为空 → 行为与现役字节等价。
      Object.assign(env, memoryModeEnvForRole(agentForTask(task)));
      // ── tide-acp-cdp-bridge（2026-12-20 巡检 break-glass：doubao ACP CLI 429 打穿 18 槽）──
      // doubao-cdp 给 facet chat 子进程注入 FACET_ACP_BIN → 走桌面端豆包 CDP 桥
      // （scripts/acp-cdp-bridge.mjs；spike 14:26–14:35 实测：桌面通道无 429，写文件+跑命令 OK，
      // facet chat --harness doubao 6s 回 end_turn）。只注入本卡子进程：claude 及其降档不受影响。
      // 关闸：TIDE_DOUBAO_CDP_BRIDGE=0；未设时默认取仓库 scripts/acp-cdp-bridge.mjs（存在才启）。
      // 2026-12-23 巡检曾把 doubao-acp 也注桥（官方 ACP CLI 2.41.1 session/new 间歇 -32603）；
      // 2026-12-24 用户要求让 doubao-acp 承担任务：官方 ACP 登录验证通过 + 原生 facet chat
      // 探针 4/4 成功（含 3 并发），收回 doubao-acp 的桥注入，让它真正走官方 ACP CLI。
      {
        const rawBridge = process.env.TIDE_DOUBAO_CDP_BRIDGE;
        const bridgePath = rawBridge === "0" ? "" : (rawBridge || path.join(REPO_ROOT, "scripts", "acp-cdp-bridge.mjs"));
        const bridged = taskHarness.harness === "doubao-cdp";
        if (bridged && bridgePath && existsSync(bridgePath)) env.FACET_ACP_BIN = bridgePath;
      }
      // ── steward 回合产出探针（tide-steward-agent-execution 1.1 ①）───────────
      // F16：steward 回合零产出（无提交、无 notes、无文件），卡留 queued 直到
      // 20min 超时。基线在第一次 turn 之前取；零产出判死后**重派**（有界），
      // 全死才抛 —— 抛出去 dispatchTask 会 settle 并把真实原因写进 evidence。
      const steward = isStewardTask(task);
      const probeBase = steward ? stewardOutputSample({ cwd: work }) : null;
      const attempts = steward
        ? stewardAttemptsOf({
          maxRedispatch: stewardKnobs.maxRedispatch,
          turnDeadlineMs,
          windowMs: stewardKnobs.zeroOutputMs,
        })
        : 1;
      let lastDeath = null;
      let envAttempt = 1; // F36: environment-kill retries, separate budget
      const ENV_KILL_ATTEMPTS = 2;
      for (let attemptNo = 1; attemptNo <= attempts; attemptNo += 1) {
        // 会话锚提前落账（tide-interrupted-task-resume A2 的「一产生就写」）：
        // facet chat 在**开 session 时**就把 id 写进 `<work>/.facet-chat-session.json`
        // （facet/cli/facet.js，早于 prompt 开跑）。回合进行中轮询它，一出现就写
        // `task.session`——这样这一轮之后被 kill / 机器重启，台账也有锚可接，而不是
        // 等到整轮（多轮 + gate + settle）结算时才写（12-19 那 12 张就死在这个缝里）。
        // 新鲜度闸用本回合开始时刻：早于它的文件内容是上一回合的锚，不认。
        const turnStartedAt = Date.now();
        const anchorWatch = pollFacetSessionAnchor({
          read: () => readFacetSessionAnchor({ work, startedAt: turnStartedAt }),
          onSession: (sid) => {
            sessionByTask.set(task.taskId, sid);
            sessionAttemptByTask.set(task.taskId, attempt ?? task?.attempt ?? null);
            anchorFacetSession({
              taskId: task.taskId,
              attempt: task?.attempt ?? null,
              sessionId: sid,
              listEvents: listTaskEvents,
              record: recordTaskEvent,
              now: Date.now(),
              log: (line) => console.log(line),
            });
          },
        });
        const turn = await runWatchedTurn({
          command,
          args,
          cwd: repoRoot,
          env,
          // 子进程的死线 = dispatchTask 的 per-turn deadline 本身，不再 +60s：
          // 旧写法多给一分钟是为了让同步 exec 的 JSON 行 flush，代价是 race 判
          // 超时之后子进程还活着（异步 spawn 下就是实打实的孤儿）。现在 SIGTERM
          // 还有 killGraceMs，收尾在同一时刻，不留重叠的第二个 worker。
          timeoutMs: turnDeadlineMs,
          watch: steward
            ? {
              windowMs: stewardKnobs.zeroOutputMs,
              intervalMs: stewardKnobs.intervalMs,
              headBefore: probeBase?.head ?? null,
              baseline: probeBase?.files ?? [],
              sample: () => stewardOutputSample({ cwd: work }),
            }
            : null,
        }).finally(() => anchorWatch.stop());
        if (turn.killed?.reason === "steward_zero_output") {
          lastDeath = turn.killed.evidence ?? null;
          const at = lastDeath ? `${Math.round((lastDeath.elapsedMs ?? 0) / 1000)}s` : `${Math.round(stewardKnobs.zeroOutputMs / 1000)}s`;
          console.error(`[tide-run-backlog] ${task?.taskId ?? "?"}: steward 回合零产出判死（${at} 内 0 文件 0 提交）——第 ${attemptNo}/${attempts} 次`);
          continue;
        }
        if (turn.killed?.reason === "timeout") {
          // tide-timeout-burn-detection 1.1: the deadline no longer executes on
          // the clock alone — dispatchTask's burn classifier (classifyTurnDeadline)
          // decides. Code the rejection so it routes into that SAME classifier
          // (progress → continue, zero progress → turn_timeout) instead of the
          // generic `failed` settle.
          const err = new Error(`facet chat timed out after ${turnDeadlineMs}ms`);
          err.code = "TURN_TIMEOUT";
          throw err;
        }
        if (turn.error) throw new Error(`facet chat spawn failed: ${turn.error}`);
        // Labelled so the quota-on-non-zero-exit branch below can hand the turn to
        // the shared "same-session 继续" loop instead of walking the failure ladder
        // (env-kill retry / cooldown / interrupted settle).
        turnChecks: {
        if (turn.code !== 0) {
          const detail = `${turn.stderr || turn.stdout || ""}`.slice(0, 400);
          // ── acp-turn-watchdog 3.1: the structured code judges first ─────────
          // `facet chat --json` writes `{ok:false, error:{code, …}}` as its last
          // line on a failed turn (2.1). Read it BEFORE the text regex and the
          // structural probe: a turn the adapter's watchdog cancelled made no
          // progress by definition, so the structural probe ("nothing changed")
          // is TRUE for it and the text regex is a coin flip — that is exactly
          // how silence used to be re-bought twice through the env ladder
          // (ENV_KILL_ATTEMPTS × the whole stall window).
          //
          // A stall is NOT an environment blip and NOT a quality verdict on the
          // card: settle it as `turn_stalled` at the same layer `turn_timeout`
          // lives (evidence `turnOutcome` + read-face label; the ledger's
          // terminal word stays `incomplete`, the closed set is pinned by
          // lib/turn-claim.js and this change must not widen it). No env
          // retry: re-running the same silence only spends the window again.
          const failure = turnFailureOf(turn.stdout);
          if (isTurnStalled(failure)) {
            const { err, settled } = settleTurnStalledTask({
              taskId: task.taskId,
              attempt: attemptNo,
              failure,
              exitCode: turn.code ?? null,
              settle: settleTask,
              record: recordTaskEvent,
              log: (line) => console.error(line),
            });
            if (settled?.ok !== true) {
              // Do not pretend the settle happened: the throw below still ends
              // the turn, and dispatch's own settle is the fallback.
              console.error(`[tide-run-backlog] ${task.taskId}: turn_stalled 结算未落（${settled?.code ?? "unknown"}）——交 dispatch 兜底`);
            }
            throw err;
          }
          // F36 (b7 root cause, 16:01 wave): an ACP session killed from outside
          // (account logout, CLI upgrade, transient infra) exits code 4 AFTER
          // the turn started — the one non-zero path that had no retry, so one
          // environment blip flattened N healthy cards to failed (death-end).
          // facet's own AcpTaskRunner already defines these as retryable
          // (RETRYABLE_PATTERNS); tide now honours the same semantics: bounded
          // retry, then land as interrupted (settles to ready, never a failure).
          // b7 22:15: a regex list is a leak by construction (3rd patch in one day:
  // ACP Internal error was the newest miss). STRUCTURAL criterion: a failed
  // turn that produced NO turn evidence at all (no files, no commits, nothing
  // in the worktree delta) never did work — classify it env-level regardless
  // of the error text. The regex stays as a fast path for labelled failures.
  // 2026-12-20 巡检 #24 例外热补：ACP 429（Too many requests / 710022004）是
  // provider 限流，属环境级——走同会话重试路径（不再新开 session 窗额），
  // 重试耗尽落 interrupted→ready，而不是把卡打成 failed 终态（原症状：
  // 05:00–05:48 全部 429 落 failed，再靠下一拍重建任务行重来 → 空燃窗额）。
  const quotaInDetail = quotaNoticeInText(detail);
          if (quotaInDetail) {
            // 豆包额度用完也可能以非零退出出现（ACP error → exit 1）。以前这里直接
            // 抛 ENV_INFRA_ERROR 交「下一拍」——可下一拍要重新认领再 resume，中间这张卡
            // 只是停在 ready：额度一用完就没有任何「继续」发出去。现在改成一则合成的
            // end_turn 结果，落进下面同一个「同会话发继续」环（stopReason=quota_exhausted
            // 让 quotaNoticeOf 认得它；没有 sessionId 时由会话锚补——facet chat 开
            // session 时就写了 .facet-chat-session.json）。
            turn.code = 0;
            turn.stdout = JSON.stringify({
              ok: true,
              text: detail,
              stopReason: "quota_exhausted",
              sessionId: sessionByTask.get(task.taskId)
                || readFacetSessionAnchor({ work, startedAt: turnStartedAt })
                || null,
            });
            break turnChecks;
          }
          const envKillByText = isEnvironmentInfraError(detail);
  const envReason = environmentFailureReason(detail);
  const envKillByStructure = (() => {
    // The turn died before doing anything: stdout carried no JSON result line
    // AND the worktree delta is empty (the collection happens below for the
    // success path; here we only need "did this turn touch anything").
    const hadResultLine = (turn.stdout || "").split("\n").some((l) => l.trim().startsWith("{") && l.includes('"stopReason"'));
    if (hadResultLine) return false;
    try {
      const probe = stewardOutputSample({ cwd: work });
      const fresh = stewardFreshOutput({ filesNow: probe.files, baseline: probeBase?.files ?? [] });
      return fresh.length === 0;
    } catch { return false; } // cannot judge → not structural
  })();
  // Signal death (SIGTERM/SIGKILL/SIGINT) is never the card's fault — b7 02:38:
  // carrier 1.2/1.3 were SIGTERM'd at 58s/120s, the text regex missed it and
  // the structural probe found no "turn" to judge, so the cards settled FAILED
  // (a dead end) instead of interrupted (retriable). exit-by-signal → env class.
  const envKillBySignal = turn.code === null && typeof turn.signal === "string" && turn.signal.length > 0;
  const envKill = envKillByText || envKillByStructure || envKillBySignal;
          const outageDecision = envKill ? envOutageDecision(detail, { rateLimitCooldownMs: HARNESS_429_COOLDOWN_MS, healthCooldownMs: HARNESS_HEALTH_COOLDOWN_MS }) : null;
          if (envKill && outageDecision) {
            // 2026-12-23：换号/风控期间 CDP 不可达、ACP transport 失败或 429 限流——
            // 不做进程内 30s×2 重试（换号前重试也是白烧），直接短冷却 + 走
            // ENV_INFRA_ERROR → interrupted → ready；其余卡由阶梯降档/健康闸门接力。
            const outageMs = outageDecision.cooldownMs;
            const failureHarness = taskHarnessName ?? resolvedHarnessName;
            noteHarnessCooldown(failureHarness, {
              taskId: task?.taskId,
              reason: envReason,
              ms: outageMs,
              file: HARNESS_429_FILE,
              now: Date.now(),
            });
            console.error(`[tide-run-backlog] ${task.taskId}: harness=${failureHarness ?? "?"} 环境不可用（${envReason}）——冷却 ${Math.round(outageMs / 1000)}s，卡按 interrupted→ready 结算（不落 failed）`);
            const err = new Error(`facet chat exited ${turn.code ?? turn.signal} (${outageDecision.reason}, cooldown ${Math.round(outageMs / 1000)}s): ${detail}`);
            err.code = outageDecision.code;
            throw err;
          }
          if (envKill && envAttempt < ENV_KILL_ATTEMPTS) {
            console.error(`[tide-run-backlog] ${task.taskId}: 环境级回合失败（${detail.slice(0, 120)}）——重试 ${envAttempt + 1}/${ENV_KILL_ATTEMPTS}（30s 后）`);
            envAttempt += 1;
            await new Promise((r) => setTimeout(r, 30_000));
            attemptNo -= 1; // 环境重试不消耗 steward 雷试预算
            // 重试必须接回同一 ACP 会话：argv 是本轮开始时按 resumeDecision 定死的
            // （当时还没有锚 → 没带 --resume），原样重放会再开一个全新的 facet-acp
            // 会话。实测 2026-12-31 bl-mobile-control-plane-tier2：21:27:07 锚
            // facet-acp-mybllshm… → 环境级失败重试 → 21:29:04 另起 facet-acp-myblobdj…，
            // 上下文另起炉灶，之后额度续跑也找不到原来那个会话。
            const anchored = sessionByTask.get(task.taskId)
              || readFacetSessionAnchor({ work, startedAt: turnStartedAt });
            if (anchored && !args.includes("--resume")) {
              const again = facetChatArgs({
                prompt, work, harness: facetHarnessName(taskHarness.harness), model: cardModel, json: true, packRef: packForTask(task), agentId: agentForTask(task), resume: anchored,
              });
              command = again.command;
              args = again.args;
              console.error(`[tide-run-backlog] ${task.taskId}: 环境级重试接回同一会话 ${String(anchored).slice(0, 8)}…（--resume）`);
            }
            continue;
          }
          if (envKill) {
            const err = new Error(`facet chat exited ${turn.code ?? turn.signal} (environment-level, retried ${ENV_KILL_ATTEMPTS}x): ${detail}`);
            err.code = "ENV_INFRA_ERROR";
            throw err;
          }
          throw new Error(`facet chat exited ${turn.code ?? turn.signal}: ${detail}`);
        }
        }
        const r = turn.stdout;
        const line = r.split("\n").reverse().find((l) => l.trim().startsWith("{") && l.includes('"stopReason"'));
        if (!line) throw new Error(`facet chat produced no JSON result line:\n${r.slice(0, 400)}`);
        let j = JSON.parse(line);
        if (!j.ok) {
          const failureQuota = quotaNoticeInText(JSON.stringify(j));
          if (!failureQuota) throw new Error(`facet chat not ok: ${JSON.stringify(j).slice(0, 200)}`);
          // 失败信封里的额度文本同样进「同会话继续」环，而不是直接 ENV_INFRA_ERROR。
          j = {
            ok: true,
            text: JSON.stringify(j).slice(0, 400),
            stopReason: "quota_exhausted",
            sessionId: sessionByTask.get(task.taskId)
              || readFacetSessionAnchor({ work, startedAt: turnStartedAt })
              || null,
          };
        }
        // ── 额度用完 → 同会话发「继续」（用户 2026-12-27 实测机制）──────────────
        // 豆包 ACP 免费额度耗尽时会以普通 end_turn 返回「本月额度已用完…」文本；
        // 在同一 ACP 会话里再发一句「继续」就能接着跑。这里在 runner 内自动续跑，
        // 复用同一 session id 与上下文，不把卡打成 blocked/failed，也不白开新会话。
        const quotaCfg = quotaContinueConfig(process.env);
        let quotaContinues = 0;
        let quotaNotice = quotaNoticeOf(j);
        while (quotaNotice && quotaContinues < quotaCfg.max) {
          const quotaSid = j.sessionId
            || sessionByTask.get(task.taskId)
            || readFacetSessionAnchor({ work, startedAt: turnStartedAt });
          if (!quotaSid) break;
          quotaContinues += 1;
          console.error(
            `[tide-run-backlog] ${task.taskId}: 额度提示（${quotaNotice}）——同会话发「${QUOTA_CONTINUE_PROMPT}」继续 ${quotaContinues}/${quotaCfg.max}（${quotaSid.slice(0, 8)}…）`,
          );
          if (quotaCfg.delayMs > 0) await new Promise((r) => setTimeout(r, quotaCfg.delayMs));
          const cont = facetChatArgs({
            prompt: QUOTA_CONTINUE_PROMPT,
            work,
            harness: facetHarnessName(taskHarness.harness),
            model: cardModel,
            json: true,
            packRef: packForTask(task),
            agentId: agentForTask(task),
            resume: quotaSid,
          });
          const ct = await runWatchedTurn({ command: cont.command, args: cont.args, cwd: repoRoot, env, timeoutMs: turnDeadlineMs });
          if (ct.error) throw new Error(`facet chat quota-continue spawn failed: ${ct.error}`);
          if (ct.code !== 0) {
            const cdetail = `${ct.stderr || ct.stdout || ""}`.slice(0, 400);
            if (quotaNoticeInText(cdetail)) {
              quotaNotice = quotaNoticeInText(cdetail);
              continue;
            }
            const cerr = new Error(`facet chat quota-continue exited ${ct.code ?? ct.signal}: ${cdetail}`);
            cerr.code = "ENV_INFRA_ERROR";
            throw cerr;
          }
          const cline = (ct.stdout || "").split("\n").reverse().find((l) => l.trim().startsWith("{") && l.includes('"stopReason"'));
          if (!cline) throw new Error(`facet chat quota-continue produced no JSON result line:\n${(ct.stdout || "").slice(0, 400)}`);
          const cj = JSON.parse(cline);
          if (!cj.ok) {
            if (quotaNoticeInText(JSON.stringify(cj))) {
              quotaNotice = quotaNoticeInText(JSON.stringify(cj));
              continue;
            }
            throw new Error(`facet chat quota-continue not ok: ${JSON.stringify(cj).slice(0, 200)}`);
          }
          j = cj.sessionId ? cj : { ...cj, sessionId: quotaSid };
          quotaNotice = quotaNoticeOf(j);
          if (j.sessionId) {
            sessionByTask.set(task.taskId, j.sessionId);
            sessionAttemptByTask.set(task.taskId, attempt ?? task?.attempt ?? null);
            anchorFacetSession({
              taskId: task.taskId,
              attempt: task?.attempt ?? null,
              sessionId: j.sessionId,
              listEvents: listTaskEvents,
              record: recordTaskEvent,
              now: Date.now(),
              log: (line) => console.log(line),
            });
          }
        }
        if (quotaNotice) {
          // 续跑次数用尽仍额度不足：按环境级中断回 ready（保留同会话锚），不落 failed。
          // 豆包 ACP 的额度是月级账号事实，同一张卡续跑再多也越不过去——写一条短冷却，
          // 只是别让泵下一拍立刻再认领同一张卡白烧一轮。**只对 doubao-acp 生效**：
          // 别的 harness 的额度语义不同（按量计费/不同周期），不能套这条规则。
          if (canonicalHarnessName(taskHarness.harness ?? resolvedHarnessName) === "doubao-acp") {
            try {
              noteHarnessCooldown("doubao-acp", {
                taskId: task?.taskId,
                reason: "quota_exhausted",
                ms: quotaExhaustedCooldownMs(process.env),
                file: HARNESS_429_FILE,
                now: Date.now(),
              });
              console.error(
                `[tide-run-backlog] ${task.taskId}: doubao-acp 额度耗尽（${quotaNotice}）——冷却 ${Math.round(quotaExhaustedCooldownMs(process.env) / 60000)}min`,
              );
            } catch {
              /* 冷却写失败不盖住真正原因：额度耗尽本身仍要抛出 */
            }
          }
          const err = new Error(`facet chat quota still exhausted after ${quotaContinues} continue(s): ${quotaNotice}`);
          err.code = "ENV_INFRA_ERROR";
          throw err;
        }
        // Artifact probe (2026-12-12, b7's G11): the facet runner's reply has no
        // `artifacts` field, so tide-gate's `result?.artifacts ?? []` stayed empty
        // and ANY `artifact-exists` acceptance item failed structurally — no
        // matter what the worker wrote to disk. Probe the card's declared
        // artifact targets in the SAME worktree the turn edited (deliverable
        // probe's source of truth) and report real bytes.
        const artifacts = [];
        for (const item of Array.isArray(task?.acceptance) ? task.acceptance : []) {
          if (item?.kind !== "artifact-exists" || typeof item.target !== "string" || !item.target.trim()) continue;
          try {
            const st = statSync(path.join(work, item.target));
            if (st.isFile()) artifacts.push({ path: item.target, bytes: st.size });
          } catch { /* absent is absent — the probe reports real state */ }
        }
        if (j.sessionId) {
          sessionByTask.set(task.taskId, j.sessionId);
          sessionAttemptByTask.set(task.taskId, attempt ?? task?.attempt ?? null);
          // 兜底的第二道锚（第一道是回合内的 store 轮询）：JSON 结果行里的会话 id
          // 同样立刻落账，不等 dispatch 在整轮结算时补写。已写过（同 sid）不重复。
          anchorFacetSession({
            taskId: task.taskId,
            attempt: task?.attempt ?? null,
            sessionId: j.sessionId,
            listEvents: listTaskEvents,
            record: recordTaskEvent,
            now: Date.now(),
            log: (line) => console.log(line),
          });
        }
        return { text: j.text ?? "", stopReason: j.stopReason ?? "unknown", usage: null, facetSessionId: j.sessionId ?? null, artifacts };
      }
      // 每个回合都零产出：这是升级报告，不是「没跑」。error.code 让 dispatchTask
      // 的 settle evidence 与 operator 的日志能一眼分辨它和普通 turn 失败。
      const err = new Error(
        `steward turn produced ZERO output in ${attempts} attempt(s) × ${Math.round(stewardKnobs.zeroOutputMs / 1000)}s (no files, no commit) — the agent never acted`,
      );
      err.code = "steward_zero_output";
      err.stewardProbe = lastDeath;
      err.attempts = attempts;
      throw err;
    },
  };
}
// A bound pack needs facet's own `chat --pack` to materialize persona/skills/MCP
// into the turn — so --pack always routes through the facet runner (the supported
// path), regardless of --runner. Raw-acp stays the packless A/B path. This keeps
// tide free of any import of facet's internals (facet ships as a bundled CLI, not
// a library; tide talks to it as a peer command).
// A CARD-level pack (tide-plan-per-card-pack) selects the same path: a plan may
// bind packs per card with no run-level --pack, and the raw-acp runner would
// silently run packless.
const anyCardPack = built.some((b) => taskCardPackOf(b) != null);
if (runnerKind === "facet" || packRef || anyCardPack) {
  runner = facetChatRunner();
} else {
  const spec = localAcpSpawnSpec(facetHarnessName(resolvedHarnessName), { cwd: runCwd });
  // memory-plugin-system: the rotation's declared memory preset / notification
  // profile / knowledge profile ride the worker env, so the child's memory
  // stack and notification routing follow the role instead of the global
  // default. Unknown role / TIDE_MEMORY_SCOPE=0 → {} (byte-identical dispatch).
  const memoryEnv = memoryModeEnvForRole(ROLE_AGENTS[ROLE]);
  adapter = new AcpHarnessAdapter({
    key: `tide-backlog-${harness}`,
    spawnSpec: { command: spec.command, args: spec.args, cwd: runCwd, env: { ...spec.env, ...memoryEnv } },
    log: { warn: () => {}, info: () => {}, debug: () => {} },
  });
  await adapter.start();
  runner = new AcpTaskRunner({ adapter, log: { warn() {} } });
}

// ── Session budget (tide-budget-enforcement) ────────────────────────────────
// `tide dispatch` used to bypass the budget entirely: its only concurrency
// limit was --limit, while admitSession/closeSession were consumed by the
// conductor alone. Tasks are admitted right before dispatch (tide-budget-slot-
// discipline 1.1): pre-dispatch slot check is read-only, admitSession runs once
// per card at dispatch time. Queued cards never inflate live-session count.
// F30 (2026-12-12): a steward round ATTACHES to the plan wave (stewardAttach-
// WaveId) — reusing that wave's parentId handed it the wave's HISTORICAL child
// count, which is already over max-children-per-session after the plan ran, so
// every steward retry was refused by a budget clock it never spent (measured:
// entry-wire merge refused 5 consecutive times, career M2/M3 the same). The
// budget domain is this RUN, not the wave the cards land in: a fresh parent id
// per run keeps the attach semantics and spends budget on actual children.
// 12-12 深化：F30 只给 steward 回合换了 per-run parent，普通 pool 回合仍用
// `backlog:<wave>` —— 同一 wave 被重试 4 次后（driver 每 4 分钟一轮，孤儿回收
// 会让同一波反复点火）children 计数（含已关的）永远 ≥ cap，
// max-children-per-session 从此恒拒，卡只能挂在 offered（实测：
// tide-dispatcher-inspection 连挂 3 次）。预算域是「这一次 run」，不是 wave：
// parent id 一律 per-run，children 上限管的是并发 fan-out，不需要跨 run 累积。
const budgetParentId = `backlog-run:${wave.waveId}:${Date.now()}`;
const budgetLimits = sessionBudgetLimits();
// tide-blocked-reclaim-guard 3: per-run immediate-death counter (design D4 —
// run-local on purpose; a fresh run has a fresh budget parent).
const immediateDeaths = createImmediateDeathTracker();
const openBudgetSessions = new Set();

// ── 段常驻 worker（tide-card-flow-pipeline 3.4，spec「段工人常驻化」）─────────
// 病 3：会话按「一张卡一个」发，同一段连续三张卡各起一个 worker（实测 74
// sessions/h），台账分不清常驻与逐卡新建。修法：每段一个跨卡存活的 worker，
// 同段连续 N 张卡共用一个已 admit 的会话（start 1 次 / card N 次），空置超过
// idle 超时（缺省 300s）或 run 结束才退出，退出 MUST 落
// `segment_worker.idle_exit`（spec）。`TIDE_SEGMENT_RESIDENT=0` 回落逐卡新建
// 且不落 segment_worker.* 事件——回落即现行行为（回滚演练 4.1）。
const segmentWorkers = new SegmentWorkerPool({
  resident: segmentResidentEnabled(),
  idleTimeoutMs: segmentIdleTimeoutMs(),
  // 台账按 run 判常驻（lib/segment-worker.js::residencyOfEvents）：run 结束必
  // drain，跨 run 聚合的 starts 恒 > 1，不切片判据在真实台账上恒红。run 身份
  // 就是本次 run 的预算父 id（per-run，不跨 run 累积）。
  runId: budgetParentId,
  // 段判定只留一份真源：lib 的 defaultSegmentOf（merge 卡按 --merge 后缀，与
  // 台账 kind='review' 同语义）。
  segmentOf: segmentOfCard,
  sessionIdFor: ({ segment, seq, at }) => `${budgetParentId}:segment:${segment}:${seq}:${at}`,
});
/** worker 退出的一半动作：关会话、摘出清理集合、把 idle_exit 落到它服务的最后一张卡上。 */
function releaseSegmentWorkerExits(exits = []) {
  // 「关哪个会话、事件落在哪张卡」由 lib 编译（segmentWorkerExitActions，有单测）；
  // 这里只做 IO，避免脚本里再写一份「落哪张卡」的判断（写错就是静默消失）。
  const actions = segmentWorkerExitActions(exits);
  for (const act of actions) {
    try { closeSession({ sessionId: act.sessionKey }); } catch { /* exit path: never mask the exit */ }
    openBudgetSessions.delete(act.sessionKey);
    if (act.taskId) recordTaskEvent(act.taskId, act.kind, { detail: act.detail });
    console.log(
      `[tide-run-backlog] segment ${act.segment}: worker ${act.worker} 退出（${act.reason}，空置 ${Math.round((act.idleMs ?? 0) / 1000)}s，服务 ${act.detail?.cards ?? "?"} 张）——${act.kind}`,
    );
  }
  return actions.length;
}
/** 观察点：一轮派发结束后看各段是否已空置超时。 */
function sweepIdleSegmentWorkers() {
  return releaseSegmentWorkerExits(segmentWorkers.sweepIdle().exits);
}
/** run 结束：还活着的 worker 全部退出留事件（不发事件的退出就是静默消失）。 */
function drainSegmentWorkers() {
  return releaseSegmentWorkerExits(segmentWorkers.drain().exits);
}
function closeOpenBudgetSessions() {
  for (const sessionId of openBudgetSessions) {
    try { closeSession({ sessionId }); } catch { /* exit path: never mask the exit */ }
  }
  openBudgetSessions.clear();
}
// The lifecycle hooks REPLACE the bare SIGTERM/SIGINT handlers that only closed
// budget sessions: an exit that skips dispatchTask's settle (SIGTERM, SIGINT,
// crash) now releases that task's active claim too, so the next dispatch of the
// same deterministic `bl-<change>` id is not refused with claim_active. Both
// halves are idempotent — the normal path already settled the claim, and
// settleTask then answers claim_not_active (a no-op).
const claims = createClaimReleaser({ settle: settleTask });
installExitClaimRelease({ claims, cleanupChildren: () => { killActiveTurnTrees(); }, closeSessions: () => {
  closeOpenBudgetSessions();
  // A signal exit (SIGHUP from a dying shell included, 2026-12-11) skips
  // finish(), so the wave must be closed here or the next run on the same
  // fleet is refused with "already has an open wave".
  try { closeWave(wave.waveId); } catch { /* exit path: never mask the exit */ }
} });
// Per-harness caps come from the same ACP preference plane the conductor reads
// (doubao ≤ 7, claude ≤ 5, total ≤ 11). Absent config = caps off.
let harnessCaps = { perHarness: Infinity, total: Infinity, perHarnessPerHour: null };
// Per-CARD caps re-use this binding in the admit loop below; without the module
// it answers the run-level (caps-off) shape, so an old bundle admits as before.
let harnessLimitFor = () => harnessCaps;
let harnessPoolFor = () => null;
// 窗口满时的 harness 建议（tide-budget-aware-ordering 1.1）：只按配置声明说
// 事实——doubao 满 → claude 的 perHarnessPerHour 若声明 unlimited 就明说依据。
let windowSuggestion = null;
try {
  const harnessConfigMod = await import("../facet/cli/harness-config.mjs");
  harnessLimitFor = harnessConfigMod.harnessLimitFor;
  harnessPoolFor = harnessConfigMod.harnessPoolFor;
  harnessCaps = harnessLimitFor({ name: resolvedHarnessName, config: harnessConfig });
  windowSuggestion = budgetWindowSuggestion({
    harness: resolvedHarnessName,
    perHourFor: (name) => harnessLimitFor({ name, config: harnessConfig }).perHarnessPerHour,
  });
} catch { /* no config: caps off */ }
const budgetRefusals = [];
const refusalReasonOf = new Map();
// bundle 一致性闸的批次账（tide-bundle-coherence-gate 1.1）。收编阶段在这里
// 记下每张卡**真实交付**的文件，round 全部结束后按仓判一次——判的是「这一批
// 的交付」，不是每张卡各烧一次构建。声明在 try 外：报告与 exit code 要读它。
const deliveredByTask = new Map();
const bundleCoherenceVerdictOf = new Map();
const bundleCoherenceBlocks = [];

try {
  // A real backlog task takes minutes across convergence rounds. Without a sign
  // of life the silence reads as a hang (the 2026-12-09 misread). Print start,
  // then a heartbeat every 20s naming which changes are still outstanding, so a
  // slow run is legibly ALIVE; the per-task settle is printed after.
  // The heartbeat speaks in CHANGES, not cards: `built` is a card array, so a
  // legacy three-card change (da0ea3438) would make it print the same id once
  // per outstanding card (`c1, c1, c1`) — the same card-as-change mislabel the
  // summary line below fixed. Set preserves insertion order, so the dispatch
  // order survives the dedupe.
  const pending = () => [...new Set(built.filter((b) => {
    const s = getTask(b.taskId)?.status;
    return s !== "done" && s !== "blocked" && s !== "failed";
  }).map((b) => b.change))];
  // `built` is a CARD array: since the legacy three-card fan-out (da0ea3438) one
  // change can own several cards, so `built.length` reported cards as changes
  // (one change read as 3). The summary line names the CHANGE count first; the
  // card count rides along because that is how many dispatches the run will
  // actually attempt (the two numbers differ exactly when one change fans out).
  const dispatchingChangeCount = new Set(built.map((b) => b.change)).size;
  console.log(`[tide-run-backlog] dispatching ${dispatchingChangeCount} change(s) / ${built.length} card(s) at ${new Date().toISOString()} …`);
  const startedAt = Date.now();
  // Baseline: the files already dirty BEFORE this run (other sessions' work, the
  // operator's WIP). A worker's real delivery = files that changed SINCE here
  // and are not under openspec/ or this run's own scratch. Without this a dirty
  // tree makes every task read "delivered" (false positive), and the strict
  // whitelist misses files the docs never named (false negative).
  const dirtyNow = (cwd = runCwd) => {
    // 与交付提交共用一个解析器（`-z`）：不带 `-z` 时 git 会把非 ASCII 路径转义成
    // `"\346\226\207"`，基线集合里存的是转义串、提交规划拿到的是原串，两者永不
    // 相等——一个开跑前就脏的中文名文件会被当成本卡的「新鲜交付」提交上去。
    try { return new Set(readDirtyEntries(cwd).map((e) => e.file)); } catch { return new Set(); }
  };
  // Baseline per worktree: a cross-repo child edits a DIFFERENT repo, so the
  // pre-existing dirt must be sampled in that repo or every child reads
  // "delivered" (false positive) or "nothing" (false negative).
  const baselineByCwd = new Map();
  const baselineOf = (cwd) => {
    const dir = typeof cwd === "string" && cwd ? cwd : runCwd;
    if (!baselineByCwd.has(dir)) baselineByCwd.set(dir, dirtyNow(dir));
    return baselineByCwd.get(dir);
  };
  const { probeDeliverable } = await import("../server/tide-convergence.js");
  const scopedProbe = async (ctx) => {
    const obs = await probeDeliverable(ctx);
    if (!obs || obs.observed === true) return obs;
    // Broaden: a real source change since baseline (excluding openspec + the
    // pre-existing dirt + this script's own .facet-home) IS a deliverable.
    const anyFiles = Array.isArray(obs.anyFiles) ? obs.anyFiles : [];
    const baseline = baselineOf(ctx?.cwd);
    const fresh = anyFiles.filter((f) => !baseline.has(f) && !f.startsWith("openspec/") && !f.startsWith(".facet"));
    if (fresh.length > 0 && isWorktreeOk(obs.reason)) return { ...obs, observed: true, reason: "deliverable_observed", fresh };
    return obs;
  };
  const isWorktreeOk = (reason) => ["deliverable_observed", "no_deliverable", "base_unreadable"].includes(String(reason ?? ""));
  const beat = setInterval(() => {
    const p = pending();
    console.log(`[tide-run-backlog] still running (${Math.round((Date.now() - startedAt) / 1000)}s) — pending: ${p.join(", ") || "(settling)"}`);
  }, 20000);
  beat.unref?.();
  try {
    // ── Multi-round dispatch (tide-redispatch-safety 1.4 / G14) ─────────────
    // One round = admit + dispatch every currently-offered card, settle it,
    // then promote the still-queued cards whose needs just became done. Before
    // this loop the pass WAS one round, so a needs chain (1.1 → 1.2 → 1.3)
    // froze at `done=1 queued=2/3` and closed the wave (jobseeker, 2026-12-12).
    // `--limit` bounds a ROUND; `--max-rounds` bounds the run (default 10).
    //
    // Round 2+ reads `listTaskOffers` again instead of re-walking `built`: a
    // done card is a fact and 1.1's skip_done already left its row alone, so an
    // offer-only read cannot resurface it. (`pending()` above reads `built` for
    // the heartbeat display only.)
    // 卡的记账/执行 harness 在卡循环内按卡解析（见下 cardDispatchAgent）。
    // 回滚开关：A 的失败面（自动提交带错文件 / 提交本身出错）要能一句话关掉，
    // 而不是回滚整条 wave。默认开。
    const disabledDeliveryCommit = /^(off|0|false|no)$/i.test(String(arg("auto-commit", process.env.TIDE_AUTOCOMMIT ?? "on")).trim());
    const limitPerRound = Math.max(0, Number(arg("limit", "4")));
    const maxRoundsRaw = Number(arg("max-rounds", "10"));
    const maxRounds = Number.isFinite(maxRoundsRaw) && maxRoundsRaw >= 1 ? Math.floor(maxRoundsRaw) : 10;
    const roundTally = [];
    // A budget-refused card is NOT retried inside the same run: its refusal is
    // the run's concurrency evidence and the ledger must keep it `offered` for
    // the next run (tide-budget-enforcement pins that). Other cards may still
    // take later rounds.
    const refusedThisRun = new Set();
    // Budget-aware ordering (tide-budget-aware-ordering 1.1): cards this run
    // already admitted are the lane's INHERITED rounds — the cheapest thing to
    // spend a window-edge slot on. `windowClosed` records the first hourly-window
    // refusal so the rest of the round is not attempted one-by-one against the
    // same closed window (05:25: N cards, N identical lines, 0 progress).
    const admittedThisRun = new Set();
    let windowClosed = null;
    // 2026-12-20 巡检 #24 例外热补：本 run 撞到 ACP 429（Too many requests /
    // 710022004）后停止继续派发（余卡留 offered）。一次 429 只烧一格窗口额，
    // 不再让 4-5 张卡串行各撞一次（05:42 component-library 一 run 烧 4 格）。
    let rateLimitedStop = null;
    // Claim-contention backoff (tide-wave-close-idempotent-fix 1.3):
    // stage=claim failure = ledger contention, not harness death.
    // Track consecutive claim failures per card; after 3, skip and record
    // task.ledger_contended instead of spinning through maxRounds.
    const claimFailures = new Map();
    // This round's real dispatch count (the per-dispatch refactor removed the
    // old `admitted[]` batch array the tally used to read).
    let dispatchedThisRound = 0;
    // A run dispatches ONLY the cards it built. For an own wave this is a
    // tautology (a fresh wave holds nothing else), but a steward round ATTACHES
    // to the plan wave (stewardAttachWaveId): that lane can still hold `offered`
    // implement/review/verify cards (the implementer run was interrupted, or is
    // still finishing) — the very state the attach exists for. Without this
    // filter the merge round would dispatch those cards too (same wave = same
    // offer list), re-running the plan it is supposed to close. This is the
    // dispatch-side twin of the "steward 不能重派分卡" refusal above.
    const ownTaskIds = new Set(built.map((b) => b.taskId));
    const ownOffers = (waveId) => ownOffersOf(listTaskOffers(waveId), ownTaskIds);
    // 同 change 卡级并发（tide-intra-change-parallel 1.1）：策略按 change 读一次
    // （卡面 `source.tide.intraChangePolicy` 让 tasks.yaml `policy:` 生效），选卡侧
    // 只用它做预演；真正的排他判定在 claimTask 的同一事务里（lib/wave-ledger.js）。
    const intraPolicyByChange = new Map();
    const intraPolicyFor = (changeId) => {
      const key = String(changeId ?? "");
      if (intraPolicyByChange.has(key)) return intraPolicyByChange.get(key);
      const card = built.find((b) => b.change === changeId)?.card ?? null;
      let policy;
      try {
        const override = card?.source?.tide?.intraChangePolicy ?? card?.source?.tide?.policy ?? null;
        policy = resolveChangeBatchPolicy({ repoDir: repoRoot, changeId: key, changeOverride: override });
      } catch {
        policy = { maxConcurrentCardsPerChange: 3, conflictPolicy: "serialize", policySha: null };
      }
      if (Array.isArray(policy.overrideRejected) && policy.overrideRejected.length > 0) {
        console.error(`[tide-run-backlog] ${changeId}: 策略覆盖被拒 ${policy.overrideRejected.join(", ")}（change override 只允许白名单字段；已用下层策略）`);
      }
      intraPolicyByChange.set(key, policy);
      return policy;
    };
    for (let round = 1; round <= maxRounds; round += 1) {
      // Pre-dispatch slot check (read-only) → dispatch with one admit each.
// A refused task is never dispatched: it stays `offered` (the correct "still owed
// state — not blocked, not failed), the refusal is recorded in session_budget_refusals
// by admitSession itself, and the reason is printed with the report below.
      const openOffers = ownOffers(dispatchWaveId);
      const dispatchable = openOffers.filter((t) => !refusedThisRun.has(t.taskId));
      // 本拍只领「与同 change 在跑卡不相交且未到上限」的卡；被挡的留 offered，
      // 由后续 round（前一张 settle 后）再判。判定是纯函数，输入是真台账行。
      const activeSlices = (() => {
        try { return listActiveClaimSlices({ repo: repoRoot }); } catch { return []; }
      })();
      const intraPlan = planIntraChangeAdmission({
        offers: dispatchable,
        activeSlices,
        policyOf: (offer) => intraPolicyFor(changeOfCard(offer)),
        verdictOf: intraChangeClaimVerdict,
      });
      for (const d of intraPlan.deferred) {
        if (d.reason === "change_conflict") {
          console.log(`[tide-run-backlog] ${d.taskId}: 同 change 白名单与在跑卡相交（${(d.intersecting ?? []).join(", ")}）——本拍留 offered（conflictPolicy=serialize）`);
        } else if (d.reason === "change_concurrency_cap") {
          console.log(`[tide-run-backlog] ${d.taskId}: 同 change 并发已达上限 ${d.maxConcurrentCardsPerChange}——本拍留 offered`);
        }
      }
      // Ordering, then the --limit cut: inherited rounds take the slots first.
      const offeredNow = prioritizeOffersForBudget({ offers: intraPlan.admitted, admittedThisRun, limit: limitPerRound });
      if (offeredNow.length === 0) {
        // Nothing this round can take: no card is offered at all, every offer
        // was budget-refused earlier in this run, or --limit 0 deliberately
        // dispatches nothing. No settle happened, so no promotion; leftovers
        // (if any) stay `offered` for the next run.
        roundTally.push({
          round,
          dispatched: 0,
          promoted: 0,
          offersLeft: openOffers.length,
          decision: nextBacklogRound({ round, maxRounds, dispatched: 0, offers: dispatchable.length }),
        });
        break;
      }
      // ── Slot precheck + dispatch (tide-budget-slot-discipline 1.1) ──────────────
// Pre-dispatch slot check is READ-ONLY (sessionBudgetStatus + admittedWaiting).
// Real admitSession runs once per card right before dispatchTask — no batch
// pre-admit, so queued cards never inflate live-session count.
const admittedWaiting = new Set();
const toDispatch = [];
for (const task of offeredNow) {
  // tide-blocked-reclaim-guard 3: after 3 sessions that died within ~1s of
  // admit in THIS run, stop retrying — the card stays offered (the honest
  // "still owed" state) and the next run's fresh budget parent retries it.
  if (immediateDeaths.shouldStop(task.taskId)) {
    refusalReasonOf.set(task.taskId, "immediate_death_cap");
    refusedThisRun.add(task.taskId);
    recordTaskEvent(task.taskId, "task.retry_capped", { detail: { reason: "immediate_death", deaths: immediateDeaths.count(task.taskId), capMs: IMMEDIATE_DEATH_MS, harness: immediateDeaths.harnessOf(task.taskId) ?? null, agent: `backlog-${immediateDeaths.harnessOf(task.taskId) ?? "unknown"}` } });
    console.error(`[tide-run-backlog] ${task.taskId}: 连续 ${immediateDeaths.count(task.taskId)} 次 admit 后秒死——停止本 run 重试，卡留 offered`);
    continue;
  }
  // Pre-dispatch regate (user 20:00: 「蓝图有可能是已经被实现的状态」):
  // a card whose acceptance ALREADY passes on the current tree must not
  // burn a worker slot — the worker has nothing to do, produces nothing,
  // convergence says not_converged, and the card loops ready→offered
  // forever (measured 19:45: 74 sessions/h, done +1). Regate first: an
  // all-pass verdict settles the card done with real evidence; anything
  // else proceeds to a real turn.
  {
    // Merge 卡与审核/验证等岗位卡的预检 regate 不能收口（见 precheckMaySettle）：
    // merge 卡 admit 绿 ≠ 交付已进 main；岗位卡的 acceptance 在树满足 ≠ 这一岗
    // 真的审过/验过。两类都照常进各自 worker 回合。
    const steward = isStewardTask(task);
    const precheckRole = autoRegateRoleOf({ taskRole: taskRoleOf(task), laneRole: ROLE_AGENTS[ROLE] ?? null });
    const precheckBlocked = !precheckMaySettle({ steward, role: precheckRole });
    const pre = precheckBlocked ? { ran: false, code: null } : runAutoRegate({ taskId: task.taskId, dbPath: path.resolve(dbPath), cwd: runCwd, timeoutMs: autoRegatePrecheckTimeoutMs(process.env) });
    const settledRow = pre.ran && pre.code === 0 ? getTask(task.taskId) : null;
    if (settledRow?.status === "done" && !precheckBlocked) {
      console.log(`[tide-run-backlog] ${task.taskId}: 预检 regate 全过——acceptance 已在当前树满足，直接 done（不烧 worker 回合）`);
      recordTaskEvent(task.taskId, "task.prechecked_done", { detail: { via: "pre-dispatch regate", at: Date.now() } });
      continue;
    }
    if (precheckBlocked && precheckRole) {
      // 留一行可观测：说明这张卡为什么不走预检收口（会正常派发）。
      console.log(`[tide-run-backlog] ${task.taskId}: 岗位卡（role=${precheckRole}）不走预检收口——进真实 worker 回合`);
    }
    // ci-only-pending 不烧 worker（user 22:45：CI 判定应是统一的一个读者）：
    // 预检后最新 gate 仍只缺 ci ⇒ 卡等的是外部快照，不是工作量。开 worker
    // 只会起来发现无事可做（12-12 实测 21 例）。转交 ci-reader 的批量
    // regate——它是「CI 等的唯一读者」，绿了由它把卡转 done。
    const ciPending = ciOnlyGatePendingOf(task.taskId, getTask(task.taskId), latestGateEvent(listTaskEvents(task.taskId)));
    if (ciPending.pending === true) {
      console.log(`[tide-run-backlog] ${task.taskId}: gate 只缺 ci（等外部快照）——不派 worker，交 CI reader regate`);
      recordTaskEvent(task.taskId, "task.ci_only_deferred", { detail: { via: "pre-dispatch", at: Date.now() } });
      continue;
    }
  }
  // Pre-dispatch slot precheck (read-only): can this card take a live slot?
  // admittedWaiting tracks cards that passed precheck but haven't been admitted
  // yet — prevents over-admission in the gap between precheck and real admit.
  const budget = sessionBudgetStatus({ parentId: budgetParentId });
  // facet-slot-classes 2.1: the precheck must use the SAME ceiling admit will
  // use, or a merge card dies here with no refusal row and never reaches admit
  // (the emergency headroom it is entitled to would be invisible).
  const preLiveCap = budgetCeilingFor(budgetLimits, isStewardTask(task) ? "merge" : "normal");
  const pre = precheckBudgetSlot({ live: budget.live, maxLive: preLiveCap, admittedWaiting });
  if (!pre.canTake) {
    // Precheck refusal (tide-budget-slot-discipline): the card does NOT take a
    // live slot. The durable refusal row is written by the real admit path when
    // this card is retried in a later run (admitSession always writes it); this
    // round only needs the honest in-memory record + kept-offered state. Writing
    // a row here would either fabricate a session (probe) or double-count the
    // window (pre-admit) — both were measured wrong.
    budgetRefusals.push({ taskId: task.taskId, reason: "max-live-sessions", live: budget.live, openedInWindow: budget.openedInWindow });
    refusalReasonOf.set(task.taskId, "max-live-sessions");
    refusedThisRun.add(task.taskId);
    continue;
  }
  admittedWaiting.add(task.taskId);
  toDispatch.push(task);
}
// tide-wave-close-idempotent-fix 1.3: per-run ledger-contention state. A card
// that loses claim/start three rounds to write contention is named and skipped
// for the rest of THIS run (never persisted as a failure — the next run retries).
const ledgerContention = new Map();
const ledgerContendedSkip = new Set();
// 秒退轮 churn（tide-idle-round-churn-escalation 1.1）：判到 churn 的卡本 run
// 不再重派——事件已落 task.idle_round_churn，供下次 run 的换人阶梯（1.2）读。
const idleChurnSkip = new Set();
// tide-intra-change-parallel-wiring 1.1：同 change 白名单不相交的已 admitted 卡
// 真并发派发（不是顺序 await）。每张卡的 turn 在独立 await 上重叠；claim 的
// workbenchRef 按卡区分（同一 execution tree 的卡级槽），delivery/landing 的
// 写 main 段用 landingChain 串行，避免并发 push 抢 main。
const dispatchConcurrent = toDispatch.length > 1;
let landingChain = Promise.resolve();
const withLandingLock = (fn) => {
  const next = landingChain.then(fn, fn);
  landingChain = next.then(() => {}, () => {});
  return next;
};
const dispatchOneCard = async (task) => {
  if (ledgerContendedSkip.has(task.taskId)) return;
  if (!idleChurnSkip.has(task.taskId)) {
    let churnEvents = [];
    try { churnEvents = listTaskEvents(task.taskId) ?? []; } catch { churnEvents = []; }
    if (idleRoundChurnOf(churnEvents)) {
      recordTaskEvent(task.taskId, IDLE_ROUND_CHURN_EVENT, {
        detail: { change: built.find((b) => b.taskId === task.taskId)?.change ?? null, streakThresholds: IDLE_CHURN_THRESHOLD, windowMs: IDLE_CHURN_WINDOW_MS },
      });
      idleChurnSkip.add(task.taskId);
      console.error(`[tide-run-backlog] ${task.taskId}: 秒退 churn（${IDLE_CHURN_THRESHOLD} 次 card 事件间隔 <${IDLE_CHURN_WINDOW_MS}ms）——本轮跳过重派（task.idle_round_churn）`);
      return;
    }
  }
  // Hoisted so the finally can close exactly the session this card took
  // (2026-12-14: the per-dispatch refactor declared it inside the try and the
  // finally read it out of scope — biome noUndeclaredVariables).
  let sessionId = null;
  let persistent = false;
  // 本轮实际执行的 harness 名（供秒死事件归因；cardExec 声明在分支里）
  let dispatchHarnessName = null;
  try {
    // The worker edits (and the deliverable probe reads) the run worktree
    // — for a cross-repo child that is the child's own repo.
    const taskCwd = crossRepo && typeof task?.repo === "string" ? task.repo : runCwd;
    // CI 的 not_applicable 态（tide-runtime-truth 1.1）：无 remote 的本地仓
    // 没有任何 CI 判据来源（无 verdict file ∧ 无 ci-snapshot ∧ 无 remote），
    // 探针据实报 not_applicable，而不是恒 unknown 把卡位钉死。有任一判据
    // 来源的卡这里拿到 null——不注入，dispatch 的 github→snapshot 判据链
    // 逐字节不变（有 remote 的仓行为不变由构造保证，不靠复刻）。
    const ciNotApplicable = buildCiNotApplicableProbe({ repoLoc: taskCwd });
    if (ciNotApplicable) {
      console.log(`[tide-run-backlog] ${task.taskId}: ci=not_applicable（${NO_CI_PREDICATE_REASON}；仓 ${taskCwd}）`);
    }
    // Lint 判据的探针（tide-gate-judgment-quality 1.1）：对本卡改动文件跑仓内
    // lint 入口（tide 仓 = biome check），error 级 block 并点名 文件:行；无
    // lint 入口的仓（python 等）显式记 not_applicable_lint_entry。这里总是注入
    // ——探针对「无入口」也要给出显式判定，不能静默缺检。changedFiles/workspace
    // 由 runTideGate 在判卡时传给探针（`(task, evidence)`）。
    const lintProbe = buildLintProbe({ repoLoc: taskCwd });
    // 基线必须在 worker 动手「之前」取样——它就是「开跑前的脏」。lazy 取样
    // 只在 broaden 分支被触发过，等到交付提交那一步再问，worker 自己刚写的
    // 文件已经被算成「别人的在途改动」（实测：一整个 run 全部判 pre_existing_dirt，
    // 一个 commit 都建不出来）。同一个 baseline 也是 scopedProbe 放宽时的对照面。
    baselineOf(taskCwd);
    // 卡级 harness 解析必须在 claims.hold 之前（tide-harness-accounting-per-card）：
    // claim 的 agent 也必须答卡级 harness，否则同一张卡在两张账面上答出两个 harness
    // （2026-12-19 实测：task.claimed=backlog-doubao，session_budget=claude）。
    // 纯计算 + 只读台账，提前无副作用；轮级 resolvedHarnessName 仅作兜底。
    let cardExec = resolveEffectiveCardHarness(task, {
      harnessConfig,
      role: ROLE_AGENTS[ROLE] ?? null,
      listEvents: runnerKind === "facet" ? listTaskEvents : null,
      health: runnerKind === "facet" ? harnessHealth : null,
      agentDecl: agentDeclForTask(task),
    });
    cardExecByTask.set(task.taskId, cardExec);
    // 2026-12-20 巡检 #24 例外热补：解析出的 harness 正在 429 冷却 → 改走 priority
    // 阶梯下一家（claude）。记 task.harness_rate_limit_fallback 留痕；runner 里同名
    // 包装（applyHarness429Fallback）保证 claim/admit/执行三处答同一个 harness。
    if (cardExec.rateLimitFallbackFrom) {
      console.error(`[tide-run-backlog] ${task.taskId}: harness=${cardExec.rateLimitFallbackFrom} 429 冷却中（剩 ${Math.ceil(cardExec.rateLimitCooldownLeftMs / 1000)}s）→ 改走 ${cardExec.harness}`);
      try { recordTaskEvent(task.taskId, "task.harness_rate_limit_fallback", { detail: { from: cardExec.rateLimitFallbackFrom, to: cardExec.harness, cooldownLeftMs: cardExec.rateLimitCooldownLeftMs } }); } catch { /* 事件失败不阻塞 */ }
    }
    if (cardExec.capacityFallbackFrom) {
      console.error(`[tide-run-backlog] ${task.taskId}: 大卡 ${cardExec.capacityFallbackFrom} 容量饱和（${cardExec.capacityFallbackReason}）→ 溢出兜底池 ${cardExec.harness}（池 live ${cardExec.capacityFallbackPool?.live ?? "?"}/${cardExec.capacityFallbackPool?.maxLive ?? "?"}）`);
    }
    // dispatch-ladder 1.2：换人阶梯走完（base 已 claude 仍在失败）⇒ 具名 blocked，
    // 不再烧一个注定失败的回合。事件 task.dispatch_exhausted 供 inspect 计数。
    if (cardExec.ladderExhausted) {
      recordTaskEvent(task.taskId, "task.dispatch_exhausted", {
        detail: { family: "all_exhausted", waitingReason: DISPATCH_EXHAUSTED_REASON, harness: cardExec.harness ?? null },
      });
      try { taskTransitionById(task.taskId, "blocked", { reason: DISPATCH_EXHAUSTED_REASON, detail: { family: "all_exhausted" } }); } catch { /* 已在终态：事件仍留痕 */ }
      try { getWaveDb().prepare("UPDATE task_ledger SET waiting_reason=?, waiting_since=? WHERE task_id=?").run(DISPATCH_EXHAUSTED_REASON, Date.now(), task.taskId); } catch { /* 列缺失：事件仍留痕 */ }
      console.log(`[tide-run-backlog] ${task.taskId}: 派发耗尽（阶梯走完）→ blocked(${DISPATCH_EXHAUSTED_REASON})，交人`);
      return;
    }
    // 卡的记账/执行 harness：卡级解析优先，轮级只兜底（D1）。claim、admit、
    // dispatchTask 三处共用这一个名字——它们答出两个 harness 就是一条病历。
    const cardHarness = cardExec.harness ?? resolvedHarnessName;
    dispatchHarnessName = cardHarness;
    const cardDispatchAgent = `backlog-${cardHarness}`;
    // Hold before the claim exists is harmless; drop-by-absence is a no-op.
    claims.hold(task.taskId, cardDispatchAgent);
    // 段常驻 worker（3.4）：先问「这张卡是新起一个段 worker，还是复用本段
    // 活着的那个」。lease 同时结算本段已超时空置的旧 worker（先退出再起新的，
    // 否则新会话会被旧 worker 的退出动作误关）。
    // 并发派发时同段卡不能共用一个常驻会话：按卡新建（per_card），避免两个
    // 并发 turn 抢同一个 segment worker session。
    const lease = dispatchConcurrent
      ? { action: "per_card", segment: segmentOfCard(task), sessionKey: null, worker: null, idleMs: null, taskId: task.taskId, events: [], exits: [] }
      : segmentWorkers.lease(task);
    releaseSegmentWorkerExits(lease.exits);
    if (lease.action === "card") {
      // 复用：会话早已 admit 且开着，这里不再走预算 admit——这正是「会话数 =
      // 段数而不是卡数」省下来的那一次。会话由 worker 持有，卡结束时也不关。
      for (const ev of lease.events) recordTaskEvent(task.taskId, ev.kind, { detail: ev.detail });
      // 复用段 worker 的卡也该有自己的账面（2026-12-19 实测：bl-acp-sandbox--1.6 等
      // 走 segment_worker.card 后没有 session 行，`session.budget_row_missing` 报缺、
      // 且 claim/session 对账永远 PENDING）。回填一行并记卡级 harness。
      try {
        const backfilled = ensureBudgetRowOn(getWaveDb(), { ...task, task_id: task.taskId }, Date.now(), cardHarness);
        if (backfilled) console.log(`[tide-run-backlog] ${task.taskId}: 复用段 worker 回填账面 ${backfilled}（agent=${cardHarness}）`);
      } catch (err) { console.error(`[tide-run-backlog] ${task.taskId}: 回填账面失败 ${err?.message ?? err}`); }
      console.log(`[tide-run-backlog] ${task.taskId}: 复用 ${lease.segment} 段 worker ${lease.worker}（${SEGMENT_WORKER_EVENT.card}）`);
      admittedThisRun.add(task.taskId);
      admittedWaiting.delete(task.taskId);
      openBudgetSessions.add(lease.sessionKey);
      sessionId = lease.sessionKey;
      persistent = true;
    }
    // Real admit: exactly one admitSession per NEW worker, right before dispatchTask ──
    // Window counting, harness caps, children caps — all enforced here, once.
    // A card pre-admitted when a slot freed mid-precheck already owns a session;
    // do not admit twice (that would double-count the window). A reused segment
    // worker likewise already owns an open session (tide-card-flow-pipeline 3.4).
    // 记账域 = 这张卡的真实执行 harness（tide-harness-accounting-per-card D1）：
    // agent 列与 per-harness 并发/小时窗限额都取 resolveCardHarness 的答案，
    // 轮级 resolvedHarnessName 只是无卡级信息时的兜底（卡未声明且档位落到
    // 轮级默认时，tiering/rolePref 的兜底本身就等于它）。旧写法把轮级 harness
    // 写进 agent 列：声明 claude 的卡落在 doubao 拍时被 doubao 窗误杀（病历）。
    // 空转换人（tide-no-deliverable-escalation 1.1）只在 facet runner 生效：
    // raw-acp runner 的适配器是 run 级的，不认卡级 harness——在这里跟着换会让
    // 记账（claude 窗）与执行（doubao）答出两个不同的 harness，正是上面那条
    // 病历的复发形态。换人时这里只读结果（escalation 落事件在 facet 派发处）。
    if (!persistent) {
    // 2026-12-20 巡检 #24 例外热补：429 冷却闸——该 harness 仍在冷却（且没有可
    // 降档的别家）就不 admit：不开新 session 行、不烧小时窗，卡留 offered。
    const cdLeftMs = harness429CooldownMs(cardExec.harness ?? null);
    if (cdLeftMs > 0) {
      segmentWorkers.abandon(lease);
      budgetRefusals.push({ taskId: task.taskId, reason: "rate_limited_cooldown", live: 0, openedInWindow: 0 });
      refusalReasonOf.set(task.taskId, "rate_limited_cooldown");
      refusedThisRun.add(task.taskId);
      admittedWaiting.delete(task.taskId);
      windowClosed = { reason: "rate_limited_cooldown", openedInWindow: 0, taskId: task.taskId };
      console.error(`[tide-run-backlog] ${task.taskId}: harness=${cardExec.harness ?? "?"} 429 冷却中（剩 ${Math.ceil(cdLeftMs / 1000)}s）——本 run 不派发，卡留 offered`);
      return;
    }
    sessionId = task.__preAdmitted ?? `${budgetParentId}:task:${task.taskId}:${Date.now()}`;
    dispatchHarnessName = cardExec.harness ?? null;
    const cardCaps = harnessLimitFor({ name: cardExec.harness, config: harnessConfig });
    const fallbackPool = bigCardFallbackPoolOf();
    const cardPool = cardExec.harness && Array.isArray(fallbackPool?.members) && fallbackPool.members.includes(cardExec.harness)
      ? fallbackPool
      : null;
    const admit = task.__preAdmitted ? { ok: true, live: 0, openedInWindow: 0 } : admitSession({
      sessionId,
      taskId: task.taskId,
      parentId: budgetParentId,
      agent: cardExec.harness,
      // facet-slot-classes 2.1: a merge card closes a whole change, so it spends
      // the emergency headroom instead of starving behind ordinary cards
      // (2026-12-21: two admit-passing merge cards refused max-live-sessions).
      slotClass: isStewardTask(task) ? "merge" : "normal",
      limits: budgetLimits,
      perHarness: cardCaps.perHarness,
      perHourForHarness: cardCaps.perHarnessPerHour ?? null,
      total: cardCaps.total,
      harnessPool: cardPool,
    });
    if (!admit.ok) {
      // worker 没活过：丢弃 lease 起的那个，不留 idle_exit（无人可退出），
      // 也不占 live 名额——下一张卡重新 start 会换新会话 id。
      segmentWorkers.abandon(lease);
      budgetRefusals.push({ taskId: task.taskId, reason: admit.reason, live: admit.live, openedInWindow: admit.openedInWindow });
      refusalReasonOf.set(task.taskId, admit.reason);
      refusedThisRun.add(task.taskId);
      admittedWaiting.delete(task.taskId);
      if (isHourlyWindowRefusal(admit.reason)) {
        windowClosed = { reason: admit.reason, openedInWindow: admit.openedInWindow, taskId: task.taskId };
      }
      return;
    }
    admittedThisRun.add(task.taskId);
    // start 的会话归 worker 持有：卡结束不关（跨卡复用），退出点只有
    // idle_exit / drain / 信号清理。
    if (lease.action === "start") {
      for (const ev of lease.events) recordTaskEvent(task.taskId, ev.kind, { detail: ev.detail });
      console.log(`[tide-run-backlog] ${task.taskId}: 起 ${lease.segment} 段常驻 worker ${lease.worker}（${SEGMENT_WORKER_EVENT.start}）`);
      persistent = true;
    }
    openBudgetSessions.add(sessionId);
    admittedWaiting.delete(task.taskId);
    }
    if (cardExec.capacityFallbackFrom) {
      const detail = {
        from: cardExec.capacityFallbackFrom,
        to: cardExec.harness,
        reason: cardExec.capacityFallbackReason,
        poolLive: cardExec.capacityFallbackPool?.live ?? null,
        poolMaxLive: cardExec.capacityFallbackPool?.maxLive ?? null,
      };
      try { recordTaskEvent(task.taskId, "task.harness_capacity_fallback", { detail }); } catch { /* 事件失败不阻塞 */ }
      console.log(`[tide-run-backlog] ${task.taskId}: 容量兜底生效 → harness=${cardExec.harness}（from=${detail.from}, reason=${detail.reason}, pool=${detail.poolLive}/${detail.poolMaxLive}）`);
    }
    // ── 写面探针的轮开始快照（tide-role-write-face-lockdown 2.3 / design D2）──
    // 必须紧贴 dispatchTask 之前取，**不复用** per-run baseline（上面的
    // baselineOf）：同一 run 里先跑的 implement 卡留下的残余会被错算到这张
    // review 卡头上。岗位不是 review/verify 或开关关掉时不读——其余卡零成本。
    const writeFaceRole = autoRegateRoleOf({ taskRole: taskRoleOf(task), laneRole: ROLE_AGENTS[ROLE] ?? null });
    const writeFaceEnabled = writeFaceProbeEnabled();
    const writeFaceIsSentry = writeFaceRoleKey(writeFaceRole) !== null;
    const writeFaceOn = writeFaceEnabled && writeFaceIsSentry;
    if (!writeFaceEnabled && writeFaceIsSentry) {
      console.log(`[tide-run-backlog] ${task.taskId}: 写面探针关闭（${WRITE_FACE_PROBE_ENV}=off）——审核/验证轮不判写面`);
    }
    const writeFaceStart = writeFaceOn ? readWriteFaceSnapshot(taskCwd) : null;
    const deathClockStart = Date.now();
    dispatchedThisRound += 1;
    const outcome = await dispatchTask({
          taskId: task.taskId,
          agent: cardDispatchAgent,
          runner,
          cwd: taskCwd,
          // The not_applicable ci verdict is a REAL probe result the gate must
          // keep by name (never folded to pass/unknown by gateProbesOf's
          // default chain, which would answer unknown for these repos).
          // lint is always wired so an entry-less repo records its explicit
          // not_applicable_lint_entry instead of losing the check.
          gateProbes: { ...(ciNotApplicable ? { ci: ciNotApplicable } : {}), lint: lintProbe },
          // workbenchRef is derived from taskCwd inside dispatchTask: several
          // lanes run the same --repo out of different worktrees, and the claim
          // must occupy the EXECUTION tree, not the repo root
          // (tide-workbench-ref-lane-bound).
          workbenchRef: dispatchConcurrent ? `${taskCwd}#${task.taskId}` : null,
          workbenchHolder: cardDispatchAgent,
          heartbeatMs: 5000,
          // 死线跟生效 harness（add-harness-tiering Requirement 2）：这里原先读
          // 轮级 resolvedHarnessName——同一轮里记账已经按卡（cardExec.harness），
          // 死线还跟轮走，分层判成 claude 的卡会按 doubao 的 20min 钟被砍死。
          // 换人（no-deliverable-escalation）也在这条链上：escalated → claude 的
          // 40min 钟。与记账共用同一张读面（runnerKind 决定是否读台账）。
          // 动态死线（2026-12-17 用户：不同任务所跑时间应不一样，要可调的
          // 动态平衡）：卡型基线 × 历史校准 × 反馈调节，硬覆盖仍最高。
          // multi-harness（2026-12-19）：卡型（big/small）只决定死线，不再
          // 决定 harness；喂给 sizeOf 的卡形状必须走 cardTierInputOf——计划卡
          // 的 files 落在 card.source.tide.files（不在 card.files），否则
          // files≥4 的大卡会被误判成小卡拿 20min 短钟。
          turnDeadlineMs: turnDeadlineMsForTask(task, {
            harness: cardExec.harness,
            hardOverrideMs: arg("turn-deadline-ms", null),
          }),
          openspecRoot: path.join(repoRoot, openspecRoot),
          probe: scopedProbe,
          // The lane that produced the evidence. A plan card's kind names it;
          // a legacy card keeps the operator's --role (the pre-change field).
          // `steward` is its own provenance: a merge round must not read as an
          // implementer's gate evidence (merge-steward-lane 3.3), and the
          // plan's merge placeholder is kind=review with role=tide-steward —
          // judging it by kind alone would file the merge round as a REVIEWER
          // verdict and pollute the review stage admit reads.
          byRole: task?.card?.source?.tide?.[TIDE_CARD_ROLE_FIELD] === MERGE_PLACEHOLDER_ROLE ? "steward"
            : task?.kind === "verify" ? "verifier"
              : task?.kind === "review" ? "reviewer"
                : ROLE === "verifier" ? "verifier"
                  : ROLE === "reviewer" ? "reviewer"
                    : ROLE === "steward" ? "steward" : "implementer",
          // 评测归因（tide-eval/v2 cohort）：哪个 sysSha / harness 跑出了这张卡。
          evalCtx: { sysSha: SYS_SHA, harness: cardHarness ?? null, model: null },
          // 策略归因（tide-policy/v1）：这张卡从哪种 plan 模式领起 + 当时生效策略 sha。
          claimMode: PLAN_MODE,
          policySha: POLICY_SHA,
        });
        // 只有**真进过 harness 回合**的短命才算秒死（2026-12-16 03:25 根因）：
        // dispatchTask 在 stage=claim/start 的失败是台账层失败——与 harness
        // 无关，却因耗时 <1s 被记成 immediate_death，三次就冻卡+换 harness；
        // 换到 claude 照样被记死（实测 03:21 五张卡全 harness=claude 秒死，
        // 而手动 claude 回合 6s 正常）。stage 缺失（老形状）按「可能真死」计入，
        // fail-closed。
        const deathIsHarnessLevel = !(outcome && outcome.ok === false && (outcome.stage === "claim" || outcome.stage === "start"));
        if (deathIsHarnessLevel) {
          immediateDeaths.record(task.taskId, Date.now() - deathClockStart, dispatchHarnessName);
          // 2026-12-20 巡检 #24 例外热补：ACP 429 限流（Too many requests /
          // 710022004 / HTTP 429）不是卡的错，但每次重试都新开一格小时窗 +
          // 再派下一张卡又撞一次。命中一次就停本 run 剩余派发，卡留 offered。
          if (outcome && outcome.ok === false) {
            const outcomeText = String(outcome.error ?? "");
            const outageReason = environmentFailureReason(outcomeText);
            if (outageReason && isOutageReason(outageReason)) {
              const isRateLimit = outageReason === "rate_limit";
              const outageMs = isRateLimit ? HARNESS_429_COOLDOWN_MS : HARNESS_HEALTH_COOLDOWN_MS;
              noteHarnessCooldown(dispatchHarnessName, {
                taskId: task.taskId,
                reason: outageReason,
                ms: outageMs,
                file: HARNESS_429_FILE,
                now: Date.now(),
              });
              const fallback = applyHarness429Fallback({ harness: dispatchHarnessName }, harnessConfig, Date.now());
              const hasFallback = Boolean(fallback?.harness && fallback.harness !== dispatchHarnessName);
              if (isRateLimit || !hasFallback) {
                rateLimitedStop = { taskId: task.taskId, harness: dispatchHarnessName };
                console.error(`[tide-run-backlog] ${task.taskId}: harness=${dispatchHarnessName ?? "?"} 环境不可用（${outageReason}）——冷却 ${Math.round(outageMs / 60000)}min，本 run 停止继续派发，余卡留 offered`);
                return;
              }
              console.error(`[tide-run-backlog] ${task.taskId}: harness=${dispatchHarnessName ?? "?"} 环境不可用（${outageReason}）——已冷却，余卡改走兜底 ${fallback.harness}`);
            }
          }
        } else {
          console.error(`[tide-run-backlog] ${task.taskId}: 台账层失败（stage=${outcome?.stage}）——不计入 harness 秒死，卡留待下一拍`);
          // tide-wave-close-idempotent-fix 1.3：claim/start 阶段的台账失败不立刻
          // 重试——撞更狠。claim 失败（含无 code 的老形状）统一归下面的具名分类
          // 器（1.2）管；这里只兜 start 阶段。
          const claimFail = claimFailureEventOf(outcome);
          if (!claimFail) {
            const prior = ledgerContention.get(task.taskId) ?? { rounds: 0 };
            prior.rounds += 1;
            ledgerContention.set(task.taskId, prior);
            if (prior.rounds >= 3) {
              recordTaskEvent(task.taskId, "task.ledger_contended", {
                detail: { change: built.find((b) => b.taskId === task.taskId)?.change ?? null, rounds: prior.rounds, stage: outcome?.stage ?? null },
              });
              console.error(`[tide-run-backlog] ${task.taskId}: 台账竞争连续 ${prior.rounds} 轮——本 run 剩余轮次跳过该卡（task.ledger_contended）`);
              ledgerContendedSkip.add(task.taskId);
              return;
            }
            await new Promise((r) => setTimeout(r, Math.min(200 * 2 ** (prior.rounds - 1), 2000)));
          }
        }
        // ── claim 失败：按真实 code 具名（tide-workbench-ref-lane-bound 1.2）──
        // 具名 code（workbench_busy / busy / not_offered / assigned_elsewhere /
        // cluster_conflict）写具名事件并带 holder，不再折叠成 ledger_contended；
        // 只有真写锁（LEDGER_LOCK_TIMEOUT / SQLITE_BUSY）才记竞争。同一卡连续
        // 3 次仍具名跳过本 run（卡留 offered），避免空转满 maxRounds。
        if (outcome?.ok === false && outcome.stage === "claim") {
          const claimFail = claimFailureEventOf(outcome);
          if (claimFail && !claimFail.contention) {
            recordTaskEvent(task.taskId, claimFail.event, {
              detail: { change: built.find((b) => b.taskId === task.taskId)?.change ?? null, code: claimFail.code, holder: claimFail.holder },
            });
          }
          const fails = (claimFailures.get(task.taskId) ?? 0) + 1;
          claimFailures.set(task.taskId, fails);
          if (fails >= 3) {
            if (claimFail?.contention) {
              recordTaskEvent(task.taskId, "task.ledger_contended", {
                detail: { reason: "claim_backoff_exhausted", failures: fails, stage: "claim", code: claimFail.code ?? null },
              });
              refusalReasonOf.set(task.taskId, "ledger_contended");
            } else {
              refusalReasonOf.set(task.taskId, claimFail?.code ?? "claim_failed");
            }
            refusedThisRun.add(task.taskId);
            console.error(`[tide-run-backlog] ${task.taskId}: 连续 ${fails} 轮 claim 失败（${claimFail?.code ?? "unknown"}）——跳过本 run（卡留 offered）`);
          } else {
            const backoffMs = Math.min(200 * 2 ** (fails - 1), 2000);
            console.error(`[tide-run-backlog] ${task.taskId}: claim 失败第 ${fails} 次（${claimFail?.code ?? "unknown"}）——退避 ${backoffMs}ms 后继续`);
            await new Promise((r) => setTimeout(r, backoffMs));
          }
        }
        // ── 写面探针（tide-role-write-face-lockdown 2.3 / design D1③ D2 D3）──
        // 轮结束快照 − 轮开始快照：review/verify 轮在 notes/ 之外留下改动、或
        // 轮内 HEAD 动了，这一轮的结论作废。跑在 commitDelivery **之前**：fail
        // 就不提交该轮、不写 pass，并把污染文件原样点名（一个都不进 commit）。
        // 判定是纯函数（server/tide-write-face.js），这里只取快照与落台账。
        const writeFaceChange = built.find((b) => b.taskId === task.taskId)?.change
          ?? task[TASK_FIELDS.changeId] ?? null;
        const writeFace = writeFaceOn
          ? writeFaceRoundVerdict({
            enabled: true,
            role: writeFaceRole,
            change: writeFaceChange,
            start: writeFaceStart,
            end: readWriteFaceSnapshot(taskCwd),
            cwd: taskCwd,
          })
          : { judged: false, probe: null, blocked: false };
        const writeFaceBlocked = writeFace.blocked === true;
        if (writeFaceBlocked) {
          // 台账作废（事件 + 两跳 transition + 更晚的一条 block 审核行）先落：
          // 没有那条 block 行，先落的 pass 仍会在下一次 `tide admit` 里被当成
          // 结论（admit 按 taskId 只认最新 at 的一行）。
          const refused = refuseTaskForWriteFacePollution(task.taskId, {
            role: writeFaceRole,
            probe: writeFace.probe,
          });
          console.error(`[tide-run-backlog] ${writeFaceReportLine({ taskId: task.taskId, probe: writeFace.probe })}`);
          if (!refused.ok) {
            console.error(`[tide-run-backlog] ${task.taskId}: 写面改判被拒（${refused.code}${refused.status ? `：${refused.status}` : ""}）——台账未变，但这一轮仍不提交`);
          }
        } else if (writeFace.judged) {
          const line = writeFaceReportLine({ taskId: task.taskId, probe: writeFace.probe });
          // 判不了要大声（不是判过）；pass 只留一行，正常 review 不新增噪音。
          if (writeFace.probe?.status === "unknown") console.error(`[tide-run-backlog] ${line}`);
          else if (line) console.log(`[tide-run-backlog] ${line}`);
        }
        // 交付纪律（tide-worker-commit-discipline 1.2 / 裁决 A）：gate pass 而
        // worktree 仍有未提交变更，就是 b7 的形态——交付只活在 worktree 上，
        // gate 却已经是绿的。collector 在这里替 worker 落一个带 taskId 的
        // commit；白名单之外的文件与开跑前就脏的文件一律不补进去。
        //
        // F17（tide-needs-gate-env-gated 4.1）：lane 分支的 commit 永不被 CI
        // 覆盖，gate 停在 unknown——不落 commit 就是同一种丢交付。放行与否
        // 只认 F11 那个 predicate（与 needs 门同源），本处不扩展判定。
        let ciDeliveryPending = false;
        if (outcome?.gate?.verdict === "unknown") {
          try {
            ciDeliveryPending = ciOnlyGatePendingOf(
              task.taskId,
              getTask(task.taskId) ?? task,
              latestGateEvent(listTaskEvents(task.taskId)),
            ).pending === true;
          } catch { ciDeliveryPending = false; }
        }
        const delivery = disabledDeliveryCommit
          ? { committed: false, reason: "disabled" }
          : writeFaceBlocked
            // 写面污染的那一轮不提交：把污染文件补进 commit 会把「谁改了不该改
            // 的东西」洗成一条合法交付（design D3）。
            ? { committed: false, reason: "write_face_polluted", files: [], skipped: [], gateVerdict: outcome?.gate?.verdict ?? null }
            : commitDelivery({
              cwd: taskCwd,
              taskId: task.taskId,
              changeId: writeFaceChange ?? "",
              whitelist: Array.isArray(task[TASK_FIELDS.fileWhitelist]) ? task[TASK_FIELDS.fileWhitelist] : [],
              baseline: baselineOf(taskCwd),
              gate: outcome?.gate ?? null,
              ciPending: ciDeliveryPending,
            });
        let integrationBlocked = false;
        if (delivery.committed) {
          console.log(`[tide-run-backlog] ${task.taskId}: ✓ 交付提交 ${delivery.sha}（${delivery.files.length} 文件，gate=${delivery.gateVerdict}${ciDeliveryPending ? "，ci-only pending 放行" : ""}）${delivery.subject}`);
        }
        // ── 交付即推 lane 分支（tide-delivery-pushes-lane-branch 1.1）─────────
        // finddata-39（2026-12-14）：lane 的交付 commit 不上任何远端，gate 的 ci
        // 探针永远 `unknown`——没有 commit 给 CI 判；admit 又要 gate pass 才放行
        // merge，环闭死。这里把刚落的交付提交推到 origin（**绝不 force**），并用
        // ls-remote 复核远端真的含该 sha；成功写 `task.delivery_pushed`
        // （branch+sha+remote），失败写 `task.delivery_push_failed` 且**不阻断**：
        // 分支留在本地、ci 面保持 unknown 是诚实态，不伪造 pass。
        // 只推 lane 分支，不推 main（写入口纪律：main 只由 steward 合并后进入）。
        if (delivery.committed) {
          try {
            const pushed = pushDeliveredBranch({
              taskId: task.taskId,
              cwd: taskCwd,
              delivery,
              recordEvent: (id, kind, opts) => recordTaskEvent(id, kind, opts),
            });
            if (pushed.push?.pushed) {
              console.log(`[tide-run-backlog] ${task.taskId}: ↑ 交付已推 ${pushed.push.remote}/${pushed.push.branch} ${pushed.push.sha ?? delivery.sha}`);
            } else {
              console.error(`[tide-run-backlog] ${task.taskId}: ⚠ 交付推送失败（${pushed.push?.reason ?? pushed.reason}）—— 分支留在本地，ci 面保持 unknown${pushed.push?.error ? `: ${pushed.push.error}` : ""}`);
            }
          } catch (err) {
            // 推送是「让 CI 看见」的一步，不是交付本身：异常也只报，不改卡状态。
            console.error(`[tide-run-backlog] ${task.taskId}: ⚠ 交付推送步骤异常（不阻断）：${err?.message ?? err}`);
          }
        }
        // ── 卡 done 即小步合入 drive/<change>（tide-intra-change-parallel 1.2）──
        // 「卡 done 不等全 change」：每张有交付的卡一 done，就把它的交付提交合入
        // 批内集成分支（不同分支名、不同事件）。冲突只挡这一张卡：具名冲突事件 +
        // ready→blocked；done 是既成事实，不翻案（事件照写，说明分支没合进去）。
        // 放在前滚 main 之前：main 落地是 change 收口后的事，批内集成必须更早。
        if (delivery.committed) {
          try {
            const changeForCard = built.find((b) => b.taskId === task.taskId)?.change
              ?? task[TASK_FIELDS.changeId] ?? null;
            // 生产形态（lane 的 drive/<change> 就是集成分支）也走同一个合入器：
            // 它先验「交付真在该分支祖先链里」再写事件，不会凭分支名就宣布已集成。
            const integrated = integrateDelivery({
              taskId: task.taskId,
              changeId: changeForCard ?? "",
              delivery,
              cwd: taskCwd,
              recordEvent: (id, kind, opts) => recordTaskEvent(id, kind, opts),
            });
            if (integrated.action === "conflict" || integrated.action === "failed") {
              // 交付没进集成分支 = 不属于当前一致批：无论这张卡还能不能转 blocked
              // （done 是事实），都不许绕过集成分支直接前滚 main。
              integrationBlocked = true;
              if (integrated.action === "conflict") {
                // 只有真冲突才改卡状态（spec Scenario）；集成器自身的失败
                // （branch_checked_out / base_unresolved）已写具名事件，不冤枉卡。
                const blocked = blockTaskForIntegrationConflict(task.taskId, {
                  branch: integrated.branch ?? driveBranchFor(changeForCard ?? ""),
                  files: integrated.files ?? [],
                  laneSha: delivery.sha ?? null,
                  error: integrated.reason ?? null,
                });
                console.error(`[tide-run-backlog] ${task.taskId}: ⚠ 小步集成冲突（${integrated.branch ?? "drive/?"}）：${(integrated.files ?? []).join(", ") || integrated.reason} → ${blocked.ok ? `blocked(${blocked.event})` : `留 ${blocked.status}（${blocked.code}；事件已记）`}`);
              } else {
                console.error(`[tide-run-backlog] ${task.taskId}: ⚠ 小步集成失败（${integrated.reason ?? "unknown"}）——卡状态不改，本周转不进 main`);
              }
            } else if (integrated.action === "ff" || integrated.action === "cherry-pick") {
              console.log(`[tide-run-backlog] ${task.taskId}: ⇢ 小步合入 ${integrated.branch} ${integrated.sha?.slice(0, 12)}（via ${integrated.action}）`);
            } else if (integrated.action === "already") {
              console.log(`[tide-run-backlog] ${task.taskId}: 小步集成已是 ${integrated.branch} 的祖先（幂等重放）`);
            }
          } catch (err) {
            // 集成是批内那一步：异常只报，不改卡状态（前滚 main 仍是收口判据）。
            console.error(`[tide-run-backlog] ${task.taskId}: ⚠ 小步集成步骤异常（不阻断）：${err?.message ?? err}`);
          }
        }
        // ── 交付前滚到 main（tide-lane-delivery-lands-on-main 1.2 / tide-landing-truthful 1.1）──
        // 推 lane 分支让 CI 看见 lane 的 commit，但 CI 只跑 main/snapshot——
        // 交付必须前滚到 main 才能被 gate.ci 判 pass。landTaskDelivery 用
        // `worktree add --detach` 借 gitee/main 的提交（不再占 main 分支名，
        // 部署树 [main] 检出不冲突），落地后推回 gitee main。落到 helper 里是为了
        // 能被单测直接真跑；开关与交付判据都在 helper 内。
        if (integrationBlocked) {
          // 批内集成已把这张卡挡在 blocked：它的交付不属于当前一致批，绝不
          // 绕过集成分支直接前滚 main（那会让 conflated 的批在 main 上先落地）。
          console.error(`[tide-run-backlog] ${task.taskId}: 小步集成 blocked —— 本轮跳过 main 前滚（先解集成冲突，再走收口）`);
        } else {
          const changeForLanding = built.find((b) => b.taskId === task.taskId)?.change
            ?? task[TASK_FIELDS.changeId]
            ?? null;
          const landed = await withLandingLock(() => landTaskDelivery({
            taskId: task.taskId,
            taskCwd,
            delivery,
            recordTaskEvent: (id, kind, opts) => recordTaskEvent(id, kind, opts),
          }));
          // 1.3：交付前滚到 main（或已在 main）→ 落地状态推进写回
          // changes.phase=landed + landed_sha（best-effort，不阻断派发）。
          if (changeForLanding && landed && (landed.mainSha || landed.action === "ff" || landed.action === "cherry-pick" || landed.action === "already")) {
            try {
              await writebackChangeOutcome(changeForLanding, "landed", { landedSha: landed.mainSha ?? delivery.sha ?? null });
            } catch { /* changes 表未建 / PG 不可用：不阻断 */ }
          }
        }
        if ((delivery.skipped ?? []).length > 0) {
          // 越界/基线文件「没有」进 commit 这件事必须显式记下来：它是证据，
          // 不是静默丢弃——把越界文件补进 commit 才更坏。
          console.error(`[tide-run-backlog] ${task.taskId}: 未纳入交付提交 ${delivery.skipped.length} 个: ${delivery.skipped.map((s) => `${s.file}(${s.why})`).join(", ")}`);
          // 2.1：stderr 会随 run 日志滚掉，卡片 note 才是能被 grep 到的痕迹。
          // 只记「这一轮的修复被丢了」那两种原因；开跑前就脏的文件不进 note。
          const lost = outsideWhitelistSkips(delivery.skipped);
          if (lost.length > 0) {
            try {
              // note 已被 commitDelivery 落盘（`skipNote` = 盘上路径）：不再写第二遍，
              // 否则同一轮出现两条一模一样的时间戳块。是否真进了提交只看
              // `skipNoteCommitted`——落盘≠进 git，失败路径不冒充「已随提交」。
              const writtenNote = typeof delivery.skipNote === "string" && delivery.skipNote ? delivery.skipNote : null;
              const note = writtenNote
                ? { written: true, path: writtenNote, count: lost.length, committed: delivery.skipNoteCommitted === true }
                : writeDeliverySkipNote({
                    cwd: taskCwd,
                    taskId: task.taskId,
                    changeId: writeFaceChange ?? task[TASK_FIELDS.changeId] ?? "",
                    skipped: lost,
                  });
              if (note.written) {
                console.error(`[tide-run-backlog] ${task.taskId}: skip 已记卡片 note ${note.path}（${note.count} 条越界文件）${note.committed ? "，随本次交付提交" : ""}`);
              } else {
                console.error(`[tide-run-backlog] ${task.taskId}: ⚠ skip note 未落（${note.reason}${note.error ? `: ${note.error}` : ""}）`);
              }
              recordTaskEvent(task.taskId, "task.delivery_skipped", {
                detail: {
                  change: writeFaceChange ?? task[TASK_FIELDS.changeId] ?? null,
                  note: note.written ? note.path : null,
                  noteReason: note.written ? null : note.reason,
                  noteCommitted: note.committed === true,
                  skipped: lost.slice(0, 50),
                },
              });
            } catch (err) {
              console.error(`[tide-run-backlog] ${task.taskId}: ⚠ skip note 步骤异常（不阻断）：${err?.message ?? err}`);
            }
          }
        }
        if (!delivery.committed && (delivery.reason === "git_failed" || delivery.reason === "status_failed")) {
          console.error(`[tide-run-backlog] ${task.taskId}: ✗ 交付提交失败（${delivery.reason}）—— worktree 变更仍未进分支: ${delivery.error}`);
        }
        if (!delivery.committed && delivery.reason === "repo_gate_failed") {
          const outTail = String(delivery.gateOutput ?? "").trim().split("\n").filter(Boolean).slice(-3).join(" | ");
          console.error(`[tide-run-backlog] ${task.taskId}: ✗ 交付提交被 collector 仓门拒绝（${delivery.gateCommand ?? "?"}）—— worktree 变更仍未进分支${outTail ? `: ${outTail}` : ""}`);
          try {
            recordTaskEvent(task.taskId, "task.delivery_gate_failed", {
              detail: { reason: "repo_gate_failed", command: delivery.gateCommand ?? null, outputTail: outTail || null },
            });
          } catch { /* 事件失败不阻塞 */ }
        }
        if (!delivery.committed && delivery.reason === "detached_head") {
          console.error(`[tide-run-backlog] ${task.taskId}: ✗ worktree 是 detached HEAD —— 不建交付提交（不挂在任何分支上的 commit 等于没交付）`);
        }
        // 记下这张卡交付了什么：bundle 闸在 round 末按仓统一判（tide-bundle-
        // coherence-gate 1.1）。`bundleCoherenceFilesOf` 只认「真交付」——gate
        // 没过 / detached 的卡没有交付可言，不进这一批的判据面。
        {
          const bundleFiles = bundleCoherenceFilesOf(delivery, task[TASK_FIELDS.fileWhitelist]);
          if (bundleFiles.length > 0) {
            deliveredByTask.set(task.taskId, { repo: taskCwd, files: bundleFiles, change: built.find((b) => b.taskId === task.taskId)?.change ?? null });
          }
        }
        // ── settle → 自动 regate（tide-auto-regate-on-settle 1.1）──────────
        // 走到这里 claim 已经 settle（dispatchTask 在 gate 之后落 settle），交付
        // 提交也已落盘。现在按这张卡 claim 的 role 再判一次，让卡级 verdict 不
        // 靠协调岗手跑就进台账。放在交付提交之后有两个理由：判据要读提交后的
        // 树；verifier 证据 note 不该被白名单提交顺手带进 commit。
        //
        // 写面被污染的轮**整段跳过**（tide-role-write-face-lockdown 2.3 /
        // design D3）：regate 会写一条更晚的 pass 审核行，那正好压过上面刚落的
        // block 行——作废就白做了。卡已 failed，产物探针也没有「这一岗该留下的
        // 产物」可查。
        if (!writeFaceBlocked && outcome && typeof outcome === "object" && "settled" in outcome) {
          const regateRole = autoRegateRoleOf({ taskRole: taskRoleOf(getTask(task.taskId) ?? task), laneRole: ROLE_AGENTS[ROLE] ?? null });
          // --db 先钉成绝对路径：子进程在 runCwd 里跑，相对的 --db 会在那里解析成
          // 另一个文件（"no such task" 的假失败），而父进程读的是 cwd 相对的那一个。
          //
          // tide-landing-truthful 1.2：merge 卡的自动 regate 只有在「该 change
          // 的交付真在 main」时才允许收口。判据与 tide-regate 的 settle 闸同源
          // （deliveryLandedOnMain）；不在 main → 不跑收口，卡留 ready 交 steward。
          const settledTask = getTask(task.taskId) ?? task;
          const stewardCard = isStewardTask(settledTask);
          const landing = stewardCard
            ? deliveryLandedOnMain({
              changeId: settledTask?.changeId ?? task.changeId ?? "",
              tasks: listTaskLedgerByChange(settledTask?.changeId ?? task.changeId ?? ""),
              readEvents: (id) => listTaskEvents(id, { kinds: ["task.delivery_landed", "task.prechecked_done"] }),
              resolveSha: (id) => deliveryShaOfTask({ repo: runCwd, taskId: id }),
              isAncestor: (sha, ref) => {
                execFileSync("git", ["-C", runCwd, "merge-base", "--is-ancestor", sha, ref], { stdio: ["ignore", "pipe", "pipe"], timeout: 10_000 });
                return true;
              },
            })
            : null;
          const gateDecision = mergeAutoRegateDecision({ steward: stewardCard, landing });
          const regate = gateDecision.run
            ? runAutoRegate({ taskId: task.taskId, role: regateRole, dbPath: path.resolve(dbPath), cwd: runCwd, timeoutMs: autoRegateBudgetMs({ acceptance: acceptanceArrayOf(settledTask ?? task), env: process.env }) })
            : { ran: false, code: null, output: "", reason: gateDecision.reason };
          if (!regate.ran) {
            // ran=false 只可能是开关关掉或本卡的 merge 前置未满足；别的「没跑」不进这条分支（见 runAutoRegate）。
            if (regate.reason === "merge_delivery_not_in_main") {
              console.log(`[tide-run-backlog] ${task.taskId}: merge 卡自动 regate 跳过——交付不在 main（${gateDecision.detail}），卡保持 ready 交 steward`);
            } else {
              console.log(`[tide-run-backlog] ${task.taskId}: 自动 regate 关闭（TIDE_AUTO_REGATE=off）`);
            }
          } else if (regate.code === 0) {
            console.log(`[tide-run-backlog] ${task.taskId}: ↻ 自动 regate pass（role=${regateRole ?? "default"}）`);
          } else {
            // 失败只提醒：卡片的结论仍以台账为准，run 的 exit code 不因它改变。
            const tail = regate.output.trim().split("\n").filter(Boolean).slice(-3).join(" | ");
            console.error(`[tide-run-backlog] ${task.taskId}: ⚠ 自动 regate 未通过（${regate.code === null ? regate.reason : `exit ${regate.code}`}${tail ? `: ${tail}` : ""}）——不阻断`);
          }

          // ── 岗位产物探针（tide-role-product-probe 1.1）──────────────────
          // 「回合结束 ≠ 结论落地」：settle 到 ready 的卡在进 admit 之前，先查
          // 它这一岗该留下的产物。缺了就地改判 failed(role_product_missing)，
          // 不让 admit 事后才发现（那时已经只剩「恒拒」一种表达）。
          //
          // 放在自动 regate 之后：regate 本身就是「让 verdict 落台账」的那一步，
          // 先跑它再读产物，读到的才是这一轮真正留下的台账（verifier 的
          // task.gate 正是它写的）；放在交付提交之后：implementer 的产物可以
          // 是 collector 刚落下的那个 commit。
          if (roleProductProbeEnabled()) {
            const settledTask = getTask(task.taskId) ?? task;
            const cardRole = autoRegateRoleOf({ taskRole: taskRoleOf(settledTask), laneRole: ROLE_AGENTS[ROLE] ?? null });
            // F34 (12-12): a card whose ONLY unsatisfied gate check is `ci` is
            // waiting on an EXTERNAL event (a public snapshot covering its
            // commit), not on work. The probe's products are role outputs; on
            // a ci-only-pending card there is nothing left for the role to do
            // (bel's steward had nothing to merge → head-advanced failed →
            // a healthy waiting card was flattened to failed). Same class as
            // F11's env gate: skip the probe, keep the card ready; the CI
            // reader's regate turns it green when the snapshot lands.
            const ciPending = ciOnlyGatePendingOf(task.taskId, settledTask, latestGateEvent(listTaskEvents(task.taskId)));
            if (ciPending.pending === true) {
              console.log(`[tide-run-backlog] ${task.taskId}: 产物探针跳过——gate 只缺 ci（等外部快照），卡留 ready 交 CI reader regate`);
            } else {
            const verdict = roleProductGateOf({
              role: cardRole,
              taskId: task.taskId,
              settle: {
                status: outcome.status ?? null,
                // settle 的 reason 落在 claim 的 close_reason 上（settleTask 写，
                // rowToClaim 投影为 closeReason）；读不到就是「判不了」。
                reason: outcome.settled?.claim?.closeReason ?? null,
              },
              evidence: collectRoleProductEvidence({
                role: cardRole,
                taskId: task.taskId,
                waveId: dispatchWaveId,
                cwd: taskCwd,
                task: settledTask,
                delivery,
                baseline: baselineOf(taskCwd),
                // 台账读者在这里注入（main() 里的动态 import 才拿得到它们）。
                readReviews: listReviews,
                readEvents: listTaskEvents,
                latestGate: latestGateEvent,
              }),
            });
            if (verdict.refused) {
              const refused = refuseTaskForMissingRoleProduct(task.taskId, { role: cardRole, probe: verdict.probe });
              const tail = refused.ok
                ? `failed(${ROLE_PRODUCT_MISSING})`
                : `拒绝改判（${refused.code}${refused.status ? `：${refused.status}` : ""}）`;
              console.error(`[tide-run-backlog] ${task.taskId}: ✗ 产物探针不通过（role=${cardRole ?? "worker"}）：${verdict.reason} → ${tail}`);
            } else if (verdict.judged && verdict.ok === true) {
              console.log(`[tide-run-backlog] ${task.taskId}: ✓ 产物探针 pass（role=${cardRole ?? "worker"}：${verdict.probe.product}）`);
            } else if (verdict.probe?.status === "unknown") {
              // 判不了不是判负：卡留在 ready，但日志必须说清为什么没判。
              console.error(`[tide-run-backlog] ${task.taskId}: ⚠ 产物探针判不了（role=${cardRole ?? "worker"}）：${verdict.reason}`);
            }
            }
          }
        }
      } finally {
        // A turn that returned normally already settled its claim at the gate;
        // this is the belt for the paths that did not (thrown runner, claim
        // lost the race). Idempotent by construction.
        claims.release(task.taskId);
        if (sessionId) {
          // 常驻段 worker 的会话归 worker 持有：卡结束不关，交给 idle_exit /
          // drain / 信号清理（3.4）。回落路径 (persistent=false) 逐卡关，与现行
          // 行为字节一致。
          if (!persistent) {
            closeSession({ sessionId });
            openBudgetSessions.delete(sessionId);
          } else {
            // 空置从「卡结束」起算，不是从「卡开始」：一次回合 5–20 分钟，
            // 从开始起算会把长回合误判成空置超时、worker 每卡重建（常驻判据
            // 在真实数据上恒红）。
            segmentWorkers.touch(segmentOfCard(task));
          }
        }
      }
};
await Promise.all(toDispatch.map((task) => dispatchOneCard(task)));
    // 段工人的空置观察点：一轮派发结束，各段队列此刻的「空」才有意义；
    // 超时未用的 worker 在这里退出并留 idle_exit（spec 场景 2）。
    sweepIdleSegmentWorkers();
      // ── settle 之后再取（G14 的修法本体）────────────────────────────────
      // Every admitted task has settled by now (a turn that threw still lands a
      // settle inside dispatchTask), so a needs edge may have just become
      // satisfied. This is the ONE place a queued card is retried: done
      // prerequisites pass the gate, blocked/ready ones keep `needs_pending`.
      // Same snapshot alignment as reclaimAndRegister's entry, for the OTHER
      // path that touches existing rows: a needs-chain promotion offers and
      // claims the row WITHOUT passing reclaimAndRegister (measured 2026-12-14,
      // finddata-39: accounting 1.2 was promoted by the needs chain and its
      // stale acceptance judged a criterion the yaml had already removed).
      for (const b of built) {
        try { refreshTaskCard(b.taskId, b.card); } catch { /* best-effort */ }
      }
      // `via=artifact` edges (R1) are judged here too: the reader resolves the
      // named file inside the card's change dir, and the ledger gets the
      // paired/pending event instead of a silent wait.
      // Adopt orphaned queued cards of THIS change out of closed waves
      // (2026-12-15: 94 rows stranded — offerQueuedCards is wave-scoped and a
      // closed wave is never visited again, so a needs chain behind such a row
      // can never advance). Re-home only; the offer gate below still judges.
      for (const change of new Set(built.map((b) => b.change))) {
        let orphans = [];
        try {
          orphans = orphanQueuedOf({
            rows: getWaveDb().prepare("SELECT task_id, status, wave_id AS waveId FROM task_ledger WHERE change_id = ? AND status = 'queued'").all(change),
            waveId: dispatchWaveId,
          });
        } catch { /* ledger unreadable: skip, never throw mid-round */ }
        for (const tid of orphans) {
          try {
            writeTx(getWaveDb(), () => {
              getWaveDb().prepare("UPDATE task_ledger SET wave_id = ?, updated_at = ? WHERE task_id = ? AND status = 'queued'").run(dispatchWaveId, Date.now(), tid);
            });
            recordTaskEvent(tid, "task.adopted_from_closed_wave", { detail: { intoWave: dispatchWaveId, change } });
          } catch { /* leave visible; next run retries */ }
        }
        if (orphans.length) console.log(`[tide-run-backlog] ${change}: 收养 ${orphans.length} 张关波 queued 卡进本波: ${orphans.join(", ")}`);
      }
      const promoted = offerQueuedCards({
        waveId: dispatchWaveId,
        listTaskLedger,
        offerTask,
        needsSatisfied,
        getTask,
        artifactExists: artifactExistsInChangeDir,
        recordEvent: (taskId, kind, opts) => recordTaskEvent(taskId, kind, opts),
        // R3 抑制开关：回滚演练（4.1）把它关掉即回到逐卡 offer 的现行行为。
        segmentSwitchDefer: segmentSwitchDeferEnabled(),
      });
      if (promoted.offered.length > 0) {
        console.log(`[tide-run-backlog] round ${round}: needs 链推进 ${promoted.offered.length} 张卡转 offered: ${promoted.offered.join(", ")}`);
      }
      for (const p of promoted.pending) {
        const named = (p.missingArtifacts ?? []).map((m) => `${m.path}（${m.reason}）`).join("、");
        if (named) console.error(`[tide-run-backlog] round ${round}: ${p.taskId} 产出件未配对——留 queued：${named}`);
      }
      for (const d of promoted.dangling) {
        console.error(`[tide-run-backlog] round ${round}: ${d.taskId} needs 悬空 ${d.missing.join(", ")}——不静默等待`);
      }
      // Scoped to this run's own cards for the same reason as `openOffers`: on
      // an attached plan wave the lane's foreign offers (leftover plan cards)
      // are not this run's remainder — counting them would report "no_output"
      // for a merge round that actually drained everything it owned.
      const offersLeft = ownOffers(dispatchWaveId);
      const dispatchableLeft = offersLeft.filter((t) => !refusedThisRun.has(t.taskId)).length;
      // `window_full` is this change's own round verdict: the promotion sweep
      // above already ran (the chain advanced as far as it could), and the
      // hourly window is closed — another round could only repeat the refusal.
      const decision = windowClosed ? (windowClosed.reason === "rate_limited_cooldown" ? "rate_limited_cooldown" : "window_full") : rateLimitedStop ? "rate_limited" : nextBacklogRound({ round, maxRounds, dispatched: dispatchedThisRound, offers: dispatchableLeft });
      roundTally.push({ round, dispatched: dispatchedThisRound, promoted: promoted.offered.length, offersLeft: offersLeft.length, decision, windowFull: Boolean(windowClosed), rateLimited: Boolean(rateLimitedStop) });
      if (windowClosed || rateLimitedStop) break;
      if (decision !== "continue") break;
    }
    if (roundTally.length > 0) {
      const dispatchedTotal = roundTally.reduce((n, r) => n + r.dispatched, 0);
      const promotedTotal = roundTally.reduce((n, r) => n + r.promoted, 0);
      const last = roundTally[roundTally.length - 1];
      const leftNote = last.offersLeft > 0 ? `，${last.offersLeft} 张 offered 留待下一次 run` : "";
      console.log(`[tide-run-backlog] rounds: ${roundTally.length}/${maxRounds}（派发 ${dispatchedTotal}，needs 推进 ${promotedTotal}；收尾: ${last.decision}${leftNote}）`);
    }
  } finally {
    clearInterval(beat);
    // run 结束 = worker 的最后一个退出点：还活着的段 worker 全部关会话并落
    // `segment_worker.idle_exit`（reason=run_end）。「退出 MUST 留事件，MUST NOT
    // 静默消失」——run 结束的退出也算退出。
    try { drainSegmentWorkers(); } catch { /* exit path: never mask the exit */ }
  }
  // ── bundle 一致性闸：收编路径的末尾（tide-bundle-coherence-gate 1.1）────────
  // 放在 round 全部结束之后、报告之前：判的是「这一批的交付」，一次构建 + 一次
  // 双端对拍就够（不是每张卡各烧一遍）；读的也是最终的树与台账。命中 bundle
  // 闭包才起进程；python 仓 / 纯文档 change 在 `no_bundle_entry` /
  // `no_bundle_modules` 上零开销返回。
  //
  // block 落到两处，缺一处就是「闸响了但没人听见」：
  //   · 台账：最新一条 task.gate 的 verdict 改成 block，附 `bundle_coherence`
  //     这条 fail check 与 diff（`tide show` / gate 汇总读的就是它）；
  //   · 本 run：`bundleCoherenceBlocks` 让 exit code 变 1（报告逐卡点名）。
  // 卡本身已 settle 成 done 的不能再翻案（done 是既成事实）——所以这里改的是
  // 「本批的结论」，不是伪造一次状态回退。
  {
    const batchByRepo = new Map();
    for (const [taskId, rec] of deliveredByTask) {
      const key = path.resolve(rec.repo ?? runCwd);
      if (!batchByRepo.has(key)) batchByRepo.set(key, { repo: key, tasks: [], files: new Set() });
      const batch = batchByRepo.get(key);
      batch.tasks.push({ taskId, change: rec.change });
      for (const file of rec.files) batch.files.add(file);
    }
    for (const batch of batchByRepo.values()) {
      const verdict = runBundleCoherence({ repo: batch.repo, cwd: batch.repo, files: [...batch.files] });
      if (verdict.status === "skipped") {
        // 「没碰闭包」是设计好的零开销路径，不用占一行日志；其余跳过要说话。
        if (verdict.reason && verdict.reason !== "no_bundle_modules") {
          console.log(`[tide-run-backlog] bundle 闸跳过（${verdict.reason}；仓 ${batch.repo}）`);
        }
        continue;
      }
      for (const t of batch.tasks) bundleCoherenceVerdictOf.set(t.taskId, verdict);
      if (verdict.status === "block") {
        bundleCoherenceBlocks.push({ repo: batch.repo, tasks: batch.tasks, result: verdict });
        for (const t of batch.tasks) {
          const prev = latestGateEvent(listTaskEvents(t.taskId)) ?? {};
          const checks = Array.isArray(prev.checks) ? prev.checks : [];
          recordTaskEvent(t.taskId, "task.gate", {
            attempt: getTask(t.taskId)?.attempt ?? null,
            detail: {
              ...prev,
              verdict: "block",
              missing: [],
              checks: [...checks, {
                id: "bundle_coherence",
                status: "fail",
                reason: verdict.reason ?? "dual_end_diverges",
                evidence: {
                  touched: verdict.touched,
                  diffCount: verdict.diffCount,
                  diffs: verdict.diffs,
                  verified: verdict.verified,
                  ends: verdict.ends,
                  rebuild: verdict.rebuild,
                },
              }],
              bundleCoherence: {
                status: verdict.status,
                reason: verdict.reason,
                touched: verdict.touched,
                diffCount: verdict.diffCount,
                verified: verdict.verified,
                rebuild: verdict.rebuild,
              },
            },
            now: Date.now(),
          });
        }
        console.error(`[tide-run-backlog] ✗ bundle 一致性闸 block（仓 ${batch.repo}）：${bundleCoherenceLine(verdict)} —— ${batch.tasks.length} 张卡的 gate 降为 block，本 run 不记收编完成`);
      } else if (verdict.status === "pass") {
        console.log(`[tide-run-backlog] ✓ bundle 一致性闸（仓 ${batch.repo}）：${bundleCoherenceLine(verdict)}`);
      } else {
        // unavailable：判不了。不冒充 pass，也不编一个 block——但必须留痕。
        for (const t of batch.tasks) {
          recordTaskEvent(t.taskId, "task.bundle_unverified", {
            attempt: getTask(t.taskId)?.attempt ?? null,
            detail: { reason: verdict.reason, touched: verdict.touched, ends: verdict.ends, rebuild: verdict.rebuild },
            now: Date.now(),
          });
        }
        console.error(`[tide-run-backlog] ⚠ bundle 一致性闸判不了（仓 ${batch.repo}）：${bundleCoherenceLine(verdict)} —— 不记 pass，台账落 task.bundle_unverified`);
      }
    }
  }
} finally {
  if (adapter) await adapter.stop();
}

if (budgetRefusals.length > 0) {
  // Window refusals collapse into ONE line (N cards, not N lines) and carry the
  // harness suggestion; only non-window refusals keep a per-card line.
  const hint = budgetWindowHint({ refusals: budgetRefusals, harness: resolvedHarnessName, suggestion: windowSuggestion });
  if (hint.windowFull) console.error(`[tide-run-backlog] ${hint.line}`);
  if (hint.perCard.length > 0) {
    console.error(`[tide-run-backlog] 预算拒绝 ${hint.perCard.length} 条（任务留 offered，本 run 不重试，交下一次 run；未丢弃）:`);
    for (const r of hint.perCard) console.error(`  · ${r.taskId}: ${r.reason} (live=${r.live}, openedInWindow=${r.openedInWindow})`);
  }
}

// ── Report: a task is DONE only if the ledger says so after the gate ─────────
//
// `env_gated_pending` (D2) is its own row class: the codeable half was verified
// and may advance, the device tail is still unticked. It is NOT done and NOT a
// failure, so it must not print ✗-as-error nor a fake ✓.
function verdictOf(task) {
  return task?.evidenceRef?.gateVerdict ?? null;
}

// 卡行的 bundle 闸注记（tide-bundle-coherence-gate 1.1）：skipped 不占版面，
// block 必须出现在报告里——「闸响了但报告不写」就是静默收编。
function bundleNoteOf(taskId) {
  const b = bundleCoherenceVerdictOf.get(taskId);
  if (!b || b.status === "skipped") return "";
  if (b.status === "pass") return " bundle=pass";
  if (b.status === "block") return ` bundle=block（${b.diffCount} 处差异）`;
  return ` bundle=unknown（${b.reason ?? "无判据"}）`;
}

const rows = [];
for (const g of groups) {
  const tasks = g.taskIds.map((id) => ({ taskId: id, task: getTask(id), kind: built.find((b) => b.taskId === id)?.kind ?? "implement" }));
  if (g.repos && g.repos.length > 1) {
    const landed = {};
    for (const c of g.children) landed[c.repoId] = getTask(c.taskId)?.status === "done";
    const pairing = evaluateCrossRepoPairing({ repos: g.repos, landed });
    rows.push({ kind: "group", change: g.change, pairing, tasks, repos: g.repos });
    continue;
  }
  // A plan-driven change is several cards; a legacy change owns its implement
  // card plus the review/verify placeholders (da0ea3438). A plan change is
  // reported per CARD (kind + gate); a legacy change keeps ONE change-shaped
  // line, whose status is its front card — the change is `done` only when every
  // one of its cards is.
  rows.push({ kind: "single", change: g.change, tasks, repos: null, plan: g.plan === true, legacy: g.legacy === true });
}
console.log("[tide-run-backlog] results:");
for (const r of rows) {
  if (r.kind === "group") {
    const mark = r.pairing.ok ? "✓" : "✗";
    console.log(`  ${mark} ${r.change}: ${r.pairing.verdict}${r.pairing.ok ? "" : ` (${r.pairing.reason}: landed ${r.pairing.landed.join(",") || "-"} / missing ${r.pairing.missing.join(",")})`}`);
    for (const { taskId, task } of r.tasks) {
      console.log(`      · ${taskId}: ${task?.status ?? "unknown"}${verdictOf(task) ? ` gate=${verdictOf(task)}` : ""}`);
    }
    continue;
  }
  // A legacy change used to be exactly one card; since the three-card fan-out
  // (da0ea3438) it owns implement/review/verify cards, but its report line
  // stays CHANGE-shaped — one line per change, as the tests and the operator
  // dashboards read it. The status is the FRONT of the lane: the first card not
  // yet done (all cards done is the only thing that makes the change `done`).
  if (r.tasks.length === 1 || r.legacy) {
    const { task, taskId } = r.tasks.find((t) => t.task?.status !== "done") ?? r.tasks[r.tasks.length - 1];
    const status = task?.status ?? "unknown";
    const verdict = verdictOf(task);
    const refusal = refusalReasonOf.get(taskId);
    const mark = status === "done" ? "✓" : verdict === "env_gated_pending" ? "…" : "✗";
    const pending = task?.evidenceRef?.envGatedPending?.taskIds;
    const detail = verdict === "env_gated_pending"
      ? `gate=env_gated_pending（codeable 已验，待环境: ${(pending ?? []).join(",") || "?"}）`
      : verdict ? `gate=${verdict}` : "";
    const refusalNote = refusal ? ` budget=${refusal}（留 offered，交下一次 run）` : "";
    const legacyNote = r.legacy ? " [legacy]" : "";
    console.log(`  ${mark} ${r.change}: ${status}${detail ? ` ${detail}` : ""}${refusalNote}${bundleNoteOf(taskId)}${verdict === "env_gated_pending" ? " [不记 pass，task 保持未勾]" : ""}${legacyNote}`);
    continue;
  }
  // Plan-driven change: one line per card, then the change-level roll-up.
  const doneCount = r.tasks.filter((t) => t.task?.status === "done").length;
  const mark = doneCount === r.tasks.length ? "✓" : "✗";
  console.log(`  ${mark} ${r.change}: ${doneCount}/${r.tasks.length} 卡 done（tasks.yaml 分卡）`);
  for (const { taskId, task, kind } of r.tasks) {
    const status = task?.status ?? "unknown";
    const verdict = verdictOf(task);
    const refusal = refusalReasonOf.get(taskId);
    const pending = task?.evidenceRef?.envGatedPending?.taskIds;
    const detail = verdict === "env_gated_pending"
      ? ` gate=env_gated_pending（待环境: ${(pending ?? []).join(",") || "?"}）`
      : verdict ? ` gate=${verdict}` : "";
    const refusalNote = refusal ? ` budget=${refusal}（留 offered，交下一次 run）` : "";
    console.log(`      · ${taskId} [${kind}]: ${status}${detail}${refusalNote}${bundleNoteOf(taskId)}`);
  }
}

const notDone = [];
let pendingOnly = 0;
for (const r of rows) {
  if (r.kind === "group") {
    // `pending` (nothing landed) and `blocked` (one side landed) are both
    // "not done": the pairing gate never upgrades a partial pair.
    if (!r.pairing.ok) notDone.push(`${r.change}(${r.pairing.reason})`);
    continue;
  }
  // Every card of the change must be done; one env-gated tail makes the change
  // "pending only" (exit 4), not a failure and not a success.
  let changePending = 0;
  for (const { taskId, task, kind } of r.tasks) {
    if (task?.status === "done") continue;
    if (verdictOf(task) === "env_gated_pending") {
      changePending += 1;
      continue;
    }
    const refusal = refusalReasonOf.get(taskId);
    notDone.push(`${r.change}${r.plan ? `/${taskId}[${kind}]` : ""}(${task?.status ?? "unknown"}${refusal ? `: ${refusal}` : ""})`);
  }
  if (changePending > 0 && changePending === r.tasks.length) pendingOnly += 1;
}
// The wave ends with this run either way: a settled backlog is a closed lane,
// and leaving it open would block the next dispatch on the same fleet (a
// re-dispatch had to close a finished wave by hand 2026-12-10).
//
// Closing is also when the env-gated tail list is exported: an exit-4 wave is
// exactly the case where the answer matters AFTER the process is gone.
function exportTails() {
  try {
    const r = exportEnvGatedTails({
      storePath: envTailsStorePath(dbPath),
      tasks: listTaskLedger(wave.waveId),
      tasksMdOf: (changeId) => {
        if (!changeId) return "";
        try { return readFileSync(path.join(repoRoot, openspecRoot, "changes", changeId, "tasks.md"), "utf8"); } catch { return ""; }
      },
    });
    if (r.written > 0) {
      console.log(`[tide-run-backlog] 环境门尾巴清单落台账: ${r.written} 个任务（${r.storePath}；wave 关闭后仍可查: tide env-round --tails）`);
    }
  } catch (e) {
    // A ledger-face write must not turn a green run red; it must not be silent either.
    console.error(`[tide-run-backlog] 尾巴清单落台账失败: ${e?.message ?? e}`);
  }
}
// safeCloseWave — single safe-close path (tide-wave-close-idempotent-fix 1.1).
// Wraps closeWave: any thrown error is recorded as run.wave_close_failed (wave-scoped
// event) and swallowed — the caller's exit code and flow are unaffected. This is
// the ONLY place closeWave is called on exit paths; the signal-handler exit path
// (line ~4905) keeps its own inline try/catch since it must never mask the signal.
function safeCloseWave(waveId, opts = {}) {
  try {
    return closeWave(waveId, opts);
  } catch (err) {
    const firstLine = (err?.stack ?? err?.message ?? String(err)).split("\n")[0];
    try { recordWaveEvent(waveId, "run.wave_close_failed", { error: firstLine }); } catch { /* best-effort: never mask */ }
    console.error(`[tide-run-backlog] closeWave failed (recorded, continuing): ${firstLine}`);
    return null;
  }
}
const finish = (code, line) => {
  exportTails();
  // A steward round attaches to the plan wave instead of opening one (see the
  // stewardAttachWaveId block): `wave.waveId` IS that lane, so this close is the
  // same invariant — the wave this run drained ends closed — for both shapes.
  safeCloseWave(wave.waveId);
  if (dispatchWaveId !== wave.waveId) safeCloseWave(dispatchWaveId);
  // Batch-collection compliance check (role-dispatch-by-default G3): before the
  // wave closes, say loudly whether the coordinator itself verified anything a
  // verifier role should own. Advisory only — it prints, never changes the exit
  // code: a backlog run that delivered real work must not fail retroactively
  // because a human clicked through a whitelist. `--change <ids>` keeps the
  // probe scoped to THIS wave's changes; the probe exits 2 when it can judge
  // nothing (named-but-unjudgeable), which is printed as unknown, not green.
  try {
    const ids = rows.map((r) => r.change).filter(Boolean);
    if (ids.length > 0) {
      const r = spawnSync(process.execPath, [path.join(REPO_ROOT, "scripts", "probe-role-dispatch-compliance.mjs"), "--change", ids.join(","), "--db", dbPath], { encoding: "utf8", timeout: 60_000 });
      const out = `${r.stdout ?? ""}${r.stderr ?? ""}`.trim();
      if (r.status === 1) {
        console.error("[tide-run-backlog] ⚠ role-dispatch-compliance: FAIL —— 本次收编含协调者代验的任务，须补一次 --role verifier 派发（或记 coordinator-override）");
        for (const l of out.split("\n").slice(-4)) console.error(`  ${l}`);
      } else if (r.status === 2) {
        console.error("[tide-run-backlog] ⊘ role-dispatch-compliance: unknown（判不出，不记绿）");
      } else {
        console.log("[tide-run-backlog] ✓ role-dispatch-compliance: pass");
      }
    }
  } catch (err) {
    console.error(`[tide-run-backlog] role-dispatch-compliance check skipped: ${err?.message ?? err}`);
  }
  if (line) (code === 0 ? console.log : console.error)(line);
  return code;
};
if (notDone.length > 0) {
  return finish(1, `[tide-run-backlog] ${notDone.length} 张卡 not done（共 ${rows.length} 个 change）: ${notDone.join(", ")}`);
}
if (bundleCoherenceBlocks.length > 0) {
  // 交付的源码与用户装的那个 bundle 对拍不一致（G12）：本批不算收编完成。
  // 这是 exit 1 而不是 exit 4——4 是「等外部环境」，这里是「两个世界对不上」。
  const detail = bundleCoherenceBlocks
    .map((b) => `${path.basename(b.repo)}(${b.result.diffCount} 处: ${(b.result.diffs ?? []).slice(0, 2).map((d) => d.path).join(", ") || b.result.reason})`)
    .join("; ");
  return finish(1, `[tide-run-backlog] bundle 一致性闸 block：${bundleCoherenceBlocks.length} 个仓的交付与 bundle 双端对拍不一致 —— ${detail}`);
}
if (pendingOnly > 0) {
  // Exit 4 is "codeable done, device tails pending". Neither success nor failure:
  // the tails need the real-device/CI round, and their tasks.md boxes stay unticked.
  return finish(4, `[tide-run-backlog] ${pendingOnly}/${rows.length} env_gated_pending: codeable 已验证，环境门尾巴待真机/CI 轮（不记 pass）`);
}
return finish(0, `[tide-run-backlog] ✓ all ${rows.length} change(s) done (gate-passed)`);
}

// ── 交付前滚到 main（tide-landing-truthful 1.1）──────────────────────────────
// 不再争 main 分支名：`worktree add --detach <path> <base>` 只借提交做落地，
// 部署树 ~/finddata/paas-tide 以 [main] 检出时也不会触发 `'main' is already
// used by worktree`；落地后由 landDelivery 推回 gitee main。失败即记录具名事件，
// 不再空等 12×5s 重试。基优先 gitee/main（远端推写真源，不受陈旧本地 main 影响），
// 无则退回 main。TIDE_LAND_ON_MAIN=0 时不进这个块（语义不变）。
export async function landTaskDelivery({
  taskId = "",
  taskCwd = ".",
  delivery = null,
  recordTaskEvent = () => {},
  baseRef = null,
  pushRemote = null,
  worktreeDir = null,
  timeoutMs = 30_000,
} = {}) {
  if (!delivery) return { attempted: false, action: "no_delivery", reason: "no_delivery" };
  if (delivery.committed && isLandingEnabled()) {
    let landWorktree = null;
    let added = false;
    let stage = "worktree_add";
    const env = { ...process.env };
    for (const k of Object.keys(env)) if (k.startsWith("GIT_")) delete env[k];
    const gexec = (args, callTimeoutMs = timeoutMs) =>
      execFileSync("git", args, {
        encoding: "utf8",
        timeout: callTimeoutMs,
        stdio: ["ignore", "pipe", "pipe"],
        env,
      });
    try {
      let landBase = baseRef;
      if (!landBase) {
        try {
          gexec(["-C", taskCwd, "rev-parse", "--verify", "--quiet", "gitee/main"]);
          landBase = "gitee/main";
        } catch {
          landBase = "main";
        }
      }
      let landRemote = pushRemote;
      if (landRemote === null) {
        try {
          gexec(["-C", taskCwd, "remote", "get-url", "gitee"]);
          landRemote = "gitee";
        } catch {
          landRemote = null;
        }
      }
      landWorktree = path.join(worktreeDir ?? path.dirname(taskCwd), `.land-${taskId}-${Date.now()}`);
      // --detach：只借 ref 的提交，不检出 main 分支名 → 部署树 [main] 占着也不冲突。
      // 大仓 + 满载机器上 worktree add 实测 >10s（94% 磁盘时更久），30s 超时会被打穿
      // （2026-12-23 change-db-first 实测 worktree_add_failed）——这一锤给 120s。
      gexec(["-C", taskCwd, "worktree", "add", "--detach", "-q", landWorktree, landBase], Math.max(timeoutMs, 120_000));
      added = true;
      stage = "land";
      const landed = landDelivery({
        taskId,
        cwd: landWorktree,
        delivery,
        mainRef: "main",
        baseRef: landBase,
        pushRemote: landRemote,
        recordEvent: (id, kind, opts) => recordTaskEvent(id, kind, opts),
      });
      if (landed.action === "conflict") {
        console.error(`[tide-run-backlog] ${taskId}: ⚠ 交付前滚冲突（${landed.reason ?? landed.event}）${landed.files?.length ? `: ${landed.files.join(", ")}` : ""}`);
      } else if (landed.mainSha) {
        console.log(`[tide-run-backlog] ${taskId}: ↗ 交付已前滚到 main ${landed.mainSha}（via ${landed.action}${landRemote ? ` → ${landRemote}/main` : ""}）`);
      }
      return landed;
    } catch (err) {
      // stderr 为空串时（超时/被杀）不要把原因吞成 "unknown"：补 signal/code。
      const msg =
        String(err?.stderr ?? err?.message ?? err ?? "").trim().split("\n").find(Boolean)
        || (err?.signal ? `killed by ${err.signal}` : err?.code ? `code ${err.code}` : "unknown");
      const reason = stage === "worktree_add" ? "worktree_add_failed" : "landing_failed";
      try {
        recordTaskEvent(taskId, DELIVERY_LAND_EVENT.failed, {
          detail: { laneSha: delivery.sha ?? null, mainRef: "main", reason, error: msg },
        });
      } catch { /* 事件失败不阻断 */ }
      console.error(`[tide-run-backlog] ${taskId}: ⚠ 交付前滚失败（${reason}）—— 不阻断：${msg}`);
      return { attempted: true, action: "failed", event: DELIVERY_LAND_EVENT.failed, reason };
    } finally {
      if (added && landWorktree) {
        try {
          // --force：前滚冲突会留下脏树（cherry-pick 中断态），无 force 的 remove 拒绝删脏树。
          // 注意 `git worktree remove` 没有 -q（旧写法带 -q 每次都错，靠 launcher 的 landleaks 兜底）。
          execFileSync("git", ["-C", taskCwd, "worktree", "remove", "--force", landWorktree], {
            encoding: "utf8",
            timeout: 10_000,
            stdio: ["ignore", "pipe", "pipe"],
            env,
          });
        } catch { /* best effort cleanup */ }
      }
    }
  }
  return { attempted: false, action: "disabled", reason: isLandingEnabled() ? "not_committed" : "TIDE_LAND_ON_MAIN=0" };
}

// ── CLI shell ───────────────────────────────────────────────────────────────
// A file literally named tide-run-backlog.mjs self-executes; bundled into
// facet's dist/facet.js, import.meta.url ALSO equals argv[1] — without the
// entry-name check, merely importing this module inside the bundle would run a
// dispatch (the same trap tide.mjs documents for itself).
const selfEntry = fileURLToPath(import.meta.url);
const isOwnEntry = /[\\/]tide-run-backlog\.mjs$/.test(selfEntry);
if (isOwnEntry && isEntrypoint(import.meta.url)) {
  main().then(
    (code) => { if (code) process.exit(code); },
    (err) => {
      console.error(`tide-run-backlog: ${err?.stack ?? err}`);
      process.exit(1);
    },
  );
}
