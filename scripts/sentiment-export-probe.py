#!/usr/bin/env python3
"""us-ss-export 验收场景探针（product-blueprints/sentiment-analysis.yaml）。

真跑兄弟仓 fd-sentiment 的整批导出实现（不触网、不连共享库）：
  - score_batch / list_scores / get_task_status / export_score_batch 全部走真实
    MCP 工具面（fastmcp Client + build_server），分数库与任务库落在临时 SQLite；
    LLM 由 FakeLLM 替身返回合法 score 与逐字 evidence_spans。
  - 导出走真实 return 的 content 文件内容（csv / jsonl / json），按结构化格式解析后断言。

场景：
  acc-ss-exp-1  某批次已完成：list_scores 每条含 text/score/source/batch_id；
                 请求导出该批次 → 结构化文件可解析，条数 == 批次完成计数，
                 每条带 text/score/source/batch_id；导出只读、不调模型、不改记录。
  acc-ss-exp-2  批次不存在：请求导出 → 明确返回 found=false / error=not_found，
                 不产出空文件（无 content/filename/row_count）冒充成功。

用法：
  python3 -B scripts/sentiment-export-probe.py <fd-sentiment-repo> <acc-ss-exp-1|acc-ss-exp-2>
输出：最后一行 JSON {"ok": true|false, "scenario": ..., ...}；失败退出 1。
"""
from __future__ import annotations

import asyncio
import csv
import io
import json
import os
import sys
import tempfile
from pathlib import Path

AS_OF = "2026-12-27"
QUOTE = "公司业绩预增"
SCORE = 0.7
MODEL = "fake-model"

DOCS = [
    {"doc_id": "cmt-001", "text": "公司业绩预增，净利润同比增长 12%。", "as_of": AS_OF, "source": "weibo"},
    {"doc_id": "cmt-002", "text": "公司业绩预增，净利润同比增长 23%。", "as_of": AS_OF, "source": "cninfo"},
    {"doc_id": "cmt-003", "text": "公司业绩预增，净利润同比增长 34%。", "as_of": AS_OF, "source": "news-wire"},
    {"doc_id": "cmt-004", "text": "公司业绩预增，净利润同比增长 45%。", "as_of": AS_OF, "source": "xueqiu"},
]


class ProbeError(AssertionError):
    pass


def check(cond, msg):
    if not cond:
        raise ProbeError(msg)


def bootstrap(repo_arg: str):
    repo = Path(repo_arg).resolve()
    if not (repo / "fd_sentiment" / "export.py").exists():
        raise ProbeError(f"fd-sentiment 仓库缺少整批导出实现（fd_sentiment/export.py）：{repo}")
    # 探针不写共享 PG：强制走临时 SQLite。
    for k in ("FD_SENTIMENT_PG_URI", "FD_SENTIMENT_PG_DB", "FD_SENTIMENT_PG_ROLE"):
        os.environ.pop(k, None)
    sys.path.insert(0, str(repo))
    # server.py 依赖 fd-line-auth；venv 没装 editable 时按兄弟仓路径补上。
    try:
        import fd_line_auth  # noqa: F401
    except ImportError:
        candidates = [
            os.environ.get("FD_LINE_AUTH_ROOT"),
            repo.parent / "fd-line-auth",
            Path.home() / "finddata" / "fd-line-auth",
        ]
        for cand in candidates:
            if not cand:
                continue
            p = Path(cand)
            if (p / "fd_line_auth" / "__init__.py").exists():
                sys.path.insert(0, str(p.resolve()))
                break
    return repo


def make_fake_llm_class():
    from fd_sentiment.llm import LLMConfig

    class FakeLLM:
        def __init__(self):
            self.cfg = LLMConfig(base_url="http://fake", api_key="k", model=MODEL)
            self.calls: list[str | None] = []

        def chat(self, messages, *, max_tokens=1500, doc_id=None):
            self.calls.append(doc_id)
            return json.dumps(
                {
                    "score": SCORE,
                    "band": "strong_bullish",
                    "confidence": 0.9,
                    "evidence_spans": [
                        {"quote": QUOTE, "char_start": 0, "char_end": len(QUOTE)}
                    ],
                },
                ensure_ascii=False,
            )

    return FakeLLM


