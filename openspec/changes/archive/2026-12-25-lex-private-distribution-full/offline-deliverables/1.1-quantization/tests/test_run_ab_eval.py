#!/usr/bin/env python3
"""A/B 评测运行器单测：手算指标 + 判定 + 「不许编数」的渲染纪律。

跑法：
    python3 offline-deliverables/1.1-quantization/tests/test_run_ab_eval.py -v
"""
from __future__ import annotations

import contextlib
import importlib.util
import io
import json
import math
import sys
import tempfile
import unittest
from pathlib import Path

TESTS_DIR = Path(__file__).resolve().parent
DELIVERABLE_DIR = TESTS_DIR.parent
SCRIPT = DELIVERABLE_DIR / "scripts" / "run-ab-eval.py"
TEMPLATE = DELIVERABLE_DIR / "templates" / "model-ab-eval.md.template"

_spec = importlib.util.spec_from_file_location("run_ab_eval", SCRIPT)
ab = importlib.util.module_from_spec(_spec)
assert _spec and _spec.loader
_spec.loader.exec_module(ab)  # 文件名带连字符，不能直接 import


def all_pass_scores() -> dict:
    return {
        "recall@1": {"baseline": [1.0, 1.0], "candidate": [1.0, 1.0]},
        "recall@5": {"baseline": [1.0, 1.0], "candidate": [1.0, 1.0]},
        "mrr": {"baseline": [1.0, 1.0], "candidate": [1.0, 1.0]},
        "case_recall@1": {"baseline": [1.0, 1.0], "candidate": [1.0, 1.0]},
        "ndcg@10": {"baseline": [1.0, 1.0], "candidate": [1.0, 1.0]},
        "bleu": {"baseline": [0.5, 0.5], "candidate": [0.5, 0.5]},
        "rouge_l": {"baseline": [0.6, 0.6], "candidate": [0.6, 0.6]},
        "citation_accuracy": {"baseline": [0.9, 0.9], "candidate": [0.9, 0.9]},
        "hallucination_rate": {"baseline": [0.1, 0.1], "candidate": [0.1, 0.1]},
        "review_accuracy": {"baseline": [0.8, 0.8], "candidate": [0.8, 0.8]},
        "review_recall": {"baseline": [0.8, 0.8], "candidate": [0.8, 0.8]},
        "provenance_completeness": {"baseline": [1.0, 1.0], "candidate": [1.0, 1.0]},
    }


class TestRetrievalMetrics(unittest.TestCase):
    def test_recall_at_1(self) -> None:
        self.assertEqual(ab.recall_at_k(["b", "a"], ["b"], 1), 1.0)
        self.assertEqual(ab.recall_at_k(["a", "b"], ["b"], 1), 0.0)

    def test_recall_at_5_partial(self) -> None:
        self.assertEqual(ab.recall_at_k(["x", "g1", "y"], ["g1", "g2"], 5), 0.5)

    def test_empty_gold_is_undefined_not_zero(self) -> None:
        self.assertIsNone(ab.recall_at_k(["a"], [], 1))
        self.assertIsNone(ab.reciprocal_rank(["a"], []))
        self.assertIsNone(ab.ndcg_at_k(["a"], [], 10))

    def test_mrr(self) -> None:
        self.assertEqual(ab.reciprocal_rank(["x", "g"], ["g"]), 0.5)
        self.assertEqual(ab.reciprocal_rank(["x", "y"], ["g"]), 0.0)

    def test_ndcg_hand_computed(self) -> None:
        self.assertAlmostEqual(ab.ndcg_at_k(["g"], ["g"], 10), 1.0)
        expected = (1 / math.log2(2)) / (1 / math.log2(2) + 1 / math.log2(3))
        self.assertAlmostEqual(ab.ndcg_at_k(["g1", "x"], ["g1", "g2"], 10), expected)

    def test_score_retrieval_shape(self) -> None:
        scores = ab.score_retrieval(["g1", "x"], ["g1"])
        self.assertEqual(set(scores), {"recall@1", "recall@5", "mrr", "ndcg@10"})
        self.assertEqual(scores["recall@1"], 1.0)


