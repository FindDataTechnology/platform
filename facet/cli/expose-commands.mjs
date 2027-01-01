// expose-commands — `facet expose …`：跨机对外入口的控制面 CLI（openspec: cross-machine-expose）。
//
// 直连本机（或 --hub 指定的）FACET 的 `/api/expose/*`：本机直连（回环）时 local
// auth provider 自动认作本机 owner，无需登录；远程 hub 走 `--cookie`（或
// FACET_EXPOSE_COOKIE）携带登录会话。`facet expose node` 在前台跑节点代理（出站
// 连边缘的 /agent），通常被 systemd/launchd 托管或直接在用户机器上跑。
import fs from "node:fs";
import path from "node:path";
import { createExposeNodeAgent, createExposeNodeAgentPool, EXPOSE_AGENT_VERSION } from "../../lib/expose-node-agent.js";
import {
  installNodeService,
  statusNodeService,
  uninstallNodeService,
  readNodeConfig,
  resolveNodeServicePaths,
} from "../../lib/expose-node-service.js";
import { abilityEndpointsPath } from "./ability-endpoints.mjs";
import { buildNodeAbilityEndpointsFile } from "../../lib/expose-ability-projection.js";

const DEFAULT_HUB = process.env.FACET_HUB_URL || process.env.FACET_URL || "http://127.0.0.1:3155";

function parseArgv(argv) {
  const flags = {};
  const pos = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith("--")) {
      const key = a.slice(2);
      const next = argv[i + 1];
      if (next !== undefined && !next.startsWith("--")) {
        flags[key] = next;
        i++;
      } else {
        flags[key] = true;
      }
    } else {
      pos.push(a);
    }
  }
  return { flags, pos };
}

function hubBase(flags) {
  return String(flags.hub || process.env.FACET_HUB_URL || DEFAULT_HUB).replace(/\/+$/, "");
}

