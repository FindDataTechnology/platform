// Acceptance for yizuo-cluster · us-yzc-iterate-without-rebuild (pure functions):
//   A1: 运行中的团队新增成员（换一个能力域）→ 其余成员 dutySince / duty.startedAt 不变
//       （运行不中断），新成员按其角色/能力域在变更时刻进入值守（dutySince=变更时刻）。
//   A2: 每次编排变更（增删成员 / 替换能力域）都产出带操作者(operator)与理由(reason)
//       的变更记录（before / after），缺操作者或理由直接拒绝且不改动团队。
//
// Run: node --test test/capability-domain-team-iterate.test.mjs

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  MEMBER_CONFIG_MISSING,
  MEMBER_NOT_FOUND,
  MISSING_OPERATOR,
  MISSING_REASON,
  applyCapabilityDomainTeamChange,
  composeCapabilityDomainTeam,
  isCapabilityDomainTeamOnDuty,
  normalizeCapabilityDomainCatalog,
  presentCapabilityDomainTeam,
  startCapabilityDomainTeam,
} from "../lib/capability-domain-team.js";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const REAL_CATALOG = JSON.parse(
  fs.readFileSync(path.join(REPO_ROOT, "site-plaza/capability-domains.json"), "utf8"),
);
const CATALOG = normalizeCapabilityDomainCatalog(REAL_CATALOG);

const T0 = Date.parse("2026-12-28T01:00:00Z");
const T1 = Date.parse("2026-12-28T01:30:00Z");
const T2 = Date.parse("2026-12-28T02:00:00Z");
const T3 = Date.parse("2026-12-28T02:30:00Z");

function runningTeam() {
  const composed = composeCapabilityDomainTeam(
    {
      id: "cdt_iterate",
      name: "运行值守队",
      members: [
        { id: "m-collect", role: "数据采编", domain: "data-intelligence" },
        { id: "m-memory", role: "记忆官", domain: "yongyi-memory" },
        { id: "m-artifact", role: "看板制作", domain: "artifact-studio" },
      ],
    },
    { catalog: CATALOG, now: T0 },
  );
  assert.equal(composed.ok, true, JSON.stringify(composed));
  const started = startCapabilityDomainTeam(composed.team, { catalog: CATALOG, now: T0 });
  assert.equal(started.ok, true, JSON.stringify(started));
  assert.equal(started.team.status, "on_duty");
  for (const m of started.team.members) assert.equal(m.dutySince, "2026-12-28T01:00:00.000Z");
  return started.team;
}

test("start stamps each member with its own dutySince; present exposes it", () => {
  const team = runningTeam();
  const presented = presentCapabilityDomainTeam(team, { catalog: CATALOG });
  assert.equal(presented.status, "on_duty");
  assert.deepEqual(
    presented.members.map((m) => [m.id, m.dutySince]),
    [
      ["m-collect", "2026-12-28T01:00:00.000Z"],
      ["m-memory", "2026-12-28T01:00:00.000Z"],
      ["m-artifact", "2026-12-28T01:00:00.000Z"],
    ],
  );
});

