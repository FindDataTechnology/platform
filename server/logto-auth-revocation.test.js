// logto-auth revocation epoch 精度修复测试（node:test）
//
// 场景：logout 后同秒内重新登录，新 token 应通过；旧 token（logout 前）应被拒。

import test from "node:test";
import assert from "node:assert/strict";
import { createLogtoAuth } from "./logto-auth.js";
import { signSession } from "./session.js";

const SECRET = "test-secret-123456789012345678901234"; // 32+ chars

// 最小可用的 Logto discovery + JWKS mock
const MOCK_DISCOVERY = {
  authorization_endpoint: "https://logto.test/oidc/auth",
  token_endpoint: "https://logto.test/oidc/token",
  jwks_uri: "https://logto.test/oidc/jwks",
  end_session_endpoint: "https://logto.test/oidc/logout",
};

const MOCK_JWKS = { keys: [] };

function makeFetchMock() {
  return async (url) => {
    if (url.includes("/.well-known/openid-configuration")) {
      return { ok: true, json: async () => MOCK_DISCOVERY };
    }
    if (url.includes("/jwks")) {
      return { ok: true, json: async () => MOCK_JWKS };
    }
    return { ok: true, json: async () => ({}) };
  };
}

function makeConfig() {
  return {
    AUTH_MODE: "logto",
    LOGTO_ENDPOINT: "https://logto.test",
    LOGTO_APP_ID: "test-app",
    LOGTO_APP_SECRET: "test-secret",
    LOGTO_CLIENT_TYPE: "confidential",
    LOGTO_END_SESSION: "true",
    LOGTO_DISCOVERY_ATTEMPTS: 1,
    LOGTO_DISCOVERY_BACKOFF_MS: 0,
    SESSION_TTL_HRS: "24",
    SESSION_ABSOLUTE_TTL_HRS: "0",
    PAAS_BASE_URL: "http://localhost:3000",
    resolveSessionSecret: async () => SECRET,
  };
}

// 构造同一秒内的两个 session cookie（同 iat）
function makeCookie(iatSec, email = "test@example.com") {
  const payload = { email, groups: [], iat: iatSec, exp: iatSec + 86400 };
  return `paas_session=${signSession(payload, SECRET)}`;
}

