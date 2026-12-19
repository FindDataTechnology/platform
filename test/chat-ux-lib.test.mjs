// chat-ux-lib tests — node --test test/chat-ux-lib.test.mjs
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import {
  mentionTriggerAt,
  filterMentionCandidates,
  dedupeMentions,
  aggregateConversationUsage,
  estimateCost,
} from "../packages/core/src/lib/chat-ux.ts";

describe("mentionTriggerAt", () => {
  test("triggers at word start (beginning of string)", () => {
    assert.equal(mentionTriggerAt("@role", 1), true);
  });

  test("triggers at word start (after whitespace)", () => {
    assert.equal(mentionTriggerAt("hello @role", 7), true);
    assert.equal(mentionTriggerAt("hello  @role", 8), true);
    assert.equal(mentionTriggerAt("\n@role", 2), true);
    assert.equal(mentionTriggerAt("\t@role", 2), true);
  });

  test("does NOT trigger mid-word (a@b)", () => {
    assert.equal(mentionTriggerAt("a@b", 2), false);
    assert.equal(mentionTriggerAt("email@domain.com", 6), false);
  });

  test("does NOT trigger after /", () => {
    assert.equal(mentionTriggerAt("/@role", 2), false);
  });

  test("does NOT trigger when @ not at caret-1", () => {
    assert.equal(mentionTriggerAt("hello", 3), false);
    assert.equal(mentionTriggerAt("@role", 2), false); // caret after @
  });

  test("edge cases", () => {
    assert.equal(mentionTriggerAt("", 0), false);
    assert.equal(mentionTriggerAt("@", 0), false);
    assert.equal(mentionTriggerAt("@", 1), true);
  });
});

describe("filterMentionCandidates", () => {
  const candidates = [
    { kind: "preset", id: "p1", title: "Code Assistant", presetId: "p1" },
    { kind: "member", id: "m1", title: "Data Analyst", presetId: "p2", fleetTitle: "Team A" },
    { kind: "member", id: "m2", title: "Code Reviewer", presetId: "p3", fleetTitle: "Team B" },
  ];

  test("returns all when query empty", () => {
    const result = filterMentionCandidates(candidates, "");
    assert.equal(result.length, 3);
  });

  test("returns all when query whitespace only", () => {
    const result = filterMentionCandidates(candidates, "   ");
    assert.equal(result.length, 3);
  });

  test("filters by title case-insensitive", () => {
    const result = filterMentionCandidates(candidates, "code");
    assert.equal(result.length, 2);
    assert.equal(result[0].title, "Code Assistant");
    assert.equal(result[1].title, "Code Reviewer");
  });

  test("filters by partial match", () => {
    const result = filterMentionCandidates(candidates, "ana");
    assert.equal(result.length, 1);
    assert.equal(result[0].title, "Data Analyst");
  });

  test("returns empty when no match", () => {
    const result = filterMentionCandidates(candidates, "xyz");
    assert.equal(result.length, 0);
  });
});

describe("dedupeMentions", () => {
  const mentions = [
    { kind: "preset", id: "p1", title: "Code Assistant" },
    { kind: "member", id: "m1", title: "Data Analyst" },
    { kind: "preset", id: "p1", title: "Code Assistant (dup)" },
    { kind: "member", id: "m2", title: "Reviewer" },
  ];

  test("keeps first occurrence, marks rest as duplicates", () => {
    const { unique, duplicates } = dedupeMentions(mentions);
    assert.equal(unique.length, 3);
    assert.equal(duplicates.length, 1);
    assert.equal(unique[0].id, "p1");
    assert.equal(unique[1].id, "m1");
    assert.equal(unique[2].id, "m2");
    assert.equal(duplicates[0].id, "p1");
  });

  test("handles empty array", () => {
    const { unique, duplicates } = dedupeMentions([]);
    assert.equal(unique.length, 0);
    assert.equal(duplicates.length, 0);
  });

  test("handles no duplicates", () => {
    const { unique, duplicates } = dedupeMentions([
      { kind: "preset", id: "p1", title: "A" },
      { kind: "member", id: "m1", title: "B" },
    ]);
    assert.equal(unique.length, 2);
    assert.equal(duplicates.length, 0);
  });
});

