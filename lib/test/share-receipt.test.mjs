// ── memory-share-package 1.2: 回执状态机与读状态端点 ─────────────────────────
//   node --test lib/test/share-receipt.test.mjs
//
// 判据（tasks.yaml 1.2 / acceptance ms-receipt-truthful）：
//   A1 接收者首次打开后产生一条带时间与接收者标识的 viewed 回执，发送方读状态可见
//   A2 从未打开时发送方读状态返回 sent，断言绝不返回 viewed（负例必跑）
//   A3 重复打开不重复计首次查看时间（first_viewed_at 保持不变），但每次产生一条查看事件

import assert from "node:assert/strict";
import { test, before, after } from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import express from "express";

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "share-receipt-"));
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

function seedPage(body = "回执测试的原始结论正文") {
  const id = `pg-receipt-${++pageSeq}`;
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
  let json = null;
  try {
    json = await res.json();
  } catch {
    json = null;
  }
  return { status: res.status, body: json };
}

async function createPackage(sharer = "sender@example.com") {
  const pageId = seedPage();
  const res = await http("POST", "/api/share/packages", {
    pageId,
    sharedBy: sharer,
    audience: "internal",
  });
  assert.equal(res.status, 201, `创建分享包应 201，实际 ${res.status}: ${JSON.stringify(res.body)}`);
  return res.body.package;
}

function viewedEvents(packageId) {
  return share
    .shareTrace(packageId, { db: handle() })
    .filter((e) => e.type === "viewed");
}

function viewedReceipts(packageId) {
  return handle()
    .prepare(
      "SELECT * FROM share_receipts WHERE package_id = ? AND kind = 'viewed' ORDER BY at ASC, receipt_id ASC",
    )
    .all(packageId);
}

test("A2 负例：从未打开的包读状态返回 sent，响应体绝不出现 viewed / 已读", async () => {
  const pkg = await createPackage();

  const res = await http("GET", `/api/share/packages/${pkg.id}/status`);
  assert.equal(res.status, 200);
  assert.equal(res.body.status, "sent", "未打开必须返回 sent");
  assert.notEqual(res.body.status, "viewed", "未打开绝不返回 viewed");
  assert.equal(res.body.opened, false);
  assert.equal(res.body.open_count, 0);
  assert.equal(res.body.label, "未查看");
  assert.match(res.body.label, /未查看/);
  assert.equal(res.body.receipt, null);

  const serialized = JSON.stringify(res.body);
  assert.ok(
    !serialized.includes("viewed"),
    `未打开的状态响应体不得出现 viewed 字样：${serialized}`,
  );
  assert.ok(!serialized.includes("已读"), `未打开的状态响应体不得出现「已读」：${serialized}`);

  // 同一判据在 lib 纯函数层复验
  const direct = share.getShareReceiptStatus(pkg.id, { db: handle() });
  assert.equal(direct.status, "sent");
  assert.ok(!JSON.stringify(direct).includes("viewed"));

  // 库里也确实没有任何查看痕迹
  assert.equal(viewedReceipts(pkg.id).length, 0);
  assert.equal(viewedEvents(pkg.id).length, 0);
});

test("A2 状态机：送达只记 sent 回执并保持 sent，首次打开才转 viewed", async () => {
  const pkg = await createPackage("sender2@example.com");

  const delivered = await http("POST", `/api/share/packages/${pkg.id}/deliver`, {
    recipient: "recv-state@example.com",
    at: "2026-12-31T07:00:00.000Z",
  });
  assert.equal(delivered.status, 200, JSON.stringify(delivered.body));
  assert.equal(delivered.body.receipt.kind, "sent");
  assert.equal(delivered.body.receipt.recipient, "recv-state@example.com");
  assert.equal(delivered.body.status.status, "sent", "送达不等于已读");
  assert.ok(!JSON.stringify(delivered.body.status).includes("viewed"));

  const traceBefore = share.shareTrace(pkg.id, { db: handle() });
  assert.deepEqual(
    traceBefore.map((e) => e.type),
    ["created", "delivered"],
  );

  const opened = await http("POST", `/api/share/packages/${pkg.id}/open`, {
    recipient: "recv-state@example.com",
    at: "2026-12-31T07:30:00.000Z",
  });
  assert.equal(opened.status, 200, JSON.stringify(opened.body));
  assert.equal(opened.body.status.status, "viewed");
  assert.deepEqual(
    share.shareTrace(pkg.id, { db: handle() }).map((e) => e.type),
    ["created", "delivered", "viewed"],
  );
});

