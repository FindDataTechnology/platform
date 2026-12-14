// facet-acp-conversation-surface 1.1 — conversation-model acceptance.
//
// Judged by execution, not by eyeballing:
//   • sessionEventsToBlocks over the REAL session.v4.jsonl shape (the 503-retry
//     session below is copied verbatim from this machine's
//     ~/.facet/chat/dsh/sessions/…/main/session.v4.jsonl): the human prompt
//     renders as text, the retried attempts and lifecycle events do not, the
//     turn error surfaces once, and a tool-less turn produces NO toolTrail.
//   • tool/call + tool/result pairs render one collapsible trail carrying
//     name/argsSummary/status/durationMs; the same call arriving through both
//     assistant/message content and the tool/call event stays ONE block.
//   • tool-workflow/* nested records attach parentId (tree), not a flat list.
//   • unknown event/content types are surfaced as kind "unknown", never dropped.
//   • mergeStreamChunk appends deltas into the SAME block object across ≥2
//     incremental merges (programmatic proof of streaming; block growth is
//     bounded by blocks, not by chunk count).
//
// Run: node --test facet/web/src/conversation-model.test.mjs

import assert from "node:assert/strict";
import { test } from "node:test";

const { sessionEventsToBlocks, mergeStreamChunk } = await import("./conversation-model.ts");

// Verbatim lines from a real session.v4.jsonl (dsh 0.1.1-rc.2, this machine):
// one successful-looking user prompt whose every model attempt 503'd.
const REAL_LINES = [
  '{"type":"session","version":4,"id":"main","createdAt":1796902189676,"cwd":"/Users/chengsishi/.facet/chat/workspace","isSeeded":false,"delegationDepth":0}',
  '{"type":"turn/start","seq":1,"time":1796902189682,"data":{"turn":1}}',
  '{"type":"agent/inbox/spliced","seq":2,"time":1796902189682,"data":{"target":"next-turn","start":0,"removedCount":1,"inserted":[]}}',
  '{"type":"step/start","seq":3,"time":1796902189717,"data":{"turn":1,"step":1}}',
  '{"type":"user/message","seq":5,"time":1796902189719,"data":{"content":[{"type":"text","text":"Reply exactly PLAIN_OK"}],"source":{"kind":"user"},"role":"user","id":"d59d6f13-4eaf-4f33-bd0f-3fa598abf12f"},"surfaceOp":"append"}',
  '{"type":"session/title","seq":9,"time":1796902189721,"data":{"title":"Reply exactly PLAIN_OK","messageSeqs":[5],"source":{"kind":"fallback"}}}',
  '{"type":"assistant/attempt","seq":10,"time":1796902190511,"data":{"turn":1,"step":1,"stream":[{"type":"chunk","time":1796902190510,"chunk":{"type":"finish","reason":{"kind":"error","failure":{"message":"Service temporarily unavailable","code":"SERVER","status":503,"requestId":"191cfd77-3e34-4ec5-897b-80bcc93d5208"}}}}]}}',
  '{"type":"assistant/attempt","seq":25,"time":1796902209305,"data":{"turn":1,"step":1,"stream":[{"type":"chunk","time":1796902209305,"chunk":{"type":"finish","reason":{"kind":"error","failure":{"message":"Service temporarily unavailable","code":"SERVER","status":503,"requestId":"09a9225c-5df8-4d9a-a864-19c52d0b55fc"}}}}]}}',
  '{"type":"step/end","seq":26,"time":1796902209307,"data":{"turn":1,"step":1}}',
  '{"type":"turn/end","seq":27,"time":1796902209307,"data":{"turn":1,"reason":{"kind":"error","error":{"message":"Service temporarily unavailable","code":"SERVER","status":503,"requestId":"09a9225c-5df8-4d9a-a864-19c52d0b55fc"}}}}',
  '{"type":"session/end-seed","seq":28,"time":1796902236285,"data":{}}',
];

const realEvents = REAL_LINES.map((line) => JSON.parse(line));
const T0 = 1797000000000;
const ev = (type, seq, data, dt = 0) => ({ type, seq, time: T0 + dt, data });

test("real 503-retry session: prompt renders, retries are silent, error surfaces once, no empty toolTrail", () => {
  const blocks = sessionEventsToBlocks(realEvents);

  const texts = blocks.filter((b) => b.kind === "text");
  assert.equal(texts.length, 1);
  assert.equal(texts[0].role, "user");
  assert.equal(texts[0].text, "Reply exactly PLAIN_OK");

  // Negative: a turn with zero tool calls produces zero toolTrail blocks.
  assert.equal(blocks.filter((b) => b.kind === "toolTrail").length, 0);

  // assistant/attempt (retried, no surface message) is not drawn; the turn's
  // own error is what the reader sees — exactly once.
  const errors = blocks.filter((b) => b.kind === "error");
  assert.equal(errors.length, 1);
  assert.match(errors[0].message, /Service temporarily unavailable/);

  // Every known lifecycle event is accounted for: nothing fell into "unknown".
  assert.equal(blocks.filter((b) => b.kind === "unknown").length, 0);
});

