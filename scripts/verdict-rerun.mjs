#!/usr/bin/env node
// ── verdict-rerun: 仲裁者按判据版本复跑裁决 CLI（career us-h-arbiter-rerun-verdict）──
//
// 用法：
//   node scripts/verdict-rerun.mjs rerun --ledger <file> --verdict <id> --verdict-by <who>
//        [--observations <file>] [--probes <file>] [--executor <who>]
//        [--criteria frozen|current] [--receipt <file>] [--from-receipt <file>]
//        [--expires-at <iso>] [--decided-at <iso>] [--now <iso>]
//        [--no-register] [--json]
//   node scripts/verdict-rerun.mjs check --ledger <file> --verdict <id> [--json]
//
// 行为：
//   - rerun：按历史裁决钉住的判据版本（criterionVersions，frozen）从登记账取出当时
//     的判据定义重新求值，产出新裁决入账（rerunOf 指回旧裁决；读面旧裁决 reruns
//     列出复跑者）。报告含 rerunEvidence（冻结判据全文 + 观测/探针，自包含）与
//     reproduce.args：第三方持账本 + receipt 即可独立执行。
//   - check：核对裁决钉住的判据版本与承诺当前判据版本；不一致 → 退出码 1，
//     code=CRITERIA_VERSION_MISMATCH，逐条列出不一致项，拒绝以新判据裁决老承诺。
//   - --criteria current：明确要求以当前判据裁决老承诺；判据已被改动即拒绝
//     （CRITERIA_VERSION_MISMATCH），不会悄悄用新判据。
//   - --from-receipt <file>：从复跑证据包（verdict-rerun-evidence/v1）恢复
//     verdictId / observations / probes 等，第三方只需账本 + 证据包 + 自己的 --verdict-by。
// 退出码：0 = 已产出/一致；1 = 校验/拒判/版本不一致；2 = 用法/IO/适配器错误。
import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";

import {
  CommitmentLedgerError,
  countsOf,
  emptyLedger,
  normalizeLedger,
} from "../lib/commitment-ledger.js";
import {
  EVIDENCE_SCHEMA,
  VerdictRerunError,
  checkCriteriaIntegrity,
  rerunAndRegister,
  rerunVerdict,
  resolveFrozenCriteria,
} from "../lib/verdict-rerun.js";

const USAGE = `用法: node scripts/verdict-rerun.mjs <rerun|check> --ledger <file> [选项]
命令:
  rerun  复跑历史裁决       --verdict <id> --verdict-by <who>
        [--observations <file>] [--probes <file>] [--executor <who>]
        [--criteria frozen|current] [--receipt <file>] [--from-receipt <file>]
        [--expires-at <iso>] [--decided-at <iso>] [--now <iso>] [--no-register]
  check  核对判据版本一致   --verdict <id>
通用: --ledger <file>（默认 COMMITMENT_LEDGER_FILE 或 ~/.career/commitment-ledger.json）  --json
退出码: 0 = 成功/一致；1 = 拒绝/版本不一致；2 = 用法或 IO 错误
`;

class UsageError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "UsageError";
    this.code = code;
  }
}

function parseArgs(argv) {
  const args = {
    command: null,
    ledger: null,
    verdict: null,
    verdictBy: null,
    executor: null,
    observations: null,
    probes: null,
    criteria: null,
    receipt: null,
    fromReceipt: null,
    expiresAt: null,
    decidedAt: null,
    now: null,
    register: true,
    json: false,
    help: false,
  };
  const takeValue = (tok, i) => {
    if (tok.includes("=")) return { value: tok.slice(tok.indexOf("=") + 1), next: i };
    const value = argv[i + 1];
    if (value === undefined || String(value).startsWith("--")) {
      throw new UsageError("USAGE", `${tok} 缺少值`);
    }
    return { value, next: i + 1 };
  };
  const named = {
    "--ledger": "ledger",
    "--verdict": "verdict",
    "--verdict-id": "verdict",
    "--verdict-by": "verdictBy",
    "--executor": "executor",
    "--executor-id": "executor",
    "--observations": "observations",
    "--probes": "probes",
    "--criteria": "criteria",
    "--receipt": "receipt",
    "--from-receipt": "fromReceipt",
    "--expires-at": "expiresAt",
    "--decided-at": "decidedAt",
    "--now": "now",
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
    if (tok === "--no-register") {
      args.register = false;
      continue;
    }
    const name = Object.keys(named).find((flag) => tok === flag || tok.startsWith(`${flag}=`));
    if (name) {
      const { value, next } = takeValue(tok, i);
      i = next;
      if (value === "") throw new UsageError("USAGE", `${name} 缺少值`);
      args[named[name]] = value;
      continue;
    }
    if (tok.startsWith("--")) throw new UsageError("USAGE", `未知参数: ${tok}`);
    if (args.command === null) args.command = tok;
    else throw new UsageError("USAGE", `多余参数: ${tok}`);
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
    throw new UsageError("LEDGER_IO", `读不到账本 ${file}：${err?.message ?? err}`);
  }
  let doc;
  try {
    doc = JSON.parse(raw);
  } catch (err) {
    throw new UsageError("LEDGER_PARSE", `账本 JSON 解析失败 ${file}：${err?.message ?? err}`);
  }
  try {
    return normalizeLedger(doc);
  } catch (err) {
    if (err instanceof CommitmentLedgerError) throw new UsageError(err.code, err.message);
    throw err;
  }
}