def setup_server(db: str, llm):
    os.environ["FD_SENTIMENT_DB"] = db
    for k in ("FD_SENTIMENT_PG_URI", "FD_SENTIMENT_PG_DB", "FD_SENTIMENT_PG_ROLE"):
        os.environ.pop(k, None)
    import fd_sentiment.server as srv

    srv.DEFAULT_DB = db
    srv._client = lambda store=None: llm
    return srv


def mcp_payload(result, tool: str):
    check(not result.is_error, f"{tool} 返回错误：{result!r}")
    payload = result.structured_content or result.data
    check(isinstance(payload, dict), f"{tool} 返回体不是对象：{payload!r}")
    return payload


async def _call_many(srv, calls):
    from fastmcp import Client

    out = []
    async with Client(srv.build_server()) as client:
        for tool, args in calls:
            out.append((tool, await client.call_tool(tool, args, raise_on_error=False)))
    return out


def call_tools(srv, *calls):
    raw = asyncio.run(_call_many(srv, list(calls)))
    return [mcp_payload(res, tool) for tool, res in raw]


def seed_completed_batch(srv, llm, docs):
    (batch_payload,) = call_tools(
        srv,
        ("score_batch", {"docs": docs, "max_concurrency": 1, "skip_existing": False}),
    )
    check(batch_payload.get("total") == len(docs), f"score_batch total 不符：{batch_payload.get('total')!r}")
    check(batch_payload.get("ok") == len(docs), f"score_batch ok 应为 {len(docs)}：{batch_payload.get('ok')!r}")
    check(batch_payload.get("failed") == 0, f"score_batch 不应有失败：{batch_payload.get('failed')!r}")
    batch_id = batch_payload.get("batch_id")
    task_id = batch_payload.get("task_id")
    check(isinstance(batch_id, str) and batch_id, f"score_batch 未返回 batch_id：{batch_id!r}")
    check(isinstance(task_id, str) and task_id, f"score_batch 未返回 task_id：{task_id!r}")
    (status_payload,) = call_tools(srv, ("get_task_status", {"task_id": task_id}))
    check(status_payload.get("status") == "completed", f"批次任务未完成：{status_payload.get('status')!r}")
    check(status_payload.get("counts") == {"pending": 0, "ok": len(docs), "failed": 0},
          f"批次完成计数不符：{status_payload.get('counts')!r}")
    return batch_payload, status_payload


