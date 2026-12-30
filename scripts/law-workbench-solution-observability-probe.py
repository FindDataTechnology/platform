#!/usr/bin/env python3
"""law-workbench us-lw-solution-observability 场景探针：加载兄弟仓 law-bench-internal 的
真实解决方案观测实现（src/solution/legal.py 的指标聚合 / 状态映射 / KPI / 验证清单，
src/web/routes/solution.py 的 /solution 页面与 /api/solution/legal/metrics 路由，
src/web/templates/solution_legal.html 模板，以及 scripts/verify_legal_solution.py
可复跑验证脚本），把观测结果以 JSON 打到 stdout。

用法：
  python3 scripts/law-workbench-solution-observability-probe.py <law-bench-internal-root> <scenario>
  scenario ∈ {acc-lw-obs-1, acc-lw-obs-2}

不触网、不连库、不调真实 LLM：外部 HTTP/TCP 探针、K8s CronJob 读取、judge 实探与
域质量 SQL 聚合用固定离线观测/假 DB 注入（与兄弟仓 tests/test_legal_solution_metrics.py
同一离线口径）；被测的路由鉴权（真实 get_current_user + X-API-Key 通道，仅 verify_key
查表换成内存假件）、collect_legal_metrics / summarize_retrieval / summarize_cronjobs /
collect_domain_quality 状态映射 / collect_workbench / collect_pipeline / _build_kpis /
_build_checks、模板渲染与 verify_legal_solution.py 均走兄弟仓真实实现，且验证脚本
经本机 uvicorn 真实 HTTP 请求同一份 FastAPI 应用。
"""
from __future__ import annotations

import json
import os
import socket
import subprocess
import sys
import tempfile
import threading
import time
from datetime import datetime, timedelta, timezone

TEST_API_KEY = "lbk_probe_legal_solution_observability_read_000001"
NO_SCOPE_API_KEY = "lbk_probe_legal_solution_observability_none_000002"


class _FakeCursor:
    def __init__(self, *, rows=None, row=None):
        self._rows = rows or []
        self._row = row

    def fetchone(self):
        return self._row

    def fetchall(self):
        return self._rows


class _FakeDb:
    """覆盖 solution.legal 只读聚合发出的 SQL（工作台四表 / 合同起草评测 / legal 域）。"""

    def __init__(self, scenario: str):
        self.scenario = scenario
        if scenario == "acc-lw-obs-1":
            self.matters = {"total": 2, "open": 1, "archived": 1}
            self.materials = {"total": 3, "extracted": 2, "unavailable": 0, "empty": 1}
            self.runs = {"total": 2, "done": 1, "failed": 0, "active": 1}
            self.by_kind = [
                {"kind": "review_table", "status": "done", "n": 1},
                {"kind": "verify", "status": "done", "n": 1},
            ]
            self.skills = {"total": 3, "shared": 1}
            self.citation_rows = [
                {"citations": json.dumps([{"verdict": "ok"}, {"verdict": "warn"}])},
                {"citations": json.dumps(
                    [{"verdict": "fail"}, {"verdict": "ok"}, {"verdict": "ok"}]
                )},
            ]
        else:
            self.matters = {"total": 0, "open": 0, "archived": 0}
            self.materials = {"total": 0, "extracted": 0, "unavailable": 0, "empty": 0}
            self.runs = {"total": 0, "done": 0, "failed": 0, "active": 0}
            self.by_kind = []
            self.skills = {"total": 0, "shared": 0}
            self.citation_rows = []
        self.pipeline = {
            "total_runs": 6,
            "all_pass_count": 4,
            "avg_pass_rate": 0.75,
            "distinct_types": 2,
            "last_run_at": datetime(2026, 12, 27, 9, 30, tzinfo=timezone.utc),
        }

    def commit(self):
        return None

    def execute(self, sql: str, params=()):
        s = " ".join(str(sql).split())
        if "FROM domains WHERE key = %s AND archived_at IS NULL" in s:
            return _FakeCursor(row={
                "id": 1, "key": "legal", "name": "法律域", "path": "legal", "template_id": 7,
            })
        if s.startswith("SELECT schema FROM ontology_templates WHERE id = %s"):
            return _FakeCursor(row={
                "schema": json.dumps(
                    {"rubric_refs": ["legal_golden_rubric", "legal_case_rubric"]},
                    ensure_ascii=False,
                ),
            })
        if s.startswith("SELECT count(*) AS total") and "FROM ws_matters" in s:
            return _FakeCursor(row=dict(self.matters))
        if s.startswith("SELECT count(*) AS total") and "FROM ws_materials" in s:
            return _FakeCursor(row=dict(self.materials))
        if s.startswith("SELECT count(*) AS total") and "FROM ws_runs" in s:
            return _FakeCursor(row=dict(self.runs))
        if "FROM ws_runs GROUP BY kind, status" in s:
            return _FakeCursor(rows=[dict(r) for r in self.by_kind])
        if s.startswith("SELECT citations FROM ws_runs"):
            return _FakeCursor(rows=[dict(r) for r in self.citation_rows])
        if s.startswith("SELECT count(*) AS total") and "FROM ws_skills" in s:
            return _FakeCursor(row=dict(self.skills))
        if "FROM pipeline_runs" in s:
            return _FakeCursor(row=dict(self.pipeline))
        raise AssertionError(f"假 DB 未覆盖的 SQL: {s[:160]}")


