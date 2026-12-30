#!/usr/bin/env python3
"""us-ss-gold-eval 验收场景探针（product-blueprints/sentiment-analysis.yaml）。

真跑兄弟仓 fd-sentiment 的金标评测与跨轮对比（不触网、不连共享库）：
  - run_evaluation / compare_evaluations 走真实 MCP 工具面
    （fastmcp Client + build_server），temp SQLite 落在临时目录；
    LLM 由按 doc_id 返回预设结果的 FakeLLM 替身代替（只替换模型客户端）。
  - 金标集用真实 Store.upsert_gold 写入（与 scripts/build_gold_set.py 同一入口），
    评测走真实打分链路（evidence_spans 校验 / 幂等键 / 落库）。
  - 评测回执落库由直连 SQLite 的 eval_runs 原始行核对（不只看工具返回值）。

场景：
  acc-ss-eval-1  用某个 set_version 跑一次金标评测（高置信桶全错、低置信桶全对）
                 → 返回 run_id / prompt_version / set_version 与按置信度分桶的
                 命中率与准确率；高置信桶不达标时显式标出校准失败。
  acc-ss-eval-2  存在多次评测运行（含一次全失败、零样本的轮次）→ compare_evaluations
                 并排返回 prompt_version / model / set_version / samples / hit_rate /
                 calibration_ok 与 concurrency；零样本运行列出而不是隐藏。

用法：
  python3 -B scripts/sentiment-gold-eval-probe.py <fd-sentiment-repo> <acc-ss-eval-1|acc-ss-eval-2>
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
MODEL_A = "fake-model-a"
MODEL_B = "fake-model-b"
MODEL_C = "fake-model-c"


class ProbeError(AssertionError):
    pass


def check(cond, msg):
    if not cond:
        raise ProbeError(msg)


def bootstrap(repo_arg: str):
    repo = Path(repo_arg).resolve()
    if not (repo / "fd_sentiment" / "evaluate.py").exists() or not (repo / "fd_sentiment" / "server.py").exists():
        raise ProbeError(f"fd-sentiment 仓库无效（缺 fd_sentiment/evaluate.py 或 server.py）：{repo}")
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


def make_fake_llm(model: str, by_doc: dict):
    """按 doc_id 返回预设响应（或抛出预设异常）；保证串行/并发结果确定。"""
    from fd_sentiment.llm import LLMConfig

    class FakeLLM:
        def __init__(self):
            self.cfg = LLMConfig(base_url="http://fake", api_key="k", model=model)
            self.calls: list[str] = []

        def chat(self, messages, *, max_tokens=1500, doc_id=None):
            self.calls.append(str(doc_id))
            spec = by_doc.get(str(doc_id))
            if spec is None:
                raise AssertionError(f"FakeLLM 未提供 doc_id={doc_id!r} 的预设响应")
            if isinstance(spec, Exception):
                raise spec
            return json.dumps(
                {
                    "score": spec["score"],
                    "band": spec["band"],
                    "confidence": spec["confidence"],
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


def call_mcp(tool: str, args: dict) -> dict:
    from fastmcp import Client

    srv = sys.modules["fd_sentiment.server"]

    async def go():
        async with Client(srv.build_server()) as client:
            res = await client.call_tool(tool, args, raise_on_error=False)
            return res

    res = asyncio.run(go())
    check(not res.is_error, f"{tool} 返回错误：{res!r}")
    payload = res.structured_content or res.data
    check(isinstance(payload, dict), f"{tool} 返回体不是对象：{payload!r}")
    return payload


def seed_gold(db: str, set_version: str, doc_ids_and_bands: list[tuple[str, str]]):
    """金标集经真实 Store.upsert_gold 落库（与 build_gold_set.py 同一入口）。"""
    from fd_sentiment.storage import Store

    store = Store(db)
    for doc_id, expected_band in doc_ids_and_bands:
        store.upsert_gold(
            set_version=set_version, doc_id=doc_id, as_of=AS_OF,
            expected_band=expected_band, text=TEXT,
        )


def raw_eval_row(db: str, run_id: str) -> dict:
    """直连 SQLite 读 eval_runs 原始行（验证运行回执真的落库）。"""
    conn = sqlite3.connect(db)
    conn.row_factory = sqlite3.Row
    try:
        row = conn.execute("SELECT * FROM eval_runs WHERE run_id=?", (run_id,)).fetchone()
        return dict(row) if row is not None else {}
    finally:
        conn.close()


def raw_eval_rows(db: str) -> list[dict]:
    conn = sqlite3.connect(db)
    conn.row_factory = sqlite3.Row
    try:
        return [dict(r) for r in conn.execute("SELECT * FROM eval_runs ORDER BY id").fetchall()]
    finally:
        conn.close()


def scenario_1():
    """acc-ss-eval-1：金标评测返回 run_id/prompt_version/set_version 与分桶命中率；校准失败显式标出。"""
    with tempfile.TemporaryDirectory() as td:
        db = str(Path(td) / "eval1.db")
        set_version = "gold-probe-eval"
        gold = [(f"e{i}", "bearish") for i in range(3)] + [
            (f"e{i}", "strong_bullish") for i in range(3, 6)
        ]
        seed_gold(db, set_version, gold)

        # e0..e2：高置信桶（0.85-1.00），全判错（期望 bearish，判 strong_bullish）；
        # e3..e5：低置信桶（0.50-0.70），全判对（期望 strong_bullish，判 strong_bullish）。
        by_doc = {f"e{i}": {"score": 0.7, "band": "strong_bullish", "confidence": 0.95}
                  for i in range(3)}
        by_doc.update({f"e{i}": {"score": 0.7, "band": "strong_bullish", "confidence": 0.55}
                       for i in range(3, 6)})
        llm = make_fake_llm(MODEL_A, by_doc)
        setup_server(db, llm)

        rep = call_mcp("run_evaluation", {"set_version": set_version, "prompt_version": "v7"})

        run_id = rep.get("run_id")
        check(isinstance(run_id, str) and run_id.startswith("eval-"),
              f"run_evaluation 应返回 eval- 前缀的 run_id：{run_id!r}")
        check(rep.get("prompt_version") == "v7",
              f"prompt_version 应为 v7：{rep.get('prompt_version')!r}")
        check(rep.get("set_version") == set_version,
              f"set_version 应为 {set_version}：{rep.get('set_version')!r}")
        check(rep.get("model") == MODEL_A, f"model 不符：{rep.get('model')!r}")
        check(rep.get("samples_scored") == 6 and rep.get("hits") == 3,
              f"应评出 6 条命中 3 条：samples={rep.get('samples_scored')} hits={rep.get('hits')}")
        check(rep.get("hit_rate") == 0.5, f"总命中率应为 0.5：{rep.get('hit_rate')!r}")

        cal = rep.get("calibration") or {}
        check(cal.get("ok") is False, f"高置信桶全错应判校准失败：{cal!r}")
        check(cal.get("shape") == "monotonic_decreasing",
              f"校准形状应为单调递减：{cal.get('shape')!r}")
        check("校准失败" in (cal.get("note") or ""),
              f"校准失败应显式标出（note 含「校准失败」）：{cal.get('note')!r}")

        buckets = {b.get("bucket"): b for b in (cal.get("buckets") or [])}
        check(set(buckets) == {"0.50-0.70", "0.85-1.00"},
              f"分桶表应含低/高两个置信桶：{sorted(buckets)}")
        hi, lo = buckets["0.85-1.00"], buckets["0.50-0.70"]
        check(hi.get("samples") == 3 and hi.get("hits") == 0,
              f"高置信桶应 3 条全错：{hi!r}")
        check(hi.get("accuracy") == 0.0 and hi.get("hit_rate") == 0.0,
              f"高置信桶命中率/准确率应为 0.0：{hi!r}")
        check(lo.get("samples") == 3 and lo.get("hits") == 3,
              f"低置信桶应 3 条全对：{lo!r}")
        check(lo.get("accuracy") == 1.0 and lo.get("hit_rate") == 1.0,
              f"低置信桶命中率/准确率应为 1.0：{lo!r}")

        check(len(llm.calls) == 6, f"评测应逐条调用模型 6 次，实得 {len(llm.calls)}")

        # 运行回执真的落库：直连 SQLite 核对 eval_runs 原始行。
        raw = raw_eval_row(db, run_id)
        check(raw, f"eval_runs 未落库 run_id={run_id}")
        check(raw.get("prompt_version") == "v7" and raw.get("set_version") == set_version,
              f"落库口径字段不符：{raw!r}")
        check(raw.get("samples") == 6 and raw.get("hits") == 3 and raw.get("hit_rate") == 0.5,
              f"落库计数/命中率不符：{raw!r}")
        check(not bool(raw.get("calibration_ok")),
              f"落库 calibration_ok 应为 false：{raw!r}")

        # 用 compare_evaluations 回读同一条回执：只读、不调模型。
        calls_before = len(llm.calls)
        cmp = call_mcp("compare_evaluations", {"run_ids": [run_id]})
        rows = cmp.get("runs") or []
        check(len(rows) == 1 and rows[0].get("run_id") == run_id,
              f"compare_evaluations 未返回该运行回执：{rows!r}")
        row = rows[0]
        check(row.get("calibration_ok") is False, f"并排行 calibration_ok 应为 false：{row!r}")
        check(row.get("samples") == 6 and row.get("hit_rate") == 0.5,
              f"并排行样本量/命中率不符：{row!r}")
        check(row.get("concurrency") == 1, f"并排行应带并发设置 concurrency=1：{row!r}")
        check(len(llm.calls) == calls_before,
              "compare_evaluations 只读，不应触发模型调用")

        return (
            f"set_version={set_version} 评测 run_id={run_id}（prompt v7）：samples=6 "
            f"hit_rate=0.5；分桶 0.50-0.70=1.0、0.85-1.00=0.0，calibration_ok=false "
            f"且 note 显式标「校准失败」；eval_runs 落库原始行核对一致，compare_evaluations 可回读"
        )


def scenario_2():
    """acc-ss-eval-2：并排对比多次运行（含零样本运行如实列出）。"""
    with tempfile.TemporaryDirectory() as td:
        db = str(Path(td) / "eval2.db")
        set_version = "gold-probe-cmp"
        gold = [("c0", "bearish"), ("c1", "bearish"),
                ("c2", "strong_bullish"), ("c3", "strong_bullish")]
        seed_gold(db, set_version, gold)

        # Run 1：v7 / MODEL_A / concurrency=1，低置信桶全错、高置信桶全对 → 校准正常，命中率 0.5。
        by_doc_1 = {
            "c0": {"score": 0.7, "band": "strong_bullish", "confidence": 0.55},
            "c1": {"score": 0.7, "band": "strong_bullish", "confidence": 0.55},
            "c2": {"score": 0.7, "band": "strong_bullish", "confidence": 0.95},
            "c3": {"score": 0.7, "band": "strong_bullish", "confidence": 0.95},
        }
        llm1 = make_fake_llm(MODEL_A, by_doc_1)
        setup_server(db, llm1)
        r1 = call_mcp("run_evaluation", {"set_version": set_version, "prompt_version": "v7",
                                         "concurrency": 1})
        check(r1.get("run_id", "").startswith("eval-"), f"run1 run_id 形态不对：{r1!r}")
        check(r1.get("prompt_version") == "v7" and r1.get("model") == MODEL_A
              and r1.get("set_version") == set_version,
              f"run1 口径字段不符：{r1.get('prompt_version')!r}/{r1.get('model')!r}/{r1.get('set_version')!r}")
        check(r1.get("samples_scored") == 4 and r1.get("hit_rate") == 0.5,
              f"run1 应 4 样本命中率 0.5：{r1.get('samples_scored')}/{r1.get('hit_rate')!r}")
        check(r1.get("calibration", {}).get("ok") is True,
              f"run1 低桶 0→高桶 1 应校准确认正常：{r1.get('calibration')!r}")
        check(r1.get("concurrency") == 1, f"run1 并发设置应为 1：{r1.get('concurrency')!r}")

        # Run 2：v6 / MODEL_B / concurrency=2，全部判对 → 命中率 1.0，校准正常。
        by_doc_2 = {
            "c0": {"score": -0.3, "band": "bearish", "confidence": 0.6},
            "c1": {"score": -0.3, "band": "bearish", "confidence": 0.6},
            "c2": {"score": 0.7, "band": "strong_bullish", "confidence": 0.9},
            "c3": {"score": 0.7, "band": "strong_bullish", "confidence": 0.9},
        }
        llm2 = make_fake_llm(MODEL_B, by_doc_2)
        setup_server(db, llm2)
        r2 = call_mcp("run_evaluation", {"set_version": set_version, "prompt_version": "v6",
                                         "concurrency": 2})
        check(r2.get("run_id", "").startswith("eval-") and r2["run_id"] != r1["run_id"],
              f"run2 应产生不同 run_id：{r2.get('run_id')!r}")
        check(r2.get("prompt_version") == "v6" and r2.get("model") == MODEL_B
              and r2.get("set_version") == set_version,
              f"run2 口径字段不符：{r2.get('prompt_version')!r}/{r2.get('model')!r}/{r2.get('set_version')!r}")
        check(r2.get("samples_scored") == 4 and r2.get("hit_rate") == 1.0,
              f"run2 应 4 样本命中率 1.0：{r2.get('samples_scored')}/{r2.get('hit_rate')!r}")
        check(r2.get("calibration", {}).get("ok") is True,
              f"run2 校准应正常：{r2.get('calibration')!r}")
        check(r2.get("concurrency") == 2, f"run2 并发设置应为 2：{r2.get('concurrency')!r}")

        # Run 3：全部样本网关失败 → 零样本轮次（samples=0 / hit_rate=null / 不冒充校准通过）。
        by_doc_3 = {doc_id: RuntimeError("503 Service Unavailable") for doc_id, _ in gold}
        llm3 = make_fake_llm(MODEL_C, by_doc_3)
        setup_server(db, llm3)
        r3 = call_mcp("run_evaluation", {"set_version": set_version, "prompt_version": "v5",
                                         "concurrency": 1})
        check(r3.get("run_id", "").startswith("eval-"),
              f"run3 run_id 形态不对：{r3.get('run_id')!r}")
        check(r3.get("samples_scored") == 0, f"run3 应零样本：{r3.get('samples_scored')!r}")
        check(r3.get("hit_rate") is None, f"run3 hit_rate 应为 null：{r3.get('hit_rate')!r}")
        check(r3.get("status") == "no_samples", f"run3 status 应为 no_samples：{r3.get('status')!r}")
        check(r3.get("calibration", {}).get("ok") is False,
              f"run3 零样本不得冒充校准通过：{r3.get('calibration')!r}")

        raw_rows = raw_eval_rows(db)
        check(len(raw_rows) == 3, f"eval_runs 应落库 3 条运行回执：{len(raw_rows)}")
        zero_raw = raw_eval_row(db, r3["run_id"])
        check(zero_raw.get("samples") == 0 and zero_raw.get("hit_rate") is None
              and not bool(zero_raw.get("calibration_ok")),
              f"零样本运行落库行不符：{zero_raw!r}")

        calls_before = len(llm1.calls) + len(llm2.calls) + len(llm3.calls)
        cmp = call_mcp("compare_evaluations", {
            "run_ids": [r1["run_id"], r2["run_id"], r3["run_id"]],
        })
        runs = cmp.get("runs") or []
        check(len(runs) == 3, f"compare_evaluations 应并排返回 3 条运行：{len(runs)}")
        check([x.get("run_id") for x in runs] == [r1["run_id"], r2["run_id"], r3["run_id"]],
              f"并排顺序/run_id 不符：{[x.get('run_id') for x in runs]}")

        a, b, z = runs
        for label, row, pv, model, samples, hit_rate, cal_ok, conc in (
            ("run1", a, "v7", MODEL_A, 4, 0.5, True, 1),
            ("run2", b, "v6", MODEL_B, 4, 1.0, True, 2),
        ):
            check(row.get("prompt_version") == pv, f"{label} prompt_version 不符：{row!r}")
            check(row.get("model") == model, f"{label} model 不符：{row!r}")
            check(row.get("set_version") == set_version, f"{label} set_version 不符：{row!r}")
            check(row.get("samples") == samples, f"{label} samples 不符：{row!r}")
            check(row.get("hit_rate") == hit_rate, f"{label} hit_rate 不符：{row!r}")
            check(row.get("calibration_ok") is cal_ok, f"{label} calibration_ok 不符：{row!r}")
            check(row.get("concurrency") == conc, f"{label} concurrency 不符：{row!r}")
            check(row.get("status") == "ok", f"{label} status 应为 ok：{row!r}")

        # 零样本运行必须列出而不是隐藏，并显式标 no_samples / 不得当校准通过。
        check(z.get("run_id") == r3["run_id"], f"零样本运行缺失或被隐藏：{runs!r}")
        check(z.get("prompt_version") == "v5" and z.get("model") == MODEL_C
              and z.get("set_version") == set_version,
              f"零样本运行口径字段不符：{z!r}")
        check(z.get("samples") == 0, f"零样本运行 samples 应为 0：{z!r}")
        check(z.get("hit_rate") is None, f"零样本运行 hit_rate 应为 null：{z!r}")
        check(z.get("calibration_ok") is False, f"零样本运行不得标校准通过：{z!r}")
        check(z.get("status") == "no_samples", f"零样本运行应标 no_samples：{z!r}")
        check("无有效样本" in (z.get("note") or ""),
              f"零样本运行应附「无有效样本」说明：{z.get('note')!r}")

        check(len(llm1.calls) + len(llm2.calls) + len(llm3.calls) == calls_before,
              "compare_evaluations 只读，不应触发模型调用")

        return (
            f"3 次评测运行并排（run1 v7/{MODEL_A} 4 样本 hit_rate=0.5 calibration_ok=true "
            f"concurrency=1；run2 v6/{MODEL_B} 4 样本 hit_rate=1.0 calibration_ok=true "
            f"concurrency=2；零样本 run3 v5/{MODEL_C} 如实列出 samples=0 hit_rate=null "
            f"calibration_ok=false status=no_samples）"
        )


SCENARIOS = {
    "acc-ss-eval-1": scenario_1,
    "acc-ss-eval-2": scenario_2,
}


def main():
    if len(sys.argv) < 3:
        print("usage: sentiment-gold-eval-probe.py <fd-sentiment-repo> <acc-ss-eval-1|acc-ss-eval-2>", file=sys.stderr)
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