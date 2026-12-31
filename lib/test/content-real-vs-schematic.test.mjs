// ── content-real-vs-schematic / S-cp-real-vs-schematic 验收 ──────────────────
//   node --test lib/test/content-real-vs-schematic.test.mjs
//
// 判据（blueprint product-blueprints/content-production.yaml S-cp-real-vs-schematic）：
//   A1 一条使用图形化占位的成片 → 逐帧扫描角标 → 每个示意帧都带「示意」角标，任何缺角标的示意帧判红；
//   A2 一条自称为教程但未取得真实录屏的成片 → 与内容项完成定义核对 → 标为 animatic 且不计入「已完成」，
//      发布包里不得称其为真实录屏教程。
// 真源（本机存在时必跑）：
//   · tide-video-preproduction/output/content/TUT-01/video/tut-01-first-workbench-16x9-v1.mp4（1920×1080 30fps 14916 帧）
//   · tide-video-preproduction/output/content-roadmap/content-backlog-v1.json
//   · tide-video-preproduction/output/content/TUT-01/03-发布文案.md

import assert from "node:assert/strict";
import { test } from "node:test";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  CONTENT_COMPLETION_SCHEMA,
  DEFAULT_SCHEMATIC_BADGE_SPEC,
  RealVsSchematicError,
  SCHEMATIC_SCAN_PLAN_SCHEMA,
  SCHEMATIC_SCAN_REPORT_SCHEMA,
  auditContentCompletion,
  classifyContentItem,
  findRealRecordingClaims,
  scanSchematicBadges,
  summarizeBadgeScan,
  validateScanPlan,
} from "../content-real-vs-schematic.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, "..", "..");
const SCAN_CLI = path.join(REPO, "scripts", "scan-schematic-badges.mjs");
const AUDIT_CLI = path.join(REPO, "scripts", "audit-content-completion.mjs");

const PREPROD = path.join(os.homedir(), "finddata", "tide-video-preproduction");
const REAL_TUT01 = path.join(PREPROD, "output", "content", "TUT-01", "video", "tut-01-first-workbench-16x9-v1.mp4");
const REAL_BACKLOG = path.join(PREPROD, "output", "content-roadmap", "content-backlog-v1.json");
const REAL_TUT01_COPY = path.join(PREPROD, "output", "content", "TUT-01", "03-发布文案.md");
const HAS_FFMPEG = spawnSync("ffmpeg", ["-version"], { encoding: "utf8" }).status === 0;
const HAS_TUT01 = fs.existsSync(REAL_TUT01);

function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "real-vs-schematic-"));
}

function runNode(script, args) {
  return spawnSync(process.execPath, [script, ...args], { encoding: "utf8" });
}

function plan(ranges, extra = {}) {
  return { schema: SCHEMATIC_SCAN_PLAN_SCHEMA, fps: 30, ranges, ...extra };
}

