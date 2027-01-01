// 验收 S-live-answer-or-defer A1：弹幕命中 catalog 关键词 → 数秒内播出该条目的三段回答（hook/body/cta）并触发对应舞台意图。
// 真跑路径：真起 live-stage/server/brain.mjs 子进程（LIVE_DRY=1：只走「读弹幕 → 分派/组稿 → 写 state」，不出声、不切 OBS），
// 真写 danmaku.jsonl 触发、真读 live-stage/content 当前生效语料（active.json → live-v1.4.0.json）、真写运行态 state.json。
// 断言语义：state.a 必须逐字等于该条目的 hook+body+cta（三段齐全，不是中间句）；state.obj 是语料 id；
// 日志里出现该条目的舞台意图 [[intent]]；从落盘到写回 state 实测 < 5s（「数秒内」）。
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const STAGE = path.resolve(HERE, "..");
const BRAIN = path.join(STAGE, "server", "brain.mjs");

const active = JSON.parse(fs.readFileSync(path.join(STAGE, "content", "active.json"), "utf8"));
const corpus = JSON.parse(fs.readFileSync(path.join(STAGE, "content", "corpora", active.live), "utf8"));
const byId = new Map(corpus.items.map((it) => [it.id, it]));

// 与 server/intro.mjs 的 clean() 同义：补句末标点
const clean = (s) => {
  const t = String(s || "").trim();
  if (!t) return "";
  return /[。！？…]$/.test(t) ? t : t + "。";
};

// 真实弹幕 → 语料条目 → 舞台意图（意图来自语料条目的 intent / demo 字段）
const CASES = [
  { q: "多少钱", id: "price", intent: "qr" },
  { q: "宣传片", id: "promo-video", intent: "video:tide-v5" },
  { q: "解决方案", id: "lines", intent: "browse:products" },
  { q: "产品演示", id: "product-tour", intent: "video:product-tour" },
];

async function waitFor(fn, timeoutMs, stepMs = 50) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const v = fn();
      if (v) return v;
    } catch (e) {}
    await new Promise((r) => setTimeout(r, stepMs));
  }
  return null;
}

test("弹幕进入大脑：命中语料后在数秒内写出三段回答并带舞台意图（真子进程 LIVE_DRY）", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "live-brain-"));
  const danmaku = path.join(tmp, "danmaku.jsonl");
  const statePath = path.join(tmp, "state.json");
  fs.writeFileSync(danmaku, "");

  const child = spawn(process.execPath, [BRAIN], {
    env: {
      ...process.env,
      LIVE_DRY: "1", // 只走分派/组稿/写 state，不出声不切舞台
      LIVE_STAGE_ROOT: tmp,
      LIVE_DANMAKU: danmaku,
      LIVE_STATE: statePath,
      LIVE_PERSONA: path.join(tmp, "persona.json"),
      LIVE_OUT: path.join(tmp, "out"),
      LIVE_FOLLOWUPS: path.join(tmp, "followups.jsonl"),
      LLM_ENABLED: "0", // 本用例只验关键词命中路径，不碰大模型网关
      LLM_ENV: path.join(tmp, "no-llm.env"),
      LLM_AUDIT: path.join(tmp, "out", "llm-audit.jsonl"),
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let log = "";
  child.stdout.on("data", (d) => (log += d));
  child.stderr.on("data", (d) => (log += d));

  try {
    const started = await waitFor(() => /brain v5 started/.test(log), 10000);
    assert.ok(started, "brain 未在 10s 内启动：" + log.slice(0, 600));

    let idx = 0;
    for (const c of CASES) {
      idx += 1;
      const item = byId.get(c.id);
      assert.ok(item, "语料里应有条目 " + c.id);
      assert.ok(item.hook && item.body && item.cta, `${c.id} 应有 hook/body/cta 三段`);
      const want = [clean(item.hook), clean(item.body), clean(item.cta)].join("");

      const t0 = Date.now();
      fs.appendFileSync(danmaku, JSON.stringify({ user: "tester", text: c.q }) + "\n");
      const st = await waitFor(() => {
        const s = JSON.parse(fs.readFileSync(statePath, "utf8"));
        return s && s.count === idx && s.speaking === false && s.q && s.q.text === c.q ? s : null;
      }, 8000);
      const elapsed = Date.now() - t0;
      assert.ok(st, `第 ${idx} 条弹幕「${c.q}」8s 内没有写回 state：` + log.slice(-600));
      assert.ok(elapsed < 5000, `「${c.q}」回应耗时 ${elapsed}ms 超过 5 秒`);
      assert.notEqual(st.kind, "followup", `「${c.q}」不应掉进待补：` + JSON.stringify(st).slice(0, 300));
      assert.equal(st.obj, c.id, `「${c.q}」应命中 ${c.id}`);
      assert.equal(st.a, want, `「${c.q}」播出文本必须是该条目 hook+body+cta 三段`);
      assert.ok(st.a.startsWith(clean(item.hook)), "三段回答应从 hook 开场");
      assert.ok(st.a.endsWith(clean(item.cta)), "三段回答应以 cta 收尾");

      const seenIntent = await waitFor(() => log.includes(`[[${c.intent}]]`), 2000);
      assert.ok(seenIntent, `「${c.q}」应触发舞台意图 [[${c.intent}]]：` + log.slice(-400));
    }
  } finally {
    child.kill();
    await new Promise((r) => setTimeout(r, 100));
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
