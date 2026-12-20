// facet-steward-team 1.3 — steward team discovery + team info read face.
//
// Pure contract tests: no DB, no server. Fixtures use the real shapes of the
// existing read faces (fleet_list rows from server/fleet-architect.js,
// fleet_spec_read {fleet, members}, fleet_turns_read {turns, truncated},
// agent-teams-overview {sampledAt, fleets:[{counts,openDecisions}]}) and the
// real template/market catalog fields, and every refusal/gate is exercised on
// a negative input that actually fires it.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  BUILDER_ENTRY,
  DEFAULT_STALE_AFTER_MS,
  MAX_LIMIT,
  guardInstall,
  recommendTeams,
  formatTeamFacts,
} from "../lib/steward-team-discovery.js";

const SERVICE_DESK_SEED = {
  name: "客服班组",
  description: "三岗客服班组：组长巡检、一线处理、质检抽检",
  agents: [
    { id: "lead", name: "客服组长", description: "巡检" },
    { id: "line", name: "一线客服", description: "处理" },
    { id: "qa", name: "质检员", description: "抽检" },
  ],
  fleet: {
    name: "客服班组",
    members: [
      { ref: "lead", title: "客服组长" },
      { ref: "line", title: "一线客服" },
      { ref: "qa", title: "质检员" },
    ],
    requires: [],
  },
  seedFile: "service-desk-fleet.seed.json",
};

const INVEST_MORNING_SEED = {
  name: "投研晨会",
  description: "三层级联晨会：研究员→首席→拍板上行，风控被动岗按需唤醒",
  fleet: {
    name: "投研晨会",
    members: [
      { ref: "chief", title: "首席分析师" },
      { ref: "macro", title: "宏观研究员" },
      { ref: "sector", title: "行业研究员" },
      { ref: "risk", title: "风控官" },
    ],
    requires: [{ kind: "a2a", name: "wanxing-cluster", optional: true }],
  },
  seedFile: "invest-morning-fleet.seed.json",
};

const INTEL_BRIEF_SEED = {
  name: "晨报情报站",
  description: "每日晨报：双情报员分头巡检，主编 8 点合成，外加团队引用岗",
  fleet: {
    name: "晨报情报站",
    members: [
      { ref: "editor", title: "主编" },
      { ref: "scout-a", title: "情报员" },
      { ref: "scout-b", title: "情报员" },
    ],
    requires: [],
  },
  seedFile: "intel-brief-fleet.seed.json",
};

const MARKET_PDF_ENTRY = {
  id: "mkt-pdf",
  name: "合同 PDF 助手",
  summary: "合同解析与 PDF 审阅",
  whenToUse: "需要读合同、审 PDF 条款时",
  category: "docs",
  provenance: { source: "market-starters", updatedAt: "2026-12-01" },
};

const CATALOG = [SERVICE_DESK_SEED, INVEST_MORNING_SEED, INTEL_BRIEF_SEED, MARKET_PDF_ENTRY];

