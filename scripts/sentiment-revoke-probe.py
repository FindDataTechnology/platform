#!/usr/bin/env python3
"""us-ss-economy-online-revoke 验收场景探针（product-blueprints/sentiment-analysis.yaml）。

真跑兄弟仓 fd-sentiment 的在线撤回实现（不触网、不连共享库）：
  - score_document / revoke_score / list_scores / get_score 走真实 MCP 工具面
    （fastmcp Client + build_server），分数库与撤回记录落在临时 SQLite 文件；
    LLM 由 FakeLLM 替身返回带逐字证据跨度的分数。
  - 「原始分记录不被改写、撤回理由另落一条历史」用直连 SQLite 的原始行逐列比对来验证
    （不走会被附加字段包装的读接口），并核对模型调用次数不变。

场景：
  acc-ss-revoke-1  一条已有 as_of 与 evidence_spans 的评分被复核者按 doc_id 附理由撤回：
                   进入撤回态并保留「原始分 + 撤回理由」两条历史；scores 原行逐列不变，
                   score_revocations 仅追加一条；list_scores 默认不返回撤回记录，
                   include_revoked=true 时可回查（带撤回时间、理由与证据）。
  acc-ss-revoke-2  同一条已撤回记录被下游再次按 doc_id 取回（get_score）：
                   明示撤销态与撤回时间（found=true、status=revoked、revoked=true），
                   不回退成 found=false，且不把旧分当现行分返回（顶层无
                   score/band/confidence，旧分只在 original_score/history 中）；
                   未撤回的邻近记录仍按现行分正常返回，撤回/回查不调用模型。

用法：
  python3 -B scripts/sentiment-revoke-probe.py <fd-sentiment-repo> <acc-ss-revoke-1|acc-ss-revoke-2>
输出：最后一行 JSON {"ok": true|false, "scenario": ..., ...}；失败退出 1。
"""
from __future__ import annotations

import asyncio
import json
import os
import sqlite3
import sys
import tempfile
from contextlib import contextmanager
from pathlib import Path

AS_OF = "2026-10-17"
TEXT = "公司发布业绩预告：预计上半年净利润同比增长 120% 至 150%，主要因主营业务收入大幅增长。"
QUOTE = "预计上半年净利润同比增长 120% 至 150%"
REASON = "复核确认：公告同时披露大额减值，本条判强正面属误判。"
REVIEWER = "reviewer-a"
MODEL = "deepseek-v4.1-flash"


class ProbeError(AssertionError):
    pass


def check(cond, msg):
    if not cond:
        raise ProbeError(msg)


def bootstrap(repo_arg: str):
    repo = Path(repo_arg).resolve()
    if not (repo / "fd_sentiment" / "revocations.py").exists():
        raise ProbeError(f"fd-sentiment 仓库缺少在线撤回实现（fd_sentiment/revocations.py）：{repo}")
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


def make_fake_llm():
    from fd_sentiment.llm import LLMConfig

    class FakeLLM:
        def __init__(self):
            self.cfg = LLMConfig(base_url="http://fake", api_key="k", model=MODEL)
            self.calls: list[str | None] = []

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

    return FakeLLM()


def setup_server(db: str, llm):
    """真实 server 接到临时 SQLite + FakeLLM；工具面走 build_server。"""
    import fd_sentiment.server as srv

    os.environ["FD_SENTIMENT_DB"] = db
    srv.DEFAULT_DB = db
    srv._client = lambda store=None: llm
    return srv


async def _call_one(tool: str, args: dict):
    from fastmcp import Client

    async with Client(_server().build_server()) as client:
        return await client.call_tool(tool, args, raise_on_error=False)


def _server():
    import fd_sentiment.server as srv

    return srv


def call_mcp(tool: str, args: dict) -> dict:
    res = asyncio.run(_call_one(tool, args))
    check(not res.is_error, f"{tool} 返回错误：{res!r}")
    payload = res.structured_content or res.data
    check(isinstance(payload, dict), f"{tool} 返回体不是对象：{payload!r}")
    check("error" not in payload, f"{tool} 返回错误体：{payload!r}")
    return payload


@contextmanager
def raw_db(db: str):
    conn = sqlite3.connect(db)
    conn.row_factory = sqlite3.Row
    try:
        yield conn
    finally:
        conn.close()


def raw_score_row(db: str, doc_id: str) -> tuple[dict, int]:
    with raw_db(db) as conn:
        count = int(conn.execute("SELECT COUNT(*) FROM scores").fetchone()[0])
        row = conn.execute("SELECT * FROM scores WHERE doc_id=?", (doc_id,)).fetchone()
        check(row is not None, f"scores 表找不到 {doc_id}")
        return dict(row), count


