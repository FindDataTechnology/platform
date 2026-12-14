// delivery-land —— 交付前滚到 main（openspec: tide-lane-delivery-lands-on-main 1.1）
//
// 现场（finddata-39，2026-12-15）：lane 的交付 commit 推到 origin 后 CI 看不到
// （CI 只跑 main/snapshot 分支），gate.ci 永远 unknown，admit 不放行，交付永远
// 进不了 main。本模块补的就是「交付推到 lane 分支之后」那一步：cherry-pick 到
// main，让 CI 看见，让 gate.ci 可转 pass。
//
// 两条纪律：
//   ① 绝不 force——非快进 / 冲突就如实记 event，不静默覆盖；
//   ② 有界重试——同一交付最多 2 次，第 3 次直接 conflict，不再尝试。
//
// 回滚开关：TIDE_LAND_ON_MAIN=0 → planLanding 返回 disabled，行为与现状字节等价。
//
// Run: node --test lib/delivery-land.test.js

import { execFileSync } from "node:child_process";

export const DELIVERY_LAND_EVENT = {
  landed: "task.delivery_landed",
  conflict: "task.delivery_land_conflict",
};

/** 同一交付最多尝试 2 次（spec: 有界重试）。 */
export const MAX_LAND_ATTEMPTS = 2;

export function isLandingEnabled() {
  return process.env.TIDE_LAND_ON_MAIN !== "0";
}

/**
 * GIT_* 环境清洗（与 delivery-push.js 同口径）。
 */
export function gitEnv(env = process.env) {
  const clean = { ...env };
  for (const k of Object.keys(clean)) if (k.startsWith("GIT_")) delete clean[k];
  return clean;
}

function errorText(err) {
  const raw = String(err?.stderr ?? err?.message ?? err ?? "").trim();
  const lines = raw.split("\n").map((l) => l.trim()).filter(Boolean);
  const verdict = lines.find((l) => /rejected|non-fast-forward|fatal:|error:|conflict|denied/i.test(l));
  return verdict || lines.slice(-2).join(" | ") || "unknown";
}

/** 从 git diff --name-only 输出提取文件列表。 */
function parseDiffFiles(output) {
  return String(output ?? "")
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);
}

/**
 * 纯函数面（exec 可注入）：判定 landing 动作。
 *
 * 返回 `{action: "ff"|"cherry-pick"|"conflict"|"disabled"|"no_delivery", ...}`：
 *   - disabled：TIDE_LAND_ON_MAIN=0，行为与现状字节等价
 *   - no_delivery：delivery.committed !== true
 *   - ff：交付提交是 main 的直系后代（可快进）
 *   - cherry-pick：main 与交付的改动不相交，可安全 cherry-pick
 *   - conflict：改动相交，conflict.files 点名冲突文件
 */
export function planLanding({
  delivery = null,
  mainRef = "main",
  exec = execFileSync,
  cwd = ".",
  timeoutMs = 30_000,
  env,
} = {}) {
  if (!isLandingEnabled()) {
    return { action: "disabled", reason: "TIDE_LAND_ON_MAIN=0" };
  }
  if (!delivery?.committed) {
    return { action: "no_delivery", reason: "not_committed" };
  }

  const gexec = (args) =>
    exec("git", args, {
      encoding: "utf8",
      timeout: timeoutMs,
      stdio: ["ignore", "pipe", "pipe"],
      env: env ?? gitEnv(),
    });

  const deliverySha = String(delivery.sha ?? "").trim();
  const mainBranch = String(mainRef ?? "main").trim();

  try {
    // ① 检查交付提交是否是 main 的直系后代（可 fast-forward）
    //    git merge-base --is-ancestor <main> <delivery> → ff
    //    git merge-base --is-ancestor <delivery> <main> → 交付已在 main
    gexec(["-C", cwd, "merge-base", "--is-ancestor", mainBranch, deliverySha]);
    // delivery 是 main 的后代 → 可 ff
    return { action: "ff", deliverySha, mainRef: mainBranch };
  } catch {
    // 不是 ff，继续检查冲突
  }

  try {
    // ② 检查改动是否相交
    //    交付提交改了哪些文件
    const deliveryFiles = parseDiffFiles(
      gexec(["-C", cwd, "diff", "--name-only", `${mainBranch}...${deliverySha}`])
    );

    //    main 上自交付分支点之后改了哪些文件
    //    找 merge-base 作为分叉点
    const mergeBase = String(
      gexec(["-C", cwd, "merge-base", mainBranch, deliverySha])
    ).trim();

    const mainFiles = parseDiffFiles(
      gexec(["-C", cwd, "diff", "--name-only", `${mergeBase}..${mainBranch}`])
    );

    //    交集 = 冲突文件
    const deliverySet = new Set(deliveryFiles);
    const conflicts = mainFiles.filter((f) => deliverySet.has(f));

    if (conflicts.length > 0) {
      return { action: "conflict", files: conflicts, deliverySha, mainRef: mainBranch };
    }

    return { action: "cherry-pick", deliverySha, mainRef: mainBranch };
  } catch (err) {
    return { action: "conflict", files: [], deliverySha, mainRef: mainBranch, error: errorText(err) };
  }
}

/**
 * 从 commit 消息或 git show 提取冲突文件（cherry-pick 失败时用）。
 */
function extractConflictFiles(err) {
  const text = String(err?.stderr ?? err?.message ?? "");
  // cherry-pick 冲突时 git 输出 "CONFLICT (content): Merge conflict in <file>"
  const matches = [...text.matchAll(/CONFLICT.*?in\s+(.+)/g)];
  if (matches.length > 0) {
    return matches.map((m) => m[1].trim());
  }
  return [];
}

