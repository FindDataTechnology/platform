// 访客咨询进对接队列（product-blueprints/marketing.yaml us-mkt-inquiry-handoff）
//
// 真实路径：tmp 目录里的 SQLite app.db 走完整迁移链（含 v162），经 express
// 真实 loopback HTTP 调 /api/marketing/*，不 mock 存储。
//
//   acc-mkt-inq-1 公开落地页客服台提交一条咨询 → 返回可核的受理编号，
//                 营销侧队列出现该条（含来源页）
//   acc-mkt-inq-2 运营回写状态（已联系 / 已转线索）→ 访客侧凭编号可查状态
//
// Run: node --test test/marketing-inquiry-handoff.test.mjs

import test, { after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import express from "express";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mkt-inquiry-handoff-"));
process.env.DB_PATH = path.join(dir, "app.db");
process.env.PLATFORM_DATA_DIR = dir;

const db = await import("../db.js");
await db.initDb();
const {
  MarketingInquiryStore,
  INQUIRY_STATUSES,
  INQUIRY_STATUS_LABELS,
} = await import("../lib/marketing-inquiry-handoff.js");
const { registerMarketingInquiryRoutes } = await import("../server/routes/marketing-inquiries.js");
const { AUTH_EXEMPT_PREFIXES } = await import("../server/auth.js");

let tick = Date.parse("2026-12-28T02:00:00.000Z");
const clock = () => {
  tick += 60_000;
  return new Date(tick);
};
const store = new MarketingInquiryStore({ db: db.getDb(), now: clock });
const app = express();
app.use(express.json());
registerMarketingInquiryRoutes({ app, marketingInquiryStore: store });
const server = app.listen(0);
await new Promise((resolve) => server.once("listening", resolve));
const base = `http://127.0.0.1:${server.address().port}`;

const LANDING_ORIGIN = "https://marketing.finddatatech.cloud";

const post = async (p, body, headers = {}) => {
  const res = await fetch(`${base}${p}`, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body ?? {}),
  });
  return { status: res.status, headers: res.headers, body: await res.json() };
};
const get = async (p, headers = {}) => {
  const res = await fetch(`${base}${p}`, { headers });
  return { status: res.status, headers: res.headers, body: await res.json() };
};

after(async () => {
  await new Promise((resolve) => server.close(resolve));
  try {
    db.getDb()?.close?.();
  } catch {
    /* already closed */
  }
  fs.rmSync(dir, { recursive: true, force: true });
});

test("迁移 v162 在全新库上建出咨询与状态流转台账两张表", () => {
  assert.ok(db.SCHEMA_HEAD >= 162, `SCHEMA_HEAD 应 >= 162，实际 ${db.SCHEMA_HEAD}`);
  const handle = db.getDb();
  const tables = handle
    .prepare(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('marketing_inquiries','marketing_inquiry_events') ORDER BY name",
    )
    .all()
    .map((r) => r.name);
  assert.deepEqual(tables, ["marketing_inquiries", "marketing_inquiry_events"]);
});

