#!/usr/bin/env python3
"""3.1 全栈拓扑静态回归：设计文档 / 渲染源 / 仓根副本三方一致 + 可离线判定的硬约束。

判据（不依赖 docker daemon、不依赖第三方库，全部本机可跑）：
  - 设计文档里的 compose 块、kit 模板、仓根 docker-compose.lex-full.yaml 逐字节一致；
  - 12 个服务，镜像一律 digest 占位（禁止浮动 tag）；
  - 无云端专属端点（与 ci-guards.sh 同一张清单）；
  - secrets / volumes / depends_on / networks / 绑定挂载引用闭合；
  - 用完整环境渲染后仍是合法拓扑，且不再残留占位。

compose 的解析用本文件内置的迷你解析器（标准库），只覆盖本模板用到的 YAML 子集；
若环境里恰好装了 PyYAML，会额外做一次交叉校验（test_mini_parser_agrees_with_pyyaml）。

跑法：
    python3 offline-deliverables/3.1-fullstack-bundle/tests/test_compose_topology.py -v
"""
from __future__ import annotations

import importlib.util
import re
import subprocess
import tempfile
import unittest
from pathlib import Path

TESTS_DIR = Path(__file__).resolve().parent
BUNDLE_DIR = TESTS_DIR.parent
TEMPLATE = BUNDLE_DIR / "docker-compose.lex-full.yaml.template"
DESIGN = BUNDLE_DIR / "fullstack-bundle-design.md"
GUARD = BUNDLE_DIR / "scripts" / "ci-guards.sh"
CLOUD_SAMPLE = BUNDLE_DIR / "sample" / "docker-compose.cloud-dep.yaml"
CLEAN_SAMPLE = BUNDLE_DIR / "sample" / "docker-compose.clean.yaml"
BUILD_ENV_TEMPLATE = BUNDLE_DIR / "env.bundle.template"
RUNTIME_ENV_TEMPLATE = BUNDLE_DIR / "env.install.template"

# 仓根副本：tests → 3.1-fullstack-bundle → offline-deliverables → change → changes → openspec → repo
REPO_ROOT = TESTS_DIR.parents[5]
ROOT_COPY = REPO_ROOT / "docker-compose.lex-full.yaml"

_spec = importlib.util.spec_from_file_location("render_compose", BUNDLE_DIR / "scripts" / "render-compose.py")
rc = importlib.util.module_from_spec(_spec)
assert _spec and _spec.loader
_spec.loader.exec_module(rc)

EXPECTED_SERVICES = {
    "postgres", "qdrant", "minio", "redis",
    "fd-legal-search-mcp", "lawbench-api", "lawbench-worker",
    "fd-lex-fleet-supervisor", "mcp-gateway", "registry",
    "prometheus", "grafana",
}
CLOUD_ENDPOINTS = [
    "rds.amazonaws.com", "cloudsql.googleapis.com", "api.siliconflow.cn",
    "api.openai.com", "api.deepseek.com", "api.anthropic.com",
    "finddatatech.cloud", "file.finddatatech.cloud", "auth.finddatatech.cloud",
]
LIST_KEYS = ("secrets", "volumes", "networks", "ports")


# ── 迷你 compose 解析器（标准库；只覆盖本模板的 YAML 子集）─────────────────

def _strip_quotes(value: str) -> str:
    value = value.strip()
    if len(value) >= 2 and value[0] == value[-1] and value[0] in "\"'":
        return value[1:-1]
    return value


def _split_line(raw: str):
    indent = len(raw) - len(raw.lstrip(" "))
    return indent, raw.strip()


def _sections(text: str):
    sections, current = {}, None
    for raw in str(text).splitlines():
        if not raw.strip() or raw.lstrip().startswith("#"):
            continue
        indent, line = _split_line(raw)
        if indent == 0:
            current = line.partition(":")[0].strip()
            sections.setdefault(current, [])
        else:
            sections.setdefault(current, []).append((indent, line))
    return sections


def _new_service():
    return {"image": None, "secrets": [], "volumes": [], "networks": [],
            "ports": [], "depends_on": [], "environment": {}}


def _inline_list(value: str):
    body = value.strip()
    if body.startswith("[") and body.endswith("]"):
        body = body[1:-1]
    return [_strip_quotes(x) for x in body.split(",") if x.strip()]


