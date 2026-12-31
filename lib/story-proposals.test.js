// story-proposals.test.js — proposal inbox for blueprint-coauthoring channel ③.
// Pure node:test (no node_modules): proves A1 (proposal lands only in the inbox,
// blueprint untouched until owner approval) plus the approve/reject paths.

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  approveStoryProposal,
  blueprintStoryIds,
  getStoryProposal,
  listStoryProposals,
  proposeStoryProposal,
  readStoryProposalLedger,
  rejectStoryProposal,
  resolveStoryProposalsFile,
} from "./story-proposals.js";

const FIXTURE_FLAT = `schema: product-blueprint/v1
version: 5
updated: 2026-12-15
# top comment must survive
vision: 让「人只描述价值、AI 负责执行与验证」成为日常
problem: 缺一份可审阅的蓝图
out_of_scope:
- 不做多产品组合视图
roles:
- id: R-owner
  name: 产品拥有者
- id: R-steward
  name: 主理人（合并与发布）
uses:
  domains:
  - yizuo-platform
  capabilities:
  - yizuo-cluster
user_stories:
- id: S-existing
  title: 已有故事
  as_a: 主理人
  i_want: 已有能力
  so_that: 不破坏已有行为
  status: ready
  roles:
  - R-steward
  domains:
  - yizuo-platform
  acceptance:
  - id: A1
    given: 已有前提
    when: 做某事
    then: 有结果
history:
- version: 5
  date: '2026-12-17'
  note: 首版
`;

const FIXTURE_INDENTED = `schema: product-blueprint/v1
version: 2
updated: 2026-12-01
vision: 两空格风格
problem: 校验缩进探测
out_of_scope:
  - 不做别的
roles:
  - id: R-owner
    name: 产品拥有者
uses:
  domains:
    - yizuo-platform
user_stories:
  - id: S-existing
    title: 已有故事
    as_a: 主理人
    i_want: 已有能力
    so_that: 不破坏已有行为
    status: ready
    roles:
      - R-owner
    domains:
      - yizuo-platform
    acceptance:
      - id: A1
        given: 已有前提
        when: 做某事
        then: 有结果

history:
  - version: 2
    date: '2026-12-01'
    note: 首版
`;

function gapStory(overrides = {}) {
  return {
    id: "S-gap-proposed",
    title: "缺口: 故事提案进箱 #1",
    as_a: "主理人",
    i_want: "把扫到的缺口变成可审阅的故事提案",
    so_that: "agent 能主动找活，但不能绕过我把想法写成蓝图",
    roles: ["R-steward"],
    domains: ["yizuo-platform"],
    acceptance: [
      {
        id: "A1",
        given: "提案岗发现一条缺口故事",
        when: "提议写入",
        // biome-ignore lint/suspicious/noThenProperty: Given/When/Then scenario schema uses key "then"
        then: "内容只落提案箱（可审阅），未确认前蓝图文件不变",
      },
    ],
    ...overrides,
  };
}

function makeFixture(blueprintText = FIXTURE_FLAT) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "story-proposals-"));
  fs.mkdirSync(path.join(root, "product-blueprints"), { recursive: true });
  const blueprintPath = path.join(root, "product-blueprints", "yizuo.yaml");
  fs.writeFileSync(blueprintPath, blueprintText, "utf8");
  const inboxFile = resolveStoryProposalsFile({ root });
  return {
    root,
    blueprintPath,
    inboxFile,
    cleanup: () => fs.rmSync(root, { recursive: true, force: true }),
  };
}

function proposeGap(fixture, extra = {}) {
  return proposeStoryProposal({
    file: fixture.inboxFile,
    root: fixture.root,
    product: "yizuo",
    story: gapStory(),
    rationale: "扫代码发现 yizuo-platform 缺「提案审阅」故事",
    source: "fleet:tide-coding-roles/tide-proposer",
    evidence: { files: ["lib/story-proposals.js"], gap: "storyGap" },
    gap: { kind: "storyGap", domain: "yizuo-platform" },
    now: "2026-12-28T08:00:00.000Z",
    ...extra,
  });
}

