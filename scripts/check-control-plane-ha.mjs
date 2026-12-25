#!/usr/bin/env node
// check-control-plane-ha — cheap 集群控制面 HA 与 MCP registry 去单点判据
// (openspec/changes/ops-controlplane-not-single-point tasks 1.1)
//
// 三种模式：
//   --nodes <k8s nodes json> --etcd <etcdctl member list txt>
//   --live [--kubeconfig ~/.kube/config] [--context cheap]
//   --manifests <mcp-registry/prod dir> --caddy <Caddyfile>
//
// exit 0 = 达标；exit 1 = 判红并点名缺口；exit 2 = 用法/输入错误。
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

export function countControlPlaneNodes(nodesJson) {
  const data = typeof nodesJson === "string" ? JSON.parse(nodesJson) : nodesJson;
  const items = Array.isArray(data) ? data : (data?.items ?? []);
  return items.filter((n) => {
    const labels = n?.metadata?.labels ?? {};
    return Object.prototype.hasOwnProperty.call(labels, "node-role.kubernetes.io/control-plane");
  }).length;
}

export function countEtcdMembers(etcdText) {
  return String(etcdText ?? "")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !/^member id\b/i.test(l)).length;
}

export function evaluateQuorum({ controlPlaneNodes, etcdMembers }) {
  const gaps = [];
  if (controlPlaneNodes < 3) gaps.push(`control-plane-nodes=${controlPlaneNodes} < 3`);
  if (etcdMembers < 3) gaps.push(`etcd-members=${etcdMembers} < 3`);
  return { ok: gaps.length === 0, controlPlaneNodes, etcdMembers, gaps };
}

