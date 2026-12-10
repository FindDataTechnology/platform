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

gate-verdict 块格式（报告内任一位置，多次出现取**最后**一条，便于追加更新）:

    <!-- gate-verdict: {"lineage_verdict": "fail", "ab_eval_verdict": "not_measured",
                        "reviewed_at": "2026-12-06", "scope": "judge_c,drafter_a"} -->

`lineage_verdict` / `ab_eval_verdict` 取值仅 `pass` / `fail` / `not_measured`。
"""
from __future__ import annotations

import argparse
import json
import re
import sys
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

VERDICT_BLOCK_RE = re.compile(r"<!--\s*gate-verdict:\s*(\{.*?\})\s*-->", re.DOTALL)
ALLOWED_VERDICTS = ("pass", "fail", "not_measured")
VERDICT_KEYS = ("lineage_verdict", "ab_eval_verdict")

LINEAGE_REPORT = "reports/0.1-lineage-gate-review.md"
AB_EVAL_REPORT = "reports/1.2-model-ab-eval.md"

# quantization-manifest.json 必填路径（AWQ + GGUF 两条私有推理路径都要打通）
REQUIRED_QUANT_FIELDS = (
    "base_model",
    "adapter_path",
    "quantization.awq.path",
    "quantization.awq.verified",
    "quantization.gguf.path",
    "quantization.gguf.verified",
)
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
    matches = VERDICT_BLOCK_RE.findall(text or "")
    if not matches:
        return None, "未找到 `<!-- gate-verdict: {...} -->` 块（fail-closed）"
    raw = matches[-1]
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


def _check_report(change_root: Path, rel_path: str, verdict_key: str,
                  code_prefix: str) -> Tuple[List[GateItem], Optional[Dict[str, Any]]]:
    path = change_root / rel_path
    if not path.is_file():
        return [item(f"{code_prefix}_REPORT_MISSING", rel_path)], None
    verdict, problem = parse_gate_verdict(path.read_text(encoding="utf-8", errors="replace"))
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
    return [], verdict


def check_lineage(change_root: Path) -> Tuple[List[GateItem], Optional[Dict[str, Any]]]:
    return _check_report(change_root, LINEAGE_REPORT, "lineage_verdict", "LINEAGE")


def check_ab_eval(change_root: Path) -> Tuple[List[GateItem], Optional[Dict[str, Any]]]:
    return _check_report(change_root, AB_EVAL_REPORT, "ab_eval_verdict", "AB_EVAL")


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

    for field in REQUIRED_QUANT_FIELDS:
        value = get_nested(manifest, field)
        if value is None or value == "":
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
            if isinstance(artifact, str) and artifact:
                artifact_path = Path(artifact)
                if not artifact_path.is_absolute():
                    artifact_path = change_root / artifact_path
                if not artifact_path.exists():
                    failures.append(item("QUANT_ARTIFACT_MISSING", str(artifact_path)))
    return failures


def load_manifest(path: Path) -> Tuple[Optional[Dict[str, Any]], Optional[str]]:
    try:
        return json.loads(path.read_text(encoding="utf-8")), None
    except FileNotFoundError:
        return None, "文件不存在"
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
        "manifest_present": manifest is not None,
        "require_artifacts": require_artifacts,
    }


def main(argv: Optional[List[str]] = None) -> int:
    parser = argparse.ArgumentParser(
        description="量化产物准入闸：未审 / 未评测 / 未验证的产物不得入包"
    )
    parser.add_argument("manifest", help="quantization-manifest.json")
    parser.add_argument("change_root", help="change 根目录（含 reports/）")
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