describe("aggregateConversationUsage", () => {
  test("empty turns returns zeros", () => {
    const result = aggregateConversationUsage([]);
    assert.deepEqual(result.total, { inputTokens: 0, outputTokens: 0 });
    assert.equal(result.reported, 0);
    assert.equal(result.unreported, 0);
    assert.deepEqual(result.byRole, []);
    assert.deepEqual(result.byModel, []);
    assert.deepEqual(result.byHarness, []);
  });

  test("turns without usage counted as unreported", () => {
    const turns = [
      { speaker: { kind: "preset", id: "p1", name: "Assistant" } },
      { speaker: { kind: "member", id: "m1", name: "Analyst" } },
    ];
    const result = aggregateConversationUsage(turns);
    assert.equal(result.reported, 0);
    assert.equal(result.unreported, 2);
    assert.deepEqual(result.total, { inputTokens: 0, outputTokens: 0 });
  });

  test("turns with usageDetail aggregated correctly", () => {
    const turns = [
      {
        speaker: { kind: "preset", id: "p1", name: "Assistant", model: "gpt-4", harness: "dsh" },
        usageDetail: { inputTokens: 100, outputTokens: 50, cacheReadTokens: 10, cacheWriteTokens: 5, reasoningTokens: 20, subagentTokens: 30, steps: 2 },
      },
      {
        speaker: { kind: "member", id: "m1", name: "Analyst", model: "claude-3", harness: "acp" },
        usageDetail: { inputTokens: 200, outputTokens: 100, cacheReadTokens: 20, cacheWriteTokens: 10, reasoningTokens: 0, subagentTokens: null, steps: 1 },
      },
    ];
    const result = aggregateConversationUsage(turns);
    assert.equal(result.reported, 2);
    assert.equal(result.unreported, 0);
    assert.deepEqual(result.total, { inputTokens: 300, outputTokens: 150 });
    assert.equal(result.byRole.length, 2);
    assert.equal(result.byModel.length, 2);
    assert.equal(result.byHarness.length, 2);
  });

  test("turns with legacy usage field work", () => {
    const turns = [
      {
        speaker: { kind: "agent", id: "a1", name: "Agent" },
        usage: { inputTokens: 150, outputTokens: 75 },
      },
    ];
    const result = aggregateConversationUsage(turns);
    assert.equal(result.reported, 1);
    assert.deepEqual(result.total, { inputTokens: 150, outputTokens: 75 });
  });

  test("usageDetail takes precedence over usage", () => {
    const turns = [
      {
        speaker: { kind: "preset", id: "p1", name: "Assistant" },
        usage: { inputTokens: 100, outputTokens: 50 },
        usageDetail: { inputTokens: 200, outputTokens: 100, cacheReadTokens: null, cacheWriteTokens: null, reasoningTokens: null, subagentTokens: null, steps: 1 },
      },
    ];
    const result = aggregateConversationUsage(turns);
    assert.deepEqual(result.total, { inputTokens: 200, outputTokens: 100 });
  });

  test("all-zero usage treated as unreported", () => {
    const turns = [
      {
        speaker: { kind: "preset", id: "p1", name: "Assistant" },
        usageDetail: { inputTokens: 0, outputTokens: 0, cacheReadTokens: null, cacheWriteTokens: null, reasoningTokens: null, subagentTokens: null, steps: 1 },
      },
    ];
    const result = aggregateConversationUsage(turns);
    assert.equal(result.reported, 0);
    assert.equal(result.unreported, 1);
  });

  test("null cacheReadTokens etc. handled (not counted in totals)", () => {
    const turns = [
      {
        speaker: { kind: "preset", id: "p1", name: "Assistant" },
        usageDetail: { inputTokens: 100, outputTokens: 50, cacheReadTokens: null, cacheWriteTokens: null, reasoningTokens: null, subagentTokens: null, steps: 1 },
      },
    ];
    const result = aggregateConversationUsage(turns);
    assert.deepEqual(result.total, { inputTokens: 100, outputTokens: 50 });
  });

  test("byRole aggregates multiple turns from same role", () => {
    const turns = [
      { speaker: { kind: "preset", id: "p1", name: "Assistant" }, usageDetail: { inputTokens: 100, outputTokens: 50, cacheReadTokens: null, cacheWriteTokens: null, reasoningTokens: null, subagentTokens: null, steps: 1 } },
      { speaker: { kind: "preset", id: "p1", name: "Assistant" }, usageDetail: { inputTokens: 200, outputTokens: 100, cacheReadTokens: null, cacheWriteTokens: null, reasoningTokens: null, subagentTokens: null, steps: 1 } },
    ];
    const result = aggregateConversationUsage(turns);
    assert.equal(result.byRole.length, 1);
    assert.equal(result.byRole[0].inputTokens, 300);
    assert.equal(result.byRole[0].outputTokens, 150);
    assert.equal(result.byRole[0].turns, 2);
  });

  test("byModel aggregates correctly", () => {
    const turns = [
      { speaker: { kind: "preset", id: "p1", name: "A", model: "gpt-4" }, usageDetail: { inputTokens: 100, outputTokens: 50, cacheReadTokens: null, cacheWriteTokens: null, reasoningTokens: null, subagentTokens: null, steps: 1 } },
      { speaker: { kind: "member", id: "m1", name: "B", model: "gpt-4" }, usageDetail: { inputTokens: 200, outputTokens: 100, cacheReadTokens: null, cacheWriteTokens: null, reasoningTokens: null, subagentTokens: null, steps: 1 } },
      { speaker: { kind: "agent", id: "a1", name: "C", model: "claude-3" }, usageDetail: { inputTokens: 50, outputTokens: 25, cacheReadTokens: null, cacheWriteTokens: null, reasoningTokens: null, subagentTokens: null, steps: 1 } },
    ];
    const result = aggregateConversationUsage(turns);
    const gpt4 = result.byModel.find((m) => m.model === "gpt-4");
    const claude = result.byModel.find((m) => m.model === "claude-3");
    assert.ok(gpt4);
    assert.equal(gpt4.inputTokens, 300);
    assert.equal(gpt4.outputTokens, 150);
    assert.equal(gpt4.turns, 2);
    assert.ok(claude);
    assert.equal(claude.inputTokens, 50);
    assert.equal(claude.outputTokens, 25);
  });

  test("byHarness aggregates correctly", () => {
    const turns = [
      { speaker: { kind: "preset", id: "p1", name: "A", harness: "dsh" }, usageDetail: { inputTokens: 100, outputTokens: 50, cacheReadTokens: null, cacheWriteTokens: null, reasoningTokens: null, subagentTokens: null, steps: 1 } },
      { speaker: { kind: "member", id: "m1", name: "B", harness: "acp" }, usageDetail: { inputTokens: 200, outputTokens: 100, cacheReadTokens: null, cacheWriteTokens: null, reasoningTokens: null, subagentTokens: null, steps: 1 } },
    ];
    const result = aggregateConversationUsage(turns);
    const dsh = result.byHarness.find((h) => h.harness === "dsh");
    const acp = result.byHarness.find((h) => h.harness === "acp");
    assert.ok(dsh);
    assert.equal(dsh.inputTokens, 100);
    assert.ok(acp);
    assert.equal(acp.inputTokens, 200);
  });
});

