// ── Memory/knowledge adapters (fd-memory MCP · document library) ────────────
//
// Adapters are deliberately thin and swappable:
//   · memory    → fd-memory MCP `memory_write_page` / `memory_query` via the
//                 existing steward-memory-bridge client (role token partition).
//   · knowledge → local PG-backed document library adapter by default; callers
//                 may inject any `{ writeDocument, health }` adapter.
//
// Failure discipline: adapters throw CollabMemoryError on write failure and
// return explicit `{status:"unavailable"|"degraded", reason}` from health();
// never fabricate success.

import {
  createMemoryClient,
  resolveMemoryUrl,
  resolveStewardRoleToken,
} from "./steward-memory-bridge.js";
import { CollabMemoryError } from "./collab-memory.js";

const DEFAULT_HEALTH_TIMEOUT_MS = 2500;

function timeoutPromise(ms, label) {
  let timer = null;
  const promise = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new CollabMemoryError("COLLAB_MEMORY_ADAPTER_TIMEOUT", `${label} timeout after ${ms}ms`)), ms);
  });
  return { promise, clear: () => { if (timer) clearTimeout(timer); } };
}

async function withTimeout(fn, ms, label) {
  const timer = timeoutPromise(ms, label);
  try {
    return await Promise.race([Promise.resolve().then(fn), timer.promise]);
  } finally {
    timer.clear();
  }
}

/**
 * Real fd-memory MCP adapter. Token resolution follows steward-memory-bridge:
 * `STEWARD_ROLE_TOKEN_<ROLE>` → role-tokens.json[role] (shared env only when
 * explicitly opted in). Missing token / unreachable MCP yields an explicit
 * unavailable result, never a fake write.
 */
export function createMemoryMcpAdapter({
  env = process.env,
  role = null,
  url = null,
  token = null,
  fetchImpl = null,
  timeoutMs = DEFAULT_HEALTH_TIMEOUT_MS,
} = {}) {
  const roleId = String(role ?? env?.FACET_COLLAB_MEMORY_ROLE ?? "steward").trim() || "steward";
  const resolvedRole = token ? null : resolveStewardRoleToken({ role: roleId, env });
  const bearer = String(token ?? resolvedRole?.token ?? "").trim();
  const memoryUrl = resolveMemoryUrl({ url: url ?? env?.FACET_COLLAB_MEMORY_URL ?? null, env });
  let client = null;
  function getClient() {
    if (!client) {
      client = createMemoryClient({
        url: memoryUrl,
        token: bearer,
        ...(typeof fetchImpl === "function" ? { fetchImpl } : {}),
        timeoutMs,
      });
    }
    return client;
  }
  function missingReason() {
    return bearer ? null : "role_token_missing";
  }
  return {
    kind: "fd-memory",
    backend: "fd-memory-mcp",
    role: roleId,
    url: memoryUrl,
    tokenSource: token ? "explicit" : resolvedRole?.source ?? null,
    configured: Boolean(bearer),
    async writePage(payload) {
      const reason = missingReason();
      if (reason) {
        throw new CollabMemoryError("COLLAB_MEMORY_ADAPTER_UNAVAILABLE", `fd-memory 适配器不可用：${reason}`);
      }
      const res = await getClient().call("memory_write_page", payload);
      if (!res.ok) {
        throw new CollabMemoryError(
          "COLLAB_MEMORY_ADAPTER_FAILED",
          `fd-memory memory_write_page 失败：${res.detail ?? res.reason ?? "unknown"}`,
          { reason: res.reason ?? null, detail: res.detail ?? null },
        );
      }
      return res.value ?? {};
    },
    async health() {
      const reason = missingReason();
      if (reason) return { status: "unavailable", reason };
      try {
        const res = await getClient().call("memory_query", { q: "collab", limit: 1 });
        if (!res.ok) {
          return {
            status: res.reason === "memory-unreachable" ? "unavailable" : "degraded",
            reason: res.reason ?? "memory_tool_error",
            ...(res.detail ? { detail: res.detail } : {}),
          };
        }
        return { status: "ok" };
      } catch (err) {
        return {
          status: err?.code === "COLLAB_MEMORY_ADAPTER_TIMEOUT" ? "unavailable" : "degraded",
          reason: "memory_health_failed",
          detail: String(err?.message ?? err).slice(0, 200),
        };
      }
    },
  };
}

