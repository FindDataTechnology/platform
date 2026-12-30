// Content/video pack adapter tests — the second real pack on FACET dispatch.
//   node --test server/content-pack.test.js
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  configureWaveLedgerDb,
  createTask,
  createWave,
  getTask,
  listTaskEvents,
  offerTask,
} from "../lib/wave-ledger.js";
import { VideoGenerationJobQueue } from "../lib/video-creation-job-queue.js";
import {
  CONTENT_GATE_CHECKS,
  contentPack,
  createContentPack,
} from "./content-pack.js";
import { clearDispatchPacks, dispatchTask, getDispatchPack } from "../packages/facet-runtime/src/dispatch.js";

const tempDirs = [];

function freshDb() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "content-pack-"));
  tempDirs.push(dir);
  configureWaveLedgerDb(path.join(dir, "fleets.db"));
  return dir;
}

function addContentTask(waveId, taskId, card = {}) {
  createTask({
    taskId,
    waveId,
    changeId: "video-campaign",
    repo: "/tmp/content-repo",
    baseSha: "abc123",
    branch: "main",
    fileWhitelist: [],
    acceptance: [{ kind: "command-succeeds", target: "true" }],
    kind: "implement",
    card: { id: taskId, title: taskId, ...card },
  });
  offerTask(taskId);
}

test.after(() => {
  for (const d of tempDirs) fs.rmSync(d, { recursive: true, force: true });
});

test("content pack is registered with content/video aliases and its own gate checks", () => {
  // Import-time self-registration exposed content via the default registry.
  assert.equal(contentPack.id, "content");
  assert.ok(contentPack.aliases.includes("video"));
  assert.equal(contentPack.defaultAgent, "content-producer");
  assert.deepEqual([...CONTENT_GATE_CHECKS], ["artifact-exists", "video-job-completed"]);
  assert.equal(getDispatchPack("content").id, "content");
  // Do not leave the global registry changed for later files if a test cleared it.
  clearDispatchPacks();
});

test("a direct content task converges on its artifact and completes via content gate", async () => {
  clearDispatchPacks();
  const dir = freshDb();
  const artifact = path.join(dir, "final.mp4");
  const w = createWave({ capacity: 2, wipMultiplier: 2 });
  addContentTask(w.waveId, "video-direct", {
    input: { prompt: "剪一条 15 秒产品短片", artifactPath: artifact },
    source: { content: { role: "content-producer" } },
  });
  const queue = new VideoGenerationJobQueue({ startingQuota: 5 });
  const pack = createContentPack({ queue });
  let seenPrompt = null;
  const runner = {
    name: "content-runner",
    async runTask(_task, ctx) {
      seenPrompt = ctx.prompt;
      fs.writeFileSync(artifact, Buffer.from("fake-mp4-bytes"));
      return { text: "成片已落盘", stopReason: "end_turn" };
    },
  };
  const r = await dispatchTask({ taskId: "video-direct", pack, runner, cwd: dir, heartbeatMs: 0, convergenceRounds: 1 });
  assert.equal(r.ok, true);
  assert.equal(r.status, "done");
  assert.equal(r.gate.verdict, "pass");
  assert.deepEqual(r.gate.checks.map((c) => [c.id, c.status]), [
    ["artifact-exists", "pass"],
    ["video-job-completed", "not_applicable"],
  ]);
  assert.match(seenPrompt, /剪一条 15 秒产品短片/);
  assert.ok(seenPrompt.includes(artifact));
  assert.equal(getTask("video-direct").status, "done");
  const events = listTaskEvents("video-direct");
  assert.equal(events.find((e) => e.kind === "task.claimed")?.detail?.agent, "content-producer");
  const gateEvent = events.find((e) => e.kind === "task.gate");
  assert.equal(gateEvent?.detail?.pack, "content");
  assert.equal(gateEvent?.detail?.verdict, "pass");
  assert.deepEqual(gateEvent?.detail?.checks.map((c) => c.id), ["artifact-exists", "video-job-completed"]);
});

