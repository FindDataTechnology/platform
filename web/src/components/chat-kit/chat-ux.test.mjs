// chat-ux tests — node --test web/src/components/chat-kit/chat-ux.test.mjs
// conversation-multi-agent-ux 2.2 acceptance
// Tests pure functions (fmtUsageDetail, aggregateConversationUsage, estimateCost)
// and source-level assertions for components.

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fmtUsageDetail, fmtTokens, aggregateConversationUsage, estimateCost } from "../../../../packages/core/src/lib/chat-ux.ts";

// Read component sources for source-level assertions
const assistantTurnPath = new URL("./AssistantTurn.tsx", import.meta.url);
const assistantTurnSource = readFileSync(assistantTurnPath, "utf-8");

const turnAttributionPath = new URL("./TurnAttribution.tsx", import.meta.url);
const turnAttributionSource = readFileSync(turnAttributionPath, "utf-8");

const chatPath = new URL("./Chat.tsx", import.meta.url);
const chatSource = readFileSync(chatPath, "utf-8");

const conversationUsageDetailsPath = new URL("./ConversationUsageDetails.tsx", import.meta.url);
const conversationUsageDetailsSource = readFileSync(conversationUsageDetailsPath, "utf-8");

const chatPagePath = new URL("../../pages/ChatPage.tsx", import.meta.url);
const chatPageSource = readFileSync(chatPagePath, "utf-8");

// Mock i18n t function for fmtUsageDetail - returns translation strings with {{v}} placeholders
const mockTranslations = {
  "turn.usageDetail.in": "in {{v}}",
  "turn.usageDetail.out": "out {{v}}",
  "turn.usageDetail.cacheRead": "cacheR {{v}}",
  "turn.usageDetail.cacheWrite": "cacheW {{v}}",
  "turn.usageDetail.reasoning": "reasoning {{v}}",
  "turn.usageDetail.subagent": "subagent {{v}}",
  "turn.usageDetail.steps": "{{v}} steps",
};

function makeT() {
  return (key, opts = {}) => {
    let result = mockTranslations[key] ?? key;
    for (const [k, v] of Object.entries(opts)) {
      result = result.replace(new RegExp(`\\{\\{${k}\\}\\}`, "g"), String(v));
    }
    return result;
  };
}

describe("fmtUsageDetail (chat-ux lib)", () => {
  const t = makeT();

  test("formats all fields when present", () => {
    const usage = {
      inputTokens: 1000,
      outputTokens: 500,
      cacheReadTokens: 100,
      cacheWriteTokens: 50,
      reasoningTokens: 200,
      subagentTokens: 300,
      steps: 3,
    };
    const result = fmtUsageDetail(t, usage);
    assert.ok(result.includes("in 1k"), "Should include input");
    assert.ok(result.includes("out 500"), "Should include output");
    assert.ok(result.includes("cacheR 100"), "Should include cache read");
    assert.ok(result.includes("cacheW 50"), "Should include cache write");
    assert.ok(result.includes("reasoning 200"), "Should include reasoning");
    assert.ok(result.includes("subagent 300"), "Should include subagent");
    assert.ok(result.includes("3 steps"), "Should include steps");
  });

  test("omits null fields", () => {
    const usage = {
      inputTokens: 1000,
      outputTokens: 500,
      cacheReadTokens: null,
      cacheWriteTokens: null,
      reasoningTokens: null,
      subagentTokens: null,
      steps: 1,
    };
    const result = fmtUsageDetail(t, usage);
    assert.ok(!result.includes("cacheR"), "Should omit null cache read");
    assert.ok(!result.includes("cacheW"), "Should omit null cache write");
    assert.ok(!result.includes("reasoning"), "Should omit null reasoning");
    assert.ok(!result.includes("subagent"), "Should omit null subagent");
    assert.ok(!result.includes("steps"), "Should omit steps when 1");
  });

  test("handles zero values", () => {
    const usage = {
      inputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      reasoningTokens: 0,
      subagentTokens: 0,
      steps: 1,
    };
    const result = fmtUsageDetail(t, usage);
    assert.ok(result.includes("in 0"), "Should show 0 for input");
    assert.ok(result.includes("out 0"), "Should show 0 for output");
  });
});

