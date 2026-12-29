#!/usr/bin/env python3
"""us-ss-quickstart-guide 验收场景探针（product-blueprints/sentiment-analysis.yaml）。

真跑兄弟仓 fd-sentiment 的首跑者三步 quickstart（不触网、不连共享库）：
  - 指引源：本仓 web/public/domains.json 与 facet/web/public/domains.json 的
    serious-social.quickstart_guide（三步 + quickstart 语料 + 预检项 + 回查页模板，
    两份副本须一致）。
  - 实现本体：fd_sentiment.quickstart.run_quickstart，第 1 步装 pack + 凭据/通道
    预检，第 2 步用 quickstart 语料提交一次 score_batch（真实 batch/scoring/storage
    链路），第 3 步按 doc_id 回查评分并经真实 ASGI 应用渲染 /review?doc_id=... 页面；
    临时 SQLite 落库，FakeLLM 只替换模型客户端。

场景：
  acc-ss-quick-1  全新环境按 domains.json quickstart 指引走完三步 → 至少一条带
                 evidence_spans 的评分（quote 为原文逐字子串）；页面能按 doc_id 回查该条。
  acc-ss-quick-2  缺凭据或通道未开 → 在第一步就明确报缺什么（缺凭据 / 通道未开），
                 不进入第二步、不调模型、不落分数。

用法：
  python3 -B scripts/sentiment-quickstart-probe.py <fd-sentiment-repo> <acc-ss-quick-1|acc-ss-quick-2>
输出：最后一行 JSON {"ok": true|false, "scenario": ..., ...}；失败退出 1。
"""
from __future__ import annotations

import html as _html
import json
import os
import sqlite3
import sys
import tempfile
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent
DOMAINS_FILES = (
    REPO_ROOT / "web" / "public" / "domains.json",
    REPO_ROOT / "facet" / "web" / "public" / "domains.json",
)
MODEL = "fake-quickstart-model"
QUOTES = {
    "qs-comment-1": ("体验非常好", 0.8, "strong_bullish", 0.9),
    "qs-comment-2": ("非常失望", -0.8, "strong_bearish", 0.9),
    "qs-comment-3": ("整体中规中矩", 0.0, "neutral", 0.7),
}


class ProbeError(AssertionError):
    pass


def check(cond, msg):
    if not cond:
        raise ProbeError(msg)


def bootstrap(repo_arg: str):
    repo = Path(repo_arg).resolve()
    if not (repo / "fd_sentiment" / "quickstart.py").exists():
        raise ProbeError(f"fd-sentiment 仓库缺少 quickstart 实现（fd_sentiment/quickstart.py）：{repo}")
    # 探针绝不写共享 PG、也不让外部通道开关干扰：强制走临时 SQLite。
    for k in (
        "FD_SENTIMENT_PG_URI",
        "FD_SENTIMENT_PG_DB",
        "FD_SENTIMENT_PG_ROLE",
        "FD_SENTIMENT_PROMPT_VERSION",
        "FD_SENTIMENT_CHANNEL_ENABLED",
    ):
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


def load_guide():
    """读本仓两份 domains.json 的 serious-social.quickstart_guide 并校验一致。"""
    guides = []
    for path in DOMAINS_FILES:
        check(path.exists(), f"domains.json 不在：{path}")
        doc = json.loads(path.read_text(encoding="utf-8"))
        domain = next((d for d in doc.get("domains") or [] if d.get("id") == "serious-social"), None)
        check(domain is not None, f"{path.name} 缺 serious-social 领域条目")
        guide = domain.get("quickstart_guide")
        check(isinstance(guide, dict), f"{path} serious-social 缺 quickstart_guide 三步指引")
        guides.append((str(path.relative_to(REPO_ROOT)), domain, guide))
    rel_a, domain_a, guide_a = guides[0]
    rel_b, _domain_b, guide_b = guides[1]
    check(guide_a == guide_b, f"{rel_a} 与 {rel_b} 的 serious-social.quickstart_guide 不一致")
    return domain_a, guide_a


