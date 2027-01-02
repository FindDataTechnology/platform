#!/usr/bin/env node
// ── 快照泵每拍判据：谱系三态 + busy 有界等待（openspec: tide-snapshot-pump-not-starving）──
//
// WHY
// ---
// 2026-12-14：泵活了 5 小时、一拍没切。两个叠加根因都长成「正常输出」的样子：
//   ① 谱系门从 pod 读不到在役基线时 rc=2 拒切，每拍一行 ✗，泵心跳照常；
//   ② busy guard 见到任何 queued/in_progress run 就跳，CI 排队时它恒真。
// 两个都没有「等多久就不等了」的界，于是「泵存活」被读成「泵有效」。
//
// 本模块只做判断，不摸 git / kubectl / gh（那是 pumpshell 的事）：
//   lineage: "ok" | "unreadable"（判不出）| "regression"（真断）
//   busy:    run 数（0 即空闲）| "unknown"（gh 读不到——不能猜成空闲）
//
// 判据（与单测一一对应）
//   · regression → 永远 skip：真断不是「判不出」，不许被有界降级放过去。
//   · unreadable → 连续第 N 拍才 cut-with-skip-flag（默认 N=3）；不满 N 仍是 skip。
//   · busy 且队列 age ≤ T（默认 45m）→ skip；> T → 不再等（cut），不 cancel 任何 run。
//   · 2027-01-02：.github/workflows/ci.yml 并发组改回 ci-${{ref}}-${{event}} 且
//     cancel-in-progress:true（最新快照胜出）。泵必须在 CI/镜像门在跑时等待，否则
//     每次切快照都会取消上一轮还没跑完的 CI（53285885166/53287201448 都被取消），
//     永远拿不到完整绿证词。
//   · 两道门都挡时，任一未到期就继续 skip——每道门各有自己的界。
//
// CLI（给 shell 用）：exit 0=cut / 10=cut-with-skip-flag / 11=skip / 12=输入坏
//   node scripts/lib/snapshot-pump-policy.mjs decide \
//     --lineage <ok|unreadable|regression> [--lineage-summary <text>] \
//     --busy <n|unknown> [--queue-age-ms <n> | --queue-oldest <iso>] \
//     --state /tmp/paas-ci-mirror.pump-state.json [--now <iso>]
//   第一行 stdout 是日志行；cut-with-skip-flag 时第二行是 `marker: [lineage-unreadable: …]`。

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

export const DEFAULT_UNREADABLE_LIMIT = 3;
export const DEFAULT_BUSY_MAX_AGE_MS = 45 * 60 * 1000;
export const DEFAULT_AGE_WARN_MS = 45 * 60 * 1000;

// marker 会进提交信息第一行，所以压成单行并截断（"snapshot: paas …" 前缀不受影响）。
export function lineageMarker(summary) {
  const clean = String(summary || "pod unreadable").replace(/\s+/g, " ").trim().slice(0, 120);
  return `[lineage-unreadable: ${clean}]`;
}

export function decidePump({
  lineage,
  busy = false,
  consecutiveUnreadable = 0,
  queueAgeMs = null,
  unreadableLimit = DEFAULT_UNREADABLE_LIMIT,
  busyMaxAgeMs = DEFAULT_BUSY_MAX_AGE_MS,
} = {}) {
  if (lineage === "regression") return { action: "skip", reason: "lineage-regression" };
  // 未知谱系态（探针输出坏了）当成判不出，不能当成 ok。
  const effective = lineage === "ok" || lineage === "unreadable" ? lineage : "unreadable";
  const unreadableTurns = effective === "unreadable" ? consecutiveUnreadable + 1 : 0;

  const lineageBlocked = effective === "unreadable" && unreadableTurns < unreadableLimit;
  const busyUnknown = busy === "unknown" || busy === null || busy === undefined;
  const busyCount = busyUnknown ? 0 : Number(busy);
  const busyAgedOut = Number.isFinite(queueAgeMs) && queueAgeMs > busyMaxAgeMs;
  const busyBlocked = busyUnknown || (busyCount > 0 && !busyAgedOut);

  if (lineageBlocked) return { action: "skip", reason: "lineage-unreadable", unreadableTurns };
  if (busyBlocked) return { action: "skip", reason: busyUnknown ? "ci-busy-unknown" : "ci-busy", unreadableTurns };
  if (effective === "unreadable") {
    return { action: "cut-with-skip-flag", reason: "lineage-unreadable", unreadableTurns };
  }
  return { action: "cut", reason: busyCount > 0 ? "ci-busy-aged-out" : "behind", unreadableTurns };
}