def scenario_1():
    with tempfile.TemporaryDirectory() as td:
        db = str(Path(td) / "s.db")
        FakeLLM = make_fake_llm_class()
        llm = FakeLLM()
        srv = setup_server(db, llm)

        docs = [dict(d) for d in DOCS]
        expected_by_doc = {d["doc_id"]: d for d in docs}
        batch_payload, status_payload = seed_completed_batch(srv, llm, docs)
        batch_id = batch_payload["batch_id"]
        task_id = batch_payload["task_id"]
        completed_count = status_payload["counts"]["ok"]
        check(completed_count == len(docs), "批次完成计数与输入条数不一致")
        calls_after_scoring = len(llm.calls)

        # 给定：list_scores 每条含 text/score/source/batch_id
        listed, batch_summary = call_tools(
            srv,
            ("list_scores", {"batch_id": batch_id, "limit": 100}),
            ("get_score_batch", {"batch_id": batch_id}),
        )
        check(listed.get("total") == completed_count, f"list_scores total 应为 {completed_count}：{listed.get('total')!r}")
        items = listed.get("items") or []
        check(len(items) == completed_count, f"list_scores items 条数不符：{len(items)}")
        check(batch_summary.get("found") is True and batch_summary.get("score_count") == completed_count,
              f"get_score_batch 摘要不符：{batch_summary!r}")
        for item in items:
            doc = expected_by_doc.get(item.get("doc_id"))
            check(doc is not None, f"list_scores 出现未知 doc_id：{item.get('doc_id')!r}")
            check(item.get("text") == doc["text"], f"{doc['doc_id']} list_scores.text 不是原文：{item.get('text')!r}")
            check(isinstance(item.get("score"), (int, float)) and abs(float(item["score"]) - SCORE) < 1e-6,
                  f"{doc['doc_id']} list_scores.score 不符：{item.get('score')!r}")
            check(item.get("source") == doc["source"], f"{doc['doc_id']} list_scores.source 不符：{item.get('source')!r}")
            check(item.get("batch_id") == batch_id, f"{doc['doc_id']} list_scores.batch_id 不符：{item.get('batch_id')!r}")
            check(isinstance(item.get("evidence_spans"), list) and item["evidence_spans"],
                  f"{doc['doc_id']} 缺 evidence_spans")
            check(item.get("as_of") == AS_OF, f"{doc['doc_id']} as_of 不符：{item.get('as_of')!r}")
        scores_by_doc = {it["doc_id"]: it["score"] for it in items}

        # 请求导出该批次（CSV）：结构化格式、条数一致、每条带 source/text/score/batch_id
        (csv_export,) = call_tools(srv, ("export_score_batch", {"batch_id": batch_id, "format": "csv"}))
        check(csv_export.get("found") is True, f"CSV 导出应成功：{csv_export!r}")
        check(csv_export.get("batch_id") == batch_id, f"导出 batch_id 不符：{csv_export.get('batch_id')!r}")
        check(csv_export.get("format") == "csv", f"导出 format 不符：{csv_export.get('format')!r}")
        check(csv_export.get("row_count") == completed_count,
              f"导出条数 {csv_export.get('row_count')!r} != 批次完成计数 {completed_count}")
        check(csv_export.get("batch_score_count") == completed_count,
              f"batch_score_count 不符：{csv_export.get('batch_score_count')!r}")
        check(str(csv_export.get("filename", "")).endswith(".csv"), f"缺 csv 文件名：{csv_export.get('filename')!r}")
        content = csv_export.get("content")
        check(isinstance(content, str) and content.strip(), "CSV 导出缺少文件内容")
        csv_rows = list(csv.DictReader(io.StringIO(content)))
        check(len(csv_rows) == completed_count, f"CSV 解析条数 {len(csv_rows)} != {completed_count}")
        columns = csv_rows[0].keys() if csv_rows else []
        for col in ("text", "score", "source", "batch_id"):
            check(col in columns, f"CSV 缺列 {col}：{list(columns)}")
        for row in csv_rows:
            doc = expected_by_doc.get(row.get("doc_id"))
            check(doc is not None, f"CSV 出现未知 doc_id：{row.get('doc_id')!r}")
            check(row.get("text") == doc["text"], f"CSV {doc['doc_id']} text 不符：{row.get('text')!r}")
            check(abs(float(row.get("score")) - scores_by_doc[doc["doc_id"]]) < 1e-9,
                  f"CSV {doc['doc_id']} score 与 list_scores 不符")
            check(row.get("source") == doc["source"], f"CSV {doc['doc_id']} source 不符：{row.get('source')!r}")
            check(row.get("batch_id") == batch_id, f"CSV {doc['doc_id']} batch_id 不符：{row.get('batch_id')!r}")
            check(str(row.get("source") or "").strip(), f"CSV {doc['doc_id']} 缺非空 source")

        # 同一批次换结构化格式（JSONL / JSON）同样成立
        (jsonl_export,) = call_tools(srv, ("export_score_batch", {"batch_id": batch_id, "format": "jsonl"}))
        check(jsonl_export.get("found") is True and jsonl_export.get("row_count") == completed_count,
              f"JSONL 导出条数不符：{jsonl_export.get('row_count')!r}")
        jsonl_rows = [json.loads(line) for line in jsonl_export["content"].splitlines() if line.strip()]
        check(len(jsonl_rows) == completed_count, f"JSONL 解析条数 {len(jsonl_rows)} != {completed_count}")
        for row in jsonl_rows:
            for col in ("text", "score", "source", "batch_id"):
                check(col in row, f"JSONL 缺字段 {col}: {row!r}")
            check(row["source"] == expected_by_doc[row["doc_id"]]["source"], "JSONL source 不符")
            check(row["batch_id"] == batch_id, "JSONL batch_id 不符")

        (json_export,) = call_tools(srv, ("export_score_batch", {"batch_id": batch_id, "format": "json"}))
        check(json_export.get("found") is True and json_export.get("row_count") == completed_count,
              f"JSON 导出条数不符：{json_export.get('row_count')!r}")
        json_doc = json.loads(json_export["content"])
        check(len(json_doc.get("items") or []) == completed_count, "JSON 解析条数不符")
        check(all(r.get("source") for r in json_doc["items"]), "JSON 导出存在空 source")

        # 导出与列表只读：不调模型，不改写任何评分记录
        check(len(llm.calls) == calls_after_scoring,
              f"list/export 阶段不应调用模型：新增 {len(llm.calls) - calls_after_scoring} 次")
        (listed_after,) = call_tools(srv, ("list_scores", {"batch_id": batch_id, "limit": 100}))
        check(listed_after.get("total") == completed_count, "导出后批次记录数发生变化")
        for before, after in zip(items, listed_after.get("items") or []):
            check(before == after, f"导出改写了评分记录：{before.get('doc_id')}")

        return (
            f"批次 {batch_id}（task {task_id}）完成计数 {completed_count}；list_scores 每条含 "
            f"text/score/source/batch_id；export_score_batch 产出 CSV/JSONL/JSON 三种结构化文件，"
            f"条数均为 {completed_count} 且逐条带 source（{', '.join(d['source'] for d in docs)}），只读零模型调用"
        )