describe("recommendTeams — 候选带名称/定位/岗位/凭据/来源", () => {
  it("matches a need against template seeds and returns name / positioning / roles / credentials / source", () => {
    const r = recommendTeams({ query: "我想做客服接待", catalog: CATALOG });
    assert.equal(r.ok, true);
    assert.equal(r.matched, true);
    assert.equal(r.coarse, true);
    assert.equal(r.candidates.length, 1);
    const c = r.candidates[0];
    assert.equal(c.id, "service-desk-fleet.seed.json");
    assert.equal(c.name, "客服班组");
    assert.match(c.positioning, /三岗客服班组/);
    assert.deepEqual(c.roles, ["客服组长", "一线客服", "质检员"]);
    assert.deepEqual(c.credentials, []);
    assert.deepEqual(c.source, { kind: "template", ref: "service-desk-fleet.seed.json", updatedAt: null });
    assert.ok(c.matched.includes("客服"));
    assert.equal(c.coarse, true);
  });

  it("carries credential requirements from fleet.requires and market provenance verbatim", () => {
    const morning = recommendTeams({ query: "我想做投研晨会", catalog: CATALOG });
    assert.equal(morning.matched, true);
    assert.equal(morning.candidates[0].name, "投研晨会");
    assert.deepEqual(morning.candidates[0].roles, ["首席分析师", "宏观研究员", "行业研究员", "风控官"]);
    assert.deepEqual(morning.candidates[0].credentials, [
      { kind: "a2a", name: "wanxing-cluster", optional: true },
    ]);

    const pdf = recommendTeams({ query: "帮我审合同 PDF", catalog: CATALOG });
    assert.equal(pdf.matched, true);
    assert.equal(pdf.candidates[0].name, "合同 PDF 助手");
    assert.deepEqual(pdf.candidates[0].source, {
      kind: "market",
      ref: "market-starters",
      updatedAt: "2026-12-01",
    });
    assert.deepEqual(pdf.candidates[0].roles, []);
  });

  it("ranks by name+body token overlap (晨报 → 晨报情报站)", () => {
    const r = recommendTeams({ query: "我每天想看晨报", catalog: CATALOG });
    assert.equal(r.matched, true);
    assert.equal(r.candidates[0].name, "晨报情报站");
    assert.ok(r.candidates.every((c) => c.name === "晨报情报站" || c.name === "投研晨会"));
  });

  it("negative: no matching entry → matched:false + 没有匹配 + Builder entry, zero forced candidates", () => {
    const r = recommendTeams({ query: "火星采矿基地", catalog: CATALOG });
    assert.equal(r.ok, true);
    assert.equal(r.matched, false);
    assert.equal(r.message, "没有匹配");
    assert.deepEqual(r.candidates, []);
    assert.equal(r.builderEntry.kind, "builder");
    assert.match(r.builderEntry.name, /Builder/);
    assert.equal(r.builderEntry.seedFile, "team-builder-fleet.seed.json");
    assert.equal(r.builderEntry.packId, BUILDER_ENTRY.packId);
    assert.equal(r.builderEntry.message, BUILDER_ENTRY.message);
  });

  it("negative: an empty catalog is 没有匹配 + Builder entry, not an error and not invented candidates", () => {
    const r = recommendTeams({ query: "我想做客服接待", catalog: [] });
    assert.equal(r.ok, true);
    assert.equal(r.matched, false);
    assert.deepEqual(r.candidates, []);
    assert.equal(r.message, "没有匹配");
    assert.equal(r.builderEntry.kind, "builder");
  });

  it("uses host profile facts as the basis when no free-text query is given", () => {
    const r = recommendTeams({
      catalog: CATALOG,
      profile: { goals: ["做客服接待"], note: "小团队" },
    });
    assert.equal(r.ok, true);
    assert.equal(r.matched, true);
    assert.deepEqual(r.basis, { hasQuery: false, hasProfile: true });
    assert.equal(r.candidates[0].name, "客服班组");
  });

  it("skips already-installed teams (by seedFile / packId / name) and reports no match when nothing is left", () => {
    const bySeed = recommendTeams({
      query: "我想做客服接待",
      catalog: CATALOG,
      installed: ["service-desk-fleet.seed.json"],
    });
    assert.equal(bySeed.matched, false);
    assert.deepEqual(bySeed.candidates, []);

    const byObject = recommendTeams({
      query: "我想做客服接待",
      catalog: [{ packId: "pkg-svc", name: "客服班组", oneLine: "客服接待", seedFile: "svc.seed.json" }],
      installed: [{ packId: "pkg-svc" }],
    });
    assert.equal(byObject.matched, false);
  });

  it("projects only fields present on the entry — absent roles/credentials/positioning stay empty/null", () => {
    const starterRow = {
      packId: "EMGW14N8voa1b36LSuTxxw",
      name: "客服班组",
      role: "preferred",
      oneLine: "三岗客服班组：组长巡检、一线处理、质检抽检",
      seedFile: "service-desk-fleet.seed.json",
    };
    const fromStarter = recommendTeams({ query: "客服巡检", catalog: [starterRow] });
    assert.equal(fromStarter.matched, true);
    assert.deepEqual(fromStarter.candidates[0].roles, []);
    assert.deepEqual(fromStarter.candidates[0].credentials, []);
    assert.equal(fromStarter.candidates[0].id, "EMGW14N8voa1b36LSuTxxw");
    assert.deepEqual(fromStarter.candidates[0].source, {
      kind: "template",
      ref: "service-desk-fleet.seed.json",
      updatedAt: null,
    });

    const bare = {
      id: "bare",
      name: "极简队",
      fleet: { members: [{ ref: "a", title: "岗一" }] },
    };
    const fromBare = recommendTeams({ query: "极简队", catalog: [bare] });
    assert.equal(fromBare.matched, true);
    assert.equal(fromBare.candidates[0].positioning, null);
    assert.deepEqual(fromBare.candidates[0].roles, ["岗一"]);
    assert.deepEqual(fromBare.candidates[0].source, { kind: "catalog", ref: "bare", updatedAt: null });
  });

  it("skips catalog entries without a name instead of inventing one", () => {
    const r = recommendTeams({
      query: "客服接待",
      catalog: [{ id: "no-name", description: "客服接待" }, SERVICE_DESK_SEED],
    });
    assert.equal(r.matched, true);
    assert.equal(r.candidates.length, 1);
    assert.equal(r.candidates[0].name, "客服班组");
  });

  it("applies the 1..5 candidate limit (default 3)", () => {
    const many = Array.from({ length: 7 }, (_, i) => ({
      id: `svc-${i}`,
      name: `客服分队${i}`,
      description: "客服接待",
      seedFile: `svc-${i}.seed.json`,
    }));
    assert.equal(recommendTeams({ query: "客服", catalog: many }).candidates.length, 3);
    assert.equal(recommendTeams({ query: "客服", catalog: many, limit: 1 }).candidates.length, 1);
    assert.equal(recommendTeams({ query: "客服", catalog: many, limit: 99 }).candidates.length, MAX_LIMIT);
  });

  it("refuses malformed input, non-array catalog, and an empty need", () => {
    assert.equal(recommendTeams(null).ok, false);
    assert.equal(recommendTeams({ query: "客服", catalog: "nope" }).ok, false);
    const blank = recommendTeams({ query: "   ", catalog: CATALOG });
    assert.equal(blank.ok, false);
    assert.match(blank.error, /query is required/);
  });
});

