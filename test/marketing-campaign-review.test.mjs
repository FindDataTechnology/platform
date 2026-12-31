// 战役可回查（product-blueprints/marketing.yaml us-mkt-campaign-review）
//
// 真实路径：tmp 目录里的 SQLite app.db 走完整迁移链（含 v161），经 express
// 真实 loopback HTTP 调 /api/marketing/*，不 mock 存储。
//
//   acc-mkt-rev-1 信号已转成线索并关联战役 → 打开某战役 → 线索数与各自状态（新/跟进中/关闭）
//   acc-mkt-rev-2 某线索从战役 A 改归 B → 回查 A/B：归组随之更新、历史归属可查、
//                 原始关联记录不丢失
//
// Run: node --test test/marketing-campaign-review.test.mjs

import test, { after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import express from "express";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mkt-campaign-review-"));
process.env.DB_PATH = path.join(dir, "app.db");
process.env.PLATFORM_DATA_DIR = dir;

const db = await import("../db.js");
await db.initDb();
const { MarketingCampaignStore, LEAD_STATUSES } = await import("../lib/marketing-campaign-review.js");
const { registerMarketingCampaignReviewRoutes } = await import("../server/routes/marketing-campaign-review.js");

let tick = Date.parse("2026-12-28T01:00:00.000Z");
const clock = () => {
  tick += 60_000;
  return new Date(tick);
};
const store = new MarketingCampaignStore({ db: db.getDb(), now: clock });
const app = express();
app.use(express.json());
registerMarketingCampaignReviewRoutes({ app, marketingCampaignStore: store });
const server = app.listen(0);
await new Promise((resolve) => server.once("listening", resolve));
const base = `http://127.0.0.1:${server.address().port}`;

const post = async (p, body) => {
  const res = await fetch(`${base}${p}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body ?? {}),
  });
  return { status: res.status, body: await res.json() };
};
const get = async (p) => {
  const res = await fetch(`${base}${p}`);
  return { status: res.status, body: await res.json() };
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

test("迁移 v161 在全新库上建出战役/线索/归属台账三张表", () => {
  assert.ok(db.SCHEMA_HEAD >= 161, `SCHEMA_HEAD 应 >= 161，实际 ${db.SCHEMA_HEAD}`);
  const handle = db.getDb();
  const tables = handle
    .prepare(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('marketing_campaigns','marketing_leads','marketing_lead_campaign_links') ORDER BY name",
    )
    .all()
    .map((r) => r.name);
  assert.deepEqual(tables, ["marketing_campaigns", "marketing_lead_campaign_links", "marketing_leads"]);
});

test("acc-mkt-rev-1：打开某战役列出线索数与各自状态（新/跟进中/关闭）", async () => {
  const created = await post("/api/marketing/campaigns", { id: "camp-spring", name: "春季欧洲采购战役" });
  assert.equal(created.status, 200);
  assert.equal(created.body.ok, true);
  assert.equal(created.body.campaign.id, "camp-spring");

  // 信号已转成线索并关联战役（signal_ref 回指上游信号）
  const lead1 = await post("/api/marketing/leads", {
    id: "lead-001",
    name: "捷克工业集团",
    signal_ref: "sig-2026-12-20-001",
    source: "marketing-signals",
    campaign_id: "camp-spring",
  });
  assert.equal(lead1.status, 200);
  assert.equal(lead1.body.lead.status, "new");
  assert.equal(lead1.body.lead.status_label, "新");
  assert.equal(lead1.body.lead.signal_ref, "sig-2026-12-20-001");
  assert.equal(lead1.body.assignment.campaign_id, "camp-spring");
  assert.equal(lead1.body.assignment.active, true);

  const lead2 = await post("/api/marketing/leads", {
    id: "lead-002",
    name: "德国光伏招标",
    signal_ref: "sig-2026-12-20-002",
    campaign_id: "camp-spring",
    status: "跟进中",
  });
  assert.equal(lead2.status, 200);
  assert.equal(lead2.body.lead.status, "following_up");
  assert.equal(lead2.body.lead.status_label, "跟进中");

  const lead3 = await post("/api/marketing/leads", {
    id: "lead-003",
    name: "世行光伏项目",
    signal_ref: "sig-2026-12-20-003",
    campaign_id: "camp-spring",
    status: "closed",
  });
  assert.equal(lead3.status, 200);
  assert.equal(lead3.body.lead.status, "closed");

  const review = await get("/api/marketing/campaigns/camp-spring/review");
  assert.equal(review.status, 200);
  assert.equal(review.body.ok, true);
  const r = review.body.review;
  assert.equal(r.campaign.id, "camp-spring");
  assert.equal(r.campaign.name, "春季欧洲采购战役");
  assert.equal(r.lead_count, 3);
  assert.deepEqual(r.by_status, { new: 1, following_up: 1, closed: 1 });
  assert.equal(
    LEAD_STATUSES.reduce((sum, s) => sum + r.by_status[s], 0),
    r.lead_count,
    "按状态计数之和必须等于线索数",
  );
  assert.deepEqual(r.status_labels, { new: "新", following_up: "跟进中", closed: "关闭" });
  const byId = Object.fromEntries(r.leads.map((l) => [l.id, l]));
  assert.equal(byId["lead-001"].status, "new");
  assert.equal(byId["lead-001"].status_label, "新");
  assert.equal(byId["lead-002"].status, "following_up");
  assert.equal(byId["lead-002"].status_label, "跟进中");
  assert.equal(byId["lead-003"].status, "closed");
  assert.equal(byId["lead-003"].status_label, "关闭");
  assert.equal(byId["lead-001"].signal_ref, "sig-2026-12-20-001");
  assert.equal(r.attribution_history.length, 3);
  assert.ok(r.attribution_history.every((h) => h.active === true));

  // 状态可推进：新 → 跟进中；读数随之更新且总数不变
  const moved = await post("/api/marketing/leads/lead-001/status", { status: "跟进中" });
  assert.equal(moved.status, 200);
  assert.equal(moved.body.changed, true);
  assert.equal(moved.body.lead.status, "following_up");
  const afterMove = await get("/api/marketing/campaigns/camp-spring/review");
  assert.equal(afterMove.body.review.lead_count, 3);
  assert.deepEqual(afterMove.body.review.by_status, { new: 0, following_up: 2, closed: 1 });

  // 战役列表与复盘读数同口径
  const list = await get("/api/marketing/campaigns");
  assert.equal(list.status, 200);
  const row = list.body.campaigns.find((c) => c.id === "camp-spring");
  assert.ok(row, "战役列表应包含 camp-spring");
  assert.equal(row.lead_count, 3);
  assert.deepEqual(row.by_status, { new: 0, following_up: 2, closed: 1 });
});

test("acc-mkt-rev-2：线索从 A 改归 B，两个战役归组更新且原始关联记录不丢失", async () => {
  await post("/api/marketing/campaigns", { id: "camp-a", name: "战役 A" });
  await post("/api/marketing/campaigns", { id: "camp-b", name: "战役 B" });
  await post("/api/marketing/campaigns", { id: "camp-c", name: "战役 C" });

  const lead = await post("/api/marketing/leads", {
    id: "lead-move",
    name: "波兰采购署",
    signal_ref: "sig-2026-12-21-009",
    campaign_id: "camp-a",
  });
  assert.equal(lead.status, 200);
  await post("/api/marketing/leads/lead-move/status", { status: "following_up" });
  const original = lead.body.assignment;
  assert.equal(original.active, true);
  assert.equal(original.seq, 1);

  const reviewABefore = await get("/api/marketing/campaigns/camp-a/review");
  assert.equal(reviewABefore.body.review.lead_count, 1);

  // 改归 A → B
  const reassigned = await post("/api/marketing/leads/lead-move/reassign", {
    campaign_id: "camp-b",
    reason: "欧洲区改归",
  });
  assert.equal(reassigned.status, 200);
  assert.equal(reassigned.body.from_campaign_id, "camp-a");
  assert.equal(reassigned.body.to_campaign_id, "camp-b");
  assert.equal(reassigned.body.lead.campaign_id, "camp-b");
  assert.equal(reassigned.body.lead.status, "following_up", "改归不改变线索状态");
  assert.equal(reassigned.body.assignment.active, true);
  assert.equal(reassigned.body.assignment.moved_from_campaign_id, "camp-a");
  assert.equal(reassigned.body.assignment.reason, "欧洲区改归");
  assert.equal(reassigned.body.assignment.seq, 2);

  // 回查战役 A：归组已清空，但历史归属仍可查，原始关联记录一字未丢
  const reviewA = await get("/api/marketing/campaigns/camp-a/review");
  assert.equal(reviewA.status, 200);
  const ra = reviewA.body.review;
  assert.equal(ra.lead_count, 0);
  assert.deepEqual(ra.by_status, { new: 0, following_up: 0, closed: 0 });
  assert.equal(ra.leads.length, 0);
  assert.equal(ra.ever_lead_count, 1);
  assert.equal(ra.moved_out_count, 1);
  assert.equal(ra.attribution_history.length, 1);
  const old = ra.attribution_history[0];
  assert.equal(old.link_id, original.link_id, "原始关联记录仍在（同一条 link_id）");
  assert.equal(old.lead_id, "lead-move");
  assert.equal(old.campaign_id, "camp-a");
  assert.equal(old.assigned_at, original.assigned_at, "原始 assigned_at 不被改写");
  assert.equal(old.active, false);
  assert.ok(old.unassigned_at, "旧记录封口时间已记录");
  assert.equal(old.moved_to_campaign_id, "camp-b");
  assert.equal(old.moved_from_campaign_id, null);

  // 回查战役 B：归组随之更新，线索带着原状态进来
  const reviewB = await get("/api/marketing/campaigns/camp-b/review");
  assert.equal(reviewB.status, 200);
  const rb = reviewB.body.review;
  assert.equal(rb.lead_count, 1);
  assert.deepEqual(rb.by_status, { new: 0, following_up: 1, closed: 0 });
  assert.equal(rb.leads.length, 1);
  assert.equal(rb.leads[0].id, "lead-move");
  assert.equal(rb.leads[0].status, "following_up");
  assert.equal(rb.leads[0].status_label, "跟进中");
  assert.equal(rb.leads[0].moved_from_campaign_id, "camp-a");
  assert.equal(rb.ever_lead_count, 1);
  assert.equal(rb.moved_out_count, 0);
  assert.equal(rb.attribution_history.length, 1);
  assert.equal(rb.attribution_history[0].active, true);
  assert.equal(rb.attribution_history[0].moved_from_campaign_id, "camp-a");
  assert.equal(rb.attribution_history[0].reason, "欧洲区改归");

  // 线索视角的历史归属：两次归属都在，按 seq 排序
  const hist1 = await get("/api/marketing/leads/lead-move/history");
  assert.equal(hist1.status, 200);
  assert.equal(hist1.body.current_campaign_id, "camp-b");
  assert.equal(hist1.body.assignments.length, 2);
  assert.equal(hist1.body.assignments[0].link_id, original.link_id);
  assert.equal(hist1.body.assignments[0].campaign_id, "camp-a");
  assert.equal(hist1.body.assignments[0].active, false);
  assert.equal(hist1.body.assignments[0].assigned_at, original.assigned_at);
  assert.equal(hist1.body.assignments[0].moved_to_campaign_id, "camp-b");
  assert.equal(hist1.body.assignments[1].campaign_id, "camp-b");
  assert.equal(hist1.body.assignments[1].active, true);

  // 再改归一次 B → C：历史链累计 3 条；A 的原始记录仍原样保留
  const again = await post("/api/marketing/leads/lead-move/reassign", { campaign_id: "camp-c" });
  assert.equal(again.status, 200);
  assert.equal(again.body.from_campaign_id, "camp-b");
  assert.equal(again.body.to_campaign_id, "camp-c");
  assert.equal(again.body.assignment.seq, 3);

  const reviewA2 = await get("/api/marketing/campaigns/camp-a/review");
  assert.equal(reviewA2.body.review.lead_count, 0);
  assert.equal(reviewA2.body.review.attribution_history.length, 1);
  assert.deepEqual(
    {
      link_id: reviewA2.body.review.attribution_history[0].link_id,
      assigned_at: reviewA2.body.review.attribution_history[0].assigned_at,
      unassigned_at: reviewA2.body.review.attribution_history[0].unassigned_at,
      moved_to_campaign_id: reviewA2.body.review.attribution_history[0].moved_to_campaign_id,
    },
    {
      link_id: old.link_id,
      assigned_at: old.assigned_at,
      unassigned_at: old.unassigned_at,
      moved_to_campaign_id: "camp-b",
    },
    "再次改归不得改写战役 A 的原始关联记录",
  );
  const reviewB2 = await get("/api/marketing/campaigns/camp-b/review");
  assert.equal(reviewB2.body.review.lead_count, 0);
  assert.equal(reviewB2.body.review.moved_out_count, 1);
  assert.equal(reviewB2.body.review.attribution_history.length, 1);
  assert.equal(reviewB2.body.review.attribution_history[0].active, false);
  assert.equal(reviewB2.body.review.attribution_history[0].moved_to_campaign_id, "camp-c");
  const reviewC = await get("/api/marketing/campaigns/camp-c/review");
  assert.equal(reviewC.body.review.lead_count, 1);
  assert.equal(reviewC.body.review.leads[0].id, "lead-move");
  assert.equal(reviewC.body.review.leads[0].moved_from_campaign_id, "camp-b");

  const hist2 = await get("/api/marketing/leads/lead-move/history");
  assert.equal(hist2.body.assignments.length, 3);
  assert.deepEqual(
    hist2.body.assignments.map((a) => [a.seq, a.campaign_id, a.active]),
    [
      [1, "camp-a", false],
      [2, "camp-b", false],
      [3, "camp-c", true],
    ],
  );
  assert.equal(hist2.body.assignments[0].link_id, original.link_id);
  assert.equal(hist2.body.assignments[0].assigned_at, original.assigned_at);
});

test("默认装配（不传 store）走 getDb() 的真实 app.db", async () => {
  const app2 = express();
  app2.use(express.json());
  registerMarketingCampaignReviewRoutes({ app: app2 });
  const server2 = app2.listen(0);
  await new Promise((resolve) => server2.once("listening", resolve));
  try {
    const res = await fetch(`http://127.0.0.1:${server2.address().port}/api/marketing/campaigns`);
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.ok, true);
    assert.ok(
      body.campaigns.some((c) => c.id === "camp-spring"),
      "默认路径应能读到同一 app.db 里的战役（camp-spring 由前面的用例写入）",
    );
  } finally {
    await new Promise((resolve) => server2.close(resolve));
  }
});

