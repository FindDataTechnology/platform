// storyVerdict tests (openspec: story-driven-blueprint 4.1/4.2/4.3).
// biome-ignore-all lint/suspicious/noThenProperty: Gherkin given/when/then fixtures, not thenables
// Run: node --test lib/story-verdict.test.js
//
// The four states are fixtures, not prose: each asserts the verdict AND the
// reason that produced it, so a future edit that turns "blocked" into a quiet
// "ready" fails here even if the dashboard still renders something.
import test from "node:test";
import assert from "node:assert/strict";

import { scenarioHash } from "./blueprint-rules.js";
import {
  boardDocument,
  evidenceFromGate,
  stampEvidence,
  filterStories,
  resolveViewState,
  storyVerdict,
  summarizeBoard,
} from "./story-verdict.js";

function story(overrides = {}) {
  return {
    id: "S-timeline",
    as_a: "律所合伙人",
    i_want: "案件时间线自动整理",
    so_that: "开庭前 10 分钟能拿出完整时间线",
    status: "ready",
    roles: ["R-lawyer"],
    domains: ["serious-text"],
    links: { changes: ["c-back"] },
    acceptance: [
      { id: "A1", given: "案卷已导入", when: "点整理", then: "按日期排序" },
      { id: "A2", given: "案卷缺日期", when: "点整理", then: "列出缺日期问题" },
    ],
    ...overrides,
  };
}

function evidenceFor(s, scenarioIds = ["A1", "A2"], { changeId = "c-back", hash = null } = {}) {
  return scenarioIds.map((id) => {
    const scenario = s.acceptance.find((x) => x.id === id);
    return {
      storyId: s.id,
      scenarioId: id,
      changeId,
      kind: "fixture",
      path: `evidence/${s.id}/${id}.txt`,
      criteriaHash: hash ?? scenarioHash(scenario),
    };
  });
}

const passGate = (changeId) => ({
  changeId,
  gate: { verdict: "pass", checks: [{ id: "ci", status: "pass" }, { id: "acceptance", status: "pass" }] },
});

test("4.1 四态①：两条场景 + 全 pass + 证据齐 → verified", () => {
  const s = story();
  const v = storyVerdict(s, { changes: [passGate("c-back")], evidence: evidenceFor(s) });
  assert.equal(v.verdict, "verified");
  assert.deepEqual(v.missingEvidence, []);
  assert.equal(v.tampered, false);
});

test("4.1 四态②：关联 change gate fail → blocked 并列出失败项", () => {
  const s = story();
  const v = storyVerdict(s, {
    changes: [{ changeId: "c-back", gate: { verdict: "block", checks: [{ id: "acceptance", status: "fail" }] } }],
    evidence: evidenceFor(s),
  });
  assert.equal(v.verdict, "blocked");
  assert.deepEqual(v.failedChanges, ["c-back"]);
  const reason = v.reasons.find((r) => r.code === "change_failed");
  assert.ok(reason, JSON.stringify(v.reasons));
  assert.match(reason.message, /acceptance/, "失败项要写进读面，不能只说 blocked");
});

test("4.1 四态③：change 全 pass 但某场景无证据 → ready，并列出缺证据场景", () => {
  const s = story();
  const v = storyVerdict(s, { changes: [passGate("c-back")], evidence: evidenceFor(s, ["A1"]) });
  assert.equal(v.verdict, "ready");
  assert.deepEqual(v.missingEvidence, ["A2"]);
  assert.ok(v.reasons.some((r) => r.code === "evidence_missing"));
});

test("4.1 四态④：没有关联 change → ready（不是 verified，也不是 blocked）", () => {
  const s = story({ links: { changes: [] } });
  const v = storyVerdict(s, { evidence: [] });
  assert.equal(v.verdict, "ready");
  assert.ok(v.reasons.some((r) => r.code === "no_linked_change"));
});

test("4.1 unknown 不算过：change 判不出 → ready 并点名", () => {
  const s = story();
  const v = storyVerdict(s, {
    changes: [{ changeId: "c-back", gate: { verdict: "unknown", checks: [] } }],
    evidence: evidenceFor(s),
  });
  assert.equal(v.verdict, "ready");
  assert.ok(v.reasons.some((r) => r.code === "change_not_passed"));
});