test("tool call pair: one collapsible trail with name/argsSummary/status/durationMs", () => {
  const assistant = {
    type: "assistant/message",
    seq: 4,
    time: T0 + 100,
    data: {
      turn: 1,
      step: 1,
      message: {
        role: "assistant",
        id: "msg-1",
        content: [
          { type: "reasoning", text: "先看测试。" },
          { type: "text", text: "跑一下测试。" },
          { type: "tool-call", id: "call-1", name: "bash", arguments: '{"command":"node --test"}' },
        ],
        source: { kind: "model", provider: "deepseek-official", model: "deepseek-v4-pro" },
      },
      stream: [],
    },
  };
  const events = [
    ev("turn/start", 1, { turn: 1 }),
    ev("step/start", 2, { turn: 1, step: 1 }),
    ev("user/message", 3, { content: [{ type: "text", text: "跑测试" }], source: { kind: "user" }, role: "user", id: "u1" }),
    assistant,
    ev("tool/call", 5, { turn: 1, step: 1, callId: "call-1", name: "bash", arguments: '{"command":"node --test"}' }, 200),
    ev(
      "tool/result",
      6,
      {
        turn: 1,
        step: 1,
        message: {
          role: "tool",
          id: "r1",
          content: [{ type: "text", text: "tests passed" }],
          source: { kind: "tool", callId: "call-1" },
          toolCallId: "call-1",
        },
      },
      700,
    ),
    ev("turn/end", 7, { turn: 1, reason: { kind: "completed" } }, 800),
  ];

  const blocks = sessionEventsToBlocks(events);
  const trails = blocks.filter((b) => b.kind === "toolTrail");
  // The same call appears in assistant/message content AND as tool/call; it is
  // still one trail, not two.
  assert.equal(trails.length, 1);
  assert.equal(trails[0].name, "bash");
  assert.equal(trails[0].argsSummary, "node --test");
  assert.equal(trails[0].status, "ok");
  assert.equal(trails[0].durationMs, 500);
  assert.equal(trails[0].resultSummary, "tests passed");

  // thinking and text render as separate kinds (分区，不混进 tool trail).
  assert.deepEqual(
    blocks.filter((b) => b.kind === "thinking").map((b) => b.text),
    ["先看测试。"],
  );
  assert.deepEqual(
    blocks.filter((b) => b.kind === "text" && b.role === "assistant").map((b) => b.text),
    ["跑一下测试。"],
  );
  assert.equal(blocks.filter((b) => b.kind === "error").length, 0);
});

test("failed tool result settles the same trail as error", () => {
  const events = [
    ev("turn/start", 1, { turn: 1 }),
    ev("step/start", 2, { turn: 1, step: 1 }),
    ev("tool/call", 3, { turn: 1, step: 1, callId: "call-e", name: "bash", arguments: '{"command":"false"}' }, 10),
    ev(
      "tool/result",
      4,
      {
        turn: 1,
        step: 1,
        message: {
          role: "tool",
          id: "r-e",
          content: [{ type: "text", text: "exit code 1" }],
          source: { kind: "tool", callId: "call-e" },
          toolCallId: "call-e",
          isError: true,
        },
        error: { name: "ToolError", code: "EXIT_1" },
      },
      60,
    ),
  ];
  const trails = sessionEventsToBlocks(events).filter((b) => b.kind === "toolTrail");
  assert.equal(trails.length, 1);
  assert.equal(trails[0].status, "error");
  assert.equal(trails[0].durationMs, 50);
  assert.equal(trails[0].resultSummary, "exit code 1");
});

test("nested workflow subtasks form a tree through parentId", () => {
  const events = [
    ev("turn/start", 1, { turn: 1 }),
    ev("step/start", 2, { turn: 1, step: 1 }),
    ev("tool/call", 3, { turn: 1, step: 1, callId: "call-wf", name: "workflow", arguments: '{"script":"..."}' }, 0),
    ev("tool-workflow/run-start", 4, { runId: "run-1", name: "delivery-review" }, 10),
    ev("tool-workflow/agent-start", 5, { runId: "run-1", seq: 1, label: "审查订单模块", childId: "child-a" }, 20),
    ev("tool-workflow/agent-start", 6, { runId: "run-1", seq: 2, label: "复核金额", childId: "child-b" }, 30),
    ev("tool-workflow/agent-end", 7, { runId: "run-1", seq: 1, outcome: "completed" }, 120),
    ev("tool-workflow/agent-end", 8, { runId: "run-1", seq: 2, outcome: "failed" }, 150),
    ev("tool-workflow/run-end", 9, { runId: "run-1", stopReason: "completed" }, 160),
    ev(
      "tool/result",
      10,
      {
        turn: 1,
        step: 1,
        message: {
          role: "tool",
          id: "r-wf",
          content: [{ type: "text", text: "workflow done" }],
          source: { kind: "tool", callId: "call-wf" },
          toolCallId: "call-wf",
        },
      },
      200,
    ),
  ];

  const trails = sessionEventsToBlocks(events).filter((b) => b.kind === "toolTrail");
  assert.equal(trails.length, 4); // call + run + 2 members

  const call = trails.find((b) => b.id === "call:call-wf");
  const run = trails.find((b) => b.id === "run:run-1");
  const member1 = trails.find((b) => b.id === "member:run-1:1");
  const member2 = trails.find((b) => b.id === "member:run-1:2");

  // Tree: member → run → the tool call that started it.
  assert.equal(run.parentId, call.id);
  assert.equal(member1.parentId, run.id);
  assert.equal(member2.parentId, run.id);
  assert.equal(call.parentId, undefined);

  assert.equal(run.name, "workflow delivery-review");
  assert.equal(run.status, "ok");
  assert.equal(run.durationMs, 150);
  assert.equal(member1.name, "审查订单模块");
  assert.equal(member1.status, "ok");
  assert.equal(member1.durationMs, 100);
  assert.equal(member2.status, "error");
  assert.equal(member2.durationMs, 120);
  assert.equal(call.status, "ok");
  assert.equal(call.durationMs, 200);
});

