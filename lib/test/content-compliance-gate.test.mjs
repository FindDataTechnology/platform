// ── content-compliance-gate / S-cp-compliance-gate-blocks ───────────────────
//   node --test lib/test/content-compliance-gate.test.mjs
//
// 判据（openspec/changes/content-compliance-gate）：
//   A1 一条含站点 URL 与英文站名的通用成片，以小红书合规变体跑合规闸 → verdict=fail，
//      违规逐条指出 rule / literal / 帧号或时间码；通用规则下同片不报违规（负例对照）。
//   A2 已过闸的成片在过闸后被改动一个像素（改 1 字节）或一个字幕（改 1 个字），
//      再次尝试上传时冻结的 PASS 证据因指纹不匹配而失效：上传被阻断且零请求发出；
//      无证据 / 非 PASS 证据同样阻断且零请求。

import assert from "node:assert/strict";
import { test } from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import {
  CONTENT_COMPLIANCE_SCHEMA,
  ContentComplianceError,
  assertUploadAllowed,
  createComplianceEvidence,
  evaluateCompliance,
  readComplianceEvidence,
} from "../content-compliance-gate.js";

const sha = (buf) => createHash("sha256").update(buf).digest("hex");

function tmpDir(prefix = "ccg-") {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test("A1 通用成片跑小红书合规闸：URL / 英文站名 / 其他平台名逐条违规，指出帧号或时间码", () => {
  const cues = [
    { index: 0, start: 0, end: 2.5, frame: 12, text: "潮汐 Tide · 让每个人都能做软件" },
    { index: 1, start: 2.5, end: 5, text: "打开 finddatatech.cloud 了解更多" },
    { index: 2, start: 5, end: 7.4, frame: 88, text: "关注抖音看更多教程" },
    { index: 3, start: 7.4, end: 10, frame: 120, text: "想了解更多 · 评论区聊聊你的场景" },
  ];
  const scan = evaluateCompliance(cues, { platform: "xiaohongshu" });
  assert.equal(scan.verdict, "fail");
  assert.equal(scan.platform, "xiaohongshu");
  assert.equal(scan.cues_scanned, 4);

  const pick = (rule, literal) => scan.violations.find((v) => v.rule === rule && v.literal === literal);
  const url = scan.violations.find((v) => v.rule === "site_url");
  assert.ok(url, "必须报出站点 URL 违规");
  assert.match(url.literal, /finddatatech\.cloud/);
  assert.equal(url.cue_index, 1);
  assert.equal(url.at_sec, 2.5);
  assert.equal(url.where, "cue:1@2.5s");

  const tide = pick("english_site_name", "Tide");
  assert.ok(tide, "必须报出英文站名 Tide");
  assert.equal(tide.cue_index, 0);
  assert.equal(tide.frame, 12);
  assert.equal(tide.where, "frame:12");
  assert.equal(tide.at_sec, 0);

  const fd = scan.violations.find((v) => v.rule === "english_site_name" && /finddatatech/i.test(v.literal));
  assert.ok(fd, "finddatatech 作为英文站名同样必须被点名");

  const douyin = pick("other_platform", "抖音");
  assert.ok(douyin, "必须报出其他平台名 抖音");
  assert.equal(douyin.frame, 88);
  assert.equal(douyin.where, "frame:88");

  // 每条违规都带可复核定位字段；干净的那条 cue 不产生违规。
  for (const v of scan.violations) {
    assert.ok(v.rule && v.label && v.literal, "违规必须含 rule/label/literal");
    assert.ok(v.where, "违规必须含 where（frame:<n> 或 cue:<i>@<at>s）");
    assert.notEqual(v.cue_index, 3);
  }

  // 负例对照：通用成片（standard 无平台限制）同一条片不报违规。
  const std = evaluateCompliance(cues, { platform: "standard" });
  assert.equal(std.verdict, "pass");
  assert.equal(std.violations.length, 0);

  // 平台口径未知 → 明确报错，不默认放行。
  assert.throws(
    () => evaluateCompliance(cues, { platform: "unknown-platform" }),
    (err) => err instanceof ContentComplianceError && err.code === "CONTENT_COMPLIANCE_UNKNOWN_PLATFORM",
  );
});

test("A1 未通过合规闸的成片：证据 verdict=fail，上传被阻断且零请求发出", async () => {
  const dir = tmpDir();
  const videoPath = path.join(dir, "generic-main.mp4");
  const evidenceDir = path.join(dir, "evidence");
  fs.writeFileSync(videoPath, Buffer.from("fake-mp4-generic-main-v1"));
  const dirtyCues = [
    { index: 0, frame: 12, start: 0, end: 2, text: "潮汐 Tide · 让每个人都能做软件" },
    { index: 1, start: 2, end: 5, text: "打开 finddatatech.cloud 了解更多" },
  ];
  const { evidence, evidence_path } = createComplianceEvidence({
    contentId: "generic-main",
    platform: "xiaohongshu",
    videoPath,
    cues: dirtyCues,
    evidenceDir,
    by: "content-producer",
    now: () => new Date("2027-01-01T05:00:00.000Z"),
  });
  assert.equal(evidence.schema, CONTENT_COMPLIANCE_SCHEMA);
  assert.equal(evidence.verdict, "fail");
  assert.ok(evidence.violations.length >= 2);
  assert.ok(fs.existsSync(evidence_path));

  let uploadCalls = 0;
  const blocked = await assertUploadAllowed({
    contentId: "generic-main",
    platform: "xiaohongshu",
    videoPath,
    cues: dirtyCues,
    evidenceDir,
    upload: async () => {
      uploadCalls += 1;
      return "uploaded";
    },
  });
  assert.equal(blocked.allowed, false);
  assert.equal(blocked.code, "COMPLIANCE_NOT_PASSED");
  assert.equal(uploadCalls, 0, "合规未通过时不得发出任何上传请求");
  fs.rmSync(dir, { recursive: true, force: true });
});

test("A2 过闸后成片改 1 字节：指纹不匹配，证据失效，上传阻断且零请求", async () => {
  const dir = tmpDir();
  const videoPath = path.join(dir, "tide-content-60s-xhs.mp4");
  const evidenceDir = path.join(dir, "evidence");
  const cleanCues = [
    { index: 0, start: 0, end: 2.5, frame: 10, text: "想了解更多 · 评论区聊聊你的场景" },
    { index: 1, start: 2.5, end: 5, frame: 40, text: "过程已留痕 · 有据可查" },
  ];
  const original = Buffer.from("fake-mp4-bytes-pixel-perfect-v1-0123456789");
  fs.writeFileSync(videoPath, original);

  const { evidence } = createComplianceEvidence({
    contentId: "tide-content-60s-xhs",
    platform: "xiaohongshu",
    videoPath,
    cues: cleanCues,
    evidenceDir,
    by: "content-producer",
    now: () => new Date("2027-01-01T05:10:00.000Z"),
  });
  assert.equal(evidence.verdict, "pass");
  assert.equal(evidence.violations.length, 0);
  assert.equal(evidence.fingerprint.video_sha256, sha(original));
  assert.equal(evidence.fingerprint.video_bytes, original.length);
  assert.equal(readComplianceEvidence({ evidenceDir, contentId: "tide-content-60s-xhs", platform: "xiaohongshu" }).checked_at, "2027-01-01T05:10:00.000Z");

  let uploadCalls = 0;
  const uploader = async (payload) => {
    uploadCalls += 1;
    return { ok: true, got: payload.fingerprint.video_sha256 };
  };
  const ok = await assertUploadAllowed({
    contentId: "tide-content-60s-xhs",
    platform: "xiaohongshu",
    videoPath,
    cues: cleanCues,
    evidenceDir,
    upload: uploader,
  });
  assert.equal(ok.allowed, true);
  assert.equal(ok.code, "COMPLIANCE_PASS");
  assert.equal(uploadCalls, 1);
  assert.equal(ok.upload.ok, true);

  // 过闸后改 1 个像素字节：指纹不匹配 → PASS 证据失效 → 上传阻断且不再调用 upload。
  const mutated = Buffer.from(original);
  mutated[mutated.length - 1] ^= 0x01;
  fs.writeFileSync(videoPath, mutated);
  const afterPixel = await assertUploadAllowed({
    contentId: "tide-content-60s-xhs",
    platform: "xiaohongshu",
    videoPath,
    cues: cleanCues,
    evidenceDir,
    upload: uploader,
  });
  assert.equal(afterPixel.allowed, false);
  assert.equal(afterPixel.code, "COMPLIANCE_FINGERPRINT_MISMATCH");
  assert.equal(afterPixel.details.kind, "video");
  assert.equal(afterPixel.details.expected_sha256, sha(original));
  assert.equal(afterPixel.details.actual_sha256, sha(mutated));
  assert.match(afterPixel.message, /指纹不匹配/);
  assert.match(afterPixel.message, /失效/);
  assert.equal(uploadCalls, 1, "指纹不匹配后不得再发出上传请求");
  fs.rmSync(dir, { recursive: true, force: true });
});

test("A2 过闸后字幕改 1 个字：cue 指纹不匹配同样阻断且零请求；无证据/缺槽位边界明确报错", async () => {
  const dir = tmpDir();
  const videoPath = path.join(dir, "tide-data-60s-xhs.mp4");
  const evidenceDir = path.join(dir, "evidence");
  const cues = [
    { index: 0, start: 0, end: 2, frame: 5, text: "数据接进来 · 结论有出处" },
    { index: 1, start: 2, end: 4.5, frame: 33, text: "失败不伪装成功 · 状态可查" },
  ];
  fs.writeFileSync(videoPath, Buffer.from("fake-mp4-data-v1"));
  createComplianceEvidence({
    contentId: "tide-data-60s-xhs",
    platform: "xiaohongshu",
    videoPath,
    cues,
    evidenceDir,
    now: () => new Date("2027-01-01T05:20:00.000Z"),
  });

  const mutatedCues = cues.map((c, i) => (i === 1 ? { ...c, text: "失败不伪装成功 · 状态可察" } : c));
  let uploadCalls = 0;
  const blocked = await assertUploadAllowed({
    contentId: "tide-data-60s-xhs",
    platform: "xiaohongshu",
    videoPath,
    cues: mutatedCues,
    evidenceDir,
    upload: async () => {
      uploadCalls += 1;
    },
  });
  assert.equal(blocked.allowed, false);
  assert.equal(blocked.code, "COMPLIANCE_FINGERPRINT_MISMATCH");
  assert.equal(blocked.details.kind, "cues");
  assert.equal(uploadCalls, 0);

  // 从未过闸的内容：没有证据 → 阻断且零请求。
  const noEvidence = await assertUploadAllowed({
    contentId: "never-gated",
    platform: "xiaohongshu",
    videoPath,
    cues,
    evidenceDir,
    upload: async () => {
      uploadCalls += 1;
    },
  });
  assert.equal(noEvidence.allowed, false);
  assert.equal(noEvidence.code, "COMPLIANCE_EVIDENCE_MISSING");
  assert.equal(uploadCalls, 0);

  // 边界：缺 contentId / cue 非数组 / 成片文件不存在 → 明确报错，不产出半成品证据。
  assert.throws(
    () => createComplianceEvidence({ contentId: "", platform: "xiaohongshu", videoPath, cues, evidenceDir }),
    (err) => err.code === "CONTENT_COMPLIANCE_CONTENT_ID_MISSING",
  );
  assert.throws(
    () => createComplianceEvidence({ contentId: "x", platform: "xiaohongshu", videoPath, cues: "not-array", evidenceDir }),
    (err) => err.code === "CONTENT_COMPLIANCE_CUES_INVALID",
  );
  assert.throws(
    () =>
      createComplianceEvidence({
        contentId: "x",
        platform: "xiaohongshu",
        videoPath: path.join(dir, "missing.mp4"),
        cues,
        evidenceDir,
      }),
    (err) => err.code === "CONTENT_COMPLIANCE_VIDEO_MISSING",
  );
  fs.rmSync(dir, { recursive: true, force: true });
});