async function api(flags, method, path, body) {
  const headers = { accept: "application/json" };
  const cookie = flags.cookie || process.env.FACET_EXPOSE_COOKIE;
  if (cookie) headers.cookie = cookie.includes("facet_auth=") ? cookie : `facet_auth=${cookie}`;
  if (body !== undefined) headers["content-type"] = "application/json";
  const res = await fetch(`${hubBase(flags)}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  let data = null;
  try {
    data = await res.json();
  } catch {
    data = null;
  }
  if (!res.ok || (data && data.ok === false)) {
    const msg = data?.error || `HTTP ${res.status}`;
    const err = new Error(msg);
    err.status = res.status;
    err.data = data;
    throw err;
  }
  return data || {};
}

function print(flags, data, human) {
  if (flags.json) {
    console.log(JSON.stringify(data, null, 2));
    return;
  }
  console.log(human(data));
}

function usage() {
  return `用法: facet expose <子命令> [选项]

跨机对外入口：把本机/某台机器上登记过的本地端口，有授权地暴露到外部地址
（<slug>.<domain>；本地默认 *.apps.localhost），默认拒绝，逐次审计。

子命令:
  status                                  总览：当前账号的机器 / 服务 / grant / 最近审计
  machine add <name>                      登记一台机器（返回一次性节点密钥 nodeToken）
  machine list | rm <id>                  列出 / 移除机器
  machine rotate <id|name>                轮换这台机器的节点密钥（返回新的一次性 nodeToken；旧密钥与旧连接立即失效）
                                          在那台机器上用新 token 重跑 facet expose node install --machine … --token … --hub …
  service add --machine <id> --name <名> --slug <slug> --upstream 127.0.0.1:8790
              --mode private|granted|public-anonymous [--path /a,/b] [--ttl 秒]
              [--ability <逻辑名>]
                                          登记一个本机端口为对外入口（slug 决定 <slug>.<domain>）；
                                          --ability 把该服务登记为能力端点（如 fd-memory / library），
                                          供同账号的执行节点投影成 ability-endpoints/1
  service list | rm <id|slug>             列出 / 移除服务
  service update <id|slug> [--mode …] [--path …] [--ttl …] [--upstream …] [--enabled true|false] [--ability <逻辑名>|none]
  endpoints sync [--config <node.json>] [--out <path>] [--dry-run]
                                          用节点凭据从 hub 拉取 ability-endpoints/1 投影并写入
                                          ~/.facet/ability-endpoints.json（0600，含本机调用头；
                                          凭据来自 --config / 默认 ~/.facet/expose/node.json / env）
  grant add <id|slug> --sub <主体> [--scope /path] [--ttl 秒] [--public-hub <url>]
                                          给指定主体签发短时访问令牌（默认 600s）；
                                          返回 hubGrantUrl = <hub>/api/expose/b/<slug><scope>?grant=…
                                          （别的机器浏览器/智能体直开，不依赖泛域名；--public-hub 指定链接里的枢纽地址）
  grant list [--service <id>] | revoke <grantId>
  audit [--limit N]                       访问审计（谁、从哪、访问哪个服务哪条路径、结果）
  auth                                    查看当前鉴权 provider / 登录状态
  auth login --email <邮箱> --password <密码> [--bootstrap-token <令牌>]
                                          本地 provider 登录，输出 facet_auth 会话 cookie
  node --machine <id> --token <nodeToken> --hub <边缘 URL> [--config <node.json>]
                                          在那台机器上运行节点代理（前台；出站连 <hub>/agent）。
                                          多边缘：--hub a,b 共享同一套凭据，或 node.json 写
                                          edges:[{edgeUrl,machineId,nodeToken}] 每个枢纽一套凭据
  node install [--machine <id> --token <nodeToken> --hub <边缘 URL>] [--label <名>] [--dry-run]
                                          装成常驻用户服务（macOS LaunchAgent / Linux systemd --user）并立即启动；
                                          配置落 ~/.facet/expose/node.json（0600，密钥只在里面）
  node status | uninstall [--purge]       查看常驻服务状态 / 卸载（--purge 连配置一起删）

全局选项: --hub <FACET 地址>（默认 ${DEFAULT_HUB}）、--cookie <facet_auth>、--json
`;
}

async function resolveServiceId(flags, ref) {
  if (!ref) throw new Error("缺少服务 id 或 slug");
  const list = (await api(flags, "GET", "/api/expose/services")).services || [];
  const hit = list.find((s) => s.id === ref || s.slug === ref);
  if (!hit) throw new Error(`找不到服务: ${ref}`);
  return hit;
}

async function runStatus(flags) {
  const s = await api(flags, "GET", "/api/expose/summary");
  print(flags, s, (d) => {
    const lines = [];
    lines.push(`账号: ${d.account}    auth: ${d.auth?.mode}（${d.auth?.source}）`);
    lines.push(`对外域名: *.${d.edge?.publicDomain}（${d.edge?.publicScheme}://）`);
    lines.push(`机器 (${d.machines.length}):`);
    for (const m of d.machines) lines.push(`  - ${m.name}  ${m.id}  ${m.online ? "● 在线" : "○ 离线"}  agent=${m.agentVersion || "-"}  lastSeen=${m.lastSeenAt ? new Date(m.lastSeenAt).toISOString() : "never"}`);
    lines.push(`服务 (${d.services.length}):`);
    for (const v of d.services) lines.push(`  - ${v.name}  ${v.url} → ${v.upstream}  mode=${v.mode}  ${v.enabled === false ? "已停用" : v.expired ? "已过期" : v.online ? "● 在线" : "○ 机器离线"}  paths=${(v.pathPrefixes || []).join(",") || "(全部)"}`);
    lines.push(`grant: 有效 ${d.grants?.active ?? 0} / 共 ${d.grants?.total ?? 0}`);
    lines.push(`最近审计 (${d.recentAudit?.length || 0}):`);
    for (const a of d.recentAudit || []) lines.push(`  ${new Date(a.ts).toISOString()}  ${a.allow ? "ALLOW" : "DENY"} ${a.status} ${a.method} ${a.path}  sub=${a.subject || "anon"}  ip=${a.ip}  reason=${a.reason || "-"}`);
    return lines.join("\n");
  });
}