test("A1: adding a member to a running team keeps other members on duty uninterrupted; new member enters duty by role", () => {
  const team = runningTeam();
  const snapshot = JSON.stringify(team);
  const out = applyCapabilityDomainTeamChange(
    team,
    {
      action: "member_added",
      operator: "alice@test",
      reason: "补一个爬虫调度成员",
      member: { id: "m-crawl", role: "采集调度", domain: "crawl-platform" },
    },
    { catalog: CATALOG, now: T1 },
  );
  assert.equal(out.ok, true, JSON.stringify(out));
  assert.deepEqual(out.warnings, []);
  assert.equal(JSON.stringify(team), snapshot, "纯函数不得修改入参 team");

  // 团队仍是同一支在值守的队：duty.startedAt 不变，原成员 dutySince 不变（不中断）
  assert.equal(out.team.status, "on_duty");
  assert.equal(isCapabilityDomainTeamOnDuty(out.team), true);
  assert.equal(out.team.duty.startedAt, "2026-12-28T01:00:00.000Z");
  const byId = Object.fromEntries(out.team.members.map((m) => [m.id, m]));
  assert.equal(byId["m-collect"].dutySince, "2026-12-28T01:00:00.000Z");
  assert.equal(byId["m-memory"].dutySince, "2026-12-28T01:00:00.000Z");
  assert.equal(byId["m-artifact"].dutySince, "2026-12-28T01:00:00.000Z");

  // 新成员按自己的角色/能力域在变更时刻进入值守
  assert.equal(byId["m-crawl"].role, "采集调度");
  assert.equal(byId["m-crawl"].domain, "crawl-platform");
  assert.equal(byId["m-crawl"].domainLabel, CATALOG.bySlug.get("crawl-platform").label);
  assert.equal(byId["m-crawl"].domainAvailable, true);
  assert.equal(byId["m-crawl"].dutySince, "2026-12-28T01:30:00.000Z");
  assert.deepEqual(out.team.duty.memberIds, ["m-collect", "m-memory", "m-artifact", "m-crawl"]);
  assert.deepEqual(out.team.duty.domains, ["data-intelligence", "yongyi-memory", "artifact-studio", "crawl-platform"]);

  // 变更记录：操作者、理由、成员、时间、前后对照
  assert.equal(out.record.teamId, "cdt_iterate");
  assert.equal(out.record.action, "member_added");
  assert.equal(out.record.operator, "alice@test");
  assert.equal(out.record.reason, "补一个爬虫调度成员");
  assert.equal(out.record.memberId, "m-crawl");
  assert.equal(out.record.role, "采集调度");
  assert.equal(out.record.domain, "crawl-platform");
  assert.equal(out.record.at, "2026-12-28T01:30:00.000Z");
  assert.equal(out.record.before.member, null);
  assert.equal(out.record.after.member.id, "m-crawl");
  assert.equal(out.record.after.member.dutySince, "2026-12-28T01:30:00.000Z");
  assert.deepEqual(out.record.before.roster.memberIds, ["m-collect", "m-memory", "m-artifact"]);
  assert.deepEqual(out.record.after.roster.memberIds, ["m-collect", "m-memory", "m-artifact", "m-crawl"]);
  assert.equal(out.record.before.roster.dutyStartedAt, "2026-12-28T01:00:00.000Z");
  assert.equal(out.record.after.roster.dutyStartedAt, "2026-12-28T01:00:00.000Z");
  assert.equal(out.record.after.roster.status, "on_duty");
});

test("removing a member keeps remaining members on duty; removing the last member is refused", () => {
  const team = runningTeam();
  const removed = applyCapabilityDomainTeamChange(
    team,
    { action: "member_removed", operator: "alice@test", reason: "撤掉看板制作", memberId: "m-artifact" },
    { catalog: CATALOG, now: T1 },
  );
  assert.equal(removed.ok, true, JSON.stringify(removed));
  assert.equal(removed.team.status, "on_duty");
  assert.equal(removed.team.duty.startedAt, "2026-12-28T01:00:00.000Z");
  assert.deepEqual(
    removed.team.members.map((m) => [m.id, m.dutySince]),
    [
      ["m-collect", "2026-12-28T01:00:00.000Z"],
      ["m-memory", "2026-12-28T01:00:00.000Z"],
    ],
  );
  assert.deepEqual(removed.team.duty.memberIds, ["m-collect", "m-memory"]);
  assert.deepEqual(removed.team.duty.domains, ["data-intelligence", "yongyi-memory"]);
  assert.equal(removed.record.action, "member_removed");
  assert.equal(removed.record.operator, "alice@test");
  assert.equal(removed.record.reason, "撤掉看板制作");
  assert.equal(removed.record.memberId, "m-artifact");
  assert.equal(removed.record.before.member.id, "m-artifact");
  assert.equal(removed.record.after.member, null);

  const unknown = applyCapabilityDomainTeamChange(
    team,
    { action: "member_removed", operator: "alice@test", reason: "撤掉不存在成员", memberId: "m-nope" },
    { catalog: CATALOG, now: T1 },
  );
  assert.equal(unknown.ok, false);
  assert.equal(unknown.code, MEMBER_NOT_FOUND);

  // 逐一移除到只剩 1 人后，不能移除最后一名成员
  const oneLeft = {
    ...removed.team,
    members: [removed.team.members[0]],
    duty: { ...removed.team.duty, memberIds: ["m-collect"], domains: ["data-intelligence"] },
  };
  const last = applyCapabilityDomainTeamChange(
    oneLeft,
    { action: "member_removed", operator: "alice@test", reason: "清空团队", memberId: "m-collect" },
    { catalog: CATALOG, now: T2 },
  );
  assert.equal(last.ok, false);
  assert.equal(last.code, "empty_members");
  assert.equal(oneLeft.members.length, 1);
});

