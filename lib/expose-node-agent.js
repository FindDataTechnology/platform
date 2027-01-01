// expose-node-agent — 常驻用户机器的出站节点代理（跨机 expose P1）。
//
// 只做出站连接（不需要入站端口/公网 IP）：连到边缘的 `/agent`，带节点密钥认证，
// 收 `http-request` 帧 → 转发到本机登记过的 upstream（127.0.0.1:port）→ 回
// `http-response` 帧。它不做授权判断（裁决在边缘）；断线自动重连（指数退避），
// 周期心跳。CLI 里 `facet expose node` 就是跑这个。
import http from "node:http";
import { WebSocket } from "ws";

export const EXPOSE_AGENT_VERSION = "0.1.0";

/** 把 http(s)://host:port 或 ws(s)://host:port 归一成节点要连的 ws URL（路径固定 /agent）。 */
export function edgeAgentUrl(edgeUrl) {
  const u = new URL(String(edgeUrl).trim());
  if (u.protocol === "http:") u.protocol = "ws:";
  else if (u.protocol === "https:") u.protocol = "wss:";
  else if (u.protocol !== "ws:" && u.protocol !== "wss:") throw new Error(`edge URL 协议不支持: ${u.protocol}`);
  u.pathname = "/agent";
  u.search = "";
  u.hash = "";
  return u.toString();
}

export function parseUpstreamAddress(upstream) {
  const m = /^(\[[^\]]+\]|[^:/\s]+):(\d+)$/.exec(String(upstream ?? "").trim());
  if (!m) return null;
  const host = m[1].replace(/^\[|\]$/g, "");
  const port = Number(m[2]);
  if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
  return { host, port };
}

const STRIP_REQ_HEADERS = new Set(["connection", "keep-alive", "proxy-authenticate", "proxy-authorization", "te", "trailer", "transfer-encoding", "upgrade", "content-length", "host"]);

function localForward(upstream, msg, { timeoutMs = 30_000, maxResponseBytes = 8 * 1024 * 1024 } = {}) {
  return new Promise((resolve, reject) => {
    const addr = parseUpstreamAddress(upstream);
    if (!addr) return reject(Object.assign(new Error(`upstream 非法: ${upstream}`), { code: "bad-upstream" }));
    const headers = {};
    for (const [k, v] of Object.entries(msg.headers && typeof msg.headers === "object" ? msg.headers : {})) {
      const key = String(k).toLowerCase();
      if (STRIP_REQ_HEADERS.has(key) || key.startsWith("x-expose-")) continue;
      if (v !== undefined) headers[key] = v;
    }
    headers.host = `${addr.host}:${addr.port}`;
    const body = msg.body ? Buffer.from(String(msg.body), "base64") : null;
    if (body) headers["content-length"] = String(body.length);
    const req = http.request(
      {
        host: addr.host,
        port: addr.port,
        method: String(msg.method || "GET").toUpperCase(),
        path: String(msg.url || "/"),
        headers,
        timeout: timeoutMs,
      },
      (res) => {
        const chunks = [];
        let size = 0;
        res.on("data", (c) => {
          size += c.length;
          if (size > maxResponseBytes) {
            req.destroy(Object.assign(new Error("upstream response too large"), { code: "response-too-large" }));
            return;
          }
          chunks.push(c);
        });
        res.on("end", () => {
          resolve({
            status: res.statusCode || 502,
            headers: res.headers,
            body: Buffer.concat(chunks).toString("base64"),
          });
        });
        res.on("error", (e) => reject(e));
      },
    );
    req.on("timeout", () => req.destroy(Object.assign(new Error("upstream timeout"), { code: "ETIMEDOUT" })));
    req.on("error", (e) => reject(e));
    if (body && body.length) req.write(body);
    req.end();
  });
}

