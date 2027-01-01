// Acceptance for yizuo-cluster · us-yzc-compose-team (capability-domain teams):
//   A1: 若干可用能力域 → 按角色组成团队 → 每个成员绑定能力域+角色 → 团队可启动进入值守(on_duty)
//   A2: 某成员引用的能力域不可用 → 启动团队明确报该成员配置缺失(member_config_missing)，
//       团队保持 stopped，不启动残缺团队冒充完整；域恢复可用后可再启动成功。
//
// Run: node --test test/capability-domain-team.test.mjs

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  CAPABILITY_DOMAIN_TEAM_SCHEMA,
  MEMBER_CONFIG_MISSING,
  composeCapabilityDomainTeam,
  isCapabilityDomainTeamOnDuty,
  normalizeCapabilityDomainCatalog,
  presentCapabilityDomainTeam,
  resolveCapabilityDomainAvailability,
  startCapabilityDomainTeam,
} from "../lib/capability-domain-team.js";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const REAL_CATALOG = JSON.parse(
  fs.readFileSync(path.join(REPO_ROOT, "site-plaza/capability-domains.json"), "utf8"),
);

const AVAILABLE_TEAM = {
  id: "cdt_a1",
  name: "运行值守队",
  members: [
    { id: "m-collect", role: "数据采编", domain: "data-intelligence" },
    { id: "m-memory", role: "记忆官", domain: "yongyi-memory" },
    { id: "m-artifact", role: "看板制作", domain: "artifact-studio" },
  ],
};

test("catalog: real capability-domains.json normalizes to the 13 curated available domains", () => {
  const catalog = normalizeCapabilityDomainCatalog(REAL_CATALOG);
  assert.ok(catalog);
  assert.equal(catalog.domains.length, 13);
  assert.equal(catalog.bySlug.size, 13);
  for (const slug of ["data-intelligence", "crawl-platform", "artifact-studio", "yizuo-cluster", "yongyi-memory"]) {
    const d = catalog.bySlug.get(slug);
    assert.ok(d, `missing domain ${slug}`);
    assert.equal(d.available, true, `${slug} should be available`);
    assert.ok(d.label);
    assert.ok(d.entry?.kind);
  }
  const availability = resolveCapabilityDomainAvailability(catalog);
  assert.equal(availability.size, 13);
  // catalog entry without an entry declaration is not available (fail-closed)
  const broken = normalizeCapabilityDomainCatalog({
    schema: "plaza-capability-domains/v1",
    domains: [
      { slug: "ok-domain", labels: { "zh-CN": "好域" }, entry: { kind: "internal" } },
      { slug: "no-entry", labels: { "zh-CN": "无入口" } },
      { slug: "disabled-domain", entry: { kind: "web", url: "https://x" }, available: false },
    ],
  });
  assert.equal(broken.bySlug.get("ok-domain").available, true);
  assert.equal(broken.bySlug.get("no-entry").available, false);
  assert.equal(broken.bySlug.get("no-entry").unavailableReason, "missing_entry");
  assert.equal(broken.bySlug.get("disabled-domain").available, false);
  assert.equal(broken.bySlug.get("disabled-domain").unavailableReason, "disabled");
  assert.deepEqual([...resolveCapabilityDomainAvailability(broken)], ["ok-domain"]);
});

