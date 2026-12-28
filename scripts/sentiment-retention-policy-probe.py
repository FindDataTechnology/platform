#!/usr/bin/env python3
"""us-ss-retention-policy 验收场景探针（product-blueprints/sentiment-analysis.yaml）。

真跑兄弟仓 fd-sentiment 的文本保留策略与不落库提交（不触网、不连共享库）：
  - get_retention_policy / score_document / score_batch / get_score / list_scores /
    list_score_batches / get_score_batch / export_score_batch / get_task_status
    走真实 MCP 工具面（fastmcp Client + build_server），库落在临时 SQLite；
    LLM 由 FakeLLM 替身返回逐字引文合法的分数。
  - /review 回查页调用真实渲染函数 render_batch_detail(store, batch_id, params)。
  - 「原文不落库」直接连 SQLite 核对 scores.text 为 NULL 与 task_items.result_json，
    并在每个回查面返回体里断言原文不出现。

场景：
  acc-ss-ret-1  查看文本保留策略（get_retention_policy）→ 返回明确保留期与是否落库
                的可机读说明（默认值 + 不落库语义 + 入口/回查面清单）；两个提交入口
                score_document / score_batch 都接受 persist_text 且记录带与策略一致的
                text_stored / text_retention_days 标记。
  acc-ss-ret-2  声明 persist_text=false 的提交请求（单篇 + 批量）→ 评分结果可返回，
                原文不落库；get_score / list_scores / list_score_batches /
                get_score_batch / export_score_batch / get_task_status / /review
                任何回查面都查不到该原文（默认落库的对照记录仍可查回全文）。

用法：
  python3 -B scripts/sentiment-retention-policy-probe.py <fd-sentiment-repo> <acc-ss-ret-1|acc-ss-ret-2>
输出：最后一行 JSON {"ok": true|false, "scenario": ..., ...}；失败退出 1。
"""
from __future__ import annotations

import asyncio
import json
import os
import sqlite3
import sys
import tempfile
from pathlib import Path

AS_OF = "2026-12-28"

NS_TEXT = "敏感内部纪要：拟出售子公司股权，尚未公告，仅限内部传阅。"
NS_QUOTE = "拟出售子公司股权，尚未公告"
NS_TEXT_SINGLE = "内部财务测算：下季度营收可能下滑 15%，仅限内部使用。"
NS_QUOTE_SINGLE = "下季度营收可能下滑 15%"
STORED_TEXT = "公司回购股份用于员工持股计划，回购金额不低于 2 亿元，实施期限一年。"
STORED_QUOTE = "回购金额不低于 2 亿元"


class ProbeError(AssertionError):
    pass


def check(cond, msg):
    if not cond:
        raise ProbeError(msg)


def bootstrap(repo_arg: str):
    repo = Path(repo_arg).resolve()
    if not (repo / "fd_sentiment" / "server.py").exists():
        raise ProbeError(f"fd-sentiment 仓库无效（缺 fd_sentiment/server.py）：{repo}")
    # 探针不写共享 PG：强制走临时 SQLite。
    os.environ.pop("FD_SENTIMENT_PG_URI", None)
    sys.path.insert(0, str(repo))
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

    # 材料经 sanitize 会把全角标点归一成半角：按不含标点的关键词选引文，
    # 返回的 quote 仍取原文逐字子串（全角标点版本）。
    pairs = [
        ("拟出售子公司股权", NS_QUOTE),
        ("下季度营收可能下滑", NS_QUOTE_SINGLE),
        ("回购金额不低于", STORED_QUOTE),
    ]

    class FakeLLM:
        def __init__(self, model="fake-model"):
            self.cfg = LLMConfig(base_url="http://fake", api_key="k", model=model)
            self.calls = []

        def chat(self, messages, *, max_tokens=1500, doc_id=None):
            self.calls.append(doc_id)
            content = messages[-1]["content"]
            quote = STORED_QUOTE
            for needle, q in pairs:
                if needle in content:
                    quote = q
                    break
            return json.dumps(
                {
                    "score": 0.7,
                    "band": "strong_bullish",
                    "confidence": 0.9,
                    "evidence_spans": [
                        {"quote": quote, "char_start": 0, "char_end": len(quote)}
                    ],
                },
                ensure_ascii=False,
            )

    return FakeLLM


