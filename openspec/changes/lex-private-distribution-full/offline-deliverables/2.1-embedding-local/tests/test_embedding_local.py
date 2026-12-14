#!/usr/bin/env python3
"""本地 embedding 适配器 + 向量一致性比对单测（绿例 + 负例）。

跑法：
    python3 offline-deliverables/2.1-embedding-local/tests/test_embedding_local.py -v
"""
from __future__ import annotations

import contextlib
import io
import json
import math
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

TESTS_DIR = Path(__file__).resolve().parent
DELIVERABLE_DIR = TESTS_DIR.parent
sys.path.insert(0, str(DELIVERABLE_DIR / "fd_legal_search_mcp" / "embedding"))
sys.path.insert(0, str(DELIVERABLE_DIR / "scripts"))

import local_adapter as adapter_mod  # noqa: E402
import verify_embedding_consistency as consistency  # noqa: E402
from local_adapter import (  # noqa: E402
    ConfigError,
    DimensionMismatch,
    LocalEmbeddingAdapter,
    RuntimeMissing,
    WeightsIncomplete,
    ZeroVectorError,
    create_adapter,
    resolve_backend,
)


class StubEncoder:
    """确定性替身编码器：不表达语义，只用来验证装配/格式/守卫。"""

    def __init__(self, dim: int = 1024, zero: bool = False) -> None:
        self.dim = dim
        self.zero = zero
        self.seen: list = []

    def encode(self, inputs, batch_size=32, normalize_embeddings=False, show_progress_bar=False):
        self.seen.extend(inputs)
        vectors = []
        for index, text in enumerate(inputs):
            if self.zero:
                vectors.append([0.0] * self.dim)
                continue
            head = (len(text) + index) % self.dim
            vectors.append([1.0 if pos == head else 0.001 for pos in range(self.dim)])
        return vectors


def build_weights_dir(root: Path) -> Path:
    for rel in adapter_mod.REQUIRED_WEIGHT_FILES:
        path = root / rel
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(rel, encoding="utf-8")
    return root


