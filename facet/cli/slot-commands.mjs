// `facet slots <show|leases>` — 本机槽位总量与额度占用。
//
// 槽位是 FACET 的本机资源：这台机器一次能并行跑多少个 ACP 槽位，
// 由 FACET 定总量（FACET_SLOT_TOTAL / 硬件上限），Tide 的 workstream 领额度。
// 这条命令把「总量 / 已派额度 / 租约 / 现场会话数」摊开，便于核对是否超配。

import os from "node:os";
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import {
  hostSlotTotal,
  hostHardware,
  hardwareSlotCeiling,
  globalSlotStatus,
  resolveDispatchDir,
  liveRunnerSprintIds,
} from "../../lib/tide-slot-pool.js";
import { listSprintRecords } from "../../lib/facet-sprint.js";

const UNFINISHED_PACKET_STATUSES = new Set(["queued", "running", "awaiting_integration"]);

function isLiveRun(rec) {
  return (rec?.packets ?? []).some((p) => UNFINISHED_PACKET_STATUSES.has(p?.status));
}

function runCapacity(rec) {
  const n = Number(rec?.capacity);
  if (Number.isFinite(n) && n >= 1) return Math.floor(n);
  return rec?.runKind === "item" ? 1 : null;
}

/** 现场真实活着的 ACP 会话数（best effort，取不到返回 null）。 */
export function liveAcpSessionCount() {
  for (const bin of ["/usr/bin/pgrep", "/bin/pgrep", "pgrep"]) {
    try {
      const out = execFileSync(bin, ["-f", "doubao acp serve"], { encoding: "utf8", timeout: 5000 });
      return out.split(/\r?\n/).filter((l) => l.trim()).length;
    } catch (err) {
      // pgrep 没匹配到会以 1 退出：那是 0 个会话，不是「取不到」。
      if (err?.status === 1) return 0;
      if (err?.code === "ENOENT" || err?.status === undefined) continue;
      return null;
    }
  }
  return null;
}

function readSwap() {
  try {
    const out = execFileSync("sysctl", ["-n", "vm.swapusage"], { encoding: "utf8", timeout: 3000 });
    const total = /total = ([\d.]+)M/.exec(out)?.[1];
    const used = /used = ([\d.]+)M/.exec(out)?.[1];
    return total && used ? { totalMb: Math.round(Number(total)), usedMb: Math.round(Number(used)) } : null;
  } catch {
    return null;
  }
}

/**
 * 派发进程（launchd 里的 supervisor / facet-service）实际用的槽位总量。
 *
 * 槽位总量是「派发进程的环境」定的（FACET_SLOT_TOTAL 写在
 * cloud.finddata.tide-dispatch.plist 里），而人在 shell 里跑 `facet slots show`
 * 是没有那个环境的。只看自己 env 算出来的数会跟真正在派发的总量对不上
 * （常见现象：命令说 12，泵实际按 18 跑）。所以以派发心跳里记下的
 * slotBudget 为准，本 CLI 自己算的那个只作为对照。
 */
export function readDispatchBudget({ env = process.env, dispatchDir = null, now = Date.now(), staleAfterMs = 10 * 60 * 1000 } = {}) {
  const dir = dispatchDir ?? resolveDispatchDir(env);
  let hb = null;
  try {
    hb = JSON.parse(fs.readFileSync(path.join(dir, "sprint.heartbeat"), "utf8"));
  } catch {
    return null;
  }
  const sb = hb?.slotBudget ?? null;
  const total = Number(sb?.total);
  if (!Number.isFinite(total) || total < 1) return null;
  const at = Number(hb?.at) || null;
  const ageMs = at ? Math.max(0, now - at) : null;
  const ceiling = Number(sb?.ceiling);
  const requested = Number(sb?.requested);
  return {
    total: Math.floor(total),
    source: String(sb?.source ?? "heartbeat"),
    requested: Number.isFinite(requested) ? Math.floor(requested) : Math.floor(total),
    ceiling: Number.isFinite(ceiling) ? Math.floor(ceiling) : null,
    clamped: Boolean(sb?.clamped),
    at,
    ageMs,
    stale: ageMs === null || ageMs > staleAfterMs,
  };
}