test("4.2 env-gated：change env_gated_pending → 保持 ready，并标注设备尾巴未验", () => {
  const s = story();
  const v = storyVerdict(s, {
    changes: [{ changeId: "c-back", gate: { verdict: "env_gated_pending", checks: [] } }],
    evidence: evidenceFor(s),
  });
  assert.equal(v.verdict, "ready", "env_gated_pending 永远不是 verified");
  assert.deepEqual(v.envGatedPending, ["c-back"]);
  const reason = v.reasons.find((r) => r.code === "device_tail_unverified");
  assert.ok(reason, JSON.stringify(v.reasons));
  assert.match(reason.message, /设备尾巴未验/);
});

test("4.x 一 story 多 change：一条 pass 一条 fail → blocked（fail 最响）", () => {
  const s = story({ links: { changes: ["c-back", "c-front"] } });
  const v = storyVerdict(s, {
    changes: [passGate("c-back"), { changeId: "c-front", gate: { verdict: "block", checks: [{ id: "ci", status: "fail" }] } }],
    evidence: evidenceFor(s),
  });
  assert.equal(v.verdict, "blocked");
  assert.deepEqual(v.failedChanges, ["c-front"]);
});

test("4.x 改 then 段更严 → 旧证据不再匹配，回 ready（criteriaHash 生效）", () => {
  const s = story();
  const oldEvidence = evidenceFor(s);
  const tightened = story({
    acceptance: [
      { id: "A1", given: "案卷已导入", when: "点整理", then: "按日期排序，且缺日期的事件必须单列" },
      { id: "A2", given: "案卷缺日期", when: "点整理", then: "列出缺日期问题" },
    ],
  });
  const before = storyVerdict(s, { changes: [passGate("c-back")], evidence: oldEvidence });
  assert.equal(before.verdict, "verified");
  const after = storyVerdict(tightened, { changes: [passGate("c-back")], evidence: oldEvidence });
  assert.equal(after.verdict, "ready");
  assert.deepEqual(after.missingEvidence, ["A1"]);
  assert.equal(after.scenarios.find((x) => x.id === "A1").staleEvidenceCount, 1, "旧证据要能看出「过时」而不是凭空消失");
});

test("4.x 手写 status: verified 但数据不支持 → tampered 标注（verified 不可手改）", () => {
  const s = story({ status: "verified" });
  const v = storyVerdict(s, { changes: [passGate("c-back")], evidence: evidenceFor(s, ["A1"]) });
  assert.equal(v.verdict, "ready");
  assert.equal(v.tampered, true);
});

test("4.x draft 未批：数据全绿也不冒充 verified", () => {
  const s = story({ status: "draft" });
  const v = storyVerdict(s, { changes: [passGate("c-back")], evidence: evidenceFor(s) });
  assert.equal(v.verdict, "draft");
});

test("4.x 未绑定 criteriaHash 的证据不算数（unknown ≠ pass）", () => {
  const s = story();
  const raw = evidenceFor(s).map(({ criteriaHash, ...rest }) => rest);
  const v = storyVerdict(s, { changes: [passGate("c-back")], evidence: raw });
  assert.equal(v.verdict, "ready");
  assert.deepEqual(v.missingEvidence, ["A1", "A2"]);
});

test("4.3 一处改语义另一处自动跟随：CLI 的 boardDocument 与 dashboard 的 filter/view 同形", () => {
  const blueprint = { vision: "v", version: 1, user_stories: [story(), story({ id: "S-other", links: { changes: [] } })] };
  const board = boardDocument({
    product: { id: "yizuo", name: "壹座" },
    blueprint,
    changes: [passGate("c-back")],
    evidence: evidenceFor(story()),
    generatedAt: "2026-12-11T00:00:00Z",
  });

  // CLI reads board.stories; the page filters the SAME rows. "all" must be a
  // no-op, and the KPI the CLI prints must equal what the page shows.
  assert.deepEqual(filterStories(board.stories, { status: "all", role: "all", domain: "all" }), board.stories);
  assert.deepEqual(summarizeBoard(board.stories), board.kpis);
  assert.deepEqual(
    board.stories.map((r) => [r.id, r.verdict]),
    [["S-timeline", "verified"], ["S-other", "ready"]],
  );
  assert.equal(board.kpis.verifiedRatio, 0.5);

  // Filters are the same pure function both faces call.
  assert.deepEqual(filterStories(board.stories, { status: "verified" }).map((r) => r.id), ["S-timeline"]);
  assert.deepEqual(filterStories(board.stories, { role: "R-lawyer" }).map((r) => r.id), ["S-timeline", "S-other"]);
  assert.deepEqual(filterStories(board.stories, { domain: "serious-text" }).map((r) => r.id), ["S-timeline", "S-other"]);
});

