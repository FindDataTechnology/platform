#!/usr/bin/env python3
"""us-ss-batch-review 验收场景探针（product-blueprints/sentiment-analysis.yaml）。

真跑兄弟仓 fd-sentiment 的按批次回查实现（不触网、不连共享库）：
  - score_batch / score_document / list_scores / list_score_batches / get_score_batch
    全部走真实 MCP 工具面（fastmcp Client + build_server），分数库与任务库落在临时
    SQLite；LLM 由 FakeLLM 替身返回合法 score 与逐字 evidence_spans。
  - 页面面走真实 ASGI 应用（build_server().http_app() + Starlette TestClient）：
    GET /review（批次列表，按批次分组、分页）、GET /review?batch_id=...（批次成员，
    分页、整批取回）、GET /review?batch_id=<不存在>（404 明示）。

场景：
  acc-ss-review-1  两个批次 + 一条未分批记录：list_score_batches 按批次分组并分页
                   （total/count/has_more/unbatched_count 自洽，未分批记录不混进批次列表）；
                   get_score_batch / list_scores(batch_id=...) 用一个 batch_id 整批取回
                   全部成员（每条带 as_of 与逐字 evidence_spans）；/review 页面按批次分组、
                   可翻页、每个批次可点进去整批取回；全程只读零模型调用。
  acc-ss-review-2  list_scores 按 doc_id / prompt_version / since–until 回查：返回 count
                   与 items，每条带 as_of 与 evidence_spans（quote 为原文逐字子串，带
                   char_start/char_end）；并验证时间窗筛选是独立维度——窗口结果跨批次/
                   未分批混排、只取到批次的部分成员，不能冒充按批次回查（批次维度只由
                   batch_id / list_score_batches / get_score_batch 承担）。

用法：
  python3 -B scripts/sentiment-batch-review-probe.py <fd-sentiment-repo> <acc-ss-review-1|acc-ss-review-2>
输出：最后一行 JSON {"ok": true|false, "scenario": ..., ...}；失败退出 1。
"""
from __future__ import annotations

import asyncio
import html as _html
import json
import os
import re
import sys
import tempfile
from pathlib import Path

MODEL = "fake-model"
QUOTE = "公司业绩预增"
SCORE = 0.7
CONFIDENCE = 0.9

# 两个批次 + 一条未分批（单篇）记录：as_of 故意跨日期/跨月，用来验证「时间窗筛选 ≠ 批次回查」。
BATCH_A_ID = "review-batch-a"
BATCH_B_ID = "review-batch-b"
DOCS_A = [
    {"doc_id": "rv-a1", "text": "公司业绩预增，净利润同比增长 12%。", "as_of": "2026-12-01", "source": "weibo"},
    {"doc_id": "rv-a2", "text": "公司业绩预增，净利润同比增长 23%。", "as_of": "2026-11-20", "source": "cninfo"},
]
DOCS_B = [
    {"doc_id": "rv-b1", "text": "公司业绩预增，净利润同比增长 34%。", "as_of": "2026-12-15", "source": "news-wire"},
    {"doc_id": "rv-b2", "text": "公司业绩预增，净利润同比增长 45%。", "as_of": "2026-12-15", "source": "xueqiu"},
    {"doc_id": "rv-b3", "text": "公司业绩预增，净利润同比增长 56%。", "as_of": "2026-12-28", "source": "wire"},
]
DOC_LEGACY = {"doc_id": "rv-legacy", "text": "公司业绩预增，净利润同比增长 67%。", "as_of": "2026-12-10"}
ALL_DOCS = {d["doc_id"]: d for d in [*DOCS_A, *DOCS_B, DOC_LEGACY]}


class ProbeError(AssertionError):
    pass


def check(cond, msg):
    if not cond:
        raise ProbeError(msg)


def bootstrap(repo_arg: str):
    repo = Path(repo_arg).resolve()
    if not (repo / "fd_sentiment" / "review_page.py").exists():
        raise ProbeError(f"fd-sentiment 仓库缺少按批次回查实现（fd_sentiment/review_page.py）：{repo}")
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
                    "confidence": CONFIDENCE,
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


