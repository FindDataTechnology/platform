#!/usr/bin/env node
// ── recruiter-commitment: 招聘方立可裁承诺（人定边界与判据）CLI（career us-h-recruiter-write-commitment）──
//
// 用法：
//   node scripts/recruiter-commitment.mjs edit    --draft <file> --side deliver|refuse --action set|add|remove
//                                                  [--index <n>] [--text <text>] [--out <file>] [--json]
//   node scripts/recruiter-commitment.mjs review  --input <file|-> [--out <file>] [--json]
//   node scripts/recruiter-commitment.mjs issue   --draft <file> [--ledger <file>] [--now <iso>] [--out <file>] [--json]
//   node scripts/recruiter-commitment.mjs amend   --ledger <file> --commitment <cm-id> --input <changes.json> [--json]
//   node scripts/recruiter-commitment.mjs restate --ledger <file> --supersedes <cm-id> --draft <file>
//                                                  [--now <iso>] [--out <file>] [--json]
//
// edit    : 逐条编辑草案的 deliver/refuse 正反两面（set / add / remove），默认原地原子写回
//           （--out 可另存）；每次只动指定那一条，另一面不动。
// review  : 审定草案：deliver/refuse 非空、每条判据带 counterCase（缺 → rejectedCriteria
//           COUNTERCASE_REQUIRED）、期限与在险额必填；缺项 → refused exit 1。
// issue   : 审定通过后登记进 commitment-ledger（cm-*，同内容幂等不重写账本）；不通过 → exit 1 不落账。
// amend   : 承诺发出后尝试改判据/条款 → 一律拒绝（exit 1，stdout 结构化结果含
//           「想换判据 = 重新立一份承诺」），不修改账本；原判据与裁决原样留存。
// restate : 换判据的唯一路径——重新立一份新承诺（新 cm-*），老承诺带原判据与裁决留存。
//
// 规则全在 lib/recruiter-commitment.js（纯函数）；本脚本只做参数解析、读写 JSON 与打印。
// 默认账本：--ledger 取 COMMITMENT_LEDGER_FILE 或 ~/.career/commitment-ledger.json。
// 退出码：0 = 成功/通过/已立契；1 = 拒绝（审定不通过/不可改/错误输入）；2 = 用法或 IO 错误。
import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import process from "node:process";

import { CommitmentLedgerError, emptyLedger, normalizeLedger } from "../lib/commitment-ledger.js";
import {
  amendCommitment,
  editDraftItem,
  issueCommitment,
  restateCommitment,
  reviewDraft,
} from "../lib/recruiter-commitment.js";

const USAGE = `用法: node scripts/recruiter-commitment.mjs <命令> [选项] [--json]
命令:
  edit     逐条编辑草案 deliver/refuse 正反两面      --draft <file> --side deliver|refuse --action set|add|remove [--index <n>] [--text <text>] [--out <file>]
  review   审定承诺草案（counterCase/期限/在险额）    --input <file|-> [--out <file>]
  issue    审定通过后立契（cm-* 内容寻址幂等）        --draft <file> [--ledger <file>] [--now <iso>] [--out <file>]
  amend    承诺发出后改判据 → 拒绝并提示重立         --ledger <file> --commitment <cm-id> --input <changes.json>
  restate  重新立一份承诺（新 cm-*，老承诺留存）      --ledger <file> --supersedes <cm-id> --draft <file> [--now <iso>] [--out <file>]
通用: --ledger <file>（默认 COMMITMENT_LEDGER_FILE 或 ~/.career/commitment-ledger.json）  --json
退出码: 0 = 成功/通过；1 = 拒绝；2 = 用法或 IO 错误
`;

