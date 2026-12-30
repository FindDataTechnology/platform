#!/usr/bin/env python3
"""law-workbench us-lw-industry-packs 场景探针：加载兄弟仓 law-bench-internal 的
真实工作台实现（src/workspace/packs.py 的 INDUSTRY_PACKS / install_pack /
create_pack_matter、src/web/routes/workspace.py 的 /packs 页面与
/api/workspace/packs 路由），用最小 FastAPI 应用 + 内存假 DB 经 TestClient
走真实 HTTP 路由，把观测结果以 JSON 打到 stdout。

用法：
  python3 scripts/law-workbench-industry-packs-probe.py <law-bench-internal-root> <scenario>
  scenario ∈ {acc-lw-indpack-1, acc-lw-indpack-2}

不触网、不连库、不调真实 LLM：仅把 store 层的 psycopg 连接换成内存假连接、把鉴权
依赖替换为固定测试身份（alice，content:read + content:write）；被测的
INDUSTRY_PACKS / install_pack / create_pack_matter / 路由处理器与模板渲染全部是
兄弟仓真实实现，不改动被测代码。
"""
from __future__ import annotations

import json
import re
import sys
from datetime import datetime, timedelta, timezone

_BASE_TS = datetime(2026, 12, 28, 12, 0, 0, tzinfo=timezone.utc)
_PACK_KEYS = ["construction", "ecommerce", "education", "medical", "hr", "finance"]


class _FakeCursor:
    def __init__(self, *, rows=None, row=None):
        self._rows = rows or []
        self._row = row

    def fetchone(self):
        return self._row

    def fetchall(self):
        return self._rows


class _FakeDb:
    """覆盖 packs.install_pack / create_pack_matter 在技能与事项读写路径上发出的 SQL。"""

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
        if s.startswith("SELECT") and "FROM ws_skills WHERE owner = %s OR shared = TRUE" in s:
            (owner,) = params
            rows = [x for x in self.skills if x["owner"] == owner or x.get("shared")]
            rows.sort(key=lambda x: x.get("_seq", 0), reverse=True)
            return _FakeCursor(rows=rows[:200])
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