describe("estimateCost", () => {
  const priceTable = [
    { model: "gpt-4", provider: "openai", inputPer1k: 30, outputPer1k: 60, version: "2026-12-18" },
    { model: "claude-3", provider: "anthropic", inputPer1k: 15, outputPer1k: 75, version: "2026-12-18" },
    { model: "gpt-4", provider: "openai", inputPer1k: 25, outputPer1k: 50, version: "2026-12-15" }, // older
  ];

  const agg = {
    total: { inputTokens: 1000, outputTokens: 500 },
    reported: 2,
    unreported: 0,
    byRole: [],
    byModel: [
      { model: "gpt-4", inputTokens: 600, outputTokens: 300, turns: 1 },
      { model: "claude-3", inputTokens: 400, outputTokens: 200, turns: 1 },
    ],
    byHarness: [],
  };

  test("returns priced:true with breakdown when prices exist", () => {
    const result = estimateCost(agg, priceTable);
    assert.equal(result.priced, true);
    assert.equal(result.priceVersion, "2026-12-18"); // latest version
    assert.ok(result.breakdown);
    // gpt-4: (600 * 30 + 300 * 60) / 1000 = 18 + 18 = 36
    // claude-3: (400 * 15 + 200 * 75) / 1000 = 6 + 15 = 21
    // total = 57
    assert.equal(result.breakdown.total, 57);
  });

  test("uses latest price version when multiple entries for same model", () => {
    const result = estimateCost(agg, priceTable);
    // Should use 2026-12-18 prices (30/60) not 2026-12-15 (25/50)
    assert.equal(result.priceVersion, "2026-12-18");
  });

  test("returns priced:false when price table empty", () => {
    const result = estimateCost(agg, []);
    assert.equal(result.priced, false);
    assert.equal(result.priceVersion, undefined);
    assert.equal(result.breakdown, undefined);
  });

  test("returns priced:false when no matching model in price table", () => {
    const aggNoMatch = {
      ...agg,
      byModel: [{ model: "unknown-model", inputTokens: 100, outputTokens: 50, turns: 1 }],
    };
    const result = estimateCost(aggNoMatch, priceTable);
    assert.equal(result.priced, false);
  });

  test("handles partial price table (some models priced, some not)", () => {
    const partialTable = [{ model: "gpt-4", inputPer1k: 30, outputPer1k: 60, version: "2026-12-18" }];
    const result = estimateCost(agg, partialTable);
    assert.equal(result.priced, true);
    // Only gpt-4 priced: (600 * 30 + 300 * 60) / 1000 = 36
    assert.equal(result.breakdown.total, 36);
  });
});
