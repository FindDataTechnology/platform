import assert from "node:assert/strict";
import test from "node:test";
import {
  OUTCOME_KINDS,
  annotateOutcomeFreshness,
  outcomeKindLabel,
  projectSessionOutcomes,
  projectWorkspaceOutcomes,
} from "./conversation-outcomes.js";

const T1 = "2026-12-25T01:00:00.000Z";
const T2 = "2026-12-25T02:00:00.000Z";
const T3 = "2026-12-25T03:00:00.000Z";

function tool(overrides) {
  return {
    kind: "toolTrail",
    id: "tool-1",
    name: "工具",
    argsSummary: "",
    status: "ok",
    ...overrides,
  };
}

function session(overrides = {}) {
  return {
    id: "acp-a",
    title: "产出物测试",
    cwd: "/tmp/ws",
    createdAt: T1,
    updatedAt: T1,
    turns: [],
    ...overrides,
  };
}

test("classifies documents, dashboards, rules, verification and memory with provenance", () => {
  const record = session({
    turns: [
      {
        id: "turn-1",
        at: T1,
        userText: "整理方案并更新看板",
        durationMs: 1200,
        usage: { inputTokens: 10, outputTokens: 20 },
        blocks: [
          tool({
            id: "edit-doc",
            name: "修改文件",
            toolKind: "edit",
            resultSummary: "updated",
            diffs: [{ path: "docs/plan.md", oldText: "# 旧方案\nold\n", newText: "# 新方案\nold\nnew\n" }],
          }),
          tool({
            id: "edit-dash",
            name: "写看板",
            toolKind: "edit",
            diffs: [{ path: "dashboards/sales.json", oldText: "", newText: '{"rows":1}\n' }],
          }),
          tool({
            id: "read-dir",
            name: "读取目录",
            toolKind: "read",
            rawInputText: '{"path":"src/app.ts"}',
            resultSummary: "listed",
          }),
          {
            kind: "text",
            id: "text-1",
            text: "完成",
          },
        ],
      },
      {
        id: "turn-2",
        at: T2,
        userText: "跑测试并写入记忆",
        durationMs: 300,
        blocks: [
          tool({
            id: "verify-ok",
            name: "运行测试",
            toolKind: "execute",
            rawInputText: '{"command":"node --test facet/acp-chat.test.mjs"}',
            resultSummary: "pass 9",
          }),
          tool({
            id: "verify-fail",
            name: "运行测试",
            toolKind: "execute",
            rawInputText: '{"command":"npm test"}',
            status: "error",
            resultSummary: "failed",
          }),
          tool({
            id: "mem-1",
            name: "写入记忆",
            toolKind: "edit",
            rawInputText: '{"content":"用户偏好产出物优先"}',
            resultSummary: "saved",
          }),
          tool({
            id: "rule-1",
            name: "修改约束",
            toolKind: "edit",
            diffs: [{ path: "constraints/no-files.md", oldText: "a\n", newText: "b\n" }],
          }),
          tool({
            id: "rule-2",
            name: "更新蓝图",
            toolKind: "edit",
            rawInputText: '{"file_path":"product-blueprints/agent-rbac.yaml"}',
          }),
        ],
      },
    ],
  });

  const result = projectSessionOutcomes(record, { generatedAt: T3 });
  assert.equal(result.scope, "session");
  assert.equal(result.sessionId, "acp-a");
  assert.equal(result.cwd, "/tmp/ws");

  const byKind = (kind) => result.outcomes.filter((o) => o.kind === kind);
  const doc = byKind("document")[0];
  assert.ok(doc, "document outcome exists");
  assert.equal(doc.path, "docs/plan.md");
  assert.equal(doc.title, "新方案");
  assert.equal(doc.status, "produced");
  assert.match(doc.summary, /\+2 -1 行/);
  assert.equal(doc.occurrences[0].sessionId, "acp-a");
  assert.equal(doc.occurrences[0].turnId, "turn-1");
  assert.equal(doc.occurrences[0].at, T1);
  assert.ok(doc.occurrences[0].changeSummary.length > 0);

  const dash = byKind("dashboard")[0];
  assert.ok(dash, "dashboard outcome exists");
  assert.equal(dash.path, "dashboards/sales.json");
  assert.notEqual(dash.kind, "document");

  const verifications = byKind("verification");
  assert.equal(verifications.length, 2);
  const verified = verifications.find((o) => o.status === "verified");
  const failed = verifications.find((o) => o.status === "failed");
  assert.ok(verified && failed);
  assert.match(verified.occurrences[0].changeSummary, /验证通过/);
  assert.match(failed.occurrences[0].evidence, /npm test/);

  const memory = byKind("memory")[0];
  assert.ok(memory);
  assert.equal(memory.status, "recorded");
  assert.match(memory.title, /记忆/);
  assert.equal(memory.memoryContent, "用户偏好产出物优先");

  const rules = byKind("rule_change");
  assert.equal(rules.length, 2);
  for (const rule of rules) {
    assert.equal(rule.status, "pending_confirmation");
    assert.ok(rule.occurrences[0].title.startsWith("规则变更："));
  }

  // read-only tool with a path must not create an outcome
  assert.equal(byKind("code").length, 0);
  assert.equal(result.outcomes.some((o) => o.path === "src/app.ts"), false);

  // every occurrence carries provenance
  for (const outcome of result.outcomes) {
    assert.ok(OUTCOME_KINDS.includes(outcome.kind));
    assert.ok(outcome.occurrences.length >= 1);
    for (const occ of outcome.occurrences) {
      assert.equal(occ.sessionId, "acp-a");
      assert.ok(occ.turnId);
      assert.ok(occ.at);
      assert.ok(occ.changeSummary);
    }
  }

  assert.deepEqual(result.resource, {
    turnCount: 2,
    toolCallCount: 8,
    durationMs: 1500,
    tokens: { input: 10, output: 20, total: 30 },
    cost: null,
    sessionCount: 1,
  });
});

