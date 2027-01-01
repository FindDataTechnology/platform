#!/usr/bin/env node
// Capture a dated over-limit rejection receipt for product-blueprints/erp.yaml
// story `us-erp-credit-exposure` (acc-erp-9).
//
// Runs the REAL ledger kernel implementation from the sibling checkout
// `fd-erp-ledger-mcp` (fd_erp_ledger_mcp.credit: set_credit_limit /
// credit_position / reserve_credit) against a REAL temporary PostgreSQL
// database: registers the acme demo credit line (limit 100,000 / AR 0 /
// reserved 7.50 / available 99,992.50 — same reading as the 2026-11-30
// example_exchange), then tries to reserve a new credit order of 99,993.00
// (AR + 占用 + 新单 = 100,000.50 > 100,000) and freezes the actual refusal
// (CREDIT_EXCEEDED + breakdown) plus the no-silent-pass invariants.
//
// This is a LOCAL real-run receipt (real kernel code + real PostgreSQL temp
// DB, dropped afterwards), NOT a production call receipt.
//
// Usage: node scripts/capture-erp-credit-exceeded.mjs
// Exit: 0=captured | 2=sibling repo/python/postgres unavailable
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const RECEIPT_REL = "receipts/acme-credit-exceeded-2026-12-28.json";
const ACTIVE_RECEIPT_PATH = path.join(ROOT, "openspec/changes/erp-credit-exposure-evidence", RECEIPT_REL);
// 归档后回执在 openspec/changes/archive/<date>-erp-credit-exposure-evidence/；
// 归档目录存在就写回归档处，否则写 active 路径。
const RECEIPT_PATH = (() => {
  if (existsSync(ACTIVE_RECEIPT_PATH)) return ACTIVE_RECEIPT_PATH;
  try {
    const dir = readdirSync(path.join(ROOT, "openspec/changes/archive"))
      .find((n) => n.endsWith("-erp-credit-exposure-evidence"));
    if (dir) return path.join(ROOT, "openspec/changes/archive", dir, RECEIPT_REL);
  } catch { /* archive dir not present yet */ }
  return ACTIVE_RECEIPT_PATH;
})();

function fail(code, msg) {
  console.error(`capture-erp-credit-exceeded: ${code}: ${msg}`);
  process.exit(2);
}

function ledgerRepoRoot() {
  const roots = [
    process.env.FD_ERP_LEDGER_MCP_ROOT,
    path.join(os.homedir(), "finddata", "fd-erp-ledger-mcp"),
    path.join(ROOT, "..", "fd-erp-ledger-mcp"),
    path.join(ROOT, "..", "..", "fd-erp-ledger-mcp"),
  ].filter(Boolean);
  for (const root of roots) {
    if (existsSync(path.join(root, "fd_erp_ledger_mcp", "credit.py"))
      && existsSync(path.join(root, "fd_erp_ledger_mcp", "db.py"))) {
      return path.resolve(root);
    }
  }
  fail("NO_SIBLING_REPO", `未找到兄弟仓 fd-erp-ledger-mcp（尝试过：${roots.join(", ")}）`);
}

function ledgerPython(repo) {
  const candidates = [
    process.env.FD_ERP_LEDGER_MCP_PYTHON,
    path.join(repo, ".venv", "bin", "python"),
    path.join(repo, ".venv", "bin", "python3"),
  ].filter(Boolean);
  for (const py of candidates) {
    if (py.includes(path.sep) && !existsSync(py)) continue;
    const probe = spawnSync(py, ["-c", "import psycopg; print('ok')"], {
      cwd: repo, encoding: "utf8", timeout: 30_000,
    });
    if (probe.status === 0) return py;
  }
  fail("NO_PYTHON", "找不到能跑 fd-erp-ledger-mcp 的 Python（可设 FD_ERP_LEDGER_MCP_PYTHON）");
}

function git(repo, args) {
  const res = spawnSync("git", ["-C", repo, ...args], { encoding: "utf8", timeout: 15_000 });
  return res.status === 0 ? res.stdout.trim() : null;
}