test("replacing a member's capability domain only restarts that member's duty; others keep their dutySince", () => {
  const team = runningTeam();
  const out = applyCapabilityDomainTeamChange(
    team,
    {
      action: "member_domain_replaced",
      operator: "alice@test",
      reason: "看板制作改用文档处理",
      memberId: "m-artifact",
      domain: "document-processing",
      role: "文档工坊",
    },
    { catalog: CATALOG, now: T1 },
  );
  assert.equal(out.ok, true, JSON.stringify(out));
  assert.equal(out.team.status, "on_duty");
  assert.equal(out.team.duty.startedAt, "2026-12-28T01:00:00.000Z");
  const byId = Object.fromEntries(out.team.members.map((m) => [m.id, m]));
  assert.equal(byId["m-collect"].dutySince, "2026-12-28T01:00:00.000Z");
  assert.equal(byId["m-memory"].dutySince, "2026-12-28T01:00:00.000Z");
  assert.equal(byId["m-artifact"].dutySince, "2026-12-28T01:30:00.000Z");
  assert.equal(byId["m-artifact"].domain, "document-processing");
  assert.equal(byId["m-artifact"].domainLabel, CATALOG.bySlug.get("document-processing").label);
  assert.equal(byId["m-artifact"].role, "文档工坊");
  assert.deepEqual(out.team.duty.domains, ["data-intelligence", "yongyi-memory", "document-processing"]);
  assert.deepEqual(out.team.duty.memberIds, ["m-collect", "m-memory", "m-artifact"]);

  assert.equal(out.record.action, "member_domain_replaced");
  assert.equal(out.record.operator, "alice@test");
  assert.equal(out.record.reason, "看板制作改用文档处理");
  assert.equal(out.record.memberId, "m-artifact");
  assert.equal(out.record.before.member.domain, "artifact-studio");
  assert.equal(out.record.before.member.role, "看板制作");
  assert.equal(out.record.after.member.domain, "document-processing");
  assert.equal(out.record.after.member.role, "文档工坊");
  assert.equal(out.record.after.member.dutySince, "2026-12-28T01:30:00.000Z");

  // 仅换域、保留角色
  const domainOnly = applyCapabilityDomainTeamChange(
    team,
    {
      action: "member_domain_replaced",
      operator: "alice@test",
      reason: "换一个可用域",
      memberId: "m-memory",
      domain: "crawl-platform",
    },
    { catalog: CATALOG, now: T2 },
  );
  assert.equal(domainOnly.ok, true, JSON.stringify(domainOnly));
  const updated = domainOnly.team.members.find((m) => m.id === "m-memory");
  assert.equal(updated.role, "记忆官");
  assert.equal(updated.domain, "crawl-platform");
  assert.equal(updated.dutySince, "2026-12-28T02:00:00.000Z");
  assert.equal(domainOnly.team.members.find((m) => m.id === "m-collect").dutySince, "2026-12-28T01:00:00.000Z");

  // 域与角色都没变 → no_change，不产记录
  const noop = applyCapabilityDomainTeamChange(
    team,
    {
      action: "member_domain_replaced",
      operator: "alice@test",
      reason: "原样",
      memberId: "m-artifact",
      domain: "artifact-studio",
      role: "看板制作",
    },
    { catalog: CATALOG, now: T2 },
  );
  assert.equal(noop.ok, false);
  assert.equal(noop.code, "no_change");

  // 换成别的成员已占用的角色 → duplicate_role
  const dupRole = applyCapabilityDomainTeamChange(
    team,
    {
      action: "member_domain_replaced",
      operator: "alice@test",
      reason: "抢角色",
      memberId: "m-artifact",
      domain: "crawl-platform",
      role: "数据采编",
    },
    { catalog: CATALOG, now: T2 },
  );
  assert.equal(dupRole.ok, false);
  assert.equal(dupRole.code, "duplicate_role");

  // 运行中团队换成不可用能力域 → fail-closed，点名成员，原队不变
  const missing = applyCapabilityDomainTeamChange(
    team,
    {
      action: "member_domain_replaced",
      operator: "alice@test",
      reason: "换成坏域",
      memberId: "m-artifact",
      domain: "ghost-domain",
    },
    { catalog: CATALOG, now: T2 },
  );
  assert.equal(missing.ok, false);
  assert.equal(missing.code, MEMBER_CONFIG_MISSING);
  assert.equal(missing.missingMembers.length, 1);
  assert.deepEqual(
    [missing.missingMembers[0].id, missing.missingMembers[0].role, missing.missingMembers[0].domain],
    ["m-artifact", "看板制作", "ghost-domain"],
  );
  assert.match(missing.error, /m-artifact/);
  assert.equal(missing.team.members.find((m) => m.id === "m-artifact").domain, "artifact-studio");
  assert.equal(missing.team.members.find((m) => m.id === "m-artifact").dutySince, "2026-12-28T01:00:00.000Z");
});

