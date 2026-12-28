#!/usr/bin/env node
// ── org-channels: 组织内部招聘通道组合 + 对外供给立契/履约履历 CLI（career us-h-org-choose-channels）──
//
// 用法：
//   node scripts/org-channels.mjs plan     --input <plan.json> (--data-dir <dir> | --city-caliber <file>)
//                                          [--platform <file>] [--commitments <file>] [--now <iso>] [--out <file>] [--json]
//   node scripts/org-channels.mjs contract --input <contract.json> [--ledger <file>] [--history <file>] [--now <iso>] [--json]
//   node scripts/org-channels.mjs fulfill  --input <fulfill.json>  [--ledger <file>] [--history <file>] [--now <iso>] [--json]
//   node scripts/org-channels.mjs history  [--history <file>] [--ledger <file>] [--org <id>] [--capability <name>] [--json]
//
// plan     : 读招聘方案（岗位多、按岗位性质分配）与全市统一口径（city-caliber.json）、
//            传统平台观察（默认 search.json 的 jobs[]）、承诺观察（默认 commitments.json 的
//            commitments[]）→ 输出通道组合建议 + 两通道在同城同岗同口径下的比较（cc-* 口径 id）。
//            跨城/缺城市记录记入 excluded，不混入统计；未知薪资标 null 不估算。
// contract : 组织内部团队能力挂成承诺：校验立契四件（deliver/refuse、每条判据带
//            counterCase、期限、在险额）→ 登记进 commitment-ledger（cm-*）→ 挂进组织供给履历。
// fulfill  : 为组织供给承诺登记履约（复用 commitment-ledger 裁决 v-*：三态/判据版本快照/
//            证据）→ 履约记录计进组织供给履历（sf-*，内容寻址幂等）。
// history  : 读组织供给履历（区分 current/stale，按组织/能力过滤 + 汇总）。
//
// 默认文件：--ledger 取 COMMITMENT_LEDGER_FILE 或 ~/.career/commitment-ledger.json；
//           --history 取 ORG_SUPPLY_HISTORY_FILE 或 ~/.career/org-supply-history.json。
// 退出码：0 = 成功；1 = 拒绝（立契/履约校验失败）；2 = 用法或 IO 错误。
import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import process from "node:process";

import { CommitmentLedgerError, emptyLedger, normalizeLedger } from "../lib/commitment-ledger.js";
import {
  OrgChannelsError,
  composeOrgPlan,
  emptySupplyHistory,
  normalizeSupplyHistory,
  readSupplyHistory,
  recordSupplyFulfillment,
  registerSupplyContract,
} from "../lib/org-channels.js";

const USAGE = `用法: node scripts/org-channels.mjs <命令> [选项] [--json]
命令:
  plan      招聘方案 → 通道组合建议 + 两通道同口径比较  --input <plan.json> (--data-dir <dir> | --city-caliber <file>)
  contract  组织团队能力挂成承诺（立契）                --input <contract.json> --ledger <file> --history <file>
  fulfill   登记组织供给履约并计入组织供给履历          --input <fulfill.json> --ledger <file> --history <file>
  history   读组织供给履历（current/stale）             --history <file> [--ledger <file>] [--org <id>] [--capability <名>]
通用: --now <iso>  --out <file>  --json
退出码: 0 = 成功；1 = 拒绝（校验失败）；2 = 用法或 IO 错误
`;

