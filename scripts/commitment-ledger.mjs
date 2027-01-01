#!/usr/bin/env node
// ── commitment-ledger: 承诺/判据/裁决登记账 CLI（career us-a-commitment-ledger）──
//
// 用法：
//   node scripts/commitment-ledger.mjs register-commitment --ledger <file> (--data <json> | --input <file|->) [--json]
//   node scripts/commitment-ledger.mjs register-criterion  --ledger <file> (--data <json> | --input <file|->) [--json]
//   node scripts/commitment-ledger.mjs register-verdict    --ledger <file> (--data <json> | --input <file|->) [--json]
//   node scripts/commitment-ledger.mjs stale-scan          --ledger <file> [--now <iso>] [--upstream <name=value>]... [--json]
//   node scripts/commitment-ledger.mjs read                --ledger <file> [--commitment <id>] [--json]
//
// 规则全在 lib/commitment-ledger.js（纯函数）；本脚本只做参数解析、读账本 JSON、
// 原子写（tmp + rename）与打印。登记重复（added:false）与无变化的陈旧扫描不重写
// 账本文件。--ledger 默认取环境变量 COMMITMENT_LEDGER_FILE 或
// ~/.career/commitment-ledger.json。
// 退出码：0 = 成功；1 = 拒绝写入（校验/冲突/不存在）；2 = 用法、IO 或账本解析错误。
import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import process from "node:process";

import {
  CommitmentLedgerError,
  countsOf,
  emptyLedger,
  normalizeLedger,
  readView,
  registerCommitment,
  registerCriterion,
  registerVerdict,
  scanStale,
} from "../lib/commitment-ledger.js";

const USAGE = `用法: node scripts/commitment-ledger.mjs <命令> --ledger <file> [选项] [--json]
命令:
  register-commitment  登记承诺（含初始判据）        --data <json> | --input <file|->
                       输入: { deliver, refuse, criteria:[{criterion,version?,kind,statement?,counterCase?}],
                               deadline, atRisk, executorKind?, sourceId?, id?, createdAt? }
  register-criterion   登记判据 / 升版（钉版本）     --data <json> | --input <file|->
                       输入: { commitmentId, criterion, kind, version?, statement?, counterCase? }
  register-verdict     登记裁决（三态）              --data <json> | --input <file|->
                       输入: { commitmentId, state: pass|fail|undecidable, verdictBy,
                               criterionVersions?, evidence?, missing?, expiresAt?, decidedAt?,
                               upstreamVersions?, id? }
  stale-scan           陈旧扫描（判据升版/裁决到期/上游变化）[--now <iso>] [--upstream <name=value>]...
  read                 读面（区分 current/stale）    [--commitment <id>]
通用: --ledger <file>（默认 COMMITMENT_LEDGER_FILE 或 ~/.career/commitment-ledger.json）  --json
退出码: 0 = 成功；1 = 拒绝写入；2 = 用法或 IO 错误
`;

const COMMANDS = new Set([
  "register-commitment",
  "register-criterion",
  "register-verdict",
  "stale-scan",
  "read",
]);

class UsageError extends Error {
  constructor(message, code = "USAGE") {
    super(message);
    this.code = code;
  }
}

