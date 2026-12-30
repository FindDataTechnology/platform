#!/usr/bin/env python3
"""law-workbench 引证核验场景探针：加载兄弟仓真实实现执行验收场景。

用法：
  python3 scripts/law-workbench-citation-probe.py <law-bench-internal-root> <fd-legal-search-mcp-root> <scenario>
  scenario ∈ {acc-lw-cite-1, acc-lw-cite-2}

- acc-lw-cite-1：真实调用工作台 `POST /api/workspace/citations/verify` 处理器
  （`src.web.routes.workspace.api_verify` → `src.workspace.authority.verify_citations`），
  并加载 fd-legal-search-mcp 的 `tools_authority.py` 调用经 `register()` 注册的
  `authority_verify` 工具；法规库 / 指导案例库均用内存假连接（不触网、不连库）。
- acc-lw-cite-2：真实执行工作台 `run.execute_run`（review_table + batch_review，假 LLM
  回答 + 真实 `authority.verify_citations` 核验），再把运行结果交给真实
  `run.summarize` / `run.render_markdown` / `deliverable.build_report_docx` /
  `deliverable.build_delivery_zip`，输出摘要 / 风险提示 / 导出报告内容。

只输出真实实现返回的数据（JSON 打到 stdout），由
`scripts/test-law-workbench-citation-verify.mjs` 逐条断言；不伪造结果。
"""
from __future__ import annotations

import importlib.util
import io
import json
import re
import sys
import types
import zipfile
from datetime import datetime, timezone

_FIXED_NOW = datetime(2026, 12, 27, 0, 0, 0, tzinfo=timezone.utc)
_LAW_CREATED = datetime(2026, 12, 25, 8, 0, 0, tzinfo=timezone.utc)

_ADMIN_PENALTY_CONTENT = (
    "中华人民共和国行政处罚法\n"
    "第一章　总则\n"
    "第六十三条　行政机关拟作出下列行政处罚决定，应当告知当事人有要求听证的权利：……\n"
    "第六十四条　听证应当依照以下程序组织：……\n"
)


# ── 内存假数据源（与兄弟仓 tests/test_workspace.py、authority-verify-probe.py 同一契约）──


class _Cur:
    def __init__(self, rows):
        self._rows = rows if isinstance(rows, list) else ([rows] if rows is not None else [])

    def fetchone(self):
        return self._rows[0] if self._rows else None

    def fetchall(self):
        return list(self._rows)


class _FakeLawConn:
    """工作台 authority 用到的两条查询：laws 标题定位 / guide_cases 案号。"""

    def __init__(self, laws, guide):
        self.laws = laws
        self.guide = guide
        self.closed = False

    def execute(self, sql, params=()):
        if "FROM laws" in sql:
            needle = params[0]
            if "ILIKE" in sql:
                fuzzy = str(needle).strip("%")
                hits = [
                    {**row, "title": title}
                    for title, row in self.laws.items()
                    if fuzzy in title
                ]
                return _Cur(hits[:1])
            return _Cur(self.laws.get(needle))
        if "FROM guide_cases" in sql:
            return _Cur(self.guide.get(params[0]))
        raise AssertionError(f"假法规库未覆盖的 SQL: {sql[:120]}")

    def close(self):
        self.closed = True


def _law_fixtures():
    laws = {
        "中华人民共和国行政处罚法": {
            "id": 501, "title": "中华人民共和国行政处罚法", "status": "有效",
            "publish": "2021-01-22", "expiry": None, "type": "法律", "category": "法律",
            "content": _ADMIN_PENALTY_CONTENT,
        },
        "旧条例": {
            "id": 502, "title": "旧条例", "status": "已废止", "publish": "1990-01-01",
            "expiry": "2001-01-01", "type": "行政法规", "category": "行政法规",
            "content": "旧条例\n第一条　本示例条例已废止。\n",
        },
        "修订法": {
            "id": 503, "title": "修订法", "status": "已修改", "publish": "2000-01-01",
            "expiry": None, "type": "法律", "category": "法律",
            "content": "修订法\n第一条　本示例法已修改。\n",
        },
    }
    guide = {
        "（2020）最高法民申1号": {
            "case_no": "（2020）最高法民申1号", "title": "指导案例5号：不再参照示例",
            "doc_type": "指导案例", "reference_status": "不再参照",
            "reference_note": "再审改判", "source": "probe", "publish_at": "2011-03-20",
        },
    }
    return laws, guide


