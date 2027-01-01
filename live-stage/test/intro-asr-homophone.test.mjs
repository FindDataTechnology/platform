// 「听」链真机误差回归（live-stage 分层布局）：真实 STT 把「万星」转写成「晚星」时仍命中 wanxing。
// 2026-12-31 真机实测：问「请问万星是什么？」→ STT 输出「请问晚星是什么？」。
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const STAGE = path.resolve(HERE, "..");
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "intro-asr-"));
process.env.LIVE_FOLLOWUPS = path.join(tmpDir, "followups.jsonl");
const { answer } = await import(pathToFileURL(path.join(STAGE, "server", "intro.mjs")).href);

test("STT 同音字「晚星」归一成「万星」后命中 wanxing，答复仍是规范写法", () => {
  const heard = answer("请问晚星是什么？", "probe", "meeting");
  const canonical = answer("请问万星是什么？", "probe", "meeting");
  assert.ok(heard, "must return an answer object");
  assert.equal(heard.id, "wanxing", "晚星 must hit wanxing");
  assert.notEqual(heard.kind, "followup", "must not fall through to followup");
  assert.equal(heard.speech, canonical.speech, "同音归一只改命中，不改答复措辞");
  assert.ok(heard.speech.includes("万星"), "答复里仍是规范写法「万星」");
});
