#!/usr/bin/env node
// ── trial-approval: 求职者拍板试作边界（三件套）CLI（career us-h-seeker-approve-trial）──
//
// 用法：
//   node scripts/trial-approval.mjs review --input <file|-> [--now <iso>] [--out <file>] [--json]
//   node scripts/trial-approval.mjs expand --boundary <file> --input <file> [--now <iso>] [--out <file>] [--json]
//   node scripts/trial-approval.mjs start  --record <file> [--json]
//
// review : 对方发起/要求一次试作 → 求职者侧审核三件套（交付物+停止点 / 付费与否显式 /
//          知情同意双方确认）+ 求职者本人拍板（seekerApproval）→ 批准边界（tb-*）
//          并输出拍板记录（ta-*）。缺任一 → status=refused / code=TRIAL_BOUNDARY_INCOMPLETE，
//          missing[] 点名缺项，exit 1（不开工）。
// expand : 对方追加范围 → 未经重立三件套（reestablished）并经求职者再次拍板一律拒绝
//          （status=rejected / code=SCOPE_EXPANSION_REQUIRES_NEW_BOUNDARY），exit 1；
//          重立完整且拍板 → 输出新边界与 approval（revision+1, supersedes 旧边界），exit 0。
// start  : 试作开始前门禁 → 只有 boundary + 求职者拍板记录一致且三件套齐备才 allowed，exit 0；
//          未拍板/记录不一致/三件套缺项 → refused，exit 1。
//
// 规则全在 lib/trial-approval.js（纯函数）；本脚本只做参数解析、读写 JSON 与打印。
// 输出经 --out 时可给后续命令（expand --boundary / start --record）复用。
// 退出码：0 = 已批准/允许继续；1 = 拒绝/不开工（结构化结果在 stdout）；2 = 用法或 IO 错误。
import { mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";

import { gateTrialStart, reviewScopeExpansion, reviewTrialProposal } from "../lib/trial-approval.js";

const USAGE = `用法: node scripts/trial-approval.mjs <命令> [选项] [--json]
命令:
  review  对方发起试作 → 求职者审核三件套并拍板   --input <file|-> [--now <iso>] [--out <file>]
  expand  对方追加范围 → 未重立三件套一律拒绝     --boundary <file> --input <file> [--now <iso>] [--out <file>]
  start   试作开始前门禁（需三件套 + 拍板记录）    --record <file>
通用: --out <file>  --json
退出码: 0 = 已批准/允许继续；1 = 拒绝/不开工；2 = 用法或 IO 错误
`;

const COMMANDS = new Set(["review", "expand", "start"]);

class UsageError extends Error {
  constructor(message, code = "USAGE") {
    super(message);
    this.name = "UsageError";
    this.code = code;
  }
}

function parseArgs(argv) {
  const args = {
    command: null,
    input: null,
    boundary: null,
    record: null,
    now: null,
    out: null,
    json: false,
    help: false,
  };
  const valueFlags = new Map([
    ["--input", "input"],
    ["--boundary", "boundary"],
    ["--record", "record"],
    ["--now", "now"],
    ["--out", "out"],
  ]);
  for (let i = 0; i < argv.length; i += 1) {
    const tok = argv[i];
    if (tok === "-h" || tok === "--help") {
      args.help = true;
      continue;
    }
    if (tok === "--json") {
      args.json = true;
      continue;
    }
    const eq = tok.indexOf("=");
    const name = eq >= 0 ? tok.slice(0, eq) : tok;
    if (valueFlags.has(name)) {
      let value;
      if (eq >= 0) value = tok.slice(eq + 1);
      else {
        value = argv[i + 1];
        if (value === undefined || String(value).startsWith("--")) {
          throw new UsageError(`${name} 缺少值`);
        }
        i += 1;
      }
      if (!value) throw new UsageError(`${name} 缺少值`);
      args[valueFlags.get(name)] = value;
      continue;
    }
    if (tok.startsWith("--")) throw new UsageError(`未知参数: ${tok}`);
    if (args.command === null) args.command = tok;
    else throw new UsageError(`多余参数: ${tok}`);
  }
  return args;
}

function readJsonInput(file, label) {
  let raw;
  try {
    raw = file === "-" ? readFileSync(0, "utf8") : readFileSync(path.resolve(file), "utf8");
  } catch (err) {
    throw new UsageError(`读不到${label} ${file}：${err?.message ?? err}`, "INPUT_IO");
  }
  let payload;
  try {
    payload = JSON.parse(raw);
  } catch (err) {
    throw new UsageError(`${label}不是合法 JSON ${file}：${err?.message ?? err}`, "INPUT_PARSE");
  }
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    throw new UsageError(`${label}必须是 JSON 对象: ${file}`, "INPUT_INVALID");
  }
  return payload;
}

