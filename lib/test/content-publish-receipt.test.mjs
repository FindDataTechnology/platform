// ── content-publish-receipts / S-cp-publish-receipts 验收 ─────────────────────
//   node --test lib/test/content-publish-receipt.test.mjs
//
// 判据（blueprint product-blueprints/content-production.yaml S-cp-publish-receipts）：
//   A1 一次已完成的上传提交 → 回写回执 → 记录平台、账号、标题、提交时间、封面与作品标识；
//      缺任一项即为不完整回执；
//   A2 回执记为已发布 → 复核公开状态 → 必须能给出平台侧可见证据；
//      只见到发布成功页的必须记为待复核。

import assert from "node:assert/strict";
import { test } from "node:test";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  PUBLISH_RECEIPT_SCHEMA,
  PublishReceiptError,
  RECEIPT_REQUIRED_FIELDS,
  auditReceipts,
  claimPublished,
  collectManifestReceipts,
  createPublishReceipt,
  validateReceipt,
} from "../content-publish-receipt.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, "..", "..");
const CLI = path.join(REPO, "scripts", "check-publish-receipts.mjs");

function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "publish-receipt-"));
}

function runCli(args) {
  return spawnSync(process.execPath, [CLI, ...args], { cwd: REPO, encoding: "utf8", timeout: 30000 });
}

const FULL = {
  platform: "哔哩哔哩",
  account: "寻数星研",
  title: "AGENTS.md 越写越厚？用多 Harness + 规范驱动开发，把 AI 编程拉回可控",
  submitted_at: "2026-12-30T09:30:00+08:00",
  cover: "output/promo-materials/covers/哔哩哔哩-开发者版-封面.png",
  work_id: "BV1dG21z9Ehf",
};