describe("guardInstall — 未确认零安装守卫", () => {
  const candidate = {
    id: "service-desk-fleet.seed.json",
    name: "客服班组",
    source: { kind: "template", ref: "service-desk-fleet.seed.json", updatedAt: null },
  };

  it("negative: no owner confirmation → zero actions and not allowed", () => {
    for (const none of [undefined, null]) {
      const g = guardInstall(candidate, none);
      assert.equal(g.ok, true);
      assert.equal(g.confirmed, false);
      assert.equal(g.allowed, false);
      assert.deepEqual(g.actions, []);
      assert.equal(g.reason, "awaiting-owner-confirmation");
    }
  });

  it("negative: a steward/agent-made confirmation is refused as 代确认 with zero actions", () => {
    const forged = guardInstall(candidate, { by: "steward", kind: "confirm", candidateId: candidate.id });
    assert.equal(forged.ok, false);
    assert.equal(forged.confirmed, false);
    assert.equal(forged.allowed, false);
    assert.deepEqual(forged.actions, []);
    assert.match(forged.error, /owner/);

    const anonymous = guardInstall(candidate, { kind: "confirm" });
    assert.equal(anonymous.ok, false);
    assert.equal(anonymous.allowed, false);
    assert.deepEqual(anonymous.actions, []);
  });

  it("owner confirmation releases exactly one action onto the existing install chain", () => {
    const g = guardInstall(candidate, { by: "owner", kind: "confirm", candidateId: candidate.id, note: "装" });
    assert.equal(g.ok, true);
    assert.equal(g.confirmed, true);
    assert.equal(g.allowed, true);
    assert.equal(g.outcome, "confirmed");
    assert.deepEqual(g.candidate, { id: candidate.id, name: candidate.name });
    assert.equal(g.note, "装");
    assert.equal(g.actions.length, 1);
    const action = g.actions[0];
    assert.equal(action.type, "install-team");
    assert.deepEqual(action.target, { id: candidate.id, name: candidate.name });
    assert.equal(action.via.contract, "agent-fleet-templates");
    assert.equal(action.via.endpoint, "POST /api/fleets/from-template");
    assert.deepEqual(action.via.steps, ["installPack", "provisionFleetFromTemplate"]);

    const approvedAlias = guardInstall(candidate, { by: "owner", kind: "approve" });
    assert.equal(approvedAlias.allowed, true);
    assert.equal(approvedAlias.actions.length, 1);
  });

  it("owner rejection resolves without any install", () => {
    const g = guardInstall(candidate, { by: "owner", kind: "reject", note: "先别装" });
    assert.equal(g.ok, true);
    assert.equal(g.decided, true);
    assert.equal(g.confirmed, false);
    assert.equal(g.allowed, false);
    assert.equal(g.outcome, "rejected");
    assert.deepEqual(g.actions, []);
  });

  it("refuses confirmation aimed at a different team, unknown kinds, and nameless candidates", () => {
    const mismatch = guardInstall(candidate, { by: "owner", kind: "confirm", candidateId: "another-team" });
    assert.equal(mismatch.ok, false);
    assert.equal(mismatch.allowed, false);
    assert.deepEqual(mismatch.actions, []);
    assert.match(mismatch.error, /different team/);

    const badKind = guardInstall(candidate, { by: "owner", kind: "maybe" });
    assert.equal(badKind.ok, false);
    assert.equal(badKind.allowed, false);
    assert.deepEqual(badKind.actions, []);

    const nameless = guardInstall({ id: "x" }, { by: "owner", kind: "confirm" });
    assert.equal(nameless.ok, false);
    assert.equal(nameless.confirmed, false);
    assert.equal(nameless.allowed, false);
    assert.deepEqual(nameless.actions, []);
    assert.match(nameless.error, /name/);

    assert.equal(guardInstall(null, { by: "owner", kind: "confirm" }).ok, false);
  });

  it("returns a fresh actions array per call (no shared mutable state)", () => {
    const confirmation = { by: "owner", kind: "confirm" };
    const a = guardInstall(candidate, confirmation);
    const b = guardInstall(candidate, confirmation);
    assert.notStrictEqual(a.actions, b.actions);
    assert.deepEqual(a.actions, b.actions);
  });
});