def _health_from_specs(legal_mod, *, token_status: str = "ok", token_code: int = 200,
                       token_note: str = "") -> list[dict]:
    items = []
    for idx, spec in enumerate(legal_mod.SERVICE_PROBES):
        is_token = spec["id"] == "token-gateway"
        status = token_status if is_token else "ok"
        if spec.get("kind") == "tcp":
            http_status = None
            note = "TCP 连接成功"
        else:
            http_status = token_code if is_token else 200
            note = token_note if is_token else ""
        items.append({
            "id": spec["id"],
            "label": spec["label"],
            "group": spec["group"],
            "url": spec["url"],
            "http_status": http_status,
            "latency_ms": 5 + idx,
            "status": status,
            "note": note,
        })
    return items


def _retrieval_report(now: datetime, *, age_days: int) -> dict:
    generated = (now - timedelta(days=age_days)).isoformat()
    return {
        "generated_at": generated,
        "source_sha": "2bd0ab0",
        "core": {
            "metric": "ndcg@10",
            "macro": 0.8733,
            "per_domain": {"case": 0.62, "guide": 1.0, "law": 1.0},
        },
        "baseline": {
            "domains": {
                "case": {"ndcg10": 0.6207},
                "guide": {"ndcg10": 1.0},
                "law": {"ndcg10": 1.0},
            }
        },
        "golden": {"total": 24, "by_domain": {"case": 10, "guide": 4, "law": 10}},
    }


def _cronjobs_raw(scenario: str) -> dict | None:
    if scenario != "acc-lw-obs-1":
        return None
    return {
        "namespace": "law-bench",
        "cronjobs": [
            {
                "metadata": {"name": "fd-legal-search-eval"},
                "spec": {"schedule": "50 6 * * *", "timeZone": "Asia/Shanghai"},
                "status": {
                    "lastScheduleTime": "2026-12-27T22:50:00Z",
                    "lastSuccessfulTime": "2026-12-27T22:52:00Z",
                },
            },
            {
                "metadata": {"name": "bench-consumer-probe"},
                "spec": {"schedule": "20 7 * * *", "timeZone": "Asia/Shanghai"},
                "status": {
                    "lastScheduleTime": "2026-12-27T23:20:00Z",
                    "lastSuccessfulTime": "2026-12-27T23:21:30Z",
                },
            },
        ],
        "jobs": [
            {
                "metadata": {
                    "name": "fd-legal-search-eval-29101",
                    "ownerReferences": [{"kind": "CronJob", "name": "fd-legal-search-eval"}],
                },
                "status": {
                    "succeeded": 1,
                    "startTime": "2026-12-27T22:50:00Z",
                    "completionTime": "2026-12-27T22:52:00Z",
                },
            },
            {
                "metadata": {
                    "name": "bench-consumer-probe-old-failed",
                    "ownerReferences": [{"kind": "CronJob", "name": "bench-consumer-probe"}],
                },
                "status": {"failed": 1, "startTime": "2026-12-26T23:20:00Z"},
            },
            {
                "metadata": {
                    "name": "bench-consumer-probe-29102",
                    "ownerReferences": [{"kind": "CronJob", "name": "bench-consumer-probe"}],
                },
                "status": {
                    "succeeded": 1,
                    "startTime": "2026-12-27T23:20:00Z",
                    "completionTime": "2026-12-27T23:21:30Z",
                },
            },
        ],
    }


