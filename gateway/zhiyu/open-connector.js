// ── OpenConnector edge adapter (zhiyu-topics) ────────────────────────────────
//
// The internal connector project (`open-connector-mt`, a multi-tenant fork of
// oomol-lab/open-connector) owns the third-party provider catalog, OAuth/API-key
// credentials, and 18k+ Actions. Zhiyu does NOT copy that catalog or store
// provider secrets: it reads the catalog and executes one action over HTTP.
//
// Configuration (gateway process env):
//   OPEN_CONNECTOR_URL    base URL of the OpenConnector runtime, e.g. http://127.0.0.1:3311
//   OPEN_CONNECTOR_TOKEN  optional bearer token for /v1/* (bootstrap/runtime/PAT)
//
// Failure is explicit: `configured` is false when no URL is set; callers (the
// topics routes) answer 503 with that fact instead of pretending an empty
// catalog means "no providers exist".

export class OpenConnectorError extends Error {
  constructor(message, { status = 0, code = "open_connector_error" } = {}) {
    super(message);
    this.name = "OpenConnectorError";
    this.status = status;
    this.code = code;
  }
}

const compactAction = (a) => ({
  id: a.id,
  service: a.service,
  name: a.name,
  description: a.description ?? "",
  operationType: a.operationType ?? "unknown",
  requiredScopes: Array.isArray(a.requiredScopes) ? a.requiredScopes : [],
});

const compactProvider = (p) => ({
  service: p.service,
  displayName: p.displayName ?? p.service,
  categories: Array.isArray(p.categories)
    ? p.categories.map((c) => (typeof c === "string" ? c : c?.displayName || c?.id || "")).filter(Boolean)
    : [],
  authTypes: Array.isArray(p.authTypes) ? p.authTypes : [],
  scenario: p.scenario ?? null,
  homepageUrl: p.homepageUrl ?? null,
});