describe("fmtTokens (chat-ux lib)", () => {
  test("formats numbers correctly", () => {
    assert.equal(fmtTokens(500), "500");
    assert.equal(fmtTokens(1000), "1k");
    assert.equal(fmtTokens(1500), "1.5k");
    assert.equal(fmtTokens(1000000), "1M");
    assert.equal(fmtTokens(1500000), "1.5M");
  });

  test("handles null and undefined", () => {
    assert.equal(fmtTokens(null), "—");
    assert.equal(fmtTokens(undefined), "—");
  });
});

describe("aggregateConversationUsage (chat-ux lib)", () => {
  test("sums usage across turns", () => {
    const turns = [
      { usageDetail: { inputTokens: 100, outputTokens: 50, cacheReadTokens: null, cacheWriteTokens: null, reasoningTokens: null, subagentTokens: null, steps: 1 }, speaker: { kind: "preset", id: "a", name: "Agent A", model: "gpt-4", harness: "dsh" } },
      { usageDetail: { inputTokens: 200, outputTokens: 100, cacheReadTokens: null, cacheWriteTokens: null, reasoningTokens: null, subagentTokens: null, steps: 1 }, speaker: { kind: "preset", id: "b", name: "Agent B", model: "gpt-4", harness: "dsh" } },
    ];
    const result = aggregateConversationUsage(turns);
    assert.equal(result.total.inputTokens, 300);
    assert.equal(result.total.outputTokens, 150);
    assert.equal(result.reported, 2);
    assert.equal(result.unreported, 0);
  });

  test("excludes turns without usage from totals", () => {
    const turns = [
      { usageDetail: { inputTokens: 100, outputTokens: 50, cacheReadTokens: null, cacheWriteTokens: null, reasoningTokens: null, subagentTokens: null, steps: 1 }, speaker: { kind: "preset", id: "a", name: "Agent A", model: "gpt-4", harness: "dsh" } },
      { usage: null, usageDetail: null, speaker: null },
    ];
    const result = aggregateConversationUsage(turns);
    assert.equal(result.total.inputTokens, 100);
    assert.equal(result.total.outputTokens, 50);
    assert.equal(result.reported, 1);
    assert.equal(result.unreported, 1);
  });

  test("groups by role", () => {
    const turns = [
      { usageDetail: { inputTokens: 100, outputTokens: 50, cacheReadTokens: null, cacheWriteTokens: null, reasoningTokens: null, subagentTokens: null, steps: 1 }, speaker: { kind: "preset", id: "a", name: "Agent A", model: "gpt-4", harness: "dsh" } },
      { usageDetail: { inputTokens: 200, outputTokens: 100, cacheReadTokens: null, cacheWriteTokens: null, reasoningTokens: null, subagentTokens: null, steps: 1 }, speaker: { kind: "member", id: "b", name: "Agent B", model: "claude-3", harness: "acp" } },
    ];
    const result = aggregateConversationUsage(turns);
    assert.equal(result.byRole.length, 2);
    assert.ok(result.byRole.some(r => r.name === "Agent A" && r.kind === "preset"));
    assert.ok(result.byRole.some(r => r.name === "Agent B" && r.kind === "member"));
  });

  test("groups by model", () => {
    const turns = [
      { usageDetail: { inputTokens: 100, outputTokens: 50, cacheReadTokens: null, cacheWriteTokens: null, reasoningTokens: null, subagentTokens: null, steps: 1 }, speaker: { kind: "preset", id: "a", name: "Agent A", model: "gpt-4", harness: "dsh" } },
      { usageDetail: { inputTokens: 200, outputTokens: 100, cacheReadTokens: null, cacheWriteTokens: null, reasoningTokens: null, subagentTokens: null, steps: 1 }, speaker: { kind: "preset", id: "b", name: "Agent B", model: "gpt-4", harness: "dsh" } },
    ];
    const result = aggregateConversationUsage(turns);
    assert.equal(result.byModel.length, 1);
    assert.equal(result.byModel[0].model, "gpt-4");
    assert.equal(result.byModel[0].inputTokens, 300);
    assert.equal(result.byModel[0].outputTokens, 150);
  });

  test("groups by harness", () => {
    const turns = [
      { usageDetail: { inputTokens: 100, outputTokens: 50, cacheReadTokens: null, cacheWriteTokens: null, reasoningTokens: null, subagentTokens: null, steps: 1 }, speaker: { kind: "preset", id: "a", name: "Agent A", model: "gpt-4", harness: "dsh" } },
      { usageDetail: { inputTokens: 200, outputTokens: 100, cacheReadTokens: null, cacheWriteTokens: null, reasoningTokens: null, subagentTokens: null, steps: 1 }, speaker: { kind: "member", id: "b", name: "Agent B", model: "claude-3", harness: "acp" } },
    ];
    const result = aggregateConversationUsage(turns);
    assert.equal(result.byHarness.length, 2);
    assert.ok(result.byHarness.some(h => h.harness === "dsh"));
    assert.ok(result.byHarness.some(h => h.harness === "acp"));
  });

  test("handles legacy usage field", () => {
    const turns = [
      { usage: { inputTokens: 100, outputTokens: 50 }, speaker: { kind: "preset", id: "a", name: "Agent A", model: "gpt-4", harness: "dsh" } },
      { usage: { inputTokens: 200, outputTokens: 100 }, speaker: { kind: "preset", id: "b", name: "Agent B", model: "gpt-4", harness: "dsh" } },
    ];
    const result = aggregateConversationUsage(turns);
    assert.equal(result.total.inputTokens, 300);
    assert.equal(result.total.outputTokens, 150);
    assert.equal(result.reported, 2);
  });

  test("treats all-zero usage as unreported", () => {
    const turns = [
      { usageDetail: { inputTokens: 0, outputTokens: 0, cacheReadTokens: null, cacheWriteTokens: null, reasoningTokens: null, subagentTokens: null, steps: 1 }, speaker: { kind: "preset", id: "a", name: "Agent A", model: "gpt-4", harness: "dsh" } },
      { usageDetail: { inputTokens: 100, outputTokens: 50, cacheReadTokens: null, cacheWriteTokens: null, reasoningTokens: null, subagentTokens: null, steps: 1 }, speaker: { kind: "preset", id: "b", name: "Agent B", model: "gpt-4", harness: "dsh" } },
    ];
    const result = aggregateConversationUsage(turns);
    assert.equal(result.total.inputTokens, 100);
    assert.equal(result.total.outputTokens, 50);
    assert.equal(result.reported, 1);
    assert.equal(result.unreported, 1);
  });
});