test("4.3 四态解析器：not_connected / error / loading / empty / ready 各一条", () => {
  const board = boardDocument({ blueprint: { user_stories: [story()] }, changes: [], evidence: [] });
  assert.equal(resolveViewState({ connected: false }), "not_connected");
  assert.equal(resolveViewState({ connected: true, error: "HTTP 404" }), "error");
  assert.equal(resolveViewState({ connected: true, loading: true }), "loading");
  assert.equal(resolveViewState({ connected: true, board: { stories: [] } }), "empty");
  assert.equal(resolveViewState({ connected: true, board }), "ready");
});

test("stampEvidence 由产出方冻结当前判据；未知场景不盖章", () => {
  const s = story();
  const stamped = stampEvidence(
    [
      { storyId: s.id, scenarioId: "A1", path: "x" },
      { storyId: s.id, scenarioId: "A9", path: "y" },
    ],
    s,
  );
  assert.equal(stamped[0].criteriaHash, scenarioHash(s.acceptance[0]));
  assert.equal(stamped[1].criteriaHash, undefined);
});

test("时间序证据：gate 在判据之后跑过即可算数（gate 不知道判据原文）", () => {
  const s = story();
  const gateEvidence = evidenceFor(s).map(({ criteriaHash, ...rest }) => ({ ...rest, at: "2026-12-12T00:00:00Z" }));
  const fresh = storyVerdict(s, { changes: [passGate("c-back")], evidence: gateEvidence, criteriaUpdatedAt: "2026-12-11" });
  assert.equal(fresh.verdict, "verified", JSON.stringify(fresh.missingEvidence));
  const stale = storyVerdict(s, { changes: [passGate("c-back")], evidence: gateEvidence, criteriaUpdatedAt: "2026-12-13" });
  assert.equal(stale.verdict, "ready", "判据改在 gate 之后 → 旧证据不能证明新判据");
  assert.equal(stale.scenarios[0].staleEvidenceCount, 1);
});

test("evidenceFromGate：acceptance item id 用 <storyId>.<scenarioId> 约定；非 pass 不转证据", () => {
  const gate = {
    verdict: "pass",
    checks: [
      {
        id: "acceptance",
        status: "pass",
        evidence: {
          items: [
            { id: "S-timeline.A1", status: "pass", evidence: { path: "shots/a1.png" } },
            { id: "S-timeline.A2", status: "unknown" },
            { id: "not-a-story-pair", status: "pass" },
          ],
        },
      },
    ],
  };
  const out = evidenceFromGate("c-back", gate);
  assert.deepEqual(out.map((e) => [e.storyId, e.scenarioId, e.path]), [["S-timeline", "A1", "shots/a1.png"]]);
});

test("boardDocument 的数字与 verdict 一一对应（KPI 不是另算一遍）", () => {
  const blueprint = {
    user_stories: [
      story({ id: "S-v" }),
      story({ id: "S-b", links: { changes: ["c-bad"] } }),
      story({ id: "S-r", links: { changes: [] } }),
      story({ id: "S-d", status: "draft" }),
    ],
  };
  const changes = [passGate("c-back"), { changeId: "c-bad", gate: { verdict: "block", checks: [{ id: "ci", status: "fail" }] } }];
  const evidence = evidenceFor(story({ id: "S-v" }));
  const board = boardDocument({ blueprint, changes, evidence });
  assert.deepEqual(board.kpis, { total: 4, verified: 1, blocked: 1, ready: 1, draft: 1, verifiedRatio: 0.25 });
});

test("a date-only `updated` keeps evidence produced later THAT local day valid", () => {
  // Regression: blueprints stamp `updated: YYYY-MM-DD`; Date.parse reads that
  // as midnight UTC (= 08:00 local for +08:00), so evidence from 00:12 local
  // was judged stale and verified stories dropped back to ready every night
  // (measured 2026-12-12, tide-dashboard). Regression case: the day's own
  // end-of-day must count as "newer".
  const story = {
    id: "us-demo",
    acceptance: [{ id: "ac-1", given: "g", when: "w", then: "t" }],
  };
  const evidenceAt = new Date(2026, 11, 12, 0, 12, 0).toISOString(); // 00:12 LOCAL on 12-12
  const verdict = storyVerdict(story, {
    evidence: [{ storyId: "us-demo", scenarioId: "ac-1", at: evidenceAt, status: "pass" }],
    criteriaUpdatedAt: "2026-12-12",
  });
  assert.equal(verdict.scenarios[0].covered, true, "same-local-day evidence must not be stale");
});

