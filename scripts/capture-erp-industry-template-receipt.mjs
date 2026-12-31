#!/usr/bin/env node
// Capture a dated local real-run receipt for product-blueprints/erp.yaml
// story `us-erp-industry-templates` (acc-erp-5).
//
// Runs the REAL industry template layer from the sibling checkout
// `fd-erp-vertical-templates` (commit 20edf96: real load_mapping_pack /
// apply_mapping for the three account-mapping packs crossborder /
// restaurant-chain / supply-chain — the same source as
// test/fixtures/erp/industry-account-mappings.json) together with the REAL
// ledger kernel from `fd-erp-ledger-mcp` (commit 34e8e40: real
// create_schema/migrate + seed_universal_accounts + submit_proposal /
// confirm_proposal / query_balance / query_entries) against a REAL temporary
// PostgreSQL database (dropped afterwards).
//
// For each of the three templates it initializes a brand-new tenant schema
// (no pre-existing ledger):
//   - seeds the kernel universal accounts (accounts table) and verifies every
//     template industry account maps_to a seeded kernel account;
//   - derives the template's posting rules (the same four actions as
//     lib/erp-three-way-match.js INDUSTRY_TEMPLATES) to template industry
//     accounts + mapped kernel accounts;
//   - posts the tenant's FIRST entry (order.placed 88.88 CNY on 2026-12-29)
//     through the real kernel confirm gate (submit_proposal → confirm_proposal)
//     with the mapped kernel accounts, then reads query_balance /
//     query_entries and the template layer apply_mapping presentation to prove
//     the entry landed on the template rule's accounts.
//
// This is a LOCAL real-run receipt (real template packs + real kernel code +
// real PostgreSQL temp DB, dropped afterwards), NOT a production call receipt.
//
// Usage: node scripts/capture-erp-industry-template-receipt.mjs
// Exit: 0=captured | 2=sibling repo/python/postgres/fixture unavailable
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { INDUSTRY_TEMPLATES } from "../lib/erp-three-way-match.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const RECEIPT_NAME = "new-tenant-template-init-2026-12-29.json";
const RECEIPT_REL = `receipts/${RECEIPT_NAME}`;
const ACTIVE_RECEIPT_PATH = path.join(ROOT, "openspec/changes/erp-industry-templates-evidence", RECEIPT_REL);
// 归档后回执在 openspec/changes/archive/<date>-erp-industry-templates-evidence/；
// 归档目录存在就写回归档处，否则写 active 路径。
const RECEIPT_PATH = (() => {
  if (existsSync(ACTIVE_RECEIPT_PATH)) return ACTIVE_RECEIPT_PATH;
  try {
    const dir = readdirSync(path.join(ROOT, "openspec/changes/archive"))
      .find((n) => n.endsWith("-erp-industry-templates-evidence"));
    if (dir) return path.join(ROOT, "openspec/changes/archive", dir, RECEIPT_REL);
  } catch { /* archive dir not present yet */ }
  return ACTIVE_RECEIPT_PATH;
})();

function fail(code, msg) {
  console.error(`capture-erp-industry-template-receipt: ${code}: ${msg}`);
  process.exit(2);
}

function findRepo(envName, repoName, markerRel) {
  const roots = [
    process.env[envName],
    path.join(os.homedir(), "finddata", repoName),
    path.join(ROOT, "..", repoName),
    path.join(ROOT, "..", "..", repoName),
  ].filter(Boolean);
  for (const root of roots) {
    if (existsSync(path.join(root, markerRel))) return path.resolve(root);
  }
  fail("NO_SIBLING_REPO", `未找到兄弟仓 ${repoName}（需要 ${markerRel}；尝试过：${roots.join(", ")}）`);
}