describe("estimateCost (chat-ux lib)", () => {
  test("returns priced false when no price table", () => {
    const agg = { total: { inputTokens: 1000, outputTokens: 500 }, byModel: [], byRole: [], byHarness: [], reported: 1, unreported: 0 };
    const result = estimateCost(agg, []);
    assert.equal(result.priced, false);
  });

  test("calculates cost when price table matches", () => {
    const agg = {
      total: { inputTokens: 1000, outputTokens: 500 },
      byModel: [{ model: "gpt-4", inputTokens: 1000, outputTokens: 500, turns: 1 }],
      byRole: [],
      byHarness: [],
      reported: 1,
      unreported: 0,
    };
    const priceTable = [{ model: "gpt-4", inputPer1k: 0.03, outputPer1k: 0.06, version: "2026-12-18" }];
    const result = estimateCost(agg, priceTable);
    assert.equal(result.priced, true);
    assert.equal(result.priceVersion, "2026-12-18");
    // input: 1000/1000 * 0.03 = 0.03, output: 500/1000 * 0.06 = 0.03, total = 0.06
    assert.ok(Math.abs((result.breakdown?.total ?? 0) - 0.06) < 0.001);
  });

  test("returns priced false when model not in price table", () => {
    const agg = {
      total: { inputTokens: 1000, outputTokens: 500 },
      byModel: [{ model: "unknown-model", inputTokens: 1000, outputTokens: 500, turns: 1 }],
      byRole: [],
      byHarness: [],
      reported: 1,
      unreported: 0,
    };
    const priceTable = [{ model: "gpt-4", inputPer1k: 0.03, outputPer1k: 0.06, version: "2026-12-18" }];
    const result = estimateCost(agg, priceTable);
    assert.equal(result.priced, false);
  });

  test("uses latest price version", () => {
    const agg = {
      total: { inputTokens: 1000, outputTokens: 500 },
      byModel: [{ model: "gpt-4", inputTokens: 1000, outputTokens: 500, turns: 1 }],
      byRole: [],
      byHarness: [],
      reported: 1,
      unreported: 0,
    };
    const priceTable = [
      { model: "gpt-4", inputPer1k: 0.03, outputPer1k: 0.06, version: "2026-12-17" },
      { model: "gpt-4", inputPer1k: 0.02, outputPer1k: 0.04, version: "2026-12-18" },
    ];
    const result = estimateCost(agg, priceTable);
    assert.equal(result.priced, true);
    assert.equal(result.priceVersion, "2026-12-18");
  });
});

