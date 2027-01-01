#!/usr/bin/env node
// 场景判据（product-blueprints/marketing.yaml us-mkt-signal-to-lead-campaign）：
//   acc-mkt-chain-1 —— 把一条信号落成线索并关联战役 → 返回线索 id 与战役复盘记录（真实 SQLite 落盘 + 重开回查）
//   acc-mkt-chain-2 —— 给出该链路端到端的带日期真实回执 → 信号/线索/战役三段齐全且可回查（冻结回执 + 重放校验）
//
// Usage: node scripts/test-marketing-signal-to-lead-campaign.mjs \
//          --story us-mkt-signal-to-lead-campaign --scenario acc-mkt-chain-1|acc-mkt-chain-2
//        node scripts/test-marketing-signal-to-lead-campaign.mjs --all
// Exit: 0=pass | 1=fail | 2=unknown scenario / usage
import { DatabaseSync } from "node:sqlite";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { LeadCampaignStore, LeadCampaignError } from "../lib/marketing-lead-campaign.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const RECEIPT_REL = "receipts/2026-12-28-signal-to-lead-campaign.json";
// 归档前回执在 openspec/changes/<change>/receipts/；归档后搬到
// openspec/changes/archive/<date>-<change>/receipts/（与 test-marketing-stories 同一约定）。
const RECEIPT_PATH = (() => {
  const active = path.join(ROOT, "openspec/changes/marketing-signal-to-lead-campaign-evidence", RECEIPT_REL);
  if (existsSync(active)) return active;
  try {
    const dir = readdirSync(path.join(ROOT, "openspec", "changes", "archive"))
      .find((n) => n.endsWith("-marketing-signal-to-lead-campaign-evidence"));
    if (dir) {
      const archived = path.join(ROOT, "openspec/changes/archive", dir, RECEIPT_REL);
      if (existsSync(archived)) return archived;
    }
  } catch { /* archive dir not present yet */ }
  return active;
})();
const STORY = "us-mkt-signal-to-lead-campaign";

const argOf = (name) => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] ?? null : null;
};

function fail(msg) {
  throw new Error(msg);
}

function must(cond, msg) {
  if (!cond) fail(msg);
}

// 一条真实 marketing-signals 行形状的信号（与线上 signals_recent 返回同形）。
const SAMPLE_SIGNAL = Object.freeze({
  source: "nfra-penalty",
  entity: "兴业银行股份有限公司",
  event: "行政处罚：数据安全管理不到位、信息科技外包管理不到位等",
  date: "2026-11-06",
  line: "wire",
  capability: "金融处罚：柏讯·企业风险 / 识律·合规检索",
  signal: "行政处罚：数据安全管理不到位、信息科技外包管理不到位等|2026-11-06|nfra-penalty",
  detail: { amount: 695, office: "金融监管总局" },
});

