// 沙箱内凭证注入出口（egress sidecar）回归。
//
// 全是真 HTTP / 真 HTTPS / 真 SSE：上游是本地起的服务器，客户端是本地起的
// http.request。不打桩、不 mock —— 这个模块的整个价值就在「真实地把凭证补上
// 而客户端从没见过它」，用桩测等于什么都没测。
//
// 用例：
//  1. 注入：客户端带假 key，上游只看到真 key（假 key 被摘掉并计数）
//  2. 只摘凭证头：普通头/查询串/请求体原样到上游
//  3. 流式：SSE 三块逐块穿过（第一块到得比「上游发完」早）
//  4. 未知前缀 404，上游一次都没被打到
//  5. 方法不在名单 405，上游一次都没被打到
//  6. 超大请求体 413，上游不完整投递
//  7. 上游超时 504 UPSTREAM_TIMEOUT
//  8. 上游连不上 502 UPSTREAM_ERROR
//  9. /healthz 只报前缀/头名，**不含注入值**
// 10. 日志里不含注入值（只含头名与计数字段）
// 11. 路由表不合格就整体拒绝（缺 env / 前缀不规范 / 重复前缀 / upstream 非法）
// 12. 会话授信（grant）：无头 401 / 坏签 401 / 过期 401 / 有效 grant 200 且只记 sid 不记 token；
//     路由要求授信却没配 grantKey 直接拒绝起服
// 13. 真模型一轮（`REAL_LLM=1` 时跑）：客户端用假 key 打代理 → 真上游真回答
//
// 用法：node scripts/test-egress-sidecar.mjs
//       REAL_UPSTREAM=1 node scripts/test-egress-sidecar.mjs  # 额外跑真公网 TLS 上游
//       REAL_LLM_KEY=... node scripts/test-egress-sidecar.mjs # 额外跑真模型（没给就跳过，不假装成功）
import http from "node:http";
import { assertEgressSidecarRoutes, createEgressSidecar, mintGrant, SIDECAR_CODES, verifyGrant } from "../agent-runner/session-plane/egress-sidecar.js";

let pass = 0;
let fail = 0;
const check = (cond, msg) => {
  if (cond) {
    pass += 1;
    console.log(`✔ ${msg}`);
  } else {
    fail += 1;
    console.error(`✗ ${msg}`);
  }
};

const SECRET = "sk-real-0000000000000000deadbeef";
const listen = (server) => new Promise((r) => server.listen(0, "127.0.0.1", () => r(server.address().port)));
const get = (port, path, { method = "GET", headers = {}, body = null } = {}) =>
  new Promise((resolve, reject) => {
    const req = http.request({ host: "127.0.0.1", port, path, method, headers }, (res) => {
      const chunks = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString() }));
    });
    req.on("error", reject);
    if (body) req.write(body);
    req.end();
  });

// ── 上游：记录它看到的东西 ─────────────────────────────────────────────────
const seen = [];
const upstream = http.createServer((req, res) => {
  const chunks = [];
  req.on("data", (c) => chunks.push(c));
  req.on("end", () => {
    seen.push({ method: req.method, url: req.url, headers: req.headers, body: Buffer.concat(chunks).toString() });
    if (req.url.startsWith("/sse")) {
      res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
      res.write("data: {\"n\":1}\n\n");
      setTimeout(() => {
        res.write("data: {\"n\":2}\n\n");
        setTimeout(() => {
          res.write("data: {\"done\":true}\n\n");
          res.end();
        }, 120);
      }, 120);
      return;
    }
    if (req.url.startsWith("/slow")) {
      setTimeout(() => {
        res.writeHead(200, { "content-type": "text/plain" });
        res.end("too late");
      }, 4000);
      return;
    }
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ ok: true, path: req.url }));
  });
});
const upstreamPort = await listen(upstream);

const logs = [];
const log = (e) => logs.push(JSON.stringify(e));

