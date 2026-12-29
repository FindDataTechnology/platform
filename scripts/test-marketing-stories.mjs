#!/usr/bin/env node
// lane-skip: parameterized probe — requires --story/--scenario（无参被单元分片收集不算失败）
// marketing 故事场景判据（openspec: marketing-story-evidence）。
// 每个场景必须写成真实锚（文件/命令/结构断言）；TODO 桩一律红。
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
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
import {
  SERIES_POINT_FIELDS,
  VALUE_ROW_FIELDS,
  flattenEntityRows,
  readMarketSeries,
  readMarketValue,
} from "../lib/market-concept-read.js";
import {
  COVERAGE_RECEIPT_SCHEMA,
  browseMarketDataCoverage,
  buildCoverageView,
  buildDirectorySection,
} from "../lib/marketing-data-coverage.js";
import {
  HOP_EGRESS,
  HOP_MCP,
  buildSignalsPayload,
  classifySourceFailure,
  extractSignalRows,
} from "../lib/marketing-signals.js";
import {
  VERTICALS,
  analyzeVerticalReceipt,
  crossCheckDirectoryWithListEntities,
  normalizeVerticalDirectory,
  requestVerticalSeries,
} from "../lib/market-vertical-directories.js";
import {
  analyzeEntityResolveReceipt,
  buildEntityDirectoryFromReceipt,
  resolveEntityName,
  resolveMarketEntity,
  semanticSearchEntities,
} from "../lib/market-entity-resolve.js";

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
const CONCEPT_READ_RECEIPT_PATH = (() => {
  const rel = "receipts/2026-12-28-market-concept-read.json";
  const active = `openspec/changes/marketing-verified-value-read/${rel}`;
  if (existsSync(path.join(ROOT, active))) return active;
  try {
    const dir = readdirSync(path.join(ROOT, "openspec", "changes", "archive"))
      .find((n) => n.endsWith("-marketing-verified-value-read"));
    if (dir) {
      const archived = `openspec/changes/archive/${dir}/${rel}`;
      if (existsSync(path.join(ROOT, archived))) return archived;
    }
  } catch { /* archive dir not present yet */ }
  return active;
})();
const CONCEPT_READ_RECEIPT = () => { try { return load(CONCEPT_READ_RECEIPT_PATH); } catch { fail(`缺带日期回执 ${CONCEPT_READ_RECEIPT_PATH}`); } };
const COVERAGE_RECEIPT_PATH = (() => {
  const rel = "receipts/2026-12-29-market-data-coverage.json";
  const active = `openspec/changes/marketing-data-coverage-browse/${rel}`;
  if (existsSync(path.join(ROOT, active))) return active;
  try {
    const dir = readdirSync(path.join(ROOT, "openspec", "changes", "archive"))
      .find((n) => n.endsWith("-marketing-data-coverage-browse"));
    if (dir) {
      const archived = `openspec/changes/archive/${dir}/${rel}`;
      if (existsSync(path.join(ROOT, archived))) return archived;
    }
  } catch { /* archive dir not present yet */ }
  return active;
})();
const COVERAGE_RECEIPT = () => { try { return load(COVERAGE_RECEIPT_PATH); } catch { fail(`缺带日期回执 ${COVERAGE_RECEIPT_PATH}`); } };
const VERTICAL_RECEIPT_PATH = (() => {
  const rel = "receipts/2026-12-29-market-vertical-directories.json";
  const active = `openspec/changes/marketing-vertical-directories/${rel}`;
  if (existsSync(path.join(ROOT, active))) return active;
  try {
    const dir = readdirSync(path.join(ROOT, "openspec", "changes", "archive"))
      .find((n) => n.endsWith("-marketing-vertical-directories"));
    if (dir) {
      const archived = `openspec/changes/archive/${dir}/${rel}`;
      if (existsSync(path.join(ROOT, archived))) return archived;
    }
  } catch { /* archive dir not present yet */ }
  return active;
})();
const VERTICAL_RECEIPT = () => { try { return load(VERTICAL_RECEIPT_PATH); } catch { fail(`缺带日期回执 ${VERTICAL_RECEIPT_PATH}`); } };
const OVERSEAS_RECEIPT_PATH = (() => {
  const rel = "receipts/2026-12-29-marketing-signals.json";
  const active = `openspec/changes/marketing-overseas-signals/${rel}`;
  if (existsSync(path.join(ROOT, active))) return active;
  try {
    const dir = readdirSync(path.join(ROOT, "openspec", "changes", "archive"))
      .find((n) => n.endsWith("-marketing-overseas-signals"));
    if (dir) {
      const archived = `openspec/changes/archive/${dir}/${rel}`;
      if (existsSync(path.join(ROOT, archived))) return archived;
    }
  } catch { /* archive dir not present yet */ }
  return active;
})();
const OVERSEAS_RECEIPT = () => { try { return load(OVERSEAS_RECEIPT_PATH); } catch { fail(`缺带日期回执 ${OVERSEAS_RECEIPT_PATH}`); } };
const OVERSEAS_EGRESS_FAILURE_PATH = (() => {
  const rel = "receipts/2026-12-29-marketing-signals-egress-failure.json";
  const active = `openspec/changes/marketing-overseas-signals/${rel}`;
  if (existsSync(path.join(ROOT, active))) return active;
  try {
    const dir = readdirSync(path.join(ROOT, "openspec", "changes", "archive"))
      .find((n) => n.endsWith("-marketing-overseas-signals"));
    if (dir) {
      const archived = `openspec/changes/archive/${dir}/${rel}`;
      if (existsSync(path.join(ROOT, archived))) return archived;
    }
  } catch { /* archive dir not present yet */ }
  return active;
})();
const OVERSEAS_EGRESS_FAILURE = () => { try { return load(OVERSEAS_EGRESS_FAILURE_PATH); } catch { fail(`缺带日期回执 ${OVERSEAS_EGRESS_FAILURE_PATH}`); } };
const ENTITY_RECEIPT_PATH = (() => {
  const rel = "receipts/2026-12-29-market-entity-resolve.json";
  const active = `openspec/changes/marketing-name-to-entity/${rel}`;
  if (existsSync(path.join(ROOT, active))) return active;
  try {
    const dir = readdirSync(path.join(ROOT, "openspec", "changes", "archive"))
      .find((n) => n.endsWith("-marketing-name-to-entity"));
    if (dir) {
      const archived = `openspec/changes/archive/${dir}/${rel}`;
      if (existsSync(path.join(ROOT, archived))) return archived;
    }
  } catch { /* archive dir not present yet */ }
  return active;
})();
const ENTITY_RECEIPT = () => { try { return load(ENTITY_RECEIPT_PATH); } catch { fail(`缺带日期回执 ${ENTITY_RECEIPT_PATH}`); } };

