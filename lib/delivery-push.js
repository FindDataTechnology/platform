// delivery-push —— 交付即推 lane 分支（openspec: tide-delivery-pushes-lane-branch 1.1）
//
// 现场（finddata-39，2026-12-14）：lane 的交付 commit 不上任何远端——separation
// 1.1 的 1680e099d、story-depth 1.1 的 b0ab4e262 在 gitee/origin 都 `ls-remote`
// 查无；于是 gate 的 ci 探针永远 `unknown`（没有 commit 给 CI 判），admit 又要
// gate pass 才放行 merge，环闭死。本模块补的就是「交付落 commit 之后」那一步。
//
// 三件事，只有第三件碰台账：
//   ① 把 lane 分支推到 origin（**永不 force**：拒绝就是拒绝，不伪造结论）；
//   ② 用 `git ls-remote` 复核远端真的含这个 sha——push 退出 0 只说「远端给了
//      回话」，不等于「我推的那个 commit 在远端」；
//   ③ 落 task 事件：成功 `task.delivery_pushed`（branch+sha+remote），失败
//      `task.delivery_push_failed`。失败不抛、不阻断交付：分支留在本地、
//      ci 面保持 unknown 才是诚实态。
//
// 分工：argv 构造 / ref 校验 / ls-remote 解析是纯函数；`planDeliveryPush` 可注入
// exec（单测用 local bare repo 真跑一次），`pushDeliveredBranch` 是 runner 的接线
// 入口（delivery.committed 才推，事件经注入的 recordEvent 落台账）。
//
// Run: node --test lib/delivery-push.test.js

import { execFileSync } from "node:child_process";

/** 交付推送结论的两个台账事件（detail: {branch, sha, remote, reason?, error?}）。 */
export const DELIVERY_PUSH_EVENT = {
  pushed: "task.delivery_pushed",
  failed: "task.delivery_push_failed",
};

/**
 * 写入口纪律：任何一次 push/ls-remote 调用都不许出现强制/破坏性开关。
 * 这不是注释而是 argv 断言（no-force-ever）——`--force` 会把「拒绝」变成
 * 「静默覆盖别人的分支」，而这正是本 change 要防的第二种丢交付。
 */
export const FORBIDDEN_PUSH_FLAGS = Object.freeze([
  "-f",
  "--force",
  "--force-with-lease",
  "--force-if-includes",
  "--mirror",
  "--delete",
  "--prune",
]);

/** 单个 argv token 是否带强制/破坏语义（含 `-uf` 这类短开关串与 `--force=x`）。 */
export function isForceLikeToken(token) {
  const t = String(token ?? "");
  if (!t.startsWith("-")) return false;
  const head = t.split("=")[0];
  if (FORBIDDEN_PUSH_FLAGS.includes(head) || FORBIDDEN_PUSH_FLAGS.includes(t)) return true;
  if (head.startsWith("--force")) return true;
  // 短开关可以串写（git push -uf），按字母出现判 `f`。
  return /^-[A-Za-z]+$/.test(head) && head.slice(1).includes("f");
}

/** argv 断言：任一 token 带强制语义就抛（调用方把它转成拒绝结果，不吞）。 */
export function assertNoForceArgv(argv) {
  for (const token of Array.isArray(argv) ? argv : []) {
    if (isForceLikeToken(token)) {
      throw new Error(`delivery_push_force_flag_forbidden: ${token}`);
    }
  }
  return argv;
}

/**
 * git ref / remote 名是否可安全当 argv token 用。核心是**不许以 `-` 开头**
 * （否则 `git push origin --force` 会被 git 当开关而不是 refspec），外加
 * git check-ref-format 的几条硬规则。远程只允许 origin 这类名字，不收 URL：
 * 本模块只推配置里已有的 remote，避免把凭据拼进 argv。
 */
