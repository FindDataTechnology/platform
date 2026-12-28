#!/usr/bin/env node
// ── trial-produce: 试作交付 CLI（career us-a-trial-produce）──
//
// 用法：
//   node scripts/trial-produce.mjs confirm   (--data <json> | --input <file|->) [--now <iso>] [--out <file>] [--json]
//   node scripts/trial-produce.mjs produce   --boundary <file> --outputs <file> --out-dir <dir> [--request <file>] [--now <iso>] [--out <file>] [--json]
//   node scripts/trial-produce.mjs submit    --outcome <file> --store <file> --to <对方> [--date YYYY-MM-DD] [--expires-at <iso>] [--now <iso>] [--json]
//   node scripts/trial-produce.mjs stale-scan --store <file> [--now <iso>] [--criteria <commitmentId=version>]... [--json]
//   node scripts/trial-produce.mjs read      --store <file> [--commitment <id>] [--json]
//
// 规则全在 lib/trial-produce.js（纯函数）；本脚本只做参数解析、读写 JSON、把试作交付物
// 落盘到 --out-dir（算 sha256）、按需跑证据命令记 exitCode、原子写（tmp + rename）与打印。
//
// confirm  : 校验确认试作三件套边界（交付物+停止点 / 付费与否显式 / 知情同意双方确认）。
//            三件套不齐 → confirmed=false + missing 缺项，exit 1（不开工）。
// produce  : 只在确认过的三件套边界内执行：交付物与停止点严格按确认边界；
//            越界请求（追加范围/越过停止点/不在边界的交付物）→ status=rejected + outOfBoundary，exit 1；
//            产出带可复跑证据（文件路径 + sha256 + 命令/exitCode）。
// submit   : 试作结果提交对方，同时进本地履约记录（承诺 id+判据版本+证据+日期）。
// stale-scan: 判据升版（--criteria cm=version）或记录到期 → 标 stale 并记 staleReasons（幂等）。
// read     : 读本地履约记录（区分 current/stale）。
//
// --store 默认取环境变量 TRIAL_FULFILLMENT_FILE 或 ~/.career/trial-fulfillment.json。
// 退出码：0 = 成功/已交付；1 = 拒绝（三件套不齐/越界/证据不足/校验冲突）；2 = 用法或 IO 错误。
import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import process from "node:process";
import { spawnSync } from "node:child_process";

import {
  TrialProduceError,
  checkTrialRequest,
  confirmTrialBoundary,
  countsOf,
  emptyFulfillmentStore,
  executeTrial,
  normalizeStore,
  readFulfillmentView,
  recordTrialSubmission,
  scanStaleFulfillments,
} from "../lib/trial-produce.js";

const USAGE = `用法: node scripts/trial-produce.mjs <命令> [选项] [--json]
命令:
  confirm    校验确认试作三件套边界          (--data <json> | --input <file|->) [--now <iso>] [--out <file>]
  produce    在确认边界内执行试作并产出证据   --boundary <file> --outputs <file> --out-dir <dir> [--request <file>] [--now <iso>] [--out <file>]
  submit     试作结果提交对方 + 进本地履约记录 --outcome <file> --store <file> --to <对方> [--date YYYY-MM-DD] [--expires-at <iso>] [--now <iso>]
  stale-scan 陈旧扫描（判据升版/到期）        --store <file> [--now <iso>] [--criteria <commitmentId=version>]...
  read       读本地履约记录（current/stale）   --store <file> [--commitment <id>]
通用: --store <file>（默认 TRIAL_FULFILLMENT_FILE 或 ~/.career/trial-fulfillment.json）  --json
退出码: 0 = 成功/已交付；1 = 拒绝（三件套不齐/越界/证据不足/校验冲突）；2 = 用法或 IO 错误
`;

const COMMANDS = new Set(["confirm", "produce", "submit", "stale-scan", "read"]);

class UsageError extends Error {
  constructor(message, code = "USAGE") {
    super(message);
    this.code = code;
  }
}

