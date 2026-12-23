#!/usr/bin/env python3
"""
量化产物准入闸：`fd-lex-bundle-builder` 的构建器集成点（task 1.1「未审不出货」）。

用法:
    quantization_gate.py <quantization-manifest.json> <change_root> [--require-artifacts] [--json]
退出码:
    0 = 准入通过，可入包
    1 = 拒绝入包，逐项指名 code + detail（构建器据此报错）

与 `offline-deliverables/1.1-quantization/quantization-design.md` §2 设计骨架的差异（均为
真实缺陷修正，不是风格偏好）：

1. 判定来源改为**结构化 gate-verdict 块**，不再对报告正文做「未过 / 未通过 / 未审」子串嗅探。
   子串嗅探是双向错的：一份「除 X 之外均通过，X 未过已修复」的报告会被判红；一份根本没写
   判定的报告会被判绿。结构化块由审计方填写，缺失时 fail-closed。
2. `verified: "true"`（字符串）不再被当作通过——必须是 JSON `true`。设计骨架用
   `if not self._get_nested(...)` 判断，`false`、`0`、`""`、`"false"` 的语义是混的。
3. 每条失败项都带稳定 code（`LINEAGE_VERDICT_NOT_PASS` 等），构建器与 CI 可指名到项，
   而不是只给一句「missing」。
4. 产物路径检查是可选的（`--require-artifacts`）：构建机验实物，评审机只验 metadata。
5. 判定输入改为**入库台账 `notes/*-verdict.md` 优先、本地报告 `reports/*.md` 回退**。
   `reports/` 在本仓被 `.gitignore` 忽略（结项报告产物），干净 worktree / CI 里根本不存在；
   若闸只读 reports/，则「lineage 通过」这一状态在 CI 上永远无法表达（永远 fail-closed 到
   「报告缺失」），判据在真实构建面触发不了。人类可读复核报告仍留在 reports/，不入库。
6. 必填字段按类型校验：路径 / 模型标识必须是**非空字符串**，非字符串（数字 / 列表 / 对象）
   报 `QUANT_FIELD_INVALID`，不再只查 `is None / == ""`。旧口径下
   `{"awq": {"path": 12345}, "adapter_path": {...}}` 配 lineage/ab 双 pass 会返回
   `passed: true`——`--require-artifacts` 的 isinstance 判断把非字符串路径静默跳过，
   等于 manifest 校验没生效（与 3.1 `validate-manifest.py` 修过的 digest 静默放行同类）。
7. `pass` 判定必须附非空 `reviewed_at`，且审计时间随 gate 结果回传
   （`lineage_reviewed_at` / `ab_eval_reviewed_at`）：否则「按哪天的口径放行」不可追踪。
   缺 reviewed_at 报 `*_REVIEWED_AT_MISSING`，不默认今天。
8. **A/B pass 必须指向证据文件**：块内 `evidence_ref` 须带 path + sha256 + measured_at，
   文件可读且 sha256 一致、measured_at 与 reviewed_at 相符；否则报
   `AB_EVAL_EVIDENCE_*`。旧口径不查证据：只含自报分数、GPU/数据集全是 NOT_MEASURED 的
   报告也能产 pass 块被接受（实测）。lineage pass 不要求（其证据是审计台账本身）。
9. manifest 读取的非 `FileNotFoundError` IO 错误（目录 / 权限 / 非 UTF-8）折叠为
   `QUANT_MANIFEST_UNPARSEABLE`，不把 Python 栈抛给构建器——每个失败项都要有稳定 code。
8. manifest 读取的非 `FileNotFoundError` IO 错误（目录 / 权限 / 非 UTF-8）折叠为
   `QUANT_MANIFEST_UNPARSEABLE`，不把 Python 栈抛给构建器——每个失败项都要有稳定 code。

gate-verdict 块格式（台账/报告内任一位置，多次出现取**最后**一条，便于追加更新）:

    <!-- gate-verdict: {"lineage_verdict": "fail", "ab_eval_verdict": "not_measured",
                        "reviewed_at": "2026-12-06", "scope": "judge_c,drafter_a"} -->

`lineage_verdict` / `ab_eval_verdict` 取值仅 `pass` / `fail` / `not_measured`。

A/B 评测（`ab_eval_verdict=pass`）额外要求 `evidence_ref`：

    "evidence_ref": {"path": "scores.json", "sha256": "<64 hex>", "measured_at": "<ISO8601>"}
"""
from __future__ import annotations

