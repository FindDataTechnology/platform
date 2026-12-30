#!/usr/bin/env python3
"""law-workbench us-lw-deliverable-pack 场景探针：加载兄弟仓 law-bench-internal 的
真实工作台实现（src/workspace/run.py、store.py、deliverable.py、revisions.py、
src/web/routes/workspace.py），以内存假 DB 驱动真实路由执行审查运行与导出
（fmt=zip/csv/md/docx、未知 fmt 与无运行事项的 csv），把观测结果以 JSON
打到 stdout。

用法：
  python3 scripts/law-workbench-deliverable-pack-probe.py <law-bench-internal-root> <scenario>
  scenario ∈ {acc-lw-pack-1, acc-lw-pack-2}

不触网、不连库、不调真实 LLM：仅把 store 层的 psycopg 连接换成内存假连接，并把
LLM 调用 _complete 与引证核验 authority.verify_citations 换成固定假件（与兄弟仓
tests/test_workspace_extras.py 同一套离线口径）；被测的 execute_run / api_run /
workspace_export / build_delivery_zip / build_report_docx / render_batch_csv 全部是
兄弟仓真实实现，不改动被测代码。
"""
from __future__ import annotations

import codecs
import csv
import hashlib
import io
import json
import sys
import types
import zipfile
from datetime import datetime, timedelta, timezone

_BASE_TS = datetime(2026, 12, 28, 12, 0, 0, tzinfo=timezone.utc)

_FAKE_ANSWER = "结论：按约履行，\n违约金按约定调整。"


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


def _fake_verify(_text: str):
    return {
        "citations": [
            {
                "citation": "《中华人民共和国民法典》第五百七十七条", "kind": "statute",
                "verdict": "ok", "status": "有效", "note": "现行有效",
                "as_of": "2026-12-28",
                "provenance": {"source": "laws", "stable_id": "civil-code"},
            },
            {
                "citation": "《旧条例》第一条", "kind": "statute",
                "verdict": "fail", "status": "已废止", "note": "已废止",
                "as_of": "2026-12-28",
                "provenance": {"source": "laws", "stable_id": "old-reg"},
            },
        ],
        "summary": {"total": 2, "ok": 1, "warn": 0, "fail": 1, "unverified": 0},
        "as_of": "2026-12-28",
    }


def _seed_materials(store, db, matter_id: str, count: int, prefix: str = "合同"):
    names = []
    for i in range(count):
        filename = f"{prefix}{i}.txt"
        store.add_material(
            db, matter_id, filename=filename, content_type="text/plain",
            size_bytes=12, sha256=f"{prefix}-{i}-sha", text=f"第{i + 1}条 合同材料正文",
            text_status="extracted",
        )
        names.append(filename)
    return names


def _run_summary(run: dict) -> dict:
    result = run.get("result") or {}
    rows = result.get("rows") or []
    cells = [c for row in rows for c in (row.get("cells") or [])]
    return {
        "id": run.get("id"),
        "kind": run.get("kind"),
        "status": run.get("status"),
        "rows_count": len(rows),
        "total_cells": len(cells),
        "ok_cells": sum(1 for c in cells if c.get("status") == "ok"),
        "statuses": sorted({c.get("status") for c in cells}),
    }


def _json_field(value, fallback):
    if isinstance(value, str):
        try:
            return json.loads(value)
        except ValueError:
            return fallback
    return value if value is not None else fallback


def _actual_summary(db: _FakeDb, matter_id: str) -> dict:
    """从内存库实际落盘数据独立汇总：材料数 / 运行数 / 引证去重与 verdict 计数。"""
    mats = [m for m in db.materials if m["matter_id"] == matter_id]
    runs = [r for r in db.runs if r["matter_id"] == matter_id]
    seen: dict[tuple[str, str], dict] = {}
    for run in runs:
        for c in _json_field(run.get("citations"), []):
            seen[(str(c.get("kind")), str(c.get("citation")))] = c
    counts = {"ok": 0, "warn": 0, "fail": 0, "unverified": 0}
    for c in seen.values():
        verdict = str(c.get("verdict") or "unverified")
        counts[verdict if verdict in counts else "unverified"] += 1
    return {
        "materials": len(mats),
        "materials_extracted": sum(1 for m in mats if m.get("text_status") == "extracted"),
        "runs": len(runs),
        "citations_total": len(seen),
        **counts,
    }


def _zip_payload(resp) -> dict:
    body = bytes(resp.body)
    zf = zipfile.ZipFile(io.BytesIO(body))
    names = zf.namelist()
    members = []
    for name in names:
        blob = zf.read(name)
        members.append({
            "name": name,
            "size": len(blob),
            "sha256": hashlib.sha256(blob).hexdigest(),
        })
    manifest = json.loads(zf.read("manifest.json").decode("utf-8"))
    return {
        "status_code": resp.status_code,
        "content_type": resp.headers.get("content-type"),
        "content_disposition": resp.headers.get("content-disposition"),
        "is_zip": body[:2] == b"PK",
        "member_names": names,
        "members": members,
        "manifest": manifest,
    }


