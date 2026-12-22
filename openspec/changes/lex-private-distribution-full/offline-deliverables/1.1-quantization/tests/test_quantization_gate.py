#!/usr/bin/env python3
"""量化准入闸单测：绿例 + 负例（每条负例都必须真红并指名 code）。

跑法：
    python3 -m unittest discover -s offline-deliverables/1.1-quantization/tests -v
"""
from __future__ import annotations

import contextlib
import hashlib
import io
import json
import sys
import tempfile
import unittest
from pathlib import Path

TESTS_DIR = Path(__file__).resolve().parent
DELIVERABLE_DIR = TESTS_DIR.parent
CHANGE_ROOT = DELIVERABLE_DIR.parents[1]  # lex-private-distribution-full/
sys.path.insert(0, str(DELIVERABLE_DIR / "fd-lex-bundle-builder"))

import quantization_gate as gate  # noqa: E402


# 旧口径（没有 evidence_ref）的 pass 块：只能用于 lineage；A/B pass 必须带证据引用。
NAKED_PASS_BLOCK = (
    '<!-- gate-verdict: {"lineage_verdict": "pass", "ab_eval_verdict": "pass",'
    ' "reviewed_at": "2026-12-07", "scope": "synthetic"} -->'
)

MEASURED_AT = "2026-12-22T10:00:00Z"


