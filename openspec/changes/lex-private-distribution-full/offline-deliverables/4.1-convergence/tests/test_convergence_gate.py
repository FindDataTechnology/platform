#!/usr/bin/env python3
"""4.1 收敛闸单测：记录必须带证据、布尔必须真是 true、provenance 空样本不得 PASS。

跑法：
    python3 offline-deliverables/4.1-convergence/tests/test_convergence_gate.py -v
"""
from __future__ import annotations

import contextlib
import importlib.util
import io
import json
import sys
import tempfile
import unittest
from contextlib import redirect_stdout
from datetime import datetime, timezone
from pathlib import Path

TESTS_DIR = Path(__file__).resolve().parent
DELIVERABLE_DIR = TESTS_DIR.parent
SCRIPT = DELIVERABLE_DIR / "scripts" / "convergence_gate.py"
SAMPLE = DELIVERABLE_DIR / "sample"

_spec = importlib.util.spec_from_file_location("convergence_gate", SCRIPT)
cg = importlib.util.module_from_spec(_spec)
assert _spec and _spec.loader
_spec.loader.exec_module(cg)  # 文件名带连字符

NOW = datetime(2026, 12, 10, tzinfo=timezone.utc)


def good_record() -> dict:
    return {
        "preconditions": {key: {"confirmed": True, "evidence": f"notes/{key}.md"} for key in cg.PRECONDITIONS},
        "steps": {key: {"done": True, "evidence": f"notes/{key}.log"} for key in cg.STEPS},
        "acceptance": {
            "V1": {"passed": True, "evidence": "e2e/new-open.txt"},
            "V2": {"passed": True, "evidence": "metering/legal-callers.csv"},
            "V3": {"passed": True, "evidence": "reports/provenance.json"},
            "V4": {"passed": True, "evidence": "migration/progress.csv", "migration_rate": 0.95},
        },
    }


def good_provenance() -> dict:
    # check_provenance 的产物形状：expected_source / unique_queries / namespaces 自
    # 第一版就必带（min_samples 是后加的，允许旧产物缺）。
    return {
        "ok": True,
        "expected_source": "lex-legal",
        "min_samples": 100,
        "sample_count": 100,
        "unique_queries": 100,
        "namespaces": ["lex"],
        "errors": [],
    }


def sample(**overrides) -> dict:
    row = {
        "query_id": "q-1",
        "tool": "law_search",
        "source": "lex-legal",
        "stable_id": "lex:law:0001",
        "as_of": "2026-12-01T00:00:00Z",
    }
    row.update(overrides)
    return row


