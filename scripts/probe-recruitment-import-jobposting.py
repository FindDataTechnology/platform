#!/usr/bin/env python3
"""career us-a-import-jobposting 场景真跑探针（openspec: career-import-jobposting-evidence）。

跑兄弟仓 fd-recruitment-mcp 的真实生产入口：
- acc-a-import-1：server.preview_job_posting / import_job_posting / get_job_posting
  对 BOSS 粘贴文本（manual_paste）、面议短粘贴、领英用户导出（user_export）的真实返回；
- acc-a-import-2：sources.official_api_stub / reject_unlawful / linkedin_local_mcp(_jobs)
  与 preview 非法模式的结构化拒绝（不发起任何外网请求、不伪造岗位）。

全部使用临时 FD_RECRUITMENT_DB，绝不写兄弟仓 recruitment.db。
用法：
  python3 scripts/probe-recruitment-import-jobposting.py --scenario acc-a-import-1 --repo <fd-recruitment-mcp 根>
  python3 scripts/probe-recruitment-import-jobposting.py --scenario acc-a-import-2 --repo <fd-recruitment-mcp 根>
  python3 scripts/probe-recruitment-import-jobposting.py --scenario all --repo <...> \
      --subject-commit <sha> [--subject-commit-date <iso>] --capture-receipt <path>
退出码：0=通过 / 1=断言失败 / 2=用法或环境错。
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import shutil
import subprocess
import sys
import tempfile
from datetime import datetime, timezone
from pathlib import Path

CORE_FIELDS = ("title", "company_display_name", "location", "salary_text", "description")
BOSS_PAGE_FIXTURE = "fd_recruitment_mcp/fixtures/boss_job_page_paste.txt"
BOSS_PASTE_FIXTURE = "fd_recruitment_mcp/fixtures/boss_paste.txt"
LINKEDIN_BATCH_FIXTURE = "fd_recruitment_mcp/fixtures/linkedin_jobs.csv"
EXPORT_SINGLE_CSV = (
    "Title,Company,Location,Date Applied,Status,URL\n"
    "Backend,Acme,S,2026-11-20,Applied,https://www.linkedin.com/jobs/view/3901234567\n"
)
RECEIPT_SCHEMA = "career-import-jobposting-receipt/v1"
RECEIPT_DATE = "2026-12-29"


def sha256_bytes(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def sha256_text(text: str) -> str:
    return sha256_bytes(text.encode("utf-8"))


def assert_no_job(payload: dict, label: str) -> None:
    for key in ("job", "jobs", "draft_id"):
        assert key not in payload, f"{label} 返回了伪造的 {key}: {payload}"


def assert_trace_fields(job: dict, label: str) -> None:
    """溯源字段真源是 job_id/source_job_id + captured_at，不得伪造蓝图旧名 source_id/fetched_at。"""
    assert not ({"source_id", "fetched_at"} & set(job)), \
        f"{label} 不应出现蓝图场景旧名 source_id/fetched_at：{sorted(job)}"
    assert job.get("captured_at"), f"{label} 缺 captured_at"
    assert job.get("raw_hash") and job.get("source") and job.get("capture_mode"), \
        f"{label} 缺溯源字段 source/capture_mode/raw_hash"


def parse_iso(ts: str) -> datetime:
    assert isinstance(ts, str) and ts.strip(), f"时间戳不是非空字符串：{ts!r}"
    return datetime.fromisoformat(ts.replace("Z", "+00:00"))


def write_token_file(workdir: str) -> str:
    token = Path(workdir) / "token"
    token.write_text("probe-token\n", encoding="utf-8")
    token.chmod(0o600)
    return str(token)


def run_scenario_1(repo: Path, workdir: str) -> tuple[str, dict]:
    """acc-a-import-1：粘贴文本 / 用户导出 → preview/import 归一化 JobPosting + 溯源。"""
    from fd_recruitment_mcp import models as M
    from fd_recruitment_mcp import server

    os.environ["FD_RECRUITMENT_DB"] = str(Path(workdir) / "acc1.db")
    work = repo

    # ── 1) BOSS 粘贴文本（真实详情页 fixture）→ preview → import → get ──
    text = (work / BOSS_PAGE_FIXTURE).read_text(encoding="utf-8")
    preview = server.preview_job_posting(text, "boss", "manual_paste")
    assert preview.get("status") == "ok", f"preview 未成功：{preview}"
    assert preview.get("missing") == [], f"真页五字段齐，missing 应为空：{preview.get('missing')}"
    assert preview.get("draft_id"), "preview 缺 draft_id"
    assert preview.get("expires_at"), "preview 缺 expires_at"
    job = preview["job"]
    for field in CORE_FIELDS:
        assert job.get(field), f"归一化 JobPosting 缺 {field}：{job}"
    assert job["source"] == "boss", f"source={job.get('source')}"
    assert job["capture_mode"] == "manual_paste", f"capture_mode={job.get('capture_mode')}"
    assert job["raw_hash"] == sha256_text(text), "raw_hash 必须等于用户原文 sha256"
    assert job["job_id"] == job["raw_hash"], "manual_paste 无平台真 id 时 job_id 由 raw_hash 派生"
    parse_iso(job["captured_at"])
    assert_trace_fields(job, "manual_paste")
    assert job["company_anchor"] == "unresolved", "只有品牌名（云帆科技）时主体锚必须 unresolved"
    assert "salary_min" in job and job["salary_min"] is None, "薪资未知时必须显式存 null"
    assert "salary_max" in job and job["salary_max"] is None, "薪资未知时必须显式存 null"
    M.JobPosting(**job)  # 归一化载荷必须满足 JobPosting 模型约束

    imported = server.import_job_posting(preview["draft_id"], confirm=True)
    assert imported.get("status") == "ok", f"import 未成功：{imported}"
    assert imported.get("job_id") == job["job_id"], "import job_id 应与 preview 一致"
    assert imported.get("job") == job, "import 返回载荷应与 preview 草稿一致"
    again = server.import_job_posting(preview["draft_id"], confirm=True)
    assert again.get("status") == "ok" and again.get("job_id") == imported["job_id"], "重复导入应幂等"
    got = server.get_job_posting(imported["job_id"])
    assert got.get("status") == "ok", f"get 未成功：{got}"
    assert got.get("job") == job, "落库读回的 JobPosting 应与导入载荷一致"

    # ── 2) 薪资未知（面议）→ null，不写 0、不估算 ──
    paste_text = (work / BOSS_PASTE_FIXTURE).read_text(encoding="utf-8")
    preview_mianyi = server.preview_job_posting(paste_text, "boss", "manual_paste")
    assert preview_mianyi.get("status") == "ok", f"面议粘贴 preview 未成功：{preview_mianyi}"
    mianyi_job = preview_mianyi["job"]
    assert mianyi_job["salary_text"] is None, "面议（薪资未知）salary_text 必须 null"
    assert mianyi_job["salary_min"] is None and mianyi_job["salary_max"] is None, "面议薪资必须显式 null"
    assert mianyi_job["company_anchor"] == "unresolved", "只有品牌名时主体锚必须 unresolved"
    assert mianyi_job["job_id"] == sha256_text(paste_text), "标签式短粘贴 raw_hash/job_id 仍取用户原文哈希"
    assert_trace_fields(mianyi_job, "manual_paste(面议)")

    # ── 3) 领英用户导出（user_export CSV，单条）→ preview → import → get ──
    export_preview = server.preview_job_posting(EXPORT_SINGLE_CSV, "linkedin", "user_export")
    assert export_preview.get("status") == "ok", f"user_export preview 未成功：{export_preview}"
    export_job = export_preview["job"]
    assert export_job["source"] == "linkedin", f"source={export_job.get('source')}"
    assert export_job["capture_mode"] == "user_export", f"capture_mode={export_job.get('capture_mode')}"
    assert export_job["source_job_id"] == "3901234567", "导出 URL 解析出的平台岗位 id 必须保留"
    parse_iso(export_job["captured_at"])
    assert_trace_fields(export_job, "user_export")
    # user_export 载荷的未知薪资不写 salary_min/salary_max 键（构造默认 None、读回保持缺键），不估算
    assert "salary_min" not in export_job and "salary_max" not in export_job, \
        f"user_export 未知薪资不应写 salary_min/salary_max 键：{sorted(export_job)}"
    assert export_job["company_anchor"] == "unresolved", "导出只有品牌名时主体锚 unresolved"
    export_imported = server.import_job_posting(export_preview["draft_id"], confirm=True)
    assert export_imported.get("status") == "ok", f"导出 import 未成功：{export_imported}"
    assert export_imported.get("job_id") == export_job["raw_hash"], "导出导入 job_id 由 raw_hash 派生"
    export_model = M.JobPosting(**{**export_job, "job_id": export_imported["job_id"]})
    assert export_model.salary_min is None and export_model.salary_max is None, \
        "JobPosting 构造默认把未知薪资置 None（不估算）"
    export_got = server.get_job_posting(export_imported["job_id"])
    assert export_got.get("status") == "ok" and export_got["job"] == export_job, "导出落库读回应一致"
    assert export_got["job"]["source_job_id"] == "3901234567", "读回后平台 source_job_id 仍在"
    for label, payload in (("import", export_imported.get("job") or {}),
                           ("get", export_got.get("job") or {})):
        assert "salary_min" not in payload and "salary_max" not in payload, \
            f"user_export {label} 读回应保持 salary_min/salary_max 缺键：{sorted(payload)}"

    # ── 4) 批量导出仍拒绝（preview 一次只解析一条，不造岗位） ──
    batch_csv = (work / LINKEDIN_BATCH_FIXTURE).read_text(encoding="utf-8")
    batch = server.preview_job_posting(batch_csv, "linkedin", "user_export")
    assert batch.get("status") == "rejected" and batch.get("code") == "single_job_only", \
        f"批量导出应拒绝 single_job_only：{batch}"
    assert_no_job(batch, "批量导出 preview")

    # ── 5) 字面 JSON 导出未接 preview_job_posting：如实拒绝，不伪造支持 ──
    json_export = json.dumps({
        "title": "Backend",
        "company": "Acme",
        "url": "https://www.linkedin.com/jobs/view/3901234567",
    }, ensure_ascii=False)
    json_out = server.preview_job_posting(json_export, "linkedin", "user_export")
    assert json_out.get("status") == "rejected" and json_out.get("code") == "invalid_payload", \
        f"字面 JSON 导出未接 user_export 解析，应如实拒绝 invalid_payload：{json_out}"
    assert_no_job(json_out, "JSON 导出 preview")

    observations = {
        "manual_paste": {
            "fixture": BOSS_PAGE_FIXTURE,
            "input_sha256": sha256_text(text),
            "preview": preview,
            "import": imported,
            "import_again": {"status": again.get("status"), "job_id": again.get("job_id")},
            "get": got,
        },
        "salary_unknown": {
            "fixture": BOSS_PASTE_FIXTURE,
            "input_sha256": sha256_text(paste_text),
            "job": mianyi_job,
        },
        "user_export": {
            "rows": 1,
            "input_sha256": sha256_text(EXPORT_SINGLE_CSV),
            "preview": export_preview,
            "import": export_imported,
            "get": export_got,
        },
        "batch_export_rejected": batch,
        "json_export_unsupported": json_out,
    }
    summary = (
        "preview/import 归一化 JobPosting：manual_paste job_id=raw_hash/captured_at 在、"
        "公司锚 unresolved、薪资显式 null；user_export source_job_id=3901234567、未知薪资缺键；"
        "批量导出拒绝不造岗位；字面 JSON 导出被拒 invalid_payload（仅接 CSV）"
    )
    return summary, observations


def run_scenario_2(repo: Path, workdir: str) -> tuple[str, dict]:
    """acc-a-import-2：无凭据/无端点/不合规访问模式 → 结构化错误，不伪造岗位。"""
    from fd_recruitment_mcp import server
    from fd_recruitment_mcp import sources as S
    from fd_recruitment_mcp import store

    db_path = str(Path(workdir) / "acc2.db")
    os.environ["FD_RECRUITMENT_DB"] = db_path

    # 1) 官方 API（无凭据 / 协议禁止）
    linkedin_api = S.official_api_stub("linkedin")
    assert linkedin_api["status"] == "degraded" and linkedin_api["code"] == "auth_required", \
        f"领英官方 API 无凭据应 auth_required：{linkedin_api}"
    assert_no_job(linkedin_api, "linkedin official_api_stub")

    boss_api = S.official_api_stub("boss")
    assert boss_api["status"] == "rejected" and boss_api["code"] == "unlawful_access_mode", \
        f"BOSS 官方 API 应 unlawful_access_mode：{boss_api}"
    assert_no_job(boss_api, "boss official_api_stub")

    # 2) 不合规访问模式（代登录 / 代爬 / 批量）
    unlawful = {mode: S.reject_unlawful(mode) for mode in ("scrape", "login", "batch")}
    for mode, out in unlawful.items():
        assert out and out.get("status") == "rejected" and out.get("code") == "unlawful_access_mode", \
            f"reject_unlawful({mode}) 应 unlawful_access_mode：{out}"
        assert_no_job(out, f"reject_unlawful({mode})")

    # 3) 本地只读桥：端点不可达 → local_tool_unreachable，不产出岗位
    token = write_token_file(workdir)
    unreachable = "http://127.0.0.1:1/mcp"
    local_mcp = S.linkedin_local_mcp(unreachable, token, timeout=0.2)
    assert local_mcp["status"] == "degraded" and local_mcp["code"] == "local_tool_unreachable", \
        f"本地 MCP 不可达应 local_tool_unreachable：{local_mcp}"
    assert_no_job(local_mcp, "linkedin_local_mcp(unreachable)")

    local_mcp_jobs = S.linkedin_local_mcp_jobs(unreachable, token, "1.2.3", timeout=0.2)
    assert local_mcp_jobs["status"] == "degraded" and local_mcp_jobs["code"] == "local_tool_unreachable", \
        f"本地 MCP jobs 不可达应 local_tool_unreachable：{local_mcp_jobs}"
    assert "jobs" not in local_mcp_jobs, f"降级回包不得带 jobs：{local_mcp_jobs}"

    # 4) 经 preview 入口请求未接线模式 → 结构化拒绝，无 draft/job
    text = (repo / BOSS_PAGE_FIXTURE).read_text(encoding="utf-8")
    preview_rejected = {}
    for mode in ("official_api", "local_mcp"):
        out = server.preview_job_posting(text, "linkedin", mode)
        assert out.get("status") == "rejected" and out.get("code") == "invalid_payload", \
            f"preview {mode} 应结构化拒绝：{out}"
        assert_no_job(out, f"preview_job_posting(linkedin, {mode})")
        preview_rejected[mode] = out

    # 5) 所有失败尝试后库里不得有伪造岗位或草稿
    conn = store.connect(db_path)
    try:
        job_rows = conn.execute("SELECT COUNT(*) FROM job_postings").fetchone()[0]
        draft_rows = conn.execute("SELECT COUNT(*) FROM import_drafts").fetchone()[0]
    finally:
        conn.close()
    assert job_rows == 0, f"自动抓取失败后不得写入岗位行（实际 {job_rows}）"
    assert draft_rows == 0, f"失败尝试不得留下草稿（实际 {draft_rows}）"

    # 6) 来源注册表只返回来源元信息，不返回伪造岗位
    sources = server.list_recruitment_sources()
    assert sources.get("status") == "ok" and len(sources.get("sources") or []) == 7, \
        f"来源注册表异常：{sources}"
    assert "jobs" not in sources and "job" not in sources, "来源注册表不得夹带伪造岗位"

    observations = {
        "linkedin_official_api": linkedin_api,
        "boss_official_api": boss_api,
        "reject_unlawful": unlawful,
        "local_mcp_unreachable": local_mcp,
        "local_mcp_jobs_unreachable": local_mcp_jobs,
        "preview_unsupported_modes": preview_rejected,
        "job_rows_after_error_attempts": job_rows,
        "draft_rows_after_error_attempts": draft_rows,
        "sources_registry": {
            "status": sources.get("status"),
            "source_count": len(sources.get("sources") or []),
            "has_jobs_key": "jobs" in sources,
        },
    }
    summary = (
        "无凭据→auth_required；BOSS 协议禁止/代爬代登录批量→unlawful_access_mode；"
        "本地端点不可达→local_tool_unreachable；preview 非法模式 rejected；库内 0 岗位 0 草稿"
    )
    return summary, observations


def git_value(repo: Path, args: list[str]) -> str | None:
    try:
        out = subprocess.run(["git", "-C", str(repo), *args], capture_output=True, text=True, timeout=20)
    except Exception:
        return None
    if out.returncode != 0:
        return None
    return out.stdout.strip() or None


def file_hashes(repo: Path) -> dict[str, str]:
    files = [
        "fd_recruitment_mcp/server.py",
        "fd_recruitment_mcp/sources.py",
        "fd_recruitment_mcp/models.py",
        "fd_recruitment_mcp/compat_entry.py",
        "fd_recruitment_mcp/store.py",
        "tests/test_3_4_events.py",
        "tests/test_e2e.py",
        "tests/test_sources.py",
        "tests/test_lane_cf.py",
        "tests/test_career_compat_entry.py",
    ]
    out = {}
    for rel in files:
        p = repo / rel
        assert p.exists(), f"兄弟仓缺文件：{rel}"
        out[rel] = sha256_bytes(p.read_bytes())
    return out


def build_receipt(repo: Path, obs1: dict, obs2: dict, subject_commit: str | None,
                  subject_commit_date: str | None, captured_at: str) -> dict:
    commit = subject_commit or git_value(repo, ["rev-parse", "HEAD"])
    assert commit and len(commit) == 40, f"缺 fd-recruitment-mcp 提交号：{commit!r}"
    commit_date = subject_commit_date or git_value(repo, ["show", "-s", "--format=%ci", commit])
    return {
        "schema": RECEIPT_SCHEMA,
        "story": "us-a-import-jobposting",
        "date": RECEIPT_DATE,
        "captured_at": captured_at,
        "subject": {
            "repo": "fd-recruitment-mcp",
            "commit": commit,
            "commit_date": commit_date,
            "file_hashes": file_hashes(repo),
        },
        "scenarios": ["acc-a-import-1", "acc-a-import-2"],
        "field_mapping": {
            "source_id": "JobPosting.job_id（manual_paste 无平台真 id 时由 raw_hash 派生）/ JobPosting.source_job_id（user_export 从 URL 解析出的平台岗位 id）",
            "fetched_at": "JobPosting.captured_at（捕获时间；溯源另有 source / capture_mode / raw_hash）",
        },
        "acc_a_import_1": obs1,
        "acc_a_import_2": obs2,
        "honest_notes": [
            "蓝图场景文案 source_id + fetched_at 对应实现字段 job_id/source_job_id + captured_at（2026-12-12 产品侧裁决的归一化最小集：source / capture_mode / captured_at / raw_hash / job_id）。",
            "蓝图场景 Given『导出 JSON』在已接线实现中的形态是领英用户导出 Jobs.csv（capture_mode=user_export）；字面 JSON 导出文件未接 preview_job_posting（探针实传 JSON 得 rejected/invalid_payload，no rows parsed from user export），此处如实记漂移，不伪造支持。",
            "user_export 载荷的未知薪资不写 salary_min/salary_max 键（JobPosting 模型构造时默认 None，落库读回保持缺键）；manual_paste 显式写 null。判据按 null/缺键皆视为未知，不估算。",
            "本条证据跑的是兄弟仓 fd-recruitment-mcp@0b13d2d8 的 origin/main 导出副本（git archive），所有调用用临时 SQLite 库，无网络请求。",
        ],
    }


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--scenario", required=True, choices=["acc-a-import-1", "acc-a-import-2", "all"])
    ap.add_argument("--repo", required=True, help="fd-recruitment-mcp checkout/archive root")
    ap.add_argument("--subject-commit", default=None)
    ap.add_argument("--subject-commit-date", default=None)
    ap.add_argument("--capture-receipt", default=None)
    args = ap.parse_args()

    repo = Path(args.repo).resolve()
    if not (repo / "fd_recruitment_mcp" / "server.py").exists():
        print(f"usage error: not a fd-recruitment-mcp root: {repo}", file=sys.stderr)
        return 2
    sys.path.insert(0, str(repo))

    try:
        if args.scenario == "acc-a-import-1":
            workdir = tempfile.mkdtemp(prefix="rec-import-probe-1-")
            try:
                summary, _obs = run_scenario_1(repo, workdir)
            finally:
                shutil.rmtree(workdir, ignore_errors=True)
            print(f"pass us-a-import-jobposting.acc-a-import-1: {summary}")
            return 0
        if args.scenario == "acc-a-import-2":
            workdir = tempfile.mkdtemp(prefix="rec-import-probe-2-")
            try:
                summary, _obs = run_scenario_2(repo, workdir)
            finally:
                shutil.rmtree(workdir, ignore_errors=True)
            print(f"pass us-a-import-jobposting.acc-a-import-2: {summary}")
            return 0

        # all：两条场景各用临时库真跑，并（可选）采集带日期回执
        workdir1 = tempfile.mkdtemp(prefix="rec-import-probe-1-")
        workdir2 = tempfile.mkdtemp(prefix="rec-import-probe-2-")
        try:
            summary1, obs1 = run_scenario_1(repo, workdir1)
            summary2, obs2 = run_scenario_2(repo, workdir2)
        finally:
            shutil.rmtree(workdir1, ignore_errors=True)
            shutil.rmtree(workdir2, ignore_errors=True)
        if args.capture_receipt:
            captured_at = datetime.now(timezone.utc).astimezone().isoformat(timespec="seconds")
            receipt = build_receipt(repo, obs1, obs2, args.subject_commit,
                                    args.subject_commit_date, captured_at)
            out = Path(args.capture_receipt)
            out.parent.mkdir(parents=True, exist_ok=True)
            out.write_text(json.dumps(receipt, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
            print(f"receipt written: {out}")
        print(f"pass us-a-import-jobposting.acc-a-import-1: {summary1}")
        print(f"pass us-a-import-jobposting.acc-a-import-2: {summary2}")
        return 0
    except AssertionError as err:
        print(f"fail us-a-import-jobposting: {err}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())