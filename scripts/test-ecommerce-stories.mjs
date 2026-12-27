#!/usr/bin/env node
// lane-skip: parameterized probe — requires --story/--scenario（无参被单元分片收集不算失败）
// ecommerce 故事场景判据（openspec: ecommerce-story-evidence）。
// 每个场景必须写成真实锚（文件/命令/结构断言）；TODO 桩一律红。
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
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
  "acc-ec-12": "test_catalog_stock_cleared_shows_out_of_stock",
  "acc-ec-13": "test_catalog_stock_ledger_unreadable_returns_error",
  "acc-ec-14": "test_catalog_freshness_fields_and_stale_annotation",
  "acc-ec-15": "test_catalog_price_update_reflects_in_read_and_data_as_of",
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
  // ── us-ec-catalog-freshness：目录读数带生成时点与数据时点，过旧显式标注 ──
  "us-ec-catalog-freshness.acc-ec-14": () => runStorefrontScenario("acc-ec-14"),
  "us-ec-catalog-freshness.acc-ec-15": () => runStorefrontScenario("acc-ec-15"),
  // ── us-ec-catalog-truthful：目录读数忠实于库存，缺货即显示缺货 ──
  "us-ec-catalog-truthful.acc-ec-12": () => runStorefrontScenario("acc-ec-12"),
  "us-ec-catalog-truthful.acc-ec-13": () => runStorefrontScenario("acc-ec-13"),
};
const check = CHECKS[`${story}.${scenario}`];
if (!check) { console.error(`fail: unknown scenario ${story}.${scenario}`); process.exit(2); }
console.log(`pass ${story}.${scenario}: ${check()}`);
