// HTTP + real-disk persistence acceptance for yizuo-cluster · us-yzc-iterate-without-rebuild:
//   A1: 运行中的团队经 POST /:id/members 新增成员（换一个能力域）→ 其余成员 dutySince 不变、
//       duty.startedAt 不变（运行不中断），新成员按角色在变更时刻进入值守；
//       PATCH 换域只重置被改成员的值守起点；DELETE 移除成员不影响其余成员。
//   A2: 每次变更在 GET /:id/changes 留下操作者(operator=当前用户)、理由(reason)、时间与
//       before/after；缺理由 400 且不留记录；运行中换入不可用域 409 且不改动团队。
//
// Run: node --test test/capability-domain-team-iterate-routes.test.mjs

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import express from "express";

import { createCapabilityDomainTeamDatabase } from "../server/routes/capability-domain-teams-db.js";
import { createCapabilityDomainTeamRoutes } from "../server/routes/capability-domain-teams.js";
import { MEMBER_CONFIG_MISSING, MEMBER_NOT_FOUND, MISSING_REASON } from "../lib/capability-domain-team.js";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const REAL_CATALOG = JSON.parse(
  fs.readFileSync(path.join(REPO_ROOT, "site-plaza/capability-domains.json"), "utf8"),
);

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "capability-domain-team-iterate-routes-"));
test.after(() => fs.rmSync(tmpRoot, { recursive: true, force: true }));

const T0 = Date.parse("2026-12-28T01:00:00Z");
const T1 = Date.parse("2026-12-28T01:30:00Z");
const T2 = Date.parse("2026-12-28T02:00:00Z");
const T3 = Date.parse("2026-12-28T02:30:00Z");

function buildApp({ store, catalog, clock, idFactory, changeIdFactory, authEnabled = false, cellUserEmail = "owner@test" }) {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    const who = req.headers["x-test-user"];
    if (who) req.user = { email: String(who), groups: [] };
    next();
  });
  createCapabilityDomainTeamRoutes(
    app,
    { authEnabled, cellUserEmail },
    {
      store,
      loadCatalog: () => catalog,
      now: () => clock.now,
      idFactory,
      ...(changeIdFactory ? { changeIdFactory } : {}),
    },
  );
  return app;
}