import argparse
import datetime as _dt
import hashlib
import json
import re
import sys
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence, Tuple

VERDICT_BLOCK_RE = re.compile(r"<!--\s*gate-verdict:\s*(\{.*?\})\s*-->", re.DOTALL)
ALLOWED_VERDICTS = ("pass", "fail", "not_measured")
VERDICT_KEYS = ("lineage_verdict", "ab_eval_verdict")

# 决策台账：随仓入库，干净检出 / CI 也读得到（判定输入的第一来源）。
LINEAGE_LEDGER = "notes/0.1-lineage-gate-verdict.md"
AB_EVAL_LEDGER = "notes/1.2-model-ab-eval-verdict.md"
# 人类可读证据报告：本地产物，`.gitignore` 忽略 reports/，不入库；台账缺失时回退读它。
LINEAGE_REPORT = "reports/0.1-lineage-gate-review.md"
AB_EVAL_REPORT = "reports/1.2-model-ab-eval.md"
LINEAGE_SOURCES: Tuple[str, ...] = (LINEAGE_LEDGER, LINEAGE_REPORT)
AB_EVAL_SOURCES: Tuple[str, ...] = (AB_EVAL_LEDGER, AB_EVAL_REPORT)

# quantization-manifest.json 必填字段（AWQ + GGUF 两条私有推理路径都要打通）。
# 路径 / 模型标识是字符串；`verified` 是布尔。两类必须分开校验——合成一个「truthy 即可」的
# 列表会让 `path: 12345`、`adapter_path: {...}` 这类垃圾值与真路径等价通过。
REQUIRED_QUANT_STRING_FIELDS = (
    "base_model",
    "adapter_path",
    "quantization.awq.path",
    "quantization.gguf.path",
)
REQUIRED_QUANT_BOOL_FIELDS = (
    "quantization.awq.verified",
    "quantization.gguf.verified",
)
REQUIRED_QUANT_FIELDS = REQUIRED_QUANT_STRING_FIELDS + REQUIRED_QUANT_BOOL_FIELDS  # 字段全集
REQUIRED_FORMATS = ("awq", "gguf")


class GateItem(Dict[str, str]):
    """一条失败项：{'code': ..., 'detail': ...}。"""


def item(code: str, detail: str) -> GateItem:
    return GateItem(code=code, detail=detail)


def parse_gate_verdict(text: str) -> Tuple[Optional[Dict[str, Any]], Optional[str]]:
    """解析报告内的 gate-verdict 块。

    返回 (verdict, problem)：
    - (dict, None)   解析成功，块内出现的 verdict 字段取值均合法
    - (None, reason) 缺失 / JSON 坏 / 取值非法；reason 直接进失败项 detail

    块里只需出现本报告自己那个字段（lineage 报告给 `lineage_verdict`，
    A/B 报告给 `ab_eval_verdict`），另一个字段可省；给了就一并校验。
    """
    matches = list(VERDICT_BLOCK_RE.finditer(text or ""))
    if not matches:
        # 台账追加纪律是 append-only：末尾若出现一个开了头却没收尾的 gate-verdict
        # 块（漏写 `-->`），旧口径直接跳过它、取到上一条 pass——一次敲错的撤销
        # 追加会静默恢复上一版判定。这里把它当解析失败（fail-closed）。
        if re.search(r"<!--\s*gate-verdict:", text or ""):
            return None, "gate-verdict 块未闭合（缺 `-->`），无法判定（fail-closed）"
        return None, "未找到 `<!-- gate-verdict: {...} -->` 块（fail-closed）"
    tail = (text or "")[matches[-1].end():]
    if re.search(r"<!--\s*gate-verdict:", tail):
        return None, "gate-verdict 块未闭合（缺 `-->`），无法判定（fail-closed）"
    raw = matches[-1].group(1)
    try:
        parsed = json.loads(raw)
    except json.JSONDecodeError as exc:
        return None, f"gate-verdict 块 JSON 解析失败: {exc}"
    if not isinstance(parsed, dict):
        return None, "gate-verdict 块必须是 JSON object"
    for key in VERDICT_KEYS:
        if key in parsed and parsed[key] not in ALLOWED_VERDICTS:
            return None, (
                f"gate-verdict.{key}={parsed[key]!r} 非法（允许 {list(ALLOWED_VERDICTS)}）"
            )
    return parsed, None