class TestPaired(unittest.TestCase):
    def test_skips_none_pairs(self) -> None:
        deltas = ab.paired_deltas([1.0, None, 0.5], [0.9, 0.9, 0.7])
        self.assertEqual(len(deltas), 2)
        self.assertAlmostEqual(deltas[0], -0.1, places=12)
        self.assertAlmostEqual(deltas[1], 0.2, places=12)

    def test_length_mismatch_raises(self) -> None:
        with self.assertRaises(ValueError):
            ab.paired_deltas([1.0], [1.0, 2.0])

    def test_all_none_raises(self) -> None:
        with self.assertRaises(ValueError):
            ab.paired_deltas([None, None], [1.0, 2.0])

    def test_bootstrap_is_deterministic_and_brackets_mean(self) -> None:
        deltas = [0.1, -0.05, 0.2, 0.0, 0.15]
        first = ab.bootstrap_ci(deltas, iterations=500, seed=7)
        second = ab.bootstrap_ci(deltas, iterations=500, seed=7)
        self.assertEqual(first, second)
        average = sum(deltas) / len(deltas)
        self.assertLessEqual(first[0], average)
        self.assertGreaterEqual(first[1], average)


class TestJudge(unittest.TestCase):
    def test_min_rule_boundary(self) -> None:
        self.assertEqual(ab.judge("recall@1", 1.0, 0.98)["verdict"], "PASS")
        self.assertEqual(ab.judge("recall@1", 1.0, 0.979)["verdict"], "FAIL")

    def test_max_rule_for_hallucination(self) -> None:
        self.assertEqual(ab.judge("hallucination_rate", 0.10, 0.12)["verdict"], "FAIL")
        self.assertEqual(ab.judge("hallucination_rate", 0.10, 0.10)["verdict"], "PASS")

    def test_min_abs_rule(self) -> None:
        self.assertEqual(ab.judge("provenance_completeness", 1.0, 1.0)["verdict"], "PASS")
        self.assertEqual(ab.judge("provenance_completeness", 1.0, 0.99)["verdict"], "FAIL")

    def test_provenance_requires_full_coverage_not_parity(self) -> None:
        # 模板门槛是「= 100%」：基线本身 0.9 时 0.9 也不达标（旧口径判 PASS）
        self.assertEqual(ab.judge("provenance_completeness", 0.9, 0.9)["verdict"], "FAIL")
        self.assertEqual(ab.judge("provenance_completeness", 0.0, 1.0)["verdict"], "PASS")

    def test_non_finite_measurement_is_not_measured(self) -> None:
        # JSON 1e999 → inf：旧口径 inf>=inf 判 PASS
        self.assertEqual(ab.judge("recall@1", math.inf, math.inf)["verdict"], "NOT_MEASURED")
        self.assertEqual(ab.judge("recall@1", -math.inf, -math.inf)["verdict"], "NOT_MEASURED")
        self.assertEqual(ab.judge("recall@1", math.nan, 1.0)["verdict"], "NOT_MEASURED")

    def test_unknown_metric_is_record_only(self) -> None:
        self.assertEqual(ab.judge("tokens_per_sec", 10, 12)["verdict"], "RECORD_ONLY")

    def test_missing_value_is_not_measured(self) -> None:
        self.assertEqual(ab.judge("recall@1", 1.0, None)["verdict"], "NOT_MEASURED")


class TestProvenanceProblem(unittest.TestCase):
    def test_placeholder_values_are_not_evidence(self) -> None:
        prov = {key: "NOT_MEASURED" for key in ab.PROVENANCE_FIELDS}
        prov["measured_at"] = "2026-12-22T10:00:00Z"
        problem = ab.provenance_problem(prov)
        self.assertIsNotNone(problem)
        self.assertIn("占位", problem)
        for key in ab.PROVENANCE_FIELDS:
            if key != "measured_at":
                self.assertIn(key, problem)

    def test_real_values_stay_clean(self) -> None:
        prov = {
            "gpu_spec": "NVIDIA RTX6000D 86GB",
            "cuda_version": "12.1",
            "dataset_version": "lex-ab-2026-12",
            "baseline_model": "lex-drafter-a-fp16",
            "candidate_model": "lex-drafter-a-awq4",
            "measured_at": "2026-12-22T10:00:00Z",
        }
        self.assertIsNone(ab.provenance_problem(prov))