def raw_revocations(db: str) -> list[dict]:
    with raw_db(db) as conn:
        rows = conn.execute("SELECT * FROM score_revocations ORDER BY id ASC").fetchall()
        return [dict(r) for r in rows]


_SCORE_COLS = (
    "id", "doc_id", "content_hash", "prompt_version", "model", "score", "band",
    "confidence", "evidence_json", "as_of", "scored_at", "tier_check_json",
    "batch_id", "text", "source",
)


def score_one(doc_id: str = "rev-doc-1", text: str = TEXT) -> dict:
    rec = call_mcp("score_document", {"doc_id": doc_id, "text": text, "as_of": AS_OF})
    check(rec.get("created") is True, f"score_document 应新建记录（created=true）：{rec!r}")
    check(bool(rec.get("evidence_spans")), f"score_document 缺 evidence_spans：{rec!r}")
    check(rec.get("as_of") == AS_OF, f"score_document as_of 不符：{rec.get('as_of')!r}")
    check(rec.get("score") == 0.7 and rec.get("band") == "strong_bullish"
          and rec.get("confidence") == 0.9,
          f"score_document 分数三联不符：{rec!r}")
    check(isinstance(rec.get("id"), int), f"score_document 缺评分记录 id：{rec!r}")
    return rec


def scenario_1():
    with tempfile.TemporaryDirectory(prefix="sentiment-revoke-1-") as tmp:
        db = str(Path(tmp) / "revoke.db")
        llm = make_fake_llm()
        setup_server(db, llm)

        score = score_one("rev-doc-1")
        before, count_before = raw_score_row(db, "rev-doc-1")
        check(count_before == 1, f"初始 scores 应 1 条，实得 {count_before}")
        check(before["score"] == score["score"] and before["band"] == score["band"]
              and before["confidence"] == score["confidence"],
              f"原始 scores 行与打分返回不一致：{before!r}")

        revoked = call_mcp("revoke_score", {
            "doc_id": "rev-doc-1",
            "reason": REASON,
            "reviewer": REVIEWER,
        })

        # 1) 撤回态 + 保留原始分与撤回理由两条历史。
        check(revoked.get("revoked") is True and revoked.get("status") == "revoked",
              f"撤回返回未进入撤回态：{revoked!r}")
        check(revoked.get("created") is True and revoked.get("already_revoked") is False,
              f"首次撤回应 created=true：{revoked!r}")
        check(revoked.get("doc_id") == "rev-doc-1" and revoked.get("score_id") == score["id"],
              f"撤回返回定位不符：{revoked!r}")
        check(revoked.get("reason") == REASON and revoked.get("reviewer") == REVIEWER,
              f"撤回理由/复核者未保留：{revoked!r}")
        check(isinstance(revoked.get("revoked_at"), str) and revoked["revoked_at"].strip(),
              f"撤回缺撤回时间 revoked_at：{revoked!r}")
        check(revoked.get("score_record_modified") is False,
              f"撤回不应改写原评分记录：{revoked.get('score_record_modified')!r}")
        check(str(revoked.get("revocation_id", "")).startswith("rev-"),
              f"撤回缺 revocation_id：{revoked.get('revocation_id')!r}")

        orig = revoked.get("original_score") or {}
        check(orig.get("score") == score["score"] and orig.get("band") == score["band"]
              and orig.get("confidence") == score["confidence"],
              f"original_score 未保留原始分：{orig!r}")
        check(orig.get("evidence_spans") == score["evidence_spans"],
              f"original_score 未保留原始证据：{orig!r}")
        check(orig.get("as_of") == AS_OF, f"original_score 未保留 as_of：{orig!r}")

        history = revoked.get("history") or []
        check([h.get("kind") for h in history] == ["score", "revocation"],
              f"应保留原始分与撤回理由两条历史：{history!r}")
        check(history[0].get("record", {}).get("score") == score["score"]
              and history[0].get("record", {}).get("evidence_spans") == score["evidence_spans"],
              f"历史中的原始分快照不符：{history[0]!r}")
        check(history[1].get("reason") == REASON
              and history[1].get("recorded_at") == revoked["revoked_at"]
              and history[1].get("revocation_id") == revoked.get("revocation_id"),
              f"历史中的撤回理由记录不符：{history[1]!r}")

        # 2) scores 原行逐列不变；撤回理由另落 score_revocations 一条。
        after, count_after = raw_score_row(db, "rev-doc-1")
        check(count_after == 1 and before["id"] == after["id"],
              f"撤回不应新增或删除 scores 行：before={count_before} after={count_after}")
        for col in _SCORE_COLS:
            check(after.get(col) == before.get(col),
                  f"撤回改写了 scores.{col}：{before.get(col)!r} -> {after.get(col)!r}")
        rev_rows = raw_revocations(db)
        check(len(rev_rows) == 1, f"score_revocations 应仅追加 1 条，实得 {len(rev_rows)}")
        rev_row = rev_rows[0]
        check(rev_row.get("score_id") == score["id"] and rev_row.get("doc_id") == "rev-doc-1",
              f"score_revocations 定位不符：{rev_row!r}")
        check(rev_row.get("reason") == REASON and rev_row.get("reviewer") == REVIEWER
              and rev_row.get("revoked_at") == revoked["revoked_at"],
              f"score_revocations 未保留理由/复核者/撤回时间：{rev_row!r}")
        try:
            snapshot = json.loads(rev_row.get("original_json") or "{}")
        except ValueError:
            snapshot = {}
        check(snapshot.get("score") == score["score"]
              and snapshot.get("evidence_spans") == score["evidence_spans"]
              and snapshot.get("as_of") == AS_OF,
              f"score_revocations.original_json 未保留原始分快照：{snapshot!r}")

        # 3) list_scores 默认不返回撤回记录；显式 include_revoked 时可回查。
        default_list = call_mcp("list_scores", {"doc_id": "rev-doc-1"})
        check(default_list.get("count") == 0 and default_list.get("items") == [],
              f"list_scores 默认不应返回撤回记录：{default_list!r}")
        default_all = call_mcp("list_scores", {})
        check(default_all.get("total") == 0 and default_all.get("items") == [],
              f"list_scores 全局默认也不应返回撤回记录：{default_all!r}")

        with_revoked = call_mcp("list_scores", {"doc_id": "rev-doc-1", "include_revoked": True})
        items = with_revoked.get("items") or []
        check(with_revoked.get("total") == 1 and len(items) == 1,
              f"include_revoked=true 应回查到 1 条：{with_revoked!r}")
        row = items[0]
        check(row.get("revoked") is True and row.get("status") == "revoked",
              f"回查记录未标明撤回态：{row!r}")
        check(row.get("revoked_at") == revoked["revoked_at"],
              f"回查记录撤回时间不符：{row.get('revoked_at')!r}")
        check(row.get("revocation_reason") == REASON
              and row.get("revocation_id") == revoked.get("revocation_id"),
              f"回查记录撤回理由/标识不符：{row!r}")
        check(row.get("evidence_spans") == score["evidence_spans"]
              and row.get("as_of") == AS_OF,
              f"回查记录未保留原始 as_of/evidence_spans：{row!r}")

        # 4) 重复撤回幂等：不重复落历史；撤回与回查不调用模型。
        again = call_mcp("revoke_score", {"doc_id": "rev-doc-1", "reason": "重复提交"})
        check(again.get("created") is False and again.get("already_revoked") is True
              and again.get("revocation_id") == revoked.get("revocation_id"),
              f"重复撤回应幂等返回既有记录：{again!r}")
        check(len(raw_revocations(db)) == 1, "重复撤回不应新增 score_revocations 行")
        check(len(llm.calls) == 1,
              f"撤回与回查不应调用模型：llm.calls={llm.calls!r}")

        return (
            "以 doc_id+理由撤回 rev-doc-1：进入 revoked 态（revoked_at="
            f"{revoked['revoked_at']}，revocation_id={revoked.get('revocation_id')}），"
            "original_score 与 history['score','revocation'] 两条历史保留，"
            "scores 原行逐列未改写且 score_revocations 仅追加 1 条；"
            "list_scores 默认 0 条、include_revoked=true 回查到 1 条（带撤回理由/时间/证据）；"
            "重复撤回幂等、全程未调用模型"
        )