export function createOpenConnectorClient({
  baseUrl = "",
  token = "",
  fetchImpl = globalThis.fetch,
  timeoutMs = 8_000,
  cacheTtlMs = 60_000,
} = {}) {
  const root = String(baseUrl ?? "").trim().replace(/\/+$/, "");
  const bearer = String(token ?? "").trim();
  let providerCache = { at: 0, data: null };

  async function request(path, { method = "GET", body, timeout = timeoutMs, headers = {} } = {}) {
    if (!root) {
      throw new OpenConnectorError("open-connector 未配置：设置 OPEN_CONNECTOR_URL 指向内部连接器服务", {
        code: "open_connector_unconfigured",
      });
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), Math.max(500, Number(timeout) || timeoutMs));
    let res;
    try {
      res = await fetchImpl(`${root}${path}`, {
        method,
        headers: {
          accept: "application/json",
          ...(body !== undefined ? { "content-type": "application/json" } : {}),
          ...(bearer ? { authorization: `Bearer ${bearer}` } : {}),
          ...headers,
        },
        body: body !== undefined ? JSON.stringify(body) : undefined,
        signal: controller.signal,
      });
    } catch (err) {
      const reason = err?.name === "AbortError" ? `timeout after ${timeoutMs}ms` : err?.message || "network error";
      throw new OpenConnectorError(`open-connector 不可达：${reason}`, { code: "open_connector_unreachable" });
    } finally {
      clearTimeout(timer);
    }
    let json = null;
    try {
      json = await res.json();
    } catch {
      json = null;
    }
    if (!res.ok || (json && json.success === false)) {
      const code = json?.errorCode || `http_${res.status}`;
      const message = json?.message || `open-connector HTTP ${res.status}`;
      throw new OpenConnectorError(message, { status: res.status, code });
    }
    return json && Object.hasOwn(json, "data") ? json.data : json;
  }

  return {
    configured: Boolean(root),
    baseUrl: root,

    async status() {
      if (!root) {
        return {
          configured: false,
          baseUrl: "",
          reachable: false,
          error: "OPEN_CONNECTOR_URL 未配置",
        };
      }
      try {
        const data = await request("/v1/health", { timeout: 3_000 });
        const providerCount = providerCache.data?.length ?? null;
        return {
          configured: true,
          baseUrl: root,
          reachable: Boolean(data?.ok),
          runtime: data?.runtime ?? null,
          providerCount,
        };
      } catch (err) {
        return {
          configured: true,
          baseUrl: root,
          reachable: false,
          error: String(err?.message ?? err),
          code: err?.code ?? "open_connector_unreachable",
        };
      }
    },

    async listProviders({ q = "", limit = 40 } = {}) {
      const now = Date.now();
      if (!providerCache.data || now - providerCache.at > cacheTtlMs) {
        const data = await request("/v1/providers");
        const arr = Array.isArray(data) ? data : Array.isArray(data?.providers) ? data.providers : [];
        providerCache = { at: now, data: arr };
      }
      const needle = String(q ?? "").trim().toLowerCase();
      const max = Math.min(Math.max(Number(limit) || 40, 1), 100);
      const out = [];
      for (const raw of providerCache.data) {
        const p = compactProvider(raw);
        if (needle) {
          const hay = `${p.service} ${p.displayName} ${p.categories.join(" ")} ${p.scenario ?? ""}`.toLowerCase();
          if (!hay.includes(needle)) continue;
        }
        out.push(p);
        if (out.length >= max) break;
      }
      return { providers: out, total: providerCache.data.length };
    },

    async searchActions({ q = "", service = "", limit = 30 } = {}) {
      const query = String(q ?? "").trim();
      const svc = String(service ?? "").trim();
      const max = Math.min(Math.max(Number(limit) || 30, 1), 100);
      if (!query && !svc) {
        throw new OpenConnectorError("actions 查询需要 q 或 service", { status: 400, code: "invalid_input" });
      }
      if (query) {
        const data = await request(`/v1/actions/search?q=${encodeURIComponent(query)}&limit=${max}`);
        let arr = Array.isArray(data) ? data : Array.isArray(data?.actions) ? data.actions : [];
        if (svc) arr = arr.filter((a) => a.service === svc);
        return { actions: arr.slice(0, max).map(compactAction), total: arr.length };
      }
      const data = await request(`/v1/actions?service=${encodeURIComponent(svc)}`);
      const arr = Array.isArray(data) ? data : Array.isArray(data?.actions) ? data.actions : [];
      return { actions: arr.slice(0, max).map(compactAction), total: arr.length };
    },

    async getAction(actionId) {
      const id = String(actionId ?? "").trim();
      if (!id || !/^[a-z0-9_]+\.[A-Za-z0-9_]+$/.test(id)) {
        throw new OpenConnectorError("actionId 格式应为 provider.action", { status: 400, code: "invalid_input" });
      }
      const data = await request(`/v1/actions/${encodeURIComponent(id)}`);
      return data;
    },

    async executeAction(actionId, input = {}, { connectionName = null, timeout = 20_000 } = {}) {
      const id = String(actionId ?? "").trim();
      if (!id || !/^[a-z0-9_]+\.[A-Za-z0-9_]+$/.test(id)) {
        throw new OpenConnectorError("actionId 格式应为 provider.action", { status: 400, code: "invalid_input" });
      }
      const headers = connectionName ? { "x-oo-connector-alias": String(connectionName).trim() } : {};
      return request(`/v1/actions/${encodeURIComponent(id)}`, {
        method: "POST",
        body: { input: input && typeof input === "object" ? input : {} },
        headers,
        timeout,
      });
    },

    // Execute a Provider Trigger's stateless `read` operation (polling
    // triggers such as gmail.on_message_received). The provider owns the
    // opaque checkpoint; callers persist it and pass it back on the next poll.
    async triggerRead(service, triggerId, { config = {}, checkpoint = null, connectionName = null, timeout = 30_000 } = {}) {
      const svc = String(service ?? "").trim();
      const tid = String(triggerId ?? "").trim();
      if (!/^[a-z0-9_]+$/.test(svc) || !/^[A-Za-z0-9_.-]+$/.test(tid)) {
        throw new OpenConnectorError("trigger service/triggerId 格式不正确", { status: 400, code: "invalid_input" });
      }
      const headers = connectionName ? { "x-oo-connector-alias": String(connectionName).trim() } : {};
      return request(`/v1/providers/${encodeURIComponent(svc)}/triggers/${encodeURIComponent(tid)}/execute`, {
        method: "POST",
        body: {
          operation: "read",
          config: config && typeof config === "object" && !Array.isArray(config) ? config : {},
          checkpoint: checkpoint ?? null,
        },
        headers,
        timeout,
      });
    },
  };
}