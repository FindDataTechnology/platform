#!/usr/bin/env python3
"""升级演练对账脚本单测（含原实现会假绿/崩栈的三个负例）。

跑法：
    python3 offline-deliverables/3.2-upgrade-drill/tests/test_compare_audit.py -v
"""
from __future__ import annotations

import contextlib
import importlib.util
import io
import json
import sys
import tempfile
import unittest
from pathlib import Path

TESTS_DIR = Path(__file__).resolve().parent
DELIVERABLE_DIR = TESTS_DIR.parent
SCRIPT = DELIVERABLE_DIR / "scripts" / "compare-audit.py"
SAMPLE = DELIVERABLE_DIR / "sample"

_spec = importlib.util.spec_from_file_location("compare_audit", SCRIPT)
ca = importlib.util.module_from_spec(_spec)
assert _spec and _spec.loader
_spec.loader.exec_module(ca)  # 文件名带连字符，不能直接 import


BASE = [
    {"table_name": "law_chunks", "row_count": 366048, "content_checksum": "aaa"},
    {"table_name": "guide_cases_chunks", "row_count": 1200, "content_checksum": "bbb"},
]


class TestCompare(unittest.TestCase):
    def test_identical_is_pass(self) -> None:
        result = ca.compare_lists(BASE, json.loads(json.dumps(BASE)))
        self.assertEqual(ca.verdict_of(result), "PASS")
        self.assertEqual(result["summary"]["unchanged"], 2)

    def test_changed_checksum_is_named(self) -> None:
        current = json.loads(json.dumps(BASE))
        current[0]["content_checksum"] = "zzz"
        result = ca.compare_lists(BASE, current)
        self.assertEqual(ca.verdict_of(result), "FAIL")
        diff = result["changed"][0]["diff"]
        self.assertEqual(diff["content_checksum"], ("aaa", "zzz"))

    def test_added_and_removed(self) -> None:
        current = [BASE[0], {"table_name": "new_table", "row_count": 1}]
        result = ca.compare_lists(BASE, current)
        self.assertEqual(result["added"], ["new_table"])
        self.assertEqual(result["removed"], ["guide_cases_chunks"])

    def test_new_field_difference_is_not_silent(self) -> None:
        """原实现比对字段是闭集：多出来的 schema_fingerprint 差异会被静默吞掉。"""
        current = json.loads(json.dumps(BASE))
        for row in current:
            row["schema_fingerprint"] = "sha256:new"
        result = ca.compare_lists(BASE, current)
        self.assertEqual(ca.verdict_of(result), "FAIL")
        self.assertEqual(
            result["changed"][0]["diff"]["schema_fingerprint"], (None, "sha256:new")
        )

    def test_volatile_timestamp_is_ignored(self) -> None:
        current = json.loads(json.dumps(BASE))
        for row in current:
            row["audited_at"] = "2026-12-10T00:00:00Z"
        result = ca.compare_lists(BASE, current)
        self.assertEqual(ca.verdict_of(result), "PASS")

    def test_custom_ignore(self) -> None:
        current = json.loads(json.dumps(BASE))
        current[0]["row_count"] = 1
        self.assertEqual(ca.verdict_of(ca.compare_lists(BASE, current)), "FAIL")
        self.assertEqual(
            ca.verdict_of(ca.compare_lists(BASE, current, ignore_fields=["row_count"])),
            "PASS",
        )

    def test_ignoring_count_and_checksum_together_is_input_error(self) -> None:
        """design §5 的两个判据（行数不变、校验和一致）不能同时被 --ignore 关掉。

        实测旧口径：10 行 → 4 行、校验和全变，`--ignore row_count --ignore content_checksum`
        判 PASS exit 0——关闭判据本身比判据变红更容易。
        """
        current = json.loads(json.dumps(BASE))
        current[0]["row_count"] = 4
        current[0]["content_checksum"] = "zzz"
        with self.assertRaises(ca.AuditInputError) as ctx:
            ca.compare_lists(BASE, current, ignore_fields=["row_count", "content_checksum"])
        self.assertIn("ignore 不能排除校验和", str(ctx.exception))
        with self.assertRaises(ca.AuditInputError):
            ca.compare_lists(BASE, current, ignore_fields=["row_count", "config_hash"])

    def test_no_comparable_fields_is_input_error_not_pass(self) -> None:
        """记录只剩 key 时 `compared_fields` 为空，旧口径判 PASS——什么都没比。

        实测（HEAD 旧件）：baseline/current 都是 `[{"table_name":"law_chunks"}]`，
        `compare_lists` → verdict PASS、exit 0。没有可对账字段是「没有证据」，
        按输入错误 exit 2，不冒充「0 行一致」。
        """
        only_key = [{"table_name": "law_chunks"}]
        with self.assertRaises(ca.AuditInputError) as ctx:
            ca.verdict_of(ca.compare_lists(only_key, json.loads(json.dumps(only_key))))
        self.assertIn("没有可对账字段", str(ctx.exception))

    def test_missing_key_field_is_input_error_not_crash(self) -> None:
        with self.assertRaises(ca.AuditInputError) as ctx:
            ca.compare_lists([{"row_count": 1}], BASE)
        self.assertIn("缺 key 字段", str(ctx.exception))

    def test_duplicate_key_is_input_error(self) -> None:
        duplicate = BASE + [{"table_name": "law_chunks", "row_count": 1}]
        with self.assertRaises(ca.AuditInputError) as ctx:
            ca.compare_lists(duplicate, BASE)
        self.assertIn("重复", str(ctx.exception))

    def test_empty_checksum_is_not_evidence(self) -> None:
        """校验和字段在场但值是空串：字段名进 compared_fields，内容从未被比。

        实测旧口径：`[{"table_name":"contracts","row_count":47,"content_checksum":""}]`
        两份对账判 PASS exit 0——design §5 的「校验和一致」那一半名存实亡。
        """
        rows = [{"table_name": "contracts", "row_count": 47, "content_checksum": ""}]
        with self.assertRaises(ca.AuditInputError) as ctx:
            ca.verdict_of(ca.compare_lists(rows, json.loads(json.dumps(rows))), rows, rows)
        self.assertIn("content_checksum", str(ctx.exception))

    def test_non_integer_row_count_is_not_evidence(self) -> None:
        """`row_count: true`：Python 里 True == 1，布尔计数与真实 1 行对账判 PASS（实测）。"""
        rows = [{"table_name": "contracts", "row_count": True, "content_checksum": "md5:x"}]
        with self.assertRaises(ca.AuditInputError) as ctx:
            ca.verdict_of(ca.compare_lists(rows, json.loads(json.dumps(rows))), rows, rows)
        self.assertIn("row_count", str(ctx.exception))

    def test_custom_key_field(self) -> None:
        baseline = [{"fleet_id": "f1", "contracts": 3}]
        current = [{"fleet_id": "f1", "contracts": 4}]
        result = ca.compare_lists(baseline, current, key_field="fleet_id")
        self.assertEqual(result["changed"][0]["key"], "f1")

    def test_null_or_blank_key_is_input_error(self) -> None:
        """`table_name: null` 被 str() 成 "None"，两侧空 key 能对上并判 PASS（实测）。"""
        for bad in (None, "", "   ", 123):
            rows = [{"table_name": bad, "row_count": 10, "content_checksum": "a"}]
            with self.assertRaises(ca.AuditInputError) as ctx:
                ca.compare_lists(rows, json.loads(json.dumps(rows)))
            self.assertIn("必须是非空字符串", str(ctx.exception))

    def test_negative_row_count_is_not_evidence(self) -> None:
        """`row_count: -5` 是坏审计数据：旧口径两侧 -5 对账判 PASS（实测）。"""
        rows = [{"table_name": "contracts", "row_count": -5, "content_checksum": "a"}]
        with self.assertRaises(ca.AuditInputError) as ctx:
            ca.verdict_of(ca.compare_lists(rows, json.loads(json.dumps(rows))), rows, rows)
        self.assertIn("不能为负", str(ctx.exception))

    def test_missing_row_count_is_not_evidence(self) -> None:
        """只有校验和、没有 row_count：design §5 的另一半（行数不变）从未比过。

        实测旧口径：`[{"table_name":"law_chunks","content_checksum":"abc"}]` 两份对账
        → PASS exit 0；同输入在 render-report.py 的 row_count()/audit_signature() 里
        判 BLOCKED，比对器与渲染器两副判词。缺 row_count 按输入错误 exit 2。
        """
        rows = [{"table_name": "law_chunks", "content_checksum": "abc"}]
        with self.assertRaises(ca.AuditInputError) as ctx:
            ca.verdict_of(ca.compare_lists(rows, json.loads(json.dumps(rows))), rows, rows)
        self.assertIn("row_count", str(ctx.exception))
        self.assertIn("缺", str(ctx.exception))