export function isSafeRefName(name) {
  const n = String(name ?? "").trim();
  if (!n) return false;
  if (n.startsWith("-")) return false;
  if (!/^[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(n)) return false;
  if (n.includes("..") || n.includes("//")) return false;
  if (n.endsWith("/") || n.endsWith(".") || n.endsWith(".lock")) return false;
  if (n.includes("@{")) return false;
  return true;
}

/** 交付 sha 必须是 7–40 位十六进制（commitDelivery 给的是 --short）。 */
export function isDeliverySha(sha) {
  return /^[0-9a-f]{7,40}$/i.test(String(sha ?? "").trim());
}

/**
 * 写入口纪律的另一半：不推 main/master。只有 steward 合并后 main 才移动；
 * runner 若在共享工作树上落了交付提交（`--cwd` 缺省 = 仓根），推 main 等于
 * 绕过合并纪律。宁可记一条 protected_branch 的失败事件，也不推保护分支。
 */
export const PROTECTED_BRANCHES = Object.freeze(["main", "master"]);

export function isProtectedBranch(branch) {
  const b = String(branch ?? "").trim().toLowerCase().replace(/^refs\/heads\//, "");
  return PROTECTED_BRANCHES.includes(b);
}

/** `git push <remote> <branch>` 的 argv（显式 refspec，不依赖 upstream 配置）。 */
export function pushArgv({ cwd, branch, remote = "origin" } = {}) {
  return ["-C", cwd, "push", remote, branch];
}

/** `git ls-remote <remote> refs/heads/<branch>` 的 argv——推完复核用。 */
export function lsRemoteArgv({ cwd, branch, remote = "origin" } = {}) {
  return ["-C", cwd, "ls-remote", remote, `refs/heads/${branch}`];
}

/**
 * 从 ls-remote 输出里找该 sha。返回 `{matched, sha, ref}`：`sha` 是远端
 * 实际值（全量），匹配用前缀（交付 sha 可能是 --short）。空输出 = 远端没这个
 * 分支，matched false 且 sha null——「查无」也是一种结论。
 */
export function parseLsRemote(output, { sha } = {}) {
  const want = String(sha ?? "").trim().toLowerCase();
  const lines = String(output ?? "").split("\n").map((l) => l.trim()).filter(Boolean);
  for (const line of lines) {
    const [remoteSha, ref] = line.split(/\s+/);
    if (!remoteSha || !ref) continue;
    const got = remoteSha.toLowerCase();
    if (want && (got === want || (want.length >= 7 && got.startsWith(want)))) {
      return { matched: true, sha: remoteSha, ref };
    }
  }
  const first = lines[0]?.split(/\s+/) ?? [];
  return { matched: false, sha: first[0] ?? null, ref: first[1] ?? null };
}

/**
 * GIT_* 环境清洗。2026-12-14 事故：手工探针留着 GIT_DIR，让一个测试 fixture 的
 * `git add` 写进了真仓（commitDelivery 里同一段防御）。这里每条 git 调用都跑在
 * 清洗后的 env 上，否则 `-C cwd` 会输给 GIT_DIR/GIT_WORK_TREE/GIT_INDEX_FILE。
 */
export function gitEnv(env = process.env) {
  const clean = { ...env };
  for (const k of Object.keys(clean)) if (k.startsWith("GIT_")) delete clean[k];
  return clean;
}

/** 最后一条有内容的错误行（execFileSync 的 stderr 才是 git 的真正拒绝理由）。 */
function errorText(err) {
  const raw = String(err?.stderr ?? err?.message ?? err ?? "").trim();
  const lines = raw.split("\n").map((l) => l.trim()).filter(Boolean);
  // `! [rejected] ... (non-fast-forward)` 常在第一行，而 stderr 尾部是 hint——
  // 只截尾会把「为什么被拒」丢掉，事件里就只剩使用提示。优先带判定那一行。
  const verdict = lines.find((l) => /rejected|non-fast-forward|fatal:|error:|denied|not found/i.test(l));
  const tail = lines.slice(-2).join(" | ");
  return [verdict, verdict && tail && !tail.includes(verdict) ? tail : null].filter(Boolean).join(" | ") || tail || "unknown";
}

/**
 * 纯函数面（exec 可注入）：推 lane 分支 → ls-remote 复核 → 结构化结论。
 *
 * 正例：`push origin <branch>` 后 ls-remote 含 sha → `{pushed:true, sha:<远端全量>}`。
 * 负例：push 失败（无远端/网络/非快进拒绝）→ `{pushed:false, reason:"push_failed"}`，
 * **不抛**——一次推送失败不该炸掉整条 wave，也不该把交付改判成失败。
 *
 * `reason` 取值：invalid_branch / protected_branch / invalid_remote / invalid_sha /
 * no_cwd / unsafe_argv / push_failed / verify_failed / sha_not_on_remote。
 */
export function planDeliveryPush({
  cwd = ".",
  branch,
  sha,
  remote = "origin",
  exec = execFileSync,
  timeoutMs = 30_000,
  env,
} = {}) {
  const br = String(branch ?? "").trim();
  const want = String(sha ?? "").trim();
  const rem = String(remote ?? "").trim() || "origin";
  const base = { branch: br || null, remote: rem, expectedSha: want || null };

  if (typeof cwd !== "string" || !cwd) return { pushed: false, reason: "no_cwd", ...base };
  if (!isSafeRefName(br)) return { pushed: false, reason: "invalid_branch", ...base };
  if (isProtectedBranch(br)) return { pushed: false, reason: "protected_branch", ...base };
  if (!isSafeRefName(rem)) return { pushed: false, reason: "invalid_remote", ...base };
  if (!isDeliverySha(want)) return { pushed: false, reason: "invalid_sha", ...base };

  const gexec = (args) => exec("git", args, {
    encoding: "utf8",
    timeout: timeoutMs,
    stdio: ["ignore", "pipe", "pipe"],
    env: env ?? gitEnv(),
  });

  let pushCall;
  let lsCall;
  try {
    pushCall = pushArgv({ cwd, branch: br, remote: rem });
    lsCall = lsRemoteArgv({ cwd, branch: br, remote: rem });
    assertNoForceArgv([...pushCall, ...lsCall]);
  } catch (err) {
    return { pushed: false, reason: "unsafe_argv", error: errorText(err), ...base };
  }

  try {
    gexec(pushCall);
  } catch (err) {
    // 拒绝就是拒绝（非快进 / 无权限 / 无远端）：记失败事件，绝不 force 补一刀。
    return { pushed: false, reason: "push_failed", argv: pushCall, error: errorText(err), ...base };
  }

  let out;
  try {
    out = String(gexec(lsCall) ?? "");
  } catch (err) {
    return { pushed: false, reason: "verify_failed", argv: lsCall, error: errorText(err), ...base };
  }

  const match = parseLsRemote(out, { sha: want });
  if (!match.matched) {
    return {
      pushed: false,
      reason: "sha_not_on_remote",
      argv: lsCall,
      foundSha: match.sha,
      ref: match.ref,
      ...base,
    };
  }
  return {
    pushed: true,
    sha: match.sha,
    ref: match.ref ?? `refs/heads/${br}`,
    argv: pushCall,
    ...base,
  };
}

/** worktree 当前分支（detached / 读不到 → null；commitDelivery 也拒绝 detached）。 */
export function deliveryBranchOf({ cwd, exec = execFileSync, env } = {}) {
  if (typeof cwd !== "string" || !cwd) return null;
  try {
    const out = String(exec("git", ["-C", cwd, "symbolic-ref", "-q", "--short", "HEAD"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      env: env ?? gitEnv(),
    }) ?? "").trim();
    return out || null;
  } catch {
    return null;
  }
}

function safeRecord(recordEvent, taskId, kind, detail) {
  if (typeof recordEvent !== "function") return;
  try {
    recordEvent(taskId, kind, { detail });
  } catch {
    // 台账写失败不该让交付推送步骤抛出去；调用方日志会照实报卡片状态。
  }
}

/**
 * runner 的接线入口：只在 `delivery.committed === true` 时推（没有新交付就没有
 * 新东西要推，重复推只会制造噪音），推完写且只写一条事件。
 *
 * 返回 `{attempted, push?, event?, reason?}`——`attempted:false` 表示这一步不适用。
 * 不抛；失败仍会落 `task.delivery_push_failed`（含 reason），ci 面保持 unknown。
 */
export function pushDeliveredBranch({
  taskId,
  cwd,
  delivery = null,
  branch = null,
  remote = "origin",
  exec = execFileSync,
  recordEvent = null,
} = {}) {
  if (delivery?.committed !== true) {
    return { attempted: false, reason: "no_delivery" };
  }
  const sha = String(delivery.sha ?? "").trim();
  const given = branch && String(branch).trim() ? String(branch).trim() : "";
  const br = given || deliveryBranchOf({ cwd, exec });

  if (!br) {
    const detail = { branch: null, sha: sha || null, remote: String(remote ?? "origin"), reason: "no_branch" };
    safeRecord(recordEvent, taskId, DELIVERY_PUSH_EVENT.failed, detail);
    return { attempted: true, push: { pushed: false, reason: "no_branch" }, event: DELIVERY_PUSH_EVENT.failed };
  }

  const push = planDeliveryPush({ cwd, branch: br, sha, remote, exec });
  if (push.pushed) {
    safeRecord(recordEvent, taskId, DELIVERY_PUSH_EVENT.pushed, {
      branch: br,
      sha: push.sha ?? sha,
      remote: push.remote,
    });
    return { attempted: true, push, event: DELIVERY_PUSH_EVENT.pushed };
  }

  safeRecord(recordEvent, taskId, DELIVERY_PUSH_EVENT.failed, {
    branch: br,
    sha: sha || null,
    remote: push.remote,
    reason: push.reason,
    error: push.error ?? null,
  });
  return { attempted: true, push, event: DELIVERY_PUSH_EVENT.failed };
}
