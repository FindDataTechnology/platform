// lib/video-creation-script-breakdown —— 一句剧本 → 结构化分镜与生成提示词
// （product-blueprints/video-creation.yaml us-jc-script-structured）。
import test from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_STYLE,
  SCHEMA,
  SHOT_SEGMENTS,
  ScriptBreakdownError,
  breakdownScript,
  composePrompt,
  reviseShot,
  shotAt,
  submitShotRender,
  toRenderRequest,
  validateBreakdown,
} from "./video-creation-script-breakdown.js";
import { VideoGenerationJobQueue, VideoJobError } from "./video-creation-job-queue.js";

const STYLE = "电影感写实画风，柔和自然光影，35mm 胶片质感";
const SCRIPT = "赛博夜航；航拍者穿行霓虹夜色中的城市上空";
const CREATOR = { email: "creator@example.com" };

function expectError(fn, code, messagePart = null) {
  let error;
  try {
    fn();
  } catch (err) {
    error = err;
  }
  assert.ok(error instanceof ScriptBreakdownError, `expected ScriptBreakdownError ${code}, got ${error}`);
  assert.equal(error.code, code, `error code: ${error.code} (${error.message})`);
  if (messagePart) assert.ok(error.message.includes(messagePart), `message must include ${messagePart}: ${error.message}`);
  return error;
}

function makeQueue() {
  return new VideoGenerationJobQueue({
    startingQuota: 5,
    lanes: { generate: { available: true, cost: 1 }, i2v: { available: true, cost: 2 } },
  });
}

test("breakdownScript 把一句剧本拆成两镜，每镜含镜号/镜头描述/提示词三段", () => {
  const breakdown = breakdownScript({ script: SCRIPT, style: STYLE });
  assert.equal(breakdown.schema, SCHEMA);
  assert.equal(breakdown.script, SCRIPT);
  assert.equal(breakdown.style, STYLE);
  assert.equal(breakdown.shot_count, 2);
  assert.equal(breakdown.shots.length, 2);
  assert.deepEqual(breakdown.shots, [
    {
      shot_no: 0,
      shot_label: "第 0 镜",
      description: "赛博夜航",
      prompt: `${STYLE}｜赛博夜航`,
    },
    {
      shot_no: 1,
      shot_label: "第 1 镜",
      description: "航拍者穿行霓虹夜色中的城市上空",
      prompt: `${STYLE}｜航拍者穿行霓虹夜色中的城市上空`,
    },
  ]);
  for (const shot of breakdown.shots) {
    for (const segment of SHOT_SEGMENTS) {
      assert.ok(shot[segment.key] !== undefined && shot[segment.key] !== null && shot[segment.key] !== "",
        `每镜必须含${segment.label}（${segment.key}）：${JSON.stringify(shot)}`);
    }
  }
  // 纯 JSON：往返后校验逐字段一致（可再喂给下一步）。
  const roundtrip = validateBreakdown(JSON.parse(JSON.stringify(breakdown)));
  assert.deepEqual(roundtrip, breakdown);
});

test("breakdownScript 的切分与默认风格：子句可分镜、单句保留 1 镜、镜号前缀剥掉、style 可关", () => {
  // 没有句读分隔的一句剧本按子句（，）拆。
  const clause = breakdownScript("赛博夜航，航拍者穿行霓虹夜色中的城市上空");
  assert.equal(clause.shot_count, 2);
  assert.deepEqual(clause.shots.map((s) => s.description), ["赛博夜航", "航拍者穿行霓虹夜色中的城市上空"]);
  assert.equal(clause.style, DEFAULT_STYLE);
  assert.equal(clause.shots[0].prompt, `${DEFAULT_STYLE}｜赛博夜航`);

  // 单个镜头（没有可切分的分隔符）不硬拆。
  const single = breakdownScript("赛博夜航");
  assert.equal(single.shot_count, 1);
  assert.equal(single.shots[0].description, "赛博夜航");

  // 剧本自带「第 N 镜：」前缀时剥掉标签，镜号仍由结构给。
  const labelled = breakdownScript({
    script: "第0镜：赛博夜航；第1镜：航拍者穿行霓虹夜色中的城市上空",
    style: STYLE,
  });
  assert.deepEqual(labelled.shots.map((s) => s.description), ["赛博夜航", "航拍者穿行霓虹夜色中的城市上空"]);
  assert.deepEqual(labelled.shots.map((s) => s.shot_no), [0, 1]);

  // style 显式给空串：提示词不加前缀，就是镜头描述。
  const plain = breakdownScript({ script: SCRIPT, style: "" });
  assert.equal(plain.shots[0].prompt, "赛博夜航");
  assert.equal(composePrompt("", "赛博夜航"), "赛博夜航");
});

