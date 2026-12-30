#!/usr/bin/env python3
"""us-ss-language-coverage 验收场景探针（product-blueprints/sentiment-analysis.yaml）。

真跑兄弟仓 fd-sentiment 的语言覆盖实现（不触网、不连共享库）：
  - score_batch / score_document / current_prompt_version / list_scores 全部走
    真实 MCP 工具面（fastmcp Client + build_server），分数库与任务库落在临时
    SQLite；LLM 由 FakeLLM 替身返回合法 score 与逐字 evidence_spans——不覆盖的
    条目不应调用模型，探针按调用记录断言。

场景：
  acc-ss-lang-1  一批中英混排评论（纯中文 / 中文主导混排 / 混排低质 / 全英文）：
                 每条标注 language + language_coverage + language_detail；覆盖的
                 条目正常出分并落库；不覆盖的条目 status=not_covered、score=null
                 （不是 0 分）、不落库、不调模型；混排低质明示 mixed_quality=low。
  acc-ss-lang-2  全英文批次：先读 current_prompt_version 的口径覆盖声明，再跑
                 score_batch，断言声明与实际一致——声明不覆盖（by_language.en =
                 not_covered）时批次级明示拒绝（rejected=true, error=
                 language_not_covered, supported_range 含 zh 支持范围），不调
                 模型、不落任何分数；若声明覆盖则批次正常评分。

用法：
  python3 -B scripts/sentiment-language-probe.py <fd-sentiment-repo> <acc-ss-lang-1|acc-ss-lang-2>
输出：最后一行 JSON {"ok": true|false, "scenario": ..., ...}；失败退出 1。
"""
from __future__ import annotations

import asyncio
import json
import os
import sys
import tempfile
from pathlib import Path

AS_OF = "2026-12-28"
QUOTE = "公司业绩预增"
SCORE = 0.7
MODEL = "fake-model"

ZH_TEXT = "公司业绩预增，净利润同比增长 30%，主要因主营业务收入提升。"
# 中文主导混排（zh_ratio >= 口径声明的 mixed_zh_min_ratio）：partial 覆盖、正常出分。
MIXED_OK_TEXT = "公司业绩预增，Q3 营收同比增长 30%，主要来自 AI 与 cloud 业务，盈利能力改善明显。"
# 混排低质：英文占主导（汉字很少），口径不覆盖、明示 mixed_quality=low。
MIXED_LOW_TEXT = (
    "Q3 revenue up 30% YoY, 业绩预增 but margins under pressure, "
    "guidance unchanged for the rest of the year."
)
EN_TEXT = "Q3 revenue rose 30% year on year and management raised full-year guidance."
EN_TEXT_2 = "Revenue beat expectations while costs stayed flat."


class ProbeError(AssertionError):
    pass


def check(cond, msg):
    if not cond:
        raise ProbeError(msg)


def bootstrap(repo_arg: str):
    repo = Path(repo_arg).resolve()
    if not (repo / "fd_sentiment" / "language.py").exists():
        raise ProbeError(f"fd-sentiment 仓库缺少语言覆盖实现（fd_sentiment/language.py）：{repo}")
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


def assert_not_covered_item(item: dict, *, doc_id: str, language: str, mixed_quality):
    """不覆盖条目的统一断言：显式标记 not_covered / score=null（不是 0 分）/ 不落库。"""
    check(item.get("doc_id") == doc_id, f"结果 doc_id 不符：{item.get('doc_id')!r}")
    check(item.get("language") == language, f"{doc_id} language 应为 {language}：{item.get('language')!r}")
    check(item.get("language_coverage") == "not_covered",
          f"{doc_id} language_coverage 应为 not_covered：{item.get('language_coverage')!r}")
    detail = item.get("language_detail")
    check(isinstance(detail, dict) and "zh_ratio" in detail, f"{doc_id} 缺 language_detail：{detail!r}")
    check(detail.get("mixed_quality") == mixed_quality,
          f"{doc_id} mixed_quality 应为 {mixed_quality!r}：{detail.get('mixed_quality')!r}")
    check("score" in item and item.get("score") is None,
          f"{doc_id} 不覆盖条目必须给明确标记而不是 0 分：score={item.get('score')!r}")
    check(item.get("score") != 0, f"{doc_id} 不覆盖条目不得以 0 分冒充中性情绪")
    check(item.get("status") == "not_covered", f"{doc_id} status 应为 not_covered：{item.get('status')!r}")
    check(item.get("record") is None, f"{doc_id} 不覆盖条目不应有评分记录：{item.get('record')!r}")
    err = str(item.get("error") or "")
    check("not_covered" in err, f"{doc_id} 缺显式 not_covered 标记说明：{err!r}")
    check("zh" in err, f"{doc_id} 标记说明应包含口径支持范围（zh）：{err!r}")