const routes = [
  {
    prefix: "/llm",
    upstream: `http://127.0.0.1:${upstreamPort}`,
    inject: { authorization: `Bearer ${SECRET}`, "x-real-model": "deepseek-v4-flash" },
    methods: ["GET", "POST"],
  },
  { prefix: "/llm/sse", upstream: `http://127.0.0.1:${upstreamPort}/sse`, inject: { authorization: `Bearer ${SECRET}` } },
  { prefix: "/slow", upstream: `http://127.0.0.1:${upstreamPort}/slow`, inject: { authorization: `Bearer ${SECRET}` } },
];
const sidecar = createEgressSidecar({ routes, port: 0, host: "127.0.0.1", log, upstreamTimeoutMs: 800, maxBodyBytes: 1024 });
await sidecar.listen();
const port = sidecar.server.address().port;

// 1/2 注入 + 只摘凭证头
{
  seen.length = 0;
  const res = await get(port, "/llm/v1/chat/completions?x=1", {
    method: "POST",
    headers: { authorization: "Bearer sk-fake-client-key", "x-api-key": "sk-fake-2", "content-type": "application/json", "x-trace": "t-1" },
    body: JSON.stringify({ hello: "world" }),
  });
  check(res.status === 200, `注入路由能通（status=${res.status}）`);
  const hit = seen.at(-1);
  check(hit?.headers.authorization === `Bearer ${SECRET}`, "上游拿到的是代理注入的真凭证");
  check(!JSON.stringify(hit?.headers).includes("sk-fake"), "客户端带的假 key 没有透传到上游（被摘掉）");
  check(hit?.headers["x-real-model"] === "deepseek-v4-flash", "静态注入头也补上了");
  check(hit?.headers["x-trace"] === "t-1", "普通头原样透传");
  check(hit?.url === "/v1/chat/completions?x=1", `前缀被剥掉、查询串保留（${hit?.url}）`);
  check(hit?.body === JSON.stringify({ hello: "world" }), "请求体原样到达上游");
  check(sidecar.stats().injected === 1 && sidecar.stats().stripped === 1, "统计记了注入与摘除各一次");
}

// 2b 注入值里的 ${env:NAME} 在字符串中间也要被替换（真集群冒烟抓到过的 bug）
{
  const sc = createEgressSidecar({
    routes: [{ prefix: "/llm", upstream: `http://127.0.0.1:${upstreamPort}`, inject: { authorization: "Bearer ${env:MODEL_KEY}" }, methods: ["POST"] }],
    env: { MODEL_KEY: SECRET },
    port: 0,
    host: "127.0.0.1",
    log,
  });
  await sc.listen();
  seen.length = 0;
  const res = await get(sc.server.address().port, "/llm/v1/echo", { method: "POST", headers: { authorization: "Bearer sk-placeholder" }, body: "{}" });
  check(res.status === 200 && seen.at(-1)?.headers.authorization === `Bearer ${SECRET}`, "注入值里的 ${env:NAME} 在字符串中间被正确替换成真凭证");
  check(!JSON.stringify(seen.at(-1)?.headers ?? {}).includes("env:"), "上游没有收到未替换的 ${env:...} 字面量");
  await sc.close();
}

// 3 流式
{
  const t0 = Date.now();
  let firstAt = null;
  const body = await new Promise((resolve, reject) => {
    const req = http.request({ host: "127.0.0.1", port, path: "/llm/sse/stream", method: "GET" }, (res) => {
      let buf = "";
      res.on("data", (c) => {
        buf += c.toString();
        if (firstAt === null && buf.includes('"n":1')) firstAt = Date.now() - t0;
      });
      res.on("end", () => resolve(buf));
    });
    req.on("error", reject);
    req.end();
  });
  check(firstAt !== null && firstAt < 250, `第一块是「流出来」的而不是最后一起给的（${firstAt}ms 就收到了）`);
  check(body.includes('"n":2'), "SSE 中间块也到了客户端");
  check(body.includes('"done":true'), "SSE 收尾块到达");
}

// 4 未知前缀
{
  seen.length = 0;
  const res = await get(port, "/openai/v1/chat", { method: "POST" });
  check(res.status === 404 && JSON.parse(res.body).error === SIDECAR_CODES.ROUTE_NOT_FOUND, "未知前缀 404 ROUTE_NOT_FOUND");
  check(seen.length === 0, "未知前缀一次都没打到上游（不兜底转发）");
}