function parseArgs(argv) {
  const args = {
    command: null,
    ledger: null,
    data: null,
    input: null,
    now: null,
    commitment: null,
    upstream: [],
    json: false,
    help: false,
  };
  const takeValue = (tok, i) => {
    if (tok.includes("=")) return { value: tok.slice(tok.indexOf("=") + 1), next: i };
    const value = argv[i + 1];
    if (value === undefined || String(value).startsWith("--")) {
      throw new UsageError(`${tok} 缺少值`);
    }
    return { value, next: i + 1 };
  };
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
    if (tok === "--ledger" || tok.startsWith("--ledger=")) {
      const { value, next } = takeValue(tok, i);
      i = next;
      args.ledger = value;
      continue;
    }
    if (tok === "--data" || tok.startsWith("--data=")) {
      const { value, next } = takeValue(tok, i);
      i = next;
      args.data = value;
      continue;
    }
    if (tok === "--input" || tok.startsWith("--input=")) {
      const { value, next } = takeValue(tok, i);
      i = next;
      args.input = value;
      continue;
    }
    if (tok === "--now" || tok.startsWith("--now=")) {
      const { value, next } = takeValue(tok, i);
      i = next;
      args.now = value;
      continue;
    }
    if (tok === "--commitment" || tok.startsWith("--commitment=")) {
      const { value, next } = takeValue(tok, i);
      i = next;
      args.commitment = value;
      continue;
    }
    if (tok === "--upstream" || tok.startsWith("--upstream=")) {
      const { value, next } = takeValue(tok, i);
      i = next;
      args.upstream.push(value);
      continue;
    }
    if (tok.startsWith("--")) throw new UsageError(`未知参数: ${tok}`);
    if (args.command === null) {
      args.command = tok;
    } else {
      throw new UsageError(`多余参数: ${tok}`);
    }
  }
  return args;
}

function defaultLedgerPath() {
  if (process.env.COMMITMENT_LEDGER_FILE) return path.resolve(process.env.COMMITMENT_LEDGER_FILE);
  return path.join(homedir(), ".career", "commitment-ledger.json");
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

function writeLedgerAtomic(file, ledger) {
  const text = `${JSON.stringify(ledger, null, 2)}\n`;
  mkdirSync(path.dirname(file), { recursive: true });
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
    throw new UsageError(`写入账本失败 ${file}：${err?.message ?? err}`, "LEDGER_WRITE");
  }
}

function loadPayload(args) {
  if (args.data !== null && args.input !== null) {
    throw new UsageError("--data 与 --input 只能给一个");
  }
  if (args.data === null && args.input === null) {
    throw new UsageError("缺少 --data <json> 或 --input <file|->");
  }
  let raw;
  if (args.data !== null) {
    raw = args.data;
  } else if (args.input === "-") {
    raw = readFileSync(0, "utf8");
  } else {
    try {
      raw = readFileSync(args.input, "utf8");
    } catch (err) {
      throw new UsageError(`读不到输入文件 ${args.input}：${err?.message ?? err}`, "INPUT_IO");
    }
  }
  let payload;
  try {
    payload = JSON.parse(raw);
  } catch (err) {
    throw new UsageError(`输入不是合法 JSON：${err?.message ?? err}`, "INPUT_PARSE");
  }
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    throw new UsageError("输入必须是 JSON 对象", "INPUT_INVALID");
  }
  return payload;
}

function parseUpstreamFlag(list) {
  if (list.length === 0) return null;
  const map = {};
  for (const item of list) {
    const eq = item.indexOf("=");
    if (eq <= 0 || eq === item.length - 1) {
      throw new UsageError(`--upstream 必须是 name=value：${item}`);
    }
    map[item.slice(0, eq).trim()] = item.slice(eq + 1).trim();
  }
  return map;
}

function printRegisterReport(report, { json }) {
  if (json) {
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    return;
  }
  const lines = [
    `commitment-ledger: ${report.command} → ${report.ledger}`,
    `  id: ${report.id}${report.added ? "（新增）" : "（已存在，同内容重复登记返回原记录）"}`,
    `  counts: commitments=${report.counts.commitments} criteria=${report.counts.criteria} verdicts=${report.counts.verdicts}`,
  ];
  process.stdout.write(`${lines.join("\n")}\n`);
}