/**
 * 汇总本机槽位状况。records/leases 可注入，便于测试。
 */
export function collectSlotReport({ env = process.env, hw = {}, records = null, leases = null, sessions, swap, liveRunnerIds = null, dispatchBudget = undefined, now = Date.now() } = {}) {
  const hardware = hostHardware(hw);
  const cliBudget = hostSlotTotal(env, hardware);
  // dispatchBudget 传 null 表示「不读派发心跳」（测试/离线核对用），undefined 才去读。
  const dispatch = dispatchBudget === undefined ? readDispatchBudget({ env, now }) : dispatchBudget;
  // 派发进程的配置才是「这台机器此刻真的在花几个槽位」，优先用它；
  // 心跳缺失（派发没起来 / 文件被挪走）才退回本 CLI 环境自己算的值。
  const budget = dispatch && !dispatch.stale
    ? {
      total: dispatch.total,
      source: dispatch.source,
      requested: dispatch.requested,
      ceiling: dispatch.ceiling ?? cliBudget.ceiling,
      clamped: dispatch.clamped,
      from: "dispatch",
    }
    : { ...cliBudget, from: "cli" };
  const all = records ?? listSprintRecords({ env });
  const liveIds = liveRunnerIds ?? liveRunnerSprintIds(resolveDispatchDir(env));
  const live = all.filter(isLiveRun);
  // 占额度的是「此刻真在跑」的包（每个 running 包就是一个 ACP 会话），
  // 而且只有「有活着 runner 在带」的 run 才算：死掉的 runner / 没人认领的孤儿
  // sprint 留下的 running 是陈旧标记（重起该 run 时会被 resetStaleRunningPackets
  // 复位），不能一直吃本机额度。名义 capacity 是这条 run 自己的池子上限，单列供核对。
  const runningOf = (rec) => (rec.packets ?? []).filter((p) => p?.status === "running").length;
  const idOf = (rec) => rec.sprintId ?? rec.id ?? null;
  const withRunner = live.filter((rec) => liveIds.has(idOf(rec)));
  const withoutRunner = live.filter((rec) => !liveIds.has(idOf(rec)) && runningOf(rec) > 0);
  const reservations = withRunner.map((rec) => ({
    runId: idOf(rec),
    workstreamId: rec.workstreamId ?? "(未归属)",
    running: runningOf(rec),
    capacity: runCapacity(rec),
  }));
  const staleRuns = withoutRunner.map((rec) => ({
    runId: idOf(rec),
    workstreamId: rec.workstreamId ?? "(未归属)",
    staleRunning: runningOf(rec),
  }));
  const byWorkstream = new Map();
  for (const r of reservations) {
    const cur = byWorkstream.get(r.workstreamId) ?? { running: 0, capacity: 0 };
    byWorkstream.set(r.workstreamId, { running: cur.running + r.running, capacity: cur.capacity + (r.capacity ?? 0) });
  }
  const running = reservations.reduce((sum, r) => sum + r.running, 0);
  const staleRunning = staleRuns.reduce((sum, r) => sum + r.staleRunning, 0);
  const grantedCapacity = reservations.reduce((sum, r) => sum + (r.capacity ?? 0), 0);
  return {
    hardware: { cpus: hardware.cpus, totalMemMb: hardware.totalMemMb, ceiling: hardwareSlotCeiling(hardware) },
    budget: {
      total: budget.total,
      source: budget.source,
      requested: budget.requested,
      ceiling: budget.ceiling,
      clamped: budget.clamped,
      from: budget.from,
    },
    cliBudget: { total: cliBudget.total, source: cliBudget.source, requested: cliBudget.requested, ceiling: cliBudget.ceiling },
    dispatch: dispatch ? { total: dispatch.total, source: dispatch.source, ageMs: dispatch.ageMs, stale: dispatch.stale } : null,
    usage: {
      running,
      staleRunning,
      grantedCapacity,
      free: Math.max(0, budget.total - running),
      overCommitted: Math.max(0, running - budget.total),
      byWorkstream: [...byWorkstream.entries()]
        .map(([workstreamId, v]) => ({ workstreamId, running: v.running, capacity: v.capacity }))
        .sort((a, b) => b.running - a.running || b.capacity - a.capacity),
      staleRuns,
      reservations,
    },
    leases: leases ?? globalSlotStatus({ dispatchDir: resolveDispatchDir(env), limit: budget.total }),
    sessions: sessions === undefined ? liveAcpSessionCount() : sessions,
    swap: swap === undefined ? readSwap() : swap,
    loadAvg1m: Number(os.loadavg()[0].toFixed(2)),
  };
}

