#!/usr/bin/env python3
"""探针：口径漂移与置信度漂移的告警（us-ss-calibration-drift-alert）。

两个场景都在真实 fd-sentiment MCP server + 临时 SQLite（不写共享 PG、不触网；
只把 LLM 客户端换成 FakeLLM）上跑真实评分记录：

- acc-ss-drift-1：声明 prompt_version=v7 / model=deepseek-v4.1-flash 时，
  库里有实际由 v6 打分入口产出的真实记录 → current_prompt_version 的
  declared_matches_actual=false（列出差异明细），check_drift_alerts 落一条
  带差异明细的 prompt_drift 告警事件，list_drift_alerts 可回查；
  声明与记录一致（v6 时期）时 declared_matches_actual=true（对照）。
- acc-ss-drift-2：同一口径两窗各 30 条真实 score_batch 记录（as_of 归窗：
  前窗 2026-12-15..2026-12-21，本窗 2026-12-22..2026-12-28），高置信
  （confidence ≥ 0.8）占比 0.8 → 0.2（下降 0.6 ≥ 0.2）→ confidence_drift
  告警带两窗起止时间、前后分布对比与本次阈值数字（原文可读）；阈值改为 0.7
  不触发、改为 0.6（等于降幅）触发；重复扫描不重复记事件。
"""
from __future__ import annotations

import asyncio
import json
import os
import sys
import tempfile
from pathlib import Path

MODEL = "deepseek-v4.1-flash"
PROMPT_VERSION = "v7"
QUOTE = "公司业绩预增"
AS_OF_PREV = ("2026-12-15", "2026-12-21")
AS_OF_CURR = ("2026-12-22", "2026-12-28")
ANCHOR = "2026-12-28"
PER_WINDOW = 30


class ProbeError(AssertionError):
    pass


def check(cond, msg):
    if not cond:
        raise ProbeError(msg)


def bootstrap(repo_arg: str):
    repo = Path(repo_arg).resolve()
    if not (repo / "fd_sentiment" / "drift.py").exists():
        raise ProbeError(f"fd-sentiment 仓库缺少漂移告警实现（fd_sentiment/drift.py）：{repo}")
    # 探针绝不写共享 PG：强制走临时 SQLite。
    for k in ("FD_SENTIMENT_PG_URI", "FD_SENTIMENT_PG_DB", "FD_SENTIMENT_PG_ROLE"):
        os.environ.pop(k, None)
    sys.path.insert(0, str(repo))
    # server.py 鉴权路径依赖 fd-line-auth；venv 没装 editable 时按兄弟仓路径补上。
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


def make_fake_llm_class(conf_by_doc: dict[str, float]):
    from fd_sentiment.llm import LLMConfig

    class FakeLLM:
        def __init__(self):
            self.cfg = LLMConfig(base_url="http://fake", api_key="k", model=MODEL)
            self.calls: list[str | None] = []

        def chat(self, messages, *, max_tokens=1500, doc_id=None):
            self.calls.append(doc_id)
            conf = conf_by_doc.get(str(doc_id), 0.9)
            return json.dumps(
                {
                    "score": 0.7,
                    "band": "strong_bullish",
                    "confidence": conf,
                    "evidence_spans": [
                        {"quote": QUOTE, "char_start": 0, "char_end": len(QUOTE)}
                    ],
                },
                ensure_ascii=False,
            )

    return FakeLLM


def _server():
    import fd_sentiment.server as srv

    return srv


def setup_server(db: str, llm, *, prompt_version: str = PROMPT_VERSION, model: str = MODEL):
    """真实 server 接到临时 SQLite + FakeLLM；声明口径来自真实配置（env）。"""
    os.environ["FD_SENTIMENT_DB"] = db
    os.environ["FD_SENTIMENT_PROMPT_VERSION"] = prompt_version
    os.environ["FD_SENTIMENT_MODEL"] = model
    srv = _server()
    srv.DEFAULT_DB = db
    if llm is not None:
        srv._client = lambda store=None: llm
    return srv