function parseKubeconfig(file, contextName) {
  const text = fs.readFileSync(file, "utf8");
  const lines = text.split(/\r?\n/);
  const strip = (v) => String(v ?? "").trim().replace(/^["']|["']$/g, "");
  function sectionItems(section) {
    const start = lines.findIndex((l) => new RegExp(`^${section}:\s*$`).test(l));
    if (start < 0) return [];
    const blocks = [];
    let cur = null;
    for (let i = start + 1; i < lines.length; i++) {
      const line = lines[i];
      if (/^- /.test(line)) {
        cur = [line];
        blocks.push(cur);
      } else if (/^\S/.test(line)) {
        break;
      } else if (cur) {
        cur.push(line);
      }
    }
    return blocks.map((block) => {
      const item = {};
      const first = block[0].match(/^- ([\w-]+):\s*(.*)$/);
      if (first && first[1] !== "cluster" && first[1] !== "context" && first[1] !== "user") {
        if (first[1] === "name") item.__name = strip(first[2]);
        else item[first[1]] = strip(first[2]);
      }
      for (const raw of block.slice(1)) {
        const m = raw.match(/^(\s*)([\w-]+):\s*(.*)$/);
        if (!m) continue;
        const indent = m[1].length;
        const key = m[2];
        if (key === "name" && indent <= 2) item.__name = strip(m[3]);
        else if (["cluster", "user", "server", "insecure-skip-tls-verify", "certificate-authority-data", "client-certificate-data", "client-key-data"].includes(key)) item[key] = strip(m[3]);
      }
      return item;
    });
  }
  const ctxList = sectionItems("contexts");
  const current = lines.find((l) => /^current-context:/.test(l))?.split(":")[1]?.trim();
  const ctx = ctxList.find((c) => c.__name === contextName) ?? ctxList.find((c) => c.__name === current);
  if (!ctx) throw new Error(`context not found: ${contextName}`);
  const cluster = sectionItems("clusters").find((c) => c.__name === (ctx.cluster || ctx.__name));
  const user = sectionItems("users").find((u) => u.__name === ctx.user);
  if (!cluster || !user) throw new Error("kubeconfig cluster/user not found");
  return { server: cluster.server, insecure: cluster["insecure-skip-tls-verify"] === "true", caData: cluster["certificate-authority-data"], certData: user["client-certificate-data"], keyData: user["client-key-data"] };
}

export function liveNodesFromKubeconfig({ kubeconfig, context }) {
  const cfg = parseKubeconfig(kubeconfig, context);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cp-ha-"));
  const args = ["-sS", "-k", "--max-time", "20"];
  try {
    if (cfg.certData) {
      const cert = path.join(tmp, "client.crt");
      const key = path.join(tmp, "client.key");
      fs.writeFileSync(cert, Buffer.from(cfg.certData, "base64"), { mode: 0o600 });
      fs.writeFileSync(key, Buffer.from(cfg.keyData, "base64"), { mode: 0o600 });
      args.push("--cert", cert, "--key", key);
    }
    if (!cfg.insecure && cfg.caData) {
      const ca = path.join(tmp, "ca.crt");
      fs.writeFileSync(ca, Buffer.from(cfg.caData, "base64"));
      args.splice(2, 0, "--cacert", ca);
    }
    args.push(`${cfg.server.replace(/\/$/, "")}/api/v1/nodes`);
    return execFileSync("curl", args, { encoding: "utf8", timeout: 25000 });
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

function uncommentedLines(text) {
  return text.split(/\r?\n/).filter((l) => !l.trim().startsWith("#"));
}

function firstNumber(lines, re) {
  for (const l of lines) {
    const m = l.match(re);
    if (m) return Number(m[1]);
  }
  return null;
}

export function checkManifests(dir, caddyFile) {
  const problems = [];
  const components = ["registry", "auth-server", "mcpgw"];
  const files = Object.fromEntries(
    components.map((c) => [c, path.join(dir, `${c}.yaml`)]),
  );
  for (const comp of components) {
    const file = files[comp];
    if (!fs.existsSync(file)) {
      problems.push(`${comp}: manifest missing (${file})`);
      continue;
    }
    const lines = uncommentedLines(fs.readFileSync(file, "utf8"));
    const replicas = firstNumber(lines, /^\s*replicas:\s*(\d+)\s*$/);
    const hostNetwork = lines.some((l) => /^\s*hostNetwork:\s*true\s*$/.test(l));
    const nodeSelectorHost = lines.some((l) => /^\s*kubernetes\.io\/hostname:\s*\S+/.test(l));
    if (replicas === null || replicas < 2) problems.push(`${comp}: replicas=${replicas ?? "unset"} < 2`);
    if (hostNetwork) problems.push(`${comp}: hostNetwork: true`);
    if (nodeSelectorHost) problems.push(`${comp}: single-node nodeSelector kubernetes.io/hostname`);
    if (!lines.some((l) => /podAntiAffinity/.test(l))) problems.push(`${comp}: missing podAntiAffinity`);
    const hasService = lines.some((l) => /^kind:\s*Service\s*$/.test(l))
      || (fs.existsSync(path.join(dir, "registry-services.yaml"))
        && fs.readFileSync(path.join(dir, "registry-services.yaml"), "utf8").includes(`name: ${comp}`));
    if (!hasService) problems.push(`${comp}: missing Service`);
  }
  const caddyText = fs.existsSync(caddyFile) ? fs.readFileSync(caddyFile, "utf8") : "";
  if (!caddyText) {
    problems.push(`caddy: missing ${caddyFile}`);
  } else {
    const block = extractCaddyBlock(caddyText, /http:\/\/mcp\.finddatatech\.cloud:8080\s*\{/);
    if (!block) {
      problems.push("caddy: mcp site block not found");
    } else {
      const directives = [];
      let cur = null;
      for (const raw of uncommentedLines(block)) {
        const m = raw.match(/^\s*reverse_proxy\s+(.+)$/);
        if (m) {
          const tokens = m[1].split(/\s+/).filter((t) => t && t !== "{");
          cur = { upstreams: tokens.filter((t) => /:\d+$/.test(t)), hasHealth: false };
          directives.push(cur);
        } else if (cur && /\bhealth_uri\b/.test(raw)) {
          cur.hasHealth = true;
        }
      }
      const multi = directives.find((d) => d.upstreams.length >= 2 && d.hasHealth);
      if (!multi) {
        const max = Math.max(0, ...directives.map((d) => d.upstreams.length));
        problems.push(`caddy: mcp reverse_proxy upstreams=${max} (need >=2 with health_uri)`);
      }
    }
  }
  return { ok: problems.length === 0, problems };
}

function extractCaddyBlock(text, startRe) {
  const lines = text.split(/\r?\n/);
  let start = -1;
  for (let i = 0; i < lines.length; i++) {
    if (startRe.test(lines[i])) { start = i; break; }
  }
  if (start < 0) return null;
  const block = [];
  let depth = 0;
  let opened = false;
  for (let i = start; i < lines.length; i++) {
    const line = lines[i];
    if (line.trim().startsWith("#")) { block.push(line); continue; }
    for (const ch of line) {
      if (ch === "{") { depth++; opened = true; }
      if (ch === "}") depth--;
    }
    block.push(line);
    if (opened && depth <= 0) break;
  }
  return block.join("\n");
}

export function runCli(argv = process.argv.slice(2)) {
  const arg = (name) => {
    const i = argv.indexOf(name);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const has = (name) => argv.includes(name);
  if (has("--nodes") && has("--etcd")) {
    const res = evaluateQuorum({
      controlPlaneNodes: countControlPlaneNodes(fs.readFileSync(arg("--nodes"), "utf8")),
      etcdMembers: countEtcdMembers(fs.readFileSync(arg("--etcd"), "utf8")),
    });
    if (res.ok) {
      console.log(`control-plane HA: OK — control-plane-nodes=${res.controlPlaneNodes}, etcd-members=${res.etcdMembers}`);
      return 0;
    }
    console.log(`control-plane HA: FAIL — ${res.gaps.join("; ")}`);
    return 1;
  }
  if (has("--live")) {
    const kubeconfig = arg("--kubeconfig") || path.join(os.homedir(), ".kube", "config");
    const context = arg("--context") || "cheap";
    try {
      const json = liveNodesFromKubeconfig({ kubeconfig, context });
      const n = countControlPlaneNodes(json);
      if (n >= 3) {
        console.log(`control-plane HA live: OK — control-plane-nodes=${n}`);
        return 0;
      }
      console.log(`control-plane HA live: FAIL — control-plane-nodes=${n} < 3`);
      return 1;
    } catch (err) {
      console.error(`control-plane HA live: ERROR — ${err.message}`);
      return 2;
    }
  }
  if (has("--manifests") && has("--caddy")) {
    const res = checkManifests(arg("--manifests"), arg("--caddy"));
    if (res.ok) {
      console.log("mcp registry manifests: OK — registry/auth-server/mcpgw HA and caddy upstreams>=2 with health_uri");
      return 0;
    }
    console.log(`mcp registry manifests: FAIL — ${res.problems.join("; ")}`);
    return 1;
  }
  console.error("usage: check-control-plane-ha.mjs (--nodes <json> --etcd <txt> | --live [--kubeconfig f --context c] | --manifests <dir> --caddy <file>)");
  return 2;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  process.exit(runCli());
}