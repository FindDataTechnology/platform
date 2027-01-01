#!/usr/bin/env node
// 派发泵心跳探针（tide-pump-heartbeat-and-versioned-launcher 1.1）
//
// 背景（2026-12-19 01:44 实测）：派发泵在 00:35 后停摆 82 分钟没人发现——
// launchd 的 KeepAlive 只管「进程崩了」，不管「进程活着但不再拍」。当晚真因
// 是主循环卡在无超时的 `git fetch` 上：进程状态 running、心跳零拍。
// 缺的读者就是本探针：读 `~/.facet/dispatch/pump.heartbeat`（epoch ms，launcher
// 每越过一个**阻塞段边界**写一次），以四态如实报告，stale/dead 必须具名，绝不静默。
//
// 四态（退出码即判词，契约见 spec）：
//   alive     0  心跳龄期 < 阈值、launcher 进程在
//   stale     1  心跳龄期 >= 阈值（进程可能还在，但已经不再推进——本夜那种形态）
//   dead      1  launcher 进程不存在（心跳有没有都算）
//   unreadable 2 心跳文件存在但读不出/解析不了（判不出，绝不升级成 alive）
//
// ── 阈值为什么不是「3 拍」────────────────────────────────────────────────
// spec 原文写「stale 阈值 = 3 拍」，按 15s/拍算是 45s。但实测一拍（tick）的墙钟
// 是 150-420s：主循环里 `timeout $DRIVE_CAP node tide.mjs drive` 这一段本身可以
// 跑满 420s。若阈值取 45s，**健康的泵每拍都会被判 stale**（2026-12-19 实测：
// 版本化上线后探针立刻报 STALE 7 拍，而泵是好的）。判据必须能区分「正常长段」
// 与「真挂起」，否则它就是个永远红的摆设（constraint: criterion-must-fire-on-real-data）。
// 所以阈值改成毫秒、缺省 600s，且**必须大于最长有界段**（DRIVE_CAP=420s + 余量）；
// 一段 `timeout` 保护下的慢 drive 不算挂起，超过它才说明 timeout 本身失效或循环
// 卡在别处——那才是要报的。相对 82 分钟的无观测，10 分钟具名告警就是真改进。

import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

/** 一拍 = launcher 主循环的 sleep 15s（仅用于把龄期换算成「拍」给人读）。 */
export const TICK_MS = 15_000;
/** 缺省 stale 阈值：600s。必须 > 最长有界段（DRIVE_CAP 420s）。 */
export const DEFAULT_STALE_MS = 600_000;
export const DEFAULT_HEARTBEAT = path.join(os.homedir(), ".facet", "dispatch", "pump.heartbeat");

/** launcher 进程是否在（机器面 launcher.sh 或真源 tide-launch.sh 都算）。 */
export function launcherRunning({ pgrep = defaultPgrep } = {}) {
  try {
    const out = pgrep();
    return Boolean(out && out.trim());
  } catch {
    return false;
  }
}

function defaultPgrep() {
  // 泵的进程名会变：机器面薄壳 launcher.sh、仓内真源 tide-launch.sh、以及并行
  // 会话起的变体 tide-launch-clean.sh。2026-12-19 实测：只匹配前两个会把正在跑的
  // `tide-launch-clean.sh` 报成 DEAD——误报比不报更糟（会触发假告警）。
  // 所以按「tide-launch*.sh 或 launcher*.sh」匹配，覆盖已知全部形态。
  try {
    return execFileSync("pgrep", ["-f", "tide-launch[^ ]*\\.sh|/[a-z-]*launcher[^ ]*\\.sh"], { encoding: "utf8" });
  } catch (e) {
    // pgrep 无匹配时退出码 1（不是错误）；把 stdout 原样交回，空串即「没在跑」。
    if (e?.status === 1) return "";
    throw e;
  }
}

/**
 * 纯判定：给定心跳时间戳、当前时间、进程存活与阈值，返回四态。
 * 拆成纯函数是为了让负例自证可写（新鲜心跳必须 alive、stale 必须报）。
 * @returns {{state: "alive"|"stale"|"dead"|"unreadable", ageMs: number|null, ticks: number|null, thresholdMs: number, reason: string}}
 */