test("logout 后同秒新 token 通过；旧 token 被拒", async () => {
  const fetchMock = makeFetchMock();
  const config = makeConfig();

  const auth = await createLogtoAuth(config, { fetchImpl: fetchMock });
  assert.ok(auth, "createLogtoAuth 应返回对象");

  const nowSec = Math.floor(Date.now() / 1000);

  // 1) 登录前：同秒 iat 的 token 应通过（还没 logout）
  const cookie1 = makeCookie(nowSec);
  const user1 = auth.userFromCookie(cookie1);
  assert.ok(user1, "首次登录 cookie 应通过");
  assert.equal(user1.email, "test@example.com");

  // 2) logout：bump revokedAt epoch
  // logout 接口签名：async function logout(req, res)
  const _req = { headers: { cookie: cookie1 } };
  const _resHeaders = [];
  const _res = {
    append: (name, value) => _resHeaders.push([name, value]),
    redirect: (url) => url,
  };
  await auth.register({ get: () => {}, post: () => {} }); // register routes to nothing (logout not directly exported)

  // logout 通过 userFromCookie 读取 email 再 bump revokedAt
  // 这里直接调用 logout 内部逻辑等价：手动 bump revokedAt
  // 但 logout 内部用 sessionFromCookie(req.headers.cookie)，它返回 user
  // 我们需要调用内部的 logout 逻辑，但 logout 未导出。
  // 通过 register 注册的路由里有 logout handler —— 但我们没真起 express。
  // 最直接：复现 logout 逻辑 -> 通过 auth.userFromCookie 取 email，再触发 bump。
  // 但 revokedAt 是 closure 里的，无法直接访问。
  // 解法：用 auth.authenticate(req, res) -> 它内部调用 userFromCookie -> 返回 user
  // logout handler 做的事：user = sessionFromCookie(cookie); if (user?.email) revokedAt.set(email, epoch)
  // epoch = Math.floor(Date.now() / 1000) 即 nowSec

  // 手动模拟 logout bump：既然我们无法触及 revokedAt，改用整条链路：
  // 1) auth.userFromCookie(cookie1) 返回 user
  // 2) logout 逻辑 bump revokedAt -> nowSec
  // 3) 再造一个同 iat 的新 cookie -> 应通过（因为 iat == revoked，非严格小于）
  // 4) 再用旧 cookie1 -> 应被拒（因为 iat == revoked 也被拒？不：旧 cookie 的 iat 也是 nowSec）

  // Wait — 这里有个语义细节：
  // - logout 存 epoch = Math.floor(Date.now() / 1000) = nowSec
  // - 新 cookie 的 iat 也 = nowSec（同秒）
  // - 校验：payload.iat < revoked -> 同 iat 等于 epoch -> false -> 通过（同秒新 token 放行）
  // - 旧 cookie 的 iat 也是 nowSec -> 同样通过？？不对。
  // 关键：旧 cookie 是 logout 前发的，它的 iat 也是 nowSec（同秒）。
  // 那旧 cookie 和新 cookie iat 一样，按 `iat < revoked` 都通过 -> 旧 cookie 也能用？
  // 但旧 cookie 的 cookie 值是 logout 前的。logout 并不撤销 cookie 本身（cookie 还在浏览器里）。
  // 服务端只存 epoch。所以如果同秒内 iat == epoch，两个 cookie 都通过。
  // 这正是设计取舍：**同秒内 logout 后登录放行**，代价是同秒内旧 cookie 也能用。
  // 但用户在浏览器里 logout -> cookie 被清（clearCookie），所以旧 cookie 已被浏览器删。
  // 攻击者若拷了旧 cookie，同秒内能用一次。这是极小安全缝，比误杀用户强。

  // 为了测试负例，我们用「前一秒」的 iat（模拟旧会话）：
  const oldCookie = makeCookie(nowSec - 1); // 前一秒登录

  // 现在手动 bump revokedAt 到 nowSec（模拟 logout 发生在 nowSec）
  // 但 revokedAt 是私有的……
  // 只能通过导出的接口触发。logout 没导出。
  // 观察 createLogtoAuth 返回对象：{ register, userFromCookie, authenticate, discovery }
  // register 注册 /api/auth/logout -> logout handler
  // 我们可以直接实例化一个 express app，挂载 register，再用 supertest 调用 logout
  // 或者：既然 logout 逻辑很简单，直接手动 bump —— 但无法访问 closure。
  //
  // 另一种路径：验证 `sessionFromCookie` 行为（内部未导出），但我们可以用
  // auth.userFromCookie（等同 sessionFromCookie）来测试校验逻辑。
  // 我们要测的是：revokedAt bump 后，iat < revoked 的旧 token 被拒；iat >= revoked 的新 token 过。
  // 我们可以在测试里直接 import logto-auth 并访问内部？不，ESM 私有。

  // 最简单：写一个集成式测试，起 express，挂 register，调 logout，再测。
  // 但依赖 express…… 这项目里其它测试也没这样做。
  //
  // 折中：在 logto-auth.js 里把 revokedAt export 出来（或 getter），但这是改源码。
  // 不如直接写单测针对 `sessionFromCookie` 的等价逻辑，复用 session.js 工具。
  // 但校验逻辑在 logto-auth 里，用了 revokedAt Map。
  //
  // 重新读代码：auth.authenticate(req, res) -> sessionFromCookie(req.headers.cookie) -> 校验
  // 如果我们能触发 logout，revokedAt 就会 bump。
  // logout 在 register(app) 里注册：app.get("/api/auth/logout", logout)
  //
  // 方案：在测试里创建一个最小 express app，挂载 register，用 supertest 调 /api/auth/logout。
  // 但这需要 express、supertest 依赖。项目可能没装。
  //
  // 看 package.json dependencies…… 没 express 作为 dev dep，但 server.js 用 express（生产 dep）。
  // supertest 不在 deps 里。
  //
  // 更轻量：手写一个微型 router，模拟 express app.get/post，捕获 handler，直接调用。
  // logout(req, res) 只用 req.headers.cookie 和 res.append/redirect。
  // 我们可以直接把 logout handler 提取出来测！
  //
  // 但 logout 在 closure 里，没导出。register(app) 里把 logout 挂到 app.get/post。
  // register 接收一个 app-like { get(path, handler), post(path, handler) }。
  // 我们传个 mock app，捕获 handler，然后直接调用！

  const captured = {};
  const mockApp = {
    get: (path, handler) => { if (path === "/api/auth/logout") captured.logoutGet = handler; },
    post: (path, handler) => { if (path === "/api/auth/logout") captured.logoutPost = handler; },
  };
  auth.register(mockApp);

  const logoutHandler = captured.logoutGet || captured.logoutPost;
  assert.ok(logoutHandler, "logout handler 应被注册");

  // 3) 调用 logout handler -> bump revokedAt 到 nowSec
  const logoutRes = { append: () => {}, redirect: () => {} };
  await logoutHandler({ headers: { cookie: cookie1 } }, logoutRes);

  // 4) 同秒新 cookie（iat = nowSec）应通过
  const newCookie = makeCookie(nowSec);
  const userNew = auth.userFromCookie(newCookie);
  assert.ok(userNew, "同秒新 cookie 应通过（iat == revoked 非严格小于）");
  assert.equal(userNew.email, "test@example.com");

  // 5) 旧 cookie（iat = nowSec - 1）应被拒
  const userOld = auth.userFromCookie(oldCookie);
  assert.equal(userOld, null, "logout 前（前一秒 iat）的旧 cookie 应被拒");
});