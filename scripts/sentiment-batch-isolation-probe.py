#!/usr/bin/env python3
"""us-ss-batch-failure-isolation 验收场景探针（product-blueprints/sentiment-analysis.yaml）。

真跑兄弟仓 fd-sentiment 的批量打分/任务重试实现（不触网、不连共享库）：
  - score_batch / scoring / storage.Store / tasks.TaskStore 全部用真实代码，只把 LLM
    替身为 FakeLLM（97 条正常文本返回合法 evidence_spans；3 条无标点单段超长文本
    触发网关 413 拒收，模拟脏数据造成的逐条失败）。
  - retry_failed / get_task_status 走真实 MCP 工具面（fastmcp Client + build_server），
    任务库与分数库落在临时 SQLite 文件。

场景：
  acc-ss-isolation-1  100 条里 3 条超长失败、97 条出分，逐条带失败原因，
                      total/ok/failed 计数与实际一致。
  acc-ss-isolation-2  用上一步 task_id 调 retry_failed：只重跑 3 条失败项，
                      97 条已 ok 计入 skipped_already_ok 且不重复打分；
                      重跑后计数更新为 100 ok / 0 failed，原 ok 结果不变。

用法：
  python3 -B scripts/sentiment-batch-isolation-probe.py <fd-sentiment-repo> <scenario>
输出：最后一行 JSON {"ok": true|false, "scenario": ..., ...}；失败退出 1。
"""
from __future__ import annotations

import asyncio
import json
import os
import re
import sys
import tempfile
from collections import Counter
from pathlib import Path

NORMAL_TOTAL = 97
LONG_LENGTHS = (15000, 18000, 21000)
AS_OF = "2026-12-27"
QUOTE = "公司业绩预增"
MAX_GATEWAY_CHARS = 12000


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


def build_docs():
    from fd_sentiment.scoring import ScoreRequest

    normal = [ScoreRequest(f"ok-{i:03d}", normal_text(i), AS_OF) for i in range(NORMAL_TOTAL)]
    longs = [
        # 无标点、无换行的单段长文本：切块器无法按段落/句子切开，单块超网关上限 → 该条失败。
        ScoreRequest(f"long-{j}", "长" * n, AS_OF)
        for j, n in enumerate(LONG_LENGTHS, 1)
    ]
    # 三条长文本穿插在中间，验证前后 97 条都不被它拖垮。
    return normal[:17] + [longs[0]] + normal[17:58] + [longs[1]] + normal[58:91] + [longs[2]] + normal[91:]


def make_fake_llm_class():
    from fd_sentiment.llm import LLMConfig

    class FakeLLM:
        def __init__(self, model="fake-model", max_chars=MAX_GATEWAY_CHARS):
            self.cfg = LLMConfig(base_url="http://fake", api_key="k", model=model)
            self.calls = []
            self.max_chars = max_chars

        def chat(self, messages, *, max_tokens=1500, doc_id=None):
            self.calls.append(doc_id)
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


def seed_batch(db: str):
    from fd_sentiment.batch import score_batch
    from fd_sentiment.prompt import default_prompt
    from fd_sentiment.storage import Store
    from fd_sentiment.tasks import TaskStore

    store = Store(db)
    tstore = TaskStore(db)
    docs = build_docs()
    FakeLLM = make_fake_llm_class()
    llm = FakeLLM()
    out = score_batch(
        llm,
        docs,
        store=store,
        prompt=default_prompt(),
        max_concurrency=1,
        skip_existing=False,
        task_store=tstore,
    )
    return store, tstore, llm, docs, out