/**
 * Local PG-backed document library adapter. The actual document record is the
 * tenant-scoped `collab_memory_entries` row (target=knowledge) written by the
 * store on success; the adapter returns a stable local reference.
 */
export function createLocalDocumentLibraryAdapter({ backend = "facet-pg" } = {}) {
  return {
    kind: "document-library",
    backend,
    configured: true,
    async writeDocument(payload) {
      const ref = payload?.metadata?.localRef ?? null;
      if (!ref) throw new CollabMemoryError("COLLAB_MEMORY_INVALID", "文档库适配器缺少 metadata.localRef");
      return { externalRef: ref, backend, stored: true };
    },
    async health() {
      return { status: "ok" };
    },
  };
}

export function createCollabMemoryAdapters({
  env = process.env,
  memoryAdapter = null,
  docAdapter = null,
} = {}) {
  return {
    memory: memoryAdapter ?? createMemoryMcpAdapter({ env }),
    knowledge: docAdapter ?? createLocalDocumentLibraryAdapter(),
  };
}

export async function checkAdapterHealth(adapter, { timeoutMs = DEFAULT_HEALTH_TIMEOUT_MS, label = "adapter" } = {}) {
  if (!adapter) return { status: "unavailable", reason: "adapter_unconfigured" };
  if (adapter.configured === false) return { status: "unavailable", reason: adapter.reason ?? "adapter_unconfigured" };
  if (typeof adapter.health !== "function") return { status: "ok" };
  try {
    const res = await withTimeout(() => adapter.health(), timeoutMs, label);
    if (!res) return { status: "unavailable", reason: "health_empty" };
    if (res === true || res.status === "ok" || res.ok === true) return { status: "ok" };
    if (res.status === "degraded") {
      return { status: "degraded", reason: res.reason ?? "adapter_degraded", ...(res.detail ? { detail: res.detail } : {}) };
    }
    if (res.status === "unavailable" || res.ok === false) {
      return { status: "unavailable", reason: res.reason ?? "adapter_unavailable", ...(res.detail ? { detail: res.detail } : {}) };
    }
    return { status: "ok" };
  } catch (err) {
    return {
      status: err?.code === "COLLAB_MEMORY_ADAPTER_TIMEOUT" ? "unavailable" : "degraded",
      reason: err?.code === "COLLAB_MEMORY_ADAPTER_TIMEOUT" ? "adapter_timeout" : "adapter_error",
      detail: String(err?.message ?? err).slice(0, 200),
    };
  }
}

export async function writeViaAdapter({ adapters, target, payload }) {
  const adapter = target === "memory" ? adapters?.memory : adapters?.knowledge;
  if (!adapter) {
    throw new CollabMemoryError("COLLAB_MEMORY_ADAPTER_UNAVAILABLE", `${target} 适配器未配置`);
  }
  if (adapter.configured === false) {
    throw new CollabMemoryError("COLLAB_MEMORY_ADAPTER_UNAVAILABLE", `${target} 适配器不可用：${adapter.reason ?? "adapter_unconfigured"}`);
  }
  if (target === "memory") {
    if (typeof adapter.writePage !== "function") {
      throw new CollabMemoryError("COLLAB_MEMORY_ADAPTER_UNAVAILABLE", "memory 适配器缺少 writePage");
    }
    return adapter.writePage(payload);
  }
  if (typeof adapter.writeDocument === "function") return adapter.writeDocument(payload);
  if (typeof adapter.writePage === "function") return adapter.writePage(payload);
  throw new CollabMemoryError("COLLAB_MEMORY_ADAPTER_UNAVAILABLE", "knowledge 适配器缺少 writeDocument");
}