def check_guide_shape(domain, guide):
    """校验 domains.json quickstart 指引本身：3 步、pack、语料、预检项、回查页模板。"""
    from fd_sentiment.quickstart import PACK_NAME, QUICKSTART_CORPUS

    check(guide.get("pack") == PACK_NAME, f"quickstart_guide.pack 应为「{PACK_NAME}」：{guide.get('pack')!r}")
    check(PACK_NAME == "情报舆情团队", f"fd-sentiment 声明的 pack 名不符：{PACK_NAME!r}")
    # 2026-12-29 平台修正后 domains.json 的 backing 只允许登记市场在架 pack；
    # 「情报舆情团队」是 fleet 团队模板，因此这里改以仓内团队模板核对 pack 身份。
    team_path = REPO_ROOT / "docs" / "fleet-templates" / "staging" / "teams" / "intel-sentiment.json"
    check(team_path.exists(), f"「{PACK_NAME}」团队模板不在：{team_path}")
    team = json.loads(team_path.read_text(encoding="utf-8"))
    check(team.get("name") == PACK_NAME, f"团队模板名称应为「{PACK_NAME}」：{team.get('name')!r}")
    check(bool(team.get("packId")), "团队模板缺 packId")

    steps = guide.get("steps")
    check(isinstance(steps, list) and len(steps) == 3, f"quickstart_guide 应有 3 步：{steps!r}")
    check([s.get("step") for s in steps] == [1, 2, 3],
          f"quickstart_guide 步骤编号应为 1,2,3：{[s.get('step') for s in steps]!r}")
    for s in steps:
        check(str(s.get("zh") or "").strip() and str(s.get("en") or "").strip(),
              f"quickstart_guide 第 {s.get('step')} 步缺 zh/en 说明")
    s1, s2, s3 = (json.dumps(s, ensure_ascii=False) for s in steps)
    check(PACK_NAME in s1 and "凭据" in s1 and "通道" in s1,
          "quickstart 第一步未声明装 pack 与凭据/通道预检")
    check("score_batch" in s2 and "evidence_spans" in s2,
          "quickstart 第二步未声明用 quickstart 语料提交 score_batch 并拿回 evidence_spans")
    check("doc_id" in s3 and "evidence_spans" in s3 and "/review" in s3,
          "quickstart 第三步未声明按 doc_id 回查带 evidence_spans 的评分与 /review 页面")

    corpus = guide.get("corpus")
    check(isinstance(corpus, list) and len(corpus) == len(QUICKSTART_CORPUS),
          f"quickstart_guide.corpus 条数应与 fd-sentiment 语料一致（{len(QUICKSTART_CORPUS)}）：{corpus!r}")
    check([dict(r) for r in corpus] == [dict(r) for r in QUICKSTART_CORPUS],
          "domains.json quickstart_guide.corpus 与 fd-sentiment QUICKSTART_CORPUS 不同源")

    template = str(guide.get("review_url_template") or "")
    check(template == "/review?doc_id={doc_id}",
          f"quickstart_guide.review_url_template 应为 /review?doc_id={{doc_id}}：{template!r}")

    preflight = guide.get("preflight") or {}
    creds = preflight.get("credentials") or []
    channel = preflight.get("channel") or []
    check("FD_SENTIMENT_LLM_API_KEY" in creds,
          f"quickstart_guide 未声明凭据预检项 FD_SENTIMENT_LLM_API_KEY：{creds!r}")
    for env in ("FD_SENTIMENT_LLM_BASE_URL", "FD_SENTIMENT_MODEL", "FD_SENTIMENT_CHANNEL_ENABLED"):
        check(env in channel, f"quickstart_guide 未声明通道预检项 {env}：{channel!r}")
    return corpus, template


def make_fake_llm(corpus):
    """按 doc_id 返回逐字引用（quote 与 char_start/char_end 取自原文），只替换模型客户端。"""
    from fd_sentiment.llm import LLMConfig

    text_by_doc = {str(r["doc_id"]): str(r["text"]) for r in corpus}

    class FakeLLM:
        def __init__(self):
            self.cfg = LLMConfig(base_url="http://fake", api_key="k", model=MODEL)
            self.calls: list[str | None] = []

        def chat(self, messages, *, max_tokens=1500, doc_id=None):
            self.calls.append(doc_id)
            key = str(doc_id)
            check(key in QUOTES, f"FakeLLM 未提供 doc_id={doc_id!r} 的预设响应")
            quote, score, band, confidence = QUOTES[key]
            text = text_by_doc.get(key) or next(
                m.get("content", "") for m in messages if m.get("role") == "user"
            )
            idx = text.find(quote)
            check(idx >= 0, f"quickstart 语料 {key} 不含预设引文 {quote!r}")
            return json.dumps(
                {
                    "score": score,
                    "band": band,
                    "confidence": confidence,
                    "evidence_spans": [
                        {"quote": quote, "char_start": idx, "char_end": idx + len(quote)}
                    ],
                },
                ensure_ascii=False,
            )

    return FakeLLM()


