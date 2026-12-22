#!/usr/bin/env node
// tide-eval-replay —— Tide 评测 v2 离线重放（P2）：
//   冻结 30 张已 done 卡的 acceptance 检查 → 在干净工作树上离线重跑 → 记 pass@1。
//
// 为什么要有它：自动 gate 的 acceptance 是「卡自己声明的判据」，其中一部分是
// file-contains 这类弱判据，存在「写了就算过」的风险。离线重放把已 done 卡的
// 判据冻结下来，在**当前代码**上重跑一遍：今天还过不过？过不了 = 后来改坏了，
// 或当初就虚过。这是唯一能证伪 done 的自动手段（设计文档 §3）。
//
// USAGE
//   node scripts/tide-eval-replay.mjs build [--days 14] [--limit 30] [--per-change 2] [--out <corpus>]
//   node scripts/tide-eval-replay.mjs run   [--corpus <corpus>] [--workdir <dir>] [--limit N] [--timeout-ms 120000] [--json]
//   node scripts/tide-eval-replay.mjs status
// 默认路径：语料 ~/.facet/eval/replay-corpus.json；历史 ~/.facet/eval/replay-history.jsonl
// 退出：0 成功；1 台账/语料不可用；2 用法错误。

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { defaultMetricsDbPath, openMetricsDb } from "./tide-metrics.mjs";

const DAY_MS = 86_400_000;
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const evalDir = (env = process.env) => path.join(env.TIDE_EVAL_DIR || path.join(env.HOME || os.homedir(), ".facet", "eval"));
const corpusPath = (env = process.env) => env.TIDE_EVAL_REPLAY_CORPUS || path.join(evalDir(env), "replay-corpus.json");
const historyPath = (env = process.env) => path.join(evalDir(env), "replay-history.jsonl");

