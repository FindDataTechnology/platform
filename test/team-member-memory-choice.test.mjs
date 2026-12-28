// team-builder story us-tb-member-memory-choice tests:
// A1 模板两岗分别声明专属区（甲）与 pack 共享只读（乙）：实化团队后各自触发
//    一轮 —— 甲只召回自己专属区；乙读 pack 共享成功、读甲专属区被拒并留下
//    决策记录。
// A2 岗位声明未知 memory store 或越出团队授权的 scope：保存模板/建队校验
//    拒绝并指名岗位与字段（fail-closed，不静默降级成默认记忆机制）。
import { test } from "node:test";
import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";
import fs from "node:fs";
import {
  normalizeMemberMemory,
  normalizeTeamMemoryGrants,
  checkMemberMemoryAgainstGrants,
  evaluateMemberMemoryAccess,
  filterMemberMemoryPages,
  memberMemoryNamespaces,
} from "../lib/team-memory.js";
import { parseFleetTemplate, exportFleetToTemplate } from "../server/fleet-template.js";
import { provisionFleetFromTemplate } from "../server/fleet-provisioner.js";
import { createFleetDatabase } from "../server/routes/fleets-db.js";
import { runMemberMemoryTurn } from "../server/member-memory.js";

const TEAM_MEMORY = {
  grants: {
    stores: ["member", "fleet"],
    scopes: ["own", "shared"],
    writeAuthorities: ["private", "none"],
  },
};

const JIA = {
  store: { home: "member" },
  read: { scope: "own" },
  write: { authority: "private" },
  guidance: "甲只记本岗专属区。",
};
const YI = {
  store: { home: "fleet" },
  read: { scope: "shared" },
  write: { authority: "none" },
  guidance: "乙只读 pack 共享。",
};

function manifest({ jia = JIA, yi = YI, team = TEAM_MEMORY } = {}) {
  return {
    fleet: {
      name: "记忆机制团队",
      ...(team ? { memory: team } : {}),
      members: [
        {
          ref: "jia",
          title: "甲岗",
          target: { kind: "existing-persona", id: "p1" },
          ...(jia !== undefined ? { memory: jia } : {}),
        },
        {
          ref: "yi",
          title: "乙岗",
          target: { kind: "existing-persona", id: "p2" },
          ...(yi !== undefined ? { memory: yi } : {}),
        },
      ],
    },
  };
}

const depsFor = (db) => ({
  db,
  resolveExisting: () => true,
  catalogAgentIds: () => new Set(),
  reconcile: async () => {},
  syncMemoryPolicy: async () => ({ ok: true }),
});

function tmpDb() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "team-memory-choice-"));
  const db = createFleetDatabase({ file: path.join(dir, "fleets.db") });
  return { db, dir };
}

test("A1 pure: 专属区/共享只读的召回与访问裁决（兄弟专属区互不可见）", () => {
  const jia = normalizeMemberMemory(JIA, "member 'jia' memory").memory;
  const yi = normalizeMemberMemory(YI, "member 'yi' memory").memory;

  const ns = memberMemoryNamespaces({ fleetId: "f1", memberId: "jia", ownerEmail: "owner@x" });
  const nsYi = memberMemoryNamespaces({ fleetId: "f1", memberId: "yi", ownerEmail: "owner@x" });
  assert.equal(ns.own, "d/f1/jia");
  assert.equal(ns.shared, "d/f1/shared");
  assert.equal(ns.person, "u/owner@x");

  const pages = [
    { id: "jia-own", namespace: ns.own, text: "甲专属区" },
    { id: "yi-own", namespace: nsYi.own, text: "乙专属区" },
    { id: "shared", namespace: ns.shared, text: "pack 共享" },
  ];
  const jiaRecall = filterMemberMemoryPages(pages, {
    memory: jia, fleetId: "f1", memberId: "jia", ownerEmail: "owner@x",
  });
  assert.deepEqual(jiaRecall.pages.map((p) => p.id), ["jia-own"]);
  assert.equal(jiaRecall.dropped, 2);

  const yiRecall = filterMemberMemoryPages(pages, {
    memory: yi, fleetId: "f1", memberId: "yi", ownerEmail: "owner@x",
  });
  assert.deepEqual(yiRecall.pages.map((p) => p.id), ["shared"]);

  // 乙读 pack 共享成功；读甲专属区被拒（永不因声明范围而放开兄弟区）
  assert.equal(evaluateMemberMemoryAccess({
    memory: yi, action: "read", targetNamespace: ns.shared,
    fleetId: "f1", memberId: "yi", ownerEmail: "owner@x",
  }).allowed, true);
  const sibling = evaluateMemberMemoryAccess({
    memory: yi, action: "read", targetNamespace: ns.own,
    fleetId: "f1", memberId: "yi", ownerEmail: "owner@x",
  });
  assert.equal(sibling.allowed, false);
  assert.equal(sibling.reason, "sibling_own_memory_forbidden");

  // 乙声明只读 ⇒ 写 pack 共享被拒；甲写自己专属区成功
  assert.equal(evaluateMemberMemoryAccess({
    memory: yi, action: "write", targetNamespace: ns.shared,
    fleetId: "f1", memberId: "yi", ownerEmail: "owner@x",
  }).reason, "member_memory_read_only");
  assert.equal(evaluateMemberMemoryAccess({
    memory: jia, action: "write", targetNamespace: ns.own,
    fleetId: "f1", memberId: "jia", ownerEmail: "owner@x",
  }).allowed, true);
});

