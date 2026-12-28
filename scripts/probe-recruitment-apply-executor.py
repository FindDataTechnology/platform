#!/usr/bin/env python3
"""真跑探针：career us-a-apply-executor（本地执行器代跑投递）。

实现本体在兄弟仓：
- fd-recruitment-mcp（云端只存意图：配对设备、创建/确认意图、一次性确认令牌、claim 租约、结果落库）
- fd-recruitment-bridge（本机执行器：校验 device_id/confirmation_token/payload_hash、出站 claim 与结果回传、七键结果信封、禁传凭据/简历字段）

本探针只用临时 SQLite 库与本地 fixture，不发外网请求、不写兄弟仓；`--capture-receipt` 可复现回执。
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import shutil
import socket
import subprocess
import sys
import tempfile
from datetime import datetime, timedelta, timezone
from pathlib import Path
from types import SimpleNamespace
from typing import Any

SECRET = "probe-confirmation-secret-v1"
PEPPER = "probe-device-pepper-v1"
USER_ID = "u-apply-probe"
OTHER_DEVICE = "other-device-probe"
JOB_ID = "probe-job-1"
SOURCE_JOB_ID = "sec_probe_1"
RESUME_REF = "resume-main"
ANSWERS = {"why": "想聊聊这个岗位", "phone": "13800138000"}
JOB_ROW = {
    "job_id": JOB_ID,
    "source": "boss",
    "source_job_id": SOURCE_JOB_ID,
    "security_id": SOURCE_JOB_ID,
    "raw_hash": hashlib.sha256(b"probe-job-1").hexdigest(),
    "title": "后端工程师",
    "company_display_name": "探针公司",
    "created_at": "2026-12-28T00:00:00Z",
}

# 绝不允许出现在云端可见面/落库/上报面的原始敏感值（模拟 Cookie/密码/简历正文/答案原值）。
SECRET_MARKERS = [
    "PROBE_COOKIE_VALUE=1",
    "probe-password-123",
    "RAW_RESUME_CONTENT",
    "13800138000",
    "想聊聊这个岗位",
]

RESULT_KEYS = sorted([
    "outcome",
    "error_code",
    "evidence_hash",
    "source_tool",
    "source_tool_version",
    "executed_at",
    "lease_id",
])

# bridge 侧绝不应出现的入站监听构造（静态扫描）。
INBOUND_RE = re.compile(r"listen\(|\.bind\(|HTTPServer|socketserver|serve_forever|uvicorn|app\.run\(")

BRIDGE_FILES = [
    "fd_recruitment_bridge/runtime.py",
    "fd_recruitment_bridge/confirmation.py",
    "fd_recruitment_bridge/adapters.py",
    "fd_recruitment_bridge/cloud.py",
    "fd_recruitment_bridge/cli.py",
    "fd_recruitment_bridge/logging.py",
    "fixtures/boss_apply_success.json",
    "fixtures/boss_apply_unconfirmed.json",
]
MCP_FILES = [
    "fd_recruitment_mcp/server.py",
    "fd_recruitment_mcp/intents.py",
    "fd_recruitment_mcp/confirmation.py",
    "fd_recruitment_mcp/store.py",
    "fd_recruitment_mcp/models.py",
]


def fail(msg: str) -> None:
    print(f"probe fail: {msg}", file=sys.stderr)
    raise SystemExit(1)


def check(cond: bool, msg: str) -> None:
    if not cond:
        fail(msg)


def sha256_file(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def _git_exe() -> str:
    found = shutil.which("git")
    if found:
        return found
    for cand in ("/usr/bin/git", "/opt/homebrew/bin/git", "/usr/local/bin/git"):
        if Path(cand).is_file():
            return cand
    fail("找不到 git 可执行文件")


def git_out(repo: Path, *args: str) -> str:
    res = subprocess.run([_git_exe(), "-C", str(repo), *args], capture_output=True, text=True)
    if res.returncode != 0:
        fail(f"git {' '.join(args)} failed in {repo}: {res.stderr.strip()}")
    return res.stdout.strip()


def subject(repo: Path, name: str, files: list[str]) -> dict[str, Any]:
    check((repo / ".git").exists() or (repo.parent / ".git").exists(), f"{repo} 不是 git 仓库")
    hashes = {}
    for rel in files:
        p = repo / rel
        check(p.is_file(), f"缺文件 {p}")
        hashes[rel] = sha256_file(p)
    return {
        "repo": name,
        "commit": git_out(repo, "rev-parse", "HEAD"),
        "commit_date": git_out(repo, "log", "-1", "--format=%cI"),
        "worktree_clean": git_out(repo, "status", "--porcelain") == "",
        "file_hashes": hashes,
    }


def _set_env(db: str, data_dir: str) -> None:
    os.environ.pop("FD_RECRUITMENT_DEVICE_ID", None)
    os.environ.update({
        "FD_RECRUITMENT_DB": db,
        "FD_RECRUITMENT_CONFIRMATION_SECRET": SECRET,
        "FD_RECRUITMENT_DEVICE_PEPPER": PEPPER,
        "FD_RECRUITMENT_USER_ID": USER_ID,
        "FD_RECRUITMENT_WRITE_ENABLED": "1",
        "FD_RECRUITMENT_WRITE_BOSS": "1",
        "FD_RECRUITMENT_WRITE_LINKEDIN": "1",
        "FD_RECRUITMENT_DEVICE_ONLINE": "1",
        "FD_RECRUITMENT_DATA_DIR": data_dir,
        "PYTHONDONTWRITEBYTECODE": "1",
    })


def _load_modules(mcp_repo: Path, bridge_repo: Path):
    for p in (str(mcp_repo), str(bridge_repo)):
        if p not in sys.path:
            sys.path.insert(0, p)
    from fd_recruitment_mcp import server as M, intents as I, store, confirmation as MC
    from fd_recruitment_bridge import runtime, confirmation as BC
    from fd_recruitment_bridge.cloud import CloudClient
    return M, I, store, MC, runtime, BC, CloudClient


def _fresh(tmp_root: str, name: str, mods):
    M, I, store, MC, runtime, BC, CloudClient = mods
    td = tempfile.mkdtemp(prefix=f"{name}-", dir=tmp_root)
    db = os.path.join(td, "recruitment.db")
    _set_env(db, td)
    conn = store.connect(db)
    store.upsert_job(conn, JOB_ROW)
    code = store.create_pairing_code(conn, USER_ID)["code"]
    paired = store.pair_device(conn, code, USER_ID, PEPPER)
    check(paired.get("status") == "ok" and paired.get("device_id") and paired.get("token"),
          f"pair_device 失败：{paired}")
    ctx = M._ctx()
    check(ctx.get("device_id") == paired["device_id"] and ctx.get("device_online") is True,
          f"_ctx 未取到在线设备：{ctx}")
    return td, db, conn, paired, ctx


def _sqlite_text(db: str) -> str:
    import sqlite3
    conn = sqlite3.connect(db)
    try:
        tables = [r[0] for r in conn.execute(
            "SELECT name FROM sqlite_master WHERE type='table' ORDER BY name").fetchall()]
        chunks = []
        for t in tables:
            rows = conn.execute(f'SELECT * FROM "{t}"').fetchall()
            chunks.append(json.dumps(rows, ensure_ascii=False, default=str))
        return "\n".join(chunks)
    finally:
        conn.close()


def _contains_marker(text: str) -> bool:
    return any(m in text for m in SECRET_MARKERS)


def _fixture(bridge_repo: Path, name: str) -> str:
    return (bridge_repo / "fixtures" / name).read_text(encoding="utf-8")


def _status_envelope() -> str:
    return json.dumps({
        "ok": True, "schema_version": "1.0", "command": "status",
        "data": {}, "pagination": None, "error": None, "hints": [],
    }, ensure_ascii=False)


def _runner_factory(bridge_repo: Path, apply_fixture: str, calls: list[list[str]]):
    status_json = _status_envelope()
    apply_json = _fixture(bridge_repo, apply_fixture)

    def runner(argv, **kwargs):
        calls.append([str(a) for a in argv])
        if "status" in argv:
            return SimpleNamespace(stdout=status_json)
        if "apply" in argv:
            return SimpleNamespace(stdout=apply_json)
        raise AssertionError(f"unexpected boss subcommand argv={argv}")

    return runner


def _fake_transport(claim: dict, reports: list[dict], heartbeats: list[dict]):
    def transport(method, path, body, timeout):
        if method == "POST" and path == "/v1/bridge/intents/claim":
            return (200, claim)
        if path.endswith("/heartbeat"):
            heartbeats.append(dict(body or {}))
            return (200, {"status": "ok"})
        if path.endswith("/result"):
            reports.append(dict(body or {}))
            return (200, {"status": "ok"})
        return (404, None)
    return transport


def _run_once_no_inbound(CloudClient, claim: dict, device_id: str, boss_bin: str,
                         data_dir: str, runner, reports: list, heartbeats: list) -> dict:
    denied: list[str] = []

    def deny(name: str):
        def _raise(*args, **kwargs):
            denied.append(name)
            raise RuntimeError(f"inbound_socket_{name}")
        return _raise

    orig_bind, orig_listen = socket.socket.bind, socket.socket.listen
    socket.socket.bind, socket.socket.listen = deny("bind"), deny("listen")
    try:
        client = CloudClient("https://cloud.test", "probe-device-token",
                             transport=_fake_transport(claim, reports, heartbeats))
        rc = runtime_run_once(CloudClient, client, device_id, boss_bin, data_dir, runner)
    finally:
        socket.socket.bind, socket.socket.listen = orig_bind, orig_listen
    return {"exit_code": rc, "bind_calls": denied.count("bind"), "listen_calls": denied.count("listen")}


def runtime_run_once(CloudClient, client, device_id: str, boss_bin: str, data_dir: str, runner) -> int:
    import logging
    from fd_recruitment_bridge import runtime
    logger = logging.getLogger("fd_recruitment_bridge")
    for h in list(logger.handlers):
        logger.removeHandler(h)
        h.close()
    return runtime.run(
        client=client, device_id=device_id, once=True, cooldown=0,
        boss_bin=boss_bin, data_dir=data_dir, runner=runner,
        sleep=lambda _s: None, clock=lambda: 0.0,
    )


def _argv_shape(argv: list[str], data_dir: str, boss_bin: str) -> list[str]:
    out = []
    for a in argv:
        if a == data_dir:
            out.append("<data_dir>")
        elif a == boss_bin:
            out.append("<boss>")
        else:
            out.append(a)
    return out


def _confirmation_error(fn) -> str | None:
    try:
        fn()
        return None
    except Exception as e:  # noqa: BLE001 - 两类 ConfirmationError 同名字段 code
        return getattr(e, "code", None) or type(e).__name__


def scenario_acc_1(mods, bridge_repo: Path, paas_root: Path) -> dict[str, Any]:
    M, I, store, MC, runtime, BC, CloudClient = mods
    with tempfile.TemporaryDirectory(prefix="apply-exec-acc1-") as tmp_root:
        td, db, conn, paired, ctx = _fresh(tmp_root, "acc1", mods)
        device_id, device_token = paired["device_id"], paired["token"]

        # 设备凭证：只认 sha256(token+pepper)，错设备/不存在 refused；明文 token 不落库。
        verified = M.verify_device_token(device_token)
        device_verified = isinstance(verified, dict) and verified.get("device_id") == device_id \
            and verified.get("user_id") == USER_ID
        wrong_device_token_rejected = M.verify_device_token(device_token, OTHER_DEVICE) is None
        check(device_verified and wrong_device_token_rejected, "设备凭证校验不符")

        got = I.create(conn, JOB_ID, RESUME_REF, ANSWERS, ctx=ctx)
        check(got.get("status") == "ok" and got.get("state") == "awaiting_confirmation",
              f"create 失败：{got}")
        intent_id, payload_hash = got["intent_id"], got["payload_hash"]
        preview = got["preview"]
        check(sorted(preview.get("answers_fields") or []) == ["phone", "why"],
              f"preview.answers_fields 不符：{preview}")
        check(not _contains_marker(json.dumps(got, ensure_ascii=False)),
              "create 回包泄露原始答案/敏感值")

        conf = I.confirm(conn, intent_id, payload_hash, ctx=ctx, acknowledge_risk=True)
        check(conf.get("status") == "ok" and conf.get("state") == "queued"
              and conf.get("confirmation_token"), f"confirm 失败：{conf}")
        check(conf.get("token_expires_in_sec") == 300,
              f"确认令牌 TTL 应 300s：{conf.get('token_expires_in_sec')}")

        # 领取：绑定设备；别的设备领不到。
        claim = I.claim_next(conn, ctx={"user_id": USER_ID, "device_id": device_id})
        check(claim.get("status") == "ok", f"claim_next 失败：{claim}")
        claim_other = I.claim_next(conn, ctx={"user_id": USER_ID, "device_id": OTHER_DEVICE})
        check(claim_other.get("status") == "empty", f"其他设备竟能领取：{claim_other}")
        check(claim.get("device_id") == device_id, "claim envelope 的 device_id 不匹配")
        check(claim.get("security_id") == SOURCE_JOB_ID, f"claim security_id={claim.get('security_id')}")
        payload = claim.get("payload") or {}
        check(sorted(payload.keys()) == ["answers_hash", "job_id", "resume_ref_hash", "security_id", "source"],
              f"claim payload 键不符（不得含答案/简历原文）：{sorted(payload.keys())}")
        # claim/确认令牌用紧凑 JSON 规范化哈希（confirmation._payload_hash），与 create 回包的
        # 展示哈希（带空格）序列化口径不同；执行器校验的是 claim.payload_hash 与 payload 的绑定。
        compact_hash = MC._payload_hash(payload)
        check(claim.get("payload_hash") == compact_hash,
              f"claim payload_hash 与规范化 payload 哈希不一致：{claim.get('payload_hash')} vs {compact_hash}")
        create_payload_hash = got["payload_hash"]
        spaced_hash = hashlib.sha256(
            json.dumps(payload, sort_keys=True, ensure_ascii=False).encode("utf-8")
        ).hexdigest()
        create_differs_from_claim = create_payload_hash != claim.get("payload_hash")
        check(create_payload_hash == spaced_hash and create_differs_from_claim,
              "create/claim payload_hash 序列化口径边界不符："
              f"create={create_payload_hash} spaced={spaced_hash} claim={claim.get('payload_hash')}")

        # 一次性确认令牌：签名/声明校验 + 复用拒绝（云端与执行器同格式互验）。
        used_mcp = MC.InMemoryUsedStore()
        claims = MC.verify_token(SECRET, claim["confirmation_token"], payload, device_id, used_mcp)
        token_claims_ok = (
            claims.get("intent_id") == intent_id
            and claims.get("device_id") == device_id
            and claims.get("payload_hash") == claim.get("payload_hash")
            and bool(claims.get("jti")) and bool(claims.get("exp"))
        )
        check(token_claims_ok, f"确认令牌声明不符：{claims}")
        reuse_mcp = _confirmation_error(
            lambda: MC.verify_token(SECRET, claim["confirmation_token"], payload, device_id, used_mcp))
        check(reuse_mcp == "confirmation_reused", f"云端令牌复用未拒绝：{reuse_mcp}")

        used_bridge = BC.new_in_memory_used_store()
        cross = BC.verify_token(SECRET, claim["confirmation_token"], payload, device_id, used_bridge)
        check(cross.get("jti") == claims.get("jti"), "bridge verify_token 与云端 token 不互通")
        reuse_bridge = _confirmation_error(
            lambda: BC.verify_token(SECRET, claim["confirmation_token"], payload, device_id, used_bridge))
        check(reuse_bridge == "confirmation_reused", f"执行器侧令牌复用未拒绝：{reuse_bridge}")

        tampered = dict(payload)
        tampered["job_id"] = "other-job"
        tamper_code = _confirmation_error(
            lambda: MC.verify_token(SECRET, claim["confirmation_token"], tampered, device_id,
                                    MC.InMemoryUsedStore()))
        check(tamper_code == "confirmation_invalid", f"payload 变化未拒绝：{tamper_code}")

        # 执行器本地校验：device_id、一次性令牌存在、payload_hash、禁传凭据/简历字段。
        device_mismatch = runtime.validate_intent(claim, device_id=OTHER_DEVICE)
        missing_token_intent = {k: v for k, v in claim.items() if k != "confirmation_token"}
        missing_token = runtime.validate_intent(missing_token_intent, device_id=device_id)
        tampered_intent = dict(claim)
        tampered_intent["payload_hash"] = "0" * 64
        payload_mismatch = runtime.validate_intent(tampered_intent, device_id=device_id)
        check(device_mismatch == "device_mismatch", f"device_id 不匹配未拒绝：{device_mismatch}")
        check(missing_token == "confirmation_invalid", f"缺确认令牌未拒绝：{missing_token}")
        check(payload_mismatch == "confirmation_invalid", f"payload_hash 变化未拒绝：{payload_mismatch}")

        forbidden_cases = {
            "cookie": {**claim, "cookie": "PROBE_COOKIE_VALUE=1"},
            "password": {**claim, "password": "probe-password-123"},
            "resume_file": {**claim, "resume_file": "RAW_RESUME_CONTENT"},
            "resume_content": {**claim, "resume_content": "RAW_RESUME_CONTENT"},
            "payload_password": {**claim, "payload": {**payload, "password": "probe-password-123"}},
        }
        forbidden_results = {
            k: runtime.validate_intent(v, device_id=device_id) for k, v in forbidden_cases.items()
        }
        check(all(v == "forbidden_intake_field" for v in forbidden_results.values()),
              f"禁传字段未全部拒绝：{forbidden_results}")

        # 真跑执行器 run(once)：claim → status → apply → 七键结果回传；期间禁用 bind/listen（不开入站端口）。
        calls: list[list[str]] = []
        reports: list[dict] = []
        heartbeats: list[dict] = []
        runner = _runner_factory(bridge_repo, "boss_apply_success.json", calls)
        inbound = _run_once_no_inbound(
            CloudClient, claim, device_id, "boss", td, runner, reports, heartbeats)
        check(inbound["exit_code"] == 0, f"runtime.run 退出码 {inbound['exit_code']}")
        check(inbound["bind_calls"] == 0 and inbound["listen_calls"] == 0,
              f"执行器尝试开入站端口：{inbound}")
        check(len(reports) == 1, f"结果回传次数应 1：{len(reports)}")
        result = reports[0]
        check(sorted(result.keys()) == RESULT_KEYS and len(result) == 7,
              f"结果信封不是七键：{sorted(result.keys())}")
        check(result.get("outcome") == "submitted" and result.get("source_tool") == "boss",
              f"结果 outcome/source_tool 不符：{result}")
        check(result.get("lease_id") == claim.get("lease_id"), "结果 lease_id 与领取不一致")
        check(len(calls) == 2 and "status" in calls[0] and "apply" in calls[1]
              and SOURCE_JOB_ID in calls[1] and JOB_ID in calls[1],
              f"boss 调用序列不符：{calls}")
        check(not _contains_marker(json.dumps(result, ensure_ascii=False)),
              "七键结果信封夹带原始敏感值")
        check(not _contains_marker(json.dumps(reports, ensure_ascii=False)),
              "上报云端的结果夹带原始敏感值")

        # 执行结果落云端：outcome=submitted + 事件；
        start = I.start(conn, intent_id, ctx=ctx)
        check(start.get("status") == "ok", f"start 失败：{start}")
        fin = I.finish(conn, intent_id, "succeeded", ctx=ctx, result=result)
        check(fin.get("status") == "ok", f"finish 失败：{fin}")
        row = store.get_intent(conn, intent_id, USER_ID)
        check(row and row.get("state") == "succeeded" and row.get("outcome") == "submitted",
              f"云端终态不符：{row}")
        event_id = M._append_result_event(conn, row, result, "succeeded")
        check(bool(event_id), "结果事件未落库")
        events = store.list_events(conn, JOB_ID)
        check(len(events) == 1, f"事件条数应 1：{len(events)}")
        ev = events[0]
        check(ev.get("outcome") == "submitted" and ev.get("verification_required") == 0,
              f"结果事件不符：{ev}")

        # 不上传 Cookie/密码/简历/答案原值：云端可见面 + SQLite 全表 + 本地日志均无标记。
        cloud_visible = "\n".join([
            json.dumps(got, ensure_ascii=False),
            json.dumps(claim, ensure_ascii=False),
            json.dumps(reports, ensure_ascii=False),
            json.dumps({"event": event_id}, ensure_ascii=False),
        ])
        cloud_visible_clean = not _contains_marker(cloud_visible)
        db_text = _sqlite_text(db)
        db_clean = not _contains_marker(db_text)
        token_not_persisted = device_token not in db_text and claim["confirmation_token"] not in db_text
        log_path = Path(td) / "logs" / "bridge.log"
        log_text = log_path.read_text(encoding="utf-8") if log_path.exists() else ""
        log_clean = not _contains_marker(log_text)
        check(cloud_visible_clean and db_clean and token_not_persisted and log_clean,
              f"敏感值泄露 cloud={cloud_visible_clean} db={db_clean} "
              f"token_not_persisted={token_not_persisted} log={log_clean}")

        # 静态扫描 bridge 包：无入站监听构造。
        inbound_constructs = []
        for rel in BRIDGE_FILES:
            p = bridge_repo / rel
            if p.suffix != ".py":
                continue
            for lineno, line in enumerate(p.read_text(encoding="utf-8").splitlines(), 1):
                if INBOUND_RE.search(line):
                    inbound_constructs.append(f"{rel}:{lineno}")
        check(not inbound_constructs, f"bridge 包出现入站监听构造：{inbound_constructs}")

        return {
            "device_verification": {
                "device_token_verified": device_verified,
                "wrong_device_token_rejected": wrong_device_token_rejected,
                "device_bound_claim": claim.get("device_id") == device_id,
                "other_device_claim_empty": claim_other.get("status") == "empty",
                "device_token_not_persisted": token_not_persisted,
            },
            "confirmation_token": {
                "issued_device_bound": claims.get("device_id") == device_id,
                "payload_hash_bound": claims.get("payload_hash") == claim.get("payload_hash"),
                "intent_id_bound": claims.get("intent_id") == intent_id,
                "jti_present": bool(claims.get("jti")),
                "exp_present": bool(claims.get("exp")),
                "expires_in_sec": conf.get("token_expires_in_sec"),
                "mcp_reuse_rejected": reuse_mcp,
                "bridge_reuse_rejected": reuse_bridge,
                "payload_tamper_rejected": tamper_code,
                "executor_missing_token_rejected": missing_token,
                "executor_device_mismatch_rejected": device_mismatch,
                "executor_payload_mismatch_rejected": payload_mismatch,
            },
            "payload_hash_serialization": {
                "create_hash_equals_spaced_json": create_payload_hash == spaced_hash,
                "claim_hash_equals_compact_json": claim.get("payload_hash") == compact_hash,
                "create_differs_from_claim": create_differs_from_claim,
                "confirm_uses_create_hash": conf.get("status") == "ok",
                "token_bound_to_claim_hash": claims.get("payload_hash") == claim.get("payload_hash"),
            },
            "forbidden_intake_fields": forbidden_results,
            "no_inbound_port": {
                "socket_bind_calls": inbound["bind_calls"],
                "socket_listen_calls": inbound["listen_calls"],
                "static_listen_constructs": inbound_constructs,
            },
            "no_credential_or_resume_upload": {
                "cloud_visible_clean": cloud_visible_clean,
                "sqlite_clean": db_clean,
                "local_log_clean": log_clean,
                "preview_answers_fields_only": sorted(preview.get("answers_fields") or []),
            },
            "result_envelope": {
                "key_count": len(result),
                "keys": sorted(result.keys()),
                "outcome": result.get("outcome"),
                "source_tool": result.get("source_tool"),
                "lease_id_matches_claim": result.get("lease_id") == claim.get("lease_id"),
                "reports_uploaded": len(reports),
                "exit_code": inbound["exit_code"],
                "boss_argv_shape": [
                    _argv_shape(a, td, "boss") for a in calls
                ],
            },
            "cloud_landing": {
                "state": row.get("state"),
                "outcome": row.get("outcome"),
                "event_outcome": ev.get("outcome"),
                "event_verification_required": ev.get("verification_required"),
                "event_evidence_hash_matches": ev.get("evidence_hash") == row.get("evidence_hash"),
            },
            "states": ["awaiting_confirmation", "queued", "claimed", "running", "succeeded"],
        }


def scenario_acc_2(mods, bridge_repo: Path, paas_root: Path) -> dict[str, Any]:
    M, I, store, MC, runtime, BC, CloudClient = mods
    with tempfile.TemporaryDirectory(prefix="apply-exec-acc2-") as tmp_root:
        # ── 1) 意图未经人确认：不可领取、不可直接执行；缺确认令牌被拒并回报七键错误码 ──
        td1, db1, conn1, paired1, ctx1 = _fresh(tmp_root, "unconfirmed", mods)
        got1 = I.create(conn1, JOB_ID, RESUME_REF, ANSWERS, ctx=ctx1)
        check(got1.get("status") == "ok" and got1.get("state") == "awaiting_confirmation",
              f"create 失败：{got1}")
        iid1, ph1 = got1["intent_id"], got1["payload_hash"]
        claim_before = I.claim_next(conn1, ctx={"user_id": USER_ID, "device_id": paired1["device_id"]})
        check(claim_before.get("status") == "empty", f"未确认意图竟可领取：{claim_before}")
        direct_claim = I.claim(conn1, iid1, ctx=ctx1, lease_id="lease-direct")
        check(direct_claim.get("status") == "rejected"
              and direct_claim.get("code") == "invalid_transition",
              f"未确认意图直接 claim 未拒绝：{direct_claim}")
        no_ack = I.confirm(conn1, iid1, ph1, ctx=ctx1, acknowledge_risk=False)
        check(no_ack.get("status") == "rejected"
              and no_ack.get("code") == "risk_not_acknowledged",
              f"未勾选风险确认竟通过：{no_ack}")
        wrong_ph = I.confirm(conn1, iid1, "0" * 64, ctx=ctx1, acknowledge_risk=True)
        check(wrong_ph.get("status") == "rejected"
              and wrong_ph.get("code") == "confirmation_invalid",
              f"payload_hash 不符竟确认：{wrong_ph}")
        row1 = store.get_intent(conn1, iid1, USER_ID)
        check(row1.get("state") == "awaiting_confirmation",
              f"拒绝后状态应保持 awaiting_confirmation：{row1.get('state')}")

        payload1 = {
            "job_id": JOB_ID,
            "source": "boss",
            "resume_ref_hash": row1["resume_ref_hash"],
            "answers_hash": row1["answers_hash"],
            "security_id": SOURCE_JOB_ID,
        }
        missing_intent = {
            "intent_id": iid1,
            "device_id": paired1["device_id"],
            "source": "boss",
            "job_id": JOB_ID,
            "security_id": SOURCE_JOB_ID,
            "payload": payload1,
            "payload_hash": MC._payload_hash(payload1),
            "lease_id": "lease-missing-token",
        }
        calls_missing: list[list[str]] = []
        res_missing = runtime.execute_intent(
            missing_intent, device_id=paired1["device_id"],
            boss_bin="boss", data_dir=td1,
            runner=lambda argv, **kw: calls_missing.append(list(argv)))
        check(res_missing.get("outcome") == "failed"
              and res_missing.get("error_code") == "confirmation_invalid"
              and sorted(res_missing.keys()) == RESULT_KEYS
              and len(calls_missing) == 0,
              f"缺确认令牌执行未拒绝：{res_missing} calls={len(calls_missing)}")

        # ── 2) 令牌过期 / 签名篡改 / 设备不符 / 复用：production verify_token 拒绝码 ──
        td2, db2, conn2, paired2, ctx2 = _fresh(tmp_root, "expired", mods)
        got2 = I.create(conn2, JOB_ID, RESUME_REF, ANSWERS, ctx=ctx2)
        check(got2.get("status") == "ok", f"create 失败：{got2}")
        iid2, ph2 = got2["intent_id"], got2["payload_hash"]
        conf2 = I.confirm(conn2, iid2, ph2, ctx=ctx2, acknowledge_risk=True)
        check(conf2.get("status") == "ok", f"confirm 失败：{conf2}")
        claim2 = I.claim_next(conn2, ctx={"user_id": USER_ID, "device_id": paired2["device_id"]})
        check(claim2.get("status") == "ok", f"claim 失败：{claim2}")
        row2 = store.get_intent(conn2, iid2, USER_ID)
        payload2 = claim2["payload"]
        expired_token = MC.issue_token(
            SECRET, iid2, USER_ID, paired2["device_id"], "boss", JOB_ID,
            row2["resume_ref_hash"], row2["answers_hash"], payload2,
            ttl=-1, jti="jti-probe-expired",
        )
        expired_mcp = _confirmation_error(
            lambda: MC.verify_token(SECRET, expired_token, payload2, paired2["device_id"],
                                    MC.InMemoryUsedStore()))
        expired_bridge = _confirmation_error(
            lambda: BC.verify_token(SECRET, expired_token, payload2, paired2["device_id"],
                                    BC.new_in_memory_used_store()))
        check(expired_mcp == "confirmation_expired" and expired_bridge == "confirmation_expired",
              f"过期令牌未拒绝：mcp={expired_mcp} bridge={expired_bridge}")

        wrong_device_code = _confirmation_error(
            lambda: BC.verify_token(SECRET, claim2["confirmation_token"], payload2, OTHER_DEVICE,
                                    BC.new_in_memory_used_store()))
        tampered_code = _confirmation_error(
            lambda: BC.verify_token(SECRET, claim2["confirmation_token"],
                                    {**payload2, "job_id": "other-job"}, paired2["device_id"],
                                    BC.new_in_memory_used_store()))
        used_bridge2 = BC.new_in_memory_used_store()
        BC.verify_token(SECRET, claim2["confirmation_token"], payload2, paired2["device_id"],
                        used_bridge2)
        reused_bridge = _confirmation_error(
            lambda: BC.verify_token(SECRET, claim2["confirmation_token"], payload2,
                                    paired2["device_id"], used_bridge2))
        check(wrong_device_code == "confirmation_invalid"
              and tampered_code == "confirmation_invalid"
              and reused_bridge == "confirmation_reused",
              f"令牌负例不符：wrong_device={wrong_device_code} tamper={tampered_code} reuse={reused_bridge}")

        runtime_src = (bridge_repo / "fd_recruitment_bridge" / "runtime.py").read_text(encoding="utf-8")
        runtime_calls_verify_token = "verify_token" in runtime_src

        # ── 3) unknown：需要人工核对，不自动重试（单次 apply / 单次回传 / 终态 / 重建立即拒） ──
        td3, db3, conn3, paired3, ctx3 = _fresh(tmp_root, "unknown", mods)
        got3 = I.create(conn3, JOB_ID, RESUME_REF, ANSWERS, ctx=ctx3)
        check(got3.get("status") == "ok", f"create 失败：{got3}")
        iid3, ph3 = got3["intent_id"], got3["payload_hash"]
        check(I.confirm(conn3, iid3, ph3, ctx=ctx3, acknowledge_risk=True).get("status") == "ok",
              "confirm 失败")
        claim3 = I.claim_next(conn3, ctx={"user_id": USER_ID, "device_id": paired3["device_id"]})
        check(claim3.get("status") == "ok", f"claim 失败：{claim3}")

        calls3: list[list[str]] = []
        reports3: list[dict] = []
        heartbeats3: list[dict] = []
        runner3 = _runner_factory(bridge_repo, "boss_apply_unconfirmed.json", calls3)
        import logging
        lg3 = logging.getLogger("fd_recruitment_bridge")
        for h in list(lg3.handlers):
            lg3.removeHandler(h)
            h.close()
        rc3 = runtime.run(
            client=CloudClient("https://cloud.test", "probe-device-token",
                               transport=_fake_transport(claim3, reports3, heartbeats3)),
            device_id=paired3["device_id"], once=True, cooldown=0,
            boss_bin="boss", data_dir=td3, runner=runner3,
            sleep=lambda _s: None, clock=lambda: 0.0,
        )
        check(rc3 == 0 and len(reports3) == 1,
              f"unknown drill 运行异常 rc={rc3} reports={len(reports3)}")
        result3 = reports3[0]
        apply_calls = [c for c in calls3 if "apply" in c]
        check(len(apply_calls) == 1,
              f"unknown 时 apply 调用次数应 1（不自动重试）：{len(apply_calls)}")
        check(result3.get("outcome") == "unknown"
              and result3.get("error_code") == "ACTION_UNCONFIRMED"
              and sorted(result3.keys()) == RESULT_KEYS,
              f"unknown 七键结果不符：{result3}")

        check(I.start(conn3, iid3, ctx=ctx3).get("status") == "ok", "start 失败")
        fin3 = I.finish(conn3, iid3, "unknown", ctx=ctx3, result=result3)
        check(fin3.get("status") == "ok", f"unknown finish 失败：{fin3}")
        row3 = store.get_intent(conn3, iid3, USER_ID)
        check(row3.get("state") == "unknown" and row3.get("outcome") == "unknown"
              and row3.get("error_code") == "ACTION_UNCONFIRMED",
              f"云端 unknown 终态不符：{row3}")
        M._append_result_event(conn3, row3, result3, "unknown")
        ev3 = store.list_events(conn3, JOB_ID)[0]
        check(ev3.get("verification_required") == 1 and ev3.get("outcome") == "unknown",
              f"unknown 事件应要求人工核对：{ev3}")
        claim_after = I.claim_next(conn3, ctx={"user_id": USER_ID, "device_id": paired3["device_id"]})
        check(claim_after.get("status") == "empty", f"unknown 后仍可领取：{claim_after}")
        requeued = I.expire_leases(conn3)
        check(requeued == [], f"unknown 终态不应被租约过期重排：{requeued}")
        finish_again = I.finish(conn3, iid3, "unknown", ctx=ctx3, result=result3)
        check(finish_again.get("status") == "rejected"
              and finish_again.get("code") == "invalid_transition",
              f"unknown 终态重复回传未拒绝：{finish_again}")
        recreate = I.create(conn3, JOB_ID, RESUME_REF, ANSWERS, ctx=ctx3)
        check(recreate.get("status") == "rejected"
              and recreate.get("code") == "duplicate_intent",
              f"unknown 后同岗位重建未拒绝：{recreate}")
        rs_unknown = M._result_state("unknown")
        rs_unknown_str = M._result_state("mystery-outcome")
        check(rs_unknown == "unknown" and rs_unknown_str == "unknown",
              f"_result_state unknown 兜底不符：{rs_unknown}/{rs_unknown_str}")

        gate = (paas_root / "web" / "src" / "lib" / "recruitmentGate.ts").read_text(encoding="utf-8")
        page_unknown_copy = "结果未知，请到 BOSS/领英核对" in gate
        page_auto_retry_false = bool(re.search(r"autoRetry:\s*false", gate))
        page_unknown_no_resend = "系统不会自动重发" in gate
        check(page_unknown_copy and page_auto_retry_false and page_unknown_no_resend,
              "recruitmentGate.ts unknown 人工核对/不自动重发口径不符")

        return {
            "unconfirmed": {
                "state_after_create": got1.get("state"),
                "claim_next_before_confirm": claim_before.get("status"),
                "direct_claim_code": direct_claim.get("code"),
                "confirm_without_risk_ack": no_ack.get("code"),
                "confirm_wrong_payload_hash": wrong_ph.get("code"),
                "state_stays_awaiting_confirmation": row1.get("state") == "awaiting_confirmation",
                "execute_missing_token": {
                    "outcome": res_missing.get("outcome"),
                    "error_code": res_missing.get("error_code"),
                    "missing_field": "confirmation_token",
                    "key_count": len(res_missing),
                    "runner_calls": len(calls_missing),
                },
            },
            "expired_token": {
                "mcp_verify_code": expired_mcp,
                "bridge_verify_code": expired_bridge,
                "tampered_payload_code": tampered_code,
                "wrong_device_code": wrong_device_code,
                "reused_token_code": reused_bridge,
                "executor_runtime_calls_verify_token": runtime_calls_verify_token,
            },
            "unknown": {
                "exit_code": rc3,
                "apply_calls": len(apply_calls),
                "reports_uploaded": len(reports3),
                "result_key_count": len(result3),
                "result_outcome": result3.get("outcome"),
                "result_error_code": result3.get("error_code"),
                "cloud_state": row3.get("state"),
                "cloud_outcome": row3.get("outcome"),
                "cloud_error_code": row3.get("error_code"),
                "event_verification_required": ev3.get("verification_required"),
                "claim_after_unknown": claim_after.get("status"),
                "lease_expire_requeued": len(requeued),
                "finish_again_code": finish_again.get("code"),
                "recreate_same_job_code": recreate.get("code"),
                "result_state_unknown": rs_unknown,
                "result_state_unknown_string": rs_unknown_str,
                "page_unknown_copy": page_unknown_copy,
                "page_auto_retry_false": page_auto_retry_false,
                "page_unknown_no_resend": page_unknown_no_resend,
            },
        }


def build_receipt(mcp_repo: Path, bridge_repo: Path, paas_root: Path,
                  acc1: dict, acc2: dict) -> dict[str, Any]:
    tz = timezone(timedelta(hours=8))
    now = datetime.now(tz)
    today = now.strftime("%Y-%m-%d")
    receipt = {
        "schema": "career-apply-executor-receipt/v1",
        "story": "us-a-apply-executor",
        "date": today,
        "captured_at": now.isoformat(timespec="seconds"),
        "subjects": {
            "fd-recruitment-mcp": subject(mcp_repo, "fd-recruitment-mcp", MCP_FILES),
            "fd-recruitment-bridge": subject(bridge_repo, "fd-recruitment-bridge", BRIDGE_FILES),
        },
        "scenarios": ["acc-a-apply-1", "acc-a-apply-2"],
        "acc_a_apply_1": acc1,
        "acc_a_apply_2": acc2,
        "honest_boundaries": [
            "蓝图场景写「执行器领取并执行校验 device_id 与一次性令牌」：fd-recruitment-bridge 与 fd-recruitment-mcp 的 confirmation.verify_token 均实现签名/过期/jti 一次性校验（回执实测 confirmation_expired / confirmation_reused / confirmation_invalid）；但 bridge runtime.validate_intent 目前只校验 device_id、confirmation_token 存在与 payload_hash 一致，尚未在 execute_intent 中接线 verify_token（设计 D5 遗留），回执 executor_runtime_calls_verify_token 如实记录该边界。",
            "蓝图场景写「拒绝并回报缺失项」：实现为七键结果信封的 error_code=confirmation_invalid（缺 confirmation_token / payload_hash 不符）、device_mismatch（device_id 不符）、forbidden_intake_field（禁传 Cookie/密码/简历字段），没有独立 missing[] 字段。",
            "intents.create 回包的 payload_hash 使用带空格 JSON（intents._hash），claim/确认令牌使用紧凑 JSON 规范化哈希（confirmation._payload_hash），同一 payload 两值不同（回执 payload_hash_serialization 如实记录）；确认页用 create 值、执行器校验 claim 值与令牌声明一致，两端各自闭环，本 change 不改兄弟仓实现。",
            "unknown 要求人工核对且不自动重试：云端 unknown 终态 + 事件 verification_required=1 + 同岗位重建立即 duplicate_intent + 租约过期不重排；页面 recruitmentGate.ts 的 unknown 文案指向 BOSS/领英核对且 autoRetry=false。",
        ],
    }
    return receipt


def print_summary(scenario: str, result: dict[str, Any]) -> None:
    if scenario == "acc-a-apply-1":
        r = result
        print(
            "apply-executor probe ok: acc-a-apply-1 "
            f"device_bound={r['device_verification']['device_bound_claim']} "
            f"token_reuse={r['confirmation_token']['mcp_reuse_rejected']} "
            f"inbound_bind={r['no_inbound_port']['socket_bind_calls']} "
            f"inbound_listen={r['no_inbound_port']['socket_listen_calls']} "
            f"leak={not r['no_credential_or_resume_upload']['cloud_visible_clean']} "
            f"result_keys={r['result_envelope']['key_count']} "
            f"outcome={r['result_envelope']['outcome']} "
            f"cloud_state={r['cloud_landing']['state']}"
        )
    elif scenario == "acc-a-apply-2":
        r = result
        print(
            "apply-executor probe ok: acc-a-apply-2 "
            f"unconfirmed_claim={r['unconfirmed']['claim_next_before_confirm']} "
            f"missing_token={r['unconfirmed']['execute_missing_token']['error_code']} "
            f"expired={r['expired_token']['bridge_verify_code']} "
            f"reuse={r['expired_token']['reused_token_code']} "
            f"unknown={r['unknown']['result_outcome']}/{r['unknown']['result_error_code']} "
            f"apply_calls={r['unknown']['apply_calls']} "
            f"recreate={r['unknown']['recreate_same_job_code']}"
        )
    else:
        print(json.dumps(result, ensure_ascii=False))


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--scenario", choices=["acc-a-apply-1", "acc-a-apply-2", "all"], default="all")
    ap.add_argument("--mcp-repo", default=os.environ.get(
        "FD_RECRUITMENT_MCP_ROOT", str(Path.home() / "finddata" / "fd-recruitment-mcp")))
    ap.add_argument("--bridge-repo", default=os.environ.get(
        "FD_RECRUITMENT_BRIDGE_ROOT", str(Path.home() / "finddata" / "fd-recruitment-bridge")))
    ap.add_argument("--capture-receipt", default=None)
    args = ap.parse_args()

    mcp_repo = Path(args.mcp_repo).expanduser().resolve()
    bridge_repo = Path(args.bridge_repo).expanduser().resolve()
    paas_root = Path(__file__).resolve().parents[1]
    check((mcp_repo / "fd_recruitment_mcp" / "server.py").is_file(),
          f"fd-recruitment-mcp 仓库不完整：{mcp_repo}")
    check((bridge_repo / "fd_recruitment_bridge" / "runtime.py").is_file(),
          f"fd-recruitment-bridge 仓库不完整：{bridge_repo}")
    mods = _load_modules(mcp_repo, bridge_repo)

    results: dict[str, Any] = {}
    if args.scenario in ("acc-a-apply-1", "all"):
        results["acc-a-apply-1"] = scenario_acc_1(mods, bridge_repo, paas_root)
        print_summary("acc-a-apply-1", results["acc-a-apply-1"])
    if args.scenario in ("acc-a-apply-2", "all"):
        results["acc-a-apply-2"] = scenario_acc_2(mods, bridge_repo, paas_root)
        print_summary("acc-a-apply-2", results["acc-a-apply-2"])

    if args.capture_receipt:
        check(args.scenario == "all", "--capture-receipt 需要 --scenario all")
        receipt = build_receipt(mcp_repo, bridge_repo, paas_root,
                                results["acc-a-apply-1"], results["acc-a-apply-2"])
        out_path = Path(args.capture_receipt)
        out_path.parent.mkdir(parents=True, exist_ok=True)
        out_path.write_text(json.dumps(receipt, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        print(f"receipt written: {out_path}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())