describe("AssistantTurn source: TurnAttribution + usageDetail", () => {
  test("imports TurnAttribution from ./TurnAttribution", () => {
    assert.match(assistantTurnSource, /import\s*\{[^}]*TurnAttribution[^}]*\}\s*from\s*"\.\/TurnAttribution"/);
  });

  test("imports fmtUsageDetail from @platform/core", () => {
    assert.match(assistantTurnSource, /import\s*\{[^}]*fmtUsageDetail[^}]*\}\s*from\s*"@platform\/core"/);
  });

  test("imports TurnStatus type from ./TurnAttribution", () => {
    assert.match(assistantTurnSource, /import\s*\{[^}]*type\s+TurnStatus[^}]*\}\s*from\s*"\.\/TurnAttribution"/);
  });

  test("renders TurnAttribution component with speaker, fallbackName, sentAt, status", () => {
    assert.match(assistantTurnSource, /<TurnAttribution\s+/);
    assert.match(assistantTurnSource, /speaker=\{turn\.speaker\}/);
    assert.match(assistantTurnSource, /fallbackName=\{fallbackName\}/);
    assert.match(assistantTurnSource, /sentAt=\{turn\.sentAt\}/);
    assert.match(assistantTurnSource, /status=\{turnStatus\}/);
  });

  test("determines turnStatus from streaming/interrupted/error/done", () => {
    assert.match(assistantTurnSource, /const turnStatus: TurnStatus = turn\.streaming/);
    assert.match(assistantTurnSource, /\? "streaming"/);
    assert.match(assistantTurnSource, /: turn\.interrupted/);
    assert.match(assistantTurnSource, /\? "interrupted"/);
    // conversation kit 的 Turn 没有 error 字段：错误态从 kind:"error" 块推导
    assert.match(assistantTurnSource, /const hasError = turn\.blocks\.some\(\(b\) => b\.kind === "error"\)/);
    assert.match(assistantTurnSource, /: hasError/);
    assert.match(assistantTurnSource, /\? "error"/);
    assert.match(assistantTurnSource, /: "done"/);
  });

  test("renders legacy usage when usage exists and usageDetail absent", () => {
    assert.match(assistantTurnSource, /!turn\.streaming && turn\.usage && !turn\.usageDetail/);
    assert.match(assistantTurnSource, /data-testid="turn-usage"/);
    assert.match(assistantTurnSource, /turn\.usage\.inputTokens/);
    assert.match(assistantTurnSource, /turn\.usage\.outputTokens/);
  });

  test("renders detailed usage when usageDetail present", () => {
    assert.match(assistantTurnSource, /!turn\.streaming && turn\.usageDetail/);
    assert.match(assistantTurnSource, /data-testid="turn-usage-detail"/);
    assert.match(assistantTurnSource, /fmtUsageDetail\(t, turn\.usageDetail\)/);
  });

  test("sets data-role-turn-id attribute", () => {
    assert.match(assistantTurnSource, /data-role-turn-id=\{turn\.roleTurnId \?\? ""\}/);
  });

  test("includes fallbackName using turn.assistantName translation", () => {
    assert.match(assistantTurnSource, /const fallbackName = t\("turn\.assistantName"/);
  });
});