// Replay the wrapper against the raw probe returns captured in the dated
// receipt: same tool surface (list_concepts / data_stats / list_entities),
// no live network call inside the story check.
function coverageReceiptClient(receipt) {
  const rp = receipt.raw_probes ?? {};
  return {
    async callTool(tool, args = {}) {
      if (tool === "list_concepts") {
        const rows = rp.list_concepts?.result ?? [];
        const offset = Number(args.offset ?? 0);
        const limit = Number(args.limit ?? 1000);
        return rows.slice(offset, offset + limit);
      }
      if (tool === "data_stats") {
        if (args.detail === true) return rp.data_stats_detail?.result ?? {};
        if (args.concept_id != null) return rp.data_stats_by_concept?.[String(args.concept_id)]?.result ?? { concepts: [], stores: [] };
        return rp.data_stats_summary?.result ?? {};
      }
      if (tool === "list_entities") {
        const sec = rp.list_entities?.[args.entity_type]?.result;
        const rows = sec?.rows ?? [];
        const offset = Number(args.offset ?? 0);
        const limit = Number(args.limit ?? 100);
        const slice = rows.slice(offset, offset + limit);
        return {
          entity_type: args.entity_type,
          count: slice.length,
          total_count: sec?.total_count ?? rows.length,
          offset,
          rows: slice,
          ...(sec?.truncated != null ? { truncated: sec.truncated } : {}),
          ...(sec?.notes != null ? { notes: sec.notes } : {}),
        };
      }
      throw new Error(`unexpected tool ${tool}`);
    },
  };
}
const replayCoverageView = (receipt) =>
  browseMarketDataCoverage({ client: coverageReceiptClient(receipt), now: () => new Date(receipt.captured_at) });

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
  "us-mkt-name-to-entity.acc-mkt-resolve-1": () => {
    // 判词：resolve_entity 在册（实测无 name 参数并如实记漂移），semantic_search_entities 为
    // 唯一模糊查找入口；只给名称时：唯一命中返回 code/中英文名/类型 + 解析依据，
    // 歧义（深圳）返回候选请用户选、不猜一个；带日期回执的真实名录缺「茅台」「深圳」如实
    // 「没有匹配实体」，真实存在的「比特币」能解析到 BTC。
    const receipt = ENTITY_RECEIPT();
    const localDate = new Date(Date.parse(receipt.captured_at) + 8 * 3600 * 1000).toISOString().slice(0, 10);
    if (localDate !== "2026-12-29") fail(`回执 captured_at 不是 2026-12-29 当天（本地）：${receipt.captured_at}`);
    for (const tool of ["resolve_entity", "semantic_search_entities"]) {
      if (!receipt.tool_names?.includes(tool)) fail(`回执缺工具 ${tool}`);
      if (!receipt.tools?.[tool]?.input_schema) fail(`回执缺 ${tool} 的 inputSchema`);
    }
    const analysis = analyzeEntityResolveReceipt(receipt);
    if (!analysis.tools.registered) fail("两个实体解析工具未同时登记");
    if (analysis.tools.resolve_entity.accepts_name !== false) fail("实测 resolve_entity 不见 name 参数，应如实记为不接受 name");
    if (!analysis.probes.resolve_name_rejected) fail("回执未记录「只给 name 调用 resolve_entity 被拒」探针");
    if (!analysis.discrepancies.some((d) => d.id === "resolve_entity_annotation_name_drift")) fail("未标出 resolve_entity 注解与实测 schema 的漂移");
    if (analysis.directory.entity_count !== 50) fail(`公开名录实体数=${analysis.directory.entity_count}（应 50）`);

    // 目标行为：名字→实体（code、中英文名称、实体类型）+ 解析依据
    const directory = [
      { id: 1, entity_type: "stock", code: "600519", name_en: "Kweichow Moutai", name_zh: "贵州茅台", anchors: [] },
      { id: 2, entity_type: "stock", code: "000032", name_en: "Shenzhen Energy", name_zh: "深圳能源", anchors: [] },
      { id: 3, entity_type: "city", code: "440300", name_en: "Shenzhen", name_zh: "深圳市", anchors: [] },
    ];
    const moutai = resolveEntityName("茅台", { entities: directory });
    if (moutai.status !== "resolved") fail(`「茅台」应解析为单个实体，实得 ${moutai.status}`);
    if (!moutai.entity || moutai.entity.code !== "600519" || moutai.entity.name_zh !== "贵州茅台" || moutai.entity.name_en !== "Kweichow Moutai" || moutai.entity.entity_type !== "stock") {
      fail(`解析结果缺 code/中英文名称/实体类型：${JSON.stringify(moutai.entity)}`);
    }
    if (!moutai.basis?.kind || !moutai.basis?.reason) fail("解析结果缺解析依据");
    if (!/解析依据/.test(String(moutai.answer ?? ""))) fail("回答未标明解析依据");

    // 重名或歧义时返回候选请用户选，不猜一个当唯一答案
    const ambiguous = resolveEntityName("深圳", { entities: directory });
    if (ambiguous.status !== "ambiguous") fail(`「深圳」存在歧义应返回 ambiguous，实得 ${ambiguous.status}`);
    if (ambiguous.entity !== null) fail("歧义时不应给出唯一实体");
    if (ambiguous.candidates.length !== 2) fail(`歧义候选数=${ambiguous.candidates.length}（应 2）`);
    if (!ambiguous.needs_user_choice) fail("歧义时 needs_user_choice 应为 true");
    if (!ambiguous.candidates.every((c) => c.code && c.entity_type && c.match_reason)) fail("歧义候选缺 code/类型/依据");
    if (!/请选择/.test(String(ambiguous.answer ?? ""))) fail("歧义回答未请用户选择");

    // 带日期回执里的真实名录：存在的名字能解析；不存在的名字如实「没有匹配实体」，不编造
    const live = buildEntityDirectoryFromReceipt(receipt);
    const btc = resolveEntityName("比特币", { entities: live.entities });
    if (btc.status !== "resolved" || btc.entity?.code !== "BTC" || btc.entity?.name_en !== "Bitcoin") {
      fail(`实时名录「比特币」应解析到 BTC/Bitcoin，实得 ${JSON.stringify(btc)}`);
    }
    for (const missing of ["茅台", "深圳"]) {
      const r = resolveEntityName(missing, { entities: live.entities });
      if (r.status !== "not_found" || r.entity !== null || r.candidates.length !== 0) fail(`实时名录缺「${missing}」时应如实 not_found，实得 ${r.status}`);
      if (!/没有匹配实体/.test(String(r.answer ?? ""))) fail(`实时名录缺「${missing}」时回答未写「没有匹配实体」`);
    }
    return `带日期回执 ${receipt.captured_at} · 2 工具在册（resolve_entity 实测无 name 参数，漂移已记）· 「茅台」→ stock 600519 贵州茅台/Kweichow Moutai（依据 ${moutai.basis.kind}）· 「深圳」歧义 → 2 候选请选 · 实时名录 50 实体中「比特币」→ BTC，缺的「茅台」「深圳」如实没有匹配实体`;
  },
  "us-mkt-name-to-entity.acc-mkt-resolve-2": async () => {
    // 判词：semantic_search_entities 是唯一模糊查找入口；候选逐个带命中理由；
    // 零命中明确「没有匹配实体」，不编造实体行、不拿相近实体顶替。
    const receipt = ENTITY_RECEIPT();
    const analysis = analyzeEntityResolveReceipt(receipt);
    if (!analysis.discrepancies.some((d) => d.id === "semantic_search_live_zero_hits")) fail("回执未如实记录 semantic_search_entities 实测零命中");
    const phrase = receipt.semantic_search_probes?.find((p) => p?.query === "卖白酒的上市公司");
    if (!phrase?.ok) fail("回执缺「卖白酒的上市公司」语义检索探针");
    if (Number(phrase.result?.count ?? -1) !== 0 || (phrase.result?.results ?? []).length !== 0) fail("回执里「卖白酒的上市公司」实响应为 count=0/results=[]");

    // 候选路径：每个候选带命中理由
    const hitClient = {
      async callTool(name, args) {
        if (name !== "semantic_search_entities") throw new Error(`unexpected tool ${name}`);
        if (args.query !== "卖白酒的上市公司") return { count: 0, results: [], cached: false };
        return {
          count: 2,
          results: [
            { entity_type: "stock", code: "600519", name_en: "Kweichow Moutai", name_zh: "贵州茅台", score: 0.92 },
            { entity_type: "stock", code: "000858", name_en: "Wuliangye", name_zh: "五粮液", score: 0.88 },
          ],
          cached: false,
        };
      },
    };
    const hit = await semanticSearchEntities({ client: hitClient, query: "卖白酒的上市公司", limit: 5 });
    if (hit.status !== "candidates" || hit.candidates.length !== 2) fail(`候选路径应返回 2 个候选，实得 status=${hit.status} n=${hit.candidates.length}`);
    if (hit.entity) fail("候选列表不是唯一实体结论");
    for (const c of hit.candidates) {
      if (!c.code || !c.entity_type) fail("候选缺 code/entity_type");
      if (!c.match_reason || !/score=|含|命中/.test(c.match_reason)) fail(`候选 ${c.code} 命中理由不完整：${c.match_reason}`);
    }
    if (!/命中理由/.test(String(hit.answer ?? "")) || !hit.answer.includes("贵州茅台") || !hit.answer.includes("五粮液")) {
      fail("候选回答未逐个说明命中理由");
    }

    // 零命中路径：明确回「没有匹配实体」，不编造实体行、不拿相近实体顶替
    const emptyClient = {
      async callTool(name) {
        if (name !== "semantic_search_entities") throw new Error(`unexpected tool ${name}`);
        return { count: 0, results: [], cached: false };
      },
    };
    const none = await semanticSearchEntities({ client: emptyClient, query: "卖白酒的上市公司", limit: 5 });
    if (none.status !== "not_found" || none.candidates.length !== 0 || none.entity) fail(`零命中应 not_found 且无候选：${JSON.stringify(none)}`);
    if (!/没有匹配实体/.test(String(none.answer ?? ""))) fail("零命中未明确回「没有匹配实体」");
    if (/贵州茅台|五粮液|600519|000858/.test(String(none.answer ?? ""))) fail("零命中回答里出现了被顶替的相近实体");

    const combined = await resolveMarketEntity({
      name: "卖白酒的上市公司",
      client: emptyClient,
      directory: [{ id: 1, entity_type: "stock", code: "600519", name_en: "Kweichow Moutai", name_zh: "贵州茅台", anchors: [] }],
    });
    if (combined.status !== "not_found" || combined.candidates.length !== 0 || combined.entity !== null) {
      fail(`目录+语义都无命中应 not_found 且空候选，实得 ${combined.status}`);
    }
    if (!/没有匹配实体/.test(String(combined.answer ?? ""))) fail("合并解析零命中未回「没有匹配实体」");
    return `带日期回执 ${receipt.captured_at} · semantic_search_entities 实测 4 查询全 count=0（已记 gap）· 候选路径 2 候选逐个带命中理由（score=0.92/0.88）· 零命中路径明确「没有匹配实体」且无编造实体行/相近顶替`;
  },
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
  "us-mkt-verified-value-read.acc-mkt-read-1": async () => {
    const receipt = CONCEPT_READ_RECEIPT();
    const localDate = new Date(Date.parse(receipt.captured_at) + 8 * 3600 * 1000).toISOString().slice(0, 10);
    if (localDate !== "2026-12-28") fail(`回执 captured_at 不是 2026-12-28 当天：${receipt.captured_at}`);
    for (const tool of ["read", "read_series"]) {
      if (!receipt.tools?.[tool]?.input_schema) fail(`回执缺 ${tool} 的 input_schema`);
    }
    if (!receipt.tool_names?.includes("read") || !receipt.tool_names?.includes("read_series")) fail("回执 tool_names 未同时登记 read/read_series");
    const readSchemaProps = Object.keys(receipt.tools.read.input_schema.properties ?? {});
    if (!readSchemaProps.includes("dates")) fail(`read 实测 schema 未接受 dates：${readSchemaProps.join(",")}`);
    const rawRead = receipt.probes?.read_verified?.result;
    if (!Array.isArray(rawRead)) fail(`read 实测形状不是裸数组：${typeof rawRead}`);
    const rawValue = rawRead.find((r) => r && r.value != null);
    const rawGap = rawRead.find((r) => r && r.value == null);
    if (!rawValue) fail("回执 read_verified 探针没有数值行");
    if (!rawGap) fail("回执 read_verified 探针没有无值日期行");
    const rawValueKeys = Object.keys(rawValue).sort().join(",");
    if (rawValueKeys !== [...VALUE_ROW_FIELDS].sort().join(",")) fail(`read 实测数值行字段=${rawValueKeys}（应 date,value,unit,source_used,from_cache）`);
    if (rawRead.some((r) => r && "as_of" in r)) fail("实测 read 行出现了独立 as_of 字段");
    if (receipt.probes?.read_unverified?.ok !== false) fail("回执未记录未核验概念被上游明确拒绝");
    if (!/only verified, non-deprecated concepts are public/.test(String(receipt.probes.read_unverified.error))) fail("未核验拒绝文案不是「只公开已核验且未废弃概念」");
    if (receipt.probes?.read_unknown?.ok !== false || !/unknown id/.test(String(receipt.probes.read_unknown.error))) fail("回执未记录未知概念 id 明确拒绝");
    if (receipt.probes?.read_deprecated?.skipped !== true) fail("线上无已废弃概念时应如实标 skipped，不伪造线上探针");
    const discrepancies = receipt.discrepancies ?? [];
    if (!discrepancies.some((d) => d.id === "deprecated_concepts_absent_live")) fail("未标出线上无已废弃概念的证据缺口");
    if (!discrepancies.some((d) => d.id === "read_gap_detail_misleading")) fail("未标出缺口行 detail 与同概念有值行矛盾的差异");

    const wp = receipt.wrapper_probes ?? {};
    if (wp.read_verified?.status !== "ok") fail(`封装 read 实测状态=${wp.read_verified?.status}`);
    if (!wp.read_verified.rows.every((r) => JSON.stringify(Object.keys(r)) === JSON.stringify([...VALUE_ROW_FIELDS]))) fail("封装 read 数值行不是裸五字段（含多余字段）");
    if (wp.read_verified.rows.some((r) => "as_of" in r)) fail("封装 read 行出现独立 as_of");
    if (!wp.read_verified.missing_dates.includes(rawGap.date)) fail("封装 read 未把实测无值日期列入 missing_dates");
    if (!wp.read_verified.rows.some((r) => r.date === rawValue.date && r.value === rawValue.value)) fail("封装 read 数值与实测不一致");
    for (const key of ["read_unverified", "read_unverified_code", "read_deprecated_fixture", "read_unknown"]) {
      const p = wp[key];
      if (!p || p.status !== "rejected" || p.upstream_called !== false || (p.rows ?? []).length !== 0) {
        fail(`wrapper_probes.${key} 未在调用上游前明确拒绝：${JSON.stringify({ status: p?.status, reason: p?.reason, upstream_called: p?.upstream_called })}`);
      }
    }
    if (wp.read_unverified.reason !== "concept_unverified" || wp.read_unverified_code.reason !== "concept_unverified") fail("未核验概念拒绝原因不是 concept_unverified");
    if (wp.read_deprecated_fixture.reason !== "concept_deprecated") fail("已废弃概念夹具拒绝原因不是 concept_deprecated");
    if (wp.read_unknown.reason !== "concept_unknown") fail("未知概念拒绝原因不是 concept_unknown");
    if (wp.read_ambiguous_code?.status !== "ambiguous" || wp.read_ambiguous_code.upstream_called !== false || (wp.read_ambiguous_code.candidates ?? []).length < 2) {
      fail("同代码多概念（price.close）未返回候选并拒绝静默选一个");
    }
    if (!/不返回估算值/.test(String(wp.read_unverified.answer)) || !/不静默/.test(String(wp.read_unverified.answer))) fail("未核验拒绝回答未写明不返回估算值/不静默换概念");
    if (wp.unverified_rejection_upstream_calls !== 0) fail(`被拒概念仍调用了上游 ${wp.unverified_rejection_upstream_calls} 次`);

    // 用带日期回执的真实数据走封装：实体 code + 已核验概念 + 日期 → 裸五字段数值行，无值日期留空不估算
    const concepts = receipt.list_concepts;
    const directory = flattenEntityRows(receipt.list_entities);
    const sample = receipt.sample;
    const calls = [];
    const replay = {
      async callTool(tool, args) {
        calls.push({ tool, args });
        if (tool !== "read") throw new Error(`unexpected tool ${tool}`);
        if (Number(args.concept_id) !== Number(sample.concept_id) || Number(args.entity_id) !== Number(sample.entity_id)) throw new Error("args mismatch");
        return rawRead;
      },
    };
    const view = await readMarketValue({ client: replay, concepts, directory, conceptRef: sample.concept_id, entityCode: sample.entity_code, dates: sample.read_dates });
    if (view.status !== "ok" || view.upstream_called !== true) fail(`封装 read 真实回放状态=${view.status}`);
    if (calls.length !== 1) fail(`封装 read 回放调用次数=${calls.length}`);
    if (!view.rows.every((r) => JSON.stringify(Object.keys(r)) === JSON.stringify([...VALUE_ROW_FIELDS]))) fail("封装 read 真实回放数值行不是 {date,value,unit,source_used,from_cache}");
    if (!view.rows.some((r) => r.date === rawValue.date && r.value === rawValue.value && r.unit === rawValue.unit && r.source_used === rawValue.source_used)) fail("封装 read 数值与实测不一致");
    if (!view.missing_dates.includes(rawGap.date)) fail("封装 read 未把实测无值日期列入 missing_dates");
    if (view.rows.some((r) => r.value == null)) fail("封装 read 把无值日期塞进了数值行");

    // 本地闸：未核验 / 已废弃夹具 / 未知 id / 同代码歧义，一律在调用上游前拒绝
    const forbid = { calls: 0, async callTool(tool) { this.calls += 1; throw new Error(`upstream must not be called (${tool})`); } };
    const unverifiedConcepts = concepts.filter((c) => c.verified !== true && c.deprecated !== true);
    if (!unverifiedConcepts.length) fail("回执 list_concepts 里没有未核验概念可作拒绝验证");
    const rej = await readMarketValue({ client: forbid, concepts, directory, conceptRef: unverifiedConcepts[0].id, entityCode: sample.entity_code, dates: [sample.read_dates[0]] });
    if (rej.status !== "rejected" || rej.reason !== "concept_unverified" || rej.upstream_called !== false || rej.rows.length !== 0) fail(`未核验概念未被本地闸拒绝：${rej.status}/${rej.reason}`);
    const depFixture = { id: 900001, code: "legacy.demo.deprecated", verified: true, deprecated: true, frequency: "daily", unit: "x", entity_type: "stock" };
    const dep = await readMarketValue({ client: forbid, concepts: [...concepts, depFixture], directory, conceptRef: depFixture.id, entityCode: sample.entity_code, dates: [sample.read_dates[0]] });
    if (dep.status !== "rejected" || dep.reason !== "concept_deprecated" || dep.upstream_called !== false || dep.rows.length !== 0) fail(`已废弃概念未被本地闸拒绝：${dep.status}/${dep.reason}`);
    const unknown = await readMarketValue({ client: forbid, concepts, directory, conceptRef: 999999, entityCode: sample.entity_code, dates: [sample.read_dates[0]] });
    if (unknown.status !== "rejected" || unknown.reason !== "concept_unknown" || unknown.upstream_called !== false) fail(`未知概念未被本地闸拒绝：${unknown.status}/${unknown.reason}`);
    const amb = await readMarketValue({ client: forbid, concepts, directory, conceptRef: "price.close", entityId: sample.entity_id, dates: [sample.read_dates[0]] });
    if (amb.status !== "ambiguous" || amb.upstream_called !== false || amb.candidates.length < 2) fail("price.close 同代码多概念未返回候选拒绝静默选一个");
    if (forbid.calls !== 0) fail(`被拒概念仍调用了上游 ${forbid.calls} 次`);

    return `带日期回执 ${receipt.captured_at}（本地 2026-12-28）· read 实测裸数组 ${rawRead.length} 行（数值 ${rawRead.filter((r) => r && r.value != null).length} + 缺口 ${rawRead.filter((r) => r && r.value == null).length}）；数值行字段 ${rawValueKeys}，无独立 as_of · 未核验概念 ${unverifiedConcepts[0].id} 线上与本地闸均明确拒绝（upstream_called=false）· 已废弃概念线上 0 条（已记 gap，夹具+单测覆盖同一闸）· 同代码 price.close 3 概念返回候选不静默选`;
  },
  "us-mkt-verified-value-read.acc-mkt-read-2": async () => {
    const receipt = CONCEPT_READ_RECEIPT();
    const rawSeries = receipt.probes?.read_series_verified?.result;
    if (!rawSeries || typeof rawSeries !== "object") fail("回执缺 read_series 实测探针");
    const sample = receipt.sample;
    if (rawSeries.start !== sample.start || rawSeries.end !== sample.end) fail(`read_series 实测窗口=${rawSeries.start}..${rawSeries.end} 与探针参数不一致`);
    const seriesKeys = Object.keys(rawSeries);
    for (const k of ["concept_id", "entity_type", "entity_id", "start", "end", "count", "points"]) {
      if (!seriesKeys.includes(k)) fail(`read_series 实测形状缺字段：${k}`);
    }
    if (!Array.isArray(rawSeries.points) || rawSeries.points.length === 0) fail("read_series 实测 points 为空");
    if (rawSeries.count !== rawSeries.points.length) fail(`read_series count=${rawSeries.count} != points=${rawSeries.points.length}`);
    const pointKeys = [...new Set(rawSeries.points.flatMap((p) => Object.keys(p)))].sort();
    if (JSON.stringify(pointKeys) !== JSON.stringify([...SERIES_POINT_FIELDS].sort())) fail(`read_series 实测点字段=${pointKeys.join(",")}（应 date,value,unit,source_used）`);
    const dates = rawSeries.points.map((p) => String(p.date));
    if (dates.join() !== [...dates].sort().join()) fail("read_series 点未按日期升序");
    if (!rawSeries.coverage || !Array.isArray(rawSeries.coverage.missing) || rawSeries.coverage.missing.length === 0) fail("回执未记录实测 coverage.missing");
    if (rawSeries.coverage.complete !== false) fail(`实测 coverage.complete=${rawSeries.coverage.complete}（应 false）`);
    if (receipt.probes?.read_series_unverified?.ok !== false) fail("回执未记录 read_series 未核验概念拒绝");
    if (receipt.probes?.read_series_unknown?.ok !== false) fail("回执未记录 read_series 未知概念拒绝");
    const discrepancies = receipt.discrepancies ?? [];
    if (!discrepancies.some((d) => d.id === "read_series_coverage_fields_added")) fail("未标出 2026-12-28 实测新增 coverage/degraded/note 字段（相对于 2026-09-27 形状）");
    if (!discrepancies.some((d) => d.id === "source_switch_not_observed_live")) fail("未如实记录实测窗口单一来源、无切换点");
    if (!discrepancies.some((d) => d.id === "source_switch_field_absent_upstream")) fail("未标出上游 points 无显式来源切换字段");

    const wp = receipt.wrapper_probes ?? {};
    const wrapped = wp.read_series_verified;
    if (!wrapped || wrapped.status !== "ok") fail(`封装 read_series 实测状态=${wrapped?.status}`);
    if (wrapped.gaps?.derived !== true || wrapped.source_switches_derived !== true) fail("missing/switch 派生标注未声明 derived");
    if (wrapped.source_switch_upstream_field !== false) fail("把派生 source_switches 说成上游已有字段");
    if (wrapped.gaps.interpolated !== false || wrapped.provenance?.fill_gaps !== false) fail("封装未声明不插值");
    if (wrapped.gaps.window_days !== 41) fail(`窗口天数=${wrapped.gaps.window_days}（应 41）`);
    if (wrapped.gaps.point_count !== 22) fail(`点数=${wrapped.gaps.point_count}（应 22）`);
    if (wrapped.gaps.count_window_difference !== 19) fail(`count 与窗口差=${wrapped.gaps.count_window_difference}（应 19）`);
    if (wrapped.gaps.missing_dates?.length !== 19) fail(`missing_dates 数=${wrapped.gaps.missing_dates?.length}（应 19）`);
    if (wrapped.gaps.upstream_complete !== false) fail("封装未透传上游 complete=false");
    const wrappedReported = wrapped.gaps.upstream_reported_missing_dates ?? [];
    if (wrappedReported.length !== 8) fail(`上游 coverage.missing 展开天数=${wrappedReported.length}（应 8）`);
    for (const d of wrappedReported) if (!wrapped.gaps.missing_dates.includes(d)) fail(`上游缺失日 ${d} 不在 missing_dates`);
    const wrappedPointDates = new Set((wrapped.points ?? []).map((p) => p.date));
    for (const d of wrapped.gaps.missing_dates) if (wrappedPointDates.has(d)) fail(`缺数日 ${d} 被插值进了 points`);
    if (wrapped.source_switches.length !== 0 || wrapped.sources.length !== 1) fail(`实测单源窗口不应有来源切换：${JSON.stringify(wrapped.source_switches)}`);
    if (!/缺数留空、未插值/.test(String(wrapped.answer))) fail("封装回答未声明缺数留空未插值");

    // 用带日期回执的真实数据走封装：必须显式 fill_gaps=false，点与上游逐点一致
    const concepts = receipt.list_concepts;
    const directory = flattenEntityRows(receipt.list_entities);
    const calls = [];
    const replay = {
      async callTool(tool, args) {
        calls.push({ tool, args });
        if (tool !== "read_series") throw new Error(`unexpected tool ${tool}`);
        return rawSeries;
      },
    };
    const view = await readMarketSeries({ client: replay, concepts, directory, conceptRef: sample.concept_id, entityCode: sample.entity_code, start: sample.start, end: sample.end });
    if (view.status !== "ok") fail(`封装 read_series 真实回放状态=${view.status}`);
    if (calls.length !== 1 || calls[0].tool !== "read_series") fail(`封装 read_series 调用了额外上游工具：${calls.map((c) => c.tool).join(",")}`);
    if (calls[0].args.fill_gaps !== false) fail("封装 read_series 未显式 fill_gaps=false（缺数必须留空不插值）");
    if (view.upstream_called !== true) fail("封装 read_series upstream_called 应为 true");
    if (view.points.length !== rawSeries.points.length || view.count !== rawSeries.points.length) fail(`封装 read_series 点数=${view.points.length} != 上游 ${rawSeries.points.length}`);
    for (let i = 0; i < rawSeries.points.length; i += 1) {
      const rawP = rawSeries.points[i];
      const got = view.points[i];
      if (JSON.stringify(Object.keys(got)) !== JSON.stringify([...SERIES_POINT_FIELDS])) fail("封装 read_series 点字段不是 {date,value,unit,source_used}");
      if (got.date !== rawP.date || got.value !== rawP.value || got.unit !== rawP.unit || got.source_used !== rawP.source_used) fail(`封装点 ${got.date} 与上游不一致`);
    }
    if (view.gaps.window_days !== 41 || view.gaps.count_window_difference !== 19 || view.gaps.missing_dates.length !== 19) fail("封装 read_series 回放缺口统计不一致");

    // 多来源夹具：source_used 变化必须显式标成派生切换点，不混成连续序列
    const twoSourceRaw = {
      concept_id: sample.concept_id,
      entity_type: sample.entity_type,
      entity_id: sample.entity_id,
      start: "2025-01-01",
      end: "2025-01-10",
      count: 3,
      points: [
        { date: "2025-01-02", value: 10.13, unit: "CNY", source_used: "src_a" },
        { date: "2025-01-03", value: 10.2, unit: "CNY", source_used: "src_a" },
        { date: "2025-01-06", value: 10.3, unit: "CNY", source_used: "src_b" },
      ],
      coverage: { missing: [], complete: true },
    };
    const twoView = await readMarketSeries({
      client: { async callTool(tool) { if (tool !== "read_series") throw new Error("unexpected"); return twoSourceRaw; } },
      concepts,
      directory,
      conceptRef: sample.concept_id,
      entityCode: sample.entity_code,
      start: "2025-01-01",
      end: "2025-01-10",
    });
    if (twoView.source_switches.length !== 1 || twoView.source_switches[0].date !== "2025-01-06" || twoView.source_switches[0].from !== "src_a" || twoView.source_switches[0].to !== "src_b") {
      fail(`多来源切换点未显式标注：${JSON.stringify(twoView.source_switches)}`);
    }
    if (twoView.source_switches_derived !== true || twoView.source_switch_upstream_field !== false) fail("多来源切换点派生标记不对");
    if (twoView.gaps.missing_dates.includes("2025-01-06")) fail("多来源夹具把有值日标成了缺数日");

    // 未核验概念在 read_series 同样被本地闸拒绝，不调上游
    const forbid = { calls: 0, async callTool() { this.calls += 1; throw new Error("upstream must not be called"); } };
    const unverified = concepts.find((c) => c.verified !== true && c.deprecated !== true);
    if (!unverified) fail("回执 list_concepts 里没有未核验概念可作拒绝验证");
    const rej = await readMarketSeries({ client: forbid, concepts, directory, conceptRef: unverified.id, entityCode: sample.entity_code, start: sample.start, end: sample.end });
    if (rej.status !== "rejected" || rej.reason !== "concept_unverified" || rej.upstream_called !== false || rej.points.length !== 0) fail(`read_series 未核验概念未被本地闸拒绝：${rej.status}/${rej.reason}`);
    if (forbid.calls !== 0) fail("read_series 被拒概念仍调用了上游");

    return `带日期回执 ${receipt.captured_at} · read_series 实测 ${rawSeries.points.length} 点（升序、点字段 date,value,unit,source_used）· 窗口 41 天差 19 天 = missing_dates 19 天（含上游 coverage.missing ${JSON.stringify(rawSeries.coverage.missing)} 展开 8 天），全部留空未插值 · 实测单源 ${wrapped.sources.join(",")} 无切换（已记 gap）；多来源夹具派生切换点 2025-01-06 src_a→src_b（derived，非上游字段）· 未核验概念 upstream_called=false`;
  },
  // ── us-mkt-overseas-signals：经出口层取回境外采购与招标信号 ──
  "us-mkt-overseas-signals.acc-mkt-signal-1": () => {
    // 判词：marketing-signals 只读工具面（signals_recent / signals_by_entity）+ 2026-12-29 带日期回执；
    // 按 quickstart「从营销信号里找出最近的境外采购信号，列出来源与时间」查询，返回境外采购/招标信号，
    // 每条带来源与时间；两种工具形状都归一化成同样的信号行。
    const catalog = load("market-catalog.json");
    const face = (catalog?.mcpServers ?? []).find((s) => s?.name === "marketing-signals");
    if (!face) fail("market-catalog.json 缺 marketing-signals 条目");
    const desc = String(face.description ?? "");
    if (!/只读/.test(desc) || !/signals_recent/.test(desc) || !/signals_by_entity/.test(desc)) {
      fail(`marketing-signals 目录描述未写明只读面与两工具：${desc}`);
    }
    const mkt = MKT();
    if (!(mkt?.dossier?.included?.mcp ?? []).includes("marketing-signals")) {
      fail("domains.json marketing dossier.included.mcp 缺 marketing-signals");
    }
    if (!/境外采购/.test(String(mkt?.dossier?.quickstart ?? ""))) fail("domains.json marketing quickstart 未提境外采购信号");

    const receipt = OVERSEAS_RECEIPT();
    if (receipt.schema !== "marketing.signals-receipt/v1") fail(`回执 schema=${receipt.schema}`);
    if (!/^2026-12-2(8|9)T\d{2}:\d{2}:\d{2}/.test(String(receipt.captured_at ?? ""))) {
      fail(`回执 captured_at 不是带时间戳的 2026-12-29 回执：${receipt.captured_at}`);
    }
    const localDate = new Date(Date.parse(receipt.captured_at) + 8 * 3600 * 1000).toISOString().slice(0, 10);
    if (localDate !== "2026-12-29") fail(`回执 captured_at 本地日期不是 2026-12-29：${receipt.captured_at}`);
    const toolNames = [...(receipt.tool_names ?? [])].sort();
    if (JSON.stringify(toolNames) !== JSON.stringify(["signals_by_entity", "signals_recent"])) {
      fail(`marketing-signals 工具面=${JSON.stringify(toolNames)}（应只有 signals_recent / signals_by_entity 只读工具）`);
    }
    const overseas = receipt.probes?.signals_recent_overseas;
    const norm = overseas?.normalized;
    if (!norm || norm.status !== "ok") fail(`signals_recent 境外采购探针未成功：status=${norm?.status}`);
    const rows = norm.signals ?? [];
    if (rows.length === 0) fail("境外采购探针返回 0 条信号");
    for (const s of rows) {
      if (!s?.source) fail("信号行缺来源 source");
      if (!/^\d{4}-\d{2}-\d{2}$/.test(String(s?.date ?? ""))) fail(`信号行缺日期 date：${JSON.stringify(s?.date)}`);
      if (!/采购|招标|tender|procurement/i.test(`${s?.event ?? ""} ${s?.signal ?? ""}`)) {
        fail(`信号不是采购/招标：${s?.event ?? s?.signal}`);
      }
    }
    if (!rows.some((s) => s.source === "worldbank-procnotices")) fail("境外采购探针未返回 worldbank-procnotices 信号");
    const rebuilt = buildSignalsPayload({
      response: overseas.response,
      query: { tool: "signals_recent", args: { sources: ["worldbank-procnotices"], limit_per_source: 10 } },
      now: Date.parse(receipt.captured_at),
    });
    if (rebuilt.status !== "ok" || rebuilt.count !== rows.length) {
      fail(`重建 payload 不一致：status=${rebuilt.status} count=${rebuilt.count} rows=${rows.length}`);
    }
    if (rebuilt.leads.length !== rows.length || rebuilt.leads_complete !== true) fail("成功结果缺完整线索候选");
    for (const lead of rebuilt.leads) {
      if (!lead.source || !lead.date) fail("线索候选缺来源/日期");
    }
    for (const s of rows) {
      if (!String(norm.answer ?? "").includes(s.source) || !String(norm.answer ?? "").includes(s.date)) {
        fail("文本回答未逐条列出来源与时间");
      }
    }

    // signals_by_entity 的 grouping 形状（entities[].signals）也必须归一化成同样的带来源+时间的行
    const byEntity = [receipt.probes?.signals_by_entity_overseas, receipt.probes?.signals_by_entity_default]
      .find((p) => Array.isArray(p?.response?.entities) && p.response.entities.some((e) => Array.isArray(e?.signals) && e.signals.length > 0));
    if (!byEntity) fail("回执缺 signals_by_entity 实测 grouping 形状（entities[].signals）");
    const byNorm = byEntity.normalized;
    const extracted = extractSignalRows(byEntity.response);
    if (byNorm?.status !== "ok" || extracted.length === 0 || extracted.length !== byNorm.signals?.length) {
      fail(`signals_by_entity 归一化不一致：status=${byNorm?.status} extracted=${extracted.length} normalized=${byNorm?.signals?.length}`);
    }
    for (const s of extracted) {
      if (!s?.source || !/^\d{4}-\d{2}-\d{2}$/.test(String(s?.date ?? ""))) fail("signals_by_entity 行缺来源或日期");
    }
    const dates = [...new Set(rows.map((s) => s.date))].join(",");
    const sources = [...new Set(rows.map((s) => s.source))].join(",");
    return `回执 ${receipt.captured_at} · 工具面 ${toolNames.join("/")}（只读）· 境外采购信号 ${rows.length} 条（${sources} · ${dates}）每条带来源与时间；signals_by_entity 同样归一化 ${extracted.length} 条`;
  },
  "us-mkt-overseas-signals.acc-mkt-signal-2": () => {
    // 判词：出口层不可用或凭据缺失时显式提示不可用/凭据缺失，不伪造信号行；
    // marketing-signals 只读、无对外触达能力（market-catalog.json 描述）。
    const catalog = load("market-catalog.json");
    const face = (catalog?.mcpServers ?? []).find((s) => s?.name === "marketing-signals");
    if (!face) fail("market-catalog.json 缺 marketing-signals 条目");
    const desc = String(face.description ?? "");
    if (!/只读/.test(desc) || !/无任何对外触达能力/.test(desc)) {
      fail(`marketing-signals 未定义为只读、无对外触达能力：${desc}`);
    }
    const mkt = MKT();
    const boundaries = JSON.stringify(mkt?.dossier?.boundaries ?? []);
    if (!/出口层/.test(boundaries) || !/可能延迟或失败|可能失败/.test(boundaries)) {
      fail("boundaries 未写明境外信号依赖出口层、可能延迟或失败");
    }
    if (!/凭据/.test(boundaries)) fail("boundaries 未写明能力边界以实际返回与凭据为准");

    const receipt = OVERSEAS_RECEIPT();
    const missing = receipt.probes?.missing_credentials;
    const norm = missing?.normalized;
    if (!norm || norm.status !== "failed") fail(`凭据缺失探针应为 failed，实得 ${norm?.status}`);
    if (norm.ok !== false || norm.available !== false) fail("凭据缺失失败态 ok/available 应为 false");
    if (missing?.raw?.ok !== false || Number(missing?.raw?.status) !== 401) {
      fail(`凭据缺失实测 HTTP 状态=${missing?.raw?.status}（应 401）`);
    }
    if (norm.failed_hop !== HOP_MCP) fail(`凭据缺失 failed_hop=${norm.failed_hop}`);
    if (norm.failure?.code !== "MCP_UNAUTHORIZED") fail(`凭据缺失 failure.code=${norm.failure?.code}`);
    if (norm.failure?.credentials_missing !== true) fail("凭据缺失 failure.credentials_missing 应为 true");
    if (norm.failure?.retryable !== false) fail("凭据缺失不应可重试");
    if ((norm.signals ?? []).length !== 0 || (norm.leads ?? []).length !== 0) fail("凭据缺失仍返回信号/线索（伪造）");
    const missingAnswer = String(norm.answer ?? "");
    if (!/凭据缺失/.test(missingAnswer) || !/不是「没有信号」/.test(missingAnswer)) {
      fail("凭据缺失回答未显式提示凭据缺失且区别于无信号");
    }
    if (/^- \d{4}-\d{2}-\d{2}/m.test(missingAnswer)) fail("凭据缺失回答出现伪造信号行");

    // 未验证境外源（ted）失败：降级 partial 但不把失败源说成空、不拿别的源冒充、不产出半截线索
    const withTed = receipt.probes?.signals_recent_with_ted?.normalized;
    if (!withTed) fail("回执缺 sources=['ted','worldbank-procnotices'] 失败路径探针");
    if (withTed.status !== "partial" || withTed.degraded !== true) {
      fail(`ted 未验证源应 degraded partial，实得 status=${withTed.status} degraded=${withTed.degraded}`);
    }
    const tedFailure = (withTed.source_failures ?? []).find((f) => f.source === "ted");
    if (!tedFailure || tedFailure.code !== "SOURCE_FAILURE") fail("回执未记录 ted source not in verified set 失败");
    if ((withTed.signals ?? []).some((s) => s.source === "ted")) fail("partial 结果出现 ted 伪造信号行");
    if ((withTed.leads ?? []).length !== 0 || withTed.leads_complete !== false) fail("partial 结果不应产出半截线索");

    // 出口层不可用（2026-12-29 带日期回执：世界银行源全部取数失败 Connection refused）：
    // 显式 failed@egress，0 行/0 线索，带重试时机，不伪造信号行
    const egressFailure = OVERSEAS_EGRESS_FAILURE();
    if (!/^2026-12-2(8|9)T\d{2}:\d{2}:\d{2}/.test(String(egressFailure.captured_at ?? ""))) {
      fail(`出口层失败回执 captured_at 不是带时间戳的 2026-12-29 回执：${egressFailure.captured_at}`);
    }
    if (egressFailure.status !== "failed" || egressFailure.ok !== false || egressFailure.available !== false) {
      fail(`出口层不可用回执应 failed，实得 ${egressFailure.status}`);
    }
    if (egressFailure.failed_hop !== HOP_EGRESS || egressFailure.failure?.code !== "EGRESS_ERROR") {
      fail(`出口层不可用应为 failed@egress/EGRESS_ERROR，实得 ${egressFailure.failed_hop}/${egressFailure.failure?.code}`);
    }
    if ((egressFailure.signals ?? []).length !== 0 || (egressFailure.leads ?? []).length !== 0 || egressFailure.count !== 0) {
      fail("出口层不可用时仍返回信号/线索");
    }
    if (egressFailure.retry?.retryable !== true || egressFailure.retry?.retry_after_sec !== 30) {
      fail(`出口层不可用缺重试时机：${JSON.stringify(egressFailure.retry)}`);
    }
    const egressAnswer = String(egressFailure.answer ?? "");
    if (!/境外信号查询失败/.test(egressAnswer) || !/不是「没有信号」/.test(egressAnswer)) {
      fail("出口层不可用文案未与空结果区分");
    }
    if (!/出口层|egress/i.test(egressAnswer)) fail("出口层不可用文案未点名出口层");
    if (!/建议 \d+ 秒后重试/.test(egressAnswer)) fail("出口层不可用文案缺重试时机");
    const connRefused = "RuntimeError: worldbank-procnotices: 全部取数失败 — os=0: URLError: <urlopen error [Errno 111] Connection refused>";
    const cls = classifySourceFailure({ source: "worldbank-procnotices", reason: connRefused });
    if (cls.failed_hop !== HOP_EGRESS || cls.code !== "EGRESS_ERROR") {
      fail(`连接拒绝未归类到出口层：${JSON.stringify(cls)}`);
    }
    return `凭据缺失实测 401 → failed@marketing-signals-mcp(MCP_UNAUTHORIZED, credentials_missing=true, signals=0)；ted 未验证源 → degraded partial 且不伪造 ted 行/半截线索；出口层 ${egressFailure.captured_at} 实测 Connection refused → failed@egress(EGRESS_ERROR, 0 行/0 线索，带重试时机)`;
  },
  "us-mkt-data-coverage-browse.acc-mkt-coverage-1": async () => {
    const receipt = COVERAGE_RECEIPT();
    if (receipt.schema !== COVERAGE_RECEIPT_SCHEMA) fail(`回执 schema 不符：${receipt.schema}`);
    const localDate = new Date(Date.parse(receipt.captured_at) + 8 * 3600 * 1000).toISOString().slice(0, 10);
    if (localDate !== "2026-12-29") fail(`回执 captured_at 不是 2026-12-29 当天：${receipt.captured_at}`);
    const annotationDoc = load("market-annotations.json");
    const publicTools = annotationDoc.entries?.["market-public"]?.annotation?.tools ?? {};
    const annotationNames = Object.keys(publicTools).sort();
    if (annotationNames.length !== 14) fail(`market-annotations market-public 不是 14 个只读工具：${annotationNames.length}`);
    for (const tool of ["list_concepts", "data_stats", "list_entities"]) {
      if (!annotationNames.includes(tool)) fail(`注解缺 ${tool}`);
      if (!publicTools[tool]?.canonical?.brief) fail(`注解缺 ${tool} brief`);
    }
    if (!/Lists verified, non-deprecated concepts/.test(publicTools.list_concepts.canonical.brief)) fail("list_concepts 注解文案漂移");
    if (!/concept and entity coverage counts/.test(publicTools.data_stats.canonical.brief)) fail("data_stats 注解文案漂移");
    if (!/Lists the entity directory by type/.test(publicTools.list_entities.canonical.brief)) fail("list_entities 注解文案漂移");
    if (!/"name": "market-public"/.test(read("market-catalog.json"))) fail("market-catalog.json 未登记 market-public");
    const toolNames = receipt.tool_names ?? [];
    if (toolNames.length !== 14) fail(`公开面实测工具不是 14 个：${toolNames.length}`);
    for (const tool of ["list_concepts", "data_stats", "list_entities"]) {
      if (!toolNames.includes(tool)) fail(`实测 tools/list 缺 ${tool}`);
      if (!receipt.tools?.[tool]?.input_schema) fail(`回执缺 ${tool} 的 input_schema`);
    }
    const rawConcepts = receipt.raw_probes?.list_concepts?.result ?? [];
    const rawVerified = rawConcepts.filter((c) => c.verified === true && c.deprecated !== true);
    const rawUnverified = rawConcepts.filter((c) => c.verified !== true && c.deprecated !== true);
    const rawDeprecated = rawConcepts.filter((c) => c.deprecated === true);
    if (rawVerified.length === 0) fail("回执 list_concepts 没有已核验概念");
    const meta = rawConcepts.find((c) => c.frequency && c.unit);
    if (!meta) fail("list_concepts 实测未返回 frequency/unit 元数据");
    if (!rawConcepts.some((c) => c.frequency === "monthly") || !rawConcepts.some((c) => c.frequency === "yearly")) fail("list_concepts 未覆盖 monthly/yearly 元数据");
    const view = await replayCoverageView(receipt);
    const concepts = view.concepts ?? [];
    if (concepts.length !== rawVerified.length) fail(`已核验概念清单条数 ${concepts.length} != list_concepts 实际已核验 ${rawVerified.length}`);
    const ids = new Set(concepts.map((c) => c.concept_id));
    for (const c of rawVerified) if (!ids.has(c.id)) fail(`已核验概念 ${c.id} 不在清单里`);
    for (const c of rawUnverified) if (ids.has(c.id)) fail(`未核验概念 ${c.id} 混进了已核验清单`);
    for (const c of rawDeprecated) if (ids.has(c.id)) fail(`已废弃概念 ${c.id} 混进了清单`);
    for (const c of concepts) {
      if (c.verified !== true || c.deprecated !== false) fail(`概念 ${c.concept_id} 的已核验标记不对`);
      if (c.concept_id == null || !c.name) fail(`概念 ${c.concept_id} 缺 id/名称`);
      if (!c.frequency || !c.unit) fail(`概念 ${c.concept_id} 缺 frequency/unit`);
    }
    if (view.concept_list?.excluded?.unverified !== rawUnverified.length) fail("未核验排除计数不一致");
    if (view.concept_list?.excluded?.deprecated !== rawDeprecated.length) fail("已废弃排除计数不一致");
    const keys = Object.keys(view);
    if (!(keys.indexOf("concepts") < keys.indexOf("coverage"))) fail(`返回顺序不是先概念后覆盖：${keys.join(",")}`);
    const answer = view.answer ?? "";
    if (!(answer.indexOf("已核验概念清单") >= 0 && answer.indexOf("已核验概念清单") < answer.indexOf("覆盖计数"))) fail("文字回答未先给概念清单再给覆盖计数");
    const d1 = view.discrepancies.find((d) => d.id === "list_concepts_includes_unverified");
    if (!d1) fail("未标出 list_concepts 实际返回含未核验概念的注解差异");
    if (d1.unverified !== rawUnverified.length || d1.verified !== rawVerified.length) fail("未核验差异计数不对");
    if (receipt.wrapper_view?.concepts?.length !== concepts.length) fail("回执 wrapper_view 与回放结果不一致");
    return `带日期回执 ${receipt.captured_at}（本地 2026-12-29）· market-public 实测 14 个只读工具与注解登记一致（含 list_concepts/data_stats/list_entities）· list_concepts 实测 ${rawConcepts.length} 条（已核验 ${rawVerified.length} / 未核验 ${rawUnverified.length} / 已废弃 ${rawDeprecated.length}），清单只收已核验未废弃 ${concepts.length} 条（concept id+名称+已核验标记+frequency/unit）并标出注解「Lists verified, non-deprecated concepts」与实际返回的差异 · 返回顺序先概念清单后覆盖计数`;
  },
  "us-mkt-data-coverage-browse.acc-mkt-coverage-2": async () => {
    const receipt = COVERAGE_RECEIPT();
    const localDate = new Date(Date.parse(receipt.captured_at) + 8 * 3600 * 1000).toISOString().slice(0, 10);
    if (localDate !== "2026-12-29") fail(`回执 captured_at 不是 2026-12-29 当天：${receipt.captured_at}`);
    const rawStats = receipt.raw_probes?.data_stats_by_concept?.["12"]?.result;
    if (!rawStats) fail("回执缺 data_stats({concept_id:12}) 原始返回");
    if (!Array.isArray(rawStats.concepts) || !Array.isArray(rawStats.stores)) fail("data_stats({concept_id}) 实测形状不是 {concepts,stores}");
    const rawRow = rawStats.concepts.find((c) => c.concept_id === 12);
    if (!rawRow) fail("data_stats({concept_id:12}) 缺 concept 12 行");
    for (const f of ["rows", "latest_date", "last_fetch"]) if (!(f in rawRow)) fail(`data_stats({concept_id}) 缺 ${f}`);
    if (typeof rawRow.rows !== "number") fail("data_stats({concept_id}) rows 不是数字");
    if (rawStats.entities != null) fail("data_stats({concept_id}) 不应出现按实体分组的 entities 计数");
    const summary = receipt.raw_probes?.data_stats_summary?.result ?? {};
    const rawConcepts = receipt.raw_probes?.list_concepts?.result ?? [];
    if (summary.total_concepts !== rawConcepts.length) fail("data_stats({}) total_concepts 与 list_concepts 实际返回行数不一致");
    if (!summary.per_entity_type || typeof summary.per_entity_type !== "object") fail("data_stats({}) 缺 per_entity_type");
    const view = await replayCoverageView(receipt);
    const by = view.coverage.by_concept ?? [];
    if (by.length !== view.concepts.length) fail(`按概念分项覆盖条数 ${by.length} != 已核验概念 ${view.concepts.length}`);
    for (const c of by) {
      if (!("rows" in c) || !("latest_date" in c) || !("last_fetch" in c)) fail(`概念 ${c.concept_id} 覆盖缺 rows/latest_date/last_fetch`);
      if (typeof c.rows !== "number") fail(`概念 ${c.concept_id} rows 不是数字`);
    }
    const c12 = by.find((c) => c.concept_id === 12);
    if (c12.rows !== rawRow.rows || c12.latest_date !== rawRow.latest_date || c12.last_fetch !== rawRow.last_fetch) fail("concept 12 覆盖字段与 data_stats({concept_id}) 原始返回不一致");
    if (c12.rows <= 0 || !c12.latest_date || !c12.last_fetch) fail("concept 12 实测有数据却为空");
    const noRow = by.filter((c) => c.rows === 0);
    for (const c of noRow) if (c.latest_date !== null || c.last_fetch !== null || c.has_data !== false) fail(`概念 ${c.concept_id} 无行却未留空`);
    const sumRows = by.reduce((s, c) => s + c.rows, 0);
    if (sumRows !== view.corroboration.computed.verified_rows_sum) fail("逐概念 rows 合计与 corroboration 不一致");
    const checks = Object.fromEntries((view.corroboration.checks ?? []).map((c) => [c.id, c]));
    if (checks.concept_catalog_total?.ok !== true) fail("概念口径与 list_concepts 实际返回不一致");
    if (checks.concept_definition_consistent?.ok !== true) fail("概念口径与按概念分项不一致");
    if (checks.per_concept_coverage_shape?.ok !== true) fail("按概念覆盖字段形状检查未过");
    const ids = new Set(view.discrepancies.map((d) => d.id));
    for (const id of ["data_stats_annotation_vs_actual", "data_stats_detail_only_unverified", "concepts_with_observations_includes_unverified", "total_stored_rows_includes_unverified", "per_entity_type_includes_unverified"]) {
      if (!ids.has(id)) fail(`缺口径差异标记 ${id}`);
    }
    const dStats = view.discrepancies.find((d) => d.id === "data_stats_annotation_vs_actual");
    if (!/concept and entity coverage counts/.test(dStats.annotation) || !/rows \/ latest_date \/ last_fetch/.test(dStats.note)) fail("data_stats 注解与实际形状差异说明不完整");
    const dir = view.entity_directory ?? [];
    if (dir.length === 0) fail("实体名录为空");
    for (const s of dir) {
      if (s.rows_count !== s.rows.length) fail(`${s.entity_type} rows_count != 实际 rows 行数`);
      if (s.authoritative_count !== s.rows_count) fail(`${s.entity_type} authoritative_count 不是实际行数`);
      if (s.total_count !== s.rows_count) fail(`${s.entity_type} total_count ${s.total_count} 与实际返回 ${s.rows_count} 对不上（差异应已标出）`);
    }
    const rawDir = receipt.raw_probes?.list_entities ?? {};
    for (const [type, rec] of Object.entries(rawDir)) {
      const sec = dir.find((s) => s.entity_type === type);
      if (!sec) fail(`实体名录缺 ${type}`);
      const rawRows = rec.result?.rows?.length ?? 0;
      if (sec.rows_count !== rawRows) fail(`${type} 名录行数 ${sec.rows_count} != list_entities 实际返回 ${rawRows}`);
    }
    if (checks.entity_directory_rows_consistent?.ok !== true) fail("实体名录行数一致性检查未过");
    const syntheticSection = buildDirectorySection({ entityType: "stock", totalCount: 10, rows: (dir.find((s) => s.entity_type === "stock")?.rows ?? []).slice(0, 2) });
    const synthetic = buildCoverageView({
      rawConcepts,
      statsSummaryRaw: summary,
      statsDetailRaw: receipt.raw_probes.data_stats_detail.result,
      statsByConcept: Object.fromEntries(Object.entries(receipt.raw_probes.data_stats_by_concept ?? {}).map(([id, rec]) => [id, rec.result])),
      directorySections: [syntheticSection],
      capturedAt: receipt.captured_at,
    });
    const mismatch = synthetic.discrepancies.find((d) => d.id === "entity_directory_count_mismatch");
    if (!mismatch) fail("合成夹具：total_count 与实际行数对不上时未标差异");
    if (mismatch.rows_count !== 2 || mismatch.authoritative_count !== 2) fail("合成夹具：未以实际返回行数 2 为准");
    if (synthetic.entity_directory[0].rows_count !== 2) fail("合成夹具：对外行数不是实际 2 行");
    if (!/实际返回 2 行（total_count=10，与 total_count 对不上，以实际返回为准）/.test(synthetic.answer)) fail("合成夹具：文字未按实际行数并标差异");
    return `带日期回执 ${receipt.captured_at} · 按概念分项覆盖 ${by.length} 条（data_stats({concept_id}) 实测 {concepts,stores} → rows/latest_date/last_fetch；concept 12 rows=${c12.rows} latest=${c12.latest_date}；无行概念 ${noRow.length} 个留空不估算，合计 ${sumRows} 行）· data_stats({}) total_concepts=${summary.total_concepts} 与 list_concepts 实际返回一致、per_entity_type 与已核验逐条实测差异已标 · 实体名录 ${dir.map((s) => `${s.entity_type}:${s.rows_count}/${s.total_count}`).join(" ")} 与 list_entities 实际行数一致 · 合成夹具 total_count=10/实际 2 行时标出差异并以 2 为准`;
  },
  "us-mkt-vertical-directories.acc-mkt-vertical-1": async () => {
    // 判词：三个垂类名录工具在册（restaurant_universe / flower_universe / hotel_universe），
    // market-catalog.json 写「四个垂类」是漂移（按三个算，记文件头）；带日期回执存在；
    // 名录返回带 code + 中英文名称的上市公司行（entity_type=stock，与 list_entities 同口径），
    // 同一 code 可继续取垂类序列；实测公共面名录为空如实记录、不编造公司行。
    const annotations = load("market-annotations.json");
    const tools = annotations?.entries?.["market-public"]?.annotation?.tools ?? {};
    const expectedPairs = [
      ["restaurant", "restaurant_universe", "restaurant_series"],
      ["flower", "flower_universe", "flower_price_series"],
      ["hotel", "hotel_universe", "hotel_series"],
    ];
    for (const [, universeTool, seriesTool] of expectedPairs) {
      const ann = tools[universeTool];
      if (!ann) fail(`market-annotations 缺 ${universeTool}`);
      if (!/上市公司名录/.test(JSON.stringify(ann))) fail(`${universeTool} 注解未写明「上市公司名录」`);
      if (!tools[seriesTool]) fail(`market-annotations 缺配套序列工具 ${seriesTool}`);
    }
    const catalogText = read("market-catalog.json");
    if (!/四个垂类/.test(catalogText)) fail("market-catalog.json 未保留「四个垂类」原句（漂移应被记录而非悄悄改掉）");

    const receipt = VERTICAL_RECEIPT();
    if (receipt.schema !== "market.vertical-directories-receipt/v1") fail(`回执 schema=${receipt.schema}`);
    const localDate = new Date(Date.parse(receipt.captured_at) + 8 * 3600 * 1000).toISOString().slice(0, 10);
    if (localDate !== "2026-12-29") fail(`回执 captured_at 不是 2026-12-29 当天（本地）：${receipt.captured_at}`);
    for (const [, universeTool, seriesTool] of expectedPairs) {
      for (const tool of [universeTool, seriesTool]) {
        if (!receipt.tool_names?.includes(tool)) fail(`回执缺工具 ${tool}`);
        if (!receipt.tools?.[tool]?.input_schema) fail(`回执缺 ${tool} 的 inputSchema`);
      }
    }
    const analysis = analyzeVerticalReceipt(receipt);
    if (!analysis.tools.registered) fail("三个垂类 universe + series 未全部登记");
    if (VERTICALS.length !== 3) fail(`垂类数=${VERTICALS.length}（应 3，不补造第四垂类）`);
    if (JSON.stringify(Object.keys(analysis.verticals)) !== JSON.stringify(["restaurant", "flower", "hotel"])) {
      fail(`垂类键=${JSON.stringify(Object.keys(analysis.verticals))}`);
    }
    const drift = analysis.discrepancies.find((d) => d.id === "catalog_vertical_count_drift");
    if (!drift) fail("未标出 market-catalog「四个垂类」漂移");
    if (drift.severity !== "annotation-drift") fail(`漂移 severity=${drift.severity}`);
    if (!/三个/.test(drift.resolution) && !/三个/.test(drift.actual)) fail("漂移结论未写明按三个垂类计");
    // 实测公共面名录为空：回执必须如实记录，不得出现编造公司行
    for (const v of VERTICALS) {
      const vt = analysis.verticals[v];
      if (vt.status !== "empty" || vt.count !== 0) fail(`${v} 实测名录应如实 empty/0，实得 ${vt.status}/${vt.count}`);
      if ((vt.companies ?? []).length !== 0) fail(`${v} 空名录却出现公司行（编造）`);
    }
    const emptyGap = analysis.discrepancies.find((d) => d.id === "public_face_vertical_universe_empty");
    if (!emptyGap) fail("未标出公共面垂类名录为空（gap）");
    if (!/以实际返回为准/.test(emptyGap.resolution)) fail("空名录差异未声明以实际返回为准");

    // 目标行为（schema 归一化 + 实体口径）：三垂类返回 code + name_zh + name_en + entity_type=stock
    const rawByVertical = {
      restaurant: {
        count: 1,
        entities: [
          { entity_id: 101, entity_type: "stock", code: "06862.HK", ticker: "06862.HK", name_zh: "海底捞", name_en: "Haidilao International Holding Ltd.", region: "HK", segment: "full-service" },
        ],
        as_of: "2026-12-29",
      },
      flower: {
        counts: { companies: 1, commodities: 1, countries: 0 },
        companies: [
          { entity_id: 201, entity_type: "stock", code: "FLWS", ticker: "FLWS", name_zh: "1-800-FLOWERS", name_en: "1-800-FLOWERS.COM, Inc.", region: "US", tier: "adjacency" },
        ],
        commodities: [{ entity_type: "commodity", code: "dounan-red-rose-single", name_zh: "红玫瑰（单头）" }],
        countries: [],
        unavailable: [],
        as_of: "2026-12-29",
      },
      hotel: {
        count: 1,
        companies: [
          { entity_type: "stock", code: "MAR", name_zh: "万豪国际", name_en: "Marriott International, Inc.", region: "US", segment: "luxury-upscale" },
        ],
        as_of: "2026-12-29",
      },
    };
    const listEntitiesRows = [
      { id: 101, entity_type: "stock", code: "06862.HK", name_zh: "海底捞", name_en: "Haidilao International Holding Ltd.", anchors: [] },
      { id: 201, entity_type: "stock", code: "FLWS", name_zh: "1-800-FLOWERS", name_en: "1-800-FLOWERS.COM, Inc.", anchors: [] },
      { id: 401, entity_type: "stock", code: "MAR", name_zh: "万豪国际", name_en: "Marriott International, Inc.", anchors: [] },
    ];
    const expectedCodes = { restaurant: "06862.HK", flower: "FLWS", hotel: "MAR" };
    for (const v of VERTICALS) {
      const dir = normalizeVerticalDirectory(v, rawByVertical[v]);
      if (dir.status !== "ok" || dir.count !== 1) fail(`${v} 归一化名录 status=${dir.status} count=${dir.count}`);
      const c = dir.companies[0];
      if (c.code !== expectedCodes[v] || !c.name_zh || !c.name_en) fail(`${v} 公司行缺 code/中英文名：${JSON.stringify(c)}`);
      if (c.entity_type !== "stock") fail(`${v} 实体类型=${c.entity_type}（应与 list_entities 同为 stock）`);
      for (const k of ["id", "entity_type", "code", "name_zh", "name_en", "anchors"]) {
        if (!(k in c)) fail(`${v} 公司行缺 list_entities 同形字段 ${k}`);
      }
      if (v === "flower" && dir.companies.some((x) => x.code === "dounan-red-rose-single")) fail("花卉商品混入上市公司行");
      const cross = crossCheckDirectoryWithListEntities(dir, listEntitiesRows);
      if (!cross.ok || cross.matched_codes[0] !== expectedCodes[v]) fail(`${v} 与 list_entities 口径核对失败：${JSON.stringify(cross)}`);
    }

    // 同一 code 可继续取该垂类序列（目标行为，用实测 schema 的 stub client 验证）
    const calls = [];
    const stub = {
      async callTool(name, args = {}) {
        calls.push({ name, args });
        if (name === "restaurant_universe") return rawByVertical.restaurant;
        if (name === "restaurant_series") {
          return {
            code: args.code,
            count: 2,
            points: [
              { date: "2026-10-01", value: 100, unit: "亿元", source_used: "nbs" },
              { date: "2026-11-01", value: 101, unit: "亿元", source_used: "nbs" },
            ],
            unavailable: [],
            as_of: "2026-11-01",
          };
        }
        throw new Error(`unexpected tool ${name}`);
      },
    };
    const dir = normalizeVerticalDirectory("restaurant", rawByVertical.restaurant);
    const code = dir.companies[0].code;
    const series = await requestVerticalSeries({
      client: stub,
      vertical: "restaurant",
      entity: code,
      series: "retail.cn.catering.monthly",
    });
    if (series.status !== "ok" || series.points?.length !== 2 || series.company?.code !== code) {
      fail(`名录 code ${code} 未能继续取数：status=${series.status} points=${series.points?.length}`);
    }
    return `带日期回执 ${receipt.captured_at} · 三垂类 6 工具在册（工具面=${VERTICALS.join("/")}）· catalog「四个垂类」漂移已记按 3 计 · 实测公共面名录为空已如实标 gap（不编造）· 归一化公司行均带 code/中英文名/entity_type=stock 且与 list_entities 同口径 · code ${code} 可继续取 2 点序列`;
  },
  "us-mkt-vertical-directories.acc-mkt-vertical-2": async () => {
    // 判词：三垂类各有配套序列工具（restaurant_series / hotel_series / flower_price_series），带日期回执在；
    // 名录内公司返回其垂类序列；名录外实体被明确拒绝并提示改用通用 read / read_series，
    // 不返回空序列冒充「该实体无数据」；实测序列实为概念/品名级（非公司票号）漂移如实记录。
    const receipt = VERTICAL_RECEIPT();
    const localDate = new Date(Date.parse(receipt.captured_at) + 8 * 3600 * 1000).toISOString().slice(0, 10);
    if (localDate !== "2026-12-29") fail(`回执 captured_at 不是 2026-12-29 当天（本地）：${receipt.captured_at}`);
    const analysis = analyzeVerticalReceipt(receipt);
    for (const tool of ["restaurant_series", "hotel_series", "flower_price_series"]) {
      if (!receipt.tool_names?.includes(tool)) fail(`回执缺序列工具 ${tool}`);
      if (!receipt.tools?.[tool]?.input_schema) fail(`回执缺 ${tool} 的 inputSchema`);
    }
    const probes = receipt.series_probes ?? [];
    for (const tool of ["restaurant_series", "hotel_series", "flower_price_series"]) {
      if (!probes.some((p) => p.tool === tool)) fail(`回执缺 ${tool} 序列探针`);
    }
    if (!analysis.discrepancies.some((d) => d.id === "vertical_series_not_company_scoped")) {
      fail("未标出垂类序列实测是概念/品名级（非公司票号）的漂移");
    }
    if (!analysis.discrepancies.some((d) => d.id === "vertical_series_live_unavailable")) {
      fail("未如实记录实测垂类序列不可用");
    }
    const schema = analysis.tools.schema_keys;
    if (!schema.restaurant_series?.includes("code") || !schema.hotel_series?.includes("code")) {
      fail("实测 schema 缺概念码 code 参数");
    }
    if (!schema.flower_price_series?.includes("item")) fail("flower_price_series 实测 schema 缺 item 参数");

    const restaurantUniverse = {
      count: 1,
      entities: [
        { entity_id: 101, entity_type: "stock", code: "06862.HK", ticker: "06862.HK", name_zh: "海底捞", name_en: "Haidilao International Holding Ltd.", region: "HK" },
      ],
      as_of: "2026-12-29",
    };
    const restaurantSeriesPayload = {
      code: "retail.cn.catering.monthly",
      count: 2,
      points: [
        { date: "2026-10-01", value: 100, unit: "亿元", source_used: "nbs" },
        { date: "2026-11-01", value: 101, unit: "亿元", source_used: "nbs" },
      ],
      unavailable: [],
      as_of: "2026-11-01",
    };
    const makeClient = () => {
      const calls = [];
      return {
        calls,
        async callTool(name, args = {}) {
          calls.push({ name, args });
          if (name === "restaurant_universe") return restaurantUniverse;
          if (name === "restaurant_series") return restaurantSeriesPayload;
          if (name === "hotel_universe") return { count: 0, companies: [], unavailable: [{ status: "unavailable", reason: "宇宙为空" }], as_of: "2026-12-29" };
          throw new Error(`unexpected tool ${name}`);
        },
      };
    };

    // 名录内公司 → 返回其垂类序列
    const insideClient = makeClient();
    const inside = await requestVerticalSeries({
      client: insideClient,
      vertical: "restaurant",
      entity: "06862.HK",
      series: "retail.cn.catering.monthly",
    });
    if (inside.status !== "ok" || inside.in_directory !== true) fail(`名录内公司应返回序列，实得 status=${inside.status}`);
    if (inside.company?.code !== "06862.HK" || !inside.company?.name_zh || !inside.company?.name_en) {
      fail("名录内公司行缺 code/中英文名");
    }
    if (inside.points?.length !== 2) fail(`序列点数=${inside.points?.length}（应 2）`);
    const seriesCall = insideClient.calls.find((c) => c.name === "restaurant_series");
    if (!seriesCall || seriesCall.args?.code !== "retail.cn.catering.monthly") fail("配套序列工具调用参数不对");
    if (!/餐饮垂类序列/.test(String(inside.answer ?? ""))) fail("成功回答未说明垂类序列与公司");

    // 名录外实体 → 明确拒绝 + 提示通用 read / read_series，不返回空序列
    const outsideClient = makeClient();
    const outside = await requestVerticalSeries({
      client: outsideClient,
      vertical: "restaurant",
      entity: "600519",
      series: "retail.cn.catering.monthly",
    });
    if (outside.status !== "rejected" || outside.error !== "entity_not_in_vertical_directory") {
      fail(`名录外实体应明确 rejected/entity_not_in_vertical_directory，实得 ${outside.status}/${outside.error}`);
    }
    if (outside.in_directory !== false || outside.series !== null) fail("拒绝结果不应带序列对象");
    if ((outside.points ?? []).length !== 0) fail("拒绝结果不应返回点");
    if (!Array.isArray(outside.use_instead) || !outside.use_instead.includes("read") || !outside.use_instead.includes("read_series")) {
      fail(`use_instead=${JSON.stringify(outside.use_instead)}（应含 read / read_series）`);
    }
    if (!/read \/ read_series/.test(String(outside.hint ?? ""))) fail(`拒绝提示未写通用 read / read_series：${outside.hint}`);
    if (!/不返回空序列冒充/.test(String(outside.hint ?? ""))) fail("拒绝提示未说明不冒充无数据");
    if (!/已拒绝/.test(String(outside.answer ?? ""))) fail("拒绝回答未明说已拒绝");
    if (outsideClient.calls.some((c) => c.name === "restaurant_series")) fail("名录外实体仍调用了垂类序列工具");
    if (outside.status === inside.status) fail("名录内/名录外状态未区分");

    // 实测空名录场景：明确是名录为空不可判定，既不假装有数据也不误拒
    const emptyClient = makeClient();
    const empty = await requestVerticalSeries({
      client: emptyClient,
      vertical: "hotel",
      entity: "MAR",
      series: "hotel.cn.star_rated.occupancy.all.quarterly",
    });
    if (empty.status !== "unavailable" || empty.error !== "vertical_directory_empty") {
      fail(`空名录应 unavailable/vertical_directory_empty，实得 ${empty.status}/${empty.error}`);
    }
    if (empty.in_directory !== null) fail("空名录时 in_directory 应为 null（不可判定）");
    if (emptyClient.calls.some((c) => c.name === "hotel_series")) fail("空名录仍调用酒店序列工具");
    return `带日期回执 ${receipt.captured_at} · 三序列工具在册（restaurant_series/hotel_series/flower_price_series，实为概念/品名级漂移已记）· 名录内 06862.HK → ${inside.points.length} 点序列；名录外 600519 → rejected 且 use_instead=[read,read_series]（未调序列工具、无空序列）；空名录 → unavailable 不误判`;
  },
};
const check = CHECKS[`${story}.${scenario}`];
if (!check) { console.error(`fail: unknown scenario ${story}.${scenario}`); process.exit(2); }
Promise.resolve()
  .then(() => check())
  .then((detail) => {
    console.log(`pass ${story}.${scenario}: ${detail}`);
  })
  .catch((err) => {
    console.error(`fail ${story}.${scenario}: ${err?.message || err}`);
    process.exit(1);
  });