async function runMachine(flags, pos) {
  const sub = pos[0] || "list";
  if (sub === "add") {
    const name = flags.name || pos[1];
    if (!name) throw new Error("用法: facet expose machine add <name>");
    const r = await api(flags, "POST", "/api/expose/machines", { name });
    const edgeForAgent = flags.edge || flags.agentHub || hubBase(flags);
    print(flags, { ...r, agentEdgeUrl: `${edgeForAgent.replace(/\/+$/, "")}/agent` }, (d) => {
      const cmd = `facet expose node --machine ${d.machine.id} --token ${d.nodeToken} --hub ${edgeForAgent}`;
      return [
        `已登记机器 ${d.machine.name}（${d.machine.id}）`,
        `一次性节点密钥（只显示这一次，配置到那台机器的节点代理里）:`,
        `  ${d.nodeToken}`,
        `在那台机器上运行节点代理:`,
        `  ${cmd}`,
      ].join("\n");
    });
    return 0;
  }
  if (sub === "list") {
    const r = await api(flags, "GET", "/api/expose/machines");
    print(flags, r, (d) => d.machines.map((m) => `${m.id}  ${m.name}  ${m.online ? "在线" : "离线"}  agent=${m.agentVersion || "-"}`).join("\n") || "(没有登记的机器)");
    return 0;
  }
  if (sub === "rm" || sub === "remove") {
    const id = pos[1] || flags.id;
    if (!id) throw new Error("用法: facet expose machine rm <id>");
    const r = await api(flags, "DELETE", `/api/expose/machines/${encodeURIComponent(id)}`);
    print(flags, r, () => `已移除机器 ${id}`);
    return 0;
  }
  if (sub === "rotate" || sub === "rotate-token") {
    const ref = pos[1] || flags.id;
    if (!ref) throw new Error("用法: facet expose machine rotate <id|name>");
    const list = (await api(flags, "GET", "/api/expose/machines")).machines || [];
    const hit = list.find((m) => m.id === ref || m.name === ref);
    if (!hit) throw new Error(`找不到机器: ${ref}`);
    const r = await api(flags, "POST", `/api/expose/machines/${encodeURIComponent(hit.id)}/rotate-token`, {});
    const hub = hubBase(flags);
    print(flags, r, (d) => [
      `已轮换机器 ${hit.name}（${hit.id}）的节点密钥；旧密钥与旧连接已立即失效（disconnected=${d.disconnected}）`,
      `新的节点密钥（只显示这一次，更新到那台机器的节点代理配置里）:`,
      `  ${d.nodeToken}`,
      `在那台机器上重跑常驻服务安装命令（更新 0600 node.json）:`,
      `  facet expose node install --machine ${d.machine.id} --token ${d.nodeToken} --hub ${hub}`,
    ].join("\n"));
    return 0;
  }
  throw new Error(`未知 machine 子命令: ${sub}`);
}

function serviceBodyFromFlags(flags) {
  const body = {};
  if (flags.name !== undefined) body.name = flags.name;
  if (flags.slug !== undefined) body.slug = flags.slug;
  if (flags.upstream !== undefined) body.upstream = flags.upstream;
  if (flags.mode !== undefined) body.mode = flags.mode;
  if (flags.path !== undefined) body.pathPrefixes = String(flags.path);
  if (flags.paths !== undefined) body.pathPrefixes = String(flags.paths);
  if (flags.ttl !== undefined) body.ttlSec = Number(flags.ttl);
  if (flags.enabled !== undefined) body.enabled = !(flags.enabled === "false" || flags.enabled === "0");
  if (flags.ability !== undefined) body.ability = flags.ability === true ? "" : String(flags.ability);
  return body;
}