const USAGE = [
  "facet slots show [--json]      本机槽位总量、各 workstream 已派额度、租约与现场会话数",
  "facet slots leases [--json]    只看租约文件（用于排查 shell 重启后卡住的槽位）",
];

function parseFlags(argv) {
  const flags = {};
  const positional = [];
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a.startsWith("--")) {
      const key = a.slice(2);
      const next = argv[i + 1];
      if (next && !next.startsWith("--")) { flags[key] = next; i += 1; } else { flags[key] = true; }
    } else {
      positional.push(a);
    }
  }
  return { flags, positional };
}

export async function slotMain(argv, { log = console.log, env = process.env } = {}) {
  const { flags, positional } = parseFlags(argv);
  const cmd = positional[0] || "show";
  if (flags.help || cmd === "help") {
    log(USAGE.join("\n"));
    return 0;
  }
  if (cmd === "leases") {
    const dispatch = readDispatchBudget({ env });
    const budget = hostSlotTotal(env);
    const limit = dispatch && !dispatch.stale ? dispatch.total : budget.total;
    const status = globalSlotStatus({ dispatchDir: resolveDispatchDir(env), limit: limit });
    log(JSON.stringify({ ok: true, limit: status.limit, active: status.active, free: status.free, leases: status.leases }, null, flags.json ? 0 : 2));
    return 0;
  }
  if (cmd !== "show") {
    log(`unknown slots command: ${cmd}\n${USAGE.join("\n")}`);
    return 2;
  }
  const report = collectSlotReport({ env });
  if (flags.json) {
    log(JSON.stringify({ ok: true, ...report }));
    return 0;
  }
  const lines = [];
  const sourceLabel = report.budget.from === "dispatch"
    ? `派发心跳${report.dispatch?.ageMs !== null && report.dispatch?.ageMs !== undefined ? ` ${Math.round(report.dispatch.ageMs / 1000)}s 前` : ""}`
    : "本 CLI 环境（派发心跳缺失或已过期）";
  lines.push(`本机槽位总量 ${report.budget.total}（来源 ${report.budget.source} · ${sourceLabel}；硬件上限 ${report.budget.ceiling}；请求 ${report.budget.requested}${report.budget.clamped ? "，已按硬件裁剪" : ""}）`);
  if (report.budget.from === "dispatch" && report.cliBudget.total !== report.budget.total) {
    lines.push(`注：本 shell 没带派发环境，按 ${report.cliBudget.source} 会算成 ${report.cliBudget.total}——以派发心跳的 ${report.budget.total} 为准`);
  }
  lines.push(`硬件 ${report.hardware.cpus} 核 / ${Math.round(report.hardware.totalMemMb / 1024)}GB；load(1m) ${report.loadAvg1m}${report.swap ? `；swap ${report.swap.usedMb}/${report.swap.totalMb}MB` : ""}`);
  lines.push(`在跑 ${report.usage.running} / 本机总量 ${report.budget.total}，剩余 ${report.usage.free}${report.usage.overCommitted ? `，超配 ${report.usage.overCommitted}` : ""}；名义额度 ${report.usage.grantedCapacity}；租约 ${report.leases.active}/${report.leases.limit}；现场 ACP 会话 ${report.sessions ?? "未知"}`);
  if (report.usage.staleRunning) lines.push(`陈旧 running（没有活着 runner 在带，不计入占用）：${report.usage.staleRunning}`);
  if (report.usage.byWorkstream.length) {
    lines.push("按 workstream（在跑 / 名义额度）：");
    for (const w of report.usage.byWorkstream) lines.push(`  ${w.workstreamId}  ${w.running} / ${w.capacity}`);
  }
  log(lines.join("\n"));
  return 0;
}
