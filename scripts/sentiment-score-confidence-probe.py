#!/usr/bin/env python3
"""us-ss-score-confidence 验收场景探针（product-blueprints/sentiment-analysis.yaml）。

真跑兄弟仓 fd-sentiment 的评分置信度读数与低置信过滤（不触网、不连共享库）：
  - score_batch / list_scores / get_score / submit_correction / list_corrections /
    review_correction 走真实 MCP 工具面（fastmcp Client + build_server），
    分数库与纠错队列落在临时 SQLite 文件；LLM 由按 doc_id 返回预设结果的
    FakeLLM 替身代替（只替换模型客户端）。
  - 「原评分不被改写」用直连 SQLite 的 scores 原始行逐列比对验证，并核对
    分数条数与模型调用次数不变。

场景：
  acc-ss-conf-1  一次批量评分（5 条不同 confidence，含恰好等于阈值的边界条）
                 → list_scores 每条含 text/score/source/batch_id 与 confidence
                 读数；按 confidence_below=0.75 严格低于阈值过滤出低置信子集，
                 条数与对全量结果按同一阈值客户端过滤一致（含 total 与分页合计）。
  acc-ss-conf-2  拿低置信子集逐条提交人工复核结论 → 复核结论落进纠错队列
                 （queue=corrections、status=pending，可关联 score_id / 处理状态）；
                 原评分记录逐列不变、不重打分（模型调用次数不变）。

用法：
  python3 -B scripts/sentiment-score-confidence-probe.py <fd-sentiment-repo> <acc-ss-conf-1|acc-ss-conf-2>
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
THRESHOLD = 0.75
BATCH_ID = "batch-conf-probe"
# 5 条：3 条低于阈值、1 条恰好等于阈值（严格小于故不入选）、1 条高置信。
CONFS = {
    "c-low-1": 0.42,
    "c-low-2": 0.55,
    "c-low-3": 0.74,
    "c-edge": 0.75,
    "c-high": 0.91,
}
LOW_DOCS = sorted(d for d, c in CONFS.items() if c < THRESHOLD)


class ProbeError(AssertionError):
    pass


def check(cond, msg):
    if not cond:
        raise ProbeError(msg)


def bootstrap(repo_arg: str):
    repo = Path(repo_arg).resolve()
    if not (repo / "fd_sentiment" / "server.py").exists():
        raise ProbeError(f"fd-sentiment 仓库无效（缺 fd_sentiment/server.py）：{repo}")
    # 探针绝不写共享 PG：强制走临时 SQLite。
    for k in ("FD_SENTIMENT_PG_URI", "FD_SENTIMENT_PG_DB", "FD_SENTIMENT_PG_ROLE"):
        os.environ.pop(k, None)
    os.environ.pop("FD_SENTIMENT_PROMPT_VERSION", None)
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


def make_fake_llm():
    from fd_sentiment.llm import LLMConfig

    class FakeLLM:
        def __init__(self, model="fake-model-conf"):
            self.cfg = LLMConfig(base_url="http://fake", api_key="k", model=model)
            self.calls: list[str] = []

        def chat(self, messages, *, max_tokens=1500, doc_id=None):
            self.calls.append(str(doc_id))
            conf = CONFS.get(str(doc_id))
            if conf is None:
                raise AssertionError(f"FakeLLM 未提供 doc_id={doc_id!r} 的预设响应")
            return json.dumps(
                {
                    "score": 0.6,
                    "band": "strong_bullish",
                    "confidence": conf,
                    "evidence_spans": [
                        {"quote": QUOTE, "char_start": 0, "char_end": len(QUOTE)}
                    ],
                },
                ensure_ascii=False,
            )

    return FakeLLM()


def setup_server(db: str, llm):
    """真实 MCP server 接到临时 SQLite 与 FakeLLM（只替换 LLM 客户端与库路径）。"""
    os.environ["FD_SENTIMENT_DB"] = db
    for k in ("FD_SENTIMENT_PG_URI", "FD_SENTIMENT_PG_DB", "FD_SENTIMENT_PG_ROLE"):
        os.environ.pop(k, None)
    import fd_sentiment.server as srv

    srv.DEFAULT_DB = db
    srv._client = lambda store=None: llm
    return srv


async def acall_mcp(client, tool: str, args: dict):
    return await client.call_tool(tool, args, raise_on_error=False)


def payload(result, tool: str) -> dict:
    check(not result.is_error, f"{tool} 返回错误：{result!r}")
    body = result.structured_content or result.data
    check(isinstance(body, dict), f"{tool} 返回体不是对象：{body!r}")
    return body


def raw_score_rows(db: str) -> list[dict]:
    conn = sqlite3.connect(db)
    conn.row_factory = sqlite3.Row
    try:
        return [dict(r) for r in conn.execute("SELECT * FROM scores ORDER BY id").fetchall()]
    finally:
        conn.close()


async def run_scenario(client, srv, llm):
    """在同一连接里按 doc_id 打分并返回批量结果。"""
    docs = [
        {"doc_id": doc_id, "text": TEXT, "as_of": AS_OF, "source": f"src-{doc_id}"}
        for doc_id in CONFS
    ]
    res = await acall_mcp(
        client,
        "score_batch",
        {"docs": docs, "max_concurrency": 1, "batch_id": BATCH_ID},
    )
    return payload(res, "score_batch")


def scenario_1():
    """acc-ss-conf-1：每条含 confidence 读数，按阈值过滤低置信子集且条数一致。"""
    from fastmcp import Client

    with tempfile.TemporaryDirectory() as td:
        db = str(Path(td) / "conf1.db")
        llm = make_fake_llm()
        srv = setup_server(db, llm)

        async def go():
            async with Client(srv.build_server()) as client:
                batch = await run_scenario(client, srv, llm)
                check(batch.get("ok") == len(CONFS) and batch.get("failed") == 0,
                      f"批量评分应 5 条全 ok：{batch!r}")
                check(batch.get("batch_id") == BATCH_ID,
                      f"batch_id 不符：{batch.get('batch_id')!r}")
                check(len(llm.calls) == len(CONFS),
                      f"前置打分应调用模型 {len(CONFS)} 次，实得 {len(llm.calls)}")
                for r in batch["results"]:
                    rec = r.get("record") or {}
                    doc_id = r.get("doc_id")
                    check(r.get("status") == "ok", f"{doc_id} 未 ok：{r!r}")
                    check(isinstance(rec.get("confidence"), (int, float))
                          and not isinstance(rec.get("confidence"), bool),
                          f"{doc_id} 的批量记录缺 confidence 读数：{rec!r}")
                    check(abs(float(rec["confidence"]) - CONFS[doc_id]) < 1e-9,
                          f"{doc_id} confidence 不符：{rec.get('confidence')!r}")

                full_res = await acall_mcp(
                    client, "list_scores", {"batch_id": BATCH_ID, "limit": 100})
                low_res = await acall_mcp(
                    client, "list_scores",
                    {"batch_id": BATCH_ID, "confidence_below": THRESHOLD, "limit": 100})
                page1_res = await acall_mcp(
                    client, "list_scores",
                    {"batch_id": BATCH_ID, "confidence_below": THRESHOLD,
                     "limit": 2, "offset": 0})
                page2_res = await acall_mcp(
                    client, "list_scores",
                    {"batch_id": BATCH_ID, "confidence_below": THRESHOLD,
                     "limit": 2, "offset": 2})
                strict_edge_res = await acall_mcp(
                    client, "list_scores",
                    {"batch_id": BATCH_ID, "confidence_below": 0.55, "limit": 100})
                standalone_res = await acall_mcp(
                    client, "list_scores", {"confidence_below": THRESHOLD, "limit": 100})
                zero_res = await acall_mcp(
                    client, "list_scores", {"batch_id": BATCH_ID, "confidence_below": 0, "limit": 100})
                bad_res = await acall_mcp(client, "list_scores", {"confidence_below": 1.5})
                got_res = await acall_mcp(client, "get_score", {"doc_id": "c-low-1"})
                return (full_res, low_res, page1_res, page2_res, strict_edge_res,
                        standalone_res, zero_res, bad_res, got_res)

        (full_res, low_res, p1_res, p2_res, strict_edge_res,
         standalone_res, zero_res, bad_res, got_res) = asyncio.run(go())

        full = payload(full_res, "list_scores")
        low = payload(low_res, "list_scores")
        p1 = payload(p1_res, "list_scores")
        p2 = payload(p2_res, "list_scores")
        strict_edge = payload(strict_edge_res, "list_scores")
        standalone = payload(standalone_res, "list_scores")
        zero = payload(zero_res, "list_scores")
        got = payload(got_res, "get_score")
        check(zero.get("total") == 0 and zero.get("items") == [],
              f"confidence_below=0 应返回空子集：{zero!r}")
        check(bad_res.is_error is True,
              "confidence_below 越界（1.5）应报错而不是静默返回全量")
        err = (bad_res.structured_content or {}).get("error") or {}
        check(err.get("code") == "invalid_input",
              f"越界阈值应报 invalid_input：{err!r}")

        # 1) 每条记录含 confidence 读数与原始契约字段 text/score/source/batch_id。
        check(full.get("total") == len(CONFS) and full.get("count") == len(CONFS),
              f"全量 list_scores 条数不对：{full!r}")
        for item in full["items"]:
            doc_id = item.get("doc_id")
            check(doc_id in CONFS, f"list_scores 出现未知 doc_id：{doc_id!r}")
            conf = item.get("confidence")
            check(isinstance(conf, (int, float)) and not isinstance(conf, bool),
                  f"{doc_id} 缺 confidence 读数：{item!r}")
            check(0.0 <= float(conf) <= 1.0, f"{doc_id} confidence 越界：{conf!r}")
            check(abs(float(conf) - CONFS[doc_id]) < 1e-9,
                  f"{doc_id} confidence 与打分不符：{conf!r} != {CONFS[doc_id]}")
            check(item.get("text") == TEXT, f"{doc_id} 缺原文 text")
            check(isinstance(item.get("score"), (int, float)), f"{doc_id} 缺 score")
            check(item.get("source") == f"src-{doc_id}",
                  f"{doc_id} source 不符：{item.get('source')!r}")
            check(item.get("batch_id") == BATCH_ID,
                  f"{doc_id} batch_id 不符：{item.get('batch_id')!r}")

        # 阈值严格小于：0.75 边界条不混入，低置信子集恰为 3 条。
        check(low.get("confidence_below") == THRESHOLD,
              f"返回未回显本次阈值：{low.get('confidence_below')!r}")
        check(low.get("total") == len(LOW_DOCS) and low.get("count") == len(LOW_DOCS),
              f"低置信子集条数应为 {len(LOW_DOCS)}：{low!r}")
        check(low.get("has_more") is False, "limit=100 时 has_more 应为 false")
        check(sorted(i["doc_id"] for i in low["items"]) == LOW_DOCS,
              f"低置信子集成员不对：{[i['doc_id'] for i in low['items']]!r}")
        check(all(float(i["confidence"]) < THRESHOLD for i in low["items"]),
              "低置信子集混入了不低于阈值的条目")
        check("c-edge" not in {i["doc_id"] for i in low["items"]},
              "confidence 恰好等于阈值（0.75）的条目不应入选「低于阈值」子集")

        # 2) 条数与全量过滤一致：total == 对全量按同一阈值客户端过滤的条数/集合。
        client_filtered = [i for i in full["items"] if float(i["confidence"]) < THRESHOLD]
        check(low["total"] == len(client_filtered),
              f"过滤 total={low['total']} 与全量过滤条数 {len(client_filtered)} 不一致")
        check(low["count"] == len(client_filtered),
              f"过滤 count={low['count']} 与全量过滤条数 {len(client_filtered)} 不一致")
        check({i["id"] for i in low["items"]} == {i["id"] for i in client_filtered},
              "过滤结果集合与全量按同一阈值过滤不一致")

        # 分页合计一致：两页相加 == total，且两页成员不重不漏地覆盖低置信子集。
        check(p1.get("total") == len(LOW_DOCS) and p2.get("total") == len(LOW_DOCS),
              f"分页 total 应保持 {len(LOW_DOCS)}：{p1.get('total')!r}/{p2.get('total')!r}")
        check(p1.get("count") == 2 and p1.get("has_more") is True,
              f"第 1 页形态不对：{p1!r}")
        check(p2.get("count") == 1 and p2.get("has_more") is False,
              f"第 2 页形态不对：{p2!r}")
        paged_ids = [i["id"] for i in p1["items"]] + [i["id"] for i in p2["items"]]
        check(len(paged_ids) == len(set(paged_ids)) == len(LOW_DOCS),
              f"两页合计条数/去重不对：{paged_ids!r}")
        check(set(paged_ids) == {i["id"] for i in low["items"]},
              "两页合计未覆盖低置信子集")

        # 严格语义复验：confidence_below=0.55 只应留下 0.42 那条（0.55 本身不入选）。
        check(strict_edge.get("total") == 1
              and strict_edge["items"][0]["doc_id"] == "c-low-1",
              f"严格小于语义不对：{[i['doc_id'] for i in strict_edge['items']]!r}")

        # 不限定 batch_id 也能单独查低置信子集（同一结果为 3 条）。
        check(standalone.get("total") == len(LOW_DOCS)
              and sorted(i["doc_id"] for i in standalone["items"]) == LOW_DOCS,
              f"不按批次的低置信查询不一致：{[i['doc_id'] for i in standalone['items']]!r}")

        # get_score 同样带 confidence 读数。
        check(got.get("found") is not False and got.get("doc_id") == "c-low-1",
              f"get_score 未取回 c-low-1：{got!r}")
        check(abs(float(got.get("confidence", -1)) - CONFS["c-low-1"]) < 1e-9,
              f"get_score 的 confidence 不符：{got.get('confidence')!r}")

        return (
            f"批量评分 {len(CONFS)} 条均带 confidence 读数（含 text/score/source/batch_id）；"
            f"confidence_below={THRESHOLD} 过滤出低置信子集 {low['total']} 条"
            f"（{', '.join(LOW_DOCS)}），与全量客户端过滤条数一致；分页合计与集合一致，"
            "越界阈值报 invalid_input"
        )


def scenario_2():
    """acc-ss-conf-2：低置信子集提交人工复核结论进纠错队列；原评分不被改写。"""
    from fastmcp import Client

    with tempfile.TemporaryDirectory() as td:
        db = str(Path(td) / "conf2.db")
        llm = make_fake_llm()
        srv = setup_server(db, llm)

        async def go():
            async with Client(srv.build_server()) as client:
                batch = await run_scenario(client, srv, llm)
                check(batch.get("ok") == len(CONFS) and batch.get("failed") == 0,
                      f"批量评分应 5 条全 ok：{batch!r}")
                calls_before = len(llm.calls)
                raw_before = raw_score_rows(db)
                check(len(raw_before) == len(CONFS),
                      f"临时库里评分原始行应为 {len(CONFS)} 条：{len(raw_before)}")

                low = payload(
                    await acall_mcp(
                        client, "list_scores",
                        {"batch_id": BATCH_ID, "confidence_below": THRESHOLD, "limit": 100}),
                    "list_scores",
                )
                check(sorted(i["doc_id"] for i in low["items"]) == LOW_DOCS,
                      f"低置信子集不对：{[i['doc_id'] for i in low['items']]!r}")

                submissions = []
                for item in low["items"]:
                    sub = payload(
                        await acall_mcp(
                            client, "submit_correction",
                            {
                                "score_id": item["id"],
                                "reason": (
                                    f"低置信（confidence={item['confidence']}）条目经人工复核判错，"
                                    "申请改判。"
                                ),
                                "expected_caliber": "存在重大风险披露时不得判强正面。",
                                "reviewer": "analyst-probe",
                            },
                        ),
                        "submit_correction",
                    )
                    submissions.append(sub)
                pending = payload(
                    await acall_mcp(client, "list_corrections", {"status": "pending", "limit": 100}),
                    "list_corrections",
                )
                by_score = payload(
                    await acall_mcp(
                        client, "list_corrections", {"score_id": low["items"][0]["id"]}),
                    "list_corrections",
                )
                accepted = payload(
                    await acall_mcp(
                        client, "review_correction",
                        {
                            "correction_id": submissions[0]["correction_id"],
                            "decision": "accepted",
                            "note": "采纳复核结论",
                        },
                    ),
                    "review_correction",
                )
                low_again = payload(
                    await acall_mcp(
                        client, "list_scores",
                        {"batch_id": BATCH_ID, "confidence_below": THRESHOLD, "limit": 100}),
                    "list_scores",
                )
                got = payload(
                    await acall_mcp(client, "get_score", {"doc_id": low["items"][0]["doc_id"]}),
                    "get_score",
                )
                return (low, submissions, pending, by_score, accepted, low_again, got,
                        calls_before, raw_before)

        (low, submissions, pending, by_score, accepted, low_again, got,
         calls_before, raw_before) = asyncio.run(go())

        check(len(submissions) == len(LOW_DOCS),
              f"应为低置信子集提交 {len(LOW_DOCS)} 条复核结论：{len(submissions)}")
        for sub, item in zip(submissions, low["items"]):
            check(sub.get("created") is True, f"纠错未创建：{sub!r}")
            check(sub.get("queue") == "corrections", f"未进纠错队列：{sub.get('queue')!r}")
            check(sub.get("status") == "pending", f"新纠错应为 pending：{sub.get('status')!r}")
            check(sub.get("score_id") == item["id"],
                  f"纠错未关联低置信条目 id：{sub.get('score_id')!r} != {item['id']!r}")
            check(sub.get("doc_id") == item["doc_id"], f"纠错 doc_id 不符：{sub!r}")
            check(str(sub.get("correction_id", "")).startswith("corr-"),
                  f"correction_id 形态不对：{sub.get('correction_id')!r}")
            check(sub.get("score_record_modified") is False,
                  "提交纠错应声明未改写原评分记录")
            snap = sub.get("original_score") or {}
            check(abs(float(snap.get("confidence", -1)) - float(item["confidence"])) < 1e-9,
                  f"原评分快照的 confidence 不符：{snap!r}")
            check(snap.get("score") == item["score"], "原评分快照的 score 不符")

        # 复核结论全部落进待处理纠错队列，高置信/边界条不在队列里。
        check(pending.get("queue") == "corrections",
              f"队列名不符：{pending.get('queue')!r}")
        check(pending.get("total") == len(LOW_DOCS)
              and pending.get("count") == len(LOW_DOCS),
              f"待处理纠错队列条数应为 {len(LOW_DOCS)}：{pending!r}")
        low_ids = {i["id"] for i in low["items"]}
        check({c["score_id"] for c in pending["items"]} == low_ids,
              f"纠错队列成员应为低置信子集：{[c['score_id'] for c in pending['items']]!r}")
        check(all(c["status"] == "pending" for c in pending["items"]),
              "新提交的纠错应全部处于 pending")
        check({c["correction_id"] for c in pending["items"]}
              == {s["correction_id"] for s in submissions},
              "队列项与提交回执不对应")

        # 可关联回具体条目；处理一条结论只改纠错状态、不改评分。
        check(by_score.get("total") == 1
              and by_score["items"][0]["score_id"] == low["items"][0]["id"],
              f"按 score_id 查关联纠错不对：{by_score!r}")
        check(accepted.get("status") == "accepted"
              and accepted.get("resolution_note") == "采纳复核结论"
              and accepted.get("resolved_at"),
              f"复核处置状态未落库：{accepted!r}")
        check(accepted.get("score_record_modified") is False,
              "处理复核结论不应改写评分记录")

        # 再次按阈值查询：低置信子集成员、confidence 读数与原评分逐条不变。
        check(low_again.get("total") == len(LOW_DOCS)
              and {i["id"] for i in low_again["items"]} == low_ids,
              f"复核后低置信子集发生变化：{low_again!r}")
        before_by_id = {i["id"]: i for i in low["items"]}
        for item in low_again["items"]:
            before = before_by_id[item["id"]]
            for k in ("confidence", "score", "band", "text", "source", "batch_id"):
                check(item.get(k) == before.get(k),
                      f"条目 {item['doc_id']} 的 {k} 被改写：{before.get(k)!r} -> {item.get(k)!r}")

        # 回查到的那条评分：原分不变 + 关联纠错记录带处理状态。
        first = low["items"][0]
        check(got.get("id") == first["id"], f"get_score 条目不符：{got!r}")
        check(got.get("confidence") == first["confidence"]
              and got.get("score") == first["score"]
              and got.get("band") == first["band"],
              f"get_score 显示评分被改写：{got!r}")
        check(got.get("correction_count") == 1,
              f"get_score 关联纠错条数不对：{got.get('correction_count')!r}")
        corr = (got.get("corrections") or [{}])[0]
        check(corr.get("correction_id") == submissions[0]["correction_id"]
              and corr.get("status") == "accepted",
              f"get_score 未带出关联纠错及处理态：{corr!r}")

        # 最硬证据：直连 SQLite 原始行逐列不变、条数不变、模型调用次数不变。
        raw_after = raw_score_rows(db)
        check(raw_after == raw_before,
              "提交/处理复核结论改写了 scores 原始行（逐列比对不一致）")
        check(len(raw_after) == len(raw_before),
              f"评分条数发生变化：{len(raw_before)} -> {len(raw_after)}")
        check(len(llm.calls) == calls_before,
              f"提交/处理复核结论触发了重新打分：{calls_before} -> {len(llm.calls)}")

        return (
            f"低置信子集 {len(LOW_DOCS)} 条（{', '.join(LOW_DOCS)}）逐条提交复核结论并进入纠错队列"
            f"（queue=corrections、status=pending）；处置一条 accepted 只改纠错状态；"
            f"scores 原始行逐列不变、条数不变、模型调用保持 {calls_before} 次"
        )


SCENARIOS = {
    "acc-ss-conf-1": scenario_1,
    "acc-ss-conf-2": scenario_2,
}


def main():
    if len(sys.argv) < 3:
        print(
            "usage: sentiment-score-confidence-probe.py <fd-sentiment-repo> "
            "<acc-ss-conf-1|acc-ss-conf-2>",
            file=sys.stderr,
        )
        return 2
    repo_arg, scenario = sys.argv[1], sys.argv[2]
    if scenario not in SCENARIOS:
        print(json.dumps(
            {"ok": False, "scenario": scenario, "error": f"unknown scenario {scenario}"},
            ensure_ascii=False,
        ))
        return 2
    try:
        bootstrap(repo_arg)
        detail = SCENARIOS[scenario]()
    except ProbeError as exc:
        print(json.dumps(
            {"ok": False, "scenario": scenario, "error": str(exc)}, ensure_ascii=False))
        return 1
    except Exception as exc:  # noqa: BLE001 - 探针要把底层异常如实落 JSON
        print(json.dumps(
            {"ok": False, "scenario": scenario,
             "error": f"{type(exc).__name__}: {exc}"},
            ensure_ascii=False,
        ))
        return 1
    print(json.dumps(
        {"ok": True, "scenario": scenario, "detail": detail}, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    sys.exit(main())