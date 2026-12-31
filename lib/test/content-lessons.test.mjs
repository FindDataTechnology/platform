// ── content-lessons-feed-back / S-cp-lessons-feed-back 验收 ──────────────────
//   node --test lib/test/content-lessons.test.mjs
//
// 判据（blueprint product-blueprints/content-production.yaml S-cp-lessons-feed-back）：
//   A1 一轮内容已完成分发并有回执 → 归因位出复盘 → lessons 中有可被下一轮选题读取的条目，
//      且每条带平台与作品标识；
//   A2 平台侧没有任何表现数据 → 归因位出复盘 → 如实标注数据缺失，不得以估计值代替。

import assert from "node:assert/strict";
import { test } from "node:test";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  CONTENT_LESSONS_SCHEMA,
  ContentLessonsError,
  collectWaveReceipts,
  deriveLessons,
  readLessonsForNextRound,
  validateLessons,
} from "../content-lessons.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, "..", "..");
const CLI = path.join(REPO, "scripts", "build-content-lessons.mjs");
const WAVE_C = path.join(os.homedir(), "finddata", "tide-video-preproduction", "output", "content-wave-c", "wave-c-status.json");
const WAVE_D = path.join(os.homedir(), "finddata", "tide-video-preproduction", "output", "content-wave-d", "wave-d-status.json");

function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "content-lessons-"));
}

function writeJson(dir, name, obj) {
  const p = path.join(dir, name);
  fs.writeFileSync(p, JSON.stringify(obj, null, 2));
  return p;
}

function runCli(args) {
  return spawnSync(process.execPath, [CLI, ...args], { cwd: REPO, encoding: "utf8", timeout: 30000 });
}

const RECEIPTS = [
  { platform: "哔哩哔哩", work_id: "BV1FS2mzME7B", title: "做一条视频，要开多少个工具？" },
  { platform: "快手", work_id: "3xn9dkhsf2h29jk", title: "做一条视频，要开多少个工具？" },
];

test("A1 有回执的一轮出复盘：lessons 每条带平台与作品标识，可被下一轮选题读取", () => {
  const metrics = { "哔哩哔哩|BV1FS2mzME7B": { views: 128, likes: 9, comments: 2 } };
  const lessons = deriveLessons({ round: "wave-d-20261231", receipts: RECEIPTS, metrics, generatedAt: "2027-01-01T08:00:00Z" });
  assert.equal(lessons.schema, CONTENT_LESSONS_SCHEMA);
  assert.equal(lessons.round, "wave-d-20261231");
  assert.equal(lessons.entries.length, 2);
  for (const e of lessons.entries) {
    assert.ok(e.platform);
    assert.ok(e.work_id);
    assert.equal(e.round, "wave-d-20261231");
    assert.equal(e.usable_for_next_round, true);
  }
  const observed = lessons.entries.find((e) => e.platform === "哔哩哔哩");
  assert.equal(observed.metrics_status, "observed");
  assert.deepEqual(observed.metrics, { views: 128, likes: 9, comments: 2 });
  assert.match(observed.insight, /浏览 128/);
  const missing = lessons.entries.find((e) => e.platform === "快手");
  assert.equal(missing.metrics_status, "data_missing");
  assert.equal(missing.metrics, null);

  const next = readLessonsForNextRound(lessons);
  assert.equal(next.length, 2);
  assert.deepEqual(
    next.map((n) => `${n.platform}|${n.work_id}`),
    ["哔哩哔哩|BV1FS2mzME7B", "快手|3xn9dkhsf2h29jk"],
  );

  const dir = tmpDir();
  const receiptsPath = writeJson(dir, "receipts.json", { receipts: RECEIPTS });
  const metricsPath = writeJson(dir, "metrics.json", metrics);
  const outFile = path.join(dir, "lessons.json");
  const r = runCli(["--round", "wave-d-20261231", "--receipts", receiptsPath, "--metrics", metricsPath, "--out", outFile]);
  assert.equal(r.status, 0, `stdout:\n${r.stdout}\nstderr:\n${r.stderr}`);
  assert.match(r.stdout, /content-lessons\/1  round=wave-d-20261231  entries=2  observed=1  data_missing=1/);
  const saved = JSON.parse(fs.readFileSync(outFile, "utf8"));
  assert.equal(saved.entries.length, 2);
  assert.ok(saved.entries.every((e) => e.platform && e.work_id));
});

