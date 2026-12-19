#!/usr/bin/env python3
"""Bundle manifest 校验器单测：正/误样本回归 + 原实现静默放行的类型错误。

跑法：
    python3 offline-deliverables/3.1-fullstack-bundle/tests/test_validate_manifest.py -v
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
SCRIPT = DELIVERABLE_DIR / "scripts" / "validate-manifest.py"
SAMPLE = DELIVERABLE_DIR / "sample"
DIGEST = "sha256:" + "a" * 64

_spec = importlib.util.spec_from_file_location("validate_manifest", SCRIPT)
vm = importlib.util.module_from_spec(_spec)
assert _spec and _spec.loader
_spec.loader.exec_module(vm)  # 文件名带连字符，不能直接 import


def minimal_manifest() -> dict:
    return {
        "bundle_version": "1.0.0-lex.1",
        "build_timestamp": "2026-12-10T00:00:00Z",
        "builder_version": "fd-lex-bundle-builder@abc1234",
        "components": [
            {
                "name": "postgres",
                "image": "ccr.example.com/finddata/postgres",
                "digest": DIGEST,
                "role": "infra",
            }
        ],
        "data_packages": {
            "reference": {
                "included": True,
                "components": ["law_db"],
                "sha256_manifest": "data/reference/sha256-manifest.json",
            },
            "corpus": {"included": False, "sha256_manifest": ""},
            "wenshu": {
                "included": False,
                "legal_review_record": "",
                "sha256_manifest": "",
            },
        },
        "capabilities": {"public": [], "private": [], "host_deltas": {}},
        "host_deltas": {"cloud": [], "onprem": []},
        "provenance": {
            "source_repos": [],
            "build_command": "./scripts/build-bundle.sh 1.0.0-lex.1",
            "builder_sha": "abc1234",
        },
    }


class TestSamples(unittest.TestCase):
    def test_good_sample_passes(self) -> None:
        manifest = json.loads((SAMPLE / "bundle-manifest.sample.json").read_text(encoding="utf-8"))
        result = vm.validate(manifest)
        self.assertTrue(result["ok"], result["errors"])
        self.assertEqual(result["component_count"], 6)

    def test_bad_sample_errors_are_exactly_the_documented_four(self) -> None:
        """锁定 3.1 报告引用的四行红：新增检查不得改变这份样本的判词。"""
        manifest = json.loads((SAMPLE / "bundle-manifest.bad.json").read_text(encoding="utf-8"))
        result = vm.validate(manifest)
        self.assertFalse(result["ok"])
        self.assertEqual(len(result["errors"]), 4, result["errors"])
        joined = "\n".join(result["errors"])
        self.assertIn("bundle_version 不符合语义化版本: 'v1.0'", joined)
        self.assertIn("digest 非法(须 sha256:64hex): 'sha256:deadbeef'", joined)
        self.assertIn("role 非法: 'mainframe'", joined)
        self.assertIn("provenance 缺 'builder_sha'", joined)


class TestTypeHoles(unittest.TestCase):
    """原实现 `isinstance` 守卫会静默放行这些情况。"""

    def test_non_ascii_digits_are_not_a_version(self) -> None:
        # 仓内 schema 用 [0-9]；旧口径 \d 认阿拉伯-印度数字（实测 pass）
        manifest = minimal_manifest()
        manifest["bundle_version"] = "١.٢.٣"
        result = vm.validate(manifest)
        self.assertFalse(result["ok"], result)

    def test_non_string_digest_is_an_error(self) -> None:
        manifest = minimal_manifest()
        manifest["components"][0]["digest"] = 12345
        result = vm.validate(manifest)
        self.assertFalse(result["ok"])
        self.assertTrue(any("digest 必须是字符串" in e for e in result["errors"]), result["errors"])

    def test_duplicate_component_names(self) -> None:
        manifest = minimal_manifest()
        manifest["components"].append(dict(manifest["components"][0]))
        result = vm.validate(manifest)
        self.assertTrue(any("重名" in e for e in result["errors"]), result["errors"])

    def test_empty_components(self) -> None:
        manifest = minimal_manifest()
        manifest["components"] = []
        result = vm.validate(manifest)
        self.assertTrue(any("components 为空" in e for e in result["errors"]))

    def test_non_bool_included(self) -> None:
        manifest = minimal_manifest()
        manifest["data_packages"]["corpus"]["included"] = "false"
        result = vm.validate(manifest)
        self.assertTrue(any("included 必须是 bool" in e for e in result["errors"]))

    def test_included_true_requires_manifest_path(self) -> None:
        manifest = minimal_manifest()
        manifest["data_packages"]["corpus"] = {"included": True, "sha256_manifest": ""}
        result = vm.validate(manifest)
        self.assertTrue(any("sha256_manifest 不得为空" in e for e in result["errors"]))

    def test_wenshu_requires_legal_review_record_when_included(self) -> None:
        manifest = minimal_manifest()
        manifest["data_packages"]["wenshu"] = {
            "included": True,
            "legal_review_record": "",
            "sha256_manifest": "data/corpus/sha256-manifest.json",
        }
        result = vm.validate(manifest)
        self.assertTrue(any("legal_review_record 不得为空" in e for e in result["errors"]))

    def test_missing_data_package(self) -> None:
        manifest = minimal_manifest()
        del manifest["data_packages"]["corpus"]
        result = vm.validate(manifest)
        self.assertTrue(any("data_packages 缺 'corpus'" in e for e in result["errors"]))

    def test_capabilities_type(self) -> None:
        manifest = minimal_manifest()
        manifest["capabilities"]["public"] = "law_search"
        result = vm.validate(manifest)
        self.assertTrue(any("capabilities.public 必须是 array" in e for e in result["errors"]))

    def test_host_deltas_missing_onprem(self) -> None:
        manifest = minimal_manifest()
        del manifest["host_deltas"]["onprem"]
        result = vm.validate(manifest)
        self.assertTrue(any("host_deltas 缺 'onprem'" in e for e in result["errors"]))

    def test_empty_builder_sha(self) -> None:
        manifest = minimal_manifest()
        manifest["provenance"]["builder_sha"] = ""
        result = vm.validate(manifest)
        self.assertTrue(any("builder_sha 必须是非空字符串" in e for e in result["errors"]))

    def test_unknown_top_key_is_warning_only(self) -> None:
        manifest = minimal_manifest()
        manifest["pending_components"] = [{"name": "minio"}]
        manifest["future_field"] = {"x": 1}
        result = vm.validate(manifest)
        self.assertTrue(result["ok"], result["errors"])
        self.assertEqual(len(result["warnings"]), 1)


class TestCli(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self.tmp = Path(self._tmp.name)

    def tearDown(self) -> None:
        self._tmp.cleanup()

    def _write(self, payload) -> str:
        path = self.tmp / "m.json"
        path.write_text(json.dumps(payload), encoding="utf-8")
        return str(path)

    def _run(self, *args: str) -> tuple:
        out, err = io.StringIO(), io.StringIO()
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
            code = vm.main(list(args))
        return code, out.getvalue(), err.getvalue()

    def test_green_stdout_only(self) -> None:
        code, out, err = self._run(self._write(minimal_manifest()))
        self.assertEqual(code, 0)
        self.assertIn("OK: 1 个组件", out)
        self.assertEqual(err.strip(), "")

    def test_red_writes_nothing_to_stdout(self) -> None:
        manifest = minimal_manifest()
        manifest["bundle_version"] = "v1.0"
        code, out, err = self._run(self._write(manifest))
        self.assertEqual(code, 1)
        self.assertEqual(out, "", "失败明细不得写 stdout（原实现两股流交错）")
        self.assertIn("bundle_version 不符合语义化版本", err)

    def test_json_output_is_parseable(self) -> None:
        code, out, _ = self._run(self._write(minimal_manifest()), "--json")
        self.assertEqual(code, 0)
        payload = json.loads(out)
        self.assertTrue(payload["ok"])
        self.assertEqual(payload["component_count"], 1)

    def test_strict_keys_promotes_warning(self) -> None:
        manifest = minimal_manifest()
        manifest["future_field"] = True
        self.assertEqual(self._run(self._write(manifest))[0], 0)
        self.assertEqual(self._run(self._write(manifest), "--strict-keys")[0], 1)

    def test_missing_file_exit_two(self) -> None:
        code, _, err = self._run(str(self.tmp / "nope.json"))
        self.assertEqual(code, 2)
        self.assertIn("文件不存在", err)

    def test_directory_path_exits_two_not_traceback(self) -> None:
        """目录当 manifest 传：旧口径 IsADirectoryError 裸栈 exit 1（冒充校验失败）。"""
        code, _, err = self._run(str(self.tmp))
        self.assertEqual(code, 2)
        self.assertIn("无法读取", err)
        self.assertNotIn("Traceback", err)

    def test_non_utf8_manifest_exits_two_not_traceback(self) -> None:
        bad = self.tmp / "bad.json"
        bad.write_bytes(b"\xff\xfe")
        code, _, err = self._run(str(bad))
        self.assertEqual(code, 2)
        self.assertIn("无法读取", err)
        self.assertNotIn("Traceback", err)

    def test_no_args_usage_exit_two(self) -> None:
        self.assertEqual(self._run()[0], 2)


if __name__ == "__main__":
    unittest.main()