test("错单不静默成功：非法状态/不存在对象/重复 id/原地改归都被明确拒绝", async () => {
  await post("/api/marketing/campaigns", { id: "camp-err", name: "错误面战役" });

  const dup = await post("/api/marketing/campaigns", { id: "camp-err", name: "重复" });
  assert.equal(dup.status, 409);
  assert.equal(dup.body.error.code, "CAMPAIGN_EXISTS");

  const noName = await post("/api/marketing/campaigns", { name: "  " });
  assert.equal(noName.status, 400);
  assert.equal(noName.body.error.code, "INVALID_CAMPAIGN_NAME");

  const noCampaign = await post("/api/marketing/leads", { id: "lead-x", name: "无战役" });
  assert.equal(noCampaign.status, 400);
  assert.equal(noCampaign.body.error.code, "CAMPAIGN_REQUIRED");

  const missingCampaign = await post("/api/marketing/leads", { id: "lead-x", campaign_id: "camp-nope" });
  assert.equal(missingCampaign.status, 404);
  assert.equal(missingCampaign.body.error.code, "CAMPAIGN_NOT_FOUND");

  const badStatus = await post("/api/marketing/leads", {
    id: "lead-x",
    campaign_id: "camp-err",
    status: "lost",
  });
  assert.equal(badStatus.status, 400);
  assert.equal(badStatus.body.error.code, "INVALID_LEAD_STATUS");
  assert.deepEqual(badStatus.body.error.allowed, ["new", "following_up", "closed"]);

  // 被拒的创建没有留下半截线索
  const emptyReview = await get("/api/marketing/campaigns/camp-err/review");
  assert.equal(emptyReview.status, 200);
  assert.equal(emptyReview.body.review.lead_count, 0);

  const ok = await post("/api/marketing/leads", {
    id: "lead-x",
    name: "可改归线索",
    campaign_id: "camp-err",
  });
  assert.equal(ok.status, 200);
  const dupLead = await post("/api/marketing/leads", { id: "lead-x", campaign_id: "camp-err" });
  assert.equal(dupLead.status, 409);
  assert.equal(dupLead.body.error.code, "LEAD_EXISTS");

  const badUpdate = await post("/api/marketing/leads/lead-x/status", { status: "qualified" });
  assert.equal(badUpdate.status, 400);
  assert.equal(badUpdate.body.error.code, "INVALID_LEAD_STATUS");

  const same = await post("/api/marketing/leads/lead-x/reassign", { campaign_id: "camp-err" });
  assert.equal(same.status, 409);
  assert.equal(same.body.error.code, "LEAD_ALREADY_IN_CAMPAIGN");

  const noLead = await post("/api/marketing/leads/lead-none/reassign", { campaign_id: "camp-err" });
  assert.equal(noLead.status, 404);
  assert.equal(noLead.body.error.code, "LEAD_NOT_FOUND");

  await post("/api/marketing/campaigns", { id: "camp-err-2", name: "另一战役" });
  const noTarget = await post("/api/marketing/leads/lead-x/reassign", { campaign_id: "camp-nope" });
  assert.equal(noTarget.status, 404);
  assert.equal(noTarget.body.error.code, "CAMPAIGN_NOT_FOUND");

  const noCampaignReview = await get("/api/marketing/campaigns/camp-nope/review");
  assert.equal(noCampaignReview.status, 404);
  assert.equal(noCampaignReview.body.error.code, "CAMPAIGN_NOT_FOUND");

  const noLeadHistory = await get("/api/marketing/leads/lead-none/history");
  assert.equal(noLeadHistory.status, 404);
  assert.equal(noLeadHistory.body.error.code, "LEAD_NOT_FOUND");

  // 一切拒绝之后：线索仍原样留在原战役，归属历史仍只有 1 条
  const still = await get("/api/marketing/leads/lead-x/history");
  assert.equal(still.status, 200);
  assert.equal(still.body.assignments.length, 1);
  assert.equal(still.body.assignments[0].campaign_id, "camp-err");
  assert.equal(still.body.assignments[0].active, true);
  const review = await get("/api/marketing/campaigns/camp-err/review");
  assert.equal(review.body.review.lead_count, 1);
  assert.equal(review.body.review.by_status.new, 1);
});