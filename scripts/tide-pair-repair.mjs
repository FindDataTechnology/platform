// ── tide pair-repair: 只补 missing 仓，landed 零重跑 ───────────────────────────
//
// pair-repair 补对一半已落地的跨仓 change：读台账里 child 任务的 status（done=landed，
// 其余=missing）→ 只对 missing 仓经 planCrossRepoChildren 重建 card → offerTask
// → ACP 回合 → gate 重评 → settle；新 child 带 parentTaskId + origin: pair-repair
//
// 用法：
//   node scripts/tide-pair-repair.mjs <changeId> [--wave <id>] [--json] [--dry-run]
//   node scripts/tide-pair-repair.mjs --status <changeId> [--wave <id>] [--json]  # 只查配对状态
//
// 语义（design D1/D2/D3/D4）：
//   · 输入是「已存在的 change」（从台账推导 landed/missing），不是 backlog 规划 → 独立动词
//   · 重派原料 = 台账（child 任务的 status）+ 分类器（只对 missing 仓的验收面）
//   · 只派 missing 仓的子卡；landed 仓的验收项不进入任何 worker prompt（断言）
//   · 新 child 复用 planCrossRepoChildren 的 card 形状（同 changeId、同 pairId、per-repo 绑定）
//   · 跨 wave 可用：不依赖原 wave 还开着，台账是长期存储
//   · 补对后重评配对：全 landed → verdict 升 paired；仍 missing → blocked(unpaired_cross_repo)

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { isEntrypoint } from "./lib/entrypoint.mjs";
import { classifyOpenTasks } from "./tide-task-classify.mjs";
import { evaluateCrossRepoPairing, UNPAIRED_CROSS_REPO } from "../server/tide-gate.js";
import { planCrossRepoChildren, buildTideTaskCard, normalizeRepos, PARENT_TASK_ID_FIELD } from "../server/tide-task-card.js";
import { TASK_FIELDS } from "../server/tide-task-fields.js";

const PAIR_REPAIR_PREFIX = "pr";
const PAIR_REPAIR_ORIGIN = "pair-repair";

const nowIso = (now) => new Date(typeof now === "number" ? now : Date.now()).toISOString();

function arg(argv, name, fallback = null) {
  const i = argv.indexOf(`--${name}`);
  return i === -1 ? fallback : argv[i + 1];
}
const has = (argv, name) => argv.includes(`--${name}`);

const USAGE = [
  "用法: tide pair-repair <changeId> [options]",
  "      tide pair-repair --status <changeId> [--wave <id>] [--json]",
  "",
  "  <changeId>        要补对的 OpenSpec change id（openspec/changes/<changeId>）",
  "  --wave <id>       限定在该波次里找 child（缺省：全库搜该 change 的所有 child）",
  "  --db <path>       台账库（默认 TIDE_DB 或 ~/.facet/tide.db）",
  "  --repo/--cwd      仓库根 / worker 工作区（默认 = 脚本所在仓）",
  "  --harness <n>     facet chat 的 harness（默认 acp）",
  "  --model <m>       透传 facet chat",
  "  --dry-run         只出计划：missing 仓、要派的子卡、prompt 摘要",
  "  --json            结构化输出",
  "  --status          只查配对状态（不派发、不写台账）",
  "",
  "退出码: 0 升 paired / 4 仍 missing（如实点名）/ 2 入参错 / 1 失败或被拒",
].join("\n");

// ── Pure selectors ──────────────────────────────────────────────────────────

/**
 * Ledger stores task.repo as the repo PATH; the pairing gate keys by repo id.
 * Map path → id through the child card's repos declaration; fall back to the
 * raw value when no declaration matches (single-repo cards carry none).
 */
export function repoIdOfChild(task) {
  const repos = task?.card?.source?.tide?.repos ?? [];
  const byPath = new Map(repos.map((r) => [r.path, r.id]));
  const fromPath = byPath.get(String(task?.repo ?? ""));
  if (fromPath) return fromPath;
  return task?.card?.source?.tide?.repos?.[0]?.id ?? task?.repo ?? null;
}

/**
 * Find all child tasks for a change, optionally filtered by wave.
 * Returns: { pairId, repos, children: [{taskId, repoId, repo, status, task}] }
 */
