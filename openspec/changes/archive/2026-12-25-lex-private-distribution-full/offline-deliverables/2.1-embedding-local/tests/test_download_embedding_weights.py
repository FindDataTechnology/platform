#!/usr/bin/env python3
"""权重获取/离线校验单测：绿例 + 负例（负例必须真红并指名具体文件/数值）。

跑法：
    python3 offline-deliverables/2.1-embedding-local/tests/test_download_embedding_weights.py -v
"""
from __future__ import annotations

import contextlib
import io
import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

TESTS_DIR = Path(__file__).resolve().parent
DELIVERABLE_DIR = TESTS_DIR.parent
CHANGE_ROOT = DELIVERABLE_DIR.parents[1]
SCRIPT = DELIVERABLE_DIR / "scripts" / "download_embedding_weights.py"
sys.path.insert(0, str(SCRIPT.parent))

import download_embedding_weights as weights  # noqa: E402


def build_fixture(root: Path, dimension: int = 1024) -> Path:
    """造一个「完整但很小」的权重目录（尺寸校验在测试里单独覆盖）。"""
    for rel in weights.REQUIRED_FILES:
        path = root / rel
        path.parent.mkdir(parents=True, exist_ok=True)
        if rel == "config.json":
            path.write_text(json.dumps({"hidden_size": dimension}), encoding="utf-8")
        elif rel == "model.safetensors":
            path.write_bytes(b"\x00" * 128)
        else:
            path.write_text(f"stub:{rel}\n", encoding="utf-8")
    return root