test("A2: orchestration change must carry operator and reason; invalid additions are rejected without touching the team", () => {
  const team = runningTeam();
  const snapshot = JSON.stringify(team);

  const noOperator = applyCapabilityDomainTeamChange(
    team,
    { action: "member_added", operator: "  ", reason: "补成员", member: { role: "审校", domain: "legal-text" } },
    { catalog: CATALOG, now: T1 },
  );
  assert.equal(noOperator.ok, false);
  assert.equal(noOperator.code, MISSING_OPERATOR);

  const noReason = applyCapabilityDomainTeamChange(
    team,
    { action: "member_added", operator: "alice@test", member: { role: "审校", domain: "legal-text" } },
    { catalog: CATALOG, now: T1 },
  );
  assert.equal(noReason.ok, false);
  assert.equal(noReason.code, MISSING_REASON);

  const neither = applyCapabilityDomainTeamChange(
    team,
    { action: "member_added", member: { role: "审校", domain: "legal-text" } },
    { catalog: CATALOG, now: T1 },
  );
  assert.equal(neither.ok, false);
  assert.deepEqual(neither.issues.map((i) => i.code).sort(), [MISSING_OPERATOR, MISSING_REASON]);

  const dupRole = applyCapabilityDomainTeamChange(
    team,
    { action: "member_added", operator: "alice@test", reason: "重复角色", member: { role: "数据采编", domain: "legal-text" } },
    { catalog: CATALOG, now: T1 },
  );
  assert.equal(dupRole.ok, false);
  assert.equal(dupRole.code, "duplicate_role");

  const dupId = applyCapabilityDomainTeamChange(
    team,
    {
      action: "member_added",
      operator: "alice@test",
      reason: "重复 id",
      member: { id: "m-collect", role: "审校", domain: "legal-text" },
    },
    { catalog: CATALOG, now: T1 },
  );
  assert.equal(dupId.ok, false);
  assert.equal(dupId.code, "duplicate_member_id");

  const badSlug = applyCapabilityDomainTeamChange(
    team,
    { action: "member_added", operator: "alice@test", reason: "非法域", member: { role: "审校", domain: "Not A Slug" } },
    { catalog: CATALOG, now: T1 },
  );
  assert.equal(badSlug.ok, false);
  assert.equal(badSlug.code, "invalid_domain");

  const unknownAction = applyCapabilityDomainTeamChange(
    team,
    { action: "team_rebuilt", operator: "alice@test", reason: "重建整队" },
    { catalog: CATALOG, now: T1 },
  );
  assert.equal(unknownAction.ok, false);
  assert.equal(unknownAction.code, "invalid_action");

  // 运行中新增引用不可用能力域的成员 → fail-closed，原队一字不改
  const missing = applyCapabilityDomainTeamChange(
    team,
    {
      action: "member_added",
      operator: "alice@test",
      reason: "加一个缺域成员",
      member: { id: "m-ghost", role: "审校", domain: "ghost-domain" },
    },
    { catalog: CATALOG, now: T1 },
  );
  assert.equal(missing.ok, false);
  assert.equal(missing.code, MEMBER_CONFIG_MISSING);
  assert.deepEqual(
    missing.missingMembers.map((m) => [m.id, m.role, m.domain]),
    [["m-ghost", "审校", "ghost-domain"]],
  );
  assert.equal(JSON.stringify(team), snapshot, "失败的变更不得修改原团队");
  assert.equal(missing.team.members.length, 3);

  // 未启动的团队（stopped）允许先加入不可用域成员（带 warning），start 时再拦
  const composed = composeCapabilityDomainTeam(
    { id: "cdt_stopped", name: "草稿队", members: [{ id: "m1", role: "甲", domain: "data-intelligence" }] },
    { catalog: CATALOG, now: T0 },
  );
  const draftAdd = applyCapabilityDomainTeamChange(
    composed.team,
    {
      action: "member_added",
      operator: "alice@test",
      reason: "先占位",
      member: { id: "m2", role: "乙", domain: "coming-domain" },
    },
    { catalog: CATALOG, now: T1 },
  );
  assert.equal(draftAdd.ok, true, JSON.stringify(draftAdd));
  assert.equal(draftAdd.team.status, "stopped");
  assert.equal(draftAdd.team.duty, null);
  assert.equal(draftAdd.warnings.length, 1);
  assert.equal(draftAdd.warnings[0].code, MEMBER_CONFIG_MISSING);
  assert.equal(draftAdd.record.operator, "alice@test");
  assert.equal(draftAdd.record.after.member.dutySince, null);
});

