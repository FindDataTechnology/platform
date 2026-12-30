#!/usr/bin/env python3
"""law-workbench us-lw-compliance-selfcheck 场景探针：加载兄弟仓 law-bench-internal 的
真实工作台实现（src/workspace/packs.py 的 COMPLIANCE_MODULES / create_compliance_matter、
src/web/routes/workspace.py 的 /compliance 页面与 /api/workspace/compliance 路由），
用最小 FastAPI 应用 + 内存假 DB 经 TestClient 走真实 HTTP 路由，把观测结果以 JSON
打到 stdout。

用法：
  python3 scripts/law-workbench-compliance-probe.py <law-bench-internal-root> <scenario>
  scenario ∈ {acc-lw-comp-1, acc-lw-comp-2}

不触网、不连库、不调真实 LLM：仅把 store 层的 psycopg 连接换成内存假连接、把鉴权
依赖替换为固定测试身份（alice，content:read + content:write）；被测的 COMPLIANCE_MODULES /
get_compliance_module / create_compliance_matter / 路由处理器与模板渲染全部是兄弟仓
真实实现，不改动被测代码。
"""
from __future__ import annotations

import json
import re
import sys
from datetime import datetime, timedelta, timezone

_BASE_TS = datetime(2026, 12, 27, 12, 0, 0, tzinfo=timezone.utc)
_MODULE_KEYS = ["labor", "data", "contract", "anticorruption", "ip", "advertising"]


class _FakeCursor:
    def __init__(self, *, rows=None, row=None):
        self._rows = rows or []
        self._row = row

    def fetchone(self):
        return self._row

    def fetchall(self):
        return self._rows


class _FakeDb:
    """覆盖 packs.create_compliance_matter 在事项/技能写入路径上发出的 SQL。"""

    def __init__(self):
        self.matters: list[dict] = []
        self.skills: list[dict] = []
        self._seq = 0

    def _next_ts(self) -> datetime:
        self._seq += 1
        return _BASE_TS + timedelta(seconds=self._seq)

    def commit(self):
        return None

    def execute(self, sql: str, params=()):
        s = " ".join(str(sql).split())
        if s.startswith("INSERT INTO ws_matters"):
            mid, title, cause, owner = params
            row = {
                "id": mid, "title": title, "cause": cause, "status": "open", "owner": owner,
                "created_at": self._next_ts(), "updated_at": self._next_ts(), "_seq": self._seq,
            }
            self.matters.append(row)
            return _FakeCursor(row=row)
        if s.startswith("SELECT") and "FROM ws_matters WHERE id = %s AND owner = %s" in s:
            mid, owner = params
            row = next((m for m in self.matters if m["id"] == mid and m["owner"] == owner), None)
            return _FakeCursor(row=row)
        if s.startswith("INSERT INTO ws_skills"):
            sid, name, description, kind, prompt, shared, owner = params
            row = {
                "id": sid, "name": name, "description": description, "kind": kind,
                "prompt": prompt, "shared": bool(shared), "owner": owner,
                "created_at": self._next_ts(), "updated_at": self._next_ts(), "_seq": self._seq,
            }
            self.skills.append(row)
            return _FakeCursor(row=row)
        raise AssertionError(f"假 DB 未覆盖的 SQL: {s[:160]}")


def _build_client(db: _FakeDb, user):
    from fastapi import FastAPI
    from fastapi.staticfiles import StaticFiles
    from fastapi.testclient import TestClient

    from src.web import deps as web_deps
    from src.web.auth.deps import get_current_user
    from src.web.deps import get_db
    from src.web.paths import STATIC_DIR
    from src.web.routes import workspace as ws_routes

    app = FastAPI()
    app.mount("/static", StaticFiles(directory=str(STATIC_DIR)), name="static")
    app.include_router(ws_routes.router)
    app.include_router(ws_routes.api_router)
    app.dependency_overrides[get_current_user] = lambda: user
    app.dependency_overrides[get_db] = lambda: db
    # 模板上下文里的「我的域」导航会在有登录身份时懒调 deps.get_db；指向同一假 DB，
    # 避免探针触网/连库（list_domains 在假 DB 上抛错会被上下文处理器 fail-safe 吞掉）。
    web_deps.get_db = lambda: db

    @app.middleware("http")
    async def _attach_user(request, call_next):
        request.state.user = user
        return await call_next(request)

    return TestClient(app)


def _module_summary(module: dict) -> dict:
    items = module.get("items") or []
    return {
        "key": module.get("key"),
        "name": module.get("name"),
        "description": module.get("description"),
        "items_count": len(items),
        "items": [
            {
                "title": it.get("title"),
                "requirement": it.get("requirement"),
                "basis": it.get("basis"),
            }
            for it in items
        ],
    }