// 跨拍状态：连续判不出第几拍、这一轮饿是从什么时候开始的。
export function nextState(prev = {}, { action, lineage } = {}, now) {
  const consecutiveUnreadable = lineage === "unreadable" ? (prev.consecutiveUnreadable ?? 0) + 1 : 0;
  return { consecutiveUnreadable, skippedSince: action === "skip" ? prev.skippedSince ?? now : null };
}

// 每拍一行，格式被单测钉死：pump: skipped(<reason>) since <ts> (age <n>m)；饿超阈值加 WARN。
export function pumpLogLine({ action, reason, since, now, summary = "", ageWarnMs = DEFAULT_AGE_WARN_MS }) {
  const verb = action === "skip" ? "skipped" : "cut";
  const ageMs = Math.max(0, new Date(now).getTime() - new Date(since).getTime());
  const ageM = Math.floor(ageMs / 60_000);
  const warn = ageMs > ageWarnMs ? "WARN " : "";
  const tail = action === "cut-with-skip-flag" ? ` ${lineageMarker(summary)}` : "";
  return `${warn}pump: ${verb}(${reason}) since ${since} (age ${ageM}m)${tail}`;
}

const isMain = process.argv[1] && process.argv[1] === fileURLToPath(import.meta.url);

function cli(argv) {
  const get = (name, fallback = null) => {
    const i = argv.indexOf(name);
    return i >= 0 && argv[i + 1] !== undefined && !argv[i + 1].startsWith("--") ? argv[i + 1] : fallback;
  };
  const num = (name, fallback) => (get(name) != null && Number.isFinite(Number(get(name))) ? Number(get(name)) : fallback);
  if (argv[0] !== "decide") {
    console.error("usage: snapshot-pump-policy.mjs decide --lineage <ok|unreadable|regression> --busy <n|unknown> --state <path> [--queue-age-ms N] [--queue-oldest ISO] [--now ISO] [--lineage-summary TEXT]");
    process.exit(12);
  }
  const now = get("--now") ?? new Date().toISOString();
  const statePath = get("--state");
  let prev = {};
  if (statePath && existsSync(statePath)) {
    try {
      prev = JSON.parse(readFileSync(statePath, "utf8")) ?? {};
    } catch {
      prev = {};
    }
  }
  const busyRaw = get("--busy", "unknown");
  const busy = busyRaw === "unknown" ? "unknown" : Number(busyRaw);
  let queueAgeMs = num("--queue-age-ms", null);
  const oldest = get("--queue-oldest");
  if (queueAgeMs == null && oldest) queueAgeMs = Math.max(0, Date.parse(now) - Date.parse(oldest));
  const decision = decidePump({
    lineage: get("--lineage"),
    busy,
    consecutiveUnreadable: Number(prev.consecutiveUnreadable) || 0,
    queueAgeMs: Number.isFinite(queueAgeMs) ? queueAgeMs : null,
    unreadableLimit: num("--unreadable-limit", DEFAULT_UNREADABLE_LIMIT),
    busyMaxAgeMs: num("--busy-max-age-ms", DEFAULT_BUSY_MAX_AGE_MS),
  });
  const since = prev.skippedSince ?? now;
  console.log(pumpLogLine({ action: decision.action, reason: decision.reason, since, now, summary: get("--lineage-summary"), ageWarnMs: num("--age-warn-ms", DEFAULT_AGE_WARN_MS) }));
  if (decision.action === "cut-with-skip-flag") console.log(`marker: ${lineageMarker(get("--lineage-summary"))}`);
  if (statePath) writeFileSync(statePath, JSON.stringify(nextState(prev, { action: decision.action, lineage: get("--lineage") }, now)));
  process.exit(decision.action === "cut" ? 0 : decision.action === "cut-with-skip-flag" ? 10 : 11);
}

if (isMain) cli(process.argv.slice(2));