test("A1 纯函数：逐帧角标序列 × 扫描计划 → 示意帧缺角标按连续帧段判红，非示意帧角标只记 warning", () => {
  const p = plan(
    [
      { from_frame: 0, to_frame: 9, kind: "schematic", label: "示意段" },
      { from_frame: 10, to_frame: 14, kind: "non_schematic", label: "品牌结尾卡" },
    ],
    { fps: 10, total_frames: 15 },
  );
  const clean = summarizeBadgeScan({ badgeFlags: Array(10).fill(true).concat(Array(5).fill(false)), plan: p });
  assert.equal(clean.schema, SCHEMATIC_SCAN_REPORT_SCHEMA);
  assert.equal(clean.verdict, "pass");
  assert.equal(clean.schematic_frames, 10);
  assert.equal(clean.badge_present_frames, 10);
  assert.equal(clean.violations.length, 0);
  assert.equal(clean.unexpected_badge_frames, 0);

  const flags = Array(15).fill(true);
  flags[3] = false;
  flags[4] = false;
  flags[5] = false;
  flags[7] = false;
  flags[10] = false;
  flags[11] = false;
  flags[12] = false;
  flags[13] = false;
  flags[14] = true;
  const bad = summarizeBadgeScan({ badgeFlags: flags, plan: p });
  assert.equal(bad.verdict, "fail");
  assert.equal(bad.badge_missing_on_schematic, 4);
  assert.deepEqual(
    bad.violations.map((v) => [v.kind, v.from_frame, v.to_frame, v.frames, v.from_sec, v.to_sec]),
    [
      ["BADGE_MISSING_ON_SCHEMATIC_FRAME", 3, 5, 3, 0.3, 0.5],
      ["BADGE_MISSING_ON_SCHEMATIC_FRAME", 7, 7, 1, 0.7, 0.7],
    ],
  );
  assert.equal(bad.warnings.length, 1);
  assert.equal(bad.warnings[0].kind, "BADGE_ON_NON_SCHEMATIC_FRAME");
  assert.equal(bad.warnings[0].from_frame, 14);
  assert.equal(bad.unexpected_badge_frames, 1);

  assert.throws(
    () => summarizeBadgeScan({ badgeFlags: Array(14).fill(true), plan: p }),
    (e) => e instanceof RealVsSchematicError && e.code === "SCHEMATIC_FRAME_COUNT_MISMATCH",
  );
  assert.throws(
    () => validateScanPlan(plan([{ from_frame: 0, to_frame: 5, kind: "schematic" }, { from_frame: 5, to_frame: 9, kind: "non_schematic" }])),
    (e) => e instanceof RealVsSchematicError && e.code === "SCHEMATIC_PLAN_INVALID",
  );
  assert.throws(
    () => validateScanPlan(plan([{ from_frame: 0, to_frame: 9, kind: "unknown" }])),
    (e) => e instanceof RealVsSchematicError && e.code === "SCHEMATIC_PLAN_INVALID",
  );
  assert.throws(
    () => validateScanPlan({ schema: "wrong/1", fps: 30, ranges: [{ from_frame: 0, to_frame: 1, kind: "schematic" }] }),
    (e) => e instanceof RealVsSchematicError && e.code === "SCHEMATIC_PLAN_INVALID",
  );
  assert.equal(DEFAULT_SCHEMATIC_BADGE_SPEC.min_pixels, 150);
});