def setup_server(db: str, llm):
    """把真实 server 接到临时 SQLite 与 FakeLLM（只替换 LLM 客户端与库路径）。"""
    os.environ["FD_SENTIMENT_DB"] = db
    os.environ.pop("FD_SENTIMENT_PG_URI", None)
    import fd_sentiment.server as srv

    srv.DEFAULT_DB = db
    srv._client = lambda store=None: llm
    return srv


def mcp_payload(result, tool: str):
    check(not result.is_error, f"{tool} 返回错误：{result!r}")
    payload = result.structured_content or result.data
    check(isinstance(payload, dict), f"{tool} 返回体不是对象：{payload!r}")
    return payload


def call_mcp(tool: str, args: dict):
    from fastmcp import Client

    srv = sys.modules["fd_sentiment.server"]

    async def go():
        async with Client(srv.build_server()) as client:
            return await client.call_tool(tool, args, raise_on_error=False)

    return asyncio.run(go())


def raw_scores(db: str) -> dict[str, dict]:
    conn = sqlite3.connect(db)
    conn.row_factory = sqlite3.Row
    try:
        return {r["doc_id"]: dict(r) for r in conn.execute("SELECT * FROM scores").fetchall()}
    finally:
        conn.close()


def raw_task_results(db: str) -> list[str]:
    conn = sqlite3.connect(db)
    try:
        return [r[0] or "" for r in conn.execute("SELECT result_json FROM task_items").fetchall()]
    finally:
        conn.close()


def _assert_no_text(payload: dict, text: str, where: str):
    dumped = json.dumps(payload, ensure_ascii=False)
    check(text not in dumped, f"{where} 返回体出现原文（不落库请求泄漏）：{dumped[:300]}")


