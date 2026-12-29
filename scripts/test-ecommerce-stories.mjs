#!/usr/bin/env node
// lane-skip: parameterized probe — requires --story/--scenario（无参被单元分片收集不算失败）
// ecommerce 故事场景判据（openspec: ecommerce-story-evidence）。
// 每个场景必须写成真实锚（文件/命令/结构断言）；TODO 桩一律红。
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const arg = (n) => { const i = process.argv.indexOf(`--${n}`); return i >= 0 ? process.argv[i + 1] : null; };
const story = arg("story");
const scenario = arg("scenario");
if (!story || !scenario) { console.error("usage: node scripts/test-ecommerce-stories.mjs --story <id> --scenario <id>"); process.exit(0); }
const fail = (msg) => { console.error(`fail ${story}.${scenario}: ${msg}`); process.exit(1); };
const read = (p) => readFileSync(path.join(ROOT, p), "utf8");
const load = (p) => JSON.parse(read(p));
const _grep = (pattern, files) => {
  try { return execFileSync("grep", ["-rn", "-E", pattern, ...files], { cwd: ROOT, encoding: "utf8", timeout: 20_000, stdio: ["ignore", "pipe", "ignore"] }).trim(); }
  catch (e) { return e?.status === 1 || e?.status === 2 ? "" : (() => { throw e; })(); }
};
void existsSync; void read;

const DOM = () => { try { return load("web/public/domains.json"); } catch { fail("domains.json 读不出"); } };
const EC = () => { const e = (DOM().domains ?? []).find((x) => x?.id === "ecommerce"); if (!e) fail("domains.json 缺 ecommerce 条目"); return e; };
const expectedZh = () => { const e = EC().demo?.expected ?? {}; return String(e.zh ?? JSON.stringify(e)); };

// ── 真跑兄弟仓 fd-erp-vertical-api 店面实现（us-ec-catalog-freshness / truthful）──
// 目录读面新鲜度与库存忠实度的实现在兄弟仓（fd_erp_vertical_api/storefront.py）。判据不读
// 静态文本、不猜：直接跑它自己的 pytest 场景用例（TestClient 真走 HTTP 路由）。
const ERP_API_TEST_NAMES = {
  "acc-ec-6": "test_sku_lookup_by_id_matches_catalog",
  "acc-ec-7": "test_sku_lookup_missing_returns_not_found",
  "acc-ec-5": "test_catalog_price_and_stock_match_ledger_side_readings",
  "acc-ec-10": "test_order_returns_payment_guidance_channel_and_amount",
  "acc-ec-11": "test_payment_guidance_funds_destination_is_merchant_account_not_platform",
  "acc-ec-12": "test_catalog_stock_cleared_shows_out_of_stock",
  "acc-ec-13": "test_catalog_stock_ledger_unreadable_returns_error",
  "acc-ec-14": "test_catalog_freshness_fields_and_stale_annotation",
  "acc-ec-15": "test_catalog_price_update_reflects_in_read_and_data_as_of",
  "acc-ec-16": "test_catalog_price_range_filter_matches_full_filter",
  "acc-ec-17": "test_catalog_no_match_returns_empty_with_explicit_no_match",
  "acc-ec-to-1": "test_onboard_tenant_with_initial_products_immediately_readable",
  "acc-ec-to-2": "test_onboarded_tenant_empty_catalog_returns_explicit_empty",
};

function erpVerticalApiRoot() {
  const roots = [
    process.env.FD_ERP_VERTICAL_API_ROOT,
    path.join(os.homedir(), "finddata", "fd-erp-vertical-api"),
    path.join(ROOT, "..", "fd-erp-vertical-api"),
    path.join(ROOT, "..", "..", "fd-erp-vertical-api"),
  ].filter(Boolean);
  for (const root of roots) {
    if (existsSync(path.join(root, "fd_erp_vertical_api", "storefront.py"))
      && existsSync(path.join(root, "tests", "test_storefront_public.py"))) {
      return path.resolve(root);
    }
  }
  fail(`未找到兄弟仓 fd-erp-vertical-api（可设 FD_ERP_VERTICAL_API_ROOT；尝试过：${roots.join(", ")}）`);
}

