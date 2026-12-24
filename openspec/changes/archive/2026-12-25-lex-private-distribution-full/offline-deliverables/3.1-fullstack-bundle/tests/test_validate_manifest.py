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
            "source_repos": [
                {
                    "name": "fd-lex",
                    "url": "https://gitee.com/FindDataTechnology/fd-lex",
                    "commit": "abc1234",
                }
            ],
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


class TestSchemaTypeHoles(unittest.TestCase):
    """schema 里有类型/闭集/格式约束，旧校验器只查「字段存在」。以下旧口径全判绿（实测）。"""

    def assert_red(self, mutate, needle: str) -> None:
        manifest = minimal_manifest()
        mutate(manifest)
        result = vm.validate(manifest)
        self.assertFalse(result["ok"], result)
        joined = "\n".join(result["errors"])
        self.assertIn(needle, joined)

    def test_empty_build_timestamp_is_red(self) -> None:
        self.assert_red(lambda m: m.update(build_timestamp=""), "build_timestamp 不符合 ISO 8601")

    def test_garbage_build_timestamp_is_red(self) -> None:
        self.assert_red(
            lambda m: m.update(build_timestamp="not a timestamp"),
            "build_timestamp 不符合 ISO 8601",
        )

    def test_empty_component_name_and_image_are_red(self) -> None:
        self.assert_red(lambda m: m["components"][0].update(name=""), "name 不得为空")
        self.assert_red(lambda m: m["components"][0].update(image=""), "image 不得为空")

    def test_reference_components_must_be_array_and_known(self) -> None:
        def as_string(m):
            m["data_packages"]["reference"]["components"] = "law_db"

        def unknown(m):
            m["data_packages"]["reference"]["components"] = ["sqlite"]

        self.assert_red(as_string, "reference.components 必须是 array")
        self.assert_red(unknown, "reference.components 含非法项")

    def test_reference_included_true_needs_at_least_one_component(self) -> None:
        self.assert_red(
            lambda m: m["data_packages"]["reference"].update(components=[]),
            "reference.included=true 时 components 不得为空",
        )

    def test_capability_items_must_be_nonempty_strings(self) -> None:
        self.assert_red(lambda m: m["capabilities"].update(public=[""]), "每一项必须是非空字符串")
        self.assert_red(lambda m: m["capabilities"].update(private=[123]), "每一项必须是非空字符串")

    def test_capabilities_host_deltas_must_be_object(self) -> None:
        self.assert_red(
            lambda m: m["capabilities"].update(host_deltas=""), "capabilities.host_deltas 必须是 object"
        )

    def test_host_deltas_sides_must_be_arrays(self) -> None:
        self.assert_red(lambda m: m["host_deltas"].update(cloud="managed"), "host_deltas.cloud 必须是 array")

    def test_source_repos_empty_array_is_red(self) -> None:
        """空 source_repos：一条来源仓都没有的 bundle 无法复核构建来源。

        实测旧口径：`"source_repos": []` 判 ok=True；且 build-bundle.sh 生成的 manifest
        硬编码空数组（round 30 前），自家校验全绿。design §2 骨架与 sample 都是三条。
        """
        self.assert_red(
            lambda m: m["provenance"].update(source_repos=[]),
            "source_repos 不得为空",
        )

    def test_source_repos_items_must_be_complete_objects(self) -> None:
        self.assert_red(
            lambda m: m["provenance"].update(source_repos=[123]),
            "source_repos[0] 必须是 object",
        )
        self.assert_red(
            lambda m: m["provenance"].update(source_repos=[{"name": "r", "commit": "c"}]),
            "source_repos[0].url 必须是非空字符串",
        )

    def test_empty_build_command_is_red(self) -> None:
        self.assert_red(
            lambda m: m["provenance"].update(build_command=""),
            "build_command 必须是非空字符串",
        )

    def test_null_required_strings_are_red(self) -> None:
        # 必填 string 字段写成 null：旧口径 `value is not None and ...` 把 null 当
        # 「跳过校验」，实测 `build_timestamp: null` + `builder_version: null` 的清单
        # 仍 `[manifest] OK: 6 个组件`、exit 0。
        self.assert_red(
            lambda m: m.update(build_timestamp=None),
            "build_timestamp 不得为 null",
        )
        self.assert_red(
            lambda m: m.update(builder_version=None),
            "builder_version 不得为 null",
        )

    def test_null_component_fields_are_red(self) -> None:
        # 组件必填字段写成 null：旧口径 `name is not None and ...` 把 null 当「未给」，
        # 六个组件的 name/image/role 全 null 仍 `[manifest] OK`、exit 0（实测）。
        self.assert_red(
            lambda m: m["components"][0].update(name=None),
            "name 不得为 null",
        )
        self.assert_red(
            lambda m: m["components"][0].update(image=None),
            "image 不得为 null",
        )
        self.assert_red(
            lambda m: m["components"][0].update(role=None),
            "role 不得为 null",
        )

    def test_null_required_sections_are_red(self) -> None:
        # 顶层必填 section 写成 null：旧口径 `if components is None: pass` 把 null 当
        # 「未给」，schema 的 array/object 类型从未校验——`"components": null` 实测
        # exit 0 并打印「0 个组件 OK」。
        for key, expected in (
            ("components", "array"),
            ("data_packages", "object"),
            ("capabilities", "object"),
            ("host_deltas", "object"),
            ("provenance", "object"),
        ):
            self.assert_red(
                lambda m, key=key: m.update({key: None}),
                f"{key} 不得为 null（schema 要求 {expected}）",
            )

    def test_empty_builder_version_is_red(self) -> None:
        # schema 只写 type:string，但没有构建器版本的 bundle 无法复核来源；
        # 与 build_timestamp 空串同型（旧口径仅查类型，空串判绿）。
        self.assert_red(
            lambda m: m.update(builder_version=""),
            "builder_version 不得为空",
        )

    def test_component_healthcheck_and_resources_types_are_checked(self) -> None:
        # schema: healthcheck string；resources object 的两个字段 string。旧口径
        # 完全不看，`healthcheck: 42` / `resources: "2G"` / `memory_limit: 512` 全绿（实测）。
        self.assert_red(
            lambda m: m["components"][0].update(healthcheck=42),
            "healthcheck 必须是非空字符串",
        )
        self.assert_red(
            lambda m: m["components"][0].update(resources="2G"),
            "resources 必须是 object",
        )
        self.assert_red(
            lambda m: m["components"][0].update(
                resources={"memory_limit": 512}
            ),
            "resources.memory_limit 必须是非空字符串",
        )

    def test_reference_included_false_is_red(self) -> None:
        # schema 对 reference 写的是 const:true；旧口径只查 bool 类型（实测 exit 0）。
        self.assert_red(
            lambda m: m["data_packages"]["reference"].update(included=False),
            "reference.included 必须为 true",
        )

    def test_whitespace_only_required_strings_are_red(self) -> None:
        # 空白串不是「有值」：旧口径 included=true 只查 `not manifest_path`（空串），
        # 纯空白 `"   "` 判绿；builder_sha 只查 `not sha`，同样放过空白（实测 exit 0）。
        # 构建机若被 shell 变量误写成空白，bundle 的复核锚点（清单路径 / 构建提交）就空了。
        self.assert_red(
            lambda m: m["provenance"].update(builder_sha="   "),
            "builder_sha 必须是非空字符串",
        )
        self.assert_red(
            lambda m: m["data_packages"]["reference"].update(sha256_manifest="   "),
            "sha256_manifest 不得为空",
        )
        self.assert_red(
            lambda m: m["data_packages"]["wenshu"].update(
                included=True,
                legal_review_record="   ",
                sha256_manifest="data/corpus/sha256-manifest.json",
            ),
            "legal_review_record 不得为空",
        )

    def test_sha256_manifest_must_be_string(self) -> None:
        # 未随包时 schema 允许空串，但 null / 数字不是字符串。
        self.assert_red(
            lambda m: m["data_packages"]["corpus"].update(sha256_manifest=None),
            "corpus.sha256_manifest 必须是字符串",
        )

    def test_capabilities_host_deltas_entries_are_checked(self) -> None:
        # schema: additionalProperties 是 object（available bool / reason string）。
        # 旧口径只查外层 object 类型（实测 `{"x": "y"}`、`available: "false"` 都 exit 0）。
        self.assert_red(
            lambda m: m["capabilities"].update(host_deltas={"gpu": "yes"}),
            "capabilities.host_deltas.gpu 必须是 object",
        )
        self.assert_red(
            lambda m: m["capabilities"].update(
                host_deltas={"gpu": {"available": "false"}}
            ),
            "available 必须是 bool",
        )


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