// 5 方法不允许
{
  seen.length = 0;
  const res = await get(port, "/llm/v1/chat", { method: "DELETE" });
  check(res.status === 405 && JSON.parse(res.body).error === SIDECAR_CODES.METHOD_NOT_ALLOWED, "方法不在名单 405");
  check(seen.length === 0, "被拒的方法没有打到上游");
}

// 6 请求体过大（chunked 中途超限 / 显式 Content-Length 前置拒绝，两条路都必须回 413）
{
  seen.length = 0;
  const res = await get(port, "/llm/v1/chat", { method: "POST", body: "x".repeat(4096) });
  check(res.status === 413 && JSON.parse(res.body).error === SIDECAR_CODES.BODY_TOO_LARGE, "请求体超限 413");
  check((seen.at(-1)?.body?.length ?? 0) < 4096, "超限请求体没有被完整投递给上游");

  const seenBeforeDeclared = seen.length;
  const big = "y".repeat(4096);
  const declared = await get(port, "/llm/v1/chat", {
    method: "POST",
    headers: { "content-length": String(big.length) },
    body: big,
  });
  check(declared.status === 413 && JSON.parse(declared.body).error === SIDECAR_CODES.BODY_TOO_LARGE, "显式 Content-Length 超限同样 413");
  check(seen.length === seenBeforeDeclared, "前置拒绝时上游一次都没被打到");
}

// 7 上游超时
{
  const res = await get(port, "/slow/v1/chat", { method: "GET" });
  check(res.status === 504 && JSON.parse(res.body).error === SIDECAR_CODES.UPSTREAM_TIMEOUT, "上游超时 504 UPSTREAM_TIMEOUT");
}

// 8 上游连不上
{
  const dead = createEgressSidecar({
    routes: [{ prefix: "/dead", upstream: "http://127.0.0.1:1", inject: { authorization: `Bearer ${SECRET}` } }],
    port: 0,
    host: "127.0.0.1",
    log,
  });
  await dead.listen();
  const res = await get(dead.server.address().port, "/dead/v1", { method: "GET" });
  check(res.status === 502 && JSON.parse(res.body).error === SIDECAR_CODES.UPSTREAM_ERROR, "上游连不上 502 UPSTREAM_ERROR");
  await dead.close();
}

// 9/10 不泄漏
{
  const res = await get(port, "/healthz", { method: "GET" });
  const body = res.body;
  check(res.status === 200 && JSON.parse(body).ok === true, "/healthz 200");
  check(!body.includes(SECRET), "/healthz 不包含注入值（只报头名）");
  check(JSON.parse(body).routes.some((r) => r.prefix === "/llm" && r.inject.includes("authorization")), "/healthz 报了注入头名");
  check(!logs.join("\n").includes(SECRET), "日志里没有注入值");
  check(logs.join("\n").includes("bytes_out"), "日志里只有头名与计数");
}

// 11 配置不合格整体拒绝
{
  const bad = [
    [{ prefix: "llm", upstream: "https://a.b" }, "前缀不是 / 开头"],
    [{ prefix: "/a", upstream: "not a url" }, "upstream 不是绝对 URL"],
    [{ prefix: "/a", upstream: "file:///etc/passwd" }, "upstream 协议非法"],
    [{ prefix: "/a", upstream: "https://a.b" }, { prefix: "/a", upstream: "https://c.d" }, "重复前缀"],
    [{ prefix: "/a", upstream: "https://a.b", inject: { authorization: "${env:NOPE_NOT_SET}" } }, "注入引用的 env 缺失"],
  ];
  let rejected = 0;
  for (const [r, why] of bad) {
    try {
      assertEgressSidecarRoutes(r, {});
      console.error(`  本该拒绝：${why}`);
    } catch {
      rejected += 1;
    }
  }
  check(rejected === bad.length, `不合格路由表全部整体拒绝（${rejected}/${bad.length}）`);
  let emptyRejected = false;
  try {
    assertEgressSidecarRoutes([], {});
  } catch {
    emptyRejected = true;
  }
  check(emptyRejected, "空表也被拒绝（不能起一个什么都不通的代理假装健康）");
}