test("A2 平台侧没有任何表现数据：如实标注数据缺失，不以估计值代替", () => {
  const lessons = deriveLessons({ round: "wave-cd-20261231", receipts: RECEIPTS });
  assert.equal(lessons.summary.observed, 0);
  assert.equal(lessons.summary.data_missing, 2);
  for (const e of lessons.entries) {
    assert.equal(e.metrics_status, "data_missing");
    assert.equal(e.metrics, null);
    assert.match(e.insight, /数据缺失/);
    assert.match(e.insight, /不以估计值代替/);
    assert.equal(e.note, "数据缺失");
  }
  // 指标表里没有对应条目（或只有别的作品的数字）也不得张冠李戴或估算。
  const other = deriveLessons({ round: "r", receipts: RECEIPTS, metrics: { "哔哩哔哩|BV_OTHER": { views: 999 } } });
  assert.equal(other.summary.observed, 0);
  assert.ok(other.entries.every((e) => e.metrics === null));

  const dir = tmpDir();
  const receiptsPath = writeJson(dir, "receipts.json", RECEIPTS);
  const outFile = path.join(dir, "lessons.json");
  const r = runCli(["--round", "wave-cd-20261231", "--receipts", receiptsPath, "--out", outFile]);
  assert.equal(r.status, 0, `stdout:\n${r.stdout}\nstderr:\n${r.stderr}`);
  assert.match(r.stdout, /observed=0  data_missing=2/);
  const saved = JSON.parse(fs.readFileSync(outFile, "utf8"));
  assert.ok(saved.entries.every((e) => e.metrics_status === "data_missing" && e.metrics === null));
});

test("缺作品标识的回执不伪装成 lesson（进 skipped）；真实波次文件有 9 条带标识回执", () => {
  const mixed = [...RECEIPTS, { platform: "小红书", title: "没有作品标识的一条" }];
  const lessons = deriveLessons({ round: "r", receipts: mixed });
  assert.equal(lessons.entries.length, 2);
  assert.equal(lessons.skipped.length, 1);
  assert.equal(lessons.skipped[0].platform, "小红书");
  assert.match(lessons.skipped[0].reason, /作品标识/);

  if (fs.existsSync(WAVE_C) && fs.existsSync(WAVE_D)) {
    const receipts = [
      ...collectWaveReceipts(JSON.parse(fs.readFileSync(WAVE_C, "utf8")), "wave-c-status.json"),
      ...collectWaveReceipts(JSON.parse(fs.readFileSync(WAVE_D, "utf8")), "wave-d-status.json"),
    ];
    const withIds = receipts.filter((x) => x.platform && x.work_id);
    assert.equal(withIds.length, 9); // B 站 6 条 BV + 快手 3 条 workId
    const real = deriveLessons({ round: "wave-cd-20261231", receipts: withIds });
    assert.equal(real.entries.length, 9);
    assert.equal(real.summary.data_missing, 9);
    assert.ok(real.entries.every((e) => e.platform && e.work_id && e.metrics === null));
  }
});

test("结构校验与错误边界：round 必填；data_missing 带数字/observed 无实测均 LESSONS_INVALID；CLI 用法/读盘 exit 2", () => {
  assert.throws(() => deriveLessons({ receipts: RECEIPTS }), (e) => e.code === "LESSONS_ROUND_REQUIRED");

  const lessons = deriveLessons({ round: "r", receipts: RECEIPTS });
  const withFake = JSON.parse(JSON.stringify(lessons));
  withFake.entries[0].metrics = { views: 10 };
  assert.throws(() => validateLessons(withFake), (e) => e instanceof ContentLessonsError && e.code === "LESSONS_INVALID");

  const obs = deriveLessons({ round: "r", receipts: RECEIPTS, metrics: { "快手|3xn9dkhsf2h29jk": { views: 5 } } });
  const obsBroken = JSON.parse(JSON.stringify(obs));
  obsBroken.entries.find((e) => e.metrics_status === "observed").metrics = null;
  assert.throws(() => validateLessons(obsBroken), (e) => e.code === "LESSONS_INVALID");

  const noMention = JSON.parse(JSON.stringify(lessons));
  noMention.entries[0].insight = "没数据";
  assert.throws(() => validateLessons(noMention), (e) => e.code === "LESSONS_INVALID");

  const dir = tmpDir();
  assert.equal(runCli([]).status, 2);
  assert.equal(runCli(["--round", "r"]).status, 2);
  const bad = path.join(dir, "bad.json");
  fs.writeFileSync(bad, "{oops");
  assert.equal(runCli(["--round", "r", "--wave", bad]).status, 2);
  assert.equal(runCli(["--round", "r", "--wave", path.join(dir, "missing.json")]).status, 2);
});
