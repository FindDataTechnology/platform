// lib/video-creation-job-queue —— 剧创生成任务提交/轮询/取回账本
// （product-blueprints/video-creation.yaml us-jc-job-submit-poll / us-jc-quota-honest）。
import test from "node:test";
import assert from "node:assert/strict";
import {
  JOB_STATUS,
  MISSING_LABELS,
  VideoGenerationJobQueue,
  VideoJobError,
} from "./video-creation-job-queue.js";

const ASSET = {
  asset_id: "fda63304",
  file_path: "/domain-demo/video-creation/shot0.png",
  mime: "image/png",
  width: 1024,
  height: 1024,
};

function makeQueue(overrides = {}) {
  return new VideoGenerationJobQueue({
    startingQuota: 5,
    lanes: {
      generate: { available: true, cost: 1 },
      i2v: { available: true, cost: 2 },
      "lane-down": { available: false, cost: 1 },
    },
    ...overrides,
  });
}

const SUBMIT = {
  prompt: "第 0 镜·生成提示词：赛博夜航，霓虹夜色城市上空",
  lane: "generate",
  width: 1024,
  height: 1024,
  job_id: "job-1",
  ts: "2026-12-28T01:00:00Z",
};

const CREATOR = Object.freeze({ email: "creator@example.com" });
const AUTH = Object.freeze({ user: CREATOR });

function throwsCode(fn, code, messageIncludes) {
  let err;
  try {
    fn();
  } catch (e) {
    err = e;
  }
  assert.ok(err instanceof VideoJobError, `应抛 VideoJobError，实际：${err?.name ?? err}`);
  assert.equal(err.code, code);
  if (messageIncludes) assert.ok(err.message.includes(messageIncludes), `message 应含「${messageIncludes}」：${err.message}`);
  return err;
}

test("submit 建 running 任务并只写一条 GENERATE 流水；poll 进行中→completed 后取回 asset", () => {
  const queue = makeQueue();
  const job = queue.submit(SUBMIT, AUTH);
  assert.equal(job.job_id, "job-1");
  assert.equal(job.status, JOB_STATUS.RUNNING);
  assert.equal(job.status_label, "进行中");
  assert.equal(job.progress, 0);
  assert.equal(job.asset, null);
  assert.equal(job.charged_units, 1);
  assert.equal(job.created_at, SUBMIT.ts);

  assert.deepEqual(queue.quota(), { starting: 5, spent: 1, remaining: 4 });
  assert.deepEqual(queue.billing(), [
    { seq: 1, type: "GENERATE", job_id: "job-1", lane: "generate", route: null, units: 1, ts: SUBMIT.ts },
  ]);

  const firstPoll = queue.poll("job-1");
  assert.equal(firstPoll.status, "running");
  assert.equal(firstPoll.status_label, "进行中");
  throwsCode(() => queue.retrieveAsset("job-1"), "JOB_NOT_COMPLETED", "任务尚未完成");

  const completed = queue.complete("job-1", { asset: ASSET, ts: "2026-12-28T01:00:30Z" });
  assert.equal(completed.status, "completed");
  assert.equal(completed.status_label, "已完成");
  assert.equal(completed.progress, 100);
  assert.deepEqual(completed.asset, ASSET);
  assert.equal(completed.completed_at, "2026-12-28T01:00:30Z");

  const donePoll = queue.poll("job-1");
  assert.equal(donePoll.status, "completed");
  assert.equal(donePoll.status_label, "已完成");
  assert.deepEqual(donePoll.asset, ASSET);
  assert.deepEqual(queue.retrieveAsset("job-1"), ASSET);
  // 完成/取回不新增流水、不扣额度。
  assert.equal(queue.billing().length, 1);
  assert.deepEqual(queue.quota(), { starting: 5, spent: 1, remaining: 4 });
});

test("轮询只读：任务未完成时反复 poll / capabilities / 取产物失败都不写流水不改额度不改任务", () => {
  const queue = makeQueue();
  const submitted = queue.submit(SUBMIT, AUTH);
  const billingAfterSubmit = JSON.stringify(queue.billing());
  const quotaAfterSubmit = JSON.stringify(queue.quota());

  for (let i = 0; i < 6; i += 1) {
    const snapshot = queue.poll("job-1");
    assert.deepEqual(snapshot, submitted, `第 ${i + 1} 次轮询的任务快照必须与提交时一致（含 updated_at）`);
    assert.equal(JSON.stringify(queue.billing()), billingAfterSubmit, "轮询不得追加计费流水");
    assert.equal(JSON.stringify(queue.quota()), quotaAfterSubmit, "轮询不得改变额度");
  }
  const caps = queue.capabilities();
  assert.equal(caps.lanes.find((l) => l.lane === "generate").available, true);
  assert.equal(caps.lanes.find((l) => l.lane === "lane-down").available, false);
  assert.equal(JSON.stringify(queue.billing()), billingAfterSubmit, "能力探测不得产生流水");
  assert.equal(JSON.stringify(queue.quota()), quotaAfterSubmit);
  throwsCode(() => queue.retrieveAsset("job-1"), "JOB_NOT_COMPLETED");
  assert.equal(JSON.stringify(queue.billing()), billingAfterSubmit);
  assert.equal(JSON.stringify(queue.quota()), quotaAfterSubmit);
  assert.equal(queue.billing().length, 1);
  assert.equal(queue.billing()[0].type, "GENERATE");
});