test("plain text session yields no outcomes and null cost dimensions", () => {
  const result = projectSessionOutcomes(
    session({
      turns: [
        {
          id: "turn-text",
          at: T1,
          userText: "你好",
          blocks: [{ kind: "text", id: "text-1", text: "你好，有什么可以帮你？" }],
        },
      ],
    }),
    { generatedAt: T2 },
  );
  assert.deepEqual(result.outcomes, []);
  assert.equal(result.resource.turnCount, 1);
  assert.equal(result.resource.toolCallCount, 0);
  assert.equal(result.resource.durationMs, null);
  assert.deepEqual(result.resource.tokens, { input: null, output: null, total: null });
  assert.equal(result.resource.cost, null);
});

test("merges the same artifact across sessions for workspace scope but not session scope", () => {
  const docTurn = (id, at, text) => ({
    id,
    at,
    userText: "更新方案",
    blocks: [
      tool({
        id: `${id}-tool`,
        name: "修改文档",
        toolKind: "edit",
        diffs: [{ path: "docs/plan.md", oldText: "# 方案\n", newText: text }],
      }),
    ],
  });
  const recA = session({
    id: "acp-a",
    title: "会话 A",
    updatedAt: T1,
    turns: [docTurn("turn-a", T1, "# 方案 A\n")],
  });
  const recB = session({
    id: "acp-b",
    title: "会话 B",
    updatedAt: T2,
    turns: [docTurn("turn-b", T2, "# 方案 B\n")],
  });
  const recOther = session({
    id: "acp-other",
    cwd: "/tmp/other",
    title: "别的目录",
    updatedAt: T3,
    turns: [
      tool({
        id: "other-tool",
        name: "修改文档",
        toolKind: "edit",
        diffs: [{ path: "docs/plan.md", oldText: "x", newText: "y" }],
      }),
    ].map((block) => ({ id: "turn-other", at: T3, blocks: [block] })),
  });

  const workspace = projectWorkspaceOutcomes([recA, recB, recOther], { cwd: "/tmp/ws", generatedAt: T3 });
  assert.equal(workspace.scope, "workspace");
  assert.deepEqual(workspace.sessionIds.sort(), ["acp-a", "acp-b"]);
  assert.equal(workspace.resource.sessionCount, 2);
  const docs = workspace.outcomes.filter((o) => o.kind === "document");
  assert.equal(docs.length, 1);
  assert.equal(docs[0].occurrences.length, 2);
  assert.deepEqual(
    docs[0].occurrences.map((o) => o.sessionId),
    ["acp-b", "acp-a"],
  );
  assert.equal(docs[0].occurrences[0].turnId, "turn-b");
  assert.equal(docs[0].occurrences[1].turnId, "turn-a");

  const onlyA = projectSessionOutcomes(recA, { generatedAt: T3 });
  assert.equal(onlyA.outcomes.length, 1);
  assert.equal(onlyA.outcomes[0].occurrences.length, 1);
  assert.equal(onlyA.outcomes[0].occurrences[0].sessionId, "acp-a");

  // limit caps the sessions considered, newest first
  const capped = projectWorkspaceOutcomes([recA, recB], { cwd: "/tmp/ws", limit: 1 });
  assert.deepEqual(capped.sessionIds, ["acp-b"]);
  assert.equal(capped.outcomes[0].occurrences.length, 1);
});