function safeRecord(recordEvent, taskId, kind, detail) {
  if (typeof recordEvent !== "function") return;
  try {
    recordEvent(taskId, kind, { detail });
  } catch {
    // 台账写失败不该让 landing 步骤抛出去
  }
}

/**
 * runner 的接线入口：把交付提交前滚到 main。
 *
 * 返回 `{attempted, action?, event?, detail?, reason?}`：
 *   - attempted:false → 这一步不适用（disabled / no_delivery）
 *   - 成功 → event: task.delivery_landed (detail: {laneSha, mainSha})
 *   - 冲突 → event: task.delivery_land_conflict (detail: {files, ...})
 *   - 有界线：第 3 次直接 conflict，不再尝试
 *
 * 不抛；失败仍会落 event。
 */
export function landDelivery({
  taskId = "",
  delivery = null,
  mainRef = "main",
  cwd = ".",
  _branch = null,
  exec = execFileSync,
  recordEvent = null,
  landingAttempts = 0,
  timeoutMs = 30_000,
  env,
} = {}) {
  if (!isLandingEnabled()) {
    return { attempted: false, action: "disabled", reason: "TIDE_LAND_ON_MAIN=0" };
  }
  if (!delivery?.committed) {
    return { attempted: false, action: "no_delivery", reason: "not_committed" };
  }

  const plan = planLanding({ delivery, mainRef, exec, cwd, timeoutMs, env });
  if (plan.action === "disabled") {
    return { attempted: false, action: "disabled", reason: "TIDE_LAND_ON_MAIN=0" };
  }
  if (plan.action === "no_delivery") {
    return { attempted: false, action: "no_delivery", reason: "not_committed" };
  }

  // 有界重试：同一交付最多 2 次
  if (landingAttempts >= MAX_LAND_ATTEMPTS) {
    safeRecord(recordEvent, taskId, DELIVERY_LAND_EVENT.conflict, {
      laneSha: delivery.sha,
      mainRef,
      files: plan.files ?? [],
      reason: "attempts_exhausted",
      attempts: landingAttempts,
    });
    return {
      attempted: true,
      action: "conflict",
      event: DELIVERY_LAND_EVENT.conflict,
      reason: "attempts_exhausted",
      attempts: landingAttempts,
    };
  }

  const gexec = (args) =>
    exec("git", args, {
      encoding: "utf8",
      timeout: timeoutMs,
      stdio: ["ignore", "pipe", "pipe"],
      env: env ?? gitEnv(),
    });

  const deliverySha = String(delivery.sha ?? "").trim();
  const mainBranch = String(mainRef ?? "main").trim();

  try {
    if (plan.action === "ff") {
      // fast-forward：git merge --ff-only
      gexec(["-C", cwd, "merge", "--ff-only", deliverySha]);
      const mainSha = String(gexec(["-C", cwd, "rev-parse", "--short", mainBranch])).trim();
      safeRecord(recordEvent, taskId, DELIVERY_LAND_EVENT.landed, {
        laneSha: deliverySha,
        mainSha,
        via: "ff",
      });
      return {
        attempted: true,
        action: "ff",
        event: DELIVERY_LAND_EVENT.landed,
        mainSha,
      };
    }

    if (plan.action === "cherry-pick") {
      // cherry-pick 交付提交到 main
      try {
        gexec(["-C", cwd, "cherry-pick", deliverySha]);
        const mainSha = String(gexec(["-C", cwd, "rev-parse", "--short", mainBranch])).trim();
        safeRecord(recordEvent, taskId, DELIVERY_LAND_EVENT.landed, {
          laneSha: deliverySha,
          mainSha,
          via: "cherry-pick",
        });
        return {
          attempted: true,
          action: "cherry-pick",
          event: DELIVERY_LAND_EVENT.landed,
          mainSha,
        };
      } catch (cpErr) {
        // cherry-pick 失败 → 清理状态
        try {
          gexec(["-C", cwd, "cherry-pick", "--abort"]);
        } catch { /* already aborted or nothing to abort */ }
        const conflicts = extractConflictFiles(cpErr);
        safeRecord(recordEvent, taskId, DELIVERY_LAND_EVENT.conflict, {
          laneSha: deliverySha,
          mainRef: mainBranch,
          files: conflicts,
          reason: "cherry_pick_failed",
          error: errorText(cpErr),
        });
        return {
          attempted: true,
          action: "conflict",
          event: DELIVERY_LAND_EVENT.conflict,
          files: conflicts,
        };
      }
    }

    // conflict (from plan)
    safeRecord(recordEvent, taskId, DELIVERY_LAND_EVENT.conflict, {
      laneSha: deliverySha,
      mainRef: mainBranch,
      files: plan.files ?? [],
      reason: "changes_intersect",
    });
    return {
      attempted: true,
      action: "conflict",
      event: DELIVERY_LAND_EVENT.conflict,
      files: plan.files ?? [],
    };
  } catch (err) {
    safeRecord(recordEvent, taskId, DELIVERY_LAND_EVENT.conflict, {
      laneSha: deliverySha,
      mainRef: mainBranch,
      files: [],
      reason: "landing_failed",
      error: errorText(err),
    });
    return {
      attempted: true,
      action: "conflict",
      event: DELIVERY_LAND_EVENT.conflict,
      reason: "landing_failed",
    };
  }
}