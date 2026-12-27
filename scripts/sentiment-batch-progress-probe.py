#!/usr/bin/env python3
"""us-ss-batch-progress 验收场景探针（product-blueprints/sentiment-analysis.yaml）。

真跑兄弟仓 fd-sentiment 的批量队列进度实现（不触网、不连共享库）：
  - score_batch / get_task_status 走真实 MCP 工具面（fastmcp Client + build_server），
    任务库与分数库落在临时 SQLite 文件；LLM 由 FakeLLM 替身按条计时/失败。
  - 提交批次在后台线程走真实 MCP 调用，主线程同时用 get_task_status 轮询，
    验证「运行中就能看到进度」，而不是只看终态。

场景：
  acc-ss-prog-1  100 条已提交（task_id 已返回）：轮询返回已完成/总数/失败数三个
                  计数（processed / total / counts.failed，另带 counts.ok 与 progress），
                  全程单调递增不回退；3 条超长失败、97 条出分，失败数当场可见。
  acc-ss-prog-2  全部完成后反复轮询：状态为 completed、计数稳定；轮询只读，
                  不产生新评分（LLM 调用次数与分数库记录均不变）。

用法：
  python3 -B scripts/sentiment-batch-progress-probe.py <fd-sentiment-repo> <acc-ss-prog-1|acc-ss-prog-2>
输出：最后一行 JSON {"ok": true|false, "scenario": ..., ...}；失败退出 1。
"""
from __future__ import annotations

import asyncio
import json
import os
import sys
import tempfile
import threading
import time
from pathlib import Path

NORMAL_TOTAL = 97
LONG_LENGTHS = (15000, 18000, 21000)
TOTAL = NORMAL_TOTAL + len(LONG_LENGTHS)
AS_OF = "2026-12-27"
QUOTE = "公司业绩预增"
MAX_GATEWAY_CHARS = 12000
PER_DOC_DELAY_S = 0.05
POLL_INTERVAL_S = 0.02


class ProbeError(AssertionError):
    pass


def check(cond, msg):
    if not cond:
        raise ProbeError(msg)


def bootstrap(repo_arg: str):
    repo = Path(repo_arg).resolve()
    if not (repo / "fd_sentiment" / "batch.py").exists():
        raise ProbeError(f"fd-sentiment 仓库无效（缺 fd_sentiment/batch.py）：{repo}")
    # 探针不写共享 PG：强制走临时 SQLite。
    os.environ.pop("FD_SENTIMENT_PG_URI", None)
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


def normal_text(i: int) -> str:
    return f"公司业绩预增，净利润同比增长 {i}%。"


def all_docs():
    """100 条：97 条正常 + 3 条超长（无标点单段，触发网关 413 逐条失败）。"""
    docs = [
        {"doc_id": f"ok-{i:03d}", "text": normal_text(i), "as_of": AS_OF}
        for i in range(NORMAL_TOTAL)
    ]
    longs = [
        {"doc_id": f"long-{j}", "text": "长" * n, "as_of": AS_OF}
        for j, n in enumerate(LONG_LENGTHS, 1)
    ]
    return docs[:17] + [longs[0]] + docs[17:58] + [longs[1]] + docs[58:91] + [longs[2]] + docs[91:]


def make_fake_llm_class(delay_s: float = 0.0):
    from fd_sentiment.llm import LLMConfig

    class FakeLLM:
        def __init__(self, model="fake-model", max_chars=MAX_GATEWAY_CHARS):
            self.cfg = LLMConfig(base_url="http://fake", api_key="k", model=model)
            self.calls = []
            self.max_chars = max_chars

        def chat(self, messages, *, max_tokens=1500, doc_id=None):
            self.calls.append(doc_id)
            if delay_s:
                time.sleep(delay_s)
            content = messages[-1]["content"]
            if len(content) > self.max_chars:
                raise RuntimeError(
                    f"网关 413：单条输入超长（{len(content)} 字符，上限 {self.max_chars}）"
                )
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


def mcp_payload(result, tool: str):
    check(not result.is_error, f"{tool} 返回错误：{result!r}")
    payload = result.structured_content or result.data
    check(isinstance(payload, dict), f"{tool} 返回体不是对象：{payload!r}")
    return payload


