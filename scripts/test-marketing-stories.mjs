#!/usr/bin/env node
// lane-skip: parameterized probe — requires --story/--scenario（无参被单元分片收集不算失败）
// marketing 故事场景判据（openspec: marketing-story-evidence）。
// 每个场景必须写成真实锚（文件/命令/结构断言）；TODO 桩一律红。
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import Database from "better-sqlite3";
import {
  MarketingCampaignStore,
  MARKETING_CAMPAIGN_REVIEW_STATEMENTS,
} from "../lib/marketing-campaign-review.js";
import {
  MarketingInquiryStore,
  MARKETING_INQUIRY_STATEMENTS,
  INQUIRY_STATUS_LABELS,
} from "../lib/marketing-inquiry-handoff.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const arg = (n) => { const i = process.argv.indexOf(`--${n}`); return i >= 0 ? process.argv[i + 1] : null; };
const story = arg("story");
const scenario = arg("scenario");
if (!story || !scenario) { console.error("usage: node scripts/test-marketing-stories.mjs --story <id> --scenario <id>"); process.exit(0); }
const fail = (msg) => { console.error(`fail ${story}.${scenario}: ${msg}`); process.exit(1); };
const read = (p) => readFileSync(path.join(ROOT, p), "utf8");
const load = (p) => JSON.parse(read(p));
const _grep = (pattern, files) => {
  try { return execFileSync("grep", ["-rn", "-E", pattern, ...files], { cwd: ROOT, encoding: "utf8", timeout: 20_000, stdio: ["ignore", "pipe", "ignore"] }).trim(); }
  catch (e) { return e?.status === 1 || e?.status === 2 ? "" : (() => { throw e; })(); }
};
void existsSync; void read;

const DOM = () => { try { return load("web/public/domains.json"); } catch { fail("domains.json 读不出"); } };
const MKT = () => { const e = (DOM().domains ?? []).find((x) => x?.id === "marketing"); if (!e) fail("domains.json 缺 marketing"); return e; };
const text = () => JSON.stringify(MKT());

// 战役复盘判据的真实夹具：内存 SQLite 上真跑同一份建表语句 + 存储逻辑。
const freshCampaignStore = () => {
  const db = new Database(":memory:");
  for (const stmt of MARKETING_CAMPAIGN_REVIEW_STATEMENTS) db.exec(stmt);
  let tick = Date.parse("2026-12-28T00:00:00.000Z");
  const now = () => {
    tick += 1000;
    return new Date(tick);
  };
  return new MarketingCampaignStore({ db, now });
};

// 访客咨询进对接队列判据的真实夹具：内存 SQLite 上真跑同一份建表语句 + 存储逻辑。
const freshInquiryStore = () => {
  const db = new Database(":memory:");
  for (const stmt of MARKETING_INQUIRY_STATEMENTS) db.exec(stmt);
  let tick = Date.parse("2026-12-28T02:00:00.000Z");
  const now = () => {
    tick += 1000;
    return new Date(tick);
  };
  return new MarketingInquiryStore({ db, now });
};