test(
  "A1 真视频：TUT-01 截 2 秒片段逐帧扫描 PASS；把第 20–40 帧角标遮掉后判红点名 20–40",
  { skip: !HAS_FFMPEG || !HAS_TUT01 ? "本机缺 ffmpeg 或 TUT-01 成片" : false },
  async () => {
    const dir = tmpDir();
    const clipPass = path.join(dir, "clip-pass.mp4");
    const clipBad = path.join(dir, "clip-bad.mp4");
    const mkPass = spawnSync(
      "ffmpeg",
      ["-v", "error", "-y", "-ss", "0", "-i", REAL_TUT01, "-t", "2", "-an", "-c:v", "libx264", "-pix_fmt", "yuv420p", clipPass],
      { encoding: "utf8" },
    );
    assert.equal(mkPass.status, 0, mkPass.stderr);
    const mkBad = spawnSync(
      "ffmpeg",
      [
        "-v",
        "error",
        "-y",
        "-ss",
        "0",
        "-i",
        REAL_TUT01,
        "-t",
        "2",
        "-an",
        "-vf",
        "drawbox=x=1700:y=18:w=192:h=66:color=black:t=fill:enable='between(n,20,40)'",
        "-c:v",
        "libx264",
        "-pix_fmt",
        "yuv420p",
        clipBad,
      ],
      { encoding: "utf8" },
    );
    assert.equal(mkBad.status, 0, mkBad.stderr);

    const passPlan = plan([{ from_frame: 0, to_frame: 59, kind: "schematic", label: "示意帧（截取片段）" }], {
      total_frames: 60,
    });
    const passPlanFile = path.join(dir, "plan-pass.json");
    const badPlanFile = path.join(dir, "plan-bad.json");
    const passReportFile = path.join(dir, "report-pass.json");
    fs.writeFileSync(passPlanFile, JSON.stringify(passPlan));
    fs.writeFileSync(badPlanFile, JSON.stringify(passPlan));

    const passRun = runNode(SCAN_CLI, ["--video", clipPass, "--plan", passPlanFile, "--out", passReportFile]);
    assert.equal(passRun.status, 0, passRun.stderr);
    assert.match(passRun.stdout, /verdict=PASS/);
    assert.match(passRun.stdout, /frames=60/);
    const passReport = JSON.parse(fs.readFileSync(passReportFile, "utf8"));
    assert.equal(passReport.schema, SCHEMATIC_SCAN_REPORT_SCHEMA);
    assert.equal(passReport.verdict, "pass");
    assert.equal(passReport.frames_scanned, 60);
    assert.equal(passReport.schematic_frames, 60);
    assert.equal(passReport.badge_missing_on_schematic, 0);

    const badRun = runNode(SCAN_CLI, ["--video", clipBad, "--plan", badPlanFile]);
    assert.equal(badRun.status, 1, badRun.stderr);
    assert.match(badRun.stdout, /verdict=FAIL/);
    assert.match(badRun.stdout, /20–40/);
    const badReport = await scanSchematicBadges({ videoPath: clipBad, plan: passPlan });
    assert.equal(badReport.verdict, "fail");
    assert.equal(badReport.violations.length, 1);
    assert.equal(badReport.violations[0].kind, "BADGE_MISSING_ON_SCHEMATIC_FRAME");
    assert.equal(badReport.violations[0].from_frame, 20);
    assert.equal(badReport.violations[0].to_frame, 40);
    assert.equal(badReport.violations[0].frames, 21);
    assert.equal(badReport.badge_missing_on_schematic, 21);

    const missing = runNode(SCAN_CLI, ["--video", path.join(dir, "nope.mp4"), "--plan", passPlanFile]);
    assert.equal(missing.status, 2);
    assert.match(missing.stderr, /SCHEMATIC_VIDEO_MISSING/);
    const noArgs = runNode(SCAN_CLI, []);
    assert.equal(noArgs.status, 2);
    fs.writeFileSync(path.join(dir, "bad.json"), "{not json");
    const badJson = runNode(SCAN_CLI, ["--video", clipPass, "--plan", path.join(dir, "bad.json")]);
    assert.equal(badJson.status, 2);
    assert.match(badJson.stderr, /SCHEMATIC_FILE_INVALID/);
  },
);

test(
  "A1 真成片全量：TUT-01 14916 帧逐帧扫描 → 14 帧示意帧缺「示意」角标（14048–14061，468.27s 起）判红",
  { skip: !HAS_FFMPEG || !HAS_TUT01 ? "本机缺 ffmpeg 或 TUT-01 成片" : false },
  async () => {
    const p = plan(
      [
        { from_frame: 0, to_frame: 14475, kind: "schematic", label: "示意界面（品牌结尾卡之前）" },
        { from_frame: 14476, to_frame: 14915, kind: "non_schematic", label: "品牌结尾卡（按设计无角标）" },
      ],
      { total_frames: 14916 },
    );
    const report = await scanSchematicBadges({ videoPath: REAL_TUT01, plan: p });
    assert.equal(report.frames_scanned, 14916);
    assert.equal(report.schematic_frames, 14476);
    assert.equal(report.verdict, "fail");
    assert.equal(report.badge_missing_on_schematic, 14);
    assert.equal(report.unexpected_badge_frames, 0);
    assert.equal(report.violations.length, 1);
    assert.equal(report.violations[0].from_frame, 14048);
    assert.equal(report.violations[0].to_frame, 14061);
    assert.equal(report.violations[0].frames, 14);
  },
);

