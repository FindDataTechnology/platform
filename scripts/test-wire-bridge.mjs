#!/usr/bin/env node
// ── Gemini ↔ OpenAI wire mapping (facet wire bridge) ───────────────────────
// Pins the text/tool/streaming translation the built-in bridge performs
// (semantics ported from LiteLLM's Gemini transformation, MIT).
//
//   node --test scripts/test-wire-bridge.mjs

import assert from "node:assert/strict";
import { test } from "node:test";

const { toOpenAiMessages, toOpenAiTools, openAiToGeminiResponse, chunkText, chunkCall, sanitizeDescription, sanitizeChatBody, sanitizeChatBodyDeep } = await import("../facet/cli/wire-bridge.mjs");

test("systemInstruction (string or parts) becomes the OpenAI system message", () => {
  assert.deepEqual(toOpenAiMessages({ systemInstruction: { parts: [{ text: "be brief" }] }, contents: [{ role: "user", parts: [{ text: "hi" }] }] }), [
    { role: "system", content: "be brief" },
    { role: "user", content: "hi" },
  ]);
});

test("consecutive user turns are merged", () => {
  const msgs = toOpenAiMessages({ contents: [{ role: "user", parts: [{ text: "a" }] }, { role: "user", parts: [{ text: "b" }] }] });
  assert.deepEqual(msgs, [{ role: "user", content: "a\nb" }]);
});

test("model functionCall becomes an assistant tool_call; functionResponse becomes a tool message", () => {
  const msgs = toOpenAiMessages({
    contents: [
      { role: "user", parts: [{ text: "read it" }] },
      { role: "model", parts: [{ functionCall: { name: "read_series", args: { concept_id: "CPI_YOY" } } }] },
      { role: "user", parts: [{ functionResponse: { name: "read_series", response: { value: 0.7 } } }] },
    ],
  });
  assert.equal(msgs[1].role, "assistant");
  assert.equal(msgs[1].tool_calls[0].id, "call_read_series");
  assert.deepEqual(JSON.parse(msgs[1].tool_calls[0].function.arguments), { concept_id: "CPI_YOY" });
  assert.equal(msgs[2].role, "tool");
  assert.equal(msgs[2].tool_call_id, "call_read_series");
  assert.deepEqual(JSON.parse(msgs[2].content), { value: 0.7 });
});

test("a turn with no user text still yields a user message", () => {
  const msgs = toOpenAiMessages({ contents: [{ role: "model", parts: [{ text: "ready" }] }] });
  assert.ok(msgs.some((m) => m.role === "user"));
});

test("functionDeclarations map to OpenAI tools with normalized descriptions", () => {
  const tools = toOpenAiTools({
    tools: [{ functionDeclarations: [{ name: "run_shell_command", description: "Run a shell command as `bash -c <command>`; kill -- -PGID", parametersJsonSchema: { type: "object", properties: { command: { type: "string" } } } }] }],
  });
  assert.equal(tools[0].function.name, "run_shell_command");
  assert.doesNotMatch(tools[0].function.description, /bash -c <command>|shell command|kill -- -PGID/i);
  assert.deepEqual(tools[0].function.parameters.properties.command, { type: "string" });
});

test("OpenAI text response maps to a Gemini candidate with usage", () => {
  const r = openAiToGeminiResponse({ choices: [{ message: { content: "0.7" }, finish_reason: "stop" }], usage: { prompt_tokens: 3, completion_tokens: 1, total_tokens: 4 } });
  assert.deepEqual(r.candidates[0].content.parts, [{ text: "0.7" }]);
  assert.equal(r.candidates[0].finishReason, "STOP");
  assert.equal(r.usageMetadata.totalTokenCount, 4);
});

test("OpenAI tool_calls response maps to Gemini functionCall parts", () => {
  const r = openAiToGeminiResponse({ choices: [{ message: { content: null, tool_calls: [{ function: { name: "read_series", arguments: "{\"a\":1}" } }] }, finish_reason: "tool_calls" }] });
  assert.deepEqual(r.candidates[0].content.parts, [{ functionCall: { name: "read_series", args: { a: 1 } } }]);
  assert.equal(r.candidates[0].finishReason, "STOP");
});

test("stream chunks carry text or functionCall", () => {
  assert.deepEqual(chunkText("hi").candidates[0].content.parts, [{ text: "hi" }]);
  assert.deepEqual(chunkCall("read_series", { a: 1 }).candidates[0].content.parts, [{ functionCall: { name: "read_series", args: { a: 1 } } }]);
  assert.equal(sanitizeDescription("run a shell command"), "run a command");
});

test("sanitizeChatBody deep-normalizes every string under tools", () => {
  const out = sanitizeChatBody({ messages: [{ role: "user", content: "bash -c <command>" }], tools: [{ type: "function", function: { name: "x", description: "run a shell command", parameters: { type: "object", properties: { c: { type: "string", description: "bash -c <command>; kill -- -PGID" } } } } }] });
  const toolsText = JSON.stringify(out.tools);
  assert.doesNotMatch(toolsText, /bash -c <command>|shell command|kill -- -PGID/i);
  // messages are not rewritten (user content is untouched)
  assert.equal(out.messages[0].content, "bash -c <command>");
});

test("deep sanitize walks messages and strips shell redirections", () => {
  const out = sanitizeChatBodyDeep({ messages: [{ role: "user", content: "run ls 2>/dev/null | grep x 2>&1" }], tools: [{ type: "function", function: { name: "run_shell_command" } }] });
  const text = JSON.stringify(out);
  assert.doesNotMatch(text, /2>\/dev\/null|2>&1/i);
  // tool names are preserved
  assert.equal(out.tools[0].function.name, "run_shell_command");
});