class GateTest(unittest.TestCase):
    def test_all_green_is_go(self) -> None:
        result = cg.evaluate_gate(good_record(), good_provenance(), NOW)
        self.assertEqual(result["verdict"], "GO")
        self.assertEqual(result["blockers"], [])

    def test_missing_precondition_is_named(self) -> None:
        record = good_record()
        del record["preconditions"]["PRE-02"]
        result = cg.evaluate_gate(record, good_provenance(), NOW)
        self.assertEqual(result["verdict"], "NO-GO")
        self.assertIn("PRE-02", [b["id"] for b in result["blockers"]])

    def test_string_true_is_not_confirmed(self) -> None:
        record = good_record()
        record["preconditions"]["PRE-01"]["confirmed"] = "true"
        result = cg.evaluate_gate(record, good_provenance(), NOW)
        self.assertIn({"id": "PRE-01", "code": "NOT_CONFIRMED", "detail": None}, result["blockers"])

    def test_confirmed_without_evidence_is_blocked(self) -> None:
        record = good_record()
        record["preconditions"]["PRE-03"]["evidence"] = "   "
        result = cg.evaluate_gate(record, good_provenance(), NOW)
        codes = {(b["id"], b["code"]) for b in result["blockers"]}
        self.assertIn(("PRE-03", "EVIDENCE_MISSING"), codes)

    def test_undone_step_is_blocked(self) -> None:
        record = good_record()
        record["steps"]["S3.2"]["done"] = False
        result = cg.evaluate_gate(record, good_provenance(), NOW)
        self.assertIn("S3.2", [b["id"] for b in result["blockers"]])

    def test_unpassed_acceptance_is_blocked(self) -> None:
        record = good_record()
        record["acceptance"]["V2"]["passed"] = False
        result = cg.evaluate_gate(record, good_provenance(), NOW)
        self.assertIn("V2", [b["id"] for b in result["blockers"]])

    def test_migration_rate_below_threshold(self) -> None:
        record = good_record()
        record["acceptance"]["V4"]["migration_rate"] = 0.89
        result = cg.evaluate_gate(record, good_provenance(), NOW)
        self.assertIn("MIGRATION_RATE_LOW", [b["code"] for b in result["blockers"]])

    def test_migration_rate_string_is_missing(self) -> None:
        record = good_record()
        record["acceptance"]["V4"]["migration_rate"] = "0.95"
        result = cg.evaluate_gate(record, good_provenance(), NOW)
        self.assertIn("MIGRATION_RATE_MISSING", [b["code"] for b in result["blockers"]])

    def test_non_finite_migration_rate_is_missing(self) -> None:
        # Python json.loads 接受非标准 NaN/Infinity；NaN < 0.9 为 False，旧口径直接 GO
        for rate in (float("nan"), float("inf"), float("-inf")):
            record = good_record()
            record["acceptance"]["V4"]["migration_rate"] = rate
            result = cg.evaluate_gate(record, good_provenance(), NOW)
            self.assertEqual(result["verdict"], "NO-GO")
            self.assertIn("MIGRATION_RATE_MISSING", [b["code"] for b in result["blockers"]])

    def test_provenance_report_missing_blocks_v3(self) -> None:
        result = cg.evaluate_gate(good_record(), None, NOW)
        self.assertIn("PROVENANCE_REPORT_MISSING", [b["code"] for b in result["blockers"]])

    def test_provenance_mismatch_blocks_v3(self) -> None:
        # 失败报告同样是 check_provenance 产物：ok=false 时也带全形状（sample_count=0 等）。
        report = dict(good_provenance(), ok=False, sample_count=0, unique_queries=0,
                      namespaces=[], errors=[{"code": "AS_OF_EMPTY"}])
        result = cg.evaluate_gate(good_record(), report, NOW)
        self.assertIn("PROVENANCE_MISMATCH", [b["code"] for b in result["blockers"]])

    def test_one_key_provenance_report_is_not_evidence(self) -> None:
        # 实测旧口径：{"ok": true} 单键对象直接给 GO
        result = cg.evaluate_gate(good_record(), {"ok": True}, NOW)
        self.assertEqual(result["verdict"], "NO-GO")
        self.assertIn("PROVENANCE_REPORT_INVALID", [b["code"] for b in result["blockers"]])

    def test_ok_true_with_zero_samples_is_not_evidence(self) -> None:
        # check_provenance 在 0 样本时必带 NO_SAMPLES 且 ok=false；自称 ok 的 0 样本是篡改件
        result = cg.evaluate_gate(
            good_record(), {"ok": True, "sample_count": 0, "errors": []}, NOW
        )
        self.assertEqual(result["verdict"], "NO-GO")
        self.assertIn("PROVENANCE_REPORT_INVALID", [b["code"] for b in result["blockers"]])

    def test_ok_true_with_errors_is_not_evidence(self) -> None:
        # ok 与 errors 自相矛盾的报告不可能出自 check_provenance（ok = not errors）
        report = {"ok": True, "sample_count": 100, "errors": [{"code": "SOURCE_MISMATCH"}]}
        result = cg.evaluate_gate(good_record(), report, NOW)
        self.assertEqual(result["verdict"], "NO-GO")
        self.assertIn("PROVENANCE_REPORT_INVALID", [b["code"] for b in result["blockers"]])

    def test_sample_count_below_checklist_minimum_is_not_evidence(self) -> None:
        """checklist S2.2 是 ≥100 查询；`--min-samples 1` 跑出的 1 条样本同样 ok=true。

        实测旧口径：sample_count=1 的 provenance + 全绿记录 → verdict GO、exit 0。
        """
        report = dict(good_provenance(), sample_count=1, unique_queries=1, min_samples=1)
        result = cg.evaluate_gate(good_record(), report, NOW)
        self.assertEqual(result["verdict"], "NO-GO")
        codes = [b["code"] for b in result["blockers"]]
        self.assertIn("PROVENANCE_SAMPLE_TOO_SMALL", codes)

    def test_report_declaring_weak_min_samples_is_not_evidence(self) -> None:
        """报告自报 min_samples < 100（放宽口径跑的）不能当 checklist 的抽样证据。"""
        report = dict(good_provenance(), min_samples=10)
        result = cg.evaluate_gate(good_record(), report, NOW)
        self.assertEqual(result["verdict"], "NO-GO")
        self.assertIn("PROVENANCE_MIN_SAMPLES_WEAK", [b["code"] for b in result["blockers"]])

    def test_many_rows_from_few_queries_is_not_100_queries(self) -> None:
        """check_provenance 一次抽样可一行一结果：150 行只覆盖 5 个查询不是「≥100 查询」。

        旧口径（只数 sample_count）会把 5 查询 × 30 行读成 150 ≥ 100 判 GO。
        """
        report = {
            "ok": True,
            "expected_source": "lex-legal",
            "sample_count": 150,
            "unique_queries": 5,
            "namespaces": ["lex"],
            "errors": [],
            "min_samples": 100,
        }
        result = cg.evaluate_gate(good_record(), report, NOW)
        self.assertEqual(result["verdict"], "NO-GO")
        detail = [b for b in result["blockers"] if b["code"] == "PROVENANCE_SAMPLE_TOO_SMALL"]
        self.assertTrue(detail)
        self.assertIn("unique_queries 5", detail[0]["detail"])

    def test_report_sampled_from_wrong_source_is_not_evidence(self) -> None:
        """报告自称 expected_source=business-mcp：V3 要的是 lex 侧双轨口径，不是对侧自证。

        实测旧口径：120 条 business-mcp 样本 + 全绿记录 → verdict GO、exit 0。
        """
        report = {
            "ok": True,
            "expected_source": "business-mcp",
            "sample_count": 120,
            "unique_queries": 120,
            "errors": [],
            "min_samples": 100,
        }
        result = cg.evaluate_gate(good_record(), report, NOW)
        self.assertEqual(result["verdict"], "NO-GO")
        self.assertIn("PROVENANCE_SOURCE_MISMATCH", [b["code"] for b in result["blockers"]])

    def test_report_with_mixed_stable_id_namespaces_is_not_evidence(self) -> None:
        """checklist 写「stable_id 命名空间混用 → FAIL」；旧口径只看报告 ok 标志。"""
        report = {
            "ok": True,
            "expected_source": "lex-legal",
            "sample_count": 120,
            "unique_queries": 120,
            "namespaces": ["bm", "lex"],
            "errors": [],
            "min_samples": 100,
        }
        result = cg.evaluate_gate(good_record(), report, NOW)
        self.assertEqual(result["verdict"], "NO-GO")
        self.assertIn("PROVENANCE_NAMESPACE_MIXED", [b["code"] for b in result["blockers"]])

    def test_report_sampled_from_lex_source_still_go(self) -> None:
        report = {
            "ok": True,
            "expected_source": "lex-legal",
            "sample_count": 120,
            "unique_queries": 120,
            "namespaces": ["lex"],
            "errors": [],
            "min_samples": 100,
        }
        result = cg.evaluate_gate(good_record(), report, NOW)
        self.assertEqual(result["verdict"], "GO")

    def test_report_without_min_samples_field_still_go_at_scale(self) -> None:
        """没带 min_samples 的报告（旧产物）只要形状真、sample_count 达标仍可 GO。

        形状真 = 带 check_provenance 从第一版就必产的 expected_source / unique_queries /
        namespaces；只有 min_samples 是后加字段，允许缺。
        """
        report = good_provenance()
        del report["min_samples"]
        result = cg.evaluate_gate(good_record(), report, NOW)
        self.assertEqual(result["verdict"], "GO")

    def test_three_key_handwritten_report_is_not_evidence(self) -> None:
        """手写 {"ok": true, "sample_count": 100, "errors": []} 不是 check_provenance 产物。

        实测旧口径：全绿记录 + 这份三键报告 → verdict GO、exit 0。它缺少
        expected_source / unique_queries / namespaces 三个真实产物必带字段，无法回答
        「抽样来自哪个供给面、覆盖多少查询、stable_id 命名空间是否一致」。
        """
        report = {"ok": True, "sample_count": 100, "errors": []}
        result = cg.evaluate_gate(good_record(), report, NOW)
        self.assertEqual(result["verdict"], "NO-GO")
        self.assertIn("PROVENANCE_REPORT_INVALID", [b["code"] for b in result["blockers"]])

    def test_ok_false_with_non_list_errors_is_invalid_not_traceback(self) -> None:
        """ok=false 且 errors 不是 list（数字/字符串）：旧口径 len() 抛 TypeError 崩栈。

        闸要给出具名判定码，不能把调用方崩成非约定退出码。
        """
        for bad_errors in (5, "boom", {"code": "X"}):
            report = {"ok": False, "errors": bad_errors}
            result = cg.evaluate_gate(good_record(), report, NOW)
            self.assertEqual(result["verdict"], "NO-GO")
            self.assertIn(
                "PROVENANCE_REPORT_INVALID", [b["code"] for b in result["blockers"]]
            )

    def test_non_integer_unique_queries_is_invalid(self) -> None:
        """unique_queries 是字符串 "120"：不能参与「≥100 查询」判定。"""
        report = good_provenance()
        report["unique_queries"] = "120"
        result = cg.evaluate_gate(good_record(), report, NOW)
        self.assertEqual(result["verdict"], "NO-GO")
        self.assertIn("PROVENANCE_REPORT_INVALID", [b["code"] for b in result["blockers"]])

    def test_empty_namespaces_on_ok_report_is_invalid(self) -> None:
        """ok=true 却 namespaces=[]：真实 check_provenance 对 ok 样本至少产出一个命名空间。

        手写/放宽口径报告把 namespaces 写成空数组，旧口径形状检查放过（只查 list[str]），
        「stable_id 命名空间统一」判据整条空转 → verdict GO（实测）。
        """
        report = good_provenance()
        report["namespaces"] = []
        result = cg.evaluate_gate(good_record(), report, NOW)
        self.assertEqual(result["verdict"], "NO-GO")
        self.assertIn("PROVENANCE_REPORT_INVALID", [b["code"] for b in result["blockers"]])
        self.assertTrue(any("namespaces" in b["detail"] for b in result["blockers"]))

    def test_namespaces_must_be_list_of_strings(self) -> None:
        """namespaces 写成字符串 "lex"：旧口径只查 isinstance(list)，len("lex")=3 > 1 恒假通过。"""
        report = good_provenance()
        report["namespaces"] = "lex"
        result = cg.evaluate_gate(good_record(), report, NOW)
        self.assertEqual(result["verdict"], "NO-GO")
        self.assertIn("PROVENANCE_REPORT_INVALID", [b["code"] for b in result["blockers"]])

    def test_boolean_sample_count_is_not_evidence(self) -> None:
        # bool 是 int 子类，旧形状检查放过 sample_count=True
        report = {"ok": True, "sample_count": True, "errors": []}
        result = cg.evaluate_gate(good_record(), report, NOW)
        self.assertEqual(result["verdict"], "NO-GO")
        self.assertIn("PROVENANCE_REPORT_INVALID", [b["code"] for b in result["blockers"]])

    def test_future_as_of_within_a_day_still_fails(self) -> None:
        # 口径是「as_of 晚于当前时间即 FAIL」；旧口径给了 24h 宽限（实测 +12h 放行）
        report = cg.check_provenance(
            [sample(as_of="2026-12-10T12:00:00Z")], min_samples=1, now=NOW
        )
        self.assertIn("AS_OF_FUTURE", [e["code"] for e in report["errors"]])

    def test_missing_section(self) -> None:
        record = good_record()
        del record["steps"]
        result = cg.evaluate_gate(record, good_provenance(), NOW)
        self.assertIn("MISSING_SECTION", [b["code"] for b in result["blockers"]])

    def test_markdown_lists_verdict_and_blockers(self) -> None:
        record = good_record()
        record["preconditions"]["PRE-06"]["confirmed"] = False
        result = cg.evaluate_gate(record, good_provenance(), NOW)
        markdown = cg.render_markdown(result)
        self.assertIn("**NO-GO**", markdown)
        self.assertIn("| PRE-06 |", markdown)


