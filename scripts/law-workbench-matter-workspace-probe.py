#!/usr/bin/env python3
"""law-workbench us-lw-matter-workspace 场景探针：加载兄弟仓 law-bench-internal 的
真实工作台实现（src/workspace/store.py / extract.py / run.py、
packs/legal/web/workspace.py（src/web/routes/workspace.py 兼容别名）与
workspace_list.html / workspace_detail.html 模板），
以最小 FastAPI 应用 + 内存假 DB 经 TestClient 走真实 HTTP 路由，把观测结果以
JSON 打到 stdout。

用法：
  python3 scripts/law-workbench-matter-workspace-probe.py <law-bench-internal-root> <scenario>
  scenario ∈ {acc-lw-matter-1, acc-lw-matter-2}

不触网、不连库、不调真实 LLM：仅把 store 层的 psycopg 连接换成内存假连接，并把
LLM 调用 _complete 与引证核验 authority.verify_citations 换成固定假件（与兄弟仓
tests/test_workspace.py 同一套离线口径）；被测的页面路由、材料上传抽取、
execute_run / add_run / store 读写与模板渲染全部是兄弟仓真实实现，不改动被测代码。
"""
from __future__ import annotations

import hashlib
import json
import re
import sys
import types
from datetime import datetime, timedelta, timezone

_BASE_TS = datetime(2026, 12, 28, 12, 0, 0, tzinfo=timezone.utc)

# 与 scripts/test-law-workbench-matter-workspace.mjs 保持同一组输入/口径常量。
MAT_A_NAME = "contract_a.txt"
MAT_B_NAME = "contract_b.txt"
MAT_A_TEXT = "甲方应按约定支付货款。违约金为合同总额的 20%。\n依据《中华人民共和国民法典》第五百七十七条。"
MAT_B_TEXT = "乙方逾期交付的，应承担违约责任。\n合同解除条款需经双方书面同意。"
QUESTIONS = ["核心结论", "法律依据", "风险等级"]
EMPTY_NAME = "empty.txt"
EMPTY_BYTES = b"   \n\t"
EMPTY_QUESTIONS = ["核心结论", "法律依据"]
SKILL_NAME = "合同风险审查"
SKILL_PROMPT = "重点审查违约金与解除条款，并提示风险等级。"
CITATION = "《中华人民共和国民法典》第五百七十七条"
VERIFY_AS_OF = "2026-12-28"
FABRICATED_SENTINEL = "不应被调用的模型回答"


class _FakeCursor:
    def __init__(self, *, rows=None, row=None, rowcount=0):
        self._rows = rows or []
        self._row = row
        self.rowcount = rowcount

    def fetchone(self):
        return self._row

    def fetchall(self):
        return self._rows