def _install_offline_fakes(repo_root: str, legal_mod, db: _FakeDb, scenario: str) -> None:
    """把触网/连库/上游聚合换成固定离线观测；其余逻辑保持兄弟仓真实实现。"""
    from src.web import deps as web_deps
    from src.web.auth import apikey as apikey_mod
    from src.bench import quality, template_readiness

    now = datetime.now(timezone.utc)
    if scenario == "acc-lw-obs-1":
        obs = {
            "health": _health_from_specs(legal_mod),
            "retrieval_raw": _retrieval_report(now, age_days=1),
            "retrieval_error": "",
            "retrieval_url": legal_mod.DEFAULT_RETRIEVAL_REPORT_URL,
            "judge_probed": {"ok": True, "status": 200, "detail": "chat/completions 200，返回 choices"},
            "cronjobs_raw": _cronjobs_raw(scenario),
            "cronjobs_error": "",
        }
    else:
        obs = {
            "health": _health_from_specs(
                legal_mod, token_status="fail", token_code=503, token_note="HTTP 503",
            ),
            "retrieval_raw": _retrieval_report(now, age_days=50),
            "retrieval_error": "",
            "retrieval_url": legal_mod.DEFAULT_RETRIEVAL_REPORT_URL,
            "judge_probed": None,
            "cronjobs_raw": None,
            "cronjobs_error": (
                "RuntimeError: 不在 K8s 集群内（未设置 KUBERNETES_SERVICE_HOST）"
            ),
        }

    legal_mod.fetch_observations = lambda timeout=2.5, report_url=None: json.loads(
        json.dumps(obs)
    )

    def _fake_all_metrics(conn, *, domain_key, namespace=None, probed=None,
                          template_readiness=None, review_threshold_hours=24.0):
        if scenario == "acc-lw-obs-1":
            review_lag = {
                "value": 2.0, "numerator": 1, "denominator": None,
                "how": "待确认提案的平均年龄（小时）；最老一条另列",
                "pending": 1, "oldest_hours": 2.0, "threshold_hours": 24.0,
                "over_threshold": False,
            }
            crosswalk = {
                "value": 0.6, "numerator": 3, "denominator": 5,
                "how": "至少有一条已复核映射的实体 / 全部活实体",
            }
        else:
            review_lag = {
                "value": None, "numerator": 0, "denominator": None,
                "how": "待确认提案的平均年龄（小时）；最老一条另列",
                "pending": 0, "oldest_hours": None, "threshold_hours": 24.0,
                "over_threshold": False,
            }
            crosswalk = {
                "value": 0.0002, "numerator": 1, "denominator": 5000,
                "how": "至少有一条已复核映射的实体 / 全部活实体",
            }
        out = {
            "grounding": {"value": 0.6, "numerator": 6, "denominator": 10,
                          "how": "有 defines 关系的概念 / 全部活概念"},
            "evidence": {"value": 0.95, "numerator": 19, "denominator": 20,
                         "how": "带依据的条目 / 全部条目"},
            "referential": {"value": 1.0, "numerator": 5, "denominator": 5,
                            "how": "可解析关系 / 全部关系"},
            "review_lag": review_lag,
            "key_hygiene": {"value": 0.0, "numerator": 0, "denominator": 10,
                            "how": "仍可归名键 / 全部活键"},
            "judge": quality.judge_health(probed=probed),
            "crosswalk": crosswalk,
        }
        if template_readiness is not None:
            out["template"] = quality._template_metric(template_readiness)
        return out

    quality.all_metrics = _fake_all_metrics
    template_readiness.readiness = lambda conn, *, domain_path, schema: {
        "declared": 2, "resolved": 2, "missing": [], "rate": 1.0, "digest": "probe",
    }

    def _fake_verify_key(plaintext: str):
        if plaintext == TEST_API_KEY:
            return {"sub": "probe-user", "name": "probe", "email": "",
                    "scopes": ["content:read"]}
        if plaintext == NO_SCOPE_API_KEY:
            return {"sub": "probe-noscope", "name": "probe", "email": "", "scopes": []}
        return None

    apikey_mod.verify_key = _fake_verify_key
    web_deps.get_db = lambda: db
    if not os.path.isdir(os.path.join(repo_root, "src", "web", "static")):
        raise RuntimeError("兄弟仓缺少 src/web/static")


