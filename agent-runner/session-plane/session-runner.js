// 沙箱内的单会话 runner（设计 v2 的 L1 层进程）。
//
// 一个进程只服务一个会话，但在「warm 池」里它出生时是未绑定的：先跑起来、监听着 8891、
// 等调度层 POST /bind 告诉它「你现在是哪个会话」。绑定后 /healthz 就能报出会话身份，
// 路由层据此确认「warm 命中 = 真命中了这个会话的沙箱」，而不是盲信池账。
//
// 只依赖 node 标准库：这样它能直接跑在 base-runtime / node 镜像里，不需要 npm install，
// 也不把任何 ACP SDK 拖进沙箱底座（harness 运行时由 harness 镜像自己带）。
//
// 协议：
//   GET  /healthz                → {ok, bound, sessionId, harness, pid}
//   POST /bind    {sessionId, userId, harness, abilityDigest} → 绑定（同会话幂等；异会话 409）
//   POST /unbind  {sessionId}    → 解绑回 warm（会话不匹配 409）
//   POST /turn    {input}        → 执行一轮；未绑 409；没有接 harness 时 501（不伪造成功）
//   POST /cancel  {sessionId}    → 中止进行中的轮次（沙箱内单轮；不在跑就回 not-running）
//   GET  /workspace/export       → 导出 workspace 里的文件（[{path,b64}]），给调度层做 turn 边界快照/COW
//   POST /workspace/restore {files} → 把快照写回 workspace（wake 恢复挂载时用）
import http from "node:http";
import { mkdirSync, readdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createExecHarness } from "./exec-harness.js";

const MAX_BODY = 4 * 1024 * 1024;

// workspace 相对路径规范化：只允许 posix 相对路径（拒绝对路径 / `..` / NUL / 空）。
function safeRelPath(input) {
  if (typeof input !== "string" || !input || input.includes("\0")) return null;
  const s = input.replace(/\\/g, "/");
  if (s.startsWith("/")) return null;
  const parts = [];
  for (const seg of s.split("/")) {
    if (seg === "" || seg === ".") continue;
    if (seg === "..") return null;
    parts.push(seg);
  }
  return parts.length ? parts.join("/") : null;
}

function listWorkspaceFiles(dir, base = dir, out = []) {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const ent of entries) {
    const abs = path.join(dir, ent.name);
    const rel = path.relative(base, abs).split(path.sep).join("/");
    if (ent.isSymbolicLink()) continue;
    if (ent.isDirectory()) listWorkspaceFiles(abs, base, out);
    else if (ent.isFile()) out.push(rel);
  }
  return out.sort();
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    let n = 0;
    const chunks = [];
    req.on("data", (c) => {
      n += c.length;
      if (n > MAX_BODY) {
        reject(Object.assign(new Error("body too large"), { code: "BODY_TOO_LARGE" }));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8").trim();
      if (!raw) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(Object.assign(new Error("invalid json"), { code: "BAD_JSON" }));
      }
    });
    req.on("error", reject);
  });
}

const send = (res, status, body) => {
  const text = JSON.stringify(body);
  res.writeHead(status, { "content-type": "application/json", "content-length": Buffer.byteLength(text) });
  res.end(text);
};

