#!/usr/bin/env node
// ── 萬星词元 · 统一只读自检 CLI（v0.7）──────────────────────────────────────
//
// 读取 FACET 只读快照 /api/infra/ciyuan/summary 的 details.doctor，并核对本仓
// packs/ciyuan/manifest.json 的版本、技能与只读 MCP 工具声明。不执行写操作，
// 不读取 .env 内容，不输出任何密钥。
//
// 退出码：0 = 全部通过或有非阻断提示（warn）；1 = 存在失败项（fail）；
//         2 = CLI 参数或读取/解析失败。

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const ROOT_DIR = path.resolve(HERE, "..");
const DEFAULT_FACET_URL = "http://127.0.0.1:3155";

const SYMBOL = { pass: "✓", warn: "!", fail: "✗", skip: "-" };
const LABEL = { pass: "通过", warn: "提示", fail: "失败", skip: "跳过" };
const OVERALL_LABEL = { ok: "通过", warn: "提示", fail: "失败" };

export function parseArgs(argv = process.argv.slice(2), env = process.env) {
  const out = {
    facetUrl: String(env.FACET_URL || DEFAULT_FACET_URL).replace(/\/+$/, ""),
    token: String(env.FACET_TOKEN || "").trim(),
    json: false,
    timeoutMs: 8000,
    help: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--json") out.json = true;
    else if (arg === "--help" || arg === "-h") out.help = true;
    else if (arg === "--facet-url") out.facetUrl = String(argv[++i] || "").replace(/\/+$/, "");
    else if (arg === "--token") out.token = String(argv[++i] || "").trim();
    else if (arg === "--timeout") {
      const n = Number(argv[++i]);
      if (Number.isFinite(n) && n > 0) out.timeoutMs = n;
    } else throw new Error(`unknown argument: ${arg}`);
  }
  if (!out.facetUrl) throw new Error("--facet-url is empty");
  return out;
}

function countChecks(checks) {
  const count = (status) => checks.filter((c) => c.status === status).length;
  return { total: checks.length, pass: count("pass"), warn: count("warn"), fail: count("fail"), skip: count("skip") };
}

function combineStatus(summary) {
  return summary.fail > 0 ? "fail" : summary.warn > 0 ? "warn" : "ok";
}

function readPackCheck({ rootDir = ROOT_DIR, layer = null } = {}) {
  const manifestPath = path.join(rootDir, "packs", "ciyuan", "manifest.json");
  if (!fs.existsSync(manifestPath)) {
    return {
      check: { id: "pack_manifest", label: "词元 Pack 自检", status: "skip", detail: `未找到 ${manifestPath}`, fix: null },
      pack: null,
    };
  }
  let manifest;
  try {
    manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  } catch (err) {
    return {
      check: { id: "pack_manifest", label: "词元 Pack 自检", status: "fail", detail: `manifest 无法解析：${err.message}`, fix: "修复 packs/ciyuan/manifest.json JSON 语法" },
      pack: null,
    };
  }
  const allowTools = Array.isArray(manifest?.mcpServers?.[0]?.allowTools) ? manifest.mcpServers[0].allowTools : [];
  const skills = Array.isArray(manifest.skills) ? manifest.skills.map((s) => s?.name).filter(Boolean) : [];
  const dashboardHtml = manifest?.dashboards?.[0]?.files?.["web/index.html"] || "";
  const pack = {
    id: manifest.id || "ciyuan",
    version: manifest.version || null,
    skills,
    toolCount: allowTools.length,
    allowTools,
    dashboardVersioned: dashboardHtml.includes("Pack " + (manifest.version || "")),
  };
  const issues = [];
  if (pack.id !== "ciyuan") issues.push(`id 应为 ciyuan（当前 ${pack.id}）`);
  if (!pack.version) issues.push("缺少 version");
  if (!skills.includes("ciyuan-admin")) issues.push("缺少 ciyuan-admin 技能");
  if (!skills.includes("ciyuan-local-deploy")) issues.push("缺少 ciyuan-local-deploy 技能");
  if (!allowTools.includes("ciyuan_get_runtime_status")) issues.push("allowTools 缺少 ciyuan_get_runtime_status");
  if (!allowTools.includes("ciyuan_get_doctor")) issues.push("allowTools 缺少 ciyuan_get_doctor");
  if (dashboardHtml && !pack.dashboardVersioned) issues.push(`内嵌看板未标记 Pack ${pack.version}`);
  if (!dashboardHtml) issues.push("内嵌看板缺少 web/index.html");

  let status = issues.length ? "fail" : "pass";
  let detail = `${pack.id} v${pack.version || "?"} · ${skills.length} 个技能 · ${allowTools.length} 个只读工具`;

  const boundTools = (layer?.details?.mcpBinding?.tools || []).map((t) => t?.name).filter(Boolean);
  if (status === "pass" && boundTools.length) {
    const missing = allowTools.filter((name) => !boundTools.includes(name));
    if (missing.length) {
      status = "warn";
      detail += ` · 快照绑定缺少 ${missing.join(", ")}（重启/刷新 FACET 内置 Pack 后复核）`;
    }
  }
  return {
    check: {
      id: "pack_manifest",
      label: "词元 Pack 自检",
      status,
      detail,
      fix: issues.length ? issues.join("；") : null,
    },
    pack,
  };
}