def get_nested(obj: Any, dotted: str) -> Any:
    """按 'a.b.c' 取值；任一层缺失返回 None。"""
    cur = obj
    for key in dotted.split("."):
        if not isinstance(cur, dict) or key not in cur:
            return None
        cur = cur[key]
    return cur


def _first_existing(change_root: Path, rel_paths: Sequence[str]) -> Optional[Path]:
    """按优先级返回第一个存在的文件；都不存在返回 None。

    stat 失败（权限 / ELOOP）的候选视为「存在但不可读」并返回它——交由调用方报
    `*_REPORT_UNREADABLE`。旧口径用 `is_file()`（吞 OSError）会把它当不存在，
    再回落到可能是旧 pass 块的 reports/ 报告。
    """
    for rel_path in rel_paths:
        candidate = change_root / rel_path
        try:
            if candidate.is_file():
                return candidate
        except OSError:
            return candidate
        try:
            candidate.stat()
        except FileNotFoundError:
            continue
        except OSError:
            return candidate  # 存在但 stat 不可读（如 ELOOP）
        # 存在但不是普通文件（如误 mkdir）：也不能回落旧报告，交给读文件处报 UNREADABLE
        if not candidate.is_file():
            return candidate
    return None


def _check_verdict(
    change_root: Path,
    rel_paths: Sequence[str],
    verdict_key: str,
    code_prefix: str,
) -> Tuple[List[GateItem], Optional[Dict[str, Any]]]:
    """按优先级取第一个存在的台账/报告，校验其 gate-verdict 块。

    台账（`notes/`，入库）优先于报告（`reports/`，本地证据）：决策必须随仓可读，
    否则干净检出 / CI 里永远判不出 pass 状态。
    """
    path = _first_existing(change_root, rel_paths)
    if path is None:
        return [
            item(f"{code_prefix}_REPORT_MISSING", "不存在: " + " 或 ".join(rel_paths))
        ], None
    rel_path = path.relative_to(change_root).as_posix()
    try:
        text = path.read_text(encoding="utf-8", errors="replace")
    except OSError as exc:
        # 权限 / ELOOP / 设备错误：旧口径抛栈，没有稳定 code（实测 PermissionError）。
        return [
            item(
                f"{code_prefix}_REPORT_UNREADABLE",
                f"{rel_path}: {type(exc).__name__}: {exc}",
            )
        ], None
    verdict, problem = parse_gate_verdict(text)
    if verdict is None:
        return [item(f"{code_prefix}_VERDICT_MISSING", f"{rel_path}: {problem}")], None
    if verdict_key not in verdict:
        return [
            item(f"{code_prefix}_VERDICT_MISSING", f"{rel_path}: gate-verdict 缺字段 '{verdict_key}'")
        ], None
    if verdict[verdict_key] != "pass":
        return [
            item(
                f"{code_prefix}_VERDICT_NOT_PASS",
                f"{rel_path}: {verdict_key}={verdict[verdict_key]!r}"
                f" (reviewed_at={verdict.get('reviewed_at', 'unknown')})",
            )
        ], verdict
    # pass 必须带审计时间：没有 reviewed_at 的 pass 块无法回答「按哪天的口径放行」，
    # 构建日志也留不下审计痕迹。缺失即红（fail-closed），不默认今天。
    reviewed_at = verdict.get("reviewed_at")
    if not isinstance(reviewed_at, str) or not reviewed_at.strip():
        return [
            item(
                f"{code_prefix}_REVIEWED_AT_MISSING",
                f"{rel_path}: {verdict_key}=pass 但 reviewed_at 缺失/非字符串"
                f"（{reviewed_at!r}），审计时间不可追踪",
            )
        ], verdict
    reviewed_problem = _future_date_problem(reviewed_at)
    if reviewed_problem:
        return [
            item(f"{code_prefix}_REVIEWED_AT_INVALID", f"{rel_path}: {reviewed_problem}")
        ], verdict
    return [], verdict


def _sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for block in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(block)
    return digest.hexdigest()