class TestSummarize(unittest.TestCase):
    def test_all_measured_and_passing(self) -> None:
        summary = ab.summarize_scores(all_pass_scores(), iterations=200)
        self.assertEqual(summary["overall_verdict"], "pass")
        self.assertEqual(summary["failed_metrics"], [])
        self.assertEqual(summary["missing_required_metrics"], [])
        self.assertEqual(summary["metrics"]["recall@1"]["wins"], 0)
        self.assertEqual(summary["metrics"]["recall@1"]["ties"], 2)

    def test_one_failure_flips_overall(self) -> None:
        scores = all_pass_scores()
        scores["bleu"] = {"baseline": [0.5, 0.5], "candidate": [0.4, 0.4]}
        summary = ab.summarize_scores(scores, iterations=200)
        self.assertEqual(summary["overall_verdict"], "fail")
        self.assertEqual(summary["failed_metrics"], ["bleu"])

    def test_missing_task_family_is_not_measured(self) -> None:
        scores = all_pass_scores()
        del scores["provenance_completeness"]
        summary = ab.summarize_scores(scores, iterations=200)
        self.assertEqual(summary["overall_verdict"], "not_measured")
        self.assertEqual(summary["missing_required_metrics"], ["provenance_completeness"])

    def test_retrieval_only_is_never_pass(self) -> None:
        predictions = [
            {
                "task": "statute_retrieval",
                "id": "s1",
                "gold_ids": ["g1"],
                "baseline_ranked": ["g1"],
                "candidate_ranked": ["g1"],
            }
        ]
        summary = ab.summarize_scores(
            ab.compute_from_predictions(predictions), iterations=100
        )
        self.assertEqual(summary["overall_verdict"], "not_measured")
        self.assertIn("bleu", summary["missing_required_metrics"])

    def test_compute_from_predictions_drops_one_sided_metrics(self) -> None:
        predictions = [
            {
                "id": "s1",
                "gold_ids": ["g1"],
                "baseline_ranked": ["g1"],
                "candidate_ranked": ["g1"],
            }
        ]
        scores = ab.compute_from_predictions(predictions)
        self.assertEqual(scores["recall@1"]["baseline"], [1.0])
        self.assertEqual(scores["recall@1"]["candidate"], [1.0])

    def test_paired_count_excludes_undefined_samples(self) -> None:
        scores = {
            "recall@1": {"baseline": [1.0, None, 0.0], "candidate": [1.0, 1.0, 0.0]},
        }
        summary = ab.summarize_scores(
            scores, iterations=100, required_metrics=("recall@1",)
        )
        self.assertEqual(summary["metrics"]["recall@1"]["paired_n"], 2)

    def test_one_sided_records_are_not_paired_across_samples(self) -> None:
        # 旧口径把样本 0 的 baseline 与样本 1 的 candidate 配成一对并判 PASS
        predictions = [
            {"gold_ids": ["g1"], "baseline_ranked": ["g1"]},
            {"gold_ids": ["g2"], "candidate_ranked": ["g2"]},
        ]
        self.assertEqual(ab.compute_from_predictions(predictions), {})

    def test_string_gold_ids_or_ranked_are_rejected(self) -> None:
        """`gold_ids: "g"` / `baseline_ranked: "g"` 是字符串不是数组：

        旧口径逐字符迭代，把 `gold_ids="g"` + `ranked="g"` 算成 recall@1=1.0（实测），
        形状坏的预测被当成满分测量。必须按输入错误拒绝（CLI exit 2）。
        """
        bad_predictions = [
            {"gold_ids": "g", "baseline_ranked": "g", "candidate_ranked": "g"},
            {"gold_ids": ["g"], "baseline_ranked": "g", "candidate_ranked": ["g"]},
            {"gold_ids": ["g"], "baseline_ranked": ["g"], "candidate_ranked": "g"},
        ]
        for prediction in bad_predictions:
            with self.assertRaises(ValueError):
                ab.compute_from_predictions([prediction])