test("unknown event and content types surface as kind=unknown, never dropped", () => {
  const events = [
    ev("turn/start", 1, { turn: 1 }),
    // A real dsh event type outside this view's vocabulary.
    ev("compaction/start", 2, { reason: "auto" }),
    // A content block this view cannot draw.
    {
      type: "assistant/message",
      seq: 3,
      time: T0 + 30,
      data: {
        turn: 1,
        step: 1,
        message: {
          role: "assistant",
          id: "msg-u",
          content: [{ type: "image", attachment: { id: "att-1" } }],
          source: { kind: "model", provider: "deepseek-official", model: "deepseek-v4-pro" },
        },
        stream: [],
      },
    },
    // A type no build knows yet.
    ev("future/thing", 4, { payload: 1 }),
  ];

  const unknowns = sessionEventsToBlocks(events).filter((b) => b.kind === "unknown");
  assert.deepEqual(unknowns.map((b) => b.eventType), ["compaction/start", "content:image", "future/thing"]);
  assert.equal(unknowns.length, 3);
});

test("mergeStreamChunk appends into the same text block across incremental chunks", () => {
  const blocks = sessionEventsToBlocks([]);
  const startCount = blocks.length;

  const scope = { turn: 2, step: 1 };
  const seenTexts = [];
  let firstBlock;
  for (const text of ["流式", "增量", "渲染"]) {
    mergeStreamChunk(blocks, { type: "text-delta", index: 0, text }, scope);
    if (firstBlock === undefined) firstBlock = blocks[0];
    seenTexts.push(blocks[0].text);
  }
  // Block-end carries the assembled block; it must not spawn a second block.
  mergeStreamChunk(blocks, { type: "block-end", index: 0, block: { type: "text", text: "流式增量渲染" } }, scope);
  mergeStreamChunk(blocks, { type: "finish", reason: { kind: "stop" } }, scope);

  assert.deepEqual(seenTexts, ["流式", "流式增量", "流式增量渲染"]);
  // ≥2 incremental updates, and the object merged in place is the same block.
  const updates = seenTexts.filter((text, i) => i > 0 && text !== seenTexts[i - 1]).length;
  assert.ok(updates >= 2, `expected ≥2 incremental merges, saw ${updates}`);
  assert.equal(blocks.length, 1);
  assert.ok(blocks.length <= startCount + 2);
  assert.equal(blocks[0], firstBlock);
  assert.equal(blocks[0].kind, "text");
  assert.equal(blocks[0].role, "assistant");
  assert.equal(blocks[0].text, "流式增量渲染");
});

test("mergeStreamChunk: reasoning, streamed tool call, and an error finish stay separate kinds", () => {
  const blocks = [];
  const scope = { turn: 3, step: 1 };

  mergeStreamChunk(blocks, { type: "reasoning-delta", index: 0, text: "想一" }, scope);
  mergeStreamChunk(blocks, { type: "reasoning-delta", index: 0, text: "想" }, scope);
  mergeStreamChunk(
    blocks,
    { type: "tool-call-delta", index: 1, id: "call-s", name: "bash", argumentsDelta: '{"comm' },
    scope,
  );
  mergeStreamChunk(
    blocks,
    { type: "tool-call-delta", index: 1, id: "call-s", name: "bash", argumentsDelta: 'and":"ls"}' },
    scope,
  );
  mergeStreamChunk(blocks, { type: "finish", reason: { kind: "error", failure: { message: "stream broke" } } }, scope);

  assert.equal(blocks.filter((b) => b.kind === "thinking").length, 1);
  assert.equal(blocks.find((b) => b.kind === "thinking").text, "想一想");

  const trails = blocks.filter((b) => b.kind === "toolTrail");
  assert.equal(trails.length, 1);
  assert.equal(trails[0].name, "bash");
  assert.equal(trails[0].argsSummary, "ls");
  assert.equal(trails[0].status, "running");

  const errors = blocks.filter((b) => b.kind === "error");
  assert.equal(errors.length, 1);
  assert.equal(errors[0].message, "stream broke");
});

test("empty log projects to no blocks", () => {
  assert.deepEqual(sessionEventsToBlocks([]), []);
});
