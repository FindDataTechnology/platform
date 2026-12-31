#!/usr/bin/env node
// memory-share-package acceptance（openspec/changes/memory-share-package/acceptance.yaml）
//
//   node openspec/changes/memory-share-package/acceptance/memory-share-package.mjs
//       → 串起五条故事 × 两条场景 = 10 条场景，全部在本地真实 SQLite + 真实 HTTP 上跑；
//         任一红即非零退出，全绿打印 `memory-share-package: 10/10 scenarios PASS` 并 exit 0。
//
//   node openspec/changes/memory-share-package/acceptance/memory-share-package.mjs --negative-empty-audit
//       → 负例模式：把已分享包的审计记录清空后，再声称「该分享已完成」必须判红；
//         脚本正是按这条判红以退出码 1 结束（acceptance.yaml 期望 exit-code=1）。
//
// 五条故事：
//   S-ms-share-package      A1 快照冻结：原页更新后旧包仍返回发出时版本，现行版本另栏不覆盖
//                           A2 未知来源页拒绝成包并点名该页 id
//   S-ms-receipt            A1 首次打开产生带时间与接收者标识的查看回执，发送方读状态可见
//                           A2 未打开时读状态 = sent，响应体绝不出现 viewed / 已读
//   S-ms-expiry-revoke      A1 过期包 410 且响应体不含正文
//                           A2 撤回后立即 410，此前查看记录仍在，revoked 事件可审计
//   S-ms-external-marking   A1 未标记 external_ok 的页进 external 包被拒并点名标记（同页 internal 放行）
//                           A2 撤外发标记后已发出的 external 包拒正文，并写 marking_revoked 审计事件
//   S-ms-share-audit        A1 created→viewed→revoked 三类事件按时间回放、互不覆盖、只增不改
//                           A2 审计记录缺失时，任何「该分享已完成」的声明判红

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, "..", "..", "..", "..");
const NEGATIVE_EMPTY_AUDIT = process.argv.includes("--negative-empty-audit");

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "ms-acceptance-"));
// 验收夹具：只在本脚本自己的临时 SQLite 上跑（与 lib/test/share-*.test.mjs 同一模式，
// db.js 具名允许的测试夹具开关；绝不触线上 PG）。
process.env.PLATFORM_ALLOW_SQLITE_TESTS = "1";
process.env.DB_PATH = path.join(tmpRoot, "app.db");
process.env.SESSIONS_STORE_DIR = path.join(tmpRoot, "sessions-store");
fs.mkdirSync(process.env.SESSIONS_STORE_DIR, { recursive: true });

const express = (await import("express")).default;
const dbModule = await import("../../../../db.js");
await dbModule.initDb();
const share = await import("../../../../lib/share-package.js");
const { createShareRoutes } = await import("../../../../server/share-routes.js");

const handle = () => dbModule.getDb();
let pageSeq = 0;

const app = express();
app.use(express.json());
createShareRoutes(app, { db: handle() });
const server = await new Promise((resolve) => {
  const s = app.listen(0, "127.0.0.1", () => resolve(s));
});
const base = `http://127.0.0.1:${server.address().port}`;

async function shutdown() {
  await new Promise((resolve) => server.close(resolve));
  try {
    handle().close();
  } catch {
    /* already closed */
  }
  try {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  } catch {
    /* best effort */
  }
}

function seedPage(body) {
  const id = `pg-accept-${++pageSeq}`;
  handle()
    .prepare(
      `INSERT INTO knowledge_pages
         (id, rel, type, title, description, status, trust, stale, generated_by,
          generated_at, verified_by, verified_at, superseded_by, body, updated_at)
       VALUES (?, ?, 'note', ?, NULL, 'stable', 'unverified', 0, 'test',
               '2026-12-30T08:00:00.000Z', NULL, NULL, NULL, ?, '2026-12-30T08:00:00.000Z')`,
    )
    .run(id, `notes/${id}.md`, `验收页 ${id}`, body);
  return id;
}