def _mcp_law_rows():
    return [
        {
            "id": 501, "title": "中华人民共和国行政处罚法", "category": "法律", "type": "法律",
            "status": "有效", "publish": "2021-01-22 00:00:00", "expiry": None,
            "created_at": _LAW_CREATED,
        },
        {
            "id": 502, "title": "旧条例", "category": "行政法规", "type": "行政法规",
            "status": "已废止", "publish": "1990-01-01 00:00:00", "expiry": "2001-01-01",
            "created_at": _LAW_CREATED,
        },
    ]


def _mcp_contents():
    return {
        501: _ADMIN_PENALTY_CONTENT,
        502: "旧条例\n第一条　本示例条例已废止。\n",
    }


def _mcp_guides():
    return [
        {
            "source_id": "1002", "case_no": 5, "doc_type": "case",
            "title": "指导案例5号：不再参照示例", "reference_status": "不再参照",
            "reference_note": "再审改判", "publish_at": "2011-03-20", "listed_at": "2011-03-20",
        },
    ]


# ── fd-legal-search-mcp authority_verify（真实 tools_authority.py）──────────


def _install_fastmcp_stub() -> None:
    if importlib.util.find_spec("fastmcp") is not None:
        return
    m = types.ModuleType("fastmcp")

    class FastMCP:
        def __init__(self, *a, **k):
            pass

        def tool(self, *a, **k):
            return lambda fn: fn

    m.FastMCP = FastMCP
    exc = types.ModuleType("fastmcp.exceptions")

    class ToolError(Exception):
        pass

    exc.ToolError = ToolError
    tools_mod = types.ModuleType("fastmcp.tools")
    base = types.ModuleType("fastmcp.tools.base")

    class ToolResult(Exception):
        def __init__(self, structured_content=None, is_error=False):
            super().__init__(str(structured_content))
            self.structured_content = structured_content
            self.is_error = is_error

    base.ToolResult = ToolResult
    tools_mod.base = base
    m.exceptions = exc
    m.tools = tools_mod
    sys.modules["fastmcp"] = m
    sys.modules["fastmcp.exceptions"] = exc
    sys.modules["fastmcp.tools"] = tools_mod
    sys.modules["fastmcp.tools.base"] = base


class _CaptureFastMCP:
    def __init__(self):
        self.tools = {}

    def tool(self, *args, **kwargs):
        def deco(fn):
            self.tools[fn.__name__] = fn
            return fn

        return deco


def _run_mcp_authority_verify(legal_repo: str) -> dict:
    if legal_repo not in sys.path:
        sys.path.insert(0, legal_repo)
    _install_fastmcp_stub()

    from fd_legal_search_mcp import tools_authority as ta
    from fd_legal_search_mcp.config import Settings

    laws = _mcp_law_rows()
    contents = _mcp_contents()
    guides = _mcp_guides()

    def route(sql: str, params: dict):
        if "FROM laws WHERE title ILIKE" in sql:
            needle = str(params["pattern"]).strip("%").lower()
            return [r for r in laws if needle in (r["title"] or "").lower()]
        if "AS located" in sql:
            c = contents.get(params["law_id"])
            if c is None:
                return [{"located": None}]
            return [{"located": bool(re.search(params["pattern"], c))}]
        if "FROM guide_cases WHERE doc_type = 'case'" in sql:
            return [g for g in guides if g.get("case_no") == params["no"]]
        raise AssertionError(f"假法规库未覆盖的 SQL: {sql[:160]}")

    ta.get_pool = lambda env, url: object()
    ta.fetch_all = lambda pool, sql, params=(): route(sql, params or {})
    ta.fetch_one = lambda pool, sql, params=(): (route(sql, params or {}) or [None])[0]

    settings = Settings(
        law_database_url="postgresql://fake/law_db",
        wenshu_database_url=None,
        qdrant_url=None,
        qdrant_collection="law_chunks_v2",
        qdrant_api_key=None,
        rustfs_endpoint=None,
        rustfs_bucket="wenshu",
        rustfs_access_key=None,
        rustfs_secret_key=None,
        embed_backend="api",
        embed_api_url=None,
        embed_api_key=None,
        embed_model="",
        embed_dim=1024,
    )
    mcp = _CaptureFastMCP()
    ta.register(mcp, settings)
    tool = mcp.tools.get("authority_verify")
    if tool is None:
        raise RuntimeError("register() 未注册 authority_verify 工具")
    text = (
        "依据《中华人民共和国行政处罚法》第六十三条；"
        "另引《中华人民共和国行政处罚法》第九百九十九条；"
        "《旧条例》第一条；《不存在的法》第一条；"
        "参照指导案例5号；指导案例99号；（2021）京01民终9号。"
    )
    result = tool(text)
    return {"tool": "authority_verify", "text": text, "result": result}