async function runService(flags, pos) {
  const sub = pos[0] || "list";
  if (sub === "add") {
    const body = serviceBodyFromFlags(flags);
    let machineId = flags.machine || flags.machineId;
    if (!machineId) throw new Error("缺少 --machine <机器 id 或名称>");
    if (!/^m_[0-9a-f]+$/.test(machineId)) {
      const machines = (await api(flags, "GET", "/api/expose/machines")).machines || [];
      const m = machines.find((x) => x.name === machineId) || machines.find((x) => x.id === machineId);
      if (!m) throw new Error(`找不到机器: ${machineId}`);
      machineId = m.id;
    }
    if (!body.name) throw new Error("缺少 --name");
    if (!body.slug) throw new Error("缺少 --slug");
    if (!body.upstream) throw new Error("缺少 --upstream（形如 127.0.0.1:8790）");
    if (!body.mode) throw new Error("缺少 --mode（private / granted / public-anonymous）");
    const r = await api(flags, "POST", "/api/expose/services", { ...body, machineId });
    print(flags, r, (d) => `已登记服务 ${d.service.name}: ${d.service.url} → ${d.service.upstream}  mode=${d.service.mode}${d.service.ability ? `  ability=${d.service.ability} → ${d.service.abilityEndpoint}` : ""}  id=${d.service.id}`);
    return 0;
  }
  if (sub === "list") {
    const r = await api(flags, "GET", "/api/expose/services");
    print(flags, r, (d) => d.services.map((s) => `${s.id}  ${s.slug}  ${s.url} → ${s.upstream}  mode=${s.mode}  ${s.online ? "在线" : "离线"}  paths=${(s.pathPrefixes || []).join(",") || "(全部)"}${s.ability ? `  ability=${s.ability} (${s.abilityEndpoint})` : ""}`).join("\n") || "(没有服务)");
    return 0;
  }
  if (sub === "update") {
    const svc = await resolveServiceId(flags, pos[1] || flags.id);
    const r = await api(flags, "PATCH", `/api/expose/services/${encodeURIComponent(svc.id)}`, serviceBodyFromFlags(flags));
    print(flags, r, (d) => `已更新服务 ${d.service.id}: ${d.service.url}  mode=${d.service.mode}  enabled=${d.service.enabled}${d.service.ability ? `  ability=${d.service.ability}` : ""}`);
    return 0;
  }
  if (sub === "rm" || sub === "remove") {
    const svc = await resolveServiceId(flags, pos[1] || flags.id);
    const r = await api(flags, "DELETE", `/api/expose/services/${encodeURIComponent(svc.id)}`);
    print(flags, r, () => `已移除服务 ${svc.slug}（${svc.id}）`);
    return 0;
  }
  throw new Error(`未知 service 子命令: ${sub}`);
}

async function runGrant(flags, pos) {
  const sub = pos[0] || "list";
  if (sub === "add") {
    const svc = await resolveServiceId(flags, pos[1] || flags.service);
    const sub_ = flags.sub || flags.subject;
    if (!sub_) throw new Error("缺少 --sub <被授权主体>");
    const body = { sub: sub_ };
    if (flags.scope !== undefined) body.scopes = String(flags.scope);
    if (flags.ttl !== undefined) body.ttlSec = Number(flags.ttl);
    if (flags["public-hub"]) body.hubBaseUrl = String(flags["public-hub"]);
    const r = await api(flags, "POST", `/api/expose/services/${encodeURIComponent(svc.id)}/grants`, body);
    print(flags, r, (d) => [
      `已签发 grant ${d.grant.id} → ${svc.url}  sub=${d.grant.sub}  scope=${d.grant.scope.join(",")}  到期=${new Date(d.grant.expiresAt).toISOString()}`,
      `令牌（Authorization: Bearer … 或 ?grant=）:`,
      `  ${d.token}`,
      `一次性链接:`,
      `  ${d.grantUrl}`,
      ...(d.hubGrantUrl ? [`枢纽直连链接（别的机器浏览器/智能体可直开）:`, `  ${d.hubGrantUrl}`] : []),
    ].join("\n"));
    return 0;
  }
  if (sub === "list") {
    const q = flags.service ? `?serviceId=${encodeURIComponent(flags.service)}` : "";
    const r = await api(flags, "GET", `/api/expose/grants${q}`);
    print(flags, r, (d) => d.grants.map((g) => `${g.id}  svc=${g.serviceSlug || g.serviceId}  sub=${g.sub}  ${g.revokedAt ? "已撤销" : g.active ? "有效" : "已过期"}  到期=${new Date(g.expiresAt).toISOString()}`).join("\n") || "(没有 grant)");
    return 0;
  }
  if (sub === "revoke") {
    const id = pos[1] || flags.id;
    if (!id) throw new Error("用法: facet expose grant revoke <grantId>");
    const r = await api(flags, "POST", `/api/expose/grants/${encodeURIComponent(id)}/revoke`, {});
    print(flags, r, () => `已撤销 grant ${id}（下一请求即生效）`);
    return 0;
  }
  throw new Error(`未知 grant 子命令: ${sub}`);
}

async function runAudit(flags) {
  const q = flags.limit ? `?limit=${encodeURIComponent(flags.limit)}` : "";
  const r = await api(flags, "GET", `/api/expose/audit${q}`);
  print(flags, r, (d) => d.audit.map((a) => `${new Date(a.ts).toISOString()}  ${a.allow ? "ALLOW" : "DENY"}  ${a.status}  ${a.method} ${a.path}  svc=${a.slug}  sub=${a.subject || "anon"}  ip=${a.ip}  reason=${a.reason || "-"}  ${a.durationMs}ms`).join("\n") || "(没有审计记录)");
  return 0;
}

