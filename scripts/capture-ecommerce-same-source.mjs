#!/usr/bin/env node
// Capture a dated same-source comparison receipt for product-blueprints/ecommerce.yaml
// story `us-ec-stock-price-same-source` (acc-ec-5).
//
// Runs the real storefront implementation in the sibling checkout
// `fd-erp-vertical-api` (FastAPI app via its TestClient → real HTTP routes,
// real JSONL/driver ledgers in a temp data_dir, seeded demo SKU-DEMO-001/002/003),
// reads the anonymous catalog API (list + per-SKU detail) and the ledger-side
// readings (merchant stock API + raw stock-<tenant>.json; retail pricing rule
// ledger via PricingRuleBook.resolve_retail_price/confirmed_rules + raw
// pricing-rules-<tenant>.jsonl), and records per-SKU price/stock equality.
// Then mutates the ledger side (price rule supersede+confirm, stock PUT) and
// re-reads the catalog to prove the values are live, not a cached copy.
//
// The receipt is a LOCAL run receipt (not production data): it is labelled
// honestly in `environment` and only asserts what the API / ledger files return.
//
// Usage: node scripts/capture-ecommerce-same-source.mjs
// Exit: 0=captured | 2=sibling repo/python unavailable or capture invalid
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const RECEIPT_REL = "receipts/catalog-ledger-same-source-2026-12-29.json";
const ACTIVE_RECEIPT_PATH = path.join(ROOT, "openspec/changes/ecommerce-stock-price-same-source", RECEIPT_REL);
// 归档后回执在 openspec/changes/archive/<date>-ecommerce-stock-price-same-source/；优先写回既有位置。
const RECEIPT_PATH = (() => {
  if (existsSync(ACTIVE_RECEIPT_PATH)) return ACTIVE_RECEIPT_PATH;
  try {
    const dir = readdirSync(path.join(ROOT, "openspec/changes/archive"))
      .find((n) => n.endsWith("-ecommerce-stock-price-same-source"));
    if (dir) return path.join(ROOT, "openspec/changes/archive", dir, RECEIPT_REL);
  } catch { /* archive dir not present yet */ }
  return ACTIVE_RECEIPT_PATH;
})();

function fail(code, msg) {
  console.error(`capture-ecommerce-same-source: ${code}: ${msg}`);
  process.exit(2);
}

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
  fail("NO_SIBLING_REPO", `未找到兄弟仓 fd-erp-vertical-api（尝试过：${roots.join(", ")}）`);
}

function erpVerticalApiPython(repo) {
  const candidates = [
    process.env.FD_ERP_VERTICAL_API_PYTHON,
    path.join(repo, ".venv", "bin", "python"),
    path.join(repo, ".venv", "bin", "python3"),
    "python3",
  ].filter(Boolean);
  for (const py of candidates) {
    if (py.includes(path.sep) && !existsSync(py)) continue;
    const probe = spawnSync(py, ["-c", "import fastapi, pytest; print('ok')"], {
      cwd: repo, encoding: "utf8", timeout: 30_000,
    });
    if (probe.status === 0) return py;
  }
  fail("NO_PYTHON", "找不到能跑 fd-erp-vertical-api 店面实现的 Python（可设 FD_ERP_VERTICAL_API_PYTHON）");
}