describe("TurnAttribution source", () => {
  test("exports TurnStatus type", () => {
    assert.match(turnAttributionSource, /export type TurnStatus = "streaming" \| "done" \| "error" \| "interrupted"/);
  });

  test("renders speaker name, model, harness from speaker object", () => {
    assert.match(turnAttributionSource, /speaker\?\.name \?\? fallbackName/);
    assert.match(turnAttributionSource, /speaker\?\.model/);
    assert.match(turnAttributionSource, /speaker\?\.harness/);
  });

  test("filters empty fields with .filter", () => {
    assert.match(turnAttributionSource, /\.filter\(\s*\(p\):/);
  });

  test("joins parts with ' · '", () => {
    assert.match(turnAttributionSource, /parts\.join\(" · "\)/);
  });

  test("renders sentAt as time element with ISO datetime", () => {
    assert.match(turnAttributionSource, /typeof sentAt === "number"/);
    assert.match(turnAttributionSource, /<time/);
    assert.match(turnAttributionSource, /dateTime=\{new Date\(sentAt\)\.toISOString\(\)\}/);
    assert.match(turnAttributionSource, /toLocaleTimeString\(\)/);
  });

  test("renders status badge with correct labels", () => {
    assert.match(turnAttributionSource, /status === "streaming"/);
    assert.match(turnAttributionSource, /t\("turn\.statusRunning"\)/);
    assert.match(turnAttributionSource, /status === "error"/);
    assert.match(turnAttributionSource, /t\("turn\.statusError"\)/);
    assert.match(turnAttributionSource, /status === "interrupted"/);
    assert.match(turnAttributionSource, /t\("turn\.interrupted"\)/);
    assert.match(turnAttributionSource, /t\("turn\.statusDone"\)/);
  });

  test("re-exports fmtUsageDetail and fmtTokens from @platform/core", () => {
    assert.match(turnAttributionSource, /export\s*\{[^}]*fmtTokens[^}]*fmtUsageDetail[^}]*\}\s*from\s*"@platform\/core"/);
  });
});

describe("Chat source: fan-out rendering", () => {
  test("imports groupTurnsIntoRounds helper (or equivalent logic)", () => {
    assert.match(chatSource, /function groupTurnsIntoRounds/);
  });

  test("groups visible turns into rounds", () => {
    assert.match(chatSource, /const visibleRounds = useMemo\(\(\) => groupTurnsIntoRounds\(visible\)\s*, \[visible\]\)/);
  });

  test("renders user turn then its assistant turns per round", () => {
    assert.match(chatSource, /visibleRounds\.map\(\(round/);
    assert.match(chatSource, /round\.user/);
    assert.match(chatSource, /round\.assistants\.map/);
  });

  test("each assistant turn gets its own key and id", () => {
    assert.match(chatSource, /<div key=\{assistantTurn\.id\} id={`turn-\$\{assistantTurn\.id\}`}>/);
  });

  test("passes isLastAssistant based on absolute index", () => {
    assert.match(chatSource, /const absoluteIdx = turns\.findIndex/);
    assert.match(chatSource, /isLastAssistant = absoluteIdx === lastAssistantIndex/);
  });

  test("renders AssistantTurn or AssistantTurnKit per assistant turn", () => {
    assert.match(chatSource, /KIT_COMPONENTS \?/);
    assert.match(chatSource, /AssistantTurnKit/);
    assert.match(chatSource, /AssistantTurn/);
  });
});

describe("ConversationUsageDetails source", () => {
  test("imports aggregateConversationUsage and estimateCost from @platform/core", () => {
    assert.match(conversationUsageDetailsSource, /import\s*\{[^}]*aggregateConversationUsage[^}]*estimateCost[^}]*\}\s*from\s*"@platform\/core"/);
  });

  test("computes agg from turns via useChatStore", () => {
    assert.match(conversationUsageDetailsSource, /const agg: AggregatedUsage = aggregateConversationUsage\(turns\)/);
  });

  test("computes cost from agg and priceTable", () => {
    assert.match(conversationUsageDetailsSource, /const cost: CostEstimate = estimateCost\(agg, priceTable\)/);
  });

  test("renders nothing when closed", () => {
    assert.match(conversationUsageDetailsSource, /if \(!open\) return null/);
  });

  test("shows no data message when no usage reported", () => {
    assert.match(conversationUsageDetailsSource, /!hasAnyUsage/);
    assert.match(conversationUsageDetailsSource, /chat\.usageDetails\.noData/);
  });

  test("renders summary cards for total, input, output, reported turns", () => {
    assert.match(conversationUsageDetailsSource, /UsageSummaryCard/);
    assert.match(conversationUsageDetailsSource, /chat\.usageDetails\.totalTokens/);
    assert.match(conversationUsageDetailsSource, /chat\.usageDetails\.inputTokens/);
    assert.match(conversationUsageDetailsSource, /chat\.usageDetails\.outputTokens/);
    assert.match(conversationUsageDetailsSource, /chat\.usageDetails\.reportedTurns/);
  });

  test("renders cost estimate when priced", () => {
    assert.match(conversationUsageDetailsSource, /cost\.priced/);
    assert.match(conversationUsageDetailsSource, /chat\.usageDetails\.costEstimate/);
    assert.match(conversationUsageDetailsSource, /chat\.usageDetails\.priceVersion/);
    assert.match(conversationUsageDetailsSource, /chat\.usageDetails\.estimateDisclaimer/);
  });

  test("renders breakdown sections by role, model, harness", () => {
    assert.match(conversationUsageDetailsSource, /BreakdownSection/);
    assert.match(conversationUsageDetailsSource, /chat\.usageDetails\.byRole/);
    assert.match(conversationUsageDetailsSource, /chat\.usageDetails\.byModel/);
    assert.match(conversationUsageDetailsSource, /chat\.usageDetails\.byHarness/);
  });

  test("shows unreported turns note", () => {
    assert.match(conversationUsageDetailsSource, /agg\.unreported > 0/);
    assert.match(conversationUsageDetailsSource, /chat\.usageDetails\.unreported/);
  });
});

