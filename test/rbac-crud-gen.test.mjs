// ── us-rbac-crud-generation：AI 生成 CRUD 内嵌统一裁决 ───────────────────────
// Run: node --test test/rbac-crud-gen.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { generateCrudRouterSource, normalizeCrudSpec, crudResource } from "../lib/rbac-crud-gen.js";
import { decisionRecord } from "../lib/rbac-decision.js";

const SPEC = {
  name: "invoice",
  ownerField: "owner",
  actions: ["list", "create", "modify", "delete"],
  fields: [{ name: "title", type: "string" }, { name: "amount", type: "number" }],
};

test("A1/A2 生成物用统一裁决：user 读写自己的行通过、读他人行被拒、agent 未获写授权被拒", async () => {
  const source = generateCrudRouterSource({
    ...SPEC,
    decisionModule: pathToFileURL(path.resolve("lib/rbac-decision.js")).href,
  });

  // A2 源码级：鉴权路径调用统一裁决点；不得自带独立角色表。
  assert.match(source, /import \{ evaluate \} from/);
  assert.ok((source.match(/evaluate\(\{/g) ?? []).length >= 1, "必须调用统一裁决点 evaluate()");
  // 四个动作（含三个写动作）各自走到 decide(...)，decide 里只有 evaluate 一个出口。
  for (const [key, act] of [["list", "read"], ["create", "create"], ["modify", "update"], ["delete", "delete"]]) {
    assert.match(source, new RegExp(`decide\\(req, "${act}"\\)`), `${key} 应经 decide(req, "${act}")`);
  }
  assert.equal(/roleTable|role_table|role_permissions|user_roles|rolePermissions/i.test(source), false);
  assert.equal(/CREATE TABLE/i.test(source), false);

  const tmpDir = fs.mkdtempSync(path.join(process.cwd(), "test", ".rbac-crud-"));
  const file = path.join(tmpDir, "invoice-router.mjs");
  fs.writeFileSync(file, source);
  try {
    const mod = await import(pathToFileURL(file).href);
    const resource = crudResource("invoice");
    assert.equal(mod.CRUD_RESOURCE, resource);
    assert.equal(mod.CRUD_OWNER_FIELD, "owner");

    const alice = { kind: "user", id: "alice@local" };
    const bob = { kind: "user", id: "bob@local" };
    const agent = { kind: "agent", id: "export-bot", teamId: "finance", roleId: "viewer" };
    const policies = [
      { id: "alice-crud", principal: { kind: "user", id: "alice@local" }, resource: resource, actions: ["read", "create", "update", "delete"], effect: "allow", mode: "enforce" },
      { id: "bob-crud", principal: { kind: "user", id: "bob@local" }, resource: resource, actions: ["read", "create", "update", "delete"], effect: "allow", mode: "enforce" },
      // agent 只拿到读授权
      { id: "agent-read", principal: { kind: "team", id: "finance" }, resource: resource, actions: ["read"], effect: "allow", mode: "enforce" },
    ];
    const rows = [];
    const decisions = [];
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
      try {
        req.rbacPrincipal = JSON.parse(req.headers["x-principal"] ?? "null");
      } catch {
        req.rbacPrincipal = null;
      }
      next();
    });
    app.use(
      "/invoices",
      mod.createCrudRouter({
        policies: () => policies,
        rows,
        onDecision: (result) => decisions.push(decisionRecord(result, { channel: "crud-test" })),
      }),
    );
    const live = app.listen(0);
    await new Promise((r) => live.once("listening", r));
    const url = `http://127.0.0.1:${live.address().port}`;
    const call = async (who, method, p, body) => {
      const res = await fetch(`${url}${p}`, {
        method,
        headers: { "content-type": "application/json", "x-principal": JSON.stringify(who) },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      return { status: res.status, body: await res.json().catch(() => ({})) };
    };
    try {
      // alice 创建自己的行 → 201，owner 被强制写成 alice
      const created = await call(alice, "POST", "/invoices", { title: "A-1", amount: 10, owner: "mallory" });
      assert.equal(created.status, 201);
      assert.equal(created.body.owner, "alice@local");
      const id = created.body.id;

      // alice 读自己的行 → 200；列表只看到自己的
      assert.equal((await call(alice, "GET", `/invoices/${id}`)).status, 200);
      await call(alice, "POST", "/invoices", { title: "A-2", amount: 20 });
      const listAlice = await call(alice, "GET", "/invoices");
      assert.equal(listAlice.status, 200);
      assert.equal(listAlice.body.items.every((r) => r.owner === "alice@local"), true);
      assert.equal(listAlice.body.items.length, 2);

      // alice 改自己的行 → 200；删除自己的行 → 200
      assert.equal((await call(alice, "PATCH", `/invoices/${id}`, { title: "A-1b" })).status, 200);

      // bob 读/改 alice 的行 → 403（归属拒绝），列表里看不到 alice 的行
      const bobRead = await call(bob, "GET", `/invoices/${id}`);
      assert.equal(bobRead.status, 403);
      assert.equal(bobRead.body.code, "RBAC_OWNER_DENIED");
      const bobList = await call(bob, "GET", "/invoices");
      assert.equal(bobList.body.items.length, 0);
      assert.equal((await call(bob, "PATCH", `/invoices/${id}`, { title: "hacked" })).status, 403);

      // agent 未获写授权 → 写入被拒（403 RBAC_DENIED），行数不变
      const before = rows.length;
      const agentWrite = await call(agent, "POST", "/invoices", { title: "bot" });
      assert.equal(agentWrite.status, 403);
      assert.equal(agentWrite.body.code, "RBAC_DENIED");
      assert.equal(rows.length, before);
      // agent 读是授权的 → 200（但只能看到自己名下的行 → 空）
      assert.equal((await call(agent, "GET", "/invoices")).status, 200);

      // 删除自己的行
      assert.equal((await call(alice, "DELETE", `/invoices/${id}`)).status, 200);

      // A2 决策日志可按资源名过滤出条目，且写动作都出现在日志里
      const forResource = decisions.filter((d) => d.resource === resource);
      assert.ok(forResource.length >= 8);
      assert.equal(forResource.some((d) => d.action === "create" && d.decision === false && d.principalId === "export-bot"), true);
      assert.equal(forResource.some((d) => d.action === "update" && d.verdict === "allow"), true);
      assert.equal(forResource.some((d) => d.action === "delete" && d.verdict === "allow"), true);
    } finally {
      live.close();
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("规格校验：未知动作/非法资源名被拒收而非静默接受", () => {
  const bad = normalizeCrudSpec({ name: "9bad", actions: ["list", "purge"] });
  assert.equal(bad.ok, false);
  assert.ok(bad.errors.length >= 2);
  assert.throws(() => generateCrudRouterSource({ name: "", actions: ["list"] }), /非法 CRUD 规格/);
  const ok = normalizeCrudSpec({ name: "invoice", actions: ["list"] });
  assert.equal(ok.ok, true);
  assert.equal(ok.spec.ownerField, "owner");
});