test("A1 已完成的上传提交回写回执：六项齐全；缺任一项即不完整回执并点名", () => {
  assert.equal(RECEIPT_REQUIRED_FIELDS.length, 6);
  const receipt = createPublishReceipt({ ...FULL, url: "https://www.bilibili.com/video/BV1dG21z9Ehf" }, { now: "2027-01-01T06:00:00Z" });
  assert.equal(receipt.schema, PUBLISH_RECEIPT_SCHEMA);
  assert.equal(receipt.platform, "哔哩哔哩");
  assert.equal(receipt.account, "寻数星研");
  assert.equal(receipt.title, FULL.title);
  assert.equal(receipt.submitted_at, FULL.submitted_at);
  assert.equal(receipt.cover, FULL.cover);
  assert.equal(receipt.work_id, "BV1dG21z9Ehf");
  assert.equal(receipt.status, "submitted");

  // 缺「封面」与「作品标识」→ 点名缺哪几项。
  const { cover, work_id, ...missingSome } = FULL;
  assert.ok(cover && work_id);
  assert.deepEqual(validateReceipt(missingSome).missing, ["cover", "work_id"]);
  assert.throws(
    () => createPublishReceipt(missingSome),
    (e) => {
      assert.ok(e instanceof PublishReceiptError);
      assert.equal(e.code, "RECEIPT_INCOMPLETE");
      assert.deepEqual(e.details.missing, ["cover", "work_id"]);
      assert.deepEqual(e.details.missing_labels, ["封面", "作品标识"]);
      assert.match(e.message, /封面、作品标识/);
      return true;
    },
  );

  // CLI：回执文件里有一条不完整 → exit 1，点名缺项。
  const dir = tmpDir();
  const file = path.join(dir, "receipts.json");
  fs.writeFileSync(file, JSON.stringify({ receipts: [{ ...FULL, work_id: null }] }));
  const r = runCli([file]);
  assert.equal(r.status, 1, `stdout:\n${r.stdout}\nstderr:\n${r.stderr}`);
  assert.match(r.stdout, /\[incomplete\] #0/);
  assert.match(r.stdout, /缺: 作品标识/);
});

test("A2 记为已发布必须有平台侧可见证据；只见发布成功页记为待复核且判红", () => {
  const receipt = createPublishReceipt(FULL, { now: "2027-01-01T06:00:00Z" });

  // 平台侧可见证据（URL + 稿件已开放浏览）→ published。
  const ok = claimPublished(receipt, {
    evidence: { kind: "platform_visible", url: "https://www.bilibili.com/video/BV1dG21z9Ehf", detail: "稿件已开放浏览" },
    now: "2027-01-01T06:05:00Z",
  });
  assert.equal(ok.status, "published");
  assert.equal(ok.verification.kind, "platform_visible");
  assert.equal(ok.verification.url, "https://www.bilibili.com/video/BV1dG21z9Ehf");

  // 只见到发布成功页 → 必须待复核，绝不写 published。
  const pending = claimPublished(receipt, {
    evidence: { kind: "success_page_only", detail: "发布成功页已确认；未捕获笔记 URL" },
    now: "2027-01-01T06:05:00Z",
  });
  assert.equal(pending.status, "pending_verification");
  assert.match(pending.verification.reason, /发布成功页/);
  assert.match(pending.verification.reason, /待复核/);

  const noEvidence = claimPublished(receipt, { now: "2027-01-01T06:05:00Z" });
  assert.equal(noEvidence.status, "pending_verification");

  // CLI：声称已发布但只给发布成功页 → 判红并输出待复核原因。
  const dir = tmpDir();
  const dirtyFile = path.join(dir, "claimed.json");
  fs.writeFileSync(
    dirtyFile,
    JSON.stringify([
      { ...FULL, claimed_status: "published", evidence: { kind: "success_page_only", detail: "发布成功页已确认" } },
    ]),
  );
  const r1 = runCli([dirtyFile]);
  assert.equal(r1.status, 1, `stdout:\n${r1.stdout}\nstderr:\n${r1.stderr}`);
  assert.match(r1.stdout, /\[unverified\] #0/);
  assert.match(r1.stdout, /status=pending_verification/);
  assert.match(r1.stdout, /只见到发布成功页/);

  // CLI：六项齐全且平台侧可见证据 → pass exit 0。
  const cleanFile = path.join(dir, "clean.json");
  fs.writeFileSync(
    cleanFile,
    JSON.stringify([
      { ...FULL, claimed_status: "published", evidence: { kind: "platform_visible", url: "https://www.bilibili.com/video/BV1dG21z9Ehf" } },
    ]),
  );
  const r2 = runCli([cleanFile]);
  assert.equal(r2.status, 0, `stdout:\n${r2.stdout}\nstderr:\n${r2.stderr}`);
  assert.match(r2.stdout, /result=PASS/);
  assert.match(r2.stdout, /published=1/);
});

test("清单抽取 + 审计：已发布任务附证据分类，缺字段/只发布成功页都被点名", () => {
  const manifest = {
    tasks: [
      {
        id: "channels-general",
        platform: "微信视频号",
        coverPath: "output/promo-materials/covers/微信视频号-普通人版-封面.png",
        status: "published",
        publishResult: {
          platform: "微信视频号",
          account: "寻数科技",
          title: "30 分钟 搭一支自己的 AI 团队",
          publishedAt: "2026-12-30T22:56:00+08:00",
          reviewStatus: "已发表",
          url: null,
          note: "视频号助手视频列表顶部已显示已发表，封面已更新；未捕获分享 URL。",
        },
      },
      {
        id: "kuaishou-general",
        platform: "快手",
        status: "submitted_pending_review",
        publishResult: {
          platform: "快手",
          account: "寻数星研",
          submittedAt: "2026-12-30",
          reviewStatus: "审核中",
          url: null,
          note: "作品管理显示审核中，封面已应用；未捕获作品 URL。",
        },
      },
    ],
    domainPublications: [
      {
        id: "xhs-domain-erp",
        platform: "小红书",
        account: "寻数星研",
        title: "流程变了，系统不该等排期",
        status: "submitted_pending_review",
        submittedAt: "2026-12-31T00:39:00+08:00",
        cover: "output/content-wave-c/DOM-ERP/covers/小红书-领域-封面.png",
        url: null,
        note: "发布成功页已确认；笔记管理显示审核中。",
      },
    ],
  };
  const receipts = collectManifestReceipts(manifest);
  assert.equal(receipts.length, 3);
  const result = auditReceipts(receipts);
  assert.equal(result.verdict, "fail");
  assert.equal(result.incomplete.length, 3);
  // channels-general：五项齐全（cover 来自 coverPath），但未捕获分享 URL → 缺作品标识；
  // 已发表有平台侧列表证据（视频列表显示已发表）→ evidence 分类为 platform_visible，计入 published。
  const ch = receipts[0];
  assert.deepEqual(validateReceipt(ch).missing_labels, ["作品标识"]);
  assert.equal(ch.evidence.kind, "platform_visible");
  assert.equal(result.published_count, 1);
  // 快手缺 title/cover/work_id；domainPublications 缺作品标识。
  const ks = result.incomplete.find((x) => x.source === "tasks:kuaishou-general");
  assert.deepEqual(ks.missing_labels, ["标题", "封面", "作品标识"]);
});

test("错误边界：CLI 缺参数 exit 2、坏 JSON exit 2、文件缺失 exit 2；输入形状非法 exit 2", () => {
  const r0 = runCli([]);
  assert.equal(r0.status, 2);
  const dir = tmpDir();
  const bad = path.join(dir, "bad.json");
  fs.writeFileSync(bad, "{oops");
  assert.equal(runCli([bad]).status, 2);
  assert.equal(runCli([path.join(dir, "nope.json")]).status, 2);
  const objFile = path.join(dir, "obj.json");
  fs.writeFileSync(objFile, JSON.stringify({ notReceipts: true }));
  assert.equal(runCli([objFile]).status, 2);

  assert.equal(auditReceipts([]).verdict, "pass");
  assert.equal(auditReceipts([]).total, 0);
});
