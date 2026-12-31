// ── content-template-instantiation / S-cp-template-instantiation 验收 ────────
//   node --test lib/test/promo-template-instantiate.test.mjs
//
// 判据（blueprint product-blueprints/content-production.yaml S-cp-template-instantiation）：
//   A1 模板库与一份新主题的槽位数据 → 执行一次实例化 → 产出钩子/预热/纯口播/标准片/结尾卡
//      与两档封面，且时长与比例符合清单；
//   A2 槽位缺必填字段 → 执行实例化 → 明确报出缺哪个槽位并中止，不产出半成品（不写 --out）。

import assert from "node:assert/strict";
import { test } from "node:test";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  PROMO_INSTANTIATION_SCHEMA,
  TEMPLATE_MANIFEST_SCHEMA,
  TemplateInstantiateError,
  assertPlanMatchesManifest,
  instantiatePromoTopic,
  validateTemplateManifest,
  validateTopicSlots,
} from "../promo-template-instantiate.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, "..", "..");
const CLI = path.join(REPO, "scripts", "instantiate-promo-topic.mjs");
const REAL_MANIFEST = path.join(
  os.homedir(),
  "finddata",
  "tide-video-preproduction",
  "output",
  "content",
  "PROMO-TEMPLATES",
  "template-manifest.json",
);

const REQ = (...ids) => ids.map((id) => ({ id, required: true }));

const MANIFEST = {
  schema: TEMPLATE_MANIFEST_SCHEMA,
  version: "1.0.0",
  templates: [
    {
      id: "T01",
      name: "去品牌名 3 秒钩子（3 变体）",
      duration: 9.0,
      aspectRatios: ["9:16"],
      slots: [...REQ("hook", "voiceover", "captions"), { id: "body", required: false }],
    },
    {
      id: "T02",
      name: "直播/产品 15 秒预热导流",
      duration: 15.0,
      aspectRatios: ["9:16"],
      slots: REQ("hook", "body", "proof", "cta", "voiceover", "captions", "cover"),
    },
    {
      id: "T03",
      name: "15 秒纯音频口播",
      duration: 15.0,
      aspectRatios: ["audio-only", "9:16", "16:9"],
      slots: REQ("hook", "body", "cta", "voiceover", "captions"),
    },
    {
      id: "T04",
      name: "30 秒标准产品片槽位（可复用结构）",
      duration: 30.0,
      aspectRatios: ["9:16", "16:9"],
      slots: REQ("hook", "body", "proof", "cta", "voiceover", "captions", "cover"),
    },
    {
      id: "T05",
      name: "5 秒结尾卡",
      duration: 5.0,
      aspectRatios: ["16:9", "9:16"],
      slots: REQ("body", "proof", "cta"),
    },
  ],
};

const TOPIC = {
  id: "topic-demo",
  title: "新主题槽位样例",
  hooks: [
    { lines: ["第一个钩子，", "一句话"] },
    { lines: ["第二个钩子，", "反常识"] },
    { lines: ["第三个钩子，", "留悬念"] },
  ],
  teaser: {
    body_headline: "一句话讲清是什么",
    body_sub: "凭什么做到",
    cta_line1: "评论区聊聊你的场景",
    cta_line2: "关注不迷路",
    voice: ["L01 钩子", "L02 本体", "L05 证明", "L09 收尾"],
    cues: ["0.00–3.00 第一个钩子", "3.00–15.00 本体与收尾"],
  },
  proof: { kind: "schematic", badge: "示意 · 非真实界面/数据" },
  cover: { title_3x4: "3:4 封面主标题", subtitle_3x4: "副标", title_16x9: "16:9 封面主标题" },
  endcard: {
    wordmark: "Tide",
    hierarchy: ["寻数科技", "千面 FACET", "潮汐 Tide"],
    positioning: "潮汐 Tide 是千面 FACET 上的 NDD 方案，不是 FACET 的全部",
    cta1: "评论区聊聊你的场景",
    cta2: "关注不迷路",
  },
};

