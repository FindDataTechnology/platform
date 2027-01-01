// 云端能力访问门：设备身份 → 短期收窄令牌 → 授权五元组 → 软配额。
//
// 这一层只做裁决，不碰 IO：拿掉设备、塞过期的令牌、换一个没授权的工具，都必须
// 落到具名错误码上；超软配额只限速、不拦调用（价目后置，数据照记）。

import test from "node:test";
import assert from "node:assert/strict";
import { decideAbilityAccess, abilityAccessRequiresIdentity, accessDecisionLine, ACCESS_CODES } from "../lib/ability-access.js";
import { mintAbilityToken, summarizeAbilityToken, verifyAbilityToken } from "../lib/ability-access-token.js";

const SECRET = "test-secret";
const NOW = 1_767_225_600;

const ability = { id: "phone-farm", version: "1.2.0", digest: "sha256:phone1", source: "wanxing" };
const service = { schema: "ability-service/1", resourceProfile: "device", auth: "device-identity", tools: [{ name: "tap" }] };
const device = { id: "dev-1", pairedAt: NOW - 86_400 };

const scope = () => ({
  tenant: "tenant-a",
  sub: { type: "device", id: "dev-1" },
  abilities: [{ id: "phone-farm", version: "1.2.0", digest: "sha256:phone1", tools: ["tap", "screenshot"] }],
  quota: { calls: 3, seconds: 600 },
});

const token = (over = {}) => mintAbilityToken({ scope: scope(), secret: SECRET, now: NOW, ...over }).token;

test("a paired device with a scoped token is allowed and the decision carries a subject", () => {
  const r = decideAbilityAccess({
    ability,
    service,
    device,
    token: token(),
    secret: SECRET,
    now: NOW,
    grant: { abilityId: "phone-farm", tools: ["tap"] },
    tool: "tap",
  });
  assert.equal(r.allow, true);
  assert.equal(r.code, null);
  assert.equal(r.decision.subject, "device:dev-1");
});

test("no device means not logged in — and the deny happens before any runtime is touched", () => {
  const r = decideAbilityAccess({ ability, service, token: token(), secret: SECRET, now: NOW, grant: { tools: ["tap"] }, tool: "tap" });
  assert.equal(r.allow, false);
  assert.equal(r.code, ACCESS_CODES.LOGIN_REQUIRED);
  assert.equal(r.decision.subject, null);
});

test("a revoked device is refused even with a fresh token", () => {
  const r = decideAbilityAccess({
    ability,
    service,
    device: { ...device, revokedAt: NOW - 10 },
    token: token(),
    secret: SECRET,
    now: NOW,
    grant: { tools: ["tap"] },
    tool: "tap",
  });
  assert.equal(r.code, ACCESS_CODES.DEVICE_REVOKED);
});

test("an expired token is refused with its own code", () => {
  const old = token({ now: NOW - 3_600_000, ttlSec: 60 });
  const r = decideAbilityAccess({ ability, service, device, token: old, secret: SECRET, now: NOW, grant: { tools: ["tap"] }, tool: "tap" });
  assert.equal(r.code, ACCESS_CODES.TOKEN_EXPIRED);
});

test("a token minted for another ability version does not open this one", () => {
  const r = decideAbilityAccess({
    ability: { ...ability, version: "1.3.0" },
    service,
    device,
    token: token(),
    secret: SECRET,
    now: NOW,
    grant: { tools: ["tap"] },
    tool: "tap",
  });
  assert.equal(r.code, ACCESS_CODES.SCOPE_MISMATCH);
});

test("a tool outside the grant is denied even when the token lists it", () => {
  const r = decideAbilityAccess({ ability, service, device, token: token(), secret: SECRET, now: NOW, grant: { abilityId: "phone-farm", tools: ["screenshot"] }, tool: "tap" });
  assert.equal(r.code, ACCESS_CODES.TOOL_NOT_GRANTED);
});