def _sha256_directory(root: Path) -> str:
    """目录摘要：sorted `sha256  relpath\\n` 聚合，与 2.1 权重 manifest 同口径。"""
    digest = hashlib.sha256()
    for path in sorted(root.rglob("*")):
        if path.is_file():
            rel = path.relative_to(root).as_posix()
            digest.update(f"{_sha256_file(path)}  {rel}\n".encode("utf-8"))
    return digest.hexdigest()


def _artifact_digest(path: Path) -> str:
    return _sha256_directory(path) if path.is_dir() else _sha256_file(path)


def _artifact_is_empty(path: Path) -> bool:
    if path.is_file():
        return path.stat().st_size == 0
    return not any(child.is_file() for child in path.rglob("*"))


def _resolve_evidence(change_root: Path, value: Any) -> Path:
    """evidence_ref.path 解析：相对路径按 change_root 解析，绝对路径直接用。"""
    raw = Path(str(value))
    return raw if raw.is_absolute() else change_root / raw


def _parse_iso_date(value: Any) -> Optional[_dt.date]:
    """台账 `reviewed_at` 解析：接受 `YYYY-MM-DD` 或完整 ISO 8601 时间戳。

    旧口径只查「非空字符串」：`reviewed_at: "not a date"` 也放行 pass 块，审计时间在
    构建日志里不可复核。返回 None = 无法解析。
    """
    if not isinstance(value, str) or not value.strip():
        return None
    text = value.strip().replace("Z", "+00:00")
    try:
        return _dt.datetime.fromisoformat(text).date()
    except ValueError:
        return None


def _future_date_problem(reviewed_at: Any) -> Optional[str]:
    """审计日期晚于今天 = 口径时间造假/时区错，pass 不成立（不设宽限）。"""
    parsed = _parse_iso_date(reviewed_at)
    if parsed is None:
        return f"reviewed_at={reviewed_at!r} 不是可解析的 ISO 8601 日期/时间"
    if parsed > _dt.datetime.now(_dt.timezone.utc).date():
        return f"reviewed_at={reviewed_at!r} 晚于当前日期，审计时间不可信"
    return None


def _check_ab_evidence(
    change_root: Path, verdict: Dict[str, Any], rel_path: str
) -> List[GateItem]:
    """A/B pass 必须指向可复核的测量证据：path + sha256 + measured_at。"""
    ref = verdict.get("evidence_ref")
    if not isinstance(ref, dict):
        return [
            item(
                "AB_EVAL_EVIDENCE_MISSING",
                f"{rel_path}: ab_eval_verdict=pass 但缺 evidence_ref（path+sha256+measured_at），"
                "无法证明评测真跑过",
            )
        ]
    problems: List[GateItem] = []
    raw_path = ref.get("path")
    if not isinstance(raw_path, str) or not raw_path.strip():
        problems.append(item("AB_EVAL_EVIDENCE_INVALID", f"evidence_ref.path 非空字符串: {raw_path!r}"))
    sha = ref.get("sha256")
    if not isinstance(sha, str) or not re.fullmatch(r"[a-f0-9]{64}", sha):
        problems.append(item("AB_EVAL_EVIDENCE_INVALID", f"evidence_ref.sha256 须 64 位小写 hex: {sha!r}"))
    measured_at = ref.get("measured_at")
    reviewed_at = verdict.get("reviewed_at")
    if not isinstance(measured_at, str) or not measured_at.strip():
        problems.append(item("AB_EVAL_EVIDENCE_INVALID", f"evidence_ref.measured_at 非空字符串: {measured_at!r}"))
    elif _parse_iso_date(measured_at) is None:
        problems.append(
            item("AB_EVAL_EVIDENCE_INVALID", f"evidence_ref.measured_at 不是 ISO 8601: {measured_at!r}")
        )
    elif _future_date_problem(measured_at):
        problems.append(
            item("AB_EVAL_EVIDENCE_INVALID", f"evidence_ref.measured_at 晚于当前日期: {measured_at!r}")
        )
    elif isinstance(reviewed_at, str) and measured_at != reviewed_at:
        problems.append(
            item(
                "AB_EVAL_EVIDENCE_INVALID",
                f"evidence_ref.measured_at={measured_at!r} 与 reviewed_at={reviewed_at!r} 不一致",
            )
        )
    if problems:
        return problems

    evidence_path = _resolve_evidence(change_root, raw_path)
    if not evidence_path.is_file():
        return [item("AB_EVAL_EVIDENCE_MISSING", f"证据文件不存在: {evidence_path}")]
    try:
        actual = _sha256_file(evidence_path)
    except OSError as exc:
        return [
            item(
                "AB_EVAL_EVIDENCE_UNREADABLE",
                f"{evidence_path}: {type(exc).__name__}: {exc}",
            )
        ]
    if actual != sha:
        return [
            item(
                "AB_EVAL_EVIDENCE_MISMATCH",
                f"{evidence_path}: sha256 期望 {sha} 实际 {actual}（报告引用的不是这份输入）",
            )
        ]
    return []