function renderReadText(view) {
  const lines = [];
  lines.push(
    `schema: ${view.schema}  commitments: ${view.counts.commitments}  criteria: ${view.counts.criteria}  verdicts: ${view.counts.verdicts} (current: ${view.counts.currentVerdicts}, stale: ${view.counts.staleVerdicts})`,
  );
  for (const c of view.commitments) {
    lines.push(
      `commitment ${c.id}  deliver: ${(c.deliver ?? []).join(" / ")}  refuse: ${(c.refuse ?? []).join(" / ")}  deadline: ${c.deadline}  atRisk: ${c.atRisk}`,
    );
    const criteria = c.criteria.map((x) => `${x.criterion}@${x.version}(${x.kind})`).join(", ") || "-";
    lines.push(`  criteria: ${criteria}`);
    if (c.verdicts.length === 0) lines.push("  verdicts: -");
    for (const v of c.verdicts) {
      const reasons = v.staleReasons.length > 0 ? `  staleReasons: ${v.staleReasons.join(", ")}` : "";
      lines.push(
        `  verdict ${v.id} [${v.standing}] ${v.state} by ${v.verdictBy} expires ${v.expiresAt}${reasons}`,
      );
    }
  }
  return `${lines.join("\n")}\n`;
}

function run(argv) {
  const args = parseArgs(argv);
  if (args.help) {
    process.stdout.write(USAGE);
    return;
  }
  if (args.command === null) throw new UsageError("缺少命令");
  if (!COMMANDS.has(args.command)) throw new UsageError(`未知命令: ${args.command}`);
  const file = path.resolve(args.ledger || defaultLedgerPath());

  if (args.command === "register-commitment" || args.command === "register-criterion" || args.command === "register-verdict") {
    const payload = loadPayload(args);
    const ledger = loadLedger(file);
    let result;
    if (args.command === "register-commitment") {
      result = registerCommitment(ledger, payload);
    } else if (args.command === "register-criterion") {
      result = registerCriterion(ledger, payload);
    } else {
      result = registerVerdict(ledger, payload);
    }
    if (result.added) writeLedgerAtomic(file, result.ledger);
    const report = {
      ok: true,
      command: args.command,
      ledger: file,
      id: result.record.id,
      added: result.added,
      duplicate: !result.added,
      record: result.record,
      counts: countsOf(result.ledger),
    };
    if (args.command === "register-commitment" && result.added) {
      report.criteria = result.criteria;
    }
    printRegisterReport(report, { json: args.json });
    return;
  }

  if (args.command === "stale-scan") {
    const ledger = loadLedger(file);
    const upstream = parseUpstreamFlag(args.upstream);
    const { ledger: next, report } = scanStale(ledger, {
      now: args.now ?? undefined,
      upstream,
    });
    if (report.changed > 0) writeLedgerAtomic(file, next);
    const out = {
      ok: true,
      command: "stale-scan",
      ledger: file,
      ...report,
      counts: countsOf(next),
    };
    if (args.json) {
      process.stdout.write(`${JSON.stringify(out, null, 2)}\n`);
    } else {
      const lines = [
        `commitment-ledger: stale-scan now=${out.now}`,
        `  scanned=${out.scanned} changed=${out.changed} stale=${out.stale.length} current=${out.current.length}`,
      ];
      for (const item of out.newlyStale) {
        lines.push(`  newly stale ${item.id}: ${item.reasons.join(", ")}`);
      }
      process.stdout.write(`${lines.join("\n")}\n`);
    }
    return;
  }

  if (args.command === "read") {
    const ledger = loadLedger(file);
    const view = readView(ledger, { commitmentId: args.commitment ?? undefined });
    if (args.json) {
      process.stdout.write(`${JSON.stringify(view, null, 2)}\n`);
    } else {
      process.stdout.write(renderReadText(view));
    }
  }
}

try {
  run(process.argv.slice(2));
} catch (err) {
  const jsonMode = process.argv.includes("--json");
  const usage = err instanceof UsageError;
  process.exitCode = usage ? 2 : 1;
  const code = err?.code ?? (usage ? "USAGE" : "LEDGER_REJECTED");
  const message = String(err?.message ?? err);
  if (jsonMode) {
    process.stderr.write(`${JSON.stringify({ ok: false, error: { code, message } })}\n`);
  } else {
    process.stderr.write(`commitment-ledger: ${usage ? "" : "拒绝写入："}${message}\n`);
  }
}