// 12 真公网 TLS 往返：证明代理是「终结这一跳、用 https 重新打到真上游」，
//    不是只在本机自嗨。上游用 api.github.com/zen（公开、免鉴权、返回一句话）。
if (process.env.REAL_UPSTREAM === "1") {
  const net = createEgressSidecar({
    routes: [{ prefix: "/gh", upstream: "https://api.github.com", inject: { "user-agent": "facet-egress-sidecar-smoke" }, methods: ["GET"] }],
    port: 0,
    host: "127.0.0.1",
    log,
    upstreamTimeoutMs: 15000,
  });
  await net.listen();
  const res = await get(net.server.address().port, "/gh/zen", { method: "GET" });
  check(res.status === 200 && res.body.trim().length > 0, `真公网 TLS 上游往返成功（status=${res.status}，正文 ${res.body.trim().length} 字）`);
  check(net.stats().injected === 1, "真上游这次也走了注入路径");
  await net.close();
} else {
  console.log("（跳过真公网 TLS 用例：REAL_UPSTREAM!=1）");
}

// 13 真模型一轮（需要有效模型凭证；本机没有，所以默认跳过 —— 不拿假 key 假装成功）
// ── 12. 会话授信（grant）───────────────────────────────────────────────
{
  const GKEY = "grant-signing-key-0001";
  const envGr = { MODEL_API_KEY: SECRET };
  const gside = createEgressSidecar({
    routes: [{ prefix: "/llm", upstream: `http://127.0.0.1:${upstreamPort}/`, requireGrant: true, inject: { authorization: "Bearer ${env:MODEL_API_KEY}" } }],
    env: envGr,
    grantKey: GKEY,
    port: 0,
    host: "127.0.0.1",
    log: () => {},
  });
  await gside.listen();
  const gp = gside.server.address().port;
  const before = seen.length;

  const r0 = await get(gp, "/llm/v1/chat", { method: "POST", headers: { authorization: "Bearer sk-placeholder" }, body: "{}" });
  check(r0.status === 401 && JSON.parse(r0.body).error === SIDECAR_CODES.GRANT_REQUIRED, "要求授信的路由：没带 grant 401 GRANT_REQUIRED");
  check(seen.length === before, "没授信的请求一次都没打到上游");

  const r1 = await get(gp, "/llm/v1/chat", { method: "POST", headers: { "x-facet-grant": "facetg1.only-two-parts" }, body: "{}" });
  check(r1.status === 401 && JSON.parse(r1.body).error === SIDECAR_CODES.GRANT_INVALID && JSON.parse(r1.body).reason === "MALFORMED", "坏 grant 401 GRANT_INVALID（reason=MALFORMED）");

  const good = mintGrant({ sessionId: "s-grant-1", key: GKEY, ttlMs: 60_000 });
  const forged = mintGrant({ sessionId: "s-grant-1", key: "another-key", ttlMs: 60_000 });
  const r2 = await get(gp, "/llm/v1/chat", { method: "POST", headers: { authorization: `Bearer ${forged}` }, body: "{}" });
  check(r2.status === 401 && JSON.parse(r2.body).reason === "BAD_SIG", "别的 key 签的 grant 401 BAD_SIG");

  const expired = mintGrant({ sessionId: "s-grant-1", key: GKEY, ttlMs: -1000 });
  const r3 = await get(gp, "/llm/v1/chat", { method: "POST", headers: { authorization: `Bearer ${expired}` }, body: "{}" });
  check(r3.status === 401 && JSON.parse(r3.body).reason === "EXPIRED", "过期 grant 401 EXPIRED");

  // 客户端照常用占位 key 当模型凭证（x-api-key），授信另走 x-facet-grant 头
  const r4 = await get(gp, "/llm/v1/chat", { method: "POST", headers: { "x-api-key": "sk-placeholder-sandbox", "x-facet-grant": good }, body: "{}" });
  check(r4.status === 200, `有效 grant（x-facet-grant 头）200（status=${r4.status}）`);
  check(!("x-facet-grant" in (seen.at(-1)?.headers ?? {})), "授信头本身没有透传到上游");
  // 兼容：授权头里直接就是 facetg1. 授信的客户端也认
  const r4b = await get(gp, "/llm/v1/chat", { method: "POST", headers: { authorization: `Bearer ${good}` }, body: "{}" });
  check(r4b.status === 200, "把 grant 放在 Bearer 里的客户端也认（兼容）");
  check(seen.at(-1)?.headers.authorization === `Bearer ${SECRET}`, "带 grant 的请求照样拿到网关注入的真凭证");
  check(gside.stats().grantUses === 2 && gside.stats().grantDenied === 4, `授信统计：成功 ${gside.stats().grantUses} 次、拒 ${gside.stats().grantDenied} 次`);

  const hz = await get(gp, "/healthz", { method: "GET" });
  check(JSON.parse(hz.body).routes.find((r) => r.prefix === "/llm")?.requireGrant === true, "/healthz 报出该路由要求授信");
  check(!hz.body.includes(good) && !hz.body.includes(GKEY), "/healthz 不含 grant 也不含签名 key");
  check(!JSON.stringify(gside.stats()).includes(good), "stats 不含 grant 原文（只记 sid/次数）");

  const v = verifyGrant(good, { key: GKEY, sessionId: "s-other" });
  check(v.ok === false && v.reason === "WRONG_SESSION", "verifyGrant 能按 sessionId 比对（WRONG_SESSION）");

  let threw = null;
  try {
    createEgressSidecar({ routes: [{ prefix: "/llm", upstream: `http://127.0.0.1:${upstreamPort}/`, requireGrant: true }], env: envGr, port: 0 });
  } catch (e) {
    threw = e;
  }
  check(threw?.code === SIDECAR_CODES.BAD_ROUTE, "路由要求授信但没给 grantKey → 直接拒绝起服（不假装已验签）");
  // 不要求授信的路由在同一个网关里仍然可匿名访问
  const gside2 = createEgressSidecar({
    routes: [{ prefix: "/g", upstream: `http://127.0.0.1:${upstreamPort}/`, requireGrant: true }, { prefix: "/free", upstream: `http://127.0.0.1:${upstreamPort}/` }],
    env: envGr,
    grantKey: GKEY,
    port: 0,
    host: "127.0.0.1",
    log: () => {},
  });
  await gside2.listen();
  const r5 = await get(gside2.server.address().port, "/free/v1/chat", { method: "POST", body: "{}" });
  check(r5.status === 200, "同一网关里不要求授信的路由仍可不带授信（逐路由策略）");
  await gside2.close();
  await gside.close();
}

