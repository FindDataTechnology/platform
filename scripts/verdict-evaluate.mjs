#!/usr/bin/env node
// ── verdict-evaluate: 按冻结判据求值裁决（非执行者视角）CLI（career us-a-verdict-evaluate）──
//
// 用法：
//   node scripts/verdict-evaluate.mjs evaluate --ledger <file> --commitment <cm-id> --input <file|->
//                                               [--now <iso>] [--trigger deadline|declared-done]
//                                               [--verdict-by <id>] [--executor <id>] [--declared-by <id>]
//                                               [--expires-at <iso>] [--register] [--out <file>] [--json]
//
// evaluate: 从承诺登记账读承诺与冻结判据（commitment.criteria / criteriaVersion，不用后来升版的判据），
//           按输入 observations 逐条求值 → 每条判据 pass/fail/undecidable + 证据引用；
//           执行者自评不计入（剔除到 excludedEvidence）；无法判定带缺失清单 missing[]。
//           observation 可带 dataFile（外部判据数据 JSON）：读不到/解析失败 → 该项 undecidable，
//           缺失清单点名缺什么（criterion:<名>:data-unreadable(<路径>): <错误>）。
//           默认只求值不写账本；--register 把裁决登记进 commitment-ledger（v-* 内容寻址幂等）。
//
// 规则全在 lib/verdict-evaluate.js（纯函数）；本脚本只做参数解析、读 dataFile、读写 JSON 与打印。
// 默认账本：--ledger 取 COMMITMENT_LEDGER_FILE 或 ~/.career/commitment-ledger.json。
// 退出码：0 = 求值完成（三态均可）；1 = 拒绝求值（未触发/执行者即裁决者/字段非法）；2 = 用法或 IO 错误。
import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import process from "node:process";

import { CommitmentLedgerError, emptyLedger, normalizeLedger } from "../lib/commitment-ledger.js";
import { VerdictEvaluateError, evaluateAndRegister } from "../lib/verdict-evaluate.js";

const USAGE = `用法: node scripts/verdict-evaluate.mjs evaluate [选项] [--json]
命令:
  evaluate  按冻结判据逐条求值并产出三态裁决
            必填: --ledger <file> --commitment <cm-id> --input <file|->
            选项: --now <iso>  --trigger deadline|declared-done  --declared-by <id>
                  --verdict-by <id>  --executor <id>  --expires-at <iso>
                  --register（登记裁决 v-* 进账本）  --out <file>
通用: --json
退出码: 0 = 求值完成；1 = 拒绝求值；2 = 用法或 IO 错误
`;