def main() -> None:
    if len(sys.argv) != 3:
        raise SystemExit("usage: law-workbench-deliverable-pack-probe.py <law-bench-internal-root> <scenario>")
    repo_root, scenario = sys.argv[1], sys.argv[2]
    sys.path.insert(0, repo_root)

    from fastapi import HTTPException

    from src.workspace import run as run_mod
    from src.workspace import store
    from src.web.routes import workspace as ws_routes

    # 离线假件：不调真实 LLM、不连法规库；只替换外部依赖，不替换被测逻辑。
    run_mod._complete = lambda prompt: _FAKE_ANSWER
    ws_routes.authority.verify_citations = _fake_verify

    user = types.SimpleNamespace(sub="alice")

    if scenario == "acc-lw-pack-1":
        db = _FakeDb()
        matter = store.create_matter(db, "alice", "交付包审查", "买卖合同")
        _seed_materials(store, db, matter["id"], 2, prefix="合同")
        store.add_material(
            db, matter["id"], filename="扫描件.pdf", content_type="application/pdf",
            size_bytes=3, sha256="scan-sha", text=None, text_status="unavailable",
        )
        run = ws_routes.api_run(
            matter["id"],
            ws_routes.RunIn(kind="review_table", questions=["核心结论", "法律依据"]),
            user=user, db=db,
        )
        resp = ws_routes.workspace_export(
            matter["id"], fmt="zip", material_id="", user=user, db=db,
        )
        payload = {
            "scenario": scenario,
            "matter": {"id": matter["id"], "title": matter["title"]},
            "run": _run_summary(run),
            "zip": _zip_payload(resp),
            "actual": _actual_summary(db, matter["id"]),
        }
        print(json.dumps(payload, ensure_ascii=False))
        return

    if scenario == "acc-lw-pack-2":
        db = _FakeDb()
        matter = store.create_matter(db, "alice", "结构化导出", "买卖合同")
        _seed_materials(store, db, matter["id"], 2, prefix="合同")
        run = ws_routes.api_run(
            matter["id"],
            ws_routes.RunIn(kind="review_table", questions=["核心结论"]),
            user=user, db=db,
        )
        csv_resp = ws_routes.workspace_export(
            matter["id"], fmt="csv", material_id="", user=user, db=db,
        )
        body = bytes(csv_resp.body)
        text = body.decode("utf-8-sig")
        parsed = list(csv.reader(io.StringIO(text)))
        header, data_rows = parsed[0], [r for r in parsed[1:] if r]

        md_resp = ws_routes.workspace_export(
            matter["id"], fmt="md", material_id="", user=user, db=db,
        )
        docx_resp = ws_routes.workspace_export(
            matter["id"], fmt="docx", material_id="", user=user, db=db,
        )

        try:
            ws_routes.workspace_export(
                matter["id"], fmt="pdf", material_id="", user=user, db=db,
            )
            unknown_fmt = {"status_code": None, "detail": None}
        except HTTPException as err:
            unknown_fmt = {"status_code": err.status_code, "detail": err.detail}

        db_no_run = _FakeDb()
        matter_no_run = store.create_matter(db_no_run, "alice", "无运行事项", "买卖合同")
        _seed_materials(store, db_no_run, matter_no_run["id"], 1, prefix="材料")
        try:
            ws_routes.workspace_export(
                matter_no_run["id"], fmt="csv", material_id="", user=user, db=db_no_run,
            )
            no_run = {"status_code": None, "detail": None}
        except HTTPException as err:
            no_run = {"status_code": err.status_code, "detail": err.detail}

        payload = {
            "scenario": scenario,
            "run": _run_summary(run),
            "csv": {
                "status_code": csv_resp.status_code,
                "content_type": csv_resp.headers.get("content-type"),
                "content_disposition": csv_resp.headers.get("content-disposition"),
                "has_bom": body.startswith(codecs.BOM_UTF8),
                "bom_hex": body[:3].hex(),
                "header": header,
                "data_rows": data_rows,
            },
            "md": {
                "status_code": md_resp.status_code,
                "content_type": md_resp.headers.get("content-type"),
                "content_disposition": md_resp.headers.get("content-disposition"),
                "has_summary_section": "## 摘要" in bytes(md_resp.body).decode("utf-8"),
            },
            "docx": {
                "status_code": docx_resp.status_code,
                "content_type": docx_resp.headers.get("content-type"),
                "content_disposition": docx_resp.headers.get("content-disposition"),
                "magic_hex": bytes(docx_resp.body)[:2].hex(),
            },
            "no_run": no_run,
            "unknown_fmt": unknown_fmt,
        }
        print(json.dumps(payload, ensure_ascii=False))
        return

    raise SystemExit(f"unknown scenario: {scenario}")


if __name__ == "__main__":
    main()