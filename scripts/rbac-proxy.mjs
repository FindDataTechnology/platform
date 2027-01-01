#!/usr/bin/env node
// ── 外部业务系统 RBAC 接入代理（rbac-proxy）────────────────────────────────
//
// 用法：
//   RBAC_IDENTITY_SECRET=… ERP_VERTICAL_API_URL=http://127.0.0.1:8090 \
//     node scripts/rbac-proxy.mjs --manifest rbac/services/erp.json \
//       --facet http://127.0.0.1:3155 --port 3190
//   # 多服务：--manifest rbac/services（目录），上游按清单 upstream.baseUrlEnv 取
//   # 临时切 enforce：--mode enforce（不改清单）
//
// 行为：清单内路由先送 Facet POST /api/rbac/authorize，放行才转发上游；
// 非法凭证 401、拒绝 403、裁决点不可达 503、清单外写请求 403。

import fs from "node:fs";
import path from "node:path";
import http from "node:http";
import { fileURLToPath } from "node:url";
import { decideProxyRequest, executeProxyRequest } from "../lib/rbac-business-proxy.js";
import { normalizeServiceManifest } from "../lib/rbac-service-manifest.js";

function parseArgs(argv) {
  const out = { manifests: [], upstreams: {}, port: 3190, basePort: 3190, ports: {}, host: "127.0.0.1", facet: process.env.FACET_URL || "http://127.0.0.1:3155", mode: null, unmatched: null, maxBody: 2 * 1024 * 1024, fleet: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = () => argv[++i];
    if (a === "--manifest") out.manifests.push(next());
    else if (a === "--fleet") out.fleet = true;
    else if (a === "--base-port") out.basePort = Number(next());
    else if (a === "--ports") {
      for (const pair of String(next()).split(",")) {
        const idx = pair.indexOf("=");
        if (idx > 0) out.ports[pair.slice(0, idx).trim()] = Number(pair.slice(idx + 1));
      }
    } else if (a === "--upstream") {
      const v = next();
      if (v.includes("=")) {
        const idx = v.indexOf("=");
        out.upstreams[v.slice(0, idx)] = v.slice(idx + 1);
      } else {
        out.upstreamDefault = v;
      }
    } else if (a === "--facet") out.facet = next();
    else if (a === "--port") out.port = Number(next());
    else if (a === "--host") out.host = next();
    else if (a === "--mode") out.mode = next();
    else if (a === "--unmatched") out.unmatched = next();
    else if (a === "--help" || a === "-h") out.help = true;
  }
  return out;
}

function loadManifests(paths, cwd) {
  const files = [];
  for (const p of paths) {
    const abs = path.resolve(cwd, p);
    if (!fs.existsSync(abs)) throw new Error(`清单不存在：${abs}`);
    if (fs.statSync(abs).isDirectory()) {
      for (const f of fs.readdirSync(abs).sort()) {
        if (f.endsWith(".json")) files.push(path.join(abs, f));
      }
    } else {
      files.push(abs);
    }
  }
  if (files.length === 0) throw new Error("至少需要一个 --manifest <file|dir>");
  return files.map((file) => {
    const raw = JSON.parse(fs.readFileSync(file, "utf8"));
    return normalizeServiceManifest(raw);
  });
}

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", (c) => {
      size += c.length;
      if (size > limit) {
        reject(new Error("request body too large"));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

function parseQuery(url) {
  const q = {};
  for (const [k, v] of url.searchParams.entries()) {
    if (q[k] === undefined) q[k] = v;
    else if (Array.isArray(q[k])) q[k].push(v);
    else q[k] = [q[k], v];
  }
  return q;
}

function writeResponse(res, out) {
  res.writeHead(out.status, out.headers ?? {});
  if (out.body === undefined || out.body === null) res.end();
  else res.end(Buffer.isBuffer(out.body) ? out.body : String(out.body));
}

export async function startProxy(opts, { cwd = process.cwd() } = {}) {
  const manifests = loadManifests(opts.manifests, cwd);
  const upstreams = { ...opts.upstreams };
  if (opts.upstreamDefault) {
    for (const m of manifests) upstreams[m.service] = opts.upstreamDefault;
  }
  const identity = {
    secret: process.env.RBAC_IDENTITY_SECRET || null,
    require: String(process.env.RBAC_IDENTITY_REQUIRE ?? "0") === "1" ? true : null,
    expectedAudience: process.env.RBAC_IDENTITY_AUDIENCE || null,
  };
  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? "/", "http://proxy.local");
      const rawBody = await readBody(req, opts.maxBody);
      let body = null;
      const ct = String(req.headers["content-type"] ?? "");
      if (rawBody.length > 0) {
        if (ct.includes("application/json")) {
          try {
            body = JSON.parse(rawBody.toString("utf8"));
          } catch {
            return writeResponse(res, { status: 400, headers: { "content-type": "application/json; charset=utf-8" }, body: JSON.stringify({ error: "invalid json body", code: "RBAC_BAD_JSON" }) });
          }
        } else {
          body = rawBody;
        }
      }
      if (url.pathname === "/health" || url.pathname === "/healthz") {
        return writeResponse(res, {
          status: 200,
          headers: { "content-type": "application/json; charset=utf-8" },
          body: JSON.stringify({ ok: true, service: "rbac-proxy", manifests: manifests.map((m) => ({ service: m.service, mode: m.mode, actions: m.actions.length })) }),
        });
      }
      const decision = await decideProxyRequest(
        { method: req.method, path: url.pathname, query: parseQuery(url), headers: req.headers, body },
        { manifests, facetUrl: opts.facet, identity, modeOverride: opts.mode, unmatched: opts.unmatched, upstreams },
      );
      const result = await executeProxyRequest(decision);
      writeResponse(res, result);
    } catch (err) {
      writeResponse(res, { status: 500, headers: { "content-type": "application/json; charset=utf-8" }, body: JSON.stringify({ error: err?.message ?? String(err), code: "RBAC_PROXY_ERROR" }) });
    }
  });
  await new Promise((resolve) => server.listen(opts.port, opts.host, resolve));
  return { server, manifests, address: server.address() };
}