test("handles tool-only memory/dashboard outputs and multi-path raw inputs", () => {
  const result = projectSessionOutcomes(
    session({
      turns: [
        {
          id: "turn-tools",
          at: T1,
          blocks: [
            tool({
              id: "dash-tool",
              name: "创建经营看板",
              toolKind: "other",
              rawInputText: '{"title":"经营看板"}',
              resultSummary: "dashboard created",
            }),
            tool({
              id: "mem-file",
              name: "写入文件",
              toolKind: "edit",
              diffs: [{ path: "memory/preferences.md", oldText: "", newText: "偏好：产出物优先\n" }],
            }),
            tool({
              id: "multi-path",
              name: "批量写入",
              toolKind: "write",
              rawInputText: '{"files":["docs/a.md","src/b.ts","assets/logo.png"]}',
            }),
          ],
        },
      ],
    }),
    { generatedAt: T2 },
  );
  const kinds = result.outcomes.map((o) => `${o.kind}:${o.path ?? o.title}`);
  assert.ok(result.outcomes.some((o) => o.kind === "dashboard" && o.status === "produced"));
  assert.ok(result.outcomes.some((o) => o.kind === "memory" && o.path === "memory/preferences.md"));
  assert.ok(result.outcomes.some((o) => o.kind === "document" && o.path === "docs/a.md"));
  assert.ok(result.outcomes.some((o) => o.kind === "code" && o.path === "src/b.ts"));
  assert.ok(result.outcomes.some((o) => o.kind === "asset" && o.path === "assets/logo.png"));
  assert.ok(kinds.length >= 5);
  assert.equal(outcomeKindLabel("rule_change"), "规则变更");
});

test("new rule file is rule, existing rule and memory path flags stay coherent", () => {
  const result = projectSessionOutcomes(
    session({
      turns: [
        {
          id: "turn-rules",
          at: T1,
          blocks: [
            tool({
              id: "new-rule",
              name: "新建规则",
              toolKind: "write",
              diffs: [{ path: "rules/outcome-first.md", oldText: "", newText: "规则正文\n" }],
            }),
            tool({
              id: "edit-blueprint",
              name: "修改蓝图",
              toolKind: "edit",
              diffs: [{ path: "product-blueprints/demo.yaml", oldText: "version: 1\n", newText: "version: 2\n" }],
            }),
          ],
        },
      ],
    }),
    { generatedAt: T2 },
  );
  const kinds = result.outcomes.map((o) => o.kind).sort();
  assert.deepEqual(kinds, ["rule", "rule_change"]);
  for (const outcome of result.outcomes) assert.equal(outcome.status, "pending_confirmation");
});