function erpVerticalApiPython(repo) {
  const candidates = [
    process.env.FD_ERP_VERTICAL_API_PYTHON,
    path.join(repo, ".venv", "bin", "python"),
    path.join(repo, ".venv", "bin", "python3"),
    "python3",
  ].filter(Boolean);
  const tried = [];
  for (const py of candidates) {
    if (py.includes(path.sep) && !existsSync(py)) continue;
    const probe = spawnSync(py, ["-c", "import fastapi, pytest; print('ok')"], {
      cwd: repo, encoding: "utf8", timeout: 30_000,
    });
    if (probe.status === 0) return py;
    tried.push(`${py}: ${String(probe.stderr ?? probe.stdout ?? probe.error?.message ?? "").trim().slice(0, 120)}`);
  }
  fail(`找不到能跑 fd-erp-vertical-api 店面测试的 Python（可设 FD_ERP_VERTICAL_API_PYTHON；${tried.join(" | ") || "无候选"}）`);
}

function runStorefrontScenario(scenario) {
  const testName = ERP_API_TEST_NAMES[scenario];
  if (!testName) fail(`未知场景 ${scenario}`);
  const repo = erpVerticalApiRoot();
  const python = erpVerticalApiPython(repo);
  const nodeId = `tests/test_storefront_public.py::${testName}`;
  const res = spawnSync(
    python,
    ["-m", "pytest", nodeId, "-q", "-p", "no:cacheprovider"],
    {
      cwd: repo,
      encoding: "utf8",
      timeout: 120_000,
      maxBuffer: 8 * 1024 * 1024,
      env: { ...process.env, PYTHONPATH: repo, PYTHONDONTWRITEBYTECODE: "1" },
    },
  );
  const out = `${res.stdout ?? ""}
${res.stderr ?? ""}`;
  if (res.error) fail(`无法运行 fd-erp-vertical-api pytest：${res.error.message}`);
  if (res.status !== 0) fail(`fd-erp-vertical-api 店面场景测试 ${testName} 未通过（exit ${res.status}）：${out.trim().slice(-600)}`);
  if (!/1 passed/.test(out)) fail(`fd-erp-vertical-api 店面场景测试 ${testName} 期望 1 passed，实际：${out.trim().slice(-400)}`);
  return `真跑 fd-erp-vertical-api ${testName} → 1 passed`;
}