export async function collectDoctorReport({
  facetUrl = DEFAULT_FACET_URL,
  token = "",
  timeoutMs = 8000,
  fetchImpl = null,
  rootDir = ROOT_DIR,
} = {}) {
  const base = String(facetUrl || "").trim().replace(/\/+$/, "");
  if (!base) throw new Error("FACET URL 为空");
  const doFetch = fetchImpl ?? fetch;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let res;
  try {
    const headers = { accept: "application/json" };
    if (token) headers.authorization = `Bearer ${token}`;
    res = await doFetch(`${base}/api/infra/ciyuan/summary`, { headers, signal: controller.signal });
  } catch (err) {
    throw new Error(`读取 FACET 快照失败（${base}）：${err?.message || err}`);
  } finally {
    clearTimeout(timer);
  }
  if (!res.ok) throw new Error(`GET /api/infra/ciyuan/summary HTTP ${res.status}`);
  let body;
  try {
    body = await res.json();
  } catch {
    throw new Error("FACET 快照返回非 JSON");
  }
  const layer = body?.layer;
  if (!body?.ok || !layer) throw new Error("FACET 快照格式异常：缺少 layer");
  const doctor = layer.details?.doctor;
  if (!doctor || !Array.isArray(doctor.checks)) {
    throw new Error("快照未携带 details.doctor；请确认 FACET 已升级到包含词元 v0.7 的版本");
  }
  const { check: packCheck, pack } = readPackCheck({ rootDir, layer });
  const checks = [...doctor.checks, packCheck];
  const summary = countChecks(checks);
  return {
    facetUrl: base,
    generatedAt: body.generatedAt || null,
    layerStatus: layer.status || "unknown",
    pack,
    doctor: {
      status: combineStatus(summary),
      checkedAt: doctor.checkedAt ?? layer.details?.checkedAt ?? null,
      summary,
      checks,
    },
    gaps: Array.isArray(layer.gaps) ? layer.gaps : [],
  };
}

export function formatReport(report) {
  const d = report.doctor;
  const lines = [];
  lines.push(`萬星词元 · 统一自检（${report.facetUrl}）`);
  lines.push(
    `整体：${OVERALL_LABEL[d.status] || d.status}（${d.status}）· ${d.summary.pass} pass · ${d.summary.warn} warn · ${d.summary.fail} fail · ${d.summary.skip} skip` +
      (report.pack?.version ? ` · Pack ${report.pack.version}` : "") +
      ` · Layer ${report.layerStatus}`,
  );
  lines.push("");
  for (const check of d.checks) {
    const sym = SYMBOL[check.status] || "?";
    lines.push(`${sym} [${LABEL[check.status] || check.status}] ${check.label} — ${check.detail}`);
    if (check.fix && check.status !== "pass" && check.status !== "skip") {
      lines.push(`   ↳ 修复：${check.fix}`);
    }
  }
  if (d.checkedAt) lines.push("", `检查时间：${d.checkedAt}`);
  return lines.join("\n");
}

export async function runCli(argv = process.argv.slice(2), io = {}) {
  const stdout = io.stdout || ((s) => process.stdout.write(s + "\n"));
  const stderr = io.stderr || ((s) => process.stderr.write(s + "\n"));
  let args;
  try {
    args = parseArgs(argv, io.env || process.env);
  } catch (err) {
    stderr(`ciyuan-doctor: ${err.message}`);
    return 2;
  }
  if (args.help) {
    stdout(
      [
        "用法：node scripts/ciyuan-doctor.mjs [--facet-url URL] [--token TOKEN] [--timeout MS] [--json]",
        "只读自检萬星词元：健康探针、管理只读面、MCP 绑定与双通道、本地部署 recipe、缺口与 Pack 声明。",
        "退出码：0=通过/提示，1=存在失败项，2=参数或读取失败。",
      ].join("\n"),
    );
    return 0;
  }
  let report;
  try {
    report = await collectDoctorReport({
      facetUrl: args.facetUrl,
      token: args.token,
      timeoutMs: args.timeoutMs,
      fetchImpl: io.fetchImpl || null,
      rootDir: io.rootDir || ROOT_DIR,
    });
  } catch (err) {
    stderr(`ciyuan-doctor: ${err.message}`);
    return 2;
  }
  if (args.json) stdout(JSON.stringify(report, null, 2));
  else stdout(formatReport(report));
  return report.doctor.status === "fail" ? 1 : 0;
}

const launchedDirectly = (() => {
  try {
    return Boolean(process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href);
  } catch {
    return false;
  }
})();

if (launchedDirectly) {
  const code = await runCli();
  process.exit(code);
}