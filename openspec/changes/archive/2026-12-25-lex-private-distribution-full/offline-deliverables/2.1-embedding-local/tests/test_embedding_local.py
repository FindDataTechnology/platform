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
import os
import sys
import tempfile
import types
import unittest
from pathlib import Path
from unittest import mock

TESTS_DIR = Path(__file__).resolve().parent
DELIVERABLE_DIR = TESTS_DIR.parent
sys.path.insert(0, str(DELIVERABLE_DIR / "fd_legal_search_mcp" / "embedding"))
sys.path.insert(0, str(DELIVERABLE_DIR / "scripts"))

import local_adapter as adapter_mod  # noqa: E402
import verify_consistency_qdrant as qdrant  # noqa: E402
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
            consistency.compare([{"id": "x", "text": "t", "vector": a}], {"x": b}, sim, 2)["summary"]["ok"]
        )
        self.assertFalse(
            consistency.compare(
                [{"id": "x", "text": "t", "vector": a}], {"x": b}, sim + 1e-9, 2
            )["summary"]["ok"]
        )

    def test_dim_mismatch_fails_even_if_cosine_computable(self) -> None:
        # 3 维 vs 3 维（余弦可算），但 expected_dim=4 → 不算通过
        report = consistency.compare(
            [{"id": "x", "text": "t", "vector": [1.0, 0.0, 0.0]}],
            {"x": [1.0, 0.0, 0.0]},
            threshold=0.9,
            expected_dim=4,
        )
        self.assertFalse(report["summary"]["ok"])
        self.assertFalse(report["details"][0]["dim_match"])

    def test_missing_candidate_is_named(self) -> None:
        report = consistency.compare(
            [{"id": "chunk-7", "text": "t", "vector": [1.0, 0.0]}], {}, threshold=0.9, expected_dim=2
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
            {"id": "a", "text": "t-a", "vector": [1.0, 0.0]},
            {"id": "b", "text": "t-b", "vector": [1.0, 0.0]},
            {"id": "c", "text": "t-c", "vector": [1.0, 0.0]},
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

    def test_threshold_zero_is_rejected(self) -> None:
        # --threshold 0 让正交向量（cosine=0）全部「通过」（实测 exit 0）：
        # 判据在真实数据上不可能红，等于把一致性验收关掉。
        self.candidates.write_text(
            json.dumps({1: [0.0, 1.0], 2: [1.0, 0.0]}), encoding="utf-8"
        )
        err = io.StringIO()
        with contextlib.redirect_stderr(err), contextlib.redirect_stdout(io.StringIO()):
            code = consistency.main(
                [
                    "--samples", str(self.samples),
                    "--candidates", str(self.candidates),
                    "--dim", "2",
                    "--threshold", "0",
                ]
            )
        self.assertEqual(code, 2)
        self.assertIn("threshold", err.getvalue())
        self.assertNotIn("Traceback", err.getvalue())

    def test_negative_threshold_is_rejected(self) -> None:
        # -1：方向相反的向量（cosine=-1）也会通过（实测 exit 0）
        self.candidates.write_text(
            json.dumps({1: [-1.0, 0.0], 2: [0.0, -1.0]}), encoding="utf-8"
        )
        err = io.StringIO()
        with contextlib.redirect_stderr(err), contextlib.redirect_stdout(io.StringIO()):
            code = consistency.main(
                [
                    "--samples", str(self.samples),
                    "--candidates", str(self.candidates),
                    "--dim", "2",
                    "--threshold", "-1",
                ]
            )
        self.assertEqual(code, 2)
        self.assertIn("threshold", err.getvalue())

    def test_nan_threshold_is_rejected(self) -> None:
        # NaN 与任何 cosine 比较都为 False：全部样本静默记 FAIL 且 exit 2 之外的
        # 路径不可判；阈值必须先验形状。
        self.candidates.write_text(
            json.dumps({1: [1.0, 0.0], 2: [0.0, 1.0]}), encoding="utf-8"
        )
        err = io.StringIO()
        with contextlib.redirect_stderr(err), contextlib.redirect_stdout(io.StringIO()):
            code = consistency.main(
                [
                    "--samples", str(self.samples),
                    "--candidates", str(self.candidates),
                    "--dim", "2",
                    "--threshold", "nan",
                ]
            )
        self.assertEqual(code, 2)
        self.assertIn("threshold", err.getvalue())

    def test_allow_partial_does_not_green_total_failure(self) -> None:
        # 2 条样本全部不通过（0/2）不是「部分不通过」：旧口径 --allow-partial
        # 判 exit 0（实测），整份证据全红却盖绿章。
        self.candidates.write_text(
            json.dumps({1: [0.0, 1.0], 2: [1.0, 0.0]}), encoding="utf-8"
        )
        err = io.StringIO()
        with contextlib.redirect_stderr(err), contextlib.redirect_stdout(io.StringIO()):
            code = consistency.main(
                [
                    "--samples", str(self.samples),
                    "--candidates", str(self.candidates),
                    "--dim", "2",
                    "--allow-partial",
                ]
            )
        self.assertEqual(code, 1)
        self.assertIn("全部样本不通过", err.getvalue())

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

    def test_non_positive_dim_is_rejected_before_reading_inputs(self) -> None:
        """--dim 是判据本身：0 / 负数让 `len(...) == expected_dim` 恒假。

        旧口径把坏参数当「全部维度不符」的质量结论（exit 1）或直接判红；
        参数错误必须具名 exit 2，且不把结果说成向量不一致。
        """
        self.candidates.write_text(json.dumps({1: [1.0, 0.0], 2: [0.0, 1.0]}), encoding="utf-8")
        for dim in ("0", "-1"):
            err = io.StringIO()
            with contextlib.redirect_stderr(err), contextlib.redirect_stdout(io.StringIO()):
                code = consistency.main(
                    [
                        "--samples", str(self.samples),
                        "--candidates", str(self.candidates),
                        "--dim", dim,
                    ]
                )
            self.assertEqual(code, 2, dim)
            self.assertIn("--dim 必须是正整数", err.getvalue())

    def test_empty_chunk_text_is_not_evidence(self) -> None:
        """空 chunk_text 无法重嵌入，不能拿既有向量跟自己对上就判一致。

        真实形态：Qdrant payload 的 chunk_text 被清空 / 上游抓取漏列时，
        `--candidates` 通道（离线比对）仍可能拿到同一 id 的既有向量。
        旧口径对空 text 不做判定 → 1/1 passed exit 0（实测），是「没证据」盖成「一致」。
        """
        samples = self.tmp / "empty-text.json"
        samples.write_text(
            json.dumps([{"id": "a", "text": "", "existing_vector": [1.0, 0.0]}]),
            encoding="utf-8",
        )
        self.candidates.write_text(json.dumps({"a": [1.0, 0.0]}), encoding="utf-8")
        err = io.StringIO()
        with contextlib.redirect_stderr(err), contextlib.redirect_stdout(io.StringIO()):
            code = consistency.main(
                ["--samples", str(samples), "--candidates", str(self.candidates), "--dim", "2"]
            )
        self.assertEqual(code, 1, err.getvalue())
        self.assertIn("空 chunk_text", err.getvalue())
        self.assertIn("无重嵌入证据", err.getvalue())

    def test_empty_chunk_text_report_records_no_evidence(self) -> None:
        """--report-out 必须把「空正文=无证据」写进报告，不能只靠 stderr 判词。"""
        samples = self.tmp / "empty-text.json"
        samples.write_text(
            json.dumps([{"id": "a", "text": "", "existing_vector": [1.0, 0.0]}]),
            encoding="utf-8",
        )
        self.candidates.write_text(json.dumps({"a": [1.0, 0.0]}), encoding="utf-8")
        report_path = self.tmp / "report.json"
        with contextlib.redirect_stderr(io.StringIO()), contextlib.redirect_stdout(io.StringIO()):
            code = consistency.main(
                [
                    "--samples", str(samples), "--candidates", str(self.candidates),
                    "--dim", "2", "--report-out", str(report_path),
                ]
            )
        self.assertEqual(code, 1)
        report = json.loads(report_path.read_text(encoding="utf-8"))
        self.assertFalse(report["summary"]["ok"])
        self.assertEqual(report["summary"]["no_evidence"], [{"id": "a", "reason": "chunk_text 为空，无法重嵌入"}])
        self.assertEqual(report["details"][0]["status"], "NO_EVIDENCE")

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

    def test_falsy_text_is_not_replaced_by_chunk_text(self) -> None:
        """`text: 0` 或 `text: false` 是坏数据，不得被 `or` 回退成同记录里的 chunk_text。"""
        samples = consistency.normalize_samples(
            [{"id": "x", "text": 0, "chunk_text": "正文", "existing_vector": [1.0, 0.0]}]
        )
        self.assertEqual(samples[0]["text"], "0", "坏 text 不得回退成 chunk_text")

    def test_openai_style_normalizer_rejects_missing_vector(self) -> None:
        with self.assertRaises(ValueError):
            consistency.normalize_samples([{"id": "x"}])

    def test_boolean_or_string_vector_elements_are_rejected(self) -> None:
        """`[true, false]` 被 float() 收成 `[1.0, 0.0]`：旧口径坏向量算出 cosine=1.0（实测）。"""
        for vector in ([True, False], ["0.5", "0.5"], [1, True]):
            with self.assertRaises(ValueError):
                consistency.normalize_samples(
                    [{"id": "x", "text": "正文", "existing_vector": vector}]
                )
            with self.assertRaises(ValueError):
                consistency.normalize_candidates({"x": vector})
            with self.assertRaises(ValueError):
                consistency.normalize_candidates(
                    [{"id": "x", "existing_vector": vector}]
                )


class FakeResponse:
    def __init__(self, payload):
        self._payload = payload

    def raise_for_status(self):
        return None

    def json(self):
        return self._payload


class FakeQdrant:
    """按页返回的假 Qdrant：只用 post()，够 scroll_sample 用。"""

    def __init__(self, pages):
        self.pages = list(pages)
        self.calls = 0

    def post(self, path, json=None):
        page = self.pages[self.calls] if self.calls < len(self.pages) else {"points": []}
        self.calls += 1
        return FakeResponse(page)


class TestQdrantConsistency(unittest.TestCase):
    """verify_consistency_qdrant.py 的纯函数与 --fetch-only 判定（无网络）。"""

    def test_vector_len_shapes(self):
        self.assertEqual(qdrant.vector_len([1.0, 2.0]), 2)
        self.assertEqual(qdrant.vector_len({"default": [1.0] * 1024}), 1024)
        # 旧口径对空 dict 抛 StopIteration、对多字段静默取任意一个
        self.assertEqual(qdrant.vector_len({}), -1)
        self.assertEqual(qdrant.vector_len({"a": [1.0], "b": [2.0]}), -1)
        self.assertEqual(qdrant.vector_len({"default": "not-a-list"}), -1)
        self.assertEqual(qdrant.vector_len("nope"), -1)

    def test_cosine_scales_to_avoid_overflow(self):
        huge = [1e200, 1e200]
        self.assertAlmostEqual(qdrant.cosine(huge, huge), 1.0, places=12)
        self.assertIsNone(qdrant.cosine([0.0, 0.0], [1.0, 0.0]))
        self.assertIsNone(qdrant.cosine([1.0], [1.0, 2.0]))
        self.assertIsNone(qdrant.cosine([float("inf")], [1.0]))
        self.assertIsNone(qdrant.cosine(["x"], [1.0]))

    def test_fetch_only_rejects_empty_sample(self):
        self.assertTrue(qdrant.assess_fetch([], 1024))
        self.assertIn("抽样为空", qdrant.assess_fetch([], 1024)[0])

    def test_fetch_only_rejects_wrong_dim_and_empty_text(self):
        rows = [
            {"point_id": 1, "existing_vector_dim": 768, "text": "正文"},
            {"point_id": 2, "existing_vector_dim": 1024, "text": ""},
        ]
        problems = qdrant.assess_fetch(rows, 1024)
        self.assertEqual(len(problems), 2)
        self.assertIn("768", problems[0])
        self.assertIn("2", problems[1])

    def test_fetch_only_accepts_real_shape(self):
        rows = [{"point_id": i, "existing_vector_dim": 1024, "text": "法条正文"} for i in range(10)]
        self.assertEqual(qdrant.assess_fetch(rows, 1024), [])

    def test_summary_empty_is_not_ok(self):
        summary = qdrant.summarize([], 0.99)
        self.assertFalse(summary["ok"])
        self.assertIsNone(summary["avg_cosine"])

    def test_summary_requires_all_pass(self):
        rows = [
            {"dimension_match": True, "cosine_similarity": 0.999, "pass": True},
            {"dimension_match": True, "cosine_similarity": 0.5, "pass": False},
        ]
        summary = qdrant.summarize(rows, 0.99)
        self.assertFalse(summary["ok"])
        self.assertEqual(summary["passed"], 1)
        self.assertAlmostEqual(summary["min_cosine"], 0.5)

    def test_scroll_sample_pages_and_truncates(self):
        pages = [
            {"result": {"points": [{"id": 1}, {"id": 2}], "next_page_offset": "p2"}},
            {"result": {"points": [{"id": 3}, {"id": 4}], "next_page_offset": None}},
        ]
        client = FakeQdrant(pages)
        sample = qdrant.scroll_sample(client, "law_chunks_v2", 3)
        self.assertEqual([p["id"] for p in sample], [1, 2, 3])
        self.assertEqual(client.calls, 2)

    def test_scroll_sample_stops_on_empty_page(self):
        client = FakeQdrant([{"result": {"points": [], "next_page_offset": None}}])
        self.assertEqual(qdrant.scroll_sample(client, "c", 5), [])

    def test_rows_keep_named_vector_shape(self):
        points = [{
            "id": "p1",
            "payload": {"law_id": "L1", "chunk_no": 2, "chunk_text": "正文"},
            "vector": {"default": [1.0] * 8},
        }]
        rows = qdrant._rows(points, keep_vectors=True)
        self.assertEqual(rows[0]["existing_vector_dim"], 8)
        self.assertEqual(rows[0]["law_id"], "L1")
        fetched = qdrant._rows(points, keep_vectors=False)
        self.assertIsNone(fetched[0]["existing_vector"])

    def _run_main(self, argv, env):
        out, err = io.StringIO(), io.StringIO()
        with mock.patch.dict(os.environ, env, clear=False), \
             contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
            code = qdrant.main(argv)
        return code, out.getvalue(), err.getvalue()

    def test_cli_missing_qdrant_url_is_blocked(self):
        without = {k: v for k, v in os.environ.items() if k != "FDLEX_QDRANT_URL"}
        with mock.patch.dict(os.environ, without, clear=True):
            code, _, err = self._run_main(["--fetch-only"], {})
        self.assertEqual(code, 2)
        self.assertIn("FDLEX_QDRANT_URL", err)

    def test_cli_rejects_bad_sample_size_and_threshold(self):
        self.assertEqual(self._run_main(["--fetch-only", "--sample-size", "0"], {})[0], 2)
        self.assertEqual(self._run_main(["--fetch-only", "--threshold", "0"], {})[0], 2)
        self.assertEqual(self._run_main(["--fetch-only", "--threshold", "1.5"], {})[0], 2)

    def test_cli_fetch_only_reds_on_wrong_dim(self):
        client = FakeQdrant([{"result": {"points": [
            {"id": 1, "payload": {"chunk_text": "正文"}, "vector": [0.1] * 768},
        ], "next_page_offset": None}}])
        with mock.patch.object(qdrant, "qclient", return_value=client):
            code, out, err = self._run_main(["--fetch-only", "--sample-size", "1"], {"FDLEX_QDRANT_URL": "http://x"})
        self.assertEqual(code, 1, out + err)
        self.assertIn("768", err)

    def test_cli_fetch_only_reds_on_empty_sample(self):
        client = FakeQdrant([{"result": {"points": [], "next_page_offset": None}}])
        with mock.patch.object(qdrant, "qclient", return_value=client):
            code, _, err = self._run_main(["--fetch-only"], {"FDLEX_QDRANT_URL": "http://x"})
        self.assertEqual(code, 1)
        self.assertIn("抽样为空", err)

    def test_cli_fetch_only_greens_on_real_shape(self):
        points = [{"id": i, "payload": {"chunk_text": "正文"}, "vector": [0.5] * 1024} for i in range(10)]
        client = FakeQdrant([{"result": {"points": points, "next_page_offset": None}}])
        with mock.patch.object(qdrant, "qclient", return_value=client):
            code, out, _ = self._run_main(["--fetch-only"], {"FDLEX_QDRANT_URL": "http://x"})
        self.assertEqual(code, 0, out)
        self.assertIn("sampled=10", out)

    def test_fetch_only_rejects_short_sample(self):
        # 默认要 10 条；只抽到 1 条旧口径判绿——验收要「≥10 条抽样」，
        # 抽样不足等于没有证据，不能被当成「口径一致」。
        rows = [{"point_id": 1, "existing_vector_dim": 1024, "text": "正文"}]
        problems = qdrant.assess_fetch(rows, 1024, requested=10)
        self.assertEqual(len(problems), 1, problems)
        self.assertIn("抽样不足", problems[0])
        self.assertIn("1", problems[0])
        self.assertIn("10", problems[0])
        # 达到请求数不报问题；不传 requested 时保持旧调用面（只判形状）。
        ten = [{"point_id": i, "existing_vector_dim": 1024, "text": "正文"} for i in range(10)]
        self.assertEqual(qdrant.assess_fetch(ten, 1024, requested=10), [])
        self.assertEqual(qdrant.assess_fetch(ten, 1024), [])

    def test_cli_fetch_only_reds_on_short_sample(self):
        points = [{"id": 0, "payload": {"chunk_text": "正文"}, "vector": [0.5] * 1024}]
        client = FakeQdrant([{"result": {"points": points, "next_page_offset": None}}])
        with mock.patch.object(qdrant, "qclient", return_value=client):
            code, _, err = self._run_main(["--fetch-only", "--sample-size", "10"], {"FDLEX_QDRANT_URL": "http://x"})
        self.assertEqual(code, 1, err)
        self.assertIn("抽样不足", err)

    def test_cli_fetch_only_writes_report(self):
        # --fetch-only 接受 --report-out 却从不落盘：请求证据的人拿到 exit 0 + 空目录，
        # 事后无法复核「库侧抽了哪几条」。fetch-only 也必须写出报告。
        points = [{"id": i, "payload": {"chunk_text": "正文"}, "vector": [0.5] * 1024} for i in range(10)]
        client = FakeQdrant([{"result": {"points": points, "next_page_offset": None}}])
        with tempfile.TemporaryDirectory() as tmp:
            report = Path(tmp) / "fetch-report.json"
            with mock.patch.object(qdrant, "qclient", return_value=client):
                code, out, err = self._run_main(
                    ["--fetch-only", "--report-out", str(report)],
                    {"FDLEX_QDRANT_URL": "http://x"},
                )
            self.assertEqual(code, 0, out + err)
            self.assertTrue(report.is_file(), "fetch-only 未写出 --report-out 报告")
            payload = json.loads(report.read_text(encoding="utf-8"))
        self.assertEqual(payload["mode"], "fetch-only")
        self.assertEqual(payload["collection"], "law_chunks_v2")
        self.assertEqual(payload["summary"]["total_samples"], 10)
        self.assertTrue(payload["summary"]["ok"])
        self.assertEqual(len(payload["details"]), 10)

    def test_cli_fetch_only_report_write_failure_is_blocked(self):
        points = [{"id": i, "payload": {"chunk_text": "正文"}, "vector": [0.5] * 1024} for i in range(10)]
        client = FakeQdrant([{"result": {"points": points, "next_page_offset": None}}])
        with tempfile.TemporaryDirectory() as tmp:
            with mock.patch.object(qdrant, "qclient", return_value=client):
                code, _, err = self._run_main(
                    ["--fetch-only", "--report-out", tmp],  # 目录不能当文件写
                    {"FDLEX_QDRANT_URL": "http://x"},
                )
        self.assertEqual(code, 2, err)
        self.assertIn("报告写入失败", err)

    def _run_compare(self, points, argv, report_out=None):
        """正式比对通道（无网络）：假 Qdrant + 假本地编码器（恒返回点内向量）。"""
        vector = list(points[0]["vector"]) if points else [1.0, 0.0]

        class FakeAdapter:
            def __init__(self, **kwargs):
                pass

            def encode_documents(self, texts):
                return [list(vector) for _ in texts]

        adapter_mod = types.ModuleType("embedding.local_adapter")
        adapter_mod.LocalEmbeddingAdapter = FakeAdapter
        pkg = types.ModuleType("embedding")
        pkg.__path__ = []
        client = FakeQdrant([{"result": {"points": points, "next_page_offset": None}}])
        full_argv = list(argv)
        if report_out is not None:
            full_argv += ["--report-out", str(report_out)]
        with mock.patch.object(qdrant, "qclient", return_value=client), \
             mock.patch.dict(sys.modules, {"embedding": pkg, "embedding.local_adapter": adapter_mod}), \
             mock.patch.dict(os.environ, {"FDLEX_QDRANT_URL": "http://x", "FDLEX_EMBED_DIM": "2"}, clear=False):
            return self._run_main(full_argv, {})

    def test_formal_compare_rejects_short_sample(self):
        # 正式通道旧口径只判「抽到的都过阈值」：--sample-size 10 只抽到 1 条仍 exit 0。
        points = [{"id": 1, "payload": {"chunk_text": "正文"}, "vector": [1.0, 0.0]}]
        with tempfile.TemporaryDirectory() as tmp:
            report = Path(tmp) / "compare-report.json"
            code, out, err = self._run_compare(points, ["--sample-size", "10"], report_out=report)
            self.assertEqual(code, 1, out + err)
            self.assertIn("抽样不足", err)
            payload = json.loads(report.read_text(encoding="utf-8"))
        self.assertEqual(payload["mode"], "compare")
        self.assertFalse(payload["summary"]["ok"])

    def test_formal_compare_rejects_empty_chunk_text(self):
        # 空 chunk_text = 没有可重嵌入正文；旧口径照样喂编码器并判一致 exit 0。
        points = [{"id": 2, "payload": {"chunk_text": ""}, "vector": [1.0, 0.0]}]
        code, out, err = self._run_compare(points, ["--sample-size", "1"])
        self.assertEqual(code, 1, out + err)
        self.assertIn("chunk_text 为空", err)

    def test_formal_compare_greens_on_full_matching_sample(self):
        points = [
            {"id": i, "payload": {"chunk_text": "法条正文"}, "vector": [1.0, 0.0]}
            for i in range(2)
        ]
        with tempfile.TemporaryDirectory() as tmp:
            report = Path(tmp) / "compare-report.json"
            code, out, err = self._run_compare(points, ["--sample-size", "2"], report_out=report)
            self.assertEqual(code, 0, out + err)
            payload = json.loads(report.read_text(encoding="utf-8"))
        self.assertTrue(payload["summary"]["ok"])
        self.assertEqual(payload["summary"]["passed"], 2)


if __name__ == "__main__":
    unittest.main()
