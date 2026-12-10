#!/usr/bin/env python3
"""量化准入闸单测：绿例 + 负例（每条负例都必须真红并指名 code）。

跑法：
    python3 -m unittest discover -s offline-deliverables/1.1-quantization/tests -v
"""
from __future__ import annotations

import contextlib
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


PASS_BLOCK = (
    '<!-- gate-verdict: {"lineage_verdict": "pass", "ab_eval_verdict": "pass",'
    ' "reviewed_at": "2026-12-07", "scope": "synthetic"} -->'
)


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


class GateFixture(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self.root = Path(self._tmp.name)
        (self.root / "reports").mkdir()
        self.write(self.root / "reports" / "0.1-lineage-gate-review.md", PASS_BLOCK)
        self.write(self.root / "reports" / "1.2-model-ab-eval.md", PASS_BLOCK)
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
            + PASS_BLOCK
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


class TestRedManifest(GateFixture):
    def test_missing_manifest_file(self) -> None:
        self.manifest_path.unlink()
        result = self.run_gate()
        self.assertIn("QUANT_MANIFEST_MISSING", self.codes(result))

    def test_unparseable_manifest(self) -> None:
        self.write(self.manifest_path, "{not json")
        result = self.run_gate()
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


class TestRealChangeState(unittest.TestCase):
    """对**真实** change 状态跑闸：本台账 lineage 判定为未通过，闸必须红并指名。

    这条不是合成样本：它读的是 reports/0.1-lineage-gate-review.md 的真实内容。
    """

    def test_real_tree_is_rejected_with_named_items(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            manifest_path = Path(tmp) / "quantization-manifest.json"
            manifest_path.write_text(json.dumps(good_manifest()), encoding="utf-8")
            result = gate.evaluate_gate(manifest_path, CHANGE_ROOT)

        self.assertFalse(result["passed"], "真实台账 lineage 未过，闸不得放行")
        self.assertEqual(result["lineage_verdict"], "fail")
        codes = [f["code"] for f in result["failures"]]
        self.assertIn("LINEAGE_VERDICT_NOT_PASS", codes)
        self.assertIn("AB_EVAL_REPORT_MISSING", codes)  # 1.2 报告尚未落盘

    def test_cli_red_lists_items_on_stderr(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            manifest_path = Path(tmp) / "quantization-manifest.json"
            manifest_path.write_text(json.dumps(good_manifest()), encoding="utf-8")
            err, out = io.StringIO(), io.StringIO()
            with contextlib.redirect_stderr(err), contextlib.redirect_stdout(out):
                code = gate.main([str(manifest_path), str(CHANGE_ROOT)])
        self.assertEqual(code, 1)
        self.assertIn("LINEAGE_VERDICT_NOT_PASS", err.getvalue())
        self.assertIn("未审不出货", err.getvalue())


if __name__ == "__main__":
    unittest.main()
