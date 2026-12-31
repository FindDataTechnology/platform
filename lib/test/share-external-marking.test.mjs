// ── memory-share-package 1.4: 外发标记（external 包只收录 external_ok 页） ───
//   node --test lib/test/share-external-marking.test.mjs
//
// 判据（tasks.yaml 1.4 / acceptance ms-external-marking）：
//   A1 未标记 external_ok 的页进 audience=external 包时抛错，错误信息点名缺 external_ok 标记；
//   A2 同页进 audience=internal 包不受限（同一页两包一拒一允，负例对照）；
//   A3 已发出 external 包所引页的标记被撤销后，再次打开按撤销后状态处理（拒绝正文）
//      并写 marking_revoked 审计事件。

import assert from "node:assert/strict";
import { test, before, after } from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import express from "express";

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "share-marking-"));
process.env.DB_PATH = path.join(tmpRoot, "app.db");
process.env.SESSIONS_STORE_DIR = path.join(tmpRoot, "sessions-store");
fs.mkdirSync(process.env.SESSIONS_STORE_DIR, { recursive: true });

const dbModule = await import("../../db.js");
await dbModule.initDb();
const share = await import("../share-package.js");
const { createShareRoutes } = await import("../../server/share-routes.js");

let server;
let base;
let pageSeq = 0;

const handle = () => dbModule.getDb();

before(async () => {
  const app = express();
  app.use(express.json());
  createShareRoutes(app, { db: handle() });
  await new Promise((resolve) => {
    server = app.listen(0, "127.0.0.1", resolve);
  });
  base = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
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
});

