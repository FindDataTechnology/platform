// 信号 → 线索 → 战役复盘（lib/marketing-lead-campaign.js）单测：
// 真实 SQLite（node:sqlite 内置）内存库 + 临时文件库，零外部依赖。
import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  MARKETING_LEAD_CAMPAIGN_STATEMENTS,
  LeadCampaignStore,
  LeadCampaignError,
  normalizeSignal,
  signalFingerprint,
} from "../lib/marketing-lead-campaign.js";

const SIGNAL = Object.freeze({
  source: "nfra-penalty",
  entity: "兴业银行股份有限公司",
  event: "行政处罚：数据安全管理不到位、信息科技外包管理不到位等",
  date: "2026-11-06",
  line: "wire",
  capability: "金融处罚：柏讯·企业风险 / 识律·合规检索",
  signal: "行政处罚：数据安全管理不到位、信息科技外包管理不到位等|2026-11-06|nfra-penalty",
  detail: { amount: 695, office: "金融监管总局" },
});

function freshStore(nowIso = "2026-12-28T00:30:00.000Z") {
  const db = new DatabaseSync(":memory:");
  const store = new LeadCampaignStore({ db, now: () => new Date(nowIso) });
  store.ensureSchema();
  return { db, store };
}

test("normalizeSignal：真实 marketing-signals 行归一 + 指纹稳定 + signal_ref 可回指", () => {
  const n = normalizeSignal(SIGNAL);
  assert.equal(n.source, "nfra-penalty");
  assert.equal(n.entity, "兴业银行股份有限公司");
  assert.equal(n.event, SIGNAL.event);
  assert.equal(n.date, "2026-11-06");
  assert.equal(n.line, "wire");
  assert.equal(n.capability, SIGNAL.capability);
  assert.deepEqual(n.detail, { amount: 695, office: "金融监管总局" });
  assert.match(n.fingerprint, /^[0-9a-f]{16}$/);
  assert.equal(n.signal_ref, `sig_${n.fingerprint}`);

  // 同信号（来源大小写/首尾空白不同）→ 同指纹；换日期 → 指纹变
  const same = normalizeSignal({ ...SIGNAL, source: " NFRA-PENALTY ", event: `  ${SIGNAL.event}  ` });
  assert.equal(same.fingerprint, n.fingerprint);
  assert.equal(same.signal_ref, n.signal_ref);
  const other = normalizeSignal({ ...SIGNAL, date: "2026-11-07" });
  assert.notEqual(other.fingerprint, n.fingerprint);

  // 缺 signal 键时按 event|date|source 合成；缺 event 时从 signal 的 | 前段取
  const noKey = normalizeSignal({ ...SIGNAL, signal: undefined });
  assert.equal(noKey.key, `${SIGNAL.event}|2026-11-06|nfra-penalty`);
  const noEvent = normalizeSignal({ source: "nfra-penalty", signal: "行政处罚：某银行|2026-11-06|nfra-penalty" });
  assert.equal(noEvent.event, "行政处罚：某银行");
  assert.equal(noEvent.date, null);

  // 别名日期字段
  const withPublished = normalizeSignal({ ...SIGNAL, date: undefined, published_at: "2026-11-06T10:00:00Z" });
  assert.equal(withPublished.date, "2026-11-06");
});

test("normalizeSignal：缺来源/缺事件/非法日期 fail-closed（INVALID_SIGNAL）", () => {
  for (const [input, field] of [
    [null, undefined],
    [[], undefined],
    [{ event: "x" }, "source"],
    [{ source: "s" }, "event"],
    [{ source: "s", event: "e", date: "2026-13-40" }, "date"],
    [{ source: "s", event: "e", date: "not-a-date" }, "date"],
  ]) {
    assert.throws(
      () => normalizeSignal(input),
      (err) => err instanceof LeadCampaignError && err.code === "INVALID_SIGNAL" && (!field || err.extra.field === field),
      `input=${JSON.stringify(input)}`,
    );
  }
  assert.equal(signalFingerprint({ source: "A", entity: "e", event: "v", date: "2026-11-06" }), signalFingerprint({ source: "a", entity: " e ", event: " v", date: "2026-11-06" }));
});