test("breakdownScript 接受显式分镜：缺提示词按风格派生，显式提示词原样保留", () => {
  const explicit = breakdownScript({
    script: SCRIPT,
    style: STYLE,
    shots: [
      { description: "赛博夜航" },
      { shot_no: 1, description: "航拍者穿行霓虹夜色中的城市上空", prompt: "自定义提示词：霓虹夜航俯拍" },
    ],
  });
  assert.equal(explicit.shot_count, 2);
  assert.equal(explicit.shots[0].shot_no, 0);
  assert.equal(explicit.shots[0].prompt, `${STYLE}｜赛博夜航`);
  assert.equal(explicit.shots[1].shot_no, 1);
  assert.equal(explicit.shots[1].prompt, "自定义提示词：霓虹夜航俯拍");
  assert.deepEqual(validateBreakdown(explicit), explicit);
});

test("breakdownScript 拒绝空剧本/非法输入/空分镜，具名报错", () => {
  expectError(() => breakdownScript("   "), "MISSING_SCRIPT", "script");
  expectError(() => breakdownScript({ script: "" }), "MISSING_SCRIPT");
  expectError(() => breakdownScript(null), "INVALID_SCRIPT");
  expectError(() => breakdownScript(123), "INVALID_SCRIPT");
  expectError(() => breakdownScript([SCRIPT]), "INVALID_SCRIPT");
  expectError(() => breakdownScript({ script: SCRIPT, style: 123 }), "INVALID_STYLE");
  expectError(() => breakdownScript({ script: SCRIPT, shots: [] }), "MISSING_SHOTS");
  expectError(() => breakdownScript({ script: SCRIPT, shots: [{ shot_no: 0 }] }), "SHOT_MISSING_DESCRIPTION", "第 0 镜");
  expectError(() => breakdownScript({ script: SCRIPT, shots: ["赛博夜航"] }), "INVALID_SHOT");
});

test("validateBreakdown 拒绝缺段与镜号漂移（缺描述/缺提示词/不连续/非法镜号）", () => {
  const ok = breakdownScript({ script: SCRIPT, style: STYLE });

  expectError(() => validateBreakdown(null), "INVALID_BREAKDOWN");
  expectError(() => validateBreakdown({ ...ok, schema: "other/1" }), "INVALID_BREAKDOWN", "schema");
  expectError(() => validateBreakdown({ ...ok, script: " " }), "MISSING_SCRIPT");
  expectError(() => validateBreakdown({ ...ok, shots: [] }), "MISSING_SHOTS");
  expectError(() => validateBreakdown({ ...ok, shots: ["x"] }), "INVALID_SHOT");

  const noDesc = { ...ok, shots: [{ shot_no: 0, prompt: "p" }] };
  expectError(() => validateBreakdown(noDesc), "SHOT_MISSING_DESCRIPTION", "第 0 镜");
  const noPrompt = { ...ok, shots: [{ shot_no: 0, description: "赛博夜航" }] };
  expectError(() => validateBreakdown(noPrompt), "SHOT_MISSING_PROMPT", "第 0 镜");
  const blankPrompt = { ...ok, shots: [{ ...ok.shots[0], prompt: "   " }] };
  expectError(() => validateBreakdown(blankPrompt), "SHOT_MISSING_PROMPT");

  const gap = { ...ok, shots: [ok.shots[0], { ...ok.shots[1], shot_no: 3 }] };
  expectError(() => validateBreakdown(gap), "SHOT_NO_NOT_SEQUENTIAL", "第 1 个分镜的 shot_no=3");
  const duplicate = { ...ok, shots: [ok.shots[0], { ...ok.shots[1], shot_no: 0 }] };
  expectError(() => validateBreakdown(duplicate), "SHOT_NO_NOT_SEQUENTIAL");

  expectError(() => validateBreakdown({ ...ok, shots: [{ ...ok.shots[0], shot_no: -1 }] }), "SHOT_INVALID_NO");
  expectError(() => validateBreakdown({ ...ok, shots: [{ ...ok.shots[0], shot_no: 1.5 }] }), "SHOT_INVALID_NO");
  expectError(() => validateBreakdown({ ...ok, shots: [{ ...ok.shots[0], shot_no: "第一镜" }] }), "SHOT_INVALID_NO");
});