describe("formatTeamFacts — 真实读数作答 / 读失败如实说 / 陈旧标 as_of", () => {
  const NOW = "2026-12-19T08:10:00.000Z";
  const AS_OF = "2026-12-19T08:00:00.000Z";

  // fleet_list rows (server/fleet-architect.js GET /fleets)
  const ROSTER = {
    fleets: [
      { id: "fleet-service", name: "客服班组", state: "active", memberCount: 3, openDecisions: 1, failing: 0 },
      { id: "fleet-invest", name: "投研晨会", state: "paused", memberCount: 4, openDecisions: 2, failing: 1 },
    ],
    count: 2,
    total: 2,
    truncated: false,
  };

  // fleet_spec_read shape (GET /api/fleet-architect/fleets/:id)
  const SPEC = {
    fleet: {
      id: "fleet-service",
      name: "客服班组",
      state: "active",
      defaultModel: null,
      decisionPolicy: null,
      sourceTemplate: null,
    },
    members: [
      {
        id: "m-lead",
        title: "客服组长",
        parentId: null,
        targetKind: "pack-preset",
        targetId: "p1",
        cadence: { cron: "0 */4 * * *", tz: "Asia/Shanghai", promptTemplate: "巡检", enabled: true },
        model: null,
        fallbackModel: null,
      },
      {
        id: "m-line",
        title: "一线客服",
        parentId: "m-lead",
        targetKind: "pack-preset",
        targetId: "p2",
        cadence: null,
        model: null,
        fallbackModel: null,
      },
      {
        id: "m-qa",
        title: "质检员",
        parentId: "m-lead",
        targetKind: "pack-preset",
        targetId: "p3",
        cadence: null,
        model: null,
        fallbackModel: null,
      },
    ],
  };

  // fleet_turns_read shape (shapeTurnsPage in server/fleet-turns-view.js)
  const TURNS = {
    turns: [
      {
        id: "turn-evt-1",
        memberId: "m-lead",
        source: "cron",
        status: "ok",
        errorKind: null,
        error: null,
        model: "m",
        startedAt: 1797667200000,
        endedAt: 1797667260000,
        usage: null,
        turnId: "turn_1",
        runId: "run_1",
        parentTurnId: null,
        edgeKind: null,
      },
      {
        id: "turn-evt-2",
        memberId: "m-line",
        source: "manual",
        status: "failed",
        errorKind: "timeout",
        error: "timeout",
        model: "m",
        startedAt: 1797667320000,
        endedAt: 1797667380000,
        usage: null,
        turnId: "turn_2",
        runId: "run_2",
        parentTurnId: null,
        edgeKind: null,
      },
    ],
    count: 2,
    page: 20,
    truncated: false,
  };

  it("answers with real readings from fleet_list + fleet_spec_read + fleet_turns_read", () => {
    const facts = formatTeamFacts({ roster: ROSTER, spec: SPEC, turns: TURNS, as_of: AS_OF, now: NOW });
    assert.equal(facts.ok, true);
    assert.equal(facts.readable, true);
    assert.equal(facts.empty, false);
    assert.equal(facts.as_of, AS_OF);
    assert.equal(facts.stale, false);
    assert.equal(facts.stale_notice, null);
    assert.deepEqual(facts.sources, ["fleet_list", "fleet_spec_read", "fleet_turns_read"]);
    assert.equal(facts.teams.length, 2);

    const service = facts.teams.find((t) => t.id === "fleet-service");
    assert.equal(service.name, "客服班组");
    assert.equal(service.state, "active");
    assert.equal(service.memberCount, 3);
    assert.equal(service.openDecisions, 1);
    assert.equal(service.failing, 0);
    assert.deepEqual(service.roles.map((r) => r.title), ["客服组长", "一线客服", "质检员"]);
    assert.equal(service.roleCount, 3);
    assert.deepEqual(service.roles[0].cadence, { cron: "0 */4 * * *", tz: "Asia/Shanghai", enabled: true });
    assert.equal(service.roles[1].cadence, null);
    assert.equal(service.recentActivity.count, 2);
    assert.equal(service.recentActivity.failed, 1);
    assert.equal(service.recentActivity.latest.id, "turn-evt-2");
    assert.equal(service.recentActivity.latest.status, "failed");
    assert.equal(service.recentActivity.latest.turnId, "turn_2");

    // The single spec's fleet owns the spec-less turns; no guessed attribution.
    const invest = facts.teams.find((t) => t.id === "fleet-invest");
    assert.equal(invest.name, "投研晨会");
    assert.equal(invest.state, "paused");
    assert.equal(invest.memberCount, 4);
    assert.equal(invest.openDecisions, 2);
    assert.equal(invest.failing, 1);
    assert.equal(invest.roles, null);
    assert.equal(invest.recentActivity, null);

    // The answer text quotes the real numbers, not a vague summary.
    assert.match(facts.answer, /「客服班组」：状态 active，岗位 3，待拍板 1，最近活动 /);
    assert.match(facts.answer, /（failed）/);
    assert.match(facts.answer, /岗位：客服组长（节奏 0 \*\/4 \* \* \*）、一线客服、质检员/);
    assert.match(facts.answer, /「投研晨会」：状态 paused，岗位 4，待拍板 2/);
    assert.doesNotMatch(facts.answer, /数据陈旧/);
  });

  it("marks stale readings with stale:true, as_of, and a stale notice (never pretends real-time)", () => {
    const stale = formatTeamFacts({
      roster: ROSTER,
      as_of: "2026-12-17T08:00:00.000Z",
      now: NOW,
    });
    assert.equal(stale.ok, true);
    assert.equal(stale.stale, true);
    assert.equal(stale.as_of, "2026-12-17T08:00:00.000Z");
    assert.equal(stale.stale_notice, "数据陈旧（as_of: 2026-12-17T08:00:00.000Z）");
    assert.match(stale.answer, /^数据陈旧（as_of: 2026-12-17T08:00:00\.000Z），非实时读数/);

    const fresh = formatTeamFacts({
      roster: ROSTER,
      as_of: "2026-12-19T08:05:00.000Z",
      now: NOW,
    });
    assert.equal(fresh.stale, false);
    assert.equal(fresh.stale_notice, null);
    assert.doesNotMatch(fresh.answer, /数据陈旧/);

    // Threshold is caller-tunable; the same 5-minute-old read is stale under 60s.
    assert.ok(DEFAULT_STALE_AFTER_MS >= 60_000);
    const tight = formatTeamFacts({
      roster: ROSTER,
      as_of: "2026-12-19T08:05:00.000Z",
      now: NOW,
      staleAfterMs: 60_000,
    });
    assert.equal(tight.stale, true);
  });

  it("accepts the agent-teams-overview shape (sampledAt + counts) and derives as_of from it", () => {
    const overview = {
      v: 1,
      sampledAt: Date.parse("2026-12-18T08:00:00.000Z"),
      total: 1,
      returned: 1,
      truncated: false,
      fleets: [
        {
          id: "fleet-service",
          name: "客服班组",
          state: "active",
          counts: { onDuty: 2, paused: 1, missing: 0, vacant: 0, passive: 0, failing: 1, total: 3 },
          openDecisions: 2,
          stream: [],
          formation: { members: [], edges: [], truncated: false },
        },
      ],
      sources: { cell: "ok" },
    };
    const facts = formatTeamFacts({ roster: overview, now: NOW });
    assert.equal(facts.ok, true);
    assert.equal(facts.readable, true);
    assert.deepEqual(facts.sources, ["agent-teams-overview"]);
    assert.equal(facts.as_of, "2026-12-18T08:00:00.000Z");
    assert.equal(facts.stale, true);
    assert.equal(facts.teams[0].memberCount, 3);
    assert.equal(facts.teams[0].openDecisions, 2);
    assert.equal(facts.teams[0].failing, 1);
    assert.match(facts.answer, /数据陈旧（as_of: 2026-12-18T08:00:00\.000Z）/);
  });

  it("negative: no teams → 暂无团队 with zero invented teams", () => {
    const empty = formatTeamFacts({ roster: { fleets: [], count: 0, total: 0, truncated: false } });
    assert.equal(empty.ok, true);
    assert.equal(empty.readable, true);
    assert.equal(empty.empty, true);
    assert.equal(empty.answer, "暂无团队");
    assert.deepEqual(empty.teams, []);
    assert.deepEqual(empty.sources, ["fleet_list"]);

    const emptyArray = formatTeamFacts({ roster: [] });
    assert.equal(emptyArray.empty, true);
    assert.equal(emptyArray.answer, "暂无团队");
  });

  it("negative: read failure → 读不到 + reason, zero teams", () => {
    const failed = formatTeamFacts({ error: "socket hang up" });
    assert.equal(failed.ok, true);
    assert.equal(failed.readable, false);
    assert.equal(failed.empty, null);
    assert.equal(failed.answer, "读不到：socket hang up");
    assert.equal(failed.reason, "socket hang up");
    assert.deepEqual(failed.teams, []);
    assert.deepEqual(failed.sources, []);

    const failedObj = formatTeamFacts({ error: new Error("bridge 502") });
    assert.equal(failedObj.readable, false);
    assert.equal(failedObj.answer, "读不到：bridge 502");

    const noRoster = formatTeamFacts({ spec: SPEC });
    assert.equal(noRoster.readable, false);
    assert.match(noRoster.answer, /^读不到：/);
    assert.match(noRoster.reason, /roster/);
  });

  it("attributes turns by fleetId when present, and refuses ambiguous attribution across multiple fleets", () => {
    const mixedTurns = {
      turns: [
        { id: "a", fleetId: "fleet-service", memberId: "m-lead", status: "ok", startedAt: 100, endedAt: 200 },
        { id: "b", fleetId: "fleet-invest", memberId: "m-chief", status: "failed", startedAt: 300, endedAt: 400 },
      ],
    };
    const filtered = formatTeamFacts({ roster: ROSTER, turns: mixedTurns });
    const service = filtered.teams.find((t) => t.id === "fleet-service");
    const invest = filtered.teams.find((t) => t.id === "fleet-invest");
    assert.equal(service.recentActivity.count, 1);
    assert.equal(service.recentActivity.latest.id, "a");
    assert.equal(invest.recentActivity.count, 1);
    assert.equal(invest.recentActivity.latest.id, "b");
    assert.equal(invest.recentActivity.failed, 1);

    const ambiguous = formatTeamFacts({
      roster: ROSTER,
      turns: { turns: [{ id: "x", status: "ok", startedAt: 1, endedAt: 2 }] },
    });
    assert.equal(ambiguous.teams[0].recentActivity, null);
    assert.equal(ambiguous.teams[1].recentActivity, null);
    assert.deepEqual(ambiguous.sources, ["fleet_list", "fleet_turns_read"]);
  });

  it("attaches spec-less turns to a single-fleet roster (no ambiguity)", () => {
    const single = formatTeamFacts({
      roster: { fleets: [ROSTER.fleets[0]] },
      turns: { turns: [{ id: "t", status: "ok", startedAt: 10, endedAt: 20 }], truncated: false },
    });
    assert.equal(single.teams.length, 1);
    assert.equal(single.teams[0].recentActivity.count, 1);
    assert.equal(single.teams[0].recentActivity.latest.id, "t");
    assert.equal(single.teams[0].roles, null);
  });

  it("refuses malformed input (not an object)", () => {
    const bad = formatTeamFacts(null);
    assert.equal(bad.ok, false);
    assert.match(bad.error, /formatTeamFacts input/);
  });
});