class AdapterCase(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self.tmp = Path(self._tmp.name)
        self.weights = build_weights_dir(self.tmp / "weights")
        self.encoder = StubEncoder()
        self.adapter = LocalEmbeddingAdapter(
            self.weights, encoder_factory=lambda _a: self.encoder
        )

    def tearDown(self) -> None:
        self._tmp.cleanup()


class TestAdapterGreen(AdapterCase):
    def test_default_dim_contract_is_1024(self) -> None:
        self.assertEqual(adapter_mod.EXPECTED_DIMENSIONS, 1024)
        self.assertEqual(self.adapter.expected_dim, 1024)

    def test_documents_are_l2_normalized(self) -> None:
        vector = self.adapter.encode_documents(["民法典第一条"])[0]
        self.assertEqual(len(vector), 1024)
        norm = math.sqrt(sum(x * x for x in vector))
        self.assertAlmostEqual(norm, 1.0, places=9)

    def test_query_gets_instruction_document_does_not(self) -> None:
        self.adapter.encode_queries(["租赁合同解除"])
        self.adapter.encode_documents(["plain chunk text"])
        query_input, document_input = self.encoder.seen[-2], self.encoder.seen[-1]
        self.assertTrue(query_input.startswith("Instruct: "))
        self.assertIn("\nQuery: 租赁合同解除", query_input)
        self.assertEqual(document_input, "plain chunk text")

    def test_empty_input_returns_empty_without_loading(self) -> None:
        lazy = LocalEmbeddingAdapter(self.weights)  # 无 factory
        self.assertEqual(lazy.encode_documents([]), [])
        self.assertIsNone(lazy._encoder, "空输入不应触发模型加载")

    def test_probe_returns_real_dim(self) -> None:
        self.assertEqual(self.adapter.probe(), 1024)


class TestAdapterRed(AdapterCase):
    def test_incomplete_weights_named(self) -> None:
        (self.weights / "tokenizer.json").unlink()
        with self.assertRaises(WeightsIncomplete) as ctx:
            LocalEmbeddingAdapter(self.weights, encoder_factory=lambda _a: self.encoder)
        self.assertIn("tokenizer.json", str(ctx.exception))
        self.assertEqual(ctx.exception.code, "EMBED_WEIGHTS_INCOMPLETE")

    def test_missing_dir_names_env_var(self) -> None:
        with self.assertRaises(ConfigError) as ctx:
            LocalEmbeddingAdapter(self.tmp / "nope")
        self.assertIn("FDLEX_EMBED_LOCAL_DIR", str(ctx.exception))

    def test_dim_mismatch_names_both_numbers(self) -> None:
        adapter = LocalEmbeddingAdapter(
            self.weights, encoder_factory=lambda _a: StubEncoder(dim=768)
        )
        with self.assertRaises(DimensionMismatch) as ctx:
            adapter.encode_documents(["x"])
        message = str(ctx.exception)
        self.assertIn("768", message)
        self.assertIn("1024", message)

    def test_zero_vector_is_rejected(self) -> None:
        adapter = LocalEmbeddingAdapter(
            self.weights, encoder_factory=lambda _a: StubEncoder(zero=True)
        )
        with self.assertRaises(ZeroVectorError):
            adapter.encode_documents(["x"])

    def test_huge_vector_is_not_silently_zeroed(self) -> None:
        # 旧口径 norm 平方溢出 inf → x/inf 全 0，零向量保护被绕过
        normalized = adapter_mod.l2_normalize([1e200, 0.0])
        self.assertAlmostEqual(normalized[0], 1.0, places=12)
        self.assertEqual(normalized[1], 0.0)

    def test_tiny_vector_is_not_killed_by_underflow(self) -> None:
        normalized = adapter_mod.l2_normalize([1e-200, 0.0])
        self.assertAlmostEqual(normalized[0], 1.0, places=12)

    def test_non_finite_vector_is_rejected(self) -> None:
        for bad in ([float("inf"), 0.0], [float("nan"), 0.0]):
            with self.assertRaises(ZeroVectorError):
                adapter_mod.l2_normalize(bad)

    def test_runtime_missing_is_named_not_raw_import_error(self) -> None:
        real_import = __builtins__["__import__"] if isinstance(__builtins__, dict) else __builtins__.__import__

        def fake_import(name, *args, **kwargs):
            if name == "sentence_transformers":
                raise ImportError("No module named 'sentence_transformers'")
            return real_import(name, *args, **kwargs)

        adapter = LocalEmbeddingAdapter(self.weights)
        with mock.patch("builtins.__import__", side_effect=fake_import):
            with self.assertRaises(RuntimeMissing) as ctx:
                adapter.encode_documents(["x"])
        self.assertIn("embedding-local", str(ctx.exception))

    def test_unknown_kind_is_named(self) -> None:
        with self.assertRaises(ConfigError) as ctx:
            self.adapter.encode(["x"], kind="passage")
        self.assertIn("passage", str(ctx.exception))


class TestBackendResolution(unittest.TestCase):
    def test_default_is_api(self) -> None:
        self.assertEqual(resolve_backend({})["backend"], "api")
        self.assertIsNone(create_adapter({}))

    def test_local_requires_dir(self) -> None:
        with self.assertRaises(ConfigError) as ctx:
            resolve_backend({"FDLEX_EMBED_BACKEND": "local"})
        self.assertIn("FDLEX_EMBED_LOCAL_DIR", str(ctx.exception))

    def test_unknown_backend_fails_closed(self) -> None:
        with self.assertRaises(ConfigError) as ctx:
            resolve_backend({"FDLEX_EMBED_BACKEND": "siliconflow"})
        message = str(ctx.exception)
        self.assertIn("siliconflow", message)
        self.assertIn("api", message)

    def test_local_factory_returns_adapter(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            weights = build_weights_dir(Path(tmp) / "w")
            adapter = create_adapter(
                {"FDLEX_EMBED_BACKEND": "local", "FDLEX_EMBED_LOCAL_DIR": str(weights)},
                encoder_factory=lambda _a: StubEncoder(),
            )
        self.assertIsNotNone(adapter)
        self.assertEqual(adapter.backend, "local")

    def test_rollback_to_api_returns_none(self) -> None:
        """回退路径 = 环境变量改回 api，不改代码。"""
        with tempfile.TemporaryDirectory() as tmp:
            weights = build_weights_dir(Path(tmp) / "w")
            env = {"FDLEX_EMBED_BACKEND": "local", "FDLEX_EMBED_LOCAL_DIR": str(weights)}
            self.assertIsNotNone(create_adapter(env, encoder_factory=lambda _a: StubEncoder()))
            env["FDLEX_EMBED_BACKEND"] = "api"
            self.assertIsNone(create_adapter(env))


class TestCosine(unittest.TestCase):
    def test_identical_is_one(self) -> None:
        self.assertAlmostEqual(consistency.cosine([1, 2, 3], [1, 2, 3]), 1.0, places=12)

    def test_orthogonal_is_zero(self) -> None:
        self.assertAlmostEqual(consistency.cosine([1, 0], [0, 1]), 0.0, places=12)

    def test_opposite_is_minus_one(self) -> None:
        self.assertAlmostEqual(consistency.cosine([1, 0], [-1, 0]), -1.0, places=12)

    def test_dim_mismatch_is_none(self) -> None:
        self.assertIsNone(consistency.cosine([1, 0], [1, 0, 0]))

    def test_zero_vector_is_none_not_crash(self) -> None:
        self.assertIsNone(consistency.cosine([0, 0], [1, 0]))

    def test_huge_components_do_not_overflow(self) -> None:
        # 旧口径平方溢出 inf → inf/inf=NaN，相同向量被判不等
        self.assertAlmostEqual(
            consistency.cosine([1e200, 0.0], [1e200, 0.0]), 1.0, places=12
        )
        self.assertAlmostEqual(
            consistency.cosine([1e200, 1e200], [1e200, 1e200]), 1.0, places=12
        )

    def test_non_finite_is_none_not_nan(self) -> None:
        self.assertIsNone(consistency.cosine([float("inf"), 0.0], [1.0, 0.0]))
        self.assertIsNone(consistency.cosine([float("nan"), 0.0], [1.0, 0.0]))


class TestCompare(unittest.TestCase):
    def test_green(self) -> None:
        samples = [
            {"id": "a", "text": "x", "vector": [1.0, 0.0, 0.0, 0.0]},
            {"id": "b", "text": "y", "vector": [0.0, 1.0, 0.0, 0.0]},
        ]
        candidates = {"a": [1.0, 0.0, 0.0, 0.0], "b": [0.0, 1.0, 0.0, 0.0]}
        report = consistency.compare(samples, candidates, threshold=0.99, expected_dim=4)
        self.assertTrue(report["summary"]["ok"])
        self.assertEqual(report["summary"]["pass_rate"], 1.0)
        self.assertEqual(report["summary"]["min_cosine"], 1.0)

    def test_threshold_is_inclusive(self) -> None:
        angle = math.acos(0.99)
        a = [1.0, 0.0]
        b = [math.cos(angle), math.sin(angle)]
        sim = consistency.cosine(a, b)
        self.assertTrue(
            consistency.compare([{"id": "x", "vector": a}], {"x": b}, sim, 2)["summary"]["ok"]
        )
        self.assertFalse(
            consistency.compare(
                [{"id": "x", "vector": a}], {"x": b}, sim + 1e-9, 2
            )["summary"]["ok"]
        )

    def test_dim_mismatch_fails_even_if_cosine_computable(self) -> None:
        # 3 维 vs 3 维（余弦可算），但 expected_dim=4 → 不算通过
        report = consistency.compare(
            [{"id": "x", "vector": [1.0, 0.0, 0.0]}],
            {"x": [1.0, 0.0, 0.0]},
            threshold=0.9,
            expected_dim=4,
        )
        self.assertFalse(report["summary"]["ok"])
        self.assertFalse(report["details"][0]["dim_match"])

    def test_missing_candidate_is_named(self) -> None:
        report = consistency.compare(
            [{"id": "chunk-7", "vector": [1.0, 0.0]}], {}, threshold=0.9, expected_dim=2
        )
        self.assertEqual(report["details"][0]["status"], "MISSING_CANDIDATE")
        self.assertEqual(report["summary"]["failed_ids"], ["chunk-7"])

    def test_empty_samples_is_failure_not_pass(self) -> None:
        report = consistency.compare([], {}, threshold=0.99, expected_dim=4)
        self.assertFalse(report["summary"]["ok"])
        self.assertIsNone(report["summary"]["pass_rate"])
        self.assertIn("空样本", report["summary"]["reason"])

    def test_summary_stats_exact(self) -> None:
        samples = [
            {"id": "a", "vector": [1.0, 0.0]},
            {"id": "b", "vector": [1.0, 0.0]},
            {"id": "c", "vector": [1.0, 0.0]},
        ]
        candidates = {"a": [1.0, 0.0], "b": [1.0, 0.0], "c": [-1.0, 0.0]}
        summary = consistency.compare(samples, candidates, 0.99, 2)["summary"]
        self.assertEqual(summary["passed"], 2)
        self.assertEqual(summary["failed"], 1)
        self.assertAlmostEqual(summary["avg_cosine"], 1 / 3, places=12)
        self.assertEqual(summary["min_cosine"], -1.0)
        self.assertEqual(summary["max_cosine"], 1.0)


class TestCli(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self.tmp = Path(self._tmp.name)
        self.samples = self.tmp / "samples.json"
        self.samples.write_text(
            json.dumps(
                [
                    {"point_id": 1, "chunk_text": "民法典第一条", "existing_vector": [1.0, 0.0]},
                    {"point_id": 2, "chunk_text": "民法典第二条", "existing_vector": [0.0, 1.0]},
                ]
            ),
            encoding="utf-8",
        )
        self.candidates = self.tmp / "candidates.json"

    def tearDown(self) -> None:
        self._tmp.cleanup()

    def test_green_writes_report(self) -> None:
        self.candidates.write_text(
            json.dumps({1: [1.0, 0.0], 2: [0.0, 1.0]}), encoding="utf-8"
        )
        report_path = self.tmp / "report.json"
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            code = consistency.main(
                [
                    "--samples",
                    str(self.samples),
                    "--candidates",
                    str(self.candidates),
                    "--dim",
                    "2",
                    "--report-out",
                    str(report_path),
                ]
            )
        self.assertEqual(code, 0, out.getvalue())
        report = json.loads(report_path.read_text(encoding="utf-8"))
        self.assertTrue(report["summary"]["ok"])
        self.assertIn("generated_at", report)

    def test_bad_report_path_is_named_not_traceback(self) -> None:
        # --report-out 的父路径是普通文件（如 /dev/null/x）：mkdir 抛 FileExistsError，
        # 旧口径裸栈；应折叠为具名 [consistency][FAIL] + exit 2。
        self.candidates.write_text(
            json.dumps({1: [1.0, 0.0], 2: [0.0, 1.0]}), encoding="utf-8"
        )
        err = io.StringIO()
        (Path(self.tmp) / "not-a-dir").write_text("plain file", encoding="utf-8")
        with contextlib.redirect_stderr(err), contextlib.redirect_stdout(io.StringIO()):
            code = consistency.main(
                [
                    "--samples", str(self.samples),
                    "--candidates", str(self.candidates),
                    "--dim", "2",
                    "--report-out", str(Path(self.tmp) / "not-a-dir" / "report.json"),
                ]
            )
        self.assertEqual(code, 2)
        self.assertIn("报告写入失败", err.getvalue())
        self.assertNotIn("Traceback", err.getvalue())

    def test_red_names_failed_id(self) -> None:
        self.candidates.write_text(
            json.dumps({1: [1.0, 0.0], 2: [1.0, 0.0]}), encoding="utf-8"
        )
        err = io.StringIO()
        with contextlib.redirect_stderr(err), contextlib.redirect_stdout(io.StringIO()):
            code = consistency.main(
                ["--samples", str(self.samples), "--candidates", str(self.candidates), "--dim", "2"]
            )
        self.assertEqual(code, 1)
        self.assertIn("不通过样本: 2", err.getvalue())

    def test_allow_partial_downgrades_exit_code(self) -> None:
        self.candidates.write_text(json.dumps({"1": [1.0, 0.0]}), encoding="utf-8")
        with contextlib.redirect_stderr(io.StringIO()), contextlib.redirect_stdout(io.StringIO()):
            code = consistency.main(
                [
                    "--samples",
                    str(self.samples),
                    "--candidates",
                    str(self.candidates),
                    "--dim",
                    "2",
                    "--allow-partial",
                ]
            )
        self.assertEqual(code, 0)

    def test_allow_partial_does_not_green_empty_samples(self) -> None:
        # --allow-partial 允许部分样本不过，不允许零证据（旧口径 exit 0）
        empty = self.tmp / "empty.json"
        empty.write_text("[]", encoding="utf-8")
        self.candidates.write_text("{}", encoding="utf-8")
        with contextlib.redirect_stderr(io.StringIO()), contextlib.redirect_stdout(io.StringIO()):
            code = consistency.main(
                ["--samples", str(empty), "--candidates", str(self.candidates), "--allow-partial"]
            )
        self.assertEqual(code, 1)

    def test_bad_samples_input_exit_2(self) -> None:
        self.candidates.write_text(json.dumps({"1": [1.0, 0.0]}), encoding="utf-8")
        bad = self.tmp / "bad.json"
        bad.write_text(json.dumps([{"vector": [1.0]}]), encoding="utf-8")
        err = io.StringIO()
        with contextlib.redirect_stderr(err):
            code = consistency.main(
                ["--samples", str(bad), "--candidates", str(self.candidates)]
            )
        self.assertEqual(code, 2)
        self.assertIn("缺 id", err.getvalue())

    def test_openai_style_normalizer_rejects_missing_vector(self) -> None:
        with self.assertRaises(ValueError):
            consistency.normalize_samples([{"id": "x"}])


if __name__ == "__main__":
    unittest.main()