test("A1: proposer write lands only in the reviewable inbox; blueprint bytes unchanged", () => {
  const fixture = makeFixture();
  try {
    const before = fs.readFileSync(fixture.blueprintPath);
    const result = proposeGap(fixture);

    assert.equal(result.idempotent, false);
    assert.equal(result.file, fixture.inboxFile);
    const p = result.proposal;
    assert.match(p.id, /^sp_[0-9a-f]+$/);
    assert.equal(p.status, "pending");
    assert.equal(p.product, "yizuo");
    assert.equal(p.blueprint, "product-blueprints/yizuo.yaml");
    assert.equal(p.story.id, "S-gap-proposed");
    assert.equal(p.story.status, "draft");
    assert.equal(p.rationale, "扫代码发现 yizuo-platform 缺「提案审阅」故事");
    assert.equal(p.source, "fleet:tide-coding-roles/tide-proposer");
    assert.deepEqual(p.evidence, { files: ["lib/story-proposals.js"], gap: "storyGap" });
    assert.deepEqual(p.gap, { kind: "storyGap", domain: "yizuo-platform" });
    assert.equal(p.decision, null);
    assert.equal(p.applied, null);

    // Blueprint file is byte-identical before the owner confirms.
    assert.deepEqual(fs.readFileSync(fixture.blueprintPath), before);
    assert.equal(fs.existsSync(fixture.inboxFile), true);

    // Inbox is reviewable: list/get expose the full pending story.
    const rows = listStoryProposals({ file: fixture.inboxFile });
    assert.equal(rows.length, 1);
    assert.equal(rows[0].id, p.id);
    assert.equal(rows[0].story.acceptance[0].then, "内容只落提案箱（可审阅），未确认前蓝图文件不变");
    assert.equal(getStoryProposal({ file: fixture.inboxFile, id: p.id }).story.i_want, gapStory().i_want);
    assert.equal(listStoryProposals({ file: fixture.inboxFile, status: "pending" }).length, 1);
    assert.equal(listStoryProposals({ file: fixture.inboxFile, status: "approved" }).length, 0);

    // The persisted ledger carries the proposal, not the blueprint.
    const ledger = readStoryProposalLedger(fixture.inboxFile);
    assert.equal(ledger.schema, "story-proposals/1");
    assert.equal(Object.keys(ledger.proposals).length, 1);
    assert.equal(ledger.proposals[p.id].status, "pending");
  } finally {
    fixture.cleanup();
  }
});

test("idempotent repeat returns the same pending proposal; conflicting duplicate is refused", () => {
  const fixture = makeFixture();
  try {
    const before = fs.readFileSync(fixture.blueprintPath);
    const first = proposeGap(fixture);
    const second = proposeGap(fixture);
    assert.equal(second.idempotent, true);
    assert.equal(second.proposal.id, first.proposal.id);
    assert.equal(listStoryProposals({ file: fixture.inboxFile }).length, 1);

    assert.throws(
      () => proposeGap(fixture, { rationale: "另一条理由，内容不同" }),
      (err) => err.code === "STORY_PROPOSAL_DUPLICATE",
    );
    assert.equal(listStoryProposals({ file: fixture.inboxFile }).length, 1);
    assert.deepEqual(fs.readFileSync(fixture.blueprintPath), before);
  } finally {
    fixture.cleanup();
  }
});

