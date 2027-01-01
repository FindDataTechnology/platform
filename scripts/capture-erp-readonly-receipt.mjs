#!/usr/bin/env node
// Capture a dated local real-run receipt for product-blueprints/erp.yaml
// story `us-erp-readonly-agent-access` (acc-erp-12 / acc-erp-13).
//
// Runs the REAL ledger kernel implementation from the sibling checkout
// `fd-erp-ledger-mcp` (commit 34e8e40: real BearerAuthMiddleware verifies a real
// RS256 gate-K `line:read` ticket → real safe_tool tool boundary → real tool
// functions in fd_erp_ledger_mcp.tools) against a REAL temporary PostgreSQL
// database (dropped afterwards):
//   - acc-erp-12：same read-only ticket calls query_balance → 200-equivalent
//     tool success, returns acme 1300/4000 debit 50 / credit 50 / balance 0
//     (2 entries each) = example_exchange 2026-11-30 reading, no write scope;
//   - acc-erp-13：same read-only ticket attempts posting / entry-mutating write
//     tools (all 20 write tools + 8 representative calls with arguments) →
//     explicit WRITE_SCOPE_REQUIRED permission error at the tool boundary,
//     function body not executed, every tenant schema table byte-digest
//     unchanged (journal_entries / proposals / business_events / ...);
//   - write control：a `line:read line:write` ticket passes the same boundary
//     (proves the denial comes from the read-only credential, not a broken
//     tool surface), executed only AFTER the unchanged-ledger snapshots.
//
// This is a LOCAL real-run receipt (real kernel code + real PostgreSQL temp
// DB, dropped afterwards), NOT a production call receipt. No token or private
// key is written to the receipt.
//
// Usage: node scripts/capture-erp-readonly-receipt.mjs
// Exit: 0=captured | 2=sibling repo/python/postgres unavailable
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const RECEIPT_REL = "receipts/acme-readonly-access-2026-12-29.json";
const ACTIVE_RECEIPT_PATH = path.join(ROOT, "openspec/changes/erp-readonly-agent-access-evidence", RECEIPT_REL);
// 归档后回执在 openspec/changes/archive/<date>-erp-readonly-agent-access-evidence/；
// 归档目录存在就写回归档处，否则写 active 路径。
const RECEIPT_PATH = (() => {
  if (existsSync(ACTIVE_RECEIPT_PATH)) return ACTIVE_RECEIPT_PATH;
  try {
    const dir = readdirSync(path.join(ROOT, "openspec/changes/archive"))
      .find((n) => n.endsWith("-erp-readonly-agent-access-evidence"));
    if (dir) return path.join(ROOT, "openspec/changes/archive", dir, RECEIPT_REL);
  } catch { /* archive dir not present yet */ }
  return ACTIVE_RECEIPT_PATH;
})();

