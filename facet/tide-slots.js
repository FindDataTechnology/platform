// ── Slot (槽位) live snapshot for the 数字工位 wall ─────────────────────────────
//
// Read-only projection of what the pump's 18 slot workers are doing right now:
//   · ~/.facet/dispatch/pull-claims/*  → slot → {change, at, pid}
//   · ~/.facet/dispatch/pull-plan.json →待领队列
//   · /tmp/pull-slots.log (tail)       → 每槽位最近事件（领到/跑完/其它）与近期完成聚合
//   · pgrep                            → worker / supervisor 进程数
// Pure Node builtins; all IO injectable for tests.

import { existsSync, readFileSync, readdirSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";

export const SLOT_CLAIM_TTL_MS = 600_000;

function parseKey(raw) {
  let key = String(raw ?? "");
  try { key = decodeURIComponent(key); } catch { /* keep raw */ }
  const i = key.indexOf("|");
  if (i < 0) return { key, mode: "unknown", change: key };
  return { key, mode: key.slice(0, i), change: key.slice(i + 1) };
}

function isAlive(pid) {
  if (!Number.isFinite(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; } catch (e) { return e?.code === "EPERM"; }
}

function defaultExec(cmd, args) {
  try { return execFileSync(cmd, args, { encoding: "utf8", timeout: 4000, stdio: ["ignore", "pipe", "ignore"] }) ?? ""; } catch { return ""; }
}

function defaultReadTail(logPath, bytes) {
  if (!existsSync(logPath)) return "";
  try { return execFileSync("tail", ["-c", String(bytes), logPath], { encoding: "utf8", timeout: 4000, maxBuffer: bytes * 2, stdio: ["ignore", "pipe", "ignore"] }) ?? ""; } catch { return ""; }
}

/** Parse pull-slots.log text into per-slot events. Exported for tests. */
export function parseSlotLog(text) {
  const perSlot = new Map();
  const recentEvents = [];
  for (const line of String(text ?? "").split(/\r?\n/)) {
    const m = /^\[slot ([^\]]+)\] (.*)$/.exec(line);
    if (!m) continue;
    const slot = m[1];
    const body = m[2];
    let ev;
    let claimKey = null;
    let priority = null;
    let secs = null;
    const lmClaim = /^领到 (.+?)（priority=(-?\d+)）$/.exec(body);
    const lmDone = /^(.+?) 跑完 (\d+)s — 回来领下一条$/.exec(body);
    if (lmClaim) {
      ev = { type: "claimed", text: body };
      claimKey = lmClaim[1];
      priority = Number(lmClaim[2]);
    } else if (lmDone) {
      ev = { type: "done", text: body };
      claimKey = lmDone[1];
      secs = Number(lmDone[2]);
    } else {
      ev = { type: "log", text: body };
    }
    if (!perSlot.has(slot)) perSlot.set(slot, { events: [], completions: 0, totalSecs: 0, lastClaimKey: null, lastPriority: null });
    const agg = perSlot.get(slot);
    agg.events.push(ev);
    if (agg.events.length > 10) agg.events.shift();
    if (ev.type === "claimed") { agg.lastClaimKey = claimKey; agg.lastPriority = priority; }
    if (ev.type === "done") { agg.completions += 1; agg.totalSecs += secs; }
    recentEvents.push({ slot, ...ev });
  }
  return { perSlot, recentEvents: recentEvents.slice(-12).reverse() };
}

export function readSlotsSnapshot({
  dispatchDir = path.join(os.homedir(), ".facet", "dispatch"),
  logPath = "/tmp/pull-slots.log",
  target = Number(process.env.TIDE_SLOT_TARGET || 18) || 18,
  now = Date.now(),
  ttlMs = SLOT_CLAIM_TTL_MS,
  exec = defaultExec,
  readTail = defaultReadTail,
  tailBytes = 2 * 1024 * 1024,
  aliveFn = isAlive,
} = {}) {
  const claimsDir = path.join(dispatchDir, "pull-claims");
  const claimBySlot = new Map();
  if (existsSync(claimsDir)) {
    for (const f of readdirSync(claimsDir)) {
      let j = {};
      try { j = JSON.parse(readFileSync(path.join(claimsDir, f), "utf8")); } catch { continue; }
      const slot = String(j.slot ?? "").trim();
      if (!slot) continue;
      const at = Number(j.at) || 0;
      const prev = claimBySlot.get(slot);
      if (prev && prev.at >= at) continue; // keep newest claim per slot
      const { key, mode, change } = parseKey(f);
      const pid = Number(j.pid) || null;
      const alive = aliveFn(pid);
      const ageMs = at > 0 ? Math.max(0, now - at) : null;
      claimBySlot.set(slot, { slot, pid, alive, key, mode, change, at, ageMs, stale: ageMs != null && ageMs > ttlMs });
    }
  }

  let plan = { updatedAt: null, entries: [] };
  const planFile = path.join(dispatchDir, "pull-plan.json");
  try { if (existsSync(planFile)) plan = JSON.parse(readFileSync(planFile, "utf8")); } catch { /* ignore */ }

  const logText = readTail(logPath, tailBytes);
  const { perSlot, recentEvents } = parseSlotLog(logText);

  const workers = exec("pgrep", ["-f", "tide-slot-worker.mjs"]).split(/\s+/).filter(Boolean).length;
  const supervisors = exec("pgrep", ["-f", "tide-slot-supervisor.sh"]).split(/\s+/).filter(Boolean).length;

  const slots = [];
  for (const c of claimBySlot.values()) {
    const agg = perSlot.get(c.slot);
    const status = !c.alive ? "dead" : c.stale ? "stale" : "working";
    slots.push({
      slot: c.slot,
      status,
      pid: c.pid,
      alive: c.alive,
      mode: c.mode,
      change: c.change,
      key: c.key,
      claimedAt: c.at || null,
      ageMs: c.ageMs,
      stale: c.stale,
      priority: agg?.lastPriority ?? null,
      lastEvent: agg?.events?.length ? agg.events[agg.events.length - 1] : null,
      completions: agg?.completions ?? 0,
      avgSecs: agg && agg.completions > 0 ? Math.round(agg.totalSecs / agg.completions) : null,
      events: agg?.events ?? [],
    });
  }
  slots.sort((a, b) => String(a.slot).localeCompare(String(b.slot), undefined, { numeric: true }));

  const idleCount = Math.max(0, target - slots.length);
  for (let i = 0; i < idleCount; i += 1) {
    slots.push({ slot: null, idleIndex: i + 1, status: "idle", pid: null, alive: false, mode: null, change: null, key: null, claimedAt: null, ageMs: null, priority: null, lastEvent: null, completions: 0, avgSecs: null, events: [] });
  }

  return {
    ok: true,
    now,
    target,
    ttlMs,
    workers,
    supervisors,
    claims: claimBySlot.size,
    queue: Array.isArray(plan.entries) ? plan.entries.length : 0,
    planUpdatedAt: plan.updatedAt ?? null,
    planPreview: (plan.entries ?? []).slice(0, 30).map((e) => ({ changeId: e.changeId ?? e.change ?? null, mode: e.mode ?? null, redo: Boolean(e.redo), priority: e.priority ?? null })),
    slots,
    recentEvents,
  };
}