async def _call_one(tool: str, args: dict):
    from fastmcp import Client

    async with Client(_server().build_server()) as client:
        return await client.call_tool(tool, args, raise_on_error=False)


def call_mcp(tool: str, args: dict) -> dict:
    res = asyncio.run(_call_one(tool, args))
    check(not res.is_error, f"{tool} 返回错误：{res!r}")
    payload = res.structured_content or res.data
    check(isinstance(payload, dict), f"{tool} 返回体不是对象：{payload!r}")
    return payload


def _score_batch(db: str, llm, docs: list[dict]) -> dict:
    out = call_mcp("score_batch", {"docs": docs, "max_concurrency": 4, "skip_existing": False})
    check(out.get("failed") == 0 and out.get("ok") == len(docs) and out.get("skipped") == 0,
          f"前置 score_batch 应 {len(docs)} 条全 ok：total={out.get('total')} ok={out.get('ok')} "
          f"skipped={out.get('skipped')} failed={out.get('failed')}")
    return out


def _window_docs(prefix: str, n: int, high_n: int, dates: tuple[str, str],
                 conf_map: dict[str, float]) -> list[dict]:
    docs = []
    for i in range(n):
        doc_id = f"{prefix}-{i:02d}"
        conf_map[doc_id] = 0.9 if i < high_n else 0.35
        docs.append({"doc_id": doc_id, "text": normal_text(i), "as_of": dates[i % 2]})
    return docs