async function http(method, urlPath, body) {
  const res = await fetch(`${base}${urlPath}`, {
    method,
    headers: { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = null;
  }
  return { status: res.status, body: json, text };
}

async function createPkg(input = {}) {
  const res = await http("POST", "/api/share/packages", {
    sharedBy: "acceptance@example.com",
    audience: "internal",
    ...input,
  });
  assert.equal(res.status, 201, `创建分享包应 201，实际 ${res.status}: ${res.text}`);
  return res.body.package;
}

/** 判红的统一口径：审计记录缺失 / 缺生命周期事件 → ok:false。 */
const judgeShareCompleted = (trace, expected) =>
  share.shareCompletionVerdict(trace, { expected });

// ── 负例模式：审计被清空后，声称「该分享已完成」必须判红 → 退出码 1 ────────────
if (NEGATIVE_EMPTY_AUDIT) {
  try {
    const pageId = seedPage("负例：审计被清空后的正文-ACCEPT-NEG-0001");
    const pkg = await createPkg({ pageId });
    const opened = await http("POST", `/api/share/packages/${pkg.id}/open`, {
      recipient: "viewer@example.com",
    });
    assert.equal(opened.status, 200);
    // 清空该包的审计记录（只动本验收脚本自己的临时库），然后声称分享已完成
    handle().prepare("DELETE FROM share_events WHERE package_id = ?").run(pkg.id);
    assert.deepEqual(share.shareTrace(pkg.id, { db: handle() }), []);
    const verdict = judgeShareCompleted(share.shareTrace(pkg.id, { db: handle() }), [
      "created",
      "viewed",
    ]);
    console.error(`RED  S-ms-share-audit A2 审计为空仍声称分享已完成 → 判红：${verdict.reason}`);
    await shutdown();
    process.exit(verdict.ok ? 0 : 1);
  } catch (err) {
    console.error(`RED  S-ms-share-audit A2 负例模式异常：${err?.stack ?? err}`);
    await shutdown();
    process.exit(1);
  }
}

// ── 正常模式：五条故事 × 两条场景 ────────────────────────────────────────────
const results = [];
async function scenario(story, scenarioId, title, fn) {
  try {
    await fn();
    results.push({ story, scenarioId, ok: true });
    console.log(`PASS ${story} ${scenarioId} ${title}`);
  } catch (err) {
    results.push({ story, scenarioId, ok: false });
    console.log(`FAIL ${story} ${scenarioId} ${title}: ${err?.message ?? err}`);
  }
}

// S-ms-share-package
await scenario("S-ms-share-package", "A1", "包是快照：原页更新后旧包仍返回发出时版本，现行版本另栏不覆盖", async () => {
  const pageId = seedPage("快照原文 v1-ACCEPT-SNAP-1001");
  const pkg = await createPkg({ pageId });
  assert.equal(pkg.body, "快照原文 v1-ACCEPT-SNAP-1001");

  handle()
    .prepare("UPDATE knowledge_pages SET body = ?, updated_at = ? WHERE id = ?")
    .run("更正版 v2-ACCEPT-SNAP-1001", "2026-12-30T09:00:00.000Z", pageId);

  const got = await http("GET", `/api/share/packages/${pkg.id}`);
  assert.equal(got.status, 200);
  assert.equal(got.body.package.body, "快照原文 v1-ACCEPT-SNAP-1001", "发出时版本正文不被原页更新改写");
  assert.equal(got.body.package.snapshot.body, "快照原文 v1-ACCEPT-SNAP-1001");
  assert.equal(got.body.package.immutable, true);
  assert.equal(got.body.package.current.corrected, true, "现行版本另栏并注明已更正");
  assert.notEqual(
    got.body.package.current.content_hash,
    got.body.package.snapshot.content_hash,
    "两栏互不覆盖：现行版本指纹 ≠ 发出时版本指纹",
  );
});

await scenario("S-ms-share-package", "A2", "未知来源页拒绝成包并点名该页 id", async () => {
  const missingId = "pg-accept-no-such-page";
  const res = await http("POST", "/api/share/packages", {
    pageId: missingId,
    sharedBy: "acceptance@example.com",
    audience: "internal",
  });
  assert.equal(res.status, 404);
  assert.equal(res.body.code, "SHARE_PACKAGE_PAGE_NOT_FOUND");
  assert.ok(res.text.includes(missingId), `错误信息必须点名该页 id：${res.text}`);
});

// S-ms-receipt
await scenario("S-ms-receipt", "A1", "首次打开产生带时间与接收者标识的查看回执，发送方读状态可见", async () => {
  const pkg = await createPkg({ pageId: seedPage("回执查看正文-ACCEPT-REC-1002") });
  const viewedAt = "2026-12-31T10:00:00.000Z";
  const opened = await http("POST", `/api/share/packages/${pkg.id}/open`, {
    recipient: "viewer@example.com",
    at: viewedAt,
  });
  assert.equal(opened.status, 200);
  assert.equal(opened.body.first_view, true);
  assert.equal(opened.body.first_viewed_at, viewedAt);
  assert.equal(opened.body.receipt.kind, "viewed");
  assert.equal(opened.body.receipt.recipient, "viewer@example.com");
  assert.equal(opened.body.receipt.at, viewedAt);

  const st = await http("GET", `/api/share/packages/${pkg.id}/status`);
  assert.equal(st.status, 200);
  assert.equal(st.body.status, "viewed");
  assert.equal(st.body.first_opened_by, "viewer@example.com");
  assert.equal(st.body.first_opened_at, viewedAt);
  assert.equal(st.body.open_count, 1);
  const receipts = share
    .listShareReceipts(pkg.id, { db: handle() })
    .filter((r) => r.kind === "viewed");
  assert.equal(receipts.length, 1);
  assert.equal(receipts[0].first_viewed_at, viewedAt);
});

await scenario("S-ms-receipt", "A2", "未打开时读状态 = sent，响应体绝不出现 viewed / 已读", async () => {
  const pkg = await createPkg({ pageId: seedPage("未打开正文-ACCEPT-REC-1003") });
  const st = await http("GET", `/api/share/packages/${pkg.id}/status`);
  assert.equal(st.status, 200);
  assert.equal(st.body.status, "sent");
  assert.equal(st.body.opened, false);
  assert.equal(st.body.open_count, 0);
  assert.equal(st.body.receipt, null);
  assert.ok(!st.text.includes("viewed"), `未打开状态响应体不得出现 viewed：${st.text}`);
  assert.ok(!st.text.includes("已读"), `未打开状态响应体不得出现「已读」：${st.text}`);
  assert.equal(
    share.listShareReceipts(pkg.id, { db: handle() }).filter((r) => r.kind === "viewed").length,
    0,
  );
});

// S-ms-expiry-revoke
await scenario("S-ms-expiry-revoke", "A1", "过期包打开 410 且响应体不含正文", async () => {
  const secret = "过期正文-ACCEPT-EXP-1004";
  const pageId = seedPage(secret);
  const past = new Date(Date.now() - 60_000).toISOString();
  const pkg = await createPkg({ pageId, expiresAt: past });

  const got = await http("GET", `/api/share/packages/${pkg.id}`);
  assert.equal(got.status, 410);
  assert.equal(got.body.code, "SHARE_PACKAGE_EXPIRED");
  assert.match(got.body.error, /过期/);
  assert.ok(!got.text.includes("ACCEPT-EXP-1004"), `410 响应体不得含包正文：${got.text}`);

  const open = await http("POST", `/api/share/packages/${pkg.id}/open`, {
    recipient: "viewer@example.com",
  });
  assert.equal(open.status, 410);
  assert.equal(open.body.code, "SHARE_PACKAGE_EXPIRED");
  assert.ok(!open.text.includes("ACCEPT-EXP-1004"));
  assert.equal(
    share.listShareReceipts(pkg.id, { db: handle() }).filter((r) => r.kind === "viewed").length,
    0,
  );
});

await scenario("S-ms-expiry-revoke", "A2", "撤回后立即 410，此前查看记录仍在，revoked 事件可审计", async () => {
  const secret = "撤回正文-ACCEPT-REV-1005";
  const pageId = seedPage(secret);
  const pkg = await createPkg({ pageId, expiresAt: new Date(Date.now() + 3600_000).toISOString() });

  const opened = await http("POST", `/api/share/packages/${pkg.id}/open`, {
    recipient: "viewer1@example.com",
  });
  assert.equal(opened.status, 200);

  const revoked = await http("POST", `/api/share/packages/${pkg.id}/revoke`, {
    by: "owner@example.com",
    reason: "acceptance 撤回",
  });
  assert.equal(revoked.status, 200);
  assert.ok(revoked.body.revoked_at);

  const got = await http("GET", `/api/share/packages/${pkg.id}`);
  assert.equal(got.status, 410);
  assert.equal(got.body.code, "SHARE_PACKAGE_REVOKED");
  assert.ok(!got.text.includes("ACCEPT-REV-1005"));

  const reopen = await http("POST", `/api/share/packages/${pkg.id}/open`, {
    recipient: "viewer2@example.com",
  });
  assert.equal(reopen.status, 410);
  assert.equal(reopen.body.code, "SHARE_PACKAGE_REVOKED");
  assert.ok(!reopen.text.includes("ACCEPT-REV-1005"));

  // 此前的查看记录仍在
  const viewed = share
    .listShareReceipts(pkg.id, { db: handle() })
    .filter((r) => r.kind === "viewed");
  assert.equal(viewed.length, 1);
  assert.equal(viewed[0].recipient, "viewer1@example.com");

  // 撤回事件可审计
  const trace = share.shareTrace(pkg.id, { db: handle() });
  const revokedEvent = trace.find((e) => e.type === "revoked");
  assert.ok(revokedEvent, "必须留下 revoked 审计事件");
  assert.equal(revokedEvent.actor, "owner@example.com");
  assert.equal(revokedEvent.details.reason, "acceptance 撤回");
  assert.equal(revokedEvent.at, revoked.body.revoked_at);
});

// S-ms-external-marking
await scenario("S-ms-external-marking", "A1", "未标记 external_ok 的页进 external 包被拒并点名标记；同页 internal 放行", async () => {
  const pageId = seedPage("未标记外发页-ACCEPT-EXT-1006");
  const denied = await http("POST", "/api/share/packages", {
    pageId,
    sharedBy: "acceptance@example.com",
    audience: "external",
  });
  assert.equal(denied.status, 403);
  assert.equal(denied.body.code, "SHARE_PACKAGE_EXTERNAL_NOT_MARKED");
  assert.ok(denied.body.error.includes("external_ok"), `必须点名 external_ok：${denied.body.error}`);
  assert.equal(denied.body.missing_mark, "external_ok");

  const internal = await http("POST", "/api/share/packages", {
    pageId,
    sharedBy: "acceptance@example.com",
    audience: "internal",
  });
  assert.equal(internal.status, 201, `internal 包不得受外发标记限制：${internal.text}`);
});

await scenario("S-ms-external-marking", "A2", "撤外发标记后已发出的 external 包拒正文，并写 marking_revoked 审计事件", async () => {
  const secret = "撤标外发正文-ACCEPT-EXT-1007";
  const pageId = seedPage(secret);
  share.markSharePageExternal(pageId, { by: "compliance@example.com" }, { db: handle() });
  const ext = await http("POST", "/api/share/packages", {
    pageId,
    sharedBy: "acceptance@example.com",
    audience: "external",
  });
  assert.equal(ext.status, 201, ext.text);
  const extId = ext.body.package.id;

  share.revokeSharePageMark(pageId, { by: "compliance@example.com" }, { db: handle() });

  const got = await http("GET", `/api/share/packages/${extId}`);
  assert.equal(got.status, 410);
  assert.equal(got.body.code, "SHARE_PACKAGE_MARKING_REVOKED");
  assert.ok(!got.text.includes("ACCEPT-EXT-1007"), `撤标后拒绝正文：${got.text}`);

  const trace = share.shareTrace(extId, { db: handle() });
  const mk = trace.find((e) => e.type === "marking_revoked");
  assert.ok(mk, "必须留下 marking_revoked 审计事件");
  assert.equal(mk.details.page_id, pageId);
  assert.equal(mk.actor, "compliance@example.com");
});

// S-ms-share-audit
await scenario("S-ms-share-audit", "A1", "created→viewed→revoked 按时间回放、互不覆盖、只增不改", async () => {
  // 只增不改：源码面 share_events 无 UPDATE / DELETE 路径
  const src = fs.readFileSync(path.join(REPO, "lib/share-package.js"), "utf8");
  assert.ok(!/UPDATE\s+share_events\b/i.test(src), "share_events 不得有 UPDATE 路径");
  assert.ok(!/DELETE\s+FROM\s+share_events\b/i.test(src), "share_events 不得有 DELETE 路径");

  const pageId = seedPage("审计回放正文-ACCEPT-AUDIT-1008");
  const pkg = await createPkg({ pageId });
  const viewedAt = new Date(Date.now() + 1000).toISOString();
  const revokedAt = new Date(Date.now() + 2000).toISOString();

  const opened = await http("POST", `/api/share/packages/${pkg.id}/open`, {
    recipient: "viewer@example.com",
    at: viewedAt,
  });
  assert.equal(opened.status, 200);
  const revoked = await http("POST", `/api/share/packages/${pkg.id}/revoke`, {
    by: "owner@example.com",
    at: revokedAt,
  });
  assert.equal(revoked.status, 200);

  const trace = share.shareTrace(pkg.id, { db: handle() });
  assert.deepEqual(trace.map((e) => e.type), ["created", "viewed", "revoked"], "三类事件互不覆盖");
  assert.deepEqual(trace.map((e) => e.seq), [1, 2, 3], "按序追加，无覆盖重排");
  assert.equal(new Set(trace.map((e) => e.event_id)).size, 3, "三条事件各有独立 id");
  assert.equal(trace[0].at, pkg.created_at);
  assert.equal(trace[1].at, viewedAt);
  assert.equal(trace[2].at, revokedAt);
  assert.ok(
    trace.every((e, i) => i === 0 || Date.parse(trace[i - 1].at) <= Date.parse(e.at)),
    "事件时间单调不减，可回放",
  );

  // 撤回后再次访问（410）不重写、不追加覆盖这三次事件
  const again = await http("GET", `/api/share/packages/${pkg.id}`);
  assert.equal(again.status, 410);
  const after = share.shareTrace(pkg.id, { db: handle() });
  assert.deepEqual(
    after.map((e) => [e.seq, e.type, e.at, e.event_id]),
    trace.map((e) => [e.seq, e.type, e.at, e.event_id]),
    "回放与访问只读：既有事件原样保留",
  );
  const verdict = judgeShareCompleted(trace, ["created", "viewed", "revoked"]);
  assert.equal(verdict.ok, true, `事件齐全时声明成立：${verdict.reason}`);
});

await scenario("S-ms-share-audit", "A2", "审计记录缺失时，任何「该分享已完成」的声明判红", async () => {
  const pageId = seedPage("审计缺失正文-ACCEPT-AUDIT-1009");
  const pkg = await createPkg({ pageId });
  const opened = await http("POST", `/api/share/packages/${pkg.id}/open`, {
    recipient: "viewer@example.com",
  });
  assert.equal(opened.status, 200);

  // 清空该包的审计记录（只动本验收脚本自己的临时库）
  handle().prepare("DELETE FROM share_events WHERE package_id = ?").run(pkg.id);
  const trace = share.shareTrace(pkg.id, { db: handle() });
  assert.deepEqual(trace, []);

  const verdict = judgeShareCompleted(trace, ["created", "viewed"]);
  assert.equal(verdict.ok, false, "审计为空时声称分享已完成必须判红");
  assert.match(verdict.reason, /审计记录缺失|shareTrace 为空/);

  // 缺口径同样判红（有记录但缺生命周期事件）
  const partial = judgeShareCompleted(
    [{ type: "created" }],
    ["created", "viewed"],
  );
  assert.equal(partial.ok, false);
  assert.match(partial.reason, /缺事件.*viewed/);

  // 单独运行负例模式（--negative-empty-audit）时，脚本须以退出码 1 判红。
});

const passed = results.filter((r) => r.ok).length;
const total = results.length;
console.log(`memory-share-package: ${passed}/${total} scenarios PASS`);
await shutdown();
process.exit(passed === total ? 0 : 1);
