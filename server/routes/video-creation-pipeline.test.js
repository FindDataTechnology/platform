// server/routes/video-creation-pipeline —— 剧创生成任务提交/轮询/取回 REST 面
// （product-blueprints/video-creation.yaml us-jc-job-submit-poll）。
import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { VideoGenerationJobQueue } from "../../lib/video-creation-job-queue.js";
import { registerVideoCreationPipelineRoutes } from "./video-creation-pipeline.js";

function compilePattern(pattern) {
  const names = [];
  const source = pattern.split("/").map((seg) => {
    if (seg.startsWith(":")) {
      names.push(seg.slice(1));
      return "([^/]+)";
    }
    return seg.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  }).join("/");
  return { regex: new RegExp(`^${source}$`), names };
}

function harness(queue = new VideoGenerationJobQueue({
  startingQuota: 5,
  lanes: {
    generate: { available: true, cost: 1 },
    "lane-down": { available: false, cost: 1 },
  },
})) {
  const routes = { get: [], post: [] };
  const app = {
    get: (pattern, handler) => { routes.get.push({ ...compilePattern(pattern), handler }); },
    post: (pattern, handler) => { routes.post.push({ ...compilePattern(pattern), handler }); },
  };
  registerVideoCreationPipelineRoutes({ app, videoGenerationJobs: queue });
  const match = (method, pathname) => {
    for (const r of routes[method] ?? []) {
      const m = r.regex.exec(pathname);
      if (!m) continue;
      const params = Object.fromEntries(r.names.map((name, i) => [name, decodeURIComponent(m[i + 1])]));
      return { handler: r.handler, params };
    }
    return null;
  };
  const call = (method, pathname, body = {}) => {
    const url = new URL(pathname, "http://127.0.0.1");
    const hit = match(method, url.pathname);
    if (!hit) return { statusCode: 404, body: { ok: false, error: { code: "ROUTE_NOT_FOUND" } } };
    let statusCode = 200;
    let json;
    const res = {
      status(code) { statusCode = code; return this; },
      json(payload) { json = payload; return this; },
    };
    hit.handler({ params: hit.params, query: Object.fromEntries(url.searchParams.entries()), body }, res);
    return { statusCode, body: json };
  };
  return { routes, queue, call, match };
}

const ASSET = {
  asset_id: "fda63304",
  file_path: "/domain-demo/video-creation/shot0.png",
  mime: "image/png",
  width: 1024,
  height: 1024,
};

test("POST /api/v1/pipeline/generate 提交 → 轮询 running → complete → 轮询 completed → 取回 asset", () => {
  const { call } = harness();
  const submitted = call("post", "/api/v1/pipeline/generate", {
    prompt: "第 0 镜：赛博夜航",
    lane: "generate",
    width: 1024,
    height: 1024,
    job_id: "job-http-1",
    ts: "2026-12-28T01:00:00Z",
  });
  assert.equal(submitted.statusCode, 200);
  assert.equal(submitted.body.ok, true);
  assert.equal(submitted.body.job.status, "running");
  assert.equal(submitted.body.job.status_label, "进行中");
  assert.equal(submitted.body.job.asset, null);
  assert.deepEqual(submitted.body.quota, { starting: 5, spent: 1, remaining: 4 });

  const poll1 = call("get", "/api/v1/pipeline/generate/jobs/job-http-1");
  assert.equal(poll1.statusCode, 200);
  assert.equal(poll1.body.job.status, "running");

  const early = call("get", "/api/v1/pipeline/generate/jobs/job-http-1/asset");
  assert.equal(early.statusCode, 409);
  assert.equal(early.body.ok, false);
  assert.equal(early.body.error.code, "JOB_NOT_COMPLETED");

  const completed = call("post", "/api/v1/pipeline/generate/jobs/job-http-1/complete", {
    asset: ASSET,
    ts: "2026-12-28T01:00:30Z",
  });
  assert.equal(completed.statusCode, 200);
  assert.equal(completed.body.job.status, "completed");
  assert.equal(completed.body.job.status_label, "已完成");
  assert.equal(completed.body.job.progress, 100);
  assert.deepEqual(completed.body.job.asset, ASSET);

  const poll2 = call("get", "/api/v1/pipeline/generate/jobs/job-http-1");
  assert.equal(poll2.statusCode, 200);
  assert.equal(poll2.body.job.status, "completed");
  const asset = call("get", "/api/v1/pipeline/generate/jobs/job-http-1/asset");
  assert.equal(asset.statusCode, 200);
  assert.deepEqual(asset.body.asset, ASSET);

  const billing = call("get", "/api/v1/pipeline/generate/billing?job_id=job-http-1");
  assert.equal(billing.statusCode, 200);
  assert.equal(billing.body.entries.length, 1);
  assert.equal(billing.body.entries[0].type, "GENERATE");
  assert.equal(billing.body.entries[0].units, 1);
  assert.deepEqual(billing.body.quota, { starting: 5, spent: 1, remaining: 4 });
});

