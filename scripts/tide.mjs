#!/usr/bin/env node
// ── tide: query + manage tide fleets from the command line ──────────────────
//
// tide-run-backlog dispatches a backlog, but its ledger lives in a temp file no
// other process can find — so you can't ask "what's running? did it settle?"
// without re-reading the process. This is the missing COMMAND surface: one
// stable ledger (TIDE_DB or ~/.facet/tide.db) that dispatch writes and this
// tool reads/manages. Everything the conductor does is visible + steerable.
//
//   tide status [--json]                         # all waves + task counts + live?
//   tide budget status [--json]                  # global session budget + refusals
//   tide list [--wave <id>] [--json]             # tasks: id, change, status, gate
//   tide show <taskId> [--json]                  # one task + its event trail
//   tide events <taskId> [--json]                # raw task_events
//   tide watch [--since <iso|epoch-ms>] [--follow] [--once] [--json]
//                                                # tail: 卡终态 + wave.closed，一行一事件
//   tide admit --change <id> [--json]            # merge admission: three evidences, exit 0|1|2
//   tide review-state <taskId> --verdict pass|fail --reasons "r1;r2"
//                                                # reviewer files a verdict into review_ledger
//   tide findings list [--json]                  # open graded review findings (improvement inbox)
//   tide findings consume <fingerprint> --change <changeId>
//                                                # mark one finding consumed (idempotent; exit 1/2)
//   tide dispatch --changes a,b --repo <r> --cwd <w>
//                                    [--runner facet|acp] [--facet-harness dsh|acp]
//                                    [--harness doubao|claude] [--model <m>]
//                                    [--pack <ref> [--agent <id>]]
//                                    (delegates to tide-run-backlog on the SAME db)
//   tide ask <taskId> "text" [--harness dsh|acp] [--model <m>] [--cwd <dir>]
//                                                #  (facet chat --resume <its sessionId>)
//                                                #  --cwd 只在任务无 runCwd 记录时需要
//   tide role list|open <role>|chat <role> "…"   # 与岗位对话（带 persona 的会话；见 tide-role.mjs）
//   tide help | --help                           # usage, exit 0
//
// Read commands are pure ledger queries (no side effects). dispatch reuses the
// backlog driver. ask resumes the worker's own facet chat session IN the
// worktree the task recorded at dispatch time (`runCwd` on the card), so the
// operator no longer re-supplies --cwd (tide-chat-session-continuity). A task
// dispatched before that field existed has no recorded cwd: ask says so and
// asks for --cwd instead of silently starting a session in the tide repo.
//
// FACET_BIN (default `facet`) is the entry used wherever tide shells out to
// facet — no hardcoded `facet/cli/facet.js` repo path, so a machine with facet
// installed globally runs the same commands.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { runCwdOf } from "../server/tide-task-card.js";
import { readChangeApproval, writeChangeApproval } from "../lib/change-approval.js";
import { primaryHarness as ladderPrimary, DEFAULT_LADDER } from "../lib/harness-ladder.js";
import { canonicalHarnessName, facetHarnessName } from "../lib/harness-alias.js";
import { syncSqlRows, syncSqlLines, syncSqlExec } from "../lib/tide-sync-db.js";
import { pgUrlForLedgerFile } from "../lib/tide-pg-url.js";
import { DISPATCH_MODE_CATALOG, dispatchModeAdvice, modesForChange } from "../lib/dispatch-modes.js";

// Two different roots, deliberately distinct (measured 2026-12-11):
//   HOME_DIR — where THIS package's sibling scripts live (scripts/*.mjs next to
//              this file; becomes <pkg> when installed from npm)
//   REPO     — the CALLER's repository, i.e. cwd. The old single constant was
//              the script's parent, so an npm-installed `tide pair-repair foo`
//              defaulted --repo to node_modules/@finddatatechnology/facet-tide
//              and dispatched INTO the package.
const HOME_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const REPO = process.cwd();
const TIDE_COMMANDS = ["status", "budget", "list", "show", "events", "watch", "admit", "review-state", "findings", "dispatch", "ask", "cancel", "requeue", "wave", "pair-repair", "env-round", "reconcile", "closeout", "flow", "blueprint", "align", "direction", "role", "drive", "merge-queue", "inspect", "pool", "prioritize", "change", "digest", "dispatch-modes", "metrics", "retro"];

/**
 * The exec-type worker scripts this wrapper delegates to. They live in
 * `scripts/` beside this file in the source tree, and are INLINED into facet's
 * bundled CLI (see runTideScript) so a global install never needs them as
 * files. `resolveTideScript` is the transitional file fallback.
 */
export const TIDE_SCRIPTS = ["tide-run-backlog.mjs", "tide-pair-repair.mjs", "tide-env-round.mjs", "tide-drive.mjs", "tide-inspect.mjs", "tide-pool.mjs"];

/**
 * Resolve one worker script to an absolute path, in the order that makes the
 * three shipped shapes work (facet-cli-tide-script-selfsufficiency):
 *
 *   1. HOME_DIR/scripts/<name>       — the package's own sibling scripts
 *   2. TIDE_SCRIPTS_DIR/<name>       — explicit operator override
 *   3. path.resolve(REPO, "scripts", <name>) — the global CLI run from inside a
 *      paas-tide checkout (REPO = the caller's cwd)
 *
 * HOME first because the shipped package copy is the terminal answer; the env
 * override outranks the cwd guess because an explicit setting is a decision
 * while REPO is a heuristic (spec scenario「显式覆盖命中」: env beats REPO
 * fallback). When every candidate misses, the error LISTS ALL OF THEM — the
 * original defect was a bare `Cannot find module <one guess>` that named a path
 * nobody could have created (facet/cli/scripts/, which has never existed).
 */
export function resolveTideScript(
  name,
  { homeDir = HOME_DIR, repo = REPO, env = process.env, exists = existsSync } = {},
) {
  const tried = [path.join(homeDir, "scripts", name)];
  const envDir = String(env?.TIDE_SCRIPTS_DIR ?? "").trim();
  if (envDir) tried.push(path.resolve(envDir, name));
  tried.push(path.resolve(repo, "scripts", name));

  for (const candidate of tried) {
    if (exists(candidate)) return candidate;
  }
  const err = new Error(
    [
      `tide: 找不到 worker 脚本 ${name}——找过的路径：`,
      ...tried.map((p) => `  · ${p}`),
      envDir ? "" : "  （TIDE_SCRIPTS_DIR 未设置；设置它可显式指定脚本目录）",
      "全局安装的 facet 不需要这些文件（脚本已内联）；这一路径只服务源码树调试。",
    ]
      .filter(Boolean)
      .join("\n"),
  );
  err.code = "TIDE_SCRIPT_NOT_FOUND";
  err.tried = tried;
  throw err;
}

const isModuleMissing = (e) =>
  e?.code === "ERR_MODULE_NOT_FOUND" || /Cannot find module/.test(String(e?.message ?? ""));

// Literal specifiers on purpose: esbuild only inlines `import("<literal>")`.
// A computed specifier would silently leave the runtime import pointing at a
// file that is not in the package — the exact defect this change fixes.
const TIDE_SCRIPT_LOADERS = {
  // tide-drive 也要在进程内跑（2026-12-16 性能实测）：走子进程时每一拍都要重新
  // import 整棵依赖树（paths.js 的 storeDir 警告打了 51 次=51 个模块实例），
  // 单拍烧 74s CPU 且零业务输出，15s 的派发节拍被彻底拖垮。
  "tide-drive.mjs": () => import("./tide-drive.mjs"),
  "tide-run-backlog.mjs": () => import("./tide-run-backlog.mjs"),
  "tide-pair-repair.mjs": () => import("./tide-pair-repair.mjs"),
  "tide-env-round.mjs": () => import("./tide-env-round.mjs"),
  "tide-pool.mjs": () => import("./tide-pool.mjs"),
  // The merge queue's scheduler entry (tide-merge-queue-wiring 1.1): inlined
  // like the other exec scripts so a global install drives the same tick.
  "tide-merge-queue.mjs": () => import("./tide-merge-queue.mjs"),
};

/**
 * Run one worker script IN PROCESS (bundled) or as a resolved file (source-tree
 * fallback). `argv` is the script's own vector — no node/script prefix.
 *
 * In-process is the shipped path: the bundle contains all three modules, so a
 * global install works with no `scripts/` directory. The file fallback only
 * runs when the module cannot be LOADED (not when the script itself throws —
 * that must not run twice).
 */
export async function runTideScript(name, argv, { cwd = REPO, exec = execFileSync, resolve = resolveTideScript } = {}) {
  const load = TIDE_SCRIPT_LOADERS[name];
  let mod = null;
  if (load) {
    try {
      mod = await load();
    } catch (e) {
      if (!isModuleMissing(e)) throw e;
      mod = null;
    }
  }
  if (typeof mod?.main === "function") return await mod.main(argv);

  const scriptPath = resolve(name);
  exec(process.execPath, [scriptPath, ...argv], { cwd, stdio: "inherit" });
  return 0;
}

/** argv for the backlog driver, minus the script path (pure: assertable). */
/**
 * Version marker for the code actually running (b7's G12, 2026-12-12).
 *
 * There are TWO entry paths and they can differ:
 *   · `tide …` (the global shim) → `facet tide` → the INSTALLED bundle
 *     (dist/facet.js). It has NO scripts/ directory; all three scripts are
 *     inlined at package build time. A source-tree fix is invisible there
 *     until the package is rebuilt/reinstalled — measured tonight: G7/G11
 *     fixes pushed, `.facet` lanes still ran the 12-10 bundle.
 *   · `node <repo>/scripts/tide.mjs …` → the SOURCE modules (import() resolves
 *     beside this file). Fixes are live immediately.
 *
 * This constant lets a caller prove which tree answered: when run from the
 * source tree this is `source`; from the bundle this is `bundle`. `tide status`
 * and `tide dispatch` print it so an operator (and a verification lane) can
 * assert the running code contains the fix they care about.
 */
export const TIDE_CODE_ORIGIN =
  process.argv[1] && /[/\\]scripts[/\\]tide\.mjs$/.test(process.argv[1]) ? "source" : "bundle";

export function buildDispatchArgv(argv, dbPath) {
  const out = [
    "--changes", flagValue(argv, "changes"),
    "--repo", path.resolve(flagValue(argv, "repo", REPO)),
    "--cwd", path.resolve(flagValue(argv, "cwd", REPO)),
    "--db", dbPath,
  ];
  for (const k of ["runner", "facet-harness", "harness", "model", "limit", "max-rounds", "turn-deadline-ms", "pack", "agent", "fleet", "repos", "note", "role"]) {
    const v = flagValue(argv, k);
    if (v !== null) out.push(`--${k}`, v);
  }
  if (hasFlag(argv, "dry-run")) out.push("--dry-run");
  if (hasFlag(argv, "allow-in-flight")) out.push("--allow-in-flight");
  return out;
}

/** argv for the pair-repair driver, minus the script path (pure: assertable). */
export function buildPairRepairArgv(argv, changeId, dbPath) {
  const out = [
    changeId,
    "--repo", path.resolve(flagValue(argv, "repo", REPO)),
    "--cwd", path.resolve(flagValue(argv, "cwd", REPO)),
    "--db", dbPath,
  ];
  for (const k of ["wave", "harness", "model", "turn-deadline-ms"]) {
    const v = flagValue(argv, k);
    if (v !== null) out.push(`--${k}`, v);
  }
  if (hasFlag(argv, "dry-run")) out.push("--dry-run");
  if (hasFlag(argv, "json")) out.push("--json");
  if (hasFlag(argv, "status")) out.push("--status");
  return out;
}

/** Value of `--name` / `--name=value`, or `fallback` when absent/dangling. Pure over argv. */
export function flagValue(argv, name, fallback = null) {
  const flag = `--${name}`;
  const i = argv.indexOf(flag);
  if (i !== -1) {
    const v = argv[i + 1];
    // Dangling flag (`--db` at the end / followed by another `--flag` / empty)
    // must fall back instead of eating the next option as the value:
    // `tide list --db --json` used to resolve `--json` as a sqlite path.
    if (v === undefined || v === "" || (typeof v === "string" && v.startsWith("--"))) return fallback;
    return v;
  }
  const pref = `${flag}=`;
  const hit = argv.find((a) => typeof a === "string" && a.startsWith(pref));
  if (hit === undefined) return fallback;
  const value = hit.slice(pref.length);
  return value === "" ? fallback : value;
}

export function hasFlag(argv, name) {
  const flag = `--${name}`;
  return argv.some((a) => a === flag || (typeof a === "string" && a.startsWith(`${flag}=`)));
}

