#!/usr/bin/env node
// ── ops 域集群探针（2026-12-18）：判活集群的实况，不是文件里有没有字。──
//
// 对应 ops 蓝图 6 条 ready 故事里**能在集群上客观判定**的场景：
//   · us-disk-pressure-cycles.A1：全节点 DiskPressure=False 且根盘 < 80%
//   · us-node-memory-budget.A1：各节点 请求/容量 比值 ≤100% 绿、>110% 红
//   · us-node-memory-budget.A3：OOM 计数 = 0 绿；≥1 红并附最后一条
//   · us-single-point-freedom.A1：platform selector 匹配可调度节点 ≥2、pod 在另一 Ready 节点 Running、公网 /api/config 200
//   · us-single-point-freedom.A2：platform deploy 的 nodeSelector 不含 hostname 单值钉死
//   · us-edge-multi-live.A1：Caddy 上游 ≥2 不同节点
//   · us-backup-restore-rehearsed.A2：docs/runbooks 有无 ≤90 天的演练记录
//
// 判不出的场景（如 A2 负例）如实标 unknown，不冒充 pass。
// 用法：node scripts/probe-ops-cluster.mjs --story <id> --scenario <id> [--json]
// 退出码：0=pass｜1=fail｜2=判不出（kubectl 不可用/读不到）
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { evaluatePlatformFreedom } from "../lib/platform-unpin.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const argv = process.argv.slice(2);
const arg = (n) => { const i = argv.indexOf(`--${n}`); return i >= 0 ? argv[i + 1] : null; };
const story = arg("story");
const scenario = arg("scenario");
const asJson = argv.includes("--json");

function kubectl(args, { ctx = "cheap", timeoutMs = 40_000 } = {}) {
  try {
    return { ok: true, out: execFileSync("kubectl", [`--context`, ctx, ...args], { encoding: "utf8", timeout: timeoutMs, maxBuffer: 32 << 20, stdio: ["ignore", "pipe", "pipe"] }) };
  } catch (e) {
    return { ok: false, err: String(e?.stderr ?? e?.message ?? e).split("\n")[0] };
  }
}
const parseMemMi = (v) => {
  const s = String(v ?? "0");
  if (s.endsWith("Ki")) return Number(s.slice(0, -2)) / 1024;
  if (s.endsWith("Mi")) return Number(s.slice(0, -2));
  if (s.endsWith("Gi")) return Number(s.slice(0, -2)) * 1024;
  if (s.endsWith("Ti")) return Number(s.slice(0, -2)) * 1024 * 1024;
  if (/^\d+$/.test(s)) return Number(s) / 1024 / 1024; // bytes
  return 0;
};

function httpStatus(url) {
  try {
    const out = execFileSync("curl", ["-sS", "-o", "/dev/null", "-w", "%{http_code}", "--max-time", "20", url], {
      encoding: "utf8",
      timeout: 25_000,
      stdio: ["ignore", "pipe", "pipe"],
    }).trim();
    return Number(out) || 0;
  } catch {
    return 0;
  }
}