test("完成回调必须带 asset_id 与 file_path；缺字段报 INVALID_ASSET 且任务仍是进行中", () => {
  const queue = makeQueue();
  queue.submit(SUBMIT, AUTH);
  throwsCode(() => queue.complete("job-1", { asset: { asset_id: "a-1" } }), "INVALID_ASSET", "file_path");
  throwsCode(() => queue.complete("job-1", { asset: { file_path: "/x.png" } }), "INVALID_ASSET", "asset_id");
  throwsCode(() => queue.complete("job-1", { asset: {} }), "INVALID_ASSET");
  throwsCode(() => queue.complete("job-1", {}), "INVALID_ASSET");
  assert.equal(queue.poll("job-1").status, "running");
  const completed = queue.complete("job-1", { asset: ASSET, ts: "2026-12-28T01:00:10Z" });
  assert.equal(completed.status, "completed");
  throwsCode(() => queue.complete("job-1", { asset: ASSET }), "JOB_NOT_OPEN", "终态");
});

test("失败回调明确记录原因、无占位 asset；取产物报 JOB_FAILED；终态不可完成/再失败", () => {
  const queue = makeQueue();
  queue.submit(SUBMIT, AUTH);
  throwsCode(() => queue.fail("job-1", {}), "MISSING_FAILURE_REASON");
  const failed = queue.fail("job-1", { reason: "车道超时", ts: "2026-12-28T01:00:20Z" });
  assert.equal(failed.status, "failed");
  assert.equal(failed.status_label, "失败");
  assert.equal(failed.asset, null);
  assert.deepEqual(failed.error, { code: "GENERATION_FAILED", message: "车道超时" });
  assert.equal(queue.poll("job-1").status_label, "失败");
  throwsCode(() => queue.retrieveAsset("job-1"), "JOB_FAILED", "任务失败");
  throwsCode(() => queue.fail("job-1", { reason: "again" }), "JOB_NOT_OPEN");
  throwsCode(() => queue.complete("job-1", { asset: ASSET }), "JOB_NOT_OPEN");
  assert.equal(queue.billing().length, 1);
});

test("未知任务号 poll/retrieveAsset/complete/fail 明确报 JOB_NOT_FOUND（任务不存在）", () => {
  const queue = makeQueue();
  for (const fn of [
    () => queue.poll("ghost"),
    () => queue.retrieveAsset("ghost"),
    () => queue.complete("ghost", { asset: ASSET }),
    () => queue.fail("ghost", { reason: "x" }),
  ]) {
    const err = throwsCode(fn, "JOB_NOT_FOUND", "任务不存在");
    assert.ok(err.message.includes("ghost"));
  }
  assert.equal(queue.job("ghost"), null);
  assert.equal(queue.billing().length, 0);
  assert.equal(queue.quota().spent, 0);
});

test("拒绝路径不建任务不扣额度：缺 prompt、车道不可用、额度不足、重复任务号", () => {
  const queue = makeQueue({ startingQuota: 1 });
  throwsCode(() => queue.submit({ ...SUBMIT, job_id: "no-prompt", prompt: "   " }, AUTH), "MISSING_PROMPT");
  const laneDown = throwsCode(() => queue.submit({ ...SUBMIT, job_id: "bad-lane", lane: "lane-down" }, AUTH), "LANE_UNAVAILABLE", "车道不可用");
  assert.equal(laneDown.missing, "lane");
  assert.equal(laneDown.missing_label, MISSING_LABELS.lane);
  const unknownLane = throwsCode(() => queue.submit({ ...SUBMIT, job_id: "unknown-lane", lane: "nope" }, AUTH), "LANE_UNAVAILABLE");
  assert.equal(unknownLane.missing, "lane");
  assert.equal(queue.jobs().length, 0);
  assert.equal(queue.billing().length, 0);
  assert.deepEqual(queue.quota(), { starting: 1, spent: 0, remaining: 1 });

  const first = queue.submit(SUBMIT, AUTH);
  assert.equal(first.job_id, "job-1");
  assert.deepEqual(queue.quota(), { starting: 1, spent: 1, remaining: 0 });
  // 重复任务号拒绝且不再计费。
  throwsCode(() => queue.submit({ ...SUBMIT, prompt: "another" }, AUTH), "DUPLICATE_JOB_ID", "任务已存在");
  // 额度耗尽拒绝且不建任务。
  const noQuota = throwsCode(() => queue.submit({ ...SUBMIT, job_id: "job-2" }, AUTH), "INSUFFICIENT_QUOTA", "额度不足");
  assert.equal(noQuota.missing, "quota");
  assert.equal(noQuota.missing_label, MISSING_LABELS.quota);
  assert.equal(queue.jobs().length, 1);
  assert.equal(queue.billing().length, 1);
  assert.deepEqual(queue.quota(), { starting: 1, spent: 1, remaining: 0 });
});