def scenario_1():
    """acc-ss-ret-1：策略可机读 + 两个提交入口都接受 persist_text 且标记与策略一致。"""
    with tempfile.TemporaryDirectory() as td:
        db = str(Path(td) / "s.db")
        llm = make_fake_llm_class()()
        srv = setup_server(db, llm)

        policy = mcp_payload(call_mcp("get_retention_policy", {}), "get_retention_policy")
        check(policy.get("default_persist_text") is True,
              f"策略 default_persist_text 应为明确的 true：{policy.get('default_persist_text')!r}")
        days = policy.get("default_retention_days")
        check(isinstance(days, int) and days > 0,
              f"策略未给明确的默认保留期（正整数天数）：{days!r}")
        check(policy.get("retention_clock") == "scored_at",
              f"策略未说明保留期起算点：{policy.get('retention_clock')!r}")
        check(policy.get("persist_text_parameter") == "persist_text",
              f"策略未声明不落库参数名：{policy.get('persist_text_parameter')!r}")
        entries = set(policy.get("submission_entries") or [])
        check({"score_document", "score_batch"} <= entries,
              f"策略未覆盖全部提交入口：{sorted(entries)}")
        stored = policy.get("stored_behavior") or {}
        check(stored.get("text_stored") is True and stored.get("retention_days") == days,
              f"策略落库语义不明确：{stored!r}")
        not_stored = policy.get("not_stored_behavior") or {}
        check(not_stored.get("text_stored") is False and not_stored.get("retention_days") == 0,
              f"策略不落库语义不明确：{not_stored!r}")
        check("原文" in str(not_stored.get("note") or ""),
              f"策略不落库说明缺少原文处置描述：{not_stored!r}")
        surfaces = set(policy.get("lookup_surfaces") or [])
        for s in ("get_score", "list_scores", "get_score_batch",
                  "export_score_batch", "get_task_status", "/review"):
            check(s in surfaces, f"策略回查面清单缺 {s}：{sorted(surfaces)}")

        # 入口 1：score_document 接受 persist_text（默认落库 vs 不落库）
        default_rec = mcp_payload(
            call_mcp("score_document", {"doc_id": "ret-default", "text": STORED_TEXT, "as_of": AS_OF}),
            "score_document",
        )
        check(default_rec.get("text") == STORED_TEXT and default_rec.get("text_stored") is True,
              f"默认提交应落库原文并标 text_stored=true：{default_rec.get('text_stored')!r}")
        check(default_rec.get("text_retention_days") == days,
              f"默认提交保留天数应与策略一致（{days}）：{default_rec.get('text_retention_days')!r}")
        check(bool(default_rec.get("text_expires_at")),
              f"默认提交缺原文保留截止时间 text_expires_at：{default_rec!r}")

        no_store_rec = mcp_payload(
            call_mcp("score_document",
                     {"doc_id": "ret-nostore", "text": NS_TEXT_SINGLE, "as_of": AS_OF,
                      "persist_text": False}),
            "score_document",
        )
        check("score" in no_store_rec and no_store_rec.get("evidence_spans"),
              f"不落库提交仍应返回评分结果与证据：{no_store_rec!r}")
        check(no_store_rec.get("text") is None and no_store_rec.get("text_stored") is False,
              f"不落库提交应标 text_stored=false 且 text=null：{no_store_rec!r}")
        check(no_store_rec.get("text_retention_days") == 0
              and no_store_rec.get("text_expires_at") is None,
              f"不落库提交保留期应为 0：{no_store_rec.get('text_retention_days')!r}")

        # 入口 2：score_batch 接受 docs 行上的 persist_text（且顶层同名参数可用）
        batch = mcp_payload(
            call_mcp("score_batch", {
                "docs": [
                    {"doc_id": "ret-batch-ns", "text": NS_TEXT, "as_of": AS_OF, "persist_text": False},
                    {"doc_id": "ret-batch-st", "text": STORED_TEXT + "（其二）", "as_of": AS_OF},
                ],
                "max_concurrency": 1,
            }),
            "score_batch",
        )
        check(batch.get("ok") == 2 and batch.get("failed") == 0,
              f"批量提交应两条都出分：ok={batch.get('ok')} failed={batch.get('failed')}")
        by_doc = {r["doc_id"]: r for r in batch.get("results") or []}
        ns_rec = by_doc["ret-batch-ns"]["record"]
        st_rec = by_doc["ret-batch-st"]["record"]
        check(ns_rec.get("text") is None and ns_rec.get("text_stored") is False
              and ns_rec.get("text_retention_days") == 0 and ns_rec.get("score") is not None,
              f"批量不落库记录标记不对：{ns_rec!r}")
        check(st_rec.get("text") == STORED_TEXT + "（其二）" and st_rec.get("text_stored") is True
              and st_rec.get("text_retention_days") == days,
              f"批量默认记录应落库原文：{st_rec!r}")

        return (
            f"get_retention_policy 返回默认 persist_text=true、保留 {days} 天（自 scored_at 起算）"
            "与 persist_text=false 不落库说明；score_document / score_batch 均接受 persist_text，"
            "落库/不落库记录标记与策略一致（text_stored/text_retention_days/text_expires_at）"
        )