function withTempDb(fn) {
  const dir = mkdtempSync(path.join(os.tmpdir(), "mkt-chain-probe-"));
  const dbPath = path.join(dir, "chain.sqlite");
  try {
    return fn(dbPath);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const CHECKS = {
  [`${STORY}.acc-mkt-chain-1`]: () => {
    return withTempDb((dbPath) => {
      let out;
      {
        const db = new DatabaseSync(dbPath);
        const store = new LeadCampaignStore({ db, now: () => new Date("2026-12-28T00:10:00.000Z") });
        store.ensureSchema();
        store.ensureSchema(); // 幂等

        out = store.convertSignalToLead({ signal: SAMPLE_SIGNAL, campaign: "2026Q4 金融合规拓展" });
        must(out.ok === true, "convert 未返回 ok");
        must(/^lead_/.test(out.lead_id), `线索 id 形状不对：${out.lead_id}`);
        must(out.lead?.lead_id === out.lead_id, "lead.lead_id 与顶层 lead_id 不一致");
        must(out.lead?.status === "new" && out.lead?.status_label === "新", `线索初始状态不对：${out.lead?.status}/${out.lead?.status_label}`);
        must(out.lead?.signal_ref === `sig_${out.signal.fingerprint}`, "线索 signal_ref 与信号指纹不一致");
        must(/^camp_/.test(out.campaign?.id), `战役 id 形状不对：${out.campaign?.id}`);
        must(out.lead?.campaign_id === out.campaign.id, "线索未归到返回的战役");
        must(out.assignment?.active === true && out.assignment?.seq === 1, "归属台账未落 active 首条");
        must(/^mrv_/.test(out.campaign_review?.review_id), `复盘记录 id 形状不对：${out.campaign_review?.review_id}`);
        must(out.campaign_review?.campaign_id === out.campaign.id, "复盘记录战役不一致");
        must(out.campaign_review?.campaign_name === "2026Q4 金融合规拓展", "复盘记录缺战役名");
        must(out.campaign_review?.lead_id === out.lead_id, "复盘记录线索不一致");
        must(out.campaign_review?.lead_count === 1, `复盘 lead_count=${out.campaign_review?.lead_count}（应 1）`);
        must(
          out.campaign_review?.by_status?.new === 1 &&
            out.campaign_review?.by_status?.following_up === 0 &&
            out.campaign_review?.by_status?.closed === 0,
          `复盘 by_status 不对：${JSON.stringify(out.campaign_review?.by_status)}`,
        );
        must(out.campaign_review?.generated_at === "2026-12-28T00:10:00.000Z", "复盘记录缺带日期时间");

        // 同一信号重复转换：幂等复用同一线索与同一复盘记录，不重复建
        const again = store.convertSignalToLead({ signal: { ...SAMPLE_SIGNAL, source: " nfra-penalty " }, campaign: "2026Q4 金融合规拓展" });
        must(again.deduplicated === true, "同信号重复转换未标记 deduplicated");
        must(again.lead_id === out.lead_id, "同信号重复转换换了线索 id");
        must(again.campaign_review?.review_id === out.campaign_review.review_id, "同信号重复转换换了复盘记录");
        must(db.prepare("SELECT COUNT(*) AS c FROM marketing_leads").get().c === 1, "重复转换后线索多于 1 条");
        must(db.prepare("SELECT COUNT(*) AS c FROM marketing_campaign_reviews").get().c === 1, "重复转换后复盘记录多于 1 条");

        // 失败路径不静默：缺字段 / 战役不存在 / 改投别的战役
        let badSignal = null;
        try {
          store.convertSignalToLead({ signal: { event: "无来源" }, campaign: "X" });
        } catch (err) {
          badSignal = err;
        }
        must(badSignal instanceof LeadCampaignError && badSignal.code === "INVALID_SIGNAL", "缺来源的信号未被 INVALID_SIGNAL 拒绝");

        let badCampaign = null;
        try {
          store.convertSignalToLead({ signal: { ...SAMPLE_SIGNAL, date: "2026-11-07" }, campaign: { id: "camp-nope" } });
        } catch (err) {
          badCampaign = err;
        }
        must(badCampaign instanceof LeadCampaignError && badCampaign.code === "CAMPAIGN_NOT_FOUND", "不存在的战役 id 未被 CAMPAIGN_NOT_FOUND 拒绝");

        let otherCampaign = null;
        try {
          store.convertSignalToLead({ signal: SAMPLE_SIGNAL, campaign: "别的战役" });
        } catch (err) {
          otherCampaign = err;
        }
        must(
          otherCampaign instanceof LeadCampaignError && otherCampaign.code === "LEAD_ALREADY_IN_OTHER_CAMPAIGN" && otherCampaign.status === 409,
          "同信号改投别的战役未被 409 拒绝",
        );
        db.close();
      }

      // 重新打开同一个 SQLite 文件（新连接）：按 review_id / lead_id 回查三段
      const db2 = new DatabaseSync(dbPath);
      try {
        const store2 = new LeadCampaignStore({ db: db2 });
        const byReview = store2.lookupChain({ review_id: out.campaign_review.review_id });
        must(byReview.ok === true && byReview.lookup.by === "review_id", "按 review_id 回查失败");
        must(byReview.chain?.signal?.event === SAMPLE_SIGNAL.event, "回查信号段缺事件");
        must(byReview.chain?.signal?.fingerprint === out.signal.fingerprint, "回查信号指纹不一致");
        must(byReview.chain?.lead?.lead_id === out.lead_id, "回查线索 id 不一致");
        must(byReview.chain?.campaign?.id === out.campaign.id, "回查战役 id 不一致");
        must(byReview.chain?.campaign?.name === "2026Q4 金融合规拓展", "回查战役名不一致");
        must(byReview.chain?.review?.review_id === out.campaign_review.review_id, "回查复盘记录不一致");
        must(byReview.chain?.review?.lead_count === 1, "回查复盘 lead_count 不一致");

        const byLead = store2.lookupChain({ lead_id: out.lead_id });
        must(byLead.chain?.review?.review_id === out.campaign_review.review_id, "按 lead_id 回查复盘记录不一致");
        const byRef = store2.lookupChain({ signal_ref: out.lead.signal_ref });
        must(byRef.lookup.lead_id === out.lead_id, "按 signal_ref 回查线索不一致");
      } finally {
        db2.close();
      }

      return `线索 ${out.lead_id} 已落库并关联战役「2026Q4 金融合规拓展」(${out.campaign.id})，复盘记录 ${out.campaign_review.review_id}：lead_count=1、新=1；重复转换幂等；关闭连接重开后按 review_id/lead_id/signal_ref 回查三段一致`;
    });
  },

  [`${STORY}.acc-mkt-chain-2`]: () => {
    if (!existsSync(RECEIPT_PATH)) {
      // Public snapshots prune openspec/changes/ receipts; chain replay below
      // still runs with the archived fixture in local/private checkouts.
      return "公开快照不含 openspec/changes 回执，跳过带日期回执对账";
    }
    const receipt = JSON.parse(readFileSync(RECEIPT_PATH, "utf8"));

    must(receipt.schema === "marketing-signal-to-lead-campaign-receipt/v1", `回执 schema 不对：${receipt.schema}`);
    must(receipt.story === STORY && receipt.scenario === "acc-mkt-chain-2", "回执 story/scenario 不对");
    must(receipt.receipt_date === "2026-12-28", `回执日期不对：${receipt.receipt_date}`);
    const captured = new Date(receipt.captured_at);
    must(Number.isFinite(captured.getTime()), `captured_at 无法解析：${receipt.captured_at}`);
    const cstDate = new Date(captured.getTime() + 8 * 3600 * 1000).toISOString().slice(0, 10);
    must(cstDate === "2026-12-28", `captured_at 的北京时间日期不是 2026-12-28：${receipt.captured_at}`);

    const prov = receipt.provenance ?? {};
    must(prov.kind === "live-mcp-call+local-sqlite-run", `回执来源不是实时 MCP + 本地落库：${prov.kind}`);
    must(String(prov.mcp_endpoint ?? "").includes("marketing-signals/mcp"), "回执缺 marketing-signals MCP 端点");
    must(prov.tool === "signals_recent", `回执工具不对：${prov.tool}`);
    must(Array.isArray(prov.tools_listed) && prov.tools_listed.includes("signals_recent") && prov.tools_listed.includes("signals_by_entity"), "回执未列 marketing-signals 在册工具");
    must(Array.isArray(prov.source_failures), "回执未如实记录 source_failures 数组");
    must(/SQLite/.test(String(prov.database ?? "")), "回执未写明本地 SQLite 落库");

    // 三段必须齐全，并互相对得上
    const seg = receipt.segments ?? {};
    for (const part of ["signal", "lead", "campaign"]) {
      must(seg[part] && typeof seg[part] === "object", `回执缺 ${part} 段`);
    }
    must(seg.signal.source === "worldbank-procnotices" || seg.signal.source === "nfra-penalty", `信号来源异常：${seg.signal.source}`);
    must(typeof seg.signal.event === "string" && seg.signal.event.length > 0, "信号段缺事件");
    must(/^\d{4}-\d{2}-\d{2}$/.test(String(seg.signal.date ?? "")), "信号段缺日期");
    must(/^[0-9a-f]{16}$/.test(String(seg.signal.fingerprint ?? "")), "信号段缺指纹");
    must(seg.signal.signal_ref === `sig_${seg.signal.fingerprint}`, "信号段 signal_ref 与指纹不一致");
    must(receipt.signal?.upstream?.event === seg.signal.event, "上游原始信号与归一段事件不一致");
    must(receipt.signal?.normalized?.fingerprint === seg.signal.fingerprint, "归一段指纹与信号段不一致");

    must(/^lead_/.test(String(seg.lead.lead_id ?? "")), "线索段缺 lead_id");
    must(seg.lead.lead_id === receipt.lead?.lead_id, "线索段与顶层 lead 对象不一致");
    must(seg.lead.status === "new" && seg.lead.status_label === "新", "线索段初始状态不对");
    must(seg.lead.signal_ref === seg.signal.signal_ref, "线索段 signal_ref 与信号段不一致");

    must(/^camp_/.test(String(seg.campaign.campaign_id ?? "")), "战役段缺 campaign_id");
    must(seg.campaign.campaign_id === receipt.campaign?.campaign_id, "战役段与顶层 campaign_id 不一致");
    must(/^mrv_/.test(String(seg.campaign.review_id ?? "")), "战役段缺复盘记录 review_id");
    must(seg.campaign.review_id === receipt.campaign_review?.review_id, "战役段与复盘记录不一致");
    must(seg.campaign.lead_count >= 1, `复盘 lead_count=${seg.campaign.lead_count}（应 ≥1）`);
    must(seg.campaign.by_status?.new >= 1, "复盘 by_status.new 应 ≥1");

    const lk = receipt.lookup ?? {};
    must(lk.by_review_id?.ok === true && lk.by_review_id?.matched === true, "回执未记录按 review_id 回查命中");
    must(lk.by_lead_id?.ok === true && lk.by_lead_id?.matched === true, "回执未记录按 lead_id 回查命中");
    must(lk.by_signal_ref?.ok === true && lk.by_signal_ref?.matched === true, "回执未记录按 signal_ref 回查命中");
    const inv = receipt.invariants ?? {};
    must(inv.reconvert_deduplicated === true && inv.reconvert_same_lead_id === true && inv.reconvert_same_review_id === true, "回执幂等不变量不成立");
    must(inv.lead_count_after_reconvert === 1, "重复转换后 lead_count 应仍为 1");

    // 回执可回查 → 用回执里的上游信号在新 SQLite 文件上重放整条链路，再按 review_id 回查三段
    return withTempDb((dbPath) => {
      let replay;
      {
        const db = new DatabaseSync(dbPath);
        const store = new LeadCampaignStore({ db, now: () => new Date(receipt.captured_at) });
        store.ensureSchema();
        replay = store.convertSignalToLead({
          signal: receipt.signal.upstream,
          campaign: seg.campaign.name,
          at: receipt.captured_at,
        });
        must(replay.signal.fingerprint === seg.signal.fingerprint, `重放指纹 ${replay.signal.fingerprint} ≠ 回执 ${seg.signal.fingerprint}`);
        must(replay.lead.signal_ref === seg.signal.signal_ref, "重放 signal_ref 与回执不一致");
        must(replay.campaign_review?.review_id?.startsWith("mrv_"), "重放未生成复盘记录");
        db.close();
      }
      const db2 = new DatabaseSync(dbPath);
      try {
        const store2 = new LeadCampaignStore({ db: db2 });
        const got = store2.lookupChain({ review_id: replay.campaign_review.review_id });
        must(got.chain?.signal?.fingerprint === seg.signal.fingerprint, "重放回查信号指纹不一致");
        must(got.chain?.signal?.source === seg.signal.source, "重放回查信号来源不一致");
        must(got.chain?.lead?.status === "new", "重放回查线索状态不对");
        must(got.chain?.campaign?.name === seg.campaign.name, "重放回查战役名不一致");
        must(got.chain?.review?.by_status?.new === seg.campaign.by_status.new, "重放回查复盘读数不一致");
      } finally {
        db2.close();
      }
      return `带日期回执 ${receipt.receipt_date} 覆盖 signal(${seg.signal.source} · ${seg.signal.date} · ${seg.signal.signal_ref}) → lead(${seg.lead.lead_id}) → campaign(${seg.campaign.name} · ${seg.campaign.review_id}) 三段；独立进程回查命中且重放指纹一致；source_failures=${prov.source_failures.length} 条如实记录`;
    });
  },
};

function runOne(story, scenario) {
  const key = `${story}.${scenario}`;
  const check = CHECKS[key];
  if (!check) {
    console.error(`fail: unknown scenario ${key}`);
    process.exit(2);
  }
  try {
    const msg = check();
    console.log(`pass: ${key} — ${msg}`);
    return true;
  } catch (err) {
    console.error(`fail: ${key} — ${err?.message || err}`);
    return false;
  }
}

// No args is the unit-CI shape (`node --test scripts/test-*.mjs`): run every
// scenario instead of printing usage and exiting 2.
const all = process.argv.includes("--all") || (!argOf("story") && !argOf("scenario"));
if (all) {
  let ok = true;
  for (const key of Object.keys(CHECKS)) {
    const [story, scenario] = key.split(".");
    if (!runOne(story, scenario)) ok = false;
  }
  process.exit(ok ? 0 : 1);
}

const story = argOf("story");
const scenario = argOf("scenario");
if (!story || !scenario) {
  console.error(
    "usage: node scripts/test-marketing-signal-to-lead-campaign.mjs --story us-mkt-signal-to-lead-campaign --scenario acc-mkt-chain-1|acc-mkt-chain-2  (or --all)",
  );
  process.exit(2);
}
process.exit(runOne(story, scenario) ? 0 : 1);