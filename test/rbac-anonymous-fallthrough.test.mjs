// 云端能力接入面的"先说登录"口径（2027-01-02 线上实测后补的契约）。
//
// 背景：严格身份模式下，一个完全没带凭证的 POST /api/abilities/cloud-access/decide
// 会先被 rbacMiddleware 判成 RBAC_IDENTITY_INVALID（"invalid identity credential"），
// 而这条路由自己的登录门本来会答 ability_login_required + loginUrl。两条门都说 401，
// 但客户看到的话术不是一回事。修法是给 rbacMiddleware 一个"匿名交给路由"的前缀清单，
// 且只在「压根没带凭证」(RBAC_IDENTITY_REQUIRED) 时生效——带坏凭证仍旧 fail-closed。
import assert from "node:assert/strict";
import test from "node:test";
import { rbacMiddleware } from "../facet/rbac-routes.js";

function fakeRes() {
  return {
    code: 200,
    headers: {},
    body: null,
    status(c) {
      this.code = c;
      return this;
    },
    json(b) {
      this.body = b;
      return this;
    },
    set(k, v) {
      this.headers[k] = v;
      return this;
    },
  };
}

function fakeReq({ method = "POST", path = "/api/packs", identityError = null } = {}) {
  return {
    method,
    path,
    get: () => undefined,
    rbacIdentityError: identityError,
  };
}

function storeOf() {
  const decisions = [];
  return {
    fallbackDefaultEffect: "deny",
    decisions,
    livePolicies: async () => [],
    getDefaultEffect: async () => "deny",
    recordDecision: async (r) => decisions.push(r),
  };
}

const resolveUser = () => null;
const CLOUD_PREFIX = ["/api/abilities/cloud-access/"];
const bare = { code: "RBAC_IDENTITY_REQUIRED", error: "缺少 RBAC 身份凭证" };

async function run(mw, req) {
  const res = fakeRes();
  let nextCalled = false;
  await mw(req, res, () => {
    nextCalled = true;
  });
  return { res, nextCalled };
}

test("匿名 POST 命中云端能力前缀 → 交给路由答 login_required", async () => {
  const store = storeOf();
  const mw = rbacMiddleware({ resolveUser, store, channel: "facet-api", anonymousFallThroughPaths: CLOUD_PREFIX });
  const { res, nextCalled } = await run(
    mw,
    fakeReq({ method: "POST", path: "/api/abilities/cloud-access/decide", identityError: bare }),
  );
  assert.equal(nextCalled, true, "应当交给路由");
  assert.equal(res.code, 200, "不应由这里自己写 401");
  assert.equal(store.decisions.length, 0, "匿名未识别主体不落决策");
});

test("带坏凭证 → 即使命中前缀也仍然 401 fail-closed", async () => {
  const store = storeOf();
  const mw = rbacMiddleware({ resolveUser, store, channel: "facet-api", anonymousFallThroughPaths: CLOUD_PREFIX });
  for (const code of ["RBAC_IDENTITY_INVALID", "RBAC_IDENTITY_EXPIRED", "RBAC_IDENTITY_AUDIENCE"]) {
    const { res, nextCalled } = await run(
      mw,
      fakeReq({
        method: "POST",
        path: "/api/abilities/cloud-access/decide",
        identityError: { code, error: "凭证不可用" },
      }),
    );
    assert.equal(nextCalled, false, `${code} 不应放行`);
    assert.equal(res.code, 401);
    assert.equal(res.body.code, "RBAC_IDENTITY_INVALID");
    assert.equal(res.body.reasonCode, code);
  }
});

test("其它路径的匿名 POST 不受影响（仍然 401 凭证非法）", async () => {
  const store = storeOf();
  const mw = rbacMiddleware({ resolveUser, store, channel: "facet-api", anonymousFallThroughPaths: CLOUD_PREFIX });
  const { res, nextCalled } = await run(
    mw,
    fakeReq({ method: "POST", path: "/api/packs", identityError: bare }),
  );
  assert.equal(nextCalled, false);
  assert.equal(res.code, 401);
  assert.equal(res.body.code, "RBAC_IDENTITY_INVALID");
});

test("未配置匿名前缀时行为退回原样（缺省不放行）", async () => {
  const store = storeOf();
  const mw = rbacMiddleware({ resolveUser, store, channel: "facet-api" });
  const { res, nextCalled } = await run(
    mw,
    fakeReq({ method: "POST", path: "/api/abilities/cloud-access/decide", identityError: bare }),
  );
  assert.equal(nextCalled, false);
  assert.equal(res.code, 401);
});