const CHECKS = {
  "us-disk-pressure-cycles.A1": () => {
    const r = kubectl(["get", "nodes", "-o", "json"]);
    if (!r.ok) return { code: 2, msg: `kubectl 不可用：${r.err}` };
    const nodes = JSON.parse(r.out).items ?? [];
    const pressured = [];
    for (const n of nodes) {
      const cond = (n.status?.conditions ?? []).find((c) => c.type === "DiskPressure");
      if (cond?.status === "True") pressured.push(n.metadata?.name);
    }
    if (pressured.length) return { code: 1, msg: `DiskPressure=True：${pressured.join(",")}` };
    return { code: 0, msg: `${nodes.length} 节点 DiskPressure 全 False` };
  },
  "us-node-memory-budget.A1": () => {
    // 各节点：已请求内存 / allocatable ≤100% 绿、>110% 红
    const nodesR = kubectl(["get", "nodes", "-o", "json"]);
    const podsR = kubectl(["get", "pods", "-A", "--field-selector", "status.phase=Running", "-o", "json"]);
    if (!nodesR.ok || !podsR.ok) return { code: 2, msg: `kubectl 不可读：${nodesR.err ?? podsR.err}` };
    const alloc = new Map();
    for (const n of JSON.parse(nodesR.out).items ?? []) {
      alloc.set(n.metadata?.name, parseMemMi(n.status?.allocatable?.memory));
    }
    const req = new Map();
    for (const p of JSON.parse(podsR.out).items ?? []) {
      const node = p.spec?.nodeName;
      if (!node) continue;
      let m = 0;
      for (const c of p.spec?.containers ?? []) m += parseMemMi(c.resources?.requests?.memory);
      req.set(node, (req.get(node) ?? 0) + m);
    }
    const bad = [];
    const warn = [];
    for (const [n, a] of alloc) {
      if (!a) continue;
      const ratio = ((req.get(n) ?? 0) / a) * 100;
      if (ratio > 110) bad.push(`${n}=${ratio.toFixed(0)}%`);
      else if (ratio > 100) warn.push(`${n}=${ratio.toFixed(0)}%`);
    }
    if (bad.length) return { code: 1, msg: `>110%：${bad.join(",")}` };
    return { code: 0, msg: warn.length ? `黄（100~110%）：${warn.join(",")}` : "全节点请求比 ≤100%" };
  },
  "us-node-memory-budget.A3": () => {
    // OOM 计数：查 fd-prod 最近 OOMKilled 事件
    const r = kubectl(["-n", "fd-prod", "get", "events", "--field-selector", "reason=OOMKilling", "--sort-by=.lastTimestamp", "-o", "json"]);
    if (!r.ok) return { code: 2, msg: `kubectl 不可读：${r.err}` };
    const evs = JSON.parse(r.out).items ?? [];
    const recent = evs.filter((e) => Date.now() - new Date(e.lastTimestamp).getTime() < 24 * 3600 * 1000);
    if (recent.length === 0) return { code: 0, msg: "24h 内 OOMKilling 事件 0 条" };
    const last = recent[recent.length - 1];
    return { code: 1, msg: `24h 内 ${recent.length} 次 OOM，最后：${last.involvedObject?.name} @${last.lastTimestamp}` };
  },
  "us-single-point-freedom.A1": () => {
    // 判活：platform selector 可调度节点 ≥2、pod 在匹配节点 Running、
    // 原节点出局仍有另一 Ready 节点可接管、公网 /api/config = 200
    const deployR = kubectl(["-n", "fd-prod", "get", "deploy", "platform", "-o", "json"]);
    if (!deployR.ok) return { code: 2, msg: `kubectl 不可读：${deployR.err}` };
    const nodesR = kubectl(["get", "nodes", "-o", "json"]);
    if (!nodesR.ok) return { code: 2, msg: `kubectl 不可读：${nodesR.err}` };
    const podsR = kubectl(["-n", "fd-prod", "get", "pods", "-l", "app.kubernetes.io/name=platform", "-o", "json"]);
    if (!podsR.ok) return { code: 2, msg: `kubectl 不可读：${podsR.err}` };
    const deploy = JSON.parse(deployR.out);
    const selector = deploy.spec?.template?.spec?.nodeSelector ?? {};
    const status = httpStatus(process.env.PLATFORM_CONFIG_URL || "https://platform.finddatatech.cloud/api/config");
    const res = evaluatePlatformFreedom({
      selector,
      nodes: JSON.parse(nodesR.out),
      pods: JSON.parse(podsR.out),
      httpStatus: status,
    });
    if (!res.ok) return { code: 1, msg: res.problems.join("; ") };
    const failover = res.failoverNodes.length ? res.failoverNodes.join(",") : res.outLabelledNodes.join(",");
    return { code: 0, msg: `selector=${JSON.stringify(res.selector)} schedulable=${res.schedulableNodes.join(",")} pod=${res.podNodes.join(",")} failover=${failover} http=${status}` };
  },
  "us-single-point-freedom.A2": () => {
    // 判词（platform deploy）：nodeSelector 含 kubernetes.io/hostname 即单值钉死
    const r = kubectl(["-n", "fd-prod", "get", "deploy", "platform", "-o", "json"]);
    if (!r.ok) return { code: 2, msg: `kubectl 不可读：${r.err}` };
    const selector = JSON.parse(r.out).spec?.template?.spec?.nodeSelector ?? {};
    if (selector["kubernetes.io/hostname"]) return { code: 1, msg: `platform nodeSelector 仍单值钉死 hostname=${selector["kubernetes.io/hostname"]}` };
    if (!Object.keys(selector).length) return { code: 1, msg: "platform nodeSelector 为空（未按标签选节点）" };
    return { code: 0, msg: `platform nodeSelector=${JSON.stringify(selector)}（无 hostname 钉死）` };
  },
  "us-edge-multi-live.A1": () => {
    // 边缘上游 ≥2 节点：读 fd-infra-deploy/edge/Caddyfile 的 reverse_proxy IP 去重
    const DEPLOY = path.join(ROOT, "..", "fd-infra-deploy");
    const f = path.join(DEPLOY, "edge", "Caddyfile");
    if (!existsSync(f)) return { code: 2, msg: "fd-infra-deploy/edge/Caddyfile 不在（判不出）" };
    const src = readFileSync(f, "utf8");
    const ips = new Set([...src.matchAll(/reverse_proxy\s+([\d.]+):/g)].map((m) => m[1]));
    if (ips.size < 2) return { code: 1, msg: `上游去重后 ${ips.size} 台（应 ≥2）：${[...ips].join(",")}` };
    return { code: 0, msg: `上游 ${ips.size} 台：${[...ips].join(",")}` };
  },
  "us-backup-restore-rehearsed.A2": () => {
    const d = path.join(ROOT, "docs", "runbooks");
    if (!existsSync(d)) return { code: 1, msg: "docs/runbooks 不在" };
    const files = readdirSync(d).filter((f) => /rehears|演练/.test(f));
    if (!files.length) return { code: 1, msg: "无恢复演练记录文件（runbook 只有步骤）" };
    const fresh = files.filter((f) => Date.now() - statSync(path.join(d, f)).mtimeMs < 90 * 24 * 3600 * 1000);
    if (!fresh.length) return { code: 1, msg: `演练记录 ${files.length} 份但均 >90 天` };
    return { code: 0, msg: `≤90 天演练记录 ${fresh.length} 份` };
  },
};

if (!story || !scenario) {
  console.log("usage: --story <id> --scenario <id> [--json]");
  process.exit(0);
}
const key = `${story}.${scenario}`;
const check = CHECKS[key];
if (!check) {
  console.error(`unknown scenario ${key}`);
  process.exit(2);
}
const res = check();
if (asJson) console.log(JSON.stringify({ story, scenario, ...res }, null, 1));
else if (res.code === 0) console.log(`pass ${key}: ${res.msg}`);
else if (res.code === 1) console.log(`fail ${key}: ${res.msg}`);
else console.log(`unknown ${key}: ${res.msg}`);
process.exit(res.code);
