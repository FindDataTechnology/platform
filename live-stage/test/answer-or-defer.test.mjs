// 验收 S-live-answer-or-defer（live-stage/server/intro.mjs + 仓内真语料）
// A1 弹幕命中语料条目 → 立刻得到该条目的三段回答（hook+body+cta）并带对应舞台意图（video:/browse:）
// A2 语料未覆盖的问题 → 如实说明并登记待补；同一问题重复问（含空白差异）不产生重复待补记录
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const STAGE = path.resolve(HERE, "..");
const INTRO_URL = pathToFileURL(path.join(STAGE, "server", "intro.mjs")).href;

function runIntro(root, calls) {
  const code = `
import { answer, registerFollowup } from ${JSON.stringify(INTRO_URL)};
const out = [];
for (const c of ${JSON.stringify(calls)}) {
  if (c.op === "answer") out.push(answer(c.text, c.user || "观众", "live"));
  else out.push(registerFollowup(c.text, c.user || "观众"));
}
process.stdout.write(JSON.stringify(out));
`;
  const r = spawnSync(process.execPath, ["--input-type=module", "-e", code], {
    encoding: "utf8",
    cwd: os.tmpdir(),
    env: { ...process.env, LIVE_STAGE_ROOT: root, LIVE_FOLLOWUPS: "" },
  });
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(r.stdout);
}

function tmpRoot() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "live-answer-"));
}

test("A1 命中语料条目：返回 hook+body+cta 三段回答并带对应舞台意图", () => {
  const root = tmpRoot();
  try {
    const t0 = Date.now();
    const [video, browse] = runIntro(root, [
      { op: "answer", text: "有宣传片吗", user: "弹幕A" },
      { op: "answer", text: "看板数据长什么样", user: "弹幕B" },
    ]);
    assert.ok(Date.now() - t0 < 5000, "命中回答应当立刻返回（数秒内）");

    assert.equal(video.kind, "object");
    assert.equal(video.id, "promo-video");
    assert.equal(video.intent, "video:tide-v5");
    assert.ok(video.speech.startsWith("光说没用，我直接放片。"), `hook 应在句首：${video.speech}`);
    assert.ok(video.speech.includes("我们有一支潮汐 Tide 的宣传片，两分钟，从定位到四条产品线一次过完。"), "应含 body");
    assert.ok(video.speech.endsWith("看完哪一块想细讲，打弹幕说一声。"), `cta 应在句尾：${video.speech}`);

    assert.equal(browse.kind, "object");
    assert.equal(browse.id, "showcase");
    assert.equal(browse.intent, "browse:showcase");
    assert.ok(browse.speech.startsWith("光说没用，我直接带你看真实在跑的东西。"));
    assert.ok(browse.speech.includes("我直接带你看，一边滚一边讲"));
    assert.ok(browse.speech.endsWith("看到哪块有意思，说一声我停下来讲。"));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("A2 未命中：如实说明并登记待补；同一问题重复问不产生重复待补记录", () => {
  const root = tmpRoot();
  try {
    const [first, repeat, spaced, other, again] = runIntro(root, [
      { op: "answer", text: "请问你们招人吗", user: "观众A" },
      { op: "answer", text: "请问你们招人吗", user: "观众B" },
      { op: "answer", text: " 请问你们招人吗 ", user: "观众C" },
      { op: "answer", text: "明天的天气怎么样", user: "观众D" },
      { op: "register", text: "请问你们招人吗", user: "观众E" },
    ]);
    assert.equal(first.kind, "followup");
    assert.equal(first.intent, null);
    assert.equal(first.followupNo, 1);
    assert.match(first.speech, /没有核实过的答案/);
    assert.match(first.speech, /待补第 1 号/);
    assert.match(first.speech, /不瞎编/);

    assert.equal(repeat.followupNo, 1, "同一问题重复问应返回原待补编号");
    assert.equal(spaced.followupNo, 1, "空白差异的同一问题不另开待补");
    assert.match(spaced.speech, /待补第 1 号/);
    assert.equal(other.followupNo, 2, "新问题才分配新编号");
    assert.match(other.speech, /待补第 2 号/);
    assert.equal(again, 1, "registerFollowup 同一问题不追加新记录");

    const file = path.join(root, "followups.jsonl");
    const lines = fs.readFileSync(file, "utf8").split(/\r?\n/).filter(Boolean);
    assert.equal(lines.length, 2, "待补台账只应有 2 条（重复问题未追加）");
    const records = lines.map((l) => JSON.parse(l));
    assert.deepEqual(records.map((r) => [r.no, r.text]), [
      [1, "请问你们招人吗"],
      [2, "明天的天气怎么样"],
    ]);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
