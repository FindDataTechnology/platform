#!/usr/bin/env python3
"""law-workbench us-lw-tracked-revision 场景探针：加载兄弟仓 law-bench-internal 的
真实工作台实现（src/workspace/revisions.py、run.py、store.py 与
src/web/routes/workspace.py），以内存假 DB 驱动真实路由 api_run / workspace_export
的 fmt=docx-rev 导出与 404 分支，把观测结果以 JSON 打到 stdout。

用法：
  python3 scripts/law-workbench-tracked-revision-probe.py <law-bench-internal-root> <scenario>
  scenario ∈ {acc-lw-docx-1, acc-lw-docx-2}

不触网、不连库、不调真实 LLM：仅把 store 层的 psycopg 连接换成内存假连接，并把
LLM 调用 _complete 与引证核验 authority.verify_citations 换成固定假件（与兄弟仓
tests/test_workspace_extras.py 同一套离线口径）；被测的 build_tracked_docx /
pick_review_run / pick_material / workspace_export 全部是兄弟仓真实实现，不修改被测代码。
"""
from __future__ import annotations

import hashlib
import io
import json
import re
import sys
import types
import xml.etree.ElementTree as ET
import zipfile
from datetime import datetime, timedelta, timezone

from fastapi import HTTPException

W_NS = "http://schemas.openxmlformats.org/wordprocessingml/2006/main"
W = f"{{{W_NS}}}"

_BASE_TS = datetime(2026, 12, 28, 12, 0, 0, tzinfo=timezone.utc)

MATTER_TITLE = "买卖合同纠纷"
MATTER_CAUSE = "买卖合同"
SCAN_NAME = "扫描件.pdf"
MAT_A_NAME = "买卖合同.txt"
MAT_A_LINES = ["第一条 标的物：生产设备一批", "第二条 付款：验收合格后 30 日内支付货款"]
MAT_A_TEXT = "\n".join(MAT_A_LINES)
MAT_B_NAME = "补充协议.txt"
MAT_B_LINES = ["第一条 违约金：按日万分之五计算", "第二条 争议解决：提交深圳国际仲裁院仲裁"]
MAT_B_TEXT = "\n".join(MAT_B_LINES)
QUESTIONS = ["核心结论", "法律依据"]

CITE_OK = {
    "citation": "《中华人民共和国民法典》第五百七十七条", "kind": "statute",
    "verdict": "ok", "status": "有效", "note": "现行有效", "as_of": "2026-12-28",
}
CITE_WARN = {
    "citation": "《中华人民共和国行政处罚法》第三十七条", "kind": "statute",
    "verdict": "warn", "status": "需复核", "note": "条号待人工复核", "as_of": "2026-12-28",
}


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
    """覆盖 workspace.store 在事项/材料/运行读写路径上发出的 SQL。"""

    def __init__(self):
        self.matters: dict[str, dict] = {}
        self.materials: list[dict] = []
        self.runs: list[dict] = []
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
        raise AssertionError(f"假 DB 未覆盖的 SQL: {s[:160]}")


def _fake_complete(prompt: str) -> str:
    """按材料名与问题返回可区分的固定回答（不调真实 LLM）。"""
    m = re.search(r"材料《(.+?)》", prompt)
    filename = m.group(1) if m else "材料"
    if "问题：法律依据" in prompt:
        return (
            f"依据《中华人民共和国民法典》第五百七十七条；"
            f"另需复核《中华人民共和国行政处罚法》第三十七条。（{filename}）"
        )
    return f"结论（{filename}）：应于验收后 30 日内支付货款。依据《中华人民共和国民法典》第五百七十七条。"


def _fake_verify(text: str) -> dict:
    cites = []
    if "民法典" in text:
        cites.append(dict(CITE_OK))
    if "行政处罚法" in text:
        cites.append(dict(CITE_WARN))
    summary = {"total": len(cites), "ok": 0, "warn": 0, "fail": 0, "unverified": 0}
    for c in cites:
        summary[c["verdict"]] += 1
    return {"citations": cites, "summary": summary, "as_of": "2026-12-28"}


def _seed_material(store, db, matter_id: str, filename: str, text: str | None,
                   text_status: str = "extracted") -> dict:
    payload = (text or "").encode("utf-8")
    return store.add_material(
        db, matter_id, filename=filename, content_type="text/plain",
        size_bytes=len(payload) or 4, sha256=hashlib.sha256(filename.encode("utf-8")).hexdigest(),
        text=text, text_status=text_status,
    )


