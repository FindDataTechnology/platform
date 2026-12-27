#!/usr/bin/env python3
"""authority_verify 场景探针：加载兄弟仓 fd-legal-search-mcp 的真实工具实现，
用离线假 law_db / guide_cases 数据源调用注册后的 authority_verify(text)，
并把工具返回体以 JSON 打到 stdout。

用法：
  python3 scripts/authority-verify-probe.py <fd-legal-search-mcp-root> <scenario>
  scenario ∈ {acc-st-auth-1, acc-st-auth-2}

不触网、不连库：仅 monkeypatch tools_authority 的 get_pool/fetch_all/fetch_one 为
内存假源（与兄弟仓 tests/test_tools_authority.py 同一套 SQL 路由契约）。若运行环境
未装 fastmcp，则注入最小 stub 以完成模块导入与 tool 注册，不改动被测实现。
"""
from __future__ import annotations

import importlib.util
import json
import re
import sys
import types
from datetime import datetime, timezone

_TS = datetime(2026, 9, 9, 8, 4, 29, tzinfo=timezone.utc)

_LAW_CONTENT = (
    "中华人民共和国民法典\n"
    "第一编　总则\n"
    "第一条　为了保护民事主体的合法权益，调整民事关系，维护社会和经济秩序。\n"
    "第五百七十七条　当事人一方不履行合同义务或者履行合同义务不符合约定的，应当承担继续履行、采取补救措施或者赔偿损失等违约责任。\n"
    "第五百七十八条　当事人一方明确表示或者以自己的行为表明不履行合同义务的，对方可以在履行期限届满前请求其承担违约责任。\n"
)


def _install_fastmcp_stub() -> None:
    """环境未安装 fastmcp 时注入最小 stub（只覆盖导入与 tool 注册面）。"""
    if importlib.util.find_spec("fastmcp") is not None:
        return
    m = types.ModuleType("fastmcp")

    class FastMCP:  # noqa: D401 - 仅占位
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
    """捕获 @mcp.tool 注册后的函数，直接调用即调用 authority_verify 本体。"""

    def __init__(self):
        self.tools = {}

    def tool(self, *args, **kwargs):
        def deco(fn):
            self.tools[fn.__name__] = fn
            return fn

        return deco


def _fixture(scenario: str):
    laws = [
        {
            "id": 69695, "title": "中华人民共和国民法典", "category": "法律", "type": "法律",
            "status": "有效", "publish": "2020-05-28 00:00:00", "expiry": None, "created_at": _TS,
        },
        {
            "id": 2, "title": "旧条例", "category": "行政法规", "type": "行政法规",
            "status": "已废止", "publish": "1990-01-01 00:00:00", "expiry": "2001-01-01", "created_at": _TS,
        },
    ]
    contents = {
        69695: _LAW_CONTENT,
        2: "旧条例\n第一条　本示例条例已废止。\n",
    }
    guides = [
        {
            "source_id": "1002", "case_no": 5, "doc_type": "case",
            "title": "指导案例5号：不再参照示例", "reference_status": "不再参照",
            "reference_note": "再审改判", "publish_at": "2011-03-20", "listed_at": "2011-03-20",
        },
    ]
    if scenario == "acc-st-auth-1":
        text = (
            "依据《中华人民共和国民法典》第五百七十七条承担违约责任；"
            "另引《中华人民共和国民法典》第九百九十九条；"
            "《旧条例》第一条；参照指导案例5号。"
        )
    elif scenario == "acc-st-auth-2":
        text = "《不存在的法》第一条；指导案例99号；（2021）京01民终9号。"
    else:
        raise SystemExit(f"unknown scenario: {scenario}")
    return laws, contents, guides, text


def main() -> None:
    if len(sys.argv) != 3:
        raise SystemExit("usage: authority-verify-probe.py <fd-legal-search-mcp-root> <scenario>")
    repo_root, scenario = sys.argv[1], sys.argv[2]
    sys.path.insert(0, repo_root)
    _install_fastmcp_stub()

    from fd_legal_search_mcp import tools_authority as ta
    from fd_legal_search_mcp.config import Settings

    laws, contents, guides, text = _fixture(scenario)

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
        raise AssertionError(f"假数据源未覆盖的 SQL: {sql[:120]}")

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
    result = tool(text)
    if not isinstance(result, dict) or "citations" not in result:
        raise RuntimeError(f"authority_verify 返回非预期结构: {result!r}")
    print(json.dumps({"tool": "authority_verify", "scenario": scenario, "result": result}, ensure_ascii=False))


if __name__ == "__main__":
    main()