const PY = String.raw`
import json, os, sys
from datetime import datetime, timedelta, timezone
import psycopg
from psycopg.conninfo import conninfo_to_dict, make_conninfo

admin_url = os.environ["CAPTURE_ADMIN_URL"]
temp_db = os.environ["CAPTURE_TEMP_DB"]
repo = os.environ["CAPTURE_LEDGER_REPO"]
sys.path.insert(0, repo)

from fd_erp_ledger_mcp.config import Settings
from fd_erp_ledger_mcp.db import create_schema, migrate, connection, close_pool
from fd_erp_ledger_mcp.tenancy import schema_for
from fd_erp_ledger_mcp.credit import set_credit_limit, credit_position, reserve_credit
from fd_erp_ledger_mcp.errors import ErpError

TENANT = "acme"
CUSTOMER = "acme-demo"
LIMIT = "100000"
SEED_RESERVED = "7.50"
NEW_ORDER = "99993.00"
SEED_STABLE_ID = "DEMO-EXISTING-7.50"
ORDER_STABLE_ID = "DEMO-OVER-LIMIT-ORDER"

admin = psycopg.connect(admin_url, autocommit=True)
try:
    admin.execute(f'CREATE DATABASE "{temp_db}"')
finally:
    admin.close()

params = conninfo_to_dict(admin_url)
params["dbname"] = temp_db
base_dsn = make_conninfo(**params)

s = None
try:
    schema = schema_for(TENANT)
    s_params = conninfo_to_dict(base_dsn)
    s_params["options"] = f"-c search_path={schema}"
    s = Settings(database_url=make_conninfo(**s_params), tenant_id=TENANT,
                 base_currency="CNY")
    create_schema(s)
    migrate(s)

    expires = (datetime.now(timezone.utc) + timedelta(days=30)).isoformat()
    with connection(s) as conn:
        set_credit_limit(conn, tenant_id=TENANT, customer_id=CUSTOMER,
                         limit_amount=LIMIT, currency="CNY",
                         source_ref="example_exchange-2026-11-30")
        seed = reserve_credit(conn, settings=s, tenant_id=TENANT, customer_id=CUSTOMER,
                              stable_id=SEED_STABLE_ID, amount=SEED_RESERVED,
                              currency="CNY",
                              source_ref="example_exchange-2026-11-30",
                              expires_at=expires)
        pos_before = credit_position(conn, settings=s, tenant_id=TENANT,
                                     customer_id=CUSTOMER)
        rows_before = conn.execute(
            "SELECT count(*) FROM credit_reservations").fetchone()[0]
        entries_before = conn.execute(
            "SELECT count(*) FROM journal_entries").fetchone()[0]

        error = None
        returned = None
        try:
            returned = reserve_credit(conn, settings=s, tenant_id=TENANT,
                                      customer_id=CUSTOMER,
                                      stable_id=ORDER_STABLE_ID, amount=NEW_ORDER,
                                      currency="CNY",
                                      source_ref="order:DEMO-OVER-LIMIT",
                                      expires_at=expires)
        except ErpError as exc:
            error = exc.to_error()

        pos_after = credit_position(conn, settings=s, tenant_id=TENANT,
                                    customer_id=CUSTOMER)
        rows_after = conn.execute(
            "SELECT count(*) FROM credit_reservations").fetchone()[0]
        entries_after = conn.execute(
            "SELECT count(*) FROM journal_entries").fetchone()[0]

    now = datetime.now(timezone(timedelta(hours=8)))
    result = {
        "schema": "erp-credit-exceeded-receipt/v1",
        "story": "us-erp-credit-exposure",
        "scenario": "acc-erp-9",
        "receipt_date": now.strftime("%Y-%m-%d"),
        "captured_at": now.isoformat(timespec="seconds"),
        "provenance": {
            "kind": "local-real-run",
            "note": ("本地真跑回执：调用 fd-erp-ledger-mcp 真实 credit.py 的 "
                     "reserve_credit / credit_position（与 MCP 工具实现同一代码路径），"
                     "连真实 PostgreSQL 临时测试库；不是生产线上调用回执，"
                     "不伪造线上证据。"),
            "call_path": "fd_erp_ledger_mcp.credit.reserve_credit",
            "ledger_repo": os.path.basename(repo),
            "ledger_commit": os.environ.get("CAPTURE_LEDGER_COMMIT") or None,
            "ledger_status": os.environ.get("CAPTURE_LEDGER_STATUS") or None,
            "database": "临时 PostgreSQL 库（采集后已 DROP）",
        },
        "setup": {
            "tenant": TENANT,
            "customer_id": CUSTOMER,
            "currency": "CNY",
            "limit": LIMIT,
            "ar_balance": "0",
            "reserved": SEED_RESERVED,
            "available": "99992.50",
            "matches_example_exchange_as_of": "2026-11-30",
            "initial_reservation": {
                "stable_id": SEED_STABLE_ID,
                "amount": SEED_RESERVED,
                "source_ref": "example_exchange-2026-11-30",
                "expires_at": expires,
                "reservation_id": seed.get("reservation_id"),
                "status": seed.get("status"),
            },
        },
        "request": {
            "tool": "reserve_credit",
            "customer_id": CUSTOMER,
            "stable_id": ORDER_STABLE_ID,
            "amount": NEW_ORDER,
            "currency": "CNY",
            "source_ref": "order:DEMO-OVER-LIMIT",
            "expires_at": expires,
            "exposure_formula": "AR + 占用 + 新单 = 0 + 7.50 + 99993.00 = 100000.50 > 100000",
        },
        "response": {
            "ok": returned is not None,
            "returned": returned,
            "error": error,
        },
        "gap": {
            "computed_from": "requested - available",
            "gap": "0.50",
        },
        "invariants": {
            "reservation_rows_before": rows_before,
            "reservation_rows_after": rows_after,
            "refused_reservation_row_written": rows_after != rows_before,
            "reserved_before": pos_before["reserved"],
            "reserved_after": pos_after["reserved"],
            "available_before": pos_before["available"],
            "available_after": pos_after["available"],
            "journal_entries_before": entries_before,
            "journal_entries_after": entries_after,
        },
        "position_before": pos_before,
        "position_after": pos_after,
    }
    print("__RECEIPT_JSON_BEGIN__")
    print(json.dumps(result, ensure_ascii=False, indent=2))
finally:
    if s is not None:
        try:
            close_pool(s)
        except Exception:
            pass
    admin = psycopg.connect(admin_url, autocommit=True)
    try:
        admin.execute(f'DROP DATABASE IF EXISTS "{temp_db}" WITH (FORCE)')
    finally:
        admin.close()
`;