def _scenario_1(client, packs) -> dict:
    r_list = client.get("/compliance")
    html_list = r_list.text
    links = []
    for href in re.findall(r'href="(/compliance/[a-z]+)"', html_list):
        if href not in links:
            links.append(href)
    modules_rendered = []
    for m in packs.COMPLIANCE_MODULES:
        key = m["key"]
        badge = f"{len(m.get('items') or [])} 项检查"
        modules_rendered.append({
            "key": key,
            "name": m["name"],
            "name_in_html": m["name"] in html_list,
            "detail_link_in_html": f'href="/compliance/{key}"' in html_list,
            "item_badge": badge if badge in html_list else None,
        })

    r_api = client.get("/api/workspace/compliance")
    api_body = r_api.json() if r_api.status_code == 200 else None

    r_detail = client.get("/compliance/labor")
    html_detail = r_detail.text
    mod = packs.get_compliance_module("labor")
    detail_items = []
    for it in (mod or {}).get("items") or []:
        detail_items.append({
            "title": it["title"],
            "requirement": it["requirement"],
            "basis": it["basis"],
            "title_in_html": it["title"] in html_detail,
            "requirement_in_html": it["requirement"] in html_detail,
            "basis_in_html": it["basis"] in html_detail,
        })

    r_unknown = client.get("/compliance/nope")

    return {
        "scenario": "acc-lw-comp-1",
        "page_list": {
            "status_code": r_list.status_code,
            "content_type": r_list.headers.get("content-type"),
            "heading_present": "企业合规自查" in html_list,
            "module_links": links,
            "modules_rendered": modules_rendered,
        },
        "api_list": {
            "status_code": r_api.status_code,
            "content_type": r_api.headers.get("content-type"),
            "body": api_body,
        },
        "detail": {
            "status_code": r_detail.status_code,
            "content_type": r_detail.headers.get("content-type"),
            "module_key": "labor",
            "name": mod.get("name") if mod else None,
            "name_in_html": bool(mod and mod["name"] in html_detail),
            "checklist_heading_present": "自查清单（6 项）" in html_detail,
            "items": detail_items,
        },
        "unknown_module_status": r_unknown.status_code,
    }


def _db_snapshot(db: _FakeDb) -> dict:
    return {
        "matters": [
            {"id": m["id"], "title": m["title"], "cause": m["cause"], "owner": m["owner"]}
            for m in db.matters
        ],
        "skills": [
            {
                "id": s["id"], "name": s["name"], "description": s["description"],
                "kind": s["kind"], "prompt": s["prompt"], "shared": bool(s["shared"]),
                "owner": s["owner"],
            }
            for s in db.skills
        ],
    }


def _scenario_2(client, packs, db: _FakeDb) -> dict:
    # 前提：模块 labor 可见（页面 200 且 API 列表含 labor）。
    r_detail = client.get("/compliance/labor")
    r_api_list = client.get("/api/workspace/compliance")
    api_modules = (r_api_list.json() if r_api_list.status_code == 200 else {}).get("modules") or []
    labor_api = next((m for m in api_modules if m.get("key") == "labor"), None)
    mod_labor = packs.get_compliance_module("labor")

    # 主场景：POST /api/workspace/compliance/labor/matters
    r_post = client.post("/api/workspace/compliance/labor/matters")
    post_body = r_post.json() if r_post.status_code == 200 else None
    after_post = _db_snapshot(db)

    # 未知模块：POST /api/workspace/compliance/nope/matters → 404，不落库。
    r_unknown = client.post("/api/workspace/compliance/nope/matters")
    after_unknown = _db_snapshot(db)

    # 页面表单入口：POST /compliance/labor/matters（带标题）→ 303 跳事项页并预选技能。
    r_form = client.post(
        "/compliance/labor/matters",
        data={"title": "劳动用工专项自查"},
        follow_redirects=False,
    )
    after_form = _db_snapshot(db)

    return {
        "scenario": "acc-lw-comp-2",
        "module_visible": {
            "detail_status": r_detail.status_code,
            "api_status": r_api_list.status_code,
            "api_has_labor": labor_api is not None,
            "api_labor_items_count": len((labor_api or {}).get("items") or []),
            "detail_labor_title_present": bool(mod_labor and mod_labor["name"] in r_detail.text),
        },
        "labor_checklist": [
            {"title": it["title"], "requirement": it["requirement"], "basis": it["basis"]}
            for it in (mod_labor or {}).get("items") or []
        ],
        "post_matter": {
            "status_code": r_post.status_code,
            "content_type": r_post.headers.get("content-type"),
            "body": post_body,
            "db_after": after_post,
        },
        "post_unknown": {
            "status_code": r_unknown.status_code,
            "body": r_unknown.json() if r_unknown.status_code != 200 else None,
            "db_after": after_unknown,
        },
        "form_post": {
            "status_code": r_form.status_code,
            "location": r_form.headers.get("location"),
            "db_after": after_form,
        },
    }


def main() -> None:
    if len(sys.argv) != 3:
        raise SystemExit(
            "usage: law-workbench-compliance-probe.py <law-bench-internal-root> <scenario>"
        )
    repo_root, scenario = sys.argv[1], sys.argv[2]
    sys.path.insert(0, repo_root)

    from src.web.auth.deps import User
    from src.workspace import packs

    user = User(
        sub="alice", name="alice", email="alice@example.com",
        scopes=["content:read", "content:write"], channel="cookie",
    )
    db = _FakeDb()
    client = _build_client(db, user)

    if scenario == "acc-lw-comp-1":
        payload = _scenario_1(client, packs)
        print(json.dumps(payload, ensure_ascii=False))
        return
    if scenario == "acc-lw-comp-2":
        payload = _scenario_2(client, packs, db)
        print(json.dumps(payload, ensure_ascii=False))
        return
    raise SystemExit(f"unknown scenario: {scenario}")


if __name__ == "__main__":
    main()