function parseArgs(argv) {
  const args = {
    command: null,
    data: null,
    input: null,
    boundary: null,
    outputs: null,
    outDir: null,
    request: null,
    out: null,
    outcome: null,
    store: null,
    to: null,
    date: null,
    expiresAt: null,
    now: null,
    commitment: null,
    criteria: [],
    json: false,
    help: false,
  };
  const valueFlags = new Map([
    ["--data", "data"],
    ["--input", "input"],
    ["--boundary", "boundary"],
    ["--outputs", "outputs"],
    ["--out-dir", "outDir"],
    ["--request", "request"],
    ["--out", "out"],
    ["--outcome", "outcome"],
    ["--store", "store"],
    ["--to", "to"],
    ["--date", "date"],
    ["--expires-at", "expiresAt"],
    ["--now", "now"],
    ["--commitment", "commitment"],
  ]);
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
    if (tok === "--criteria" || tok.startsWith("--criteria=")) {
      const { value, next } = takeValue(tok, i);
      i = next;
      args.criteria.push(value);
      continue;
    }
    const eq = tok.indexOf("=");
    const name = eq >= 0 ? tok.slice(0, eq) : tok;
    if (valueFlags.has(name)) {
      const key = valueFlags.get(name);
      const { value, next } = takeValue(tok, i);
      i = next;
      args[key] = value;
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

function defaultStorePath() {
  if (process.env.TRIAL_FULFILLMENT_FILE) return path.resolve(process.env.TRIAL_FULFILLMENT_FILE);
  return path.join(homedir(), ".career", "trial-fulfillment.json");
}

function readJsonInput(file, label) {
  let raw;
  try {
    raw = readFileSync(file, "utf8");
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

function loadPayload(args) {
  if (args.data !== null && args.input !== null) throw new UsageError("--data 与 --input 只能给一个");
  if (args.data === null && args.input === null) throw new UsageError("缺少 --data <json> 或 --input <file|->");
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

function loadStore(file) {
  if (!existsSync(file)) return emptyFulfillmentStore();
  const doc = readJsonInput(file, "本地履约记录");
  try {
    return normalizeStore(doc);
  } catch (err) {
    if (err instanceof TrialProduceError) throw new UsageError(err.message, err.code);
    throw err;
  }
}

function printResult(result, { json, exitCode = 0 }) {
  if (json) {
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  } else {
    const lines = [];
    if (result.command === "confirm") {
      if (result.confirmed) {
        lines.push(`trial-produce: confirm OK → ${result.boundary.id}`);
        lines.push(`  commitment: ${result.boundary.commitmentId}@${result.boundary.criteriaVersion}`);
        lines.push(`  deliverables: ${result.boundary.deliverables.map((d) => d.id).join(", ")}`);
        lines.push(`  stopPoint: ${result.boundary.stopPoint}`);
        lines.push(`  paid: ${JSON.stringify(result.boundary.paid)}`);
      } else {
        lines.push(`trial-produce: confirm 不通过（不开工）`);
        lines.push(`  missing: ${result.missing.join(", ")}`);
      }
    } else if (result.command === "produce") {
      lines.push(`trial-produce: produce → ${result.status}`);
      if (result.report) lines.push(`  ${result.report}`);
      if (result.status === "delivered") {
        lines.push(`  boundary: ${result.boundaryId}  stopPoint: ${result.stopPoint}`);
        for (const d of result.deliverables) {
          lines.push(`  - ${d.id}: ${d.evidence.map((e) => [e.command, e.path, e.exitCode].filter((x) => x !== undefined).join(" ")).join(" | ")}`);
        }
      }
    } else if (result.command === "submit") {
      lines.push(`trial-produce: submit → ${result.store}  record ${result.id}${result.added ? "（新增）" : "（已存在，同内容重复提交返回原记录）"}`);
      lines.push(`  commitmentId=${result.record.commitmentId} criteriaVersion=${result.record.criteriaVersion} date=${result.record.date} submittedTo=${result.record.submittedTo}`);
    } else if (result.command === "stale-scan") {
      lines.push(`trial-produce: stale-scan now=${result.now}`);
      lines.push(`  scanned=${result.scanned} changed=${result.changed} stale=${result.stale.length} current=${result.current.length}`);
      for (const item of result.newlyStale) lines.push(`  newly stale ${item.id}: ${item.reasons.join(", ")}`);
    } else if (result.schema === "trial-produce/v1" && Array.isArray(result.records)) {
      lines.push(`schema: ${result.schema}  records: ${result.counts.records} (current: ${result.counts.current}, stale: ${result.counts.stale})`);
      for (const r of result.records) {
        const reasons = r.staleReasons.length > 0 ? `  staleReasons: ${r.staleReasons.join(", ")}` : "";
        lines.push(`record ${r.id} [${r.standing}] ${r.commitmentId}@${r.criteriaVersion} ${r.date} → ${r.submittedTo}${reasons}`);
      }
    } else {
      lines.push(JSON.stringify(result));
    }
    process.stdout.write(`${lines.join("\n")}\n`);
  }
  process.exitCode = exitCode;
}

function sanitizeFilePart(text) {
  return String(text)
    .replace(/[^\p{L}\p{N}._-]+/gu, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 48) || "deliverable";
}

function parseCriteriaFlags(list) {
  if (!list || list.length === 0) return null;
  const out = {};
  for (const item of list) {
    const eq = item.indexOf("=");
    if (eq <= 0 || eq === item.length - 1) throw new UsageError(`--criteria 必须是 commitmentId=version：${item}`);
    out[item.slice(0, eq).trim()] = item.slice(eq + 1).trim();
  }
  return out;
}

function runProduce(args) {
  if (!args.boundary || !args.outputs || !args.outDir) {
    throw new UsageError("produce 需要 --boundary <file> --outputs <file> --out-dir <dir>");
  }
  const boundary = readJsonInput(args.boundary, "试作边界");
  const request = args.request ? readJsonInput(args.request, "试作请求") : {};
  const rawOutputs = readJsonInput(args.outputs, "交付物输出");
  const outDir = path.resolve(args.outDir);
  const opts = { now: args.now ?? undefined };

  // 首道闸：三件套不齐 / 越界请求 / 越界产出 → 不落盘、不执行命令，直接按 executeTrial 口径回报。
  const conf = confirmTrialBoundary(boundary);
  if (!conf.confirmed) {
    const refused = executeTrial({ boundary, request, outputs: {} }, opts);
    refused.command = "produce";
    printResult(refused, { json: args.json, exitCode: 1 });
    return refused;
  }
  const scope = checkTrialRequest(conf.boundary, request);
  const allowed = new Set(conf.boundary.deliverables.map((d) => d.id));
  const extra = Object.keys(rawOutputs).filter((k) => !allowed.has(k));
  if (!scope.ok || extra.length > 0) {
    const rejected = executeTrial({ boundary, request, outputs: rawOutputs }, opts);
    rejected.command = "produce";
    printResult(rejected, { json: args.json, exitCode: 1 });
    return rejected;
  }

  // 边界内：落盘交付物 + 跑证据命令记 exitCode（可复跑证据 = 路径 + sha256 + 命令/exitCode）。
  mkdirSync(outDir, { recursive: true });
  const outputsForModule = {};
  const failedCommands = [];
  conf.boundary.deliverables.forEach((d, i) => {
    const entry = rawOutputs[d.id];
    if (entry === undefined || entry === null) return; // 缺交付物交给 executeTrial 报 incomplete
    if (typeof entry !== "object" || Array.isArray(entry)) throw new UsageError(`outputs.${d.id} 必须是对象`);
    if (typeof entry.content !== "string") throw new UsageError(`outputs.${d.id}.content 必须是字符串`);
    const relPath = typeof entry.path === "string" && entry.path.trim()
      ? entry.path.trim()
      : `${String(i + 1).padStart(2, "0")}-${sanitizeFilePart(d.id)}.md`;
    const absPath = path.resolve(outDir, relPath);
    if (absPath !== outDir && !absPath.startsWith(`${outDir}${path.sep}`)) {
      throw new UsageError(`outputs.${d.id}.path 越出 --out-dir：${relPath}`);
    }
    mkdirSync(path.dirname(absPath), { recursive: true });
    writeFileSync(absPath, entry.content, "utf8");
    const item = { content: entry.content, path: relPath };
    if (typeof entry.command === "string" && entry.command.trim()) {
      const command = entry.command.trim();
      const run = spawnSync("/bin/sh", ["-c", command], {
        cwd: outDir,
        encoding: "utf8",
        timeout: 60_000,
        maxBuffer: 4 * 1024 * 1024,
      });
      const exitCode = Number.isInteger(run.status) ? run.status : 1;
      item.command = command;
      item.exitCode = exitCode;
      if (exitCode !== 0) failedCommands.push({ deliverable: d.id, command, exitCode });
    } else if (Number.isInteger(entry.exitCode)) {
      item.exitCode = entry.exitCode;
    }
    if (Array.isArray(entry.evidence)) item.evidence = entry.evidence;
    outputsForModule[d.id] = item;
  });

  if (failedCommands.length > 0) {
    const failed = {
      ok: false,
      command: "produce",
      status: "failed",
      code: "EVIDENCE_COMMAND_FAILED",
      failedCommands,
      report: `证据命令未通过（exit≠0）：${failedCommands.map((x) => `${x.deliverable}: ${x.command} → ${x.exitCode}`).join("；")}，不交付。`,
      deliverables: [],
      executed: 0,
    };
    printResult(failed, { json: args.json, exitCode: 1 });
    return failed;
  }

  const result = executeTrial({ boundary, request, outputs: outputsForModule }, opts);
  result.command = "produce";
  result.outDir = outDir;
  if (result.ok && args.out) writeJsonAtomic(path.resolve(args.out), result);
  printResult(result, { json: args.json, exitCode: result.ok ? 0 : 1 });
  return result;
}

function run(argv) {
  const args = parseArgs(argv);
  if (args.help) {
    process.stdout.write(USAGE);
    return;
  }
  if (args.command === null) throw new UsageError("缺少命令");
  if (!COMMANDS.has(args.command)) throw new UsageError(`未知命令: ${args.command}`);
  const storeFile = path.resolve(args.store || defaultStorePath());

  if (args.command === "confirm") {
    const payload = loadPayload(args);
    const result = confirmTrialBoundary(payload);
    const out = { ok: result.confirmed, command: "confirm", confirmed: result.confirmed, boundary: result.boundary, missing: result.missing };
    if (result.message) out.message = result.message;
    if (result.confirmed && args.out) writeJsonAtomic(path.resolve(args.out), result.boundary);
    printResult(out, { json: args.json, exitCode: result.confirmed ? 0 : 1 });
    return;
  }

  if (args.command === "produce") {
    runProduce(args);
    return;
  }

  if (args.command === "submit") {
    if (!args.outcome || !args.to) throw new UsageError("submit 需要 --outcome <file> --to <对方>");
    const outcome = readJsonInput(args.outcome, "试作结果");
    const store = loadStore(storeFile);
    const { store: next, record, added } = recordTrialSubmission(
      store,
      { outcome, submittedTo: args.to, date: args.date ?? undefined, expiresAt: args.expiresAt ?? undefined },
      { now: args.now ?? undefined },
    );
    if (added) writeJsonAtomic(storeFile, next);
    const report = {
      ok: true,
      command: "submit",
      store: storeFile,
      id: record.id,
      added,
      duplicate: !added,
      record,
      counts: countsOf(next),
    };
    printResult(report, { json: args.json });
    return;
  }

  if (args.command === "stale-scan") {
    const store = loadStore(storeFile);
    const criteriaVersions = parseCriteriaFlags(args.criteria);
    const { store: next, report } = scanStaleFulfillments(store, {
      now: args.now ?? undefined,
      criteriaVersions,
    });
    if (report.changed > 0) writeJsonAtomic(storeFile, next);
    const out = { ok: true, command: "stale-scan", store: storeFile, ...report, counts: countsOf(next) };
    printResult(out, { json: args.json });
    return;
  }

  if (args.command === "read") {
    const store = loadStore(storeFile);
    const view = readFulfillmentView(store, { commitmentId: args.commitment ?? undefined });
    printResult(view, { json: args.json });
  }
}

try {
  run(process.argv.slice(2));
} catch (err) {
  const jsonMode = process.argv.includes("--json");
  const usage = err instanceof UsageError;
  process.exitCode = usage ? 2 : 1;
  const code = err?.code ?? (usage ? "USAGE" : "TRIAL_REJECTED");
  const message = String(err?.message ?? err);
  if (jsonMode) {
    process.stderr.write(`${JSON.stringify({ ok: false, error: { code, message } })}\n`);
  } else {
    process.stderr.write(`trial-produce: ${usage ? "" : "拒绝："}${message}\n`);
  }
}
