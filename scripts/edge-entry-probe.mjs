#!/usr/bin/env node
// edge-entry-probe — 公网入口多活判据（edge-entry-multi-live 1.1.4）
//
// 判据（docs/runbooks/edge-failover.md 与 specs/edge-entry-redundancy）：
// - 域名 A 记录 < 2 个 → 入口单点，判红（即使当前 200）；
// - 每个地址各自 curl --resolve 结果必须是 200；000=入口不可达（entry-unreachable），
//   502/503/504=后端问题（backend），其他码=other；
// - 缺 dig / 用法错 → exit 2（区别于判红 exit 1）。
//
// 用法：node scripts/edge-entry-probe.mjs <domain> [--json]
// 可注入 `probeDomain({domain, runDns, runCurl})` 做单测，不访问网络。
import { execFileSync } from "node:child_process";
import process from "node:process";
import { fileURLToPath } from "node:url";

export function parseDnsAddresses(text) {
  return String(text ?? "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => /^\d{1,3}(?:\.\d{1,3}){3}$/.test(line));
}

export function classifyHttpCode(code) {
  const n = Number(code);
  if (n === 200) return "ok";
  if (n === 0) return "entry-unreachable"; // curl 000
  if (n === 502 || n === 503 || n === 504) return "backend";
  return "other";
}

export function evaluateEntry({ domain, addresses, responses }) {
  const ips = Array.from(new Set(addresses || []));
  const lines = [];
  const problems = [];
  if (ips.length < 2) {
    problems.push({ kind: "single-entry", message: `入口单点：${domain} A 记录只有 ${ips.length} 个（${ips.join(", ") || "无"}）` });
    lines.push(`✗ ${domain}: ${problems[0].message}`);
  }
  for (const ip of ips) {
    const code = String(responses?.[ip] ?? "000");
    const cls = classifyHttpCode(code);
    const mark = cls === "ok" ? "✓" : "✗";
    const detail = cls === "ok" ? "200 ok" : `${code} (${cls})`;
    lines.push(`${mark} ${domain} @${ip}: ${detail}`);
    if (cls !== "ok") problems.push({ kind: cls, ip, code, message: `${domain} @${ip} -> ${code} (${cls})` });
  }
  return { ok: problems.length === 0, domain, addresses: ips, problems, lines };
}

function runDig(domain) {
  return execFileSync("dig", ["+short", domain, "A"], { encoding: "utf8", timeout: 10000 });
}

function runCurl(domain, ip) {
  const out = execFileSync(
    "curl",
    ["-s", "-o", "/dev/null", "-w", "%{http_code}", "--max-time", "8", "--resolve", `${domain}:443:${ip}`, `https://${domain}/`],
    { encoding: "utf8", timeout: 15000 },
  );
  return out.trim() || "000";
}

export function probeDomain(domain, { runDns = runDig, runCurl: curl = runCurl } = {}) {
  const addresses = Array.from(new Set(parseDnsAddresses(runDns(domain))));
  const responses = {};
  for (const ip of addresses) {
    try {
      responses[ip] = curl(domain, ip);
    } catch {
      responses[ip] = "000";
    }
  }
  return evaluateEntry({ domain, addresses, responses });
}

function main(argv) {
  const args = argv.filter((a) => !a.startsWith("--"));
  const json = argv.includes("--json");
  if (args.length !== 1) {
    console.error("usage: node scripts/edge-entry-probe.mjs <domain> [--json]");
    return 2;
  }
  if (!/^[A-Za-z0-9.-]+$/.test(args[0])) {
    console.error(`edge-entry-probe: 非法域名 ${args[0]}`);
    return 2;
  }
  let result;
  try {
    result = probeDomain(args[0]);
  } catch (e) {
    console.error(`edge-entry-probe: 无法执行 dig/curl: ${e.message}`);
    return 2;
  }
  if (json) console.log(JSON.stringify(result, null, 2));
  else for (const line of result.lines) console.log(line);
  return result.ok ? 0 : 1;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  process.exitCode = main(process.argv.slice(2));
}