def scenario_1():
    """acc-ss-lang-1：中英混排批次逐条标注语言判定与覆盖状态；不覆盖明确标记而非 0 分。"""
    with tempfile.TemporaryDirectory() as td:
        db = str(Path(td) / "s.db")
        FakeLLM = make_fake_llm_class()
        llm = FakeLLM()
        srv = setup_server(db, llm)

        docs = [
            {"doc_id": "zh-1", "text": ZH_TEXT, "as_of": AS_OF, "source": "cninfo"},
            {"doc_id": "mix-ok", "text": MIXED_OK_TEXT, "as_of": AS_OF, "source": "weibo"},
            {"doc_id": "mix-low", "text": MIXED_LOW_TEXT, "as_of": AS_OF, "source": "weibo"},
            {"doc_id": "en-1", "text": EN_TEXT, "as_of": AS_OF, "source": "news-wire"},
        ]
        (out,) = call_tools(
            srv,
            ("score_batch", {"docs": docs, "max_concurrency": 1, "skip_existing": False}),
        )

        check(out.get("rejected") is False, f"部分覆盖的批次不应整批拒绝：{out.get('rejected')!r}")
        check(out.get("total") == 4, f"total 应为 4：{out.get('total')!r}")
        check(out.get("ok") == 2, f"ok 应为 2（zh-1 / mix-ok）：{out.get('ok')!r}")
        check(out.get("not_covered") == 2, f"not_covered 应为 2（mix-low / en-1）：{out.get('not_covered')!r}")
        check(out.get("failed") == 0, f"failed 应为 0：{out.get('failed')!r}")
        check(out.get("skipped") == 0, f"skipped 应为 0：{out.get('skipped')!r}")

        decl = out.get("language_coverage")
        check(isinstance(decl, dict), f"score_batch 缺口径覆盖声明 language_coverage：{decl!r}")
        check(decl.get("prompt_version") == out.get("prompt_version"),
              f"声明 prompt_version 与批次不一致：{decl.get('prompt_version')!r} vs {out.get('prompt_version')!r}")
        min_ratio = decl.get("mixed_zh_min_ratio")
        check(isinstance(min_ratio, (int, float)) and 0 < min_ratio <= 1,
              f"声明缺混排阈值 mixed_zh_min_ratio：{min_ratio!r}")
        check(any("zh" in x for x in (decl.get("supported_range") or [])),
              f"声明 supported_range 未含 zh：{decl.get('supported_range')!r}")

        results = out.get("results") or []
        check(len(results) == 4, f"results 条数应为 4：{len(results)}")
        by_doc = {}
        for r in results:
            check(r.get("language") in {"zh", "en", "mixed", "unknown"},
                  f"{r.get('doc_id')} 缺语言判定 language：{r.get('language')!r}")
            check(r.get("language_coverage") in {"covered", "partial", "not_covered"},
                  f"{r.get('doc_id')} 缺覆盖状态 language_coverage：{r.get('language_coverage')!r}")
            check(isinstance(r.get("language_detail"), dict),
                  f"{r.get('doc_id')} 缺 language_detail：{r.get('language_detail')!r}")
            by_doc[r.get("doc_id")] = r

        # 纯中文：covered，正常出分。
        zh = by_doc["zh-1"]
        check((zh.get("status"), zh.get("language"), zh.get("language_coverage")) == ("ok", "zh", "covered"),
              f"zh-1 标注不符：{zh.get('status')}/{zh.get('language')}/{zh.get('language_coverage')}")
        check(isinstance(zh.get("record"), dict) and isinstance(zh["record"].get("score"), (int, float)),
              f"zh-1 应返回评分记录：{zh.get('record')!r}")
        check(zh["record"].get("language") == "zh" and zh["record"].get("language_coverage") == "covered",
              f"zh-1 record 未带语言标注：{zh['record'].get('language')}/{zh['record'].get('language_coverage')}")

        # 中文主导混排：partial，明示 mixed_quality=ok，正常出分。
        ok = by_doc["mix-ok"]
        check((ok.get("status"), ok.get("language"), ok.get("language_coverage")) == ("ok", "mixed", "partial"),
              f"mix-ok 标注不符：{ok.get('status')}/{ok.get('language')}/{ok.get('language_coverage')}")
        check(ok["language_detail"].get("mixed_quality") == "ok",
              f"mix-ok mixed_quality 应为 ok：{ok['language_detail'].get('mixed_quality')!r}")
        check(ok["language_detail"].get("zh_ratio", 0) >= min_ratio,
              f"mix-ok zh_ratio 低于声明阈值：{ok['language_detail'].get('zh_ratio')!r} < {min_ratio}")
        check(isinstance(ok.get("record"), dict) and isinstance(ok["record"].get("score"), (int, float)),
              f"mix-ok 应正常出分：{ok.get('record')!r}")
        check(ok["record"].get("language") == "mixed" and ok["record"].get("language_coverage") == "partial",
              f"mix-ok record 未带混排标注：{ok['record'].get('language')}/{ok['record'].get('language_coverage')}")

        # 混排低质 / 全英文：not_covered 显式标记、score=null（不是 0 分）、mixed_quality 明示。
        assert_not_covered_item(by_doc["mix-low"], doc_id="mix-low", language="mixed", mixed_quality="low")
        check(by_doc["mix-low"]["language_detail"].get("zh_ratio", 1) < min_ratio,
              f"mix-low zh_ratio 应低于声明阈值：{by_doc['mix-low']['language_detail'].get('zh_ratio')!r}")
        assert_not_covered_item(by_doc["en-1"], doc_id="en-1", language="en", mixed_quality=None)

        # 不覆盖的条目从未调用模型、也未落库；只有覆盖的两条被评分并带语言标注。
        check(sorted(llm.calls) == ["mix-ok", "zh-1"],
              f"只应给覆盖条目调模型，实际调用：{llm.calls!r}")
        (listed,) = call_tools(srv, ("list_scores", {"limit": 100}))
        check(listed.get("total") == 2, f"落库条数应为 2：{listed.get('total')!r}")
        stored = {it.get("doc_id"): it for it in (listed.get("items") or [])}
        check(set(stored) == {"zh-1", "mix-ok"}, f"落库成员不符：{set(stored)}")
        check(stored["zh-1"].get("language") == "zh" and stored["zh-1"].get("language_coverage") == "covered",
              f"落库 zh-1 缺语言标注：{stored['zh-1'].get('language')}/{stored['zh-1'].get('language_coverage')}")
        check(stored["mix-ok"].get("language") == "mixed" and stored["mix-ok"].get("language_coverage") == "partial",
              f"落库 mix-ok 缺语言标注：{stored['mix-ok'].get('language')}/{stored['mix-ok'].get('language_coverage')}")
        for missing in ("mix-low", "en-1"):
            (q,) = call_tools(srv, ("list_scores", {"doc_id": missing}))
            check(q.get("total") == 0, f"不覆盖条目 {missing} 不应落库：{q.get('total')!r}")

        # 单篇入口同样显式拒绝不覆盖语言：不改写 0 分、不调模型。
        calls_before = len(llm.calls)
        (single,) = call_tools(
            srv,
            ("score_document", {"doc_id": "mix-low-single", "text": MIXED_LOW_TEXT, "as_of": AS_OF}),
        )
        check(single.get("error") == "language_not_covered",
              f"score_document 应显式拒绝不覆盖语言：{single.get('error')!r}")
        check(single.get("language") == "mixed" and single.get("language_coverage") == "not_covered",
              f"score_document 未标注语言与覆盖状态：{single.get('language')}/{single.get('language_coverage')}")
        check(single.get("language_detail", {}).get("mixed_quality") == "low",
              f"score_document 未明示混排低质：{single.get('language_detail')!r}")
        check(single.get("score") is None, f"score_document 不覆盖条目 score 应为 null：{single.get('score')!r}")
        check(any("zh" in x for x in (single.get("supported_range") or [])),
              f"score_document 拒绝未说明支持范围：{single.get('supported_range')!r}")
        check(len(llm.calls) == calls_before, "不覆盖的单篇请求不应调用模型")

        return (
            "混排批次 4 条逐条标注 language/language_coverage/language_detail："
            "zh-1=zh/covered（出分）、mix-ok=mixed/partial（mixed_quality=ok，出分）、"
            "mix-low=mixed/not_covered（mixed_quality=low，score=null 非 0）、en-1=en/not_covered（score=null）；"
            f"模型仅调用 {sorted(llm.calls)}，落库仅 2 条覆盖条目；单篇入口同样显式拒绝且不调模型"
        )