export function usageText() {
  return [
    "用法: tide <command> [options] [--db path] [--json]",
    "",
    "  status [--all]                 列波次：change 名 / 任务计数 / 状态 / 是否在跑；行尾括号是 (波次 id · fleet)",
    "                                 默认最近 10 个波次，--all 看全部",
    "  budget status                  全局 session 预算：free / 每额度剩余 / 最近拒绝记录",
    "  list [--wave <id>] [--all]     列任务：change 名 / 状态 / gate；行尾括号是 (taskId)",
    "                                 不给 --wave 时默认最近 10 个波次（--all 看全部）",
    "  show <taskId> [--all]          单个任务：摘要头（改名/状态/gate 人话/下一步/runCwd）+ 最近 10 条事件",
    "  events <taskId>                原始 task_events",
    "  watch [--since <iso|epoch-ms>] [--follow] [--once] [--json]",
    "                                 尾随台账：逐行打印卡终态（done/blocked/failed/cancelled）与 wave.closed；",
    "                                 缺省 --since=now；默认无 open 波时退出，--follow 常驻轮询，",
    "                                 --once 排空当前即退出（测试用），--json 每行一个事件对象",
    "  admit --change <id>            合并准入：读该 change 的 implement/review/verify 任务行与审核记录，",
    "                                 经 mergeGateFor 出 verdict/missing；exit 0=可合 1=不可合 2=用法错误或 change 无任务行",
    "           [--json]              结构化输出 {ok, changeId, missing, evidence, envGatedPending}",
    "  review-state <taskId> --verdict pass|fail --reasons \"r1;r2\"",
    "           [--as <审核岗>] [--json]",
    "                                 审核岗交结论：写 review_ledger（recordReview）；exit 0=pass 1=fail(已记 block) 2=用法/台账错",
    "                                 fail 必须带 --reasons；admit 随后读到这条结论",
    "  findings list [--json]         开放 findings：归档采集的分级评审发现里未被消费的那些",
    "                                 （按 blocker→should-fix→nit 排序；读 drive.improvement_findings 改进箱）",
    "  findings consume <fingerprint> --change <changeId>",
    "                                 标记某条 finding 已被某 change 消费（写 drive.findings_consumed，下一轮建议剔除）；",
    "                                 exit 0=已记 1=该指纹已消费过（幂等，不重复写）2=未知指纹/用法错误",
    "  dispatch-modes [--change <id>] [--peers <n>] [--goal] [--json]",
    "                                 派发/执行机制目录与现场信号：single / small-batch / goal-session；",
    "                                 给智能体按实际情况自主选择（不是固定路由），--change 带该 change 的体量判定",
    "  dispatch --changes a,b --repo <r> --cwd <w> [--runner facet|acp]",
    "           [--harness doubao|claude] [--model <m>] [--pack <ref> [--agent <id>]]",
    "           [--fleet <lane>] [--repos id:path[:branch],...]  # 不同 lane 可并行；--repos 开跨仓成对派发",
    "           [--limit <n>] [--max-rounds <n>]  # 每轮最多派几张 / 一次 run 最多几轮（默认 10；",
    "                                 每轮 settle 后对 queued 卡按 needs 再取，done 卡不重跑）",
    "           [--note \"...\"]  # 操作员约束，原文注入 worker 提示词（跨仓时指明另一仓路径等）",
    "                                 派发一个 backlog（同一个 db）",
    "  ask <taskId> \"text\"            对跑过/跑完的 worker 续问（facet chat --resume）",
    "                                  落在任务派发时记录的 runCwd（无需 --cwd）；旧任务无该字段时用 --cwd",
    "  cancel <taskId>                取消任务：写 intent、关 claim、停执行器、写 cancelled 终态（幂等）",
    "                                 取消波次最后一卡时自动关波（记 task.wave_auto_closed）",
    "           [--json]              结构化输出",
    "  wave close <waveId> [--force] [--operator <名字>] [--json]",
    "                                 关波：有非终态卡时拒绝并点名 taskId+status（exit 1）；",
    "                                 --force 强关并给每张留下的卡记 task.wave_forced_closed（带操作者）；",
    "                                 已 closed 幂等（exit 0）。修补 b7 的「只能 sqlite3 UPDATE wave_ledger」",
    "  requeue <taskId>               原位复活 blocked|cancelled 卡：回 ready、保同 wave，并清理孤儿 claim",
    "           [--reason \"...\"]       （task 终态但仍 active 的 claim 记 task.claim_orphan_cleaned）",
    "           [--json]               done 不可 requeue（那是事实）——整 change 重派用 dispatch --force-redo",
    "  pair-repair <changeId>         补对 half-landed 跨仓 change：只派 missing 仓，landed 零重跑",
    "           [--wave <id>] [--dry-run] [--json] [--status]",
    "  env-round <taskId>             只补环境门尾巴（gate=env_gated_pending 的任务）",
    "           [--wave <id>] [--tails] [--dry-run] [--json]",
    "  reconcile [--apply] [--json]   台账与仓库 change 落点对账：archived→done，elsewhere/superseded/orphaned 列出",
    "                                 默认只报告（零写入），--apply 显式写入，--json 结构化输出",
    "  closeout [--apply] [--change <id>] [--json]",
    "                                 已落地 change 的确定性收口（无 LLM）：openspec 归档 + phase=archived + merge 卡 done；",
    "                                 默认 dry-run，--apply 才提交/推送/写库",
    "  flow list [--json] [--dev]     内置开发流程模板及适用场景（完整 tide-full / 简易 tide-simple / 环境 tide-env-gated / 快修 tide-hotfix）",
    "  flow show <id|alias> [--json]  单个模板的节点、角色、模式与门禁",
    "  flow resolve <changeId> [--json] 按 PG change 行计算它选中的流程模板与原因",
    "  blueprint list|show <story>|board|audit [--product <id>] [--gates <file>] [--out <file>]",
    "                                 读产品蓝图 + 台账算故事级 verdict（同一纯函数的另一种渲染；",
    "                                 不需要台账也能跑，缺台账时按「未判」如实标注）",
    "  align [--strict] [--json]      蓝图 story 生命周期 × 活跃 change 的确定性对齐检查（只读；",
    "                                 漂移 exit 1，--strict 把未 pin 的 legacy 行也判失败）",
    "  direction plan|apply|status    方向演进处置：plan 产出 keep/quarantine/superseded/cancelled 表，",
    "           [--from <a.json>]      apply 按审阅后的计划批量落 PG 并归档终态 change 目录；",
    "           residue list|plan|    residue 盘点残留 worktree：quarantine 冻结、终态 change 先快照+",
    "           apply|history         ref 留档再移除，全部动作记 PG direction_residue_events；",
    "                                 支持 --json / --dry-run / --root <repo> / --include-orphan-merged",
    "  role list [--json]             岗位表：角色 / 当前 harness+model（rolePrefs）/ 工具面",
    "  role open <role> [--change <id>] [--harness h] [--model m] [--pack dir] [--cwd dir] [--json]",
    "                                 开带岗位 persona 的会话（facet chat --pack --agent）；--change 时",
    "                                 注入该 change 的计划与 gate 摘要，并写 role_sessions 行",
    "  role chat <role> \"text\"         续聊该岗位最近会话（facet chat --resume）",
    "  digest [--json] [--full] [--root <dir>] [--db <path>]",
    "                                 一条命令回答「进展如何」：产品面 / 在做什么 / 卡在哪 / 需拍板；",
    "                                 人读版 ≤30 行（--full 看明细），--json 给 AI；",
    "                                 台账缺失=「判不出」exit 2，绝不输出全零的正常样子",
    "  pool list [--wave <id>] [--db <path>] [--json]",
    "                                 工作池读面：当前池中任务（running/leased/offered/ready/queued）与槽位可用数",
    "  pool promote <taskId> [--json]   提权：将任务移至队列前端",
    "  pool pause <changeId> [--json]   暂停：该 change 的卡不再进任务队列",
    "  pool resume <changeId> [--json]  恢复：撤销 pause",
    "  pool pin <taskId> --slot <n> [--json]  指定槽位：任务只在指定槽位启动",
    "  pool unpin <taskId> [--json]     取消指定槽位",
    "  pool reprioritize <taskId> --level <n> [--json]  重设优先级（队列重排）",
    "  pool drain <changeId> [--json]   排空：该 change 的卡从队列移除",
    "  change approve|request-changes <changeId> [--note \"...\"] [--by <名字>] [--json]",
    "                                 方案审阅门：写 change 的 .openspec.yaml approval 键（approved|changes_requested）+",
    "                                 台账 change.approval 审计事件；proposed/changes_requested 的 change",
    "                                 drive 会具名跳过（change_awaiting_review / change_changes_requested）",
    "  metrics snapshot|backfill|show|history [--days N] [--json] [--db <path>]",
    "                                 评估基准快照：写每日桶指标（tide_metric_snapshots），show 对前",
    "                                 7 日中位基线判 up/down（minSamples=3，样本不足如实标注）",
    "  merge-queue --dry|--run [--max <n>] [--json] [--main-worktree <dir>] [--main-ref main]",
    "                                 合并队列调度入口（launcher 每 10min 一拍）：--dry 只列 landing-ready",
    "                                 的 change（全卡 done + merge 卡还开着）；--run 逐批 preview（rebase+快照+",
    "                                 判词）→ 全绿原子落 main（提交带 changeId）；红/超时只退该批；",
    "                                 merge_queue.* 事件写在 bl-<change>--merge 上（tide events 可读）；",
    "                                 判官 TIDE_PREVIEW_JUDGE=acceptance（默认，跑该 change 声明的验收命令）",
    "                                 | cmd（TIDE_PREVIEW_JUDGE_CMD）；没判官时 --run 具名拒绝，不假绿",
    "  help                           本用法",
    "",
    "读命令都支持 --json（结构化输出，供 AI/CI 消费）。",
    "facet 入口用 FACET_BIN 覆盖（默认 facet）；--facet-harness/--model 透传给 facet chat。",
    "快捷迭代（开发模式插件 / fast-sprint，走 facet 入口）：facet mode list|show|validate|use <id> --repo .；",
    "facet sprint plan|loop|status（看板 /sprint；对应技能 tide-sprint，见 tide-guide）。",
  ].join("\n");
}

/**
 * How to launch facet: FACET_BIN may be an executable on PATH (`facet`, `npx`)
 * or the packaged entry (`…/facet.js`) — a script path needs this node.
 */
export function facetLaunch(bin = process.env.FACET_BIN || "facet") {
  const value = String(bin ?? "").trim() || "facet";
  return /\.(?:c|m)?js$/i.test(value)
    ? { command: process.execPath, prefix: [value] }
    : { command: value, prefix: [] };
}

/**
 * Argument vector for `facet chat`. One builder for every tide→facet call site,
 * so the two seams cannot drift apart (and a test can assert the shape).
 */
export function facetChatArgs({
  prompt,
  work = null,
  harness = "acp",
  model = null,
  resume = null,
  json = false,
  bin = null,
  packRef = null,
  agentId = null,
  mode = "solo",
} = {}) {
  const launch = facetLaunch(bin ?? undefined);
  const args = [...launch.prefix, "chat", "--harness", harness];
  if (mode) args.push("--mode", String(mode));
  if (json) args.push("--json");
  if (work) args.push("--work", work);
  if (resume) args.push("--resume", resume);
  if (model) args.push("--model", model);
  if (packRef) args.push("--pack", packRef);
  if (agentId) args.push("--agent", agentId);
  args.push("--prompt", String(prompt ?? ""));
  return { command: launch.command, args };
}

/**
 * Where a follow-up turn must run (tide-chat-session-continuity D2).
 *
 * Order: an explicit `--cwd` always wins (operator override); otherwise the
 * `runCwd` the dispatcher recorded on the task's card. A task with neither —
 * anything dispatched before the field existed — has NO answer: returning the
 * tide repo would start a fresh session in the wrong directory and silently
 * answer a different conversation. So it returns an error the caller must
 * print and refuse on.
 */
export function resolveAskWork({ task = null, explicitCwd = null } = {}) {
  if (typeof explicitCwd === "string" && explicitCwd.trim()) {
    return { work: path.resolve(explicitCwd), source: "flag", error: null, message: null };
  }
  const runCwd = runCwdOf(task);
  if (!runCwd) {
    return {
      work: null,
      source: null,
      error: "TASK_RUN_CWD_MISSING",
      message: "该任务无 runCwd 记录（升级前派发），不猜目录——用 --cwd <worker 的 worktree> 指定后重试。",
    };
  }
  return { work: path.resolve(runCwd), source: "task", error: null, message: null };
}

/** One stable ledger unless the caller points elsewhere. */
function dbPathOf(argv, { create = true } = {}) {
  const fallback = process.env.TIDE_DB || path.join(homedir(), ".facet", "tide.db");
  // `--db <path>` / `--db=<path>`; empty or dangling flag falls back to the default.
  const p = flagValue(argv, "db", fallback) || fallback;
  if (create) mkdirSync(path.dirname(p), { recursive: true });
  return path.resolve(p);
}

const STATUS_MARK = { done: "✓", blocked: "✗", failed: "✗", ready: "·", running: "⟳", offered: "○", claimed: "◐", leased: "◑" };

function taskCounts(tasks) {
  const by = {};
  for (const t of tasks) by[t.status] = (by[t.status] || 0) + 1;
  return by;
}

const isLive = (tasks) => tasks.some((t) => ["running", "claimed", "leased"].includes(t.status));

/**
 * The states that keep a wave non-terminal — the same set the ledger refuses a
 * `wave close` on (lib/wave-ledger.js TASK_ACTIVE_STATES). Duplicated as a
 * literal because this module's renderer must answer for hand-built rows (and
 * a read face may run on a machine with no ledger module loaded at all).
 */
const NON_TERMINAL_STATES = Object.freeze(["queued", "offered", "leased", "running", "ready", "blocked"]);

const nonTerminalTasks = (tasks = []) => (tasks ?? []).filter((t) => NON_TERMINAL_STATES.includes(t?.status));

/** How many waves the human-readable `status` / `list` show before `--all`. */
export const DEFAULT_WAVE_LIMIT = 10;

/**
 * The changes a wave carries, derived from its tasks (tide-human-surface D1).
 *
 * The ledger already stores `changeId` on every task and the card's `title`;
 * the renderer used to throw both away and print `backlog-<ts>` instead — a
 * human then had to decode a timestamp to learn WHICH change a wave was about.
 * Deduped by changeId, first non-empty title wins, title falls back to the id.
 */
export function changeIdentities(tasks = []) {
  const byChange = new Map();
  for (const task of tasks ?? []) {
    const changeId = String(task?.changeId ?? "").trim();
    if (!changeId) continue;
    const title = String(task?.card?.title ?? "").trim() || changeId;
    const seen = byChange.get(changeId);
    if (!seen) byChange.set(changeId, { changeId, title });
    // A card WITHOUT a title falls back to the id; if a sibling card has the
    // real title, take it rather than keeping the placeholder.
    else if (seen.title === changeId && title !== changeId) seen.title = title;
  }
  return [...byChange.values()];
}

/** One structured wave row — shared by `status` and `status --json`. */
export function waveSummary(ledger, waveId, { queueHealth = null, fleetSummary = null, budgetRefusals = null } = {}) {
  const w = ledger.getWaveLedger(waveId) ?? {};
  const tasks = (() => { try { return ledger.listTaskLedger(waveId); } catch { return []; } })();
  const active = nonTerminalTasks(tasks);
  const row = {
    waveId,
    fleetId: w.fleetId ?? null,
    status: w.status ?? null,
    capacity: w.capacity ?? null,
    tasks: tasks.length,
    counts: taskCounts(tasks),
    changes: changeIdentities(tasks),
    live: isLive(tasks),
    // An open wave that still carries non-terminal cards: `tide status` must
    // say WHICH cards would have to be settled before `wave close` accepts
    // (tide-wave-recovery-cli 1.2).
    activeTasks: active.map((t) => ({ taskId: t.taskId ?? null, status: t.status ?? null })),
    activeCount: active.length,
  };
  if (queueHealth !== null) row.queueHealth = queueHealth;
  if (fleetSummary !== null) row.fleetSummary = fleetSummary;
  if (budgetRefusals !== null) row.budgetRefusals = budgetRefusals;
  return row;
}

/** Wave row → the one line a human scans (D2): change names first, ids last. */
export function waveHumanLine(row) {
  const names = (row?.changes ?? []).map((c) => c.title).join(", ") || "—";
  const total = row?.tasks ?? 0;
  const parts = Object.entries(row?.counts ?? {}).map(([k, n]) => `${k}=${n}`);
  // `ready=1/3` reads "1 of the wave's 3 tasks is ready"; the denominator is the
  // wave total, which is why an empty wave prints `tasks=0` instead.
  const counts = parts.length ? `${parts.join(" ")}/${total}` : "tasks=0";
  // `[open: 2 卡未终态]` — the denominator of "why won't wave close accept".
  // Hand-built rows (tests, other callers) may carry only `counts`, so fall
  // back to deriving the same number from it.
  const derivedActive = Object.entries(row?.counts ?? {})
    .filter(([status]) => NON_TERMINAL_STATES.includes(status))
    .reduce((n, [, c]) => n + c, 0);
  const activeCount = Number.isFinite(row?.activeCount) ? row.activeCount : derivedActive;
  const statusTag = row?.status === "open" && activeCount > 0
    ? `[open: ${activeCount} 卡未终态]`
    : `[${row?.status ?? "?"}]`;
  return `${names}  ${counts}  ${statusTag}${row?.live ? " [LIVE]" : ""}  (${row?.waveId} · ${row?.fleetId ?? "-"})`;
}

/** The last `task.gate` event's detail — where the gate verdict really lives. */
export function latestGateEvent(events = []) {
  for (let i = (events?.length ?? 0) - 1; i >= 0; i -= 1) {
    const e = events[i];
    // A `task.requeue` AFTER the gate invalidates it: requeue is the operator
    // (or the board) saying "judge THIS anew" — the pre-requeue verdict must
    // not keep suppressing dispatch (measured 2026-12-15: deepen 1.1 was
    // requeued with a fixed acceptance but the pool kept skipping it as
    // "ci-only waiting" off its stale gate; the fix survives only if the
    // stale verdict stops counting). Walk backwards and stop at the first of
    // gate/requeue.
    const kind = e?.kind ?? e?.type;
    if (kind === "task.requeue") return null;
    if (kind === "task.gate" && e?.detail && typeof e.detail === "object") return e.detail;
  }
  return null;
}

/**
 * gate is a string on old rows and `{verdict,missing,checks}` on new ones — and
 * on this ledger the task ROW usually has no gate at all: the verdict is
 * persisted as a `task.gate` task event. Reading only `task.gate` therefore
 * answers "未判" for a task that was judged `unknown`, which is the exact lie
 * this change exists to remove — so `show`/`list` pass the event trail in.
 */
export function gateView(task, events = null) {
  const fromRow = task?.gate ?? null;
  const gate = fromRow ?? latestGateEvent(events ?? []);
  const verdict = typeof gate === "string" ? gate : (gate?.verdict ?? null);
  const missing = Array.isArray(gate?.missing) ? gate.missing.filter(Boolean) : [];
  const failed = (Array.isArray(gate?.checks) ? gate.checks : [])
    .filter((c) => c?.status === "fail")
    .map((c) => c.id)
    .filter(Boolean);
  return { verdict, missing, failed };
}

const GATE_HUMAN = {
  pass: "四项检查全过，可以合",
  block: "有检查明确没过，不能合",
  unknown: "判不出（不算过），先补证据",
  env_gated_pending: "codeable 全过、环境尾巴没验（不算过）",
};

/** Gate verdict in words a human can act on — never a bare enum (spec: 拒绝原因可读). */
export function gateHuman(task, events = null) {
  const { verdict, missing, failed } = gateView(task, events);
  if (!verdict) return `未判 — 收敛后才出 gate 结论（现在只是 ${task?.status ?? "?"}）`;
  const base = GATE_HUMAN[verdict] ?? "未知判定，按不能合处理";
  const detail = missing.length ? `；缺 ${missing.join(" / ")}` : failed.length ? `；没过 ${failed.join(" / ")}` : "";
  return `${verdict} — ${base}${detail}`;
}

/** The one command a human should run next, given status + gate. */
export function nextStepHint(task, events = null) {
  const taskId = String(task?.taskId ?? "<taskId>");
  const status = task?.status ?? null;
  if (["running", "claimed", "leased", "offered"].includes(status)) {
    return `还在跑 — tide status 轮询（细节看 tide show ${taskId}）`;
  }
  const { verdict } = gateView(task, events);
  switch (verdict) {
    case "pass": return `能合 — tide-merge：对账产物、合 worker 分支、归档 change`;
    case "block": return `不能合 — tide ask ${taskId} "哪项没过、能不能修"，修不了就重派`;
    case "unknown": return `不能合 — tide ask ${taskId} "补证据/接 CI 探针"，unknown 永不算过`;
    case "env_gated_pending": return `codeable 可推进 — tide env-round ${taskId} 只补环境尾巴`;
    default: return `tide status 看这一波跑到哪；要追问 worker 用 tide ask ${taskId} "…"`;
  }
}

/** `(title)` suffix only when the card carries a distinct title. */
function taskLabel(task) {
  const taskId = String(task?.taskId ?? "");
  const changeId = String(task?.changeId ?? "").trim();
  const title = String(task?.card?.title ?? "").trim();
  const name = changeId || title || taskId;
  return title && title !== name ? `${name}（${title}）` : name;
}

/** Task row → change name first, taskId in the trailing parens (spec: list 人读行). */
export function taskHumanLine(task, events = null) {
  const { verdict } = gateView(task, events);
  const mark = STATUS_MARK[task?.status] || "?";
  return `${taskLabel(task)}  ${mark} [${task?.status ?? "?"}]  gate=${verdict ?? "未判"}  (${task?.taskId ?? ""})`;
}