const PY = String.raw`
import json, os, tempfile
from datetime import date, datetime, timedelta, timezone
from decimal import Decimal
from fastapi.testclient import TestClient
from fd_erp_vertical_api.app import create_app
from fd_erp_vertical_api.cart import CartStore
from fd_erp_vertical_api.config import Settings

tenant = "api_e2e"
channel = "retail-online"
merchant_token = "capture-merchant-token"
merchant_h = {"X-ERP-Merchant-Token": merchant_token, "X-ERP-Tenant": tenant}
skus = ["SKU-DEMO-001", "SKU-DEMO-002", "SKU-DEMO-003"]

def rule(product, price, channel_scope="*"):
    return {"layer": "retail",
            "scope": {"product_code": product, "channel_id": channel_scope},
            "price": price, "valid_from": "2026-01-01", "valid_to": "2099-12-31",
            "rate_source": "retail/price-list/v1"}

with tempfile.TemporaryDirectory() as td:
    settings = Settings(tenant_id=tenant, data_dir=os.path.join(td, "data"),
                        retail_channel=channel,
                        merchant_token=merchant_token)
    client = TestClient(create_app(settings, cart_store=CartStore()))
    master = client.app.state.drivers.master
    pricing = client.app.state.drivers.pricing

    def add_sku(code, name, price, category="饮料"):
        req = master.create_entity("product", {
            "code": code, "name": name, "category": category, "base_price": "10",
            "units": [{"unit": "件", "kind": "base", "rate": "1"}]})
        master.confirm_request(req["request_id"])
        pool = master.create_entity("product_pool", {
            "name": "同源对照池-" + code, "visibility": "authorized",
            "org_path": "/零售", "product_codes": [code]})
        master.confirm_request(pool["request_id"])
        master.confirm_request(
            master.authorize_pool(pool["entity_id"], channels=[channel])["request_id"])
        pricing.confirm_rule(pricing.add_rule(rule(code, price))["request_id"])

    add_sku("SKU-DEMO-001", "矿泉水 550ml", "128")
    add_sku("SKU-DEMO-002", "苏打水 380ml", "66")
    add_sku("SKU-DEMO-003", "纸杯 200 只", "299", category="耗材")
    stock_put = client.put(f"/shop/{tenant}/merchant/stock", headers=merchant_h,
                           json={"items": [{"code": "SKU-DEMO-001", "qty": 12},
                                           {"code": "SKU-DEMO-002", "qty": 0},
                                           {"code": "SKU-DEMO-003", "qty": 5}]})
    assert stock_put.status_code == 200, stock_put.text

    today = date.today().isoformat()

    def ledger_side():
        stock_resp = client.get(f"/shop/{tenant}/merchant/stock", headers=merchant_h)
        stock_api = stock_resp.json()["data"]["stock"]
        stock_file = json.loads(
            (settings.data_path() / f"stock-{tenant}.json").read_text(encoding="utf-8"))
        file_rules = {}
        for line in (settings.data_path() / f"pricing-rules-{tenant}.jsonl").read_text(
                encoding="utf-8").splitlines():
            if not line.strip():
                continue
            ev = json.loads(line)
            if ev.get("event") == "add_rule" and ev.get("status") == "confirmed":
                file_rules[ev["rule"]["scope"].get("product_code")] = {
                    "rule_id": ev.get("rule_id"),
                    "price": ev["rule"].get("price"),
                    "rate_source": ev["rule"].get("rate_source"),
                }
        prices = {}
        for sku in skus:
            rp = pricing.resolve_retail_price(tenant, channel, sku, today)
            chain0 = (rp.get("rule_chain") or [{}])[0]
            prices[sku] = {
                "sellable": rp.get("sellable"),
                "unit_price": rp.get("unit_price"),
                "currency": rp.get("currency"),
                "price_source": chain0.get("rate_source"),
                "rule_id": chain0.get("rule_id"),
                "ledger_file_rule": file_rules.get(sku),
            }
        return {"stock_api_status": stock_resp.status_code,
                "stock_api": stock_api, "stock_file": stock_file, "prices": prices}

    listing = client.get(f"/shop/{tenant}/products", headers={})
    listing_body = listing.json()
    by_id = {c["productId"]: c for c in listing_body.get("data", [])}
    ledger = ledger_side()

    comparisons = []
    for sku in skus:
        item = by_id.get(sku, {})
        detail = client.get(f"/shop/{tenant}/products/{sku}", headers={})
        card = detail.json().get("data", {}) if detail.status_code == 200 else {}
        lp = ledger["prices"][sku]
        file_rule = lp.get("ledger_file_rule") or {}
        try:
            file_price_match = (
                Decimal(str(file_rule.get("price"))) == Decimal(str(lp.get("unit_price"))))
        except Exception:
            file_price_match = False
        price_match = (
            str(item.get("unit_price")) == str(lp.get("unit_price"))
            and item.get("currency") == lp.get("currency")
            and item.get("price_source") == lp.get("price_source")
            and file_price_match
            and file_rule.get("rate_source") == lp.get("price_source"))
        stock_match = (
            item.get("stock") == ledger["stock_api"].get(sku)
            and item.get("stock") == ledger["stock_file"].get(sku))
        detail_match = (
            detail.status_code == 200
            and card.get("unit_price") == item.get("unit_price")
            and card.get("currency") == item.get("currency")
            and card.get("price_source") == item.get("price_source")
            and card.get("stock") == item.get("stock")
            and card.get("in_stock") == item.get("in_stock")
            and card.get("availability") == item.get("availability"))
        comparisons.append({
            "sku": sku,
            "title": item.get("title"),
            "catalog": {
                "unit_price": item.get("unit_price"),
                "currency": item.get("currency"),
                "price_source": item.get("price_source"),
                "stock": item.get("stock"),
                "in_stock": item.get("in_stock"),
                "availability": item.get("availability"),
            },
            "ledger_side": {
                "unit_price": lp.get("unit_price"),
                "currency": lp.get("currency"),
                "price_source": lp.get("price_source"),
                "stock_from_merchant_api": ledger["stock_api"].get(sku),
                "stock_from_ledger_file": ledger["stock_file"].get(sku),
                "pricing_rule_file": file_rule,
            },
            "detail": {
                "status": detail.status_code,
                "unit_price": card.get("unit_price"),
                "stock": card.get("stock"),
                "price_source": card.get("price_source"),
                "availability": card.get("availability"),
                "matches_catalog": bool(detail_match),
            },
            "price_match": bool(price_match),
            "stock_match": bool(stock_match),
            "matches": bool(price_match and stock_match and detail_match),
        })
    all_match = all(c["matches"] for c in comparisons) and len(comparisons) == len(skus)

    before = comparisons[0]["catalog"]
    old_rule = next(r for r in pricing.confirmed_rules("retail")
                    if r["scope"].get("product_code") == "SKU-DEMO-001")
    pricing.supersede(old_rule["rule_id"])
    pricing.confirm_rule(pricing.add_rule(rule("SKU-DEMO-001", "138.50", channel))["request_id"])
    stock_update = client.put(f"/shop/{tenant}/merchant/stock", headers=merchant_h,
                              json={"items": [{"code": "SKU-DEMO-001", "qty": 7}]})
    assert stock_update.status_code == 200, stock_update.text

    new_ledger = ledger_side()
    after_detail_resp = client.get(f"/shop/{tenant}/products/SKU-DEMO-001", headers={})
    after_card = after_detail_resp.json().get("data", {})
    after_list_resp = client.get(f"/shop/{tenant}/products", headers={})
    after_list = {c["productId"]: c for c in after_list_resp.json().get("data", [])}
    after_item = after_list.get("SKU-DEMO-001", {})
    new_lp = new_ledger["prices"]["SKU-DEMO-001"]
    new_stock = new_ledger["stock_api"].get("SKU-DEMO-001")
    post_price_match = (
        after_card.get("unit_price") == after_item.get("unit_price") == new_lp.get("unit_price")
        and after_card.get("price_source") == after_item.get("price_source") == new_lp.get("price_source"))
    post_stock_match = (
        after_card.get("stock") == after_item.get("stock") == new_stock
        == new_ledger["stock_file"].get("SKU-DEMO-001"))
    changed_from_before = (
        after_card.get("unit_price") != before.get("unit_price")
        and after_card.get("stock") != before.get("stock"))
    post = {
        "sku": "SKU-DEMO-001",
        "change": {
            "price_before": before.get("unit_price"),
            "price_after": new_lp.get("unit_price"),
            "stock_before": before.get("stock"),
            "stock_after": new_stock,
        },
        "detail_status": after_detail_resp.status_code,
        "catalog_detail": {
            "unit_price": after_card.get("unit_price"),
            "price_source": after_card.get("price_source"),
            "stock": after_card.get("stock"),
            "in_stock": after_card.get("in_stock"),
            "availability": after_card.get("availability"),
        },
        "catalog_list": {
            "unit_price": after_item.get("unit_price"),
            "price_source": after_item.get("price_source"),
            "stock": after_item.get("stock"),
        },
        "ledger_side": {
            "unit_price": new_lp.get("unit_price"),
            "price_source": new_lp.get("price_source"),
            "stock_from_merchant_api": new_stock,
            "stock_from_ledger_file": new_ledger["stock_file"].get("SKU-DEMO-001"),
        },
        "price_match": bool(post_price_match),
        "stock_match": bool(post_stock_match),
        "changed_from_before": bool(changed_from_before),
        "matches": bool(post_price_match and post_stock_match and changed_from_before),
    }

    now = datetime.now(timezone(timedelta(hours=8)))
    receipt = {
        "schema": "storefront-catalog-ledger-same-source-receipt/1",
        "story": "us-ec-stock-price-same-source",
        "receipt_date": now.strftime("%Y-%m-%d"),
        "captured_at": now.isoformat(timespec="seconds"),
        "environment": ("local: fd-erp-vertical-api FastAPI app via TestClient "
                        "(real HTTP routes, temp data_dir, seeded demo SKU-DEMO-001/002/003; "
                        "no production network)"),
        "sources": {
            "price_ledger": "pricing-rules-api_e2e.jsonl (PricingRuleBook.confirmed_rules('retail') + resolve_retail_price)",
            "stock_ledger": "stock-api_e2e.json (StockStore via GET /shop/api_e2e/merchant/stock + direct file read)",
        },
        "request": {"method": "GET", "path": f"/shop/{tenant}/products"},
        "catalog_status": listing.status_code,
        "catalog_summary": {
            "rows_returned": listing_body.get("rows_returned"),
            "total": listing_body.get("total"),
            "channel": listing_body.get("channel"),
            "day": listing_body.get("day"),
            "stale": listing_body.get("stale"),
            "data_as_of": listing_body.get("data_as_of"),
            "generated_at": listing_body.get("generated_at"),
        },
        "ledger_side_initial": {
            "stock_api_status": ledger["stock_api_status"],
            "merchant_stock": ledger["stock_api"],
            "stock_ledger_file": ledger["stock_file"],
            "retail_price_ledger": ledger["prices"],
        },
        "comparisons": comparisons,
        "all_match": bool(all_match),
        "post_ledger_update": post,
        "receipt_checks": {
            "skus_compared": len(comparisons),
            "all_price_match": all(c["price_match"] for c in comparisons),
            "all_stock_match": all(c["stock_match"] for c in comparisons),
            "all_detail_match": all(c["detail"]["matches_catalog"] for c in comparisons),
            "all_match": bool(all_match),
            "post_update_match": post["matches"],
        },
    }
    print("__RECEIPT_JSON_BEGIN__")
    print(json.dumps(receipt, ensure_ascii=False, indent=2))
`;