def seed_review_data(srv, llm):
    """两个显式 batch_id 的批次 + 一条单篇未分批记录，全部走真实工具面。"""
    docs_a = [dict(d) for d in DOCS_A]
    docs_b = [dict(d) for d in DOCS_B]
    legacy = dict(DOC_LEGACY)
    a_payload, b_payload, legacy_rec = call_tools(
        srv,
        (
            "score_batch",
            {"docs": docs_a, "max_concurrency": 1, "skip_existing": False, "batch_id": BATCH_A_ID},
        ),
        (
            "score_batch",
            {"docs": docs_b, "max_concurrency": 1, "skip_existing": False, "batch_id": BATCH_B_ID},
        ),
        (
            "score_document",
            {"doc_id": legacy["doc_id"], "text": legacy["text"], "as_of": legacy["as_of"]},
        ),
    )
    for label, payload, docs, bid in (
        ("batch A", a_payload, docs_a, BATCH_A_ID),
        ("batch B", b_payload, docs_b, BATCH_B_ID),
    ):
        check(payload.get("batch_id") == bid, f"{label} 返回 batch_id 不符：{payload.get('batch_id')!r}")
        check(payload.get("ok") == len(docs) and payload.get("failed") == 0,
              f"{label} 评分未全部成功：ok={payload.get('ok')!r} failed={payload.get('failed')!r}")
        for res in payload.get("results") or []:
            rec = res.get("record") or {}
            check(res.get("status") == "ok", f"{label} {res.get('doc_id')} 状态不是 ok：{res.get('status')!r}")
            check(rec.get("batch_id") == bid,
                  f"{label} {res.get('doc_id')} 记录未落 batch_id：{rec.get('batch_id')!r}")
    check(legacy_rec.get("batch_id") is None,
          f"单篇未传 batch_id 应为 null：{legacy_rec.get('batch_id')!r}")
    check(legacy_rec.get("doc_id") == legacy["doc_id"], "单篇记录 doc_id 不符")
    prompt_version = legacy_rec.get("prompt_version")
    check(isinstance(prompt_version, str) and prompt_version, f"记录缺 prompt_version：{prompt_version!r}")
    return prompt_version


def _spans_ok(rec):
    """每条记录的 evidence_spans 非空且 quote 是原文逐字子串（带字符区间）。"""
    spans = rec.get("evidence_spans")
    if not isinstance(spans, list) or not spans:
        return False
    doc = ALL_DOCS.get(rec.get("doc_id"))
    if doc is None:
        return False
    text = doc["text"]
    for sp in spans:
        if not isinstance(sp, dict):
            return False
        quote = sp.get("quote")
        start, end = sp.get("char_start"), sp.get("char_end")
        if not isinstance(quote, str) or not quote:
            return False
        if not isinstance(start, int) or not isinstance(end, int):
            return False
        if start < 0 or end > len(text) or start >= end:
            return False
        if text[start:end] != quote:
            return False
    return True


def _http_get(srv, path: str):
    """走真实 ASGI 应用（含 FastMCP 的 /review 自定义路由）发 GET。"""
    from starlette.testclient import TestClient

    app = srv.build_server().http_app()
    with TestClient(app) as client:
        resp = client.get(path, follow_redirects=False)
        return resp.status_code, str(resp.headers.get("content-type") or ""), resp.text


def _hrefs(page: str, testid: str) -> list[str]:
    pat = re.compile(r'<a\b[^>]*data-testid="' + re.escape(testid) + r'"[^>]*>')
    out = []
    for tag in pat.findall(page):
        m = re.search(r'href="([^"]+)"', tag)
        if m:
            out.append(_html.unescape(m.group(1)))
    return out


def _batch_ids_in_page(page: str) -> list[str]:
    return re.findall(r'data-testid="batch" data-batch-id="([^"]+)"', page)


def _member_docs_in_page(page: str) -> list[str]:
    return re.findall(
        r'data-testid="score-record" data-doc-id="([^"]+)" data-batch-id="([^"]+)"', page
    )


