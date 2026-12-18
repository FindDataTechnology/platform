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
  // 两个面都要看：launchd 的 ProgramArguments 可能是薄壳 launcher.sh（机器面），
  // 也可能是入仓后的 scripts/tide-launch.sh（真源）。别只匹配一个名字。
  // 2026-12-19 实测教训：Thin shell `launcher.sh` exec 到仓内脚本后，进程命令行
  // 只剩 `tide-launch.sh`——只匹配 `dispatch/` 前缀会把活泵报成 dead。
  try {
    return execFileSync("pgrep", ["-f", "(launcher|tide-launch)\\.sh"], { encoding: "utf8" });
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

/** 命令行入口。--json 给机器读者，--now 让测试能钉时间。 */
export function main(argv = process.argv.slice(2), { env = process.env } = {}) {
  const json = argv.includes("--json");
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