test("A1 首次打开产生带时间与接收者标识的 viewed 回执，发送方读状态可见", async () => {
  const pkg = await createPackage("alice@example.com");
  const recipient = "bob-receiver@example.com";
  const viewAt = "2026-12-31T08:15:00.000Z";

  const opened = await http("POST", `/api/share/packages/${pkg.id}/open`, {
    recipient,
    at: viewAt,
  });
  assert.equal(opened.status, 200, JSON.stringify(opened.body));
  assert.equal(opened.body.first_view, true, "首次打开必须标记 first_view=true");
  assert.equal(opened.body.first_viewed_at, viewAt);
  assert.equal(opened.body.receipt.kind, "viewed");
  assert.equal(opened.body.receipt.recipient, recipient);
  assert.equal(opened.body.receipt.at, viewAt);
  assert.equal(opened.body.receipt.first_viewed_at, viewAt);
  // 打开返回包本体（不可变快照）
  assert.equal(opened.body.package.id, pkg.id);
  assert.equal(opened.body.package.body, pkg.body);

  // 落库：share_receipts 有且仅有一条 viewed 回执，带时间与接收者标识
  const rows = viewedReceipts(pkg.id);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].kind, "viewed");
  assert.equal(rows[0].recipient, recipient);
  assert.equal(rows[0].at, viewAt);
  assert.equal(rows[0].first_viewed_at, viewAt);

  // 审计：created → viewed，viewed 事件带接收者与时间
  const events = viewedEvents(pkg.id);
  assert.equal(events.length, 1);
  assert.equal(events[0].recipient, recipient);
  assert.equal(events[0].at, viewAt);
  assert.equal(events[0].actor, recipient);

  // 发送方读状态可见：status 从 sent 变为 viewed
  const status = await http("GET", `/api/share/packages/${pkg.id}/status`);
  assert.equal(status.status, 200);
  assert.equal(status.body.status, "viewed");
  assert.equal(status.body.opened, true);
  assert.equal(status.body.label, "已查看");
  assert.equal(status.body.first_opened_at, viewAt);
  assert.equal(status.body.first_opened_by, recipient);
  assert.equal(status.body.first_viewed_at, viewAt);
  assert.equal(status.body.first_viewed_by, recipient);
  assert.equal(status.body.open_count, 1);
  assert.equal(status.body.receipt.kind, "viewed");
  assert.equal(status.body.receipt.recipient, recipient);
  assert.equal(status.body.receipt.at, viewAt);
});