def _docx_facts(data: bytes) -> dict:
    """解包 .docx，提取修订/批注/表格/原文段落等可断言事实。"""
    with zipfile.ZipFile(io.BytesIO(data)) as zf:
        names = zf.namelist()
        doc_bytes = zf.read("word/document.xml") if "word/document.xml" in names else b""
        comments_bytes = zf.read("word/comments.xml") if "word/comments.xml" in names else b""

    root = ET.fromstring(doc_bytes) if doc_bytes else None
    insertions: list[dict] = []
    paragraphs: list[dict] = []
    comment_range_paragraphs: list[str] = []
    tables: list[list[list[str]]] = []
    anchors = {"range_start": 0, "reference": 0}
    full_text = ""

    if root is not None:
        for ins in root.iter(f"{W}ins"):
            insertions.append({
                "author": ins.get(f"{W}author"),
                "id": ins.get(f"{W}id"),
                "date": ins.get(f"{W}date"),
                "text": "".join(t.text or "" for t in ins.iter(f"{W}t")),
            })
        for p in root.iter(f"{W}p"):
            text = "".join(t.text or "" for t in p.iter(f"{W}t"))
            has_ins = any(True for _ in p.iter(f"{W}ins"))
            paragraphs.append({"text": text, "has_ins": has_ins})
            if any(str(el.tag).rsplit("}", 1)[-1] == "commentRangeStart" for el in p.iter()):
                comment_range_paragraphs.append(text)
        for tbl in root.iter(f"{W}tbl"):
            rows = []
            for tr in tbl.iter(f"{W}tr"):
                rows.append([
                    "".join(t.text or "" for t in tc.iter(f"{W}t"))
                    for tc in tr.iter(f"{W}tc")
                ])
            tables.append(rows)
        for el in root.iter():
            local = str(el.tag).rsplit("}", 1)[-1]
            if local == "commentRangeStart":
                anchors["range_start"] += 1
            elif local == "commentReference":
                anchors["reference"] += 1
        full_text = "".join(t.text or "" for t in root.iter(f"{W}t"))

    comments: list[dict] = []
    if comments_bytes:
        croot = ET.fromstring(comments_bytes)
        for c in croot.iter(f"{W}comment"):
            comments.append({
                "author": c.get(f"{W}author"),
                "initials": c.get(f"{W}initials"),
                "text": "".join(t.text or "" for t in c.iter(f"{W}t")),
            })

    return {
        "is_zip": zipfile.is_zipfile(io.BytesIO(data)),
        "names": names,
        "has_document_xml": "word/document.xml" in names,
        "has_comments_xml": "word/comments.xml" in names,
        "tracked_insertions": insertions,
        "tracked_insert_count": len(insertions),
        "tracked_paragraph_texts": [p["text"] for p in paragraphs if p["has_ins"]],
        "normal_paragraph_texts": [p["text"] for p in paragraphs if not p["has_ins"] and p["text"]],
        "comments": comments,
        "comment_anchors": anchors,
        "comment_range_paragraph_texts": comment_range_paragraphs,
        "tables": tables,
        "full_text": full_text,
    }


def _export_error(fn) -> dict:
    try:
        fn()
    except HTTPException as err:
        return {
            "raised": True,
            "status_code": err.status_code,
            "detail": str(err.detail),
            "is_docx_bytes": isinstance(err.detail, (bytes, bytearray)),
        }
    return {"raised": False, "status_code": None, "detail": None, "is_docx_bytes": False}


def _export_payload(resp, material_id: str | None = None) -> dict:
    body = bytes(resp.body)
    facts = _docx_facts(body)
    payload = {
        "status_code": resp.status_code,
        "content_type": resp.headers.get("content-type"),
        "content_disposition": resp.headers.get("content-disposition"),
        "body_bytes": len(body),
        **facts,
    }
    if material_id is not None:
        payload["material_id"] = material_id
    return payload