export function createSessionRunner({
  harness,
  sessionId = null,
  userId = null,
  abilityDigest = null,
  // 会话授信（调度层签发、模型出口网关验签）：冷建沙箱从 env 带进来，warm 沙箱 /bind 时给。
  grant = null,
  port = 8891,
  host = "0.0.0.0",
  turnImpl = null,
  workspaceDir = null,
  execLabel = null,
  now = () => Date.now(),
} = {}) {  const startedAt = now();
  const state = {
    harness: harness ?? null,
    bound: Boolean(sessionId),
    sessionId: sessionId ?? null,
    userId: userId ?? null,
    abilityDigest: abilityDigest ?? null,
    boundAt: sessionId ? startedAt : null,
    bindCount: 0,
    turns: 0,
    execReady: typeof turnImpl === "function",
    grant: grant ?? null,
  };
  // 进行中的那一轮（沙箱内单轮纪律：一个会话一个沙箱，一个沙箱同时只跑一轮）。
  let active = null; // { sessionId, startedAt, controller }

  const view = () => ({
    ok: true,
    bound: state.bound,
    sessionId: state.sessionId,
    userId: state.userId,
    harness: state.harness,
    abilityDigest: state.abilityDigest,
    pid: process.pid,
    startedAt,
    execReady: state.execReady,
    // 只报「有没有授信」，永远不把授信值报出来（/healthz 是最容易被 agent 读到的地方）。
    granted: Boolean(state.grant),
    turning: Boolean(active),
    turns: state.turns,
    ...(execLabel ? { exec: execLabel } : {}),
  });

  const handle = async (req, res) => {
    const url = new URL(req.url, "http://runner.local");
    try {
      if (req.method === "GET" && url.pathname === "/healthz") return send(res, 200, view());

      if (req.method === "POST" && url.pathname === "/bind") {
        const body = await readJson(req);
        if (!body.sessionId) return send(res, 400, { ok: false, error: "BAD_REQUEST", detail: "bind 需要 sessionId" });
        if (body.harness && state.harness && body.harness !== state.harness) {
          return send(res, 409, { ok: false, error: "HARNESS_MISMATCH", detail: `这个沙箱是 ${state.harness}，不是 ${body.harness}` });
        }
        if (state.bound && state.sessionId !== body.sessionId) {
          return send(res, 409, { ok: false, error: "ALREADY_BOUND", detail: `已绑定会话 ${state.sessionId}` });
        }
        const idempotent = state.bound && state.sessionId === body.sessionId;
        state.bound = true;
        state.sessionId = String(body.sessionId);
        state.userId = body.userId == null ? state.userId : String(body.userId);
        state.abilityDigest = body.abilityDigest ?? state.abilityDigest;
        if (typeof body.grant === "string" && body.grant) state.grant = body.grant;
        if (!idempotent) {
          state.boundAt = now();
          state.bindCount += 1;
        }
        return send(res, 200, { ...view(), idempotent });
      }

      if (req.method === "POST" && url.pathname === "/unbind") {
        const body = await readJson(req);
        if (!state.bound) return send(res, 200, { ...view(), already: true });
        if (body.sessionId && String(body.sessionId) !== state.sessionId) {
          return send(res, 409, { ok: false, error: "SESSION_MISMATCH", detail: `当前绑定 ${state.sessionId}，不是 ${body.sessionId}` });
        }
        state.bound = false;
        state.sessionId = null;
        state.userId = null;
        state.abilityDigest = null;
        state.boundAt = null;
        // 授信是**会话级**的：退回 warm 池必须清掉，否则下一个会话会捡到上一个会话的授信。
        state.grant = null;
        return send(res, 200, view());
      }

      if (req.method === "POST" && url.pathname === "/turn") {
        const body = await readJson(req);
        if (!state.bound) return send(res, 409, { ok: false, error: "NOT_BOUND", detail: "warm 沙箱还没绑定会话，不能执行轮次" });
        if (typeof turnImpl !== "function") {
          return send(res, 501, { ok: false, error: "NO_HARNESS", detail: "这个沙箱里还没有接上 harness 执行体（没配 FACET_SESSION_TURN_CMD）" });
        }
        if (active) {
          // 单轮纪律：并发进来的是调度层的账算错了，明说，不要偷偷排队把延迟藏起来。
          return send(res, 409, { ok: false, error: "TURN_IN_PROGRESS", detail: `沙箱正在跑会话 ${active.sessionId} 的一轮` });
        }
        const controller = new AbortController();
        const current = { sessionId: state.sessionId, startedAt: now(), controller };
        active = current;
        try {
          const out = await turnImpl({
            sessionId: state.sessionId,
            input: body.input,
            state,
            signal: controller.signal,
            timeoutMs: body.timeoutMs,
            // 每轮上下文：只有当前绑定会话的授信，解绑即无。
            envContext: state.grant ? { grant: state.grant } : {},
          });
          state.turns += 1;
          return send(res, 200, { ok: true, sessionId: state.sessionId, turns: state.turns, output: out ?? null });
        } catch (e) {
          if (e?.code === "TURN_ABORTED") {
            return send(res, 200, { ok: true, cancelled: true, sessionId: state.sessionId, turns: state.turns, detail: "轮次被 /cancel 中止" });
          }
          const status = e?.code === "HARNESS_TIMEOUT" ? 504 : e?.code === "HARNESS_EMPTY" || e?.code === "HARNESS_FAILED" ? 502 : 500;
          return send(res, status, { ok: false, error: e?.code ?? "TURN_FAILED", sessionId: state.sessionId, detail: String(e?.message ?? e), stderrTail: e?.detail?.stderrTail ?? null });
        } finally {
          if (active === current) active = null;
        }
      }

      if (req.method === "POST" && url.pathname === "/cancel") {
        const body = await readJson(req);
        if (body.sessionId && state.sessionId && String(body.sessionId) !== state.sessionId) {
          return send(res, 409, { ok: false, error: "SESSION_MISMATCH", detail: `当前绑定 ${state.sessionId}，不是 ${body.sessionId}` });
        }
        if (!active) return send(res, 200, { ok: true, stopped: "not-running", sessionId: state.sessionId });
        active.controller.abort();
        return send(res, 200, { ok: true, stopped: "cancelled", sessionId: state.sessionId });
      }

      // workspace 导出/还原（6.2）：只认当前绑定会话，路径必须是 workspace 内的相对路径。
      if (req.method === "GET" && url.pathname === "/workspace/export") {
        if (!state.bound) return send(res, 409, { ok: false, error: "NOT_BOUND", detail: "warm 沙箱还没绑定会话，不能导出 workspace" });
        if (!workspaceDir) return send(res, 200, { ok: true, sessionId: state.sessionId, files: [], workspace: false });
        const files = listWorkspaceFiles(workspaceDir).map((rel) => ({ path: rel, b64: readFileSync(path.join(workspaceDir, rel)).toString("base64") }));
        return send(res, 200, { ok: true, sessionId: state.sessionId, files, workspace: true });
      }

      if (req.method === "POST" && url.pathname === "/workspace/restore") {
        const body = await readJson(req);
        if (!state.bound) return send(res, 409, { ok: false, error: "NOT_BOUND", detail: "warm 沙箱还没绑定会话，不能恢复 workspace" });
        if (!workspaceDir) return send(res, 200, { ok: true, sessionId: state.sessionId, restored: 0, workspace: false });
        const files = Array.isArray(body.files) ? body.files : [];
        const root = path.resolve(workspaceDir);
        let restored = 0;
        let bytes = 0;
        for (const f of files) {
          const rel = safeRelPath(f?.path);
          if (!rel) return send(res, 400, { ok: false, error: "BAD_PATH", detail: String(f?.path) });
          const abs = path.resolve(root, rel);
          if (abs !== root && !abs.startsWith(root + path.sep)) return send(res, 400, { ok: false, error: "BAD_PATH", detail: rel });
          const buf = Buffer.from(String(f?.b64 ?? ""), "base64");
          mkdirSync(path.dirname(abs), { recursive: true });
          writeFileSync(abs, buf);
          restored += 1;
          bytes += buf.length;
        }
        return send(res, 200, { ok: true, sessionId: state.sessionId, restored, bytes });
      }

      return send(res, 404, { ok: false, error: "NOT_FOUND", path: url.pathname });
    } catch (e) {
      const code = e?.code === "BAD_JSON" ? 400 : e?.code === "BODY_TOO_LARGE" ? 413 : 500;
      return send(res, code, { ok: false, error: e?.code ?? "INTERNAL", detail: String(e?.message ?? e) });
    }
  };

  const server = http.createServer((req, res) => {
    handle(req, res).catch((e) => send(res, 500, { ok: false, error: "INTERNAL", detail: String(e?.message ?? e) }));
  });

  return {
    server,
    state,
    listen: () =>
      new Promise((resolve) => {
        server.listen(port, host, () => {
          const a = server.address();
          resolve({ port: a.port, host });
        });
      }),
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}

// 进程入口：容器里 `node session-runner.js` 直接跑。
// FACET_SESSION_ID 有值 = 已绑定的冷建沙箱；没有 = warm 池里等待 /bind 的空槽。
// 不能拿 import.meta.url 直接比 `file://${process.argv[1]}`：ConfigMap 卷里的文件是符号链接
// （.../..data/session-runner.js），import.meta.url 是解析后的真路径，会比不相等 → 进程静默退出 0
// （2026-12-31 集群实测：Pod 直接 Succeeded）。两边都 realpath 再比。
const isMain = (() => {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
})();
if (isMain) {
  // 执行体来源：FACET_SESSION_TURN_CMD 是一段 JSON argv（如 ["claude","-p"]），只从**镜像环境**
  // 读，不从请求体读 —— 沙箱里跑什么命令是部署属性，不能由调用方指定。
  const turnHarness = (() => {
    const raw = String(process.env.FACET_SESSION_TURN_CMD || "").trim();
    if (!raw) return null;
    let argv;
    try {
      argv = JSON.parse(raw);
    } catch {
      console.warn("[session-runner] FACET_SESSION_TURN_CMD 不是 JSON argv，执行体不启用（/turn 将答 501）");
      return null;
    }
    if (!Array.isArray(argv) || !argv.length || typeof argv[0] !== "string") return null;
    let extraEnv = {};
    const rawEnv = String(process.env.FACET_SESSION_TURN_ENV || "").trim();
    if (rawEnv) {
      try {
        extraEnv = JSON.parse(rawEnv);
      } catch {
        console.warn("[session-runner] FACET_SESSION_TURN_ENV 不是 JSON 对象，忽略");
        extraEnv = {};
      }
    }
    try {
      return createExecHarness({
        command: argv[0],
        args: argv.slice(1),
        env: extraEnv,
        cwd: process.env.FACET_SESSION_CWD || process.cwd(),
        timeoutMs: Number(process.env.FACET_SESSION_TURN_TIMEOUT_MS || 180_000),
      });
    } catch (e) {
      console.warn(`[session-runner] 执行体构造失败：${e?.message ?? e}`);
      return null;
    }
  })();
  const runner = createSessionRunner({
    harness: process.env.FACET_HARNESS ?? null,
    sessionId: process.env.FACET_SESSION_ID || null,
    userId: process.env.FACET_USER_ID || null,
    abilityDigest: process.env.FACET_ABILITY_DIGEST || null,
    grant: process.env.FACET_SESSION_GRANT || null,
    port: Number(process.env.AGENT_RUNNER_PORT || 8891),
    host: process.env.AGENT_RUNNER_HOST || "0.0.0.0",
    workspaceDir: process.env.FACET_SESSION_WORKSPACE || "/data/ws",
    execLabel: turnHarness ? [turnHarness.command, ...turnHarness.args].join(" ") : null,
    turnImpl: turnHarness
      ? ({ input, signal, timeoutMs, envContext }) => turnHarness.run({ input, signal, timeoutOverrideMs: timeoutMs ?? null, envContext: envContext ?? {} })
      : null,
  });
  await runner.listen();
  const s = runner.state;
  console.log(
    `[session-runner] listening :${process.env.AGENT_RUNNER_PORT || 8891} bound=${s.bound} session=${s.sessionId ?? "-"} harness=${s.harness ?? "-"} exec=${turnHarness ? [turnHarness.command, ...turnHarness.args].join(" ") : "none"}`,
  );
  const stop = () => runner.close().then(() => process.exit(0));
  process.on("SIGTERM", stop);
  process.on("SIGINT", stop);
}