test("A3 重复打开：first_viewed_at 保持不变，但每次打开都产生一条查看事件", async () => {
  const pkg = await createPackage("carol@example.com");
  const recipient = "dave-receiver@example.com";
  const t1 = "2026-12-31T09:00:00.000Z";
  const t2 = "2026-12-31T09:05:00.000Z";
  const t3 = "2026-12-31T09:10:00.000Z";

  const first = await http("POST", `/api/share/packages/${pkg.id}/open`, {
    recipient,
    at: t1,
  });
  assert.equal(first.status, 200);
  assert.equal(first.body.first_view, true);

  const second = await http("POST", `/api/share/packages/${pkg.id}/open`, {
    recipient,
    at: t2,
  });
  assert.equal(second.status, 200, JSON.stringify(second.body));
  assert.equal(second.body.first_view, false, "重复打开不是首次查看");
  assert.equal(second.body.first_viewed_at, t1, "重复打开不得改写首次查看时间");
  assert.equal(second.body.receipt.at, t2, "本次回执时间是新的一次打开时间");
  assert.equal(second.body.receipt.first_viewed_at, t1, "回执上的 first_viewed_at 保持首次时间");

  const third = await http("POST", `/api/share/packages/${pkg.id}/open`, {
    recipient,
    at: t3,
  });
  assert.equal(third.status, 200);
  assert.equal(third.body.first_view, false);
  assert.equal(third.body.first_viewed_at, t1);

  // 发送方读状态：first_viewed_at 仍是首次时间，打开次数累计
  const status = await http("GET", `/api/share/packages/${pkg.id}/status`);
  assert.equal(status.body.status, "viewed");
  assert.equal(status.body.first_opened_at, t1, "first_viewed_at 必须保持首次查看时间");
  assert.equal(status.body.first_viewed_by, recipient);
  assert.equal(status.body.open_count, 3);
  assert.equal(status.body.last_opened_at, t3);
  assert.equal(status.body.view_count, 3);
  assert.equal(status.body.receipts.length, 3);
  for (const r of status.body.receipts) {
    assert.equal(r.kind, "viewed");
    assert.equal(r.first_viewed_at, t1, "每一条回执的 first_viewed_at 都是首次时间");
  }

  // 每次打开都产生一条查看事件（共 3 条），且各自带本次时间
  const events = viewedEvents(pkg.id);
  assert.equal(events.length, 3, "每次打开一条查看事件，不合并");
  assert.deepEqual(
    events.map((e) => e.at),
    [t1, t2, t3],
  );
  assert.ok(
    events.every((e) => e.recipient === recipient),
    "每条查看事件都带接收者标识",
  );
  assert.equal(events[0].details.first_view, true);
  assert.equal(events[1].details.first_view, false);
  assert.equal(events[2].details.first_view, false);

  const receipts = viewedReceipts(pkg.id);
  assert.equal(receipts.length, 3);
  assert.deepEqual(
    receipts.map((r) => r.at),
    [t1, t2, t3],
  );
});

test("A3 对照：不同接收者打开也只保留最初 first_viewed_at，且首看人不变", async () => {
  const pkg = await createPackage("erin@example.com");
  const t1 = "2026-12-31T10:00:00.000Z";
  const t2 = "2026-12-31T10:30:00.000Z";

  await http("POST", `/api/share/packages/${pkg.id}/open`, {
    recipient: "first-viewer@example.com",
    at: t1,
  });
  await http("POST", `/api/share/packages/${pkg.id}/open`, {
    recipient: "second-viewer@example.com",
    at: t2,
  });

  const status = await http("GET", `/api/share/packages/${pkg.id}/status`);
  assert.equal(status.body.status, "viewed");
  assert.equal(status.body.first_opened_at, t1);
  assert.equal(status.body.first_opened_by, "first-viewer@example.com");
  assert.equal(status.body.open_count, 2);
  assert.equal(viewedEvents(pkg.id).length, 2);
  assert.deepEqual(
    viewedEvents(pkg.id).map((e) => e.recipient),
    ["first-viewer@example.com", "second-viewer@example.com"],
  );
});

test("错误面：未知包 404；打开缺接收者 400 且不产生回执；状态不变", async () => {
  const missing = await http("GET", "/api/share/packages/share_does_not_exist/status");
  assert.equal(missing.status, 404);
  assert.equal(missing.body.code, "SHARE_PACKAGE_NOT_FOUND");

  const openMissing = await http("POST", "/api/share/packages/share_does_not_exist/open", {
    recipient: "someone@example.com",
  });
  assert.equal(openMissing.status, 404);

  const pkg = await createPackage("frank@example.com");
  const noRecipient = await http("POST", `/api/share/packages/${pkg.id}/open`, {});
  assert.equal(noRecipient.status, 400);
  assert.equal(noRecipient.body.code, "SHARE_INVALID_RECIPIENT");

  // 被拒的打开不得留下任何回执或 viewed 事件，状态仍是 sent
  assert.equal(viewedReceipts(pkg.id).length, 0);
  assert.equal(viewedEvents(pkg.id).length, 0);
  const status = await http("GET", `/api/share/packages/${pkg.id}/status`);
  assert.equal(status.body.status, "sent");
  assert.ok(!JSON.stringify(status.body).includes("viewed"));
});