test("rule reviews map statuses only on the reviewed occurrence and new occurrences return pending", () => {
  const ruleTurn = (id, at, blockId, oldText, newText) => ({
    id,
    at,
    userText: "调整规则",
    blocks: [
      tool({
        id: blockId,
        name: "修改规则",
        toolKind: "edit",
        diffs: [{ path: "constraints/outcome-first.md", oldText, newText }],
      }),
    ],
  });
  const record = session({
    updatedAt: T1,
    turns: [ruleTurn("turn-1", T1, "rule-old", "旧规则\n", "新规则\n")],
  });
  const initial = projectSessionOutcomes(record, { generatedAt: T2 });
  const rule = initial.outcomes.find((o) => o.kind === "rule_change");
  assert.ok(rule);
  assert.equal(rule.status, "pending_confirmation");
  const occurrenceId = rule.occurrences[0].id;

  const confirmed = projectSessionOutcomes(record, {
    generatedAt: T2,
    ruleReviews: { [occurrenceId]: { occurrenceId, decision: "confirm", actor: "u@local", at: T2, note: "ok" } },
  });
  const confirmedRule = confirmed.outcomes.find((o) => o.kind === "rule_change");
  assert.equal(confirmedRule.status, "confirmed");
  assert.equal(confirmedRule.review.actor, "u@local");
  assert.equal(confirmedRule.review.note, "ok");

  const rejected = projectSessionOutcomes(record, {
    generatedAt: T2,
    ruleReviews: { [occurrenceId]: { occurrenceId, decision: "reject", actor: "u@local", at: T2 } },
  });
  assert.equal(rejected.outcomes[0].status, "rejected");

  const newer = session({
    id: "acp-b",
    updatedAt: T2,
    turns: [ruleTurn("turn-new", T2, "rule-new", "新规则\n", "更新的规则\n")],
  });
  const workspace = projectWorkspaceOutcomes([record, newer], {
    cwd: "/tmp/ws",
    generatedAt: T3,
    ruleReviews: { [occurrenceId]: { occurrenceId, decision: "confirm", actor: "u@local", at: T2 } },
  });
  const wsRule = workspace.outcomes.find((o) => o.kind === "rule_change");
  assert.ok(wsRule);
  assert.equal(wsRule.occurrences.length, 2);
  assert.equal(wsRule.occurrences[0].sessionId, "acp-b");
  assert.equal(wsRule.status, "pending_confirmation");
  assert.equal(wsRule.review, undefined);
});

test("occurrence carries bounded diff preview and verification output", () => {
  const longNew = `# 很长的文档\n${"行内容".repeat(5000)}\n`;
  const longOutput = `pass line\n${"x".repeat(4500)}`;
  const record = session({
    turns: [
      {
        id: "turn-1",
        at: T1,
        blocks: [
          tool({
            id: "doc-tool",
            name: "修改文档",
            toolKind: "edit",
            diffs: [{ path: "docs/long.md", oldText: "# 旧\n", newText: longNew }],
          }),
          tool({
            id: "verify-tool",
            name: "运行校验",
            toolKind: "execute",
            status: "ok",
            rawInputText: '{"command":"node verify.mjs"}',
            resultSummary: "done",
            resultFull: longOutput,
          }),
        ],
      },
    ],
  });
  const result = projectSessionOutcomes(record, { generatedAt: T2 });
  const doc = result.outcomes.find((o) => o.kind === "document");
  assert.ok(doc.diff);
  assert.equal(doc.diff.path, "docs/long.md");
  assert.equal(doc.diff.truncated, true);
  assert.ok(doc.diff.newText.length < longNew.length);
  assert.equal(doc.diff.oldText, "# 旧\n");
  const verify = result.outcomes.find((o) => o.kind === "verification");
  assert.ok(verify);
  assert.equal(verify.occurrences[0].command, "node verify.mjs");
  assert.equal(verify.occurrences[0].outputTruncated, true);
  assert.ok(verify.occurrences[0].output.startsWith("pass line\n"));
  assert.ok(verify.occurrences[0].output.length < longOutput.length);
  assert.equal(verify.occurrences[0].resultSummary, "done");
});