const repo = erpVerticalApiRoot();
const python = erpVerticalApiPython(repo);
const res = spawnSync(python, ["-c", PY], {
  cwd: repo,
  encoding: "utf8",
  timeout: 120_000,
  maxBuffer: 8 * 1024 * 1024,
  env: { ...process.env, PYTHONPATH: repo, PYTHONDONTWRITEBYTECODE: "1" },
});
if (res.status !== 0) {
  fail("RUN_FAILED", `同源对照采集失败（exit ${res.status}）：${`${res.stdout}\n${res.stderr}`.trim().slice(-800)}`);
}
const marker = "__RECEIPT_JSON_BEGIN__";
const markerAt = res.stdout.indexOf(marker);
if (markerAt < 0) {
  fail("NO_RECEIPT_OUTPUT", `采集输出缺回执标记：${res.stdout.slice(-400)}`);
}
let receipt;
try {
  receipt = JSON.parse(res.stdout.slice(markerAt + marker.length).trim());
} catch (err) {
  fail("BAD_JSON", `采集输出不是 JSON：${err?.message ?? err}`);
}
if (receipt.catalog_status !== 200) fail("CATALOG_FAILED", `目录读面状态 ${receipt.catalog_status}`);
if (receipt.all_match !== true) fail("PRICE_STOCK_MISMATCH", "目录与账本侧价格/库存不一致");
if (receipt.post_ledger_update?.matches !== true) fail("POST_UPDATE_MISMATCH", "账本侧更新后目录读数未同步一致");
if (receipt.receipt_date !== "2026-12-29") {
  console.error(`warning: receipt_date=${receipt.receipt_date}（probe 绑定 2026-12-29 回执）`);
}
mkdirSync(path.dirname(RECEIPT_PATH), { recursive: true });
writeFileSync(RECEIPT_PATH, `${JSON.stringify(receipt, null, 2)}\n`, "utf8");
console.log(`captured ${path.relative(ROOT, RECEIPT_PATH)} (${receipt.receipt_checks.skus_compared} SKUs, all_match=${receipt.all_match}, receipt_date=${receipt.receipt_date})`);