def _build_app(db: _FakeDb):
    from fastapi import FastAPI
    from fastapi.staticfiles import StaticFiles
    from src.web.deps import get_db
    from src.web.paths import STATIC_DIR
    from src.web.routes import solution as solution_routes

    app = FastAPI()
    app.mount("/static", StaticFiles(directory=str(STATIC_DIR)), name="static")
    app.include_router(solution_routes.router)
    app.dependency_overrides[get_db] = lambda: db
    return app


def _serve(app):
    import uvicorn

    sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    sock.bind(("127.0.0.1", 0))
    port = sock.getsockname()[1]
    config = uvicorn.Config(app, log_level="error", access_log=False)
    server = uvicorn.Server(config)
    thread = threading.Thread(target=server.run, kwargs={"sockets": [sock]}, daemon=True)
    thread.start()
    deadline = time.time() + 10.0
    while not server.started and time.time() < deadline:
        time.sleep(0.05)
    if not server.started:
        raise RuntimeError("uvicorn 本地验证服务未在 10s 内启动")
    return server, thread, port


def _run_verify_script(repo_root: str, port: int) -> dict:
    script = os.path.join(repo_root, "scripts", "verify_legal_solution.py")
    with tempfile.TemporaryDirectory(prefix="legal-solution-verify-") as tmp:
        out_path = os.path.join(tmp, "evidence.json")
        proc = subprocess.run(
            [
                sys.executable, "-B", script,
                "--base-url", f"http://127.0.0.1:{port}",
                "--api-key", TEST_API_KEY,
                "--timeout", "10",
                "--out", out_path,
                "--json",
            ],
            capture_output=True, text=True, timeout=40, cwd=repo_root,
            env={**os.environ, "PYTHONDONTWRITEBYTECODE": "1"},
        )
        evidence = None
        try:
            evidence = json.loads(proc.stdout)
        except ValueError:
            evidence = None
        out_exists = os.path.exists(out_path)
        out_evidence = None
        if out_exists:
            try:
                with open(out_path, encoding="utf-8") as fh:
                    out_evidence = json.load(fh)
            except ValueError:
                out_evidence = None
        return {
            "exit_code": proc.returncode,
            "stderr": (proc.stderr or "")[-400:],
            "stdout_is_json": evidence is not None,
            "evidence": evidence,
            "out_file_exists": out_exists,
            "out_file_matches_stdout": bool(
                evidence is not None and out_evidence is not None and evidence == out_evidence
            ),
        }


def _scenario(repo_root: str, scenario: str) -> dict:
    from fastapi.testclient import TestClient

    from src.solution import legal

    db = _FakeDb(scenario)
    _install_offline_fakes(repo_root, legal, db, scenario)
    app = _build_app(db)
    client = TestClient(app)
    auth = {"X-API-Key": TEST_API_KEY}

    anon_page = client.get("/solution")
    anon_api = client.get("/api/solution/legal/metrics")
    noscope_page = client.get("/solution", headers={"X-API-Key": NO_SCOPE_API_KEY})
    noscope_api = client.get(
        "/api/solution/legal/metrics", headers={"X-API-Key": NO_SCOPE_API_KEY},
    )

    page = client.get("/solution", headers=auth)
    api = client.get("/api/solution/legal/metrics", headers=auth)
    payload = {
        "scenario": scenario,
        "anonymous": {
            "page_status": anon_page.status_code,
            "api_status": anon_api.status_code,
        },
        "no_scope": {
            "page_status": noscope_page.status_code,
            "api_status": noscope_api.status_code,
        },
        "page": {
            "status_code": page.status_code,
            "content_type": page.headers.get("content-type"),
            "html": page.text,
        },
        "api": {
            "status_code": api.status_code,
            "content_type": api.headers.get("content-type"),
            "json": api.json() if api.status_code == 200 else None,
        },
    }

    server, thread, port = _serve(app)
    try:
        payload["verify_script"] = _run_verify_script(repo_root, port)
    finally:
        server.should_exit = True
        thread.join(timeout=5)
    return payload


def main() -> None:
    if len(sys.argv) != 3:
        raise SystemExit(
            "usage: law-workbench-solution-observability-probe.py <law-bench-internal-root> <scenario>"
        )
    repo_root, scenario = sys.argv[1], sys.argv[2]
    if scenario not in ("acc-lw-obs-1", "acc-lw-obs-2"):
        raise SystemExit(f"unknown scenario: {scenario}")
    sys.path.insert(0, repo_root)
    payload = _scenario(repo_root, scenario)
    print(json.dumps(payload, ensure_ascii=False))


if __name__ == "__main__":
    main()