async def _call_one(tool: str, args: dict):
    from fastmcp import Client

    async with Client(_server().build_server()) as client:
        return await client.call_tool(tool, args, raise_on_error=False)


def call_mcp(tool: str, args: dict) -> dict:
    return mcp_payload(asyncio.run(_call_one(tool, args)), tool)


def _server():
    import fd_sentiment.server as srv

    return srv


def setup_server(db: str, llm):
    """把真实 server 接到临时 SQLite 与 FakeLLM（只替换 LLM 客户端与库路径）。"""
    os.environ["FD_SENTIMENT_DB"] = db
    os.environ.pop("FD_SENTIMENT_PG_URI", None)
    srv = _server()
    srv.DEFAULT_DB = db
    srv._client = lambda store=None: llm
    return srv


def _status_snapshot(payload: dict, *, allow_inflight: bool = False) -> dict:
    """断言返回体含 已完成/总数/失败数 三个计数，并抽出可比对字段。

    TaskStore.status 先读 tasks 行再按 task_items 聚合；运行中两次 SELECT 之间
    可能正好跨过一条记录提交（item 先写、processed 后写），因此中间轮询允许
    `ok+failed` 比 processed 多 1 条；终态必须严格相等。
    """
    counts = payload.get("counts")
    check(isinstance(counts, dict), f"get_task_status 缺 counts：{payload!r}")
    for k in ("pending", "ok", "failed"):
        check(isinstance(counts.get(k), int), f"counts.{k} 不是整数：{counts!r}")
    total = payload.get("total")
    processed = payload.get("processed")
    check(isinstance(total, int) and isinstance(processed, int),
          f"get_task_status 缺 total/processed 计数：total={total!r} processed={processed!r}")
    check(counts["pending"] + counts["ok"] + counts["failed"] == total,
          f"pending+ok+failed 与 total 不一致：counts={counts} total={total}")
    if allow_inflight:
        gap = (counts["ok"] + counts["failed"]) - processed
        check(0 <= gap <= 1,
              f"processed 与 ok+failed 不一致（运行中允许 1 条提交边界差）：processed={processed} counts={counts}")
    else:
        check(processed == counts["ok"] + counts["failed"],
              f"processed 与 ok+failed 不一致：processed={processed} counts={counts}")
        check(counts["pending"] + processed == total,
              f"pending+processed 与 total 不一致：counts={counts} processed={processed} total={total}")
    check(0 <= processed <= total, f"processed 越界：{processed}/{total}")
    check(payload.get("progress") == f"{processed}/{total}",
          f"progress 与计数不一致：{payload.get('progress')!r} != {processed}/{total}")
    return {
        "status": payload.get("status"),
        "total": total,
        "processed": processed,
        "ok": counts["ok"],
        "failed": counts["failed"],
        "pending": counts["pending"],
        "progress": payload.get("progress"),
    }


