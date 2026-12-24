// ── Per-cell MCP satellite host (share-mcp-satellites-per-cell) ─────────────
//
// Every dsh runtime used to spawn its own copy of the cell's MCP satellites
// (13 child processes, 65–77Mi each). With `TASK_WORKER_MAX>0` a cell runs a
// main bridge PLUS one runtime per worker slot, so the whole set existed two,
// three, N times over for the SAME cell — same credentials, same data root,
// same owner. Measured: ≈930Mi nominal / ≈450Mi calibrated per dsh; the
// duplicate is what pushed fd-prod to 2845Mi of a 4096Mi pod and made the
// memory gate refuse the next cell's wake.
//
// This host owns ONE copy per cell and re-exposes each satellite as its own
// streamable-http endpoint (`/<name>/mcp`), because dsh composes one MCP client
// entry per server name — merging them into a single endpoint would collapse
// distinct server identities and collide tool names.
//
// Scope (design.md F2): only satellites whose startup env is cell-level are
// shareable. Member-scoped ones (library collections, websearch user key,
// fd-memory member token) and session-scoped `actions` (DSH_SESSION_ID) MUST
// stay per-runtime — pairing them through here would show one member's view to
// another.
//
// Stateless on purpose: one transport per HTTP request (the library-mcp
// precedent). Tools/list and tools/call are request/response; forwarding the
// satellites' own progress notifications is deliberately out of scope for v1
// and noted as a follow-up rather than silently dropped mid-stream.

import { createServer } from "node:http";
import { timingSafeEqual } from "node:crypto";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { CallToolRequestSchema, ErrorCode, ListToolsRequestSchema, McpError } from "@modelcontextprotocol/sdk/types.js";
import { FLEET_BRIDGE_ARG, FLEET_IDENTITY_ARG } from "./fleet-mcp-hints.js";

const SERVICE_VERSION = "1.0.0";
// A satellite request that exceeds this bound is a stuck satellite, not a slow
// one: normal tool calls complete in seconds (measured 2-8s), and the GET SSE
// stream a dsh opens during handshake should close within seconds too. 10
// minutes let one hung child hold a cell's MCP lane hostage (prod: a fleet
// GET that hung 436s and pinned the whole cell's wake path).
const REQUEST_TIMEOUT_MS = 60000;

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      const raw = Buffer.concat(chunks).toString();
      if (!raw) return resolve(undefined);
      try {
        resolve(JSON.parse(raw));
      } catch (err) {
        reject(err);
      }
    });
    req.on("error", reject);
  });
}