class TestCliInputHardening(unittest.TestCase):
    def test_non_finite_scores_cannot_reach_pass(self) -> None:
        # 非有限分数是**坏输入**（json 的 1e999 解析成 inf），不是「没测到」：
        # 形状闸在算均值前拒绝，CLI 具名 exit 2。旧口径给 NOT_MEASURED(3) 甚至 PASS(0)。
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "inf.json"
            metrics = [
                "recall@1", "recall@5", "mrr", "ndcg@10", "case_recall@1", "bleu",
                "rouge_l", "citation_accuracy", "hallucination_rate",
                "review_accuracy", "review_recall", "provenance_completeness",
            ]
            path.write_text(
                json.dumps({m: {"baseline": [1e999], "candidate": [1e999]} for m in metrics}),
                encoding="utf-8",
            )
            err = io.StringIO()
            with contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(err):
                code = ab.main(["--scores", str(path)])
        self.assertEqual(code, 2)
        self.assertIn("有限值", err.getvalue())
        self.assertNotIn("Traceback", err.getvalue())

    def test_boolean_scores_are_rejected_not_read_as_one(self) -> None:
        """`[true, true]` 被旧口径读成均值 1.0：11 个指标全 PASS、配 provenance 后整体 pass。

        布尔是 int 子类，`float(True)==1.0`；测量值不能是布尔。
        """
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "bool.json"
            path.write_text(
                json.dumps({m: {"baseline": [True], "candidate": [True]} for m in ab.METRIC_RULES}),
                encoding="utf-8",
            )
            err = io.StringIO()
            with contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(err):
                code = ab.main(["--scores", str(path)])
        self.assertEqual(code, 2)
        self.assertIn("布尔", err.getvalue())

    def test_string_scores_are_rejected(self) -> None:
        """字符串分数 `"1.0"` 旧口径 float() 成功并当真测量（测得 pass）。"""
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "str.json"
            path.write_text(
                json.dumps({m: {"baseline": ["1.0"], "candidate": ["1.0"]} for m in ab.METRIC_RULES}),
                encoding="utf-8",
            )
            err = io.StringIO()
            with contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(err):
                code = ab.main(["--scores", str(path)])
        self.assertEqual(code, 2)
        self.assertIn("字符串", err.getvalue())

    def test_malformed_scores_exit_2_not_traceback(self) -> None:
        for payload in ('[]', '{"recall@1": {"baseline": 1.0, "candidate": 1.0}}'):
            with tempfile.TemporaryDirectory() as tmp:
                path = Path(tmp) / "bad.json"
                path.write_text(payload, encoding="utf-8")
                err = io.StringIO()
                with contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(err):
                    code = ab.main(["--scores", str(path)])
            self.assertEqual(code, 2, payload)
            self.assertIn("输入无效", err.getvalue())

    def test_deeply_nested_scores_exit_2_not_traceback(self) -> None:
        # json.loads 对超深嵌套抛 RecursionError；旧口径未捕获 → 裸栈 exit 1
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "deep.json"
            path.write_text("[" * 200000 + "]" * 200000, encoding="utf-8")
            err = io.StringIO()
            with contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(err):
                code = ab.main(["--scores", str(path)])
        self.assertEqual(code, 2)
        self.assertIn("输入无效", err.getvalue())
        self.assertNotIn("Traceback", err.getvalue())

    def test_zero_iterations_rejected(self) -> None:
        err = io.StringIO()
        with contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(err):
            code = ab.main(["--scores", "x.json", "--iterations", "0"])
        self.assertEqual(code, 2)
        self.assertIn("iterations", err.getvalue())