function eventLine(e) {
  const at = e?.at ? new Date(e.at).toISOString().slice(11, 19) : "";
  const kind = e?.kind ?? e?.type ?? "";
  const detail = JSON.stringify(e?.evidence ?? e?.detail ?? "");
  return `  ${at} ${kind} ${detail.slice(0, 100)}`;
}

// ── tide watch (tide-watch-notify 1.1) ─────────────────────────────────────
// The ledger already records every terminal transition; what was missing is a
// resident READER, so a caller waits for the event instead of sleeping and
// polling `tide status`. One line per event, both tables.

/** The task states a watcher cares about — the same words the ledger writes. */
export const WATCH_TERMINAL_TARGETS = Object.freeze(["done", "blocked", "failed", "cancelled"]);

/** `--since <iso|epoch-ms>` → epoch ms; null = unusable (usage error). */
export function parseSinceMs(raw, fallback = Date.now()) {
  if (raw == null || String(raw).trim() === "") return fallback;
  const n = Number(raw);
  if (Number.isFinite(n)) return n;
  const t = Date.parse(String(raw));
  return Number.isFinite(t) ? t : null;
}

/** One event → the watch line, or null when it is not a terminal event. */
export function watchLineOf(e) {
  const to = e?.detail?.to;
  if (e?.kind === "task.transition" && WATCH_TERMINAL_TARGETS.includes(to)) {
    return `TASK ${e.taskId} -> ${to} (${e.detail.reason ?? "-"})`;
  }
  if (e?.kind === "wave.closed") return `WAVE ${e.waveId} closed`;
  return null;
}

/**
 * One drain round: merge both tables' rows after the cursors, oldest first,
 * terminal-filtered. Returns the picked events and the cursors advanced past
 * every row FETCHED (not only the picked ones), so a non-terminal row does not
 * sit in front of the cursor forever.
 *
 * shortcut: the cursor is `at` (ms) and the ledger queries are `at > cursor`,
 * so an event written in the same millisecond after a drain is invisible to
 * the next poll; upgrade to an id-based cursor if that window ever matters.
 */
export function watchBatch({ taskEvents = [], waveEvents = [], taskCursor = 0, waveCursor = 0 } = {}) {
  const nextTask = taskEvents.reduce((m, e) => Math.max(m, e?.at ?? 0), taskCursor);
  const nextWave = waveEvents.reduce((m, e) => Math.max(m, e?.at ?? 0), waveCursor);
  const picked = [
    ...taskEvents.filter((e) => watchLineOf(e) !== null).map((e) => ({ e, table: "task" })),
    ...waveEvents.filter((e) => watchLineOf(e) !== null).map((e) => ({ e, table: "wave" })),
  ].sort((a, b) => (a.e.at - b.e.at) || (a.table === b.table ? (a.e.id - b.e.id) : a.table === "task" ? -1 : 1));
  return { events: picked.map((p) => p.e), taskCursor: nextTask, waveCursor: nextWave };
}

/**
 * `tide show` in human mode (D4): a five-line summary head that answers "能不能
 * 合、为什么不能", then a FOLDED event trail. Full JSON stays behind `--json`;
 * a human never has to read a 30-line object to learn the next command.
 */
export function showHumanLines(task, events = [], { eventLimit = 10, all = false } = {}) {
  const mark = STATUS_MARK[task?.status] || "?";
  const lines = [
    `${taskLabel(task)}  ${mark} [${task?.status ?? "?"}]  (${task?.taskId ?? ""})`,
    `gate: ${gateHuman(task, events)}`,
    `下一步: ${nextStepHint(task, events)}`,
    `runCwd: ${runCwdOf(task) ?? "(无记录——升级前派发的任务；tide ask 需要 --cwd)"}`,
  ];
  const total = events.length;
  if (!total) {
    lines.push("事件: （无）");
    return lines;
  }
  const shown = all ? events : events.slice(-eventLimit);
  lines.push(`事件: 共 ${total} 条${all ? "" : `，显示最近 ${shown.length} 条（--all 看全部，--json 给全量对象）`}`);
  for (const e of shown) lines.push(eventLine(e));
  return lines;
}

/** `--all` or the DEFAULT_WAVE_LIMIT most recent waves (listWaves is newest-first). */
export function limitWaves(waveIds = [], { all = false, limit = DEFAULT_WAVE_LIMIT } = {}) {
  const ids = waveIds ?? [];
  return all ? [...ids] : ids.slice(0, limit);
}

/** The nine queueHealth keys the observability spec exposes, with honest zeros. */
export function queueHealthView(q = {}) {
  return {
    queued: q?.queued ?? 0,
    running: q?.running ?? 0,
    oldestQueuedMs: q?.oldestQueuedMs ?? null,
    overBudget: q?.overBudget ?? 0,
    degraded: q?.degraded === true,
    queuedExempt: q?.queuedExempt ?? 0,
    superseded: q?.superseded ?? 0,
    droppedStale: q?.droppedStale ?? 0,
    stalledIgnitions: q?.stalledIgnitions ?? 0,
  };
}

/** Per-lane rollup from already-summarised waves; same fleetId = one lane. */
export function fleetSummaries(waveRows) {
  const byFleet = new Map();
  for (const row of waveRows) {
    const fleetId = row.fleetId ?? null;
    let lane = byFleet.get(fleetId);
    if (!lane) {
      lane = { fleetId, capacity: null, liveCount: 0, waveIds: [] };
      byFleet.set(fleetId, lane);
    }
    if (Number.isFinite(row.capacity)) {
      lane.capacity = lane.capacity === null ? row.capacity : Math.max(lane.capacity, row.capacity);
    }
    if (row.live === true) lane.liveCount += 1;
    lane.waveIds.push(row.waveId);
  }
  return [...byFleet.values()];
}

/** Budget CLI view: the four decision numbers plus the durable refusal window. */
export function budgetStatusView(status = {}, refusals = []) {
  status = status ?? {};
  return {
    free: status.free ?? 0,
    perHourRemaining: status.perHourRemaining ?? 0,
    childrenRemaining: status.childrenRemaining ?? 0,
    limits: status.limits ?? {},
    // facet-slot-classes 1.2: who holds the pool, and how much overdraft is left
    // for merge/emergency cards. Read here so `tide budget status --json` answers
    // "why was my card refused, and is the emergency class still open".
    live: status.live ?? 0,
    liveByClass: status.liveByClass ?? { normal: 0, merge: 0, emergency: 0 },
    emergencyHeadroom: status.emergencyHeadroom ?? 0,
    refusals: (refusals ?? []).map((r) => ({
      taskId: r.taskId ?? null,
      slotClass: r.slotClass ?? null,
      reason: r.reason ?? null,
      live: r.live ?? null,
      openedInWindow: r.openedInWindow ?? null,
      children: r.children ?? null,
      at: r.at ?? null,
    })),
  };
}

/**
 * The newest wave that carries a task row for `changeId` (design D: 找含该
 * change 任务行的最近波次). `listWaves` is newest-first, so the first hit wins.
 *
 * `tide admit` no longer scopes to this one wave (`collectAcrossWaves` below
 * aggregates every wave's rows by taskId — a plan re-dispatched card by card
 * spreads one card per wave, and one wave's slice used to hide the rest). This
 * reader remains for callers that need "where did this change most recently
 * run": the newest wave, its full task list. Returns `{waveId, tasks}` or null
 * when the ledger has no row for the change at all (the caller turns that into
 * exit 2, never a fabricated "ok").
 *
 * Read failures are NOT "no rows": swallowing them used to answer exit 2
 * ("change 在台账里没有任何任务行") for a corrupt/locked ledger — a fact about a
 * change nothing proved. They also must not skip one unreadable wave and judge
 * an older one: that verdict would belong to a different attempt. Both cases
 * throw `TIDE_ADMIT_LEDGER_READ`; only a successfully-read ledger with zero
 * matching rows answers `null`.
 */
export function findChangeWave(ledger, changeId) {
  const id = String(changeId ?? "").trim();
  if (!id) return null;
  const hasByChange = !!ledger && typeof ledger.listTaskLedgerByChange === "function";
  if (!ledger || (typeof ledger.listWaves !== "function" && !hasByChange)) {
    // A caller without a ledger is a wiring bug, not a statement about the change.
    throw admitLedgerReadError("缺少 listWaves", "调用方没有接台账");
  }
  if (hasByChange) {
    // 2026-12-19 PG N+1：一次 `WHERE change_id = ?`（idx_task_ledger_change）代替
    // 遍历全部波次——旧路一轮 drive 打 21,404 次 `WHERE wave_id = ?`（见
    // lib/wave-ledger.js listTaskLedgerByChange 注释）。行序 created_at DESC =
    // listWaves 的新→旧，第一行的 waveId 就是「最近波次」。
    let all = [];
    try { all = ledger.listTaskLedgerByChange(id) ?? []; }
    catch (err) { throw admitLedgerReadError(`change ${id}`, err); }
    const mine = all.filter((t) => t?.changeId === id);
    if (mine.length === 0) return null;
    const waveId = mine[0]?.waveId ?? null;
    if (waveId == null) return null;
    // 原语义：返回该波次的**完整**任务表（不只本 change 的行）。
    let tasks = [];
    try { tasks = ledger.listTaskLedger(waveId) ?? []; }
    catch (err) { throw admitLedgerReadError(`wave ${waveId}`, err); }
    if (!tasks.some((t) => t?.changeId === id)) tasks = mine.filter((t) => t?.waveId === waveId);
    return { waveId, tasks };
  }
  let waveIds = [];
  try { waveIds = ledger.listWaves({}) ?? []; }
  catch (err) { throw admitLedgerReadError("listWaves", err); }
  for (const waveId of waveIds) {
    let tasks = [];
    try { tasks = ledger.listTaskLedger(waveId) ?? []; }
    catch (err) { throw admitLedgerReadError(`wave ${waveId}`, err); }
    if (tasks.some((t) => t?.changeId === id)) return { waveId, tasks };
  }
  return null;
}

/** `TIDE_ADMIT_LEDGER_READ` — a read failure, never "no rows". */
function admitLedgerReadError(what, cause) {
  const err = new Error(`台账读取失败（${what}）：${cause?.message ?? cause}`);
  err.code = "TIDE_ADMIT_LEDGER_READ";
  err.cause = cause;
  return err;
}

/**
 * Cross-wave task read face (tide-admit-review-cross-wave 1.1): EVERY task row
 * of `changeId`, aggregated over ALL waves. `listWaves` is newest-first and a
 * taskId is unique per ledger, so the first row seen for a taskId is its newest
 * — a re-dispatch that lands one card per wave still hands the judge the whole
 * set instead of "whichever wave happened to carry the last card".
 *
 * Two kinds of bookkeeping rows are NOT stage evidence and are dropped:
 *   · the merge placeholder card (`bl-<change>--merge`): its acceptance IS this
 *     judgement — admitting on its own verdict is circular (tide-blueprint's
 *     board drops the same card's gate events for the same reason);
 *   · the pre-plan whole-change card (`bl-<changeId>`): once the change also has
 *     per-task implement rows, that legacy single card has been superseded by
 *     the plan. While it is the ONLY implement row it remains the evidence (a
 *     legacy change is still judged by its one card).
 *
 * Returns `{waveId, waveCount, tasks}` — `waveId` is the newest wave carrying a
 * row (provenance for the verdict event + the human header), NOT the judging
 * scope. Returns null only when a successfully-read ledger has zero rows for the
 * change; read failures throw `TIDE_ADMIT_LEDGER_READ` (fail closed, same rule
 * as `findChangeWave`).
 */
export function collectAcrossWaves(ledger, changeId) {
  const id = String(changeId ?? "").trim();
  if (!id) return null;
  const hasByChange = !!ledger && typeof ledger.listTaskLedgerByChange === "function";
  if (!ledger || (typeof ledger.listWaves !== "function" && !hasByChange)) {
    throw admitLedgerReadError("缺少 listWaves", "调用方没有接台账");
  }
  const byTask = new Map();
  const carrying = new Set();
  let newestWave = null;
  const see = (t, waveId) => {
    if (t?.changeId !== id) return;
    if (newestWave == null) newestWave = waveId;
    carrying.add(waveId);
    const taskId = String(t?.taskId ?? "");
    // Newest-first: the first row for a taskId is its latest (a taskId is the
    // ledger's primary key; the guard also keeps duplicate-shape callers sane).
    if (!taskId || byTask.has(taskId)) return;
    byTask.set(taskId, t);
  };
  if (hasByChange) {
    // 2026-12-19 PG N+1：一次 `WHERE change_id = ?` 索引查询（created_at DESC）
    // 代替「listWaves 全表 → 逐波 listTaskLedger」的 21,951 次循环。
    let rows = [];
    try { rows = ledger.listTaskLedgerByChange(id) ?? []; }
    catch (err) { throw admitLedgerReadError(`change ${id}`, err); }
    for (const t of rows) see(t, t?.waveId ?? null);
  } else {
    let waveIds = [];
    try { waveIds = ledger.listWaves({}) ?? []; }
    catch (err) { throw admitLedgerReadError("listWaves", err); }
    for (const waveId of waveIds) {
      let rows = [];
      try { rows = ledger.listTaskLedger(waveId) ?? []; }
      catch (err) { throw admitLedgerReadError(`wave ${waveId}`, err); }
      for (const t of rows) see(t, waveId);
    }
  }
  if (byTask.size === 0) return null;
  const rows = [...byTask.values()];
  const isMergeCard = typeof ledger.isMergeAdmissionCard === "function"
    ? ledger.isMergeAdmissionCard
    : (t) => String(t?.kind ?? "") === "merge";
  const kept = rows.filter((t) => !isMergeCard(t));
  const legacyId = `bl-${id}`;
  const planImplementExists = kept.some((t) => t.taskId !== legacyId && (t.kind ?? "implement") === "implement");
  const tasks = kept.filter((t) =>
    // A legacy whole-change card is the ONLY implement evidence until the plan
    // supplies per-task cards; after that it is stale bookkeeping, not a stage.
    !(t.taskId === legacyId && planImplementExists));
  return { waveId: newestWave, waveCount: carrying.size, tasks };
}

/**
 * Stable JSON for admission-detail comparison (2026-12-20): the ledger moved to
 * PostgreSQL, whose `jsonb` reorders object keys on read (length/lexical), so
 * the write-on-change guard's raw JSON.stringify compared differently ordered
 * keys and appended an identical `task.merge_admission` on every drive tick
 * (measured 34,900 rows / 48h). Sort keys recursively; ignore `waveId` because
 * provenance is not part of the judgment.
 */
