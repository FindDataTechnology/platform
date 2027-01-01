// ── content-ledger-consistency / S-cp-single-ledger 验收 ─────────────────────
//   node --test lib/test/content-ledger-consistency.test.mjs
//
// 判据（blueprint product-blueprints/content-production.yaml S-cp-single-ledger）：
//   A1 同一作品在状态文件与发布清单里被登记两次 → 跑台账一致性检查（CLI 真子进程）
//      → 点名该作品与两处取值，退出码非零；
//   A2 某作品后台仍显示审核中、有人把它记为「已发布」→ 检查判红，并在报告里给出
//      该作品最后一条回执的时间与原文。
// 另测：干净单台账 pass（exit 0）；状态字归一；缺文件/坏 JSON/缺参数的错误码。

import assert from "node:assert/strict";
import { test } from "node:test";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  LedgerConsistencyError,
  checkLedgerConsistency,
  collectManifestRecords,
  collectStatusRecords,
  formatLedgerReport,
  runLedgerCheck,
  statusClass,
} from "../content-ledger-consistency.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, "..", "..");
const CLI = path.join(REPO, "scripts", "check-content-ledger.mjs");

function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "content-ledger-"));
}

function writeJson(dir, name, obj) {
  const p = path.join(dir, name);
  fs.writeFileSync(p, JSON.stringify(obj, null, 2));
  return p;
}

function runCli(args) {
  return spawnSync(process.execPath, [CLI, ...args], { cwd: REPO, encoding: "utf8", timeout: 30000 });
}