def check_lineage(change_root: Path) -> Tuple[List[GateItem], Optional[Dict[str, Any]]]:
    return _check_verdict(change_root, LINEAGE_SOURCES, "lineage_verdict", "LINEAGE")


def check_ab_eval(change_root: Path) -> Tuple[List[GateItem], Optional[Dict[str, Any]]]:
    items, verdict = _check_verdict(change_root, AB_EVAL_SOURCES, "ab_eval_verdict", "AB_EVAL")
    if not items and verdict and verdict.get("ab_eval_verdict") == "pass":
        path = _first_existing(change_root, AB_EVAL_SOURCES)
        rel_path = path.relative_to(change_root).as_posix() if path else "<unknown>"
        items = items + _check_ab_evidence(change_root, verdict, rel_path)
    return items, verdict


def check_quantization_manifest(
    manifest: Optional[Dict[str, Any]],
    manifest_path: Path,
    change_root: Path,
    require_artifacts: bool = False,
) -> List[GateItem]:
    if manifest is None:
        return [item("QUANT_MANIFEST_MISSING", str(manifest_path))]
    if not isinstance(manifest, dict):
        return [item("QUANT_MANIFEST_UNPARSEABLE", f"{manifest_path}: 顶层必须是 object")]

    failures: List[GateItem] = []

    for field in REQUIRED_QUANT_STRING_FIELDS:
        value = get_nested(manifest, field)
        if value is None or value == "":
            failures.append(item("QUANT_FIELD_MISSING", field))
        elif not isinstance(value, str) or not value.strip():
            # 非字符串（数字 / 列表 / 对象 / 布尔）或纯空白：不是路径，不静默放行。
            failures.append(
                item(
                    "QUANT_FIELD_INVALID",
                    f"{field}={value!r}（必须是非空字符串，实际 {type(value).__name__}）",
                )
            )

    for field in REQUIRED_QUANT_BOOL_FIELDS:
        if get_nested(manifest, field) is None:
            failures.append(item("QUANT_FIELD_MISSING", field))

    for fmt in REQUIRED_FORMATS:
        block = get_nested(manifest, f"quantization.{fmt}")
        if not isinstance(block, dict):
            failures.append(item("QUANT_FORMAT_MISSING", f"quantization.{fmt}"))
            continue
        verified = block.get("verified")
        if verified is not True:
            failures.append(
                item(
                    "QUANT_VERIFIED_NOT_TRUE",
                    f"quantization.{fmt}.verified={verified!r}（必须是 JSON true）",
                )
            )
        digest = block.get("sha256")
        if digest is not None:
            if not isinstance(digest, str) or not re.fullmatch(r"[a-f0-9]{64}", digest):
                failures.append(
                    item(
                        "QUANT_DIGEST_INVALID",
                        f"quantization.{fmt}.sha256 须 64 位小写 hex: {digest!r}",
                    )
                )
        if require_artifacts:
            artifact = block.get("path")
            # 非字符串路径已在必填字段环节报 QUANT_FIELD_INVALID，这里只查字符串路径的实物。
            if isinstance(artifact, str) and artifact.strip():
                artifact_path = Path(artifact)
                if not artifact_path.is_absolute():
                    artifact_path = change_root / artifact_path
                if not artifact_path.exists():
                    failures.append(item("QUANT_ARTIFACT_MISSING", str(artifact_path)))
                    continue
                try:
                    if _artifact_is_empty(artifact_path):
                        failures.append(
                            item(
                                "QUANT_ARTIFACT_EMPTY",
                                f"quantization.{fmt}.path={artifact_path} 无产物内容"
                                "（0 B 文件或空目录）",
                            )
                        )
                        continue
                    if isinstance(digest, str) and re.fullmatch(r"[a-f0-9]{64}", digest):
                        actual = _artifact_digest(artifact_path)
                        if actual != digest:
                            failures.append(
                                item(
                                    "QUANT_ARTIFACT_DIGEST_MISMATCH",
                                    f"quantization.{fmt}.sha256 期望 {digest} 实际 {actual}"
                                    f"（{artifact_path}）",
                                )
                            )
                except OSError as exc:
                    failures.append(
                        item(
                            "QUANT_ARTIFACT_UNREADABLE",
                            f"{artifact_path}: {type(exc).__name__}: {exc}",
                        )
                    )
    return failures