const CHECKS = {
  "us-mkt-landing-page.acc-mkt-landing-1": () => {
    const e = MKT();
    if (e?.status?.kind !== "available") fail(`status.kind=${e?.status?.kind}（应 available）`);
    const prod = (e.demo?.channel_evidence ?? {}).product ?? {};
    if (!/marketing\.finddatatech\.cloud.*200/.test(String(prod.evidence ?? ""))) fail("channel_evidence 无官网 200 证据");
    if (!prod.verified_at) fail("缺 verified_at");
    return `官网 200（${prod.verified_at}）+ available`;
  },
  "us-mkt-landing-page.acc-mkt-landing-2": () => {
    const t = text();
    if (!/public_ok/.test(t)) fail("缺 public_ok 字段");
    if (!/click_ok/.test(t)) fail("缺 click_ok 字段");
    if (!/客服/.test(t)) fail("缺客服台入口描述");
    return "客服入口 + public_ok/click_ok 在";
  },
  "us-mkt-entity-directory.acc-mkt-entity-1": () => {
    const t = text();
    if (!/total_count/.test(t)) fail("缺 total_count");
    if (!/name_en/.test(t)) fail("缺 name_en");
    if (!/anchors/.test(t)) fail("缺 anchors 数组");
    for (const a of ["datacommons", "worldbank"]) if (!t.includes(a)) fail(`缺 anchor ${a}`);
    return "国家实体行字段（total_count/name_en/anchors 四锚）在";
  },
  "us-mkt-entity-directory.acc-mkt-entity-2": () => {
    const t = text();
    if (!/offset/.test(t)) fail("缺 offset 翻页语义");
    return "offset 翻页语义在";
  },
  "us-mkt-quickstart-signal-search.acc-mkt-qs-1": () => {
    const t = text();
    if (!/信号|signal/i.test(t)) fail("缺信号清单描述");
    if (!/来源|source/.test(t)) fail("缺来源字段");
    return "信号清单 + 来源字段在";
  },
  "us-mkt-quickstart-signal-search.acc-mkt-qs-2": () => {
    const t = text();
    // 判词：出口层失败要明说，不返回空清单冒充——锚在 domains.json 的诚实记录（如 public_ok/降级说明）
    if (!/public_ok|degraded|降级|不可用/.test(t)) fail("无出口层失败/降级的诚实记录");
    return "出口层降级的诚实记录在";
  },
  "us-mkt-campaign-review.acc-mkt-rev-1": () => {
    const store = freshCampaignStore();
    const camp = store.createCampaign({ id: "camp-review", name: "复盘战役" });
    store.createLead({ id: "l-1", signal_ref: "sig-1", campaign_id: camp.id, status: "new" });
    store.createLead({ id: "l-2", signal_ref: "sig-2", campaign_id: camp.id, status: "跟进中" });
    store.createLead({ id: "l-3", signal_ref: "sig-3", campaign_id: camp.id, status: "closed" });
    const r = store.campaignReview(camp.id);
    if (r.lead_count !== 3) fail(`lead_count=${r.lead_count}（应 3）`);
    const by = r.by_status ?? {};
    if (by.new !== 1 || by.following_up !== 1 || by.closed !== 1) fail(`by_status=${JSON.stringify(by)}`);
    const labels = r.leads.map((l) => l.status_label).sort().join("/");
    if (labels !== ["新", "跟进中", "关闭"].sort().join("/")) fail(`status_labels=${labels}`);
    return "打开战役：lead_count=3，新/跟进中/关闭各 1";
  },
  "us-mkt-campaign-review.acc-mkt-rev-2": () => {
    const store = freshCampaignStore();
    const a = store.createCampaign({ id: "camp-rev-a", name: "战役 A" });
    const b = store.createCampaign({ id: "camp-rev-b", name: "战役 B" });
    const created = store.createLead({ id: "l-move", signal_ref: "sig-9", campaign_id: a.id });
    const original = created.assignment;
    store.reassignLead("l-move", { campaign_id: b.id, reason: "改归" });
    const ra = store.campaignReview(a.id);
    const rb = store.campaignReview(b.id);
    if (ra.lead_count !== 0 || rb.lead_count !== 1) fail(`改归后 A=${ra.lead_count} B=${rb.lead_count}`);
    const oldLink = ra.attribution_history.find((x) => x.link_id === original.link_id);
    if (!oldLink) fail("战役 A 的原始关联记录丢失");
    if (oldLink.assigned_at !== original.assigned_at || oldLink.active) fail("原始关联记录被改写");
    if (oldLink.moved_to_campaign_id !== b.id) fail(`原始记录缺改归去向：${oldLink.moved_to_campaign_id}`);
    const hist = store.leadHistory("l-move");
    if (hist.assignments.length !== 2) fail(`归属历史 ${hist.assignments.length} 条（应 2）`);
    if (hist.assignments[0].campaign_id !== a.id || hist.assignments[0].active) fail("历史首条不是 A 的封口记录");
    if (hist.assignments[1].campaign_id !== b.id || !hist.assignments[1].active) fail("历史末条不是 B 的当前归属");
    if (hist.assignments[1].moved_from_campaign_id !== a.id) fail("新归属缺 moved_from_campaign_id");
    return "改归 A→B：A lead_count 1→0、B 0→1；原始 link_id/assigned_at 保留，历史 2 条可查";
  },
  "us-mkt-inquiry-handoff.acc-mkt-inq-1": () => {
    const store = freshInquiryStore();
    const submitted = store.submitInquiry({
      message: "想了解对话营销方案",
      contact: "visitor@example.com",
      source_page: "https://marketing.finddatatech.cloud/",
    });
    if (!/^INQ-\d{8}-[2-9A-HJ-NP-Z]{8}$/.test(submitted.receipt_no || "")) {
      fail(`受理编号不可核：${submitted.receipt_no}`);
    }
    const q = store.queue();
    const row = q.inquiries.find((x) => x.receipt_no === submitted.receipt_no);
    if (!row) fail("营销侧队列未出现该条咨询");
    if (row.source_page !== "https://marketing.finddatatech.cloud/") {
      fail(`队列条目的来源页不对：${row.source_page}`);
    }
    if (row.status !== "new" || row.status_label !== INQUIRY_STATUS_LABELS.new) {
      fail(`初始状态应为 待对接，实际 ${row.status}/${row.status_label}`);
    }
    const visitor = store.inquiryStatus(submitted.receipt_no);
    if (visitor.receipt_no !== submitted.receipt_no) fail("访客凭编号查不到同一条");
    return `提交返回受理编号 ${submitted.receipt_no}，队列可见（含来源页）`;
  },
  "us-mkt-inquiry-handoff.acc-mkt-inq-2": () => {
    const store = freshInquiryStore();
    const submitted = store.submitInquiry({
      message: "想了解跨境电商落地页",
      source_page: "https://marketing.finddatatech.cloud/landing",
    });
    const receipt = submitted.receipt_no;
    const contacted = store.updateStatus(receipt, "已联系", { note: "已电话联系" });
    if (!contacted.changed) fail("回写 已联系 未生效");
    const v1 = store.inquiryStatus(receipt);
    if (v1.status !== "contacted" || v1.status_label !== "已联系") {
      fail(`访客侧状态应为 已联系，实际 ${v1.status}/${v1.status_label}`);
    }
    const converted = store.updateStatus(receipt, "converted_to_lead", { note: "转成线索" });
    if (!converted.changed) fail("回写 已转线索 未生效");
    const v2 = store.inquiryStatus(receipt);
    if (v2.status !== "converted_to_lead" || v2.status_label !== "已转线索") {
      fail(`访客侧状态应为 已转线索，实际 ${v2.status}/${v2.status_label}`);
    }
    let rejected = false;
    try {
      store.updateStatus(receipt, "不存在的状态");
    } catch (e) {
      rejected = e?.code === "INVALID_INQUIRY_STATUS";
    }
    if (!rejected) fail("闭集外状态未被拒绝");
    const hist = store.inquiryHistory(receipt);
    if (hist.events.length !== 3) fail(`流转台账应 3 条，实际 ${hist.events.length}`);
    return "状态回写 已联系→已转线索，访客凭编号查到同一状态，闭集外被拒";
  },
};
const check = CHECKS[`${story}.${scenario}`];
if (!check) { console.error(`fail: unknown scenario ${story}.${scenario}`); process.exit(2); }
console.log(`pass ${story}.${scenario}: ${check()}`);