test("ensureSchema 幂等：重复调用不报错，四张表在册", () => {
  const { db, store } = freshStore();
  store.ensureSchema();
  store.ensureSchema();
  const tables = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
    .all()
    .map((r) => r.name);
  for (const t of ["marketing_campaigns", "marketing_leads", "marketing_lead_campaign_links", "marketing_campaign_reviews"]) {
    assert.ok(tables.includes(t), `missing table ${t}`);
  }
  assert.equal(MARKETING_LEAD_CAMPAIGN_STATEMENTS.length >= 9, true);
});

test("convertSignalToLead：信号落成线索并关联战役，返回线索 id 与战役复盘记录", () => {
  const { db, store } = freshStore();
  const out = store.convertSignalToLead({ signal: SIGNAL, campaign: "2026Q4 金融合规拓展" });

  assert.equal(out.ok, true);
  assert.equal(out.schema, "marketing-lead-campaign/v1");
  assert.equal(out.deduplicated, false);
  assert.match(out.lead_id, /^lead_/);
  assert.equal(out.lead.lead_id, out.lead_id);
  assert.equal(out.lead.status, "new");
  assert.equal(out.lead.status_label, "新");
  assert.equal(out.lead.source, "nfra-penalty");
  assert.equal(out.lead.signal_ref, `sig_${out.signal.fingerprint}`);
  assert.equal(out.lead.name, `${SIGNAL.entity} · ${SIGNAL.event}`.slice(0, 200));
  assert.equal(out.lead.created_at, "2026-12-28T00:30:00.000Z");

  assert.match(out.campaign.id, /^camp_/);
  assert.equal(out.campaign.name, "2026Q4 金融合规拓展");
  assert.equal(out.campaign.created, true);
  assert.equal(out.lead.campaign_id, out.campaign.id);

  assert.equal(out.assignment.active, true);
  assert.equal(out.assignment.seq, 1);
  assert.equal(out.assignment.campaign_id, out.campaign.id);

  assert.match(out.campaign_review.review_id, /^mrv_/);
  assert.equal(out.campaign_review.campaign_id, out.campaign.id);
  assert.equal(out.campaign_review.campaign_name, "2026Q4 金融合规拓展");
  assert.equal(out.campaign_review.lead_id, out.lead_id);
  assert.equal(out.campaign_review.lead_count, 1);
  assert.deepEqual(out.campaign_review.by_status, { new: 1, following_up: 0, closed: 0 });
  assert.equal(out.campaign_review.generated_at, "2026-12-28T00:30:00.000Z");

  assert.equal(db.prepare("SELECT COUNT(*) AS c FROM marketing_leads").get().c, 1);
  assert.equal(db.prepare("SELECT COUNT(*) AS c FROM marketing_campaign_reviews").get().c, 1);
  assert.equal(db.prepare("SELECT COUNT(*) AS c FROM marketing_lead_campaign_links").get().c, 1);
});

test("同一信号重复转换：幂等复用同一线索与同一复盘记录，不重复建", () => {
  const { db, store } = freshStore();
  const first = store.convertSignalToLead({ signal: SIGNAL, campaign: "战役甲" });
  const second = store.convertSignalToLead({ signal: { ...SIGNAL, source: " nfra-penalty " }, campaign: "战役甲" });

  assert.equal(second.deduplicated, true);
  assert.equal(second.lead_id, first.lead_id);
  assert.equal(second.campaign_review.review_id, first.campaign_review.review_id);
  assert.equal(second.campaign_review.lead_count, 1);
  assert.equal(db.prepare("SELECT COUNT(*) AS c FROM marketing_leads").get().c, 1);
  assert.equal(db.prepare("SELECT COUNT(*) AS c FROM marketing_campaign_reviews").get().c, 1);
  assert.equal(db.prepare("SELECT COUNT(*) AS c FROM marketing_campaigns").get().c, 1);
});

