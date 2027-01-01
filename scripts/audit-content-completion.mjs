#!/usr/bin/env node
// audit-content-completion — 内容项完成定义核对：animatic 不计入已完成 + 发布包不得称真实录屏教程
// （openspec: content-real-vs-schematic / A2）。
//
//   node scripts/audit-content-completion.mjs --backlog <content-backlog-v1.json> \
//        [--copy <ITEM_ID>=<发布文案文件>]... [--out <report.json>] [--json]
//
// 判据：
//   · 未取得真实录屏的成片标 animatic / unverified_no_real_capture，不计入「已完成」；
//     状态自称 delivered/published 的判红（ANIMATIC_COUNTED_AS_COMPLETED）；
//   · 这些内容项的发布包文案里不得出现「真实录屏 / 录屏教程 / screen recording」类声称（否定引用不误报），
//     出现即判红（PUBLISH_COPY_CLAIMS_REAL_RECORDING）。
// 退出码：0 = PASS；1 = FAIL；2 = 用法/读盘/结构错误。

import fs from "node:fs";
import path from "node:path";
import { RealVsSchematicError, auditContentCompletion } from "../lib/content-real-vs-schematic.js";

function parseArgs(argv) {
  const out = { backlog: null, copies: {}, outFile: null, json: false };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "--backlog") {
      out.backlog = argv[i + 1] ?? null;
      i += 1;
    } else if (a === "--copy") {
      const spec = argv[i + 1] ?? "";
      i += 1;
      const eq = spec.indexOf("=");
      if (eq <= 0 || eq === spec.length - 1) {
        console.error(`--copy 需要 <ITEM_ID>=<发布文案文件>，收到：${spec}`);
        process.exit(2);
      }
      const id = spec.slice(0, eq);
      const file = spec.slice(eq + 1);
      out.copies[id] = out.copies[id] || [];
      out.copies[id].push(file);
    } else if (a === "--out") {
      out.outFile = argv[i + 1] ?? null;
      i += 1;
    } else if (a === "--json") out.json = true;
    else if (a === "-h" || a === "--help") out.help = true;
  }
  return out;
}

function usage() {
  return "用法: node scripts/audit-content-completion.mjs --backlog <content-backlog-v1.json> [--copy <ITEM_ID>=<发布文案文件>]... [--out <report.json>] [--json]";
}

function readJsonFile(file, label) {
  let text;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch (err) {
    throw new RealVsSchematicError("COMPLETION_FILE_MISSING", `${label}读不到：${file}（${err.code ?? err.message}）`);
  }
  try {
    return JSON.parse(text);
  } catch (err) {
    throw new RealVsSchematicError("COMPLETION_FILE_INVALID", `${label}不是合法 JSON：${file}（${err.message}）`);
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
    `${report.schema}  verdict=${report.verdict.toUpperCase()}  items=${report.items_checked}  animatic=${report.animatic_items.length}  unverified=${report.unverified_items.length}  completed=${report.completed_items.length}  violations=${report.violations.length}`,
    `animatic 条目：${report.animatic_items.length ? report.animatic_items.join(", ") : "（无）"}`,
  ];
  for (const v of report.violations) {
    if (v.kind === "PUBLISH_COPY_CLAIMS_REAL_RECORDING") {
      lines.push(`✖ [${v.kind}] ${v.item_id} ${v.path ?? "文案"}:${v.line}「${v.literal}」— ${v.sentence}`);
    } else lines.push(`✖ [${v.kind}] ${v.message}`);
  }
  if (report.verdict === "pass") lines.push("✔ animatic 未计入已完成，发布包无「真实录屏」类声称");
  return lines.join("\n");
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help || !args.backlog) {
    console.error(usage());
    process.exit(2);
  }
  try {
    const backlog = readJsonFile(args.backlog, "内容项台账");
    const publishCopy = {};
    for (const [id, files] of Object.entries(args.copies)) {
      publishCopy[id] = files.map((file) => {
        try {
          return { path: file, text: fs.readFileSync(file, "utf8") };
        } catch (err) {
          throw new RealVsSchematicError("COMPLETION_FILE_MISSING", `发布文案读不到：${file}（${err.code ?? err.message}）`);
        }
      });
    }
    const report = auditContentCompletion({ backlog, publishCopy });
    if (args.outFile) writeAtomic(args.outFile, `${JSON.stringify(report, null, 2)}\n`);
    if (args.json) console.log(JSON.stringify(report, null, 2));
    else console.log(formatReport(report));
    process.exit(report.verdict === "pass" ? 0 : 1);
  } catch (err) {
    const code = err instanceof RealVsSchematicError ? err.code : "COMPLETION_AUDIT_ERROR";
    console.error(`${code}: ${err.message}`);
    process.exit(2);
  }
}

main();
