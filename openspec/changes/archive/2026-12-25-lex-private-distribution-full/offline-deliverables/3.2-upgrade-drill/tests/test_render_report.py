#!/usr/bin/env python3
"""3.2 报告渲染器单测：回退必须被渲染，缺失不得填 0，非 PASS/FAIL 不得冒充判定。

跑法：
    python3 offline-deliverables/3.2-upgrade-drill/tests/test_render_report.py -v
"""
from __future__ import annotations

import contextlib
import importlib.util
import io
import json
import tempfile
import unittest
from pathlib import Path

TESTS_DIR = Path(__file__).resolve().parent
DELIVERABLE_DIR = TESTS_DIR.parent
SCRIPT = DELIVERABLE_DIR / "scripts" / "render-report.py"

_spec = importlib.util.spec_from_file_location("render_report", SCRIPT)
rr = importlib.util.module_from_spec(_spec)
assert _spec and _spec.loader
_spec.loader.exec_module(rr)  # 文件名带连字符

KINDS = ("corpus", "generated", "config")


def audit(rows: dict[str, int]) -> list[dict]:
    return [{"table_name": name, "row_count": count, "content_checksum": f"md5:{name}"} for name, count in rows.items()]


def diff(verdict: str) -> dict:
    return {"verdict": verdict, "summary": {"added": 0, "removed": 0, "changed": 0}}


def write_full_set(root: Path, upgrade_verdict: str = "PASS", rollback_verdict: str = "PASS") -> None:
    for kind in KINDS:
        payload = audit({"contracts": 47} if kind == "generated" else {f"{kind}_table": 10})
        (root / f"{kind}_N_baseline.json").write_text(json.dumps(payload))
        (root / f"{kind}_N1_post.json").write_text(json.dumps(payload))
        (root / f"{kind}_rollback.json").write_text(json.dumps(payload))
        (root / f"{kind}_diff.json").write_text(json.dumps(diff(upgrade_verdict)))
        (root / f"{kind}_rollback_diff.json").write_text(json.dumps(diff(rollback_verdict)))