def scenario_1():
    """acc-ss-drift-1：声明口径与实际记录不一致 → declared_matches_actual=false + 带差异明细的告警事件。"""
    with tempfile.TemporaryDirectory() as td:
        db = str(Path(td) / "drift1.db")
        conf_map: dict[str, float] = {}
        docs = [
            {"doc_id": "legacy-01", "text": normal_text(1), "as_of": "2026-12-20"},
            {"doc_id": "legacy-02", "text": normal_text(2), "as_of": "2026-12-21"},
        ]
        conf_map["legacy-01"] = 0.9
        conf_map["legacy-02"] = 0.9
        llm = make_fake_llm_class(conf_map)()

        # 1) 先用 v6 真实打分入口产出两条真实记录（那时声明也是 v6 → 一致）。
        setup_server(db, llm, prompt_version="v6")
        out = _score_batch(db, llm, docs)
        check(out.get("prompt_version") == "v6", f"应落 v6 记录：{out.get('prompt_version')!r}")
        before = call_mcp("current_prompt_version", {})
        check(before.get("prompt_version") == "v6" and before.get("model") == MODEL,
              f"v6 部署声明口径不符：{before!r}")
        check(before.get("declared_matches_actual") is True,
              f"声明与记录同为 v6 时应 declared_matches_actual=true：{before!r}")
        check(before.get("mismatches") == [], f"一致时不应有差异明细：{before.get('mismatches')!r}")

        # 2) 服务声明切到 v7/deepseek-v4.1-flash（同一库仍留着 v6 实际记录）。
        setup_server(db, llm, prompt_version=PROMPT_VERSION)
        cur = call_mcp("current_prompt_version", {})
        check(cur.get("prompt_version") == "v7", f"声明 prompt_version 应为 v7：{cur.get('prompt_version')!r}")
        check(cur.get("model") == MODEL, f"声明 model 应为 {MODEL}：{cur.get('model')!r}")
        check(cur.get("declared_matches_actual") is False,
              f"实际记录 prompt_version=v6 与声明 v7 不一致，declared_matches_actual 应为 false：{cur!r}")
        mismatches = cur.get("mismatches") or []
        check(len(mismatches) == 1, f"current_prompt_version 应报 1 条差异明细：{mismatches!r}")
        mm = mismatches[0]
        check(mm.get("field") == "prompt_version" and mm.get("declared") == "v7"
              and mm.get("actual") == "v6" and mm.get("records") == 2,
              f"差异明细字段不符：{mm!r}")
        check(set(mm.get("sample_doc_ids") or []) == {"legacy-01", "legacy-02"},
              f"差异明细缺样例 doc_id：{mm!r}")

        # 3) 扫描并落告警事件（声明取自服务配置，不传 override）。
        scan = call_mcp("check_drift_alerts", {"now": ANCHOR})
        check(scan.get("declared") == {"prompt_version": "v7", "model": MODEL},
              f"check_drift_alerts 声明口径不符：{scan.get('declared')!r}")
        check(scan.get("declared_matches_actual") is False,
              f"check_drift_alerts 应报 declared_matches_actual=false：{scan!r}")
        pd = scan.get("prompt_drift") or {}
        alerts = pd.get("alerts") or []
        check(len(alerts) == 1 and alerts[0].get("kind") == "prompt_drift",
              f"应触发 1 条 prompt_drift 告警事件：{alerts!r}")
        alert = alerts[0]
        diffs = alert.get("differences") or []
        check(any(d.get("field") == "prompt_version" and d.get("declared") == "v7"
                  and d.get("actual") == "v6" and d.get("records") == 2 for d in diffs),
              f"告警事件缺差异明细（字段/声明值/实际值/条数）：{diffs!r}")
        msg = alert.get("message") or ""
        for token in ("prompt_version", "v7", "v6", "2 条记录", "legacy-0"):
            check(token in msg, f"prompt_drift 告警原文缺少 {token!r}：{msg!r}")
        check(alert.get("alert_id") and alert["alert_id"] in (scan.get("recorded_alert_ids") or []),
              f"告警事件未落库：{alert.get('alert_id')!r} / {scan.get('recorded_alert_ids')!r}")

        # 4) 落库事件可回查；重复扫描不重复记同一条事件。
        listed = call_mcp("list_drift_alerts", {"kind": "prompt_drift"})
        check(listed.get("count") == 1, f"list_drift_alerts 应有 1 条 prompt_drift：{listed!r}")
        item = listed["items"][0]
        check(item.get("alert_id") == alert["alert_id"], "回查事件 alert_id 不一致")
        check(item.get("differences") == diffs, f"回查事件的差异明细不一致：{item.get('differences')!r}")
        again = call_mcp("check_drift_alerts", {"now": ANCHOR})
        check(again.get("newly_recorded_alert_ids") == [],
              f"重复扫描不应新增事件：{again.get('newly_recorded_alert_ids')!r}")
        check(call_mcp("list_drift_alerts", {"kind": "prompt_drift"}).get("count") == 1,
              "重复扫描后事件数不为 1")

        return (
            "声明 v7/model=deepseek-v4.1-flash 下实际 v6 记录 2 条 → current_prompt_version "
            "declared_matches_actual=false 且列出差异明细（prompt_version v7→v6，2 条，样例 "
            "legacy-01/legacy-02）；check_drift_alerts 落 1 条 prompt_drift 告警事件（原文含字段/"
            "声明值/实际值/条数/样例 doc_id），list_drift_alerts 可回查，重复扫描不重复记；"
            "v6 时期对照 declared_matches_actual=true"
        )