function findPython(siblingRoots) {
  const candidates = [
    process.env.FD_ERP_INDUSTRY_TEMPLATE_PYTHON,
    process.env.FD_ERP_LEDGER_MCP_PYTHON,
    ...siblingRoots.map((r) => path.join(r, ".venv", "bin", "python")),
    "python3",
  ].filter(Boolean);
  const env = { ...process.env, PYTHONPATH: siblingRoots.join(path.delimiter) };
  for (const py of candidates) {
    if (py.includes(path.sep) && !existsSync(py)) continue;
    const probe = spawnSync(
      py,
      ["-c", "import psycopg; import fd_erp_vertical_templates.mapping; print('ok')"],
      { cwd: ROOT, env, encoding: "utf8", timeout: 30_000 },
    );
    if (probe.status === 0) return py;
  }
  fail("NO_PYTHON", "找不到同时能跑 psycopg + fd-erp-vertical-templates 的 Python（可设 FD_ERP_INDUSTRY_TEMPLATE_PYTHON）");
}

function git(repo, args) {
  const res = spawnSync("git", ["-C", repo, ...args], { encoding: "utf8", timeout: 15_000 });
  return res.status === 0 ? res.stdout.trim() : null;
}

const ledgerRepo = findRepo("FD_ERP_LEDGER_MCP_ROOT", "fd-erp-ledger-mcp", path.join("fd_erp_ledger_mcp", "universal_accounts.py"));
const templatesRepo = findRepo(
  "FD_ERP_VERTICAL_TEMPLATES_ROOT",
  "fd-erp-vertical-templates",
  path.join("fd_erp_vertical_templates", "mapping.py"),
);
const lineAuthRepo = findRepo("FD_LINE_AUTH_ROOT", "fd-line-auth", path.join("fd_line_auth", "__init__.py"));
const openDataRepo = findRepo("FD_OPEN_DATA_PROTOCOL_ROOT", "fd-open-data-protocol", path.join("fd_open_data_protocol", "__init__.py"));
const siblingRoots = [ledgerRepo, templatesRepo, lineAuthRepo, openDataRepo];
const PY = findPython(siblingRoots);

const ledgerCommit = git(ledgerRepo, ["rev-parse", "HEAD"]);
const templatesCommit = git(templatesRepo, ["rev-parse", "HEAD"]);
if (!/^[0-9a-f]{40}$/.test(String(ledgerCommit))) fail("NO_COMMIT", `fd-erp-ledger-mcp 缺 git commit：${ledgerCommit}`);
if (!/^[0-9a-f]{40}$/.test(String(templatesCommit))) fail("NO_COMMIT", `fd-erp-vertical-templates 缺 git commit：${templatesCommit}`);

const fixturePath = path.join(ROOT, "test/fixtures/erp/industry-template-init.json");
if (!existsSync(fixturePath)) fail("NO_FIXTURE", `缺 fixture：${fixturePath}`);
const fixture = JSON.parse(readFileSync(fixturePath, "utf8"));
if (fixture.initialized_at !== "2026-12-29") {
  fail("FIXTURE_DATE", `fixture.initialized_at=${fixture.initialized_at}（本回执冻结日期 2026-12-29）`);
}
const tenantsByTemplate = new Map((fixture.new_tenants ?? []).map((t) => [t?.template, t]));
const spec = {
  initialized_at: fixture.initialized_at,
  templates: Object.keys(INDUSTRY_TEMPLATES).map((id) => {
    const tpl = INDUSTRY_TEMPLATES[id];
    const nt = tenantsByTemplate.get(id);
    if (!nt?.tenant) fail("NO_TENANT", `fixture.new_tenants 缺模板 ${id}`);
    const firstEntry = fixture.first_entries?.[id];
    if (!firstEntry) fail("NO_FIRST_ENTRY", `fixture.first_entries 缺模板 ${id}`);
    return {
      id,
      template_label: tpl.label,
      tenant: nt.tenant,
      vertical: tpl.vertical,
      template_version: tpl.version,
      pack_rel: `templates/${tpl.vertical}/account-mapping/pack.json`,
      manifest_rel: `templates/${tpl.vertical}/manifest.json`,
      posting_rules: tpl.postingRules,
      first_entry: firstEntry,
    };
  }),
};

