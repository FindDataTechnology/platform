#!/usr/bin/env python3
"""law-workbench us-lw-skills-builder 场景探针：加载兄弟仓 law-bench-internal 的
真实工作台实现（src/workspace/packs.py 的 SKILL_TEMPLATES / install_skill_template、
src/workspace/store.py 的 skills 读写、src/web/routes/workspace.py 的 /skills 页面与
/skills/from-template、/skills/{id}/edit 路由、/api/workspace/skill-templates 路由，
以及 skills.html 模板），用最小 FastAPI 应用 + 内存假 DB 经 TestClient 走真实 HTTP
路由，把观测结果以 JSON 打到 stdout。

用法：
  python3 scripts/law-workbench-skills-builder-probe.py <law-bench-internal-root> <scenario>
  scenario ∈ {acc-lw-skill-1, acc-lw-skill-2}

不触网、不连库、不调真实 LLM：仅把 store 层的 psycopg 连接换成内存假连接、把鉴权
依赖替换为固定测试身份（alice / bob，content:read + content:write）；被测的
SKILL_TEMPLATES / install_skill_template / store 读写 / 路由处理器与模板渲染全部是
兄弟仓真实实现，不改动被测代码。
"""
from __future__ import annotations

import json
import sys
from datetime import datetime, timedelta, timezone

_BASE_TS = datetime(2026, 12, 28, 12, 0, 0, tzinfo=timezone.utc)
_TEMPLATE_KEYS = [
    "contract_risk", "liquidated_damages", "labor_contract",
    "privacy_compliance", "loan_review", "evidence_check",
]
_TEMPLATE_NAMES = [
    "合同风险审查", "违约金条款审查", "劳动合同审查",
    "个人信息合规审查", "借贷合同审查", "证据与引证核查",
]


class _FakeCursor:
    def __init__(self, *, rows=None, row=None):
        self._rows = rows or []
        self._row = row

    def fetchone(self):
        return self._row

    def fetchall(self):
        return self._rows


class _FakeDb:
    """覆盖 skills 读写路径（list/get/create/update）发出的真实 store SQL。"""

    def __init__(self):
        self.skills: list[dict] = []
        self._seq = 0

    def _next_ts(self) -> datetime:
        self._seq += 1
        return _BASE_TS + timedelta(seconds=self._seq)

    def commit(self):
        return None

    def execute(self, sql: str, params=()):
        s = " ".join(str(sql).split())
        if s.startswith("INSERT INTO ws_skills"):
            sid, name, description, kind, prompt, shared, owner = params
            row = {
                "id": sid, "name": name, "description": description, "kind": kind,
                "prompt": prompt, "shared": bool(shared), "owner": owner,
                "created_at": self._next_ts(), "updated_at": self._next_ts(), "_seq": self._seq,
            }
            self.skills.append(row)
            return _FakeCursor(row=row)
        if s.startswith("SELECT") and "FROM ws_skills WHERE id = %s" in s:
            (skill_id,) = params
            row = next((x for x in self.skills if x["id"] == skill_id), None)
            return _FakeCursor(row=row)
        if s.startswith("SELECT") and "FROM ws_skills WHERE owner = %s OR shared = TRUE" in s:
            (owner,) = params
            rows = [x for x in self.skills if x["owner"] == owner or x.get("shared")]
            rows.sort(key=lambda x: x.get("_seq", 0), reverse=True)
            return _FakeCursor(rows=rows[:200])
        if s.startswith("UPDATE ws_skills SET"):
            name, description, kind, prompt, shared, skill_id, owner = params
            row = next(
                (x for x in self.skills if x["id"] == skill_id and x["owner"] == owner),
                None,
            )
            if row is None:
                return _FakeCursor(row=None)
            row["name"] = name
            row["description"] = description
            row["kind"] = kind
            row["prompt"] = prompt
            row["shared"] = bool(shared)
            row["updated_at"] = self._next_ts()
            return _FakeCursor(row=dict(row))
        raise AssertionError(f"假 DB 未覆盖的 SQL: {s[:160]}")


class _Identity:
    """可切换的当前登录身份（owner=alice / 非 owner=bob 共用同一个假 DB）。"""

    def __init__(self, user):
        self.user = user