function writeFileAtomic(file, text, label = "文件") {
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
    throw new UsageError("IO_WRITE", `写入${label}失败 ${file}：${err?.message ?? err}`);
  }
}

function writeLedgerAtomic(file, ledger) {
  writeFileAtomic(file, `${JSON.stringify(ledger, null, 2)}\n`, "账本");
}

function loadJsonFile(file, { code, label }) {
  let raw;
  try {
    raw = readFileSync(file, "utf8");
  } catch (err) {
    throw new UsageError(`${code}_IO`, `读不到${label} ${file}：${err?.message ?? err}`);
  }
  try {
    return JSON.parse(raw);
  } catch (err) {
    throw new UsageError(`${code}_PARSE`, `${label}不是合法 JSON：${err?.message ?? err}`);
  }
}

function observationsArrayToMap(list, label) {
  const map = {};
  for (const item of list) {
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      throw new UsageError("OBSERVATIONS_INVALID", `${label}每项必须是带 criterion 的对象`);
    }
    const name = typeof item.criterion === "string" ? item.criterion : item.name;
    if (typeof name !== "string" || name.trim() === "") {
      throw new UsageError("OBSERVATIONS_INVALID", `${label}每项必须是带 criterion 的对象`);
    }
    map[name.trim()] = item;
  }
  return map;
}

function loadObservationsFile(file) {
  const doc = loadJsonFile(file, { code: "OBSERVATIONS", label: "观测文件" });
  if (Array.isArray(doc)) return observationsArrayToMap(doc, "观测数组");
  if (!doc || typeof doc !== "object") {
    throw new UsageError("OBSERVATIONS_INVALID", "观测文件必须是 JSON 对象或数组");
  }
  if (Array.isArray(doc.observations)) return observationsArrayToMap(doc.observations, "观测数组");
  if (doc.observations && typeof doc.observations === "object" && !Array.isArray(doc.observations)) {
    return doc.observations;
  }
  return doc;
}

function loadReceiptFile(file) {
  const doc = loadJsonFile(file, { code: "RECEIPT", label: "复跑证据包" });
  if (!doc || typeof doc !== "object" || Array.isArray(doc)) {
    throw new UsageError("RECEIPT_INVALID", "复跑证据包必须是 JSON 对象");
  }
  if (doc.schema !== EVIDENCE_SCHEMA) {
    throw new UsageError("RECEIPT_INVALID", `复跑证据包 schema 必须是 ${EVIDENCE_SCHEMA}：${String(doc.schema)}`);
  }
  if (typeof doc.verdictId !== "string" || doc.verdictId.trim() === "") {
    throw new UsageError("RECEIPT_INVALID", "复跑证据包缺 verdictId");
  }
  return doc;
}

async function loadProbesModule(file) {
  const resolved = path.resolve(file);
  let mod;
  try {
    mod = await import(pathToFileURL(resolved).href);
  } catch (err) {
    throw new UsageError("PROBES_LOAD", `探针模块加载失败 ${resolved}：${err?.message ?? err}`);
  }
  const table = mod.default && typeof mod.default === "object" ? mod.default : {};
  const findCallable = (criterion) => {
    if (typeof mod.probe === "function") return { kind: "two-arg", fn: mod.probe };
    if (typeof mod.default === "function") return { kind: "two-arg", fn: mod.default };
    for (const key of [criterion.criterion, criterion.kind, criterion.id]) {
      if (!key) continue;
      if (Object.hasOwn(table, key)) {
        const v = table[key];
        return typeof v === "function" ? { kind: "ctx", fn: v } : { kind: "static", value: v };
      }
      if (Object.hasOwn(mod, key) && key !== "probe" && key !== "default") {
        const v = mod[key];
        return typeof v === "function" ? { kind: "ctx", fn: v } : { kind: "static", value: v };
      }
    }
    return null;
  };
  return { findCallable };
}