const provenance = {
  kind: "local-real-run",
  note:
    `本地真跑回执：真实 fd-erp-vertical-templates@${templatesCommit.slice(0, 7)} 三套 account-mapping pack`
    + `（load_mapping_pack / apply_mapping）+ 真实 fd-erp-ledger-mcp@${ledgerCommit.slice(0, 7)} 内核`
    + `（create_schema/migrate → seed_universal_accounts → submit_proposal → confirm_proposal → query_balance/query_entries）`
    + "连接真实 PostgreSQL 临时库（采集后 DROP）；不是生产线上调用回执，不伪造线上证据。",
  templates_repo: "fd-erp-vertical-templates",
  templates_commit: templatesCommit,
  ledger_repo: "fd-erp-ledger-mcp",
  ledger_commit: ledgerCommit,
  database: "真实 PostgreSQL 临时库（每套模板独立租户 schema，采集后整库 DROP）",
  capture_script: "scripts/capture-erp-industry-template-receipt.mjs",
};

const PY_SRC = String.raw`
import asyncio
import json
import os
import sys
import time
from datetime import datetime, timedelta, timezone
from decimal import Decimal, ROUND_HALF_UP
from pathlib import Path

import psycopg
from psycopg.conninfo import conninfo_to_dict, make_conninfo

LEDGER_ROOT = os.environ["CAPTURE_LEDGER_ROOT"]
TEMPLATES_ROOT = os.environ["CAPTURE_TEMPLATES_ROOT"]
for _p in (LEDGER_ROOT, TEMPLATES_ROOT):
    if _p not in sys.path:
        sys.path.insert(0, _p)

from fd_erp_ledger_mcp.config import Settings
from fd_erp_ledger_mcp.db import close_pool, connection, create_schema, migrate
from fd_erp_ledger_mcp.server import create_server
from fd_erp_ledger_mcp.tenancy import schema_for
from fd_erp_ledger_mcp.universal_accounts import seed_universal_accounts, list_universal_accounts
from fd_erp_vertical_templates.mapping import UNIVERSAL_ACCOUNT_CODES, apply_mapping, load_mapping_pack

spec = json.loads(os.environ["CAPTURE_SPEC"])
prov = json.loads(os.environ["CAPTURE_PROVENANCE"])
TZ = timezone(timedelta(hours=8))


def fmt2(v):
    return format(Decimal(str(v)).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP), "f")


def die(msg):
    raise SystemExit("capture-erp-industry-template-receipt: " + msg)


async def tool_fns(settings):
    server = create_server(settings)
    tools = await server.list_tools()
    out = {}
    for t in tools:
        out[t.name] = (await server.get_tool(t.name)).fn
    return out


admin_url = os.environ.get("CAPTURE_PG_ADMIN_URL") or (
    "postgresql://" + (os.environ.get("PGUSER") or os.environ.get("USER") or "postgres") + "@127.0.0.1:5432/postgres"
)
temp_db = "erp_tplinit_" + str(os.getpid()) + "_" + str(int(time.time()))
try:
    admin = psycopg.connect(admin_url, autocommit=True, connect_timeout=5)
except Exception as exc:  # noqa: BLE001
    die("PostgreSQL 不可连（" + admin_url.rsplit("@", 1)[-1] + "）：" + repr(exc))
admin.execute('CREATE DATABASE "' + temp_db + '"')
admin.close()
params = conninfo_to_dict(admin_url)
params["dbname"] = temp_db
base_dsn = make_conninfo(**params)

now = datetime.now(TZ)
date_str = now.strftime("%Y-%m-%d")
if date_str != spec["initialized_at"]:
    die("RECEIPT_DATE_DRIFT: 当前日期 " + date_str + " ≠ fixture.initialized_at " + spec["initialized_at"]
        + "；请为当天更新 fixture 与回执文件名，不要改写旧日期的回执")

templates_out = {}
minimal_v1_all = []
checks = {
    "three_templates_initialized": False,
    "all_mapping_targets_present_in_kernel_accounts": True,
    "all_first_postings_balanced": True,
    "all_template_presentations_include_rule_accounts": True,
    "all_tenants_new_schema": True,
}
try:
    for tpl in spec["templates"]:
        tenant = tpl["tenant"]
        template_id = tpl["id"]
        pack_path = Path(TEMPLATES_ROOT) / tpl["pack_rel"]
        manifest_path = Path(TEMPLATES_ROOT) / tpl["manifest_rel"]
        pack = load_mapping_pack(str(pack_path))
        manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
        if pack["vertical"] != tpl["vertical"]:
            die("PACK_VERTICAL: " + str(pack["vertical"]) + " != " + tpl["vertical"])
        if pack["version"] != tpl["template_version"]:
            die("PACK_VERSION: " + str(pack["version"]) + " != " + tpl["template_version"])
        industry_accounts = [
            {
                "code": a["code"],
                "name_zh": a["name_zh"],
                "name_en": a["name_en"],
                "maps_to": a["maps_to"],
                "kind": a["kind"],
            }
            for a in pack["industry_accounts"]
        ]
        acc_by_code = {a["code"]: a for a in pack["industry_accounts"]}

        schema = schema_for(tenant)
        sp = conninfo_to_dict(base_dsn)
        sp["options"] = "-c search_path=" + schema
        settings = Settings(database_url=make_conninfo(**sp), tenant_id=tenant, base_currency="CNY")
        try:
            create_schema(settings)
            migrated = migrate(settings)
            with connection(settings) as conn:
                seed = seed_universal_accounts(conn, tenant)
                universal_rows = list_universal_accounts(conn)
                acct_rows = conn.execute(
                    "SELECT code, name, account_type FROM accounts WHERE tenant_id=%s ORDER BY code",
                    (tenant,),
                ).fetchall()
            acct_codes = [r[0] for r in acct_rows]
            acct_set = set(acct_codes)
            mapping_targets = [a["maps_to"] for a in industry_accounts]
            targets_ok = all(t in acct_set for t in mapping_targets)
            if not targets_ok:
                checks["all_mapping_targets_present_in_kernel_accounts"] = False
            minimal_v1 = [
                {"code": r[0], "name": r[1], "account_type": r[2], "preset_version": "v1"}
                for r in acct_rows
                if r[0] in UNIVERSAL_ACCOUNT_CODES
            ]
            if len(minimal_v1) != len(UNIVERSAL_ACCOUNT_CODES):
                die("MINIMAL_V1: tenant " + tenant + " 内核科目缺通用最小集 v1 科目")
            minimal_v1_all.append(minimal_v1)

            posting_rules = {}
            for action, rule in tpl["posting_rules"].items():
                d = acc_by_code.get(rule["debit"])
                c = acc_by_code.get(rule["credit"])
                if not d or not c:
                    die("POSTING_RULE_ACCOUNT: " + template_id + "/" + action + " 引用了模板科目表外科目")
                posting_rules[action] = {
                    "debit": rule["debit"],
                    "credit": rule["credit"],
                    "debit_maps_to": d["maps_to"],
                    "credit_maps_to": c["maps_to"],
                    "memo": rule.get("memo"),
                }

            ev = tpl["first_entry"]
            rule = posting_rules[ev["action"]]
            kernel_debit = rule["debit_maps_to"]
            kernel_credit = rule["credit_maps_to"]
            if kernel_debit not in acct_set or kernel_credit not in acct_set:
                die("KERNEL_ACCOUNTS: 映射目标不在已 seed 的内核科目内")

            fns = asyncio.run(tool_fns(settings))
            submitted = fns["submit_proposal"](
                stable_id=ev["stable_id"],
                source_ref=ev["ref"],
                booked_on=ev["occurredAt"],
                lines=[
                    {"account_code": kernel_debit, "direction": "debit", "amount": ev["amount"], "currency": ev["currency"]},
                    {"account_code": kernel_credit, "direction": "credit", "amount": ev["amount"], "currency": ev["currency"]},
                ],
            )
            confirmed = fns["confirm_proposal"](stable_id=ev["stable_id"])
            qb = fns["query_balance"]()
            qe = fns["query_entries"]()
            mapped = apply_mapping(
                [
                    {
                        "account_code": r["account_code"],
                        "debit_total": r["debit_total"],
                        "credit_total": r["credit_total"],
                        "balance": r["balance"],
                    }
                    for r in (qb.get("data") or [])
                ],
                pack,
            )

            jlines = [
                {
                    "line_no": int(e["line_no"]),
                    "account_code": e["account_code"],
                    "direction": e["direction"],
                    "amount": fmt2(e["amount"]),
                    "currency": e["currency"],
                }
                for e in (qe.get("data") or [])
            ]
            qb_rows = [
                {
                    "account_code": r["account_code"],
                    "debit": fmt2(r["debit_total"]),
                    "credit": fmt2(r["credit_total"]),
                    "balance": fmt2(r["balance"]),
                    "entries": int(r["entry_count"]),
                }
                for r in (qb.get("data") or [])
            ]
            debit_sum = sum(Decimal(l["amount"]) for l in jlines if l["direction"] == "debit")
            credit_sum = sum(Decimal(l["amount"]) for l in jlines if l["direction"] == "credit")
            balanced = (
                submitted.get("ok") is True
                and submitted.get("status") == "pending"
                and confirmed.get("ok") is True
                and confirmed.get("status") == "confirmed"
                and int(confirmed.get("lines") or 0) == 2
                and len(jlines) == 2
                and debit_sum == credit_sum == Decimal(str(ev["amount"]))
            )
            if not balanced:
                checks["all_first_postings_balanced"] = False
            pres_codes = set()
            for row in mapped.get("rows") or []:
                pres_codes.update((row.get("industry_accounts") or {}).keys())
            if rule["debit"] not in pres_codes or rule["credit"] not in pres_codes:
                checks["all_template_presentations_include_rule_accounts"] = False

            templates_out[template_id] = {
                "tenant": tenant,
                "vertical": pack["vertical"],
                "template_label": tpl["template_label"],
                "template_version": pack["version"],
                "manifest_version": manifest.get("version"),
                "mapping_pack_version": pack["version"],
                "industry_accounts": industry_accounts,
                "kernel_layer": {
                    "schema": schema,
                    "migrations_required": migrated.get("required"),
                    "seeded": seed.get("seeded"),
                    "universal_present": seed.get("universal_present"),
                    "preset_version": seed.get("preset_version"),
                    "accounts_count": len(acct_codes),
                    "accounts_codes": acct_codes,
                    "universal_table_rows": len(universal_rows),
                    "mapping_targets_present": targets_ok,
                },
                "posting_rules": posting_rules,
                "first_posting": {
                    "action": ev["action"],
                    "amount": fmt2(ev["amount"]),
                    "currency": ev["currency"],
                    "booked_on": ev["occurredAt"],
                    "ref": ev["ref"],
                    "stable_id": ev["stable_id"],
                    "template_debit": rule["debit"],
                    "template_credit": rule["credit"],
                    "kernel_debit_account": kernel_debit,
                    "kernel_credit_account": kernel_credit,
                    "submit": {
                        "ok": submitted.get("ok") is True,
                        "status": submitted.get("status"),
                        "proposal_id": submitted.get("proposal_id"),
                    },
                    "confirm": {
                        "ok": confirmed.get("ok") is True,
                        "status": confirmed.get("status"),
                        "lines": int(confirmed.get("lines") or 0),
                        "txn_recorded": bool(confirmed.get("txn_id")),
                    },
                    "balanced": balanced,
                    "journal_lines": jlines,
                    "query_balance": qb_rows,
                    "template_presentation": json.loads(json.dumps(mapped, ensure_ascii=False, default=str)),
                },
            }
        finally:
            try:
                close_pool(settings)
            except Exception:  # noqa: BLE001
                pass

    if minimal_v1_all and any(m != minimal_v1_all[0] for m in minimal_v1_all[1:]):
        die("MINIMAL_V1_MISMATCH: 各新租户 seed 出的通用科目最小集不一致")
    checks["three_templates_initialized"] = len(templates_out) == 3 == len(spec["templates"])
    checks["all_tenants_new_schema"] = (
        len(templates_out) == 3
        and len({t["kernel_layer"]["schema"] for t in templates_out.values()}) == 3
        and all(t["kernel_layer"]["schema"].startswith("tenant_") for t in templates_out.values())
    )

    receipt = {
        "schema": "erp-industry-template-init-local-run-receipt/v1",
        "story": "us-erp-industry-templates",
        "scenarios": ["acc-erp-5"],
        "receipt_id": "industry-template-init:local-real-run:" + date_str + ":" + prov["ledger_commit"][:7] + ":" + prov["templates_commit"][:7],
        "receipt_date": date_str,
        "captured_at": now.isoformat(timespec="seconds"),
        "dated": True,
        "initialized_at": spec["initialized_at"],
        "provenance": prov,
        "universal_preset_version": "v1",
        "universal_accounts_minimal_v1": minimal_v1_all[0] if minimal_v1_all else [],
        "kernel_accounts_total": (templates_out[next(iter(templates_out))]["kernel_layer"]["accounts_count"] if templates_out else 0),
        "templates": templates_out,
        "checks": checks,
    }
    print("CAPTURE_RECEIPT_JSON=" + json.dumps(receipt, ensure_ascii=False))
finally:
    try:
        admin2 = psycopg.connect(admin_url, autocommit=True, connect_timeout=5)
        admin2.execute('DROP DATABASE IF EXISTS "' + temp_db + '" WITH (FORCE)')
        admin2.close()
    except Exception:  # noqa: BLE001
        pass
`;