test("A2 pure: 未知 store/scope/authority 拒收；越出团队授权指名岗位与字段", () => {
  const badStore = normalizeMemberMemory({ store: { home: "moon" }, read: { scope: "own" } }, "member 'jia' memory");
  assert.equal(badStore.ok, false);
  assert.match(badStore.error, /member 'jia'.*memory\.store\.home/);
  assert.match(badStore.error, /moon/);

  const badScope = normalizeMemberMemory({ read: { scope: "galaxy" } }, "member 'jia' memory");
  assert.equal(badScope.ok, false);
  assert.match(badScope.error, /member 'jia'.*memory\.read\.scope/);

  const badWrite = normalizeMemberMemory({ write: { authority: "godmode" } }, "member 'yi' memory");
  assert.equal(badWrite.ok, false);
  assert.match(badWrite.error, /memory\.write\.authority/);

  const grants = normalizeTeamMemoryGrants(TEAM_MEMORY).grants;
  assert.equal(grants.stores.length, 2);
  const over = checkMemberMemoryAgainstGrants(
    { store: { home: "member" }, read: { scope: "person" }, write: { authority: "private" } },
    grants,
    { memberRef: "jia" },
  );
  assert.equal(over.ok, false);
  assert.deepEqual(over.exceeding, ["memory.read.scope:person"]);
  assert.match(over.error, /member 'jia'/);
  assert.match(over.error, /memory\.read\.scope 'person'/);
  assert.match(over.error, /不静默降级/);

  // 没有团队授权 ⇒ 机制声明 fail-closed（不静默降级成默认机制）
  const noGrant = checkMemberMemoryAgainstGrants(
    { store: { home: "member" }, read: { scope: "own" } },
    null,
    { memberRef: "jia" },
  );
  assert.equal(noGrant.ok, false);
  assert.match(noGrant.error, /member 'jia'.*memory\.store\.home/);
});