if (process.env.REAL_LLM_KEY) {
  const key = process.env.REAL_LLM_KEY;
  const base = process.env.REAL_LLM_BASE || "https://openrouter.ai/api";
  const model = process.env.REAL_LLM_MODEL || "moonshotai/kimi-k3.2-flash";
  const real = createEgressSidecar({
    routes: [{ prefix: "/llm", upstream: base, inject: { authorization: `Bearer ${key}` }, methods: ["POST"] }],
    port: 0,
    host: "127.0.0.1",
    log,
    upstreamTimeoutMs: 60000,
  });
  await real.listen();
  const res = await get(real.server.address().port, "/llm/v1/chat/completions", {
    method: "POST",
    headers: { authorization: "Bearer sk-fake-in-sandbox", "content-type": "application/json" },
    body: JSON.stringify({ model, messages: [{ role: "user", content: "只回四个字：沙箱内真跑" }], max_tokens: 32, stream: false }),
  });
  const parsed = res.status === 200 ? JSON.parse(res.body) : null;
  const text = parsed?.choices?.[0]?.message?.content ?? "";
  check(res.status === 200, `真模型一轮 status=${res.status}${res.status === 200 ? "" : ` body=${res.body.slice(0, 160)}`}`);
  check(Boolean(text), `真模型有回答：${JSON.stringify(text.slice(0, 40))}`);
  check(!res.body.includes(key), "响应里不含真凭证");
  check(real.stats().stripped >= 1, "沙箱带来的假 key 在代理处被摘掉");
  await real.close();
} else {
  console.log("（跳过真模型用例：本机无有效模型凭证 REAL_LLM_KEY；不拿假 key 假装成功）");
}

await sidecar.close();
upstream.close();
console.log(`\n${pass}/${pass + fail} checks passed`);
if (fail) process.exitCode = 1;
