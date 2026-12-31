#!/usr/bin/env node
// instantiate-promo-topic — 宣传模板实例化（openspec: content-template-instantiation / S-cp-template-instantiation）。
//
//   node scripts/instantiate-promo-topic.mjs --manifest <template-manifest.json> --topic <topic.json> \
//        [--out <plan.json>] [--json]
//
// 判据：
//   · 模板库 + 新主题槽位数据 → 产出 T01–T05 五个模板 + 3:4 / 16:9 两档封面，时长与比例符合清单；
//   · 槽位缺必填字段 → 明确报出缺哪个槽位/字段并中止，不写 --out（不产出半成品）。
// 退出码：0 = 实例化成功；1 = 槽位缺失/清单或计划不合法；2 = 用法/读盘错误。

import fs from "node:fs";
import path from "node:path";
import { instantiatePromoTopic } from "../lib/promo-template-instantiate.js";

function parseArgs(argv) {
  const out = { manifest: null, topic: null, outFile: null, json: false };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "--manifest") {
      out.manifest = argv[i + 1] ?? null;
      i += 1;
    } else if (a === "--topic") {
      out.topic = argv[i + 1] ?? null;
      i += 1;
    } else if (a === "--out") {
      out.outFile = argv[i + 1] ?? null;
      i += 1;
    } else if (a === "--json") out.json = true;
    else if (a === "-h" || a === "--help") out.help = true;
  }
  return out;
}

function readJson(file, label) {
  let text;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch (err) {
    throw Object.assign(new Error(`${label}读不到：${file}（${err.code ?? err.message}）`), { code: "TEMPLATE_FILE_MISSING" });
  }
  try {
    return JSON.parse(text);
  } catch (err) {
    throw Object.assign(new Error(`${label}不是合法 JSON：${file}（${err.message}）`), { code: "TEMPLATE_FILE_INVALID" });
  }
}

function printPlan(plan) {
  const lines = [];
  lines.push(`${plan.schema}  topic=${plan.topic.id}  templates=${plan.summary.templates}  covers=${plan.summary.covers}`);
  for (const a of plan.artifacts) {
    lines.push(`  [${a.template_id}] ${a.name ?? ""}  duration=${a.duration_sec}s  ratios=${a.aspect_ratios.join(" / ")}  kind=${a.kind}`);
  }
  for (const c of plan.covers) {
    lines.push(`  [${c.id}] ${c.aspect_ratio} ${c.pixels}  「${c.title}」`);
  }
  return lines.join("\n");
}

const args = parseArgs(process.argv.slice(2));
if (args.help || !args.manifest || !args.topic) {
  process.stderr.write(
    "用法: node scripts/instantiate-promo-topic.mjs --manifest <template-manifest.json> --topic <topic.json> [--out <plan.json>] [--json]\n",
  );
  process.exit(args.help ? 0 : 2);
}

try {
  const manifest = readJson(args.manifest, "模板库清单");
  const topic = readJson(args.topic, "主题槽位数据");
  const plan = instantiatePromoTopic({ manifest, topic });
  if (args.outFile) {
    // 只有实例化成功才写盘；先写临时文件再原子改名，避免半成品。
    fs.mkdirSync(path.dirname(path.resolve(args.outFile)), { recursive: true });
    const tmp = `${args.outFile}.tmp-${process.pid}`;
    fs.writeFileSync(tmp, `${JSON.stringify(plan, null, 2)}\n`);
    fs.renameSync(tmp, args.outFile);
  }
  process.stdout.write(args.json ? `${JSON.stringify(plan, null, 2)}\n` : `${printPlan(plan)}\n`);
  process.exit(0);
} catch (err) {
  const code = err.code ?? "ERROR";
  if (args.json && err.details) {
    process.stderr.write(`${JSON.stringify({ code, message: err.message, details: err.details })}\n`);
  } else {
    process.stderr.write(`instantiate-promo-topic: ${code} — ${err.message}\n`);
  }
  process.exit(err.status && err.status >= 400 && err.status < 500 ? 1 : code.startsWith("TEMPLATE_FILE") ? 2 : 1);
}