const COMMANDS = new Set(["plan", "contract", "fulfill", "history"]);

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
    dataDir: null,
    cityCaliber: null,
    platform: null,
    commitments: null,
    ledger: null,
    history: null,
    org: null,
    capability: null,
    now: null,
    out: null,
    json: false,
    help: false,
  };
  const valueFlags = new Map([
    ["--input", "input"],
    ["--data-dir", "dataDir"],
    ["--city-caliber", "cityCaliber"],
    ["--platform", "platform"],
    ["--commitments", "commitments"],
    ["--ledger", "ledger"],
    ["--history", "history"],
    ["--org", "org"],
    ["--capability", "capability"],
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
      if (eq >= 0) {
        value = tok.slice(eq + 1);
      } else {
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

function defaultLedgerPath() {
  if (process.env.COMMITMENT_LEDGER_FILE) return path.resolve(process.env.COMMITMENT_LEDGER_FILE);
  return path.join(homedir(), ".career", "commitment-ledger.json");
}

function defaultHistoryPath() {
  if (process.env.ORG_SUPPLY_HISTORY_FILE) return path.resolve(process.env.ORG_SUPPLY_HISTORY_FILE);
  return path.join(homedir(), ".career", "org-supply-history.json");
}

function readJsonFile(file, label) {
  let raw;
  try {
    raw = readFileSync(file, "utf8");
  } catch (err) {
    throw new UsageError(`读不到${label} ${file}：${err?.message ?? err}`, "INPUT_IO");
  }
  try {
    return JSON.parse(raw);
  } catch (err) {
    throw new UsageError(`${label}不是合法 JSON ${file}：${err?.message ?? err}`, "INPUT_PARSE");
  }
}

function extractRecords(doc, keys, label) {
  if (Array.isArray(doc)) return doc;
  if (doc && typeof doc === "object") {
    for (const key of keys) {
      if (Array.isArray(doc[key])) return doc[key];
    }
    if (doc.data && typeof doc.data === "object" && !Array.isArray(doc.data)) {
      for (const key of keys) {
        if (Array.isArray(doc.data[key])) return doc.data[key];
      }
    }
    if (Object.keys(doc).length === 0) return [];
  }
  throw new UsageError(`${label}没有可识别的记录列表`, "INPUT_INVALID");
}

function readOptionalRecords(file, label, keys) {
  if (!file || !existsSync(file)) return [];
  return extractRecords(readJsonFile(file, label), keys, label);
}

function loadLedger(file) {
  if (!existsSync(file)) return emptyLedger();
  const doc = readJsonFile(file, "承诺登记账");
  try {
    return normalizeLedger(doc);
  } catch (err) {
    if (err instanceof CommitmentLedgerError) throw new UsageError(err.message, err.code);
    throw err;
  }
}

function loadHistory(file) {
  if (!existsSync(file)) return emptySupplyHistory();
  const doc = readJsonFile(file, "组织供给履历");
  try {
    return normalizeSupplyHistory(doc);
  } catch (err) {
    if (err instanceof OrgChannelsError) throw new UsageError(err.message, err.code);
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

function printResult(result, jsonMode, text) {
  if (jsonMode) {
    process.stdout.write(`${JSON.stringify(result)}\n`);
  } else {
    process.stdout.write(text);
  }
}

function formatPlanText(report) {
  const lines = [
    `org-channels: 招聘方案（${report.city} · 统一口径 ${report.cityCaliber.id}）`,
    `通道组合: 平台 [${report.combinations.platform.join(", ") || "-"}] · 承诺 [${report.combinations.commitment.join(", ") || "-"}]`,
  ];
  for (const rec of report.recommendations) {
    const cmp = report.comparisons[rec.positionId];
    const p = cmp.platform.count;
    const c = cmp.commitment.count;
    lines.push(
      `  ${rec.positionId} ${rec.title} (${rec.headcount} 人) → ${rec.channelLabel} [${rec.decisiveReason}]；两通道可比=${cmp.comparable}（平台 ${p} 条 / 承诺 ${c} 条，口径 ${cmp.caliberId}）`,
    );
  }
  return `${lines.join("\n")}\n`;
}

function formatContractText(report) {
  return [
    `org-channels: 组织供给立契 ${report.commitmentId}（${report.added ? "新增" : "已存在，幂等返回"}）`,
    `  履历 ${report.history}${report.supplyAdded ? "（已挂组织供给）" : "（已在组织供给）"}`,
  ].join("\n") + "\n";
}

function formatFulfillText(report) {
  return [
    `org-channels: 组织供给履约 ${report.fulfillment.id} · 承诺 ${report.fulfillment.commitmentId} · ${report.fulfillment.state}（${report.fulfillmentAdded ? "新增" : "已存在，幂等返回"}）`,
    `  裁决 ${report.verdictId} · 组织 ${report.fulfillment.orgId} · 能力 ${report.fulfillment.capability} · 日期 ${report.fulfillment.date}`,
  ].join("\n") + "\n";
}

function formatHistoryText(view) {
  const lines = [
    `org-channels: 组织供给履历 · 供给 ${view.counts.supplies} · 履约 ${view.counts.fulfillments}（pass ${view.counts.pass} / fail ${view.counts.fail} / undecidable ${view.counts.undecidable} / stale ${view.counts.stale}）`,
  ];
  for (const f of view.fulfillments) {
    lines.push(`  ${f.id} ${f.orgId} / ${f.capability} → 承诺 ${f.commitmentId} · ${f.state} [${f.standing}] · ${f.date}`);
  }
  return `${lines.join("\n")}\n`;
}

function runPlan(args) {
  if (!args.input) throw new UsageError("plan 需要 --input <file>");
  const plan = readJsonFile(path.resolve(args.input), "招聘方案");
  const dataDir = args.dataDir ? path.resolve(args.dataDir) : null;
  const caliberFile = args.cityCaliber
    ? path.resolve(args.cityCaliber)
    : dataDir
      ? path.join(dataDir, "city-caliber.json")
      : null;
  if (!caliberFile) throw new UsageError("plan 需要 --data-dir <dir> 或 --city-caliber <file>");
  if (!existsSync(caliberFile)) throw new UsageError(`读不到全市统一口径 ${caliberFile}`, "INPUT_IO");
  const cityCaliber = readJsonFile(caliberFile, "全市统一口径");
  const platformFile = args.platform
    ? path.resolve(args.platform)
    : dataDir
      ? path.join(dataDir, "search.json")
      : null;
  const commitmentsFile = args.commitments
    ? path.resolve(args.commitments)
    : dataDir
      ? path.join(dataDir, "commitments.json")
      : null;
  const platformRecords = readOptionalRecords(platformFile, "平台通道数据", [
    "jobs",
    "items",
    "results",
    "data",
    "list",
  ]);
  const commitmentRecords = readOptionalRecords(commitmentsFile, "承诺通道数据", [
    "commitments",
    "items",
    "data",
    "list",
  ]);
  const report = composeOrgPlan({
    plan,
    cityCaliber,
    platformRecords,
    commitmentRecords,
    now: args.now ?? undefined,
  });
  if (args.out) writeJsonAtomic(path.resolve(args.out), report);
  printResult(report, args.json, formatPlanText(report));
}

function runContract(args) {
  if (!args.input) throw new UsageError("contract 需要 --input <file>");
  const payload = readJsonFile(path.resolve(args.input), "供给立契输入");
  const ledgerFile = path.resolve(args.ledger || defaultLedgerPath());
  const historyFile = path.resolve(args.history || defaultHistoryPath());
  const ledger = loadLedger(ledgerFile);
  const history = loadHistory(historyFile);
  const res = registerSupplyContract(ledger, history, payload, { now: args.now ?? undefined });
  if (res.ledgerChanged) writeJsonAtomic(ledgerFile, res.ledger);
  if (res.supplyAdded) writeJsonAtomic(historyFile, res.history);
  const report = {
    ok: true,
    command: "contract",
    ledger: ledgerFile,
    history: historyFile,
    commitmentId: res.commitment.id,
    id: res.commitment.id,
    added: res.added,
    duplicate: !res.added,
    supplyAdded: res.supplyAdded,
    commitment: res.commitment,
    supplyEntry: res.supplyEntry,
  };
  printResult(report, args.json, formatContractText(report));
}

function runFulfill(args) {
  if (!args.input) throw new UsageError("fulfill 需要 --input <file>");
  const payload = readJsonFile(path.resolve(args.input), "履约记录输入");
  const ledgerFile = path.resolve(args.ledger || defaultLedgerPath());
  const historyFile = path.resolve(args.history || defaultHistoryPath());
  const ledger = loadLedger(ledgerFile);
  const history = loadHistory(historyFile);
  const res = recordSupplyFulfillment(ledger, history, payload, { now: args.now ?? undefined });
  if (res.ledgerChanged) writeJsonAtomic(ledgerFile, res.ledger);
  if (res.fulfillmentAdded) writeJsonAtomic(historyFile, res.history);
  const report = {
    ok: true,
    command: "fulfill",
    ledger: ledgerFile,
    history: historyFile,
    commitmentId: res.fulfillment.commitmentId,
    verdictId: res.verdict.id,
    id: res.fulfillment.id,
    added: res.verdictAdded,
    duplicate: !res.verdictAdded,
    fulfillmentAdded: res.fulfillmentAdded,
    verdict: res.verdict,
    fulfillment: res.fulfillment,
  };
  printResult(report, args.json, formatFulfillText(report));
}

function runHistory(args) {
  const historyFile = path.resolve(args.history || defaultHistoryPath());
  const ledgerFile = path.resolve(args.ledger || defaultLedgerPath());
  const history = loadHistory(historyFile);
  const ledger = args.ledger || existsSync(ledgerFile) ? loadLedger(ledgerFile) : null;
  const view = readSupplyHistory(history, ledger, {
    orgId: args.org ?? undefined,
    capability: args.capability ?? undefined,
  });
  printResult(view, args.json, formatHistoryText(view));
}

function run(argv) {
  const args = parseArgs(argv);
  if (args.help) {
    process.stdout.write(USAGE);
    return;
  }
  if (args.command === null) throw new UsageError("缺少命令");
  if (!COMMANDS.has(args.command)) throw new UsageError(`未知命令: ${args.command}`);
  if (args.command === "plan") runPlan(args);
  else if (args.command === "contract") runContract(args);
  else if (args.command === "fulfill") runFulfill(args);
  else runHistory(args);
}

try {
  run(process.argv.slice(2));
} catch (err) {
  const jsonMode = process.argv.includes("--json");
  const usage = err instanceof UsageError;
  process.exitCode = usage ? 2 : 1;
  const code = err?.code ?? (usage ? "USAGE" : "ORG_CHANNELS_REJECTED");
  const message = String(err?.message ?? err);
  if (jsonMode) {
    process.stderr.write(`${JSON.stringify({ ok: false, error: { code, message } })}\n`);
  } else {
    process.stderr.write(`org-channels: ${usage ? "" : "拒绝："}${message}\n`);
  }
}