async function withServer(app, fn) {
  const server = app.listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = (method, p, body, headers = {}) =>
    fetch(`${base}${p}`, {
      method,
      headers: {
        ...(body !== undefined ? { "content-type": "application/json" } : {}),
        ...headers,
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    }).then(async (r) => ({ status: r.status, body: await r.json().catch(() => ({})) }));
  try {
    return await fn(call);
  } finally {
    await new Promise((r) => server.close(r));
  }
}

test("A1+A2: add/remove/replace on a running team keep other members on duty, persist the change log across reopen", async () => {
  const dbFile = path.join(tmpRoot, "iterate-main.db");
  const store = createCapabilityDomainTeamDatabase({ file: dbFile });
  const clock = { now: T0 };
  let idSeq = 0;
  let changeSeq = 0;
  const app = buildApp({
    store,
    catalog: REAL_CATALOG,
    clock,
    idFactory: () => `cdt_iter_${++idSeq}`,
    changeIdFactory: () => `cdc_iter_${++changeSeq}`,
  });
  try {
    await withServer(app, async (call) => {
      const created = await call("POST", "/api/capability-domain-teams", {
        name: "运行值守队",
        members: [
          { id: "m-collect", role: "数据采编", domain: "data-intelligence" },
          { id: "m-memory", role: "记忆官", domain: "yongyi-memory" },
        ],
      });
      assert.equal(created.status, 201, JSON.stringify(created.body));
      const teamId = created.body.team.id;
      const started = await call("POST", `/api/capability-domain-teams/${teamId}/start`);
      assert.equal(started.status, 200, JSON.stringify(started.body));
      assert.equal(started.body.team.status, "on_duty");
      assert.deepEqual(
        started.body.team.members.map((m) => [m.id, m.dutySince]),
        [
          ["m-collect", "2026-12-28T01:00:00.000Z"],
          ["m-memory", "2026-12-28T01:00:00.000Z"],
        ],
      );

      // A1: 新增一个成员（换一个能力域 crawl-platform）→ 其余成员不中断，新成员按其角色值守
      clock.now = T1;
      const added = await call("POST", `/api/capability-domain-teams/${teamId}/members`, {
        role: "采集调度",
        domain: "crawl-platform",
        reason: "补采集调度成员",
      });
      assert.equal(added.status, 200, JSON.stringify(added.body));
      assert.equal(added.body.ok, true);
      const teamAfterAdd = added.body.team;
      assert.equal(teamAfterAdd.status, "on_duty");
      assert.equal(teamAfterAdd.duty.startedAt, "2026-12-28T01:00:00.000Z");
      const byId = Object.fromEntries(teamAfterAdd.members.map((m) => [m.id, m]));
      assert.equal(byId["m-collect"].dutySince, "2026-12-28T01:00:00.000Z");
      assert.equal(byId["m-memory"].dutySince, "2026-12-28T01:00:00.000Z");
      assert.equal(byId["member-3"].role, "采集调度");
      assert.equal(byId["member-3"].domain, "crawl-platform");
      assert.equal(byId["member-3"].dutySince, "2026-12-28T01:30:00.000Z");
      assert.deepEqual(teamAfterAdd.duty.memberIds, ["m-collect", "m-memory", "member-3"]);
      assert.deepEqual(teamAfterAdd.duty.domains, ["data-intelligence", "yongyi-memory", "crawl-platform"]);
      assert.equal(added.body.change.seq, 1);
      assert.equal(added.body.change.action, "member_added");
      assert.equal(added.body.change.operator, "owner@test");
      assert.equal(added.body.change.reason, "补采集调度成员");
      assert.equal(added.body.change.memberId, "member-3");
      assert.equal(added.body.change.at, "2026-12-28T01:30:00.000Z");
      assert.equal(added.body.change.before.member, null);
      assert.equal(added.body.change.after.member.id, "member-3");

      // 缺理由 → 400 missing_reason，不落任何变更记录，团队不变
      const noReason = await call("POST", `/api/capability-domain-teams/${teamId}/members`, {
        role: "审校",
        domain: "legal-text",
      });
      assert.equal(noReason.status, 400, JSON.stringify(noReason.body));
      assert.equal(noReason.body.code, MISSING_REASON);
      assert.equal((await call("GET", `/api/capability-domain-teams/${teamId}`)).body.team.members.length, 3);
      assert.equal((await call("GET", `/api/capability-domain-teams/${teamId}/changes`)).body.changes.length, 1);

      // 替换成员能力域：只有被替换的成员重新起算 dutySince
      clock.now = T2;
      const replaced = await call("PATCH", `/api/capability-domain-teams/${teamId}/members/member-3`, {
        domain: "artifact-studio",
        reason: "采集调度改成看板制作",
      });
      assert.equal(replaced.status, 200, JSON.stringify(replaced.body));
      const teamAfterReplace = replaced.body.team;
      assert.equal(teamAfterReplace.status, "on_duty");
      assert.equal(teamAfterReplace.duty.startedAt, "2026-12-28T01:00:00.000Z");
      const replacedById = Object.fromEntries(teamAfterReplace.members.map((m) => [m.id, m]));
      assert.equal(replacedById["m-collect"].dutySince, "2026-12-28T01:00:00.000Z");
      assert.equal(replacedById["m-memory"].dutySince, "2026-12-28T01:00:00.000Z");
      assert.equal(replacedById["member-3"].domain, "artifact-studio");
      const artifactDomain = REAL_CATALOG.domains.find((d) => d.slug === "artifact-studio");
      assert.equal(replacedById["member-3"].domainLabel, artifactDomain.labels["zh-CN"]);
      assert.equal(replacedById["member-3"].dutySince, "2026-12-28T02:00:00.000Z");
      assert.equal(replaced.body.change.seq, 2);
      assert.equal(replaced.body.change.action, "member_domain_replaced");
      assert.equal(replaced.body.change.operator, "owner@test");
      assert.equal(replaced.body.change.reason, "采集调度改成看板制作");
      assert.equal(replaced.body.change.before.member.domain, "crawl-platform");
      assert.equal(replaced.body.change.before.member.dutySince, "2026-12-28T01:30:00.000Z");
      assert.equal(replaced.body.change.after.member.domain, "artifact-studio");
      assert.equal(replaced.body.change.after.member.dutySince, "2026-12-28T02:00:00.000Z");

      // 移除成员：其余成员 dutySince / duty.startedAt 不变
      clock.now = T3;
      const removed = await call("DELETE", `/api/capability-domain-teams/${teamId}/members/m-memory`, {
        reason: "缩减记忆官",
      });
      assert.equal(removed.status, 200, JSON.stringify(removed.body));
      const teamAfterRemove = removed.body.team;
      assert.equal(teamAfterRemove.status, "on_duty");
      assert.equal(teamAfterRemove.duty.startedAt, "2026-12-28T01:00:00.000Z");
      assert.deepEqual(
        teamAfterRemove.members.map((m) => [m.id, m.dutySince]),
        [
          ["m-collect", "2026-12-28T01:00:00.000Z"],
          ["member-3", "2026-12-28T02:00:00.000Z"],
        ],
      );
      assert.deepEqual(teamAfterRemove.duty.memberIds, ["m-collect", "member-3"]);
      assert.deepEqual(teamAfterRemove.duty.domains, ["data-intelligence", "artifact-studio"]);
      assert.equal(removed.body.change.seq, 3);
      assert.equal(removed.body.change.action, "member_removed");
      assert.equal(removed.body.change.operator, "owner@test");
      assert.equal(removed.body.change.reason, "缩减记忆官");
      assert.equal(removed.body.change.before.member.id, "m-memory");
      assert.equal(removed.body.change.after.member, null);

      // A2: 查看变更记录 —— 三条按 seq 排列，留有操作者与理由，可追溯
      const changes = await call("GET", `/api/capability-domain-teams/${teamId}/changes`);
      assert.equal(changes.status, 200);
      assert.equal(changes.body.ok, true);
      assert.equal(changes.body.teamId, teamId);
      assert.deepEqual(
        changes.body.changes.map((c) => [c.seq, c.action, c.operator, c.reason, c.memberId]),
        [
          [1, "member_added", "owner@test", "补采集调度成员", "member-3"],
          [2, "member_domain_replaced", "owner@test", "采集调度改成看板制作", "member-3"],
          [3, "member_removed", "owner@test", "缩减记忆官", "m-memory"],
        ],
      );
      for (const c of changes.body.changes) {
        assert.ok(c.at, "change must carry timestamp");
        assert.ok(c.before && c.after, "change must carry before/after");
      }

      // 运行中换入不可用域 → 409 member_config_missing，点名成员，团队/记录均不变
      const ghostAdd = await call("POST", `/api/capability-domain-teams/${teamId}/members`, {
        id: "m-ghost",
        role: "审校",
        domain: "ghost-domain",
        reason: "加一个缺域成员",
      });
      assert.equal(ghostAdd.status, 409, JSON.stringify(ghostAdd.body));
      assert.equal(ghostAdd.body.code, MEMBER_CONFIG_MISSING);
      assert.deepEqual(
        ghostAdd.body.missingMembers.map((m) => [m.id, m.role, m.domain]),
        [["m-ghost", "审校", "ghost-domain"]],
      );
      assert.equal(ghostAdd.body.team.status, "on_duty");
      assert.equal(ghostAdd.body.team.members.length, 2);

      const ghostReplace = await call("PATCH", `/api/capability-domain-teams/${teamId}/members/member-3`, {
        domain: "ghost-domain",
        reason: "换成缺域",
      });
      assert.equal(ghostReplace.status, 409, JSON.stringify(ghostReplace.body));
      assert.equal(ghostReplace.body.code, MEMBER_CONFIG_MISSING);
      assert.equal(ghostReplace.body.missingMembers[0].id, "member-3");

      const changesAfterFailures = await call("GET", `/api/capability-domain-teams/${teamId}/changes`);
      assert.equal(changesAfterFailures.body.changes.length, 3, "失败的变更不得留下记录");
      const teamAfterFailures = await call("GET", `/api/capability-domain-teams/${teamId}`);
      assert.deepEqual(
        teamAfterFailures.body.team.members.map((m) => [m.id, m.domain, m.dutySince]),
        [
          ["m-collect", "data-intelligence", "2026-12-28T01:00:00.000Z"],
          ["member-3", "artifact-studio", "2026-12-28T02:00:00.000Z"],
        ],
      );

      // 未知成员 / 非法 slug / 无理由 DELETE 都被拒，且不留记录
      const unknownMember = await call("PATCH", `/api/capability-domain-teams/${teamId}/members/m-nope`, {
        domain: "legal-text",
        reason: "换域",
      });
      assert.equal(unknownMember.status, 404);
      assert.equal(unknownMember.body.code, MEMBER_NOT_FOUND);
      const unknownDelete = await call("DELETE", `/api/capability-domain-teams/${teamId}/members/m-nope`, {
        reason: "删掉不存在",
      });
      assert.equal(unknownDelete.status, 404);
      assert.equal(unknownDelete.body.code, MEMBER_NOT_FOUND);
      const badSlug = await call("POST", `/api/capability-domain-teams/${teamId}/members`, {
        role: "审校",
        domain: "Not A Slug",
        reason: "非法域",
      });
      assert.equal(badSlug.status, 400);
      assert.equal(badSlug.body.code, "invalid_domain");
      const deleteNoReason = await call("DELETE", `/api/capability-domain-teams/${teamId}/members/m-collect`, {});
      assert.equal(deleteNoReason.status, 400);
      assert.equal(deleteNoReason.body.code, MISSING_REASON);
      assert.equal((await call("GET", `/api/capability-domain-teams/${teamId}/changes`)).body.changes.length, 3);
    });
  } finally {
    store.close();
  }

  // 重开同一个 sqlite 文件：members/dutySince + 变更记录（operator/reason/before/after）都持久化
  const reopened = createCapabilityDomainTeamDatabase({ file: dbFile });
  try {
    const clock = { now: T3 + 60_000 };
    const app2 = buildApp({ store: reopened, catalog: REAL_CATALOG, clock, idFactory: () => "unused" });
    await withServer(app2, async (call) => {
      const read = await call("GET", "/api/capability-domain-teams/cdt_iter_1");
      assert.equal(read.status, 200);
      assert.equal(read.body.team.status, "on_duty");
      assert.equal(read.body.team.duty.startedAt, "2026-12-28T01:00:00.000Z");
      assert.deepEqual(
        read.body.team.members.map((m) => [m.id, m.domain, m.dutySince]),
        [
          ["m-collect", "data-intelligence", "2026-12-28T01:00:00.000Z"],
          ["member-3", "artifact-studio", "2026-12-28T02:00:00.000Z"],
        ],
      );
      const changes = await call("GET", "/api/capability-domain-teams/cdt_iter_1/changes");
      assert.equal(changes.status, 200);
      assert.deepEqual(
        changes.body.changes.map((c) => [c.seq, c.action, c.operator, c.reason, c.memberId, c.at]),
        [
          [1, "member_added", "owner@test", "补采集调度成员", "member-3", "2026-12-28T01:30:00.000Z"],
          [2, "member_domain_replaced", "owner@test", "采集调度改成看板制作", "member-3", "2026-12-28T02:00:00.000Z"],
          [3, "member_removed", "owner@test", "缩减记忆官", "m-memory", "2026-12-28T02:30:00.000Z"],
        ],
      );
      assert.equal(changes.body.changes[1].before.member.domain, "crawl-platform");
      assert.equal(changes.body.changes[1].after.member.domain, "artifact-studio");
      assert.equal(changes.body.changes[2].before.member.id, "m-memory");
      assert.equal(changes.body.changes[2].after.member, null);
    });
  } finally {
    reopened.close();
  }
});

test("auth + ownership: new iterate endpoints are 401 anonymous, 404 for foreign user; operator is the authenticated user", async () => {
  const dbFile = path.join(tmpRoot, "iterate-auth.db");
  const store = createCapabilityDomainTeamDatabase({ file: dbFile });
  const clock = { now: T0 };
  let idSeq = 0;
  const app = buildApp({
    store,
    catalog: REAL_CATALOG,
    clock,
    idFactory: () => `cdt_auth_${++idSeq}`,
    authEnabled: true,
    cellUserEmail: "owner@test",
  });
  try {
    await withServer(app, async (call) => {
      const created = await call(
        "POST",
        "/api/capability-domain-teams",
        { name: "alice 队", members: [{ id: "m1", role: "甲", domain: "data-intelligence" }] },
        { "x-test-user": "alice@test" },
      );
      assert.equal(created.status, 201, JSON.stringify(created.body));
      const id = created.body.team.id;
      await call("POST", `/api/capability-domain-teams/${id}/start`, undefined, { "x-test-user": "alice@test" });

      for (const [method, p, body] of [
        ["GET", `/api/capability-domain-teams/${id}/changes`, undefined],
        ["POST", `/api/capability-domain-teams/${id}/members`, { role: "乙", domain: "legal-text", reason: "加人" }],
        ["PATCH", `/api/capability-domain-teams/${id}/members/m1`, { domain: "legal-text", reason: "换域" }],
        ["DELETE", `/api/capability-domain-teams/${id}/members/m1`, { reason: "删人" }],
      ]) {
        const anon = await call(method, p, body);
        assert.equal(anon.status, 401, `${method} ${p} anonymous should 401`);
        const foreign = await call(method, p, body, { "x-test-user": "bob@test" });
        assert.equal(foreign.status, 404, `${method} ${p} foreign should 404`);
      }
      assert.equal((await call("GET", `/api/capability-domain-teams/${id}/changes`, undefined, { "x-test-user": "alice@test" })).body.changes.length, 0);

      // alice 的变更记录 operator = alice@test（来自认证身份）
      clock.now = T1;
      const added = await call(
        "POST",
        `/api/capability-domain-teams/${id}/members`,
        { role: "乙", domain: "legal-text", reason: "加一个法律成员" },
        { "x-test-user": "alice@test" },
      );
      assert.equal(added.status, 200, JSON.stringify(added.body));
      assert.equal(added.body.change.operator, "alice@test");
      assert.equal(added.body.change.reason, "加一个法律成员");
      const changes = await call("GET", `/api/capability-domain-teams/${id}/changes`, undefined, {
        "x-test-user": "alice@test",
      });
      assert.equal(changes.status, 200);
      assert.equal(changes.body.changes.length, 1);
      assert.equal(changes.body.changes[0].operator, "alice@test");
    });
  } finally {
    store.close();
  }
});

test("last member cannot be removed; stopped teams can iterate with draft warnings until start", async () => {
  const dbFile = path.join(tmpRoot, "iterate-edge.db");
  const store = createCapabilityDomainTeamDatabase({ file: dbFile });
  const clock = { now: T0 };
  let idSeq = 0;
  const app = buildApp({ store, catalog: REAL_CATALOG, clock, idFactory: () => `cdt_edge_${++idSeq}` });
  try {
    await withServer(app, async (call) => {
      // 单人运行中的团队：不能移除最后一名成员
      const solo = await call("POST", "/api/capability-domain-teams", {
        name: "单人队",
        members: [{ id: "m1", role: "甲", domain: "data-intelligence" }],
      });
      const soloId = solo.body.team.id;
      await call("POST", `/api/capability-domain-teams/${soloId}/start`);
      const last = await call("DELETE", `/api/capability-domain-teams/${soloId}/members/m1`, { reason: "清空" });
      assert.equal(last.status, 400, JSON.stringify(last.body));
      assert.equal(last.body.code, "empty_members");
      const soloAfter = await call("GET", `/api/capability-domain-teams/${soloId}`);
      assert.equal(soloAfter.body.team.status, "on_duty");
      assert.equal(soloAfter.body.team.members.length, 1);
      assert.equal((await call("GET", `/api/capability-domain-teams/${soloId}/changes`)).body.changes.length, 0);

      // stopped 团队：增删/换域照常记录，但换上不可用域带 warning，start 仍被拒
      const draft = await call("POST", "/api/capability-domain-teams", {
        name: "草稿队",
        members: [
          { id: "m1", role: "甲", domain: "data-intelligence" },
          { id: "m2", role: "乙", domain: "yongyi-memory" },
        ],
      });
      const draftId = draft.body.team.id;
      clock.now = T1;
      const added = await call("POST", `/api/capability-domain-teams/${draftId}/members`, {
        id: "m3",
        role: "丙",
        domain: "coming-domain",
        reason: "先占位",
      });
      assert.equal(added.status, 200, JSON.stringify(added.body));
      assert.equal(added.body.team.status, "stopped");
      assert.equal(added.body.team.duty, null);
      assert.equal(added.body.warnings.length, 1);
      assert.equal(added.body.warnings[0].code, MEMBER_CONFIG_MISSING);
      assert.equal(added.body.change.reason, "先占位");
      const started = await call("POST", `/api/capability-domain-teams/${draftId}/start`);
      assert.equal(started.status, 409);
      assert.equal(started.body.code, MEMBER_CONFIG_MISSING);
      const removed = await call("DELETE", `/api/capability-domain-teams/${draftId}/members/m3`, { reason: "占位撤回" });
      assert.equal(removed.status, 200, JSON.stringify(removed.body));
      assert.equal(removed.body.team.status, "stopped");
      assert.equal(removed.body.team.members.length, 2);
      const changes = await call("GET", `/api/capability-domain-teams/${draftId}/changes`);
      assert.deepEqual(
        changes.body.changes.map((c) => [c.seq, c.action, c.operator, c.reason, c.memberId]),
        [
          [1, "member_added", "owner@test", "先占位", "m3"],
          [2, "member_removed", "owner@test", "占位撤回", "m3"],
        ],
      );
    });
  } finally {
    store.close();
  }
});