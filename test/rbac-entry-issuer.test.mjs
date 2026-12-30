// ── 入口签发模块：独立 bearer、主体/TTL/audience 收口、与 rbac1 凭证同源 ──
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  ENTRY_ISSUER_HEADER,
  createEntryIssuer,
  issuerConfigFromEnv,
  verifyIssuerToken,
} from "../lib/rbac-entry-issuer.js";
import { verifyIdentityToken } from "../lib/rbac-identity.js";

const SECRET = "entry-issuer-test-secret-0123456789abcdef";
const ISSUER_TOKEN = "entry-issuer-bearer-0123456789abcdef";

function issuer(overrides = {}) {
  return createEntryIssuer({
    secret: SECRET,
    issuerToken: ISSUER_TOKEN,
    expectedAudience: "facet",
    maxTtlSec: 3600,
    defaultTtlSec: 600,
    now: 1_800_000_000_000,
    ...overrides,
  });
}

test("issuer: 为 agent/service 签发 rbac1 短票，默认 TTL/audience 配置生效", () => {
  const out = issuer().sign({ principal: { kind: "agent", id: "entry-agent", roleId: "viewer" } });
  assert.match(out.token, /^rbac1\./);
  assert.equal(out.ttlSec, 600);
  assert.equal(out.audience, "facet");
  assert.equal(out.expiresAt, "2027-01-15T08:10:00.000Z");
  assert.deepEqual(out.principal, { kind: "agent", id: "entry-agent", roleId: "viewer" });
  const verified = verifyIdentityToken(out.token, {
    secret: SECRET,
    now: 1_800_000_000_000,
    expectedAudience: "facet",
    maxTtlSec: 3600,
  });
  assert.equal(verified.ok, true);
  assert.equal(verified.payload.exp - verified.payload.iat, 600);

  const svc = issuer().sign({ principal: { kind: "service", id: "gateway-1" }, ttlSec: 120 });
  assert.equal(svc.ttlSec, 120);
  assert.equal(svc.principal.kind, "service");
});

test("issuer: 明确 ttlSec/audience 覆盖默认，但仍受上限与配置约束", () => {
  const out = issuer().sign({
    principal: { kind: "agent", id: "a1" },
    ttlSec: 3600,
    audience: "facet",
  });
  assert.equal(out.ttlSec, 3600);
  assert.equal(out.audience, "facet");
  assert.throws(
    () => issuer().sign({ principal: { kind: "agent", id: "a1" }, ttlSec: 3601 }),
    (e) => e.code === "TTL_EXCEEDS_MAX" && e.status === 400,
  );
  assert.throws(
    () => issuer().sign({ principal: { kind: "agent", id: "a1" }, audience: "other" }),
    (e) => e.code === "AUDIENCE_MISMATCH" && e.status === 400,
  );
  assert.throws(
    () => issuer().sign({ principal: { kind: "agent", id: "a1" }, ttlSec: 0 }),
    (e) => e.code === "TTL_INVALID" && e.status === 400,
  );
  const custom = issuer({ expectedAudience: null }).sign({
    principal: { kind: "agent", id: "a1" },
    audience: "custom",
  });
  assert.equal(custom.audience, "custom");
  assert.equal(
    verifyIdentityToken(custom.token, { secret: SECRET, now: 1_800_000_000_000, expectedAudience: "custom" }).ok,
    true,
  );
});

test("issuer: 只允许 agent/service，缺主体/非法 kind/id 拒绝", () => {
  assert.throws(
    () => issuer().sign({ principal: { kind: "user", id: "owner@local" } }),
    (e) => e.code === "UNSUPPORTED_PRINCIPAL_KIND" && e.status === 400,
  );
  assert.throws(
    () => issuer().sign({ principal: { kind: "team", id: "t1" } }),
    (e) => e.code === "UNSUPPORTED_PRINCIPAL_KIND" && e.status === 400,
  );
  assert.throws(
    () => issuer().sign({}),
    (e) => e.code === "PRINCIPAL_REQUIRED" && e.status === 400,
  );
  assert.throws(
    () => issuer().sign({ principal: { kind: "agent", id: "" } }),
    (e) => e.code === "INVALID_PRINCIPAL" && e.status === 400,
  );
});

test("issuer: 独立 bearer timing-safe 校验（大小写头/缺失/错值均拒绝）", () => {
  assert.equal(ENTRY_ISSUER_HEADER, "x-rbac-issuer-token");
  assert.equal(verifyIssuerToken({ "x-rbac-issuer-token": ISSUER_TOKEN }, ISSUER_TOKEN), true);
  assert.equal(verifyIssuerToken({ "X-Rbac-Issuer-Token": ISSUER_TOKEN }, ISSUER_TOKEN), true);
  assert.equal(verifyIssuerToken({}, ISSUER_TOKEN), false);
  assert.equal(verifyIssuerToken({ "x-rbac-issuer-token": ISSUER_TOKEN + "x" }, ISSUER_TOKEN), false);
  assert.equal(verifyIssuerToken({ "x-rbac-issuer-token": "short" }, "short"), false, "期望 token 过短必须直接拒绝");
  const inst = issuer();
  assert.equal(inst.verifyIssuerToken({ "x-rbac-issuer-token": ISSUER_TOKEN }), true);
  assert.equal(inst.verifyIssuerToken({ "x-rbac-issuer-token": "wrong-wrong-wrong-wrong" }), false);
});

test("issuerConfigFromEnv: 识别 secret/require/audience/issuerToken 与 TTL 上限", () => {
  const c = issuerConfigFromEnv({
    RBAC_IDENTITY_SECRET: SECRET,
    RBAC_IDENTITY_REQUIRE: "1",
    RBAC_IDENTITY_AUDIENCE: "facet",
    RBAC_ENTRY_ISSUER_TOKEN: ISSUER_TOKEN,
    RBAC_IDENTITY_MAX_TTL_SEC: "900",
  });
  assert.equal(c.configured, true);
  assert.equal(c.require, true);
  assert.equal(c.expectedAudience, "facet");
  assert.equal(c.issuerTokenConfigured, true);
  assert.equal(c.maxTtlSec, 900);
  const missing = issuerConfigFromEnv({});
  assert.equal(missing.configured, false);
  assert.equal(missing.issuerTokenConfigured, false);
  assert.equal(missing.require, false);
  assert.equal(missing.expectedAudience, null);
});

test("issuer: 未配置密钥直接失败", () => {
  assert.throws(() => createEntryIssuer({ secret: "" }), (e) => e.code === "SECRET_MISSING" && e.status === 503);
  assert.throws(() => createEntryIssuer({ secret: "too-short" }), (e) => e.code === "SECRET_MISSING");
});