export function findPairChildren({ ledger, changeId, waveId = null } = {}) {
  const change = String(changeId ?? "").trim();
  if (!change) throw new Error("PAIR_REPAIR_CHANGE_ID_REQUIRED");

  // Get all waves (or just the one specified)
  const waveIds = waveId ? [waveId] : ledger.listWaves({});
  const allChildren = [];

  for (const wid of waveIds) {
    const tasks = ledger.listTaskLedger(wid);
    for (const task of tasks) {
      if (task.changeId === change && task.card?.source?.tide?.pairId) {
        const pairId = task.card.source.tide.pairId;
        const repoId = repoIdOfChild(task);
        allChildren.push({ taskId: task.taskId, repoId, repo: task.repo, status: task.status, task, waveId: wid, pairId });
      }
    }
  }

  if (allChildren.length === 0) return null;

  // All children of the same change should share the same pairId
  const pairId = allChildren[0].pairId;
  // Get unique repos from the cross-repo declaration on the first child's card
  const firstCard = allChildren[0].task.card;
  const repos = firstCard?.source?.tide?.repos ?? [];
  const uniqueRepos = [...new Map(repos.map(r => [r.id, r])).values()];

  return { pairId, repos: uniqueRepos, children: allChildren };
}

/**
 * Derive landed/missing from child task statuses (design D2: status===done = landed)
 */
export function derivePairing({ repos, children } = {}) {
  const repoIds = (Array.isArray(repos) ? repos : []).map(r => r.id).filter(Boolean);
  const landed = children.filter(c => c.status === "done").map(c => c.repoId);
  const missing = repoIds.filter(id => !landed.includes(id));
  return { landed, missing, repos: repoIds };
}

/**
 * Build the prompt for a missing repo's repair card.
 * Only includes the acceptance criteria for THAT repo (design 1.2).
 */
export function buildPairRepairPrompt({ changeId, missingRepoId, _missingRepoPath, pairId, originTaskId, openspecRoot = "openspec", envGated = [] }) {
  const lines = [
    `只补 OpenSpec change \`${changeId}\` 在仓库 \`${missingRepoId}\` 的缺口（pair-repair，原任务 ${originTaskId}，pairId=${pairId}）。`,
    `先读 ${openspecRoot}/changes/${changeId}/{proposal,design,tasks,specs} 了解判据。`,
    ``,
    `本轮只做这个仓（${missingRepoId}），另一仓已 landed（零重跑）。`,
    ``,
    `规则:`,
    `- 只补 missing 仓：landed 仓的代码与验收已经跑过并通过，不要重做、不要重跑、不要顺手改实现。`,
    `- 该仓的验收只包含属于它的 task（tasks.md 里只针对该仓路径/范围的条目）。`,
    `- Do NOT build (this machine is 8GB; CI is the judge).`,
    `- Do NOT git commit. Tide settles your turn through its gate.`,
    `- Write only files the change names; extract pure logic into testable fns with node --test.`,
    `- Tick the change's tasks.md checkboxes you actually finish.`,
    `- When done, report the files you changed and the test output.`,
  ];
  if (envGated.length > 0) {
    lines.push(
      ``,
      `环境门 task（本轮不验：需要真机 / GitHub CI / 模拟器 / 独立仓 / 真事件，你在本机验不了）:`,
      ...envGated.map((t) => `  · ${t.id} ${t.text}`),
      `这些 task 在 tasks.md 里保持未勾【不要假勾、不要写「已验证」】：做不了就如实写 BLOCKED(needs-environment) + 解除条件（哪台机器/哪条 CI/哪个仓），由真机轮去勾。`,
    );
  }
  return lines.join("\n");
}

/**
 * Filter acceptance criteria to only those belonging to a specific repo.
 * For pair-repair, the worker should only see acceptance for their repo.
 */