def load_manifest(path: Path) -> Tuple[Optional[Dict[str, Any]], Optional[str]]:
    try:
        return json.loads(path.read_text(encoding="utf-8")), None
    except FileNotFoundError:
        return None, "文件不存在"
    except (OSError, UnicodeDecodeError) as exc:
        # 目录（IsADirectoryError）/ 权限 / 非 UTF-8：旧口径只捕 FileNotFoundError +
        # JSONDecodeError，把 `<dir>` 当 manifest 会抛栈（EXIT=1 但没有稳定 code），
        # 破坏「每条失败项带 code」的契约。这里统一折叠为不可解析，fail-closed。
        return None, f"读取失败: {type(exc).__name__}: {exc}"
    except json.JSONDecodeError as exc:
        return None, f"JSON 解析失败: {exc}"


def evaluate_gate(
    manifest_path: Path,
    change_root: Path,
    require_artifacts: bool = False,
) -> Dict[str, Any]:
    """运行全部检查。纯函数式：所有 IO 都在入参里，返回结构化结果。"""
    lineage_items, lineage_verdict = check_lineage(change_root)
    ab_items, ab_verdict = check_ab_eval(change_root)
    manifest, load_error = load_manifest(manifest_path)
    if manifest is None and load_error and load_error != "文件不存在":
        quant_items = [item("QUANT_MANIFEST_UNPARSEABLE", f"{manifest_path}: {load_error}")]
    else:
        quant_items = check_quantization_manifest(
            manifest, manifest_path, change_root, require_artifacts
        )

    failures = lineage_items + ab_items + quant_items
    return {
        "passed": not failures,
        "failure_count": len(failures),
        "failures": [dict(f) for f in failures],
        "lineage_verdict": (lineage_verdict or {}).get("lineage_verdict"),
        "ab_eval_verdict": (ab_verdict or {}).get("ab_eval_verdict"),
        # 审计时间随结果回传：构建日志据此留痕，不必回读台账。
        "lineage_reviewed_at": (lineage_verdict or {}).get("reviewed_at"),
        "ab_eval_reviewed_at": (ab_verdict or {}).get("reviewed_at"),
        "manifest_present": manifest is not None,
        "require_artifacts": require_artifacts,
    }


def main(argv: Optional[List[str]] = None) -> int:
    parser = argparse.ArgumentParser(
        description="量化产物准入闸：未审 / 未评测 / 未验证的产物不得入包"
    )
    parser.add_argument("manifest", help="quantization-manifest.json")
    parser.add_argument("change_root", help="change 根目录（含 notes/ 决策台账与 reports/ 证据报告）")
    parser.add_argument(
        "--require-artifacts",
        action="store_true",
        help="额外校验产物路径真实存在（构建机用；评审机不需要）",
    )
    parser.add_argument("--json", action="store_true", help="stdout 输出结构化 JSON")
    args = parser.parse_args(argv)

    result = evaluate_gate(
        Path(args.manifest), Path(args.change_root), args.require_artifacts
    )

    if args.json:
        print(json.dumps(result, ensure_ascii=False, indent=2))
    if result["passed"]:
        if not args.json:
            print("[gate] PASSED: 量化产物通过准入（lineage=pass, ab_eval=pass）")
        return 0

    if not args.json:
        print(f"[gate][FAIL] {result['failure_count']} 项不准入:", file=sys.stderr)
        for failure in result["failures"]:
            print(f"  - {failure['code']}: {failure['detail']}", file=sys.stderr)
        print("[gate][FAIL] 未审不出货：修正上述项后重跑", file=sys.stderr)
    return 1


if __name__ == "__main__":
    sys.exit(main())