test("memory outcomes expose readable content for file edits and tool writes", () => {
  const longMemory = `# 长期记忆\n${"偏好".repeat(2500)}\n`;
  const record = session({
    turns: [
      {
        id: "turn-mem",
        at: T1,
        blocks: [
          tool({
            id: "mem-file",
            name: "修改记忆",
            toolKind: "edit",
            diffs: [{ path: "memory/preferences.md", oldText: "", newText: "# 记忆文件\n- 产出物优先\n" }],
          }),
          tool({
            id: "mem-tool",
            name: "记住偏好",
            toolKind: "edit",
            rawInputText: '{"memory":{"content":"用户偏好简洁交付"}}',
            resultSummary: "saved",
          }),
          tool({
            id: "mem-long",
            name: "记住长记忆",
            toolKind: "edit",
            rawInputText: JSON.stringify({ content: longMemory }),
            resultSummary: "saved",
          }),
          tool({
            id: "mem-path-only",
            name: "更新记忆文件",
            toolKind: "edit",
            rawInputText: '{"file_path":"memory/empty.md"}',
          }),
        ],
      },
    ],
  });
  const result = projectSessionOutcomes(record, { generatedAt: T2 });
  const fileMemory = result.outcomes.find((o) => o.kind === "memory" && o.path === "memory/preferences.md");
  assert.ok(fileMemory);
  assert.equal(fileMemory.memoryContent, "# 记忆文件\n- 产出物优先\n");
  const toolMemory = result.outcomes.find((o) => o.kind === "memory" && o.memoryContent === "用户偏好简洁交付");
  assert.ok(toolMemory);
  assert.equal(toolMemory.memoryContent, "用户偏好简洁交付");
  const longOutcome = result.outcomes.find((o) => o.kind === "memory" && o.memoryContentTruncated === true);
  assert.ok(longOutcome);
  assert.ok(longOutcome.memoryContent.startsWith("# 长期记忆"));
  assert.ok(longOutcome.memoryContent.length < longMemory.length);
  assert.equal(longOutcome.memoryContentTruncated, true);
  const emptyMemory = result.outcomes.find((o) => o.kind === "memory" && o.path === "memory/empty.md");
  assert.ok(emptyMemory);
  assert.equal(emptyMemory.memoryContent, undefined);
});

test("workspace memory outcome uses the latest occurrence content", () => {
  const memTurn = (id, at, text) => ({
    id,
    at,
    blocks: [
      tool({
        id: `${id}-mem`,
        name: "修改记忆",
        toolKind: "edit",
        diffs: [{ path: "memory/profile.md", oldText: "", newText: text }],
      }),
    ],
  });
  const older = session({ id: "acp-old", updatedAt: T1, turns: [memTurn("turn-old", T1, "# 旧记忆\n")] });
  const newer = session({ id: "acp-new", updatedAt: T2, turns: [memTurn("turn-new", T2, "# 新记忆\n")] });
  const workspace = projectWorkspaceOutcomes([older, newer], { cwd: "/tmp/ws", generatedAt: T3 });
  const memory = workspace.outcomes.find((o) => o.kind === "memory");
  assert.ok(memory);
  assert.equal(memory.occurrences.length, 2);
  assert.equal(memory.memoryContent, "# 新记忆\n");
});

test("outcome cost aggregates distinct turns and所在回合 tokens", () => {
  const record = session({
    turns: [
      {
        id: "turn-1",
        at: T1,
        userText: "同一回合改两次文档",
        durationMs: 500,
        usage: { inputTokens: 5, outputTokens: 7 },
        blocks: [
          tool({ id: "edit-1", toolKind: "edit", durationMs: 100, diffs: [{ path: "docs/a.md", oldText: "", newText: "a\n" }] }),
          tool({ id: "edit-2", toolKind: "edit", durationMs: 200, diffs: [{ path: "docs/a.md", oldText: "a\n", newText: "b\n" }] }),
        ],
      },
      {
        id: "turn-2",
        at: T2,
        userText: "下一回合再改一次",
        durationMs: 400,
        usage: { inputTokens: 2, outputTokens: 3 },
        blocks: [
          tool({ id: "edit-3", toolKind: "edit", durationMs: 50, diffs: [{ path: "docs/a.md", oldText: "b\n", newText: "c\n" }] }),
        ],
      },
    ],
  });
  const result = projectSessionOutcomes(record);
  const doc = result.outcomes.find((o) => o.kind === "document");
  assert.equal(doc.occurrences.length, 3);
  for (const occ of doc.occurrences) {
    assert.ok(occ.turnDurationMs === 500 || occ.turnDurationMs === 400);
    assert.ok(occ.turnTokens.total === 12 || occ.turnTokens.total === 5);
  }
  assert.deepEqual(doc.cost, {
    durationMs: 350,
    toolCalls: 3,
    turnCount: 2,
    turnDurationMs: 900,
    tokens: { input: 7, output: 10, total: 17 },
  });
});