function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "promo-instantiate-"));
}

function writeJson(dir, name, obj) {
  const p = path.join(dir, name);
  fs.writeFileSync(p, JSON.stringify(obj, null, 2));
  return p;
}

function runCli(args) {
  return spawnSync(process.execPath, [CLI, ...args], { cwd: REPO, encoding: "utf8", timeout: 30000 });
}

test("A1 新主题实例化：产出 T01–T05 五个模板 + 3:4/16:9 两档封面，时长与比例符合清单", () => {
  const plan = instantiatePromoTopic({ manifest: MANIFEST, topic: TOPIC, now: "2027-01-01T07:00:00Z" });
  assert.equal(plan.schema, PROMO_INSTANTIATION_SCHEMA);
  assert.equal(plan.topic.id, "topic-demo");
  assert.deepEqual(
    plan.artifacts.map((a) => a.template_id),
    ["T01", "T02", "T03", "T04", "T05"],
  );
  assert.deepEqual(
    plan.artifacts.map((a) => a.duration_sec),
    [9.0, 15.0, 15.0, 30.0, 5.0],
  );
  assert.deepEqual(plan.artifacts[0].aspect_ratios, ["9:16"]);
  assert.deepEqual(plan.artifacts[2].aspect_ratios, ["audio-only", "9:16", "16:9"]);
  assert.equal(plan.artifacts[2].kind, "audio");
  assert.equal(plan.artifacts[0].kind, "video");
  assert.deepEqual(plan.artifacts[3].aspect_ratios, ["9:16", "16:9"]);
  assert.deepEqual(plan.artifacts[4].aspect_ratios, ["16:9", "9:16"]);
  assert.equal(plan.covers.length, 2);
  assert.deepEqual(
    plan.covers.map((c) => c.aspect_ratio),
    ["3:4", "16:9"],
  );
  assert.equal(plan.covers[0].title, "3:4 封面主标题");
  assert.equal(plan.covers[1].title, "16:9 封面主标题");
  assert.equal(assertPlanMatchesManifest(plan, MANIFEST), true);

  // CLI：--out 落盘计划 JSON，exit 0。
  const dir = tmpDir();
  const manifestPath = writeJson(dir, "template-manifest.json", MANIFEST);
  const topicPath = writeJson(dir, "topic.json", TOPIC);
  const outFile = path.join(dir, "plan.json");
  const r = runCli(["--manifest", manifestPath, "--topic", topicPath, "--out", outFile]);
  assert.equal(r.status, 0, `stdout:\n${r.stdout}\nstderr:\n${r.stderr}`);
  assert.match(r.stdout, /promo-instantiation\/1  topic=topic-demo  templates=5  covers=2/);
  assert.match(r.stdout, /\[T01\].*duration=9s.*ratios=9:16/);
  assert.match(r.stdout, /\[T03\].*duration=15s.*ratios=audio-only \/ 9:16 \/ 16:9/);
  assert.match(r.stdout, /\[T05\].*duration=5s.*ratios=16:9 \/ 9:16/);
  assert.match(r.stdout, /\[cover-3x4\] 3:4 1080x1440/);
  const saved = JSON.parse(fs.readFileSync(outFile, "utf8"));
  assert.equal(saved.schema, PROMO_INSTANTIATION_SCHEMA);
  assert.equal(saved.artifacts.length, 5);
  assert.equal(saved.covers.length, 2);
});