test("同一信号改投别的战役：409 拒绝且事务回滚（不新建战役）", () => {
  const { db, store } = freshStore();
  const first = store.convertSignalToLead({ signal: SIGNAL, campaign: "战役甲" });
  assert.throws(
    () => store.convertSignalToLead({ signal: SIGNAL, campaign: "战役乙" }),
    (err) => err instanceof LeadCampaignError && err.code === "LEAD_ALREADY_IN_OTHER_CAMPAIGN" && err.status === 409 && err.extra.lead_id === first.lead_id,
  );
  assert.equal(db.prepare("SELECT COUNT(*) AS c FROM marketing_campaigns").get().c, 1);
  assert.equal(db.prepare("SELECT COUNT(*) AS c FROM marketing_leads").get().c, 1);
});

test("不同信号 → 多条线索同战役：复盘记录逐次冻结读数，lead_count/by_status 递增", () => {
  const { db, store } = freshStore();
  const a = store.convertSignalToLead({ signal: SIGNAL, campaign: { id: "camp-q4", name: "2026Q4 金融合规拓展" } });
  const b = store.convertSignalToLead({
    signal: {
      source: "nfra-penalty",
      entity: "中国光大银行股份有限公司",
      event: "行政处罚：相关授信审批不审慎、授信授权管理不到位等",
      date: "2026-11-06",
      line: "wire",
      capability: "金融处罚：柏讯·企业风险 / 识律·合规检索",
      signal: "行政处罚：相关授信审批不审慎、授信授权管理不到位等|2026-11-06|nfra-penalty",
      detail: { amount: 180, office: "金融监管总局" },
    },
    campaign: { id: "camp-q4" },
    at: "2026-12-28T00:31:00.000Z",
  });

  assert.equal(a.campaign.id, "camp-q4");
  assert.equal(a.campaign.created, true);
  assert.equal(b.campaign.id, "camp-q4");
  assert.equal(b.campaign.created, false);
  assert.notEqual(a.lead_id, b.lead_id);
  assert.equal(a.campaign_review.lead_count, 1);
  assert.equal(b.campaign_review.lead_count, 2);
  assert.deepEqual(b.campaign_review.by_status, { new: 2, following_up: 0, closed: 0 });
  assert.deepEqual(a.campaign_review.by_status, { new: 1, following_up: 0, closed: 0 }, "旧复盘记录不随后续线索改写");
  assert.equal(b.campaign_review.leads.length, 2);
  assert.equal(db.prepare("SELECT COUNT(*) AS c FROM marketing_campaign_reviews").get().c, 2);
  const list = store.listReviews("camp-q4");
  assert.equal(list.length, 2);
  assert.equal(list[0].review_id, a.campaign_review.review_id);
  assert.equal(list[1].review_id, b.campaign_review.review_id);
});

test("战役解析：同名复用 / 指定 id 不存在需给名字 / 缺战役或非法 id 拒绝", () => {
  const { store } = freshStore();
  const a = store.convertSignalToLead({ signal: SIGNAL, campaign: { name: "同名战役" } });
  const reuse = store.convertSignalToLead({
    signal: { ...SIGNAL, date: "2026-11-07" },
    campaign: { name: "同名战役" },
  });
  assert.equal(reuse.campaign.id, a.campaign.id);
  assert.equal(reuse.campaign.created, false);

  assert.throws(
    () => store.convertSignalToLead({ signal: { ...SIGNAL, date: "2026-11-08" }, campaign: { id: "camp-missing" } }),
    (err) => err instanceof LeadCampaignError && err.code === "CAMPAIGN_NOT_FOUND" && err.status === 404,
  );
  const created = store.convertSignalToLead({
    signal: { ...SIGNAL, date: "2026-11-09" },
    campaign: { id: "camp-explicit", name: "显式战役" },
  });
  assert.equal(created.campaign.id, "camp-explicit");
  assert.equal(created.campaign.created, true);

  assert.throws(
    () => store.convertSignalToLead({ signal: SIGNAL, campaign: undefined }),
    (err) => err instanceof LeadCampaignError && err.code === "CAMPAIGN_REQUIRED",
  );
  assert.throws(
    () => store.convertSignalToLead({ signal: SIGNAL, campaign: { id: "bad id!" } }),
    (err) => err instanceof LeadCampaignError && err.code === "INVALID_CAMPAIGN_ID",
  );
  assert.throws(
    () => store.convertSignalToLead({ signal: SIGNAL, campaign: "x", at: "not-a-time" }),
    (err) => err instanceof LeadCampaignError && err.code === "INVALID_TIMESTAMP",
  );
});