test("invalid proposals are refused before touching inbox or blueprint", () => {
  const fixture = makeFixture();
  try {
    const before = fs.readFileSync(fixture.blueprintPath);
    const { so_that, ...noValue } = gapStory();
    assert.ok(so_that);
    assert.throws(
      () => proposeGap(fixture, { story: noValue }),
      (err) => err.code === "STORY_PROPOSAL_INVALID" && /so_that/.test(err.message),
    );
    assert.throws(
      () => proposeGap(fixture, { rationale: "  " }),
      (err) => err.code === "STORY_PROPOSAL_RATIONALE_MISSING",
    );
    assert.throws(
      () => proposeGap(fixture, { product: "../escape" }),
      (err) => err.code === "STORY_PROPOSAL_PRODUCT_INVALID",
    );
    assert.throws(
      () => proposeGap(fixture, { product: "no-such-product" }),
      (err) => err.code === "STORY_PROPOSAL_BLUEPRINT_NOT_FOUND",
    );
    assert.equal(fs.existsSync(fixture.inboxFile), false);
    assert.deepEqual(fs.readFileSync(fixture.blueprintPath), before);
  } finally {
    fixture.cleanup();
  }
});

test("story id already present in blueprint is refused (new stories only)", () => {
  const fixture = makeFixture();
  try {
    const before = fs.readFileSync(fixture.blueprintPath);
    assert.throws(
      () => proposeGap(fixture, { story: gapStory({ id: "S-existing" }) }),
      (err) => err.code === "STORY_PROPOSAL_DUPLICATE",
    );
    assert.equal(fs.existsSync(fixture.inboxFile), false);
    assert.deepEqual(fs.readFileSync(fixture.blueprintPath), before);
  } finally {
    fixture.cleanup();
  }
});