class TestRender(unittest.TestCase):
    def test_missing_placeholder_becomes_not_measured(self) -> None:
        rendered = ab.render_report("A={{ALPHA}} B={{BETA}}", {"ALPHA": 1.0})
        self.assertIn("A=1.000000", rendered["text"])
        self.assertIn(f"B={ab.NOT_MEASURED}", rendered["text"])
        self.assertEqual(rendered["missing"], ["BETA"])

    def test_zero_is_not_treated_as_missing(self) -> None:
        rendered = ab.render_report("{{ALPHA}}", {"ALPHA": 0.0})
        self.assertEqual(rendered["missing"], [])
        self.assertIn("0.000000", rendered["text"])

    def test_real_template_renders_without_fabricating(self) -> None:
        summary = ab.summarize_scores(all_pass_scores(), iterations=100)
        rendered = ab.render_report(
            TEMPLATE.read_text(encoding="utf-8"), ab.build_values(summary)
        )
        self.assertEqual(rendered["missing"][0], "AWQ_RECOMMENDATION")
        self.assertIn("NOT_MEASURED", rendered["text"])  # GPU 侧元数据未实测
        self.assertNotIn("{{", rendered["text"])

    def test_gate_block_carries_verdict(self) -> None:
        block = ab.gate_block("not_measured")
        self.assertIn("gate-verdict", block)
        self.assertIn("not_measured", block)
        self.assertNotIn("reviewed_at", block)

    def test_gate_block_only_records_measured_time(self) -> None:
        block = ab.gate_block(
            "pass", "2026-12-22T10:00:00Z",
            {"path": "scores.json", "sha256": "a" * 64, "measured_at": "2026-12-22T10:00:00Z"},
        )
        self.assertIn('"reviewed_at": "2026-12-22T10:00:00Z"', block)
        self.assertIn('"evidence_ref"', block)