def scenario_1():
    with tempfile.TemporaryDirectory() as td:
        db = str(Path(td) / "s.db")
        FakeLLM = make_fake_llm_class()
        llm = FakeLLM()
        srv = setup_server(db, llm)

        prompt_version = seed_review_data(srv, llm)
        calls_after_scoring = len(llm.calls)
        check(calls_after_scoring == len(DOCS_A) + len(DOCS_B) + 1,
              f"建数据应恰好调用模型 {len(DOCS_A) + len(DOCS_B) + 1} 次：{calls_after_scoring}")

        # ── MCP：按批次分组 + 分页 ─────────────────────────────────────────
        (all_batches,) = call_tools(srv, ("list_score_batches", {"limit": 10, "offset": 0}))
        check(all_batches.get("total") == 2, f"批次总数应为 2：{all_batches.get('total')!r}")
        check(all_batches.get("count") == 2, f"list_score_batches count 应为 2：{all_batches.get('count')!r}")
        check(all_batches.get("has_more") is False, f"两批一页应无下一页：{all_batches.get('has_more')!r}")
        check(all_batches.get("unbatched_count") == 1,
              f"未分批记录应单列 unbatched_count=1：{all_batches.get('unbatched_count')!r}")
        batch_items = all_batches.get("items") or []
        check([it.get("batch_id") for it in batch_items] == [BATCH_B_ID, BATCH_A_ID],
              f"批次应按最新评分倒序为 [B, A]：{[it.get('batch_id') for it in batch_items]!r}")
        by_id = {it["batch_id"]: it for it in batch_items}
        check(by_id[BATCH_A_ID].get("score_count") == len(DOCS_A),
              f"批次 A score_count 应为 {len(DOCS_A)}：{by_id[BATCH_A_ID].get('score_count')!r}")
        check(by_id[BATCH_B_ID].get("score_count") == len(DOCS_B),
              f"批次 B score_count 应为 {len(DOCS_B)}：{by_id[BATCH_B_ID].get('score_count')!r}")
        for bid, item in by_id.items():
            check(item.get("first_scored_at") and item.get("last_scored_at"),
                  f"批次 {bid} 缺首末评分时间：{item!r}")
            check(item.get("prompt_versions") == [prompt_version],
                  f"批次 {bid} prompt_versions 不符：{item.get('prompt_versions')!r}")
            check(item.get("models") == [MODEL], f"批次 {bid} models 不符：{item.get('models')!r}")
            check("items" not in item, f"批次列表不应塞成员明细（用 get_score_batch 整批取回）：{item!r}")

        (page1,) = call_tools(srv, ("list_score_batches", {"limit": 1, "offset": 0}))
        (page2,) = call_tools(srv, ("list_score_batches", {"limit": 1, "offset": 1}))
        check(page1.get("count") == 1 and page1.get("total") == 2 and page1.get("has_more") is True,
              f"list_score_batches 第 1 页分页元数据不符：{page1!r}")
        check(page2.get("count") == 1 and page2.get("total") == 2 and page2.get("has_more") is False,
              f"list_score_batches 第 2 页分页元数据不符：{page2!r}")
        check([page1["items"][0]["batch_id"], page2["items"][0]["batch_id"]] == [BATCH_B_ID, BATCH_A_ID],
              "list_score_batches 分页两页未覆盖两个不同批次")

        # ── MCP：一个 batch_id 整批取回（成员可分页），每条带 as_of + evidence_spans ──
        (ga1,) = call_tools(srv, ("get_score_batch", {"batch_id": BATCH_A_ID, "limit": 1, "offset": 0}))
        (ga2,) = call_tools(srv, ("get_score_batch", {"batch_id": BATCH_A_ID, "limit": 1, "offset": 1}))
        check(ga1.get("found") is True and ga1.get("batch_id") == BATCH_A_ID,
              f"get_score_batch(A) 应 found=true：{ga1!r}")
        check(ga1.get("score_count") == len(DOCS_A), f"get_score_batch(A) score_count 不符：{ga1.get('score_count')!r}")
        check(ga1.get("count") == 1 and ga1.get("has_more") is True, f"批次 A 第 1 页分页不符：{ga1!r}")
        check(ga2.get("count") == 1 and ga2.get("has_more") is False, f"批次 A 第 2 页分页不符：{ga2!r}")
        members_a = (ga1.get("items") or []) + (ga2.get("items") or [])
        check({m.get("doc_id") for m in members_a} == {d["doc_id"] for d in DOCS_A},
              f"get_score_batch(A) 两页成员集合不符：{[m.get('doc_id') for m in members_a]!r}")
        for m in members_a:
            check(m.get("batch_id") == BATCH_A_ID, f"批次 A 成员 batch_id 不符：{m.get('batch_id')!r}")
            check(m.get("as_of") == ALL_DOCS[m["doc_id"]]["as_of"], f"{m.get('doc_id')} as_of 不符")
            check(_spans_ok(m), f"{m.get('doc_id')} 缺逐字 evidence_spans：{m.get('evidence_spans')!r}")

        (la,) = call_tools(srv, ("list_scores", {"batch_id": BATCH_A_ID, "limit": 100}))
        check(la.get("total") == len(DOCS_A) and la.get("count") == len(DOCS_A),
              f"list_scores(batch_id=A) 条数不符：count={la.get('count')!r} total={la.get('total')!r}")
        check({it.get("doc_id") for it in la.get("items") or []} == {d["doc_id"] for d in DOCS_A},
              "list_scores(batch_id=A) 成员集合不符")
        check(all(it.get("batch_id") == BATCH_A_ID for it in la.get("items") or []),
              "list_scores(batch_id=A) 混入其他批次记录")

        (missing,) = call_tools(srv, ("get_score_batch", {"batch_id": "no-such-batch-review"}))
        check(missing.get("found") is False, f"批次不存在应 found=false：{missing!r}")
        for forbidden in ("items", "count"):
            check(forbidden not in missing, f"批次不存在不得返回 {forbidden!r} 冒充成员：{missing!r}")

        # ── 页面：/review 批次列表（按批次分组、可翻页、未分批单列）────────────
        status1, ctype1, page_html1 = _http_get(srv, "/review?page=1&per_page=1")
        check(status1 == 200, f"GET /review 应 200：{status1}")
        check("text/html" in ctype1, f"/review 应返回 HTML：{ctype1!r}")
        check('data-testid="batches"' in page_html1 and 'data-page="1"' in page_html1,
              "/review 第 1 页缺批次列表容器")
        check('data-total="2"' in page_html1, "/review 批次列表缺 data-total=2")
        check(_batch_ids_in_page(page_html1) == [BATCH_B_ID],
              f"/review 第 1 页应只显示最新批次 B：{_batch_ids_in_page(page_html1)!r}")
        check('data-testid="batches-pager"' in page_html1
              and 'data-total-pages="2"' in page_html1,
              "/review 第 1 页缺分页器或总页数不是 2")
        check(_hrefs(page_html1, "batches-pager-next") == ["/review?page=2&per_page=1"],
              f"/review 下一页链接不符：{_hrefs(page_html1, 'batches-pager-next')!r}")
        check('data-testid="unbatched-note"' in page_html1 and "1 条未分批" in page_html1,
              "/review 页未单列 1 条未分批记录")

        status2, _, page_html2 = _http_get(srv, "/review?page=2&per_page=1")
        check(status2 == 200, f"GET /review 第 2 页应 200：{status2}")
        check(_batch_ids_in_page(page_html2) == [BATCH_A_ID],
              f"/review 第 2 页应显示批次 A：{_batch_ids_in_page(page_html2)!r}")
        check('data-page="2"' in page_html2
              and _hrefs(page_html2, "batches-pager-prev") == ["/review?page=1&per_page=1"],
              "/review 第 2 页分页器/上一页链接不符")

        # 沿着第 1 页批次卡片上的「整批查看」链接走：一个 batch_id 能整批取回全部成员。
        open_links = _hrefs(page_html1, "batch-open")
        check(open_links == [f"/review?batch_id={BATCH_B_ID}&member_page=1&member_per_page=20"],
              f"批次卡片整批查看链接不符：{open_links!r}")
        status_open, _, batch_html = _http_get(srv, open_links[0])
        check(status_open == 200, f"GET {open_links[0]} 应 200：{status_open}")
        check(f'data-testid="batch-summary" data-batch-id="{BATCH_B_ID}"' in batch_html,
              "批次详情页缺 batch-summary data-batch-id")
        check("data-testid=\"batch-count\">3<" in batch_html,
              "批次详情页 batch-count 应为 3")
        opened_docs = _member_docs_in_page(batch_html)
        check({d for d, _ in opened_docs} == {d["doc_id"] for d in DOCS_B}
              and all(b == BATCH_B_ID for _, b in opened_docs),
              f"整批查看页成员集合不符：{opened_docs!r}")
        check(batch_html.count('data-testid="evidence-span"') >= len(DOCS_B),
              "批次详情页缺逐字 evidence_spans")

        # 批次成员翻页：2 条/页 → 第 1 页 2 条（has next），第 2 页 1 条（union = 整批成员）。
        ms1, _, mhtml1 = _http_get(
            srv, f"/review?batch_id={BATCH_B_ID}&member_page=1&member_per_page=2"
        )
        check(ms1 == 200, f"批次成员第 1 页应 200：{ms1}")
        check('data-testid="members-pager"' in mhtml1 and 'data-total-pages="2"' in mhtml1,
              "批次成员第 1 页缺分页器/总页数不是 2")
        check(_hrefs(mhtml1, "members-pager-next")
              == [f"/review?batch_id={BATCH_B_ID}&member_page=2&member_per_page=2"],
              f"批次成员下一页链接不符：{_hrefs(mhtml1, 'members-pager-next')!r}")
        docs1 = [d for d, _ in _member_docs_in_page(mhtml1)]
        check(len(docs1) == 2, f"批次成员第 1 页应 2 条：{docs1!r}")
        ms2, _, mhtml2 = _http_get(
            srv, f"/review?batch_id={BATCH_B_ID}&member_page=2&member_per_page=2"
        )
        check(ms2 == 200, f"批次成员第 2 页应 200：{ms2}")
        docs2 = [d for d, _ in _member_docs_in_page(mhtml2)]
        check(len(docs2) == 1, f"批次成员第 2 页应 1 条：{docs2!r}")
        check(set(docs1 + docs2) == {d["doc_id"] for d in DOCS_B},
              f"批次成员分页合计不等于整批成员：{docs1 + docs2!r}")
        check(_hrefs(mhtml2, "members-pager-prev") == [
            f"/review?batch_id={BATCH_B_ID}&member_page=1&member_per_page=2"
        ], "批次成员第 2 页上一页链接不符")

        ms404, _, missing_html = _http_get(srv, "/review?batch_id=no-such-batch-review")
        check(ms404 == 404 and 'data-testid="batch-missing"' in missing_html,
              f"不存在的批次页面应 404 且明示缺失：{ms404}")

        # 所有读取与页面渲染全程只读：零模型调用，评分记录不变。
        check(len(llm.calls) == calls_after_scoring,
              f"回查/页面阶段不应调用模型：新增 {len(llm.calls) - calls_after_scoring} 次")
        (la_after,) = call_tools(srv, ("list_scores", {"batch_id": BATCH_A_ID, "limit": 100}))
        check(la_after.get("items") == la.get("items"), "回查/页面渲染改写了评分记录")

        return (
            f"2 个批次（{BATCH_A_ID} 2 条 / {BATCH_B_ID} 3 条）+ 1 条未分批：list_score_batches "
            f"分页 total=2、unbatched_count=1、最新在前；get_score_batch / list_scores(batch_id=) "
            f"按 batch_id 整批取回成员且每条带 as_of + 逐字 evidence_spans；/review 页第 1/2 页"
            f"按批次分组翻页、批次详情 2 页合计=整批 3 条、不存在批次 404；全程零模型调用"
        )