export function filterAcceptanceForRepo(acceptance, repoId, repoPath) {
  // Acceptance items may have target paths; we keep only those relevant to this repo
  // For simplicity, we keep all file-contains that target files under this repo's path
  // and any non-file acceptance items (they're change-scoped)
  return acceptance.filter(a => {
    if (a.kind === "file-contains" && a.target) {
      const target = String(a.target);
      // If target starts with the repo path or is a relative path that could be in this repo
      return target.startsWith(repoPath) || target.startsWith(`${repoId}/`) || !target.includes("/");
    }
    return true; // Keep non-file acceptance (e.g., generic criteria)
  });
}

/**
 * Fail-closed guard for "landed 零重跑": if a landed repo's id/path appears in the
 * prompt as a work target, the card would ask the worker to redo verified work.
 * Returns the offending fragments instead of shipping the card.
 */
export function landedRepoLeakViolations(prompt, { landedRepoIds = [], landedRepoPaths = [] } = {}) {
  const text = String(prompt ?? "");
  const violations = [];
  // A repo id or path is a leak if it appears as an active work directive.
  // The prompt legitimately names landed repos in the "另一仓已 landed" clause,
  // so we only flag them when prefixed with "改动/修改/重做/重跑/补" or listed
  // in the "只允许改这些文件" section.
  for (const id of landedRepoIds) {
    const needle = String(id ?? "").trim();
    if (!needle) continue;
    const re = new RegExp(`(?:改动|修改|重做|重跑|补做|补)\\s*[：:]?\\s*${escapeRe(needle)}\\b`, "i");
    if (re.test(text)) {
      violations.push({ kind: "landed-repo-work", value: needle });
    }
  }
  for (const repoPath of landedRepoPaths) {
    const needle = String(repoPath ?? "").trim();
    if (!needle) continue;
    // A landed repo's path in the whitelist section would let the worker edit it.
    const whitelistSection = text.split("只允许改这些文件:")[1]?.split("\n\n")[0] ?? "";
    if (whitelistSection.includes(needle)) {
      violations.push({ kind: "landed-repo-whitelist", value: needle });
    }
  }
  return violations;
}