class TestCli(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self.tmp = Path(self._tmp.name)

    def tearDown(self) -> None:
        self._tmp.cleanup()

    def _write(self, name: str, payload) -> str:
        path = self.tmp / name
        path.write_text(json.dumps(payload), encoding="utf-8")
        return str(path)

    def _run(self, *args: str) -> tuple:
        out, err = io.StringIO(), io.StringIO()
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
            code = ca.main(list(args))
        return code, out.getvalue(), err.getvalue()

    def test_pass_exit_zero(self) -> None:
        code, out, _ = self._run(
            "corpus", self._write("b.json", BASE), self._write("c.json", BASE)
        )
        self.assertEqual(code, 0)
        self.assertIn('"verdict": "PASS"', out)

    def test_fail_exit_one_lists_field(self) -> None:
        current = json.loads(json.dumps(BASE))
        current[0]["content_checksum"] = "zzz"
        code, out, err = self._run(
            "corpus", self._write("b.json", BASE), self._write("c.json", current)
        )
        self.assertEqual(code, 1)
        self.assertIn("law_chunks.content_checksum", err)

    def test_missing_file_exit_two(self) -> None:
        code, _, err = self._run("corpus", self._write("b.json", BASE), str(self.tmp / "nope.json"))
        self.assertEqual(code, 2)
        self.assertIn("文件不存在", err)

    def test_bad_json_exit_two(self) -> None:
        bad = self.tmp / "bad.json"
        bad.write_text("{not json", encoding="utf-8")
        code, _, err = self._run("corpus", self._write("b.json", BASE), str(bad))
        self.assertEqual(code, 2)
        self.assertIn("JSON 解析失败", err)

    def test_directory_input_exit_two_not_diff(self) -> None:
        """目录当输入：旧口径 IsADirectoryError 抛栈退出 1，被演练当「有差异」合法判定。"""
        code, _, err = self._run(
            "corpus", self._write("b.json", BASE), str(self.tmp)
        )
        self.assertEqual(code, 2)
        self.assertIn("目录不是文件", err)

    def test_non_utf8_input_exit_two_not_diff(self) -> None:
        """非 UTF-8 文件：旧口径 UnicodeDecodeError 抛栈退出 1，同样冒充「有差异」。"""
        bad = self.tmp / "latin1.json"
        bad.write_bytes(b"\xff\xfe{}")
        code, _, err = self._run("corpus", self._write("b.json", BASE), str(bad))
        self.assertEqual(code, 2)
        self.assertIn("不是合法 UTF-8", err)

    def test_empty_baseline_is_input_error_not_pass(self) -> None:
        """空对账 = 没有证据（渲染器 no_evidence 同口径），旧口径 [] vs [] 判 PASS 即假绿。"""
        code, _, err = self._run(
            "corpus", self._write("b.json", []), self._write("c.json", BASE)
        )
        self.assertEqual(code, 2)
        self.assertIn("对账输入为空", err)

    def test_empty_current_is_input_error_not_pass(self) -> None:
        code, _, err = self._run(
            "corpus", self._write("b.json", BASE), self._write("c.json", [])
        )
        self.assertEqual(code, 2)
        self.assertIn("对账输入为空", err)

    def test_cli_rejects_empty_checksum_with_exit_two(self) -> None:
        rows = [{"table_name": "contracts", "row_count": 47, "content_checksum": ""}]
        payload = self._write("empty-checksum.json", rows)
        code, _, err = self._run("generated", payload, payload)
        self.assertEqual(code, 2, err)
        self.assertIn("content_checksum", err)

    def test_cli_rejects_missing_row_count_with_exit_two(self) -> None:
        """缺 row_count 的校验和-only 对账：旧口径 CLI 判 PASS exit 0（实测）。"""
        rows = [{"table_name": "law_chunks", "content_checksum": "abc"}]
        payload = self._write("no-row-count.json", rows)
        code, out, err = self._run("corpus", payload, payload)
        self.assertEqual(code, 2, out + err)
        self.assertIn("row_count", err)
        self.assertNotIn('"PASS"', out)

    def test_real_samples_consistent(self) -> None:
        """仓库内合成样本：同版本对账必须 PASS，变更样本必须 FAIL 并指名字段。"""
        same = self._run(
            "corpus",
            str(SAMPLE / "corpus_N_baseline.json"),
            str(SAMPLE / "corpus_N1_post_same.json"),
        )
        self.assertEqual(same[0], 0, same[2])
        diff = self._run(
            "corpus",
            str(SAMPLE / "corpus_N_baseline.json"),
            str(SAMPLE / "corpus_N1_post_diff.json"),
        )
        self.assertEqual(diff[0], 1)
        self.assertIn("row_count", diff[2])


if __name__ == "__main__":
    unittest.main()