test("A2 槽位缺必填字段：明确报出缺哪个槽位并中止，不产出半成品（不写 --out）", () => {
  const die = {
    ...TOPIC,
    teaser: { ...TOPIC.teaser, body_headline: "" },
    proof: { kind: "schematic" }, // 示意画面没有「示意」角标
  };
  const missing = validateTopicSlots(die);
  assert.ok(missing.some((m) => m.slot === "body" && m.field === "topic.teaser.body_headline"));
  assert.ok(missing.some((m) => m.slot === "proof" && m.field === "topic.proof.badge"));

  assert.throws(
    () => instantiatePromoTopic({ manifest: MANIFEST, topic: die }),
    (e) => {
      assert.ok(e instanceof TemplateInstantiateError);
      assert.equal(e.code, "TEMPLATE_SLOT_MISSING");
      assert.match(e.message, /缺少必填槽位/);
      assert.match(e.message, /body（topic\.teaser\.body_headline）/);
      assert.match(e.message, /proof（topic\.proof\.badge）/);
      assert.match(e.message, /中止/);
      assert.ok(e.details.missing.length >= 2);
      return true;
    },
  );

  const dir = tmpDir();
  const manifestPath = writeJson(dir, "template-manifest.json", MANIFEST);
  const topicPath = writeJson(dir, "topic.json", die);
  const outFile = path.join(dir, "plan.json");
  const r = runCli(["--manifest", manifestPath, "--topic", topicPath, "--out", outFile]);
  assert.equal(r.status, 1, `stdout:\n${r.stdout}\nstderr:\n${r.stderr}`);
  assert.match(r.stderr, /TEMPLATE_SLOT_MISSING/);
  assert.match(r.stderr, /body（topic\.teaser\.body_headline）/);
  assert.equal(fs.existsSync(outFile), false, "缺槽位时不得写出半成品计划");
  assert.equal(fs.existsSync(`${outFile}.tmp`), false);
});

test("真实模板库（若在本机）：template-manifest.json 五模板时长/比例与清单逐项一致", () => {
  if (!fs.existsSync(REAL_MANIFEST)) return;
  const manifest = JSON.parse(fs.readFileSync(REAL_MANIFEST, "utf8"));
  assert.equal(validateTemplateManifest(manifest).templates, 5);
  const plan = instantiatePromoTopic({ manifest, topic: TOPIC });
  assert.deepEqual(
    plan.artifacts.map((a) => a.template_id),
    ["T01", "T02", "T03", "T04", "T05"],
  );
  assert.deepEqual(
    plan.artifacts.map((a) => a.duration_sec),
    [9.0, 15.0, 15.0, 30.0, 5.0],
  );
  assert.equal(plan.covers.length, 2);
  assert.equal(assertPlanMatchesManifest(plan, manifest), true);
});

test("错误边界：清单 schema/条目不合法、topic 非对象、计划与清单不一致、CLI 参数/读盘错误", () => {
  assert.throws(() => validateTemplateManifest({ schema: "other/1", templates: [] }), (e) => e.code === "TEMPLATE_MANIFEST_INVALID");
  assert.throws(
    () => validateTemplateManifest({ schema: TEMPLATE_MANIFEST_SCHEMA, templates: [{ id: "T01" }] }),
    (e) => e.code === "TEMPLATE_MANIFEST_INVALID",
  );
  assert.throws(() => instantiatePromoTopic({ manifest: MANIFEST, topic: null }), (e) => e.code === "TOPIC_INVALID");

  const plan = instantiatePromoTopic({ manifest: MANIFEST, topic: TOPIC });
  const tampered = { ...plan, artifacts: plan.artifacts.map((a) => (a.template_id === "T04" ? { ...a, duration_sec: 31 } : a)) };
  assert.throws(() => assertPlanMatchesManifest(tampered, MANIFEST), (e) => e.code === "TEMPLATE_PLAN_MISMATCH");

  const dir = tmpDir();
  assert.equal(runCli([]).status, 2);
  const bad = path.join(dir, "bad.json");
  fs.writeFileSync(bad, "{oops");
  assert.equal(runCli(["--manifest", bad, "--topic", bad]).status, 2);
  assert.equal(runCli(["--manifest", path.join(dir, "nope.json"), "--topic", bad]).status, 2);
});
