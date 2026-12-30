// ── Share grant projection (flexible-surface-composition 4.1/4.2) ───────────
// node --test lib/share-grant.test.js

import assert from "node:assert/strict";
import { test } from "node:test";
import * as dbModule from "../db.js";
import { validateShareGrant, projectGrant } from "./share-grant.js";

const SURFACE = {
  id: "shared-view", audience: "ai", items: ["pub-skill", "secret-skill"],
  layout: [{ block: "team" }], mutability: "locked", authored_by: "ai", version: 1,
};
const GRANT = {
  grantId: "grant-1", surfaceSpec: SURFACE, itemRefs: ["pub-skill", "secret-skill", "not-on-this-side"],
  audience: "public", expiresAt: "2099-01-01T00:00:00.000Z",
};
const CAPS = { capabilities: [
  { kind: "skill", name: "pub-skill", visibility: "public", scope: "shared" },
  { kind: "skill", name: "secret-skill", visibility: "private", scope: "local" },
] };

test("grant 形状校验指名字段", () => {
  assert.deepEqual(validateShareGrant(GRANT), []);
  for (const [key, bad] of [["grantId", ""], ["audience", "everyone"], ["expiresAt", "tomorrow"], ["itemRefs", [123]]]) {
    assert.ok(validateShareGrant({ ...GRANT, [key]: bad }).some((e) => e.entry === `grant.${key}`), `${key} 必须被拒`);
  }
  assert.ok(validateShareGrant({ ...GRANT, surfaceSpec: { ...SURFACE, layout: [{ block: "nope" }] } }).some((e) => /grant\.surfaceSpec/.test(e.entry)));
});

test("不可见 item 变 opaque 占位，不泄漏名字、内容或存在性", () => {
  const out = projectGrant(GRANT, CAPS);
  assert.equal(out.expired, false);
  assert.equal(out.items[0].name, "pub-skill");
  const opaque = out.items.slice(1);
  assert.ok(opaque.every((c) => c.opaque === true), JSON.stringify(out.items));
  assert.ok(opaque.every((c) => c.name === null), "占位不得带出原名字");
  assert.ok(!JSON.stringify(out).includes("secret-skill"), "序列化也不得泄漏名字");
  assert.ok(!JSON.stringify(out).includes("not-on-this-side"), "不存在的条目也不能泄漏");
});

test("过期授权惰性失效（读取时判），且不产生计费记录", async () => {
  const before = dbModule.getDb()
    ? dbModule.getDb().prepare("SELECT count(*) AS n FROM outbound_ledger").get().n
    : null;
  const out = projectGrant({ ...GRANT, expiresAt: "2000-01-01T00:00:00.000Z" }, CAPS);
  assert.equal(out.expired, true);
  assert.deepEqual(out.items, []);
  const after = dbModule.getDb()
    ? dbModule.getDb().prepare("SELECT count(*) AS n FROM outbound_ledger").get().n
    : null;
  assert.equal(after, before, "分享授权只投影，不写成交/计费账");
});

test("ai audience 投影到 tenant（cell/agent 消费按同租户可见性）", () => {
  const out = projectGrant({ ...GRANT, audience: "ai" }, CAPS);
  assert.equal(out.audience, "tenant");
  assert.equal(out.items[1].opaque, true, "tenant 也见不到 private");
});