class TestTrailingNewline(unittest.TestCase):
    """正则尾锚 `$` 也匹配「末尾换行符之前」：带 `\\n` 的字段旧口径判绿。

    Python 的 `$` 同时匹配串尾与末尾换行前，JSON 里 `"digest": "sha256:<64hex>\\n"`
    （shell 取 digest 未剥换行）通过 `DIGEST_RE.match`，manifest 声称的摘要与
    docker 实际比对的口径不一致仍 [OK]；`bundle_version` / `build_timestamp`
    尾带 `\\n` 同样漏过。尾锚必须是 `\\Z`（只认串尾）。
    """

    def test_digest_with_trailing_newline_is_rejected(self) -> None:
        manifest = minimal_manifest()
        manifest["components"][0]["digest"] = DIGEST + "\n"
        result = vm.validate(manifest)
        self.assertFalse(result["ok"], result)
        self.assertTrue(any("digest 非法" in e for e in result["errors"]), result["errors"])

    def test_version_with_trailing_newline_is_rejected(self) -> None:
        manifest = minimal_manifest()
        manifest["bundle_version"] = "1.0.0\n"
        result = vm.validate(manifest)
        self.assertFalse(result["ok"], result)
        self.assertTrue(any("bundle_version" in e for e in result["errors"]), result["errors"])

    def test_timestamp_with_trailing_newline_is_rejected(self) -> None:
        manifest = minimal_manifest()
        manifest["build_timestamp"] = "2026-12-10T00:00:00Z\n"
        result = vm.validate(manifest)
        self.assertFalse(result["ok"], result)
        self.assertTrue(any("build_timestamp" in e for e in result["errors"]), result["errors"])


class TestImpossibleTimestamp(unittest.TestCase):
    """`build_timestamp` 只有形状校验：不存在的日期/时间旧口径也判 [OK]（实测）。

    `TIMESTAMP_RE` 只查 `[0-9]{2}` 位宽，`2026-13-45T25:99:99Z` / `2026-02-30T00:00:00Z`
    都匹配；schema 写的是 `format: date-time`，形状对不代表是真实可复核的构建时刻。
    """

    def test_impossible_calendar_timestamps_are_rejected(self) -> None:
        for value in (
            "2026-13-45T25:99:99Z",
            "2026-02-30T00:00:00Z",
            "2026-12-10T00:00:00+25:00",
        ):
            manifest = minimal_manifest()
            manifest["build_timestamp"] = value
            result = vm.validate(manifest)
            self.assertFalse(result["ok"], value)
            self.assertTrue(
                any("build_timestamp" in e for e in result["errors"]), result["errors"]
            )

    def test_real_fractional_timestamp_still_passes(self) -> None:
        manifest = minimal_manifest()
        manifest["build_timestamp"] = "2026-12-10T00:00:00.123456Z"
        result = vm.validate(manifest)
        self.assertTrue(result["ok"], result["errors"])


if __name__ == "__main__":
    unittest.main()