class NeverLLM:
    """预检失败时一旦被调用就报错：缺凭据/通道未开必须在第一步停下且不调模型。"""

    def __init__(self, cfg):
        self.cfg = cfg
        self.calls: list[str] = []

    def chat(self, messages, **kwargs):
        self.calls.append("called")
        raise AssertionError("preflight failed: model must not be called")


def spans_ok(spans, text):
    if not isinstance(spans, list) or not spans:
        return False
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


def setup_server(db: str, llm):
    """真实 MCP ASGI 应用接到临时 SQLite 与 FakeLLM（只替换库路径与模型客户端）。"""
    os.environ["FD_SENTIMENT_DB"] = db
    for k in ("FD_SENTIMENT_PG_URI", "FD_SENTIMENT_PG_DB", "FD_SENTIMENT_PG_ROLE"):
        os.environ.pop(k, None)
    import fd_sentiment.server as srv

    srv.DEFAULT_DB = db
    srv._client = lambda store=None: llm
    return srv


def http_get(srv, path: str):
    """走真实 ASGI 应用（含 FastMCP 的 /review 自定义路由）发 GET。"""
    from starlette.testclient import TestClient

    app = srv.build_server().http_app()
    with TestClient(app) as client:
        resp = client.get(path, follow_redirects=False)
        return resp.status_code, str(resp.headers.get("content-type") or ""), resp.text


def raw_scores(db: str) -> list[dict]:
    conn = sqlite3.connect(db)
    conn.row_factory = sqlite3.Row
    try:
        rows = conn.execute(
            "SELECT doc_id, score, band, confidence, evidence_json, as_of, batch_id "
            "FROM scores ORDER BY doc_id"
        ).fetchall()
        return [dict(r) for r in rows]
    finally:
        conn.close()