function writeJsonAtomic(file, doc) {
  const text = `${JSON.stringify(doc, null, 2)}\n`;
  mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}`;
  try {
    writeFileSync(tmp, text, "utf8");
    renameSync(tmp, file);
  } catch (err) {
    try {
      unlinkSync(tmp);
    } catch {
      /* tmp 可能没建起来 */
    }
    throw new UsageError(`写入失败 ${file}：${err?.message ?? err}`, "WRITE_IO");
  }
}

function printResult(result, jsonMode, text) {
  if (jsonMode) process.stdout.write(`${JSON.stringify(result)}\n`);
  else process.stdout.write(text);
}

function formatText(result, command) {
  if (command === "start") {
    return `${result.report}\n`;
  }
  const lines = [result.report];
  if (result.missing?.length) lines.push(`  缺项: ${result.missing.join(", ")}`);
  if (result.rejectedAdditions?.length) {
    lines.push(
      `  被拒追加: ${result.rejectedAdditions.map((x) => `${x.item}(${x.reason})`).join(" / ")}`,
    );
  }
  if (result.boundary) lines.push(`  边界: ${result.boundary.id}（停止点：${result.boundary.stopPoint}）`);
  if (result.approval) {
    lines.push(
      `  拍板记录: ${result.approval.id} · 求职者 ${result.approval.seeker} · 修订 ${result.approval.revision}${result.approval.supersedes ? ` · 取代 ${result.approval.supersedes}` : ""}`,
    );
  }
  return `${lines.join("\n")}\n`;
}

function runReview(args) {
  if (!args.input) throw new UsageError("review 需要 --input <file|->");
  const payload = readJsonInput(args.input, "试作提案");
  const result = reviewTrialProposal(payload, { now: args.now ?? undefined });
  if (args.out) writeJsonAtomic(path.resolve(args.out), result);
  printResult(result, args.json, formatText(result, "review"));
  if (!result.ok) process.exitCode = 1;
}

function runExpand(args) {
  if (!args.boundary) throw new UsageError("expand 需要 --boundary <file>");
  if (!args.input) throw new UsageError("expand 需要 --input <file>");
  const current = readJsonInput(args.boundary, "当前试作边界/拍板记录");
  const expansion = readJsonInput(args.input, "范围追加输入");
  const result = reviewScopeExpansion(current, expansion, { now: args.now ?? undefined });
  if (args.out) writeJsonAtomic(path.resolve(args.out), result);
  printResult(result, args.json, formatText(result, "expand"));
  if (!result.ok) process.exitCode = 1;
}

function runStart(args) {
  const file = args.record ?? args.boundary;
  if (!file) throw new UsageError("start 需要 --record <file>");
  const record = readJsonInput(file, "试作边界/拍板记录");
  const result = gateTrialStart(record);
  printResult(result, args.json, formatText(result, "start"));
  if (!result.ok) process.exitCode = 1;
}

function run(argv) {
  const args = parseArgs(argv);
  if (args.help) {
    process.stdout.write(USAGE);
    return;
  }
  if (args.command === null) throw new UsageError("缺少命令");
  if (!COMMANDS.has(args.command)) throw new UsageError(`未知命令: ${args.command}`);
  if (args.command === "review") runReview(args);
  else if (args.command === "expand") runExpand(args);
  else runStart(args);
}

try {
  run(process.argv.slice(2));
} catch (err) {
  const jsonMode = process.argv.includes("--json");
  const usage = err instanceof UsageError;
  process.exitCode = usage ? 2 : 1;
  const code = err?.code ?? (usage ? "USAGE" : "TRIAL_APPROVAL_REJECTED");
  const message = String(err?.message ?? err);
  if (jsonMode) {
    process.stderr.write(`${JSON.stringify({ ok: false, error: { code, message } })}\n`);
  } else {
    process.stderr.write(`trial-approval: ${usage ? "" : "拒绝："}${message}\n`);
  }
}