test("未登录拒绝：LOGIN_REQUIRED 说明缺登录态（missing=login），不建任务、不写流水、不扣额度", () => {
  const queue = makeQueue();
  for (const opts of [undefined, {}, { user: null }, { user: { email: "   " } }]) {
    const err = throwsCode(() => queue.submit(SUBMIT, opts), "LOGIN_REQUIRED", "登录态");
    assert.ok(err.message.includes("未登录"), `message 应含「未登录」：${err.message}`);
    assert.equal(err.missing, "login");
    assert.equal(err.missing_label, "登录态");
    assert.deepEqual(err.toJSON(), {
      code: "LOGIN_REQUIRED",
      message: err.message,
      missing: "login",
      missing_label: "登录态",
    });
  }
  assert.equal(queue.jobs().length, 0);
  assert.equal(queue.billing().length, 0);
  assert.deepEqual(queue.quota(), { starting: 5, spent: 0, remaining: 5 });
  // 拒绝不占任务号：首个受理任务仍从 job-000001 起。
  const first = queue.submit({ ...SUBMIT, job_id: undefined }, AUTH);
  assert.equal(first.job_id, "job-000001");
});

test("任一拒绝形态都不产生计费记录：登录缺失 / 车道不可用 / 额度不足 / 参数非法 / 重复任务号", () => {
  const queue = makeQueue({ startingQuota: 1 });
  const snapshot = () => JSON.stringify({ billing: queue.billing(), quota: queue.quota(), jobs: queue.jobs() });
  const before = snapshot();
  const rejections = [
    [() => queue.submit(SUBMIT), "LOGIN_REQUIRED"],
    [() => queue.submit({ ...SUBMIT, prompt: "" }, AUTH), "MISSING_PROMPT"],
    [() => queue.submit({ ...SUBMIT, prompt: 42 }, AUTH), "INVALID_PROMPT"],
    [() => queue.submit({ ...SUBMIT, lane: "" }, AUTH), "MISSING_LANE"],
    [() => queue.submit({ ...SUBMIT, lane: "lane-down" }, AUTH), "LANE_UNAVAILABLE"],
    [() => queue.submit({ ...SUBMIT, lane: "nope" }, AUTH), "LANE_UNAVAILABLE"],
    [() => queue.submit({ ...SUBMIT, job_id: 123 }, AUTH), "INVALID_JOB_ID"],
    [() => queue.submit({ ...SUBMIT, ts: "not-a-date" }, AUTH), "INVALID_TS"],
  ];
  for (const [fn, code] of rejections) throwsCode(fn, code);
  assert.equal(snapshot(), before);
  assert.equal(queue.jobs().length, 0);
  assert.equal(queue.billing().length, 0);
  assert.deepEqual(queue.quota(), { starting: 1, spent: 0, remaining: 1 });

  // 受理一单后额度耗尽：额度不足与重复任务号拒绝都不改账单、额度与任务列表。
  queue.submit(SUBMIT, AUTH);
  const afterFirst = snapshot();
  const noQuota = throwsCode(() => queue.submit({ ...SUBMIT, job_id: "job-2" }, AUTH), "INSUFFICIENT_QUOTA");
  assert.equal(noQuota.missing, "quota");
  assert.equal(noQuota.missing_label, "额度");
  throwsCode(() => queue.submit({ ...SUBMIT, prompt: "again" }, AUTH), "DUPLICATE_JOB_ID");
  assert.equal(snapshot(), afterFirst);
  assert.equal(queue.jobs().length, 1);
  assert.equal(queue.billing().length, 1);
  assert.equal(queue.billing()[0].job_id, "job-1");
  assert.deepEqual(queue.quota(), { starting: 1, spent: 1, remaining: 0 });
});

test("自动任务号按序生成、jobs 可按状态过滤、非法状态报 INVALID_STATUS、billing 可按 job_id 过滤", () => {
  const queue = makeQueue();
  const a = queue.submit({ ...SUBMIT, job_id: undefined }, AUTH);
  const b = queue.submit({ ...SUBMIT, job_id: undefined }, AUTH);
  assert.equal(a.job_id, "job-000001");
  assert.equal(b.job_id, "job-000002");
  queue.complete(a.job_id, { asset: ASSET });
  queue.fail(b.job_id, { reason: "失败" });
  assert.deepEqual(queue.jobs({ status: "completed" }).map((j) => j.job_id), ["job-000001"]);
  assert.deepEqual(queue.jobs({ status: "failed" }).map((j) => j.job_id), ["job-000002"]);
  assert.equal(queue.jobs().length, 2);
  throwsCode(() => queue.jobs({ status: "bogus" }), "INVALID_STATUS");
  assert.equal(queue.billing({ job_id: "job-000001" }).length, 1);
  assert.equal(queue.billing({ job_id: "job-000001" })[0].job_id, "job-000001");
  assert.equal(queue.billing().length, 2);
});