test("shotAt 按镜号取镜（数字串也可），未知镜号 SHOT_NOT_FOUND 并列可用镜号", () => {
  const breakdown = breakdownScript({ script: SCRIPT, style: STYLE });
  assert.deepEqual(shotAt(breakdown, 0), breakdown.shots[0]);
  assert.deepEqual(shotAt(breakdown, "1"), breakdown.shots[1]);
  const err = expectError(() => shotAt(breakdown, 9), "SHOT_NOT_FOUND", "第 9 镜");
  assert.deepEqual(err.available, [0, 1]);
  expectError(() => shotAt(breakdown, -1), "SHOT_INVALID_NO");
});

test("reviseShot 在同一份结构上改写：描述联动提示词、显式提示词保留、原结构不变", () => {
  const original = breakdownScript({ script: SCRIPT, style: STYLE });
  const snapshot = JSON.stringify(original);

  const revised = reviseShot(original, 1, { description: "航拍者掠过霓虹立交桥上空" });
  assert.equal(JSON.stringify(original), snapshot, "reviseShot 不得改写原拆解产物");
  assert.equal(revised.shots[1].shot_no, 1);
  assert.equal(revised.shots[1].description, "航拍者掠过霓虹立交桥上空");
  assert.equal(revised.shots[1].prompt, `${STYLE}｜航拍者掠过霓虹立交桥上空`);
  assert.deepEqual(revised.shots[0], original.shots[0], "其余镜头原样保留");
  assert.deepEqual(validateBreakdown(revised), revised);

  const customPrompt = reviseShot(original, 0, { prompt: "长曝光霓虹夜景，35mm" });
  assert.equal(customPrompt.shots[0].description, original.shots[0].description);
  assert.equal(customPrompt.shots[0].prompt, "长曝光霓虹夜景，35mm");

  expectError(() => reviseShot(original, 0, {}), "EMPTY_PATCH");
  expectError(() => reviseShot(original, 0, null), "INVALID_PATCH");
  expectError(() => reviseShot(original, 0, { description: "  " }), "SHOT_MISSING_DESCRIPTION");
  expectError(() => reviseShot(original, 0, { prompt: "" }), "SHOT_MISSING_PROMPT");
  expectError(() => reviseShot(original, 5, { prompt: "x" }), "SHOT_NOT_FOUND");
});

test("toRenderRequest 原样携带 shot.prompt 与默认/自定义参数；非法尺寸具名拒绝", () => {
  const breakdown = breakdownScript({ script: SCRIPT, style: STYLE });
  const request = toRenderRequest(breakdown, 0);
  assert.equal(request.shot_no, 0);
  assert.equal(request.shot_label, "第 0 镜");
  assert.equal(request.description, "赛博夜航");
  assert.equal(request.prompt, breakdown.shots[0].prompt);
  assert.equal(request.lane, "generate");
  assert.equal(request.width, 1024);
  assert.equal(request.height, 1024);

  const custom = toRenderRequest(breakdown, 1, { lane: " i2v ", width: "960", height: 960, route: "i2v" });
  assert.equal(custom.shot_no, 1);
  assert.equal(custom.prompt, breakdown.shots[1].prompt);
  assert.equal(custom.lane, "i2v");
  assert.equal(custom.width, 960);
  assert.equal(custom.height, 960);
  assert.equal(custom.route, "i2v");

  expectError(() => toRenderRequest(breakdown, 0, { width: 0 }), "INVALID_SIZE", "width");
  expectError(() => toRenderRequest(breakdown, 0, { height: 1.5 }), "INVALID_SIZE", "height");
  expectError(() => toRenderRequest(breakdown, 7), "SHOT_NOT_FOUND");
});

