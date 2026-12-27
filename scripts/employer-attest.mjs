#!/usr/bin/env node
// ── employer-attest: 雇主事实三源核验 CLI（career us-a-employer-attestation）──
//
// 用法：
//   node scripts/employer-attest.mjs attest --subject <信用代码|企业法律全称> [选项]
//
// 三源（工商 / 裁判文书 / 省级工资）各自输出：status（ok | empty | unavailable）、
// source（工具来源）、queriedAt（查询时间）；劳动争议按案由+年份分组列出；
// 薪资两口径 urban_unit / urban_on_post 分列，不合并、不估算。
//
// 适配器（--adapters <file>，ESM 模块，可用 EMPLOYER_ATTEST_ADAPTERS）：
//   export async function business(ctx) { ... }   // fd-find-data-business-mcp/ia35_company_search
//   export async function judgments(ctx) { ... }  // fd-find-data-business-mcp/wenshu_search
//   export async function wages(ctx) { ... }      // fd-find-data-business-mcp/province_wage_read
//   ctx = { anchor, subject, province, year, judgmentQuery }
//   返回原始结果对象/数组；零命中返回 [] / { items: [] } / null；
//   源不可用返回 { unavailable: true, reason } 或直接抛错。
//   未配置适配器的源一律标 unavailable 并给出降级路径，绝不以估算数据填充。
//
// 选项：
//   --province <省>   省级行政区（省级工资源必需，如 北京市 / 广东省；缺省则 wages 标 unavailable）
//   --year <YYYY>     工资口径年份（默认当前年）
//   --now <iso>       固定查询时间（测试/复跑用，默认当前时间）
//   --out <file>      将完整 JSON 报告原子写入文件（留证）
//   --json            输出 JSON 报告
//
// 退出码：0 = 已产出核验报告（可含 degraded 源）；2 = 用法 / 主体锚 / 适配器加载 / IO 错误。
import { mkdirSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";

import { EmployerAttestationError, WAGE_CALIBERS, attestEmployer } from "../lib/employer-attestation.js";

const USAGE = `用法: node scripts/employer-attest.mjs attest --subject <信用代码|企业法律全称> [选项]
选项:
  --province <省>     省级行政区（如 北京市 / 广东省；缺省则 wages 标 unavailable + 降级路径）
  --year <YYYY>       工资口径年份（默认当前年）
  --adapters <file>   三源适配器 ESM 模块（export business/judgments/wages）
  --now <iso>         固定查询时间（默认当前时间）
  --out <file>        原子写入完整 JSON 报告
  --json              输出 JSON 报告
退出码: 0 = 已产出报告（可含 degraded）；2 = 用法/主体锚/适配器/IO 错误
`;

class UsageError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

function parseArgs(argv) {
  const args = {
    command: null,
    subject: null,
    province: null,
    year: null,
    adapters: null,
    now: null,
    out: null,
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
    const named = ["--subject", "--province", "--year", "--adapters", "--now", "--out"];
    const name = named.find((flag) => tok === flag || tok.startsWith(`${flag}=`));
    if (name) {
      const { value, next } = takeValue(tok, i);
      i = next;
      if (!value) throw new UsageError("USAGE", `${name} 缺少值`);
      args[name.slice(2)] = value;
      continue;
    }
    if (tok.startsWith("--")) throw new UsageError("USAGE", `未知参数: ${tok}`);
    if (args.command === null) args.command = tok;
    else throw new UsageError("USAGE", `多余参数: ${tok}`);
  }
  return args;
}

async function loadAdapters(file) {
  if (!file) return {};
  const resolved = path.resolve(file);
  let mod;
  try {
    mod = await import(pathToFileURL(resolved).href);
  } catch (err) {
    throw new UsageError("ADAPTERS_LOAD", `适配器模块加载失败 ${resolved}：${err?.message ?? err}`);
  }
  const base = mod.default && typeof mod.default === "object" ? mod.default : {};
  const pickAdapter = (key) => (typeof mod[key] === "function" ? mod[key] : base[key]);
  return {
    business: pickAdapter("business"),
    judgments: pickAdapter("judgments"),
    wages: pickAdapter("wages"),
  };
}

function statusLabel(source) {
  if (source.status === "ok") return source.label || "命中";
  if (source.status === "empty") return source.label || "未查到";
  return source.label || `通道不可用：${source.reason}`;
}

function renderText(report) {
  const lines = [];
  const anchorKind = report.anchor.kind === "credit_code" ? "统一社会信用代码" : "企业法律全称";
  lines.push(`employer-attest: 雇主核验（主体锚 ${report.subject} · ${anchorKind}）`);
  lines.push(`查询时间: ${report.queriedAt}  省份: ${report.province ?? "未提供"}  年份: ${report.year}`);
  lines.push(
    `状态: ${report.degraded ? `degraded（unavailable: ${report.unavailable.join(", ")}）` : "三源均已返回"}`,
  );

  const business = report.sources.business;
  lines.push(
    `[工商] ${statusLabel(business)} · 来源 ${business.source} · 查询时间 ${business.queriedAt}`,
  );
  if (business.status === "unavailable") {
    for (const item of business.fallback) lines.push(`  降级路径: ${item}`);
  } else if (business.records.length === 0) {
    lines.push(`  ${business.note}`);
  } else {
    for (const record of business.records) {
      const parts = [record.name, record.creditCode, record.registrationStatus && `登记状态 ${record.registrationStatus}`];
      if (record.legalRepresentative) parts.push(`法定代表人 ${record.legalRepresentative}`);
      if (record.registeredCapital) parts.push(`注册资本 ${record.registeredCapital}`);
      if (record.foundedAt) parts.push(`成立日期 ${record.foundedAt}`);
      lines.push(`  - ${parts.filter(Boolean).join(" | ")}`);
    }
    lines.push(`  ${business.note}`);
  }

  const judgments = report.sources.judgments;
  lines.push(
    `[裁判文书] ${statusLabel(judgments)} · 来源 ${judgments.source} · 查询时间 ${judgments.queriedAt}`,
  );
  if (judgments.status === "unavailable") {
    for (const item of judgments.fallback) lines.push(`  降级路径: ${item}`);
  } else {
    lines.push(`  ${judgments.note}`);
    for (const group of judgments.laborDisputes) {
      lines.push(`  ${group.cause} · ${group.year ?? "年份未知"} · ${group.count} 条`);
      for (const item of group.cases) {
        const label = item.caseNo || item.title || "(无案号)";
        const suffix = [item.court, item.decidedAt].filter(Boolean).join(" · ");
        lines.push(`    - ${label}${suffix ? `（${suffix}）` : ""}`);
      }
    }
  }

  const wages = report.sources.wages;
  lines.push(`[省级工资] ${statusLabel(wages)} · 来源 ${wages.source} · 查询时间 ${wages.queriedAt}`);
  if (wages.status === "unavailable") {
    for (const item of wages.fallback) lines.push(`  降级路径: ${item}`);
  }
  for (const key of Object.keys(WAGE_CALIBERS)) {
    const caliber = wages.calibers[key];
    const value = caliber.value === null ? caliber.note || "未查到" : `${caliber.value} ${caliber.unit}`;
    lines.push(`  ${key}（${caliber.label}）: ${value}`);
  }
  lines.push(`  ${wages.note}`);

  lines.push("局限:");
  for (const item of report.limitations) lines.push(`  - ${item}`);
  lines.push(`纪律: ${report.zeroHitDiscipline}`);
  return `${lines.join("\n")}\n`;
}

function writeJsonAtomic(file, report) {
  const resolved = path.resolve(file);
  mkdirSync(path.dirname(resolved), { recursive: true });
  const tmp = `${resolved}.tmp-${process.pid}`;
  writeFileSync(tmp, `${JSON.stringify(report, null, 2)}\n`, "utf8");
  renameSync(tmp, resolved);
  return resolved;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    process.stdout.write(USAGE);
    return 0;
  }
  if (args.command !== "attest") {
    throw new UsageError("USAGE", `未知子命令: ${args.command ?? "(空)"}（只支持 attest）`);
  }
  if (!args.subject) throw new UsageError("USAGE", "缺少 --subject <信用代码|企业法律全称>");
  const adaptersPath = args.adapters || process.env.EMPLOYER_ATTEST_ADAPTERS || null;
  const adapters = await loadAdapters(adaptersPath);
  const report = await attestEmployer(
    {
      subject: args.subject,
      province: args.province || process.env.EMPLOYER_ATTEST_PROVINCE || "",
      year: args.year ?? undefined,
    },
    { adapters, now: args.now ?? undefined },
  );
  if (args.out) {
    report.out = path.resolve(args.out);
    writeJsonAtomic(report.out, report);
  }
  if (args.json) {
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  } else {
    process.stdout.write(renderText(report));
  }
  return 0;
}

try {
  process.exitCode = await main();
} catch (err) {
  const jsonMode = process.argv.includes("--json");
  const usage = err instanceof UsageError || err instanceof EmployerAttestationError;
  process.exitCode = usage ? 2 : 1;
  const code = err?.code ?? (usage ? "USAGE" : "ATTEST_FAILED");
  const message = String(err?.message ?? err);
  if (jsonMode) {
    process.stderr.write(`${JSON.stringify({ ok: false, error: { code, message } })}\n`);
  } else {
    process.stderr.write(`employer-attest: ${message}\n`);
  }
}