// 网络类命令在离线重放里不可判（且会挂住）——直接不进语料。
const NETWORK_CMD_RE = /(^|[\s'"`])(gh|curl|wget|ssh|scp|rsync)\s+/;
const NETWORK_URL_RE = /https?:\/\//;

export function parseArgs(argv) {
  const cmd = argv[0] && !argv[0].startsWith("--") ? argv[0] : "run";
  const rest = argv[0] && !argv[0].startsWith("--") ? argv.slice(1) : argv;
  const flags = new Set();
  const values = {};
  for (let i = 0; i < rest.length; i += 1) {
    const a = rest[i];
    if (!a.startsWith("--")) continue;
    const k = a.slice(2);
    if (["json", "quiet", "help"].includes(k)) flags.add(k);
    else { values[k] = rest[i + 1]; i += 1; }
  }
  return { cmd, flags, values };
}

function toArr(v) {
  if (Array.isArray(v)) return v;
  if (typeof v === "string" && v.trim()) {
    try { const p = JSON.parse(v); return Array.isArray(p) ? p : []; } catch { return []; }
  }
  return [];
}

/** 一条 acceptance 检查能不能离线重放（file-contains 永远可以；command-succeeds 排除网络命令）。 */
export function replayableCheck(c) {
  if (!c || typeof c !== "object") return null;
  const id = String(c.id ?? "").slice(0, 80);
  const kind = String(c.kind ?? "");
  if (kind === "file-contains") {
    const target = String(c.target ?? "").trim();
    if (!target || typeof c.expect !== "string") return null;
    return { id, kind, target, expect: c.expect };
  }
  if (kind === "command-succeeds") {
    const target = String(c.target ?? "").trim();
    if (!target) return null;
    if (NETWORK_CMD_RE.test(target) || NETWORK_URL_RE.test(target)) return null;
    return { id, kind, target };
  }
  return null;
}

// 归档即消失的判据（openspec/changes/<change>/ 下的笔记、openspec validate <change>）
// 在 change 归档后必然红——它们在 replay 里不是「回归」，是失效地址，不进语料。
function ephemeralCheck(c, change) {
  const t = String(c?.target ?? "");
  if (t.includes("openspec/changes/")) return true;
  if (change && new RegExp(`openspec\\s+validate\\s+${change.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(\\s|$)`).test(t)) return true;
  return false;
}

export function corpusFromRows(rows, { now = Date.now(), days = 14, limit = 30, perChange = 2 } = {}) {
  const fromMs = now - days * DAY_MS;
  const seenSig = new Set();
  const perChangeCount = new Map();
  const items = [];
  for (const r of rows ?? []) {
    if (items.length >= limit) break;
    const taskId = String(r.task_id ?? r.taskId ?? "");
    if (!taskId || taskId.endsWith("--merge")) continue;
    const doneAt = Number(r.updated_at ?? r.updatedAt ?? 0);
    if (!(doneAt >= fromMs)) continue;
    const change = String(r.change_id ?? r.changeId ?? "").replace(/^bl-/, "") || taskId.replace(/^bl-/, "").replace(/--\d+\.\d+.*$/, "");
    const acc = toArr(r.acceptance).map(replayableCheck).filter((c) => c && !ephemeralCheck(c, change));
    if (!acc.length) continue;
    const sig = acc.map((c) => `${c.kind}:${c.target}`).sort().join("|");
    if (seenSig.has(sig)) continue;
    const cnt = perChangeCount.get(change) ?? 0;
    if (cnt >= perChange) continue;
    seenSig.add(sig);
    perChangeCount.set(change, cnt + 1);
    items.push({ card: taskId, change, doneAt, checks: acc });
  }
  return { schema: "tide-eval-corpus/v1", builtAt: now, days, limit, per_change: perChange, items };
}

function buildCorpus({ env = process.env, now = Date.now(), values = {}, out = console.log, err = console.error } = {}) {
  const days = Math.max(1, Math.min(60, Math.trunc(Number(values.days ?? 14)) || 14));
  const limit = Math.max(1, Math.min(200, Math.trunc(Number(values.limit ?? 30)) || 30));
  const perChange = Math.max(1, Math.trunc(Number(values["per-change"] ?? 2)) || 2);
  const dbFile = path.resolve(values.db ?? defaultMetricsDbPath(env));
  let db = null;
  try { db = openMetricsDb(dbFile, { create: false, env }); } catch { db = null; }
  if (!db) { err(`tide-eval-replay: 台账不可用 ${dbFile}`); return 1; }
  const fromMs = now - days * DAY_MS;
  const rows = db.all(
    `SELECT task_id, change_id, acceptance, updated_at FROM task_ledger
     WHERE status = 'done' AND task_id NOT LIKE '%--merge' AND updated_at >= ? AND acceptance IS NOT NULL
     ORDER BY updated_at DESC`,
    [fromMs],
  ) ?? [];
  const corpus = corpusFromRows(rows, { now, days, limit, perChange });
  const file = path.resolve(String(values.out ?? corpusPath(env)));
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(corpus, null, 2)}\n`);
  out(`tide-eval-replay: 语料 ${corpus.items.length} 张卡 / ${corpus.items.reduce((n, it) => n + it.checks.length, 0)} 条判据 → ${file}`);
  return 0;
}

function runOneCheck(check, { workdir, timeoutMs }) {
  const t0 = Date.now();
  if (check.kind === "file-contains") {
    try {
      const p = path.join(workdir, check.target);
      if (!fs.existsSync(p)) return { id: check.id, ok: false, ms: Date.now() - t0, detail: `file missing: ${check.target}` };
      const body = fs.readFileSync(p, "utf8");
      const ok = body.includes(check.expect);
      return { id: check.id, ok, ms: Date.now() - t0, detail: ok ? "contains" : `missing expected text in ${check.target}` };
    } catch (e) {
      return { id: check.id, ok: false, ms: Date.now() - t0, detail: String(e?.message ?? e) };
    }
  }
  // command-succeeds：真的在 workdir 里跑那条命令
  try {
    execFileSync("/bin/bash", ["-c", check.target], {
      cwd: workdir,
      timeout: timeoutMs,
      stdio: ["ignore", "pipe", "pipe"],
      env: { ...process.env, TIDE_EVAL_REPLAY: "1" },
      maxBuffer: 8 * 1024 * 1024,
    });
    return { id: check.id, ok: true, ms: Date.now() - t0, detail: "exit 0" };
  } catch (e) {
    const code = e?.status ?? (e?.signal ? `signal ${e.signal}` : null);
    const stderr = String(e?.stderr ?? "");
    const tail = String(stderr || e?.stdout || e?.message || "").trim().split("\n").slice(-2).join(" | ").slice(0, 240);
    // 判据命令指向的测试文件已不存在 → 地址失效（stale），不是回归。
    if (/Could not find '|No such file or directory/.test(stderr)) {
      return { id: check.id, ok: false, stale: true, ms: Date.now() - t0, detail: `stale: ${tail}` };
    }
    return { id: check.id, ok: false, ms: Date.now() - t0, detail: `exit=${code ?? "?"}${tail ? ` ${tail}` : ""}` };
  }
}

function runReplay({ env = process.env, now = Date.now(), values = {}, flags = new Set(), out = console.log, err = console.error } = {}) {
  const file = path.resolve(String(values.corpus ?? corpusPath(env)));
  let corpus = null;
  try { corpus = JSON.parse(fs.readFileSync(file, "utf8")); } catch { corpus = null; }
  if (!corpus || !Array.isArray(corpus.items)) { err(`tide-eval-replay: 语料不可读 ${file}（先跑 build）`); return 1; }
  const workdir = path.resolve(String(values.workdir ?? REPO_ROOT));
  const timeoutMs = Math.max(1000, Math.trunc(Number(values["timeout-ms"] ?? 120_000)) || 120_000);
  const limit = Math.trunc(Number(values.limit ?? 0)) || corpus.items.length;
  const items = corpus.items.slice(0, limit);
  const t0 = Date.now();
  const results = [];
  for (const it of items) {
    const checks = [];
    for (const c of it.checks ?? []) checks.push(runOneCheck(c, { workdir, timeoutMs }));
    const evaluable = checks.filter((c) => !c.stale);
    const ok = evaluable.length > 0 && evaluable.every((c) => c.ok);
    results.push({ card: it.card, change: it.change, ok, skipped: evaluable.length === 0, ms: checks.reduce((n, c) => n + (c.ms ?? 0), 0), checks });
    if (!flags.has("quiet") && !flags.has("json")) out(`${evaluable.length === 0 ? "SKIP" : ok ? "PASS" : "FAIL"} ${it.card} (${evaluable.filter((c) => !c.ok).length}/${evaluable.length} red)`);
  }
  const scored = results.filter((r) => !r.skipped);
  const passed = scored.filter((r) => r.ok).length;
  const total = scored.length;
  const report = {
    schema: "tide-eval-replay/v1",
    at: now,
    corpusBuiltAt: corpus.builtAt ?? null,
    workdir,
    passed,
    total,
    skipped: results.length - scored.length,
    pass_rate: total > 0 ? Math.round((passed / total) * 1000) / 10 : null,
    duration_ms: Date.now() - t0,
    failed: scored.filter((r) => !r.ok).map((r) => ({ card: r.card, change: r.change, red: r.checks.filter((c) => !c.ok && !c.stale).map((c) => `${c.id}: ${c.detail}`).slice(0, 3) })),
    stale: results.flatMap((r) => r.checks.filter((c) => c.stale).map((c) => `${r.card}:${c.id}`)),
    results,
  };
  const dir = path.dirname(historyPath(env));
  fs.mkdirSync(path.join(dir, "replay-reports"), { recursive: true });
  const stamp = new Date(now).toISOString().replace(/[:.]/g, "-");
  fs.writeFileSync(path.join(dir, "replay-reports", `replay-${stamp}.json`), `${JSON.stringify(report, null, 2)}\n`);
  fs.writeFileSync(path.join(dir, "replay-latest.json"), `${JSON.stringify(report, null, 2)}\n`);
  fs.appendFileSync(historyPath(env), `${JSON.stringify({ at: now, corpus_built_at: report.corpusBuiltAt, workdir, passed, total, skipped: report.skipped, pass_rate: report.pass_rate, duration_ms: report.duration_ms })}\n`);
  if (flags.has("json")) out(JSON.stringify(report, null, 2));
  else out(`tide-eval-replay: pass@1 = ${passed}/${total} (${report.pass_rate ?? "–"}%) skipped=${report.skipped} stale=${report.stale.length} 用时 ${(report.duration_ms / 1000).toFixed(1)}s`);
  return 0;
}

function status({ env = process.env, out = console.log } = {}) {
  const lines = [];
  try {
    const c = JSON.parse(fs.readFileSync(corpusPath(env), "utf8"));
    lines.push(`语料：${c.items.length} 张卡（builtAt=${new Date(c.builtAt).toISOString()}，days=${c.days}）`);
  } catch { lines.push("语料：无"); }
  try {
    const r = JSON.parse(fs.readFileSync(path.join(evalDir(env), "replay-latest.json"), "utf8"));
    lines.push(`最近一次：pass@1 = ${r.passed}/${r.total} (${r.pass_rate ?? "–"}%) at ${new Date(r.at).toISOString()}，用时 ${(r.duration_ms / 1000).toFixed(1)}s`);
    for (const f of (r.failed ?? []).slice(0, 8)) lines.push(`  FAIL ${f.card}: ${(f.red ?? []).join("; ").slice(0, 200)}`);
  } catch { lines.push("最近一次：无（先跑 run）"); }
  try {
    const hist = fs.readFileSync(historyPath(env), "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l));
    lines.push(`历史：${hist.length} 次（最近 3 次：${hist.slice(-3).map((h) => `${h.passed}/${h.total}`).join(" → ")}）`);
  } catch { /* 无历史 */ }
  out(lines.join("\n"));
  return 0;
}

function main(argv = [], deps = {}) {
  const { cmd, flags, values } = parseArgs(argv);
  if (flags.has("help") || cmd === "help") {
    deps.out?.("usage: tide-eval-replay.mjs build|run|status [--days N] [--limit N] [--workdir DIR] [--json]");
    return 0;
  }
  if (cmd === "build") return buildCorpus({ ...deps, values });
  if (cmd === "run") return runReplay({ ...deps, values, flags });
  if (cmd === "status") return status(deps);
  deps.err?.(`tide-eval-replay: 未知子命令 ${cmd}`);
  return 2;
}

const invokedDirectly = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (invokedDirectly) process.exitCode = main(process.argv.slice(2), { out: console.log, err: console.error });