class _FakeDb:
    """覆盖 workspace.store 在事项/材料/运行/技能读写路径上发出的 SQL。"""

    def __init__(self):
        self.matters: dict[str, dict] = {}
        self.materials: list[dict] = []
        self.runs: list[dict] = []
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
            self.matters[mid] = row
            return _FakeCursor(row=row)
        if s.startswith("SELECT") and "FROM ws_matters m WHERE m.owner = %s" in s:
            (owner,) = params
            rows = [m for m in self.matters.values() if m["owner"] == owner]
            rows.sort(key=lambda m: -m["_seq"])
            out = []
            for m in rows[:200]:
                out.append({
                    **m,
                    "material_count": sum(1 for x in self.materials if x["matter_id"] == m["id"]),
                    "run_count": sum(1 for r in self.runs if r["matter_id"] == m["id"]),
                })
            return _FakeCursor(rows=out)
        if s.startswith("SELECT") and "FROM ws_matters WHERE id = %s AND owner = %s" in s:
            mid, owner = params
            row = self.matters.get(mid)
            if row is None or row["owner"] != owner:
                return _FakeCursor(row=None)
            return _FakeCursor(row=row)
        if s.startswith("UPDATE ws_matters SET updated_at"):
            (mid,) = params
            if mid in self.matters:
                self.matters[mid]["updated_at"] = self._next_ts()
            return _FakeCursor()
        if s.startswith("INSERT INTO ws_materials"):
            mid, matter_id, filename, content_type, size_bytes, sha256, text, text_status = params
            row = {
                "id": mid, "matter_id": matter_id, "filename": filename,
                "content_type": content_type, "size_bytes": size_bytes, "sha256": sha256,
                "text": text, "text_status": text_status,
                "created_at": self._next_ts(), "_seq": self._seq,
            }
            self.materials.append(row)
            return _FakeCursor(row=row)
        if s.startswith("SELECT") and "FROM ws_materials WHERE matter_id = %s ORDER BY created_at ASC" in s:
            (matter_id,) = params
            rows = sorted(
                (m for m in self.materials if m["matter_id"] == matter_id),
                key=lambda m: m["_seq"],
            )
            return _FakeCursor(rows=rows)
        if s.startswith("SELECT") and "FROM ws_materials WHERE id = %s AND matter_id = %s" in s:
            material_id, matter_id = params
            row = next(
                (m for m in self.materials
                 if m["id"] == material_id and m["matter_id"] == matter_id),
                None,
            )
            return _FakeCursor(row=row)
        if s.startswith("INSERT INTO ws_runs"):
            rid, matter_id, kind, query, status, plan, result, citations = params
            row = {
                "id": rid, "matter_id": matter_id, "kind": kind, "query": query,
                "status": status, "plan": plan, "result": result, "citations": citations,
                "created_at": self._next_ts(), "finished_at": self._next_ts(), "_seq": self._seq,
            }
            self.runs.append(row)
            return _FakeCursor(row=row)
        if s.startswith("SELECT") and "FROM ws_runs WHERE matter_id = %s ORDER BY created_at DESC LIMIT %s" in s:
            matter_id, limit = params
            rows = sorted(
                (r for r in self.runs if r["matter_id"] == matter_id),
                key=lambda r: -r["_seq"],
            )[: int(limit)]
            return _FakeCursor(rows=rows)
        if s.startswith("INSERT INTO ws_skills"):
            sid, name, description, kind, prompt, shared, owner = params
            row = {
                "id": sid, "name": name, "description": description, "kind": kind,
                "prompt": prompt, "shared": bool(shared), "owner": owner,
                "created_at": self._next_ts(), "updated_at": self._next_ts(), "_seq": self._seq,
            }
            self.skills.append(row)
            return _FakeCursor(row=row)
        if s.startswith("SELECT") and "FROM ws_skills WHERE owner = %s OR shared = TRUE" in s:
            (owner,) = params
            rows = [x for x in self.skills if x["owner"] == owner or x.get("shared")]
            rows.sort(key=lambda x: -x.get("_seq", 0))
            return _FakeCursor(rows=rows[:200])
        if s.startswith("SELECT") and "FROM ws_skills WHERE id = %s" in s:
            (sid,) = params
            row = next((x for x in self.skills if x["id"] == sid), None)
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


def _fake_verify(_text: str):
    return {
        "citations": [{
            "citation": CITATION, "kind": "statute",
            "verdict": "ok", "status": "有效", "note": "现行有效",
            "as_of": VERIFY_AS_OF,
        }],
        "summary": {"total": 1, "ok": 1, "warn": 0, "fail": 0, "unverified": 0},
        "as_of": VERIFY_AS_OF,
    }


def _answer_for(filename: str, question: str) -> str:
    return f"结论[{filename}|{question}]：乙方应支付货款。依据{CITATION}"


def _upload_input_flags(html: str) -> dict:
    tag = None
    for m in re.finditer(r"<input\b[^>]*>", html):
        candidate = m.group(0)
        if 'name="files"' in candidate:
            tag = candidate
            break
    return {
        "has_files_input": tag is not None,
        "has_multiple": bool(tag and "multiple" in tag),
    }


def _materials_snapshot(db: _FakeDb, matter_id: str) -> list[dict]:
    rows = sorted(
        (m for m in db.materials if m["matter_id"] == matter_id),
        key=lambda m: m["_seq"],
    )
    return [
        {
            "id": m["id"], "matter_id": m["matter_id"], "filename": m["filename"],
            "content_type": m["content_type"], "size_bytes": m["size_bytes"],
            "sha256": m["sha256"], "text": m["text"], "text_status": m["text_status"],
            "text_len": len(m["text"] or ""),
        }
        for m in rows
    ]