test("A2 分类与文案审计：自称教程但未取得真实录屏 → 标 animatic、不计入已完成；发布包称真实录屏判红、否定引用不误报", () => {
  const animaticItem = {
    id: "TUT-X",
    track: "tutorial",
    title: "TUT-X 入门教程",
    status: "delivered",
    artifacts: { video: "output/content/TUT-X/video/tut-x-animatic.mp4" },
    note: "全片为示意界面，未取得真实录屏。",
  };
  const c = classifyContentItem(animaticItem);
  assert.equal(c.claimed_tutorial, true);
  assert.equal(c.recording_type, "animatic");
  assert.equal(c.is_animatic, true);
  assert.equal(c.claimed_complete, true);
  assert.equal(c.counts_as_completed, false);
  assert.ok(c.completion_gaps.join("").includes("不计入「已完成」"));

  const realItem = {
    id: "TUT-REAL",
    track: "tutorial",
    title: "TUT-REAL 真实录屏教程",
    status: "published_5_of_5",
    artifacts: { video: "output/content/TUT-REAL/video/final.mp4", realCapture: "output/content/TUT-REAL/rec/" },
  };
  const r = classifyContentItem(realItem);
  assert.equal(r.recording_type, "real_capture");
  assert.equal(r.is_animatic, false);
  assert.equal(r.counts_as_completed, true);

  const brandAnimatic = {
    id: "EP02",
    track: "brand",
    title: "EP02 平台片",
    status: "published_5_of_5",
    artifacts: { video: "output/content/EP02/video/final.mp4" },
  };
  const b = classifyContentItem(brandAnimatic);
  assert.equal(b.claimed_tutorial, false);
  assert.equal(b.recording_type, "unverified_no_real_capture");
  assert.equal(b.counts_as_completed, false);

  const claims = findRealRecordingClaims("全流程真实录屏，可复现。");
  assert.equal(claims.length, 1);
  assert.equal(claims[0].literal, "真实录屏");
  assert.equal(claims[0].line, 1);
  assert.equal(findRealRecordingClaims("本片不是真实录屏教程，仅为示意 animatic；未取得真实录屏。").length, 0);
  assert.equal(findRealRecordingClaims("不得称其为真实录屏教程，避免录屏教程式表述。").length, 0);
  const multi = findRealRecordingClaims("第一行没问题。\n全部来自本地演示环境的真实录屏，可复现。");
  assert.equal(multi.length, 1);
  assert.equal(multi[0].line, 2);

  const audit = auditContentCompletion({
    backlog: { items: [animaticItem, realItem] },
    publishCopy: {
      "TUT-X": [{ path: "03-发布文案.md", text: "标题\n全流程真实录屏，可复现。\n本片不是真实录屏教程。" }],
    },
  });
  assert.equal(audit.schema, CONTENT_COMPLETION_SCHEMA);
  assert.equal(audit.verdict, "fail");
  const kinds = audit.violations.map((v) => v.kind).sort();
  assert.deepEqual(kinds, ["ANIMATIC_COUNTED_AS_COMPLETED", "PUBLISH_COPY_CLAIMS_REAL_RECORDING"]);
  const claimV = audit.violations.find((v) => v.kind === "PUBLISH_COPY_CLAIMS_REAL_RECORDING");
  assert.equal(claimV.line, 2);
  assert.equal(claimV.item_id, "TUT-X");

  const cleanAudit = auditContentCompletion({
    backlog: { items: [{ ...animaticItem, status: "video_rendered_pending_real_capture" }, realItem] },
    publishCopy: { "TUT-X": [{ path: "03-发布文案.md", text: "本片为示意 animatic，未取得真实录屏，不是真实录屏教程。" }] },
  });
  assert.equal(cleanAudit.verdict, "pass");

  const brandOnly = auditContentCompletion({
    backlog: { items: [brandAnimatic] },
    publishCopy: { EP02: [{ path: "copy.md", text: "含真实录屏片段。" }] },
  });
  assert.equal(brandOnly.verdict, "pass");

  assert.throws(
    () => auditContentCompletion({ backlog: {} }),
    (e) => e instanceof RealVsSchematicError && e.code === "COMPLETION_BACKLOG_INVALID",
  );
  assert.throws(
    () => classifyContentItem({ track: "tutorial" }),
    (e) => e instanceof RealVsSchematicError && e.code === "COMPLETION_ITEM_INVALID",
  );
});

