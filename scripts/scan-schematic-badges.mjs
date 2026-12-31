#!/usr/bin/env node
// scan-schematic-badges — 逐帧扫描视频里的「示意」角标（openspec: content-real-vs-schematic / A1）。
//
//   node scripts/scan-schematic-badges.mjs --video <video.mp4> --plan <scan-plan.json> [--out <report.json>] [--json]
//
// 判据：
//   · 按计划 kind=schematic 的每一帧都必须检出「示意」角标（右上角暖橙像素 ≥ min_pixels）；
//     任一示意帧缺角标 → 判红（BADGE_MISSING_ON_SCHEMATIC_FRAME，按连续帧段列出帧号与时间码）；
//   · 非示意帧（品牌结尾卡）出现角标记 warning（BADGE_ON_NON_SCHEMATIC_FRAME），不判红。
// 退出码：0 = PASS；1 = FAIL（示意帧缺角标）；2 = 用法/读盘/计划/ffmpeg 错误。

import fs from "node:fs";
import path from "node:path";
import { RealVsSchematicError, scanSchematicBadges } from "../lib/content-real-vs-schematic.js";

function parseArgs(argv) {
  const out = { video: null, plan: null, outFile: null, json: false };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "--video") {
      out.video = argv[i + 1] ?? null;
      i += 1;
    } else if (a === "--plan") {
      out.plan = argv[i + 1] ?? null;
      i += 1;
    } else if (a === "--out") {
      out.outFile = argv[i + 1] ?? null;
      i += 1;
    } else if (a === "--json") out.json = true;
    else if (a === "-h" || a === "--help") out.help = true;
  }
  return out;
}

function usage() {
  return "用法: node scripts/scan-schematic-badges.mjs --video <video.mp4> --plan <scan-plan.json> [--out <report.json>] [--json]";
}

function readPlan(file) {
  let text;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch (err) {
    throw new RealVsSchematicError("SCHEMATIC_FILE_MISSING", `扫描计划读不到：${file}（${err.code ?? err.message}）`);
  }
  try {
    return JSON.parse(text);
  } catch (err) {
    throw new RealVsSchematicError("SCHEMATIC_FILE_INVALID", `扫描计划不是合法 JSON：${file}（${err.message}）`);
  }
}

function writeAtomic(file, text) {
  const tmp = `${file}.tmp-${process.pid}`;
  fs.mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
  fs.writeFileSync(tmp, text, "utf8");
  fs.renameSync(tmp, file);
}

function formatReport(report) {
  const lines = [
    `${report.schema}  verdict=${report.verdict.toUpperCase()}  frames=${report.frames_scanned}  schematic=${report.schematic_frames}  missing=${report.badge_missing_on_schematic}  unexpected=${report.unexpected_badge_frames}`,
  ];
  for (const v of report.violations) lines.push(`✖ [${v.kind}] ${v.message}`);
  for (const w of report.warnings) lines.push(`！[${w.kind}] ${w.message}`);
  if (report.verdict === "pass") lines.push("✔ 所有示意帧都带「示意」角标");
  return lines.join("\n");
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help || !args.video || !args.plan) {
    console.error(usage());
    process.exit(2);
  }
  let planJson;
  try {
    planJson = readPlan(args.plan);
  } catch (err) {
    console.error(`${err.code ?? "SCHEMATIC_FILE_ERROR"}: ${err.message}`);
    process.exit(2);
  }
  try {
    const report = await scanSchematicBadges({ videoPath: args.video, plan: planJson });
    if (args.outFile) writeAtomic(args.outFile, `${JSON.stringify(report, null, 2)}\n`);
    if (args.json) console.log(JSON.stringify(report, null, 2));
    else console.log(formatReport(report));
    process.exit(report.verdict === "pass" ? 0 : 1);
  } catch (err) {
    const code = err instanceof RealVsSchematicError ? err.code : "SCHEMATIC_SCAN_ERROR";
    console.error(`${code}: ${err.message}`);
    process.exit(2);
  }
}

await main();