test("workspace costs aggregate by currency and stay incomplete when mixed", () => {
  const make = (id, currency, amount, updatedAt) =>
    session({
      id,
      cwd: "/tmp/ws",
      updatedAt,
      contextUsage: { cost: { amount, currency } },
    });
  const sameCurrency = projectWorkspaceOutcomes(
    [make("s1", "USD", 0.1, T1), make("s2", "USD", 0.2, T2)],
    { cwd: "/tmp/ws" },
  );
  assert.deepEqual(sameCurrency.resource.cost, { amount: 0.3, currency: "USD" });
  assert.deepEqual(sameCurrency.resource.costs, [{ amount: 0.3, currency: "USD" }]);
  const mixed = projectWorkspaceOutcomes(
    [make("s1", "USD", 0.1, T1), make("s2", "USD", 0.2, T2), make("s3", "EUR", 0.5, T3)],
    { cwd: "/tmp/ws" },
  );
  assert.equal(mixed.resource.cost, null);
  assert.deepEqual(mixed.resource.costs, [
    { amount: 0.5, currency: "EUR" },
    { amount: 0.3, currency: "USD" },
  ]);
});

test("annotateOutcomeFreshness classifies ok/missing/modified without touching pathless outcomes", () => {
  const record = session({
    turns: [
      {
        id: "turn-1",
        at: T1,
        blocks: [
          tool({
            id: "edit-doc",
            toolKind: "edit",
            diffs: [{ path: "docs/a.md", oldText: "", newText: "# A\n" }],
          }),
          tool({
            id: "edit-rule",
            toolKind: "edit",
            diffs: [{ path: "constraints/r.md", oldText: "old\n", newText: "rule\n" }],
          }),
          tool({
            id: "verify",
            name: "运行测试",
            toolKind: "execute",
            argsSummary: "node --test",
            rawInputText: '{"command":"node --test"}',
            resultSummary: "9 pass",
          }),
        ],
      },
    ],
  });
  const base = projectSessionOutcomes(record);
  const doc = base.outcomes.find((o) => o.kind === "document");
  const rule = base.outcomes.find((o) => o.kind === "rule_change");
  const verify = base.outcomes.find((o) => o.kind === "verification");

  const okProj = annotateOutcomeFreshness(base, (rel) =>
    rel === "docs/a.md"
      ? { exists: true, mtimeMs: 10, text: "# A\n" }
      : { exists: true, mtimeMs: 10, text: "rule\n" },
  "2026-12-25T05:00:00.000Z");
  assert.equal(okProj.outcomes.find((o) => o.id === doc.id).freshness.state, "ok");
  assert.equal(okProj.outcomes.find((o) => o.id === doc.id).freshness.checkedAt, "2026-12-25T05:00:00.000Z");
  assert.equal(okProj.outcomes.find((o) => o.id === rule.id).freshness.state, "ok");

  const missingProj = annotateOutcomeFreshness(base, (rel) =>
    rel === "docs/a.md" ? { exists: false } : { exists: true, mtimeMs: 10, text: "rule\n" },
  );
  assert.equal(missingProj.outcomes.find((o) => o.id === doc.id).freshness.state, "missing");

  const modifiedProj = annotateOutcomeFreshness(base, (rel) =>
    rel === "docs/a.md"
      ? { exists: true, mtimeMs: 10, text: "# A 外部改\n" }
      : { exists: true, mtimeMs: Date.parse(T1) + 60_000, text: "rule 外部改\n" },
  );
  assert.equal(modifiedProj.outcomes.find((o) => o.id === doc.id).freshness.state, "modified");
  assert.equal(modifiedProj.outcomes.find((o) => o.id === doc.id).freshness.reason, "文件内容与最近记录不一致");
  assert.equal(modifiedProj.outcomes.find((o) => o.id === rule.id).freshness.state, "modified");
  assert.equal(modifiedProj.outcomes.find((o) => o.id === verify.id).freshness, undefined);
});