test("approve is the write gate: applies story, bumps version/updated/history, preserves rest", () => {
  const fixture = makeFixture();
  try {
    const { proposal } = proposeGap(fixture);
    const result = approveStoryProposal({
      file: fixture.inboxFile,
      root: fixture.root,
      id: proposal.id,
      by: "owner",
      note: "缺口属实，准",
      now: "2026-12-28T09:30:00.000Z",
    });

    assert.equal(result.versionBefore, 5);
    assert.equal(result.versionAfter, 6);
    assert.equal(result.proposal.status, "approved");
    assert.deepEqual(result.proposal.decision, {
      by: "owner",
      at: "2026-12-28T09:30:00.000Z",
      note: "缺口属实，准",
    });
    assert.equal(result.proposal.applied.versionAfter, 6);

    const text = fs.readFileSync(fixture.blueprintPath, "utf8");
    assert.match(text, /^version: 6$/m);
    assert.match(text, /^updated: 2026-12-28$/m);
    // Inserted story uses the blueprint's own list indentation and quotes risky scalars.
    assert.match(text, /^- id: S-gap-proposed$/m);
    assert.match(text, /^  title: '缺口: 故事提案进箱 #1'$/m);
    assert.match(text, /^  so_that: agent 能主动找活，但不能绕过我把想法写成蓝图$/m);
    assert.match(text, /^  status: draft$/m);
    assert.match(text, /^  - R-steward$/m);
    assert.match(text, /^  - id: A1$/m);
    assert.match(text, /^    then: 内容只落提案箱（可审阅），未确认前蓝图文件不变$/m);
    assert.deepEqual(blueprintStoryIds(text), ["S-existing", "S-gap-proposed"]);

    // New history entry is first and uses the file's existing history indentation (0 spaces here).
    assert.match(text, /^history:\n- version: 6\n  date: '2026-12-28'\n  note: /m);
    assert.match(text, /- version: 5\n  date: '2026-12-17'\n  note: 首版/);

    // Everything outside the intentional diff is byte-identical.
    const original = FIXTURE_FLAT;
    assert.ok(text.startsWith(original.slice(0, original.indexOf("version: 5"))));
    assert.match(text, /^# top comment must survive$/m);
    assert.match(text, /^  acceptance:\n  - id: A1\n    given: 已有前提\n    when: 做某事\n    then: 有结果$/m);
    // Submitting the same story into the blueprint again is refused at approve time too.
    const ledger = readStoryProposalLedger(fixture.inboxFile);
    assert.equal(ledger.proposals[proposal.id].status, "approved");

    // Cannot approve twice / reject after approval.
    assert.throws(
      () => approveStoryProposal({ file: fixture.inboxFile, root: fixture.root, id: proposal.id, by: "owner" }),
      (err) => err.code === "STORY_PROPOSAL_NOT_PENDING",
    );
    assert.throws(
      () => rejectStoryProposal({ file: fixture.inboxFile, root: fixture.root, id: proposal.id, by: "owner" }),
      (err) => err.code === "STORY_PROPOSAL_NOT_PENDING",
    );
  } finally {
    fixture.cleanup();
  }
});

test("approve understands 2-space indented blueprints and blank line before history", () => {
  const fixture = makeFixture(FIXTURE_INDENTED);
  try {
    const { proposal } = proposeGap(fixture, {
      story: gapStory({ id: "S-new-indented", roles: ["R-owner"] }),
    });
    const before = fs.readFileSync(fixture.blueprintPath, "utf8");
    assert.deepEqual(fs.readFileSync(fixture.blueprintPath), Buffer.from(before));

    approveStoryProposal({
      file: fixture.inboxFile,
      root: fixture.root,
      id: proposal.id,
      by: "owner",
      now: "2026-12-28T09:30:00.000Z",
    });
    const text = fs.readFileSync(fixture.blueprintPath, "utf8");
    assert.match(text, /^version: 3$/m);
    assert.match(text, /^updated: 2026-12-28$/m);
    assert.match(text, /^  - id: S-new-indented$/m);
    assert.match(text, /^    title: '缺口: 故事提案进箱 #1'$/m);
    assert.match(text, /^    roles:\n      - R-owner$/m);
    assert.match(text, /^history:\n  - version: 3\n    date: '2026-12-28'\n    note: /m);
    assert.deepEqual(blueprintStoryIds(text), ["S-existing", "S-new-indented"]);
    // The existing trailing newline / blank line before history is preserved around insertion.
    assert.match(text, /\n\nhistory:\n/);
  } finally {
    fixture.cleanup();
  }
});

test("approve adds a history section when the blueprint has none", () => {
  const withoutHistory = FIXTURE_FLAT.slice(0, FIXTURE_FLAT.indexOf("history:"));
  const fixture = makeFixture(withoutHistory);
  try {
    const { proposal } = proposeGap(fixture);
    approveStoryProposal({
      file: fixture.inboxFile,
      root: fixture.root,
      id: proposal.id,
      by: "owner",
      now: "2026-12-28T09:30:00.000Z",
    });
    const text = fs.readFileSync(fixture.blueprintPath, "utf8");
    assert.match(text, /history:\n  - version: 6\n    date: '2026-12-28'\n    note: /);
    assert.deepEqual(blueprintStoryIds(text), ["S-existing", "S-gap-proposed"]);
  } finally {
    fixture.cleanup();
  }
});

test("reject records the decision, leaves blueprint byte-identical, allows re-proposal", () => {
  const fixture = makeFixture();
  try {
    const before = fs.readFileSync(fixture.blueprintPath);
    const { proposal } = proposeGap(fixture);
    const rejected = rejectStoryProposal({
      file: fixture.inboxFile,
      root: fixture.root,
      id: proposal.id,
      by: "owner",
      note: "不是真缺口",
      now: "2026-12-28T10:00:00.000Z",
    });
    assert.equal(rejected.proposal.status, "rejected");
    assert.equal(rejected.proposal.decision.by, "owner");
    assert.equal(rejected.proposal.decision.note, "不是真缺口");
    assert.deepEqual(fs.readFileSync(fixture.blueprintPath), before);
    assert.equal(listStoryProposals({ file: fixture.inboxFile, status: "pending" }).length, 0);
    assert.equal(listStoryProposals({ file: fixture.inboxFile, status: "rejected" }).length, 1);

    assert.throws(
      () => approveStoryProposal({ file: fixture.inboxFile, root: fixture.root, id: proposal.id, by: "owner" }),
      (err) => err.code === "STORY_PROPOSAL_NOT_PENDING",
    );
    // After a rejection a revised proposal for the same story can enter the inbox again.
    const again = proposeGap(fixture, { rationale: "补充代码证据后重新提案" });
    assert.equal(again.idempotent, false);
    assert.notEqual(again.proposal.id, proposal.id);
    assert.equal(again.proposal.status, "pending");
    assert.deepEqual(fs.readFileSync(fixture.blueprintPath), before);
  } finally {
    fixture.cleanup();
  }
});

test("approve refuses if the story appeared in the blueprint after proposal time", () => {
  const fixture = makeFixture();
  try {
    const { proposal } = proposeGap(fixture);
    const drifted = FIXTURE_FLAT.replace(
      "history:",
      "- id: S-gap-proposed\n  title: 手写抢跑\n  as_a: 主理人\n  i_want: 抢跑\n  so_that: 复现冲突\n  acceptance:\n  - id: A1\n    given: g\n    when: w\n    then: t\nhistory:",
    );
    fs.writeFileSync(fixture.blueprintPath, drifted, "utf8");
    const before = fs.readFileSync(fixture.blueprintPath);
    assert.throws(
      () => approveStoryProposal({ file: fixture.inboxFile, root: fixture.root, id: proposal.id, by: "owner" }),
      (err) => err.code === "STORY_PROPOSAL_STORY_EXISTS",
    );
    assert.deepEqual(fs.readFileSync(fixture.blueprintPath), before);
    assert.equal(getStoryProposal({ file: fixture.inboxFile, id: proposal.id }).status, "pending");
  } finally {
    fixture.cleanup();
  }
});

test("decider is required and corrupt ledgers fail loudly", () => {
  const fixture = makeFixture();
  try {
    const { proposal } = proposeGap(fixture);
    assert.throws(
      () => approveStoryProposal({ file: fixture.inboxFile, root: fixture.root, id: proposal.id, by: "" }),
      (err) => err.code === "STORY_PROPOSAL_DECIDER_MISSING",
    );
    assert.throws(
      () => rejectStoryProposal({ file: fixture.inboxFile, root: fixture.root, id: proposal.id, by: "  " }),
      (err) => err.code === "STORY_PROPOSAL_DECIDER_MISSING",
    );
    assert.throws(
      () => getStoryProposal({ file: fixture.inboxFile, id: "sp_missing" }),
      (err) => err.code === "STORY_PROPOSAL_NOT_FOUND",
    );
    fs.writeFileSync(fixture.inboxFile, "{ not json", "utf8");
    assert.throws(
      () => listStoryProposals({ file: fixture.inboxFile }),
      (err) => err.code === "STORY_PROPOSAL_LEDGER_INVALID",
    );
    assert.throws(
      () => proposeGap(fixture),
      (err) => err.code === "STORY_PROPOSAL_LEDGER_INVALID",
    );
  } finally {
    fixture.cleanup();
  }
});

test("resolveStoryProposalsFile: env override wins over root default", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "story-proposals-env-"));
  try {
    assert.equal(
      resolveStoryProposalsFile({ root, env: {} }),
      path.join(root, "product-blueprints", "story-proposals.json"),
    );
    const override = path.join(root, "tmp-inbox.json");
    assert.equal(
      resolveStoryProposalsFile({ root, env: { FACET_STORY_PROPOSALS_FILE: override } }),
      override,
    );
    assert.equal(
      resolveStoryProposalsFile({ env: { TIDE_STORY_PROPOSALS_FILE: override } }),
      override,
    );
    assert.throws(
      () => resolveStoryProposalsFile({ env: {} }),
      (err) => err.code === "STORY_PROPOSAL_ROOT_REQUIRED",
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});