#!/usr/bin/env node
// ── bid-review: 招聘方审议价书与试作并结构化拍板 CLI（career us-h-recruiter-decide-bid）──
//
// 用法：
//   node scripts/bid-review.mjs card    --bid <file> --ledger <file> [--fulfillments <file>] [--now <iso>] [--out <file>] [--json]
//   node scripts/bid-review.mjs decide  (--bid <file> --ledger <file> [--fulfillments <file>] | --card <card.json>)
//                                       --decision accept|reject|need_more_info --by <招聘方> [--note <text>]
//                                       [--store <file>] [--now <iso>] [--out <file>] [--json]
//   node scripts/bid-review.mjs read    --store <file> [--commitment <id>] [--card <id>] [--json]
//
// card    : 读竞价书 bid（承诺 id + 判据版本 + 竞价/试作结果/证据/引用的历史履约记录）、
//           承诺登记账（在险额/期限/冻结判据）与可选试作履约记录，生成一张审阅卡：
//           展示 承诺 id + 判据版本 + 可复跑证据 + 在险额与期限 + 三形作答（接受/拒绝/需补充）；
//           引用的过期裁决/陈旧履约记录标 stale + staleReasons 并记入 staleCitations，
//           卡片记阻断项（canAccept=false）。
// decide  : 招聘方以三形（accept 接受 / reject 拒绝 / need_more_info 需补充）拍板并留痕；
//           其余口头/自由文本（如「行吧」）→ INVALID_DECISION 拒收不落账；
//           卡片有阻断项或陈旧引用时 accept 被拒（STALE_ACCEPTANCE_BLOCKED / ACCEPT_BLOCKED），
//           reject / need_more_info 可落账；同内容重复提交幂等（added=false）。
// read    : 读拍板留痕账（按承诺/卡片过滤 + 三形计数）。
//
// 默认：--ledger 取 COMMITMENT_LEDGER_FILE 或 ~/.career/commitment-ledger.json；
//       --store 取 BID_DECISIONS_FILE 或 ~/.career/bid-decisions.json。
// 退出码：0 = 成功；1 = 拒绝（三形非法/接受被阻断/卡片或账本校验失败）；2 = 用法或 IO 错误。
import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import process from "node:process";

import {
  BidReviewError,
  buildReviewCard,
  emptyDecisionStore,
  normalizeDecisionStore,
  readDecisionView,
  recordBidDecision,
} from "../lib/bid-review.js";

const USAGE = `用法: node scripts/bid-review.mjs <命令> [选项] [--json]
命令:
  card    生成招聘方审阅卡（承诺 id+判据版本+可复跑证据+在险额与期限+三形） --bid <file> --ledger <file> [--fulfillments <file>] [--out <file>]
  decide  以三形拍板并留痕（accept|reject|need_more_info；口头文本不算数）   (--bid <file> --ledger <file> [--fulfillments <file>] | --card <file>) --decision <形> --by <招聘方> [--note <text>] [--store <file>] [--out <file>]
  read    读拍板留痕账（按承诺/卡片过滤 + 三形计数）                          --store <file> [--commitment <id>] [--card <id>]
通用: --now <iso>  --out <file>  --json
退出码: 0 = 成功；1 = 拒绝（三形非法/接受被阻断/校验失败）；2 = 用法或 IO 错误
三形: accept=接受  reject=拒绝  need_more_info=需补充
`;