def scenario_2():
    """acc-ss-drift-2：同一口径两窗真实记录，高置信占比骤降 ≥ 阈值 → 告警带窗口/分布/阈值原文。"""
    with tempfile.TemporaryDirectory() as td:
        db = str(Path(td) / "drift2.db")
        conf_map: dict[str, float] = {}
        prev_docs = _window_docs("prev", PER_WINDOW, 24, AS_OF_PREV, conf_map)   # 24/30 = 0.8
        curr_docs = _window_docs("curr", PER_WINDOW, 6, AS_OF_CURR, conf_map)    # 6/30 = 0.2
        llm = make_fake_llm_class(conf_map)()
        setup_server(db, llm, prompt_version=PROMPT_VERSION)

        # 前置：60 条全部走真实 score_batch 入口落到临时 SQLite（口径 = v7 + deepseek-v4.1-flash）。
        out = _score_batch(db, llm, prev_docs + curr_docs)
        check(out.get("prompt_version") == "v7" and out.get("model") == MODEL,
              f"前置批次口径应为 v7/{MODEL}：{out.get('prompt_version')}/{out.get('model')}")
        check(len(llm.calls) == 2 * PER_WINDOW, f"应有 60 次模型调用，实得 {len(llm.calls)}")

        # 独立回读真实记录（list_scores 时间窗 = as_of），和告警口径数交叉核对。
        prev_list = call_mcp("list_scores", {"prompt_version": "v7", "since": AS_OF_PREV[0],
                                             "until": AS_OF_PREV[1], "limit": 500})
        curr_list = call_mcp("list_scores", {"prompt_version": "v7", "since": AS_OF_CURR[0],
                                             "until": AS_OF_CURR[1], "limit": 500})
        check(prev_list.get("total") == PER_WINDOW and curr_list.get("total") == PER_WINDOW,
              f"真实记录数不符：prev={prev_list.get('total')} curr={curr_list.get('total')}")
        for label, listing, high_n in (("前窗", prev_list, 24), ("本窗", curr_list, 6)):
            recs = listing["items"]
            high = sum(1 for r in recs if float(r["confidence"]) >= 0.8)
            check(high == high_n, f"{label}真实记录高置信数应为 {high_n}，实得 {high}")
            check(all(r["model"] == MODEL for r in recs), f"{label}记录 model 不全是 {MODEL}")

        # 1) 默认阈值（7 日窗 / ≥30 样本 / 高置信 ≥0.8 / 下降 ≥0.2）在真实记录上触发。
        scan = call_mcp("check_drift_alerts", {"now": ANCHOR})
        check(scan.get("declared_matches_actual") is True,
              f"同口径记录不应报口径漂移：{scan.get('prompt_drift')!r}")
        conf = scan.get("confidence_drift") or {}
        check(conf.get("params") == {
            "window_days": 7, "min_samples": 30,
            "high_confidence_threshold": 0.8, "drop_threshold": 0.2,
            "window_basis": "as_of",
        }, f"params 回显不符：{conf.get('params')!r}")
        alerts = conf.get("alerts") or []
        check(len(alerts) == 1 and alerts[0].get("kind") == "confidence_drift",
              f"应触发 1 条 confidence_drift 告警：{alerts!r}")
        alert = alerts[0]
        check(alert.get("caliber") == {"prompt_version": "v7", "model": MODEL},
              f"告警口径不符：{alert.get('caliber')!r}")
        w = alert.get("windows") or {}
        for win, start, end, hc in (
            ("previous", AS_OF_PREV[0], AS_OF_PREV[1], 24),
            ("current", AS_OF_CURR[0], AS_OF_CURR[1], 6),
        ):
            ww = w.get(win) or {}
            check(ww.get("start") == start and ww.get("end") == end,
                  f"{win} 窗口起止不符：{ww.get('start')}..{ww.get('end')} != {start}..{end}")
            check(ww.get("samples") == PER_WINDOW and ww.get("high_confidence_count") == hc,
                  f"{win} 样本/高置信数不符：{ww!r}")
            check(ww.get("confidence_histogram"), f"{win} 缺 confidence 分布直方图")
            check(ww.get("bands"), f"{win} 缺 band 分布")
        check(w["previous"]["high_confidence_share"] == 0.8 and w["current"]["high_confidence_share"] == 0.2,
              f"高置信占比不符：{w['previous']['high_confidence_share']} / {w['current']['high_confidence_share']}")
        check(w["previous"]["confidence_histogram"][-1]["count"] == 24
              and w["current"]["confidence_histogram"][-1]["count"] == 6,
              "前后分布直方图的高置信桶计数不符")
        check(w["previous"]["bands"]["strong_bullish"] == 30 and w["current"]["bands"]["strong_bullish"] == 30,
              "前后 band 分布不符")
        comp = alert.get("comparison") or {}
        check(comp.get("drop") == 0.6 and comp.get("drop_percentage_points") == 60.0,
              f"降幅不符：{comp!r}")
        thr = alert.get("threshold") or {}
        check(thr.get("value") == 0.2 and thr.get("high_confidence_threshold") == 0.8
              and thr.get("min_samples") == 30,
              f"告警阈值字段不符：{thr!r}")

        # 告警原文必须同时打印：两个窗口起止、前后分布对比、本次阈值数字。
        msg = alert.get("message") or ""
        for token in (
            AS_OF_PREV[0], AS_OF_PREV[1], AS_OF_CURR[0], AS_OF_CURR[1],
            "0.8000", "0.2000", "下降 0.6000", "60.00 个百分点",
            "阈值 0.20", "20.00 个百分点", "本次生效阈值",
            "前后分布对比", "confidence 分布", "confidence ≥ 0.80", "最小样本 30",
        ):
            check(token in msg, f"告警原文缺少 {token!r}：{msg!r}")

        # 事件已落库、可回查；重复扫描不重复记事件。
        check(alert["alert_id"] in (scan.get("recorded_alert_ids") or []),
              f"告警未落库：{alert.get('alert_id')!r}")
        listed = call_mcp("list_drift_alerts", {"kind": "confidence_drift"})
        check(listed.get("count") == 1 and listed["items"][0].get("alert_id") == alert["alert_id"],
              f"list_drift_alerts 回查不符：{listed!r}")
        again = call_mcp("check_drift_alerts", {"now": ANCHOR})
        check(again.get("newly_recorded_alert_ids") == [],
              f"重复扫描不应新增事件：{again.get('newly_recorded_alert_ids')!r}")
        check(call_mcp("list_drift_alerts", {"kind": "confidence_drift"}).get("count") == 1,
              "重复扫描后事件数不为 1")

        # 2) 阈值随调用显式生效（不是写死的隐含默认）：0.7 不触发；0.6（等于降幅）达到即触发。
        strict = call_mcp("check_drift_alerts", {"now": ANCHOR, "drop_threshold": 0.7})
        s_conf = strict.get("confidence_drift") or {}
        check(s_conf.get("alerts") == [], f"drop_threshold=0.7 不应触发：{s_conf.get('alerts')!r}")
        s_cals = s_conf.get("calibers") or []
        check(len(s_cals) == 1 and s_cals[0].get("status") == "below_threshold"
              and s_cals[0].get("threshold", {}).get("value") == 0.7,
              f"0.7 阈值判定明细不符：{s_cals!r}")
        check(s_conf.get("params", {}).get("drop_threshold") == 0.7,
              f"参数回显 drop_threshold 应为 0.7：{s_conf.get('params')!r}")

        edge = call_mcp("check_drift_alerts", {"now": ANCHOR, "drop_threshold": 0.6})
        e_alerts = (edge.get("confidence_drift") or {}).get("alerts") or []
        check(len(e_alerts) == 1, f"降幅 0.6、阈值 0.6（达到或超过）应触发：{e_alerts!r}")
        check("阈值 0.60（60.00 个百分点，本次生效阈值）" in e_alerts[0]["message"],
              f"阈值 0.6 的原文未打印：{e_alerts[0]['message']!r}")

        return (
            "60 条真实 score_batch 记录（v7/deepseek-v4.1-flash，as_of 归窗）：前窗 2026-12-15..2026-12-21 "
            "高置信 24/30=0.8000，本窗 2026-12-22..2026-12-28 6/30=0.2000，下降 0.6000（60.00 个百分点）"
            "≥ 阈值 0.20 → 1 条 confidence_drift 告警：带两窗起止、前后分布直方图/band/均值对比、"
            "本次阈值 0.20（原文可读）；阈值 0.7 不触发、0.6 触发；重复扫描不重复记事件"
        )


SCENARIOS = {
    "acc-ss-drift-1": scenario_1,
    "acc-ss-drift-2": scenario_2,
}


def main():
    if len(sys.argv) < 3:
        print("usage: sentiment-calibration-drift-probe.py <fd-sentiment-repo> <acc-ss-drift-1|acc-ss-drift-2>",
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
    except Exception as exc:  # noqa: BLE001 - 探针把底层异常如实落 JSON
        print(json.dumps({"ok": False, "scenario": scenario,
                          "error": f"{type(exc).__name__}: {exc}"}, ensure_ascii=False))
        return 1
    print(json.dumps({"ok": True, "scenario": scenario, "detail": detail}, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    sys.exit(main())