test("轮询只读：同一任务反复 GET jobs/:jobId 与 billing/capabilities 不追加流水、不扣额度", () => {
  const { call } = harness();
  call("post", "/api/v1/pipeline/generate", {
    prompt: "p", job_id: "job-poll", ts: "2026-12-28T01:00:00Z",
  });
  const before = call("get", "/api/v1/pipeline/generate/billing");
  assert.equal(before.body.entries.length, 1);
  const quotaBefore = before.body.quota;

  for (let i = 0; i < 5; i += 1) {
    const poll = call("get", "/api/v1/pipeline/generate/jobs/job-poll");
    assert.equal(poll.statusCode, 200);
    assert.equal(poll.body.job.status, "running");
    assert.deepEqual(poll.body.quota, quotaBefore);
  }
  const caps = call("get", "/api/v1/pipeline/generate/capabilities");
  assert.equal(caps.statusCode, 200);
  assert.equal(caps.body.lanes.find((l) => l.lane === "generate").available, true);
  assert.deepEqual(caps.body.quota, quotaBefore);

  const after = call("get", "/api/v1/pipeline/generate/billing");
  assert.deepEqual(after.body.entries, before.body.entries);
  assert.deepEqual(after.body.quota, quotaBefore);
});

test("错单/拒绝映射：未知任务 404 JOB_NOT_FOUND、车道不可用/额度不足 422、缺 asset 400、终态 409", () => {
  const { call } = harness();
  const missing = call("get", "/api/v1/pipeline/generate/jobs/ghost-404");
  assert.equal(missing.statusCode, 404);
  assert.equal(missing.body.ok, false);
  assert.equal(missing.body.error.code, "JOB_NOT_FOUND");
  assert.ok(missing.body.error.message.includes("任务不存在"));
  assert.ok(missing.body.error.message.includes("ghost-404"));
  assert.equal(call("get", "/api/v1/pipeline/generate/jobs/ghost-404/asset").statusCode, 404);
  assert.equal(call("post", "/api/v1/pipeline/generate/jobs/ghost-404/complete", { asset: ASSET }).statusCode, 404);
  assert.equal(call("post", "/api/v1/pipeline/generate/jobs/ghost-404/fail", { reason: "x" }).statusCode, 404);

  const missingPrompt = call("post", "/api/v1/pipeline/generate", { lane: "generate" });
  assert.equal(missingPrompt.statusCode, 400);
  assert.equal(missingPrompt.body.error.code, "MISSING_PROMPT");

  const laneDown = call("post", "/api/v1/pipeline/generate", { prompt: "p", lane: "lane-down" });
  assert.equal(laneDown.statusCode, 422);
  assert.equal(laneDown.body.error.code, "LANE_UNAVAILABLE");
  assert.ok(laneDown.body.error.message.includes("lane-down"));

  // 5 units 额度：先提交 5 次消耗完，再提交得到 422 INSUFFICIENT_QUOTA。
  for (let i = 0; i < 5; i += 1) {
    assert.equal(call("post", "/api/v1/pipeline/generate", { prompt: "p", job_id: `fill-${i}` }).statusCode, 200);
  }
  const noQuota = call("post", "/api/v1/pipeline/generate", { prompt: "p", job_id: "over" });
  assert.equal(noQuota.statusCode, 422);
  assert.equal(noQuota.body.error.code, "INSUFFICIENT_QUOTA");
  assert.equal(call("get", "/api/v1/pipeline/generate/jobs").body.jobs.length, 5);

  const dup = call("post", "/api/v1/pipeline/generate", { prompt: "p", job_id: "fill-0" });
  assert.equal(dup.statusCode, 409);
  assert.equal(dup.body.error.code, "DUPLICATE_JOB_ID");

  const badAsset = call("post", "/api/v1/pipeline/generate/jobs/fill-0/complete", {
    asset: { asset_id: "x" },
  });
  assert.equal(badAsset.statusCode, 400);
  assert.equal(badAsset.body.error.code, "INVALID_ASSET");

  assert.equal(call("post", "/api/v1/pipeline/generate/jobs/fill-0/complete", { asset: ASSET }).statusCode, 200);
  const again = call("post", "/api/v1/pipeline/generate/jobs/fill-0/complete", { asset: ASSET });
  assert.equal(again.statusCode, 409);
  assert.equal(again.body.error.code, "JOB_NOT_OPEN");

  const failed = call("post", "/api/v1/pipeline/generate/jobs/fill-1/fail", { reason: "车道超时" });
  assert.equal(failed.statusCode, 200);
  assert.equal(failed.body.job.status, "failed");
  assert.equal(failed.body.job.asset, null);
  const failedAsset = call("get", "/api/v1/pipeline/generate/jobs/fill-1/asset");
  assert.equal(failedAsset.statusCode, 409);
  assert.equal(failedAsset.body.error.code, "JOB_FAILED");

  const badStatus = call("get", "/api/v1/pipeline/generate/jobs?status=bogus");
  assert.equal(badStatus.statusCode, 400);
  assert.equal(badStatus.body.error.code, "INVALID_STATUS");
});