class RenderTest(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self.root = Path(self._tmp.name)

    def tearDown(self) -> None:
        self._tmp.cleanup()

    def run_render(self) -> tuple[int, str, dict]:
        out = self.root / "report.md"
        code = rr.main([str(self.root), str(out)])
        markdown = out.read_text()
        block = None
        for line in markdown.splitlines():
            if line.startswith("<!-- gate-verdict: "):
                block = json.loads(line[len("<!-- gate-verdict: "):-len(" -->")])
        self.assertIsNotNone(block, "gate-verdict 块缺失")
        return code, markdown, block

    def test_full_pass_renders_both_sections(self) -> None:
        write_full_set(self.root)
        code, markdown, block = self.run_render()
        self.assertEqual(code, 0)
        self.assertIn("## 2. 回退验证（N+1 → N）", markdown)
        self.assertIn("- 升级数据完整性: PASS", markdown)
        self.assertIn("- 回退可用性: PASS", markdown)
        self.assertEqual(block["upgrade_integrity"], "pass")
        self.assertEqual(block["rollback_viability"], "pass")
        self.assertEqual(block["missing"], [])

    def test_upgrade_fail_exits_1_and_names_fail(self) -> None:
        write_full_set(self.root, upgrade_verdict="FAIL")
        code, markdown, block = self.run_render()
        self.assertEqual(code, 1)
        self.assertIn("- 升级数据完整性: FAIL", markdown)
        self.assertEqual(block["upgrade_integrity"], "fail")

    def test_missing_baseline_is_blocked_not_zero(self) -> None:
        write_full_set(self.root)
        (self.root / "corpus_N_baseline.json").unlink()
        code, markdown, block = self.run_render()
        self.assertEqual(code, 2)
        self.assertIn("| 语料 | BLOCKED | 10 | BLOCKED |", markdown)
        self.assertIn("corpus_N_baseline.json", block["missing"])
        self.assertEqual(block["upgrade_integrity"], "blocked")

    def test_missing_rollback_is_blocked(self) -> None:
        write_full_set(self.root)
        for kind in KINDS:
            (self.root / f"{kind}_rollback.json").unlink()
            (self.root / f"{kind}_rollback_diff.json").unlink()
        code, markdown, block = self.run_render()
        self.assertEqual(code, 2)
        self.assertIn("- 回退可用性: BLOCKED", markdown)
        self.assertIn("corpus_rollback.json", block["missing"])

    def test_directory_in_diff_slot_is_invalid_and_report_still_rendered(self) -> None:
        # 目录塞进 diff 槽：旧口径 IsADirectoryError 抛栈退出 1（=FAIL 的判定码），报告没产出
        write_full_set(self.root)
        target = self.root / "corpus_diff.json"
        target.unlink()
        target.mkdir()
        code, markdown, block = self.run_render()
        self.assertEqual(code, 3)
        self.assertEqual(block["upgrade_integrity"], "invalid")

    def test_non_utf8_diff_is_invalid_not_crash(self) -> None:
        # 非 UTF-8：旧口径 UnicodeDecodeError 抛栈退出 1，报告写不出
        write_full_set(self.root)
        (self.root / "config_rollback_diff.json").write_bytes(b"\xff\xfe{}")
        code, markdown, block = self.run_render()
        self.assertEqual(code, 3)
        self.assertEqual(block["rollback_viability"], "invalid")

    def test_directory_in_audit_slot_is_blocked_not_crash(self) -> None:
        write_full_set(self.root)
        target = self.root / "corpus_N_baseline.json"
        target.unlink()
        target.mkdir()
        code, markdown, block = self.run_render()
        self.assertEqual(code, 2)
        self.assertEqual(block["upgrade_integrity"], "blocked")
        self.assertIn("corpus_N_baseline.json", block["missing"])

    def test_lowercase_pass_is_invalid_not_pass(self) -> None:
        write_full_set(self.root)
        (self.root / "corpus_diff.json").write_text(json.dumps({"verdict": "pass"}))
        code, _markdown, block = self.run_render()
        self.assertEqual(code, 3)
        self.assertEqual(block["upgrade_integrity"], "invalid")

    def test_malformed_json_is_invalid(self) -> None:
        write_full_set(self.root)
        (self.root / "config_rollback_diff.json").write_text("{not json")
        code, _markdown, block = self.run_render()
        self.assertEqual(code, 3)
        self.assertEqual(block["rollback_viability"], "invalid")

    def test_empty_rollback_audit_is_blocked_not_fake_green(self) -> None:
        # 对账脚本退化成什么都没抓时输出 []：旧口径 10→0 行仍判 PASS（实测 exit 0）
        write_full_set(self.root)
        for kind in KINDS:
            (self.root / f"{kind}_rollback.json").write_text("[]")
        code, markdown, block = self.run_render()
        self.assertEqual(code, 2)
        self.assertEqual(block["rollback_viability"], "blocked")
        self.assertIn("corpus_rollback.json", block["missing"])
        self.assertIn("| 语料 | 10 | BLOCKED | BLOCKED |", markdown)

    def test_wrong_shape_audit_is_blocked_not_traceback(self) -> None:
        # 把 diff 对象塞进对账槽：旧口径 AttributeError 栈（实测）
        write_full_set(self.root)
        for kind in KINDS:
            (self.root / f"{kind}_rollback.json").write_text(json.dumps(diff("PASS")))
        code, _markdown, block = self.run_render()
        self.assertEqual(code, 2)
        self.assertEqual(block["rollback_viability"], "blocked")

    def test_missing_table_row_is_blocked_not_rendered_as_zero(self) -> None:
        # 生成物表的 contracts 行在回退对账里缺席：旧口径 row_count(table) 返回 0，
        # 报告渲染「47 → 0 PASS」——表没抓到被当成数据掉光，还给了通过（实测）。
        write_full_set(self.root)
        (self.root / "generated_rollback.json").write_text(
            json.dumps(audit({"contract_reviews": 3}))
        )
        code, markdown, block = self.run_render()
        self.assertEqual(code, 2)
        self.assertEqual(block["rollback_viability"], "blocked")
        self.assertIn("generated_rollback.json", block["missing"])
        self.assertIn("| 生成物(合同) | 47 | BLOCKED | BLOCKED |", markdown)

    def test_error_string_in_audit_is_blocked_not_silently_dropped(self) -> None:
        # 审计脚本把 "ERROR: audit aborted" 追加进对账数组：旧口径过滤掉字符串后
        # 剩下合法行仍判 PASS（实测 exit 0），错误吞掉等于假绿。
        write_full_set(self.root)
        payload = audit({"corpus_table": 10})
        payload.append("ERROR: audit aborted")
        for name in ("corpus_N_baseline.json", "corpus_N1_post.json", "corpus_rollback.json"):
            (self.root / name).write_text(json.dumps(payload))
        code, _markdown, block = self.run_render()
        self.assertEqual(code, 2)
        self.assertEqual(block["upgrade_integrity"], "blocked")
        self.assertIn("corpus_N_baseline.json", block["missing"])

    def test_missing_row_count_is_blocked_not_counted_as_zero(self) -> None:
        # schema 变化导致 row_count 消失：旧口径默认 0，10→0 仍渲染 PASS
        write_full_set(self.root)
        payload = [{"table_name": "corpus_table"}]
        for name in ("corpus_N_baseline.json", "corpus_N1_post.json", "corpus_rollback.json"):
            (self.root / name).write_text(json.dumps(payload))
        code, _markdown, block = self.run_render()
        self.assertEqual(code, 2)
        self.assertEqual(block["upgrade_integrity"], "blocked")

    def test_diff_pass_contradicting_row_counts_is_fail(self) -> None:
        """diff 自称 PASS、但对账数据 10→4 且校验和变了：design §5 要求「行数不变、校验和一致」。

        实测旧口径照抄 diff 的 PASS，报告渲染「10 → 4 PASS」并 exit 0——换了一份 diff
        文件 / 手工写 / 产物错配都能把数据掉光盖成升级完整保留。
        """
        write_full_set(self.root)
        for kind in KINDS:
            table = "contracts" if kind == "generated" else f"{kind}_table"
            (self.root / f"{kind}_N1_post.json").write_text(
                json.dumps([{"table_name": table, "row_count": 4, "content_checksum": "md5:changed"}])
            )
            (self.root / f"{kind}_diff.json").write_text(json.dumps(diff("PASS")))
        code, markdown, block = self.run_render()
        self.assertEqual(code, 1)
        self.assertEqual(block["upgrade_integrity"], "fail")
        self.assertTrue(block["contradictions"])
        self.assertIn("| 语料 | 10 | 4 | FAIL |", markdown)
        self.assertIn("对账数据与 diff 自述矛盾", markdown)

    def test_rollback_diff_pass_contradicting_checksum_is_fail(self) -> None:
        """回退后校验和与 N 基线不同：diff 自称 PASS 不得当回退可用。"""
        write_full_set(self.root)
        (self.root / "corpus_rollback.json").write_text(
            json.dumps([{"table_name": "corpus_table", "row_count": 10, "content_checksum": "md5:changed"}])
        )
        code, markdown, block = self.run_render()
        self.assertEqual(code, 1)
        self.assertEqual(block["rollback_viability"], "fail")
        self.assertIn("- 回退可用性: FAIL", markdown)

    def test_contradiction_does_not_override_diff_fail(self) -> None:
        """diff 已判 FAIL 时，矛盾检测不把它翻回别的码（仍 FAIL，exit 1）。"""
        write_full_set(self.root, upgrade_verdict="FAIL")
        (self.root / "corpus_N1_post.json").write_text(
            json.dumps([{"table_name": "corpus_table", "row_count": 4, "content_checksum": "md5:changed"}])
        )
        code, _markdown, block = self.run_render()
        self.assertEqual(code, 1)
        self.assertEqual(block["upgrade_integrity"], "fail")

    def test_audit_without_any_checksum_is_not_evidence(self) -> None:
        """对账行只有 row_count、没有 content_checksum/config_hash：不算「校验和一致」。

        design §5 的判据是「行数不变、校验和一致」；实测旧口径对三份不带任何校验和的
        对账 + 自述 PASS 的 diff 渲染「10 → 10 PASS」并 exit 0——校验和那一半判据
        从未被评估，换内容但行数不变的升级会被盖成完整保留。
        """
        for kind in KINDS:
            table = "contracts" if kind == "generated" else f"{kind}_table"
            payload = [{"table_name": table, "row_count": 10}]
            for suffix in ("N_baseline", "N1_post", "rollback"):
                (self.root / f"{kind}_{suffix}.json").write_text(json.dumps(payload))
            for suffix in ("diff", "rollback_diff"):
                (self.root / f"{kind}_{suffix}.json").write_text(json.dumps(diff("PASS")))
        code, _markdown, block = self.run_render()
        self.assertEqual(code, 2)
        self.assertEqual(block["upgrade_integrity"], "blocked")
        self.assertEqual(block["rollback_viability"], "blocked")

    def test_empty_checksum_string_is_not_evidence(self) -> None:
        """校验和是空串：看起来有字段，实际没有可比的摘要。"""
        write_full_set(self.root)
        for name in ("corpus_N_baseline.json", "corpus_N1_post.json", "corpus_rollback.json"):
            (self.root / name).write_text(
                json.dumps([{"table_name": "corpus_table", "row_count": 10, "content_checksum": ""}])
            )
        code, _markdown, block = self.run_render()
        self.assertEqual(code, 2)
        self.assertEqual(block["upgrade_integrity"], "blocked")

    def test_zero_rows_is_real_zero(self) -> None:
        write_full_set(self.root)
        for name in ("corpus_N_baseline.json", "corpus_N1_post.json", "corpus_rollback.json"):
            (self.root / name).write_text(json.dumps(audit({"corpus_table": 0})))
        code, markdown, _block = self.run_render()
        self.assertEqual(code, 0)
        self.assertIn("| 语料 | 0 | 0 | PASS |", markdown)
        self.assertIn("| 语料 | 0 | 0 | PASS |", markdown.split("## 2.")[1])

    def test_duplicate_or_missing_table_name_is_not_evidence(self) -> None:
        """table_name 缺失/重复不得静默合并成一行（实测旧口径签名相等判 PASS）。

        旧口径 `signature[str(name)]`：缺 table_name 的两行都写成 "None" 键、
        后一行覆盖前一行——第一行 content_checksum 变了也判「校验和一致」。
        """
        write_full_set(self.root)
        baseline = [
            {"row_count": 10, "content_checksum": "a"},
            {"row_count": 20, "content_checksum": "b"},
        ]
        changed = [
            {"row_count": 10, "content_checksum": "CHANGED"},
            {"row_count": 20, "content_checksum": "b"},
        ]
        for name, payload in (
            ("corpus_N_baseline.json", baseline),
            ("corpus_N1_post.json", changed),
        ):
            (self.root / name).write_text(json.dumps(payload))
        code, _markdown, block = self.run_render()
        self.assertEqual(code, 2)
        self.assertEqual(block["upgrade_integrity"], "blocked")

        duplicate = [
            {"table_name": "corpus_table", "row_count": 10, "content_checksum": "a"},
            {"table_name": "corpus_table", "row_count": 20, "content_checksum": "b"},
        ]
        same = json.loads(json.dumps(duplicate))
        same[0]["content_checksum"] = "CHANGED"
        for name, payload in (
            ("corpus_N_baseline.json", duplicate),
            ("corpus_N1_post.json", same),
            ("corpus_rollback.json", duplicate),
        ):
            (self.root / name).write_text(json.dumps(payload))
        code, _markdown, block = self.run_render()
        self.assertEqual(code, 2)
        self.assertIsNone(
            rr.audit_signature(duplicate, None),
            "重复 table_name 不得产出一份会覆盖行的签名",
        )

    def test_output_path_is_directory_is_named_exit_2_not_traceback(self) -> None:
        # 实测旧口径 IsADirectoryError 栈 + exit 1：exit 1 在渲染器里是「任一项 FAIL」
        # 的判定码，写不出报告被误读成升级数据有差异。
        write_full_set(self.root)
        out_dir = self.root / "out-dir"
        out_dir.mkdir()
        err = io.StringIO()
        with contextlib.redirect_stderr(err):
            code = rr.main([str(self.root), str(out_dir)])
        self.assertEqual(code, 2)
        self.assertIn("报告写入失败", err.getvalue())
        self.assertNotIn("Traceback", err.getvalue())

    def test_output_parent_is_file_is_named_exit_2_not_traceback(self) -> None:
        write_full_set(self.root)
        blocker = self.root / "plain-file"
        blocker.write_text("x", encoding="utf-8")
        err = io.StringIO()
        with contextlib.redirect_stderr(err):
            code = rr.main([str(self.root), str(blocker / "report.md")])
        self.assertEqual(code, 2)
        self.assertIn("报告写入失败", err.getvalue())
        self.assertNotIn("Traceback", err.getvalue())

    def test_usage_error(self) -> None:
        self.assertEqual(rr.main([]), 1)


if __name__ == "__main__":
    unittest.main()
