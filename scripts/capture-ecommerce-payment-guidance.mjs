#!/usr/bin/env node
// Capture a dated demo-order receipt for product-blueprints/ecommerce.yaml
// story `us-ec-payment-guidance` (acc-ec-10 / acc-ec-11).
//
// Runs the real storefront implementation in the sibling checkout
// `fd-erp-vertical-api` (FastAPI app via its TestClient → real HTTP routes,
// real JSONL drivers in a temp data_dir, seeded demo SKU-001), places one
// anonymous demo order (`POST /shop/api_e2e/orders`), and records the actual
// response — including `payment_guidance` (channel + amount + payee + fund
// destination) — plus the merchant-auth / no-payment-received checks.
//
// The receipt is a LOCAL run receipt (not a production money movement): it is
// labelled honestly in `environment` and only asserts what the API returns.
//
// Usage: node scripts/capture-ecommerce-payment-guidance.mjs
// Exit: 0=captured | 2=sibling repo/python unavailable
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const RECEIPT_REL = "receipts/demo-order-payment-guidance-2026-12-28.json";
const ACTIVE_RECEIPT_PATH = path.join(ROOT, "openspec/changes/ecommerce-payment-guidance", RECEIPT_REL);
const RECEIPT_PATH = (() => {
  if (existsSync(ACTIVE_RECEIPT_PATH)) return ACTIVE_RECEIPT_PATH;
  try {
    const dir = readdirSync(path.join(ROOT, "openspec/changes/archive"))
      .find((n) => n.endsWith("-ecommerce-payment-guidance"));
    if (dir) return path.join(ROOT, "openspec/changes/archive", dir, RECEIPT_REL);
  } catch { /* archive dir not present yet */ }
  return ACTIVE_RECEIPT_PATH;
})();

function fail(code, msg) {
  console.error(`capture-ecommerce-payment-guidance: ${code}: ${msg}`);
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
from datetime import datetime, timedelta, timezone
from fastapi.testclient import TestClient
from fd_erp_vertical_api.app import create_app
from fd_erp_vertical_api.cart import CartStore
from fd_erp_vertical_api.config import Settings

tenant = "api_e2e"
channel = "retail-online"
payee = "示例银行 6222-0000-1111"
settlement = "offline_transfer"

with tempfile.TemporaryDirectory() as td:
    settings = Settings(tenant_id=tenant, data_dir=os.path.join(td, "data"),
                        retail_channel=channel,
                        storefront_settlement=settlement,
                        storefront_payee=payee,
                        merchant_token="capture-merchant-token")
    client = TestClient(create_app(settings, cart_store=CartStore()))
    master = client.app.state.drivers.master
    pricing = client.app.state.drivers.pricing
    req = master.create_entity("product", {
        "code": "SKU-001", "name": "零售可售商品", "category": "饮料",
        "base_price": "10",
        "units": [{"unit": "件", "kind": "base", "rate": "1"}]})
    master.confirm_request(req["request_id"])
    pool = master.create_entity("product_pool", {
        "name": "零售渠道池", "visibility": "authorized", "org_path": "/零售",
        "product_codes": ["SKU-001"]})
    master.confirm_request(pool["request_id"])
    master.confirm_request(
        master.authorize_pool(pool["entity_id"], channels=[channel])["request_id"])
    pricing.confirm_rule(pricing.add_rule({
        "layer": "retail",
        "scope": {"product_code": "SKU-001", "channel_id": channel},
        "price": "99.00", "valid_from": "2026-01-01", "valid_to": "2099-12-31",
        "rate_source": "retail/price-list/receipt/v1"})["request_id"])

    body = {"lines": [{"productId": "SKU-001", "qty": 2}],
            "shipTo": {"name": "李四", "phone": "13900000000",
                       "address": "示例省示例市"}}
    r = client.post(f"/shop/{tenant}/orders", json=body, headers={})
    order = r.json()["data"]
    got = client.get(f"/shop/{tenant}/orders/{order['order_ref']}", headers={})
    orders = client.app.state.drivers.orders
    payment_events = [e for e in orders._events()
                      if e.get("record") == "payment_received"
                      and e.get("order_ref") == order["order_ref"]]
    denied = client.post(f"/shop/{tenant}/orders/{order['order_ref']}/payment",
                         json={"amount": "198", "proofRef": "x"}, headers={})
    now = datetime.now(timezone(timedelta(hours=8)))
    receipt_date = now.strftime("%Y-%m-%d")
    g = order["payment_guidance"]
    receipt = {
        "schema": "storefront-order-payment-guidance-receipt/1",
        "story": "us-ec-payment-guidance",
        "receipt_date": receipt_date,
        "captured_at": now.isoformat(timespec="seconds"),
        "environment": ("local: fd-erp-vertical-api FastAPI app via TestClient "
                        "(real HTTP routes, temp data_dir, seeded demo SKU-001; "
                        "no production network / no real money movement)"),
        "request": {"method": "POST", "path": f"/shop/{tenant}/orders", "body": body},
        "response_status": r.status_code,
        "response_headers": {"location": r.headers.get("location"),
                             "cache-control": r.headers.get("cache-control")},
        "response": r.json(),
        "lookup_status": got.status_code,
        "payment_received_events": len(payment_events),
        "payment_state_after_order": got.json()["data"]["payment_state"],
        "merchant_payment_without_token_status": denied.status_code,
        "funds_check": {
            "tenant_declared_settlement": settlement,
            "tenant_declared_payee": payee,
            "guidance_payee": g["payee"],
            "guidance_channel": g["channel"],
            "guidance_amount": g["amount"],
            "guidance_currency": g["currency"],
            "guidance_payee_matches_tenant_declared": g["payee"] == payee,
            "platform_handles_funds": g["platform_handles_funds"],
            "funds_flow": g["funds_flow"],
            "funds_destination": g["funds_destination"],
            "payment_received_written_by_order": len(payment_events) > 0,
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
  fail("RUN_FAILED", `下单回执采集失败（exit ${res.status}）：${`${res.stdout}\n${res.stderr}`.trim().slice(-800)}`);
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
if (receipt.response_status !== 200) fail("ORDER_FAILED", `下单回执状态 ${receipt.response_status}`);
if (receipt.receipt_date !== "2026-12-28") {
  console.error(`warning: receipt_date=${receipt.receipt_date}（probe 绑定 2026-12-28 回执）`);
}
mkdirSync(path.dirname(RECEIPT_PATH), { recursive: true });
writeFileSync(RECEIPT_PATH, `${JSON.stringify(receipt, null, 2)}\n`, "utf8");
console.log(`captured ${path.relative(ROOT, RECEIPT_PATH)} (order ${receipt.response.data.order_ref}, ${receipt.receipt_date})`);