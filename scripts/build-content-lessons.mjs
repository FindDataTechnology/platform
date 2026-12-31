#!/usr/bin/env node
// build-content-lessons — 归因位出复盘，写回下一轮可读的 lessons（openspec: content-lessons-feed-back / S-cp-lessons-feed-back）。
//
//   node scripts/build-content-lessons.mjs --round <轮次> [--wave <wave-*-status.json>]... \
//        [--receipts <receipts.json>] [--metrics <metrics.json>] [--out <lessons.json>] [--json]
//
// 判据：
//   · 一轮内容已完成分发并有回执 → 每条 lesson 带平台与作品标识，可被下一轮选题读取；
//   · 平台侧没有任何表现数据 → 如实标注数据缺失（metrics=null），不以估计值代替。
// 退出码：0 = 成功产出 lessons；1 = lessons 校验/参数内容错误；2 = 用法/读盘错误。

import fs from "node:fs";
import path from "node:path";
import { collectWaveReceipts, deriveLessons } from "../lib/content-lessons.js";

function parseArgs(argv) {
  const out = { round: null, waves: [], receipts: null, metrics: null, outFile: null, json: false };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "--round") {
      out.round = argv[i + 1] ?? null;
      i += 1;
    } else if (a === "--wave") {
      out.waves.push(argv[i + 1] ?? "");
      i += 1;
    } else if (a === "--receipts") {
      out.receipts = argv[i + 1] ?? null;
      i += 1;
    } else if (a === "--metrics") {
      out.metrics = argv[i + 1] ?? null;
      i += 1;
    } else if (a === "--out") {
      out.outFile = argv[i + 1] ?? null;
      i += 1;
    } else if (a === "--json") out.json = true;
    else if (a === "-h" || a === "--help") out.help = true;
  }
  return out;
}

function readJson(file, label) {
  let text;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch (err) {
    throw Object.assign(new Error(`${label}读不到：${file}（${err.code ?? err.message}）`), { code: "LESSONS_FILE_MISSING" });
  }
  try {
    return JSON.parse(text);
  } catch (err) {
    throw Object.assign(new Error(`${label}不是合法 JSON：${file}（${err.message}）`), { code: "LESSONS_FILE_INVALID" });
  }
}

const args = parseArgs(process.argv.slice(2));
if (args.help || !args.round || (args.waves.length === 0 && !args.receipts)) {
  process.stderr.write(
    "用法: node scripts/build-content-lessons.mjs --round <轮次> [--wave <wave-*-status.json>]... [--receipts <receipts.json>] [--metrics <metrics.json>] [--out <lessons.json>] [--json]\n",
  );
  process.exit(args.help ? 0 : 2);
}

try {
  const receipts = [];
  for (const w of args.waves) {
    receipts.push(...collectWaveReceipts(readJson(w, "波次状态文件"), path.basename(w)));
  }
  if (args.receipts) {
    const data = readJson(args.receipts, "回执文件");
    const list = Array.isArray(data) ? data : Array.isArray(data?.receipts) ? data.receipts : null;
    if (!list) {
      process.stderr.write("build-content-lessons: LESSONS_INPUT_INVALID — 回执文件既不是数组也不是 {receipts:[...]}\n");
      process.exit(2);
    }
    receipts.push(...list);
  }
  const metrics = args.metrics ? readJson(args.metrics, "表现数据文件") : null;
  const lessons = deriveLessons({ round: args.round, receipts, metrics });
  if (args.outFile) {
    fs.mkdirSync(path.dirname(path.resolve(args.outFile)), { recursive: true });
    const tmp = `${args.outFile}.tmp-${process.pid}`;
    fs.writeFileSync(tmp, `${JSON.stringify(lessons, null, 2)}\n`);
    fs.renameSync(tmp, args.outFile);
  }
  if (args.json) {
    process.stdout.write(`${JSON.stringify(lessons, null, 2)}\n`);
  } else {
    const s = lessons.summary;
    process.stdout.write(
      `${lessons.schema}  round=${lessons.round}  entries=${s.entries}  observed=${s.observed}  data_missing=${s.data_missing}  skipped=${s.skipped}\n`,
    );
    for (const e of lessons.entries) {
      process.stdout.write(`  [${e.platform}] ${e.work_id}  ${e.metrics_status}  ${e.insight}\n`);
    }
    for (const k of lessons.skipped) {
      process.stdout.write(`  [skipped] ${k.platform ?? "-"} ${k.work_id ?? "-"}  ${k.reason}\n`);
    }
  }
  process.exit(0);
} catch (err) {
  process.stderr.write(`build-content-lessons: ${err.code ?? "ERROR"} — ${err.message}\n`);
  process.exit(err.code === "LESSONS_FILE_MISSING" || err.code === "LESSONS_FILE_INVALID" ? 2 : 1);
}
