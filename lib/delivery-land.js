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
import os from "node:os";
import path from "node:path";

export const DELIVERY_LAND_EVENT = {
  landed: "task.delivery_landed",
  conflict: "task.delivery_land_conflict",
  // 前滚步骤本身没能开跑（如 worktree add 失败）：具名事件，不再只打一行日志或空等重试。
  failed: "task.delivery_land_failed",
};

// ── drive/<change> 小步集成（openspec: tide-intra-change-parallel 1.2）────────
//
// 「卡 done 即合入」与「前滚 main」是两件事：前者是**批内**集成分支
// `drive/<change>` 的增量合并（冲突小步暴露），后者是 change 全部收口后的
// 对外落地。两个事件分开记，读者不会把「进了 drive 分支」误读成「进了 main」。
export const DELIVERY_INTEGRATE_EVENT = {
  integrated: "task.delivery_integrated",
  conflict: "task.delivery_integrated_conflict",
  failed: "task.delivery_integrated_failed",
  publishFailed: "task.delivery_integrated_publish_failed",
};

/** 同一交付最多尝试 2 次（spec: 有界重试）。 */
export const MAX_LAND_ATTEMPTS = 2;

/** 同一交付合入 drive 分支最多重试 3 次（并发卡同时合入时 CAS 失败要重读分支）。 */
export const MAX_INTEGRATE_ATTEMPTS = 3;

export function isLandingEnabled() {
  return process.env.TIDE_LAND_ON_MAIN !== "0";
}

/** 回滚开关：TIDE_DRIVE_INTEGRATION=0 → 小步集成整段不执行。 */
export function isDriveIntegrationEnabled() {
  return process.env.TIDE_DRIVE_INTEGRATION !== "0";
}

/**
 * `drive/<change>` 分支名的唯一口径（与 scripts/tide-drive.mjs::laneSlug 同规则）。
 * 这里不 import tide-drive.mjs：那是 CLI 入口，调度热路径不该把它的启动面拖进来。
 */