def scenario_2():
    with tempfile.TemporaryDirectory() as td:
        db = str(Path(td) / "s.db")
        FakeLLM = make_fake_llm_class()
        llm = FakeLLM()
        srv = setup_server(db, llm)

        # 先有一个真实批次，再请求导出不存在的批次：不得拿别的批次或空文件冒充。
        docs = [dict(d) for d in DOCS[:2]]
        batch_payload, _ = seed_completed_batch(srv, llm, docs)
        real_batch = batch_payload["batch_id"]
        calls_before = len(llm.calls)

        missing_batch = "batch-does-not-exist-404"
        (payload,) = call_tools(srv, ("export_score_batch", {"batch_id": missing_batch, "format": "csv"}))

        check(payload.get("found") is False, f"批次不存在应返回 found=false：{payload!r}")
        check(payload.get("not_found") is True, f"批次不存在应标记 not_found=true：{payload!r}")
        check(payload.get("error") == "not_found", f"批次不存在 error 应为 not_found：{payload.get('error')!r}")
        check(payload.get("batch_id") == missing_batch, f"未找到响应应回显 batch_id：{payload.get('batch_id')!r}")
        msg = str(payload.get("message") or "")
        check(("不存在" in msg) or ("not found" in msg.lower()), f"未找到说明不明确：{msg!r}")
        for forbidden in ("content", "filename", "row_count", "sha256", "mime_type", "items"):
            check(forbidden not in payload, f"未找到时不得产出空文件字段 {forbidden!r}：{payload!r}")
        check(len(llm.calls) == calls_before, "未找到的导出请求不应调用模型")

        # 已有批次不受影响，仍可正常导出。
        (existing,) = call_tools(srv, ("export_score_batch", {"batch_id": real_batch, "format": "csv"}))
        check(existing.get("found") is True and existing.get("row_count") == len(docs),
              f"已有批次导出受影响：{existing!r}")

        return (
            f"批次 {missing_batch} 不存在 → export_score_batch 返回 found=false / error=not_found 与说明"
            f"「{msg}」，无 content/filename/row_count（不产出空文件）；已有批次 {real_batch} 仍正常导出 {len(docs)} 条"
        )


SCENARIOS = {
    "acc-ss-exp-1": scenario_1,
    "acc-ss-exp-2": scenario_2,
}


def main():
    if len(sys.argv) < 3:
        print("usage: sentiment-export-probe.py <fd-sentiment-repo> <acc-ss-exp-1|acc-ss-exp-2>",
              file=sys.stderr)
        return 2
    repo_arg, scenario = sys.argv[1], sys.argv[2]
    if scenario not in SCENARIOS:
        print(json.dumps({"ok": False, "scenario": scenario, "error": f"unknown scenario {scenario}"},
                         ensure_ascii=False))
        return 2
    try:
        bootstrap(repo_arg)
        detail = SCENARIOS[scenario]()
    except ProbeError as exc:
        print(json.dumps({"ok": False, "scenario": scenario, "error": str(exc)}, ensure_ascii=False))
        return 1
    except Exception as exc:  # noqa: BLE001 - 探针要把底层异常如实落 JSON
        print(json.dumps({"ok": False, "scenario": scenario,
                          "error": f"{type(exc).__name__}: {exc}"}, ensure_ascii=False))
        return 1
    print(json.dumps({"ok": True, "scenario": scenario, "detail": detail}, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    sys.exit(main())