def _pack_summary(pack: dict) -> dict:
    return {
        "key": pack.get("key"),
        "name": pack.get("name"),
        "description": pack.get("description"),
        "causes": list(pack.get("causes") or []),
        "questions": list(pack.get("questions") or []),
        "skills": [
            {
                "name": s.get("name"),
                "kind": s.get("kind"),
                "description": s.get("description"),
                "prompt": s.get("prompt"),
            }
            for s in (pack.get("skills") or [])
        ],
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


def _skill_name_set(skills: list[dict]) -> set[str]:
    return {s["name"] for s in skills}


def _scenario_1(client, packs, db: _FakeDb) -> dict:
    r_page = client.get("/packs")
    html_page = r_page.text
    links = []
    for href in re.findall(r'href="(/packs/[a-z]+)"', html_page):
        if href not in links:
            links.append(href)
    packs_rendered = []
    for p in packs.INDUSTRY_PACKS:
        key = p["key"]
        badge = f"{len(p.get('skills') or [])} 个技能"
        packs_rendered.append({
            "key": key,
            "name": p["name"],
            "description": p.get("description"),
            "name_in_html": p["name"] in html_page,
            "description_in_html": bool(p.get("description") and p["description"] in html_page),
            "detail_link_in_html": f'href="/packs/{key}"' in html_page,
            "skill_badge": badge if badge in html_page else None,
        })

    r_api = client.get("/api/workspace/packs")
    api_body = r_api.json() if r_api.status_code == 200 else None

    r_install_1 = client.post("/api/workspace/packs/construction/install")
    body_1 = r_install_1.json() if r_install_1.status_code == 200 else None
    after_1 = _db_snapshot(db)

    r_install_2 = client.post("/api/workspace/packs/construction/install")
    body_2 = r_install_2.json() if r_install_2.status_code == 200 else None
    after_2 = _db_snapshot(db)

    r_unknown = client.post("/api/workspace/packs/nope/install")
    after_unknown = _db_snapshot(db)

    return {
        "scenario": "acc-lw-indpack-1",
        "page_list": {
            "status_code": r_page.status_code,
            "content_type": r_page.headers.get("content-type"),
            "heading_present": "垂直行业包" in html_page,
            "pack_links": links,
            "packs_rendered": packs_rendered,
        },
        "api_list": {
            "status_code": r_api.status_code,
            "content_type": r_api.headers.get("content-type"),
            "packs": [_pack_summary(p) for p in (api_body or {}).get("packs") or []],
        },
        "install_first": {
            "status_code": r_install_1.status_code,
            "content_type": r_install_1.headers.get("content-type"),
            "body": body_1,
            "db_after": after_1,
        },
        "install_second": {
            "status_code": r_install_2.status_code,
            "content_type": r_install_2.headers.get("content-type"),
            "body": body_2,
            "db_after": after_2,
        },
        "install_unknown": {
            "status_code": r_unknown.status_code,
            "body": r_unknown.json() if r_unknown.status_code != 200 else None,
            "db_after": after_unknown,
        },
    }


def _scenario_2(client, packs, db: _FakeDb) -> dict:
    # 前提：行业包 construction 可见（列表 API 含之，详情页 200）。
    r_list = client.get("/api/workspace/packs")
    listed = r_list.json() if r_list.status_code == 200 else {}
    construction = next(
        (p for p in listed.get("packs") or [] if p.get("key") == "construction"), None
    )
    r_detail_pre = client.get("/packs/construction")

    # 预置对应行业技能：安装 construction 包（幂等，owner=当前用户）。
    r_install = client.post("/api/workspace/packs/construction/install")
    install_body = r_install.json() if r_install.status_code == 200 else None

    # 主场景：POST /api/workspace/packs/construction/matters
    r_post = client.post("/api/workspace/packs/construction/matters")
    post_body = r_post.json() if r_post.status_code == 200 else None
    after_post = _db_snapshot(db)

    # 打开 /packs/construction 页面：200 且展示行业专属技能。
    r_detail = client.get("/packs/construction")
    html_detail = r_detail.text
    pack = next((p for p in packs.INDUSTRY_PACKS if p["key"] == "construction"), None)
    detail_skills = []
    for s in (pack or {}).get("skills") or []:
        detail_skills.append({
            "name": s["name"],
            "kind": s["kind"],
            "description": s["description"],
            "prompt": s["prompt"],
            "name_in_html": s["name"] in html_detail,
            "kind_in_html": s["kind"] in html_detail,
            "description_in_html": bool(s["description"] and s["description"] in html_detail),
            "prompt_in_html": s["prompt"] in html_detail,
        })

    # 未知行业包：POST matters → 404，不落库。
    r_unknown = client.post("/api/workspace/packs/nope/matters")
    after_unknown = _db_snapshot(db)

    # 页面表单入口：POST /packs/construction/matters（带标题）→ 303 跳事项页。
    r_form = client.post(
        "/packs/construction/matters",
        data={"title": "我的施工项目"},
        follow_redirects=False,
    )
    after_form = _db_snapshot(db)

    return {
        "scenario": "acc-lw-indpack-2",
        "pack_visible": {
            "list_status": r_list.status_code,
            "api_has_construction": construction is not None,
            "api_construction_name": (construction or {}).get("name"),
            "detail_pre_status": r_detail_pre.status_code,
            "detail_pre_name_present": "建筑工程施工" in r_detail_pre.text,
        },
        "pack_definition": _pack_summary(pack or {}),
        "install_pre": {
            "status_code": r_install.status_code,
            "body": install_body,
        },
        "post_matter": {
            "status_code": r_post.status_code,
            "content_type": r_post.headers.get("content-type"),
            "body": post_body,
            "db_after": after_post,
        },
        "detail": {
            "status_code": r_detail.status_code,
            "content_type": r_detail.headers.get("content-type"),
            "name_present": "建筑工程施工" in html_detail,
            "description_present": bool(pack and pack["description"] in html_detail),
            "causes_text_present": bool(pack and "、".join(pack["causes"]) in html_detail),
            "questions_text_present": bool(pack and "、".join(pack["questions"]) in html_detail),
            "skill_heading_present": bool(pack and f"行业专属技能（{len(pack['skills'])}）" in html_detail),
            "skills": detail_skills,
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
            "usage: law-workbench-industry-packs-probe.py <law-bench-internal-root> <scenario>"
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

    if scenario == "acc-lw-indpack-1":
        payload = _scenario_1(client, packs, db)
        print(json.dumps(payload, ensure_ascii=False))
        return
    if scenario == "acc-lw-indpack-2":
        payload = _scenario_2(client, packs, db)
        print(json.dumps(payload, ensure_ascii=False))
        return
    raise SystemExit(f"unknown scenario: {scenario}")


if __name__ == "__main__":
    main()