async function runAuth(flags, pos) {
  const sub = pos[0] || "status";
  if (sub === "login") {
    const email = flags.email;
    const password = flags.password;
    if (!email || !password) throw new Error("用法: facet expose auth login --email <邮箱> --password <密码> [--bootstrap-token <令牌>]");
    const body = { email, password };
    if (flags["bootstrap-token"]) body.bootstrapToken = flags["bootstrap-token"];
    const cookie = flags.cookie || process.env.FACET_EXPOSE_COOKIE;
    const headers = { "content-type": "application/json", accept: "application/json" };
    if (cookie) headers.cookie = cookie.includes("facet_auth=") ? cookie : `facet_auth=${cookie}`;
    const res = await fetch(`${hubBase(flags)}/api/expose/auth/local/login`, { method: "POST", headers, body: JSON.stringify(body) });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.ok) throw new Error(data.error || `HTTP ${res.status}`);
    const setCookie = res.headers.get("set-cookie") || "";
    const m = /facet_auth=([^;]+)/.exec(setCookie);
    const value = m ? m[1] : "";
    print(flags, { ok: true, user: data.user, cookie: `facet_auth=${value}` }, (d) => `已登录 ${d.user.email}；会话 cookie（设到 FACET_EXPOSE_COOKIE 供 CLI 使用）:\n  ${d.cookie}`);
    return 0;
  }
  const cfg = await api(flags, "GET", "/api/expose/auth/config");
  const me = await api(flags, "GET", "/api/expose/auth/whoami").catch(() => ({ authenticated: false, user: null }));
  const out = { ...cfg, whoami: me.user || null };
  if (cfg.bootstrapRequired && cfg.bootstrapTokenFile) {
    try {
      out.bootstrapToken = fs.readFileSync(cfg.bootstrapTokenFile, "utf8").trim();
    } catch {
      /* 令牌文件可能不在本机 */
    }
  }
  print(flags, out, (d) => {
    const lines = [`auth provider: ${d.mode}（${d.source}）`, `当前登录: ${me.authenticated ? me.user.email + " via " + me.user.via : "未登录（本机直连时 local/none 模式自动为本机 owner）"}`];
    if (d.bootstrapRequired) lines.push(`尚未创建管理员账号（bootstrap 待完成）。一次性 bootstrap 令牌（${d.bootstrapTokenFile}）:\n  ${d.bootstrapToken || "(令牌文件不在本机，请在该机器上读取)"}\n用 facet expose auth login --email <邮箱> --password <密码> --bootstrap-token <令牌> 创建管理员`);
    return lines.join("\n");
  });
  return 0;
}

function resolveNodeTarget(flags) {
  let cfgPath = flags.config || process.env.FACET_EXPOSE_NODE_CONFIG;
  if (!cfgPath) {
    // 节点装过常驻服务时，凭据就在默认的 ~/.facet/expose/node.json；不要求每次显式 --config。
    const def = resolveNodeServicePaths({}).configPath;
    if (fs.existsSync(def)) cfgPath = def;
  }
  const cfg = cfgPath ? readNodeConfig(String(cfgPath)) : null;
  if (cfgPath && !cfg && (flags.config || process.env.FACET_EXPOSE_NODE_CONFIG)) throw new Error(`读不到节点配置: ${cfgPath}`);
  const machineId = flags.machine || flags.machineId || cfg?.machineId || process.env.FACET_EXPOSE_MACHINE;
  const token = flags.token || cfg?.nodeToken || process.env.FACET_EXPOSE_NODE_TOKEN;
  const edge = flags.edge || flags.hub || cfg?.edgeUrl || process.env.FACET_EXPOSE_EDGE_URL || DEFAULT_HUB;
  const label = flags.label ? String(flags.label) : cfg?.label || undefined;
  return { machineId, token, edge, label, edges: cfg?.edges || null };
}

// 多边缘：节点可同时接入多个边缘枢纽——node.json 的 edges[]（每个枢纽各自 edgeUrl+machineId+nodeToken），
// 或 `--hub a,b`（多个边缘地址共用同一套凭据）。默认单边缘（向后兼容）。
function resolveNodeTargets(flags) {
  const t = resolveNodeTarget(flags);
  const targets = [];
  if (Array.isArray(t.edges) && t.edges.length) {
    for (const e of t.edges) {
      targets.push({ machineId: e.machineId || t.machineId, token: e.nodeToken || t.token, edge: e.edgeUrl || t.edge, label: t.label });
    }
  } else if (typeof flags.hub === "string" && flags.hub.includes(",")) {
    for (const hub of flags.hub.split(",").map((s) => s.trim()).filter(Boolean)) targets.push({ ...t, edge: hub });
  }
  if (!targets.length) targets.push(t);
  return targets;
}