class FixtureCase(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self.tmp = Path(self._tmp.name)
        self.weights_dir = build_fixture(self.tmp / "weights")

    def tearDown(self) -> None:
        self._tmp.cleanup()


class TestGreen(FixtureCase):
    def test_complete_dir_passes_without_size_expectations(self) -> None:
        report = weights.verify(weights.scan_dir(self.weights_dir), expected_sizes={})
        self.assertTrue(report["ok"], report)
        self.assertEqual(report["file_count"], len(weights.REQUIRED_FILES))

    def test_cli_verify_only_green(self) -> None:
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            code = weights.main(
                ["--verify-only", str(self.weights_dir), "--ignore-size-check"]
            )
        self.assertEqual(code, 0)
        self.assertIn("dim=1024", out.getvalue())

    def test_write_manifest_then_verify_roundtrip(self) -> None:
        manifest_path = self.tmp / "weights.manifest.json"
        self.assertEqual(
            weights.main(
                [
                    "--write-manifest",
                    str(self.weights_dir),
                    "--manifest-out",
                    str(manifest_path),
                    # 合成夹具的 model.safetensors 只有 128 B，走显式豁免；
                    # 正式权重目录不带该 flag 时由尺寸闸拦截（见 TestRed）。
                    "--ignore-size-check",
                ]
            ),
            0,
        )
        report = weights.verify(
            weights.scan_dir(self.weights_dir),
            expected_sizes={},
            expected_manifest=json.loads(manifest_path.read_text(encoding="utf-8")),
        )
        self.assertTrue(report["ok"], report)


class TestRed(FixtureCase):
    def test_missing_file_named(self) -> None:
        (self.weights_dir / "tokenizer.json").unlink()
        report = weights.verify(weights.scan_dir(self.weights_dir), expected_sizes={})
        self.assertFalse(report["ok"])
        self.assertEqual(report["missing"], ["tokenizer.json"])

    def test_size_mismatch_names_both_numbers(self) -> None:
        report = weights.verify(
            weights.scan_dir(self.weights_dir),
            expected_sizes={"model.safetensors": 1_191_586_416},
        )
        self.assertFalse(report["ok"])
        self.assertEqual(
            report["size_mismatch"],
            [{"path": "model.safetensors", "expected": 1_191_586_416, "actual": 128}],
        )

    def test_cli_size_mismatch_is_red(self) -> None:
        """不传 --ignore-size-check 时，截断的 model.safetensors 必须被判红。"""
        err = io.StringIO()
        with contextlib.redirect_stderr(err):
            code = weights.main(["--verify-only", str(self.weights_dir)])
        self.assertEqual(code, 1)
        self.assertIn("尺寸不符: model.safetensors", err.getvalue())
        self.assertIn("1191586416", err.getvalue())

    def test_sha_mismatch_named(self) -> None:
        manifest = weights.build_manifest(weights.scan_dir(self.weights_dir))
        manifest["files"]["config.json"]["sha256"] = "0" * 64
        report = weights.verify(
            weights.scan_dir(self.weights_dir),
            expected_sizes={},
            expected_manifest=manifest,
        )
        self.assertFalse(report["ok"])
        self.assertEqual([i["path"] for i in report["sha_mismatch"]], ["config.json"])

    def test_manifest_lists_absent_file(self) -> None:
        manifest = weights.build_manifest(weights.scan_dir(self.weights_dir))
        manifest["files"]["README.md"] = {"sha256": "f" * 64, "size": 10}
        report = weights.verify(
            weights.scan_dir(self.weights_dir),
            expected_sizes={},
            expected_manifest=manifest,
        )
        self.assertFalse(report["ok"])
        self.assertEqual(report["manifest_missing"], ["README.md"])

    def test_tampered_bytes_break_manifest(self) -> None:
        manifest_path = self.tmp / "m.json"
        self.assertEqual(
            weights.main(
                [
                    "--write-manifest",
                    str(self.weights_dir),
                    "--manifest-out",
                    str(manifest_path),
                    "--ignore-size-check",
                ]
            ),
            0,
        )
        with (self.weights_dir / "tokenizer.json").open("a", encoding="utf-8") as handle:
            handle.write("tampered")
        err = io.StringIO()
        with contextlib.redirect_stderr(err):
            code = weights.main(
                [
                    "--verify-only",
                    str(self.weights_dir),
                    "--manifest",
                    str(manifest_path),
                    "--ignore-size-check",
                ]
            )
        self.assertEqual(code, 1)
        self.assertIn("sha256 不符: tokenizer.json", err.getvalue())

    def test_write_manifest_refuses_incomplete_dir(self) -> None:
        (self.weights_dir / "modules.json").unlink()
        err = io.StringIO()
        with contextlib.redirect_stderr(err):
            code = weights.main(
                [
                    "--write-manifest",
                    str(self.weights_dir),
                    "--manifest-out",
                    str(self.tmp / "out.json"),
                ]
            )
        self.assertEqual(code, 1)
        self.assertIn("modules.json", err.getvalue())
        self.assertFalse((self.tmp / "out.json").exists())

    def test_write_manifest_refuses_truncated_model(self) -> None:
        """截断下载的 model.safetensors 也是坏目录：不得生成 manifest（旧口径 exit 0）。"""
        out = self.tmp / "truncated.json"
        err = io.StringIO()
        with contextlib.redirect_stderr(err):
            code = weights.main(
                [
                    "--write-manifest",
                    str(self.weights_dir),
                    "--manifest-out",
                    str(out),
                ]
            )
        self.assertEqual(code, 1)
        self.assertIn("尺寸不符", err.getvalue())
        self.assertIn("model.safetensors", err.getvalue())
        self.assertIn("1191586416", err.getvalue())
        self.assertFalse(out.exists())

    def test_write_manifest_refuses_wrong_dimension(self) -> None:
        """不能给一份声明 1024 维的 manifest 配上非 1024 的权重。"""
        with tempfile.TemporaryDirectory() as tmp:
            root = build_fixture(Path(tmp) / "w", dimension=768)
            err = io.StringIO()
            with contextlib.redirect_stderr(err):
                code = weights.main(
                    [
                        "--write-manifest",
                        str(root),
                        "--manifest-out",
                        str(Path(tmp) / "out.json"),
                        "--ignore-size-check",
                    ]
                )
            self.assertEqual(code, 1)
            self.assertIn("768", err.getvalue())
            self.assertFalse((Path(tmp) / "out.json").exists())

    def test_unreadable_weight_file_is_named_not_traceback(self) -> None:
        # 只读命名空间下 model.scan_dir 的 open 抛 PermissionError：
        # 旧口径只捕 NotADirectoryError → 裸栈，不指名是哪个文件。
        if hasattr(os, "geteuid") and os.geteuid() == 0:
            self.skipTest("root 可读任意文件，权限负例不适用")
        (self.weights_dir / "model.safetensors").chmod(0o000)
        try:
            err = io.StringIO()
            with contextlib.redirect_stderr(err):
                code = weights.main(
                    ["--verify-only", str(self.weights_dir), "--ignore-size-check"]
                )
            self.assertEqual(code, 1)
            self.assertIn("目录扫描失败", err.getvalue())
            self.assertIn("model.safetensors", err.getvalue())
        finally:
            (self.weights_dir / "model.safetensors").chmod(0o644)

    def test_missing_dir_is_red(self) -> None:
        err = io.StringIO()
        with contextlib.redirect_stderr(err):
            code = weights.main(["--verify-only", str(self.tmp / "nope")])
        self.assertEqual(code, 1)
        self.assertIn("不是目录", err.getvalue())


class TestManifestOutputPath(FixtureCase):
    """--manifest-out 写不出来时必须具名退出，而不是裸栈冒充「校验失败」。"""

    def test_manifest_out_is_directory_is_named_exit_1(self) -> None:
        # 实测旧口径 IsADirectoryError 栈 + exit 1：退出码与「权重不完整」同码，
        # 构建机分不清「目录坏」还是「包坏」。
        out_dir = self.tmp / "out-dir"
        out_dir.mkdir()
        err = io.StringIO()
        with contextlib.redirect_stderr(err):
            code = weights.main(
                [
                    "--write-manifest", str(self.weights_dir),
                    "--manifest-out", str(out_dir),
                    "--ignore-size-check",
                ]
            )
        self.assertEqual(code, 2)
        self.assertIn("manifest 写入失败", err.getvalue())
        self.assertNotIn("Traceback", err.getvalue())

    def test_manifest_out_parent_is_file_is_named_exit_2(self) -> None:
        blocker = self.tmp / "not-a-dir"
        blocker.write_text("plain file", encoding="utf-8")
        err = io.StringIO()
        with contextlib.redirect_stderr(err):
            code = weights.main(
                [
                    "--write-manifest", str(self.weights_dir),
                    "--manifest-out", str(blocker / "m.json"),
                    "--ignore-size-check",
                ]
            )
        self.assertEqual(code, 2)
        self.assertIn("manifest 写入失败", err.getvalue())
        self.assertNotIn("Traceback", err.getvalue())


class TestManifestMustBeJudged(FixtureCase):
    """传了 manifest 就必须能真比对：空/缺键 manifest 不得静默放行（fail-open 回归）。"""

    def test_blank_manifest_cannot_certify_tampered_dir(self) -> None:
        # 篡改一个文件的内容，再拿空 manifest 来「校验」——旧口径 [verify] OK / exit 0
        (self.weights_dir / "config.json").write_text(
            json.dumps({"hidden_size": 1024}) + "\n", encoding="utf-8"
        )
        manifest = self.tmp / "blank.json"
        manifest.write_text("{}", encoding="utf-8")
        err = io.StringIO()
        with contextlib.redirect_stderr(err):
            code = weights.main(
                ["--verify-only", str(self.weights_dir), "--manifest", str(manifest)]
            )
        self.assertEqual(code, 1)
        self.assertIn("清单无效", err.getvalue())

    def test_manifest_without_directory_digest_is_red(self) -> None:
        manifest = weights.build_manifest(weights.scan_dir(self.weights_dir))
        manifest.pop("directory_sha256")
        report = weights.verify(
            weights.scan_dir(self.weights_dir),
            expected_sizes={},
            expected_manifest=manifest,
        )
        self.assertFalse(report["ok"])
        self.assertEqual(len(report["manifest_invalid"]), 1)

    def test_wrong_typed_files_is_named_not_traceback(self) -> None:
        manifest = self.tmp / "bad.json"
        manifest.write_text('{"files": "oops"}', encoding="utf-8")
        err = io.StringIO()
        with contextlib.redirect_stderr(err):
            code = weights.main(
                ["--verify-only", str(self.weights_dir), "--manifest", str(manifest)]
            )
        self.assertEqual(code, 1)
        self.assertIn("清单无效", err.getvalue())

    def test_malformed_manifest_json_is_named_not_traceback(self) -> None:
        manifest = self.tmp / "broken.json"
        manifest.write_text("{not json", encoding="utf-8")
        err = io.StringIO()
        with contextlib.redirect_stderr(err):
            code = weights.main(
                ["--verify-only", str(self.weights_dir), "--manifest", str(manifest)]
            )
        self.assertEqual(code, 1)
        self.assertIn("JSON 解析失败", err.getvalue())

    def test_missing_manifest_path_is_named_not_traceback(self) -> None:
        err = io.StringIO()
        with contextlib.redirect_stderr(err):
            code = weights.main(
                ["--verify-only", str(self.weights_dir), "--manifest", str(self.tmp / "nope.json")]
            )
        self.assertEqual(code, 1)
        self.assertIn("不存在", err.getvalue())

    def test_non_object_manifest_is_red(self) -> None:
        manifest = self.tmp / "list.json"
        manifest.write_text("[]", encoding="utf-8")
        report = weights.verify(
            weights.scan_dir(self.weights_dir),
            expected_sizes={},
            expected_manifest=json.loads(manifest.read_text(encoding="utf-8")),
        )
        self.assertFalse(report["ok"])
        self.assertTrue(report["manifest_invalid"])

    def test_non_object_config_is_named_not_traceback(self) -> None:
        (self.weights_dir / "config.json").write_text("[]", encoding="utf-8")
        err = io.StringIO()
        with contextlib.redirect_stderr(err):
            code = weights.main(["--verify-only", str(self.weights_dir), "--ignore-size-check"])
        self.assertEqual(code, 1)
        self.assertIn("维度不符", err.getvalue())

    def test_manifest_self_declared_totals_must_match_disk(self) -> None:
        """清单自述 file_count/total_bytes 被改成谎报值：旧口径仍 [verify] OK exit 0（实测）。"""
        manifest = weights.build_manifest(weights.scan_dir(self.weights_dir))
        manifest["file_count"] = 3
        manifest["total_bytes"] = 1
        report = weights.verify(
            weights.scan_dir(self.weights_dir),
            expected_sizes={},
            expected_manifest=manifest,
        )
        self.assertFalse(report["ok"])
        self.assertEqual(
            {item["field"] for item in report["manifest_count_mismatch"]},
            {"file_count", "total_bytes"},
        )

    def test_manifest_dimensions_and_chunk_format_must_match_library(self) -> None:
        """清单自述的向量口径（1024 维 / plain_text）就是 task 2.1 的对齐判据。

        旧口径不查这两个字段：dimensions 改成 768、chunk_format 改成 "json" 仍
        [verify] OK（实测）——把「与现役库向量口径对齐」换成任意声明也绿。
        """
        for key, value in (("dimensions", 768), ("chunk_format", "json")):
            manifest = weights.build_manifest(weights.scan_dir(self.weights_dir))
            manifest[key] = value
            report = weights.verify(
                weights.scan_dir(self.weights_dir),
                expected_sizes={},
                expected_manifest=manifest,
            )
            self.assertFalse(report["ok"], report)
            self.assertTrue(
                any(key in item for item in report["manifest_invalid"]),
                report["manifest_invalid"],
            )

    def test_manifest_numeric_fields_must_be_integers(self) -> None:
        """file_count: "10" / true、total_bytes: "..."：旧口径拿非数字去比 int。

        与磁盘数不等时落 count_mismatch（判词是「规模谎报」而不是「清单形状坏」），
        相等时直接放行；类型从未校验。
        """
        for key, value in (("file_count", "10"), ("file_count", True), ("total_bytes", "100")):
            manifest = weights.build_manifest(weights.scan_dir(self.weights_dir))
            manifest[key] = value
            report = weights.verify(
                weights.scan_dir(self.weights_dir),
                expected_sizes={},
                expected_manifest=manifest,
            )
            self.assertFalse(report["ok"], report)
            self.assertTrue(
                any("必须是整数" in item for item in report["manifest_invalid"]),
                report["manifest_invalid"],
            )

    def test_manifest_per_file_size_must_match_disk(self) -> None:
        """manifest.files[*].size 谎报：sha/total_bytes/file_count 都对时旧口径仍 ok。

        `size` 只查了类型没和磁盘比对（实测 config.json size=999999 判 ok=True）：
        清单自述的逐文件规模可写成任意值，「截断检测的前置」数字不可信。
        """
        manifest = weights.build_manifest(weights.scan_dir(self.weights_dir))
        actual_size = (self.weights_dir / "config.json").stat().st_size
        manifest["files"]["config.json"]["size"] = 999999
        report = weights.verify(
            weights.scan_dir(self.weights_dir),
            expected_sizes={},
            expected_manifest=manifest,
        )
        self.assertFalse(report["ok"], report)
        self.assertEqual(
            report["manifest_count_mismatch"],
            [{"field": "files[config.json].size", "expected": 999999, "actual": actual_size}],
        )

    def test_manifest_file_sha_must_be_hex_digest(self) -> None:
        """manifest.files[*].sha256 是任意短串：旧口径只查 string，把坏清单说成坏权重。"""
        manifest = weights.build_manifest(weights.scan_dir(self.weights_dir))
        manifest["files"]["config.json"]["sha256"] = "deadbeef"
        report = weights.verify(
            weights.scan_dir(self.weights_dir),
            expected_sizes={},
            expected_manifest=manifest,
        )
        self.assertFalse(report["ok"], report)
        self.assertTrue(
            any("64 位小写 hex" in item for item in report["manifest_invalid"]),
            report["manifest_invalid"],
        )

    def test_cli_flags_manifest_total_mismatch(self) -> None:
        path = self.tmp / "m.json"
        self.assertEqual(
            weights.main(
                [
                    "--write-manifest", str(self.weights_dir),
                    "--manifest-out", str(path),
                    "--ignore-size-check",
                ]
            ),
            0,
        )
        manifest = json.loads(path.read_text(encoding="utf-8"))
        manifest["file_count"] = 2
        path.write_text(json.dumps(manifest), encoding="utf-8")
        err = io.StringIO()
        with contextlib.redirect_stderr(err):
            code = weights.main(
                [
                    "--verify-only", str(self.weights_dir),
                    "--manifest", str(path),
                    "--ignore-size-check",
                ]
            )
        self.assertEqual(code, 1)
        self.assertIn("清单规模不符: file_count", err.getvalue())

    def test_manifest_missing_declared_fields_is_red(self) -> None:
        """删掉清单自述口径/规模字段：旧口径 `is not None` 静默跳过，实测 ok=True。

        dimensions / chunk_format 是「与现役法律库向量口径对齐」的判据本身；
        file_count / total_bytes 是清单自述的目录概况。字段缺席不是「没声明」，
        是没有可比对的清单。
        """
        for key in ("dimensions", "chunk_format", "file_count", "total_bytes"):
            manifest = weights.build_manifest(weights.scan_dir(self.weights_dir))
            manifest.pop(key)
            report = weights.verify(
                weights.scan_dir(self.weights_dir),
                expected_sizes={},
                expected_manifest=manifest,
            )
            self.assertFalse(report["ok"], key)
            self.assertTrue(
                any(key in item for item in report["manifest_invalid"]),
                (key, report["manifest_invalid"]),
            )

    def test_manifest_files_missing_size_is_red(self) -> None:
        """manifest.files[*].size 字段缺席：旧口径跳过逐文件规模校验（实测 ok=True）。"""
        manifest = weights.build_manifest(weights.scan_dir(self.weights_dir))
        manifest["files"]["config.json"].pop("size")
        report = weights.verify(
            weights.scan_dir(self.weights_dir),
            expected_sizes={},
            expected_manifest=manifest,
        )
        self.assertFalse(report["ok"], report)
        self.assertTrue(
            any("files[config.json].size" in item for item in report["manifest_invalid"]),
            report["manifest_invalid"],
        )


class TestDigestIdentity(unittest.TestCase):
    """图纸指纹必须「名字 + 内容」都参与：这是骨架版 compute_dir_sha256 的真缺陷。"""

    def test_rename_changes_digest(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / "a.json").write_text("x", encoding="utf-8")
            (root / "b.json").write_text("y", encoding="utf-8")
            before = weights.manifest_digest(weights.scan_dir(root))
            (root / "a.json").rename(root / "aa.json")
            after = weights.manifest_digest(weights.scan_dir(root))
        self.assertNotEqual(before, after)

    def test_split_into_two_files_changes_digest(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            one = Path(tmp) / "one"
            two = Path(tmp) / "two"
            one.mkdir()
            two.mkdir()
            (one / "a.bin").write_bytes(b"xy")
            (two / "a.bin").write_bytes(b"x")
            (two / "b.bin").write_bytes(b"y")
            # 骨架版：两者 read_bytes 拼接都是 b"xy" → 指纹相同（漏判）
            self.assertNotEqual(
                weights.manifest_digest(weights.scan_dir(one)),
                weights.manifest_digest(weights.scan_dir(two)),
            )


class TestDimension(unittest.TestCase):
    def test_green(self) -> None:
        self.assertTrue(weights.check_dimension({"hidden_size": 1024})["ok"])

    def test_red_names_declared_value(self) -> None:
        result = weights.check_dimension({"hidden_size": 768})
        self.assertFalse(result["ok"])
        self.assertIn("768", result["reason"])

    def test_red_when_undeclared(self) -> None:
        result = weights.check_dimension({})
        self.assertFalse(result["ok"])
        self.assertIn("未声明", result["reason"])

    def test_cli_red_on_wrong_dimension(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = build_fixture(Path(tmp) / "w", dimension=768)
            err = io.StringIO()
            with contextlib.redirect_stderr(err):
                code = weights.main(["--verify-only", str(root), "--ignore-size-check"])
        self.assertEqual(code, 1)
        self.assertIn("维度不符", err.getvalue())
        self.assertIn("1024", err.getvalue())


class TestImportHygiene(unittest.TestCase):
    def test_offline_path_imports_no_heavy_runtime(self) -> None:
        """--verify-only 必须能在无 torch / 无 huggingface_hub 的验收机跑。"""
        probe = (
            "import sys;"
            f"sys.path.insert(0, {str(SCRIPT.parent)!r});"
            "import download_embedding_weights;"
            "bad=[m for m in ('torch','sentence_transformers','huggingface_hub')"
            " if m in sys.modules];"
            "print('loaded:', bad);"
            "sys.exit(1 if bad else 0)"
        )
        result = subprocess.run(
            [sys.executable, "-c", probe], capture_output=True, text=True
        )
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertIn("loaded: []", result.stdout)


if __name__ == "__main__":
    unittest.main()