test("A1 integration: 实化团队后各触发一轮，召回受限且兄弟区访问落决策记录", async () => {
  const { db, dir } = tmpDb();
  try {
    const out = await provisionFleetFromTemplate({
      packId: "pack-memory-choice",
      version: 1,
      manifest: manifest(),
      ownerEmail: "owner@example.com",
      deps: depsFor(db),
    });
    assert.equal(out.ok, true, out.error);
    const fleet = db.getFleet(out.fleet.id);
    assert.deepEqual(fleet.memoryGrants, TEAM_MEMORY.grants, "团队记忆授权随舰队行落库");
    const byTitle = Object.fromEntries(db.listMembers(fleet.id).map((m) => [m.title, m]));
    assert.deepEqual(byTitle["甲岗"].memory, JIA);
    assert.deepEqual(byTitle["乙岗"].memory, YI);

    const nsNia = memberMemoryNamespaces({ fleetId: fleet.id, memberId: byTitle["甲岗"].id, ownerEmail: fleet.ownerEmail });
    const nsYi = memberMemoryNamespaces({ fleetId: fleet.id, memberId: byTitle["乙岗"].id, ownerEmail: fleet.ownerEmail });
    const pages = [
      { id: "jia-own", namespace: nsNia.own, text: "甲专属区" },
      { id: "yi-own", namespace: nsYi.own, text: "乙专属区" },
      { id: "shared", namespace: nsNia.shared, text: "pack 共享" },
    ];

    // 甲触发一轮：只召回自己专属区
    const jiaTurn = await runMemberMemoryTurn({
      db,
      fleet,
      member: db.getMember(byTitle["甲岗"].id),
      pages,
    });
    assert.equal(jiaTurn.recall.scope, "own");
    assert.deepEqual(jiaTurn.recall.pages.map((p) => p.id), ["jia-own"]);

    // 乙触发一轮：召回 pack 共享；读共享成功、读甲专属区被拒、写共享被拒
    const yiTurn = await runMemberMemoryTurn({
      db,
      fleet,
      member: db.getMember(byTitle["乙岗"].id),
      pages,
      requests: [
        { action: "read", targetNamespace: nsNia.shared },
        { action: "read", targetNamespace: nsNia.own },
        { action: "write", targetNamespace: nsNia.shared },
      ],
    });
    assert.equal(yiTurn.recall.scope, "shared");
    assert.deepEqual(yiTurn.recall.pages.map((p) => p.id), ["shared"]);
    assert.equal(yiTurn.accesses[0].allowed, true);
    assert.equal(yiTurn.accesses[1].allowed, false);
    assert.equal(yiTurn.accesses[1].reason, "sibling_own_memory_forbidden");
    assert.equal(yiTurn.accesses[2].allowed, false);
    assert.equal(yiTurn.accesses[2].reason, "member_memory_read_only");

    const decisions = db.listMemoryDecisions(fleet.id, byTitle["乙岗"].id);
    const denied = decisions.find((d) => d.target === nsNia.own && d.action === "read");
    assert.ok(denied, "读甲专属区被拒后留下决策记录");
    assert.equal(denied.verdict, "deny");
    assert.equal(denied.reason, "sibling_own_memory_forbidden");
    assert.equal(denied.layer, "other_member_own");

    // 导出 round-trip：团队授权与逐岗声明都能重新通过解析
    const exported = exportFleetToTemplate(fleet, db.listMembers(fleet.id));
    assert.deepEqual(exported.fleet.memory, { grants: TEAM_MEMORY.grants });
    const reparsed = parseFleetTemplate(exported);
    assert.equal(reparsed.ok, true, reparsed.error);
    const parsedByTitle = Object.fromEntries(reparsed.template.members.map((m) => [m.title, m]));
    assert.deepEqual(parsedByTitle["甲岗"].memory, JIA);
    assert.deepEqual(parsedByTitle["乙岗"].memory, YI);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("A2 parse/provision: 未知 store 与超授权 scope 在建队前拒绝并指名岗位与字段", async () => {
  const badStore = parseFleetTemplate(manifest({
    jia: { store: { home: "unknown-store" }, read: { scope: "own" } },
    yi: YI,
  }));
  assert.equal(badStore.ok, false);
  assert.equal(badStore.code, "fleet_member_memory_invalid");
  assert.match(badStore.error, /member 'jia'/);
  assert.match(badStore.error, /memory\.store\.home/);
  assert.match(badStore.error, /unknown-store/);

  const badScope = parseFleetTemplate(manifest({
    jia: JIA,
    yi: { ...YI, read: { scope: "chaos" } },
  }));
  assert.equal(badScope.ok, false);
  assert.equal(badScope.code, "fleet_member_memory_invalid");
  assert.match(badScope.error, /member 'yi'/);
  assert.match(badScope.error, /memory\.read\.scope/);

  const overScope = parseFleetTemplate(manifest({
    jia: { ...JIA, read: { scope: "person" } },
    yi: YI,
  }));
  assert.equal(overScope.ok, false);
  assert.equal(overScope.code, "team_memory_exceeds_team_grant");
  assert.match(overScope.error, /member 'jia'/);
  assert.match(overScope.error, /memory\.read\.scope 'person'/);
  assert.deepEqual(overScope.exceeding, ["memory.read.scope:person"]);
  assert.match(overScope.error, /不静默降级/);

  const noGrant = parseFleetTemplate(manifest({ team: null }));
  assert.equal(noGrant.ok, false);
  assert.equal(noGrant.code, "team_memory_exceeds_team_grant");
  assert.match(noGrant.error, /member 'jia'/);
  assert.match(noGrant.error, /memory\.store\.home/);

  // 建队校验同样 fail-closed：被拒模板不产生舰队行
  const { db, dir } = tmpDb();
  try {
    const rejected = await provisionFleetFromTemplate({
      packId: "pack-memory-choice-bad",
      version: 1,
      manifest: manifest({ jia: { ...JIA, read: { scope: "person" } }, yi: YI }),
      ownerEmail: "owner@example.com",
      deps: depsFor(db),
    });
    assert.equal(rejected.ok, false);
    assert.equal(rejected.code, "team_memory_exceeds_team_grant");
    assert.match(rejected.error, /member 'jia'.*memory\.read\.scope/);
    assert.equal(db.listFleets({ ownerEmail: "owner@example.com" }).length, 0, "被拒模板不建队");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});