// ── 能力端点目录投影（ability-endpoints/1） ────────────────────────────────────
// hub 上的 expose 目录是单一来源：带 ability 标记的服务 → 本机 ability-endpoints.json。
// 调用头用节点自己的凭据（hub 响应里只有 url，不含令牌）。
async function fetchAbilityProjection({ hub, machineId, nodeToken }) {
  const base = String(hub).replace(/\/+$/, "");
  const res = await fetch(`${base}/api/expose/ability-endpoints`, {
    headers: { accept: "application/json", "x-expose-machine": machineId, authorization: `Bearer ${nodeToken}` },
  });
  const data = await res.json().catch(() => null);
  if (!res.ok || !data || data.ok === false) {
    const err = new Error(data?.error || `HTTP ${res.status}`);
    err.status = res.status;
    throw err;
  }
  return data;
}

function writeAbilityEndpointsFile(outFile, doc) {
  const dir = path.dirname(outFile);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tmp = `${outFile}.tmp-${process.pid}-${Math.random().toString(16).slice(2)}`;
  fs.writeFileSync(tmp, `${JSON.stringify(doc, null, 2)}\n`, { mode: 0o600 });
  fs.renameSync(tmp, outFile);
  try {
    fs.chmodSync(outFile, 0o600);
  } catch {
    /* best-effort */
  }
}

function existingProjectionSource(file) {
  try {
    const j = JSON.parse(fs.readFileSync(file, "utf8"));
    return j?.projection?.source || null;
  } catch {
    return null;
  }
}

// 多边缘聚合：逐个枢纽拉投影，按逻辑名合并（先到先得），每个端点保留自己枢纽的调用头；
// projection 记录 hub/hubs 与 machineId/machineIds。
async function collectAbilityEndpoints(targets) {
  const endpoints = {};
  const hubs = [];
  const machineIds = [];
  for (const t of targets) {
    const proj = await fetchAbilityProjection({ hub: t.edge, machineId: t.machineId, nodeToken: t.token });
    const doc = buildNodeAbilityEndpointsFile(proj, { machineId: t.machineId, nodeToken: t.token, hub: t.edge });
    for (const [k, v] of Object.entries(doc.endpoints)) if (!(k in endpoints)) endpoints[k] = v;
    if (!hubs.includes(t.edge)) hubs.push(t.edge);
    if (!machineIds.includes(t.machineId)) machineIds.push(t.machineId);
  }
  return {
    schema: "ability-endpoints/1",
    projection: {
      source: "facet-expose",
      hub: hubs[0] || null,
      ...(hubs.length > 1 ? { hubs } : {}),
      machineId: machineIds[0] || null,
      ...(machineIds.length > 1 ? { machineIds } : {}),
      syncedAt: new Date().toISOString(),
    },
    endpoints,
  };
}

async function runEndpoints(flags, pos = []) {
  const sub = pos[0] || "sync";
  if (sub !== "sync") throw new Error(`未知 endpoints 子命令: ${sub}（当前只支持 sync）`);
  const targets = resolveNodeTargets(flags).filter((t) => t.machineId && t.token);
  if (!targets.length) {
    throw new Error("缺少节点凭据：用 --config <node.json>（默认 ~/.facet/expose/node.json）或 --machine/--token 或 FACET_EXPOSE_MACHINE / FACET_EXPOSE_NODE_TOKEN");
  }
  const outFile = flags.out ? path.resolve(String(flags.out)) : abilityEndpointsPath();
  const doc = await collectAbilityEndpoints(targets);
  const hubs = doc.projection.hubs || [doc.projection.hub];
  const summary = {
    ok: true,
    hub: doc.projection.hub,
    ...(hubs.length > 1 ? { hubs } : {}),
    machineId: doc.projection.machineId,
    outFile,
    endpoints: Object.fromEntries(Object.entries(doc.endpoints).map(([k, v]) => [k, v.url])),
  };
  if (flags["dry-run"]) {
    print(flags, { ...summary, dryRun: true }, (d) => [
      `dry-run（不写盘）会写入 ${d.outFile}:`,
      ...Object.entries(d.endpoints).map(([k, v]) => `  ${k} → ${v}`),
      Object.keys(d.endpoints).length ? "" : "  (投影为空：hub 上没有带 --ability 登记的服务)",
    ].filter(Boolean).join("\n"));
    return 0;
  }
  writeAbilityEndpointsFile(outFile, doc);
  print(flags, summary, (d) => {
    const lines = [`已同步能力端点投影 → ${d.outFile}（0600）`];
    for (const [k, v] of Object.entries(d.endpoints)) lines.push(`  ${k} → ${v}`);
    if (!Object.keys(d.endpoints).length) lines.push("  (投影为空：hub 上没有带 --ability 登记的服务)");
    return lines.join("\n");
  });
  return 0;
}

