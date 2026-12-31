#!/usr/bin/env node
// ── 能力端点注册表（ability-endpoints/1）─────────────────────────────────────
//
// 定义层（ability/1 manifest）只写逻辑名：`mcpServers: [{registryName:"fd-memory"}]`
// （永忆）、`library`（知库）……。它不说「这个能力装在哪台机器上」。此前 ACP 会话
// 的义务挂载（acp-obligations.mjs）把这两个名字写死在本机：永忆=http://127.0.0.1:49375，
// 知库=本机 stdio 脚本 —— 只有「能力与会话同机」时成立。多机执行面（Windows 的
// doubao-acp work 节点、云端容器……）启动的会话因此挂不到平台能力。
//
// 本模块是「部署层」：把 registryName 映射到真实端点（URL + 认证头）。节点上只需
// 放一份 `~/.facet/ability-endpoints.json`，会话启动时按它把逻辑名解析成
// `session/new` 的 MCP 行，不关心能力跑在哪台机器、哪个进程。
//
// 来源优先级（先到先得）：
//   1. env `FACET_ABILITY_ENDPOINTS`        —— 内联 JSON（测试 / 临时覆盖）
//   2. env `FACET_ABILITY_ENDPOINTS_FILE`   —— 文件路径
//   3. `<FACET_ROOT>/ability-endpoints.json`（默认 `~/.facet/ability-endpoints.json`）
//
// 形状：
//   {
//     "schema": "ability-endpoints/1",
//     "endpoints": {
//       "fd-memory": { "url": "http://203.0.113.10:7392/mcp/fd-memory",
//                      "headers": { "Authorization": "Bearer …" } },
//       "library":   { "url": "http://203.0.113.10:7392/mcp/library",
//                      "tokenEnv": "FACET_GATEWAY_TOKEN" }
//     }
//   }
//
// 每个端点条目：
//   · url                 必填（http/https 的 MCP streamable-HTTP 地址）
//   · headers             可选；对象 {"Name":"Value"} 或 [{name,value}]
//   · token / tokenEnv    可选；`token` 直接写 Bearer 令牌；`tokenEnv` 指向保存令牌
//                         的环境变量名（运行时读 env，不把长凭据写进文件）
//   · headerEnv           可选；{ "Header-Name": "ENV_NAME" }，运行时从 env 取值
//
// 读不到 / 写坏了 / 缺字段都不是异常：返回 {ok:false, error, endpoints:{}}，调用方
// 回落旧的本机义务装配（字节等价于改动前）并把原因写进日志，不猜端点。
//
// 纯函数纪律：所有 IO 都经注入（exists / readFileSync / env）——无网络、无进程。