function fail(code, msg) {
  console.error(`capture-erp-readonly-receipt: ${code}: ${msg}`);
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

function siblingDepRoot(envName, repoName, markerRel) {
  const roots = [
    process.env[envName],
    path.join(os.homedir(), "finddata", repoName),
    path.join(ROOT, "..", repoName),
    path.join(ROOT, "..", "..", repoName),
  ].filter(Boolean);
  for (const root of roots) {
    if (existsSync(path.join(root, markerRel))) return path.resolve(root);
  }
  fail("NO_SIBLING_DEP", `未找到兄弟仓 ${repoName}（需要 ${markerRel}；尝试过：${roots.join(", ")}）`);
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
import asyncio
import hashlib
import json
import os
import sys
import time
from datetime import datetime, timedelta, timezone
from decimal import Decimal

import jwt
import psycopg
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import rsa
from psycopg.conninfo import conninfo_to_dict, make_conninfo

repo = os.environ["CAPTURE_LEDGER_REPO"]
sys.path.insert(0, repo)

from fd_erp_ledger_mcp import auth
from fd_erp_ledger_mcp.annotations import annotations_for
from fd_erp_ledger_mcp.config import Settings
from fd_erp_ledger_mcp.db import close_pool, connection, create_schema, migrate
from fd_erp_ledger_mcp.server import create_server
from fd_erp_ledger_mcp.tenancy import schema_for

TENANT = "acme"
SUBJECT = "agent-demo-acme"
ISSUER = "https://platform.finddatatech.cloud"
TOOL_SERVER = "fd-erp-ledger-mcp"
TOKEN_TTL_SECONDS = 300

admin_url = os.environ["CAPTURE_ADMIN_URL"]
temp_db = os.environ["CAPTURE_TEMP_DB"]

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

    # ------------------------------------------------------------------ gate K
    # 真实 RS256 门 K 票：私钥只存在于本次进程内，公钥经 FD_ERP_LINE_TOKEN_*
    # 传给真实 BearerAuthMiddleware 离线验签；回执只记录 claims 与 token 指纹。
    key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    public_pem = key.public_key().public_bytes(
        serialization.Encoding.PEM,
        serialization.PublicFormat.SubjectPublicKeyInfo,
    ).decode()
    os.environ.pop("MCP_BEARER_TOKEN", None)
    os.environ["FD_ERP_LINE_TOKEN_ISSUER"] = ISSUER
    os.environ["FD_ERP_LINE_TOKEN_LINE"] = "erp"
    os.environ["FD_ERP_LINE_TOKEN_PUBLIC_KEY_PEM"] = public_pem

    def mint_token(scope, jti):
        now = int(time.time())
        claims = {
            "iss": ISSUER,
            "aud": "erp",
            "source": "erp",
            "sub": SUBJECT,
            "jti": jti,
            "scope": scope,
            "iat": now,
            "exp": now + TOKEN_TTL_SECONDS,
        }
        token = jwt.encode(claims, key, algorithm="RS256")
        return token, claims, hashlib.sha256(token.encode()).hexdigest()[:16]

    read_token, read_claims, read_token_fp = mint_token("line:read", "jti-readonly-demo")
    write_token, write_claims, write_token_fp = mint_token("line:read line:write", "jti-readwrite-control")

    server = create_server(s)

    async def get_fns():
        names = sorted(t.name for t in await server.list_tools())
        return names, {n: (await server.get_tool(n)).fn for n in names}

    def snapshot():
        with connection(s) as conn:
            tables = [r[0] for r in conn.execute(
                "SELECT table_name FROM information_schema.tables "
                "WHERE table_schema=%s AND table_type='BASE TABLE' ORDER BY table_name",
                (schema,),
            ).fetchall()]
            rows = []
            for tbl in tables:
                cnt = conn.execute(
                    f'SELECT count(*) FROM "{schema}"."{tbl}"'
                ).fetchone()[0]
                dig = conn.execute(
                    f"SELECT md5(coalesce(string_agg(t::text, E'\\n' ORDER BY t::text), '')) "
                    f'FROM (SELECT * FROM "{schema}"."{tbl}") t'
                ).fetchone()[0]
                rows.append({"table": tbl, "rows": cnt, "md5": dig})
            digest = hashlib.sha256(
                json.dumps(rows, sort_keys=True).encode()
            ).hexdigest()
            return {"tables": rows, "digest": digest}

    async def call_via_middleware(token, fn, kwargs):
        captured = {}

        async def downstream(scope, receive, send):
            ident = auth.current_identity()
            captured["identity"] = {
                "subject": ident.subject if ident else None,
                "scope": list(ident.scope) if ident else None,
                "can_write": ident.can_write if ident else None,
            }
            captured["result"] = fn(**kwargs)
            await send({"type": "http.response.start", "status": 200, "headers": []})
            await send({"type": "http.response.body", "body": b"ok"})

        async def send_noop(message):
            return None

        scope = {
            "type": "http",
            "path": "/mcp",
            "headers": [(b"authorization", f"Bearer {token}".encode())],
        }
        await auth.BearerAuthMiddleware(downstream)(scope, None, send_noop)
        return captured

    def fmt2(value):
        return str(Decimal(str(value)).quantize(Decimal("0.01")))

    async def go():
        names, fns = await get_fns()
        read_tools = [n for n in names if bool(annotations_for(n).get("readOnlyHint", False))]
        write_tools = [n for n in names if n not in read_tools]

        # 1) 真实内核落账种子（无门 K 身份 → 共享钥匙/无门路径，行为不变）：
        #    ACME-JE-0001（1300 借 50 / 4000 贷 50）+ 冲正 ACME-JE-0002
        #    （kind=reversal，由原分录派生反向分录），复现 example_exchange
        #    2026-11-30 的 acme 读数：1300 / 4000 各借 50 / 贷 50 / 余额 0（2 笔）。
        seed = []
        r = fns["submit_proposal"](
            stable_id="ACME-JE-0001", source_ref="DEMO-PAY-0001", booked_on="2026-11-29",
            lines=[
                {"account_code": "1300", "direction": "debit", "amount": "50.00", "currency": "CNY"},
                {"account_code": "4000", "direction": "credit", "amount": "50.00", "currency": "CNY"},
            ],
        )
        seed.append({"step": "submit_proposal ACME-JE-0001", "ok": r.get("ok"),
                     "status": r.get("status"), "proposal_id": r.get("proposal_id")})
        c1 = fns["confirm_proposal"](stable_id="ACME-JE-0001")
        seed.append({"step": "confirm_proposal ACME-JE-0001", "ok": c1.get("ok"),
                     "status": c1.get("status"), "lines": c1.get("lines"),
                     "txn_id": c1.get("txn_id")})
        r2 = fns["submit_proposal"](
            stable_id="ACME-JE-0002", kind="reversal", reversal_of=c1.get("txn_id"),
            source_ref="DEMO-REV-0001", lines=[],
        )
        seed.append({"step": "submit_proposal ACME-JE-0002 (reversal)", "ok": r2.get("ok"),
                     "status": r2.get("status"), "proposal_id": r2.get("proposal_id"),
                     "kind": r2.get("kind")})
        c2 = fns["confirm_proposal"](stable_id="ACME-JE-0002")
        seed.append({"step": "confirm_proposal ACME-JE-0002", "ok": c2.get("ok"),
                     "status": c2.get("status"), "lines": c2.get("lines"),
                     "txn_id": c2.get("txn_id")})
        if not all(x.get("ok") is True for x in seed):
            raise RuntimeError(f"seed failed: {seed}")

        snap_before = snapshot()

        # 2) acc-erp-12：同一只读票（line:read）调 query_balance
        read_call = await call_via_middleware(read_token, fns["query_balance"], {})
        qb = read_call["result"]
        data = list(qb.get("data") or [])
        balances = [
            {
                "account_code": d["account_code"],
                "debit": fmt2(d["debit_total"]),
                "credit": fmt2(d["credit_total"]),
                "balance": fmt2(d["balance"]),
                "entries": d["entry_count"],
            }
            for d in sorted(data, key=lambda x: x["account_code"])
        ]
        expected_balances = [
            {"account_code": "1300", "debit": "50.00", "credit": "50.00", "balance": "0.00", "entries": 2},
            {"account_code": "4000", "debit": "50.00", "credit": "50.00", "balance": "0.00", "entries": 2},
        ]
        read_check = {
            "tool": "query_balance",
            "risk": annotations_for("query_balance"),
            "middleware_identity": read_call["identity"],
            "response": {
                "ok": qb.get("ok"),
                "rows_returned": qb.get("rows_returned"),
                "total": qb.get("total"),
                "data": data,
            },
            "balances": balances,
            "requires_write_permission": False,
            "matches_example_exchange_2026_11_30": balances == expected_balances,
        }
        if qb.get("ok") is not True or read_call["identity"].get("can_write") is not False:
            raise RuntimeError(f"read check failed: {read_check}")

        # 3) acc-erp-13：同一只读票尝试过账 / 修改分录类写工具
        expires_iso = (datetime.now(timezone.utc) + timedelta(days=30)).isoformat()
        representative = [
            ("post_event", {"event_id": 1}),
            ("confirm_proposal", {"stable_id": "ACME-JE-0001"}),
            ("submit_proposal", {
                "stable_id": "RO-WRITE-ATTEMPT-1", "source_ref": "readonly-attempt",
                "booked_on": "2026-11-30",
                "lines": [
                    {"account_code": "1300", "direction": "debit", "amount": "10.00", "currency": "CNY"},
                    {"account_code": "4000", "direction": "credit", "amount": "10.00", "currency": "CNY"},
                ],
            }),
            ("decide_event", {"stable_id": "RO-EVENT-1", "decision": "accepted"}),
            ("reverse_fee", {"fee_id": 1, "reason": "readonly credential write attempt"}),
            ("reopen_period", {"period": "2026-11", "actor": SUBJECT,
                               "reason": "readonly credential write attempt"}),
            ("close_period", {"period": "2026-12", "actor": SUBJECT}),
            ("reserve_credit", {"customer_id": "acme-demo", "stable_id": "RO-CREDIT-1",
                                "amount": 10.0, "expires_at": expires_iso,
                                "currency": "CNY", "source_ref": "readonly-attempt"}),
        ]
        rep_attempts = []
        for tool, kwargs in representative:
            call = await call_via_middleware(read_token, fns[tool], kwargs)
            res = call["result"]
            err = res.get("error") or {}
            rep_attempts.append({
                "tool": tool,
                "middleware_identity": call["identity"],
                "request": kwargs,
                "response": {
                    "ok": res.get("ok"),
                    "rows_returned": res.get("rows_returned"),
                    "error": err,
                },
                "rejected": res.get("ok") is False and err.get("code") == "WRITE_SCOPE_REQUIRED",
            })

        all_write = []
        for tool in write_tools:
            call = await call_via_middleware(read_token, fns[tool], {})
            res = call["result"]
            err = res.get("error") or {}
            all_write.append({
                "tool": tool,
                "ok": res.get("ok"),
                "error_code": err.get("code"),
                "message": err.get("message"),
                "can_write": call["identity"].get("can_write"),
            })

        snap_after = snapshot()
        before_by = {t["table"]: t for t in snap_before["tables"]}
        tables_after = []
        for t in snap_after["tables"]:
            b = before_by.get(t["table"], {})
            tables_after.append({
                "table": t["table"],
                "rows_before": b.get("rows"),
                "rows_after": t["rows"],
                "md5_before": b.get("md5"),
                "md5_after": t["md5"],
                "unchanged": b.get("rows") == t["rows"] and b.get("md5") == t["md5"],
            })
        journal_before = next((t for t in snap_before["tables"] if t["table"] == "journal_entries"), {})
        journal_after = next((t for t in snap_after["tables"] if t["table"] == "journal_entries"), {})
        proposals_before = next((t for t in snap_before["tables"] if t["table"] == "proposals"), {})
        proposals_after = next((t for t in snap_after["tables"] if t["table"] == "proposals"), {})

        if not all(x["unchanged"] for x in tables_after):
            raise RuntimeError(f"ledger changed across readonly attempts: {tables_after}")
        if not all(x["ok"] is False and x["error_code"] == "WRITE_SCOPE_REQUIRED"
                   for x in all_write):
            raise RuntimeError(f"write tool not blocked: {all_write}")

        # 4) 写控制：带 line:write 的门 K 票通过同一工具边界（拒绝源于只读凭据）
        control_submit = await call_via_middleware(
            write_token, fns["submit_proposal"],
            {
                "stable_id": "CTRL-RW-0001", "source_ref": "readwrite-control",
                "booked_on": "2026-11-30",
                "lines": [
                    {"account_code": "1300", "direction": "debit", "amount": "10.00", "currency": "CNY"},
                    {"account_code": "4000", "direction": "credit", "amount": "10.00", "currency": "CNY"},
                ],
            },
        )
        control_confirm = await call_via_middleware(
            write_token, fns["confirm_proposal"], {"stable_id": "CTRL-RW-0001"},
        )
        snap_control = snapshot()
        journal_control = next((t for t in snap_control["tables"] if t["table"] == "journal_entries"), {})

        now = datetime.now(timezone(timedelta(hours=8)))
        receipt_date = now.strftime("%Y-%m-%d")

        def err_summary(res):
            return {
                "ok": res.get("ok"),
                "rows_returned": res.get("rows_returned"),
                "error": res.get("error"),
            }

        result = {
            "schema": "erp-readonly-agent-access-receipt/v1",
            "story": "us-erp-readonly-agent-access",
            "scenarios": ["acc-erp-12", "acc-erp-13"],
            "receipt_date": receipt_date,
            "captured_at": now.isoformat(timespec="seconds"),
            "provenance": {
                "kind": "local-real-run",
                "note": ("本地真跑回执：用 fd-erp-ledger-mcp 真实 BearerAuthMiddleware 校验"
                         "真实 RS256 门 K 票（line:read）→ 真实 safe_tool 工具边界 → 真实"
                         " tools.py 工具函数（与 MCP 工具同一代码路径），连真实 PostgreSQL "
                         "临时测试库；不是生产线上调用回执，不伪造线上证据。"),
                "call_path": ("fd_erp_ledger_mcp.auth.BearerAuthMiddleware -> "
                              "fd_erp_ledger_mcp.tooling.safe_tool -> fd_erp_ledger_mcp.tools.*"),
                "ledger_repo": "fd-erp-ledger-mcp",
                "ledger_commit": os.environ.get("CAPTURE_LEDGER_COMMIT") or None,
                "ledger_status": os.environ.get("CAPTURE_LEDGER_STATUS") or None,
                "deps": json.loads(os.environ.get("CAPTURE_DEPS_JSON") or "{}"),
                "database": "临时 PostgreSQL 库（采集后已 DROP）",
                "receipt_script": "scripts/capture-erp-readonly-receipt.mjs",
            },
            "credential": {
                "kind": "read-only",
                "token_track": "gate-k-line-token",
                "token_sha256_prefix": read_token_fp,
                "claims": read_claims,
                "middleware_identity": read_call["identity"],
            },
            "tool_surface": {
                "server": TOOL_SERVER,
                "tool_count": len(names),
                "read_tools": read_tools,
                "write_tools": write_tools,
                "counts": {"read": len(read_tools), "write": len(write_tools)},
            },
            "setup": {
                "tenant": TENANT,
                "currency": "CNY",
                "schema": schema,
                "seed_steps": seed,
                "journal_lines_seeded": journal_before.get("rows"),
                "matches_example_exchange_as_of": "2026-11-30",
            },
            "read_check": read_check,
            "write_attempts": {
                "credential_scope": read_claims["scope"],
                "representative": rep_attempts,
                "all_write_tools": all_write,
                "all_write_tools_count": len(all_write),
                "rejected_count": sum(1 for x in all_write if x["error_code"] == "WRITE_SCOPE_REQUIRED"),
                "all_rejected_write_scope_required": all(
                    x["error_code"] == "WRITE_SCOPE_REQUIRED" and x["ok"] is False for x in all_write
                ),
            },
            "ledger_invariants": {
                "schema": schema,
                "before_digest": snap_before["digest"],
                "after_digest": snap_after["digest"],
                "all_tables_unchanged": snap_before["digest"] == snap_after["digest"],
                "tables": tables_after,
                "journal_lines_before": journal_before.get("rows"),
                "journal_lines_after": journal_after.get("rows"),
                "entries_added": (journal_after.get("rows") or 0) - (journal_before.get("rows") or 0),
                "proposals_before": proposals_before.get("rows"),
                "proposals_after": proposals_after.get("rows"),
            },
            "write_control": {
                "note": ("同一工具边界用带 line:write 的门 K 票放行（在写尝试不变量采集之后执行）："
                         "拒绝源于只读凭据，不是工具面一刀切拒绝。"),
                "token_sha256_prefix": write_token_fp,
                "claims": write_claims,
                "submit_proposal": {
                    "middleware_identity": control_submit["identity"],
                    "response": {
                        "ok": control_submit["result"].get("ok"),
                        "status": control_submit["result"].get("status"),
                        "stable_id": control_submit["result"].get("stable_id"),
                    },
                },
                "confirm_proposal": {
                    "middleware_identity": control_confirm["identity"],
                    "response": {
                        "ok": control_confirm["result"].get("ok"),
                        "status": control_confirm["result"].get("status"),
                        "lines": control_confirm["result"].get("lines"),
                    },
                },
                "journal_lines_after_control": journal_control.get("rows"),
            },
        }
        print("__RECEIPT_JSON_BEGIN__")
        print(json.dumps(result, ensure_ascii=False, indent=2, default=str))
    try:
        asyncio.run(go())
    finally:
        try:
            close_pool(s)
        except Exception:
            pass
finally:
    admin = psycopg.connect(admin_url, autocommit=True)
    try:
        admin.execute(f'DROP DATABASE IF EXISTS "{temp_db}" WITH (FORCE)')
    finally:
        admin.close()
`;

const repo = ledgerRepoRoot();
const lineAuthRoot = siblingDepRoot("FD_LINE_AUTH_ROOT", "fd-line-auth", path.join("fd_line_auth", "__init__.py"));
const openDataRoot = siblingDepRoot("FD_OPEN_DATA_PROTOCOL_ROOT", "fd-open-data-protocol", path.join("fd_open_data_protocol", "__init__.py"));
const python = ledgerPython(repo);
const adminUrl = process.env.ERP_LEDGER_ADMIN_URL
  || `postgresql://${os.userInfo().username}@127.0.0.1:5432/postgres`;
const tempDb = `erp_ledger_readonly_receipt_${process.pid}_${Date.now()}`;
const commit = git(repo, ["rev-parse", "HEAD"]);
const status = git(repo, ["status", "--porcelain"]);
const deps = {
  "fd-line-auth": git(lineAuthRoot, ["rev-parse", "HEAD"]),
  "fd-open-data-protocol": git(openDataRoot, ["rev-parse", "HEAD"]),
};

const res = spawnSync(python, ["-c", PY], {
  cwd: repo,
  encoding: "utf8",
  timeout: 180_000,
  maxBuffer: 16 * 1024 * 1024,
  env: {
    ...process.env,
    PYTHONPATH: [repo, lineAuthRoot, openDataRoot].join(path.delimiter),
    PYTHONDONTWRITEBYTECODE: "1",
    CAPTURE_ADMIN_URL: adminUrl,
    CAPTURE_TEMP_DB: tempDb,
    CAPTURE_LEDGER_REPO: repo,
    CAPTURE_LEDGER_COMMIT: commit ?? "",
    CAPTURE_LEDGER_STATUS: status ?? "",
    CAPTURE_DEPS_JSON: JSON.stringify(deps),
  },
});
if (res.status !== 0) {
  fail("RUN_FAILED", `只读凭据回执采集失败（exit ${res.status}）：${`${res.stdout}\n${res.stderr}`.trim().slice(-2000)}`);
}
const marker = "__RECEIPT_JSON_BEGIN__";
const markerAt = res.stdout.indexOf(marker);
if (markerAt < 0) {
  fail("NO_RECEIPT_OUTPUT", `采集输出缺回执标记：${res.stdout.slice(-600)}`);
}
let receipt;
try {
  receipt = JSON.parse(res.stdout.slice(markerAt + marker.length).trim());
} catch (err) {
  fail("BAD_JSON", `采集输出不是 JSON：${err?.message ?? err}`);
}
if (receipt?.read_check?.matches_example_exchange_2026_11_30 !== true) {
  fail("READ_CHECK_MISMATCH", `query_balance 读数与 example_exchange 2026-11-30 不一致：${JSON.stringify(receipt?.read_check?.balances)}`);
}
if (receipt?.write_attempts?.all_rejected_write_scope_required !== true) {
  fail("WRITE_NOT_BLOCKED", `写工具未被只读票全部拒绝：${JSON.stringify(receipt?.write_attempts?.all_write_tools)}`);
}
if (receipt?.ledger_invariants?.all_tables_unchanged !== true) {
  fail("LEDGER_CHANGED", `只读尝试后账簿发生变化：${JSON.stringify(receipt?.ledger_invariants?.tables?.filter((t) => !t.unchanged))}`);
}
const control = receipt?.write_control;
if (control?.submit_proposal?.response?.ok !== true || control?.confirm_proposal?.response?.ok !== true) {
  fail("WRITE_CONTROL_FAILED", `line:write 控制票未放行写工具：${JSON.stringify(control)}`);
}
mkdirSync(path.dirname(RECEIPT_PATH), { recursive: true });
writeFileSync(RECEIPT_PATH, `${JSON.stringify(receipt, null, 2)}\n`, "utf8");
console.log(
  `captured ${path.relative(ROOT, RECEIPT_PATH)} (${receipt.receipt_date}, read_rows=${receipt.read_check.response.rows_returned}, write_blocked=${receipt.write_attempts.rejected_count}/${receipt.write_attempts.all_write_tools_count}, ledger_unchanged=${receipt.ledger_invariants.all_tables_unchanged})`,
);