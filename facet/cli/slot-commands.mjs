// `facet slots <show|leases>` — 本机槽位总量与额度占用。
//
// 槽位是 FACET 的本机资源：这台机器一次能并行跑多少个 ACP 槽位，
// 由 FACET 定总量（FACET_SLOT_TOTAL / 硬件上限），Tide 的 workstream 领额度。
// 这条命令把「总量 / 已派额度 / 租约 / 现场会话数」摊开，便于核对是否超配。

import os from "node:os";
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
 * 汇总本机槽位状况。records/leases 可注入，便于测试。
 */
export function collectSlotReport({ env = process.env, hw = {}, records = null, leases = null, sessions, swap, liveRunnerIds = null } = {}) {
  const hardware = hostHardware(hw);
  const budget = hostSlotTotal(env, hardware);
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
    budget: { total: budget.total, source: budget.source, requested: budget.requested, ceiling: budget.ceiling, clamped: budget.clamped },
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
    const budget = hostSlotTotal(env);
    const status = globalSlotStatus({ dispatchDir: resolveDispatchDir(env), limit: budget.total });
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
  lines.push(`本机槽位总量 ${report.budget.total}（来源 ${report.budget.source}；硬件上限 ${report.budget.ceiling}；请求 ${report.budget.requested}${report.budget.clamped ? "，已按硬件裁剪" : ""}）`);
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