def _parse_services(lines):
    services, name, key = {}, None, None
    for indent, line in lines:
        if indent == 2 and line.endswith(":"):
            name = _strip_quotes(line[:-1])
            services[name] = _new_service()
            key = None
            continue
        if name is None:
            continue
        if indent == 4:
            raw_key, sep, raw_value = line.partition(":")
            key = raw_key.strip()
            value = _strip_quotes(raw_value)
            if key == "image":
                services[name]["image"] = value
            elif key in LIST_KEYS:
                services[name][key] = _inline_list(value) if value.startswith("[") else []
            elif key == "depends_on":
                services[name]["depends_on"] = _inline_list(value) if value.startswith("[") else []
            elif key == "environment":
                services[name]["environment"] = {}
            continue
        if indent == 6 and key in LIST_KEYS:
            if line.startswith("- "):
                services[name][key].append(_strip_quotes(line[2:]))
        elif indent == 6 and key == "depends_on":
            if line.startswith("- "):
                services[name]["depends_on"].append(_strip_quotes(line[2:]))
            elif line.endswith(":"):
                services[name]["depends_on"].append(_strip_quotes(line[:-1]))
        elif indent == 6 and key == "environment":
            env_key, sep, env_value = line.partition(":")
            if sep:
                services[name]["environment"][env_key.strip()] = _strip_quotes(env_value)
    return services


def _top_names(lines):
    return {_strip_quotes(line[:-1]) for indent, line in lines if indent == 2 and line.endswith(":")}


def _parse_secrets(lines):
    secrets, name = {}, None
    for indent, line in lines:
        if indent == 2 and line.endswith(":"):
            name = _strip_quotes(line[:-1])
            secrets[name] = {}
        elif indent == 4 and name and line.startswith("file:"):
            secrets[name]["file"] = _strip_quotes(line[len("file:"):])
    return secrets


def parse_compose(text):
    sections = _sections(text)
    return {
        "services": _parse_services(sections.get("services", [])),
        "volumes": _top_names(sections.get("volumes", [])),
        "networks": _top_names(sections.get("networks", [])),
        "secrets": _parse_secrets(sections.get("secrets", [])),
    }


def design_block() -> str:
    """抽出设计文档里第一个 ```yaml 代码块（即 §1 的 compose 全文）。"""
    lines = DESIGN.read_text(encoding="utf-8").splitlines()
    start = None
    for i, line in enumerate(lines):
        if line.strip() == "```yaml":
            start = i + 1
            break
    assert start is not None, "设计文档缺少 ```yaml 代码块"
    for j in range(start, len(lines)):
        if lines[j].strip() == "```":
            return "\n".join(lines[start:j])
    raise AssertionError("设计文档 ```yaml 代码块未闭合")


def design_bash_blocks():
    """设计文档里的全部 ```bash 代码块（按出现顺序）。"""
    lines = DESIGN.read_text(encoding="utf-8").splitlines()
    blocks, start = [], None
    for i, line in enumerate(lines):
        if start is None and line.strip() == "```bash":
            start = i + 1
        elif start is not None and line.strip() == "```":
            blocks.append("\n".join(lines[start:i]))
            start = None
    return blocks


def normalize(text: str) -> str:
    return "\n".join(line.rstrip() for line in text.strip("\n").splitlines())


class TopologyTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls.text = TEMPLATE.read_text(encoding="utf-8")
        cls.data = parse_compose(cls.text)
        cls.services = cls.data["services"]

    def test_service_set_is_exactly_the_designed_topology(self) -> None:
        self.assertEqual(len(self.services), 12)
        self.assertEqual(set(self.services), EXPECTED_SERVICES)

    def test_design_doc_block_matches_template(self) -> None:
        self.assertEqual(normalize(design_block()), normalize(self.text),
                         "设计文档 §1 的 compose 与 kit 模板漂移")

    def test_design_runtime_env_block_matches_template(self) -> None:
        """§5 的运行时 env 块必须与 env.install.template 一致：两处各写一份就是第二真源。"""
        matches = [b for b in design_bash_blocks()
                   if "MODEL_WEIGHTS_HOST_PATH" in b and "PG_PASSWORD" in b]
        self.assertTrue(matches, "设计文档缺少 §5 运行时 env 代码块")
        actual = RUNTIME_ENV_TEMPLATE.read_text(encoding="utf-8")
        self.assertEqual(normalize(matches[0]), normalize(actual),
                         "设计文档 §5 的运行时 env 与 env.install.template 漂移")

    def test_repo_root_copy_matches_template(self) -> None:
        if not (REPO_ROOT / ".git").exists():
            self.skipTest("kit 离开仓库时无仓根副本可对（便携模式）")
        self.assertTrue(ROOT_COPY.is_file(), "仓根缺少 docker-compose.lex-full.yaml")
        self.assertEqual(ROOT_COPY.read_bytes(), TEMPLATE.read_bytes(),
                         "仓根副本与 kit 模板不逐字节一致")

    def test_every_image_is_digest_pinned_placeholder(self) -> None:
        pattern = re.compile(r"^[^\s]+@\{\{[A-Z0-9_]+_DIGEST\}\}$")
        for name, svc in self.services.items():
            with self.subTest(service=name):
                self.assertRegex(svc["image"] or "", pattern)

    def test_no_cloud_only_endpoints(self) -> None:
        for endpoint in CLOUD_ENDPOINTS:
            with self.subTest(endpoint=endpoint):
                self.assertNotIn(endpoint, self.text)

    def test_secrets_are_defined_and_mounted_as_files(self) -> None:
        defined = set(self.data["secrets"])
        for name, svc in self.services.items():
            for secret in svc["secrets"]:
                with self.subTest(service=name, secret=secret):
                    self.assertIn(secret, defined)
        for secret, spec in self.data["secrets"].items():
            with self.subTest(secret=secret):
                self.assertTrue(spec.get("file", "").startswith("./secrets/"))
                self.assertTrue(spec.get("file", "").endswith(".txt"))

    def test_file_env_vars_point_at_declared_secrets(self) -> None:
        defined = set(self.data["secrets"])
        for name, svc in self.services.items():
            for key, value in svc["environment"].items():
                if not (key.endswith("_FILE") and str(value).startswith("/run/secrets/")):
                    continue
                secret = str(value).rsplit("/", 1)[-1]
                with self.subTest(service=name, var=key):
                    self.assertIn(secret, defined)

    def test_depends_on_targets_exist(self) -> None:
        for name, svc in self.services.items():
            for dep in svc["depends_on"]:
                with self.subTest(service=name, dep=dep):
                    self.assertIn(dep, self.services)

    def test_named_volumes_are_declared(self) -> None:
        for name, svc in self.services.items():
            for mount in svc["volumes"]:
                source = str(mount).split(":", 1)[0]
                if source.startswith(".") or source.startswith("/"):
                    continue  # bind mount，由产物目录提供
                with self.subTest(service=name, volume=source):
                    self.assertIn(source, self.data["volumes"])

    def test_relative_bind_mounts_exist_in_kit(self) -> None:
        """compose 里 ./x 的绑定挂载在 bundle 里必须有源，否则 up 时才炸。"""
        for name, svc in self.services.items():
            for mount in svc["volumes"]:
                source = str(mount).split(":", 1)[0]
                if not source.startswith("./"):
                    continue
                if source.startswith("./secrets/"):
                    continue  # 安装期由 prepare-secrets.sh 生成
                with self.subTest(service=name, source=source):
                    self.assertTrue((BUNDLE_DIR / source[2:]).exists(),
                                    "kit 缺绑定挂载源: %s" % source)

    def test_single_internal_network(self) -> None:
        self.assertEqual(self.data["networks"], {"lex-internal"})
        for name, svc in self.services.items():
            with self.subTest(service=name):
                self.assertEqual(svc["networks"], ["lex-internal"])

    def test_published_ports_do_not_collide(self) -> None:
        seen = {}
        for name, svc in self.services.items():
            for entry in svc["ports"]:
                host = str(entry).split(":")[-2]
                with self.subTest(service=name, port=host):
                    self.assertNotIn(host, seen, "端口 %s 同时被 %s / %s 占用" % (host, seen.get(host), name))
                    seen[host] = name

    def test_renders_to_valid_topology_with_full_env(self) -> None:
        env = {}
        for name in rc.find_placeholders(self.text):
            if name.endswith("_DIGEST"):
                env[name] = "sha256:" + "a" * 64
            elif name == "LEX_SUBNET":
                env[name] = "172.28.0.0/16"
            elif name in ("LOGTO_ENDPOINT",):
                env[name] = ""
            else:
                env[name] = "x"
        rendered = rc.render(self.text, env, allow_empty=["LOGTO_ENDPOINT"])
        self.assertNotIn("{{", rendered)
        data = parse_compose(rendered)
        self.assertEqual(set(data["services"]), EXPECTED_SERVICES)
        for name, svc in data["services"].items():
            with self.subTest(service=name):
                self.assertNotIn("{{", svc["image"] or "")

    def test_ci_guard_passes_template_and_rejects_cloud_sample(self) -> None:
        ok = subprocess.run(["bash", str(GUARD), str(TEMPLATE)], capture_output=True, text=True, timeout=60)
        self.assertEqual(ok.returncode, 0, ok.stderr)
        self.assertIn("Failures: 0", ok.stdout)
        bad = subprocess.run(["bash", str(GUARD), str(CLOUD_SAMPLE)], capture_output=True, text=True, timeout=60)
        self.assertEqual(bad.returncode, 1, "云端依赖样本未被守卫拒绝")
        self.assertIn("FAIL", bad.stderr + bad.stdout)

    def test_build_env_template_covers_placeholders(self) -> None:
        """env.bundle.template 是构建机的键种子：模板占位必须一一有键（旧模板
        PG_IMAGE/_HOST_PATH 等键名与占位对不上，照它建 bundle-build.env 必 exit 2）。"""
        text = BUILD_ENV_TEMPLATE.read_text(encoding="utf-8")
        keys = set()
        for line in text.splitlines():
            line = line.strip()
            if line and not line.startswith("#") and "=" in line:
                keys.add(line.split("=", 1)[0].strip())
        placeholders = set(rc.find_placeholders(self.text))
        self.assertEqual(placeholders - keys, set(), "构建环境模板缺少 compose 占位键")
        self.assertEqual(keys - placeholders, set(), "构建环境模板含模板不用的键（会误导填值）")

    def test_install_host_bind_paths_are_not_baked_into_bundle(self) -> None:
        """安装机路径在构建期不可知：烘进 compose 会让 up 在别的机器上炸。卷必须是
        external，由 install.sh 在安装机上按 .env 创建。"""
        volumes_lines = _sections(self.text)["volumes"]
        external, name, is_external = set(), None, False
        for indent, line in volumes_lines:
            if indent == 2 and line.endswith(":"):
                if name and is_external:
                    external.add(name)
                name, is_external = _strip_quotes(line[:-1]), False
            elif indent == 4 and line.startswith("external:") and _strip_quotes(line.split(":", 1)[1]) == "true":
                is_external = True
        if name and is_external:
            external.add(name)
        for volume in ("lex-model-weights", "lex-data-packages"):
            with self.subTest(volume=volume):
                self.assertIn(volume, external, "安装机路径不可烘进 bundle：卷必须是 external")
        self.assertNotIn("MODEL_WEIGHTS_HOST_PATH", self.text)
        self.assertNotIn("DATA_PACKAGES_HOST_PATH", self.text)

    def test_clean_sample_still_passes_guard(self) -> None:
        ok = subprocess.run(["bash", str(GUARD), str(CLEAN_SAMPLE)], capture_output=True, text=True, timeout=60)
        self.assertEqual(ok.returncode, 0, ok.stderr)

    def test_guard_catches_host_case_and_logto(self) -> None:
        """注入云端端点必须红：大写主机名与 Logto 托管端点从旧口径漏过（实测 PASS）。"""
        clean = CLEAN_SAMPLE.read_text()
        for injected in (
            '      DATABASE_URL: postgresql://u@RDS.AMAZONAWS.COM:5432/fd\n',
            '      LOGTO_ENDPOINT: "https://tenant.logto.io/v1"\n',
        ):
            with self.subTest(injected=injected.split(":")[0].strip()):
                with tempfile.TemporaryDirectory() as tmp:
                    path = Path(tmp) / "compose.yaml"
                    path.write_text(clean + injected, encoding="utf-8")
                    r = subprocess.run(["bash", str(GUARD), str(path)], capture_output=True, text=True, timeout=60)
                self.assertEqual(r.returncode, 1, f"注入未被守卫拒绝: {injected.strip()}")
                self.assertIn("云端专属", r.stderr)

    def test_guard_catches_literal_secret_with_spaces(self) -> None:
        clean = CLEAN_SAMPLE.read_text()
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "compose.yaml"
            path.write_text(
                clean + '      POSTGRES_PASSWORD: "my secret pass 2026"\n', encoding="utf-8"
            )
            r = subprocess.run(["bash", str(GUARD), str(path)], capture_output=True, text=True, timeout=60)
        self.assertEqual(r.returncode, 1, "含空格的明文口令未被守卫拒绝")

    def test_mini_parser_agrees_with_pyyaml_if_available(self) -> None:
        """本文件不依赖 PyYAML；若环境里有，用它交叉校验迷你解析器。"""
        try:
            import yaml  # noqa: F401
        except ImportError:
            self.skipTest("PyYAML 未安装（本套件只用标准库）")
        data = yaml.safe_load(self.text)
        self.assertEqual(set(data["services"]), set(self.services))
        for name, svc in data["services"].items():
            with self.subTest(service=name):
                self.assertEqual(svc["image"], self.services[name]["image"])
                self.assertEqual(sorted(svc.get("secrets") or []), sorted(self.services[name]["secrets"]))
                self.assertEqual(sorted(svc.get("networks") or []), sorted(self.services[name]["networks"]))
                self.assertEqual(sorted((svc.get("depends_on") or {})),
                                 sorted(self.services[name]["depends_on"]))
        self.assertEqual(set(data["volumes"]), self.data["volumes"])
        self.assertEqual(set(data["secrets"]), set(self.data["secrets"]))
        self.assertEqual(set(data["networks"]), self.data["networks"])


if __name__ == "__main__":
    unittest.main()
