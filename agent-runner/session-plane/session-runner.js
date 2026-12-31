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
import http from "node:http";
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";

const MAX_BODY = 4 * 1024 * 1024;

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
  port = 8891,
  host = "0.0.0.0",
  turnImpl = null,
  now = () => Date.now(),
} = {}) {
  const startedAt = now();
  const state = {
    harness: harness ?? null,
    bound: Boolean(sessionId),
    sessionId: sessionId ?? null,
    userId: userId ?? null,
    abilityDigest: abilityDigest ?? null,
    boundAt: sessionId ? startedAt : null,
    bindCount: 0,
    turns: 0,
  };

  const view = () => ({
    ok: true,
    bound: state.bound,
    sessionId: state.sessionId,
    userId: state.userId,
    harness: state.harness,
    abilityDigest: state.abilityDigest,
    pid: process.pid,
    startedAt,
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
        return send(res, 200, view());
      }

      if (req.method === "POST" && url.pathname === "/turn") {
        const body = await readJson(req);
        if (!state.bound) return send(res, 409, { ok: false, error: "NOT_BOUND", detail: "warm 沙箱还没绑定会话，不能执行轮次" });
        if (typeof turnImpl !== "function") {
          return send(res, 501, { ok: false, error: "NO_HARNESS", detail: "这个沙箱里还没有接上 harness 执行体（轮次执行属 5.3 的后续接线）" });
        }
        const out = await turnImpl({ sessionId: state.sessionId, input: body.input, state });
        state.turns += 1;
        return send(res, 200, { ok: true, sessionId: state.sessionId, turns: state.turns, output: out ?? null });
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
  const runner = createSessionRunner({
    harness: process.env.FACET_HARNESS ?? null,
    sessionId: process.env.FACET_SESSION_ID || null,
    userId: process.env.FACET_USER_ID || null,
    abilityDigest: process.env.FACET_ABILITY_DIGEST || null,
    port: Number(process.env.AGENT_RUNNER_PORT || 8891),
    host: process.env.AGENT_RUNNER_HOST || "0.0.0.0",
  });
  await runner.listen();
  const s = runner.state;
  console.log(`[session-runner] listening :${process.env.AGENT_RUNNER_PORT || 8891} bound=${s.bound} session=${s.sessionId ?? "-"} harness=${s.harness ?? "-"}`);
  const stop = () => runner.close().then(() => process.exit(0));
  process.on("SIGTERM", stop);
  process.on("SIGINT", stop);
}