async function observationsFromProbes(probes, criteria, baseCtx) {
  const map = {};
  for (const criterion of criteria) {
    const found = probes.findCallable(criterion);
    if (!found) continue;
    try {
      if (found.kind === "static") {
        map[criterion.criterion] = found.value;
      } else if (found.kind === "two-arg") {
        map[criterion.criterion] = await found.fn(criterion, { ...baseCtx, criterion: criterion.criterion });
      } else {
        map[criterion.criterion] = await found.fn({ ...baseCtx, criterion: criterion.criterion });
      }
    } catch (err) {
      map[criterion.criterion] = {
        unavailable: true,
        source: criterion.criterion,
        reason: String(err?.message ?? err),
      };
    }
  }
  return map;
}

function shQuote(value) {
  const s = String(value);
  return /^[A-Za-z0-9_./:=@+-]+$/.test(s) ? s : `'${s.replace(/'/g, "'\\''")}'`;
}

function renderRerunText(out) {
  const lines = [
    `verdict-rerun: ${out.verdictId} → rerun ${out.id ?? "(未入账)"}  state=${out.state}  verdictBy=${out.verdictBy}  criteria=${out.criteriaSource}  frozen=${JSON.stringify(out.criterionVersions)}`,
  ];
  if (out.criteriaCheck && out.criteriaCheck.consistent === false) {
    lines.push(`  criteriaCheck: ${out.criteriaCheck.message}`);
  }
  for (const c of out.criteria) {
    const ev = c.evidence.map((item) => (typeof item === "string" ? item : item.ref ?? JSON.stringify(item))).join(", ") || "-";
    const missing = c.missing.length > 0 ? `  missing: ${c.missing.join(" | ")}` : "";
    lines.push(`  ${c.criterion}@v${c.version} (${c.kind}) ${c.state}  evidence: ${ev}${missing}`);
  }
  if (out.rerunEvidence?.reproduce?.command) {
    lines.push(`  reproduce: ${out.rerunEvidence.reproduce.command}`);
  }
  return `${lines.join("\n")}\n`;
}

function renderCheckText(out) {
  if (out.consistent) return `verdict-rerun check ${out.verdictId}: ${out.message}\n`;
  const lines = [`verdict-rerun check ${out.verdictId}: ${out.message}`];
  for (const m of out.mismatches) {
    lines.push(`  mismatch ${m.criterion}: frozen=${m.frozen ?? "-"} current=${m.current ?? "-"} (${m.kind})`);
  }
  for (const m of out.missingDefinitions) {
    lines.push(`  missing definition ${m.criterion}@v${m.version}`);
  }
  return `${lines.join("\n")}\n`;
}