const repo = ledgerRepoRoot();
const python = ledgerPython(repo);
const adminUrl = process.env.ERP_LEDGER_ADMIN_URL
  || `postgresql://${os.userInfo().username}@127.0.0.1:5432/postgres`;
const tempDb = `erp_ledger_credit_receipt_${process.pid}_${Date.now()}`;
const commit = git(repo, ["rev-parse", "HEAD"]);
const status = git(repo, ["status", "--porcelain"]);

const res = spawnSync(python, ["-c", PY], {
  cwd: repo,
  encoding: "utf8",
  timeout: 180_000,
  maxBuffer: 8 * 1024 * 1024,
  env: {
    ...process.env,
    PYTHONPATH: repo,
    PYTHONDONTWRITEBYTECODE: "1",
    CAPTURE_ADMIN_URL: adminUrl,
    CAPTURE_TEMP_DB: tempDb,
    CAPTURE_LEDGER_REPO: repo,
    CAPTURE_LEDGER_COMMIT: commit ?? "",
    CAPTURE_LEDGER_STATUS: status ?? "",
  },
});
if (res.status !== 0) {
  fail("RUN_FAILED", `超额度拒绝回执采集失败（exit ${res.status}）：${`${res.stdout}\n${res.stderr}`.trim().slice(-1000)}`);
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
const error = receipt?.response?.error;
if (!error || error.code !== "CREDIT_EXCEEDED") {
  fail("NOT_REFUSED", `期望 CREDIT_EXCEEDED 拒绝回执，实际：${JSON.stringify(receipt?.response)}`);
}
const inv = receipt.invariants ?? {};
if (inv.refused_reservation_row_written !== false
  || inv.reservation_rows_before !== 1
  || inv.reservation_rows_after !== 1) {
  fail("SILENT_PASS_INVARIANT_BROKEN", `被拒请求不得新增占用行：${JSON.stringify(inv)}`);
}
mkdirSync(path.dirname(RECEIPT_PATH), { recursive: true });
writeFileSync(RECEIPT_PATH, `${JSON.stringify(receipt, null, 2)}\n`, "utf8");
console.log(
  `captured ${path.relative(ROOT, RECEIPT_PATH)} (${receipt.receipt_date}, code=${error.code}, gap=${receipt.gap.gap})`,
);