def _runs_snapshot(store, db: _FakeDb, matter_id: str) -> list[dict]:
    return [
        {
            "id": r["id"], "matter_id": r["matter_id"], "kind": r["kind"],
            "query": r["query"], "status": r["status"], "plan": r["plan"],
            "result": r["result"], "citations": r["citations"],
        }
        for r in store.list_runs(db, matter_id)
    ]


def _plan_steps(run: dict) -> list[dict]:
    return [
        {"step": s.get("step"), "status": s.get("status"), "detail": s.get("detail")}
        for s in (run.get("plan") or [])
    ]


def _run_review_cells(run: dict) -> list[dict]:
    cells = []
    for row in (run.get("result") or {}).get("rows") or []:
        for c in row.get("cells") or []:
            cells.append({
                "filename": row.get("filename"),
                "question": c.get("question"),
                "answer": c.get("answer"),
                "status": c.get("status"),
                "error": c.get("error"),
                "citations": c.get("citations") or [],
            })
    return cells


def _scenario_1(client, db: _FakeDb, store, run_mod, ws_routes, user, calls: list[str]) -> dict:
    def fake_complete(prompt: str) -> str:
        calls.append(prompt)
        fm = re.search(r"材料《([^》]+)》", prompt)
        qm = re.search(r"问题：([^\n]+)", prompt)
        filename = fm.group(1) if fm else "?"
        question = qm.group(1).strip() if qm else "?"
        return _answer_for(filename, question)

    run_mod._complete = fake_complete

    # 1) 已登录进入 /workspace：页面 200，含新建事项表单与我的事项区。
    r_list = client.get("/workspace")
    html_list = r_list.text

    # 2) 通过页面表单新建事项 → 303 跳事项详情页。
    r_create = client.post(
        "/workspace/matters",
        data={"title": "买卖合同纠纷", "cause": "买卖合同"},
        follow_redirects=False,
    )
    location = r_create.headers.get("location") or ""
    mm = re.match(r"^/workspace/(mt_[0-9a-f]{16})$", location)
    matter_id = mm.group(1) if mm else None

    # 选技能：新建一个 review_table 技能，运行 review_table 时选中它。
    r_skill = client.post(
        "/api/workspace/skills",
        json={
            "name": SKILL_NAME, "description": "合同审查技能",
            "kind": "review_table", "prompt": SKILL_PROMPT, "shared": False,
        },
    )
    skill_body = r_skill.json() if r_skill.status_code == 200 else None

    # 3) 一次上传 2 份材料（多选 files 字段）。
    r_upload = client.post(
        f"/workspace/{matter_id}/materials",
        files=[
            ("files", (MAT_A_NAME, MAT_A_TEXT.encode("utf-8"), "text/plain")),
            ("files", (MAT_B_NAME, MAT_B_TEXT.encode("utf-8"), "text/plain")),
        ],
        follow_redirects=False,
    )
    materials_after_upload = _materials_snapshot(db, matter_id)

    # 4) 发起 review_table 运行（选中技能）→ 303 跳 #runs。
    r_run = client.post(
        f"/workspace/{matter_id}/runs",
        data={
            "kind": "review_table",
            "questions": "\n".join(QUESTIONS),
            "skill_id": (skill_body or {}).get("id") or "",
            "query": "",
        },
        follow_redirects=False,
    )

    # 5) 事项详情页回看：200，展示审查表（逐条问题/结论）与摘要。
    r_detail = client.get(f"/workspace/{matter_id}")
    html_detail = r_detail.text
    detail_upload = _upload_input_flags(html_detail)

    api_matter = client.get(f"/api/workspace/matters/{matter_id}")
    api_body = api_matter.json() if api_matter.status_code == 200 else None

    r_list_after = client.get("/workspace")
    list_matter = next(
        (m for m in store.list_matters(db, user.sub) if m["id"] == matter_id), None
    )

    runs = _runs_snapshot(store, db, matter_id)
    run = runs[0] if runs else {}
    review_cells = _run_review_cells(run)

    return {
        "scenario": "acc-lw-matter-1",
        "page_list": {
            "status_code": r_list.status_code,
            "content_type": r_list.headers.get("content-type"),
            "heading_present": "事项工作台" in html_list,
            "create_heading_present": "新建事项" in html_list,
            "create_form_action_present": 'action="/workspace/matters"' in html_list,
            "title_input_present": 'name="title"' in html_list,
        },
        "create_matter": {
            "status_code": r_create.status_code,
            "location": location,
            "matter_id": matter_id,
        },
        "skill": {
            "status_code": r_skill.status_code,
            "id": (skill_body or {}).get("id"),
            "name": (skill_body or {}).get("name"),
            "kind": (skill_body or {}).get("kind"),
            "prompt": (skill_body or {}).get("prompt"),
        },
        "upload": {
            "status_code": r_upload.status_code,
            "location": r_upload.headers.get("location"),
            "materials": materials_after_upload,
        },
        "run_request": {
            "status_code": r_run.status_code,
            "location": r_run.headers.get("location"),
            "llm_call_count": len(calls),
            "all_prompts_have_skill": bool(calls) and all(SKILL_PROMPT in p for p in calls),
            "prompts_with_material_a": sum(1 for p in calls if "甲方应按约定支付货款" in p),
            "prompts_with_material_b": sum(1 for p in calls if "乙方逾期交付的" in p),
            "questions_seen": sorted({
                (re.search(r"问题：([^\n]+)", p).group(1).strip()
                 if re.search(r"问题：([^\n]+)", p) else "")
                for p in calls
            }),
        },
        "db_after": {
            "matter": list_matter,
            "materials": _materials_snapshot(db, matter_id),
            "runs": [
                {
                    "id": r["id"], "kind": r["kind"], "query": r["query"],
                    "status": r["status"], "plan_steps": _plan_steps(r),
                    "result": r["result"], "citations": r["citations"],
                }
                for r in runs
            ],
            "review_cells": review_cells,
        },
        "detail": {
            "status_code": r_detail.status_code,
            "content_type": r_detail.headers.get("content-type"),
            "title_present": "买卖合同纠纷" in html_detail,
            "cause_present": "买卖合同" in html_detail,
            "materials_heading_present": "材料（2）" in html_detail,
            "filenames_present": {
                MAT_A_NAME: MAT_A_NAME in html_detail,
                MAT_B_NAME: MAT_B_NAME in html_detail,
            },
            "upload_input": detail_upload,
            "runs_heading_present": "运行记录（1）" in html_detail,
            "run_kind_present": "review_table" in html_detail,
            "table_header_present": "<th>问题</th><th>结论</th><th>状态</th>" in html_detail,
            "questions_in_html": {q: q in html_detail for q in QUESTIONS},
            "answers_in_html": {
                _answer_for(fname, q): (_answer_for(fname, q) in html_detail)
                for fname in (MAT_A_NAME, MAT_B_NAME)
                for q in QUESTIONS
            },
            "summary_reading_present": "读取材料：2 份（问题 3 个，单元格 6）" in html_detail,
            "summary_review_step_present": "逐材料逐问题审查：全部完成" in html_detail,
            "summary_citation_present": "引证核验：共 1 条：ok 1 / warn 0 / fail 0 / unverified 0" in html_detail,
            "citation_table_heading_present": "引证核验（1 条）" in html_detail,
            "citation_text_present": CITATION in html_detail,
            "ok_badge_count": html_detail.count('<span class="badge local">ok</span>'),
        },
        "api_matter": {
            "status_code": api_matter.status_code,
            "matter_id": (api_body or {}).get("id"),
            "materials_count": len((api_body or {}).get("materials") or []),
            "runs_count": len((api_body or {}).get("runs") or []),
            "run_kind": ((api_body or {}).get("runs") or [{}])[0].get("kind"),
            "run_rows_count": len(
                (((api_body or {}).get("runs") or [{}])[0].get("result") or {}).get("rows") or []
            ),
        },
        "list_after": {
            "status_code": r_list_after.status_code,
            "title_present": "买卖合同纠纷" in r_list_after.text,
            "matter": list_matter,
        },
    }