test("lookupChain：按 review_id / lead_id / signal_ref 回查三段 + 未知/缺参报错", () => {
  const { store } = freshStore();
  const out = store.convertSignalToLead({ signal: SIGNAL, campaign: "复盘战役" });
  const ref = out.lead.signal_ref;

  for (const query of [
    { review_id: out.campaign_review.review_id },
    { lead_id: out.lead_id },
    { signal_ref: ref },
  ]) {
    const got = store.lookupChain(query);
    assert.equal(got.ok, true);
    assert.equal(got.lookup.lead_id, out.lead_id);
    assert.equal(got.lookup.campaign_id, out.campaign.id);
    assert.equal(got.lookup.review_id, out.campaign_review.review_id);
    assert.equal(got.chain.signal.fingerprint, out.signal.fingerprint);
    assert.equal(got.chain.signal.event, SIGNAL.event);
    assert.equal(got.chain.lead.lead_id, out.lead_id);
    assert.equal(got.chain.lead.status, "new");
    assert.equal(got.chain.campaign.id, out.campaign.id);
    assert.equal(got.chain.campaign.name, "复盘战役");
    assert.equal(got.chain.review.review_id, out.campaign_review.review_id);
    assert.equal(got.chain.review.lead_count, 1);
    assert.equal(got.chain.assignment.active, true);
  }

  assert.throws(
    () => store.lookupChain({ review_id: "mrv_nope" }),
    (err) => err instanceof LeadCampaignError && err.code === "CHAIN_NOT_FOUND" && err.status === 404,
  );
  assert.throws(
    () => store.lookupChain({}),
    (err) => err instanceof LeadCampaignError && err.code === "INVALID_LOOKUP",
  );
  assert.throws(
    () => store.getReview("mrv_nope"),
    (err) => err instanceof LeadCampaignError && err.code === "REVIEW_NOT_FOUND",
  );
  assert.deepEqual(out.campaign_review.leads.map((l) => l.status_label), ["新"]);
});

test("真实文件落盘：关闭连接后新连接仍能按 review_id 回查（非内存态）", () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "mkt-lead-campaign-"));
  const dbPath = path.join(dir, "chain.sqlite");
  try {
    let out;
    {
      const db = new DatabaseSync(dbPath);
      const store = new LeadCampaignStore({ db, now: () => new Date("2026-12-28T02:00:00.000Z") });
      out = store.convertSignalToLead({ signal: SIGNAL, campaign: { name: "落盘战役" } });
      db.close();
    }
    {
      const db = new DatabaseSync(dbPath);
      const store = new LeadCampaignStore({ db });
      const got = store.lookupChain({ review_id: out.campaign_review.review_id });
      assert.equal(got.chain.lead.lead_id, out.lead_id);
      assert.equal(got.chain.campaign.name, "落盘战役");
      assert.equal(got.chain.signal.signal_ref, out.lead.signal_ref);
      assert.equal(got.chain.review.generated_at, "2026-12-28T02:00:00.000Z");
      db.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("无数据库句柄 fail-closed（DATABASE_UNAVAILABLE）", () => {
  assert.throws(
    () => new LeadCampaignStore({ db: null }),
    (err) => err instanceof LeadCampaignError && err.code === "DATABASE_UNAVAILABLE" && err.status === 503,
  );
});