test(
  "A2 真台账：content-backlog-v1.json 的 TUT-01 判 animatic 不计已完成；03-发布文案.md 已按 animatic 校正，无「真实录屏」声称",
  { skip: !fs.existsSync(REAL_BACKLOG) || !fs.existsSync(REAL_TUT01_COPY) ? "本机缺 content-backlog-v1.json 或 TUT-01 发布文案" : false },
  () => {
    const backlog = JSON.parse(fs.readFileSync(REAL_BACKLOG, "utf8"));
    const tut = backlog.items.find((it) => it.id === "TUT-01");
    assert.ok(tut, "真实台账里应有 TUT-01");
    const c = classifyContentItem(tut);
    assert.equal(c.claimed_tutorial, true);
    assert.equal(c.has_video, true);
    assert.equal(c.recording_type, "animatic");
    assert.equal(c.claimed_complete, false);
    assert.equal(c.counts_as_completed, false);

    const copyText = fs.readFileSync(REAL_TUT01_COPY, "utf8");
    assert.match(copyText, /animatic/);
    assert.match(copyText, /并非真实录屏/);
    assert.match(copyText, /8:17\.20/);
    assert.doesNotMatch(copyText, /11:24|10:42|1:58 的环境说明/);
    const report = auditContentCompletion({
      backlog,
      publishCopy: { "TUT-01": [{ path: REAL_TUT01_COPY, text: copyText }] },
    });
    assert.equal(report.verdict, "pass");
    assert.equal(report.violations.length, 0);
    assert.ok(report.animatic_items.includes("TUT-01"));
    assert.ok(report.animatic_items.includes("EP01-proof-film"));
    assert.equal(report.items.filter((x) => x.id === "EP02-platform-film")[0].counts_as_completed, false);
    const tutViolations = report.violations.filter((v) => v.item_id === "TUT-01" && v.kind === "PUBLISH_COPY_CLAIMS_REAL_RECORDING");
    assert.equal(tutViolations.length, 0);
    assert.equal(report.violations.some((v) => v.kind === "ANIMATIC_COUNTED_AS_COMPLETED"), false);

    const run = runNode(AUDIT_CLI, ["--backlog", REAL_BACKLOG, "--copy", `TUT-01=${REAL_TUT01_COPY}`]);
    assert.equal(run.status, 0, run.stderr);
    assert.match(run.stdout, /verdict=PASS/);
    assert.match(run.stdout, /violations=0/);
    assert.doesNotMatch(run.stdout, /PUBLISH_COPY_CLAIMS_REAL_RECORDING/);

    const dir = tmpDir();
    const cleanBacklog = path.join(dir, "backlog.json");
    fs.writeFileSync(cleanBacklog, JSON.stringify({ items: [tut] }));
    const cleanCopy = path.join(dir, "copy.md");
    fs.writeFileSync(cleanCopy, "本片为示意 animatic，未取得真实录屏，不是真实录屏教程。");
    const passRun = runNode(AUDIT_CLI, ["--backlog", cleanBacklog, "--copy", `TUT-01=${cleanCopy}`]);
    assert.equal(passRun.status, 0, passRun.stderr);
    assert.match(passRun.stdout, /verdict=PASS/);

    const badCopy = path.join(dir, "bad-copy.md");
    fs.writeFileSync(badCopy, "全流程真实录屏，可复现。");
    const badCopyRun = runNode(AUDIT_CLI, ["--backlog", cleanBacklog, "--copy", `TUT-01=${badCopy}`]);
    assert.equal(badCopyRun.status, 1, badCopyRun.stderr);
    assert.match(badCopyRun.stdout, /verdict=FAIL/);
    assert.match(badCopyRun.stdout, /PUBLISH_COPY_CLAIMS_REAL_RECORDING\] TUT-01 .*:1「真实录屏」/);

    const noArgs = runNode(AUDIT_CLI, []);
    assert.equal(noArgs.status, 2);
    const missingCopy = runNode(AUDIT_CLI, ["--backlog", cleanBacklog, "--copy", `TUT-01=${path.join(dir, "nope.md")}`]);
    assert.equal(missingCopy.status, 2);
    assert.match(missingCopy.stderr, /COMPLETION_FILE_MISSING/);
    const badBacklog = path.join(dir, "bad.json");
    fs.writeFileSync(badBacklog, "{oops");
    const badRun = runNode(AUDIT_CLI, ["--backlog", badBacklog]);
    assert.equal(badRun.status, 2);
    assert.match(badRun.stderr, /COMPLETION_FILE_INVALID/);
  },
);