async function run(argv) {
  const args = parseArgs(argv);
  if (args.help) {
    process.stdout.write(USAGE);
    return;
  }
  if (args.command === null) throw new UsageError("USAGE", "缺少命令（rerun|check）");
  if (args.command !== "rerun" && args.command !== "check") {
    throw new UsageError("USAGE", `未知命令: ${args.command}`);
  }
  if (args.command === "check" && args.verdict === null && args.fromReceipt === null) {
    throw new UsageError("USAGE", "缺少 --verdict <id>");
  }
  if (args.command === "rerun" && args.verdictBy === null) {
    throw new UsageError("USAGE", "缺少 --verdict-by <who>");
  }
  if (args.observations && args.probes) {
    throw new UsageError("USAGE", "--observations 与 --probes 只能给一个");
  }
  const file = path.resolve(args.ledger || defaultLedgerPath());
  const ledger = loadLedger(file);

  let receipt = null;
  if (args.fromReceipt) {
    receipt = loadReceiptFile(path.resolve(args.fromReceipt));
    if (args.verdict === null) args.verdict = receipt.verdictId;
  }
  const verdictId = args.verdict;
  if (!verdictId) throw new UsageError("USAGE", "缺少 --verdict <id>");

  if (args.command === "check") {
    const report = checkCriteriaIntegrity(ledger, verdictId);
    const out = { command: "check", ledger: file, ...report };
    if (args.json) process.stdout.write(`${JSON.stringify(out, null, 2)}\n`);
    else process.stdout.write(renderCheckText(out));
    if (!report.consistent) process.exitCode = 1;
    return;
  }

  let observations = null;
  let observationsInline = false;
  if (args.observations) {
    observations = loadObservationsFile(args.observations);
  } else if (!args.probes && receipt && receipt.observations !== undefined) {
    observations = receipt.observations;
    observationsInline = true;
  }
  const probesPath =
    args.probes ?? (!args.observations && receipt?.observations === undefined && receipt?.probes ? receipt.probes : null);
  if (probesPath) {
    const probeLine = args.criteria && args.criteria.toLowerCase() === "current";
    if (probeLine) {
      const check = checkCriteriaIntegrity(ledger, verdictId);
      if (!check.consistent) {
        throw new VerdictRerunError(
          "CRITERIA_VERSION_MISMATCH",
          `判据版本不一致：${check.message}（拒绝以新判据裁决老承诺，请按裁决钉住的冻结版本复跑）`,
          {
            verdictId,
            frozenCriterionVersions: check.frozenCriterionVersions,
            currentCriterionVersions: check.currentCriterionVersions,
            mismatches: check.mismatches,
          },
        );
      }
    }
    const { criteria, verdict } = resolveFrozenCriteria(ledger, verdictId);
    const probes = await loadProbesModule(path.resolve(probesPath));
    const baseCtx = {
      commitmentId: verdict.commitmentId,
      now: args.decidedAt ?? args.now ?? new Date().toISOString(),
      verdictBy: args.verdictBy,
      executor: args.executor ?? receipt?.executor ?? null,
      verdictId,
    };
    observations = await observationsFromProbes(probes, criteria, baseCtx);
    observationsInline = true;
  }

  const input = {
    verdictId,
    verdictBy: args.verdictBy,
    executor: args.executor ?? receipt?.executor ?? undefined,
    criteriaSource: args.criteria ?? undefined,
    decidedAt: args.decidedAt ?? undefined,
    expiresAt: args.expiresAt ?? receipt?.expiresAt ?? undefined,
    now: args.now ?? undefined,
    observations: observationsInline || args.observations ? observations : undefined,
    probesPath: probesPath ? path.resolve(probesPath) : undefined,
    upstreamVersions: receipt?.upstreamVersions,
  };

  let report;
  let registered = null;
  if (args.register) {
    const result = rerunAndRegister(ledger, input, { now: args.now ?? undefined });
    report = result.report;
    registered = result;
    if (result.added) writeLedgerAtomic(file, result.ledger);
  } else {
    report = rerunVerdict(ledger, input, { now: args.now ?? undefined });
  }

  const out = { ok: true, command: "rerun", ledger: file, ...report };
  if (registered) {
    out.id = registered.record.id;
    out.added = registered.added;
    out.duplicate = !registered.added;
    out.record = registered.record;
    out.counts = countsOf(registered.ledger);
  }

  if (args.receipt) {
    const receiptPath = path.resolve(args.receipt);
    const reproduce = {
      cli: "scripts/verdict-rerun.mjs",
      args: [
        "rerun",
        "--ledger",
        file,
        "--from-receipt",
        receiptPath,
        "--verdict-by",
        args.verdictBy,
        "--json",
      ],
      command: `node scripts/verdict-rerun.mjs rerun --ledger ${shQuote(file)} --from-receipt ${shQuote(receiptPath)} --verdict-by ${shQuote(args.verdictBy)} --json`,
      note: "第三方持账本 + 本证据包即可独立复跑：--verdict-by 换成自己的标识；同一标识重复执行幂等（added=false）。",
    };
    const receiptDoc = {
      ...report.rerunEvidence,
      ...(input.executor ? { executor: input.executor } : {}),
      ...(args.expiresAt ? { expiresAt: args.expiresAt } : {}),
      ...(input.upstreamVersions ? { upstreamVersions: input.upstreamVersions } : {}),
      reproduce,
    };
    writeFileAtomic(receiptPath, `${JSON.stringify(receiptDoc, null, 2)}\n`, "复跑证据包");
    out.receipt = receiptPath;
    out.rerunEvidence = {
      ...report.rerunEvidence,
      receipt: receiptPath,
      reproduce,
    };
  }

  if (args.json) process.stdout.write(`${JSON.stringify(out, null, 2)}\n`);
  else process.stdout.write(renderRerunText(out));
}

try {
  await run(process.argv.slice(2));
} catch (err) {
  const jsonMode = process.argv.includes("--json");
  const usage =
    err instanceof UsageError ||
    (!(err instanceof VerdictRerunError) && !(err instanceof CommitmentLedgerError) && err?.code === "USAGE");
  process.exitCode = usage ? 2 : 1;
  const code = err?.code ?? (usage ? "USAGE" : "VERDICT_RERUN_REJECTED");
  const message = String(err?.message ?? err);
  if (jsonMode) {
    const error = { code, message };
    for (const key of [
      "verdictId",
      "commitmentId",
      "mismatches",
      "frozenCriterionVersions",
      "currentCriterionVersions",
    ]) {
      if (err?.[key] !== undefined) error[key] = err[key];
    }
    process.stderr.write(`${JSON.stringify({ ok: false, error })}\n`);
  } else {
    process.stderr.write(`verdict-rerun: ${usage ? "" : "拒绝复跑："}${message}\n`);
  }
}