test("a content task linked to a completed video job passes both content checks", async () => {
  const dir = freshDb();
  const artifact = path.join(dir, "job-clip.mp4");
  const queue = new VideoGenerationJobQueue({ startingQuota: 5 });
  const job = queue.submit({ prompt: "一段生成视频", lane: "generate", job_id: "job-content-1" }, { user: { email: "creator@x" } });
  assert.equal(job.status, "running");
  queue.complete("job-content-1", { asset: { asset_id: "asset-9", file_path: artifact } });
  const w = createWave({ capacity: 2, wipMultiplier: 2 });
  addContentTask(w.waveId, "video-job-task", {
    input: { prompt: "生成视频任务", videoJobId: "job-content-1" },
  });
  const pack = createContentPack({ queue });
  const runner = {
    name: "video-job-runner",
    async runTask() {
      fs.writeFileSync(artifact, Buffer.from("job-video-bytes"));
      return { text: "job rendered", stopReason: "end_turn" };
    },
  };
  const r = await dispatchTask({ taskId: "video-job-task", pack, runner, cwd: dir, heartbeatMs: 0, convergenceRounds: 1 });
  assert.equal(r.ok, true);
  assert.equal(r.status, "done");
  assert.deepEqual(r.gate.checks.map((c) => [c.id, c.status]), [
    ["artifact-exists", "pass"],
    ["video-job-completed", "pass"],
  ]);
  assert.equal(getTask("video-job-task").status, "done");
});

test("a running video job never converges or becomes done", async () => {
  const dir = freshDb();
  const queue = new VideoGenerationJobQueue({ startingQuota: 5 });
  queue.submit({ prompt: "未完成视频", lane: "generate", job_id: "job-running-1" }, { user: { email: "creator@x" } });
  const w = createWave({ capacity: 2, wipMultiplier: 2 });
  addContentTask(w.waveId, "video-running", {
    input: { prompt: "未完成视频任务", videoJobId: "job-running-1", artifactPath: path.join(dir, "should-not-exist.mp4") },
  });
  const pack = createContentPack({ queue });
  const runner = { name: "video-job-runner", async runTask() { return { text: "still rendering", stopReason: "end_turn" }; } };
  const r = await dispatchTask({ taskId: "video-running", pack, runner, cwd: dir, heartbeatMs: 0, convergenceRounds: 1 });
  assert.equal(r.ok, false);
  assert.equal(r.stage, "convergence");
  assert.equal(r.convergence.reason, "video_job_running");
  assert.equal(getTask("video-running").status, "ready", "not converged stays ready, never fake done");
});

test("content gate blocks when the artifact disappears after convergence observation", async () => {
  const dir = freshDb();
  const artifact = path.join(dir, "vanish.mp4");
  const w = createWave({ capacity: 2, wipMultiplier: 2 });
  addContentTask(w.waveId, "video-missing-gate", {
    input: { prompt: "产物缺失负例", artifactPath: artifact },
  });
  const pack = createContentPack({ queue: new VideoGenerationJobQueue({ startingQuota: 5 }) });
  const runner = { name: "runner", async runTask() { return { text: "done", stopReason: "end_turn" }; } };
  const r = await dispatchTask({
    taskId: "video-missing-gate",
    pack,
    runner,
    cwd: dir,
    heartbeatMs: 0,
    convergenceRounds: 1,
    // Force convergence so the gate is reached; the artifact is absent on disk.
    probe: () => ({ observed: true, files: [artifact] }),
  });
  assert.equal(r.status, "blocked", "gate block settles the task blocked, not done");
  assert.equal(r.gate.verdict, "block");
  assert.equal(r.gate.checks.find((c) => c.id === "artifact-exists").status, "fail");
  assert.equal(getTask("video-missing-gate").status, "blocked");
});