import { existsSync, readFileSync as fsReadFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

export const ABILITY_ENDPOINTS_ENV = "FACET_ABILITY_ENDPOINTS";
export const ABILITY_ENDPOINTS_FILE_ENV = "FACET_ABILITY_ENDPOINTS_FILE";
export const ABILITY_ENDPOINTS_SCHEMA = "ability-endpoints/1";
export const ABILITY_ENDPOINTS_FILENAME = "ability-endpoints.json";

function trimmed(value) {
  return typeof value === "string" ? value.trim() : "";
}

/** 注册表文件路径：显式 file env → <FACET_ROOT>/ability-endpoints.json → ~/.facet/… */
export function abilityEndpointsPath({ env = process.env, home } = {}) {
  const explicit = trimmed(env?.[ABILITY_ENDPOINTS_FILE_ENV]);
  if (explicit) return path.resolve(explicit);
  const root = trimmed(env?.FACET_ROOT) || path.join(home || os.homedir(), ".facet");
  return path.resolve(root, ABILITY_ENDPOINTS_FILENAME);
}

function headerList(raw) {
  const out = [];
  if (!raw) return out;
  if (Array.isArray(raw)) {
    for (const item of raw) {
      const name = trimmed(item?.name);
      const value = typeof item?.value === "string" ? item.value : "";
      if (name && value) out.push({ name, value });
    }
    return out;
  }
  if (typeof raw === "object") {
    for (const [key, value] of Object.entries(raw)) {
      const name = trimmed(key);
      if (name && typeof value === "string" && value) out.push({ name, value });
    }
  }
  return out;
}

function isHttpUrl(value) {
  try {
    const u = new URL(value);
    return u.protocol === "http:" || u.protocol === "https:";
  } catch {
    return false;
  }
}

/**
 * 归一一个端点条目 → `{ok:true, endpoint:{url, headers:[{name,value}]}}` 或
 * `{ok:false, reason}`。headers 顺序：先 headers，再 tokenEnv/token，最后 headerEnv
 * （同名头只留第一条，避免两份 Authorization 打架）。
 */
export function normalizeAbilityEndpoint(raw, { env = process.env } = {}) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { ok: false, reason: "not-an-object" };
  const url = trimmed(raw.url);
  if (!url) return { ok: false, reason: "missing-url" };
  if (!isHttpUrl(url)) return { ok: false, reason: "invalid-url" };
  const headers = [];
  const seen = new Set();
  const push = (name, value) => {
    const key = name.toLowerCase();
    if (!name || !value || seen.has(key)) return;
    seen.add(key);
    headers.push({ name, value });
  };
  for (const h of headerList(raw.headers)) push(h.name, h.value);
  const token = trimmed(raw.token) || trimmed(env?.[trimmed(raw.tokenEnv)]);
  if (token) push("Authorization", /^Bearer\s+/i.test(token) ? token : `Bearer ${token}`);
  if (raw.headerEnv && typeof raw.headerEnv === "object") {
    for (const [name, envName] of Object.entries(raw.headerEnv)) {
      const value = trimmed(env?.[trimmed(envName)]);
      push(trimmed(name), value);
    }
  }
  return { ok: true, endpoint: { url, headers } };
}

/**
 * 读取并归一注册表。
 *
 * @returns {{ok:boolean, source:"env"|"file"|"none", path:string|null,
 *            endpoints:Record<string,{url:string,headers:{name:string,value:string}[]}>,
 *            invalid?:{name:string,reason:string}[], error?:string}}
 *   · 没有任何来源（默认文件不存在）→ {ok:true, source:"none", endpoints:{}}
 *   · 有内容但读/解析/形状坏了 → {ok:false, error, endpoints:{}}
 *   · 单个条目坏 → 其它条目仍可用，坏条目记在 invalid 里（不猜它的 URL）
 */
export function loadAbilityEndpoints({
  env = process.env,
  home,
  exists = existsSync,
  readFileSync = fsReadFileSync,
} = {}) {
  const inline = trimmed(env?.[ABILITY_ENDPOINTS_ENV]);
  let text = null;
  let source = "none";
  let file = null;
  if (inline) {
    text = inline;
    source = "env";
  } else {
    file = abilityEndpointsPath({ env, home });
    if (exists(file)) {
      try {
        text = readFileSync(file, "utf8");
        source = "file";
      } catch (err) {
        return { ok: false, source: "file", path: file, endpoints: {}, error: `unreadable:${err?.code ?? "unknown"}` };
      }
    }
  }
  if (text == null) return { ok: true, source: "none", path: file, endpoints: {} };
  let doc;
  try {
    doc = JSON.parse(String(text));
  } catch {
    return { ok: false, source, path: file, endpoints: {}, error: "invalid-json" };
  }
  const entries = doc && typeof doc === "object" && !Array.isArray(doc) ? doc.endpoints : null;
  if (!entries || typeof entries !== "object" || Array.isArray(entries)) {
    return { ok: false, source, path: file, endpoints: {}, error: "invalid-schema" };
  }
  const endpoints = {};
  const invalid = [];
  for (const [name, raw] of Object.entries(entries)) {
    const key = trimmed(name);
    if (!key) continue;
    const norm = normalizeAbilityEndpoint(raw, { env });
    if (norm.ok) endpoints[key] = norm.endpoint;
    else invalid.push({ name: key, reason: norm.reason });
  }
  return { ok: true, source, path: file, endpoints, ...(invalid.length ? { invalid } : {}) };
}

/** 端点 → ACP `session/new` 的 http 行（与 acp-obligations 现有行同形）。 */
export function endpointHttpRow(name, endpoint) {
  return {
    type: "http",
    name,
    url: endpoint.url,
    headers: (endpoint.headers ?? []).map((h) => ({ name: h.name, value: h.value })),
  };
}