class TestCli(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self.tmp = Path(self._tmp.name)

    def tearDown(self) -> None:
        self._tmp.cleanup()

    def _run(self, scores: dict, provenance: dict | None = None) -> tuple:
        scores_path = self.tmp / "scores.json"
        scores_path.write_text(json.dumps(scores), encoding="utf-8")
        report_path = self.tmp / "report.md"
        summary_path = self.tmp / "summary.json"
        argv = [
            "--scores",
            str(scores_path),
            "--template",
            str(TEMPLATE),
            "--output",
            str(report_path),
            "--summary-out",
            str(summary_path),
            "--iterations",
            "100",
        ]
        if provenance is not None:
            prov_path = self.tmp / "provenance.json"
            prov_path.write_text(json.dumps(provenance), encoding="utf-8")
            argv += ["--provenance", str(prov_path)]
        out, err = io.StringIO(), io.StringIO()
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
            code = ab.main(argv)
        return code, report_path, summary_path, out.getvalue(), err.getvalue()

    def _provenance(self) -> dict:
        return {
            "gpu_spec": "NVIDIA RTX6000D 86GB",
            "cuda_version": "12.1",
            "dataset_version": "lex-ab-2026-12",
            "baseline_model": "lex-drafter-a-fp16",
            "candidate_model": "lex-drafter-a-awq4",
            "measured_at": "2026-12-22T10:00:00Z",
        }

    def test_metrics_without_provenance_cannot_be_pass(self) -> None:
        """只有自报分数、没有 GPU/数据集/测量时间：判定必须降到 not_measured。"""
        code, report, summary_path, _, _ = self._run(all_pass_scores())
        self.assertEqual(code, 3)
        text = report.read_text(encoding="utf-8")
        self.assertIn('"ab_eval_verdict": "not_measured"', text)
        self.assertNotIn('"ab_eval_verdict": "pass"', text)
        # 没证据时不得写「今天」当审计时间
        self.assertNotIn("reviewed_at", text)
        summary = json.loads(summary_path.read_text(encoding="utf-8"))
        self.assertEqual(summary["metric_verdict"], "pass")
        self.assertEqual(summary["overall_verdict"], "not_measured")

    def test_measured_pass_carries_evidence_ref(self) -> None:
        code, report, summary_path, out, _ = self._run(all_pass_scores(), self._provenance())
        self.assertEqual(code, 0, out)
        text = report.read_text(encoding="utf-8")
        self.assertIn('"ab_eval_verdict": "pass"', text)
        self.assertIn('"reviewed_at": "2026-12-22T10:00:00Z"', text)
        self.assertIn('"evidence_ref"', text)
        summary = json.loads(summary_path.read_text(encoding="utf-8"))
        self.assertEqual(summary["overall_verdict"], "pass")
        self.assertEqual(summary["input_kind"], "scores")
        self.assertEqual(summary["evidence_ref"]["measured_at"], "2026-12-22T10:00:00Z")
        self.assertRegex(summary["evidence_ref"]["sha256"], r"^[0-9a-f]{64}$")

    def test_not_measured_exit_three(self) -> None:
        scores = all_pass_scores()
        del scores["hallucination_rate"]
        code, report, _, _, err = self._run(scores, self._provenance())
        self.assertEqual(code, 3)
        self.assertIn("NOT_MEASURED", report.read_text(encoding="utf-8"))
        self.assertIn("WARN", err)

    def test_fail_exit_one(self) -> None:
        scores = all_pass_scores()
        scores["citation_accuracy"] = {"baseline": [0.9, 0.9], "candidate": [0.5, 0.5]}
        code, report, _, _, _ = self._run(scores, self._provenance())
        self.assertEqual(code, 1)
        self.assertIn('"ab_eval_verdict": "fail"', report.read_text(encoding="utf-8"))

    def test_incomplete_provenance_cannot_be_pass(self) -> None:
        """provenance 缺 GPU 或 measured_at：不完整元数据不能当测量证据。"""
        prov = self._provenance()
        prov["gpu_spec"] = "  "
        code, report, _, _, _ = self._run(all_pass_scores(), prov)
        self.assertEqual(code, 3)
        self.assertIn('"ab_eval_verdict": "not_measured"', report.read_text(encoding="utf-8"))

    def test_unparsable_measured_at_cannot_be_pass(self) -> None:
        prov = self._provenance()
        prov["measured_at"] = "not-a-date"
        code, report, _, _, _ = self._run(all_pass_scores(), prov)
        self.assertEqual(code, 3)
        self.assertIn('"ab_eval_verdict": "not_measured"', report.read_text(encoding="utf-8"))

    def test_future_measured_at_cannot_be_pass(self) -> None:
        """measured_at 晚于当前日期（时区错/口径时间造假）：旧口径仍 overall=pass exit 0。

        构建闸 quantization_gate._future_date_problem 对 reviewed_at 已判「晚于当前
        日期即不成立（不设宽限）」；A/B 脚本自己在 measured_at=2999 时仍写 pass + exit 0，
        同一份报告在闸红、在脚本绿，口径不一致。
        """
        prov = self._provenance()
        prov["measured_at"] = "2999-01-01T00:00:00Z"
        code, report, summary_path, _, _ = self._run(all_pass_scores(), prov)
        self.assertEqual(code, 3)
        text = report.read_text(encoding="utf-8")
        self.assertIn('"ab_eval_verdict": "not_measured"', text)
        self.assertNotIn('"ab_eval_verdict": "pass"', text)
        summary = json.loads(summary_path.read_text(encoding="utf-8"))
        self.assertEqual(summary["overall_verdict"], "not_measured")
        self.assertIn("measured_at", " ".join(summary["verdict_reasons"]))

    def test_placeholder_provenance_cannot_be_pass(self) -> None:
        """六个字段全填 NOT_MEASURED 的 provenance 是占位不是证据：旧口径给 pass + exit 0。

        实测：`gpu_spec/cuda_version/dataset_version/baseline_model/candidate_model` 全写
        `NOT_MEASURED`、`measured_at` 写一个合法时间，12 指标全 pass → overall=pass、
        gate-verdict `ab_eval_verdict: pass`、exit 0，构建闸会接收这份「没测过」的报告。
        """
        prov = {key: "NOT_MEASURED" for key in ab.PROVENANCE_FIELDS}
        prov["measured_at"] = "2026-12-22T10:00:00Z"
        code, report, summary_path, _, _ = self._run(all_pass_scores(), prov)
        self.assertEqual(code, 3)
        text = report.read_text(encoding="utf-8")
        self.assertIn('"ab_eval_verdict": "not_measured"', text)
        self.assertNotIn('"ab_eval_verdict": "pass"', text)
        summary = json.loads(summary_path.read_text(encoding="utf-8"))
        self.assertEqual(summary["overall_verdict"], "not_measured")
        self.assertIn("占位", " ".join(summary["verdict_reasons"]))

    def test_lowercase_and_spaced_placeholder_provenance_cannot_be_pass(self) -> None:
        """占位值大小写/空格变体也要判出来：`not_measured` / ` NOT MEASURED ` 都是占位。"""
        prov = self._provenance()
        prov["gpu_spec"] = "not_measured"
        prov["cuda_version"] = " NOT MEASURED "
        problem = ab.provenance_problem(prov)
        self.assertIsNotNone(problem)
        self.assertIn("gpu_spec", problem)
        self.assertIn("cuda_version", problem)

    def test_check_artifacts_reports_blocked(self) -> None:
        out, err = io.StringIO(), io.StringIO()
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
            code = ab.main(["--check-artifacts", str(self.tmp)])
        self.assertEqual(code, 2)
        self.assertIn("BLOCKED_ENV", err.getvalue())

    def _call(self, argv):
        out, err = io.StringIO(), io.StringIO()
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
            code = ab.main(argv)
        return code, out.getvalue(), err.getvalue()

    def _scores_file(self, scores: dict) -> Path:
        path = self.tmp / "scores.json"
        path.write_text(json.dumps(scores), encoding="utf-8")
        return path

    def test_bad_template_is_input_error_exit_two_not_quality_fail(self) -> None:
        """坏模板不得冒充 quality=fail（exit 1）；目录/缺文件都必须具名 exit 2。"""
        scores = self._scores_file(all_pass_scores())
        report = self.tmp / "report.md"
        for bad in (self.tmp, self.tmp / "nope.md"):
            code, _, err = self._call(
                [
                    "--scores",
                    str(scores),
                    "--template",
                    str(bad),
                    "--output",
                    str(report),
                    "--iterations",
                    "100",
                ]
            )
            self.assertEqual(code, 2, err)
            self.assertIn("模板读取失败", err)
            self.assertNotIn("Traceback", err)
            self.assertFalse(report.exists())

    def test_non_utf8_template_exits_two_not_traceback(self) -> None:
        scores = self._scores_file(all_pass_scores())
        bad = self.tmp / "bad.md"
        bad.write_bytes(b"\xff\xfe")
        report = self.tmp / "report.md"
        code, _, err = self._call(
            [
                "--scores",
                str(scores),
                "--template",
                str(bad),
                "--output",
                str(report),
                "--iterations",
                "100",
            ]
        )
        self.assertEqual(code, 2, err)
        self.assertIn("模板读取失败", err)
        self.assertNotIn("Traceback", err)
        self.assertFalse(report.exists())

    def test_output_write_failure_exits_two_not_quality_fail(self) -> None:
        scores = self._scores_file(all_pass_scores())
        blocker = self.tmp / "blocked"
        blocker.write_text("file not dir", encoding="utf-8")
        code, _, err = self._call(
            [
                "--scores",
                str(scores),
                "--template",
                str(TEMPLATE),
                "--output",
                str(blocker / "report.md"),
                "--iterations",
                "100",
            ]
        )
        self.assertEqual(code, 2, err)
        self.assertIn("报告写入失败", err)
        self.assertNotIn("Traceback", err)

    def test_summary_out_write_failure_exits_two_not_traceback(self) -> None:
        scores = self._scores_file(all_pass_scores())
        report = self.tmp / "report.md"
        code, _, err = self._call(
            [
                "--scores",
                str(scores),
                "--template",
                str(TEMPLATE),
                "--output",
                str(report),
                "--summary-out",
                str(self.tmp),  # 目录：写摘要必失败
                "--iterations",
                "100",
            ]
        )
        self.assertEqual(code, 2, err)
        self.assertIn("摘要写入失败", err)
        self.assertNotIn("Traceback", err)


if __name__ == "__main__":
    unittest.main()