export function canonicalAdmissionJson(value) {
  // 不变式：本函数的输出 MUST 等于「JSON.stringify 落库 → PG jsonb 按规范序读回」
  // 之后再按同一套规则序列化的结果。只有满足这条，去重才真的不会每拍漏判。
  // 两个 `undefined` 语义就是照 JSON.stringify 抄的，不是自选：
  //   · 对象键值为 undefined → 该键被丢弃（JSON.stringify 也丢），读回也没有这个键；
  //   · 数组元素为 undefined（或稀疏数组的空洞）→ 落成 `null`（JSON.stringify
  //     就写 `[null]`），读回是 `[null]`。所以这里也必须给 `null`；早先「丢弃」
  //     会把 `[1, undefined]` 规范成 `[1]`，与读回的 `[1,null]` 永不等 → 每拍
  //     重写，正是本 change 要根治的病。必须用 `Array.from` 而不是 `.map`：
  //     `.map` 会跳过稀疏数组的空洞，`join` 把空洞拼成空串（`[,1]`），与
  //     `JSON.stringify([,1]) === "[null,1]"` 的读回结果不等。
  // 数组元素顺序仍然敏感（join 保序）。
  // 顶层 undefined 兜成 "null" 只为守住「返回字符串」这一条（调用侧
  // sameAdmissionDetail 已先挡掉空 detail，不会走到这里）。
  if (value === undefined) return "null";
  if (Array.isArray(value)) return `[${Array.from(value, canonicalAdmissionJson).join(",")}]`;
  if (value && typeof value === "object") {
    const keys = Object.keys(value).filter((k) => value[k] !== undefined).sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalAdmissionJson(value[k])}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

export function sameAdmissionDetail(prev, detail) {
  if (!prev || !detail) return false;
  const { waveId: _prevWave, ...p } = prev;
  const { waveId: _nextWave, ...d } = detail;
  return canonicalAdmissionJson(p) === canonicalAdmissionJson(d);
}

/**
 * Write-on-change 折叠的判定（纯函数，scope 写死在这里）：
 * 只有 `task.merge_admission` 且与最新一条 detail 键序无关地相等时才折叠
 * （返回 true = 不写）。其它 kind 的写入行为不变——永远写（返回 false），
 * 这是 proposal「其它 kind 的写入行为不变」的判据。
 */
export function shouldFoldTaskEvent(kind, prevDetail, detail) {
  if (kind !== "task.merge_admission") return false;
  return sameAdmissionDetail(prevDetail, detail);
}

/**
 * The NEWEST `task.merge_admission` detail in an already-fetched event list
 * (`listTaskEvents` order = ascending `id`), or `null` when there is none.
 *
 * Pure on purpose. The guard's correctness rests on "newest, not oldest": a
 * target keeps a sparse history of DISTINCT verdicts (ok → blocked → ok …), so
 * comparing against the first row would re-open the per-tick rewrite this
 * change closes the moment a second distinct verdict lands — a property that
 * used to be observable only by running the CLI twice and counting rows. Here
 * it is a plain unit test over rows.
 *
 * A row whose detail is absent reads as `null`, which `sameAdmissionDetail`
 * turns into "write": a trail we cannot compare is re-recorded, never assumed
 * unchanged. Rows of other kinds are skipped (callers may hand over a full
 * trail, not only the pre-filtered one).
 */
export function newestMergeAdmissionDetail(rows = []) {
  if (!Array.isArray(rows)) return null;
  for (let i = rows.length - 1; i >= 0; i -= 1) {
    if (rows[i]?.kind === "task.merge_admission") return rows[i].detail ?? null;
  }
  return null;
}

/**
 * `mergeGateFor`'s answer, narrowed to the contract `--json` promises:
 * `{ok, changeId, missing[], evidence, envGatedPending[]}` — and nothing else,
 * so a consumer can rely on the key set (spec tide-merge-admission-cli).
 * Absent pieces become empty lists, never `undefined` keys.
 *
 * The 止血 seam (merge-steward-lane 1.2) reports WHICH channel answered the
 * verify stage inside `evidence.verify[]` (`kind: "verify-row" |
 * "implement-gate-detail"`) rather than as a sixth top-level key: the five-key
 * set is asserted byte-exact by test/tide-admit.test.mjs ("--json 的键集就是
 * spec 承诺的那五个"), and widening it is a spec delta for
 * tide-merge-admission-cli — not something a reader change may do silently.
 */
export function admitView(result = {}) {
  const evidence = result?.evidence ?? {};
  const verifyRows = Array.isArray(evidence.verify) ? [...evidence.verify] : [];
  // `verifySource` is part of the `--json` contract (merge-steward-lane 1.2):
  // the verify stage is answered by a ROW or by the implement card's verifier
  // `task.gate`. A consumer that cannot tell them apart would read the 止血
  // stand-in as a full stage. `mergeGateFor`'s own word wins; a bare view is
  // classified from its rows so direct callers of this projection read the same
  // value as the CLI.
  const verifySource = typeof result?.verifySource === "string" && result.verifySource
    ? result.verifySource
    : verifyRows.some((e) => e?.kind === "implement-gate-detail")
      ? "implement-gate-detail"
      : verifyRows.length
        ? "verify-row"
        : "missing";
  return {
    ok: result?.ok === true,
    changeId: result?.changeId ?? null,
    // 2026-12-19 (tide-archived-change-readibility): archiving is a fact a
    // reader needs, not a substitute for the verdict — an archived change's
    // evidence is exactly what a later audit re-reads, so the judgment still
    // runs and this field only says where the change landed. `null` while the
    // change is active; `{path}` once archived.
    archived: result?.archived && typeof result.archived === "object" && result.archived.path
      ? { path: String(result.archived.path) }
      : null,
    missing: Array.isArray(result?.missing) ? [...result.missing] : [],
    evidence: {
      implement: Array.isArray(evidence.implement) ? [...evidence.implement] : [],
      review: Array.isArray(evidence.review) ? [...evidence.review] : [],
      verify: verifyRows,
    },
    envGatedPending: Array.isArray(result?.envGatedPending) ? [...result.envGatedPending] : [],
    verifySource,
    // Registered-but-undispatched placeholder cards (merge-steward-lane 5.2):
    // each entry names the row, the lane that must run it and the command that
    // files its conclusion, so `missing` is actionable instead of merely true.
    nextActions: Array.isArray(result?.nextActions) ? result.nextActions.map((a) => ({ ...a })) : [],
  };
}

/**
 * `tide admit` human face: each stage's taskId + verdict, then the missing
 * segments in the exact `<taskId>:<stage>` spelling `mergeGateFor` produced, so
 * a reader can hand the same string to `tide ask`. Missing is always printed —
 * "nothing missing" is a verdict, not something to leave silent. When the
 * caller knows which wave the rows came from, the header names it: since
 * tide-admit-review-cross-wave the judgement aggregates every wave's rows, so a
 * multi-wave answer says "跨 N 波聚合" and names only the newest wave — naming a
 * single wave as the scope would now be false.
 */
export function admitHumanLines(view, { waveId = null, waveCount = 1, verifySource = null } = {}) {
  const v = admitView(view);
  const scope = waveId
    ? Number(waveCount) > 1
      ? `（跨 ${Number(waveCount)} 波聚合，最新 ${waveId}）`
      : `（波次 ${waveId}）`
    : "";
  const lines = [`tide admit: ${v.changeId ?? "(unknown)"} — ${v.ok ? "可合" : "不可合"}${scope}`];
  // Archiving is a NOTE on the verdict, not a replacement for it: an archived
  // change's evidence stays readable, and the verdict word (可合/不可合) is what
  // a reader searches for. Only the no-rows case (below) answers 已归档 alone,
  // because there is no verdict to state.
  if (v.archived) lines.push(`  归档: 已归档于 ${v.archived.path}（判词仅供历史留证）`);
  const stages = [
    ["implement", v.evidence.implement, (e) => `status=${e?.status ?? "?"} gate=${e?.gate ?? "未判"}`],
    ["review", v.evidence.review, (e) => `verdict=${e?.verdict ?? "未表态"}`],
    ["verify", v.evidence.verify, (e) => `verdict=${e?.verdict ?? "未表态"} gate=${e?.gate ?? "未判"}${e?.envGatedPending ? " env_gated_pending" : ""}`],
  ];
  for (const [stage, rows, describe] of stages) {
    if (!rows.length) {
      lines.push(`  ${stage.padEnd(9)} （无任务行）`);
      continue;
    }
    for (const row of rows) lines.push(`  ${stage.padEnd(9)} ${row?.taskId ?? "?"}  ${describe(row)}`);
  }
  lines.push(v.missing.length ? `  缺失: ${v.missing.join(", ")}` : "  缺失: （无）");
  // Which channel answered the verify stage: a verify ROW, or the implement
  // card's verifier `task.gate` (止血 seam). A reader who cannot see the
  // difference would treat a stand-in as a full stage. The caller's
  // `verifySource` (mergeGateFor's own word) wins; otherwise the projection's
  // own classification talks — one rule, two faces, never two spellings.
  const source = typeof verifySource === "string" && verifySource ? verifySource : v.verifySource;
  const VERIFY_SOURCE = {
    "verify-row": "verify 任务行",
    "implement-gate-detail": "实现卡 task.gate（byRole=verifier 四检全 pass）",
    missing: "无",
  };
  lines.push(`  证据来源: verify ← ${VERIFY_SOURCE[source] ?? source}`);
  for (const a of v.nextActions) {
    lines.push(`  下一动作: ${a.stage} 占位卡 ${a.taskId} 已登记未派发（status=${a.status ?? "?"}）`);
    lines.push(`           派发: ${a.action}`);
    lines.push(`           落账: ${a.filing}`);
  }
  if (v.envGatedPending.length) lines.push(`  环境尾巴待验: ${v.envGatedPending.join(", ")}`);
  if (!v.ok) lines.push(`  补证据后重跑: tide admit --change ${v.changeId}`);
  return lines;
}

/** Read the in-cell task engine from a separate CLI process (no drain boot). */
async function cliQueueHealth() {
  try {
    const engine = await import("../task-engine.js");
    // The CLI has no booted engine; load the persisted records once, silently,
    // so `status --json` reports the same queue the cell's /api/ready sees.
    if ((engine.allRecords?.() ?? []).length === 0) engine.loadTasks?.({ quiet: true });
    const health = engine.queueHealth({ budgetOf: engine.resolveBudgetFor });
    return queueHealthView(health);
  } catch {
    return queueHealthView(null);
  }
}

/** Compute cross-repo pairing info for a wave from its tasks. */
export async function computeWavePairing(ledger, waveId) {
  const { evaluateCrossRepoPairing } = await import("../server/tide-gate.js");
  const tasks = (() => { try { return ledger.listTaskLedger(waveId); } catch { return []; } })();
  const groups = new Map();
  for (const task of tasks) {
    const pairId = task.card?.source?.tide?.pairId;
    const changeId = task.changeId;
    if (pairId && changeId) {
      const key = `${pairId}|${changeId}`;
      if (!groups.has(key)) {
        const repos = task.card?.source?.tide?.repos ?? [];
        groups.set(key, { pairId, changeId, repos, children: [] });
      }
      // Ledger stores task.repo as the repo PATH; pairing keys by id.
      const byPath = new Map(groups.get(key).repos.map((r) => [r.path, r.id]));
      groups.get(key).children.push({
        taskId: task.taskId,
        repoId: byPath.get(task.repo) ?? task.repo,
        status: task.status,
      });
    }
  }
  const pairing = [];
  for (const [, g] of groups) {
    const landed = g.children.filter(c => c.status === "done").map(c => c.repoId);
    const repoIds = g.repos.map(r => r.id);
    const missing = repoIds.filter(id => !landed.includes(id));
    const pairingResult = evaluateCrossRepoPairing({ repos: g.repos.map(r => ({ id: r.id })), landed: Object.fromEntries(landed.map((id) => [id, true])) });
    pairing.push({
      pairId: g.pairId,
      changeId: g.changeId,
      repos: g.repos.map(r => r.id),
      landed,
      missing,
      verdict: pairingResult.verdict,
      reason: pairingResult.reason,
      ok: pairingResult.ok,
      children: g.children,
    });
  }
  return pairing;
}

// ── findings: read/consume face over the archive findings inbox ──────────────
// The archive sweep captures graded review findings into `wave_events`
// (kind=`drive.improvement_findings`); `tide drive` merges the still-open ones
// into `drive.proposal_suggestions`. The proposer lane, after filing a change,
// marks each finding it acted on here so the next round drops it. Same ledger
// tables and the same read collapse as `tide-drive.mjs::collectOpenFindings`
// (imported lazily — this verb, like `blueprint`, must work without the
// better-sqlite3 module the main ledger needs).
export const FINDINGS_INBOX_KIND = "drive.improvement_findings";
export const FINDINGS_CONSUMED_KIND = "drive.findings_consumed";

function jsonRowsViaSqlite(db, statement) {
  // PG 优先（2026-12-19 直连面迁移）：PG 是台账后端时走 PgSyncDatabase。
  // 显式非默认 sqlite 路径（--db <tmp>）压过继承来的 TIDE_PG_* —— 否则测试子进程
  // 的 findings 读面仍会打到生产库（与 ledger 分支同一隔离口径）。
  if (pgUrlForLedgerFile(db)) return syncSqlRows(statement);
  const out = execFileSync("sqlite3", ["-json", "-cmd", ".timeout 5000", db, statement], {
    encoding: "utf8",
    maxBuffer: 32 << 20,
  }).trim();
  if (!out) return [];
  try {
    return JSON.parse(out);
  } catch {
    throw new Error(`sqlite3 -json returned unparseable output: ${out.slice(0, 200)}`);
  }
}

function sqlExecViaSqlite(db, statement) {
  if (pgUrlForLedgerFile(db)) { syncSqlExec(statement); return; }
  execFileSync("sqlite3", ["-cmd", ".timeout 5000", db, statement], { stdio: "ignore" });
}

/**
 * `tide findings list [--json]` / `tide findings consume <fp> --change <id>`.
 * Exit: 0 = ok / consumed; 1 = already consumed (idempotent, no write);
 *       2 = usage error or unknown fingerprint (no write).
 *
 * IO is injectable so `node --test` drives the real code against a fixture
 * ledger — the CLI path is what the proposer calls, so the test must not
 * substitute a private copy of the collapse logic.
 */
export async function findingsMain(argv = [], {
  db = dbPathOf(argv),
  sqlRows = jsonRowsViaSqlite,
  sqlWrite = sqlExecViaSqlite,
  now = Date.now,
  log = console.log,
  error = console.error,
} = {}) {
  const sub = argv[0] ?? null;
  const asJson = argv.includes("--json");
  if (sub !== "list" && sub !== "consume") {
    error("tide findings 只支持 list 与 consume：tide findings list [--json] | tide findings consume <fingerprint> --change <id>");
    return 2;
  }

  const { collectOpenFindings, consumedFingerprints } = await import("./tide-drive.mjs");

  const readState = () => {
    const inboxRows = sqlRows(
      db,
      `SELECT detail FROM wave_events WHERE wave_id='drive' AND kind='${FINDINGS_INBOX_KIND}' ORDER BY id ASC`,
    );
    const consumedRows = sqlRows(
      db,
      `SELECT detail FROM wave_events WHERE wave_id='drive' AND kind='${FINDINGS_CONSUMED_KIND}' ORDER BY id ASC`,
    );
    return {
      open: collectOpenFindings({ inboxRows, consumedRows }),
      consumed: consumedFingerprints(consumedRows),
    };
  };

  let state;
  try {
    state = readState();
  } catch (e) {
    error(`tide findings: 台账不可读（${db}）：${e?.message ?? e}`);
    return 1;
  }

  if (sub === "list") {
    const { open } = state;
    if (asJson) {
      log(JSON.stringify({ db, count: open.length, findings: open }, null, 2));
      return 0;
    }
    for (const finding of open) {
      const text = String(finding.text ?? "").replace(/\s+/g, " ").slice(0, 200);
      log(`${finding.fingerprint}  ${String(finding.severity).padEnd(10)}  ${finding.changeId}  ${finding.category ?? "-"}  ${text}`);
    }
    log(`${open.length} open finding(s)`);
    return 0;
  }

  // consume <fingerprint> --change <changeId>
  const fingerprint = String(argv[1] ?? "").trim();
  const changeId = String(flagValue(argv, "change", "") ?? "").trim();
  if (!fingerprint || fingerprint.startsWith("--") || !changeId) {
    error("tide findings consume 需要 <fingerprint> 与 --change <changeId>");
    return 2;
  }
  if (state.consumed.has(fingerprint)) {
    error(`tide findings: ${fingerprint} 已被消费过（幂等，未重复写）`);
    return 1;
  }
  if (!state.open.some((finding) => finding.fingerprint === fingerprint)) {
    error(`tide findings: 未知指纹 ${fingerprint}（不在开放清单，未写入）`);
    return 2;
  }
  const at = Number(now());
  const detail = JSON.stringify({ fingerprint, consumedBy: changeId, at });
  sqlWrite(
    db,
    `INSERT INTO wave_events (wave_id, kind, detail, at) VALUES ('drive','${FINDINGS_CONSUMED_KIND}','${detail.replace(/'/g, "''")}',${at})`,
  );
  log(`tide findings: consumed ${fingerprint} → ${changeId}`);
  return 0;
}

async function main(rawArgv) {
  let argv = rawArgv;
  // Allow the global `--db <path>` flag before the subcommand (both spellings):
  // `tide --db <tmp>/x.db list --all --json` / `tide --db=<tmp>/x.db list ...`
  if (argv[0] === "--db" && argv[1] && !argv[1].startsWith("--") && argv[2] && !argv[2].startsWith("--")) {
    argv = [argv[2], ...argv.slice(3), "--db", argv[1]];
  } else if (typeof argv[0] === "string" && argv[0].startsWith("--db=") && argv[0].length > "--db=".length && argv[1] && !argv[1].startsWith("--")) {
    argv = [argv[1], ...argv.slice(2), argv[0]];
  }
  const cmd = argv[0] ?? null;

  // `findings` is a ledger READ face plus one event write. It runs BEFORE the
  // ledger import for the same reason `blueprint` does: the CLI talks sqlite3
  // directly, so the proposer lane can list/consume findings on a machine
  // where better-sqlite3 is unavailable.
  if (cmd === "findings") {
    return await findingsMain(argv.slice(1), { db: dbPathOf(argv) });
  }

  // `blueprint` is a read face over blueprints + the story aggregator. It must
  // run BEFORE the ledger import: the ledger needs better-sqlite3 and opens (or
  // creates) a DB, and a read-only story view must not depend on either — a
  // machine without the native module still answers honestly ("未判").
  if (cmd === "blueprint") {
    const { blueprintMain } = await import("./tide-blueprint.mjs");
    return await blueprintMain(argv.slice(1), { root: REPO });
  }

  if (cmd === "commitment") {
    // `tide commitment metrics [--json]` — 承诺链 5 指标（ontology/landing 闭环的只读读数源）
    if (argv[1] !== "metrics") {
      process.stderr.write("用法: tide commitment metrics [--json] [--root <repo-root>] [--db <ledger.db>] [--no-ledger]\n");
      return 2;
    }
    const { commitmentMain } = await import("./tide-commitment-metrics.mjs");
    return commitmentMain(argv.slice(2));
  }

  if (cmd === "align") {
    const { alignMain } = await import("./tide-align.mjs");
    return await alignMain(argv.slice(1));
  }

  if (cmd === "direction") {
    const { directionMain } = await import("./tide-direction.mjs");
    return await directionMain(argv.slice(1));
  }

  // `role` opens a persona conversation. It owns its own role_sessions table in
  // the same tide db, and `role list` needs neither facet nor the db — so it
  // runs before the ledger import for the same reason `blueprint` does.
  if (cmd === "role") {
    const { roleMain } = await import("./tide-role.mjs");
    return await roleMain(argv.slice(1), { root: REPO, dbPath: dbPathOf(argv) });
  }

  // `digest` is the one-command answer to「进展如何」(add-progress-digest): four
  // sections, human ≤30 lines, `--json` for agents. Mounted BEFORE the ledger
  // import: the spec's negative case is 「台账缺失 → 判不出 + exit 2」, and
  // opening the ledger first would CREATE an empty db and turn that into a
  // normal-looking all-zero page. `root` stays digest's own module-relative
  // default; `--root` overrides. `dbPath` carries --db/TIDE_DB forward.
  if (cmd === "digest") {
    const { digestMain } = await import("./tide-digest.mjs");
    return await digestMain(argv.slice(1), { dbPath: dbPathOf(argv, { create: false }) });
  }

  const ledger = await import("../lib/wave-ledger.js");
  ledger.configureWaveLedgerDb(dbPathOf(argv), { explicit: hasFlag(argv, "db") });

  // 2026-12-18：台账已积累 1.8 万波次，status --json 全量序列化输出 64MB
  // （消费者拿不住、计算 O(N) 且每波次都跑异步配对）。缺省只取最近 N 个，
  // 全量须显式 --all。人的读面（非 json）不受影响（只看 open 波次）。
  const waves = () => {
    try {
      const all = ledger.listWaves({});
      if (hasFlag(argv, "all")) return all;
      const i = argv.indexOf("--recent");
      const n = i >= 0 ? Number(argv[i + 1]) : 50;
      return Number.isFinite(n) && n > 0 ? all.slice(0, n) : all.slice(0, 50);
    } catch { return []; }
  };
  const tasksOf = (waveId) => {
    try { return ledger.listTaskLedger(waveId); } catch { return []; }
  };
  const json = hasFlag(argv, "json");

  if (cmd === null || cmd === "help" || cmd === "--help" || cmd === "-h") {
    // An explicit help request is not a usage error: print and exit 0. Bare
    // `tide` has always done that; `help` used to fall through to exit 2.
    console.log(usageText());
    return 0;
  }

  if (cmd === "budget") {
    if (argv[1] !== "status") {
      console.error("tide budget 只支持 status：tide budget status [--json] [--db path]");
      return 2;
    }
    const view = budgetStatusView(
      ledger.sessionBudgetStatus(),
      ledger.listBudgetRefusals({ limit: 20 }),
    );
    if (json) {
      // facet-slot-classes 1.2: label with the backend the numbers came from.
      // `dbPathOf` is the argv file path, which the ledger IGNORES when PG env
      // is set — a readout pointing at a sqlite file that holds 0 of the rows
      // is how "the numbers are wrong" gets misdiagnosed.
      console.log(JSON.stringify({ db: ledger.ledgerBackendLabel?.() ?? dbPathOf(argv), ...view }, null, 2));
      return 0;
    }
    const { limits, refusals } = view;
    console.log(`tide budget: free=${view.free} perHourRemaining=${view.perHourRemaining} childrenRemaining=${view.childrenRemaining}`);
    console.log(`limits: maxLive=${limits.maxLive} maxNewPerHour=${limits.maxNewPerHour} maxChildrenPerSession=${limits.maxChildrenPerSession}`);
    if (!refusals.length) console.log("refusals: (none)");
    else for (const r of refusals) console.log(`  ${r.taskId ?? "-"}  ${r.reason}  live=${r.live} openedInWindow=${r.openedInWindow} children=${r.children}`);
    return 0;
  }

  if (cmd === "dispatch-modes") {
    const changeArg = flagValue(argv, "change") ?? flagValue(argv, "changes");
    const peersRaw = flagValue(argv, "peers");
    const peerSmallCount = peersRaw == null ? 0 : Number(peersRaw);
    const sameGoal = hasFlag(argv, "goal") || hasFlag(argv, "same-goal");
    let advice;
    let rows = null;
    let changeId = null;
    if (changeArg) {
      changeId = String(changeArg).split(",")[0].trim();
      try { rows = ledger.listTaskLedgerByChange(changeId); } catch { rows = []; }
      if (!rows || rows.length === 0) {
        if (json) console.log(JSON.stringify({ ok: false, code: "no_ledger_rows", changeId, hint: "该 change 在台账中没有任务行；先看 tide status/list 或确认 change 已派发", modes: DISPATCH_MODE_CATALOG }, null, 2));
        else {
          console.error(`tide dispatch-modes: 台账里没有 ${changeId} 的任务行（无法判体量）`);
          console.error("  可用机制: " + DISPATCH_MODE_CATALOG.map((m) => m.id).join(" / ") + "；先 tide dispatch-modes 看完整目录");
        }
        return 1;
      }
      advice = modesForChange(rows, { peerSmallCount: Number.isFinite(peerSmallCount) ? peerSmallCount : 0, sameGoal });
      advice.changeId = changeId;
    } else {
      advice = dispatchModeAdvice({ peerSmallCount: Number.isFinite(peerSmallCount) ? peerSmallCount : 0, sameGoal });
    }
    if (json) {
      console.log(JSON.stringify({ ok: true, changeId, ...advice }, null, 2));
      return 0;
    }
    console.log("tide dispatch-modes: 派发/执行机制目录（能力清单；智能体按现场自主选择）");
    if (advice.profile) {
      const p = advice.profile;
      console.log(`change=${changeId} size=${p.size} (acceptance=${p.acceptanceCount}, files=${p.fileCount}; 大卡阈值 acceptance≥3 或 files≥4)`);
      console.log(`建议: ${advice.recommendedMode}（${advice.note}）`);
    }
    for (const m of advice.modes) {
      const mark = m.recommended ? "★" : "·";
      const avail = m.available ? "" : " [当前不适用]";
      console.log(`${mark} ${m.id}${avail} — ${m.label}`);
      console.log(`    入口: ${m.command}`);
      console.log(`    适用: ${m.whenToUse}`);
      if (m.reason) console.log(`    现场: ${m.reason}`);
      if (m.warning) console.log(`    注意: ${m.warning}`);
      console.log(`    红线: ${m.guardrail}`);
    }
    return 0;
  }

  if (cmd === "status") {
    // Which code tree is answering (G12): a source-tree fix is invisible to
    // the global bundle until the package is rebuilt. One line, first line.
    if (!json) console.log(`code: ${TIDE_CODE_ORIGIN}${TIDE_CODE_ORIGIN === "source" ? " (source-tree fixes are live)" : " (installed package — rebuild to publish source fixes)"}`);
    // Which ledger is answering (2026-12-24 读面统一): without the pump's
    // TIDE_PG_* env the CLI used to fall back to ~/.facet/tide.db (a frozen
    // snapshot) and report "no waves" for a ledger that was running. Name the
    // source on its own line so a readout can never be mistaken for the live one.
    if (!json) {
      let backend = "";
      try { backend = ledger.ledgerBackendLabel?.() ?? ""; } catch { backend = ""; }
      backend = String(backend || dbPathOf(argv));
      if (backend.startsWith("pg:postgresql://")) backend = `postgres ${backend.slice("pg:postgresql://".length)}`;
      else if (backend.startsWith("pg:")) backend = `postgres ${backend.slice(3)}`;
      else backend = `${backend}（sqlite 快照：设 TIDE_PG_* 或写 ~/.facet/tide-pg.env 才读活台账）`;
      console.log(`data: ${backend}`);
    }
    const ids = waves();
    if (json) {
      // env_gated_pending tails survive wave closure (tide-env-gated-round 2.2):
      // a wave that ended at exit 4 leaves "which tails are still owed" here, so
      // `tide env-round` can pick them up without re-deriving from logs.
      let envGatedTails = [];
      try {
        const { queryEnvGatedTails, envTailsStorePath } = await import("./tide-env-round.mjs");
        envGatedTails = queryEnvGatedTails({ storePath: envTailsStorePath(dbPathOf(argv)) });
      } catch {
        // no store / old db: an empty list, never a fabricated tail
      }
      // Cross-repo pairing info (tide-cross-repo-partial-repair): compute per wave
      const base = ids.map((id) => waveSummary(ledger, id));
      const lanes = fleetSummaries(base);
      const queue = await cliQueueHealth();
      const refusals = ledger.listBudgetRefusals({ limit: 20 });
      const wavesWithPairing = await Promise.all(base.map(async (s, i) => ({
        ...s,
        queueHealth: queue,
        fleetSummary: lanes.find((lane) => (lane.fleetId ?? null) === (s.fleetId ?? null)) ?? null,
        budgetRefusals: refusals,
        pairing: await computeWavePairing(ledger, ids[i]),
      })));
      console.log(JSON.stringify({ db: dbPathOf(argv), waves: wavesWithPairing, envGatedTails }, null, 2));
      return 0;
    }
    if (ids.length === 0) {
      console.log(`tide: 无波次（db ${dbPathOf(argv)}）。用 dispatch 起一个。`);
      return 0;
    }
    const shown = limitWaves(ids, { all: hasFlag(argv, "all") });
    for (const waveId of shown) console.log(waveHumanLine(waveSummary(ledger, waveId)));
    if (shown.length < ids.length) {
      console.log(`（只显示最近 ${shown.length} 个波次，共 ${ids.length} 个；--all 看全部，--json 永远全量）`);
    }
    return 0;
  }

  if (cmd === "list") {
    const waveId = flagValue(argv, "wave");
    const allWaves = waves();
    const all = hasFlag(argv, "all");
    const ids = waveId ? [waveId] : limitWaves(allWaves, { all });
    if (json) {
      // --json is the script/AI face: never limited, same as `status --json`.
      const jsonIds = waveId ? [waveId] : allWaves;
      // Card-face projection (tide-plan-per-card-pack G5): `role` is read from
      // the SAME source the claim path uses (`taskRoleOf`) so `list --json` and
      // `show`'s `task.claimed` detail cannot disagree about one card — b7 saw
      // list answer null while the event said `hc-architect`.
      const { taskRoleOf } = await import("../server/tide-dispatch.js");
      const rows = jsonIds.map((wid) => ({
        waveId: wid,
        tasks: tasksOf(wid).map((t) => ({ ...t, role: taskRoleOf(t) })),
      }));
      console.log(JSON.stringify({ db: dbPathOf(argv), waves: rows }, null, 2));
      return 0;
    }
    for (const wid of ids) {
      const ts = tasksOf(wid);
      if (!ts.length) continue;
      const names = changeIdentities(ts).map((c) => c.title).join(", ") || "—";
      console.log(`\n# ${names}  (${wid})`);
      for (const t of ts) {
        // The gate verdict lives in the task's event trail, not on its row (see
        // gateView); listing a task without it would print "未判" for a judged task.
        const events = (() => { try { return ledger.listTaskEvents(t.taskId); } catch { return null; } })();
        console.log(`  ${taskHumanLine(t, events)}`);
      }
    }
    if (!waveId && !all && allWaves.length > ids.length) {
      console.log(`\n（只看了最近 ${ids.length} 个波次，共 ${allWaves.length} 个；--all 看全部）`);
    }
    return 0;
  }

  if (cmd === "show") {
    const taskId = argv[1];
    const t = ledger.getTask(taskId);
    if (!t) { console.error(`tide: no task ${taskId}（tide list 看任务 id）`); return 1; }
    const events = ledger.listTaskEvents(taskId);
    // runCwd is the dispatch-recorded worktree (tide-chat-session-continuity):
    // shown so `tide ask`'s landing spot is discoverable before running it.
    const runCwd = runCwdOf(t);
    if (json) {
      console.log(JSON.stringify({
        task: { taskId: t.taskId, changeId: t.changeId, status: t.status, attempt: t.attempt, gate: t.gate, deliverable: t.deliverable, runCwd },
        events,
      }, null, 2));
      return 0;
    }
    for (const line of showHumanLines(t, events, { all: hasFlag(argv, "all") })) console.log(line);
    return 0;
  }

  if (cmd === "events") {
    const taskId = argv[1];
    const events = ledger.listTaskEvents(taskId);
    // Spec: `events --json` is the event ARRAY itself (not wrapped), so a caller
    // can pipe it straight into jq.
    if (json) console.log(JSON.stringify(events));
    else for (const e of events) console.log(JSON.stringify(e));
    return 0;
  }

  if (cmd === "watch") {
    // Resident terminal-event reader (tide-watch-notify 1.1). The coordinator
    // used to learn "the lane finished" by sleeping and polling `tide status`;
    // the ledger already writes every terminal transition, so one subscription
    // here is the event stream. Exit posture: --once drains and exits (tests);
    // otherwise keep polling while any wave is open and exit 0 when none is;
    // --follow never exits on its own.
    const sinceRaw = flagValue(argv, "since");
    const since = parseSinceMs(sinceRaw);
    if (since === null) {
      console.error("tide watch: --since 需为 ISO 时间或 epoch 毫秒（例：--since 2026-12-12T00:00:00Z）");
      return 2;
    }
    const once = hasFlag(argv, "once");
    const follow = hasFlag(argv, "follow");
    const pollMs = 2000;
    let taskCursor = since;
    let waveCursor = since;
    const drain = () => {
      const taskEvents = ledger.taskLedgerEnabled?.() === false
        ? []
        : ledger.listTaskEventsSince(taskCursor);
      const batch = watchBatch({
        taskEvents,
        waveEvents: ledger.listWaveEventsSince(waveCursor),
        taskCursor,
        waveCursor,
      });
      taskCursor = batch.taskCursor;
      waveCursor = batch.waveCursor;
      for (const e of batch.events) {
        if (json) console.log(JSON.stringify({ ...e, line: watchLineOf(e) }));
        else console.log(watchLineOf(e));
      }
      return batch.events.length;
    };
    drain();
    if (once) return 0;
    // Loop until every wave is closed; --follow ignores that exit, forever.
    const anyOpenWave = () => {
      try { return ledger.countOpenWaves() > 0; } catch { return false; }
    };
    while (follow || anyOpenWave()) {
      await new Promise((r) => setTimeout(r, pollMs));
      drain();
    }
    return 0;
  }

  if (cmd === "admit") {
    // Merge admission read-face (openspec:expose-tide-merge-admission). The
    // judgement itself already exists (`mergeGateFor`); until now nothing in
    // production called it, so "can this change merge?" was answered orally.
    // This verb is the reader: ledger rows → mergeGateFor → verdict + an
    // auditable `task.merge_admission` event. It never writes done/merged.
    const positional = argv[1] && !String(argv[1]).startsWith("--") ? argv[1] : null;
    const rawChange = flagValue(argv, "change") ?? positional;
    // `--change --json` used to read the flag itself as the change id and then
    // blame the ledger ("change --json 没有任何任务行"). A flag-looking or empty
    // value is a usage error — exit 2 with usage, not a verdict about a change
    // nobody named.
    const changeId = rawChange != null && !String(rawChange).startsWith("--") ? String(rawChange).trim() : "";
    if (!changeId) {
      console.error("tide admit 需要 --change <change-id>：tide admit --change <id> [--json]");
      return 2;
    }
    let found;
    try { found = collectAcrossWaves(ledger, changeId); }
    catch (err) {
      // Fail closed: an unreadable ledger/row is not "no task rows", and judging
      // from a partially-read ledger would answer for evidence nobody saw.
      console.error(`tide admit: ${err?.message ?? err}`);
      return 2;
    }

    // 2026-12-19: an archived change still has its task rows, so without this
    // the reader keeps answering 「可合」for work already archived (the handoff
    // for memory-longmemeval-retrieval expected 「已归档」and got 「可合」). But
    // archiving must not switch OFF the judgment: an archived change's evidence
    // is exactly what a later audit re-reads. So `archived` is answered in
    // ADDITION to the verdict — the human line keeps 可合/不可合 as the headline
    // and adds a 「归档: …」note, `--json` carries `archived: {path}` (null while
    // active).
    let archivedPath = null;
    let openspecRoots = null;
    try {
      const { resolveOpenspecRoots, findArchivePath } = await import("./tide-reconcile.mjs");
      openspecRoots = resolveOpenspecRoots();
      archivedPath = findArchivePath(changeId, openspecRoots.archive) ?? null;
    } catch {
      // A root scan failure is not evidence of "not archived"; leave null and
      // let the normal judgment answer (it must not block a real verdict).
      archivedPath = null;
    }

    if (!found) {
      // An old change archived before the plan existed has no rows at all.
      // That is 已归档, not a usage error — but with no rows there is nothing
      // to judge, so the only honest answer is the archive fact.
      if (archivedPath) {
        if (json) {
          console.log(JSON.stringify({
            ok: true,
            changeId,
            archived: { path: archivedPath },
            missing: [],
            evidence: { implement: [], review: [], verify: [] },
            envGatedPending: [],
            verifySource: null,
            nextActions: [],
          }, null, 2));
        } else {
          console.log(`tide admit: ${changeId} — 已归档（台账无任务行，不评估）`);
          console.log(`  归档落点: ${archivedPath}`);
        }
        return 0;
      }
      console.error(`tide admit: change ${changeId} 在台账里没有任何任务行（先 dispatch，或 tide list 看已有任务）`);
      return 2;
    }
    // Cross-wave read faces (tide-admit-review-cross-wave 1.1): task rows are
    // aggregated over ALL waves and review verdicts are ranked by `at` per
    // taskId, so "a pass filed in an older wave, no row in the newest one" reads
    // pass — never a silent downgrade to "never reviewed". Both the cross-wave
    // task reader and the cross-wave review reader are required together: half a
    // read face would answer for evidence it never saw.
    if (typeof ledger.listReviewsAcrossWaves !== "function") {
      console.error("tide admit: 台账模块缺跨波审核读面（listReviewsAcrossWaves）——读不全 ≠ 没有证据");
      return 2;
    }
    // Only THIS change's rows: `mergeGateFor` also admits rows with no
    // changeId (a caller may pass one change's cards unwrapped); a change-less
    // row in a mixed wave must not count as one of this change's evidences.
    const tasks = found.tasks.filter((t) => t?.changeId === changeId);
    let reviews = [];
    try { reviews = ledger.listReviewsAcrossWaves(changeId); }
    catch (err) {
      console.error(`tide admit: 台账读取失败（listReviewsAcrossWaves ${changeId}）：${err?.message ?? err}`);
      return 2;
    }
    const { mergeGateFor } = await import("../server/tide-task-plan.js");
    // verify-only 计划（2026-12-21）：实现早于计划存在，tasks.yaml 只声明
    // verifier 卡（tide-harness-doubao-cdp / tide-harness-three-lane-routing）。
    // 这类 change 没有 implement 行是计划形态，不是缺证——否则 admit 永远不可满足。
    let verifyOnlyPlan = false;
    try {
      const planFile = path.join(REPO, "openspec", "changes", String(changeId).trim(), "tasks.yaml");
      if (existsSync(planFile)) {
        const rawPlan = (await import("js-yaml")).default.load(readFileSync(planFile, "utf8"));
        const kinds = Array.isArray(rawPlan?.tasks) ? rawPlan.tasks.map((t) => t?.kind) : [];
        verifyOnlyPlan = kinds.length > 0 && !kinds.includes("implement") && kinds.includes("verify");
      }
    } catch { /* unreadable plan → keep the strict answer (an implement row is still owed) */ }
    // The 止血 reader (merge-steward-lane 1.1/1.2): a legacy change carries ONE
    // implement card, so the verify stage has no ROW to read. `mergeGateFor`
    // accepts the same evidence `probe-role-dispatch-compliance` reads — the
    // card's latest `task.gate` detail with byRole=verifier — but only if the
    // caller hands it a reader. This is that reader: the event trail of one
    // task, newest `task.gate` first (both writer shapes are unwrapped by
    // `verifierGateEvidenceOf`).
    //
    // Read EAGERLY, before the judgment: a verdict is written to
    // `task_events` by `mergeGateFor` itself, so a ledger read that fails
    // halfway must abort the run (exit 2) instead of recording a "missing
    // verify" that only means "could not read".
    const gateDetails = new Map();
    let gateReadError = null;
    // combined 判官卡（--review-verify，kind=review）也是 verify 段的证据源
    // （mergeGateFor 的 combined-judge-card 通道）——2026-12-21 实测只预读
    // implement 卡导致该通道永远落空，所有 combined change 的 verify 段永远缺。
    for (const t of tasks.filter((x) => (x.kind ?? "implement") === "implement" || String(x.taskId ?? "").endsWith("--review-verify"))) {
      try {
        // 只读 gate/requeue 两类（`latestGateEvent` 的语义边界，见其注释：走到
        // requeue 即止）。2026-12-19 实测：SELECT * 全读一个 merge 卡的轨迹是
        // 31MB / 80 行（gate 每行 ~450KB），inspect 逐个 admit 把它拖成每轮分钟级。
        gateDetails.set(t.taskId, latestGateEvent(ledger.listTaskEvents(t.taskId, { kinds: ["task.gate", "task.requeue"] })));
      } catch (err) {
        gateReadError = err;
        break;
      }
    }
    if (gateReadError) {
      console.error(`tide admit: 台账读取失败（task_events，verify 回退证据）：${gateReadError?.message ?? gateReadError}`);
      console.error("tide admit: 本次求值不作准入依据（读不全 ≠ 没有证据）");
      return 2;
    }
    const gateDetailOf = (taskId) => gateDetails.get(taskId) ?? null;
    // `recordEvent` is the ledger's own event writer — same signature
    // (taskId, kind, {detail, now}) `mergeGateFor` calls it with — plus two
    // additions the raw writer could not give us:
    //   · `waveId` in the detail: provenance for the trail (the newest wave that
    //     carries rows). The VERDICT is cross-wave — it judges every wave's rows
    //     by taskId — but a reader still needs to know which wave the trails ran
    //     under;
    //   · a failure latch: the spec makes the trace a MUST, so a verdict that
    //     could not be recorded is never presented as if it were auditable.
    let eventError = null;
    // Write-on-change (2026-12-15): `tide admit` is re-run every drive tick for
    // every open merge change — measured 378 task.merge_admission events in
    // 10 minutes across 53 targets, the single largest writer against the
    // shared ledger (62% of all task_events writes), which exhausted the 10s
    // busy_timeout for concurrent heartbeat writers. The spec's MUST is "every
    // admission JUDGEMENT is auditable", not "every poll appends a row": an
    // unchanged verdict for the same target collapses onto the newest row.
    const newestAdmission = (taskId) => {
      try {
        // 只读 task.merge_admission（下方只找这一类，见循环）。同上：全读的代价是
        // 把整条轨迹（最多 31MB）搬进内存只为看最后几行。
        const rows = ledger.listTaskEvents(taskId, { kinds: ["task.merge_admission"] }) ?? [];
        return newestMergeAdmissionDetail(rows);
      } catch { /* unreadable trail → write (fail-open toward the audit) */ }
      return null;
    };
    const recordEvent = (taskId, kind, payload = {}) => {
      try {
        const detail = { ...(payload?.detail ?? {}), waveId: found.waveId };
        // 只对 merge_admission 读上一条；其它 kind 不读也不算（写入行为不变）。
        const prev = kind === "task.merge_admission" ? newestAdmission(taskId) : null;
        if (shouldFoldTaskEvent(kind, prev, detail)) return;
        ledger.recordTaskEvent(taskId, kind, { ...payload, detail });
      } catch (err) {
        eventError = err;
      }
    };
    // A7 硬闸（tide-commitment-chain-gate）：声明了 commitment.json 的 change
    // 必须五段链 lint ok 才可准入；没声明（loadCommitmentGate → null）的存量
    // change 判据原样。段名 `commitment-chain` 落在既有 missing[] 里。
    let commitment = null;
    try {
      const { loadCommitmentGate } = await import("../lib/commitment-chain-store.js");
      commitment = loadCommitmentGate(changeId, { roots: openspecRoots ?? undefined });
    } catch {
      commitment = null;
    }
    const result = mergeGateFor({ changeId, tasks, reviews, recordEvent, gateDetailOf, verifyOnlyPlan, commitment });
    // Archiving is reported alongside the verdict, never instead of it
    // (2026-12-19): an archived change keeps its evidence, and a later audit
    // must still be able to read the judgment. `archivedPath` is null while the
    // change is active; `admitView`/`admitHumanLines` surface it as `archived`.
    if (archivedPath) result.archived = { path: archivedPath };
    if (eventError) {
      console.error(`tide admit: 判定无法留痕（task.merge_admission 写入失败）：${eventError?.message ?? eventError}`);
      console.error("tide admit: 本次求值不作准入依据（先修台账写入，再重跑）");
      return 2;
    }
    const view = admitView(result);
    if (json) {
      console.log(JSON.stringify(view, null, 2));
    } else {
      for (const line of admitHumanLines(view, { waveId: found.waveId, waveCount: found.waveCount, verifySource: result.verifySource })) console.log(line);
      // 调度岗 12-12 巡检：缺 review/verify 有两种债——计划缺卡（补卡才解）
      // vs 卡在判词未落（等/补判即可）。读面分开，steward 不再对缺段计划干试。
      const segMissing = view.missing.filter((m) => m === "review" || m === "verify");
      if (segMissing.length) {
        const db = dbPathOf(argv, { create: false });
        const have = (m) => {
          try {
            const q = `SELECT COUNT(*) FROM task_ledger WHERE change_id='${String(view.changeId ?? "").replace(/'/g, "''")}' AND (kind='${m}' OR (task_id LIKE '%--review-verify'))`;
            const n = pgUrlForLedgerFile(db)
              ? (syncSqlLines(q)[0] ?? "0").trim()
              : execFileSync("sqlite3", ["-cmd", ".timeout 5000", db, q], { encoding: "utf8" }).trim();
            return Number(n) > 0;
          } catch { return false; }
        };
        const noCard = segMissing.filter((m) => !have(m));
        const cardNoVerdict = segMissing.filter((m) => have(m));
        if (noCard.length) console.log(`  hint: 计划缺 ${noCard.join("/")} 段——不是等证据，是 openspec/changes/${view.changeId ?? "<change>"}/tasks.yaml 没有对应卡；先加卡（kind: review / verify）再重派`);
        if (cardNoVerdict.length) console.log(`  hint: ${cardNoVerdict.join("/")} 卡存在（可能是 docs-only 合并的 --review-verify 卡）但判词未落账——让该岗跑完或 tide regate 补判，不必补卡`);
      }
    }
    return view.ok ? 0 : 1;
  }

  if (cmd === "review-state") {
    // The reviewer's executable exit (merge-steward-lane 2.1 / design 决策 2).
    // `recordReview` has always been able to write a verdict; until now no CLI
    // verb called it, so a review role "filing a conclusion" meant a human
    // typing into the coordinator's session. This verb writes the row the
    // admission gate reads (`latestReviewFor`), and its exit code carries the
    // same 0/1 meaning as `tide admit`: 0 = this verdict does not block, 1 =
    // filed but not mergeable, 2 = nothing was written.
    //
    // Verdict vocabulary: the ledger's own set is pass|block (REVIEW_VERDICTS);
    // the operator-facing word for "not mergeable" is `fail`. `fail` is stored
    // as `block` — one row shape, one reader — and `block` is accepted as the
    // synonym it is.
    const positional = argv[1] && !String(argv[1]).startsWith("--") ? String(argv[1]).trim() : "";
    const taskId = positional || String(flagValue(argv, "task") ?? "").trim();
    const rawVerdict = String(flagValue(argv, "verdict") ?? "").trim().toLowerCase();
    const verdict = rawVerdict === "pass" ? "pass" : rawVerdict === "fail" || rawVerdict === "block" ? "block" : null;
    const reasons = [flagValue(argv, "reasons"), flagValue(argv, "reason")]
      .filter((v) => v != null)
      .flatMap((v) => String(v).split(";"))
      .map((s) => s.trim())
      .filter(Boolean);
    const reviewer = String(flagValue(argv, "as") ?? process.env.TIDE_REVIEWER ?? process.env.USER ?? "reviewer").trim() || "reviewer";
    if (!taskId || !verdict) {
      console.error('tide review-state 需要: tide review-state <taskId> --verdict pass|fail --reasons "r1;r2" [--as 审核岗] [--json]');
      return 2;
    }
    if (verdict === "block" && reasons.length === 0) {
      // Same rule as recordReview, checked here so the message names the flag
      // instead of echoing a validator error: 打回必须说清为什么.
      console.error('tide review-state: --verdict fail 必须带 --reasons "为什么"（打回的理由是下一轮的唯一线索）');
      return 2;
    }
    let task = null;
    try { task = ledger.getTask(taskId); }
    catch (err) {
      console.error(`tide review-state: 台账读取失败：${err?.message ?? err}`);
      return 2;
    }
    if (!task) {
      console.error(`tide review-state: 没有任务 ${taskId}（tide list 看任务 id）`);
      return 2;
    }
    if (!task.changeId) {
      console.error(`tide review-state: 任务 ${taskId} 没有 changeId，无法挂审核结论（旧行缺字段，先 tide show ${taskId} 核对）`);
      return 2;
    }
    if (!["review", "verify"].includes(task.kind)) {
      // Not fatal — a change-level verdict on an implement card is still a
      // legitimate ledger row — but the admission gate matches verdicts to
      // review/verify task ids, so a typo here would look like "filed" and
      // count for nothing.
      console.error(`tide review-state: 提示 — ${taskId} 是 ${task.kind ?? "implement"} 卡，admit 只按 review/verify 卡的任务 id 取结论`);
    }
    let row = null;
    try {
      row = ledger.recordReview(task.waveId, { changeId: task.changeId, reviewer, verdict, reasons, taskId });
    } catch (err) {
      console.error(`tide review-state: 写入失败（未落台账）：${err?.message ?? err}`);
      return 2;
    }
    if (!row) {
      console.error("tide review-state: 写入未返回记录（未落台账）");
      return 2;
    }
    if (json) {
      console.log(JSON.stringify({
        taskId: row.taskId,
        waveId: row.waveId,
        changeId: row.changeId,
        reviewer: row.reviewer,
        verdict: row.verdict,
        cliVerdict: verdict === "pass" ? "pass" : "fail",
        reasons: row.reasons,
        round: row.round,
      }, null, 2));
    } else {
      const word = verdict === "pass" ? "通过（可合这一段）" : "打回（不可合）";
      console.log(`tide review-state: ${taskId} → ${word} · 第 ${row.round} 轮 · reviewer=${row.reviewer}`);
      for (const r of row.reasons) console.log(`  · ${r}`);
      if (verdict === "pass") console.log(`  下一步: tide admit --change ${row.changeId}`);
    }
    return verdict === "pass" ? 0 : 1;
  }

  if (cmd === "dispatch") {
    const changes = flagValue(argv, "changes");
    if (!changes) { console.error("tide dispatch 需要 --changes a,b,c --repo <r> --cwd <w>"); return 2; }
    return await runTideScript("tide-run-backlog.mjs", buildDispatchArgv(argv, dbPathOf(argv)));
  }

  if (cmd === "ask") {
    const taskId = argv[1];
    const text = argv.slice(2).filter((a, i, all) => !a.startsWith("--") && !(all[i - 1] ?? "").startsWith("--")).join(" ");
    if (!taskId || !text) { console.error('tide ask <taskId> "text"'); return 2; }
    const t = ledger.getTask(taskId);
    if (!t) { console.error(`tide: no task ${taskId}（tide list 看任务 id）`); return 1; }
    // The worker's facet chat / ACP session id is recorded by dispatchTask as a
    // `task.session` event (facet runner returns facetSessionId). Resume THAT
    // session so the follow-up lands in the SAME worker conversation. Fall back
    // to explicit --session only when there is no recorded one.
    const sid = (ledger.listTaskEvents(taskId).find((e) => e.kind === "task.session")?.detail?.facetSessionId)
      ?? t.gate?.facetSessionId ?? t.facetSessionId ?? flagValue(argv, "session");
    // Land in the worktree the task was dispatched into (runCwd on its card),
    // never in the tide repo: the ACP transcript is cwd-scoped, so a wrong cwd
    // silently starts a different conversation. Old tasks have no runCwd and are
    // told to pass --cwd instead of being guessed at.
    const resolved = resolveAskWork({ task: t, explicitCwd: flagValue(argv, "cwd", null) });
    if (resolved.error) {
      console.error(`tide: ${resolved.message}`);
      return 1;
    }
    const work = resolved.work;
    if (!existsSync(work)) {
      console.error(`tide: 会话目录不存在：${work}（worktree 可能已删）——用 --cwd 指定实际目录。`);
      return 1;
    }
    if (!sid) {
      console.log("tide: 该任务无记录 sessionId（可能是 acp runner 非 facet，或 turn 未产会话）。");
      console.log(`      可显式: tide ask <id> "..." --session <sid>；会话目录 ${work}（${resolved.source === "task" ? "任务 runCwd" : "--cwd"}）。`);
    }
    // Same layered resolution the dispatcher uses (harness-default-resolution):
    // explicit --harness > FACET_HARNESS env > the configured priority order
    // (user 2026-12-11: ACP must prefer doubao; "acp" was a bare alias that
    // bypassed the preference plane — the config said doubao and this path
    // still launched the default ACP provider).
    let harness = flagValue(argv, "harness", process.env.FACET_HARNESS || null);
    if (!harness) {
      try {
        const { loadHarnessConfig, resolvePreferredHarness } = await import("../facet/cli/harness-config.mjs");
        const { availableLocalHarnesses } = await import("../server/acp-local-harnesses.js");
        const cfg = loadHarnessConfig();
        harness = resolvePreferredHarness({ priority: cfg.priority.map(canonicalHarnessName), available: availableLocalHarnesses().map(canonicalHarnessName) }) || ladderPrimary(DEFAULT_LADDER) || "doubao";
      } catch {
        harness = ladderPrimary(DEFAULT_LADDER) || "doubao"; // 默认阶梯主力；丢配置不复活旧别名
      }
    }
    harness = canonicalHarnessName(harness); // tide-harness-doubao-cdp：台账记规范通道名
    const launch = facetChatArgs({ prompt: text, work, harness: facetHarnessName(harness), model: flagValue(argv, "model"), resume: sid });
    // The ask leaf must leave a trace (openspec: add-human-tide-board 1.1):
    // one `task.ask` event BEFORE the turn starts, so a turn that never returns
    // still shows up in the activity face ("系统最近在干什么"). A ledger write
    // failure is one stderr line — it never blocks the ask.
    try {
      const asked = ledger.recordAskEvent(taskId, {
        sessionId: sid ?? null,
        harness,
        cwd: work,
        prompt: text,
        source: "cli",
      });
      if (asked?.ok === false) {
        console.error(`tide ask: 台账未记录 task.ask（${asked.code ?? "unknown"}），回合照常发起`);
      }
    } catch (err) {
      console.error(`tide ask: 台账写入 task.ask 失败（${err?.message ?? err}），回合照常发起`);
    }
    // F37 (12-12): no timeout meant a busy/wedged worker session hung `tide ask`
    // forever (measured twice: zero output, process alive past 5 min). A
    // follow-up is a conversation turn, not a job — bound it and say why.
    const askTimeoutMs = Math.max(30_000, Number(flagValue(argv, "timeout", "")) || 180_000);
    try {
      execFileSync(launch.command, launch.args, { cwd: work, stdio: "inherit", timeout: askTimeoutMs });
    } catch (err) {
      if (err?.code === "ETIMEDOUT" || /timed out/i.test(String(err?.message ?? ""))) {
        console.error(`tide ask: 回合超过 ${Math.round(askTimeoutMs / 1000)}s 未返回（worker 可能正忙/会话失效）——稍后重试或加 --timeout <ms>`);
        return 1;
      }
      throw err;
    }
    return 0;
  }

  if (cmd === "cancel") {
    const taskId = argv[1];
    const json = hasFlag(argv, "json");
    if (!taskId) {
      console.error('tide cancel <taskId> [--json]');
      return 2;
    }
    const ledger = await import("../lib/wave-ledger.js");
    ledger.configureWaveLedgerDb(dbPathOf(argv), { explicit: hasFlag(argv, "db") });

    // The adapter lives in the DISPATCH process; the CLI can only settle the
    // ledger. Best-effort stop is a no-op with its reason recorded (D5).
    const executorStop = async () => ({ ok: false, reason: "adapter_not_in_caller_process" });
    const result = await ledger.cancelTask(taskId, { executorStop });

    if (json) {
      console.log(JSON.stringify({ db: dbPathOf(argv), ...result }, null, 2));
      return result.ok ? 0 : 1;
    }

    if (!result.ok) {
      console.error(`tide: cancel failed: ${result.error ?? result.code}`);
      return 1;
    }

    if (result.noop) {
      console.log(`tide: ${result.message}`);
      return 0;
    }

    console.log(`tide: task ${taskId} cancelled (status: ${result.task?.status ?? "cancelled"})`);
    if (result.claimClosed) console.log(`  claim closed: ${result.claim?.claimId ?? "N/A"}`);
    if (result.stopError) console.log(`  stop error: ${result.stopError}`);
    if (result.waveAutoClosed) {
      console.log(`  wave ${result.waveId} 已自动关闭（最后一卡取消；记 task.wave_auto_closed）`);
    }
    return 0;
  }

  if (cmd === "prioritize") {
    // 用户 2026-12-13:「任务池没有加急的概念吗？」— the ledger carried a
    // `priority` column nothing ever set or read. This verb sets it on a card
    // (or a whole change), and tide drive ranks by the change's MAX card
    // priority inside each mode band, so an expedited change gets the next
    // free lane.
    const hasChangeFlag = argv.includes("--change");
    const positional = argv[1] && !String(argv[1]).startsWith("--") ? String(argv[1]).trim() : "";
    if (!positional && !hasChangeFlag) {
      console.error('tide prioritize <taskId|--change changeId> [--level N|-1] [--reason "..."] [--json]');
      console.error("  level >0 = expedite (larger first); 0 = normal; <0 = defer.");
      return 2;
    }
    const changeId = flagValue(argv, "change");
    const levelRaw = flagValue(argv, "level") ?? "10";
    const level = Number(levelRaw);
    if (!Number.isFinite(level)) { console.error("tide: --level must be a number"); return 2; }
    const reason = String(flagValue(argv, "reason") ?? "operator_prioritize").trim() || "operator_prioritize";
    const now = Date.now();
    const where = changeId ? `change_id='${String(changeId).replace(/'/g, "''")}'` : `task_id='${positional.replace(/'/g, "''")}'`;
    const targetQuery = `SELECT task_id FROM task_ledger WHERE ${where} AND status IN ('ready','queued','offered','blocked')`;
    const targets = (ledger.ledgerUsesPg()
      ? syncSqlLines(targetQuery).join("\n")
      : execFileSync("sqlite3", ["-cmd", ".timeout 10000", dbPathOf(argv), targetQuery], { encoding: "utf8" }))
      .split("\n").map((s) => s.trim()).filter(Boolean);
    if (targets.length === 0) {
      // A change not yet ignited has no ledger rows. Its urgency still matters:
      // record it as `.priority` in the change dir; first-dispatch reads it to
      // order ignition (user 12-13: expedited work should get the next lane).
      if (changeId) {
        const changeDir = path.join(REPO, "openspec", "changes", String(changeId).trim());
        if (existsSync(path.join(changeDir, "tasks.yaml"))) {
          writeFileSync(path.join(changeDir, ".priority"), JSON.stringify({ level: Math.trunc(level), reason, at: now }) + "\n");
          if (json) { console.log(JSON.stringify({ ok: true, level, reason, parked: "ignition", changeId }, null, 2)); return 0; }
          console.log(`tide: ${changeId} 尚未点火——priority=${Math.trunc(level)} 已记为点火优先级（${reason}）`);
          return 0;
        }
      }
      if (json) console.log(JSON.stringify({ ok: false, code: "no_such_dispatchable_card", where }, null, 2));
      else console.error(`tide: prioritize 拒绝 — 没有可调度的卡匹配 ${where}`);
      return 1;
    }
    for (const tid of targets) {
      ledger.recordTaskEvent(tid, "task.prioritized", { level, reason, at: now });
    }
    const updQuery = `UPDATE task_ledger SET priority=${Math.trunc(level)}, updated_at=${now} WHERE ${where} AND status IN ('ready','queued','offered','blocked')`;
    if (ledger.ledgerUsesPg()) syncSqlExec(updQuery);
    else execFileSync("sqlite3", ["-cmd", ".timeout 10000", dbPathOf(argv), updQuery], { encoding: "utf8" });
    if (json) {
      console.log(JSON.stringify({ ok: true, level, reason, updated: targets, where }, null, 2));
      return 0;
    }
    const note = (await import("./tide-drive.mjs")).prioritizeNote(level);
    console.log(`tide: 已设置 priority=${Math.trunc(level)}（${reason}）于 ${targets.length} 张卡：${targets.slice(0, 6).join(", ")}${targets.length > 6 ? ", …" : ""}${note ? ` — ${note}` : ""}`);
    return 0;
  }
  if (cmd === "change") {
    // change-proposal-review-gate 1.2: the human review door between blueprint
    // and code. `approve` opens a proposed change to dispatch; `request-changes`
    // sends it back with a note. The write is `.openspec.yaml` only (pure
    // writeChangeApproval — the plan file is NOT touched), and the audit row
    // rides wave_events like every other operator decision. Dispatch reads the
    // status back through lib/change-approval.js, so the CLI and the gate cannot
    // drift apart.
    const sub = argv[1] && !String(argv[1]).startsWith("--") ? String(argv[1]) : "";
    const changeId = argv[2] && !String(argv[2]).startsWith("--") ? String(argv[2]).trim() : "";
    const statusFor = { approve: "approved", "request-changes": "changes_requested" }[sub];
    if (!statusFor || !changeId) {
      console.error("tide change approve|request-changes <changeId> [--note \"...\"] [--by <名字>] [--json]");
      console.error("  approve         放行：drive 的派发门对 status=proposed/changes_requested 的 change 会拒绝派发（具名理由）");
      console.error("  request-changes 打回：带 --note 说明要改什么");
      return 2;
    }
    const changeDir = path.join(REPO, "openspec", "changes", changeId);
    if (!existsSync(changeDir)) {
      console.error(`tide change: 没有 change 目录 ${changeDir}（tide change 只作用于 openspec/changes/<id>/）`);
      return 1;
    }
    const file = path.join(changeDir, ".openspec.yaml");
    const by = String(flagValue(argv, "by") ?? process.env.TIDE_OPERATOR ?? process.env.USER ?? "operator").trim() || "operator";
    const note = flagValue(argv, "note");
    const at = new Date().toISOString();
    let text;
    try {
      text = existsSync(file) ? readFileSync(file, "utf8") : "";
    } catch (e) {
      console.error(`tide change: 读不到 ${file}：${e.message}`);
      return 1;
    }
    const before = readChangeApproval(text);
    let next;
    try {
      next = writeChangeApproval(text, { status: statusFor, by, at, note });
    } catch (e) {
      console.error(`tide change: 拒绝写入 — ${e.message}`);
      return 1;
    }
    writeFileSync(file, next);
    // Audit: same wave_events channel as every operator verb; driving
    // `wave_id='drive'` keeps it on the pump's own timeline (no new table).
    try {
      const detail = JSON.stringify({ changeId, from: before.status, to: statusFor, by, note: note ?? null, at });
      const escaped = detail.replace(/'/g, "''");
      const auditInsert = `INSERT INTO wave_events (wave_id, kind, detail, at) VALUES ('drive','change.approval','${escaped}',${Date.now()});`;
      if (ledger.ledgerUsesPg()) syncSqlExec(auditInsert);
      else execFileSync("sqlite3", ["-cmd", ".timeout 5000", dbPathOf(argv), auditInsert], { stdio: "ignore" });
    } catch (e) {
      console.error(`tide change: 审批已写入，但审计事件落库失败（best-effort）：${e.message}`);
    }
    if (json) {
      console.log(JSON.stringify({ ok: true, changeId, from: before.status, status: statusFor, by, at, note: note ?? null, file }, null, 2));
      return 0;
    }
    console.log(`tide: ${changeId} approval ${before.status} → ${statusFor}（by ${by}${note ? `；note: ${note}` : ""}）`);
    console.log(statusFor === "approved"
      ? `  下一拍 drive 会把这个 change 放回派发计划`
      : `  drive 派发时该 change 会被具名跳过（change_changes_requested）；改完再 tide change approve ${changeId}`);
    return 0;
  }
  if (cmd === "requeue") {
    // G9 (2026-12-12): a cancelled/blocked card had NO in-place recovery
    // entry — the only way to re-run it was re-dispatching the whole change,
    // which reset its DONE siblings (G13). This verb revives ONE card in its
    // own wave and cleans the claim an interrupted recovery leaves behind.
    const positional = argv[1] && !String(argv[1]).startsWith("--") ? String(argv[1]).trim() : "";
    if (!positional) {
      console.error('tide requeue <taskId> [--reason "..."] [--json]');
      return 2;
    }
    const reason = String(flagValue(argv, "reason") ?? "operator_requeue").trim() || "operator_requeue";
    let result;
    try {
      result = ledger.requeueTask(positional, { reason });
    } catch (err) {
      // An illegal edge is a refusal, not a crash: name it and exit 1 so a
      // script can branch on it (same posture as cancel).
      result = { ok: false, code: "requeue_failed", error: err?.message ?? String(err) };
    }

    if (json) {
      console.log(JSON.stringify({ db: dbPathOf(argv), ...result }, null, 2));
      return result.ok ? 0 : 1;
    }
    if (!result.ok) {
      console.error(`tide: requeue 拒绝 — ${result.error ?? result.code}`);
      if (result.status) console.error(`  task 当前状态: ${result.status}`);
      return 1;
    }
    console.log(`tide: task ${result.taskId} requeued ${result.from} → ${result.to}（wave ${result.waveId} 不变）`);
    if (result.claimCleaned) console.log(`  孤儿 claim 已清理: ${result.claimIds.join(", ")}`);
    if (result.waveReopened) console.log(`  wave ${result.waveId} 已重开（复活卡需要 open 波才有人 offer）`);
    console.log(`  下一步: tide dispatch … 或让 owner 波次重新 offer（task 现为 ${result.to}，等 offer）`);
    return 0;
  }

  if (cmd === "wave") {
    // The recovery verb b7 lacked (tide-wave-recovery-cli 1.1): last night's
    // only way to close a wave left open by a kill -9 was `sqlite3 UPDATE
    // wave_ledger`. That shape is the hole; this is the door.
    const sub = argv[1] && !String(argv[1]).startsWith("--") ? String(argv[1]) : "";
    const waveId = argv[2] && !String(argv[2]).startsWith("--") ? String(argv[2]).trim() : "";
    if (sub !== "close" || !waveId) {
      console.error("tide wave close <waveId> [--force] [--operator <名字>] [--json]");
      return 2;
    }
    const force = hasFlag(argv, "force");
    const allowRunningRunner = hasFlag(argv, "allow-running-runner");
    const operator = String(
      flagValue(argv, "operator") ?? process.env.TIDE_OPERATOR ?? process.env.USER ?? "operator",
    ).trim() || "operator";

    let wave;
    try {
      wave = ledger.closeWave(waveId, {
        force,
        operator,
        reason: force ? "operator_wave_close_force" : "operator_wave_close",
        allowRunningRunner,
        // Operator --force means "abandon this wave": settle every leftover card
        // as cancelled instead of leaving it re-claimable by the next wave.
        cancelLeftovers: force,
      });
    } catch (err) {
      if (err?.code === "WAVE_CLOSE_REFUSED") {
        const active = Array.isArray(err.activeTasks) ? err.activeTasks : [];
        if (json) {
          console.log(JSON.stringify({
            db: dbPathOf(argv),
            ok: false,
            code: err.code,
            waveId,
            activeTasks: active,
            error: err.message,
            hint: "先 tide cancel <taskId> 逐卡收尾，或 --force 强关（会在每张留下的卡上记 task.wave_forced_closed）",
          }, null, 2));
          return 1;
        }
        console.error(`tide: wave close 拒绝 — ${waveId} 仍有 ${active.length} 张非终态卡：`);
        for (const t of active) console.error(`  ${t.taskId}  ${t.status}`);
        console.error(`  逐卡收尾: tide cancel <taskId>（取消最后一卡会自动关波）`);
        console.error(`  强关: tide wave close ${waveId} --force --operator <名字>`);
        return 1;
      }
      if (err?.code === "WAVE_CLOSE_RUNNER_ALIVE") {
        // --force was given but a runner is still alive → warn, then proceed
        // with allowRunningRunner so the explicit --force still closes.
        const alive = Array.isArray(err.aliveChanges) ? err.aliveChanges : [];
        if (json) {
          console.log(JSON.stringify({
            db: dbPathOf(argv),
            ok: false,
            code: err.code,
            waveId,
            aliveChanges: alive,
            error: err.message,
            hint: "runner 仍在运行；用 --allow-running-runner 确认强关",
          }, null, 2));
          return 1;
        }
        console.error(`tide: wave close — ${waveId} 有 runner 仍在运行：${alive.join(", ")}`);
        console.error(`  --force 已指定，但 runner 可能还在写文件。用 --allow-running-runner 确认强关`);
        return 1;
      }
      if (err?.code === "WAVE_NOT_FOUND") {
        if (json) {
          console.log(JSON.stringify({ db: dbPathOf(argv), ok: false, code: err.code, waveId, error: err.message }, null, 2));
          return 1;
        }
        console.error(`tide: wave close 失败 — ${err.message}`);
        return 1;
      }
      throw err;
    }

    const active = Array.isArray(wave?.activeTasks) ? wave.activeTasks : [];
    if (json) {
      console.log(JSON.stringify({
        db: dbPathOf(argv),
        ok: true,
        waveId,
        status: wave?.status ?? "closed",
        noop: !!wave?.noop,
        forced: !!wave?.forced,
        operator,
        activeTasks: active,
        closedTaskIds: wave?.closedTaskIds ?? [],
        cancelledTaskIds: wave?.cancelledTaskIds ?? [],
      }, null, 2));
      return 0;
    }
    if (wave?.noop) {
      console.log(`tide: wave ${waveId} 已是 closed（幂等，未重复写入）`);
      return 0;
    }
    const left = active.map((t) => `${t.taskId}(${t.status})`).join(", ");
    if (wave?.forced) {
      const cancelled = Array.isArray(wave?.cancelledTaskIds) ? wave.cancelledTaskIds : [];
      console.log(`tide: wave ${waveId} 已强关（--force，操作者 ${operator}）；${active.length} 张遗留卡已收尾：${left}`);
      console.log(`  每张卡已记 task.wave_forced_closed，并已取消 ${cancelled.length} 张（不会在下一波被重新领取）`);
    } else {
      console.log(`tide: wave ${waveId} 已关闭（无非终态卡）`);
    }
    return 0;
  }

  if (cmd === "pair-repair") {
    // Delegate to the pair-repair module (same path as dispatch: inlined when
    // bundled, a resolved file only in the source-tree fallback).
    // Supports: tide pair-repair <changeId> [options] OR tide pair-repair --status <changeId> [options]
    const isStatus = hasFlag(argv, "status");
    const nonFlagArgs = argv.slice(1).filter(a => !a.startsWith("--"));
    const changeId = isStatus ? nonFlagArgs[0] : argv[1];
    if (!changeId || changeId.startsWith("--")) {
      console.error("tide pair-repair 需要 <changeId> [--wave <id>] [--dry-run] [--json] [--status]");
      return 2;
    }
    return await runTideScript("tide-pair-repair.mjs", buildPairRepairArgv(argv, changeId, dbPathOf(argv)));
  }

  if (cmd === "env-round") {
    // Delegate to the env-round module; its argv is the tail after the verb.
    return await runTideScript("tide-env-round.mjs", argv.slice(1));
  }

  if (cmd === "reconcile") {
    const { reconcileMain } = await import("./tide-reconcile.mjs");
    return await reconcileMain(argv.slice(1), ledger);
  }

  if (cmd === "closeout") {
    // Deterministic closeout for landed changes (tide-closeout flow template):
    // archive + phase + merge-card closure without an LLM session.
    const { closeoutMain } = await import("./tide-closeout.mjs");
    return await closeoutMain(argv.slice(1));
  }

  if (cmd === "flow") {
    const { flowMain } = await import("./tide-flow.mjs");
    return await flowMain(argv.slice(1));
  }

  if (cmd === "inspect") {
    // Periodic inspection of the RUNNING plane (user 12-12): orphan runners
    // and leaked budget rows were invisible until a human asked "why only 4
    // lanes". Report-only by default; --apply heals with audit events.
    return await runTideScript("tide-inspect.mjs", argv.slice(1));
  }

  if (cmd === "metrics") {
    // 评估基准快照 + 基线判定（openspec: tide-eval-baseline 1.2）——实现早就在
    // scripts/tide-metrics.mjs，但当时没在 TIDE_COMMANDS 注册，phase 1.2 的
    // 八条验收全红（2026-12-21 快照 3451b07）。
    const { metricsMain } = await import("./tide-metrics.mjs");
    return await metricsMain(argv.slice(1));
  }

  if (cmd === "retro") {
    // 会话收尾观测 + 业务迭代指标（openspec: add-tide-retro-observability）：
    // tide retro report|snapshot|collect|run（--json 机读）。
    const { retroMain } = await import("./tide-retro.mjs");
    return await retroMain(argv.slice(1));
  }

  if (cmd === "pool") {
    // Worker pool control face: list|promote|pause|pin|reprioritize|drain
    // Only mutates queue control state (paused/pinned/promoted/priority), never card status.
    return await poolMain(argv.slice(1), { ledger });
  }

  if (cmd === "drive") {
    // The DISPATCH PLANE as a tide verb (user 12-12: 任务池→自动协调岗位处理,
    // 不靠会话里的手写循环). One round: read the pool, skip archived /
    // steward-due / ci-only-pending changes, launch lanes under the WIP gate.
    return await runTideScript("tide-drive.mjs", argv.slice(1));
  }

  if (cmd === "merge-queue") {
    // The landing queue's scheduler entry (tide-merge-queue-wiring 1.1).
    // `tide merge-queue --dry` = discovery only; `--run` = preview + atomic land
    // with `merge_queue.*` written onto `bl-<change>--merge`. Without this
    // verb the engine had no caller at all (measured 12-24: 0 events, 617h backlog).
    return await runTideScript("tide-merge-queue.mjs", argv.slice(1));
  }

  console.error(`tide: 未知子命令「${cmd}」——tide help 看用法`);
  return 2;
}

// Run main when invoked directly OR through a bin symlink (node_modules/.bin/tide
// → this file). A bare path.resolve(argv[1]) !== fileURLToPath(import.meta.url)
// under a symlink → silent no-op; resolve symlinks on both sides.
const realOrSelf = (p) => { try { return realpathSync(p); } catch { return p; } };
// Bundled into facet's dist/facet.js, import.meta.url ALSO equals argv[1] —
// without the entry-name check, importing this module would self-run
// main(["tide","status"]) (facet already strips its own "tide" arg). Only a
// main whose own file is literally tide.mjs (or the `tide` bin) self-executes.
const selfEntry = fileURLToPath(import.meta.url);
const isTideEntry = /[\\/]tide(\.mjs)?$/.test(selfEntry);
async function poolMain(argv, { ledger }) {
  const sub = argv[0] ?? "list";
  const json = hasFlag(argv, "json");

  // Ensure pool control tables exist
  const db = ledger.getWaveDb?.() ?? (await import("../lib/wave-ledger.js")).getWaveDb();
  if (db) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS pool_paused_changes (
        change_id TEXT PRIMARY KEY,
        paused_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS pool_pinned_tasks (
        task_id TEXT PRIMARY KEY,
        slot_id INTEGER NOT NULL,
        pinned_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS pool_promoted_tasks (
        task_id TEXT PRIMARY KEY,
        promoted_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS pool_task_priority (
        task_id TEXT PRIMARY KEY,
        priority INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS pool_drained_changes (
        change_id TEXT PRIMARY KEY,
        drained_at INTEGER NOT NULL
      );
    `);
  }

  // Load pool control state
  function loadPoolControl() {
    if (!db) return { pausedChanges: new Set(), pinnedTasks: new Map(), promotedTasks: new Set(), priorityOverrides: new Map(), drainedChanges: new Set() };
    const paused = db.prepare("SELECT change_id FROM pool_paused_changes").all().map(r => r.change_id);
    const pinned = db.prepare("SELECT task_id, slot_id FROM pool_pinned_tasks").all();
    const promoted = db.prepare("SELECT task_id FROM pool_promoted_tasks").all().map(r => r.task_id);
    const priority = db.prepare("SELECT task_id, priority FROM pool_task_priority").all();
    const drained = db.prepare("SELECT change_id FROM pool_drained_changes").all().map(r => r.change_id);
    return {
      pausedChanges: new Set(paused),
      pinnedTasks: new Map(pinned.map(r => [r.task_id, r.slot_id])),
      promotedTasks: new Set(promoted),
      priorityOverrides: new Map(priority.map(r => [r.task_id, r.priority])),
      drainedChanges: new Set(drained),
    };
  }

  // Persist pool control state
  function savePoolControl({ pausedChanges, pinnedTasks, promotedTasks, priorityOverrides, drainedChanges }) {
    if (!db) return;
    const tx = db.transaction(() => {
      // Paused changes
      db.prepare("DELETE FROM pool_paused_changes").run();
      for (const cid of pausedChanges) {
        db.prepare("INSERT INTO pool_paused_changes (change_id, paused_at) VALUES (?, ?)").run(cid, Date.now());
      }
      // Pinned tasks
      db.prepare("DELETE FROM pool_pinned_tasks").run();
      for (const [taskId, slotId] of pinnedTasks) {
        db.prepare("INSERT INTO pool_pinned_tasks (task_id, slot_id, pinned_at) VALUES (?, ?, ?)").run(taskId, slotId, Date.now());
      }
      // Promoted tasks
      db.prepare("DELETE FROM pool_promoted_tasks").run();
      for (const taskId of promotedTasks) {
        db.prepare("INSERT INTO pool_promoted_tasks (task_id, promoted_at) VALUES (?, ?)").run(taskId, Date.now());
      }
      // Priority overrides
      db.prepare("DELETE FROM pool_task_priority").run();
      for (const [taskId, priority] of priorityOverrides) {
        db.prepare("INSERT INTO pool_task_priority (task_id, priority, updated_at) VALUES (?, ?, ?)").run(taskId, priority, Date.now());
      }
      // Drained changes
      db.prepare("DELETE FROM pool_drained_changes").run();
      for (const cid of drainedChanges) {
        db.prepare("INSERT INTO pool_drained_changes (change_id, drained_at) VALUES (?, ?)").run(cid, Date.now());
      }
    });
    tx();
  }

  // Load tasks from ledger for the requested wave (--wave <id>) or the first open one.
  function loadTasks() {
    const waves = ledger.listWaves({}) ?? [];
    const wi = argv.indexOf("--wave");
    const requested = wi === -1 ? null : argv[wi + 1];
    if (requested) {
      if (!waves.includes(requested)) return { waveId: null, tasks: [], unknownWave: requested };
      return { waveId: requested, tasks: ledger.listTaskLedger(requested) ?? [] };
    }
    let targetWaveId = null;
    for (const wid of waves) {
      const w = ledger.getWaveLedger(wid);
      if (w && w.status === "open") {
        targetWaveId = wid;
        break;
      }
    }
    if (!targetWaveId && waves.length > 0) targetWaveId = waves[0];
    if (!targetWaveId) return { waveId: null, tasks: [] };
    const tasks = ledger.listTaskLedger(targetWaveId) ?? [];
    return { waveId: targetWaveId, tasks };
  }

    // pool list - show current pool state with queue ordering
  if (sub === "list") {
    const { waveId, tasks, unknownWave } = loadTasks();
    if (unknownWave) {
      console.error(`tide pool: unknown wave「${unknownWave}」——不静默展示别的波次`);
      return 2;
    }
    const control = loadPoolControl();
    const { rows: poolRows, blocked: poolBlocked } = (await import("../lib/tide-pool.js")).splitPoolRows(tasks);
    const view = (await import("../lib/tide-pool.js")).poolFaceView({
      wave: waveId ? { waveId, capacity: ledger.getWaveLedger(waveId)?.capacity ?? 0, wipLimit: ledger.getWaveLedger(waveId)?.wipLimit ?? null, status: ledger.getWaveLedger(waveId)?.status ?? null } : null,
      rows: poolRows,
      blocked: poolBlocked,
      slots: (await import("../lib/tide-pool.js")).poolSlots(ledger.getWaveLedger(waveId), tasks),
    });

    // Apply queue control to the view
    const queueTasks = [...poolRows];
    // Apply priority overrides
    for (const task of queueTasks) {
      if (control.priorityOverrides.has(task.taskId)) {
        task.priority = control.priorityOverrides.get(task.taskId);
      }
    }
    // Re-sort with overrides; promoted tasks outrank any finite priority.
    const promoRank = (t) => (control.promotedTasks.has(t.taskId) ? 1 : 0);
    queueTasks.sort((a, b) => {
      const ra = promoRank(a);
      const rb = promoRank(b);
      if (rb !== ra) return rb - ra;
      const pa = a.priority ?? 0;
      const pb = b.priority ?? 0;
      if (pb !== pa) return pb - pa;
      const ca = a.createdAt ?? 0;
      const cb = b.createdAt ?? 0;
      if (ca !== cb) return ca - cb;
      return String(a.taskId ?? "").localeCompare(String(b.taskId ?? ""));
    });

    // Filter out paused and drained
    const activeTasks = queueTasks.filter(t => !control.pausedChanges.has(t.changeId) && !control.drainedChanges.has(t.changeId));

    if (json) {
      console.log(JSON.stringify({
        wave: view.wave,
        slots: view.slots,
        queue: activeTasks.map(t => ({
          taskId: t.taskId,
          changeId: t.changeId ?? null,
          status: t.status,
          priority: t.priority ?? 0,
          kind: t.kind ?? "implement",
          role: t.card?.source?.tide?.role ?? null,
          createdAt: t.createdAt ?? null,
          promoted: control.promotedTasks.has(t.taskId),
          pinned: control.pinnedTasks.get(t.taskId) ?? null,
        })),
        pausedChanges: [...control.pausedChanges],
        pinnedTasks: Object.fromEntries(control.pinnedTasks),
        promotedTasks: [...control.promotedTasks],
        drainedChanges: [...control.drainedChanges],
      }, null, 2));
      return 0;
    }

    if (!view.wave) {
      console.log("tide pool: 无可用波次（先 dispatch 起一个）");
      return 0;
    }

    const { wave, slots: viewSlots } = view;
    console.log(`tide pool: ${wave.waveId}  [${wave.status}]  capacity=${wave.capacity}  wipLimit=${wave.wipLimit}`);
    console.log(`slots: ceiling=${viewSlots.ceiling}  reserved=${viewSlots.reserved}  active=${viewSlots.active}  freeToPool=${viewSlots.freeToPool}  freeToOffer=${viewSlots.freeToOffer}`);
    console.log("");

    if (activeTasks.length === 0) {
      console.log("（队列为空）");
    } else {
      const STATUS_MARK = { running: "⟳", leased: "◑", offered: "○", ready: "·", queued: "·" };
      for (const r of activeTasks) {
        const mark = STATUS_MARK[r.status] || "?";
        const promo = control.promotedTasks.has(r.taskId) ? " ↑" : "";
        const pin = control.pinnedTasks.has(r.taskId) ? ` 📌${control.pinnedTasks.get(r.taskId)}` : "";
        console.log(`  ${mark}  ${r.taskId}  [${r.status}]  pri=${r.priority}${promo}${pin}  role=${r.role ?? "—"}  change=${r.changeId ?? "—"}`);
      }
    }

    if (poolBlocked.length > 0) {
      console.log("");
      console.log(`blocked（不占池槽）: ${poolBlocked.length}`);
      for (const b of poolBlocked) console.log(`  ⊘  ${b.taskId}  pri=${b.priority}  change=${b.changeId ?? "—"}`);
    }

    if (control.pausedChanges.size > 0) {
      console.log("");
      console.log(`paused changes: ${[...control.pausedChanges].join(", ")}`);
    }
    if (control.promotedTasks.size > 0) {
      console.log(`promoted tasks: ${[...control.promotedTasks].join(", ")}`);
    }
    if (control.pinnedTasks.size > 0) {
      console.log(`pinned tasks: ${[...control.pinnedTasks.entries()].map(([t, s]) => `${t}→slot${s}`).join(", ")}`);
    }
    if (control.drainedChanges.size > 0) {
      console.log(`drained changes: ${[...control.drainedChanges].join(", ")}`);
    }
    return 0;
  }

  // pool promote <taskId>
  if (sub === "promote") {
    const taskId = argv[1];
    if (!taskId) { console.error("tide pool promote <taskId>"); return 2; }
    const control = loadPoolControl();
    control.promotedTasks.add(taskId);
    savePoolControl(control);
    if (json) console.log(JSON.stringify({ ok: true, taskId, action: "promoted" }));
    else console.log(`tide pool: promoted ${taskId}`);
    return 0;
  }

  // pool pause <changeId>
  if (sub === "pause") {
    const changeId = argv[1];
    if (!changeId) { console.error("tide pool pause <changeId>"); return 2; }
    const control = loadPoolControl();
    control.pausedChanges.add(changeId);
    savePoolControl(control);
    if (json) console.log(JSON.stringify({ ok: true, changeId, action: "paused" }));
    else console.log(`tide pool: paused change ${changeId}`);
    return 0;
  }

  // pool resume <changeId>
  if (sub === "resume") {
    const changeId = argv[1];
    if (!changeId) { console.error("tide pool resume <changeId>"); return 2; }
    const control = loadPoolControl();
    control.pausedChanges.delete(changeId);
    savePoolControl(control);
    if (json) console.log(JSON.stringify({ ok: true, changeId, action: "resumed" }));
    else console.log(`tide pool: resumed change ${changeId}`);
    return 0;
  }

  // pool pin <taskId> --slot <n>
  if (sub === "pin") {
    const taskId = argv[1];
    const slotId = Number(flagValue(argv, "slot"));
    if (!taskId || !hasFlag(argv, "slot") || !Number.isFinite(slotId)) { console.error("tide pool pin <taskId> --slot <n>"); return 2; }
    const control = loadPoolControl();
    control.pinnedTasks.set(taskId, slotId);
    savePoolControl(control);
    if (json) console.log(JSON.stringify({ ok: true, taskId, slotId, action: "pinned" }));
    else console.log(`tide pool: pinned ${taskId} to slot ${slotId}`);
    return 0;
  }

  // pool unpin <taskId>
  if (sub === "unpin") {
    const taskId = argv[1];
    if (!taskId) { console.error("tide pool unpin <taskId>"); return 2; }
    const control = loadPoolControl();
    control.pinnedTasks.delete(taskId);
    savePoolControl(control);
    if (json) console.log(JSON.stringify({ ok: true, taskId, action: "unpinned" }));
    else console.log(`tide pool: unpinned ${taskId}`);
    return 0;
  }

  // pool reprioritize <taskId> --level <n>
  if (sub === "reprioritize") {
    const taskId = argv[1];
    const level = Number(flagValue(argv, "level"));
    if (!taskId || !hasFlag(argv, "level") || !Number.isFinite(level)) { console.error("tide pool reprioritize <taskId> --level <n>"); return 2; }
    const control = loadPoolControl();
    control.priorityOverrides.set(taskId, level);
    savePoolControl(control);
    if (json) console.log(JSON.stringify({ ok: true, taskId, priority: level, action: "reprioritized" }));
    else console.log(`tide pool: reprioritized ${taskId} to priority ${level}`);
    return 0;
  }

  // pool drain <changeId>
  if (sub === "drain") {
    const changeId = argv[1];
    if (!changeId) { console.error("tide pool drain <changeId>"); return 2; }
    const control = loadPoolControl();
    control.drainedChanges.add(changeId);
    savePoolControl(control);
    if (json) console.log(JSON.stringify({ ok: true, changeId, action: "drained" }));
    else console.log(`tide pool: drained change ${changeId}`);
    return 0;
  }

  console.error(`tide pool: 未知子命令「${sub}」——tide pool list|promote|pause|resume|pin|unpin|reprioritize|drain`);
  return 2;
}

const isMain = isTideEntry && process.argv[1] && realOrSelf(path.resolve(process.argv[1])) === realOrSelf(selfEntry);
if (isMain) {
  // Explicit catch (G12b, 2026-12-12): a rejection here used to surface only
  // as "Warning: Detected unsettled top-level await" with no stack and no
  // output — b7 hit it on `node scripts/tide.mjs dispatch`. Name the failure.
  main(process.argv.slice(2)).then(
    (code) => { if (code) process.exitCode = code; },
    (err) => {
      console.error(`tide: ${err?.stack ?? err}`);
      process.exitCode = 1;
    },
  );
}

export { TIDE_COMMANDS, main };