export function classifyHeartbeat({
  heartbeatAt = null,
  now = Date.now(),
  running = true,
  thresholdMs = DEFAULT_STALE_MS,
  tickMs = TICK_MS,
} = {}) {
  const ticks = heartbeatAt == null || !Number.isFinite(heartbeatAt)
    ? null
    : Math.floor(Math.max(0, now - heartbeatAt) / tickMs);
  // 先判进程：进程没了就没有「龄期」可言。反过来先报 stale 会把一个崩溃的泵
  // 说成「卡住」，让运维去查错了方向。
  if (!running) {
    return {
      state: "dead",
      ageMs: heartbeatAt == null ? null : Math.max(0, now - heartbeatAt),
      ticks,
      thresholdMs,
      reason: "launcher 进程不存在（launchd KeepAlive 只管崩溃，这里报的是进程真的没了）",
    };
  }
  if (heartbeatAt == null || !Number.isFinite(heartbeatAt)) {
    return {
      state: "unreadable",
      ageMs: null,
      ticks: null,
      thresholdMs,
      reason: "进程在，但心跳文件读不出（判不出——绝不当作 alive）",
    };
  }
  const ageMs = Math.max(0, now - heartbeatAt);
  if (ageMs >= thresholdMs) {
    return {
      state: "stale",
      ageMs,
      ticks,
      thresholdMs,
      reason: `进程在，但已经 ${Math.round(ageMs / 1000)}s（${ticks} 拍）没推进，超过阈值 ${Math.round(thresholdMs / 1000)}s——正是「活着但挂起」那种停摆`,
    };
  }
  return { state: "alive", ageMs, ticks, thresholdMs, reason: "心跳新鲜" };
}

/** 读心跳文件：不存在 → present=false；存在但坏 → present=true, at=null。 */
export function readHeartbeat(file = DEFAULT_HEARTBEAT, { readFile = readFileSync, exists = existsSync } = {}) {
  try {
    if (!exists(file)) return { present: false, at: null };
    const raw = String(readFile(file, "utf8")).trim();
    const at = Number(raw);
    if (!Number.isFinite(at) || at <= 0) return { present: true, at: null };
    return { present: true, at };
  } catch {
    return { present: true, at: null };
  }
}

const EXIT = { alive: 0, stale: 1, dead: 1, unreadable: 2 };

// ── drift：泵活着，但跑的是旧代码 ───────────────────────────────────────────
// 判活（上面四态）只回答「泵在拍吗」，不回答「拍的是哪份代码」。2026-12-19 实测
// 的形态：机制（harness-ladder 等）已入 gitee/main，但执行树停在旧 HEAD、关键文件
// 还没到——泵健康地跑着旧代码，探针报 alive，机制却从未生效。这面没人看=静默失效。
// 这里补一个独立维度：比较执行树 HEAD 与 reference（缺省 gitee/main）的距离，并检查
// 一组 marker 文件是否存在。in-sync / behind / unknown 三态，behind 必须具名。
//
// 纯函数：由调用方注入 head/ref 与 marker 清单，零 IO，可直接 node --test。
export const DEFAULT_MARKERS = Object.freeze([
  "lib/harness-ladder.js", // multi-harness 阶梯单一真源（2026-12-19）
]);

/**
 * 纯判定：执行树相对 reference 的漂移。
 * @param {{head?: string|null, ref?: string|null, ahead?: number|null, behind?: number|null,
 *          missingMarkers?: string[], refKnown?: boolean}} o
 *   ahead/behind 由调用方用 rev-list --left-right --count 算好；refKnown=false 表示 ref 读不到。
 * @returns {{state: "in-sync"|"behind"|"unknown", behind: number|null, ahead: number|null,
 *            missingMarkers: string[], reason: string}}
 */
export function classifyDrift({
  head = null,
  ref = null,
  ahead = null,
  behind = null,
  missingMarkers = [],
  refKnown = true,
} = {}) {
  const missing = Array.isArray(missingMarkers) ? missingMarkers.filter((m) => typeof m === "string" && m.trim()) : [];
  if (!refKnown) {
    return {
      state: "unknown", behind: null, ahead: null, missingMarkers: missing,
      reason: `读不到 reference（${ref ?? "?"}）——判不出执行树是否落后，绝不当作 in-sync`,
    };
  }
  const b = Number.isFinite(behind) ? behind : null;
  const a = Number.isFinite(ahead) ? ahead : null;
  const diverged = a != null && a > 0;
  if ((b != null && b > 0) || missing.length > 0) {
    const bits = [];
    if (b != null && b > 0) bits.push(`落后 ${b} 个提交`);
    if (diverged) bits.push(`本地另有 ${a} 个提交（分叉）`);
    if (missing.length > 0) bits.push(`缺关键文件 ${missing.join(", ")}`);
    return {
      state: "behind", behind: b, ahead: a, missingMarkers: missing,
      reason: `执行树 ${head ?? "?"} 与 ${ref ?? "?"} 不同步：${bits.join("；")}——泵活着但在跑旧代码`,
    };
  }
  return {
    state: "in-sync", behind: b ?? 0, ahead: a ?? 0, missingMarkers: [],
    reason: `执行树与 ${ref ?? "?"} 同步`,
  };
}