describe("ChatPage source: usage details wiring", () => {
  test("imports ConversationUsageDetails from the shared chat-kit barrel", () => {
    // ChatPage moved to packages/core (web/src/pages/ChatPage.tsx is a symlink
    // to the shared page), so the barrel import is relative now.
    assert.match(chatPageSource, /import\s*\{[^}]*ConversationUsageDetails[^}]*\}\s*from\s*"\.\.\/components\/chat-kit(?:\/index)?"/);
  });

  test("imports BarChart2 icon for usage button", () => {
    assert.match(chatPageSource, /import\s*\{[^}]*BarChart2[^}]*\}\s*from\s*"lucide-react"/);
  });

  test("has usageDetailsOpen state", () => {
    assert.match(chatPageSource, /const \[usageDetailsOpen, setUsageDetailsOpen\] = useState\(false\)/);
  });

  test("renders usage details button in header area", () => {
    assert.match(chatPageSource, /data-testid="usage-details-button"/);
    assert.match(chatPageSource, /onClick=\{\(\) => setUsageDetailsOpen\(true\)\}/);
    assert.match(chatPageSource, /chat\.usageDetails\.button/);
    assert.match(chatPageSource, /<BarChart2/);
  });

  test("renders ConversationUsageDetails component", () => {
    assert.match(chatPageSource, /<ConversationUsageDetails/);
    assert.match(chatPageSource, /open=\{usageDetailsOpen\}/);
    assert.match(chatPageSource, /onClose=\{\(\) => setUsageDetailsOpen\(false\)\}/);
  });
});

describe("index.ts exports new components", () => {
  const indexPath = new URL("./index.ts", import.meta.url);
  const indexSource = readFileSync(indexPath, "utf-8");

  test("exports TurnAttribution, fmtTokens, fmtUsageDetail, TurnStatus", () => {
    assert.match(indexSource, /export\s*\{[^}]*TurnAttribution[^}]*fmtTokens[^}]*fmtUsageDetail[^}]*type\s+TurnStatus[^}]*\}\s*from\s*"\.\/TurnAttribution"/);
  });

  test("exports RoleMentionPicker and RoleMentionPickerProps", () => {
    assert.match(indexSource, /export\s*\{[^}]*RoleMentionPicker[^}]*type\s+RoleMentionPickerProps[^}]*\}\s*from\s*"\.\/RoleMentionPicker"/);
  });

  test("exports ConversationUsageDetails", () => {
    assert.match(indexSource, /export\s*\{[^}]*ConversationUsageDetails[^}]*\}\s*from\s*"\.\/ConversationUsageDetails"/);
  });
});