def scenario_2():
    """acc-ss-lang-2：全英文批次——口径覆盖声明与实际一致（不覆盖则批次级明示拒绝并说明支持范围）。"""
    with tempfile.TemporaryDirectory() as td:
        db = str(Path(td) / "s.db")
        FakeLLM = make_fake_llm_class()
        llm = FakeLLM()
        srv = setup_server(db, llm)

        # 先读口径声明（current_prompt_version 只读，不产分数）。
        (ver,) = call_tools(srv, ("current_prompt_version", {}))
        decl = ver.get("language_coverage")
        check(isinstance(decl, dict), f"current_prompt_version 缺 language_coverage 声明：{decl!r}")
        check(decl.get("prompt_version") == ver.get("prompt_version"),
              f"声明 prompt_version 与当前版本不一致：{decl.get('prompt_version')!r} vs {ver.get('prompt_version')!r}")
        by_lang = decl.get("by_language") or {}
        check(by_lang.get("zh") == "covered", f"声明 zh 应为 covered：{by_lang.get('zh')!r}")
        en_declared = by_lang.get("en")
        check(en_declared in {"covered", "not_covered"}, f"声明 en 覆盖状态缺失：{en_declared!r}")
        supported = decl.get("supported_range") or []
        unsupported = decl.get("unsupported_range") or []
        check(any("zh" in x for x in supported), f"声明 supported_range 未含 zh：{supported!r}")
        check(any("en" in x for x in unsupported), f"声明 unsupported_range 未含 en：{unsupported!r}")
        check(len(llm.calls) == 0, "current_prompt_version 不应调用模型")

        docs = [
            {"doc_id": "en-1", "text": EN_TEXT, "as_of": AS_OF, "source": "news-wire"},
            {"doc_id": "en-2", "text": EN_TEXT_2, "as_of": AS_OF, "source": "news-wire"},
        ]
        (out,) = call_tools(
            srv,
            ("score_batch", {"docs": docs, "max_concurrency": 1, "skip_existing": False}),
        )
        check(out.get("language_coverage") == decl,
              "score_batch 返回的口径覆盖声明与 current_prompt_version 不一致")

        if en_declared == "not_covered":
            # 声明不覆盖英文 → 实际必须批次级明示拒绝，说明支持范围，不调模型、不落分数。
            check(out.get("rejected") is True, f"全英文批次应被批次级拒绝：{out.get('rejected')!r}")
            check(out.get("error") == "language_not_covered",
                  f"拒绝原因应为 language_not_covered：{out.get('error')!r}")
            check(out.get("total") == 2, f"total 应为 2：{out.get('total')!r}")
            check(out.get("ok") == 0 and out.get("not_covered") == 2,
                  f"计数不符：ok={out.get('ok')!r} not_covered={out.get('not_covered')!r}")
            check(out.get("failed") == 0 and out.get("skipped") == 0,
                  f"计数不符：failed={out.get('failed')!r} skipped={out.get('skipped')!r}")
            check(out.get("supported_range") == supported,
                  f"批次拒绝的 supported_range 与声明不一致：{out.get('supported_range')!r} vs {supported!r}")
            reason = str(out.get("reason") or "")
            check("支持范围" in reason and "zh" in reason,
                  f"批次级拒绝未说明支持范围：{reason!r}")
            results = out.get("results") or []
            check(len(results) == 2, f"results 条数应为 2：{len(results)}")
            for r in results:
                assert_not_covered_item(r, doc_id=r.get("doc_id"), language="en", mixed_quality=None)
            check(llm.calls == [], f"批次级拒绝不得调用模型：{llm.calls!r}")
            (listed,) = call_tools(srv, ("list_scores", {"limit": 100}))
            check(listed.get("total") == 0, f"批次级拒绝不得落任何分数：{listed.get('total')!r}")
            return (
                "声明 by_language.en=not_covered（支持范围 "
                f"{supported}，不覆盖 {unsupported}）；全英文批次 2 条 → rejected=true / "
                "error=language_not_covered，附 supported_range 与「支持范围」说明，"
                "逐条 language=en、language_coverage=not_covered、score=null（非 0 分），零模型调用、零落库"
            )

        # 若声明覆盖英文：实际应正常评分（与声明一致）。
        check(out.get("rejected") is not True, f"声明覆盖英文但批次被拒绝：{out.get('rejected')!r}")
        check(out.get("ok") == 2 and out.get("failed") == 0,
              f"声明覆盖英文应正常出分：ok={out.get('ok')!r} failed={out.get('failed')!r}")
        for r in out.get("results") or []:
            check(r.get("language") == "en" and r.get("language_coverage") == "covered",
                  f"声明覆盖但条目标注不一致：{r.get('language')}/{r.get('language_coverage')}")
            check(isinstance(r.get("score"), (int, float)) if "score" in r else True,
                  f"声明覆盖应正常出分：{r.get('score')!r}")
        (listed,) = call_tools(srv, ("list_scores", {"limit": 100}))
        check(listed.get("total") == 2, f"声明覆盖应落库 2 条：{listed.get('total')!r}")
        return (
            f"声明 by_language.en=covered；全英文批次 2 条正常评分并落库，language=en、language_coverage=covered，"
            "声明与实际一致"
        )


SCENARIOS = {
    "acc-ss-lang-1": scenario_1,
    "acc-ss-lang-2": scenario_2,
}


def main():
    if len(sys.argv) < 3:
        print("usage: sentiment-language-probe.py <fd-sentiment-repo> <acc-ss-lang-1|acc-ss-lang-2>",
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