const COMMANDS = new Set(["card", "decide", "read"]);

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
    bid: null,
    ledger: null,
    fulfillments: null,
    card: null,
    decision: null,
    by: null,
    note: null,
    store: null,
    commitment: null,
    now: null,
    out: null,
    json: false,
    help: false,
  };
  const valueFlags = new Map([
    ["--bid", "bid"],
    ["--ledger", "ledger"],
    ["--fulfillments", "fulfillments"],
    ["--card", "card"],
    ["--decision", "decision"],
    ["--by", "by"],
    ["--note", "note"],
    ["--store", "store"],
    ["--commitment", "commitment"],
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

function defaultStorePath() {
  if (process.env.BID_DECISIONS_FILE) return path.resolve(process.env.BID_DECISIONS_FILE);
  return path.join(homedir(), ".career", "bid-decisions.json");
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

function loadStore(file) {
  if (!existsSync(file)) return emptyDecisionStore();
  const doc = readJsonFile(file, "拍板留痕账");
  try {
    return normalizeDecisionStore(doc);
  } catch (err) {
    if (err instanceof BidReviewError) throw new UsageError(err.message, err.code);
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

function formatCardText(card) {
  const lines = [
    `bid-review: 审阅卡 ${card.id}`,
    `  承诺 ${card.commitmentId} · 判据版本 ${card.criteriaVersionLabel}`,
    `  在险额 ${card.atRisk} · 期限 ${card.deadline}`,
  ];
  if (card.candidate) lines.push(`  候选方 ${card.candidate}${card.bid?.amount !== undefined ? ` · 竞价 ${card.bid.amount}${card.bid.currency ? ` ${card.bid.currency}` : ""}` : ""}`);
  lines.push(
    `  试作 ${card.trial.present ? `${card.trial.status}${card.trial.stale ? " [stale]" : ""}` : "缺"} · 可复跑证据 ${card.usableEvidenceCount}/${card.evidence.length} 条可用`,
  );
  if (card.staleCitations.length > 0) {
    lines.push(`  陈旧引用（不可作为接受依据）:`);
    for (const s of card.staleCitations) {
      lines.push(`    - ${s.kind} ${s.id}: ${(s.staleReasons ?? []).join(", ")}`);
    }
  }
  if (card.blockers.length > 0) {
    lines.push(`  阻断项: ${card.blockers.map((b) => `${b.code}（${b.message}）`).join("；")}`);
  }
  lines.push(
    `  canAccept=${card.canAccept} · 三形作答: ${card.answers.map((a) => `${a}(${card.answerLabels[a]})`).join(" | ")}`,
  );
  return `${lines.join("\n")}\n`;
}

function formatDecideText(report) {
  const rec = report.record;
  return (
    [
      `bid-review: 拍板 ${rec.id} · 卡片 ${rec.cardId} · ${rec.decision}（${rec.answerLabel}）by ${rec.by}${report.added ? "" : "（同内容幂等，返回原记录）"}`,
      `  承诺 ${rec.commitmentId} · 判据版本 ${JSON.stringify(rec.criteriaVersion)} · 在险额 ${rec.atRisk} · 期限 ${rec.deadline}`,
    ].join("\n") + "\n"
  );
}

function formatReadText(view) {
  const lines = [
    `bid-review: 拍板留痕 · 共 ${view.counts.decisions} 条（接受 ${view.counts.accept} / 拒绝 ${view.counts.reject} / 需补充 ${view.counts.need_more_info}）`,
  ];
  for (const d of view.decisions) {
    lines.push(`  ${d.id} 卡片 ${d.cardId} 承诺 ${d.commitmentId} → ${d.decision}（${d.answerLabel}）by ${d.by} @ ${d.decidedAt}${d.note ? ` · ${d.note}` : ""}`);
  }
  return `${lines.join("\n")}\n`;
}

function buildCardFromArgs(args) {
  if (!args.bid) throw new UsageError("需要 --bid <file>");
  const bid = readJsonFile(path.resolve(args.bid), "竞价书");
  const ledgerFile = args.ledger || defaultLedgerPath();
  const ledger = readJsonFile(path.resolve(ledgerFile), "承诺登记账");
  let fulfillments;
  if (args.fulfillments) {
    fulfillments = readJsonFile(path.resolve(args.fulfillments), "试作履约记录");
  }
  return buildReviewCard({ bid, ledger, fulfillments }, { now: args.now ?? undefined });
}

function runCard(args) {
  const card = buildCardFromArgs(args);
  if (args.out) writeJsonAtomic(path.resolve(args.out), card);
  printResult(card, args.json, formatCardText(card));
}

function runDecide(args) {
  let card;
  if (args.card) {
    card = readJsonFile(path.resolve(args.card), "审阅卡");
  } else {
    card = buildCardFromArgs(args);
  }
  const storeFile = path.resolve(args.store || defaultStorePath());
  const store = loadStore(storeFile);
  const res = recordBidDecision(
    store,
    card,
    {
      decision: args.decision ?? undefined,
      by: args.by ?? undefined,
      note: args.note ?? undefined,
    },
    { now: args.now ?? undefined },
  );
  if (res.added) writeJsonAtomic(storeFile, res.store);
  const report = {
    ok: true,
    command: "decide",
    store: storeFile,
    cardId: card.id,
    commitmentId: card.commitmentId,
    criteriaVersion: card.criteriaVersion,
    atRisk: card.atRisk,
    deadline: card.deadline,
    answers: card.answers,
    canAccept: card.canAccept,
    blockers: card.blockers,
    staleCitations: card.staleCitations,
    id: res.record.id,
    added: res.added,
    duplicate: !res.added,
    record: res.record,
    decision: res.record.decision,
  };
  if (args.out) writeJsonAtomic(path.resolve(args.out), report);
  printResult(report, args.json, formatDecideText(report));
}

function runRead(args) {
  const storeFile = path.resolve(args.store || defaultStorePath());
  const store = loadStore(storeFile);
  const view = readDecisionView(store, {
    commitmentId: args.commitment ?? undefined,
    cardId: args.card ?? undefined,
  });
  printResult(view, args.json, formatReadText(view));
}

function run(argv) {
  const args = parseArgs(argv);
  if (args.help) {
    process.stdout.write(USAGE);
    return;
  }
  if (args.command === null) throw new UsageError("缺少命令");
  if (!COMMANDS.has(args.command)) throw new UsageError(`未知命令: ${args.command}`);
  if (args.command === "card") runCard(args);
  else if (args.command === "decide") runDecide(args);
  else runRead(args);
}

try {
  run(process.argv.slice(2));
} catch (err) {
  const jsonMode = process.argv.includes("--json");
  const usage = err instanceof UsageError;
  process.exitCode = usage ? 2 : 1;
  const code = err?.code ?? (usage ? "USAGE" : "BID_REVIEW_REJECTED");
  const message = String(err?.message ?? err);
  if (jsonMode) {
    const error = { code, message };
    if (Array.isArray(err?.blockers)) error.blockers = err.blockers;
    if (Array.isArray(err?.staleCitations)) error.staleCitations = err.staleCitations;
    process.stderr.write(`${JSON.stringify({ ok: false, error })}\n`);
  } else {
    process.stderr.write(`bid-review: ${usage ? "" : "拒绝："}${message}\n`);
  }
}