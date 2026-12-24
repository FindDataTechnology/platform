#!/usr/bin/env python3
"""render-compose.py 单测：占位发现/替换、缺变量 fail-closed、env 文件语义、CLI 退出码。

跑法：
    python3 offline-deliverables/3.1-fullstack-bundle/tests/test_render_compose.py -v
"""
from __future__ import annotations

import importlib.util
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

TESTS_DIR = Path(__file__).resolve().parent
DELIVERABLE_DIR = TESTS_DIR.parent
SCRIPT = DELIVERABLE_DIR / "scripts" / "render-compose.py"

_spec = importlib.util.spec_from_file_location("render_compose", SCRIPT)
rc = importlib.util.module_from_spec(_spec)
assert _spec and _spec.loader
_spec.loader.exec_module(rc)  # 文件名带连字符，不能直接 import

TEMPLATE = "image: \"{{A_IMAGE}}@{{A_DIGEST}}\"\nendpoint: \"{{ENDPOINT}}\"\n"


class PureRenderTest(unittest.TestCase):
    def test_find_placeholders_sorted_and_deduped(self) -> None:
        text = "{{B}} {{A}} {{B}}"
        self.assertEqual(rc.find_placeholders(text), ["A", "B"])

    def test_render_substitutes_every_occurrence(self) -> None:
        out = rc.render(TEMPLATE, {"A_IMAGE": "img", "A_DIGEST": "sha256:x", "ENDPOINT": ""},
                        allow_empty=["ENDPOINT"])
        self.assertEqual(out, "image: \"img@sha256:x\"\nendpoint: \"\"\n")

    def test_missing_variable_raises_with_name(self) -> None:
        with self.assertRaises(rc.RenderError) as ctx:
            rc.render(TEMPLATE, {"A_IMAGE": "img", "A_DIGEST": "sha256:x"})
        self.assertEqual(ctx.exception.code, 2)
        self.assertEqual(ctx.exception.missing, ["ENDPOINT"])
        self.assertIn("ENDPOINT", str(ctx.exception))

    def test_empty_value_is_missing_unless_allowed(self) -> None:
        env = {"A_IMAGE": "img", "A_DIGEST": "sha256:x", "ENDPOINT": ""}
        with self.assertRaises(rc.RenderError):
            rc.render(TEMPLATE, env)
        out = rc.render(TEMPLATE, env, allow_empty=["ENDPOINT"])
        self.assertIn("endpoint: \"\"", out)

    def test_lowercase_placeholder_is_residue_and_rejected(self) -> None:
        with self.assertRaises(rc.RenderError) as ctx:
            rc.render("x: {{lower}}\n", {})
        self.assertEqual(ctx.exception.code, 2)
        self.assertIn("未解析占位", str(ctx.exception))

    def test_plain_text_without_placeholders_roundtrips(self) -> None:
        self.assertEqual(rc.render("a: 1\n", {}), "a: 1\n")


class EnvFileTest(unittest.TestCase):
    def test_comments_export_quotes_and_equals_in_value(self) -> None:
        text = (
            "# comment\n"
            "\n"
            "export A_IMAGE=registry.local/a:1\n"
            "B='quoted value'\n"
            'C="has=equals"\n'
        )
        env = rc.parse_env_file(text)
        self.assertEqual(env["A_IMAGE"], "registry.local/a:1")
        self.assertEqual(env["B"], "quoted value")
        self.assertEqual(env["C"], "has=equals")

    def test_bad_line_rejected(self) -> None:
        with self.assertRaises(rc.RenderError) as ctx:
            rc.parse_env_file("JUSTAWORD\n")
        self.assertEqual(ctx.exception.code, 2)
        self.assertIn("第 1 行", str(ctx.exception))


