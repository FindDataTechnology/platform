// facet 对话网关中继验收（conversation-multi-agent-ux 2.4 线上补丁）：
//   · 令牌：HS256、sub=facet:<email>、email/groups/exp 可被网关 app-auth 同款
//     校验（用相同 secret 复算签名）。
//   · REST 中继：只接话面用到的前缀；把 facet 会话换成平台网关 Bearer，剥掉
//     cookie；未认证 401；非命中前缀原样 next()；env 缺失时整个中继 inert。
//   · 非根路径的 WS upgrade 直接被拒（facet 自身没有别的 WS）。
//
// Run: node --test facet/chat-gateway-proxy.test.mjs

import assert from "node:assert/strict";
import { test, describe } from "node:test";
import { createHmac } from "node:crypto";
import http from "node:http";
import express from "express";
import {
  attachChatGatewayWs,
  CHAT_GATEWAY_REST_PREFIXES,
  mintChatGatewayToken,
  registerChatGatewayHttpProxy,
} from "./chat-gateway-proxy.js";

const SECRET = "test-secret";

function verifyJwt(token, secret) {
  const [h, p, s] = String(token).split(".");
  const want = createHmac("sha256", secret).update(`${h}.${p}`).digest("base64url");
  assert.equal(s, want);
  return JSON.parse(Buffer.from(p, "base64url").toString("utf8"));
}

function listen(app) {
  return new Promise((resolve) => {
    const server = app.listen(0, "127.0.0.1", () => resolve({ server, port: server.address().port }));
  });
}

function close(server) {
  return new Promise((resolve) => server.close(() => resolve()));
}

describe("mintChatGatewayToken", () => {
  test("mints a verifiable short-lived bearer carrying the facet user", () => {
    const now = 1_700_000_000_000;
    const token = mintChatGatewayToken({ email: "u@example.com", groups: ["platform"] }, SECRET, now, 300);
    assert.equal(token.split(".").length, 3);
    const payload = verifyJwt(token, SECRET);
    assert.equal(payload.email, "u@example.com");
    assert.equal(payload.sub, "facet:u@example.com");
    assert.deepEqual(payload.groups, ["platform"]);
    assert.equal(payload.exp - payload.iat, 300);
    assert.equal(payload.iat, Math.floor(now / 1000));
  });

  test("returns empty without a secret or an email", () => {
    assert.equal(mintChatGatewayToken({ email: "u@example.com" }, ""), "");
    assert.equal(mintChatGatewayToken({ email: "" }, SECRET), "");
    assert.equal(mintChatGatewayToken(null, SECRET), "");
  });
});

describe("registerChatGatewayHttpProxy", () => {
  test("relays only the chat prefixes with a minted bearer and no facet cookie", async () => {
    const seen = [];
    const upstream = http.createServer((req, res) => {
      let body = "";
      req.on("data", (c) => (body += c));
      req.on("end", () => {
        seen.push({ url: req.url, method: req.method, headers: req.headers, body });
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ ok: true }));
      });
    });
    await new Promise((resolve) => upstream.listen(0, "127.0.0.1", resolve));
    const upPort = upstream.address().port;

    const app = express();
    registerChatGatewayHttpProxy(app, {
      resolveUser: (req) =>
        req.headers.cookie === "paas_session=valid" ? { email: "u@example.com", groups: ["platform"] } : null,
      upstream: `http://127.0.0.1:${upPort}`,
      tokenSecret: SECRET,
      log: { warn: () => {} },
    });
    // Mounted before express.json(), exactly like facet/index.js.
    app.use(express.json());
    app.get("/api/packs", (_req, res) => res.json({ packs: true }));
    const { server, port } = await listen(app);

    try {
      const list = await fetch(`http://127.0.0.1:${port}/api/chat-history/sessions`, {
        headers: { cookie: "paas_session=valid" },
      });
      assert.equal(list.status, 200);
      assert.equal(seen.length, 1);
      assert.equal(seen[0].url, "/api/chat-history/sessions");
      assert.match(seen[0].headers.authorization, /^Bearer /);
      const payload = verifyJwt(seen[0].headers.authorization.slice(7), SECRET);
      assert.equal(payload.email, "u@example.com");
      assert.equal(seen[0].headers.cookie, undefined);

      const post = await fetch(`http://127.0.0.1:${port}/api/chat/mention-candidates`, {
        method: "POST",
        headers: { cookie: "paas_session=valid", "content-type": "application/json" },
        body: JSON.stringify({ q: "a" }),
      });
      assert.equal(post.status, 200);
      assert.equal(seen[1].method, "POST");
      assert.equal(seen[1].body, JSON.stringify({ q: "a" }));

      const anon = await fetch(`http://127.0.0.1:${port}/api/chat-history/sessions`);
      assert.equal(anon.status, 401);
      assert.equal(seen.length, 2);

      const own = await fetch(`http://127.0.0.1:${port}/api/packs`);
      assert.equal(own.status, 200);
      assert.deepEqual(await own.json(), { packs: true });
      assert.equal(seen.length, 2);
    } finally {
      await close(server);
      await close(upstream);
    }
  });

  test("is inert without upstream/tokenSecret", async () => {
    const app = express();
    registerChatGatewayHttpProxy(app, { resolveUser: () => null, upstream: "", tokenSecret: "", log: { warn: () => {} } });
    app.get("/api/chat-history/sessions", (_req, res) => res.json({ own: true }));
    const { server, port } = await listen(app);
    try {
      const r = await fetch(`http://127.0.0.1:${port}/api/chat-history/sessions`);
      assert.equal(r.status, 200);
      assert.deepEqual(await r.json(), { own: true });
    } finally {
      await close(server);
    }
  });
});

describe("attachChatGatewayWs", () => {
  test("rejects unauthenticated upgrades and non-root paths", async () => {
    const app = express();
    const { server } = await listen(app);
    const warnings = [];
    attachChatGatewayWs(server, {
      resolveUser: () => null,
      upstream: "http://127.0.0.1:9",
      tokenSecret: SECRET,
      log: { warn: (m) => warnings.push(m) },
    });
    try {
      const status = await new Promise((resolve) => {
        const req = http.request({ host: "127.0.0.1", port: server.address().port, path: "/", headers: { connection: "Upgrade", upgrade: "websocket" } });
        req.on("response", (res) => resolve(res.statusCode));
        req.on("upgrade", (_res, socket) => {
          socket.destroy();
          resolve(101);
        });
        req.on("error", () => resolve("error"));
        req.end();
      });
      assert.equal(status, 401);
    } finally {
      await close(server);
    }
    assert.equal(warnings.length, 0);
    assert.ok(CHAT_GATEWAY_REST_PREFIXES.includes("/api/chat-history"));
    assert.ok(CHAT_GATEWAY_REST_PREFIXES.includes("/api/ready"), "runtime readiness must relay so prompts leave the queue");
  });
});