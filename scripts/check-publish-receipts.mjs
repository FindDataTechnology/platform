#!/usr/bin/env node
// check-publish-receipts — 发布回执审计（openspec: content-publish-receipts / S-cp-publish-receipts）。
//
//   node scripts/check-publish-receipts.mjs --manifest <publish-manifest.json>   # 审清单里的发布结果
//   node scripts/check-publish-receipts.mjs <receipts.json>                      # 审回执数组或 {receipts:[...]}
//   可选 --json
//
// 判据：
//   · 回执缺平台/账号/标题/提交时间/封面/作品标识任一项 → 不完整回执（点名缺哪几项）；
//   · 声称已发布却只见到发布成功页（或无平台侧可见证据）→ 判红并记为待复核。
// 退出码：0 = 全部完整且已发布声明有平台侧可见证据；1 = 有发现；2 = 用法/读盘错误。

import fs from "node:fs";
import { auditReceipts, collectManifestReceipts } from "../lib/content-publish-receipt.js";

function parseArgs(argv) {
  const out = { manifest: null, receipts: null, json: false };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "--manifest") {
      out.manifest = argv[i + 1] ?? null;
      i += 1;
    } else if (a === "--json") out.json = true;
    else if (a === "-h" || a === "--help") out.help = true;
    else if (!a.startsWith("--") && !out.receipts) out.receipts = a;
  }
  return out;
}

function readJson(file) {
  let text;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch (err) {
    throw Object.assign(new Error(`读不到文件：${file}（${err.code ?? err.message}）`), { code: "RECEIPTS_FILE_MISSING" });
  }
  try {
    return JSON.parse(text);
  } catch (err) {
    throw Object.assign(new Error(`不是合法 JSON：${file}（${err.message}）`), { code: "RECEIPTS_FILE_INVALID" });
  }
}

function printReport(result) {
  const lines = [];
  lines.push(`${result.schema}  result=${String(result.verdict).toUpperCase()}`);
  lines.push(
    `total=${result.total} published=${result.published_count} pending=${result.pending.length} incomplete=${result.incomplete.length} unverified=${result.unverified.length}`,
  );
  for (const inc of result.incomplete) {
    lines.push(`[incomplete] #${inc.index} ${inc.source ?? "-"}  ${inc.title ?? "-"}  缺: ${inc.missing_labels.join("、")}`);
  }
  for (const u of result.unverified) {
    lines.push(`[unverified] #${u.index} ${u.source ?? "-"}  ${u.title ?? "-"}  status=${u.status}  原因: ${u.reason}`);
  }
  return lines.join("\n");
}

const args = parseArgs(process.argv.slice(2));
if (args.help || (!args.manifest && !args.receipts)) {
  process.stderr.write(
    "用法: node scripts/check-publish-receipts.mjs --manifest <publish-manifest.json> | <receipts.json> [--json]\n",
  );
  process.exit(args.help ? 0 : 2);
}

try {
  let receipts;
  if (args.manifest) {
    receipts = collectManifestReceipts(readJson(args.manifest));
  } else {
    const data = readJson(args.receipts);
    receipts = Array.isArray(data) ? data : Array.isArray(data?.receipts) ? data.receipts : null;
  }
  if (!receipts) {
    process.stderr.write("check-publish-receipts: RECEIPTS_INPUT_INVALID — 输入既不是数组也不是 {receipts:[...]}\n");
    process.exit(2);
  }
  const result = auditReceipts(receipts);
  process.stdout.write(args.json ? `${JSON.stringify(result, null, 2)}\n` : `${printReport(result)}\n`);
  process.exit(result.verdict === "pass" ? 0 : 1);
} catch (err) {
  process.stderr.write(`check-publish-receipts: ${err.code ?? "ERROR"} — ${err.message}\n`);
  process.exit(2);
}