def _scenario_2(client, db: _FakeDb, store, run_mod, ws_routes, user, calls: list[str]) -> dict:
    def fake_complete(prompt: str) -> str:
        calls.append(prompt)
        return FABRICATED_SENTINEL

    run_mod._complete = fake_complete

    r_list = client.get("/workspace")
    r_create = client.post(
        "/workspace/matters",
        data={"title": "空白材料审查", "cause": "买卖合同"},
        follow_redirects=False,
    )
    location = r_create.headers.get("location") or ""
    mm = re.match(r"^/workspace/(mt_[0-9a-f]{16})$", location)
    matter_id = mm.group(1) if mm else None

    # 上传一份抽取文本为空的材料（空白文本文件 → extract_text 返回 (None, 'empty')）。
    r_upload = client.post(
        f"/workspace/{matter_id}/materials",
        files=[("files", (EMPTY_NAME, EMPTY_BYTES, "text/plain"))],
        follow_redirects=False,
    )
    materials_after_upload = _materials_snapshot(db, matter_id)

    r_run = client.post(
        f"/workspace/{matter_id}/runs",
        data={"kind": "review_table", "questions": "\n".join(EMPTY_QUESTIONS), "query": ""},
        follow_redirects=False,
    )

    r_detail = client.get(f"/workspace/{matter_id}")
    html_detail = r_detail.text

    api_matter = client.get(f"/api/workspace/matters/{matter_id}")
    api_body = api_matter.json() if api_matter.status_code == 200 else None

    runs = _runs_snapshot(store, db, matter_id)
    run = runs[0] if runs else {}
    review_cells = _run_review_cells(run)
    error_texts = sorted({c.get("error") for c in review_cells if c.get("error")})

    return {
        "scenario": "acc-lw-matter-2",
        "page_list_status": r_list.status_code,
        "create_matter": {
            "status_code": r_create.status_code,
            "location": location,
            "matter_id": matter_id,
        },
        "upload": {
            "status_code": r_upload.status_code,
            "location": r_upload.headers.get("location"),
            "materials": materials_after_upload,
        },
        "run_request": {
            "status_code": r_run.status_code,
            "location": r_run.headers.get("location"),
            "llm_call_count": len(calls),
        },
        "db_after": {
            "materials": _materials_snapshot(db, matter_id),
            "runs": [
                {
                    "id": r["id"], "kind": r["kind"], "query": r["query"],
                    "status": r["status"], "plan_steps": _plan_steps(r),
                    "result": r["result"], "citations": r["citations"],
                }
                for r in runs
            ],
            "review_cells": review_cells,
            "error_texts": error_texts,
        },
        "detail": {
            "status_code": r_detail.status_code,
            "content_type": r_detail.headers.get("content-type"),
            "title_present": "空白材料审查" in html_detail,
            "filename_present": EMPTY_NAME in html_detail,
            "text_status_empty_present": "<span class=\"badge\">empty</span>" in html_detail,
            "error_text_present": all(err in html_detail for err in error_texts) if error_texts else False,
            "unavailable_badge_present": '<span class="badge">unavailable</span>' in html_detail,
            "fabricated_answer_present": FABRICATED_SENTINEL in html_detail,
            "runs_heading_present": "运行记录（1）" in html_detail,
        },
        "api_matter": {
            "status_code": api_matter.status_code,
            "matter_id": (api_body or {}).get("id"),
            "materials_count": len((api_body or {}).get("materials") or []),
            "runs_count": len((api_body or {}).get("runs") or []),
        },
    }