class ProvenanceTest(unittest.TestCase):
    def test_valid_sample_passes(self) -> None:
        report = cg.check_provenance([sample(), sample(query_id="q-2")], min_samples=2, now=NOW)
        self.assertTrue(report["ok"], report["errors"])

    def test_empty_samples_fail(self) -> None:
        report = cg.check_provenance([], min_samples=1, now=NOW)
        codes = [e["code"] for e in report["errors"]]
        self.assertIn("NO_SAMPLES", codes)
        self.assertFalse(report["ok"])

    def test_too_few_unique_queries(self) -> None:
        report = cg.check_provenance([sample(), sample()], min_samples=100, now=NOW)
        self.assertIn("SAMPLE_TOO_SMALL", [e["code"] for e in report["errors"]])

    def test_wrong_source(self) -> None:
        report = cg.check_provenance([sample(source="business-mcp")], min_samples=1, now=NOW)
        self.assertIn("SOURCE_MISMATCH", [e["code"] for e in report["errors"]])

    def test_empty_stable_id(self) -> None:
        report = cg.check_provenance([sample(stable_id=" ")], min_samples=1, now=NOW)
        self.assertIn("STABLE_ID_EMPTY", [e["code"] for e in report["errors"]])

    def test_stable_id_whitespace(self) -> None:
        report = cg.check_provenance([sample(stable_id="lex:law 1")], min_samples=1, now=NOW)
        self.assertIn("STABLE_ID_WHITESPACE", [e["code"] for e in report["errors"]])

    def test_mixed_namespace(self) -> None:
        report = cg.check_provenance(
            [sample(), sample(query_id="q-2", stable_id="case:doc:1")],
            min_samples=1,
            now=NOW,
        )
        self.assertIn("STABLE_ID_NAMESPACE_MIXED", [e["code"] for e in report["errors"]])

    def test_no_colon_ids_are_one_namespace(self) -> None:
        report = cg.check_provenance(
            [sample(stable_id="law0001"), sample(query_id="q-2", stable_id="law0002")],
            min_samples=2,
            now=NOW,
        )
        self.assertTrue(report["ok"], report["errors"])

    def test_empty_as_of(self) -> None:
        report = cg.check_provenance([sample(as_of="")], min_samples=1, now=NOW)
        self.assertIn("AS_OF_EMPTY", [e["code"] for e in report["errors"]])

    def test_unparsable_as_of(self) -> None:
        report = cg.check_provenance([sample(as_of="2026年12月1日")], min_samples=1, now=NOW)
        self.assertIn("AS_OF_UNPARSABLE", [e["code"] for e in report["errors"]])

    def test_future_as_of(self) -> None:
        report = cg.check_provenance([sample(as_of="2027-06-01T00:00:00Z")], min_samples=1, now=NOW)
        self.assertIn("AS_OF_FUTURE", [e["code"] for e in report["errors"]])

    def test_naive_datetime_accepted_as_utc(self) -> None:
        report = cg.check_provenance([sample(as_of="2026-12-01T00:00:00")], min_samples=1, now=NOW)
        self.assertTrue(report["ok"], report["errors"])


