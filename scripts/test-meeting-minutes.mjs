// Meeting minutes (openspec: add-ai-native-meeting 4.3).
//
// The minutes are a factual, deterministic record — NOT an LLM paraphrase of a
// private conversation. Pins: only meeting-sourced rows count, order is
// preserved, each speaker is named (or "未归属"), and an empty meeting produces
// no fabricated lines.
//
//   node --test scripts/test-meeting-minutes.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { meetingMinutes } from "../gateway/zhiyu/meeting-agent.js";

const row = (seq, declared, content, source = "meeting") => ({
  seq, kind: "human", content,
  meta: { source, capture: declared ? { mode: "per_stream", declaredMemberId: declared } : { mode: "mixed" } },
});

test("minutes list who said what, in order", () => {
  const m = meetingMinutes({ messages: [row(1, "a@x", "第一句"), row(2, "b@x", "第二句"), row(3, "a@x", "第三句")] });
  assert.equal(m.count, 3);
  assert.deepEqual(m.lines, ["a@x：第一句", "b@x：第二句", "a@x：第三句"]);
  assert.deepEqual(m.speakers, ["a@x", "b@x"]);
});

test("non-meeting rows are excluded (a room's chat is not the minutes)", () => {
  const m = meetingMinutes({ messages: [row(1, "a@x", "在会里", "meeting"), row(2, "a@x", "只是聊天", "capture"), { seq: 3, kind: "human", content: "no meta", meta: null }] });
  assert.equal(m.count, 1);
  assert.deepEqual(m.lines, ["a@x：在会里"]);
});

test("a mixed (unattributed) stretch is labelled, never guessed", () => {
  const m = meetingMinutes({ messages: [row(1, null, "不知道谁说的")] });
  assert.deepEqual(m.lines, ["未归属：不知道谁说的"]);
});

test("an empty meeting yields no fabricated lines", () => {
  const m = meetingMinutes({ messages: [] });
  assert.deepEqual([m.count, m.lines, m.speakers], [0, [], []]);
});

test("blank content is skipped, not rendered as an empty speaker line", () => {
  const m = meetingMinutes({ messages: [row(1, "a@x", "   "), row(2, "a@x", "有内容")] });
  assert.equal(m.count, 1);
  assert.deepEqual(m.lines, ["a@x：有内容"]);
});