export function driveBranchFor(changeId) {
  const slug = String(changeId ?? "").replace(/^tide-/, "").replace(/[^a-z0-9]/g, "-");
  return slug ? `drive/${slug}` : null;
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
    // 不是 ff，继续检查「已在 main」与冲突
  }

  try {
    // ①b 交付已经在 main 里（前滚成功但事件/push 重试会再走到这里）：
    //     不需要也无从 cherry-pick（那会撞上自己改过的文件而被误判 conflict）。
    gexec(["-C", cwd, "merge-base", "--is-ancestor", deliverySha, mainBranch]);
    return { action: "already", deliverySha, mainRef: mainBranch };
  } catch {
    // 交付不在 main，继续检查冲突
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
 * 把一张卡的交付小步合入 `drive/<change>`（openspec: tide-intra-change-parallel 1.2）。
 *
 * 与 landDelivery 的分工：landDelivery 是 change 收口后前滚 main；本函数只维护
 * 批内集成分支。判据（全部真 git）：
 *   · 交付提交已以本 commit 或其 cherry-pick 重放（stable patch-id）进分支 → already；
 *   · 交付是分支 tip 的直系后代 → `merge --ff-only` 快进；
 *   · 否则 cherry-pick；有交集 → conflict（具名 files），**不动分支**；
 *   · 目标分支不存在 → 从交付的父提交建分支（首张卡 done 即合入，不等全卡）；
 *   · 合入后 CAS 更新 refs/heads/<drive>；有 pushRemote 时推上去（绝不 force）。
 *
 * 返回 `{attempted, action, event?, branch, sha?, files?, reason?}`；不抛。
 * 冲突时调用方把该卡标 blocked（本函数只给判定与事件，不写台账状态）。
 */
export function integrateDelivery({
  taskId = "",
  changeId = "",
  delivery = null,
  branch = null,
  pushRemote = null,
  cwd = ".",
  exec = execFileSync,
  recordEvent = null,
  timeoutMs = 30_000,
  env,
} = {}) {
  if (!isDriveIntegrationEnabled()) {
    return { attempted: false, action: "disabled", reason: "TIDE_DRIVE_INTEGRATION=0" };
  }
  if (!delivery?.committed) {
    return { attempted: false, action: "no_delivery", reason: "not_committed" };
  }
  const driveBranch = String(branch ?? "").trim() || driveBranchFor(changeId);
  if (!driveBranch) {
    safeRecord(recordEvent, taskId, DELIVERY_INTEGRATE_EVENT.failed, {
      laneSha: delivery.sha ?? null,
      reason: "no_change_branch",
    });
    return { attempted: true, action: "failed", event: DELIVERY_INTEGRATE_EVENT.failed, reason: "no_change_branch" };
  }

  const gexec = (args, overrides = {}) =>
    exec("git", args, {
      encoding: "utf8",
      timeout: timeoutMs,
      stdio: ["ignore", "pipe", "pipe"],
      env: env ?? gitEnv(),
      ...overrides,
    });
  const deliverySha = String(delivery.sha ?? "").trim();

  for (let attempt = 1; attempt <= MAX_INTEGRATE_ATTEMPTS; attempt += 1) {
    // 生产形态①：交付本来就在 drive/<change> 的检出里（lane 的分支就是集成分支）。
    // 这时它已经在分支上：写「已集成」事件，不重复合并。
    let here = null;
    try {
      here = String(gexec(["-C", cwd, "branch", "--show-current"]) ?? "").trim();
    } catch { here = null; }
    if (here === driveBranch) {
      try {
        const hereHead = String(gexec(["-C", cwd, "rev-parse", "HEAD"]) ?? "").trim();
        gexec(["-C", cwd, "merge-base", "--is-ancestor", deliverySha, hereHead]);
        safeRecord(recordEvent, taskId, DELIVERY_INTEGRATE_EVENT.integrated, {
          laneSha: deliverySha,
          branch: driveBranch,
          sha: hereHead,
          via: "lane_is_integration_branch",
        });
        return { attempted: true, action: "already", event: DELIVERY_INTEGRATE_EVENT.integrated, branch: driveBranch, sha: hereHead };
      } catch { /* delivery not on this HEAD: fall through to the worktree merge */ }
    }

    let oldTip = null;
    try {
      oldTip = String(gexec(["-C", cwd, "rev-parse", "--verify", "--quiet", `refs/heads/${driveBranch}`]) ?? "").trim();
    } catch {
      oldTip = null;
    }

    // 已在分支里：幂等重放，不是一次新的合入。两种形状都算「已集成」：
    //   ① 交付提交本身是分支祖先（lane 就是集成分支 / ff 过）；
    //   ② 交付内容已经以另一个提交进去（cherry-pick 重放）——按 stable patch-id 比。
    if (oldTip) {
      let ancestor = false;
      try {
        gexec(["-C", cwd, "merge-base", "--is-ancestor", deliverySha, oldTip]);
        ancestor = true;
      } catch { ancestor = false; }
      const replay = ancestor ? false : deliveryAlreadyOnBranch(gexec, cwd, oldTip, deliverySha);
      if (ancestor || replay) {
        safeRecord(recordEvent, taskId, DELIVERY_INTEGRATE_EVENT.integrated, {
          laneSha: deliverySha,
          branch: driveBranch,
          sha: oldTip,
          via: ancestor ? "already_ancestor" : "already_patch_id",
        });
        return { attempted: true, action: "already", event: DELIVERY_INTEGRATE_EVENT.integrated, branch: driveBranch, sha: oldTip };
      }
    }

    let tipSha;
    try {
      tipSha = oldTip ?? String(gexec(["-C", cwd, "rev-parse", `${deliverySha}^`]) ?? "").trim();
      if (!tipSha) throw new Error("delivery has no parent");
    } catch (err) {
      safeRecord(recordEvent, taskId, DELIVERY_INTEGRATE_EVENT.failed, {
        laneSha: deliverySha || null,
        branch: driveBranch,
        reason: "base_unresolved",
        error: errorText(err),
      });
      return { attempted: true, action: "failed", event: DELIVERY_INTEGRATE_EVENT.failed, branch: driveBranch, reason: "base_unresolved" };
    }

    // 用一次性 detached worktree 合入：不动调用方（lane）的工作树与 HEAD。
    const wt = path.join(os.tmpdir(), `.tide-integrate-${taskId || "card"}-${Date.now().toString(36)}-${attempt}`);
    let added = false;
    try {
      gexec(["-C", cwd, "worktree", "add", "--detach", "-q", wt, tipSha]);
      added = true;
      let action = "cherry-pick";
      // ff：交付是 tip 的直系后代；否则 cherry-pick（不相交由 git 自己判，
      // 有交集就冲突——与「白名单不相交才并行」同一语义，不另造一套预判）。
      let ff = false;
      try {
        gexec(["-C", wt, "merge-base", "--is-ancestor", tipSha, deliverySha]);
        ff = true;
      } catch { ff = false; }
      if (ff) {
        action = "ff";
        gexec(["-C", wt, "merge", "--ff-only", "-q", deliverySha]);
      } else {
        action = "cherry-pick";
        try {
          gexec(["-C", wt, "-c", "user.name=tide-integrate", "-c", "user.email=tide-integrate@example.invalid", "cherry-pick", deliverySha]);
        } catch (cpErr) {
          // 先读真实冲突面（index 里的 unmerged 文件），再 abort；只解析 stderr
          // 会漏掉不含 "CONFLICT ... in" 的老 git 文案（实测 files 为空）。
          let conflictFiles = [];
          try {
            conflictFiles = String(gexec(["-C", wt, "diff", "--name-only", "--diff-filter=U"]) ?? "")
              .split("\n").map((l) => l.trim()).filter(Boolean);
          } catch { conflictFiles = []; }
          if (conflictFiles.length === 0) conflictFiles = extractConflictFiles(cpErr);
          try { gexec(["-C", wt, "cherry-pick", "--abort"]); } catch { /* nothing to abort */ }
          safeRecord(recordEvent, taskId, DELIVERY_INTEGRATE_EVENT.conflict, {
            laneSha: deliverySha,
            branch: driveBranch,
            files: conflictFiles,
            reason: "cherry_pick_failed",
            error: errorText(cpErr),
          });
          return {
            attempted: true,
            action: "conflict",
            event: DELIVERY_INTEGRATE_EVENT.conflict,
            branch: driveBranch,
            files: conflictFiles,
            reason: "cherry_pick_failed",
          };
        }
      }
      const newTip = String(gexec(["-C", wt, "rev-parse", "HEAD"]) ?? "").trim();
      // 推进 ref：分支若正被某棵工作树检出，git 会回滚 update-ref（安全）；
      // 这种情形下改成在那棵树里 ff，绝不 force。
      const holder = worktreeHoldingBranch(gexec, cwd, driveBranch);
      if (holder && oldTip) {
        // 检出这棵分支的工作树可能有在途改动（lane 正在跑）：ff 会把它带着
        // 未提交文件推进到新 tip，等于静默改变别人的工作树。脏树一律拒绝，
        // 具名留痕，等下一轮干净了再合。
        let holderDirty = "";
        try {
          holderDirty = String(gexec(["-C", holder, "status", "--porcelain"]) ?? "").trim();
        } catch { holderDirty = "?"; }
        if (holderDirty) {
          safeRecord(recordEvent, taskId, DELIVERY_INTEGRATE_EVENT.failed, {
            laneSha: deliverySha,
            branch: driveBranch,
            reason: "holder_dirty",
            holder,
          });
          return { attempted: true, action: "failed", event: DELIVERY_INTEGRATE_EVENT.failed, branch: driveBranch, reason: "holder_dirty" };
        }
        try {
          gexec(["-C", holder, "merge", "--ff-only", "-q", newTip]);
        } catch (ffErr) {
          safeRecord(recordEvent, taskId, DELIVERY_INTEGRATE_EVENT.failed, {
            laneSha: deliverySha,
            branch: driveBranch,
            reason: "branch_checked_out",
            holder,
            error: errorText(ffErr),
          });
          return { attempted: true, action: "failed", event: DELIVERY_INTEGRATE_EVENT.failed, branch: driveBranch, reason: "branch_checked_out" };
        }
      } else if (holder && !oldTip) {
        // 分支不存在却被检出：矛盾态，交给 update-ref 下一次 CAS 去暴露。
        safeRecord(recordEvent, taskId, DELIVERY_INTEGRATE_EVENT.failed, {
          laneSha: deliverySha,
          branch: driveBranch,
          reason: "branch_checked_out_without_ref",
          holder,
        });
        return { attempted: true, action: "failed", event: DELIVERY_INTEGRATE_EVENT.failed, branch: driveBranch, reason: "branch_checked_out_without_ref" };
      } else if (oldTip) {
        gexec(["-C", cwd, "update-ref", `refs/heads/${driveBranch}`, newTip, oldTip]);
      } else {
        gexec(["-C", cwd, "update-ref", `refs/heads/${driveBranch}`, newTip]);
      }
      let published = null;
      if (pushRemote) {
        try {
          gexec(["-C", cwd, "push", String(pushRemote), `refs/heads/${driveBranch}:refs/heads/${driveBranch}`]);
          published = String(pushRemote);
        } catch (pushErr) {
          safeRecord(recordEvent, taskId, DELIVERY_INTEGRATE_EVENT.publishFailed, {
            laneSha: deliverySha,
            branch: driveBranch,
            sha: newTip,
            remote: String(pushRemote),
            error: errorText(pushErr),
          });
        }
      }
      safeRecord(recordEvent, taskId, DELIVERY_INTEGRATE_EVENT.integrated, {
        laneSha: deliverySha,
        branch: driveBranch,
        sha: newTip,
        via: action,
        ...(published ? { remote: published } : {}),
      });
      return {
        attempted: true,
        action,
        event: DELIVERY_INTEGRATE_EVENT.integrated,
        branch: driveBranch,
        sha: newTip,
      };
    } catch (err) {
      const msg = errorText(err);
      const raced = /cannot lock ref|is at .* but expected|failed to update ref/i.test(String(err?.stderr ?? err?.message ?? ""));
      if (raced && attempt < MAX_INTEGRATE_ATTEMPTS) continue;
      // 两个失败面必须分开具名：抢不上 CAS（别人先推进了分支，重试有界用尽）
      // 与集成过程本身出错是不同的事。此前重试用尽时落进 integrate_failed，
      // 函数末尾那条 ref_race_exhausted 是永远走不到的死代码——读者只看到
      // 「分支没动」而没有一条说明「是 CAS 连抢三拍没抢上」的事件。
      const reason = raced ? "ref_race_exhausted" : "integrate_failed";
      safeRecord(recordEvent, taskId, DELIVERY_INTEGRATE_EVENT.failed, {
        laneSha: deliverySha,
        branch: driveBranch,
        reason,
        attempts: attempt,
        error: msg,
      });
      return { attempted: true, action: "failed", event: DELIVERY_INTEGRATE_EVENT.failed, branch: driveBranch, reason, attempts: attempt };
    } finally {
      if (added) {
        try {
          gexec(["-C", cwd, "worktree", "remove", "--force", wt]);
        } catch { /* best effort cleanup */ }
      }
    }
  }
  // 走不到这里：每拍要么返回，要么 continue；最后一拍的 catch 已具名返回。
  // 留一条兜底只为「循环被改坏」时有话可说，而不是静默 undefined。
  safeRecord(recordEvent, taskId, DELIVERY_INTEGRATE_EVENT.failed, {
    laneSha: deliverySha,
    branch: driveBranch,
    reason: "ref_race_exhausted",
    attempts: MAX_INTEGRATE_ATTEMPTS,
  });
  return { attempted: true, action: "failed", event: DELIVERY_INTEGRATE_EVENT.failed, branch: driveBranch, reason: "ref_race_exhausted", attempts: MAX_INTEGRATE_ATTEMPTS };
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

/** 一次提交的 stable patch-id（同内容不同提交 = 同 id）：幂等重放判据。 */
function patchIdOf(gexec, cwd, rev) {
  try {
    const diff = String(gexec(["-C", cwd, "show", "--pretty=format:", rev]) ?? "");
    if (!diff.trim()) return null;
    const out = String(gexec(["-C", cwd, "patch-id", "--stable"], { input: diff, stdio: ["pipe", "pipe", "pipe"] }) ?? "").trim();
    return out.split(/\s+/)[0] || null;
  } catch {
    return null;
  }
}

/** 交付是否已以「另一个提交」进了分支（cherry-pick 重放）：比较 patch-id。 */
function deliveryAlreadyOnBranch(gexec, cwd, branchTip, deliverySha) {
  const want = patchIdOf(gexec, cwd, deliverySha);
  if (!want) return false;
  try {
    const revs = String(gexec(["-C", cwd, "rev-list", "--max-count=50", branchTip, `^${deliverySha}^`]) ?? "")
      .split("\n").map((l) => l.trim()).filter(Boolean);
    for (const rev of revs) {
      if (patchIdOf(gexec, cwd, rev) === want) return true;
    }
  } catch { /* unreadable: not already */ }
  return false;
}

/**
 * 集成分支当前被哪棵工作树检出（`git worktree list --porcelain`）。
 * 只用于「别用 update-ref 推进一棵正被检出的分支」这一条安全规则。
 */
function worktreeHoldingBranch(gexec, cwd, branch) {
  try {
    const porcelain = String(gexec(["-C", cwd, "worktree", "list", "--porcelain"]) ?? "");
    let wt = null;
    for (const line of porcelain.split("\n")) {
      if (line.startsWith("worktree ")) wt = line.slice("worktree ".length);
      else if (line.startsWith("branch ") && wt) {
        const br = line.slice("branch ".length).replace(/^refs\/heads\//, "");
        if (br === branch) return wt;
      }
    }
  } catch { /* unreadable: fall through to no-holder */ }
  return null;
}

function isDetachedHead(gexec, cwd) {
  try {
    gexec(["-C", cwd, "symbolic-ref", "-q", "--short", "HEAD"]);
    return false;
  } catch {
    return true;
  }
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
 * 两种落地形态：
 *   - cwd 在 main 分支上：merge/cherry-pick 直接推进 main（旧行为，不变）；
 *   - cwd 是 detached worktree（`worktree add --detach <path> <baseRef>`）：
 *     分支名不再被占用，merge/cherry-pick 只动 HEAD；结果要写回 main——
 *     有 pushRemote 时推送 `<remote> HEAD:refs/heads/<mainRef>`（绝不 force，
 *     不动部署树占着的本地 main 分支），没有 pushRemote 才 CAS 更新本地 mainRef。
 *
 * 不抛；失败仍会落 event。
 */
export function landDelivery({
  taskId = "",
  delivery = null,
  mainRef = "main",
  baseRef = null,
  pushRemote = null,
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

  const gexec = (args) =>
    exec("git", args, {
      encoding: "utf8",
      timeout: timeoutMs,
      stdio: ["ignore", "pipe", "pipe"],
      env: env ?? gitEnv(),
    });

  const baseBranch = String(baseRef ?? mainRef ?? "main").trim();
  const plan = planLanding({ delivery, mainRef: baseBranch, exec, cwd, timeoutMs, env });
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

  const deliverySha = String(delivery.sha ?? "").trim();
  const mainBranch = String(mainRef ?? "main").trim();

  try {
    if (plan.action !== "ff" && plan.action !== "cherry-pick" && plan.action !== "already") {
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
    }

    if (plan.action === "ff") {
      // fast-forward：git merge --ff-only
      gexec(["-C", cwd, "merge", "--ff-only", deliverySha]);
    } else if (plan.action === "cherry-pick") {
      // cherry-pick 交付提交到 base（main / gitee/main）
      try {
        gexec(["-C", cwd, "cherry-pick", deliverySha]);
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
          reason: "cherry_pick_failed",
        };
      }
    }

    // 落地结果：detached worktree 里 merge/cherry-pick 只动 HEAD，不会推进任何分支
    // ref；必须显式写回 main（有 pushRemote 推远端 main，否则 CAS 更新本地 mainRef）。
    const detached = isDetachedHead(gexec, cwd);
    let mainSha;
    if (detached) {
      const newHead = String(gexec(["-C", cwd, "rev-parse", "HEAD"])).trim();
      if (pushRemote) {
        // 推回远端 main（gitee main）——绝不 force；本地 main 可能被部署树占着或落后，不动它。
        try {
          gexec(["-C", cwd, "push", String(pushRemote), `HEAD:refs/heads/${mainBranch}`]);
        } catch (pushErr) {
          safeRecord(recordEvent, taskId, DELIVERY_LAND_EVENT.conflict, {
            laneSha: deliverySha,
            mainRef: mainBranch,
            files: [],
            reason: "push_failed",
            error: errorText(pushErr),
          });
          return {
            attempted: true,
            action: "conflict",
            event: DELIVERY_LAND_EVENT.conflict,
            reason: "push_failed",
          };
        }
        mainSha = String(gexec(["-C", cwd, "rev-parse", "--short", newHead])).trim();
      } else {
        const oldMain = String(gexec(["-C", cwd, "rev-parse", "--verify", `refs/heads/${mainBranch}`])).trim();
        try {
          gexec(["-C", cwd, "update-ref", `refs/heads/${mainBranch}`, newHead, oldMain]);
        } catch (refErr) {
          safeRecord(recordEvent, taskId, DELIVERY_LAND_EVENT.conflict, {
            laneSha: deliverySha,
            mainRef: mainBranch,
            files: [],
            reason: "main_ref_update_failed",
            error: errorText(refErr),
          });
          return {
            attempted: true,
            action: "conflict",
            event: DELIVERY_LAND_EVENT.conflict,
            reason: "main_ref_update_failed",
          };
        }
        mainSha = String(gexec(["-C", cwd, "rev-parse", "--short", mainBranch])).trim();
      }
    } else {
      if (pushRemote) {
        try {
          gexec(["-C", cwd, "push", String(pushRemote), `refs/heads/${mainBranch}:refs/heads/${mainBranch}`]);
        } catch (pushErr) {
          safeRecord(recordEvent, taskId, DELIVERY_LAND_EVENT.conflict, {
            laneSha: deliverySha,
            mainRef: mainBranch,
            files: [],
            reason: "push_failed",
            error: errorText(pushErr),
          });
          return {
            attempted: true,
            action: "conflict",
            event: DELIVERY_LAND_EVENT.conflict,
            reason: "push_failed",
          };
        }
      }
      mainSha = String(gexec(["-C", cwd, "rev-parse", "--short", mainBranch])).trim();
    }

    const via = plan.action;
    safeRecord(recordEvent, taskId, DELIVERY_LAND_EVENT.landed, {
      laneSha: deliverySha,
      mainSha,
      via,
      ...(pushRemote ? { pushRemote: String(pushRemote) } : {}),
    });
    return {
      attempted: true,
      action: via,
      event: DELIVERY_LAND_EVENT.landed,
      mainSha,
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