# ── 工作台 POST /api/workspace/citations/verify（真实路由处理器）──────────


def _run_workbench_verify_route(lawbench_repo: str) -> dict:
    if lawbench_repo not in sys.path:
        sys.path.insert(0, lawbench_repo)
    from src.web.routes.workspace import VerifyIn, api_verify
    from src.workspace import authority as ws_authority

    laws, guide = _law_fixtures()
    conn = _FakeLawConn(laws, guide)
    original_open = ws_authority.open_law_conn
    ws_authority.open_law_conn = lambda dsn=None: conn
    try:
        text = (
            "依据《中华人民共和国行政处罚法》第六十三条；"
            "另引《中华人民共和国行政处罚法》第九百九十九条；"
            "《旧条例》第一条；《不存在的法》第一条；"
            "参照（2020）最高法民申1号与（2021）京01民终9号。"
        )
        result = api_verify(VerifyIn(text=text))
    finally:
        ws_authority.open_law_conn = original_open
    return {"route": "POST /api/workspace/citations/verify", "text": text, "result": result}


# ── 工作台审查运行与导出报告（acc-lw-cite-2）──────────────────────────────


class _FakeWsDb:
    """只实现 run.execute_run 用到的 ws_materials / ws_runs 语句（内存态）。"""

    def __init__(self):
        self.materials: list[dict] = []
        self.runs: list[dict] = []

    def commit(self):
        pass

    def execute(self, sql: str, params=()):
        if sql.startswith("INSERT INTO ws_materials"):
            (mid, matter_id, filename, content_type, size_bytes, sha256,
             text, text_status) = params
            row = {
                "id": mid, "matter_id": matter_id, "filename": filename,
                "content_type": content_type, "size_bytes": size_bytes,
                "sha256": sha256, "text": text, "text_status": text_status,
                "created_at": _FIXED_NOW,
            }
            self.materials.append(row)
            return _Cur(row)
        if sql.startswith("SELECT") and "FROM ws_materials WHERE matter_id" in sql:
            matter_id = params[0]
            rows = [r for r in self.materials if r["matter_id"] == matter_id]
            return _Cur(rows)
        if sql.startswith("SELECT") and "FROM ws_materials WHERE id" in sql:
            material_id, matter_id = params
            hit = next((r for r in self.materials
                        if r["id"] == material_id and r["matter_id"] == matter_id), None)
            return _Cur(hit)
        if sql.startswith("INSERT INTO ws_runs"):
            (rid, matter_id, kind, query, status, plan, result, citations) = params
            row = {
                "id": rid, "matter_id": matter_id, "kind": kind, "query": query,
                "status": status,
                "plan": json.loads(plan) if isinstance(plan, str) else plan,
                "result": json.loads(result) if isinstance(result, str) else result,
                "citations": json.loads(citations) if isinstance(citations, str) else citations,
                "created_at": _FIXED_NOW, "finished_at": _FIXED_NOW,
            }
            self.runs.append(row)
            return _Cur(row)
        if sql.startswith("UPDATE ws_matters"):
            return _Cur(None)
        raise AssertionError(f"假工作台库未覆盖的 SQL: {sql[:160]}")


_REVIEW_ANSWER = (
    "依据《中华人民共和国行政处罚法》第六十三条，另引《中华人民共和国行政处罚法》第九百九十九条、"
    "《旧条例》第一条、《修订法》第一条及《不存在的法》第一条；参照（2020）最高法民申1号与（2021）京01民终9号。"
)