test("真实 loopback HTTP：提交 → 轮询进行中 → 完成 → 轮询已完成 → 取回 asset；轮询不增账单", async () => {
  const queue = new VideoGenerationJobQueue({
    startingQuota: 3,
    lanes: { generate: { available: true, cost: 1 } },
  });
  const { match } = harness(queue);
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, "http://127.0.0.1");
    const hit = match(req.method.toLowerCase(), url.pathname);
    const send = {
      status(code) { res.statusCode = code; return this; },
      json(payload) {
        res.setHeader("content-type", "application/json; charset=utf-8");
        res.end(JSON.stringify(payload));
        return this;
      },
    };
    let raw = "";
    req.on("data", (chunk) => { raw += chunk; });
    req.on("end", () => {
      if (!hit) {
        res.statusCode = 404;
        res.end();
        return;
      }
      const body = raw ? JSON.parse(raw) : {};
      hit.handler({ params: hit.params, query: Object.fromEntries(url.searchParams.entries()), body }, send);
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const { port } = server.address();
    const base = `http://127.0.0.1:${port}/api/v1/pipeline/generate`;
    const request = async (method, path, body) => {
      const res = await fetch(`${base}${path}`, {
        method,
        headers: body ? { "content-type": "application/json" } : undefined,
        body: body ? JSON.stringify(body) : undefined,
      });
      return { status: res.status, body: await res.json() };
    };

    const submitted = await request("POST", "", {
      prompt: "赛博夜航", job_id: "job-http-loop", ts: "2026-12-28T02:00:00Z",
    });
    assert.equal(submitted.status, 200);
    assert.equal(submitted.body.job.status, "running");
    assert.equal(submitted.body.quota.remaining, 2);

    const pollBefore = await request("GET", "/jobs/job-http-loop");
    assert.equal(pollBefore.status, 200);
    assert.equal(pollBefore.body.job.status, "running");
    const billingBefore = await request("GET", "/billing?job_id=job-http-loop");
    assert.equal(billingBefore.body.entries.length, 1);

    const early = await request("GET", "/jobs/job-http-loop/asset");
    assert.equal(early.status, 409);
    assert.equal(early.body.error.code, "JOB_NOT_COMPLETED");

    // 未完成期间每 10s 轮询一次：状态不变、账单不增。
    for (let i = 1; i <= 3; i += 1) {
      const poll = await request("GET", "/jobs/job-http-loop");
      assert.equal(poll.status, 200);
      assert.equal(poll.body.job.status, "running");
      assert.equal(poll.body.job.updated_at, "2026-12-28T02:00:00Z");
      assert.deepEqual(poll.body.quota, { starting: 3, spent: 1, remaining: 2 });
      assert.equal((await request("GET", "/billing?job_id=job-http-loop")).body.entries.length, 1);
    }

    const completed = await request("POST", "/jobs/job-http-loop/complete", {
      asset: ASSET, ts: "2026-12-28T02:00:40Z",
    });
    assert.equal(completed.status, 200);
    assert.equal(completed.body.job.status, "completed");

    const pollAfter = await request("GET", "/jobs/job-http-loop");
    assert.equal(pollAfter.status, 200);
    assert.equal(pollAfter.body.job.status, "completed");
    assert.equal(pollAfter.body.job.status_label, "已完成");

    const asset = await request("GET", "/jobs/job-http-loop/asset");
    assert.equal(asset.status, 200);
    assert.deepEqual(asset.body.asset, ASSET);
    assert.equal(asset.body.asset.asset_id, ASSET.asset_id);
    assert.equal(asset.body.asset.file_path, ASSET.file_path);

    const billingAfter = await request("GET", "/billing?job_id=job-http-loop");
    assert.equal(billingAfter.body.entries.length, 1);
    assert.deepEqual(billingAfter.body.quota, { starting: 3, spent: 1, remaining: 2 });

    const unknown = await request("GET", "/jobs/ghost");
    assert.equal(unknown.status, 404);
    assert.equal(unknown.body.error.code, "JOB_NOT_FOUND");
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});