def scenario_1():
    """acc-ss-prog-1：100 条已提交，运行中轮询进度，计数单调递增不回退。"""
    with tempfile.TemporaryDirectory() as td:
        db = str(Path(td) / "s.db")
        FakeLLM = make_fake_llm_class(delay_s=PER_DOC_DELAY_S)
        llm = FakeLLM()
        srv = setup_server(db, llm)

        import fd_sentiment.tasks as T

        created_ids: list[str] = []
        orig_create = T.TaskStore.create

        def capturing_create(self, kind, keys, meta=None):
            tid = orig_create(self, kind, keys, meta=meta)
            created_ids.append(tid)
            return tid

        T.TaskStore.create = capturing_create

        batch_res: dict = {}
        docs = all_docs()

        def run_batch():
            try:
                batch_res["payload"] = call_mcp(
                    "score_batch",
                    {"docs": docs, "max_concurrency": 2, "skip_existing": False},
                )
            except BaseException as exc:  # noqa: BLE001 - 由主线程统一报错
                batch_res["error"] = f"{type(exc).__name__}: {exc}"

        worker = threading.Thread(target=run_batch, daemon=True)
        worker.start()

        # 拿到任务句柄后（真实 score_batch 已登记任务、逐条推进），立即开始轮询。
        deadline = time.monotonic() + 30
        while not created_ids:
            check(worker.is_alive() or batch_res, "score_batch 未登记任务就结束")
            check(time.monotonic() < deadline, "等待任务登记超时")
            time.sleep(0.005)
        task_id = created_ids[0]
        check(isinstance(task_id, str) and task_id.startswith("task-"),
              f"任务句柄形态不对：{task_id!r}")

        # 主线程复用同一个真实 MCP Client 轮询，避免每次重建 server 拖慢节奏。
        from fastmcp import Client

        poll_loop = asyncio.new_event_loop()
        poll_client_cm = Client(srv.build_server())
        poll_client = poll_loop.run_until_complete(poll_client_cm.__aenter__())

        def poll_status(*, allow_inflight: bool) -> dict:
            res = poll_loop.run_until_complete(
                poll_client.call_tool("get_task_status", {"task_id": task_id}, raise_on_error=False)
            )
            return _status_snapshot(mcp_payload(res, "get_task_status"),
                                    allow_inflight=allow_inflight)

        polls: list[dict] = []
        try:
            while worker.is_alive():
                polls.append(poll_status(allow_inflight=True))
                time.sleep(POLL_INTERVAL_S)
            worker.join()
            check("error" not in batch_res, f"score_batch 调用失败：{batch_res.get('error')}")
            out = batch_res["payload"]
            final = poll_status(allow_inflight=False)
            polls.append(final)
        finally:
            poll_loop.run_until_complete(poll_client_cm.__aexit__(None, None, None))
            poll_loop.close()

        T.TaskStore.create = orig_create

        # 提交返回（solves[0] 字段形态）：task_id + total/ok/skipped/failed/results。
        check(out.get("task_id") == task_id, f"score_batch task_id 与任务表不一致：{out.get('task_id')!r}")
        check(out.get("total") == TOTAL and out.get("ok") == NORMAL_TOTAL
              and out.get("skipped") == 0 and out.get("failed") == 3,
              f"score_batch 计数不符：total={out.get('total')} ok={out.get('ok')} "
              f"skipped={out.get('skipped')} failed={out.get('failed')}")
        check(len(out.get("results") or []) == TOTAL, "score_batch results 条数不等于 100")
        check(len(llm.calls) == TOTAL, f"100 条都应尝试打分，实际模型调用 {len(llm.calls)} 次")

        # 运行中确实观察到了中间进度（不是只有终态）。
        distinct_processed = sorted({p["processed"] for p in polls})
        intermediate = [n for n in distinct_processed if 0 < n < TOTAL]
        check(intermediate, f"轮询未观察到任何中间进度（只在终态可读）：{polls[:3]!r}")
        check(len(polls) >= 3, f"轮询次数过少：{len(polls)}")

        # 三个计数单调递增不回退（total 恒为 100；processed/ok/failed 不下降）。
        prev = polls[0]
        for i, p in enumerate(polls[1:], 1):
            check(p["total"] == TOTAL, f"第 {i} 次轮询 total 漂移：{p['total']}")
            check(p["processed"] >= prev["processed"],
                  f"processed 回退：第 {i} 次 {p['processed']} < {prev['processed']}")
            check(p["ok"] >= prev["ok"], f"ok 计数回退：第 {i} 次 {p['ok']} < {prev['ok']}")
            check(p["failed"] >= prev["failed"],
                  f"failed 计数回退：第 {i} 次 {p['failed']} < {prev['failed']}")
            prev = p

        final = polls[-1]
        check(final["processed"] == TOTAL and final["ok"] == NORMAL_TOTAL and final["failed"] == 3,
              f"终态计数不符：{final!r}")
        check(final["progress"] == "100/100", f"终态 progress 不符：{final['progress']!r}")
        check(final["status"] == "failed",
              f"含 3 条失败的任务终态应为 failed（如实反映失败项）：{final['status']!r}")

        seen_failed_before_end = any(
            0 < p["failed"] < 3 and p["processed"] < TOTAL for p in polls
        )
        return (
            f"100 条提交后中途轮询 {len(polls)} 次，看到 {len(intermediate)} 个中间进度"
            f"（processed 从 0 单调到 100，failed 0→3 不回退"
            f"{'，失败数运行中即可见' if seen_failed_before_end else ''}）；"
            f"终态 100/100（ok=97 failed=3）task_id={task_id}"
        )