function runNodeServiceAction(action, flags) {
  if (action === "install") {
    const t = resolveNodeTarget(flags);
    const res = installNodeService({
      machineId: t.machineId,
      nodeToken: t.token,
      edgeUrl: t.edge,
      label: t.label,
      dryRun: Boolean(flags["dry-run"]),
      facetEntry: process.argv[1],
    });
    if (!res.ok) throw new Error(res.error || "安装节点常驻服务失败");
    print(flags, res, (d) => {
      if (d.dryRun) {
        const lines = [`dry-run（不写盘）label=${d.label} platform=${d.platform}`];
        for (const f of d.files || []) lines.push(`--- ${f.path} ---\n${f.content}`);
        return lines.join("\n");
      }
      return [
        `已安装并启动节点常驻服务 ${d.label}（${d.platform}）`,
        `  配置（0600）: ${d.configPath}  machine=${d.machineId}  hub=${d.edgeUrl}`,
        `  服务文件: ${d.serviceFile}`,
        `  日志: ${d.logPath}`,
        `核对: facet expose node status`,
      ].join("\n");
    });
    return 0;
  }
  if (action === "status") {
    const res = statusNodeService({ label: flags.label ? String(flags.label) : undefined });
    print(flags, res, (d) => {
      const state = d.installed ? (d.active ? "● 运行中" : "○ 已安装但未运行") : "○ 未安装";
      const lines = [`常驻服务 ${d.label}（${d.platform}）: ${state}`];
      lines.push(`  serviceFile: ${d.serviceFile || "(该平台不支持)"}`);
      lines.push(`  config: ${d.configPath}  machine=${d.config?.machineId || "-"}  hub=${d.config?.edgeUrl || "-"}  token=${d.hasToken ? "已配置" : "缺失"}`);
      if (d.logPath) lines.push(`  log: ${d.logPath}`);
      if (d.detail) lines.push(`  detail: ${d.detail}`);
      return lines.join("\n");
    });
    return 0;
  }
  const res = uninstallNodeService({ label: flags.label ? String(flags.label) : undefined, purge: Boolean(flags.purge) });
  if (!res.ok) throw new Error(res.error || "卸载节点常驻服务失败");
  print(flags, res, (d) => [
    `已卸载节点常驻服务 ${d.label}（serviceFile 已删=${d.removedService}${d.removedConfig ? "，配置已删" : ""}）`,
    d.removedConfig ? null : `配置保留在 ${d.configPath}（需要连配置一起删加 --purge）`,
  ].filter(Boolean).join("\n"));
  return 0;
}