def sha256_text(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def pass_block_with_evidence(path: str, sha: str) -> str:
    payload = {
        "ab_eval_verdict": "pass",
        "reviewed_at": MEASURED_AT,
        "evidence_ref": {"path": path, "sha256": sha, "measured_at": MEASURED_AT},
    }
    return "<!-- gate-verdict: " + json.dumps(payload) + " -->"


def good_manifest() -> dict:
    return {
        "base_model": "Qwen/Qwen2.5-7B-Instruct",
        "adapter_path": "/models/lex-drafter-a-adapter",
        "quantization": {
            "awq": {
                "path": "/models/quantized/awq-4bit-128g",
                "bits": 4,
                "group_size": 128,
                "format": "AWQ",
                "runtime": "vLLM",
                "verified": True,
                "sha256": "a" * 64,
            },
            "gguf": {
                "path": "/models/quantized/gguf/lex-drafter-a-Q4_K_M.gguf",
                "quantization": "Q4_K_M",
                "format": "GGUF",
                "runtime": "llama.cpp",
                "verified": True,
                "sha256": "b" * 64,
            },
        },
    }


def directory_digest(root: Path) -> str:
    """目录摘要：sorted `sha256  relpath\\n` 聚合，与 2.1 权重 manifest 同口径。"""
    digest = hashlib.sha256()
    for path in sorted(root.rglob("*")):
        if path.is_file():
            rel = path.relative_to(root).as_posix()
            digest.update(f"{sha256_text(path.read_bytes())}  {rel}\n".encode("utf-8"))
    return digest.hexdigest()


class GateFixture(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self.root = Path(self._tmp.name)
        (self.root / "reports").mkdir()
        self.write(self.root / "reports" / "0.1-lineage-gate-review.md", NAKED_PASS_BLOCK)
        # A/B pass 必须指向真实测量输入：夹具落一份 scores.json 并写它的 sha256。
        evidence = self.root / "reports" / "ab-scores.json"
        payload = b'{"recall@1": {"baseline": [1.0], "candidate": [1.0]}}'
        evidence.write_bytes(payload)
        self.ab_evidence_rel = "reports/ab-scores.json"
        self.write(
            self.root / "reports" / "1.2-model-ab-eval.md",
            pass_block_with_evidence(self.ab_evidence_rel, sha256_text(payload)),
        )
        self.manifest_path = self.root / "quantization-manifest.json"
        self.write(self.manifest_path, json.dumps(good_manifest()))

    def tearDown(self) -> None:
        self._tmp.cleanup()

    @staticmethod
    def write(path: Path, text: str) -> None:
        path.write_text(text, encoding="utf-8")

    def run_gate(self, require_artifacts: bool = False) -> dict:
        return gate.evaluate_gate(self.manifest_path, self.root, require_artifacts)

    def codes(self, result: dict) -> list:
        return [f["code"] for f in result["failures"]]


class TestGreen(GateFixture):
    def test_all_pass(self) -> None:
        result = self.run_gate()
        self.assertTrue(result["passed"], result["failures"])
        self.assertEqual(result["failure_count"], 0)
        self.assertEqual(result["lineage_verdict"], "pass")

    def test_last_verdict_block_wins(self) -> None:
        """追加更新场景：报告里旧块在上、新块在下，取最后一条。"""
        text = (
            '<!-- gate-verdict: {"lineage_verdict": "fail", "ab_eval_verdict": "fail"} -->\n'
            + NAKED_PASS_BLOCK
        )
        verdict, problem = gate.parse_gate_verdict(text)
        self.assertIsNone(problem)
        self.assertEqual(verdict["lineage_verdict"], "pass")

    def test_cli_exit_zero_and_message(self) -> None:
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            code = gate.main([str(self.manifest_path), str(self.root)])
        self.assertEqual(code, 0)
        self.assertIn("PASSED", out.getvalue())


class TestRedLineage(GateFixture):
    def test_verdict_fail_names_item(self) -> None:
        self.write(
            self.root / "reports" / "0.1-lineage-gate-review.md",
            '<!-- gate-verdict: {"lineage_verdict": "fail", "ab_eval_verdict": "pass"} -->',
        )
        result = self.run_gate()
        self.assertFalse(result["passed"])
        self.assertIn("LINEAGE_VERDICT_NOT_PASS", self.codes(result))
        detail = next(
            f["detail"] for f in result["failures"] if f["code"] == "LINEAGE_VERDICT_NOT_PASS"
        )
        self.assertIn("'fail'", detail)

    def test_missing_report(self) -> None:
        (self.root / "reports" / "0.1-lineage-gate-review.md").unlink()
        result = self.run_gate()
        self.assertIn("LINEAGE_REPORT_MISSING", self.codes(result))

    def test_missing_verdict_block_is_fail_closed(self) -> None:
        self.write(
            self.root / "reports" / "0.1-lineage-gate-review.md",
            "# 复核\n\n结论：未通过。\n",  # 有字面无判定块：绝不能因为含「未通过」就判红，
        )                                   # 也不能因为措辞温和就判绿 —— 一律 fail-closed。
        result = self.run_gate()
        self.assertIn("LINEAGE_VERDICT_MISSING", self.codes(result))
        self.assertNotIn("LINEAGE_VERDICT_NOT_PASS", self.codes(result))

    def test_malformed_json(self) -> None:
        self.write(
            self.root / "reports" / "0.1-lineage-gate-review.md",
            "<!-- gate-verdict: {lineage_verdict: pass} -->",
        )
        result = self.run_gate()
        self.assertIn("LINEAGE_VERDICT_MISSING", self.codes(result))

    def test_illegal_verdict_value(self) -> None:
        self.write(
            self.root / "reports" / "0.1-lineage-gate-review.md",
            '<!-- gate-verdict: {"lineage_verdict": "ok", "ab_eval_verdict": "pass"} -->',
        )
        result = self.run_gate()
        self.assertIn("LINEAGE_VERDICT_MISSING", self.codes(result))

    def test_ab_eval_not_measured_is_not_pass(self) -> None:
        self.write(
            self.root / "reports" / "1.2-model-ab-eval.md",
            '<!-- gate-verdict: {"lineage_verdict": "pass", "ab_eval_verdict": "not_measured"} -->',
        )
        result = self.run_gate()
        self.assertIn("AB_EVAL_VERDICT_NOT_PASS", self.codes(result))


class TestRedAbEvidence(GateFixture):
    """A/B pass 无证据引用 → 红：自报全绿不能进包（本轮实测旧口径放行）。"""

    def test_missing_evidence_ref_is_rejected(self) -> None:
        self.write(
            self.root / "reports" / "1.2-model-ab-eval.md",
            '<!-- gate-verdict: {"ab_eval_verdict": "pass", "reviewed_at": "2026-12-20"} -->',
        )
        result = self.run_gate()
        self.assertFalse(result["passed"])
        self.assertIn("AB_EVAL_EVIDENCE_MISSING", self.codes(result))

    def test_evidence_sha_mismatch_is_rejected(self) -> None:
        self.write(
            self.root / "reports" / "1.2-model-ab-eval.md",
            pass_block_with_evidence(self.ab_evidence_rel, "0" * 64),
        )
        result = self.run_gate()
        self.assertFalse(result["passed"])
        self.assertIn("AB_EVAL_EVIDENCE_MISMATCH", self.codes(result))

    def test_missing_evidence_file_is_rejected(self) -> None:
        self.write(
            self.root / "reports" / "1.2-model-ab-eval.md",
            pass_block_with_evidence("reports/nope.json", sha256_text(b"x")),
        )
        result = self.run_gate()
        self.assertFalse(result["passed"])
        self.assertIn("AB_EVAL_EVIDENCE_MISSING", self.codes(result))

    def test_measured_at_must_match_reviewed_at(self) -> None:
        block = pass_block_with_evidence(
            self.ab_evidence_rel, sha256_text((self.root / self.ab_evidence_rel).read_bytes())
        ).replace('"reviewed_at": "2026-12-22T10:00:00Z"', '"reviewed_at": "2026-12-21T10:00:00Z"')
        self.write(self.root / "reports" / "1.2-model-ab-eval.md", block)
        result = self.run_gate()
        self.assertFalse(result["passed"])
        self.assertIn("AB_EVAL_EVIDENCE_INVALID", self.codes(result))

    def test_malformed_evidence_ref_is_rejected(self) -> None:
        self.write(
            self.root / "reports" / "1.2-model-ab-eval.md",
            '<!-- gate-verdict: {"ab_eval_verdict": "pass", "reviewed_at": "2026-12-20",'
            ' "evidence_ref": "reports/ab-scores.json"} -->',
        )
        result = self.run_gate()
        self.assertFalse(result["passed"])
        self.assertIn("AB_EVAL_EVIDENCE_MISSING", self.codes(result))


class TestRedManifest(GateFixture):
    def test_missing_manifest_file(self) -> None:
        self.manifest_path.unlink()
        result = self.run_gate()
        self.assertIn("QUANT_MANIFEST_MISSING", self.codes(result))

    def test_unparseable_manifest(self) -> None:
        self.write(self.manifest_path, "{not json")
        result = self.run_gate()
        self.assertIn("QUANT_MANIFEST_UNPARSEABLE", self.codes(result))

    def test_directory_as_manifest_is_unparseable_not_traceback(self) -> None:
        """`<dir>` 当 manifest：必须是带 code 的失败项，不得抛 IsADirectoryError 栈。"""
        self.manifest_path.unlink()
        self.manifest_path.mkdir()
        result = self.run_gate()
        self.assertFalse(result["passed"])
        self.assertIn("QUANT_MANIFEST_UNPARSEABLE", self.codes(result))

    def test_non_utf8_manifest_is_unparseable(self) -> None:
        self.manifest_path.write_bytes(b"\xff\xfe\x00not utf8")
        result = self.run_gate()
        self.assertFalse(result["passed"])
        self.assertIn("QUANT_MANIFEST_UNPARSEABLE", self.codes(result))

    def test_missing_required_field(self) -> None:
        manifest = good_manifest()
        del manifest["quantization"]["awq"]["path"]
        self.write(self.manifest_path, json.dumps(manifest))
        result = self.run_gate()
        self.assertIn("QUANT_FIELD_MISSING", self.codes(result))
        self.assertIn(
            "quantization.awq.path",
            next(f["detail"] for f in result["failures"] if f["code"] == "QUANT_FIELD_MISSING"),
        )

    def test_missing_gguf_format(self) -> None:
        manifest = good_manifest()
        del manifest["quantization"]["gguf"]
        self.write(self.manifest_path, json.dumps(manifest))
        result = self.run_gate()
        self.assertIn("QUANT_FORMAT_MISSING", self.codes(result))

    def test_verified_string_is_not_true(self) -> None:
        manifest = good_manifest()
        manifest["quantization"]["gguf"]["verified"] = "true"
        self.write(self.manifest_path, json.dumps(manifest))
        result = self.run_gate()
        self.assertIn("QUANT_VERIFIED_NOT_TRUE", self.codes(result))

    def test_bad_digest(self) -> None:
        manifest = good_manifest()
        manifest["quantization"]["awq"]["sha256"] = "deadbeef"
        self.write(self.manifest_path, json.dumps(manifest))
        result = self.run_gate()
        self.assertIn("QUANT_DIGEST_INVALID", self.codes(result))

    def test_require_artifacts_missing_path(self) -> None:
        manifest = good_manifest()
        manifest["quantization"]["awq"]["path"] = "does/not/exist/awq"
        self.write(self.manifest_path, json.dumps(manifest))
        result = self.run_gate(require_artifacts=True)
        self.assertIn("QUANT_ARTIFACT_MISSING", self.codes(result))


class TestRequireArtifactsIntegrity(GateFixture):
    """`--require-artifacts` 必须核对产物本身，不只看路径存在。

    2026-12-23 实测缺陷：`quantization.<fmt>.sha256` 只校验格式、从不与实物比对，
    且目录只查 `exists()`。伪造的 `awq/` 空目录 + 内容任意的 gguf + 两个错摘要，
    `--require-artifacts` 仍返回 `passed: true`、exit 0（见 tasks.md 第 23 轮记录）。
    """

    def materialize(self) -> tuple[Path, Path]:
        awq = self.root / "models" / "awq-4bit-128g"
        awq.mkdir(parents=True)
        (awq / "config.json").write_text("{}\n", encoding="utf-8")
        (awq / "model.safetensors").write_bytes(b"awq-weights")
        gguf = self.root / "models" / "lex-drafter-a-Q4_K_M.gguf"
        gguf.write_bytes(b"gguf-weights")
        return awq, gguf

    def use_paths(self, awq: Path, gguf: Path, awq_sha: str | None, gguf_sha: str | None) -> dict:
        manifest = good_manifest()
        manifest["quantization"]["awq"]["path"] = awq.relative_to(self.root).as_posix()
        manifest["quantization"]["gguf"]["path"] = gguf.relative_to(self.root).as_posix()
        for block, sha in ((manifest["quantization"]["awq"], awq_sha),
                           (manifest["quantization"]["gguf"], gguf_sha)):
            if sha is None:
                block.pop("sha256", None)
            else:
                block["sha256"] = sha
        self.write(self.manifest_path, json.dumps(manifest))
        return manifest

    def test_declared_digest_must_match_artifact(self) -> None:
        awq, gguf = self.materialize()
        self.use_paths(awq, gguf, directory_digest(awq), "0" * 64)
        result = self.run_gate(require_artifacts=True)
        self.assertFalse(result["passed"], "错摘要被当成通过")
        self.assertIn("QUANT_ARTIFACT_DIGEST_MISMATCH", self.codes(result))

    def test_empty_artifact_directory_is_rejected(self) -> None:
        awq, gguf = self.materialize()
        for item in awq.iterdir():
            item.unlink()
        self.use_paths(awq, gguf, None, sha256_text(gguf.read_bytes()))
        result = self.run_gate(require_artifacts=True)
        self.assertFalse(result["passed"], "空目录被当成产物")
        self.assertIn("QUANT_ARTIFACT_EMPTY", self.codes(result))

    def test_zero_byte_artifact_file_is_rejected(self) -> None:
        awq, gguf = self.materialize()
        gguf.write_bytes(b"")
        self.use_paths(awq, gguf, directory_digest(awq), sha256_text(b""))
        result = self.run_gate(require_artifacts=True)
        self.assertFalse(result["passed"], "0 B 文件被当成产物")
        self.assertIn("QUANT_ARTIFACT_EMPTY", self.codes(result))

    def test_matching_digests_pass(self) -> None:
        """正向分支必须可达：真实文件 + 目录摘要都对时放行。"""
        awq, gguf = self.materialize()
        self.use_paths(awq, gguf, directory_digest(awq), sha256_text(gguf.read_bytes()))
        result = self.run_gate(require_artifacts=True)
        self.assertTrue(result["passed"], result["failures"])

    def test_missing_digest_still_checks_non_empty(self) -> None:
        """manifest 未声明 sha256 ≠ 免检：实物仍须非空，但不能因缺摘要本身判红。"""
        awq, gguf = self.materialize()
        self.use_paths(awq, gguf, None, None)
        result = self.run_gate(require_artifacts=True)
        self.assertTrue(result["passed"], result["failures"])


class TestRedManifestTypes(GateFixture):
    """必填字段必须是正确类型：非字符串 / 空白路径不得静默放行。

    2026-12-12 实测缺陷（第 5 轮）：manifest 为
    `{"adapter_path": {...}, "awq": {"path": 12345}, "gguf": {"path": ["a"]}}` 且
    lineage/ab 双 pass 时，闸返回 `passed: true` —— 必填检查只看 `is None / == ""`，
    `--require-artifacts` 的 `isinstance(path, str)` 又把非字符串路径静默跳过。
    与 3.1 `validate-manifest.py` 修过的「digest 非字符串静默放行」同类。
    """

    def test_numeric_path_is_rejected(self) -> None:
        manifest = good_manifest()
        manifest["quantization"]["awq"]["path"] = 12345
        self.write(self.manifest_path, json.dumps(manifest))
        result = self.run_gate(require_artifacts=True)
        self.assertFalse(result["passed"], "int 路径被静默放行")
        self.assertIn("QUANT_FIELD_INVALID", self.codes(result))

    def test_list_path_is_rejected(self) -> None:
        manifest = good_manifest()
        manifest["quantization"]["gguf"]["path"] = ["models", "gguf"]
        self.write(self.manifest_path, json.dumps(manifest))
        result = self.run_gate(require_artifacts=True)
        self.assertFalse(result["passed"])
        self.assertIn("QUANT_FIELD_INVALID", self.codes(result))

    def test_object_adapter_path_is_rejected(self) -> None:
        manifest = good_manifest()
        manifest["adapter_path"] = {"path": "/models/lex-drafter-a-adapter"}
        self.write(self.manifest_path, json.dumps(manifest))
        result = self.run_gate()
        self.assertFalse(result["passed"])
        failure = next(f for f in result["failures"] if f["code"] == "QUANT_FIELD_INVALID")
        self.assertIn("adapter_path", failure["detail"])

    def test_whitespace_only_base_model_is_rejected(self) -> None:
        manifest = good_manifest()
        manifest["base_model"] = "   "
        self.write(self.manifest_path, json.dumps(manifest))
        result = self.run_gate()
        self.assertFalse(result["passed"])
        self.assertIn("QUANT_FIELD_INVALID", self.codes(result))


class TestVersionedLedger(GateFixture):
    """决策台账 `notes/*-verdict.md` 随仓入库：干净检出也判得出，且优先于本地 reports/。

    `reports/` 被本仓 `.gitignore` 忽略（结项报告产物），干净 worktree / CI 里不存在；
    若闸只认 reports/，「lineage=pass」在构建面永远无法表达。
    """

    def write_ledger(self, name: str, block: str) -> None:
        notes = self.root / "notes"
        notes.mkdir(exist_ok=True)
        (notes / name).write_text(block, encoding="utf-8")

    def test_ledger_pass_wins_over_stale_failing_report(self) -> None:
        # 报告是旧的 fail；台账（权威）已更新为 pass → 放行
        self.write(
            self.root / "reports" / "0.1-lineage-gate-review.md",
            '<!-- gate-verdict: {"lineage_verdict": "fail"} -->',
        )
        self.write_ledger(
            "0.1-lineage-gate-verdict.md",
            '<!-- gate-verdict: {"lineage_verdict": "pass", "reviewed_at": "2026-12-20"} -->',
        )
        result = self.run_gate()
        self.assertTrue(result["passed"], result["failures"])
        self.assertEqual(result["lineage_verdict"], "pass")

    def test_ledger_fail_wins_over_stale_passing_report(self) -> None:
        # 报告是旧 pass（fixture 默认）；台账是 fail → 必须红，且 detail 指到台账路径
        self.write_ledger(
            "0.1-lineage-gate-verdict.md",
            '<!-- gate-verdict: {"lineage_verdict": "fail", "reviewed_at": "2026-12-06"} -->',
        )
        result = self.run_gate()
        self.assertFalse(result["passed"])
        failure = next(f for f in result["failures"] if f["code"] == "LINEAGE_VERDICT_NOT_PASS")
        self.assertIn("notes/0.1-lineage-gate-verdict.md", failure["detail"])

    def test_missing_ledger_and_report_detail_names_both_sources(self) -> None:
        (self.root / "reports" / "0.1-lineage-gate-review.md").unlink()
        result = self.run_gate()
        failure = next(f for f in result["failures"] if f["code"] == "LINEAGE_REPORT_MISSING")
        self.assertIn("notes/0.1-lineage-gate-verdict.md", failure["detail"])
        self.assertIn("reports/0.1-lineage-gate-review.md", failure["detail"])

    def test_ab_eval_ledger_completes_the_pair(self) -> None:
        self.write_ledger(
            "0.1-lineage-gate-verdict.md",
            '<!-- gate-verdict: {"lineage_verdict": "pass", "reviewed_at": "2026-12-20"} -->',
        )
        self.write_ledger(
            "1.2-model-ab-eval-verdict.md",
            pass_block_with_evidence(
                self.ab_evidence_rel, sha256_text((self.root / self.ab_evidence_rel).read_bytes())
            ),
        )
        result = self.run_gate()
        self.assertTrue(result["passed"], result["failures"])
        self.assertEqual(result["lineage_reviewed_at"], "2026-12-20")

    def test_pass_without_reviewed_at_is_rejected(self) -> None:
        """pass 块缺 reviewed_at ⇒ 红（审计时间不可追踪，不默认今天）。"""
        self.write(
            self.root / "reports" / "0.1-lineage-gate-review.md",
            '<!-- gate-verdict: {"lineage_verdict": "pass"} -->',
        )
        result = self.run_gate()
        self.assertFalse(result["passed"])
        self.assertIn("LINEAGE_REVIEWED_AT_MISSING", self.codes(result))

    def test_blank_reviewed_at_is_rejected(self) -> None:
        self.write(
            self.root / "reports" / "1.2-model-ab-eval.md",
            '<!-- gate-verdict: {"ab_eval_verdict": "pass", "reviewed_at": "   ",'
            ' "evidence_ref": {"path": "reports/ab-scores.json", "sha256": "' + "0" * 64 + '",'
            ' "measured_at": "' + MEASURED_AT + '"}} -->',
        )
        result = self.run_gate()
        self.assertFalse(result["passed"])
        self.assertIn("AB_EVAL_REVIEWED_AT_MISSING", self.codes(result))

    def test_non_string_reviewed_at_is_rejected(self) -> None:
        self.write(
            self.root / "reports" / "0.1-lineage-gate-review.md",
            '<!-- gate-verdict: {"lineage_verdict": "pass", "reviewed_at": 20261207} -->',
        )
        result = self.run_gate()
        self.assertFalse(result["passed"])
        self.assertIn("LINEAGE_REVIEWED_AT_MISSING", self.codes(result))

    def test_broken_ledger_does_not_fall_back_to_passing_report(self) -> None:
        """台账存在但块不可解析 ⇒ 红且 detail 指台账；**不得**回落到 reports/ 的旧 pass。

        旧套件 oracle 正是在这一状态回落读 reports/，与闸 fail-closed 语义不一致：
        闸红（正确）而套件期待 pass → 假红 + 报错误导。
        """
        self.write_ledger("0.1-lineage-gate-verdict.md", '<!-- gate-verdict: {broken json} -->')
        result = self.run_gate()
        self.assertFalse(result["passed"])
        failure = next(f for f in result["failures"] if f["code"] == "LINEAGE_VERDICT_MISSING")
        self.assertIn("notes/0.1-lineage-gate-verdict.md", failure["detail"])

    def test_unterminated_trailing_block_cannot_restore_old_pass(self) -> None:
        """append-only 台账里漏写 `-->` 的撤销追加不得让上一版 pass 复活（实测旧口径放行）。"""
        self.write_ledger(
            "0.1-lineage-gate-verdict.md",
            NAKED_PASS_BLOCK + "\n" + '<!-- gate-verdict: {"lineage_verdict": "fail", "reviewed_at": "2026-12-08"}\n',
        )
        result = self.run_gate()
        self.assertFalse(result["passed"])
        failure = next(f for f in result["failures"] if f["code"] == "LINEAGE_VERDICT_MISSING")
        self.assertIn("未闭合", failure["detail"])

    def test_unreadable_ledger_is_named_not_traceback(self) -> None:
        """台账不可读（权限/ELOOP）⇒ 稳定 code，不抛栈、不回落到 reports/ 旧 pass。"""
        ledger = self.root / "notes" / "0.1-lineage-gate-verdict.md"
        ledger.parent.mkdir(exist_ok=True)
        ledger.write_text(NAKED_PASS_BLOCK, encoding="utf-8")
        original = Path.read_text

        def deny(self_path, *args, **kwargs):
            if self_path == ledger:
                raise PermissionError(13, "Permission denied", str(self_path))
            return original(self_path, *args, **kwargs)

        Path.read_text = deny
        try:
            result = self.run_gate()
        finally:
            Path.read_text = original
        self.assertFalse(result["passed"])
        self.assertIn("LINEAGE_REPORT_UNREADABLE", self.codes(result))

    def test_directory_at_ledger_path_does_not_fall_back_to_report(self) -> None:
        # 台账路径被误建成目录：旧口径 is_file() 为假 → 回落 reports/ 旧 pass → 放行
        ledger = self.root / "notes" / "0.1-lineage-gate-verdict.md"
        ledger.parent.mkdir(exist_ok=True)
        ledger.mkdir()
        result = self.run_gate()
        self.assertFalse(result["passed"])
        self.assertIn("LINEAGE_REPORT_UNREADABLE", self.codes(result))


def resolve_versioned_verdict(change_root: Path, rel_paths):
    """按**闸的取源口径**读真实台账/报告，返回 (rel_path, verdict)。

    必须与闸一致：`_first_existing` 先命中者胜，且**只解析一次**。旧口径
    `read(LEDGER) or read(REPORT)` 在「台账存在但块不可解析」时会回落到 reports/ 并可能
    读到旧 pass——闸此时 fail-closed 判红，套件却期待绿，假红且报错误导。
    取不到 / 不可解析返回 (path|None, None)。
    """
    path = gate._first_existing(change_root, rel_paths)
    if path is None:
        return None, None
    rel_path = path.relative_to(change_root).as_posix()
    verdict, problem = gate.parse_gate_verdict(path.read_text(encoding="utf-8", errors="replace"))
    return rel_path, (None if problem else verdict)


class TestRealChangeState(unittest.TestCase):
    """对**真实** change 状态跑闸：期望值从入库台账本身推导，不绑定瞬态。

    判据不是「永远红」。真实台账今天判 fail ⇒ 闸必须真红并指名（criterion 在真实数据上
    真触发）；台账哪天被审计方追加 pass 块、且 1.2 台账落盘 ⇒ 闸必须放行（那才是门槛真正
    解除的状态）。两个方向都可判，才不会在 1.2 合法完成时假红（reviewer 2026-12-12
    should-fix #1：旧断言写死「AB_EVAL_REPORT_MISSING 必在」）。
    """

    def _real_expectation(self):
        _, lineage = resolve_versioned_verdict(CHANGE_ROOT, gate.LINEAGE_SOURCES)
        _, ab = resolve_versioned_verdict(CHANGE_ROOT, gate.AB_EVAL_SOURCES)
        return lineage, ab

    def test_real_tree_verdict_follows_versioned_ledger(self) -> None:
        lineage, ab = self._real_expectation()
        self.assertIsInstance(
            lineage, dict, "入库台账缺失/不可解析：干净检出下准入闸将退化为缺件"
        )
        with tempfile.TemporaryDirectory() as tmp:
            manifest_path = Path(tmp) / "quantization-manifest.json"
            manifest_path.write_text(json.dumps(good_manifest()), encoding="utf-8")
            result = gate.evaluate_gate(manifest_path, CHANGE_ROOT)

        codes = [f["code"] for f in result["failures"]]
        self.assertEqual(result["lineage_verdict"], lineage["lineage_verdict"])
        if lineage["lineage_verdict"] != "pass":
            self.assertIn("LINEAGE_VERDICT_NOT_PASS", codes)
            failure = next(f for f in result["failures"] if f["code"] == "LINEAGE_VERDICT_NOT_PASS")
            self.assertIn("notes/0.1-lineage-gate-verdict.md", failure["detail"])
        else:
            self.assertNotIn("LINEAGE_VERDICT_NOT_PASS", codes)

        ab_verdict = (ab or {}).get("ab_eval_verdict")
        expected_pass = lineage["lineage_verdict"] == "pass" and ab_verdict == "pass"
        self.assertEqual(result["passed"], expected_pass, result["failures"])

        ab_sources_present = (CHANGE_ROOT / gate.AB_EVAL_LEDGER).is_file() or (
            CHANGE_ROOT / gate.AB_EVAL_REPORT
        ).is_file()
        if not ab_sources_present:
            # 1.2 台账/报告都未落盘：闸必须如实报缺件，不能当作通过
            self.assertIn("AB_EVAL_REPORT_MISSING", codes)
        else:
            # 落盘之后（1.2 合法完成）不得再报缺件，否则套件在正确状态上假红
            self.assertNotIn("AB_EVAL_REPORT_MISSING", codes)

    def test_cli_exit_code_matches_real_verdict(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            manifest_path = Path(tmp) / "quantization-manifest.json"
            manifest_path.write_text(json.dumps(good_manifest()), encoding="utf-8")
            result = gate.evaluate_gate(manifest_path, CHANGE_ROOT)
            err, out = io.StringIO(), io.StringIO()
            with contextlib.redirect_stderr(err), contextlib.redirect_stdout(out):
                code = gate.main([str(manifest_path), str(CHANGE_ROOT)])
        if result["passed"]:
            self.assertEqual(code, 0)
            self.assertIn("PASSED", out.getvalue())
        else:
            self.assertEqual(code, 1)
            for failure_code in {f["code"] for f in result["failures"]}:
                self.assertIn(failure_code, err.getvalue())
            self.assertIn("未审不出货", err.getvalue())


if __name__ == "__main__":
    unittest.main()