/** 多领域代理舰队：每个服务清单一套监听端口，避免 /api/v1 等重叠路由互相抢占。 */
export async function startProxyFleet(opts, { cwd = process.cwd() } = {}) {
  const files = [];
  for (const p of opts._manifestFiles ?? opts.manifests) {
    const abs = path.resolve(cwd, p);
    if (!fs.existsSync(abs)) throw new Error(`清单不存在：${abs}`);
    if (fs.statSync(abs).isDirectory()) {
      for (const f of fs.readdirSync(abs).sort()) if (f.endsWith(".json")) files.push(path.join(abs, f));
    } else files.push(abs);
  }
  if (files.length === 0) throw new Error("fleet 需要 --manifest <file|dir>");
  let nextPort = opts.basePort ?? opts.port ?? 3190;
  const started = [];
  for (const file of files) {
    const raw = JSON.parse(fs.readFileSync(file, "utf8"));
    const service = raw.service;
    if (raw.kind === "internal") {
      console.log(`RBAC_PROXY_FLEET_SKIP service=${service} reason=internal-host-gate`);
      continue;
    }
    const envName = raw.upstream?.baseUrlEnv;
    const hasUpstream = Boolean(opts.upstreams?.[service] || opts.upstreamDefault || (envName && process.env[envName]));
    if (!hasUpstream) {
      console.log(`RBAC_PROXY_FLEET_SKIP service=${service} reason=missing_upstream:${envName ?? "unset"}`);
      continue;
    }
    const port = Number(opts.ports?.[service] ?? nextPort);
    nextPort = Math.max(nextPort + 1, port + 1);
    const { server, manifests, address } = await startProxy(
      { ...opts, manifests: [file], port },
      { cwd },
    );
    started.push({ service, port: address.port, server });
    console.log(`RBAC_PROXY_READY service=${service} http://${address.address}:${address.port} mode=${manifests[0]?.mode}`);
  }
  return { started };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    console.log("usage: node scripts/rbac-proxy.mjs --manifest <file|dir> [--fleet] [--upstream <url|service=url>] [--facet <url>] [--port 3190] [--base-port 3190] [--ports svc=port,...] [--mode shadow|enforce]");
    process.exit(0);
  }
  const runner = opts.fleet ? startProxyFleet : startProxy;
  runner(opts, { cwd: process.cwd() })
    .then((res) => {
      if (opts.fleet) {
        if (res.started.length === 0) {
          console.error("RBAC_PROXY_FAILED fleet 未启动任何服务：所有清单都缺少 upstream（检查 *_API_URL 或 --upstream service=url）");
          process.exit(1);
        }
        const shutdown = () => {
          for (const s of res.started) s.server.close();
          process.exit(0);
        };
        process.on("SIGTERM", shutdown);
        process.on("SIGINT", shutdown);
        return;
      }
      console.log(`RBAC_PROXY_READY http://${res.address.address}:${res.address.port} manifests=${res.manifests.map((m) => `${m.service}:${m.mode}`).join(",")}`);
    })
    .catch((err) => {
      console.error(`RBAC_PROXY_FAILED ${err.message}`);
      process.exit(1);
    });
}