test("a tool outside the token scope is denied before the grant is consulted", () => {
  const narrow = mintAbilityToken({ scope: { ...scope(), abilities: [{ ...scope().abilities[0], tools: ["screenshot"] }] }, secret: SECRET, now: NOW }).token;
  const r = decideAbilityAccess({ ability, service, device, token: narrow, secret: SECRET, now: NOW, grant: { tools: ["tap"] }, tool: "tap" });
  assert.equal(r.code, ACCESS_CODES.TOOL_NOT_GRANTED);
  assert.equal(r.reason, "ABILITY_TOOL_NOT_GRANTED");
});

test("soft quota limits but never blocks the call", () => {
  const r = decideAbilityAccess({
    ability,
    service,
    device,
    token: token(),
    secret: SECRET,
    now: NOW,
    grant: { tools: ["tap"], quota: { calls: 3, seconds: 600 } },
    usage: { calls: 5, seconds: 100 },
    tool: "tap",
  });
  assert.equal(r.allow, true);
  assert.equal(r.limited, true);
  assert.equal(r.code, ACCESS_CODES.QUOTA_SOFT_LIMITED);
});

test("a public read-only ability may run anonymously only when it explicitly declares auth none", () => {
  const pub = { ability: { id: "docs-index", version: "1.0.0", digest: "sha256:d" }, auth: "none", now: NOW };
  const r = decideAbilityAccess(pub);
  assert.equal(r.allow, true);
  assert.equal(r.reason, "anonymous-read");
  assert.equal(r.decision.subject, "anonymous");

  const defaulted = decideAbilityAccess({ ability: { id: "quiet", version: "1.0.0", digest: "sha256:q" }, now: NOW });
  assert.equal(defaulted.code, ACCESS_CODES.LOGIN_REQUIRED);
});

test("identity requirement: service faces always need it, everything else defaults to needing it", () => {
  assert.equal(abilityAccessRequiresIdentity({ service }).required, true);
  assert.equal(abilityAccessRequiresIdentity({ auth: "none" }).required, false);
  assert.equal(abilityAccessRequiresIdentity({}).required, true);
});

test("audit line never carries the token or its signature", () => {
  const r = decideAbilityAccess({ ability, service, device, token: token(), secret: SECRET, now: NOW, grant: { tools: ["tap"] }, tool: "tap" });
  const line = accessDecisionLine(r);
  assert.deepEqual(Object.keys(line).sort(), ["abilityId", "allow", "at", "code", "limited", "reason", "subject", "tool"]);
  assert.equal(JSON.stringify(line).includes(SECRET), false);
});

test("minted tokens are short-lived by construction", () => {
  const long = mintAbilityToken({ scope: scope(), secret: SECRET, now: NOW, ttlSec: 86_400 });
  assert.equal(long.claims.exp - long.claims.iat, 3_600_000);
});

test("a tampered payload fails signature verification", () => {
  const good = token();
  const [body, sig] = good.split(".");
  const forged = Buffer.from(JSON.stringify({ ...scope(), abilities: [] })).toString("base64url");
  const r = verifyAbilityToken({ token: `${forged}.${sig}`, secret: SECRET, now: NOW });
  assert.equal(r.ok, false);
  assert.equal(r.code, "ABILITY_TOKEN_SIGNATURE_INVALID");
  assert.equal(Buffer.from(body, "base64url").toString("utf8").includes("phone-farm"), true);
});

test("a token signed with another secret is refused", () => {
  const r = verifyAbilityToken({ token: token(), secret: "other-secret", now: NOW });
  assert.equal(r.code, "ABILITY_TOKEN_SIGNATURE_INVALID");
});

test("summarizing a token exposes counts, never material", () => {
  const { claims } = mintAbilityToken({ scope: scope(), secret: SECRET, now: NOW });
  const s = summarizeAbilityToken(claims);
  assert.deepEqual(s.abilities, [{ id: "phone-farm", version: "1.2.0", tools: 2 }]);
  assert.equal(JSON.stringify(s).includes("phone-farm.1"), false);
  assert.ok(!("signature" in s));
});
