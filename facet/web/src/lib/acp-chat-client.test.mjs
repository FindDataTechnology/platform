// ── ACP chat browser client: SSE frame parsing + stream wrapper ─────────────
//
// Run: node --test facet/web/src/lib/acp-chat-client.test.mjs

import assert from "node:assert/strict";
import { test } from "node:test";
import {
  buildOutcomeContinuePrompt,
  buildOutcomesDigest,
  buildRuleReviewLedger,
  contextUsageLevel,
  contextUsagePercent,
  createAcpSession,
  findAcpConfigOption,
  formatOutcomeCosts,
  parseSseBuffer,
  streamAcpTurn,
  updateAcpSessionConfig,
  updateAcpSessionContext,
} from "./acp-chat-client.ts";

// 账本时间以本地时区渲染（outcomeDigestTime 用 getFullYear/getHours），CI 跑 UTC、
// 本机跑 Asia/Shanghai：断言按同一本地格式化推导，避免时区写死导致快照假红。
function localStamp(iso) {
  const d = new Date(iso);
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

test("parseSseBuffer splits frames across arbitrary chunk boundaries", () => {
  const first = 'event: delta\ndata: {"text":"你';
  const second = '好","blockId":"text-1"}\n\nevent: tool\ndata: {"block":{"id":"call-1","ok":true}}\n\n';
  const a = parseSseBuffer(first);
  assert.equal(a.events.length, 0);
  assert.equal(a.rest, first);
  const b = parseSseBuffer(a.rest + second);
  assert.deepEqual(b.events, [
    { event: "delta", data: { text: "你好", blockId: "text-1" } },
    { event: "tool", data: { block: { id: "call-1", ok: true } } },
  ]);
  assert.equal(b.rest, "");
});

test("parseSseBuffer tolerates CRLF, multi-line data, non-JSON data and flush mode", () => {
  const body = 'event: done\r\ndata: {"status":"done"}\r\n\r\nevent: notice\ndata: line1\ndata: line2\n\nevent: tail\ndata: {"x":1}';
  const parsed = parseSseBuffer(body);
  assert.deepEqual(parsed.events, [
    { event: "done", data: { status: "done" } },
    { event: "notice", data: { value: "line1\nline2" } },
  ]);
  assert.equal(parsed.rest, 'event: tail\ndata: {"x":1}');
  const flushed = parseSseBuffer(parsed.rest, true);
  assert.deepEqual(flushed.events, [{ event: "tail", data: { x: 1 } }]);
  assert.equal(flushed.rest, "");
});

test("parseSseBuffer wraps non-object JSON payloads under value", () => {
  const parsed = parseSseBuffer('event: delta\ndata: "raw"\n\nevent: list\ndata: [1,2]\n\n');
  assert.deepEqual(parsed.events, [
    { event: "delta", data: { value: "raw" } },
    { event: "list", data: { value: [1, 2] } },
  ]);
});

test("streamAcpTurn yields parsed SSE events from a chunked response", async () => {
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push({ url, init });
    const encoder = new TextEncoder();
    const chunks = [
      'event: thinking\ndata: {"text":"想","blockId":"thinking-1"}\n\n',
      'event: delta\ndata: {"text":"答案","blockId":"text-1"}\n\nevent: done\ndata: {"status":"done"}\n\n',
    ];
    const stream = new ReadableStream({
      start(controller) {
        for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
        controller.close();
      },
    });
    return new Response(stream, { status: 200, headers: { "content-type": "text/event-stream" } });
  };
  try {
    const events = [];
    for await (const ev of streamAcpTurn("acp-1", "hello", new AbortController().signal)) events.push(ev);
    assert.deepEqual(events, [
      { event: "thinking", data: { text: "想", blockId: "thinking-1" } },
      { event: "delta", data: { text: "答案", blockId: "text-1" } },
      { event: "done", data: { status: "done" } },
    ]);
    assert.equal(calls[0].url, "/api/acp-chat/sessions/acp-1/turn");
    assert.equal(calls[0].init.method, "POST");
    assert.deepEqual(JSON.parse(calls[0].init.body), { text: "hello" });
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("streamAcpTurn surfaces structured HTTP errors", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () =>
    new Response(JSON.stringify({ error: "session is busy", code: "BUSY" }), {
      status: 409,
      headers: { "content-type": "application/json" },
    });
  try {
    await assert.rejects(
      async () => {
        for await (const _event of streamAcpTurn("acp-1", "hi")) {
          /* no events */
        }
      },
      (err) => err.message === "session is busy" && err.status === 409 && err.code === "BUSY",
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});
function sampleOccurrence(overrides = {}) {
  return {
    id: "occ-1",
    sessionId: "acp-a",
    sessionTitle: "阶段七-产出续用",
    turnId: "turn-1",
    turnAt: "2026-12-25T04:00:00.000Z",
    userText: "整理发布方案",
    toolId: "tool-1",
    toolName: "修改文件",
    toolKind: "edit",
    title: "发布方案：产出物优先",
    at: "2026-12-25T04:00:00.000Z",
    order: 0,
    turnIndex: 0,
    kind: "document",
    status: "produced",
    changeSummary: "文档 docs/release-plan.md · +4 -1 行",
    evidence: "diff +4 -1 行",
    path: "docs/release-plan.md",
    ...overrides,
  };
}

function sampleOutcome(overrides = {}) {
  const occurrence = overrides.occurrences ?? [sampleOccurrence(overrides.occurrenceOverrides ?? {})];
  return {
    id: "document:docs/release-plan.md",
    kind: "document",
    artifactKey: "docs/release-plan.md",
    title: "发布方案：产出物优先",
    path: "docs/release-plan.md",
    summary: "文档 docs/release-plan.md · +4 -1 行",
    status: "produced",
    latestAt: "2026-12-25T04:00:00.000Z",
    firstAt: "2026-12-25T04:00:00.000Z",
    occurrences: occurrence,
    cost: { durationMs: 1200, toolCalls: 1 },
    ...overrides,
  };
}

test("buildOutcomeContinuePrompt covers document, rule, verification and memory context", () => {
  const docPrompt = buildOutcomeContinuePrompt(sampleOutcome());
  assert.match(docPrompt, /类型：文档/);
  assert.match(docPrompt, /标题：发布方案：产出物优先/);
  assert.match(docPrompt, /路径：docs\/release-plan\.md/);
  assert.match(docPrompt, /最近变更：文档 docs\/release-plan\.md · \+4 -1 行/);
  assert.match(docPrompt, /来源：阶段七-产出续用（turn-1）/);
  assert.match(docPrompt, /我要继续做的下一步：$/);
  assert.equal(docPrompt.includes("规则变更需人工确认"), false);

  const rulePrompt = buildOutcomeContinuePrompt(
    sampleOutcome({
      kind: "rule_change",
      status: "pending_confirmation",
      occurrenceOverrides: { kind: "rule_change", status: "pending_confirmation", path: "constraints/outcomes.md" },
    }),
  );
  assert.match(rulePrompt, /类型：规则变更/);
  assert.match(rulePrompt, /当前状态：待确认/);
  assert.match(rulePrompt, /规则变更需人工确认后才能生效，不要假设已经生效/);

  const verifyPrompt = buildOutcomeContinuePrompt(
    sampleOutcome({
      kind: "verification",
      status: "verified",
      path: undefined,
      occurrenceOverrides: {
        kind: "verification",
        status: "verified",
        command: "node verify.mjs",
        resultSummary: "pass 1",
      },
    }),
  );
  assert.match(verifyPrompt, /类型：验证/);
  assert.match(verifyPrompt, /验证命令：node verify\.mjs/);
  assert.match(verifyPrompt, /上次结果：pass 1/);

  const memoryPrompt = buildOutcomeContinuePrompt(
    sampleOutcome({
      kind: "memory",
      status: "recorded",
      path: undefined,
      memoryContent: "用户偏好产出物优先",
      memoryContentTruncated: true,
      occurrenceOverrides: { kind: "memory", status: "recorded", path: undefined },
    }),
  );
  assert.match(memoryPrompt, /类型：记忆/);
  assert.match(memoryPrompt, /记忆内容摘录：用户偏好产出物优先（已截断）/);
});

test("buildOutcomesDigest summarizes scope, resource, group statuses and details", () => {
  const data = {
    scope: "workspace",
    sessionId: null,
    cwd: "/tmp/ws",
    outcomes: [
      sampleOutcome(),
      sampleOutcome({
        id: "rule_change:constraints/outcomes.md",
        kind: "rule_change",
        artifactKey: "constraints/outcomes.md",
        title: "规则变更：outcomes-first.md",
        path: "constraints/outcomes.md",
        status: "pending_confirmation",
        summary: "规则变更 constraints/outcomes.md · +2 -1 行",
        occurrences: [
          sampleOccurrence({
            kind: "rule_change",
            status: "pending_confirmation",
            path: "constraints/outcomes.md",
            changeSummary: "规则变更 constraints/outcomes.md · +2 -1 行",
          }),
        ],
      }),
      sampleOutcome({
        id: "verification:verify",
        kind: "verification",
        artifactKey: "verify:node-verify",
        title: "验证：node verify.mjs",
        status: "verified",
        summary: "验证通过 · node verify.mjs",
        occurrences: [sampleOccurrence({ kind: "verification", status: "verified", command: "node verify.mjs" })],
      }),
      sampleOutcome({
        id: "memory:profile",
        kind: "memory",
        artifactKey: "memory:profile",
        title: "记忆：profile.md",
        path: "memory/profile.md",
        status: "recorded",
        summary: "写入记忆 · profile.md",
        memoryContent: "用户偏好产出物优先",
        occurrences: [sampleOccurrence({ kind: "memory", status: "recorded", path: "memory/profile.md" })],
      }),
      sampleOutcome({
        id: "code:src/app.ts",
        kind: "code",
        artifactKey: "src/app.ts",
        title: "app.ts",
        path: "src/app.ts",
        occurrences: [sampleOccurrence({ kind: "code", path: "src/app.ts" })],
      }),
      sampleOutcome({
        id: "asset:assets/pic.png",
        kind: "asset",
        artifactKey: "assets/pic.png",
        title: "pic.png",
        path: "assets/pic.png",
        occurrences: [sampleOccurrence({ kind: "asset", path: "assets/pic.png" })],
      }),
    ],
    resource: {
      turnCount: 3,
      toolCallCount: 4,
      durationMs: 6000,
      tokens: { input: 1000, output: 1500, total: 2500 },
      cost: null,
      sessionCount: 2,
    },
    generatedAt: "2026-12-25T04:30:00.000Z",
  };
  const digest = buildOutcomesDigest(data);
  assert.match(digest, /^# 对话产出简报（持续工作）/);
  assert.match(digest, /工作目录：\/tmp\/ws/);
  assert.match(digest, /资源：2 会话 · 3 回合 · 4 次工具调用 · 耗时 6\.0 秒 · Token 2,500 · 成本 未记录/);
  assert.match(digest, /## 高价值产出（4）/);
  assert.match(digest, /### 文档（1）/);
  assert.match(digest, /- \[已产出\] 发布方案：产出物优先 · docs\/release-plan\.md/);
  assert.match(digest, /### 规则变更（1）/);
  assert.match(digest, /- \[待确认\] 规则变更：outcomes-first\.md/);
  assert.match(digest, /规则状态区分审阅与发布：仅「已发布（生效中）」表示已进入规则发布\/RBAC 生效链；「已确认（待发布）」尚未发布或生效/);
  assert.match(digest, /### 验证（1）/);
  assert.match(digest, /命令：node verify\.mjs/);
  assert.match(digest, /### 记忆（1）/);
  assert.match(digest, /内容：用户偏好产出物优先/);
  assert.match(digest, /## 实现细节（2）/);
  assert.match(digest, /- 代码 1 项、资产 1 项（默认折叠/);
  assert.equal(digest.includes("### 代码"), false);
  assert.equal(digest.includes("### 资产"), false);

  const sessionDigest = buildOutcomesDigest({ ...data, scope: "session", outcomes: [sampleOutcome()] });
  assert.match(sessionDigest, /# 对话产出简报（本次对话）/);
  assert.match(sessionDigest, /## 实现细节（0）\n- 无/);
});


test("buildOutcomeContinuePrompt packs bounded diff, output, memory and evolution history", () => {
  const rulePrompt = buildOutcomeContinuePrompt(
    sampleOutcome({
      kind: "rule_change",
      status: "pending_confirmation",
      summary: "规则变更 constraints/outcomes.md · +2 -1 行",
      diff: { path: "constraints/outcomes.md", oldText: "旧规则", newText: `新规则 ${"X".repeat(900)}`, truncated: false },
      occurrences: [
        sampleOccurrence({
          kind: "rule_change",
          status: "pending_confirmation",
          path: "constraints/outcomes.md",
          changeSummary: "规则变更 constraints/outcomes.md · +2 -1 行",
        }),
        sampleOccurrence({
          id: "occ-2",
          sessionTitle: "更早的会话",
          turnId: "turn-0",
          at: "2026-12-24T04:00:00.000Z",
          changeSummary: "首次写入规则",
        }),
        sampleOccurrence({ id: "occ-3", sessionTitle: "第三次会话", turnId: "turn-9" }),
      ],
    }),
  );
  assert.match(rulePrompt, /最新 diff 摘录：/);
  assert.match(rulePrompt, /旧：旧规则/);
  assert.match(rulePrompt, /新：新规则 X{20,}…（已截断）/);
  assert.match(rulePrompt, /历史演进：共 3 次出现/);
  assert.match(rulePrompt, /更早的会话（turn-0）/);

  const verifyPrompt = buildOutcomeContinuePrompt(
    sampleOutcome({
      kind: "verification",
      status: "failed",
      path: undefined,
      occurrenceOverrides: {
        kind: "verification",
        status: "failed",
        command: "node verify.mjs",
        resultSummary: "fail 1",
        output: `FAIL ${"y".repeat(700)}`,
        outputTruncated: false,
      },
    }),
  );
  assert.match(verifyPrompt, /上次输出摘录：FAIL y{20,}…（已截断）/);

  const longMemory = "记".repeat(1500);
  const memoryPrompt = buildOutcomeContinuePrompt(
    sampleOutcome({
      kind: "memory",
      status: "recorded",
      path: undefined,
      memoryContent: longMemory,
      memoryContentTruncated: false,
      occurrenceOverrides: { kind: "memory", status: "recorded", path: undefined },
    }),
  );
  assert.match(memoryPrompt, new RegExp(`记忆内容摘录：${"记".repeat(1200)}…（已截断）`));
});

test("buildRuleReviewLedger groups rules, carries notes and never claims effective", () => {
  const pending = sampleOutcome({
    id: "rule_change:constraints/a.md",
    kind: "rule_change",
    title: "规则变更：a.md",
    path: "constraints/a.md",
    status: "pending_confirmation",
    summary: "规则变更 constraints/a.md · +1 -1 行",
  });
  const confirmed = sampleOutcome({
    id: "rule_change:constraints/b.md",
    kind: "rule_change",
    title: "规则变更：b.md",
    path: "constraints/b.md",
    status: "confirmed",
    summary: "规则变更 constraints/b.md · +2 -0 行",
    occurrences: [
      sampleOccurrence({
        id: "occ-confirmed",
        sessionTitle: "持续工作会话",
        turnId: "turn-confirm",
        kind: "rule_change",
        status: "confirmed",
        path: "constraints/b.md",
      }),
    ],
    review: {
      occurrenceId: "occ-confirmed",
      decision: "confirm",
      actor: "reviewer@local",
      at: "2026-12-25T05:00:00.000Z",
      note: "与发布清单一致",
    },
  });
  const rejected = sampleOutcome({
    id: "rule:constraints/c.md",
    kind: "rule",
    title: "规则：c.md",
    path: "constraints/c.md",
    status: "rejected",
    occurrences: [sampleOccurrence({ id: "occ-rejected", kind: "rule", status: "rejected", path: "constraints/c.md" })],
    review: {
      occurrenceId: "occ-rejected",
      decision: "reject",
      actor: "reviewer@local",
      at: "2026-12-25T05:10:00.000Z",
    },
  });
  const ledger = buildRuleReviewLedger([confirmed, pending, rejected, sampleOutcome()], {
    scopeLabel: "持续工作",
    cwd: "/tmp/ws",
    generatedAt: "2026-12-25T05:20:00.000Z",
  });
  assert.match(ledger, /^# 规则审阅记录（持续工作）/);
  assert.match(ledger, /已发布（生效中）表示规则已进入发布生效链/);
  assert.match(ledger, /共 3 项规则产出：已发布（生效中） 0 · 待确认 1 · 已确认（待发布，未生效） 1 · 已驳回 1/);
  assert.match(ledger, /## 已发布（生效中）（0）\n（无）/);
  assert.match(ledger, /## 待确认（1）[\s\S]*规则变更：a\.md · constraints\/a\.md/);
  assert.match(ledger, /## 已确认（待发布，未生效）（1）/);
  assert.ok(ledger.includes(`审阅：已确认（待发布，未生效） · reviewer@local · ${localStamp("2026-12-25T05:00:00.000Z")} · 备注：与发布清单一致`), ledger);
  assert.match(ledger, /## 已驳回（1）[\s\S]*审阅：已驳回 · reviewer@local/);
  assert.match(ledger, /occurrence occ-confirmed/);
  assert.equal(ledger.includes("已生效\n"), false);
});

test("formatOutcomeCosts and digest keep currencies separate and mark confirmed as pending publish", () => {
  assert.equal(formatOutcomeCosts({ cost: null }), "未记录");
  assert.equal(formatOutcomeCosts({ cost: { amount: 0.3, currency: "USD" } }), "$0.3");
  assert.equal(
    formatOutcomeCosts({
      cost: null,
      costs: [
        { amount: 0.5, currency: "EUR" },
        { amount: 0.3, currency: "USD" },
      ],
    }),
    "0.5 EUR + $0.3",
  );
  const confirmedRule = sampleOutcome({
    id: "rule_change:constraints/outcomes.md",
    kind: "rule_change",
    artifactKey: "constraints/outcomes.md",
    title: "规则变更：outcomes-first.md",
    path: "constraints/outcomes.md",
    status: "confirmed",
    summary: "规则变更 constraints/outcomes.md · +2 -1 行",
    occurrences: [
      sampleOccurrence({ kind: "rule_change", status: "confirmed", path: "constraints/outcomes.md" }),
    ],
  });
  const digest = buildOutcomesDigest({
    scope: "workspace",
    sessionId: null,
    cwd: "/tmp/ws",
    outcomes: [confirmedRule],
    resource: {
      turnCount: 2,
      toolCallCount: 3,
      durationMs: 5000,
      tokens: { input: 100, output: 200, total: 300 },
      cost: null,
      costs: [
        { amount: 0.5, currency: "EUR" },
        { amount: 0.3, currency: "USD" },
      ],
      sessionCount: 2,
    },
    generatedAt: "2026-12-25T05:20:00.000Z",
  });
  assert.match(digest, /成本 0\.5 EUR \+ \$0\.3/);
  assert.match(digest, /- \[已确认（待发布）\] 规则变更：outcomes-first\.md/);
});

test("published rules: ledger groups them separately with publication info and digest marks them 已发布（生效中）", () => {
  const published = sampleOutcome({
    id: "rule:constraints/rbac.md",
    kind: "rule",
    artifactKey: "constraints/rbac.md",
    title: "规则：rbac.md",
    path: "constraints/rbac.md",
    status: "confirmed",
    summary: "规则 constraints/rbac.md · +8 -0 行",
    occurrences: [
      sampleOccurrence({
        id: "occ-pub",
        kind: "rule",
        status: "confirmed",
        path: "constraints/rbac.md",
        diff: { path: "constraints/rbac.md", oldText: "", newText: "# 规则\n```json facet-rbac\n{}\n```\n" },
      }),
    ],
    review: {
      occurrenceId: "occ-pub",
      decision: "confirm",
      actor: "reviewer@local",
      at: "2026-12-25T05:30:00.000Z",
      note: "确认发布",
    },
    publication: {
      publicationId: "rulepub-abc123def456",
      status: "active",
      publishedAt: "2026-12-25T05:31:00.000Z",
      publishedBy: "owner@local",
      occurrenceId: "occ-pub",
      sameOccurrence: true,
      contentHash: "hash-abc",
      rbacPolicies: [
        {
          directiveId: "deny-exec",
          policyId: "rulepub:rulepub-abc123def456:deny-exec",
          principal: { kind: "agent", id: "acp-chat" },
          resource: "api:acp-chat/exec",
          actions: ["create"],
          effect: "deny",
          mode: "enforce",
        },
      ],
    },
  });
  const pending = sampleOutcome({
    id: "rule_change:constraints/pending.md",
    kind: "rule_change",
    artifactKey: "constraints/pending.md",
    title: "规则变更：pending.md",
    path: "constraints/pending.md",
    status: "pending_confirmation",
    occurrences: [sampleOccurrence({ id: "occ-pending", kind: "rule_change", status: "pending_confirmation", path: "constraints/pending.md" })],
  });
  const ledger = buildRuleReviewLedger([published, pending], {
    scopeLabel: "持续工作",
    cwd: "/tmp/ws",
    generatedAt: "2026-12-25T05:40:00.000Z",
  });
  assert.match(ledger, /共 2 项规则产出：已发布（生效中） 1 · 待确认 1 · 已确认（待发布，未生效） 0 · 已驳回 0/);
  assert.match(ledger, /## 已发布（生效中）（1）[\s\S]*规则：rbac\.md · constraints\/rbac\.md/);
  assert.ok(ledger.includes(`发布：已发布（生效中） · owner@local · ${localStamp("2026-12-25T05:31:00.000Z")} · 1 条 RBAC 策略`), ledger);
  assert.match(ledger, /RBAC 策略：rulepub:rulepub-abc123def456:deny-exec（deny\/enforce）/);
  assert.match(ledger, /审阅：已确认并发布 · reviewer@local/);
  assert.match(ledger, /## 待确认（1）[\s\S]*规则变更：pending\.md/);
  assert.equal(ledger.includes("已确认（待发布，未生效）（1）"), false);

  const prompt = buildOutcomeContinuePrompt(published);
  assert.match(prompt, /- 当前状态：已发布（生效中）/);
  assert.match(prompt, /- 发布记录：已发布（生效中） · owner@local · .* · 1 条 RBAC 策略/);
  assert.match(prompt, /该规则已发布生效，后续同工作目录回合会自动携带/);
  assert.equal(prompt.includes("规则变更需人工确认后才能生效"), false);

  const pendingPrompt = buildOutcomeContinuePrompt(pending);
  assert.match(pendingPrompt, /- 当前状态：待确认/);
  assert.match(pendingPrompt, /规则变更需人工确认后才能生效/);

  const digest = buildOutcomesDigest({
    scope: "workspace",
    sessionId: null,
    cwd: "/tmp/ws",
    outcomes: [published],
    resource: {
      turnCount: 1,
      toolCallCount: 1,
      durationMs: 100,
      tokens: { input: null, output: null, total: null },
      cost: null,
      sessionCount: 1,
    },
    generatedAt: "2026-12-25T05:40:00.000Z",
  });
  assert.match(digest, /- \[已发布（生效中）\] 规则：rbac\.md/);
  assert.match(digest, /发布：已发布（生效中） · owner@local · .* · 1 条 RBAC 策略/);
  assert.match(digest, /仅「已发布（生效中）」表示已进入规则发布\/RBAC 生效链/);
  // 上一版本仍生效但最新改动待确认：账本不应把它算作已发布（生效中）。
  const stalePub = {
    ...pending,
    publication: { ...published.publication, sameOccurrence: false },
  };
  const staleLedger = buildRuleReviewLedger([stalePub], { scopeLabel: "本次对话" });
  assert.match(staleLedger, /共 1 项规则产出：已发布（生效中） 0 · 待确认 1/);
  assert.match(staleLedger, /发布：上一版本生效中 · owner@local/);
});

test("findAcpConfigOption resolves ACP-reported model and thought_level options without fabrication", () => {
  const options = [
    { id: "model", name: "Model", category: "model", currentValue: "sonnet", options: [{ value: "sonnet", name: "Sonnet" }, { value: "opus", name: "Opus" }] },
    { id: "reasoning_effort", name: "Reasoning effort", category: "thought_level", currentValue: "high", options: [{ value: "low", name: "Low" }, { value: "high", name: "High" }] },
  ];
  assert.equal(findAcpConfigOption(options, "model")?.currentValue, "sonnet");
  assert.equal(findAcpConfigOption(options, "thought_level")?.id, "reasoning_effort");
  assert.equal(findAcpConfigOption(options, "reasoning_effort")?.options.length, 2);
  assert.equal(findAcpConfigOption([], "model"), null);
  assert.equal(findAcpConfigOption(null, "thought_level"), null);
});

test("contextUsagePercent/contextUsageLevel report thresholds and reject missing values", () => {
  assert.equal(contextUsagePercent({ used: 7400, size: 10000 }), 74);
  assert.equal(contextUsageLevel({ used: 7400, size: 10000 }), "normal");
  assert.equal(contextUsagePercent({ used: 7500, size: 10000 }), 75);
  assert.equal(contextUsageLevel({ used: 7500, size: 10000 }), "warn");
  assert.equal(contextUsagePercent({ used: 9000, size: 10000 }), 90);
  assert.equal(contextUsageLevel({ used: 9000, size: 10000 }), "danger");
  assert.equal(contextUsagePercent({ used: 12000, size: 10000 }), 100);
  assert.equal(contextUsagePercent(null), null);
  assert.equal(contextUsageLevel({ used: null, size: 10000 }), null);
  assert.equal(contextUsagePercent({ used: 10, size: 0 }), null);
});

test("updateAcpSessionConfig/updateAcpSessionContext POST to session routes", async () => {
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), method: init?.method, body: init?.body });
    const isConfig = String(url).endsWith("/config");
    return new Response(
      JSON.stringify(
        isConfig
          ? { id: "s 1", model: "opus", effort: "high", configOptions: [], agentInfo: null, modes: null }
          : { id: "s 1", contextControls: { injectPublishedRules: false } },
      ),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  };
  try {
    const config = await updateAcpSessionConfig("s 1", { configId: "model", value: "opus" });
    assert.equal(config.model, "opus");
    assert.equal(calls[0].url, "/api/acp-chat/sessions/s%201/config");
    assert.equal(calls[0].method, "POST");
    assert.deepEqual(JSON.parse(calls[0].body), { configId: "model", value: "opus" });

    const context = await updateAcpSessionContext("s 1", { injectPublishedRules: false });
    assert.equal(context.contextControls.injectPublishedRules, false);
    assert.equal(calls[1].url, "/api/acp-chat/sessions/s%201/context");
    assert.deepEqual(JSON.parse(calls[1].body), { injectPublishedRules: false });
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("createAcpSession posts abilityRefs and preserves ability summary fields", async () => {
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), method: init?.method, body: init?.body });
    return new Response(
      JSON.stringify({
        id: "acp-1",
        harness: "doubao-acp",
        cwd: "/repo",
        title: "新对话",
        createdAt: "2026-12-29T00:00:00.000Z",
        updatedAt: "2026-12-29T00:00:00.000Z",
        turnCount: 0,
        running: false,
        abilityRefs: [{ id: "legal-research", range: "*", channel: null }],
        packId: null,
        abilityMount: {
          mountId: "m-1",
          digest: "abc",
          abilities: [{ id: "legal-research", version: "1.1.0", digest: "def" }],
        },
      }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  };
  try {
    const session = await createAcpSession({
      harness: "doubao-acp",
      cwd: "/repo",
      abilityRefs: [{ id: "legal-research" }],
    });
    assert.equal(calls[0].url, "/api/acp-chat/sessions");
    assert.equal(calls[0].method, "POST");
    assert.deepEqual(JSON.parse(calls[0].body), {
      harness: "doubao-acp",
      cwd: "/repo",
      abilityRefs: [{ id: "legal-research" }],
    });
    assert.deepEqual(session.abilityRefs, [{ id: "legal-research", range: "*", channel: null }]);
    assert.equal(session.abilityMount.abilities[0].version, "1.1.0");
  } finally {
    globalThis.fetch = originalFetch;
  }
});