def _user(sub: str, name: str):
    from src.web.auth.deps import User

    return User(
        sub=sub, name=name, email=f"{name}@example.com",
        scopes=["content:read", "content:write"], channel="cookie",
    )


def _build_client(db: _FakeDb, identity: _Identity):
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
    app.dependency_overrides[get_current_user] = lambda: identity.user
    app.dependency_overrides[get_db] = lambda: db
    # 模板上下文里的「我的域」导航会在有登录身份时懒调 deps.get_db；指向同一假 DB，
    # 避免探针触网/连库（list_domains 在假 DB 上抛错会被上下文处理器 fail-safe 吞掉）。
    web_deps.get_db = lambda: db

    @app.middleware("http")
    async def _attach_user(request, call_next):
        request.state.user = identity.user
        return await call_next(request)

    return TestClient(app)


def _template_summary(tpl: dict) -> dict:
    return {
        "key": tpl.get("key"),
        "name": tpl.get("name"),
        "kind": tpl.get("kind"),
        "description": tpl.get("description"),
        "prompt": tpl.get("prompt"),
    }


def _skill_snapshot(db: _FakeDb) -> list[dict]:
    return [
        {
            "id": s["id"], "name": s["name"], "description": s["description"],
            "kind": s["kind"], "prompt": s["prompt"], "shared": bool(s["shared"]),
            "owner": s["owner"],
        }
        for s in db.skills
    ]


def _scenario_1(client, packs, db: _FakeDb) -> dict:
    templates = [_template_summary(t) for t in packs.SKILL_TEMPLATES]

    # 入口 1：GET /skills 页面（模板库区列出 6 个模板及一键启用表单）
    r_page = client.get("/skills")
    html_page = r_page.text
    page = {
        "status_code": r_page.status_code,
        "content_type": r_page.headers.get("content-type"),
        "heading_present": "Skills Builder" in html_page,
        "template_heading_present": (
            f"技能模板库（{len(templates)} 个，一键启用）" in html_page
        ),
        "templates_rendered": [
            {
                "key": t["key"],
                "name": t["name"],
                "name_in_html": bool(t["name"] and t["name"] in html_page),
                "key_input_in_html": f'name="template_key" value="{t["key"]}"' in html_page,
                "form_action_present": 'action="/skills/from-template"' in html_page,
            }
            for t in templates
        ],
    }

    # 入口 2：GET /api/workspace/skill-templates JSON
    r_api = client.get("/api/workspace/skill-templates")
    api_body = r_api.json() if r_api.status_code == 200 else None
    api_list = {
        "status_code": r_api.status_code,
        "content_type": r_api.headers.get("content-type"),
        "templates": [
            _template_summary(t) for t in (api_body or {}).get("templates") or []
        ],
    }

    template_key = "contract_risk"

    # 首次安装：POST /skills/from-template
    r_first = client.post(
        "/skills/from-template",
        data={"template_key": template_key},
        follow_redirects=False,
    )
    first = {
        "status_code": r_first.status_code,
        "location": r_first.headers.get("location"),
        "db_after": _skill_snapshot(db),
    }

    # 重复安装同一模板：幂等跳过，不产生重名技能
    r_second = client.post(
        "/skills/from-template",
        data={"template_key": template_key},
        follow_redirects=False,
    )
    second = {
        "status_code": r_second.status_code,
        "location": r_second.headers.get("location"),
        "db_after": _skill_snapshot(db),
    }

    # 安装后的 /skills 页面：提示横幅 + 技能列表展示已安装技能
    r_page_after = client.get("/skills?installed=1&skipped=0")
    html_after = r_page_after.text
    installed_id = second["db_after"][0]["id"] if second["db_after"] else ""
    page_after = {
        "status_code": r_page_after.status_code,
        "installed_banner_present": "已启用 1 个技能（跳过已存在 0 个）。" in html_after,
        "skills_heading_present": "技能（1）" in html_after,
        "installed_skill_id_in_html": bool(installed_id and installed_id in html_after),
        "installed_skill_name_in_html": "合同风险审查" in html_after,
    }

    # 未知模板：303 ?err=template，不落库
    r_unknown = client.post(
        "/skills/from-template",
        data={"template_key": "no_such_template"},
        follow_redirects=False,
    )
    unknown = {
        "status_code": r_unknown.status_code,
        "location": r_unknown.headers.get("location"),
        "db_after": _skill_snapshot(db),
    }

    return {
        "scenario": "acc-lw-skill-1",
        "expected_template_keys": list(_TEMPLATE_KEYS),
        "expected_template_names": list(_TEMPLATE_NAMES),
        "templates": templates,
        "page_list": page,
        "api_list": api_list,
        "install_first": first,
        "install_second": second,
        "page_after_install": page_after,
        "install_unknown": unknown,
    }