def scenario_2():
    """acc-ss-prog-2：全部完成后反复轮询：completed、计数稳定、不产生新评分。"""
    with tempfile.TemporaryDirectory() as td:
        db = str(Path(td) / "s.db")
        FakeLLM = make_fake_llm_class(delay_s=0.0)
        llm = FakeLLM()
        setup_server(db, llm)

        from fd_sentiment.storage import Store

        docs = [
            {"doc_id": f"ok-{i:03d}", "text": normal_text(i), "as_of": AS_OF}
            for i in range(TOTAL)
        ]
        out = call_mcp(
            "score_batch",
            {"docs": docs, "max_concurrency": 4, "skip_existing": False},
        )
        task_id = out.get("task_id")
        check(isinstance(task_id, str) and task_id.startswith("task-"), f"未返回 task_id：{task_id!r}")
        check(out.get("total") == TOTAL and out.get("ok") == TOTAL
              and out.get("skipped") == 0 and out.get("failed") == 0,
              f"前置批次应 100 条全 ok：total={out.get('total')} ok={out.get('ok')} "
              f"skipped={out.get('skipped')} failed={out.get('failed')}")
        check(len(out.get("results") or []) == TOTAL, "前置批次 results 条数不等于 100")

        store = Store(db)
        calls_before = len(llm.calls)
        scores_before = store.list_scores(limit=500)
        count_before = store.score_count()
        check(calls_before == TOTAL, f"前置模型调用应为 100 次，实得 {calls_before}")
        check(count_before == TOTAL, f"前置分数记录应为 100 条，实得 {count_before}")

        payloads = []
        for _ in range(3):
            payloads.append(call_mcp("get_task_status", {"task_id": task_id}))

        snaps = [_status_snapshot(p) for p in payloads]
        for i, s in enumerate(snaps):
            check(s["status"] == "completed", f"第 {i + 1} 次轮询状态应为 completed：{s['status']!r}")
            check(s["total"] == TOTAL and s["processed"] == TOTAL and s["ok"] == TOTAL
                  and s["failed"] == 0 and s["pending"] == 0,
                  f"第 {i + 1} 次轮询计数不稳：{s!r}")
            check(s["progress"] == "100/100", f"第 {i + 1} 次轮询 progress 不稳：{s['progress']!r}")
            check(payloads[i].get("finished_at"), f"第 {i + 1} 次轮询缺 finished_at")
            check(payloads[i].get("task_id") == task_id, "task_id 不一致")

        # 轮询之间返回体稳定（字段与计数都一致；含 finished_at/updated_at）。
        for i in range(1, len(payloads)):
            check(payloads[i] == payloads[0],
                  f"完成后第 {i + 1} 次轮询返回体与首次不一致：{payloads[i]!r} != {payloads[0]!r}")

        # 轮询只读：不产生新评分、不调用模型、不改动既有分数记录。
        check(len(llm.calls) == calls_before,
              f"轮询触发了新模型调用：{calls_before} → {len(llm.calls)}")
        check(store.score_count() == count_before,
              f"轮询产生了新评分记录：{count_before} → {store.score_count()}")
        check(store.list_scores(limit=500) == scores_before,
              "轮询改动了既有分数记录")

        return (
            f"批次 completed 后连续轮询 3 次：状态 completed、计数稳定 100/100"
            f"（ok=100 failed=0），返回体一致；模型调用保持 {calls_before} 次、"
            f"分数记录保持 {count_before} 条，零新增评分；task_id={task_id}"
        )


SCENARIOS = {
    "acc-ss-prog-1": scenario_1,
    "acc-ss-prog-2": scenario_2,
}


def main():
    if len(sys.argv) < 3:
        print("usage: sentiment-batch-progress-probe.py <fd-sentiment-repo> <acc-ss-prog-1|acc-ss-prog-2>", file=sys.stderr)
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