async function runNode(flags, pos = []) {
  const action = ["install", "status", "uninstall"].includes(pos[0]) ? pos[0] : "run";
  if (action !== "run") return runNodeServiceAction(action, flags);
  const targets = resolveNodeTargets(flags).filter((t) => t.machineId && t.token);
  if (!targets.length) throw new Error("用法: facet expose node --machine <id> --token <nodeToken> --hub <边缘 URL>（或 node install / node status / node uninstall）");
  const onlyOnce = Boolean(flags.once);
  const single = targets.length === 1;
  const first = targets[0];
  const agent = single
    ? createExposeNodeAgent({
        edgeUrl: first.edge,
        machineId: first.machineId,
        nodeToken: first.token,
        agentVersion: EXPOSE_AGENT_VERSION,
        reconnect: !onlyOnce,
        log: console,
        onState: (state, st) => console.log(`[expose-node] ${state} machine=${first.machineId} edge=${first.edge} requests=${st.requests} errors=${st.errors}`),
      })
    : createExposeNodeAgentPool({
        edges: targets.map((t) => ({ edgeUrl: t.edge, machineId: t.machineId, nodeToken: t.token })),
        agentVersion: EXPOSE_AGENT_VERSION,
        reconnect: !onlyOnce,
        onState: (state, st) => console.log(`[expose-node] ${state} machine=${st.machineId} edge=${st.edgeUrl} requests=${st.requests} errors=${st.errors}`),
      });
  agent.start();
  if (onlyOnce) {
    console.log(JSON.stringify(agent.stats));
    agent.stop();
    return 0;
  }
  console.log(single ? `[expose-node] 运行中（Ctrl-C 退出）machine=${first.machineId} edge=${agent.url}` : `[expose-node] 运行中（Ctrl-C 退出）多边缘 ${targets.length} 个: ${targets.map((t) => t.edge).join(", ")}`);
  // 断线时重连/心跳定时器都是 unref 的（测试里不挂进程），前台运行时用 keepalive 撑住事件循环。
  const keepAlive = setInterval(() => {}, 1 << 30);
  // 持续同步：节点在线期间把 hub 的能力端点投影刷到本机 ability-endpoints.json（默认 300s 一次，
  // FACET_EXPOSE_ENDPOINTS_SYNC_SEC=0 或 --no-endpoints 可关）。空投影只在文件本来就是投影产物时才覆盖，
  // 不误删手写的旧注册表。多边缘时逐个枢纽拉取并按逻辑名合并。
  const syncSecRaw = flags["no-endpoints"] ? 0 : Number(process.env.FACET_EXPOSE_ENDPOINTS_SYNC_SEC ?? 300);
  const syncSec = Number.isFinite(syncSecRaw) && syncSecRaw > 0 ? syncSecRaw : 0;
  let syncTimer = null;
  const syncOnce = async () => {
    try {
      const doc = await collectAbilityEndpoints(targets);
      const outFile = abilityEndpointsPath();
      const count = Object.keys(doc.endpoints).length;
      if (count === 0 && existingProjectionSource(outFile) !== "facet-expose") {
        console.log(`[expose-node] ability-endpoints 投影为空（未改动 ${outFile}）`);
        return;
      }
      writeAbilityEndpointsFile(outFile, doc);
      console.log(`[expose-node] ability-endpoints synced n=${count} → ${outFile}`);
    } catch (e) {
      console.warn(`[expose-node] ability-endpoints 同步失败: ${e?.message || e}`);
    }
  };
  if (syncSec > 0) {
    void syncOnce();
    syncTimer = setInterval(() => void syncOnce(), syncSec * 1000);
    syncTimer.unref?.();
  }
  await new Promise((resolve) => {
    process.once("SIGINT", resolve);
    process.once("SIGTERM", resolve);
  });
  if (syncTimer) clearInterval(syncTimer);
  clearInterval(keepAlive);
  agent.stop();
  return 0;
}

export async function exposeMain(argv) {
  const { flags, pos } = parseArgv(argv);
  const cmd = pos[0];
  try {
    if (!cmd || cmd === "help" || flags.help) {
      console.log(usage());
      return 0;
    }
    if (cmd === "status") return await runStatus(flags);
    if (cmd === "machine" || cmd === "machines") return await runMachine(flags, pos.slice(1));
    if (cmd === "service" || cmd === "services") return await runService(flags, pos.slice(1));
    if (cmd === "grant" || cmd === "grants") return await runGrant(flags, pos.slice(1));
    if (cmd === "revoke") return await runGrant(flags, ["revoke", ...pos.slice(1)]);
    if (cmd === "audit") return await runAudit(flags);
    if (cmd === "auth") return await runAuth(flags, pos.slice(1));
    if (cmd === "node") return await runNode(flags, pos.slice(1));
    if (cmd === "endpoints") return await runEndpoints(flags, pos.slice(1));
    console.error(`未知 expose 子命令: ${cmd}\n\n${usage()}`);
    return 2;
  } catch (e) {
    if (flags.json) {
      console.log(JSON.stringify({ ok: false, error: e.message, status: e.status || null }, null, 2));
    } else {
      console.error(`[expose] ${e.message}`);
      if (e.status === 401) console.error("提示: 远程 hub 需要先 `facet expose auth login …`，并带 --cookie 或设 FACET_EXPOSE_COOKIE。");
    }
    return 1;
  }
}

export { parseArgv, hubBase };