def scenario_1():
    """acc-ss-quick-1：照 domains.json 三步指引走完 → 带 evidence_spans 的评分 + 按 doc_id 页面回查。"""
    domain, guide = load_guide()
    corpus, template = check_guide_shape(domain, guide)
    from fd_sentiment.quickstart import run_quickstart
    from fd_sentiment.storage import Store

    with tempfile.TemporaryDirectory() as td:
        db = str(Path(td) / "quickstart1.db")
        store = Store(db)
        llm = make_fake_llm(corpus)
        installed: list[str] = []

        res = run_quickstart(store, llm, install_pack=lambda: installed.append("情报舆情团队") or True)

        check(res.get("ok") is True, f"quickstart 应走完三步成功：{res.get('error')} {res.get('message')}")
        check(installed == ["情报舆情团队"], f"第一步应装上「情报舆情团队」pack：{installed!r}")
        steps = res.get("steps") or []
        check(len(steps) == 3 and [s.get("step") for s in steps] == [1, 2, 3],
              f"三步步骤编号不符：{[s.get('step') for s in steps]!r}")
        check(steps[0].get("ok") is True and steps[2].get("ok") is True,
              f"第 1/3 步应 ok=true：{steps!r}")
        check(steps[1].get("ok") == len(corpus),
              f"第 2 步 ok 应为出分条数 {len(corpus)}：{steps[1].get('ok')!r}")

        first = corpus[0]
        doc_id = res.get("doc_id")
        check(doc_id == first["doc_id"], f"第三步回查的 doc_id 应为第一条语料 {first['doc_id']}：{doc_id!r}")
        score = res.get("score") or {}
        spans = score.get("evidence_spans")
        check(spans_ok(spans, first["text"]),
              f"score.evidence_spans 应为非空逐字引用且带正确字符区间：{spans!r}")
        check(score.get("score") == QUOTES[first["doc_id"]][1] and score.get("band") == QUOTES[first["doc_id"]][2]
              and score.get("confidence") == QUOTES[first["doc_id"]][3],
              f"score 读数与 FakeLLM 预设不符：{score!r}")
        check(score.get("model") == MODEL and bool(score.get("prompt_version"))
              and score.get("batch_id") == "quickstart",
              f"评分记录口径字段不全：{score!r}")

        # 第 2 步：三条语料都经真实 score_batch 出分且各带逐字 evidence_spans。
        check(len(llm.calls) == len(corpus), f"模型调用次数应等于语料条数 {len(corpus)}：{len(llm.calls)}")
        check(sorted(str(x) for x in llm.calls) == sorted(str(r["doc_id"]) for r in corpus),
              f"模型调用 doc_id 集合与语料不符：{llm.calls!r}")
        rows = store.list_scores(limit=10)
        check(len(rows) == len(corpus), f"落库评分条数应为 {len(corpus)}：{len(rows)}")
        text_by_doc = {str(r["doc_id"]): str(r["text"]) for r in corpus}
        for rec in rows:
            check(spans_ok(rec.get("evidence_spans"), text_by_doc[str(rec.get("doc_id"))]),
                  f"{rec.get('doc_id')} 的落库记录缺逐字 evidence_spans：{rec.get('evidence_spans')!r}")
            check(rec.get("batch_id") == "quickstart", f"{rec.get('doc_id')} 未落 batch_id=quickstart：{rec.get('batch_id')!r}")
        check(store.list_scores(doc_id=doc_id, limit=5), f"按 doc_id={doc_id} 读不到评分记录")

        # 直连 SQLite 核对 scores 原始行（不只看工具返回值）。
        raw = raw_scores(db)
        check(len(raw) == len(corpus), f"scores 原始行应有 {len(corpus)} 条：{len(raw)}")
        for row in raw:
            ev = json.loads(row["evidence_json"])
            check(spans_ok(ev, text_by_doc[row["doc_id"]]),
                  f"scores 原始行 {row['doc_id']} 的 evidence_json 不是逐字证据：{ev!r}")

        # 第 3 步：真实 ASGI 页面按 doc_id 回查该条并渲染逐字证据。
        srv = setup_server(db, llm)
        url = template.format(doc_id=doc_id)
        check((res.get("page") or {}).get("url") == url, f"第三步页面 URL 不符：{res.get('page')!r}")
        check((res.get("page") or {}).get("status") == 200, f"第三步页面状态应为 200：{res.get('page')!r}")

        status, ctype, page = http_get(srv, url)
        check(status == 200, f"GET {url} 应 200：{status}")
        check("text/html" in ctype, f"GET {url} 应返回 HTML：{ctype!r}")
        check('data-testid="doc-summary"' in page and f'data-doc-id="{doc_id}"' in page,
              f"页面未按 doc_id={doc_id} 渲染该条评分")
        check('data-testid="evidence-span"' in page, "页面缺 evidence-span 逐字证据块")
        for sp in spans:
            check(_html.escape(str(sp["quote"]), quote=True) in page,
                  f"页面未渲染逐字证据引文：{sp['quote']!r}")

        miss_status, _, miss_page = http_get(srv, "/review?doc_id=no-such-quickstart-doc")
        check(miss_status == 404 and 'data-testid="doc-missing"' in miss_page,
              f"不存在的 doc_id 应 404 并明示缺失：status={miss_status}")

        return (
            f"domains.json quickstart_guide 三步（装「情报舆情团队」pack + 预检 / score_batch 三条语料 / 按 doc_id 回查）"
            f"走通：3 条评分全部带逐字 evidence_spans（{doc_id} 等），scores 原始行落库 3 条，"
            f"GET {url} 200 渲染 data-doc-id 与 evidence-span，未知 doc_id 404 明示缺失"
        )


