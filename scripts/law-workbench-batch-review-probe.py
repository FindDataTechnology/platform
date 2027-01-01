#!/usr/bin/env python3
"""law-workbench us-lw-batch-review 场景探针：加载兄弟仓 law-bench-internal 的
真实工作台实现（src/workspace/run.py、src/workspace/store.py、src/web/routes/workspace.py），
以内存假 DB 驱动真实路由执行 batch_review 运行与 fmt=csv 导出，把观测结果以 JSON
打到 stdout。

用法：
  python3 scripts/law-workbench-batch-review-probe.py <law-bench-internal-root> <scenario>
  scenario ∈ {acc-lw-batch-1, acc-lw-batch-2}

不触网、不连库、不调真实 LLM：仅把 store 层的 psycopg 连接换成内存假连接，并把
LLM 调用 _complete 与引证核验 authority.verify_citations 换成固定假件（与兄弟仓
tests/test_workspace_extras.py 同一套离线口径）；被测的 execute_run / api_run /
render_batch_csv / workspace_export 全部是兄弟仓真实实现，不改动被测代码。
"""
from __future__ import annotations

import codecs
import csv
import io
import json
import sys
import types
from datetime import datetime, timedelta, timezone

_BASE_TS = datetime(2026, 12, 27, 12, 0, 0, tzinfo=timezone.utc)

_FAKE_ANSWER = "结论：应支付货款，\n违约金按约定调整。"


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
        "citations": [{
            "citation": "《中华人民共和国民法典》第五百七十七条", "kind": "statute",
            "verdict": "ok", "status": "有效", "note": "现行有效",
            "as_of": "2026-12-27",
        }],
        "summary": {"total": 1, "ok": 1, "warn": 0, "fail": 0, "unverified": 0},
        "as_of": "2026-12-27",
    }


def _seed_materials(store, db, matter_id: str, count: int, prefix: str = "case"):
    names = []
    for i in range(count):
        filename = f"{prefix}{i}.txt"
        store.add_material(
            db, matter_id, filename=filename, content_type="text/plain",
            size_bytes=4, sha256=f"{prefix}-{i}", text=f"案件{i}材料", text_status="extracted",
        )
        names.append(filename)
    return names


def _run_summary(run: dict) -> dict:
    result = run.get("result") or {}
    rows = result.get("rows") or []
    cells = [c for row in rows for c in (row.get("cells") or [])]
    truncate_step = next(
        (s for s in (run.get("plan") or []) if s.get("step") == "截断"),
        None,
    )
    return {
        "id": run.get("id"),
        "kind": run.get("kind"),
        "status": run.get("status"),
        "batch": result.get("batch"),
        "truncated": result.get("truncated"),
        "questions": result.get("questions"),
        "rows_count": len(rows),
        "row_filenames": [r.get("filename") for r in rows],
        "cells_per_row": [len(r.get("cells") or []) for r in rows],
        "total_cells": len(cells),
        "statuses": sorted({c.get("status") for c in cells}),
        "truncate_step": truncate_step,
    }


def main() -> None:
    if len(sys.argv) != 3:
        raise SystemExit("usage: law-workbench-batch-review-probe.py <law-bench-internal-root> <scenario>")
    repo_root, scenario = sys.argv[1], sys.argv[2]
    sys.path.insert(0, repo_root)

    from src.workspace import run as run_mod
    from src.workspace import store
    from src.web.routes import workspace as ws_routes

    # 离线假件：不调真实 LLM、不连法规库；只替换外部依赖，不替换被测逻辑。
    run_mod._complete = lambda prompt: _FAKE_ANSWER
    ws_routes.authority.verify_citations = _fake_verify

    user = types.SimpleNamespace(sub="alice")

    if scenario == "acc-lw-batch-1":
        # 正常路径：3 份材料 × 2 问题，每份材料一行（result.batch=true）。
        db = _FakeDb()
        matter = store.create_matter(db, "alice", "批量纠纷")
        _seed_materials(store, db, matter["id"], 3)
        normal_run = ws_routes.api_run(
            matter["id"],
            ws_routes.RunIn(kind="batch_review", questions=["核心结论", "法律依据"]),
            user=user,
            db=db,
        )
        # 超限路径：30 份材料 × 5 问题 = 150 格 > MAX_BATCH_CELLS(120)，应截断并说明。
        db_cap = _FakeDb()
        matter_cap = store.create_matter(db_cap, "alice", "大批量")
        _seed_materials(store, db_cap, matter_cap["id"], 30, prefix="c")
        cap_run = ws_routes.api_run(
            matter_cap["id"],
            ws_routes.RunIn(kind="batch_review", questions=["a", "b", "c", "d", "e"]),
            user=user,
            db=db_cap,
        )
        payload = {
            "scenario": scenario,
            "max_batch_cells": run_mod.MAX_BATCH_CELLS,
            "normal": _run_summary(normal_run),
            "capped": _run_summary(cap_run),
        }
        print(json.dumps(payload, ensure_ascii=False))
        return

    if scenario == "acc-lw-batch-2":
        # 4 份材料 × 3 问题；回答含换行与逗号，验证 CSV 行数不因内容丢行/断行。
        db = _FakeDb()
        matter = store.create_matter(db, "alice", "批量导出")
        filenames = _seed_materials(store, db, matter["id"], 4, prefix="合同")
        questions = ["核心结论", "法律依据", "风险等级"]
        run = ws_routes.api_run(
            matter["id"],
            ws_routes.RunIn(kind="batch_review", questions=questions),
            user=user,
            db=db,
        )
        resp = ws_routes.workspace_export(
            matter["id"], fmt="csv", material_id="", user=user, db=db,
        )
        body = bytes(resp.body)
        text = body.decode("utf-8-sig")
        parsed = list(csv.reader(io.StringIO(text)))
        header, data_rows = parsed[0], [r for r in parsed[1:] if r]
        summary = _run_summary(run)
        payload = {
            "scenario": scenario,
            "status_code": resp.status_code,
            "content_type": resp.headers.get("content-type"),
            "content_disposition": resp.headers.get("content-disposition"),
            "has_bom": body.startswith(codecs.BOM_UTF8),
            "bom_hex": body[:3].hex(),
            "header": header,
            "data_rows": data_rows,
            "run": {
                "id": summary["id"],
                "kind": summary["kind"],
                "batch": summary["batch"],
                "truncated": summary["truncated"],
                "questions": summary["questions"],
                "rows_count": summary["rows_count"],
                "total_cells": summary["total_cells"],
                "filenames": filenames,
            },
        }
        print(json.dumps(payload, ensure_ascii=False))
        return

    raise SystemExit(f"unknown scenario: {scenario}")


if __name__ == "__main__":
    main()