class CliTest(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)
        self.addCleanup(self.tmp.cleanup)
        self.template = self.root / "compose.template"
        self.template.write_text(TEMPLATE, encoding="utf-8")

    def _env_file(self, **overrides):
        values = {"A_IMAGE": "registry.local/a", "A_DIGEST": "sha256:" + "a" * 64,
                  "ENDPOINT": "http://local:1"}
        values.update(overrides)
        path = self.root / "bundle.env"
        path.write_text("".join("%s=%s\n" % (k, v) for k, v in values.items()), encoding="utf-8")
        return path

    def _run(self, *args, env=None):
        base = {k: v for k, v in os.environ.items() if k not in
                ("A_IMAGE", "A_DIGEST", "ENDPOINT")}
        if env:
            base.update(env)
        return subprocess.run(
            [sys.executable, str(SCRIPT), *map(str, args)],
            capture_output=True, text=True, env=base, timeout=30,
        )

    def test_cli_happy_path_writes_rendered_file(self) -> None:
        out = self.root / "out" / "docker-compose.yaml"
        res = self._run(self.template, out, "--env-file", self._env_file())
        self.assertEqual(res.returncode, 0, res.stderr)
        body = out.read_text(encoding="utf-8")
        self.assertNotIn("{{", body)
        self.assertIn("registry.local/a@sha256:", body)
        self.assertIn("3 个变量", res.stdout)

    def test_cli_missing_var_exits_two_and_writes_nothing(self) -> None:
        env_file = self.root / "partial.env"
        env_file.write_text("A_IMAGE=img\nA_DIGEST=sha256:x\n", encoding="utf-8")
        out = self.root / "out.yaml"
        res = self._run(self.template, out, "--env-file", env_file)
        self.assertEqual(res.returncode, 2)
        self.assertIn("ENDPOINT", res.stderr)
        self.assertFalse(out.exists(), "失败时不得写出半成品 compose")

    def test_cli_check_does_not_write(self) -> None:
        out = self.root / "out.yaml"
        res = self._run(self.template, "--check", "--env-file", self._env_file())
        self.assertEqual(res.returncode, 0, res.stderr)
        self.assertIn("OK(check)", res.stdout)
        self.assertFalse(out.exists())

    def test_cli_requires_output_without_check(self) -> None:
        res = self._run(self.template, "--env-file", self._env_file())
        self.assertEqual(res.returncode, 2)
        self.assertIn("OUTPUT", res.stderr)

    def test_cli_missing_template_exits_two(self) -> None:
        res = self._run(self.root / "nope.template", self.root / "out.yaml")
        self.assertEqual(res.returncode, 2)
        self.assertIn("模板不存在", res.stderr)

    def test_cli_non_utf8_template_exits_two_not_traceback(self) -> None:
        bad_template = self.root / "bad.template"
        bad_template.write_bytes(b"\xff\xfe")
        out = self.root / "out.yaml"
        res = self._run(bad_template, out, "--env-file", self._env_file())
        self.assertEqual(res.returncode, 2)
        self.assertIn("模板读取失败", res.stderr)
        self.assertNotIn("Traceback", res.stderr)
        self.assertFalse(out.exists())

    def test_cli_non_utf8_env_file_exits_two_not_traceback(self) -> None:
        bad_env = self.root / "bad.env"
        bad_env.write_bytes(b"\xff\xfe")
        out = self.root / "out.yaml"
        res = self._run(self.template, out, "--env-file", bad_env)
        self.assertEqual(res.returncode, 2)
        self.assertIn("env 文件读取失败", res.stderr)
        self.assertNotIn("Traceback", res.stderr)
        self.assertFalse(out.exists())

    def test_process_env_overrides_env_file(self) -> None:
        out = self.root / "out.yaml"
        res = self._run(self.template, out, "--env-file", self._env_file(),
                        env={"A_IMAGE": "override.local/img"})
        self.assertEqual(res.returncode, 0, res.stderr)
        self.assertIn("override.local/img", out.read_text(encoding="utf-8"))

    def test_write_failure_exits_one(self) -> None:
        blocker = self.root / "blocked"
        blocker.write_text("not a dir", encoding="utf-8")
        res = self._run(self.template, blocker / "out.yaml", "--env-file", self._env_file())
        self.assertEqual(res.returncode, 1)
        self.assertIn("写输出失败", res.stderr)


if __name__ == "__main__":
    unittest.main()