const CHECKS = {
  "us-ec-anonymous-catalog.acc-ec-1": () => {
    const s = expectedZh();
    for (const sku of ["SKU-DEMO-001", "SKU-DEMO-002", "SKU-DEMO-003"]) if (!s.includes(sku)) fail(`demo.expected 缺 ${sku}（匿名目录形态的可判对象不在）`);
    if (!/"rows_returned":3/.test(s)) fail("demo.expected 缺 rows_returned:3");
    return "3 个真实 SKU + rows_returned 在 demo.expected";
  },
  "us-ec-anonymous-catalog.acc-ec-2": () => {
    const s = expectedZh();
    if (!/"unit_price"/.test(s)) fail("缺 unit_price 字段");
    if (!/"currency":"CNY"/.test(s)) fail("缺 currency");
    return "价格与币种字段在（SKU 可点名）";
  },
  "us-ec-tenant-isolation.acc-ec-3": () => {
    const ev = (EC().solves ?? [])[1]?.evidence_zh ?? "";
    if (!/shop\/<tenant>|租户/.test(ev)) fail("solves[1] 无租户路径隔离证据");
    return "租户路径隔离证据在 solves[1]";
  },
  "us-ec-tenant-isolation.acc-ec-4": () => {
    const ev = (EC().solves ?? [])[1]?.evidence_zh ?? "";
    if (!/401/.test(ev)) fail("solves[1] 无 401 正确形态声明");
    return "401 正确形态声明在";
  },
  "us-ec-quickstart-answerable.acc-ec-8": () => {
    const s = expectedZh();
    if (!/SKU-DEMO-00[123]/.test(s)) fail("quickstart 的 SKU 形态不可判");
    if (!/"ok":true/.test(s)) fail("缺 ok:true 形态");
    return "quickstart 返回形态（ok + SKU + 数值）在 demo.expected";
  },
  "us-ec-quickstart-answerable.acc-ec-9": () => {
    // 判词：明确报错并指出哪一跳失败——solves[1] 的 401 实测是这条的唯一在册实例
    // （无租户上下文头回 401 属正确形态，即失败一跳被点名）。
    const ev = (EC().solves ?? [])[1]?.evidence_zh ?? "";
    if (!/401/.test(ev)) fail("solves[1] 无 401 点名（一跳失败的实例锚不在）");
    return "401 一跳失败实例在 solves[1]（错误路径的可判对象）";
  },
  // ── us-ec-sku-lookup-by-id：按 SKU 号精确取回单品，不拉全目录 ──
  "us-ec-sku-lookup-by-id.acc-ec-6": () => runStorefrontScenario("acc-ec-6"),
  "us-ec-sku-lookup-by-id.acc-ec-7": () => runStorefrontScenario("acc-ec-7"),
  // ── us-ec-catalog-freshness：目录读数带生成时点与数据时点，过旧显式标注 ──
  "us-ec-catalog-freshness.acc-ec-14": () => runStorefrontScenario("acc-ec-14"),
  "us-ec-catalog-freshness.acc-ec-15": () => runStorefrontScenario("acc-ec-15"),
  // ── us-ec-payment-guidance：下单回执带付款指引（通道+金额），资金不进店面 ──
  "us-ec-payment-guidance.acc-ec-10": () => runStorefrontScenario("acc-ec-10"),
  "us-ec-payment-guidance.acc-ec-11": () => {
    const tested = runStorefrontScenario("acc-ec-11");
    const receiptRel = "receipts/demo-order-payment-guidance-2026-12-28.json";
    const activeReceipt = `openspec/changes/ecommerce-payment-guidance/${receiptRel}`;
    const archivedReceipts = (() => {
      try {
        return readdirSync(path.join(ROOT, "openspec", "changes", "archive"))
          .filter((n) => n.endsWith("-ecommerce-payment-guidance"))
          .map((n) => `openspec/changes/archive/${n}/${receiptRel}`);
      } catch { return []; }
    })();
    const receiptPath = [activeReceipt, ...archivedReceipts].find((p) => existsSync(path.join(ROOT, p))) ?? activeReceipt;
    let r;
    try { r = load(receiptPath); } catch { fail(`带日期的下单回执读不出：${receiptPath}`); }
    if (r?.story !== "us-ec-payment-guidance") fail("回执 story 不符");
    if (r?.receipt_date !== "2026-12-28" || !/^2026-12-2/.test(String(r?.captured_at ?? ""))) fail("回执缺日期");
    const g = r?.response?.data?.payment_guidance ?? {};
    const fc = r?.funds_check ?? {};
    if (g.status !== "ready") fail("回执付款指引未 ready");
    if (!g.channel || !g.amount || !g.payee) fail("回执付款指引缺通道/金额/收款人");
    if (g.funds_destination !== "merchant_declared_account") fail("资金去向不是商户声明账户");
    if (g.funds_flow !== "merchant_direct" || g.platform_handles_funds !== false) fail("资金流不是直达商户/平台声明经手资金");
    if (fc.guidance_payee_matches_tenant_declared !== true) fail("回执收款人≠租户声明的商户账户");
    if (fc.payment_received_written_by_order !== false || r?.payment_received_events !== 0) fail("下单即写到账事实（店面经手资金）");
    if (r?.merchant_payment_without_token_status !== 401) fail("无商家令牌可登记到账（店面可截留资金）");
    return `${tested}；回执 ${receiptPath}（receipt_date=${r.receipt_date}）payee=商户声明账户、platform_handles_funds=false`;
  },
  // ── us-ec-catalog-truthful：目录读数忠实于库存，缺货即显示缺货 ──
  "us-ec-catalog-truthful.acc-ec-12": () => runStorefrontScenario("acc-ec-12"),
  "us-ec-catalog-truthful.acc-ec-13": () => runStorefrontScenario("acc-ec-13"),
  // ── us-ec-stock-price-same-source：目录价格与库存同源于库存/账本侧读数，带日期对照回执 ──
  "us-ec-stock-price-same-source.acc-ec-5": () => {
    const tested = runStorefrontScenario("acc-ec-5");
    const receiptRel = "receipts/catalog-ledger-same-source-2026-12-29.json";
    const activeReceipt = `openspec/changes/ecommerce-stock-price-same-source/${receiptRel}`;
    const archivedReceipts = (() => {
      try {
        return readdirSync(path.join(ROOT, "openspec", "changes", "archive"))
          .filter((n) => n.endsWith("-ecommerce-stock-price-same-source"))
          .map((n) => `openspec/changes/archive/${n}/${receiptRel}`);
      } catch { return []; }
    })();
    const receiptPath = [activeReceipt, ...archivedReceipts].find((p) => existsSync(path.join(ROOT, p))) ?? activeReceipt;
    let r;
    try { r = load(receiptPath); } catch { fail(`带日期的同源对照回执读不出：${receiptPath}`); }
    if (r?.story !== "us-ec-stock-price-same-source") fail("回执 story 不符");
    if (r?.receipt_date !== "2026-12-29" || !/^2026-12-29/.test(String(r?.captured_at ?? ""))) fail("回执缺日期");
    const comparisons = Array.isArray(r?.comparisons) ? r.comparisons : [];
    if (comparisons.length < 3) fail("回执同源对照 SKU 数不足（期望 ≥3 个真实 SKU）");
    for (const c of comparisons) {
      if (c?.price_match !== true || c?.stock_match !== true || c?.matches !== true) fail(`SKU ${c?.sku} 价格/库存两侧不一致`);
      if (String(c?.catalog?.unit_price) !== String(c?.ledger_side?.unit_price)) fail(`SKU ${c.sku} 价格两侧数值不等`);
      if (c?.catalog?.stock !== c?.ledger_side?.stock_from_merchant_api) fail(`SKU ${c.sku} 库存与商家库存 API 不等`);
      if (c?.catalog?.stock !== c?.ledger_side?.stock_from_ledger_file) fail(`SKU ${c.sku} 库存与落盘库存账本不等`);
      if (c?.detail?.matches_catalog !== true) fail(`SKU ${c.sku} 单品读面与目录列表不一致`);
    }
    if (r?.all_match !== true) fail("回执 all_match 非 true");
    const post = r?.post_ledger_update ?? {};
    if (post.matches !== true || post.price_match !== true || post.stock_match !== true || post.changed_from_before !== true) fail("回执账本侧更新后对照未通过（可能是缓存副本）");
    return `${tested}；回执 ${receiptPath}（receipt_date=${r.receipt_date}，${comparisons.length} SKU 价格/库存与账本侧一致）`;
  },
  // ── us-ec-search-filter：按关键词与价格区间过滤目录 ──
  "us-ec-search-filter.acc-ec-16": () => runStorefrontScenario("acc-ec-16"),
  "us-ec-search-filter.acc-ec-17": () => runStorefrontScenario("acc-ec-17"),
  // ── us-ec-tenant-onboarding：新租户开通店面路径，目录立即可读 ──
  "us-ec-tenant-onboarding.acc-ec-to-1": () => runStorefrontScenario("acc-ec-to-1"),
  "us-ec-tenant-onboarding.acc-ec-to-2": () => runStorefrontScenario("acc-ec-to-2"),
};
const check = CHECKS[`${story}.${scenario}`];
if (!check) { console.error(`fail: unknown scenario ${story}.${scenario}`); process.exit(2); }
console.log(`pass ${story}.${scenario}: ${check()}`);
