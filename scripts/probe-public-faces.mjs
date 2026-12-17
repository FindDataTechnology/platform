#!/usr/bin/env node
// ── 公网面探针：全域名可达性 + 关键 pod 重启次数（2026-12-16 机制化）──
//
// 病（今日实测）：paper 5xx 持续 39 小时（pod 270 次重启）、cms 的容器从未启动、
// ops-console ImagePullBackOff 16 小时——三个 5xx 无一个被现有探针发现。
// cluster-health runbook 覆盖了节点层，但缺「公网域名 5xx」与「pod 重启次数」
// 这两个面。
//
// 本探针做两件事：
//   1. 从 fd-infra-deploy/edge/Caddyfile 提取全部公网域名，逐个 GET，非
//      2xx/3xx/401/403 记为异常（401/403 是正常的鉴权门，不算故障）；
//   2. 列出 fd-prod 里重启次数 > 阈值的 pod（缺省 5），这些是「在崩但还活着」。
//
// 用法：node scripts/probe-public-faces.mjs [--json] [--restarts 5]
// 退出码：0=全绿｜1=有异常｜2=判不出
import { execFileSync } from "node:child_process";
import { readFileSync, existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const argv = process.argv.slice(2);
const asJson = argv.includes("--json");
const ri = argv.indexOf("--restarts");
const RESTART_THRESHOLD = ri >= 0 ? Number(argv[ri + 1]) : 5;
const CADDY = process.env.FD_CADDYFILE || path.resolve(ROOT, "../fd-infra-deploy/edge/Caddyfile");

const sh = (cmd, args, opts = {}) => {
  try {
    return execFileSync(cmd, args, { encoding: "utf8", timeout: opts.timeout ?? 30_000, stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch { return null; }
};

// 1. 域名可达性（并行，8 秒超时）
let domains = [];
if (existsSync(CADDY)) {
  const text = readFileSync(CADDY, "utf8");
  domains = [...new Set([...text.matchAll(/[a-z0-9.-]+\.finddatatech\.cloud/g)].map((m) => m[0]))].sort();
}
if (domains.length === 0) {
  console.error(`probe-public-faces: Caddyfile 里没有域名（${CADDY}）— 判不出`);
  process.exit(2);
}
const OK = (c) => c.startsWith("2") || c.startsWith("3") || c === "401" || c === "403";
// 具名预期（2026-12-16 逐个核实）：这些域名不在「服务健康」的语义里，永远不判红。
// 新条目必须带理由——没有理由的放行等于把探针变恒绿。
const EXPECTED = new Map([
  ["bastion.finddatatech.cloud", "跳板机根路径无 handler（404 是正常）"],
  ["jenkins.finddatatech.cloud", "已退役（410 Gone）"],
  ["dl.finddatatech.cloud", "DNS 未解析：已废弃的下载子域"],
  ["hook.finddatatech.cloud", "DNS 未解析：已废弃的 webhook 子域"],
  ["meet.finddatatech.cloud", "DNS 未解析：已废弃的会议子域"],
  ["law-api.finddatatech.cloud", "根路径无 handler（API 只在 /v1/* 下）"],
]);
const checkDomain = async (d) => {
  try {
    const r = await fetch(`https://${d}/`, { method: "GET", redirect: "manual", signal: AbortSignal.timeout(8000) });
    return { domain: d, code: String(r.status), ok: OK(String(r.status)) };
  } catch {
    return { domain: d, code: "000", ok: false };
  }
};
const faceResults = await Promise.all(domains.map(checkDomain));
const faceBad = faceResults.filter((r) => !r.ok && !EXPECTED.has(r.domain));
const faceExpected = faceResults.filter((r) => !r.ok && EXPECTED.has(r.domain));

// 2. pod 重启次数
const raw = sh("kubectl", ["--context", "cheap", "-n", "fd-prod", "get", "pods",
  "-o", "jsonpath={range .items[*]}{.metadata.name}{\"|\"}{.status.containerStatuses[*].restartCount}{\"\\n\"}{end}"], { timeout: 40_000 });
const restarting = [];
if (raw) {
  for (const line of raw.split("\n")) {
    const [name, counts] = line.split("|");
    if (!name || !counts) continue;
    const max = Math.max(...counts.split(" ").map(Number).filter(Number.isFinite), 0);
    if (max > RESTART_THRESHOLD) restarting.push({ pod: name, restarts: max });
  }
}

if (asJson) {
  console.log(JSON.stringify({ domains: domains.length, facesBad: faceBad, facesExpected: faceExpected, restarting }, null, 1));
  process.exit(faceBad.length || restarting.length ? 1 : 0);
}
console.log(`probe-public-faces: 公网 ${domains.length} 域，异常 ${faceBad.length}（另 ${faceExpected.length} 个具名预期）；fd-prod pod 重启>${RESTART_THRESHOLD} 的 ${restarting.length} 个`);
for (const r of faceBad) console.log(`  ✗ https://${r.domain}/ → ${r.code}`);
for (const r of restarting) console.log(`  ↻ ${r.pod} 重启 ${r.restarts} 次`);
process.exit(faceBad.length || restarting.length ? 1 : 0);