export function createExposeNodeAgent({
  edgeUrl,
  machineId,
  nodeToken,
  agentVersion = EXPOSE_AGENT_VERSION,
  reconnect = true,
  reconnectBaseMs = 1000,
  reconnectMaxMs = 30_000,
  heartbeatMs = 20_000,
  onState = null,
} = {}) {
  if (!edgeUrl || !machineId || !nodeToken) throw new Error("node agent 需要 edgeUrl / machineId / nodeToken");
  const url = edgeAgentUrl(edgeUrl);
  let ws = null;
  let stopped = false;
  let reconnectTimer = null;
  let heartbeatTimer = null;
  let backoff = reconnectBaseMs;
  const stats = { connected: false, connectedAt: null, connects: 0, reconnects: 0, requests: 0, errors: 0, lastError: null, lastHeartbeatAt: null };

  const notify = (state) => {
    stats.connected = state === "connected";
    if (state === "connected") {
      stats.connectedAt = Date.now();
      stats.connects += 1;
    }
    try {
      onState?.(state, { ...stats });
    } catch {
      /* ignore */
    }
  };

  async function handleRequest(msg) {
    stats.requests += 1;
    let response;
    try {
      response = await localForward(msg.upstream, msg);
    } catch (e) {
      stats.errors += 1;
      response = {
        status: 502,
        headers: { "content-type": "application/json; charset=utf-8" },
        body: Buffer.from(JSON.stringify({ error: `upstream-error: ${e?.code || e?.message || "failed"}` })).toString("base64"),
      };
    }
    if (ws && ws.readyState === 1) {
      try {
        ws.send(JSON.stringify({ type: "http-response", id: msg.id, ...response }));
      } catch {
        stats.errors += 1;
      }
    }
  }

  function clearTimers() {
    if (reconnectTimer) clearTimeout(reconnectTimer);
    reconnectTimer = null;
    if (heartbeatTimer) clearInterval(heartbeatTimer);
    heartbeatTimer = null;
  }

  function scheduleReconnect() {
    if (stopped || !reconnect) return;
    const delay = backoff;
    backoff = Math.min(backoff * 2, reconnectMaxMs);
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      stats.reconnects += 1;
      connect();
    }, delay);
    reconnectTimer.unref?.();
  }

  function connect() {
    if (stopped) return;
    let sock;
    try {
      sock = new WebSocket(url, {
        headers: { "x-expose-machine": machineId, authorization: `Bearer ${nodeToken}` },
        handshakeTimeout: 10_000,
      });
    } catch (e) {
      stats.errors += 1;
      stats.lastError = e?.message || String(e);
      scheduleReconnect();
      return;
    }
    ws = sock;
    sock.on("open", () => {
      backoff = reconnectBaseMs;
      stats.lastError = null;
      notify("connected");
      try {
        sock.send(JSON.stringify({ type: "hello", agentVersion }));
      } catch {
        /* ignore */
      }
      if (heartbeatMs > 0) {
        heartbeatTimer = setInterval(() => {
          if (sock.readyState !== 1) return;
          stats.lastHeartbeatAt = Date.now();
          try {
            sock.send(JSON.stringify({ type: "heartbeat" }));
          } catch {
            /* ignore */
          }
        }, heartbeatMs);
        heartbeatTimer.unref?.();
      }
    });
    sock.on("message", (raw) => {
      let msg = null;
      try {
        msg = JSON.parse(String(raw));
      } catch {
        return;
      }
      if (msg?.type === "http-request" && msg.id) void handleRequest(msg);
    });
    sock.on("close", (code) => {
      if (ws === sock) ws = null;
      if (heartbeatTimer) clearInterval(heartbeatTimer);
      heartbeatTimer = null;
      stats.lastError = stats.lastError ?? `closed:${code}`;
      if (!stopped) notify("disconnected");
      scheduleReconnect();
    });
    sock.on("error", (e) => {
      stats.errors += 1;
      stats.lastError = e?.message || String(e);
    });
  }

  return {
    start() {
      stopped = false;
      connect();
      return this;
    },
    stop() {
      stopped = true;
      clearTimers();
      if (ws) {
        try {
          ws.removeAllListeners();
          ws.close();
        } catch {
          /* ignore */
        }
        ws = null;
      }
      notify("stopped");
    },
    get url() {
      return url;
    },
    get stats() {
      return { ...stats, machineId };
    },
    /** 测试/CLI 用：等到连上（或超时抛出）。 */
    waitForConnection(timeoutMs = 10_000) {
      if (stats.connected) return Promise.resolve();
      return new Promise((resolve, reject) => {
        const t = setTimeout(() => reject(new Error("等待节点连接边缘超时")), timeoutMs);
        const iv = setInterval(() => {
          if (stats.connected) {
            clearTimeout(t);
            clearInterval(iv);
            resolve();
          }
        }, 20);
      });
    },
  };
}

/**
 * 多边缘：同一台机器同时接入多个边缘枢纽（各自一套 edgeUrl + machineId + nodeToken），
 * 每个边缘一条独立出站 agent（重连/心跳/统计各自独立），对外给聚合的 stats 与 waitForConnection。
 * 任一 Hub 故障不影响其它 Hub 的隧道；令牌轮换按 Hub 各自生效。
 */
export function createExposeNodeAgentPool({
  edges,
  agentVersion = EXPOSE_AGENT_VERSION,
  reconnect = true,
  reconnectBaseMs = 1000,
  reconnectMaxMs = 30_000,
  heartbeatMs = 20_000,
  onState = null,
} = {}) {
  const list = (Array.isArray(edges) ? edges : []).filter((e) => e && e.edgeUrl && e.machineId && e.nodeToken);
  if (!list.length) throw new Error("node agent pool 需要至少一个 edge（edgeUrl / machineId / nodeToken）");
  const agents = list.map((e) =>
    createExposeNodeAgent({
      edgeUrl: e.edgeUrl,
      machineId: e.machineId,
      nodeToken: e.nodeToken,
      agentVersion,
      reconnect,
      reconnectBaseMs,
      reconnectMaxMs,
      heartbeatMs,
      onState: (state, st) => onState?.(state, { ...st, edgeUrl: e.edgeUrl }),
    }),
  );
  return {
    start() {
      for (const a of agents) a.start();
      return this;
    },
    stop() {
      for (const a of agents) a.stop();
    },
    get edges() {
      return agents.map((a) => a.url);
    },
    get stats() {
      const per = agents.map((a) => a.stats);
      return {
        edges: per,
        total: per.length,
        connectedCount: per.filter((s) => s.connected).length,
        connected: per.length > 0 && per.every((s) => s.connected),
      };
    },
    waitForConnection(timeoutMs = 10_000) {
      return Promise.all(agents.map((a) => a.waitForConnection(timeoutMs)));
    },
  };
}
