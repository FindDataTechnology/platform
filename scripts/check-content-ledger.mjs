#!/usr/bin/env node
// check-content-ledger — 内容发布台账一致性检查（openspec: content-ledger-consistency / S-cp-single-ledger）。
//
//   node scripts/check-content-ledger.mjs --manifest <publish-manifest.json> \
//        --status <wave-c-status.json> [--status <wave-d-status.json> ...] [--json]
//
// 判据：
//   · 同一作品在状态文件与发布清单里被登记两次 → 点名该作品与两处取值，退出码非零；
//   · 一处记为已发布、另一处仍审核中/已提交 → 判红，并给出该作品最后一条回执的时间与原文。
// 退出码：0 = 一致；1 = 有发现；2 = 用法/读盘错误。

import path from "node:path";
import { formatLedgerReport, runLedgerCheck } from "../lib/content-ledger-consistency.js";

function parseArgs(argv) {
  const out = { manifest: null, status: [], json: false };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "--manifest") {
      out.manifest = argv[i + 1] ?? null;
      i += 1;
    } else if (a === "--status") {
      out.status.push(argv[i + 1] ?? "");
      i += 1;
    } else if (a === "--json") out.json = true;
    else if (a === "-h" || a === "--help") out.help = true;
  }
  return out;
}

const args = parseArgs(process.argv.slice(2));
if (args.help || !args.manifest || args.status.length === 0) {
  process.stderr.write(
    "用法: node scripts/check-content-ledger.mjs --manifest <publish-manifest.json> --status <wave-*-status.json> [--status ...] [--json]\n",
  );
  process.exit(args.help ? 0 : 2);
}

try {
  const result = runLedgerCheck({ manifestPath: args.manifest, statusPaths: args.status });
  if (args.json) {
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  } else {
    process.stdout.write(`${formatLedgerReport(result)}\n`);
  }
  process.exit(result.verdict === "pass" ? 0 : 1);
} catch (err) {
  process.stderr.write(`check-content-ledger: ${err.code ?? "ERROR"} — ${path.basename(String(err.message))}\n`);
  process.exit(2);
}