def scenario_2():
    with tempfile.TemporaryDirectory() as td:
        db = str(Path(td) / "s.db")
        FakeLLM = make_fake_llm_class()
        llm = FakeLLM()
        srv = setup_server(db, llm)

        prompt_version = seed_review_data(srv, llm)
        calls_after_scoring = len(llm.calls)

        # 1) 按 doc_id 回查：count + items，每条带 as_of 与逐字 evidence_spans。
        (by_doc,) = call_tools(srv, ("list_scores", {"doc_id": "rv-a1", "limit": 100}))
        check(by_doc.get("count") == 1 and by_doc.get("total") == 1,
              f"doc_id 过滤应恰好 1 条：count={by_doc.get('count')!r} total={by_doc.get('total')!r}")
        item = (by_doc.get("items") or [{}])[0]
        check(item.get("doc_id") == "rv-a1", f"doc_id 过滤返回错记录：{item.get('doc_id')!r}")
        check(item.get("as_of") == "2026-12-01", f"rv-a1 as_of 不符：{item.get('as_of')!r}")
        check(item.get("batch_id") == BATCH_A_ID, f"rv-a1 batch_id 不符：{item.get('batch_id')!r}")
        check(_spans_ok(item), f"rv-a1 缺逐字 evidence_spans：{item.get('evidence_spans')!r}")
        (by_doc_miss,) = call_tools(srv, ("list_scores", {"doc_id": "no-such-doc-review"}))
        check(by_doc_miss.get("count") == 0 and by_doc_miss.get("total") == 0
              and (by_doc_miss.get("items") or []) == [],
              f"不存在的 doc_id 应返回空：{by_doc_miss!r}")

        # 2) 按 prompt_version 回查：并存版本各自可单独取回（这里只有当前版本 v* 有记录）。
        (by_pv,) = call_tools(srv, ("list_scores", {"prompt_version": prompt_version, "limit": 100}))
        total_docs = set(ALL_DOCS)
        check(by_pv.get("count") == len(total_docs) == by_pv.get("total"),
              f"prompt_version 过滤应返回全部 6 条：count={by_pv.get('count')!r} total={by_pv.get('total')!r}")
        check({it.get("doc_id") for it in by_pv.get("items") or []} == total_docs,
              "prompt_version 过滤返回的 doc_id 集合不符")
        for it in by_pv.get("items") or []:
            check(it.get("prompt_version") == prompt_version, f"{it.get('doc_id')} prompt_version 不符")
            check(it.get("as_of") == ALL_DOCS[it["doc_id"]]["as_of"], f"{it.get('doc_id')} as_of 不符")
            check(_spans_ok(it), f"{it.get('doc_id')} 缺逐字 evidence_spans")
        (by_pv_miss,) = call_tools(srv, ("list_scores", {"prompt_version": "v999-no-such"}))
        check(by_pv_miss.get("count") == 0 and by_pv_miss.get("total") == 0,
              f"不存在的 prompt_version 应返回空：{by_pv_miss!r}")

        # 3) 按 since/until 回查：按 as_of 落在窗口内，返回 count 与 items，每条带 as_of + evidence_spans。
        (win,) = call_tools(
            srv, ("list_scores", {"since": "2026-12-01", "until": "2026-12-15", "limit": 100})
        )
        expected_win = {"rv-a1", "rv-b1", "rv-b2", "rv-legacy"}
        check(win.get("count") == len(expected_win) == win.get("total"),
              f"时间窗 12-01..12-15 应返回 4 条：count={win.get('count')!r} total={win.get('total')!r}")
        check({it.get("doc_id") for it in win.get("items") or []} == expected_win,
              f"时间窗 12-01..12-15 doc_id 集合不符：{[it.get('doc_id') for it in win.get('items') or []]!r}")
        for it in win.get("items") or []:
            check("as_of" in it and "evidence_spans" in it, f"{it.get('doc_id')} 缺 as_of/evidence_spans 字段")
            check("2026-12-01" <= str(it.get("as_of")) <= "2026-12-15",
                  f"{it.get('doc_id')} as_of 不在窗口内：{it.get('as_of')!r}")
            check(_spans_ok(it), f"{it.get('doc_id')} 缺逐字 evidence_spans")
        check(isinstance(win.get("items"), list) and isinstance(win.get("count"), int),
              "list_scores 应返回 count 与 items")

        # 4) 时间窗筛选 ≠ 按批次回查：窗口结果跨批次 + 混入未分批；窗口只截到批次的部分成员。
        win_batches = {it.get("batch_id") for it in win.get("items") or []}
        check(len({b for b in win_batches if b}) >= 2 and None in win_batches,
              f"时间窗结果应跨多个批次且混入未分批记录（证明时间窗不是批次维度）：{win_batches!r}")
        (same_day,) = call_tools(
            srv, ("list_scores", {"since": "2026-12-15", "until": "2026-12-15", "limit": 100})
        )
        same_day_docs = {it.get("doc_id") for it in same_day.get("items") or []}
        check(same_day_docs == {"rv-b1", "rv-b2"},
              f"12-15 窗口应只含当日两条：{same_day_docs!r}")
        (batch_b,) = call_tools(srv, ("get_score_batch", {"batch_id": BATCH_B_ID, "limit": 100}))
        batch_b_docs = {it.get("doc_id") for it in batch_b.get("items") or []}
        check(batch_b_docs == {"rv-b1", "rv-b2", "rv-b3"} and batch_b.get("score_count") == 3,
              f"批次 B 应含 3 条：{sorted(batch_b_docs)!r}")
        check(same_day_docs != batch_b_docs,
              "时间窗 12-15 等于批次 B 全体——无法区分时间窗与批次维度")
        # 批次 A 的成员 as_of 跨月（12-01 / 11-20）：窄时间窗只截到 1 条，get_score_batch 仍整批 2 条。
        (narrow,) = call_tools(
            srv, ("list_scores", {"since": "2026-12-01", "until": "2026-12-01", "limit": 100})
        )
        narrow_docs = {it.get("doc_id") for it in narrow.get("items") or []}
        check(narrow_docs == {"rv-a1"}, f"12-01 窗口应只含 rv-a1：{narrow_docs!r}")
        (batch_a,) = call_tools(srv, ("get_score_batch", {"batch_id": BATCH_A_ID, "limit": 100}))
        batch_a_docs = {it.get("doc_id") for it in batch_a.get("items") or []}
        check(batch_a_docs == {"rv-a1", "rv-a2"},
              f"get_score_batch(A) 应整批取回 2 条（不受窗口截断）：{batch_a_docs!r}")
        # 同时给 batch_id 与时间窗：两者是独立维度取交集，不是互相替代。
        (both,) = call_tools(
            srv,
            (
                "list_scores",
                {"batch_id": BATCH_B_ID, "since": "2026-12-15", "until": "2026-12-15", "limit": 100},
            ),
        )
        both_docs = {it.get("doc_id") for it in both.get("items") or []}
        check(both_docs == {"rv-b1", "rv-b2"} and both.get("count") == 2,
              f"batch_id × 时间窗 交集应为 rv-b1/rv-b2：{both_docs!r}")
        # 时间窗结果是一条条扁平记录，不做批次分组（分组只由 list_score_batches 承担）。
        for key in ("batches", "batch_groups", "groups"):
            check(key not in win, f"list_scores 不应把时间窗结果包装成批次分组字段 {key!r}")
        (batches,) = call_tools(srv, ("list_score_batches", {"limit": 10}))
        check(batches.get("total") == 2,
              f"批次分组只由 list_score_batches 承担，应有 2 个批次：{batches.get('total')!r}")

        # 回查全程只读零模型调用。
        check(len(llm.calls) == calls_after_scoring,
              f"list_scores 回查不应调用模型：新增 {len(llm.calls) - calls_after_scoring} 次")

        return (
            f"list_scores 按 doc_id（rv-a1 1 条）/ prompt_version（{prompt_version} 6 条）/ "
            f"since–until（12-01..12-15 4 条）回查均返回 count+items 且每条带 as_of 与逐字 "
            f"evidence_spans；时间窗结果跨 2 个批次 + 未分批（不改写为批次分组），12-15 窗口只"
            f"截到批次 B 的 2/3 条、12-01 窗口只截到批次 A 的 1/2 条，而同 batch_id 的 "
            f"get_score_batch 整批取回 2/3 条——时间窗筛选与批次回查是两个独立维度；零模型调用"
        )


SCENARIOS = {
    "acc-ss-review-1": scenario_1,
    "acc-ss-review-2": scenario_2,
}


def main():
    if len(sys.argv) < 3:
        print("usage: sentiment-batch-review-probe.py <fd-sentiment-repo> <acc-ss-review-1|acc-ss-review-2>",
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