test("YAML 把 updated 解析成 Date（00:00Z）时同样按 date-only 的本地日粒度判", () => {
  // Regression: js-yaml turns an unquoted `updated: 2026-12-22` into a Date at
  // 00:00Z; String(Date)/toJSON no longer match /^\d{4}-\d{2}-\d{2}$/, so the
  // same-day widening above was skipped and 01:37-local evidence read stale
  // until 08:00 local (2026-12-22, tide-dashboard batch1 → 24 场景 uncovered).
  const story = { id: "us-demo", acceptance: [{ id: "ac-1", given: "g", when: "w", then: "t" }] };
  const evidenceAt = new Date(2026, 11, 22, 1, 37, 0).toISOString(); // 01:37 LOCAL on 12-22
  const asDate = new Date(Date.UTC(2026, 11, 22)); // what YAML gives
  for (const [label, criteria] of [
    ["Date", asDate],
    ["ISO", "2026-12-22T00:00:00.000Z"],
    ["String(Date)", String(asDate)],
  ]) {
    const v = storyVerdict(story, {
      evidence: [{ storyId: "us-demo", scenarioId: "ac-1", at: evidenceAt, status: "pass" }],
      criteriaUpdatedAt: criteria,
    });
    assert.equal(v.scenarios[0].covered, true, `${label}: same-local-day evidence must not be stale`);
  }
  // 负数：真·带时刻的判据（非 00:00Z）仍按严格时间序判旧。
  const strict = storyVerdict(story, {
    evidence: [{ storyId: "us-demo", scenarioId: "ac-1", at: evidenceAt, status: "pass" }],
    criteriaUpdatedAt: "2026-12-22T05:00:00.000Z",
  });
  assert.equal(strict.scenarios[0].covered, false, "a real timestamp criterion still compares strictly");
});

test("已归档 + 无判词的存量 change 不阻塞 verified（2026-12-17 serious-text 实测）", () => {
  const story = { id: "us-x", status: "ready", links: { changes: ["old-archived", "new-judged"] }, acceptance: [{ id: "a1" }] };
  const evidence = [{ storyId: "us-x", scenarioId: "a1", changeId: "new-judged", kind: "gate-acceptance", at: "2026-12-17T00:00:00.000Z" }];
  const base = {
    changes: [
      { changeId: "old-archived", status: "archived", gateVerdict: null },
      { changeId: "new-judged", gateVerdict: "pass" },
    ],
    evidence,
    criteriaUpdatedAt: "2026-12-15",
  };
  const v = storyVerdict(story, base);
  assert.equal(v.verdict, "verified", JSON.stringify(v.reasons));
  // 负例：归档但带 fail 判词 → 仍是红
  const red = storyVerdict(story, { ...base, changes: [
    { changeId: "old-archived", status: "archived", gateVerdict: "fail" },
    { changeId: "new-judged", gateVerdict: "pass" },
  ]});
  assert.equal(red.verdict, "blocked", JSON.stringify(red.reasons));
  // 负例：未归档（open）+ 无判词 → 仍 ready
  const openUnjudged = storyVerdict(story, { ...base, changes: [
    { changeId: "old-archived", status: "open", gateVerdict: null },
    { changeId: "new-judged", gateVerdict: "pass" },
  ]});
  assert.equal(openUnjudged.verdict, "ready", JSON.stringify(openUnjudged.reasons));
});

test("boardDocument acceptance summary: declarations drive scenarioCoverage; absent stays unavailable", () => {
  const s = story();
  const board = boardDocument({
    blueprint: { user_stories: [s] },
    changes: [],
    evidence: [],
    declarations: [{ storyId: s.id, scenarioId: "A1" }],
  });
  assert.equal(board.stories[0].scenarioCoverage.total, 2);
  assert.equal(board.stories[0].scenarioCoverage.declared, 1);
  assert.deepEqual(board.stories[0].scenarioCoverage.missing, ["A2"]);
  assert.deepEqual(board.acceptance, {
    available: true,
    stories: 1,
    scenarios: 2,
    declared: 1,
    missing: 1,
    storiesFullyDeclared: 0,
    coverageRatio: 0.5,
  });

  const bare = boardDocument({ blueprint: { user_stories: [s] }, changes: [], evidence: [] });
  assert.equal(bare.stories[0].scenarioCoverage, null);
  assert.equal(bare.acceptance.available, false);
  assert.equal(bare.acceptance.coverageRatio, 0);
});