const COMMANDS = new Set(["edit", "review", "issue", "amend", "restate"]);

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
    draft: null,
    input: null,
    out: null,
    ledger: null,
    commitment: null,
    supersedes: null,
    side: null,
    action: null,
    index: null,
    text: null,
    now: null,
    json: false,
    help: false,
  };
  const valueFlags = new Map([
    ["--draft", "draft"],
    ["--input", "input"],
    ["--out", "out"],
    ["--ledger", "ledger"],
    ["--commitment", "commitment"],
    ["--supersedes", "supersedes"],
    ["--side", "side"],
    ["--action", "action"],
    ["--index", "index"],
    ["--text", "text"],
    ["--now", "now"],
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
      if (eq >= 0) {
        value = tok.slice(eq + 1);
      } else {
        value = argv[i + 1];
        if (value === undefined) throw new UsageError(`${name} 缺少值`);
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

function defaultLedgerPath() {
  if (process.env.COMMITMENT_LEDGER_FILE) return path.resolve(process.env.COMMITMENT_LEDGER_FILE);
  return path.join(homedir(), ".career", "commitment-ledger.json");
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

function loadLedger(file) {
  if (!existsSync(file)) return emptyLedger();
  let raw;
  try {
    raw = readFileSync(file, "utf8");
  } catch (err) {
    throw new UsageError(`读不到账本 ${file}：${err?.message ?? err}`, "LEDGER_IO");
  }
  let doc;
  try {
    doc = JSON.parse(raw);
  } catch (err) {
    throw new UsageError(`账本 JSON 解析失败 ${file}：${err?.message ?? err}`, "LEDGER_PARSE");
  }
  try {
    return normalizeLedger(doc);
  } catch (err) {
    if (err instanceof CommitmentLedgerError) throw new UsageError(err.message, err.code);
    throw err;
  }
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

function stripLedger(result) {
  const { ledger: _ledger, ...rest } = result;
  return rest;
}

function printResult(result, jsonMode, text) {
  if (jsonMode) process.stdout.write(`${JSON.stringify(result)}\n`);
  else process.stdout.write(text);
}

function formatText(result, command) {
  const lines = [result.report ?? ""];
  if (result.missing?.length) lines.push(`  缺项: ${result.missing.join(", ")}`);
  if (result.rejectedCriteria?.length) {
    lines.push(
      `  被拒判据: ${result.rejectedCriteria
        .map((item) => `criteria[${item.index}] ${item.criterion}（${item.code}）`)
        .join(" / ")}`,
    );
  }
  if (command === "edit" && result.action !== undefined) {
    lines.push(`  ${result.side}[${result.index}] ${result.action}: ${result.before ?? "-"} → ${result.after ?? "-"}`);
  }
  if (result.commitmentId) lines.push(`  承诺: ${result.commitmentId}`);
  if (result.supersedes) lines.push(`  老承诺留存: ${result.supersedes}`);
  return `${lines.join("\n")}\n`;
}

function runEdit(args) {
  if (!args.draft) throw new UsageError("edit 需要 --draft <file>");
  if (!args.side) throw new UsageError("edit 需要 --side deliver|refuse");
  if (!args.action) throw new UsageError("edit 需要 --action set|add|remove");
  const draft = readJsonInput(args.draft, "承诺草案");
  const edit = { side: args.side, action: args.action };
  if (args.index !== null) edit.index = args.index;
  if (args.text !== null) edit.text = args.text;
  const res = editDraftItem(draft, edit);
  const outFile = path.resolve(args.out ?? args.draft);
  writeJsonAtomic(outFile, res.draft);
  const output = {
    ok: true,
    command: "edit",
    side: res.side,
    action: res.action,
    index: res.index,
    before: res.before,
    after: res.after,
    draftFile: outFile,
    draft: res.draft,
    report: `已编辑 ${res.side}[${res.index}]（${res.action}）`,
  };
  printResult(output, args.json, `${output.report}\n`);
}

function runReview(args) {
  if (!args.input) throw new UsageError("review 需要 --input <file|->");
  const payload = readJsonInput(args.input, "承诺草案");
  const result = { command: "review", ...reviewDraft(payload) };
  if (args.out) writeJsonAtomic(path.resolve(args.out), result);
  printResult(result, args.json, formatText(result, "review"));
  if (!result.ok) process.exitCode = 1;
}

function runIssue(args) {
  if (!args.draft) throw new UsageError("issue 需要 --draft <file>");
  const draft = readJsonInput(args.draft, "承诺草案");
  const ledgerFile = path.resolve(args.ledger || defaultLedgerPath());
  const ledger = loadLedger(ledgerFile);
  const res = issueCommitment(ledger, draft, { now: args.now ?? undefined });
  if (res.added) writeJsonAtomic(ledgerFile, res.ledger);
  const output = { command: "issue", ...stripLedger(res), ledgerFile };
  if (args.out) writeJsonAtomic(path.resolve(args.out), output);
  printResult(output, args.json, formatText(output, "issue"));
  if (!output.ok) process.exitCode = 1;
}

function runAmend(args) {
  if (!args.ledger) throw new UsageError("amend 需要 --ledger <file>");
  if (!args.commitment) throw new UsageError("amend 需要 --commitment <cm-id>");
  if (!args.input) throw new UsageError("amend 需要 --input <changes.json>");
  const ledgerFile = path.resolve(args.ledger);
  const ledger = loadLedger(ledgerFile);
  const changes = readJsonInput(args.input, "修改请求");
  const res = amendCommitment(ledger, { ...changes, commitmentId: args.commitment });
  const output = { command: "amend", ...stripLedger(res), ledgerFile };
  printResult(output, args.json, formatText(output, "amend"));
  if (!output.ok) process.exitCode = 1;
}

function runRestate(args) {
  if (!args.ledger) throw new UsageError("restate 需要 --ledger <file>");
  if (!args.supersedes) throw new UsageError("restate 需要 --supersedes <cm-id>");
  if (!args.draft) throw new UsageError("restate 需要 --draft <file>");
  const ledgerFile = path.resolve(args.ledger);
  const ledger = loadLedger(ledgerFile);
  const draft = readJsonInput(args.draft, "新承诺草案");
  const res = restateCommitment(ledger, { supersedes: args.supersedes, draft }, { now: args.now ?? undefined });
  if (res.added) writeJsonAtomic(ledgerFile, res.ledger);
  const output = { command: "restate", ...stripLedger(res), ledgerFile };
  if (args.out) writeJsonAtomic(path.resolve(args.out), output);
  printResult(output, args.json, formatText(output, "restate"));
  if (!output.ok) process.exitCode = 1;
}

function run(argv) {
  const args = parseArgs(argv);
  if (args.help) {
    process.stdout.write(USAGE);
    return;
  }
  if (args.command === null) throw new UsageError("缺少命令");
  if (!COMMANDS.has(args.command)) throw new UsageError(`未知命令: ${args.command}`);
  if (args.command === "edit") runEdit(args);
  else if (args.command === "review") runReview(args);
  else if (args.command === "issue") runIssue(args);
  else if (args.command === "amend") runAmend(args);
  else runRestate(args);
}

try {
  run(process.argv.slice(2));
} catch (err) {
  const jsonMode = process.argv.includes("--json");
  const usage = err instanceof UsageError;
  process.exitCode = usage ? 2 : 1;
  const code = err?.code ?? (usage ? "USAGE" : "RECRUITER_COMMITMENT_REJECTED");
  const message = String(err?.message ?? err);
  if (jsonMode) {
    process.stderr.write(`${JSON.stringify({ ok: false, error: { code, message } })}\n`);
  } else {
    process.stderr.write(`recruiter-commitment: ${usage ? "" : "拒绝："}${message}\n`);
  }
}