def scenario_2():
    with tempfile.TemporaryDirectory(prefix="sentiment-revoke-2-") as tmp:
        db = str(Path(tmp) / "revoke.db")
        llm = make_fake_llm()
        setup_server(db, llm)

        revoked_score = score_one("rev-doc-2")
        active_score = score_one("active-doc-2")
        check(len(llm.calls) == 2, f"两次打分应调用模型 2 次：{llm.calls!r}")

        revoked = call_mcp("revoke_score", {
            "doc_id": "rev-doc-2",
            "reason": REASON,
            "reviewer": REVIEWER,
        })
        check(revoked.get("revoked") is True, f"撤回未生效：{revoked!r}")

        # 1) 下游按 doc_id 再取回：明示撤销态与撤回时间，不是 found=false。
        payload = call_mcp("get_score", {"doc_id": "rev-doc-2"})
        check(payload.get("found") is True,
              f"已撤回记录不应回退成 found=false：{payload!r}")
        check(payload.get("status") == "revoked" and payload.get("revoked") is True,
              f"get_score 未明示撤销态：{payload!r}")
        check(payload.get("score_withdrawn") is True,
              f"get_score 未声明旧分已撤回：{payload!r}")
        check(payload.get("revoked_at") == revoked["revoked_at"],
              f"get_score 撤回时间不符：{payload.get('revoked_at')!r} != {revoked['revoked_at']!r}")
        check(payload.get("revocation_reason") == REASON and payload.get("reason") == REASON,
              f"get_score 撤回理由不符：{payload!r}")
        check(payload.get("revocation_id") == revoked.get("revocation_id"),
              f"get_score 撤回标识不符：{payload!r}")

        # 2) 不把旧分当现行分返回：顶层没有 score/band/confidence，current_score 为空。
        for field in ("score", "band", "confidence"):
            check(field not in payload,
                  f"get_score 把旧分字段 {field} 当现行分返回：{payload!r}")
        check(payload.get("current_score") is None,
              f"current_score 应为 null：{payload.get('current_score')!r}")

        # 3) 旧分只作为撤回前历史可回查，且证据与 as_of 原样保留。
        orig = payload.get("original_score") or {}
        check(orig.get("score") == revoked_score["score"]
              and orig.get("band") == revoked_score["band"]
              and orig.get("confidence") == revoked_score["confidence"],
              f"original_score 未保留原始分：{orig!r}")
        check(orig.get("evidence_spans") == revoked_score["evidence_spans"]
              and orig.get("as_of") == AS_OF,
              f"original_score 未保留原始证据/as_of：{orig!r}")
        history = payload.get("history") or []
        check([h.get("kind") for h in history] == ["score", "revocation"],
              f"历史两条不对：{history!r}")
        check(history[1].get("reason") == REASON
              and history[1].get("recorded_at") == revoked["revoked_at"],
              f"history 撤回记录不符：{history[1]!r}")

        # 4) 再次取回结果一致（撤回时间稳定）；未撤回记录仍返回现行分。
        payload2 = call_mcp("get_score", {"doc_id": "rev-doc-2"})
        check(payload2.get("revoked_at") == payload.get("revoked_at")
              and payload2.get("status") == "revoked",
              f"再次取回撤回态不稳定：{payload2!r}")

        active = call_mcp("get_score", {"doc_id": "active-doc-2"})
        check(active.get("doc_id") == "active-doc-2" and active.get("revoked") is False
              and active.get("status") == "active",
              f"未撤回记录被误标撤回：{active!r}")
        check(active.get("score") == active_score["score"]
              and active.get("band") == active_score["band"]
              and active.get("confidence") == active_score["confidence"],
              f"未撤回记录未正常返回现行分：{active!r}")
        check(active.get("evidence_spans") == active_score["evidence_spans"]
              and active.get("as_of") == AS_OF,
              f"未撤回记录缺 evidence_spans/as_of：{active!r}")

        # 5) 真不存在的记录仍是 found=false（不与撤回态混淆）；回查不调用模型。
        missing = call_mcp("get_score", {"doc_id": "no-such-doc"})
        check(missing.get("found") is False and "score" not in missing,
              f"不存在记录应保持 found=false：{missing!r}")

        listed_default = call_mcp("list_scores", {})
        check([i.get("doc_id") for i in listed_default.get("items") or []] == ["active-doc-2"],
              f"list_scores 默认应只剩 active-doc-2：{listed_default!r}")
        listed_all = call_mcp("list_scores", {"include_revoked": True})
        check({i.get("doc_id") for i in listed_all.get("items") or []}
              == {"rev-doc-2", "active-doc-2"},
              f"list_scores include_revoked 应回查两条：{listed_all!r}")
        check(len(llm.calls) == 2,
              f"撤回后回查不应调用模型：llm.calls={llm.calls!r}")

        return (
            "已撤回的 rev-doc-2 按 doc_id 取回：found=true、status=revoked、revoked=true、"
            f"revoked_at={payload['revoked_at']}、revocation_reason 保留；顶层无 "
            "score/band/confidence（current_score=null），旧分仅在 original_score/history；"
            "未撤回的 active-doc-2 仍返回现行分，不存在记录仍 found=false；回查不调模型"
        )


SCENARIOS = {
    "acc-ss-revoke-1": scenario_1,
    "acc-ss-revoke-2": scenario_2,
}


def main():
    if len(sys.argv) < 3:
        print("usage: sentiment-revoke-probe.py <fd-sentiment-repo> <acc-ss-revoke-1|acc-ss-revoke-2>",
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