test("acc-mkt-inq-1：访客提交咨询返回受理编号，营销侧队列出现该条（含来源页）", async () => {
  const submitted = await post(
    "/api/marketing/public/inquiries",
    {
      message: "想了解对话营销的落地页方案，预算 5 万以内",
      contact: "visitor@example.com",
      source_page: "https://marketing.finddatatech.cloud/landing#support",
    },
    { origin: LANDING_ORIGIN },
  );
  assert.equal(submitted.status, 200);
  assert.equal(submitted.body.ok, true);
  const receipt = submitted.body.receipt_no;
  assert.match(receipt, /^INQ-\d{8}-[2-9A-HJ-NP-Z]{8}$/, "受理编号应为可核的 INQ-YYYYMMDD-XXXXXXXX");
  assert.equal(submitted.body.status, "new");
  assert.equal(submitted.body.status_label, "待对接");
  assert.equal(submitted.headers.get("access-control-allow-origin"), LANDING_ORIGIN);

  const queue = await get("/api/marketing/inquiries/queue");
  assert.equal(queue.status, 200);
  assert.equal(queue.body.ok, true);
  const row = queue.body.inquiries.find((x) => x.receipt_no === receipt);
  assert.ok(row, "营销侧队列应出现刚提交的咨询");
  assert.equal(row.source_page, "https://marketing.finddatatech.cloud/landing#support");
  assert.equal(row.message, "想了解对话营销的落地页方案，预算 5 万以内");
  assert.equal(row.contact, "visitor@example.com");
  assert.equal(row.status, "new");
  assert.equal(row.status_label, "待对接");
  assert.equal(queue.body.counts.new >= 1, true, "队列状态计数应含 new");

  // 按状态过滤：new 里能看到它
  const filtered = await get("/api/marketing/inquiries/queue?status=new");
  assert.equal(filtered.status, 200);
  assert.ok(filtered.body.inquiries.some((x) => x.receipt_no === receipt));
});

test("acc-mkt-inq-2：运营回写（已联系/已转线索），访客凭编号可查状态", async () => {
  const submitted = await post(
    "/api/marketing/public/inquiries",
    {
      message: "跨境电商独立站咨询",
      source_page: "https://marketing.finddatatech.cloud/",
    },
    { origin: LANDING_ORIGIN },
  );
  assert.equal(submitted.status, 200);
  const receipt = submitted.body.receipt_no;

  const before = await get(`/api/marketing/public/inquiries/${receipt}`, { origin: LANDING_ORIGIN });
  assert.equal(before.status, 200);
  assert.equal(before.body.inquiry.status, "new");
  assert.equal(before.body.inquiry.status_label, "待对接");

  // 运营回写「已联系」（中文标签也接受）
  const contacted = await post(`/api/marketing/inquiries/${receipt}/status`, {
    status: "已联系",
    note: "已电话联系访客",
  });
  assert.equal(contacted.status, 200);
  assert.equal(contacted.body.ok, true);
  assert.equal(contacted.body.changed, true);
  assert.equal(contacted.body.inquiry.status, "contacted");
  assert.equal(contacted.body.inquiry.status_label, "已联系");

  const v1 = await get(`/api/marketing/public/inquiries/${receipt}`);
  assert.equal(v1.status, 200);
  assert.equal(v1.body.inquiry.status, "contacted");
  assert.equal(v1.body.inquiry.status_label, "已联系");
  assert.equal(v1.body.inquiry.status_note, "已电话联系访客");
  assert.equal(v1.body.inquiry.contact, undefined, "访客侧不回传联系方式");

  // 运营回写「已转线索」（闭集代号）
  const converted = await post(`/api/marketing/inquiries/${receipt}/status`, {
    status: "converted_to_lead",
    note: "已转营销线索",
  });
  assert.equal(converted.status, 200);
  assert.equal(converted.body.changed, true);
  assert.equal(converted.body.inquiry.status, "converted_to_lead");
  assert.equal(converted.body.inquiry.status_label, "已转线索");

  const v2 = await get(`/api/marketing/public/inquiries/${receipt}`);
  assert.equal(v2.status, 200);
  assert.equal(v2.body.inquiry.status, "converted_to_lead");
  assert.equal(v2.body.inquiry.status_label, "已转线索");

  // 同状态重复回写：不写空事件
  const same = await post(`/api/marketing/inquiries/${receipt}/status`, { status: "已转线索" });
  assert.equal(same.status, 200);
  assert.equal(same.body.changed, false);

  // 流转台账：提交 + 两次变更 = 3 条
  const hist = store.inquiryHistory(receipt);
  assert.deepEqual(
    hist.events.map((e) => [e.seq, e.from_status, e.to_status]),
    [
      [1, null, "new"],
      [2, "new", "contacted"],
      [3, "contacted", "converted_to_lead"],
    ],
  );

  // 凭编号可查；未知编号 404；闭集外状态 400
  const unknown = await get("/api/marketing/public/inquiries/INQ-20261228-ZZZZZZZZ");
  assert.equal(unknown.status, 404);
  assert.equal(unknown.body.error.code, "INQUIRY_NOT_FOUND");

  const badStatus = await post(`/api/marketing/inquiries/${receipt}/status`, { status: "已成交" });
  assert.equal(badStatus.status, 400);
  assert.equal(badStatus.body.error.code, "INVALID_INQUIRY_STATUS");
  assert.deepEqual(badStatus.body.error.allowed, [...INQUIRY_STATUSES]);

  const missing = await post("/api/marketing/inquiries/INQ-20261228-ZZZZZZZZ/status", { status: "contacted" });
  assert.equal(missing.status, 404);
});