test("A1: compose from available capability domains binds role+domain per member; start enters on_duty", () => {
  const catalog = normalizeCapabilityDomainCatalog(REAL_CATALOG);
  const composed = composeCapabilityDomainTeam(AVAILABLE_TEAM, { catalog, now: Date.parse("2026-12-27T08:00:00Z") });
  assert.equal(composed.ok, true, JSON.stringify(composed));
  assert.deepEqual(composed.warnings, []);
  const { team } = composed;
  assert.equal(team.schema, CAPABILITY_DOMAIN_TEAM_SCHEMA);
  assert.equal(team.id, "cdt_a1");
  assert.equal(team.name, "运行值守队");
  assert.equal(team.status, "stopped");
  assert.equal(team.duty, null);
  assert.equal(team.members.length, 3);
  // every member binds its capability domain and role, with labels from the catalog
  const byId = Object.fromEntries(team.members.map((m) => [m.id, m]));
  assert.equal(byId["m-collect"].role, "数据采编");
  assert.equal(byId["m-collect"].domain, "data-intelligence");
  assert.equal(byId["m-collect"].domainLabel, "数据获取与分析");
  assert.equal(byId["m-collect"].domainAvailable, true);
  assert.equal(byId["m-memory"].role, "记忆官");
  assert.equal(byId["m-memory"].domain, "yongyi-memory");
  assert.equal(byId["m-artifact"].role, "看板制作");
  assert.equal(byId["m-artifact"].domain, "artifact-studio");
  assert.equal(byId["m-artifact"].domainAvailable, true);

  const started = startCapabilityDomainTeam(team, { catalog, now: Date.parse("2026-12-27T08:05:00Z") });
  assert.equal(started.ok, true, JSON.stringify(started));
  assert.equal(started.team.status, "on_duty");
  assert.equal(isCapabilityDomainTeamOnDuty(started.team), true);
  assert.equal(started.team.duty.startedAt, "2026-12-27T08:05:00.000Z");
  assert.deepEqual(started.team.duty.memberIds, ["m-collect", "m-memory", "m-artifact"]);
  assert.deepEqual(started.team.duty.domains, ["data-intelligence", "yongyi-memory", "artifact-studio"]);
  // start returns a new team; the composed team is not mutated
  assert.equal(team.status, "stopped");
  assert.equal(team.duty, null);
  const presented = presentCapabilityDomainTeam(started.team, { catalog });
  assert.equal(presented.canStart, true);
  assert.deepEqual(presented.missingMembers, []);
});

test("A2: member referencing an unavailable capability domain refuses start with member_config_missing", () => {
  const catalog = normalizeCapabilityDomainCatalog(REAL_CATALOG);
  const draft = {
    id: "cdt_a2",
    name: "残缺队",
    members: [
      { id: "m-collect", role: "数据采编", domain: "data-intelligence" },
      { id: "m-ghost", role: "审校", domain: "retired-domain" },
    ],
  };
  const composed = composeCapabilityDomainTeam(draft, { catalog, now: Date.parse("2026-12-27T09:00:00Z") });
  assert.equal(composed.ok, true, JSON.stringify(composed));
  // compose flags the unavailable member already, but keeps the draft for start-time enforcement
  assert.equal(composed.warnings.length, 1);
  assert.equal(composed.warnings[0].code, MEMBER_CONFIG_MISSING);
  assert.equal(composed.warnings[0].memberId, "m-ghost");
  assert.equal(composed.warnings[0].role, "审校");
  assert.equal(composed.warnings[0].domain, "retired-domain");
  assert.equal(composed.team.members[1].domainAvailable, false);

  const started = startCapabilityDomainTeam(composed.team, { catalog, now: Date.parse("2026-12-27T09:05:00Z") });
  assert.equal(started.ok, false);
  assert.equal(started.code, MEMBER_CONFIG_MISSING);
  assert.equal(started.missingMembers.length, 1);
  assert.equal(started.missingMembers[0].id, "m-ghost");
  assert.equal(started.missingMembers[0].role, "审校");
  assert.equal(started.missingMembers[0].domain, "retired-domain");
  // error names the member config that is missing (not a generic failure)
  assert.match(started.error, /m-ghost/);
  assert.match(started.error, /审校/);
  assert.match(started.error, /retired-domain/);
  // no partial team masquerading as complete: still stopped, no duty
  assert.equal(started.team.status, "stopped");
  assert.equal(started.team.duty, null);
  assert.equal(isCapabilityDomainTeamOnDuty(started.team), false);
  assert.equal(composed.team.status, "stopped");

  // present reflects the missing member and canStart=false
  const shown = presentCapabilityDomainTeam(composed.team, { catalog });
  assert.equal(shown.canStart, false);
  assert.deepEqual(
    shown.missingMembers.map((m) => [m.id, m.role, m.domain, m.code]),
    [["m-ghost", "审校", "retired-domain", MEMBER_CONFIG_MISSING]],
  );

  // once the domain becomes available again, the same team can start into on_duty
  const recoveredCatalog = normalizeCapabilityDomainCatalog({
    ...REAL_CATALOG,
    domains: [
      ...REAL_CATALOG.domains,
      { slug: "retired-domain", labels: { "zh-CN": "回归域" }, entry: { kind: "internal" } },
    ],
  });
  const retried = startCapabilityDomainTeam(composed.team, {
    catalog: recoveredCatalog,
    now: Date.parse("2026-12-27T09:10:00Z"),
  });
  assert.equal(retried.ok, true, JSON.stringify(retried));
  assert.equal(retried.team.status, "on_duty");
  assert.equal(retried.team.duty.startedAt, "2026-12-27T09:10:00.000Z");

  // explicit availability set also fails closed for a member the set lacks
  const partial = startCapabilityDomainTeam(
    composed.team,
    { availableDomains: ["data-intelligence"], now: Date.parse("2026-12-27T09:12:00Z") },
  );
  assert.equal(partial.ok, false);
  assert.equal(partial.code, MEMBER_CONFIG_MISSING);
  assert.deepEqual(partial.missingMembers.map((m) => m.id), ["m-ghost"]);
  // absent availability info → fail closed (every referenced domain is missing)
  const noInfo = startCapabilityDomainTeam(composed.team, { now: Date.parse("2026-12-27T09:13:00Z") });
  assert.equal(noInfo.ok, false);
  assert.equal(noInfo.missingMembers.length, 2);
});