test("A1 同一作品在状态文件与发布清单各登记一次 → 点名作品与两处取值，退出码非零", () => {
  const dir = tmpDir();
  const manifestPath = writeJson(dir, "publish-manifest.json", {
    schema: "content-release/1",
    domainPublications: [
      {
        id: "xhs-domain-erp",
        platform: "小红书",
        format: "图文",
        domain: "ERP",
        title: "流程变了，系统不该等排期",
        status: "submitted_pending_review",
        submittedAt: "2026-12-31T00:39:00+08:00",
        note: "发布成功页已确认；笔记管理显示审核中。",
      },
    ],
  });
  const statusPath = writeJson(dir, "wave-c-status.json", {
    published: [
      {
        platform: "小红书",
        format: "图文",
        domain: "ERP",
        title: "流程变了，系统不该等排期",
        status: "published",
        reviewStatus: "已过审",
        submittedAt: "2026-12-31T00:39:00+08:00",
        note: "合规重发版；发布后复核浏览 1",
      },
    ],
  });

  const r = runCli(["--manifest", manifestPath, "--status", statusPath]);
  assert.equal(r.status, 1, `stdout:\n${r.stdout}\nstderr:\n${r.stderr}`);
  assert.match(r.stdout, /\[duplicate_across_ledgers\] 小红书\|图文\|ERP/);
  assert.match(r.stdout, /流程变了，系统不该等排期/);
  // 两处取值都要出现：发布清单一处 + 状态文件一处。
  assert.match(r.stdout, /ledger=publish-manifest\.json#domainPublications status=submitted_pending_review/);
  assert.match(r.stdout, /原文: 发布成功页已确认；笔记管理显示审核中。/);
  assert.match(r.stdout, /ledger=wave-c-status\.json#published status=published review=已过审/);
  assert.match(r.stdout, /原文: 合规重发版；发布后复核浏览 1/);

  const result = runLedgerCheck({ manifestPath, statusPaths: [statusPath] });
  assert.equal(result.verdict, "fail");
  assert.equal(result.total_records, 2);
  assert.equal(result.duplicates.length, 1);
  assert.equal(result.duplicates[0].kind, "duplicate_across_ledgers");
  assert.equal(result.duplicates[0].places.length, 2);
});

test("A2 后台回执仍审核中而另一处记为已发布 → 判红，给出最后一条回执的时间与原文", () => {
  const dir = tmpDir();
  const manifestPath = writeJson(dir, "publish-manifest.json", {
    domainPublications: [
      {
        id: "xhs-domain-cs",
        platform: "小红书",
        format: "图文",
        domain: "客服",
        title: "想用 AI 帮客服，又怕它乱答应？",
        status: "published",
        submittedAt: "2026-12-31T00:39:00+08:00",
        note: "已按已发布回填",
      },
    ],
  });
  // 「最后一条回执」是时间更晚的那条审核中记录（平台后台侧）；另一处把它记为已发布。
  const statusWithReceipt = writeJson(dir, "wave-c-status.json", {
    published: [
      {
        platform: "小红书",
        format: "图文",
        domain: "客服",
        title: "想用 AI 帮客服，又怕它乱答应？",
        status: "published",
        submittedAt: "2026-12-31T00:39:00+08:00",
        note: "图文已发出",
      },
      {
        platform: "小红书",
        format: "图文",
        domain: "客服",
        title: "想用 AI 帮客服，又怕它乱答应？",
        status: "submitted_reviewing",
        submittedAt: "2026-12-31T01:05:00+08:00",
        note: "笔记管理显示：审核中，暂不可见",
      },
    ],
  });

  const result = runLedgerCheck({ manifestPath, statusPaths: [statusWithReceipt] });
  assert.equal(result.verdict, "fail");
  assert.equal(result.conflicts.length, 1);
  const c = result.conflicts[0];
  assert.equal(c.kind, "status_conflict");
  assert.equal(c.key, "小红书|图文|客服");
  assert.deepEqual([...c.classes].sort(), ["published", "reviewing"]);
  assert.equal(c.last_receipt.at, "2026-12-31T01:05:00+08:00");
  assert.equal(c.last_receipt.raw_text, "笔记管理显示：审核中，暂不可见");

  const r = runCli(["--manifest", manifestPath, "--status", statusWithReceipt]);
  assert.equal(r.status, 1, `stdout:\n${r.stdout}\nstderr:\n${r.stderr}`);
  assert.match(r.stdout, /\[status_conflict\] 小红书\|图文\|客服/);
  assert.match(r.stdout, /最后一条回执: at=2026-12-31T01:05:00\+08:00/);
  assert.match(r.stdout, /原文: 笔记管理显示：审核中，暂不可见/);
});

test("干净台账：单处登记且已发布 → pass，CLI 退出码 0", () => {
  const dir = tmpDir();
  const manifestPath = writeJson(dir, "publish-manifest.json", {
    domainPublications: [
      {
        platform: "小红书",
        format: "图文",
        domain: "ERP",
        title: "干净样例",
        status: "published",
        submittedAt: "2026-12-31T00:39:00+08:00",
        note: "已过审",
      },
    ],
  });
  const result = runLedgerCheck({ manifestPath, statusPaths: [] });
  assert.equal(result.verdict, "pass");
  assert.equal(result.duplicates.length, 0);
  assert.equal(result.conflicts.length, 0);
  const r = runCli(["--manifest", manifestPath, "--status", manifestPath]);
  // 同一文件作为 status 读时 published[] 为空，仍只有 manifest 一条记录 → pass。
  assert.equal(r.status, 0, `stdout:\n${r.stdout}\nstderr:\n${r.stderr}`);
  assert.match(r.stdout, /result=PASS/);
  assert.match(formatLedgerReport(result), /result=PASS/);
});

test("状态字归一 + 错误边界：缺文件/坏 JSON/缺参数各有明确 code 或退出码", () => {
  assert.equal(statusClass("published"), "published");
  assert.equal(statusClass("已过审"), "published");
  assert.equal(statusClass("submitted_pending_review"), "reviewing");
  assert.equal(statusClass("submitted_reviewing"), "reviewing");
  assert.equal(statusClass("审核中"), "reviewing");
  assert.equal(statusClass("submitted_success"), "submitted");
  assert.equal(statusClass("removed_platform_violation"), "rejected");
  assert.equal(statusClass(null), "unknown");

  const dir = tmpDir();
  const bad = path.join(dir, "bad.json");
  fs.writeFileSync(bad, "{not-json");
  assert.throws(() => runLedgerCheck({ manifestPath: path.join(dir, "missing.json") }), (e) => {
    assert.ok(e instanceof LedgerConsistencyError);
    assert.equal(e.code, "LEDGER_FILE_MISSING");
    return true;
  });
  assert.throws(() => runLedgerCheck({ manifestPath: bad }), (e) => {
    assert.equal(e.code, "LEDGER_FILE_INVALID");
    return true;
  });
  assert.throws(() => runLedgerCheck({}), (e) => {
    assert.equal(e.code, "LEDGER_MANIFEST_REQUIRED");
    return true;
  });

  const r = runCli([]);
  assert.equal(r.status, 2);

  // 抽取函数自身：无 domain 的作品按 platform|title 归并；同台账重复同判。
  const recs = [
    ...collectManifestRecords({
      additionalPublications: [
        { platform: "抖音", title: "同一条", status: "published", publishedAt: "2026-12-30T23:14:00+08:00", note: "A" },
      ],
    }),
    ...collectStatusRecords({ published: [{ platform: "抖音", title: "同一条", status: "published", submittedAt: "2026-12-30T23:14:00+08:00", note: "B" }] }, "wave-x.json"),
  ];
  const res = checkLedgerConsistency(recs);
  assert.equal(res.duplicates.length, 1);
  assert.equal(res.duplicates[0].key, "抖音|同一条");
  assert.equal(res.conflicts.length, 0);
});