test("公开面自带门：跨站 origin 403、缺必填字段 400、CORS 预检只放白名单", async () => {
  const foreign = await post(
    "/api/marketing/public/inquiries",
    { message: "跨站垃圾", source_page: "https://evil.example/" },
    { origin: "https://evil.example" },
  );
  assert.equal(foreign.status, 403);
  assert.equal(foreign.body.error.code, "ORIGIN_NOT_ALLOWED");

  const noMessage = await post(
    "/api/marketing/public/inquiries",
    { source_page: "https://marketing.finddatatech.cloud/" },
    { origin: LANDING_ORIGIN },
  );
  assert.equal(noMessage.status, 400);
  assert.equal(noMessage.body.error.code, "INVALID_INQUIRY_MESSAGE");

  const noSource = await post(
    "/api/marketing/public/inquiries",
    { message: "没说从哪来" },
    { origin: LANDING_ORIGIN },
  );
  assert.equal(noSource.status, 400);
  assert.equal(noSource.body.error.code, "INVALID_SOURCE_PAGE");

  const preflight = await fetch(`${base}/api/marketing/public/inquiries`, {
    method: "OPTIONS",
    headers: { origin: LANDING_ORIGIN, "access-control-request-method": "POST" },
  });
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get("access-control-allow-origin"), LANDING_ORIGIN);

  // 被拒的提交没有进入队列
  const queue = await get("/api/marketing/inquiries/queue");
  assert.ok(!queue.body.inquiries.some((x) => x.message === "跨站垃圾"));
  assert.ok(!queue.body.inquiries.some((x) => x.message === "没说从哪来"));
});

test("默认装配（不传 store）走 getDb() 的真实 app.db", async () => {
  const app2 = express();
  app2.use(express.json());
  registerMarketingInquiryRoutes({ app: app2 });
  const server2 = app2.listen(0);
  await new Promise((resolve) => server2.once("listening", resolve));
  try {
    const res = await fetch(`http://127.0.0.1:${server2.address().port}/api/marketing/inquiries/queue`);
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.ok, true);
    assert.ok(body.inquiries.length >= 2, "默认路径应读到同一 app.db 里的咨询");
  } finally {
    await new Promise((resolve) => server2.close(resolve));
  }
});

test("门禁边界：只有 /api/marketing/public/ 匿名豁免；运营队列与回写仍走会话闸", () => {
  const publicPrefix = "/api/marketing/public/";
  assert.ok(AUTH_EXEMPT_PREFIXES.includes(publicPrefix), "公开咨询台前缀应在 AUTH_EXEMPT_PREFIXES 里");
  for (const opsPath of [
    "/api/marketing/inquiries/queue",
    "/api/marketing/inquiries/INQ-20261228-ABCDEFGH/status",
  ]) {
    assert.ok(
      !AUTH_EXEMPT_PREFIXES.some((prefix) => opsPath.startsWith(prefix)),
      `运营路由不应被匿名豁免：${opsPath}`,
    );
  }
  assert.deepEqual(INQUIRY_STATUS_LABELS, { new: "待对接", contacted: "已联系", converted_to_lead: "已转线索" });
});