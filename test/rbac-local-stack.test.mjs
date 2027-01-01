// 本地整套 RBAC 运行栈（scripts/rbac-local-stack.mjs）的契约测试：
// 栈里声明的服务必须与 rbac/services/*.json 的「外部且 enforce」清单一一对应，
// 端口不冲突，授权读路径与写动作都来自清单自身（防止清单切档后栈没跟上）。
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { SERVICES, STACK_TEAM, policyPostBody, upstreamDefs } from "../scripts/rbac-local-stack.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

test("每个外部 enforce 服务清单都有本地栈入口（不遗漏）", () => {
  const manifests = fs.readdirSync(path.join(ROOT, "rbac/services")).filter((f) => f.endsWith(".json")).map((f) => JSON.parse(fs.readFileSync(path.join(ROOT, "rbac/services", f), "utf8")));
  const configured = new Set(SERVICES.map((s) => s.service));
  for (const m of manifests) {
    if (m.kind === "external" && m.mode === "enforce") assert.ok(configured.has(m.service), `本地栈缺少 enforce 服务 ${m.service} 的启动配置`);
  }
  for (const s of SERVICES) {
    const m = manifests.find((x) => x.service === s.service);
    assert.ok(m, `本地栈声明了未知服务 ${s.service}`);
    assert.equal(m.kind, "external", `${s.service} 不是外部代理服务，不应进本地栈`);
  }
});

test("本地栈代理端口不重复且与 Facet/上游端口错开", () => {
  const ports = SERVICES.map((s) => s.port);
  assert.equal(new Set(ports).size, ports.length);
  assert.ok(ports.every((p) => p >= 3250 && p <= 3269));
  const upstreamPorts = upstreamDefs().map((u) => Number(new URL(u.probe).port));
  assert.ok(upstreamPorts.every((p) => p >= 8200 && p <= 8299), "上游端口应避开 8100-8146 既有试点区间");
});

test("每个服务的授权读路径都是本服务清单里的 GET 动作", () => {
  for (const s of SERVICES) {
    const m = JSON.parse(fs.readFileSync(path.join(ROOT, "rbac/services", `${s.service}.json`), "utf8"));
    const pathname = s.read.split("?")[0];
    const hit = m.actions.some((a) => {
      if (a.method !== "GET") return false;
      const rx = new RegExp("^" + a.path.replace(/\{[^}]+\}/g, "[^/]+").replace(/:[A-Za-z0-9_]+/g, "[^/]+") + "$");
      return rx.test(pathname);
    });
    assert.ok(hit, `${s.service} 的 verify 读路径 ${pathname} 不在清单 GET 动作里`);
  }
});


test("ERP 清单具备销售/采购/仓管/财务四个真实业务角色且按业务面隔离", () => {
  const m = JSON.parse(fs.readFileSync(path.join(ROOT, "rbac/services/erp.json"), "utf8"));
  const names = new Set(m.actions.map((a) => a.name));
  const roles = new Map(m.roles.map((r) => [r.id, r]));
  const surface = {
    sales: /-erp-supply-chain-v1-(se|trade)-/,
    procurement: /-erp-supply-chain-v1-(sp|trade)-/,
    warehouse: /-erp-supply-chain-v1-wh-/,
    finance: /-erp-supply-chain-v1-fi-/,
  };
  for (const [id, rx] of Object.entries(surface)) {
    const role = roles.get(id);
    assert.ok(role, `ERP 清单缺少业务角色 ${id}`);
    assert.ok(role.actions.length > 0, `${id} 无动作`);
    assert.ok(!role.actions.includes("*"), `${id} 不允许通配 *`);
    for (const a of role.actions) {
      assert.ok(names.has(a), `${id} 引用了清单里不存在的动作 ${a}`);
      if (a !== "pagesets-list") assert.match(a, rx, `${id} 越面引用了 ${a}`);
    }
    // 每个业务面都同时含读和写动作（不是只读别名）
    const kinds = new Set(role.actions.map((a) => m.actions.find((x) => x.name === a).kind));
    assert.ok(kinds.has("read") && [...kinds].some((k) => k !== "read"), `${id} 应同时有读与写动作`);
  }
  // 四个角色不得互相包含对方的专属面动作
  const surfaceOnly = (id, prefix) => roles.get(id).actions.filter((a) => a.includes(prefix));
  assert.equal(surfaceOnly("sales", "-fi-").length, 0);
  assert.equal(surfaceOnly("finance", "-se-").length, 0);
  assert.equal(surfaceOnly("warehouse", "-fi-").length, 0);
  assert.equal(surfaceOnly("procurement", "-wh-").length, 0);
  assert.equal(m.actions.length, 154);
  assert.equal(m.roles.length, 7);
  const script = fs.readFileSync(path.join(ROOT, "scripts/rbac-local-stack.mjs"), "utf8");
  for (const name of [
    "sales 读 SE 工作台",
    "sales 读 FI 报表（越面应拒）",
    "finance 读 FI 报表",
    "finance 读 WH 收料单（越面应拒）",
    "warehouse 读 WH 收料单",
    "procurement 读 SP 采购单",
  ]) {
    assert.ok(script.includes(`name: "${name}"`), `verifyErpRoles 缺少检查：${name}`);
  }
});