// `satellites`: [{ name, command, args, env, cwd }] — the same shape the
// composed mcp patch carries, so the host never re-derives composition.
export function createMcpSatelliteHost({
  satellites = [],
  host = "127.0.0.1",
  port = 0,
  logger = console,
  authToken = null,
  rbac = null,
} = {}) {
  const clients = new Map(); // name -> Client
  const specs = new Map(); // name -> spec
  const startedAt = Date.now();
  let httpServer = null;
  let boundPort = null;
  let stopping = false;
  let satellitesSettled = Promise.resolve();
  let calls = 0;
  let rbacDenied = 0;
  const rbacEnabled = Boolean(rbac);
  if (rbacEnabled && typeof (rbac.decide ?? rbac.authorize) !== "function") {
    logger.warn("[satellite-host] rbac adapter has no decide(); all tool calls will fail closed");
  }

  // "Loopback" is not an identity: any process in this container can POST here.
  // Callers prove they are the cell (not a prompt-injected tool) with the
  // shared token; without it the X-Fleet-* headers are caller-supplied claims
  // and MUST NOT be trusted. Fail closed: a host started without a token
  // rejects every endpoint request, so forgetting to configure one can never
  // mean "open to all".
  const requiredToken = authToken ? String(authToken) : null;
  if (!requiredToken) {
    logger.warn("[satellite-host] no authToken configured — endpoint requests are rejected (fail-closed)");
  }
  function authorized(req) {
    if (!requiredToken) return false;
    const got = req.headers["x-fleet-host-token"];
    if (typeof got !== "string" || got.length !== requiredToken.length) return false;
    return timingSafeEqual(Buffer.from(got), Buffer.from(requiredToken));
  }

  async function startSatellite(spec) {
    // Register the spec BEFORE connecting: a satellite that fails to start must
    // be reported as down, not silently absent from the health face (a missing
    // entry reads like "we never intended to serve it").
    specs.set(spec.name, spec);
    const transport = new StdioClientTransport({
      command: spec.command,
      args: spec.args ?? [],
      env: spec.env ?? process.env,
      ...(spec.cwd ? { cwd: spec.cwd } : {}),
      stderr: "inherit",
    });
    const client = new Client({ name: `satellite-host:${spec.name}`, version: SERVICE_VERSION }, { capabilities: {} });
    // A satellite that dies AFTER startup must leave the registry, or health
    // keeps claiming `up:true` for a corpse and every call surfaces the SDK's
    // generic "Not connected" instead of our own reason. (Found while writing
    // the failure-domain test: the process was SIGKILLed and health still lied.)
    const onGone = (why) => {
      if (clients.get(spec.name) !== client) return;
      clients.delete(spec.name);
      logger.warn(`[satellite-host] ${spec.name} went away (${why}); its endpoint now reports not running`);
    };
    client.onclose = () => onGone("client closed");
    transport.onclose = () => onGone("transport closed");
    await client.connect(transport);
    clients.set(spec.name, client);
    return client;
  }

  // One local MCP server per request, whose handlers forward to the named
  // satellite. Stateless: nothing survives the response, so a satellite restart
  // needs no session bookkeeping (the caller's next request re-lists tools).
  // Per-request caller identity (fix-report-attribution-concurrency 2.1，2026-11-12
  // 生产修正)：共用卫星读不到调用方的 env——它一个 cell 只有一份，被所有 runtime
  // 共用。而报数归属需要的岗位坐标是**逐 runtime** 的（服务端写进该成员的私有
  // patch），所以它随 patch 的 headers 进来，在这里按请求读出来，作为保留参数
  // 交给卫星。
  //
  // 保留键 __fleetIdentity 的权威来源只有 header：调用方在 arguments 里自带的同名
  // 键一律先删掉再写入（否则模型可以自己填一个别人的 memberId——那正是这条协议要
  // 防的伪造）。没有这三个 header 的请求不注入，卫星回落到自己的 env / 不自报。
  // 保留键只在这里定义一次（与 server/fleet-mcp-hints.js 同源），卫星侧读同一个常量。
  function fleetIdentityFromHeaders(headers = {}) {
    const fleetId = headers["x-fleet-fleet-id"];
    const memberId = headers["x-fleet-member-id"];
    if (!fleetId || !memberId) return null;
    const persona = headers["x-fleet-persona"];
    return { fleetId: String(fleetId), memberId: String(memberId), ...(persona ? { persona: String(persona) } : {}) };
  }

  // Per-request bridge coordinates (add-fleet-bridge-endpoint-for-agent-runner
  // 2.1, owner added by 4.4). Same rule as the identity above, for the same
  // reason: this host serves one child per cell, so the child cannot hold a
  // per-caller secret in its own env — the satellite-sharing audit fails the
  // build when a shareable satellite reads a secret-shaped env. The runner's row
  // carries the mount base, its bearer and the owner in headers, they arrive
  // here, and the reserved key is stripped from whatever the model supplied
  // before being written back.
  //
  // The owner is what makes one shared child correct for many homes: the row is
  // built per agent (manager.js `#withFleetBridge`), so `x-fleet-bridge-owner`
  // names whose fleets this caller may read, and the gateway picks THAT owner's
  // cell. Without it a single child would answer every home with whichever cell
  // happened to be first — one owner's report landing in another's ledger.
  function fleetBridgeFromHeaders(headers = {}) {
    const base = headers["x-fleet-bridge-base"];
    if (!base) return null;
    const token = headers["x-fleet-bridge-token"];
    const owner = headers["x-fleet-bridge-owner"];
    return {
      base: String(base),
      ...(token ? { token: String(token) } : {}),
      ...(owner ? { owner: String(owner).trim().toLowerCase() } : {}),
    };
  }

  // 统一 RBAC adapter：tools/list 做工具面投影，tools/call 在转发前裁决；
  // adapter 抛错或返回格式非法时 fail-closed。未注入 rbac 时保持旧行为。
  async function decideTool({ name, tool, args, headers, principal, phase }) {
    if (!rbacEnabled) return { allowed: true };
    const decide = rbac.decide ?? rbac.authorize;
    if (typeof decide !== "function") {
      return { allowed: false, verdict: "default-deny", reason: "RBAC adapter 未提供 decide（fail-closed）" };
    }
    try {
      const out = await decide({ principal, server: name, tool, args: args ?? {}, headers, phase });
      if (!out || typeof out.allowed !== "boolean") {
        return { allowed: false, verdict: "default-deny", reason: "RBAC adapter 返回格式非法（fail-closed）" };
      }
      return out;
    } catch (err) {
      return { allowed: false, verdict: "default-deny", reason: `RBAC 裁决异常（fail-closed）：${err?.message || err}` };
    }
  }

  function rbacDenialMessage(auth) {
    const detail = auth.reason || auth.verdict || "permission denied";
    const policy = auth.policyId ? ` [${auth.policyId}]` : "";
    return `RBAC_DENIED: ${detail}${policy}`;
  }

  function buildEndpoint(name, fleetIdentity = null, fleetBridge = null, requestHeaders = {}, principal = null) {
    const server = new Server({ name, version: SERVICE_VERSION }, { capabilities: { tools: {} } });
    server.setRequestHandler(ListToolsRequestSchema, async () => {
      const client = clients.get(name);
      if (!client) throw new McpError(ErrorCode.InternalError, `satellite "${name}" is not running`);
      // listTools has no caller signal; race it against the same bound so a
      // hung child cannot stall tools/list forever.
      const listed = await new Promise((resolve, reject) => {
        const t = setTimeout(() => reject(new McpError(ErrorCode.InternalError, `satellite "${name}" listTools timed out`)), REQUEST_TIMEOUT_MS);
        client.listTools().then(
          (r) => { clearTimeout(t); resolve(r); },
          (e) => { clearTimeout(t); reject(e); },
        );
      });
      if (!rbacEnabled) return listed;
      const tools = Array.isArray(listed?.tools) ? listed.tools : [];
      const kept = [];
      for (const tool of tools) {
        const auth = await decideTool({
          name,
          tool: tool?.name,
          args: {},
          headers: requestHeaders,
          principal,
          phase: "list",
        });
        if (auth.allowed) kept.push(tool);
      }
      return { ...listed, tools: kept };
    });
    server.setRequestHandler(CallToolRequestSchema, async (request, extra) => {
      const client = clients.get(name);
      if (!client) throw new McpError(ErrorCode.InternalError, `satellite "${name}" is not running`);
      calls += 1;
      // 先剥掉调用方自带的保留键，再按 header 写回：模型改不了归属坐标。
      const {
        [FLEET_IDENTITY_ARG]: _forgedIdentity,
        [FLEET_BRIDGE_ARG]: _forgedBridge,
        ...args
      } = request.params.arguments ?? {};
      if (rbacEnabled) {
        const auth = await decideTool({
          name,
          tool: request.params.name,
          args,
          headers: requestHeaders,
          principal,
          phase: "call",
        });
        if (!auth.allowed) {
          rbacDenied += 1;
          throw new McpError(ErrorCode.InvalidRequest, rbacDenialMessage(auth));
        }
      }
      const forwarded = {
        ...args,
        ...(fleetIdentity ? { [FLEET_IDENTITY_ARG]: fleetIdentity } : {}),
        ...(fleetBridge ? { [FLEET_BRIDGE_ARG]: fleetBridge } : {}),
      };
      try {
        return await client.callTool(
          { name: request.params.name, arguments: forwarded },
          undefined,
          { signal: extra.signal, timeout: REQUEST_TIMEOUT_MS, resetTimeoutOnProgress: true },
        );
      } catch (err) {
        if (err instanceof McpError) throw err;
        throw new McpError(ErrorCode.InternalError, err?.message || String(err));
      }
    });
    return server;
  }

  async function handle(req, res) {
    const url = new URL(req.url || "/", `http://${host}:${boundPort ?? port}`);
    if (url.pathname === "/healthz") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          ok: [...clients.keys()].length === [...specs.keys()].length && specs.size > 0,
          uptimeMs: Date.now() - startedAt,
          calls,
          rbac: rbacEnabled ? { enabled: true, denied: rbacDenied } : { enabled: false, denied: 0 },
          satellites: [...specs.keys()].map((n) => ({ name: n, up: clients.has(n) })),
        }),
      );
      return;
    }
    const m = url.pathname.match(/^\/([A-Za-z0-9._-]+)\/mcp$/);
    // Route on the DECLARED set, not the live one: a satellite that died must
    // answer "not running" (something the caller can act on), not "unknown
    // endpoint" (which reads as a configuration mistake). Only a name we never
    // declared is a 404.
    if (!m || !specs.has(m[1])) {
      res.writeHead(404, { "content-type": "application/json" }).end(JSON.stringify({ error: "unknown satellite endpoint" }));
      return;
    }
    // Credential check BEFORE any identity header is read: a request without
    // the shared token cannot impersonate a post just by setting X-Fleet-*.
    if (!authorized(req)) {
      res.writeHead(401, { "content-type": "application/json" }).end(JSON.stringify({ error: "unauthorized" }));
      return;
    }
    const name = m[1];
    if (!clients.has(name)) {
      const reason = `satellite "${name}" is not running`;
      if (req.method === "POST") {
        // Mirror the transport's own failure shape (200 + JSON-RPC error in an
        // SSE frame) so callers see one consistent contract either way.
        res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
        res.end(`event: message\ndata: ${JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32603, message: reason } })}\n\n`);
        return;
      }
      res.writeHead(503, { "content-type": "application/json" }).end(JSON.stringify({ error: reason }));
      return;
    }
    let body;
    if (req.method === "POST") {
      try {
        body = await readJsonBody(req);
      } catch {
        res.writeHead(400, { "content-type": "application/json" }).end(JSON.stringify({ error: "invalid json" }));
        return;
      }
    }
    const requestHeaders = req.headers ?? {};
    let principal = null;
    if (rbacEnabled && typeof rbac.resolvePrincipal === "function") {
      try {
        principal = rbac.resolvePrincipal(requestHeaders);
      } catch {
        principal = null;
      }
    }
    const server = buildEndpoint(
      name,
      fleetIdentityFromHeaders(requestHeaders),
      fleetBridgeFromHeaders(requestHeaders),
      requestHeaders,
      principal,
    );
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    const reqT0 = Date.now();
    // A hung satellite must not hold the request open forever: a GET SSE stream
    // that the client keeps alive, or a tools/list whose child never answers,
    // both resolve here only when the stream ends. Cap the whole exchange.
    // A GET here is the MCP SSE notification stream: the client holds it open
    // for the life of the session, so a total-duration cap kills a healthy
    // stream (2026-12-05: 60s × several endpoints serialised into 272s of
    // first-response latency while generation took 2s). POST is a request and
    // must answer, so it keeps the hard cap. GET gets an IDLE cap: a stream
    // that sends no bytes for the whole window is dead, one that ticks is not.
    let timedOut = false;
    const isStream = req.method === "GET";
    let timer = null;
    const arm = () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        timedOut = true;
        if (!res.headersSent) {
          res.writeHead(504, { "content-type": "application/json" });
          res.end(JSON.stringify({ error: "request timed out" }));
        } else {
          res.destroy();
        }
      }, REQUEST_TIMEOUT_MS);
    };
    if (!isStream) arm();
    else if (typeof res.on === "function") {
      // Re-arm on every chunk the transport writes, so only true silence trips it.
      const write = res.write.bind(res);
      res.write = (...a) => { arm(); return write(...a); };
      arm();
    }
    res.on("close", () => {
      clearTimeout(timer);
      transport.close().catch(() => {});
      server.close().catch(() => {});
    });
    try {
      await server.connect(transport);
      await transport.handleRequest(req, res, body);
      clearTimeout(timer);
      // Per-request timing: during a dsh cold boot the 13 endpoints each get
      // initialize + tools/list; these lines show how much of the ~30s handshake
      // is the MCP side vs dsh's own profile compose (reduce-cold-boot task 3).
      logger.log(`[satellite-host] req ${name} ${req.method} ${Date.now() - reqT0}ms`);
    } catch (err) {
      clearTimeout(timer);
      if (timedOut) return;
      logger.error(`[satellite-host] ${name} request failed after ${Date.now() - reqT0}ms: ${err?.message || err}`);
      if (!res.headersSent) {
        res.writeHead(500, { "content-type": "application/json" });
        res.end(JSON.stringify({ jsonrpc: "2.0", error: { code: -32603, message: "internal error" }, id: null }));
      }
    }
  }

  return {
    get port() {
      return boundPort ?? port;
    },
    get names() {
      return [...specs.keys()];
    },
    // Singleton guard (keep-one-satellite-host-per-cell): a retry path can
    // reach host creation twice; callers must be able to tell a dead/stopping
    // host from a live one before deciding to reuse vs rebuild.
    isStopping() {
      return stopping;
    },
    whenSettled() {
      return satellitesSettled;
    },
    health() {
      return {
        ok: specs.size > 0 && [...specs.keys()].every((n) => clients.has(n)),
        satellites: [...specs.keys()].map((n) => ({ name: n, up: clients.has(n) })),
        calls,
      };
    },
    async start({ awaitSatellites = true } = {}) {
      stopping = false;
      // Bind FIRST, connect second. A request that arrives while a satellite is
      // still connecting gets the declared-set "not running" answer (the same
      // shape as a satellite that died), so the port is usable the moment this
      // resolves regardless of how long the children take.
      httpServer = createServer((req, res) => void handle(req, res));
      await new Promise((resolve, reject) => {
        httpServer.once("error", reject);
        httpServer.listen(port, host, () => {
          boundPort = httpServer.address().port;
          resolve();
        });
      });
      logger.log(
        `[satellite-host] listening on ${host}:${boundPort} (${satellites.length} satellite(s) connecting; ` +
          `one copy per cell, dsh generations attach by url)`,
      );
      // Start the satellites CONCURRENTLY. Each is an independent stdio MCP
      // connect (startSatellite awaits client.connect); starting them serially
      // summed their handshakes into the cell's wake/boot time. cordis mounts
      // its plugin rows the same way (Promise.all). Fail-open per satellite is
      // preserved — one broken server must not take the rest down, and the
      // caller keeps its stdio fallback.
      satellitesSettled = Promise.all(
        satellites.map(async (spec) => {
          const t0 = Date.now();
          try {
            await startSatellite(spec);
            // Per-satellite connect timing — names the slow one in the cell's
            // boot log (cold-boot: Promise.all = max, so the slowest dominates).
            logger.log(`[satellite-host] ${spec.name} up in ${Date.now() - t0}ms`);
          } catch (err) {
            logger.error(`[satellite-host] ${spec.name} failed to start after ${Date.now() - t0}ms: ${err?.message || err}`);
          }
        }),
      );
      // awaitSatellites=false is the cell-boot path: 41 satellite children take
      // 6-27s under a cold pod, and the dsh child needs the URL (not the tools)
      // to start. The dsh handshake reaches these endpoints seconds later and
      // mcp-client's reconnect covers whichever are still connecting.
      if (awaitSatellites) await satellitesSettled;
      return this;
    },
    async stop() {
      stopping = true;
      for (const [name, client] of [...clients.entries()]) {
        try {
          await client.close();
        } catch (err) {
          logger.warn(`[satellite-host] ${name} close failed: ${err?.message || err}`);
        }
        clients.delete(name);
      }
      if (httpServer) {
        const h = httpServer;
        httpServer = null;
        await new Promise((r) => {
          h.close(r);
          h.closeAllConnections?.();
        });
      }
      void stopping;
    },
  };
}