def scenario_2():
    """acc-ss-quick-2：缺凭据或通道未开 → 第一步就明确报缺什么，不调模型、不落分数。"""
    domain, guide = load_guide()
    corpus, _template = check_guide_shape(domain, guide)
    from fd_sentiment.llm import LLMConfig
    from fd_sentiment.quickstart import preflight, run_quickstart
    from fd_sentiment.storage import Store

    preflight_decl = guide.get("preflight") or {}
    cred_envs = preflight_decl.get("credentials") or []
    channel_envs = preflight_decl.get("channel") or []

    with tempfile.TemporaryDirectory() as td:
        db = str(Path(td) / "quickstart2.db")
        store = Store(db)
        installed: list[str] = []

        def must_not_install():
            installed.append("called")
            raise AssertionError("preflight failed: must not install pack")

        cases = [
            (
                "缺凭据",
                NeverLLM(LLMConfig(base_url="http://gw", api_key="", model="m")),
                {"install_pack": must_not_install},
                ["缺凭据", "FD_SENTIMENT_LLM_API_KEY"],
                ("credential", "FD_SENTIMENT_LLM_API_KEY"),
            ),
            (
                "通道未开（base_url/model 缺失）",
                NeverLLM(LLMConfig(base_url="", api_key="sk-x", model="")),
                {},
                ["通道未开", "FD_SENTIMENT_LLM_BASE_URL", "FD_SENTIMENT_MODEL"],
                ("channel", "FD_SENTIMENT_LLM_BASE_URL"),
            ),
            (
                "通道未开（显式禁用）",
                NeverLLM(LLMConfig(base_url="http://gw", api_key="sk-x", model="m")),
                {"channel_enabled": False},
                ["通道未开", "FD_SENTIMENT_CHANNEL_ENABLED"],
                ("channel", "FD_SENTIMENT_CHANNEL_ENABLED"),
            ),
            (
                "未装 pack",
                NeverLLM(LLMConfig(base_url="http://gw", api_key="sk-x", model="m")),
                {"pack_installed": False},
                ["情报舆情团队"],
                ("pack", ""),
            ),
        ]

        summaries = []
        for label, llm, kwargs, needles, (kind, env_name) in cases:
            res = run_quickstart(store, llm, **kwargs)
            check(res.get("ok") is False, f"{label}：quickstart 不应成功：{res!r}")
            check(res.get("stopped_at_step") == 1, f"{label}：应停在第一步：{res.get('stopped_at_step')!r}")
            check(res.get("error") == "quickstart_preflight_failed", f"{label}：error 应为 quickstart_preflight_failed：{res.get('error')!r}")
            check(len(res.get("steps") or []) == 1, f"{label}：失败时只应报告第一步：{res.get('steps')!r}")
            msg = str(res.get("message") or "")
            for needle in needles:
                check(needle in msg, f"{label}：第一步报错未点名「{needle}」：{msg!r}")
            missing = res.get("missing") or []
            check(any(m.get("kind") == kind and m.get("env") == env_name for m in missing),
                  f"{label}：missing 未点名 kind={kind} env={env_name}：{missing!r}")
            check(not llm.calls, f"{label}：预检失败不得调用模型：{llm.calls!r}")
            check(store.list_scores(limit=1) == [], f"{label}：预检失败不得落评分记录")
            summaries.append(f"{label}→step1")

        check(installed == [], f"预检失败时不得执行 pack 安装：{installed!r}")
        check(raw_scores(db) == [], "预检失败后 scores 表应为空")

        # 缺省环境（无凭据、无通道配置）直接跑 preflight() 也必须第一步报清两项。
        saved = {k: os.environ.get(k) for k in (
            "FD_SENTIMENT_LLM_API_KEY", "FD_SENTIMENT_LLM_BASE_URL", "FD_SENTIMENT_MODEL",
            "LLM_GATEWAY_API_KEY", "LLM_GATEWAY_BASE_URL", "FD_SENTIMENT_CHANNEL_ENABLED",
        )}
        try:
            for k in saved:
                os.environ.pop(k, None)
            pf = preflight()
            check(pf.get("ok") is False and pf.get("step") == 1, f"缺省环境 preflight 应第一步失败：{pf!r}")
            check("缺凭据" in pf.get("message", "") and "通道未开" in pf.get("message", ""),
                  f"缺省环境 preflight 应同时点名缺凭据与通道未开：{pf.get('message')!r}")
            missing_envs = {m.get("env") for m in pf.get("missing") or []}
            for env in ["FD_SENTIMENT_LLM_API_KEY", "FD_SENTIMENT_LLM_BASE_URL", "FD_SENTIMENT_MODEL"]:
                check(env in missing_envs, f"缺省环境 preflight missing 未点名 {env}：{missing_envs!r}")
            for env in cred_envs:
                check(env in missing_envs, f"domains.json 声明的凭据预检项 {env} 未被 preflight 点名")
            for env in ("FD_SENTIMENT_LLM_BASE_URL", "FD_SENTIMENT_MODEL"):
                check(env in channel_envs and env in missing_envs,
                      f"domains.json 通道预检项 {env} 与 preflight 报缺不一致")
        finally:
            for k, v in saved.items():
                if v is None:
                    os.environ.pop(k, None)
                else:
                    os.environ[k] = v

        return (
            "第一步预检拦截：" + "；".join(summaries)
            + "；缺凭据/通道未开/未装 pack 均 stopped_at_step=1、error=quickstart_preflight_failed、"
              "message 点名缺什么（FD_SENTIMENT_LLM_API_KEY / FD_SENTIMENT_LLM_BASE_URL / "
              "FD_SENTIMENT_MODEL / FD_SENTIMENT_CHANNEL_ENABLED / 情报舆情团队），零模型调用零落库"
        )


SCENARIOS = {
    "acc-ss-quick-1": scenario_1,
    "acc-ss-quick-2": scenario_2,
}


def main():
    if len(sys.argv) < 3:
        print("usage: sentiment-quickstart-probe.py <fd-sentiment-repo> <acc-ss-quick-1|acc-ss-quick-2>", file=sys.stderr)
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