test("legacy on-duty team without member dutySince is normalized from duty.startedAt on change", () => {
  const legacy = {
    id: "cdt_legacy",
    name: "老团队",
    status: "on_duty",
    duty: { startedAt: "2026-12-27T00:00:00.000Z", memberIds: ["m1", "m2"], domains: ["data-intelligence", "yongyi-memory"] },
    members: [
      { id: "m1", role: "甲", domain: "data-intelligence", domainLabel: "数据获取与分析", domainAvailable: true },
      { id: "m2", role: "乙", domain: "yongyi-memory", domainLabel: "记忆", domainAvailable: true },
    ],
    createdAt: "2026-12-27T00:00:00.000Z",
    updatedAt: "2026-12-27T00:00:00.000Z",
  };
  const out = applyCapabilityDomainTeamChange(
    legacy,
    { action: "member_added", operator: "alice@test", reason: "加第三人", member: { id: "m3", role: "丙", domain: "artifact-studio" } },
    { catalog: CATALOG, now: T3 },
  );
  assert.equal(out.ok, true, JSON.stringify(out));
  assert.deepEqual(
    out.team.members.map((m) => [m.id, m.dutySince]),
    [
      ["m1", "2026-12-27T00:00:00.000Z"],
      ["m2", "2026-12-27T00:00:00.000Z"],
      ["m3", "2026-12-28T02:30:00.000Z"],
    ],
  );
  assert.equal(out.team.duty.startedAt, "2026-12-27T00:00:00.000Z");
});