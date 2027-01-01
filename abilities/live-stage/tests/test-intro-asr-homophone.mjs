// 「听」链真机误差回归：真实 STT 把品牌名「万星」转写成同音字「晚星」时，
// 语料命中先做同音归一，仍答 wanxing（不是掉进待补 fallback）。
// 2026-12-31 真机实测：问「请问万星是什么？」→ STT 输出「请问晚星是什么？」。
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const STAGE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const root = fs.mkdtempSync(path.join(os.tmpdir(), "asr-homophone-"));
fs.cpSync(path.join(STAGE, "content"), path.join(root, "content"), { recursive: true });
// 仓内布局 intro.mjs 与 ability/ 同级；Windows 部署布局 intro.mjs 在 ability/ 的上一层（两处都兼容）。
const introSrc = fs.existsSync(path.join(STAGE, "intro.mjs"))
  ? path.join(STAGE, "intro.mjs")
  : path.resolve(STAGE, "..", "intro.mjs");
fs.copyFileSync(introSrc, path.join(root, "intro.mjs"));
process.env.LIVE_STAGE_ROOT = root;
process.env.LIVE_CONTENT = path.join(root, "content");
process.env.LIVE_FOLLOWUPS = path.join(root, "followups.jsonl");

const { answer } = await import("../intro-corpus/index.mjs");

test("STT 同音字「晚星」归一成「万星」后命中 wanxing，答复仍是规范写法", () => {
  const heard = answer("请问晚星是什么？", "probe", "meeting");
  const canonical = answer("请问万星是什么？", "probe", "meeting");
  assert.ok(heard, "must return an answer object");
  assert.equal(heard.id, "wanxing", "晚星 must hit wanxing");
  assert.notEqual(heard.kind, "followup", "must not fall through to followup");
  assert.equal(heard.id, canonical.id);
  assert.equal(heard.speech, canonical.speech, "同音归一只改命中，不改答复措辞");
  assert.ok(heard.speech.includes("万星"), "答复里仍是规范写法「万星」");
});