def scenario_2():
    """acc-ss-ret-2：声明不落库的提交 → 评分可返回，原文不出现在任何回查面。"""
    with tempfile.TemporaryDirectory() as td:
        db = str(Path(td) / "s.db")
        llm = make_fake_llm_class()()
        srv = setup_server(db, llm)

        # 批量入口：顶层 persist_text=false 作为默认；st-1 行上显式 true 作为默认落库对照。
        batch = mcp_payload(
            call_mcp("score_batch", {
                "docs": [
                    {"doc_id": "ns-1", "text": NS_TEXT, "as_of": AS_OF, "persist_text": False},
                    {"doc_id": "ns-top", "text": NS_TEXT, "as_of": AS_OF},
                    {"doc_id": "st-1", "text": STORED_TEXT, "as_of": AS_OF, "persist_text": True},
                ],
                "max_concurrency": 1,
                "persist_text": False,
                "batch_id": "batch-ret-nostore",
            }),
            "score_batch",
        )
        check(batch.get("ok") == 3 and batch.get("failed") == 0,
              f"批量评分应三条全部出分：ok={batch.get('ok')} failed={batch.get('failed')}")
        check(batch.get("batch_id") == "batch-ret-nostore",
              f"batch_id 不符：{batch.get('batch_id')!r}")
        task_id = batch.get("task_id")
        check(isinstance(task_id, str) and task_id.startswith("task-"),
              f"批量应返回任务句柄 task_id：{task_id!r}")
        by_doc = {r["doc_id"]: r for r in batch.get("results") or []}
        for doc_id in ("ns-1", "ns-top"):
            rec = by_doc[doc_id]["record"]
            check(rec.get("score") is not None and rec.get("evidence_spans"),
                  f"{doc_id} 评分结果应可返回（含证据）：{rec!r}")
            check(rec.get("text") is None and rec.get("text_stored") is False,
                  f"{doc_id} 应声明原文不落库：text={rec.get('text')!r} text_stored={rec.get('text_stored')!r}")
        check(by_doc["st-1"]["record"].get("text") == STORED_TEXT,
              "默认落库对照记录应带原文")
        _assert_no_text(batch, NS_TEXT, "score_batch 返回")

        # 单篇入口同样声明不落库。
        single = mcp_payload(
            call_mcp("score_document",
                     {"doc_id": "ns-single", "text": NS_TEXT_SINGLE, "as_of": AS_OF,
                      "persist_text": False}),
            "score_document",
        )
        check(single.get("score") is not None and single.get("evidence_spans"),
              f"单篇不落库提交应返回评分结果：{single!r}")
        check(single.get("text") is None and single.get("text_stored") is False,
              f"单篇不落库提交应标 text_stored=false：{single!r}")
        _assert_no_text(single, NS_TEXT_SINGLE, "score_document 返回")

        # 直连 SQLite：不落库记录 text IS NULL；任务结果 JSON 也不含原文。
        rows = raw_scores(db)
        check(set(rows) == {"ns-1", "ns-top", "st-1", "ns-single"}, f"分数记录集合不对：{sorted(rows)}")
        for doc_id in ("ns-1", "ns-top", "ns-single"):
            check(rows[doc_id]["text"] is None, f"{doc_id} scores.text 应为 NULL：{rows[doc_id]['text']!r}")
        check(rows["st-1"]["text"] == STORED_TEXT, "st-1 scores.text 应为原文")
        for raw_json in raw_task_results(db):
            check(NS_TEXT not in raw_json and NS_TEXT_SINGLE not in raw_json,
                  "task_items.result_json 泄漏了不落库原文")

        # 回查面 1：get_score（单条 + 对照）
        got_ns = mcp_payload(call_mcp("get_score", {"doc_id": "ns-1"}), "get_score")
        check(got_ns.get("found") is not False and got_ns.get("score") is not None
              and got_ns.get("evidence_spans"),
              f"get_score 应能取回评分结果：{got_ns!r}")
        check(got_ns.get("text") is None and got_ns.get("text_stored") is False,
              f"get_score 不应返回不落库原文：text={got_ns.get('text')!r}")
        _assert_no_text(got_ns, NS_TEXT, "get_score(ns-1)")
        got_single = mcp_payload(call_mcp("get_score", {"doc_id": "ns-single"}), "get_score")
        check(got_single.get("text") is None, "get_score(ns-single) 不应返回原文")
        _assert_no_text(got_single, NS_TEXT_SINGLE, "get_score(ns-single)")
        got_st = mcp_payload(call_mcp("get_score", {"doc_id": "st-1"}), "get_score")
        check(got_st.get("text") == STORED_TEXT, "对照 st-1 应能取回原文（回查面未整体屏蔽）")

        # 回查面 2：list_scores（按批次 / 全量）
        listed = mcp_payload(
            call_mcp("list_scores", {"batch_id": "batch-ret-nostore"}),
            "list_scores",
        )
        check(listed.get("count") == 3, f"list_scores 应按批次返回 3 条：{listed.get('count')!r}")
        _assert_no_text(listed, NS_TEXT, "list_scores(batch_id)")
        all_listed = mcp_payload(call_mcp("list_scores", {}), "list_scores")
        _assert_no_text(all_listed, NS_TEXT, "list_scores(all)")
        _assert_no_text(all_listed, NS_TEXT_SINGLE, "list_scores(all)")
        for item in listed.get("items") or []:
            if item["doc_id"] in ("ns-1", "ns-top"):
                check(item.get("text") is None and item.get("text_stored") is False,
                      f"list_scores 成员 {item['doc_id']} 不应带原文")
            elif item["doc_id"] == "st-1":
                check(item.get("text") == STORED_TEXT, "list_scores 对照成员应带原文")

        # 回查面 3：按批次浏览（list_score_batches / get_score_batch）
        batches = mcp_payload(call_mcp("list_score_batches", {}), "list_score_batches")
        ids = [b.get("batch_id") for b in batches.get("items") or []]
        check("batch-ret-nostore" in ids, f"批次列表找不到 batch-ret-nostore：{ids}")
        batch_detail = mcp_payload(
            call_mcp("get_score_batch", {"batch_id": "batch-ret-nostore"}),
            "get_score_batch",
        )
        check(batch_detail.get("found") is True and batch_detail.get("score_count") == 3,
              f"按批次整批取回失败：{batch_detail!r}")
        _assert_no_text(batch_detail, NS_TEXT, "get_score_batch")
        ns_member = next(i for i in batch_detail.get("items") or [] if i["doc_id"] == "ns-1")
        check(ns_member.get("text") is None, "get_score_batch 成员不应带不落库原文")

        # 回查面 4：任务结果（get_task_status；item_status 过滤逐条结果）
        task = mcp_payload(
            call_mcp("get_task_status", {"task_id": task_id, "item_status": "ok"}),
            "get_task_status",
        )
        check(task.get("status") == "completed", f"任务应完成：{task.get('status')!r}")
        _assert_no_text(task, NS_TEXT, "get_task_status")
        ns_item = next(i for i in task.get("items") or [] if i["item_key"] == "ns-1")
        check((ns_item.get("result") or {}).get("text") is None,
              "get_task_status 逐条结果不应带不落库原文")

        # 回查面 5：整批导出（json / csv）
        for fmt in ("json", "csv"):
            exported = mcp_payload(
                call_mcp("export_score_batch",
                         {"batch_id": "batch-ret-nostore", "format": fmt}),
                "export_score_batch",
            )
            check(exported.get("found") is True, f"导出应成功：{exported!r}")
            check(NS_TEXT not in str(exported.get("content") or ""),
                  f"export({fmt}) 内容泄漏了不落库原文")
        exported_json = mcp_payload(
            call_mcp("export_score_batch", {"batch_id": "batch-ret-nostore", "format": "json"}),
            "export_score_batch",
        )
        rows_export = {r["doc_id"]: r for r in json.loads(exported_json["content"])["items"]}
        check(rows_export["ns-1"]["text"] in ("", None),
              f"导出 ns-1 的 text 应为空：{rows_export['ns-1']['text']!r}")
        check(rows_export["st-1"]["text"] == STORED_TEXT, "导出的对照记录应带原文")

        # 回查面 6：/review 按批次浏览页面
        review_page = sys.modules["fd_sentiment.review_page"]
        status, html = review_page.render_batch_detail(srv._store(), "batch-ret-nostore", {})
        check(status == 200, f"/review 批次页应 200：{status}")
        check("ns-1" in html, "/review 批次页应列出该批次成员")
        check(NS_TEXT not in html, "/review 批次页出现不落库原文")

        return (
            "不落库提交（批量 ns-1/ns-top + 单篇 ns-single）评分结果均可返回且带 evidence_spans；"
            "直连 SQLite scores.text 为 NULL、task_items 无原文；get_score / list_scores / "
            "list_score_batches / get_score_batch / get_task_status / export(json,csv) / /review "
            "全部查不到原文；默认落库对照 st-1 仍可取回全文"
        )


SCENARIOS = {
    "acc-ss-ret-1": scenario_1,
    "acc-ss-ret-2": scenario_2,
}


def main():
    if len(sys.argv) < 3:
        print("usage: sentiment-retention-policy-probe.py <fd-sentiment-repo> <acc-ss-ret-1|acc-ss-ret-2>", file=sys.stderr)
        return 2
    repo_arg, scenario = sys.argv[1], sys.argv[2]
    if scenario not in SCENARIOS:
        print(json.dumps({"ok": False, "scenario": scenario, "error": f"unknown scenario {scenario}"}, ensure_ascii=False))
        return 2
    try:
        bootstrap(repo_arg)
        detail = SCENARIOS[scenario]()
    except ProbeError as exc:
        print(json.dumps({"ok": False, "scenario": scenario, "error": str(exc)}, ensure_ascii=False))
        return 1
    except Exception as exc:  # noqa: BLE001 - 探针要把底层异常如实落 JSON
        print(json.dumps({"ok": False, "scenario": scenario, "error": f"{type(exc).__name__}: {exc}"}, ensure_ascii=False))
        return 1
    print(json.dumps({"ok": True, "scenario": scenario, "detail": detail}, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    sys.exit(main())