def main() -> None:
    if len(sys.argv) != 3:
        raise SystemExit(
            "usage: law-workbench-matter-workspace-probe.py <law-bench-internal-root> <scenario>"
        )
    repo_root, scenario = sys.argv[1], sys.argv[2]
    sys.path.insert(0, repo_root)

    from src.web.auth.deps import User
    from src.workspace import run as run_mod
    from src.workspace import store
    from src.web.routes import workspace as ws_routes

    user = User(
        sub="alice", name="alice", email="alice@example.com",
        scopes=["content:read", "content:write"], channel="cookie",
    )
    db = _FakeDb()
    client = _build_client(db, user)

    # 离线假件：不调真实 LLM、不连法规库；只替换外部依赖，不替换被测逻辑。
    ws_routes.authority.verify_citations = _fake_verify
    calls: list[str] = []

    if scenario == "acc-lw-matter-1":
        payload = _scenario_1(client, db, store, run_mod, ws_routes, user, calls)
        print(json.dumps(payload, ensure_ascii=False))
        return
    if scenario == "acc-lw-matter-2":
        payload = _scenario_2(client, db, store, run_mod, ws_routes, user, calls)
        print(json.dumps(payload, ensure_ascii=False))
        return
    raise SystemExit(f"unknown scenario: {scenario}")


if __name__ == "__main__":
    main()