const env = {
  ...process.env,
  PYTHONPATH: siblingRoots.join(path.delimiter),
  CAPTURE_LEDGER_ROOT: ledgerRepo,
  CAPTURE_TEMPLATES_ROOT: templatesRepo,
  CAPTURE_SPEC: JSON.stringify(spec),
  CAPTURE_PROVENANCE: JSON.stringify(provenance),
};
const res = spawnSync(PY, ["-c", PY_SRC], { cwd: ROOT, env, encoding: "utf8", timeout: 180_000 });
if (res.status !== 0) {
  fail("CAPTURE_FAILED", `本地真跑采集失败（exit=${res.status}）：\n${res.stderr || res.stdout || ""}`);
}
const markerLine = String(res.stdout).split(/\r?\n/).find((l) => l.startsWith("CAPTURE_RECEIPT_JSON="));
if (!markerLine) fail("NO_OUTPUT", `采集输出缺 CAPTURE_RECEIPT_JSON 标记：\n${res.stdout || ""}\n${res.stderr || ""}`);
let receipt;
try {
  receipt = JSON.parse(markerLine.slice("CAPTURE_RECEIPT_JSON=".length));
} catch (err) {
  fail("BAD_JSON", `采集输出不是合法 JSON：${err?.message ?? err}`);
}
if ([...Object.keys(receipt?.templates ?? {})].sort().join(",") !== "crossborder,restaurant,warehousing") {
  fail("TEMPLATES_MISSING", `回执模板集合=${Object.keys(receipt?.templates ?? {}).join(",")}`);
}
if (receipt.receipt_date !== fixture.initialized_at) {
  fail("RECEIPT_DATE_DRIFT", `receipt_date=${receipt.receipt_date} ≠ fixture.initialized_at=${fixture.initialized_at}`);
}
for (const [key, ok] of Object.entries(receipt.checks ?? {})) {
  if (ok !== true) fail("CHECK_FAILED", `回执自检 ${key}=${ok}`);
}
mkdirSync(path.dirname(RECEIPT_PATH), { recursive: true });
writeFileSync(RECEIPT_PATH, JSON.stringify(receipt, null, 2) + "\n", "utf8");
console.log(`capture-erp-industry-template-receipt: wrote ${path.relative(ROOT, RECEIPT_PATH)}`);
console.log(`  receipt_date=${receipt.receipt_date} provenance=${receipt.provenance.kind} templates=${Object.keys(receipt.templates).join(",")}`);
console.log(`  templates_commit=${templatesCommit} ledger_commit=${ledgerCommit}`);