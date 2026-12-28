#!/usr/bin/env python3
"""us-ss-correction-feedback 验收场景探针（product-blueprints/sentiment-analysis.yaml）。

真跑兄弟仓 fd-sentiment 的错分纠错队列（不触网、不连共享库）：
  - score_document / submit_correction / list_corrections / review_correction /
    get_score 走真实 MCP 工具面（fastmcp Client + build_server），
    分数库与纠错队列落在临时 SQLite 文件；LLM 由 FakeLLM 替身返回。
  - 「原评分记录不被改写」用直连 SQLite 的原始行逐列比对来验证（不走会被
    附加字段包装的读接口），并核对分数条数与模型调用次数不变。

场景：
  acc-ss-corr-1  某条评分被复核者判为错分 → 提交纠错（条目 id + 理由 + 期望口径）
                 → 进复核队列（status=pending、queue=corrections）；
                 原评分记录逐列不变、不重打分（与 us-ss-audit 的审计语义一致）。
  acc-ss-corr-2  纠错队列里有待处理与已处理样本 → 查看某条历史评分（get_score）
                 → 能找到关联的纠错记录与处理状态（pending / accepted / rejected），
                 处理纠错只改纠错状态、不改写原评分。

用法：
  python3 -B scripts/sentiment-correction-feedback-probe.py <fd-sentiment-repo> <acc-ss-corr-1|acc-ss-corr-2>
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
TEXT = "公司发布业绩预告：预计上半年净利润同比增长 120% 至 150%，主要因主营业务收入大幅增长。"
QUOTE = "预计上半年净利润同比增长 120% 至 150%"
REASON = "公告同时披露大额减值风险，复核认为判强正面偏乐观。"
EXPECTED_CALIBER = "存在重大风险披露时最高只到偏正面，不得判强正面。"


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
    for k in ("FD_SENTIMENT_PG_URI", "FD_SENTIMENT_PG_DB", "FD_SENTIMENT_PG_ROLE"):
        os.environ.pop(k, None)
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

    class FakeLLM:
        def __init__(self, model="fake-model"):
            self.cfg = LLMConfig(base_url="http://fake", api_key="k", model=model)
            self.calls = []

        def chat(self, messages, *, max_tokens=1500, doc_id=None):
            self.calls.append(doc_id)
            return json.dumps(
                {
                    "score": 0.7,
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
    """把真实 server 接到临时 SQLite 与 FakeLLM（只替换 LLM 客户端与库路径）。"""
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


def call_mcp(tool: str, args: dict):
    from fastmcp import Client

    srv = sys.modules["fd_sentiment.server"]

    async def go():
        async with Client(srv.build_server()) as client:
            return await client.call_tool(tool, args, raise_on_error=False)

    return asyncio.run(go())


def raw_score_row(db: str, score_id: int) -> dict:
    """直连 SQLite 取 scores 原始行：验证「原评分记录不被改写」的可信基线。"""
    conn = sqlite3.connect(db)
    conn.row_factory = sqlite3.Row
    try:
        row = conn.execute("SELECT * FROM scores WHERE id=?", (score_id,)).fetchone()
        return dict(row) if row is not None else {}
    finally:
        conn.close()


def raw_score_rows(db: str) -> list[dict]:
    conn = sqlite3.connect(db)
    conn.row_factory = sqlite3.Row
    try:
        return [dict(r) for r in conn.execute("SELECT * FROM scores ORDER BY id").fetchall()]
    finally:
        conn.close()


def raw_correction_rows(db: str) -> list[dict]:
    conn = sqlite3.connect(db)
    conn.row_factory = sqlite3.Row
    try:
        return [dict(r) for r in conn.execute("SELECT * FROM corrections ORDER BY id").fetchall()]
    finally:
        conn.close()


def score_once(srv, db, llm, doc_id="d1"):
    res = call_mcp("score_document", {"doc_id": doc_id, "text": TEXT, "as_of": AS_OF})
    rec = mcp_payload(res, "score_document")
    check(rec.get("created") is True, f"score_document 未创建新记录：{rec!r}")
    check(isinstance(rec.get("id"), int), f"score_document 返回缺条目 id：{rec!r}")
    check(rec.get("evidence_spans"), f"评分缺 evidence_spans：{rec!r}")
    return rec


def scenario_1():
    """acc-ss-corr-1：提交纠错进复核队列；原评分记录不被改写。"""
    with tempfile.TemporaryDirectory() as td:
        db = str(Path(td) / "s.db")
        llm = make_fake_llm_class()()
        srv = setup_server(db, llm)

        rec = score_once(srv, db, llm, "d1")
        score_id = rec["id"]
        raw_before = raw_score_row(db, score_id)
        all_before = raw_score_rows(db)
        calls_before = len(llm.calls)
        check(calls_before == 1, f"前置打分应调用模型 1 次，实得 {calls_before}")
        check(raw_before, "临时库里读不到刚落库的评分原始行")

        sub = mcp_payload(
            call_mcp(
                "submit_correction",
                {
                    "score_id": score_id,
                    "reason": REASON,
                    "expected_caliber": EXPECTED_CALIBER,
                    "reviewer": "probe-reviewer",
                },
            ),
            "submit_correction",
        )
        check(sub.get("created") is True, f"纠错未创建：{sub!r}")
        check(sub.get("queue") == "corrections", f"纠错未进纠错队列：{sub.get('queue')!r}")
        check(sub.get("status") == "pending", f"新纠错状态应为 pending：{sub.get('status')!r}")
        cid = sub.get("correction_id")
        check(isinstance(cid, str) and cid.startswith("corr-"), f"correction_id 形态不对：{cid!r}")
        check(sub.get("score_id") == score_id, f"纠错未关联条目 id：{sub.get('score_id')!r}")
        check(sub.get("doc_id") == "d1", f"纠错 doc_id 不符：{sub.get('doc_id')!r}")
        check(sub.get("reason") == REASON, "纠错理由未原样保存")
        check(sub.get("expected_caliber") == EXPECTED_CALIBER, "期望口径未原样保存")
        check(sub.get("score_record_modified") is False, "提交纠错应声明未改写评分记录")
        snap = sub.get("original_score") or {}
        check(snap.get("score") == rec.get("score") and snap.get("band") == rec.get("band")
              and snap.get("evidence_spans") == rec.get("evidence_spans"),
              f"纠错样本未冻结原评分快照：{snap!r}")

        # 原评分记录逐列不变：直连 SQLite 原始行比对 + 全表一致 + 不重打分。
        raw_after = raw_score_row(db, score_id)
        check(raw_after == raw_before,
              f"提交纠错改写了原评分记录原始行：{raw_before!r} -> {raw_after!r}")
        check(raw_score_rows(db) == all_before, "提交纠错导致了额外评分记录/改写")
        check(len(llm.calls) == calls_before,
              f"提交纠错触发了模型调用：{calls_before} -> {len(llm.calls)}")

        # 纠错进复核队列：待处理队列可按 status=pending 找到，字段完整。
        queue = mcp_payload(
            call_mcp("list_corrections", {"status": "pending"}),
            "list_corrections",
        )
        check(queue.get("queue") == "corrections", f"队列名不符：{queue.get('queue')!r}")
        check(queue.get("total") == 1 and queue.get("count") == 1,
              f"待处理纠错队列条数不对：{queue!r}")
        item = queue["items"][0]
        check(item.get("correction_id") == cid and item.get("status") == "pending",
              f"队列项不是刚提交的纠错：{item!r}")
        check(item.get("reason") == REASON and item.get("expected_caliber") == EXPECTED_CALIBER,
              "队列项缺少理由/期望口径")
        check(len(raw_correction_rows(db)) == 1, "corrections 表行数不对")

        # 错误入参不落队列：不存在的条目 id 报 not_found，缺理由报 invalid_input。
        missing = call_mcp(
            "submit_correction",
            {"score_id": 999999, "reason": "x", "expected_caliber": "y"},
        )
        check(missing.is_error is True, "不存在的条目 id 不应成功提交纠错")
        err = (missing.structured_content or {}).get("error") or {}
        check(err.get("code") == "not_found", f"不存在的条目 id 应报 not_found：{err!r}")
        blank = call_mcp(
            "submit_correction",
            {"score_id": score_id, "reason": "   ", "expected_caliber": EXPECTED_CALIBER},
        )
        check(blank.is_error is True, "空理由不应成功提交纠错")
        err2 = (blank.structured_content or {}).get("error") or {}
        check(err2.get("code") == "invalid_input",
              f"空理由应报 invalid_input：{err2!r}")
        check(len(raw_correction_rows(db)) == 1, "失败的提交不应在队列里留下行")

        return (
            f"条目 id={score_id} 提交纠错 {cid} 进复核队列（status=pending）；"
            f"原评分记录原始行逐列不变、评分条数不变、模型调用保持 {calls_before} 次"
        )


def scenario_2():
    """acc-ss-corr-2：查看历史评分能找到关联纠错记录与处理状态。"""
    with tempfile.TemporaryDirectory() as td:
        db = str(Path(td) / "s.db")
        llm = make_fake_llm_class()()
        srv = setup_server(db, llm)

        rec1 = score_once(srv, db, llm, "d1")
        rec2 = score_once(srv, db, llm, "d2")
        raw1_before = raw_score_row(db, rec1["id"])
        raw2_before = raw_score_row(db, rec2["id"])
        calls_before = len(llm.calls)
        check(calls_before == 2, f"前置应为 2 次模型调用，实得 {calls_before}")

        # 同一历史评分收到两条纠错（一条按条目 id，一条按 doc_id），另一条评分一条。
        c1 = mcp_payload(
            call_mcp("submit_correction", {
                "score_id": rec1["id"], "reason": "理由A", "expected_caliber": "口径A",
                "reviewer": "r1"}),
            "submit_correction",
        )
        c2 = mcp_payload(
            call_mcp("submit_correction", {
                "doc_id": "d1", "reason": "理由B", "expected_caliber": "口径B",
                "reviewer": "r2"}),
            "submit_correction",
        )
        c3 = mcp_payload(
            call_mcp("submit_correction", {
                "score_id": rec2["id"], "reason": "理由C", "expected_caliber": "口径C"}),
            "submit_correction",
        )
        check(c2.get("score_id") == rec1["id"], f"doc_id 定位应落到最近一条评分：{c2!r}")
        check(c3.get("score_id") == rec2["id"], "另一条评分的纠错挂错条目")

        # 处理状态流转：c1 accepted、c3 rejected、c2 留在待处理队列。
        a = mcp_payload(
            call_mcp("review_correction", {
                "correction_id": c1["correction_id"], "decision": "accepted",
                "note": "已采纳进口径改进"}),
            "review_correction",
        )
        check(a.get("status") == "accepted" and a.get("resolved_at"),
              f"accepted 处理态未落库：{a!r}")
        check(a.get("resolution_note") == "已采纳进口径改进", "处理备注未落库")
        r = mcp_payload(
            call_mcp("review_correction", {
                "correction_id": c3["correction_id"], "decision": "rejected",
                "note": "原判维持"}),
            "review_correction",
        )
        check(r.get("status") == "rejected" and r.get("resolved_at"),
              f"rejected 处理态未落库：{r!r}")

        # 队列视角：pending 队列里只剩 c2；按 doc 过滤能看到各自状态。
        pending = mcp_payload(call_mcp("list_corrections", {"status": "pending"}),
                              "list_corrections")
        check(pending.get("total") == 1
              and pending["items"][0]["correction_id"] == c2["correction_id"],
              f"pending 队列应只剩 c2：{pending!r}")
        by_doc = mcp_payload(call_mcp("list_corrections", {"doc_id": "d1"}),
                             "list_corrections")
        check(by_doc.get("total") == 2, f"d1 关联纠错应为 2 条：{by_doc!r}")
        by_score = mcp_payload(call_mcp("list_corrections", {"score_id": rec1["id"]}),
                               "list_corrections")
        check(by_score.get("total") == 2, f"按 score_id 过滤应为 2 条：{by_score!r}")

        # 查看某条历史评分：能找回原分 + 关联纠错记录与处理状态（c1 accepted、c2 pending）。
        got = mcp_payload(call_mcp("get_score", {"doc_id": "d1"}), "get_score")
        check(got.get("id") == rec1["id"], f"get_score 返回的不是那条历史评分：{got!r}")
        for k in ("score", "band", "confidence", "evidence_spans", "as_of", "scored_at",
                  "prompt_version", "model"):
            check(got.get(k) == rec1.get(k),
                  f"get_score 与原始评分字段 {k} 不一致（历史评分被改写？）")
        check(got.get("correction_count") == 2,
              f"correction_count 应为 2：{got.get('correction_count')!r}")
        corrs = {c["correction_id"]: c for c in (got.get("corrections") or [])}
        check(set(corrs) == {c1["correction_id"], c2["correction_id"]},
              f"get_score 未带回全部关联纠错：{list(corrs)}")
        check(corrs[c1["correction_id"]]["status"] == "accepted",
              f"c1 处理状态应为 accepted：{corrs[c1['correction_id']]!r}")
        check(corrs[c1["correction_id"]].get("resolution_note") == "已采纳进口径改进",
              "get_score 未带出处理备注")
        check(corrs[c2["correction_id"]]["status"] == "pending",
              f"c2 处理状态应为 pending：{corrs[c2['correction_id']]!r}")
        check(corrs[c2["correction_id"]]["reason"] == "理由B"
              and corrs[c2["correction_id"]]["expected_caliber"] == "口径B",
              f"c2 理由/期望口径缺失：{corrs[c2['correction_id']]!r}")

        got2 = mcp_payload(call_mcp("get_score", {"doc_id": "d2"}), "get_score")
        check(got2.get("correction_count") == 1
              and got2["corrections"][0]["correction_id"] == c3["correction_id"]
              and got2["corrections"][0]["status"] == "rejected",
              f"d2 的关联纠错与处理状态不对：{got2.get('corrections')!r}")

        # 提交/处理纠错与读回查全程都没改写任何评分原始行、没触发模型调用、没新增分数。
        check(raw_score_row(db, rec1["id"]) == raw1_before, "d1 原评分记录被改写")
        check(raw_score_row(db, rec2["id"]) == raw2_before, "d2 原评分记录被改写")
        check(len(raw_score_rows(db)) == 2, "分数记录条数发生了变化")
        check(len(llm.calls) == calls_before,
              f"纠错/回查触发了模型调用：{calls_before} -> {len(llm.calls)}")

        # 无评分记录不伪造纠错与分数。
        absent = mcp_payload(call_mcp("get_score", {"doc_id": "never-scored"}),
                             "get_score")
        check(absent.get("found") is False, f"不存在的评分应返回 found=false：{absent!r}")

        return (
            f"查看历史评分 d1：原分未改写，带回 2 条关联纠错及处理状态"
            f"（{c1['correction_id']}=accepted、{c2['correction_id']}=pending）；"
            f"pending 队列仅剩待处理项；处理纠错不改写任何评分记录（模型调用保持 {calls_before} 次）"
        )


SCENARIOS = {
    "acc-ss-corr-1": scenario_1,
    "acc-ss-corr-2": scenario_2,
}


def main():
    if len(sys.argv) < 3:
        print("usage: sentiment-correction-feedback-probe.py <fd-sentiment-repo> <acc-ss-corr-1|acc-ss-corr-2>", file=sys.stderr)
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