def assert_ok_records(ok_results, texts_by_doc):
    for r in ok_results:
        rec = r.get("record")
        check(isinstance(rec, dict), f"{r.get('doc_id')} 的 ok 结果缺 record：{r!r}")
        check(rec.get("doc_id") == r["doc_id"], f"record.doc_id 不一致：{rec.get('doc_id')} != {r['doc_id']}")
        check(isinstance(rec.get("score"), (int, float)) and -1 <= rec["score"] <= 1, f"{r['doc_id']} score 非法：{rec.get('score')!r}")
        check(bool(rec.get("band")), f"{r['doc_id']} 缺 band")
        check(isinstance(rec.get("confidence"), (int, float)) and 0 <= rec["confidence"] <= 1, f"{r['doc_id']} confidence 非法：{rec.get('confidence')!r}")
        spans = rec.get("evidence_spans")
        check(isinstance(spans, list) and spans, f"{r['doc_id']} 缺 evidence_spans")
        text = texts_by_doc[r["doc_id"]]
        for sp in spans:
            check(isinstance(sp, dict) and sp.get("quote"), f"{r['doc_id']} evidence_span 缺 quote：{sp!r}")
            check(sp["quote"] in text, f"{r['doc_id']} 的 quote 不是原文逐字子串：{sp['quote'][:40]!r}")
        check(rec.get("as_of") == AS_OF, f"{r['doc_id']} as_of 不符：{rec.get('as_of')!r}")


def scenario_1():
    with tempfile.TemporaryDirectory() as td:
        db = str(Path(td) / "s.db")
        store, tstore, llm, docs, out = seed_batch(db)

        check(out.get("total") == 100, f"total 应为 100，实得 {out.get('total')!r}")
        check(out.get("ok") == NORMAL_TOTAL, f"ok 应为 {NORMAL_TOTAL}，实得 {out.get('ok')!r}")
        check(out.get("failed") == 3, f"failed 应为 3，实得 {out.get('failed')!r}")
        check(out.get("skipped") == 0, f"skipped 应为 0，实得 {out.get('skipped')!r}")
        check(out.get("prompt_version") and out.get("model") == "fake-model", f"返回缺 prompt_version/model：{out.get('prompt_version')!r}/{out.get('model')!r}")
        task_id = out.get("task_id")
        check(isinstance(task_id, str) and task_id.startswith("task-"), f"未返回 task_id：{task_id!r}")

        results = out.get("results") or []
        check(len(results) == 100, f"results 条数应为 100，实得 {len(results)}")
        tally = Counter(r.get("status") for r in results)
        check(tally == Counter({"ok": 97, "failed": 3}), f"逐条状态计数与实际不一致：{dict(tally)}")

        ok_results = [r for r in results if r.get("status") == "ok"]
        failed_results = [r for r in results if r.get("status") == "failed"]
        check(len(ok_results) == 97 and len(failed_results) == 3, "ok/failed 条数不对")

        texts_by_doc = {d.doc_id: d.text for d in docs}
        assert_ok_records(ok_results, texts_by_doc)
        check({r["doc_id"] for r in ok_results} == {f"ok-{i:03d}" for i in range(NORMAL_TOTAL)}, "97 条正常文本没有全部出分")

        failed_ids = {r["doc_id"] for r in failed_results}
        check(failed_ids == {"long-1", "long-2", "long-3"}, f"失败条目不是那 3 条超长文本：{sorted(failed_ids)}")
        errors = [r.get("error") for r in failed_results]
        check(all(isinstance(e, str) and e.strip() for e in errors), f"失败条目必须逐条带失败原因：{errors!r}")
        check(len(set(errors)) == 3, f"三条超长文本的失败原因应各自不同：{errors!r}")
        for err in errors:
            check("超长" in err, f"失败原因未说明超长：{err!r}")
            m = re.search(r"（(\d+) 字符", err)
            check(m and int(m.group(1)) > MAX_GATEWAY_CHARS, f"失败原因未带该条实际长度：{err!r}")
        check(not any(r.get("record") for r in failed_results), "失败条目不应带分数记录")

        info = tstore.status(task_id)
        check(info is not None and info["status"] == "failed", f"任务状态应如实为 failed：{info!r}")
        check(info["total"] == 100 and info["processed"] == 100 and info["progress"] == "100/100", f"进度不符：{info.get('progress')} total={info.get('total')} processed={info.get('processed')}")
        check(info["counts"] == {"pending": 0, "ok": 97, "failed": 3}, f"任务计数不符：{info['counts']}")
        items = tstore.items(task_id)
        check(Counter(i["status"] for i in items) == Counter({"ok": 97, "failed": 3}), "任务条目计数与实际不一致")
        check(len(llm.calls) == 100, f"100 条都应尝试打分（失败不短路），实际模型调用 {len(llm.calls)} 次")

        return f"100 条：97 条出分（逐条带 score/band/confidence/verbatim evidence_spans），3 条超长进 failed 且各自带原因（{errors[0][:44]}…）；total=100 ok=97 failed=3，task_id={task_id}"