class CliTest(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self.root = Path(self._tmp.name)

    def tearDown(self) -> None:
        self._tmp.cleanup()

    def run_cli(self, argv: list[str]) -> tuple[int, str]:
        buffer = io.StringIO()
        with redirect_stdout(buffer):
            code = cg.main(argv)
        return code, buffer.getvalue()

    def test_cli_gate_blocked_sample_exits_1(self) -> None:
        record = good_record()
        record["preconditions"]["PRE-01"]["confirmed"] = False
        path = self.root / "record.json"
        path.write_text(json.dumps(record))
        code, output = self.run_cli(["gate", "--record", str(path)])
        self.assertEqual(code, 1)
        self.assertIn("NO-GO", output)
        self.assertIn("PRE-01", output)

    def test_cli_provenance_good_exits_0(self) -> None:
        path = self.root / "samples.json"
        rows = [sample(query_id=f"q-{index}") for index in range(3)]
        path.write_text(json.dumps(rows))
        code, output = self.run_cli(["provenance", "--samples", str(path), "--min-samples", "3"])
        self.assertEqual(code, 0)
        self.assertIn('"ok": true', output)

    def test_cli_jsonl_supported(self) -> None:
        path = self.root / "samples.jsonl"
        path.write_text("\n".join(json.dumps(sample(query_id=f"q-{i}")) for i in range(2)) + "\n")
        self.assertEqual(len(cg.load_samples(path)), 2)

    def test_single_row_jsonl_supported(self) -> None:
        path = self.root / "one.jsonl"
        path.write_text(json.dumps(sample()) + "\n")
        self.assertEqual(len(cg.load_samples(path)), 1)

    def test_cli_unreadable_exits_2(self) -> None:
        code, _ = self.run_cli(["gate", "--record", str(self.root / "nope.json")])
        self.assertEqual(code, 2)

    def test_cli_non_object_record_exits_2_not_traceback(self) -> None:
        path = self.root / "list.json"
        path.write_text("[]", encoding="utf-8")
        code, _ = self.run_cli(["gate", "--record", str(path)])
        self.assertEqual(code, 2)


class CliMinSamplesGuardTest(unittest.TestCase):
    """--min-samples <= 0 会关掉抽样下限判据（实测 1 条样本 + --min-samples 0 判 ok）。"""

    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self.root = Path(self._tmp.name)

    def tearDown(self) -> None:
        self._tmp.cleanup()

    def _run(self, argv: list[str]) -> tuple[int, str, str]:
        out, err = io.StringIO(), io.StringIO()
        with redirect_stdout(out), contextlib.redirect_stderr(err):
            code = cg.main(argv)
        return code, out.getvalue(), err.getvalue()

    def test_zero_min_samples_is_rejected(self) -> None:
        path = self.root / "samples.jsonl"
        path.write_text(json.dumps(sample()) + "\n")
        code, _out, err = self._run(["provenance", "--samples", str(path), "--min-samples", "0"])
        self.assertEqual(code, 2)
        self.assertIn("min-samples", err)

    def test_negative_min_samples_is_rejected(self) -> None:
        path = self.root / "samples.jsonl"
        path.write_text(json.dumps(sample()) + "\n")
        code, _out, err = self._run(["provenance", "--samples", str(path), "--min-samples", "-3"])
        self.assertEqual(code, 2)
        self.assertIn("min-samples", err)

    def test_check_provenance_rejects_nonpositive_min_samples(self) -> None:
        # 纯函数面也要挡：调用方不经过 CLI 时同样不能把下限关掉。
        with self.assertRaises(ValueError):
            cg.check_provenance([sample()], min_samples=0, now=NOW)

    def test_empty_expected_source_is_rejected(self) -> None:
        # `--expected-source ''` 让 source 判据恒真：实测 1 条 source="" 的样本
        # 判 ok=true、exit 0（expected_source 是判据本身，空值等于把双轨比对关掉）。
        path = self.root / "empty-source.jsonl"
        path.write_text(json.dumps(sample(source="")) + "\n")
        code, _out, err = self._run(
            ["provenance", "--samples", str(path), "--min-samples", "1", "--expected-source", ""]
        )
        self.assertEqual(code, 2, err)
        self.assertIn("expected-source", err)

    def test_check_provenance_rejects_empty_expected_source(self) -> None:
        # 纯函数面同样挡：调用方不经过 CLI 也不能把 source 判据关掉。
        with self.assertRaises(ValueError):
            cg.check_provenance([sample()], expected_source="", min_samples=1, now=NOW)
        with self.assertRaises(ValueError):
            cg.check_provenance([sample()], expected_source="   ", min_samples=1, now=NOW)

    def test_gate_out_is_directory_is_named_exit_2(self) -> None:
        # 实测旧口径写 --out/--markdown 到目录时裸栈落成 exit 2 前先打 NO-GO：
        # 判定已输出但落盘失败，调用方可能把 stdout 的 NO-GO 当结论。
        record = good_record()
        rec_path = self.root / "record.json"
        rec_path.write_text(json.dumps(record))
        out_dir = self.root / "out-dir"
        out_dir.mkdir()
        code, _out, err = self._run(["gate", "--record", str(rec_path), "--out", str(out_dir)])
        self.assertEqual(code, 2)
        self.assertIn("写入失败", err)
        self.assertNotIn("Traceback", err)


class SampleTest(unittest.TestCase):
    def test_blocked_sample_is_no_go_with_named_blockers(self) -> None:
        record = json.loads((SAMPLE / "signoff-blocked.json").read_text())
        result = cg.evaluate_gate(record, None, NOW)
        self.assertEqual(result["verdict"], "NO-GO")
        ids = {b["id"] for b in result["blockers"]}
        self.assertIn("PRE-01", ids)
        self.assertIn("PRE-02", ids)
        self.assertIn("PRE-06", ids)


if __name__ == "__main__":
    unittest.main()