function escapeRe(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Plan pair-repair for one change: what to dispatch for each missing repo.
 */
export function planPairRepair({ changeId, waveId, repoSpecs, originChildren, repoRoot, _runCwd, baseSha, branch, openspecRoot = "openspec", now = Date.now() } = {}) {
  const repos = normalizeRepos(repoSpecs);
  if (!repos || repos.length <= 1) {
    return { ok: false, code: "PAIR_REPAIR_NOT_CROSS_REPO", detail: "pair-repair only applies to cross-repo changes (>=2 repos)" };
  }

  const changeDir = path.join(repoRoot, openspecRoot, "changes", changeId);
  let tasksMd = "";
  try { tasksMd = fs.existsSync(path.join(changeDir, "tasks.md")) ? fs.readFileSync(path.join(changeDir, "tasks.md"), "utf8") : ""; } catch {}

  const cls = classifyOpenTasks(tasksMd);

  // Derive landed/missing from child statuses
  const repoIds = repos.map(r => r.id);
  const landed = originChildren.filter(c => c.status === "done").map(c => c.repoId);
  const missing = repoIds.filter(id => !landed.includes(id));

  if (missing.length === 0) {
    return { ok: false, code: "PAIR_REPAIR_NOTHING_MISSING", detail: "All repos already landed", landed, missing: [] };
  }

  // Plan new child cards for missing repos using the SAME pairId
  const pairId = originChildren[0]?.task?.card?.source?.tide?.pairId ?? `${PAIR_REPAIR_PREFIX}:${changeId}`;
  const plan = planCrossRepoChildren({ changeId, repos: repos.filter(r => missing.includes(r.id)), taskIdPrefix: PAIR_REPAIR_PREFIX, pairId });

  const children = [];
  for (const child of plan.children) {
    const missingRepo = repos.find(r => r.id === child.repoId);
    const missingRepoPath = missingRepo?.path ?? child.repo;
    const childBase = baseSha; // Use parent's baseSha for now; could resolve per-repo
    const childBranch = branch; // Use parent's branch

    // Filter acceptance and classification for this repo only
    const originTask = originChildren.find(c => c.repoId === child.repoId)?.task ?? originChildren[0]?.task;
    const baseAcceptance = originTask?.[TASK_FIELDS.acceptance] ?? [];
    const repoAcceptance = filterAcceptanceForRepo(baseAcceptance, child.repoId, missingRepoPath);

    // Build prompt with only this repo's context
    const prompt = buildPairRepairPrompt({
      changeId,
      missingRepoId: child.repoId,
      missingRepoPath,
      pairId,
      originTaskId: originChildren.find(c => c.repoId === child.repoId)?.taskId ?? originChildren[0]?.taskId,
      openspecRoot,
      envGated: cls.envGated,
    });

    const whitelist = [...new Set([...(originTask?.fileWhitelist ?? []), ...repoAcceptance.filter(a => a.kind === "file-contains").map(a => a.target).filter(Boolean)])];

    const card = buildTideTaskCard({
      taskId: child.taskId,
      title: `${changeId} [pair-repair ${child.repoId}]`,
      prompt,
      waveId: waveId, // Will be overridden with a new wave
      changeId,
      repo: missingRepoPath,
      baseSha: childBase,
      branch: childBranch,
      fileWhitelist: whitelist.length > 0 ? whitelist : ["./"],
      acceptance: repoAcceptance.length > 0 ? repoAcceptance : [{ id: "ticks", kind: "file-contains", target: `${openspecRoot}/changes/${changeId}/tasks.md`, expect: "- [x]" }],
      deliverable: "required",
      deadlineSeconds: 1800,
      parentTaskId: originChildren.find(c => c.repoId === child.repoId)?.taskId ?? originChildren[0]?.taskId,
      // taskClass only has codeable for this repo's tails; no envGated (they're handled in prompt)
    });

    // Mark origin on the card for traceability
    card.source.tide[PARENT_TASK_ID_FIELD] = card.source.tide[PARENT_TASK_ID_FIELD] ?? originChildren[0]?.taskId;
    // Add a custom field for pair-repair origin
    card.source.tide.origin = PAIR_REPAIR_ORIGIN;

    children.push({
      repoId: child.repoId,
      repo: missingRepoPath,
      taskId: child.taskId,
      card,
      prompt,
      acceptance: repoAcceptance,
    });
  }

  // Fail-closed: assert landed repos are NOT work targets in any prompt (1.2)
  const violations = children.flatMap(c =>
    landedRepoLeakViolations(c.prompt, {
      landedRepoIds: landed,
      landedRepoPaths: repos.filter(r => landed.includes(r.id)).map(r => r.path),
    })
  );
  if (violations.length > 0) {
    return {
      ok: false,
      code: "PAIR_REPAIR_PROMPT_LEAKS_LANDED",
      changeId,
      pairId,
      landed,
      missing,
      violations,
    };
  }

  return { ok: true, code: "PAIR_REPAIR_PLANNED", changeId, pairId, waveId, missing, landed, children, checkedAt: nowIso(now) };
}

/**
 * Re-evaluate pairing after repair rounds.
 */
export function remergePairRepairGate({ originChildren, _changeId, repoSpecs, _now = Date.now() } = {}) {
  const repos = normalizeRepos(repoSpecs);
  const repoIds = repos.map(r => r.id);
  const landed = originChildren.filter(c => c.status === "done").map(c => c.repoId);
  const missing = repoIds.filter(id => !landed.includes(id));

  const pairing = evaluateCrossRepoPairing({ repos, landed: Object.fromEntries(landed.map(id => [id, true])) });

  if (pairing.ok && pairing.verdict === "paired") {
    return { ok: true, code: "PAIR_REPAIR_UPGRADED", verdict: "paired", upgraded: true, landed, missing: [], pairing };
  }
  return { ok: false, code: "PAIR_REPAIR_STILL_MISSING", verdict: "blocked", upgraded: false, landed, missing, pairing };
}

// ── CLI ────────────────────────────────────────────────────────────────────

/**
 * Run one pair-repair pass. `argv` is the CLI vector without the node/script
 * prefix; the exit code is RETURNED so facet's bundled `tide pair-repair` can
 * call it in process (facet-cli-tide-script-selfsufficiency 2.2).
 */
export async function main(argv = process.argv.slice(2)) {
  const json = has(argv, "json");
  const statusOnly = has(argv, "status");
  const repoRoot = path.resolve(arg(argv, "repo", path.resolve(path.dirname(new URL(import.meta.url).pathname), "..")));
  const runCwd = path.resolve(arg(argv, "cwd", repoRoot));
  const dbPath = path.resolve(arg(argv, "db", process.env.TIDE_DB || path.join(process.env.HOME || ".", ".facet", "tide.db")));
  const dryRun = has(argv, "dry-run");

  if (argv.length === 0 || has(argv, "help") || argv[0] === "--help") {
    console.log(USAGE);
    return 0;
  }

  let ledger;
  try {
    ledger = await import("../lib/wave-ledger.js");
  } catch (e) {
    console.error(`tide pair-repair: 台账模块不可用（${e?.message ?? e}）——先 npm install（better-sqlite3）`);
    return 1;
  }
  // Explicit CLI `--db <path>` must beat an inherited TIDE_DB / TIDE_PG_* pair
  // (build smoke sets both to a throwaway sqlite file, same as tide.mjs).
  ledger.configureWaveLedgerDb(dbPath, { explicit: has(argv, "db") });

  const changeId = statusOnly ? argv[0] : argv[0];
  const waveId = arg(argv, "wave", null);

  if (!changeId || changeId.startsWith("--")) {
    console.error("tide pair-repair: 需要 <changeId>（或 --status 查配对状态）");
    return 2;
  }

  // Find all child tasks for this change — walks every wave when --wave is
  // absent, so a closed original wave does not hide the change (design D3).
  const found = findPairChildren({ ledger, changeId, waveId });
  const allChildren = found?.children ?? [];

  if (allChildren.length === 0) {
    console.error(`tide pair-repair: 台账里没有 change ${changeId} 的跨仓子任务`);
    return 2;
  }

  const pairId = found?.pairId ?? allChildren[0]?.card?.source?.tide?.pairId;
  const repos = found?.repos ?? normalizeRepos(allChildren[0]?.card?.source?.tide?.repos ?? []);

  // Derive landed/missing
  const repoIds = repos.map(r => r.id);
  const landed = allChildren.filter(c => c.status === "done").map(c => c.repoId);
  const missing = repoIds.filter(id => !landed.includes(id));

  const pairing = evaluateCrossRepoPairing({ repos, landed: Object.fromEntries(landed.map(id => [id, true])) });

  if (statusOnly) {
    const summary = { changeId, pairId, waveId: waveId ?? "all", pairing, landed, missing, children: allChildren.map(c => ({ taskId: c.taskId, repoId: c.repoId, status: c.status, waveId: c.waveId })) };
    if (json) console.log(JSON.stringify(summary, null, 2));
    else {
      console.log(`tide pair-repair --status: ${changeId} (pairId=${pairId})`);
      console.log(`  verdict: ${pairing.verdict} (${pairing.reason ?? "ok"})`);
      console.log(`  landed: ${landed.join(", ") || "-"}`);
      console.log(`  missing: ${missing.join(", ") || "-"}`);
      for (const c of allChildren) console.log(`    · ${c.taskId} [${c.repoId}]: ${c.status} (wave=${c.waveId})`);
    }
    return pairing.ok ? 0 : (pairing.verdict === "pending" ? 4 : 1);
  }

  // If nothing missing, it's already paired
  if (missing.length === 0) {
    const msg = `tide pair-repair: ${changeId} 已完整 paired（${landed.join(", ")}），无需补对`;
    if (json) console.log(JSON.stringify({ ok: true, code: "PAIR_REPAIR_ALREADY_PAIRED", changeId, landed, missing: [], pairing }, null, 2));
    else console.log(msg);
    return 0;
  }

  // Check if any missing child is currently active (claimed/running) — refuse to double-dispatch
  const activeMissing = allChildren.filter(c => missing.includes(c.repoId) && ["claimed", "leased", "running"].includes(c.status));
  if (activeMissing.length > 0) {
    const msg = `tide pair-repair: 以下 missing 仓仍有活跃任务，拒绝重派：${activeMissing.map(c => `${c.taskId}[${c.repoId}]=${c.status}`).join(", ")}`;
    if (json) console.log(JSON.stringify({ ok: false, code: "PAIR_REPAIR_ACTIVE_MISSING", detail: msg, active: activeMissing }, null, 2));
    else console.error(msg);
    return 1;
  }

  // Plan the repair
  const originTask = allChildren[0]?.task ?? allChildren[0];
  const plan = planPairRepair({
    changeId,
    waveId: `pair-repair-${Date.now()}`,
    repoSpecs: repos,
    originChildren: allChildren,
    repoRoot,
    runCwd,
    baseSha: originTask.baseSha,
    branch: originTask.branch,
    openspecRoot: "openspec",
  });

  if (!plan.ok) {
    if (json) console.log(JSON.stringify(plan, null, 2));
    else console.error(`tide pair-repair: ${plan.code} —— ${plan.detail}`);
    return 1;
  }

  const summary = {
    changeId: plan.changeId,
    pairId: plan.pairId,
    missing: plan.missing,
    landed: plan.landed,
    children: plan.children.map(c => ({ taskId: c.taskId, repoId: c.repoId, repo: c.repo })),
  };

  if (dryRun) {
    summary.dryRun = true;
    if (json) console.log(JSON.stringify(summary, null, 2));
    else {
      console.log(`tide pair-repair: 计划补对 ${plan.changeId} (pairId=${plan.pairId})`);
      console.log(`  missing 仓: ${plan.missing.join(", ")}`);
      console.log(`  landed 仓: ${plan.landed.join(", ") || "-"}`);
      for (const c of plan.children) {
        console.log(`  → 派 ${c.taskId} 到 ${c.repoId}@${c.repo}`);
        console.log(`     验收 ${c.acceptance.length} 条，prompt ${c.prompt.length} 字符`);
      }
      console.log("--dry-run: 未派发、未写台账");
    }
    return 0;
  }

  // Execute the repair
  const { registerTideCard, dispatchOffered } = await import("../server/tide-dispatch.js");
  const { offerTask, closeWave, createWave, recordTaskEvent, getTask } = ledger;

  // Create a new wave for this repair
  let wave = null;
  try {
    // Close any stale pair-repair wave
    for (const stale of ledger.listWaves({ fleetId: "tide-pair-repair" })) {
      if (ledger.getWaveLedger(stale)?.status === "open") closeWave(stale);
    }
    wave = createWave({
      customId: `pair-repair-${Date.now()}`,
      fleetId: "tide-pair-repair",
      capacity: plan.children.length,
    });

    for (const child of plan.children) {
      registerTideCard(child.card);
      offerTask(child.taskId);
    }
  } catch (e) {
    if (wave) closeWave(wave.waveId);
    console.error(`tide pair-repair: 出卡/开波失败 —— ${e?.message ?? e}`);
    return 1;
  }

  // Build runner
  const harness = arg(argv, "harness", process.env.FACET_HARNESS || "acp");
  const model = arg(argv, "model", null);
  const { facetChatArgs } = await import("./tide.mjs");
  const { execFileSync } = await import("node:child_process");

  const runner = {
    name: "facet-chat",
    async runTask(_task, { prompt, cwd = null } = {}) {
      const work = cwd || runCwd;
      const { command, args } = facetChatArgs({ prompt, work, harness, model, json: true });
      const out = execFileSync(command, args, {
        cwd: repoRoot,
        encoding: "utf8",
        maxBuffer: 32 * 1024 * 1024,
        env: { ...process.env, FACET_HOME: path.join(work, ".facet-home") },
      });
      const line = out.split("\n").reverse().find((l) => l.trim().startsWith("{") && l.includes('"stopReason"'));
      if (!line) throw new Error(`facet chat produced no JSON result line:\n${out.slice(0, 400)}`);
      const j = JSON.parse(line);
      if (!j.ok) throw new Error(`facet chat not ok: ${JSON.stringify(j).slice(0, 200)}`);
      return { text: j.text ?? "", stopReason: j.stopReason ?? "unknown", usage: null, facetSessionId: j.sessionId ?? null };
    },
  };

  // Dispatch
  let dispatched = null;
  try {
    dispatched = await dispatchOffered({
      waveId: wave.waveId,
      agent: `pair-repair-${harness}`,
      runner,
      limit: plan.children.length,
      heartbeatMs: 5000,
      turnDeadlineMs: Number(arg(argv, "turn-deadline-ms", String(20 * 60 * 1000))),
      openspecRoot: path.join(repoRoot, "openspec"),
      probe: async (ctx) => {
        // Use the standard deliverable probe
        const { probeDeliverable } = await import("../server/tide-convergence.js");
        return probeDeliverable(ctx);
      },
      cwdForTask: (task) => task?.repo || runCwd,
    });
  } finally {
    closeWave(wave.waveId);
  }

  // Collect results and re-evaluate pairing
  const roundResults = dispatched.results ?? [];
  const updatedChildren = [];
  for (const child of plan.children) {
    const result = roundResults.find(r => r.taskId === child.taskId);
    const task = getTask(child.taskId);
    updatedChildren.push({ ...child, task, result, gate: result?.gate });
    // Record event on origin task
    const originTaskId = child.card.source.tide.parentTaskId;
    if (originTaskId) {
      recordTaskEvent(originTaskId, "task.pair_repair", {
        detail: { roundTaskId: child.taskId, repoId: child.repoId, verdict: result?.gate?.verdict ?? null },
        now: Date.now(),
      });
    }
  }

  // Re-evaluate pairing with updated statuses
  const allUpdatedChildren = [
    ...allChildren.filter(c => !missing.includes(c.repoId)).map(c => ({ taskId: c.taskId, repoId: c.repoId, status: c.status, task: c })),
    ...updatedChildren.map(c => ({ taskId: c.taskId, repoId: c.repoId, status: c.task?.status ?? "unknown", task: c.task })),
  ];

  const merged = remergePairRepairGate({
    originChildren: allUpdatedChildren,
    changeId,
    repoSpecs: repos,
  });

  summary.repair = {
    roundResults: roundResults.map(r => ({ taskId: r.taskId, status: r.stage, verdict: r.gate?.verdict ?? null })),
    pairing: merged.pairing,
    landed: merged.landed,
    missing: merged.missing,
    upgraded: merged.upgraded,
  };

  if (json) console.log(JSON.stringify(summary, null, 2));
  else {
    console.log(`tide pair-repair: ${changeId} (pairId=${pairId})`);
    console.log(`  补对前: landed=${landed.join(",") || "-"} / missing=${missing.join(",")}`);
    for (const r of roundResults) {
      console.log(`  · ${r.taskId}: ${r.stage}${r.gate ? ` gate=${r.gate.verdict}` : ""}`);
    }
    console.log(`  补对后: landed=${merged.landed.join(",") || "-"} / missing=${merged.missing.join(",") || "-"}`);
    console.log(`  重评: ${merged.verdict}${merged.missing.length ? `（仍缺 ${merged.missing.join(",")}）` : ""}`);
  }

  if (merged.upgraded) {
    if (!json) console.log(`  ✓ 配对升 paired，${changeId} 完成`);
    return 0;
  }
  if (merged.verdict === "blocked" && merged.pairing.reason === UNPAIRED_CROSS_REPO) {
    if (!json) {
      console.error(`  … 仍 blocked(unpaired_cross_repo)：${merged.missing.join(", ")}`);
      if (merged.pairing.error) console.error(`      ${merged.pairing.error}`);
      console.error(`  提示: 若缺仓任务为 env_gated_pending，请先 tide env-round 再 pair-repair`);
    }
    return 4;
  }
  if (!json) console.error(`  ✗ ${merged.code}${merged.pairing?.detail ? `: ${merged.pairing.detail}` : ""}`);
  return 1;
}

// Bundled into facet's dist/facet.js, import.meta.url ALSO equals argv[1] — the
// entry-name guard keeps an import from self-running a repair pass.
const isOwnEntry = /[\\/]tide-pair-repair\.mjs$/.test(fileURLToPath(import.meta.url));
const isMain = isOwnEntry && isEntrypoint(import.meta.url);

if (isMain) {
  try {
    const code = await main(process.argv.slice(2));
    if (code) process.exit(code);
  } catch (err) {
    console.error(`tide pair-repair: ${err?.message ?? err}`);
    process.exit(1);
  }
}

export { main as mainPairRepair, USAGE as pairRepairUsage };