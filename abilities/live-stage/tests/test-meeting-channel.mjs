import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const STAGE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const channels = JSON.parse(fs.readFileSync(path.join(STAGE, "channels.json"), "utf8"));
const profiles = JSON.parse(fs.readFileSync(path.join(STAGE, "stage-present/profiles.json"), "utf8"));
const meet = fs.readFileSync(path.join(STAGE, "meet.mjs"), "utf8");

test("meeting channel is registered with runtime and consumes all four abilities", () => {
  const m = channels.channels.meeting;
  assert.ok(m.runtime && m.runtime.entry === "meet.mjs" && m.runtime.launcher === "start-meet.ps1");
  assert.deepEqual(m.consumes, channels.abilities);
  assert.equal(channels.abilities.length, 4);
  // 听：这条频道真的接了一路语音转写，不只是聊天文字
  assert.equal(m.adapters.hear?.module.includes("meeting-presence"), true);
  assert.equal(m.hear, "browser-webrtc");
});

test("meeting board content comes from profiles.json, not hardcoded in meet.mjs", () => {
  const board = profiles.channels.meeting.board;
  assert.ok(board && board.brand && board.slogan.length === 3 && board.chips.length === 4);
  assert.ok(meet.includes("BOARD_CONFIG") && meet.includes("__BOARD__"));
  assert.equal(meet.includes('g.fillText("个人和小团队，"'), false, "slogan must not be hardcoded");
  assert.equal(meet.includes('const chips = ["千面 FACET'), false, "chips must not be hardcoded");
});