/** 读执行树的 HEAD / 与 reference 的距离 / marker 是否存在（IO 只在这里）。 */
export function driftInfo({ repo = null, ref = "gitee/main", markers = DEFAULT_MARKERS, cwd = process.cwd(), run = defaultGit } = {}) {
  const root = repo || cwd;
  const git = (args) => {
    try { return String(run(args, root)).trim(); } catch { return null; }
  };
  const head = git(["rev-parse", "HEAD"]);
  const refSha = git(["rev-parse", "--verify", `${ref}^{commit}`]);
  let ahead = null;
  let behind = null;
  if (refSha) {
    const counts = git(["rev-list", "--left-right", "--count", `HEAD...${ref}`]);
    if (counts) {
      const [a, b] = counts.split(/\s+/).map(Number);
      if (Number.isFinite(a) && Number.isFinite(b)) { ahead = a; behind = b; }
    }
  }
  const missingMarkers = markers.filter((m) => !existsSync(path.join(root, m)));
  return classifyDrift({ head, ref: refSha ? `${ref}@${refSha.slice(0, 9)}` : ref, ahead, behind, missingMarkers, refKnown: Boolean(refSha) });
}

function defaultGit(args, cwd) {
  return execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8", timeout: 15_000, stdio: ["ignore", "pipe", "ignore"] });
}

/** 泵的执行树：优先 TIDE_DRIVE_REPO，其次从启动器的 REPO= 行读，皆无 → null。 */
export function resolvePumpRepo(env = process.env, { readFile = readFileSync, exists = existsSync } = {}) {
  for (const f of [path.join(os.homedir(), ".facet", "dispatch", "launcher.sh"), path.join(env.TIDE_DRIVE_REPO || "", "scripts", "tide-launch.sh")]) {
    try {
      if (!f || !exists(f)) continue;
      const m = String(readFile(f, "utf8")).match(/^REPO=(\S+)/m);
      if (m) return m[1];
    } catch { /* next source */ }
  }
  return null;
}


/** 命令行入口。--json 给机器读者，--now 让测试能钉时间。 */
export function main(argv = process.argv.slice(2), { env = process.env } = {}) {
  const json = argv.includes("--json");
  // ── drift 分支（独立维度）：只判「执行树是否落后」，不碰心跳四态。
  // 与判活正交：泵可以 alive 但 behind（跑旧代码）。--drift 让调用方单问这一面。
  if (argv.includes("--drift")) {
    const repo = env.TIDE_DRIVE_REPO || resolvePumpRepo(env) || process.cwd();
    const drift = driftInfo({ repo, ref: env.TIDE_PUMP_REF || "gitee/main", run: env.TIDE_PUMP_GIT ? undefined : defaultGit });
    if (json) console.log(JSON.stringify({ ...drift, repo }, null, 2));
    else if (drift.state === "in-sync") console.log(`pump-drift: in-sync（${repo}）`);
    else console.error(`pump-drift: ${drift.state.toUpperCase()} — ${drift.reason}；执行树 ${repo}`);
    return drift.state === "behind" ? 1 : drift.state === "unknown" ? 2 : 0;
  }
  const nowArg = argv.find((a) => a.startsWith("--now="));
  const now = nowArg ? Number(nowArg.split("=")[1]) : Date.now();
  const file = env.TIDE_PUMP_HEARTBEAT || DEFAULT_HEARTBEAT;
  const thresholdMs = Number(env.TIDE_PUMP_STALE_MS || DEFAULT_STALE_MS) || DEFAULT_STALE_MS;

  const hb = readHeartbeat(file);
  const running = launcherRunning();
  const verdict = classifyHeartbeat({ heartbeatAt: hb.at, now, running, thresholdMs });

  if (json) {
    console.log(JSON.stringify({ ...verdict, heartbeatFile: file, present: hb.present, now }, null, 2));
  } else if (verdict.state === "alive") {
    console.log(`pump-heartbeat: alive（龄期 ${Math.round(verdict.ageMs / 1000)}s / ${verdict.ticks} 拍）`);
  } else {
    // 具名告警：状态 + 龄期 + 阈值 + 心跳文件路径，一行能贴进 hygiene-reds.log。
    const age = verdict.ageMs == null ? "龄期未知" : `龄期 ${Math.round(verdict.ageMs / 1000)}s（${verdict.ticks} 拍）`;
    console.error(`pump-heartbeat: ${verdict.state.toUpperCase()} — ${age}，阈值 ${Math.round(verdict.thresholdMs / 1000)}s；${verdict.reason}；心跳文件 ${file}`);
  }
  return EXIT[verdict.state] ?? 2;
}

// 作为脚本直接跑时才执行（被 import 做单测时不跑，避免测试进程被 exit 带走）。
if (process.argv[1] && import.meta.url === `file://${path.resolve(process.argv[1])}`) {
  process.exit(main());
}