def _scenario_2(client, identity: _Identity, db: _FakeDb) -> dict:
    # 前提：一个已存在的技能（alice 名下，经真实 POST /skills 创建）
    r_create = client.post(
        "/skills",
        data={
            "name": "团队审查口径",
            "description": "原说明",
            "kind": "review_table",
            "prompt": "原审阅要求",
        },
        follow_redirects=False,
    )
    after_create = _skill_snapshot(db)
    skill_id = after_create[0]["id"] if after_create else ""

    r_list_pre = client.get("/api/workspace/skills")
    list_pre = r_list_pre.json() if r_list_pre.status_code == 200 else None

    # owner（alice）调 POST /skills/{id}/edit
    r_owner_edit = client.post(
        f"/skills/{skill_id}/edit",
        data={
            "name": "团队审查口径 v2",
            "description": "更新后的口径",
            "kind": "verify",
            "prompt": "重点检查违约金与解除条款",
            "shared": "1",
        },
        follow_redirects=False,
    )
    after_owner = _skill_snapshot(db)

    # 持久化回读：GET /api/workspace/skills 与 GET /skills?updated=1
    r_list_after = client.get("/api/workspace/skills")
    list_after = r_list_after.json() if r_list_after.status_code == 200 else None
    r_page_updated = client.get("/skills?updated=1")
    html_updated = r_page_updated.text

    # 非 owner（bob）调同一路由：拒绝且不修改技能
    identity.user = _user("bob", "bob")
    r_nonowner_edit = client.post(
        f"/skills/{skill_id}/edit",
        data={
            "name": "被越权改名",
            "description": "越权修改",
            "kind": "research",
            "prompt": "越权改写",
            "shared": "1",
        },
        follow_redirects=False,
    )
    after_nonowner = _skill_snapshot(db)

    return {
        "scenario": "acc-lw-skill-2",
        "skill_id": skill_id,
        "create": {
            "status_code": r_create.status_code,
            "location": r_create.headers.get("location"),
            "db_after": after_create,
        },
        "list_pre": {
            "status_code": r_list_pre.status_code,
            "skills": (list_pre or {}).get("skills"),
        },
        "owner_edit": {
            "status_code": r_owner_edit.status_code,
            "location": r_owner_edit.headers.get("location"),
            "db_after": after_owner,
        },
        "list_after": {
            "status_code": r_list_after.status_code,
            "skills": (list_after or {}).get("skills"),
        },
        "page_updated": {
            "status_code": r_page_updated.status_code,
            "updated_banner_present": "已保存修改。" in html_updated,
            "updated_name_in_html": "团队审查口径 v2" in html_updated,
            "updated_description_in_html": "更新后的口径" in html_updated,
        },
        "nonowner_edit": {
            "status_code": r_nonowner_edit.status_code,
            "location": r_nonowner_edit.headers.get("location"),
            "db_after": after_nonowner,
        },
    }


def main() -> None:
    if len(sys.argv) != 3:
        raise SystemExit(
            "usage: law-workbench-skills-builder-probe.py <law-bench-internal-root> <scenario>"
        )
    repo_root, scenario = sys.argv[1], sys.argv[2]
    sys.path.insert(0, repo_root)

    from src.workspace import packs

    db = _FakeDb()
    identity = _Identity(_user("alice", "alice"))
    client = _build_client(db, identity)

    if scenario == "acc-lw-skill-1":
        payload = _scenario_1(client, packs, db)
        print(json.dumps(payload, ensure_ascii=False))
        return
    if scenario == "acc-lw-skill-2":
        payload = _scenario_2(client, identity, db)
        print(json.dumps(payload, ensure_ascii=False))
        return
    raise SystemExit(f"unknown scenario: {scenario}")


if __name__ == "__main__":
    main()