def call_mcp_tools(server_mod, task_id, resupply):
    from fastmcp import Client

    async def go():
        async with Client(server_mod.build_server()) as client:
            retry_res = await client.call_tool(
                "retry_failed",
                {"task_id": task_id, "docs": resupply, "max_concurrency": 1},
                raise_on_error=False,
            )
            status_res = await client.call_tool(
                "get_task_status",
                {"task_id": task_id},
                raise_on_error=False,
            )
            return retry_res, status_res

    retry_res, status_res = asyncio.run(go())
    check(not retry_res.is_error, f"retry_failed 返回错误：{retry_res!r}")
    check(not status_res.is_error, f"get_task_status 返回错误：{status_res!r}")
    retry_payload = retry_res.structured_content or retry_res.data
    status_payload = status_res.structured_content or status_res.data
    check(isinstance(retry_payload, dict), f"retry_failed 返回体不是对象：{retry_payload!r}")
    check(isinstance(status_payload, dict), f"get_task_status 返回体不是对象：{status_payload!r}")
    return retry_payload, status_payload


def scenario_2():
    with tempfile.TemporaryDirectory() as td:
        db = str(Path(td) / "s.db")
        store, tstore, seed_llm, docs, seed_out = seed_batch(db)
        task_id = seed_out["task_id"]
        check(seed_out["ok"] == 97 and seed_out["failed"] == 3, "前置批次未按 97 ok / 3 failed 建立")

        # 重跑前的基线：97 条 ok 的存储记录与任务条目。
        scores_before = {r["doc_id"]: r for r in store.list_scores(limit=500)}
        check(len(scores_before) == 97, f"前置分数记录应为 97 条，实得 {len(scores_before)}")
        items_before = {i["item_key"]: i for i in tstore.items(task_id)}
        ok_keys = sorted(k for k, v in items_before.items() if v["status"] == "ok")
        check(len(ok_keys) == 97, "前置任务条目应有 97 条 ok")

        # 走真实 server 工具面（只替换 LLM 客户端，分数库/任务库仍是同一临时 SQLite）。
        os.environ["FD_SENTIMENT_DB"] = db
        os.environ.pop("FD_SENTIMENT_PG_URI", None)
        import fd_sentiment.server as srv

        srv.DEFAULT_DB = db
        FakeLLM = make_fake_llm_class()
        retry_llm = FakeLLM()
        srv._client = lambda store=None: retry_llm

        # 重传全量 docs：97 条已 ok + 3 条改短后的失败项（匹配任务里的 doc_id）。
        resupply = [
            {"doc_id": f"ok-{i:03d}", "text": normal_text(i), "as_of": AS_OF}
            for i in range(NORMAL_TOTAL)
        ]
        corrected = {}
        for j in range(1, 4):
            text = f"公司业绩预增，净利润同比增长 {90 + j}%。"
            corrected[f"long-{j}"] = text
            resupply.append({"doc_id": f"long-{j}", "text": text, "as_of": AS_OF})

        retry_payload, status_payload = call_mcp_tools(srv, task_id, resupply)

        check(retry_payload.get("task_id") == task_id, f"retry_failed task_id 不一致：{retry_payload.get('task_id')!r}")
        check(retry_payload.get("skipped_already_ok") == 97, f"skipped_already_ok 应为 97，实得 {retry_payload.get('skipped_already_ok')!r}")
        check(retry_payload.get("remaining") == [], f"重跑后仍点名剩余条目：{retry_payload.get('remaining')!r}")
        check(retry_payload.get("remaining_counts") == {"failed": 0, "pending": 0}, f"重跑后剩余计数不对：{retry_payload.get('remaining_counts')!r}")
        check(retry_payload.get("status") == "completed", f"重跑后任务状态应为 completed：{retry_payload.get('status')!r}")

        retry_results = retry_payload.get("results") or []
        check(len(retry_results) == 3, f"retry_failed 只应重跑 3 条失败项，实得 {len(retry_results)} 条结果")
        check({r.get("doc_id") for r in retry_results} == set(corrected), f"重跑条目不是失败项：{sorted(r.get('doc_id') for r in retry_results)}")
        check(all(r.get("status") == "ok" for r in retry_results), f"重跑结果不全是 ok：{[r.get('status') for r in retry_results]}")
        check(retry_payload.get("total") == 3 and retry_payload.get("ok") == 3 and retry_payload.get("failed") == 0, f"重跑计数不符：total={retry_payload.get('total')} ok={retry_payload.get('ok')} failed={retry_payload.get('failed')}")
        assert_ok_records(retry_results, corrected)

        # 只重跑失败项：模型只被这 3 条调用，97 条已 ok 未被重复打分。
        check(len(retry_llm.calls) == 3, f"已 ok 项被重复打分：重试模型调用 {len(retry_llm.calls)} 次（应 3 次）")
        check(set(retry_llm.calls) == set(corrected), f"重试调用的 doc_id 不是那 3 条失败项：{retry_llm.calls!r}")

        # 重跑后计数更新：任务 100/100 completed，库内 100 条分数。
        check(status_payload.get("task_id") == task_id, "get_task_status task_id 不一致")
        check(status_payload.get("status") == "completed", f"get_task_status 状态应为 completed：{status_payload.get('status')!r}")
        check(status_payload.get("progress") == "100/100", f"get_task_status 进度应为 100/100：{status_payload.get('progress')!r}")
        check(status_payload.get("counts") == {"pending": 0, "ok": 100, "failed": 0}, f"get_task_status 计数未更新：{status_payload.get('counts')!r}")
        info = tstore.status(task_id)
        check(info["status"] == "completed" and info["counts"] == {"pending": 0, "ok": 100, "failed": 0}, f"任务表计数未更新：{info!r}")
        check(store.score_count() == 100, f"分数库应共 100 条，实得 {store.score_count()}")

        # 原 97 条 ok 的分数记录与任务条目逐条不变（不被重跑改写）。
        scores_after = {r["doc_id"]: r for r in store.list_scores(limit=500)}
        check(len(scores_after) == 100, f"重跑后分数记录应为 100 条，实得 {len(scores_after)}")
        for key in ok_keys:
            check(scores_after.get(key) == scores_before[key], f"原 ok 分数记录被改写：{key}")
        items_after = {i["item_key"]: i for i in tstore.items(task_id)}
        for key in ok_keys:
            check(items_after.get(key) == items_before[key], f"原 ok 任务条目被改写：{key}")
        for key, text in corrected.items():
            item = items_after[key]
            check(item["status"] == "ok" and item["error"] is None and item["result"], f"重跑条目未更新为 ok：{key} -> {item!r}")

        return f"retry_failed 只重跑 3 条失败项（模型调用 3 次，doc_id={sorted(corrected)}），97 条已 ok 计入 skipped_already_ok 且零重复打分；任务 completed 100/100（ok=100 failed=0），原 97 条记录逐条不变"


SCENARIOS = {
    "acc-ss-isolation-1": scenario_1,
    "acc-ss-isolation-2": scenario_2,
}


def main():
    if len(sys.argv) < 3:
        print("usage: sentiment-batch-isolation-probe.py <fd-sentiment-repo> <acc-ss-isolation-1|acc-ss-isolation-2>", file=sys.stderr)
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