test("compose rejects ambiguous/wrong bindings (missing role/domain, duplicate role/id, empty team)", () => {
  const catalog = normalizeCapabilityDomainCatalog(REAL_CATALOG);
  const badMembers = composeCapabilityDomainTeam(
    {
      name: "坏队",
      members: [
        { id: "m1", role: "", domain: "data-intelligence" },
        { id: "m2", role: "审校", domain: "" },
      ],
    },
    { catalog },
  );
  assert.equal(badMembers.ok, false);
  assert.deepEqual(badMembers.issues.map((i) => i.code).sort(), ["missing_domain", "missing_role"]);

  const duplicateRole = composeCapabilityDomainTeam(
    {
      name: "重复角色队",
      members: [
        { id: "m1", role: "审校", domain: "data-intelligence" },
        { id: "m2", role: "审校", domain: "artifact-studio" },
      ],
    },
    { catalog },
  );
  assert.equal(duplicateRole.ok, false);
  assert.equal(duplicateRole.code, "duplicate_role");
  assert.ok(duplicateRole.issues.some((i) => i.code === "duplicate_role"));

  const duplicateId = composeCapabilityDomainTeam(
    {
      name: "重复 id 队",
      members: [
        { id: "m1", role: "甲", domain: "data-intelligence" },
        { id: "m1", role: "乙", domain: "artifact-studio" },
      ],
    },
    { catalog },
  );
  assert.equal(duplicateId.ok, false);
  assert.ok(duplicateId.issues.some((i) => i.code === "duplicate_member_id"));

  const invalidSlug = composeCapabilityDomainTeam(
    { name: "非法域", members: [{ id: "m1", role: "甲", domain: "Not A Slug" }] },
    { catalog },
  );
  assert.equal(invalidSlug.ok, false);
  assert.equal(invalidSlug.code, "invalid_domain");

  const empty = composeCapabilityDomainTeam({ name: "空队", members: [] }, { catalog });
  assert.equal(empty.ok, false);
  assert.equal(empty.code, "empty_members");

  const noName = composeCapabilityDomainTeam(
    { name: "  ", members: [{ role: "甲", domain: "data-intelligence" }] },
    { catalog },
  );
  assert.equal(noName.ok, false);
  assert.equal(noName.code, "invalid_team_name");

  // member id defaults deterministically when omitted
  const defaultIds = composeCapabilityDomainTeam(
    { name: "默认 id 队", members: [{ role: "甲", domain: "data-intelligence" }] },
    { catalog },
  );
  assert.equal(defaultIds.ok, true);
  assert.equal(defaultIds.team.members[0].id, "member-1");
});