def main() -> None:
    if len(sys.argv) != 3:
        raise SystemExit("usage: law-workbench-tracked-revision-probe.py <law-bench-internal-root> <scenario>")
    repo_root, scenario = sys.argv[1], sys.argv[2]
    sys.path.insert(0, repo_root)

    from src.workspace import run as run_mod
    from src.workspace import store
    from src.web.routes import workspace as ws_routes

    # 离线假件：不调真实 LLM、不连法规库；只替换外部依赖，不替换被测逻辑。
    run_mod._complete = _fake_complete
    ws_routes.authority.verify_citations = _fake_verify

    user = types.SimpleNamespace(sub="alice")

    if scenario == "acc-lw-docx-1":
        db = _FakeDb()
        matter = store.create_matter(db, "alice", MATTER_TITLE, cause=MATTER_CAUSE)
        # 顺序：先放一份抽不出文本的扫描件，验证默认选材跳过 unavailable 取第一份可审查材料。
        scan = _seed_material(store, db, matter["id"], SCAN_NAME, None, text_status="unavailable")
        mat_a = _seed_material(store, db, matter["id"], MAT_A_NAME, MAT_A_TEXT)
        mat_b = _seed_material(store, db, matter["id"], MAT_B_NAME, MAT_B_TEXT)

        ws_routes.api_run(
            matter["id"],
            ws_routes.RunIn(kind="review_table", questions=list(QUESTIONS)),
            user=user, db=db,
        )
        runs = store.list_runs(db, matter["id"])
        run = runs[0] if runs else {}

        # 默认导出（不带 material_id）：应选第一份已抽取文本材料「买卖合同.txt」。
        default_resp = ws_routes.workspace_export(
            matter["id"], fmt="docx-rev", material_id="", user=user, db=db,
        )
        # 指定 material_id：选定「补充协议.txt」。
        selected_resp = ws_routes.workspace_export(
            matter["id"], fmt="docx-rev", material_id=mat_b["id"], user=user, db=db,
        )

        payload = {
            "scenario": scenario,
            "matter": {"id": matter["id"], "title": matter["title"]},
            "materials": {
                "scan_id": scan["id"],
                "a_id": mat_a["id"], "a_name": MAT_A_NAME, "a_lines": MAT_A_LINES,
                "b_id": mat_b["id"], "b_name": MAT_B_NAME, "b_lines": MAT_B_LINES,
            },
            "run": {
                "id": run.get("id"),
                "kind": run.get("kind"),
                "status": run.get("status"),
                "questions": (run.get("result") or {}).get("questions"),
                "citations": [
                    {"citation": c.get("citation"), "verdict": c.get("verdict"),
                     "status": c.get("status"), "note": c.get("note")}
                    for c in (run.get("citations") or [])
                ],
                "rows": len((run.get("result") or {}).get("rows") or []),
            },
            "default_export": _export_payload(default_resp),
            "selected_export": _export_payload(selected_resp, material_id=mat_b["id"]),
            "expected_text": {
                "revision_author": "良律工作台",
                "revision_initials": "律",
                "cite_ok": CITE_OK,
                "cite_warn": CITE_WARN,
                "table_header": ["引证", "判定", "状态", "说明"],
            },
        }
        print(json.dumps(payload, ensure_ascii=False))
        return

    if scenario == "acc-lw-docx-2":
        # 场景 A：有材料但没有审查运行。
        db_no_run = _FakeDb()
        matter_no_run = store.create_matter(db_no_run, "alice", "未审查事项")
        _seed_material(store, db_no_run, matter_no_run["id"], MAT_A_NAME, MAT_A_TEXT)
        no_run = _export_error(lambda: ws_routes.workspace_export(
            matter_no_run["id"], fmt="docx-rev", material_id="", user=user, db=db_no_run,
        ))

        # 场景 B：有审查运行（review_table）但事项没有材料。
        db_no_mat = _FakeDb()
        matter_no_mat = store.create_matter(db_no_mat, "alice", "无材料事项")
        store.add_run(
            db_no_mat, matter_no_mat["id"], kind="review_table", query="核心结论",
            status="done",
            plan=[{"step": "读取材料", "status": "done", "detail": "0 份（问题 1 个，单元格 0）"}],
            result={"questions": ["核心结论"], "rows": [], "truncated": False, "batch": False},
            citations=[],
        )
        no_mat = _export_error(lambda: ws_routes.workspace_export(
            matter_no_mat["id"], fmt="docx-rev", material_id="", user=user, db=db_no_mat,
        ))

        payload = {
            "scenario": scenario,
            "no_run": {
                **no_run,
                "state": {
                    "materials": len(db_no_run.materials),
                    "runs": len(db_no_run.runs),
                },
            },
            "no_materials": {
                **no_mat,
                "state": {
                    "materials": len(db_no_mat.materials),
                    "runs": len(db_no_mat.runs),
                    "run_kinds": [r["kind"] for r in db_no_mat.runs],
                },
            },
        }
        print(json.dumps(payload, ensure_ascii=False))
        return

    raise SystemExit(f"unknown scenario: {scenario}")


if __name__ == "__main__":
    main()