def _run_workbench_review_and_report(lawbench_repo: str) -> dict:
    if lawbench_repo not in sys.path:
        sys.path.insert(0, lawbench_repo)
    from docx import Document

    from src.workspace import authority as ws_authority
    from src.workspace import deliverable, store
    from src.workspace import run as run_mod

    laws, guide = _law_fixtures()
    law_conn = _FakeLawConn(laws, guide)
    db = _FakeWsDb()
    matter = {
        "id": "mt_probe_cite", "title": "引证核验风险提示事项", "cause": "合同审查",
        "status": "open", "owner": "probe",
    }
    store.add_material(
        db, matter["id"], filename="合同A.txt", content_type="text/plain",
        size_bytes=24, sha256="a" * 64,
        text="第一条 依据《中华人民共和国行政处罚法》第六十三条；第一条 另引《旧条例》第一条。",
        text_status="extracted",
    )
    store.add_material(
        db, matter["id"], filename="合同B.txt", content_type="text/plain",
        size_bytes=24, sha256="b" * 64,
        text="第一条 约定适用《中华人民共和国行政处罚法》第九百九十九条。",
        text_status="extracted",
    )

    def verify_fn(text: str):
        return ws_authority.verify_citations(text, conn=law_conn, as_of="2026-12-27")

    review = run_mod.execute_run(
        db, matter, kind="review_table", questions=["法律依据"],
        complete_fn=lambda prompt: _REVIEW_ANSWER, verify_fn=verify_fn,
    )
    batch = run_mod.execute_run(
        db, matter, kind="batch_review", questions=["法律依据"],
        complete_fn=lambda prompt: _REVIEW_ANSWER, verify_fn=verify_fn,
    )
    runs = [review, batch]
    materials = store.list_materials(db, matter["id"])

    stats = run_mod.summarize(materials, runs)
    md = run_mod.render_markdown(matter, materials, runs)
    docx_bytes = deliverable.build_report_docx(matter, materials, runs)
    docx = Document(io.BytesIO(docx_bytes))
    zip_bytes = deliverable.build_delivery_zip(
        matter, materials, runs, generated_at="2026-12-27T00:00:00Z")
    zf = zipfile.ZipFile(io.BytesIO(zip_bytes))
    manifest = json.loads(zf.read("manifest.json").decode("utf-8"))
    csv_text, target = run_mod.render_batch_csv(runs)

    return {
        "scenario": "acc-lw-cite-2",
        "matter": {"id": matter["id"], "title": matter["title"]},
        "runs": [
            {
                "kind": r["kind"], "status": r["status"],
                "batch": r["result"].get("batch"),
                "citation_summary": r["result"].get("citation_summary"),
                "citations": [
                    {"citation": c.get("citation"), "kind": c.get("kind"),
                     "verdict": c.get("verdict"), "note": c.get("note")}
                    for c in r.get("citations") or []
                ],
            }
            for r in runs
        ],
        "summarize": {
            "materials": stats["materials"],
            "materials_extracted": stats["materials_extracted"],
            "runs": stats["runs"],
            "citations_total": stats["citations_total"],
            "ok": stats["ok"], "warn": stats["warn"],
            "fail": stats["fail"], "unverified": stats["unverified"],
            "fail_items": [c.get("citation") for c in stats["fail_items"]],
            "warn_items": [c.get("citation") for c in stats["warn_items"]],
        },
        "markdown": md,
        "docx_paragraphs": [p.text for p in docx.paragraphs],
        "zip": {
            "names": sorted(zf.namelist()),
            "manifest_summary": manifest.get("summary"),
            "report_md": zf.read("审查报告.md").decode("utf-8"),
            "citations_csv": zf.read("引证清单.csv").decode("utf-8-sig"),
        },
        "batch_csv": {
            "header": csv_text.splitlines()[0] if csv_text else "",
            "target_kind": target.get("kind"),
            "target_id": target.get("id"),
        },
    }


def main() -> None:
    if len(sys.argv) != 4:
        raise SystemExit(
            "usage: law-workbench-citation-probe.py <law-bench-internal-root> "
            "<fd-legal-search-mcp-root> <acc-lw-cite-1|acc-lw-cite-2>")
    lawbench_repo, legal_repo, scenario = sys.argv[1], sys.argv[2], sys.argv[3]
    if scenario == "acc-lw-cite-1":
        payload = {
            "scenario": scenario,
            "workbench": _run_workbench_verify_route(lawbench_repo),
            "mcp": _run_mcp_authority_verify(legal_repo),
        }
    elif scenario == "acc-lw-cite-2":
        payload = _run_workbench_review_and_report(lawbench_repo)
    else:
        raise SystemExit(f"unknown scenario: {scenario}")
    print(json.dumps(payload, ensure_ascii=False))


if __name__ == "__main__":
    main()