test("Coding 工作区 acp-chat 清单已切 enforce 并纳入本地栈角色隔离", () => {
  const m = JSON.parse(fs.readFileSync(path.join(ROOT, "rbac/services/acp-chat.json"), "utf8"));
  assert.equal(m.mode, "enforce");
  assert.equal(m.rollout.stage, "enforce");
  assert.equal(m.identity.require, true);
  assert.equal(m.actions.length, 46);
  assert.deepEqual(m.roles.map((r) => r.id), ["viewer", "reviewer", "coder", "admin"]);
  const script = fs.readFileSync(path.join(ROOT, "scripts/rbac-local-stack.mjs"), "utf8");
  assert.match(script, /HOST_INTERNAL_SERVICES\s*=\s*\["acp-chat"\]/);
  assert.match(script, /ACP_CHAT_ROLE_SEPARATION/);
  for (const name of [
    "acp-chat viewer 改工作区文件（越面应拒）",
    "acp-chat coder 改工作区文件（allow 到 handler）",
    "acp-chat reviewer 改工作区文件（越面应拒）",
    "acp-chat viewer 规则审核（越面应拒）",
    "acp-chat reviewer 规则审核（allow 到 handler）",
    "acp-chat coder 规则审核（allow 到 handler）",
  ]) {
    assert.ok(script.includes(`await check("${name}"`), `verifyAcpChatRoles 缺少检查：${name}`);
  }
});

test("全部外部服务清单均已 enforce 且强制可信身份（us-rbac-zhesi-enforce：外部覆盖无 shadow 缺口）", () => {
  const manifests = fs.readdirSync(path.join(ROOT, "rbac/services")).filter((f) => f.endsWith(".json")).map((f) => JSON.parse(fs.readFileSync(path.join(ROOT, "rbac/services", f), "utf8")));
  const external = manifests.filter((m) => m.kind === "external");
  assert.ok(external.length >= 19, `外部服务清单应至少 19 份，实际 ${external.length}`);
  for (const m of external) {
    assert.equal(m.mode, "enforce", `${m.service} 仍为 ${m.mode}，外部服务不允许 shadow 缺口`);
    assert.equal(m.rollout?.stage, "enforce", `${m.service} rollout.stage 未同步 enforce`);
    assert.equal(m.identity?.require, true, `${m.service} 必须要求可信身份`);
  }
});

test("本地栈补齐缺失岗位策略时注入团队归属并同步签发团队身份（保存面 role 声明要求 teamId）", () => {
  assert.equal(STACK_TEAM, "rbac-local-stack");
  const roleBody = policyPostBody({ id: "demo-admin-x", principal: { kind: "role", id: "admin" }, resource: "api:demo/x", actions: ["read"], effect: "allow", title: "t" });
  assert.equal(roleBody.teamId, STACK_TEAM, "role 策略必须带 teamId，否则 Facet 保存面 ROLE_TEAM_REQUIRED 拒收");
  assert.deepEqual(roleBody.principal, { kind: "role", id: "admin" });
  const agentBody = policyPostBody({ id: "demo-agent-x", principal: { kind: "agent", id: "bot" }, resource: "api:demo/x", actions: ["read"], effect: "allow" });
  assert.equal("teamId" in agentBody, false, "非 role 策略不注入 teamId");
  const script = fs.readFileSync(path.join(ROOT, "scripts/rbac-local-stack.mjs"), "utf8");
  assert.match(script, /"--team", STACK_TEAM/, "本地栈签发的身份必须带团队，才能命中按团队落库的岗位策略");
  assert.match(script, /principal: \{ kind: "team", id: STACK_TEAM \}/, "补齐岗位策略前必须先确保团队授权在位");
});