function seedPage(body = "外发标记测试的原始结论正文") {
  const id = `pg-mark-${++pageSeq}`;
  handle()
    .prepare(
      `INSERT INTO knowledge_pages
         (id, rel, type, title, description, status, trust, stale, generated_by,
          generated_at, verified_by, verified_at, superseded_by, body, updated_at)
       VALUES (?, ?, 'note', ?, NULL, 'stable', 'unverified', 0, 'test',
               '2026-12-30T08:00:00.000Z', NULL, NULL, NULL, ?, '2026-12-30T08:00:00.000Z')`,
    )
    .run(id, `notes/${id}.md`, `标题 ${id}`, body);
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

function countPackages() {
  return Number(handle().prepare("SELECT COUNT(*) AS n FROM share_packages").get().n);
}

test("A1 未标记 external_ok 的页进外发包被拒：点名缺 external_ok，且不落库任何包", async () => {
  const pageId = seedPage("未标记页-EXTERNAL-DENY-5521");
  const before = countPackages();

  const res = await http("POST", "/api/share/packages", {
    pageId,
    sharedBy: "owner@example.com",
    audience: "external",
  });
  assert.equal(res.status, 403, `未标记页外发必须被拒，实际 ${res.status}: ${res.text}`);
  assert.equal(res.body.code, "SHARE_PACKAGE_EXTERNAL_NOT_MARKED");
  assert.ok(res.body.error.includes("external_ok"), `错误信息必须点名 external_ok：${res.body.error}`);
  assert.equal(res.body.missing_mark, "external_ok");
  assert.equal(res.body.audience, "external");
  assert.equal(countPackages(), before, "被拒的请求不得落库任何包");

  // lib 纯函数层同判：显式注入原页也绕不过外发标记（不依赖 knowledge_pages）
  assert.throws(
    () =>
      share.createSharePackage(
        {
          pageId: "injected-page",
          sharedBy: "owner@example.com",
          audience: "external",
          page: { id: "injected-page", body: "注入原页正文", source: "knowledge:notes/x.md" },
        },
        { db: handle() },
      ),
    (err) =>
      err.code === "SHARE_PACKAGE_EXTERNAL_NOT_MARKED" &&
      /external_ok/.test(err.message) &&
      err.status === 403,
    "注入原页也不得绕过 external_ok 标记闸",
  );

  // 标记不存在时读标记返回 null（未标记，而非已标记）
  assert.equal(share.getSharePageMark(pageId, { db: handle() }), null);
});

test("A2 同页两包一拒一允：internal 不受限，标 external_ok 后 external 才放行", async () => {
  const pageId = seedPage("同一页-INTERNAL-OK-6632");

  // 未标记时：internal 正常创建（负例对照）
  const internal = await http("POST", "/api/share/packages", {
    pageId,
    sharedBy: "owner@example.com",
    audience: "internal",
  });
  assert.equal(internal.status, 201, `internal 包不得受外发标记限制：${internal.text}`);
  assert.equal(internal.body.package.audience, "internal");

  // 同一页 external 仍被拒
  const denied = await http("POST", "/api/share/packages", {
    pageId,
    sharedBy: "owner@example.com",
    audience: "external",
  });
  assert.equal(denied.status, 403);
  assert.equal(denied.body.code, "SHARE_PACKAGE_EXTERNAL_NOT_MARKED");

  // 打上 external_ok 标记后，同一页 external 放行
  const mark = share.markSharePageExternal(pageId, {
    by: "compliance@example.com",
    note: "已复核可外发",
  }, { db: handle() });
  assert.equal(mark.external_ok, true);
  assert.equal(mark.page_id, pageId);
  assert.equal(mark.marked_by, "compliance@example.com");
  assert.ok(mark.marked_at);
  assert.equal(mark.revoked_at, null);

  const external = await http("POST", "/api/share/packages", {
    pageId,
    sharedBy: "owner@example.com",
    audience: "external",
  });
  assert.equal(external.status, 201, `已标记页外发应放行：${external.text}`);
  assert.equal(external.body.package.audience, "external");
  assert.ok(external.body.package.body.includes("INTERNAL-OK-6632"));

  // 打开已标记的外发包正常返回正文
  const got = await http("GET", `/api/share/packages/${external.body.package.id}`);
  assert.equal(got.status, 200);
  assert.ok(got.body.package.body.includes("INTERNAL-OK-6632"));
});

test("A3 撤外发标记后：已发出 external 包立即拒正文并写 marking_revoked 事件；internal 包不受影响", async () => {
  const secret = "已标记后撤标的正文-REVOKED-MARK-7743";
  const pageId = seedPage(secret);
  share.markSharePageExternal(pageId, { by: "compliance@example.com" }, { db: handle() });

  const ext = await http("POST", "/api/share/packages", {
    pageId,
    sharedBy: "owner@example.com",
    audience: "external",
  });
  assert.equal(ext.status, 201, ext.text);
  const extId = ext.body.package.id;

  const internal = await http("POST", "/api/share/packages", {
    pageId,
    sharedBy: "owner@example.com",
    audience: "internal",
  });
  assert.equal(internal.status, 201, internal.text);
  const intId = internal.body.package.id;

  // 撤标前：外发包被正常查看过一次
  const opened = await http("POST", `/api/share/packages/${extId}/open`, {
    recipient: "receiver@example.com",
  });
  assert.equal(opened.status, 200);
  assert.ok(opened.text.includes("REVOKED-MARK-7743"));

  // 撤销该页的 external_ok 标记
  const revokedMark = share.revokeSharePageMark(pageId, {
    by: "compliance@example.com",
    note: "复核发现不宜外发",
  }, { db: handle() });
  assert.equal(revokedMark.external_ok, false);
  assert.ok(revokedMark.revoked_at);
  assert.equal(revokedMark.revoked_by, "compliance@example.com");

  // 再次打开外发包：按撤销后状态处理 —— 410、响应体零命中正文
  const again = await http("GET", `/api/share/packages/${extId}`);
  assert.equal(again.status, 410, `撤标后外发包必须拒正文，实际 ${again.status}: ${again.text}`);
  assert.equal(again.body.code, "SHARE_PACKAGE_MARKING_REVOKED");
  assert.equal(again.body.reason, "marking_revoked");
  assert.ok(!again.text.includes("REVOKED-MARK-7743"), `410 响应体不得含包正文：${again.text}`);

  const reopen = await http("POST", `/api/share/packages/${extId}/open`, {
    recipient: "receiver2@example.com",
  });
  assert.equal(reopen.status, 410);
  assert.equal(reopen.body.code, "SHARE_PACKAGE_MARKING_REVOKED");
  assert.ok(!reopen.text.includes("REVOKED-MARK-7743"));

  // marking_revoked 审计事件已写入只增台账（且不因重复 410 访问重复记）
  await http("GET", `/api/share/packages/${extId}`);
  const trace = share.shareTrace(extId, { db: handle() });
  assert.deepEqual(
    trace.map((e) => e.type),
    ["created", "viewed", "marking_revoked"],
    "撤标后应追写一条 marking_revoked 事件且不覆盖既有事件",
  );
  const mk = trace.find((e) => e.type === "marking_revoked");
  assert.equal(mk.actor, "compliance@example.com");
  assert.equal(mk.details.page_id, pageId);
  assert.equal(mk.details.revoked_by, "compliance@example.com");

  // 对照：同一页的 internal 包不受外发撤标影响，仍可读
  const internalGot = await http("GET", `/api/share/packages/${intId}`);
  assert.equal(internalGot.status, 200, "外发撤标不得牵连 internal 包");
  assert.ok(internalGot.body.package.body.includes("REVOKED-MARK-7743"));

  // 重新标记 external_ok 后，已发出的外发包按现行标记恢复可读；旧审计记录仍在
  share.markSharePageExternal(pageId, { by: "compliance@example.com" }, { db: handle() });
  const restored = await http("GET", `/api/share/packages/${extId}`);
  assert.equal(restored.status, 200, "重新标记后按现行状态放行");
  assert.ok(restored.body.package.body.includes("REVOKED-MARK-7743"));
  assert.equal(
    share.shareTrace(extId, { db: handle() }).filter((e) => e.type === "marking_revoked").length,
    1,
    "恢复可读不改写既有 marking_revoked 审计",
  );
});
