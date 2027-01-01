import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

// 频道声层判据：直播/参会/会场共享同一套语料事实，措辞不得串频道；
// 且直播频道的 45 条播出文本逐字节保持不变（TTS 缓存不失效）。
const STAGE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const root = fs.mkdtempSync(path.join(os.tmpdir(), "scene-isolation-"));
fs.cpSync(path.join(STAGE, "content"), path.join(root, "content"), { recursive: true });
fs.copyFileSync(path.join(STAGE, "intro.mjs"), path.join(root, "intro.mjs"));
process.env.LIVE_STAGE_ROOT = root;
process.env.LIVE_CONTENT = path.join(root, "content");
process.env.LIVE_FOLLOWUPS = path.join(root, "followups.jsonl");
// 每个用例从空待补文件起，保证「待补第 N 号」与录制基线时的起始序号一致。
const resetFollowups = () => { try { fs.unlinkSync(process.env.LIVE_FOLLOWUPS); } catch (_e) {} };
resetFollowups();

const { answer, activeCorpus, loadOverlay } = await import("../intro-corpus/index.mjs");
const golden = JSON.parse(fs.readFileSync(path.join(STAGE, "tests/fixtures/live-golden.json"), "utf8"));
const live = JSON.parse(fs.readFileSync(path.join(STAGE, "content/corpora/live.v1.json"), "utf8"));

const QUESTIONS = [
  ...live.items.map((i) => (i.match?.k || [])[0]).filter(Boolean),
  "你好", "你是谁", "多少钱", "详细讲讲壹座", "宣传片", "录屏", "有什么产品",
];
const LIVE_ONLY_WORDING = /直播间|打弹幕|弹幕里|AI 主播|扫屏幕的码|扫屏幕上的码/;

test("each non-live channel declares a scene overlay and points at a corpus", () => {
  for (const scene of ["meeting", "hall"]) {
    const o = loadOverlay(scene);
    assert.ok(o && o.scene === scene, `${scene} overlay missing`);
    assert.ok(Object.keys(o.replace || {}).length >= 5, `${scene} overlay must rewrite channel-specific wording`);
    assert.ok(activeCorpus(scene).version, `${scene} activeCorpus missing`);
  }
  assert.equal(loadOverlay("live"), null, "live channel needs no overlay — it is the baseline voice");
});

test("meeting and hall never leak livestream-only wording on real questions", () => {
  const leaks = [];
  for (const scene of ["meeting", "hall"]) {
    for (const q of QUESTIONS) {
      const r = answer(q, "probe", scene);
      if (r && LIVE_ONLY_WORDING.test(r.speech)) leaks.push(`${scene}/${q}: ${r.speech.slice(0, 80)}`);
    }
  }
  assert.deepEqual(leaks, [], "found livestream wording in a non-live channel:\n" + leaks.join("\n"));
});

test("meeting and hall produce channel-specific wording on greeting", () => {
  const m = answer("你好", "probe", "meeting");
  const h = answer("你好", "probe", "hall");
  const l = answer("你好", "probe", "live");
  assert.ok(m.speech.includes("会议聊天"), "meeting greeting must mention meeting chat");
  assert.ok(h.speech.includes("方案草稿"), "hall greeting must mention the plan card");
  assert.ok(l.speech.includes("弹幕"), "live greeting keeps the livestream voice");
  assert.notEqual(m.speech, l.speech);
  assert.notEqual(h.speech, l.speech);
});

test("live channel is byte-identical to the pre-overlay golden fixture (TTS cache stable)", () => {
  resetFollowups();
  let bad = 0;
  for (const [q, exp] of Object.entries(golden)) {
    const r = answer(q, "snap", "live");
    const got = r ? { speech: r.speech, id: r.id, intent: r.intent, kind: r.kind } : null;
    if (JSON.stringify(got) !== JSON.stringify(exp)) bad++;
  }
  assert.equal(bad, 0, `${bad} live answers changed — TTS cache would break`);
});
