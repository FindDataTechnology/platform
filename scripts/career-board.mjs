#!/usr/bin/env node
// ── career-board: 两通道数据合并 → 单文件看板刷新（career us-a-board-refresh）──
//
// 用法：
//   node scripts/career-board.mjs refresh --data-dir <dir> --out <board.html> [--json] [--now <iso>]
//
// 读 <dir> 下四类本地导出（缺失 = 空态，不报错）：
//   search.json       传统通道 · 搜索（boss search --json）
//   chats.json        传统通道 · 会话（boss chat --json，别名 chat.json / conversations.json）
//   applied.json      传统通道 · 投递（boss applied --json，别名 applications.json）
//   commitments.json  承诺通道 · 承诺（承诺登记账导出）
// 生成一个自包含单文件 HTML；--json 输出与页面 KPI 同源的计数摘要（不含会话原文）。
// 退出码：0 成功；2 用法/数据错误（结构化错误写到 stderr）。
import { mkdirSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

import { CareerBoardError, buildCareerBoard } from "../lib/career-board.js";

const USAGE =
  "用法: node scripts/career-board.mjs refresh --data-dir <dir> --out <board.html> [--json] [--now <iso>]\n";

function usageError(message) {
  process.stderr.write(`career-board: ${message}\n${USAGE}`);
  process.exit(2);
}

function parseArgs(argv) {
  let command = null;
  let dataDir = null;
  let out = null;
  let json = false;
  let now = null;
  let help = false;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "-h" || arg === "--help") {
      help = true;
    } else if (arg === "--json") {
      json = true;
    } else if (arg === "--data-dir" || arg === "--out" || arg === "--now") {
      const value = argv[i + 1];
      i += 1;
      if (!value || value.startsWith("--")) usageError(`${arg} 缺少值`);
      if (arg === "--data-dir") dataDir = value;
      else if (arg === "--out") out = value;
      else now = value;
    } else if (arg.startsWith("--data-dir=") || arg.startsWith("--out=") || arg.startsWith("--now=")) {
      const eq = arg.indexOf("=");
      const name = arg.slice(2, eq);
      const value = arg.slice(eq + 1);
      if (!value) usageError(`--${name} 缺少值`);
      if (name === "data-dir") dataDir = value;
      else if (name === "out") out = value;
      else now = value;
    } else if (arg.startsWith("--")) {
      usageError(`未知参数: ${arg}`);
    } else if (!command) {
      command = arg;
    } else {
      usageError(`多余参数: ${arg}`);
    }
  }
  if (help) return { help, command, dataDir, out, json, now };
  if (command !== "refresh") usageError(`未知子命令: ${command ?? "(空)"}（只支持 refresh）`);
  return { help, command, dataDir, out, json, now };
}

function resolvePaths(flags) {
  const dataDir =
    flags.dataDir || process.env.CAREER_BOARD_DATA_DIR || path.join(homedir(), "job", "career-data");
  const out =
    flags.out || process.env.CAREER_BOARD_OUT || path.join(homedir(), "job", "career-dashboard.html");
  return { dataDir: path.resolve(dataDir), out: path.resolve(out) };
}

function writeHtmlAtomic(outPath, html) {
  mkdirSync(path.dirname(outPath), { recursive: true });
  const tmp = `${outPath}.tmp-${process.pid}`;
  writeFileSync(tmp, html, "utf8");
  renameSync(tmp, outPath);
}

export function runRefresh(flags) {
  const { dataDir, out } = resolvePaths(flags);
  const built = buildCareerBoard({
    dataDir,
    now: flags.now ? new Date(flags.now) : new Date(),
  });
  writeHtmlAtomic(out, built.html);
  const result = { ...built.json, out };
  return result;
}

function formatText(result) {
  const t = result.channels.traditional.counts;
  const c = result.channels.commitment.counts;
  const lines = [
    `career-board: ${result.empty ? "空态（无本地数据，未造数）" : "已合并两通道数据"}`,
    `out: ${result.out}`,
    `数据时间: ${result.dataTime}（${result.dataTimeSource}；刷新于 ${result.generatedAt}）`,
    `传统通道: 搜索 ${t.search} · 会话 ${t.chats} · 投递 ${t.applied}（来源：${result.channels.traditional.source}）`,
    `承诺通道: 承诺 ${c.commitments}（通过 ${c.pass} / 驳回 ${c.fail} / 无法判定 ${c.undecided} / 待裁决 ${c.pending} / 陈旧 ${c.stale}）（来源：${result.channels.commitment.source}）`,
    `合计: ${result.totals.all}`,
  ];
  return `${lines.join("\n")}\n`;
}

function main() {
  const flags = parseArgs(process.argv.slice(2));
  if (flags.help) {
    process.stdout.write(USAGE);
    return 0;
  }
  try {
    const result = runRefresh(flags);
    if (flags.json) process.stdout.write(`${JSON.stringify(result)}\n`);
    else process.stdout.write(formatText(result));
    return 0;
  } catch (err) {
    const body = {
      ok: false,
      error: {
        code: err instanceof CareerBoardError ? err.code : "CAREER_BOARD_ERROR",
        message: err?.message ?? String(err),
        ...(err?.file ? { file: err.file } : {}),
      },
    };
    process.stderr.write(`${JSON.stringify(body)}\n`);
    return 2;
  }
}

const isMain = (() => {
  try {
    return process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
})();

if (isMain) process.exit(main());