const COMMANDS = new Set(["evaluate"]);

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
    ledger: null,
    commitment: null,
    input: null,
    out: null,
    now: null,
    trigger: null,
    verdictBy: null,
    executor: null,
    declaredBy: null,
    expiresAt: null,
    register: false,
    json: false,
    help: false,
  };
  const valueFlags = new Map([
    ["--ledger", "ledger"],
    ["--commitment", "commitment"],
    ["--input", "input"],
    ["--out", "out"],
    ["--now", "now"],
    ["--trigger", "trigger"],
    ["--verdict-by", "verdictBy"],
    ["--executor", "executor"],
    ["--declared-by", "declaredBy"],
    ["--expires-at", "expiresAt"],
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
    if (tok === "--register") {
      args.register = true;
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
      if (value === undefined || value === "") throw new UsageError(`${name} 缺少值`);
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

/** 读取 observations[].dataFile：读不到/解析失败 → 标 dataUnreadable（供内核判 undecidable）。 */
function resolveObservations(payload, inputFile) {
  const baseDir = inputFile === "-" ? process.cwd() : path.dirname(path.resolve(inputFile));
  const rawList = payload.observations;
  if (rawList === undefined || rawList === null) return [];
  if (!Array.isArray(rawList)) throw new UsageError("observations 必须是数组");
  return rawList.map((obs, i) => {
    if (!obs || typeof obs !== "object" || Array.isArray(obs)) {
      throw new UsageError(`observations[${i}] 必须是对象`);
    }
    const df = obs.dataFile ?? obs.data_file;
    if (df === undefined || df === null || df === "") return obs;
    const dataPath = path.resolve(baseDir, String(df));
    let raw;
    try {
      raw = readFileSync(dataPath, "utf8");
    } catch (err) {
      const detail = err?.code ? `${err.code}: ${err.message}` : String(err?.message ?? err);
      return { ...obs, dataUnreadable: true, dataPath, error: detail };
    }
    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch (err) {
      return { ...obs, dataUnreadable: true, dataPath, error: `invalid JSON: ${err?.message ?? err}` };
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return { ...obs, dataUnreadable: true, dataPath, error: "data file must be a JSON object" };
    }
    return { ...obs, ...parsed, dataPath };
  });
}

function renderText(out) {
  const lines = [];
  lines.push(
    `verdict-evaluate: 承诺 ${out.commitmentId}  trigger=${out.trigger}  now=${out.evaluatedAt}`,
  );
  lines.push(`  verdictBy=${out.verdictBy}  executor=${out.executor}  expiresAt=${out.expiresAt}`);
  lines.push(`  state: ${out.state}  criterionVersions: ${JSON.stringify(out.criterionVersions)}`);
  for (const c of out.criteria) {
    const refs = c.evidence.length > 0 ? `  evidence: ${c.evidence.map((e) => e.ref).join(", ")}` : "";
    const missing = c.missing.length > 0 ? `  missing: ${c.missing.join(", ")}` : "";
    const excluded =
      c.excludedEvidence.length > 0
        ? `  excluded: ${c.excludedEvidence.length}（执行者自评/无效证据不计入）`
        : "";
    lines.push(`  - ${c.criterion}@${c.version} → ${c.state}${refs}${missing}${excluded}`);
  }
  if (out.registered) {
    lines.push(
      `  registered: ${out.registered.id}${out.registered.added ? "（新增）" : "（已存在，同内容幂等返回原记录）"}`,
    );
  }
  return `${lines.join("\n")}\n`;
}

function runEvaluate(args) {
  if (!args.ledger) throw new UsageError("evaluate 需要 --ledger <file>");
  if (!args.input) throw new UsageError("evaluate 需要 --input <file|->");
  const ledgerFile = path.resolve(args.ledger);
  const payload = readJsonInput(args.input, "求值输入");
  const commitmentId = args.commitment ?? payload.commitmentId ?? payload.commitment_id;
  if (!commitmentId) throw new UsageError("evaluate 需要 --commitment <cm-id>（或输入里的 commitmentId）");

  const observations = resolveObservations(payload, args.input);
  const input = {
    commitmentId,
    trigger: args.trigger ?? payload.trigger,
    declaredBy: args.declaredBy ?? payload.declaredBy ?? payload.declared_by,
    verdictBy: args.verdictBy ?? payload.verdictBy ?? payload.verdict_by,
    executor: args.executor ?? payload.executor,
    now: args.now ?? payload.now,
    expiresAt: args.expiresAt ?? payload.expiresAt ?? payload.expires_at,
    observations,
  };

  const ledger = loadLedger(ledgerFile);
  const res = evaluateAndRegister(ledger, input);
  if (args.register && res.added) writeJsonAtomic(ledgerFile, res.ledger);

  const output = { command: "evaluate", ...res.evaluation };
  if (args.register) {
    output.registered = {
      id: res.record.id,
      added: res.added,
      state: res.record.state,
      decidedAt: res.record.decidedAt,
      expiresAt: res.record.expiresAt,
      criterionVersions: res.record.criterionVersions,
    };
  }
  if (args.out) writeJsonAtomic(path.resolve(args.out), output);
  if (args.json) process.stdout.write(`${JSON.stringify(output)}\n`);
  else process.stdout.write(renderText(output));
}

function run(argv) {
  const args = parseArgs(argv);
  if (args.help) {
    process.stdout.write(USAGE);
    return;
  }
  if (args.command === null) throw new UsageError("缺少命令");
  if (!COMMANDS.has(args.command)) throw new UsageError(`未知命令: ${args.command}`);
  runEvaluate(args);
}

try {
  run(process.argv.slice(2));
} catch (err) {
  const jsonMode = process.argv.includes("--json");
  const usage = err instanceof UsageError;
  process.exitCode = usage ? 2 : 1;
  const code =
    err?.code ?? (err instanceof VerdictEvaluateError ? "VERDICT_EVALUATE_REJECTED" : usage ? "USAGE" : "REJECTED");
  const message = String(err?.message ?? err);
  if (jsonMode) {
    process.stderr.write(`${JSON.stringify({ ok: false, error: { code, message } })}\n`);
  } else {
    process.stderr.write(`verdict-evaluate: ${usage ? "" : "拒绝："}${message}\n`);
  }
}