test("submitShotRender 把拆解提示词逐字提交渲染队列，产出可回取的 asset", () => {
  const breakdown = breakdownScript({ script: SCRIPT, style: STYLE });
  const queue = makeQueue();

  const first = submitShotRender(breakdown, 0, queue, { user: CREATOR, job_id: "job-script-0", ts: "2026-12-28T03:00:00Z" });
  assert.equal(first.job.job_id, "job-script-0");
  assert.equal(first.job.status, "running");
  assert.equal(first.job.prompt, breakdown.shots[0].prompt, "渲染任务必须原样接受拆解产物里的提示词");
  assert.equal(first.shot.prompt, breakdown.shots[0].prompt);
  assert.equal(first.request.prompt, breakdown.shots[0].prompt);
  assert.equal(first.job.lane, "generate");
  assert.equal(first.job.width, 1024);
  assert.equal(queue.billing().length, 1);
  assert.equal(queue.quota().remaining, 4);

  const completed = queue.complete("job-script-0", {
    asset: { asset_id: "fda63304", file_path: "/domain-demo/video-creation/shot0.png", width: 1024, height: 1024 },
    ts: "2026-12-28T03:00:30Z",
  });
  assert.equal(completed.status, "completed");
  assert.equal(queue.retrieveAsset("job-script-0").asset_id, "fda63304");

  // 逐镜提交：第 1 镜用第二车道的自定义尺寸，提示词同样逐字一致。
  const second = submitShotRender(breakdown, "1", queue, { user: CREATOR, job_id: "job-script-1", lane: "i2v", width: 960, height: 960 });
  assert.equal(second.job.prompt, breakdown.shots[1].prompt);
  assert.equal(second.job.lane, "i2v");
  assert.equal(queue.jobs().length, 2);
  assert.equal(queue.billing().length, 2);

  // 未知镜号不建任务、不计费。
  expectError(() => submitShotRender(breakdown, 9, queue, { user: CREATOR }), "SHOT_NOT_FOUND");
  assert.equal(queue.jobs().length, 2);
  assert.equal(queue.billing().length, 2);
  expectError(() => submitShotRender(breakdown, 0, null), "RENDER_QUEUE_UNAVAILABLE");
});

test("submitShotRender 透传登录态：缺 user 时按 LOGIN_REQUIRED 拒绝，不建任务不计费", () => {
  const breakdown = breakdownScript({ script: SCRIPT, style: STYLE });
  const queue = makeQueue();
  let error = null;
  try { submitShotRender(breakdown, 0, queue, { job_id: "job-no-login" }); } catch (err) { error = err; }
  assert.ok(error instanceof VideoJobError, `expected VideoJobError, got ${error}`);
  assert.equal(error.code, "LOGIN_REQUIRED");
  assert.equal(error.missing, "login");
  assert.equal(error.missing_label, "登录态");
  assert.equal(queue.jobs().length, 0);
  assert.equal(queue.billing().length, 0);
  assert.equal(queue.quota().remaining, 5);

  // 传 user 后才受理，提示词仍逐字原样进入任务。
  const accepted = submitShotRender(breakdown, 0, queue, { user: { email: "creator@example.com" }, job_id: "job-login-ok" });
  assert.equal(accepted.job.prompt, breakdown.shots[0].prompt);
  assert.equal(queue.jobs().length, 1);
  assert.equal(queue.billing().length, 1);
});

test("嵌套/不可变边界：改写后提交渲染用改后的提示词，未改镜头仍用原提示词", () => {
  const breakdown = breakdownScript({ script: SCRIPT, style: STYLE });
  const revised = reviseShot(breakdown, 0, { description: "赛博夜航·延长版" });
  const queue = makeQueue();
  const a = submitShotRender(revised, 0, queue, { user: CREATOR, job_id: "j-rev-0" });
  const b = submitShotRender(breakdown, 0, queue, { user: CREATOR, job_id: "j-orig-0" });
  assert.equal(a.job.prompt, `${STYLE}｜赛博夜航·延长版`);
  assert.equal(b.job.prompt, `${STYLE}｜赛博夜航`);
  assert.notEqual(a.job.prompt, b.job.prompt);
});