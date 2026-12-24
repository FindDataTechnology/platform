#!/usr/bin/env python3
"""
Bundle manifest 校验器（纯标准库，不依赖 jsonschema）。

用法:
    validate-manifest.py <manifest.json> [schema.json] [--json] [--strict-keys]
退出码:
    0 = 通过
    1 = 校验失败（逐项指名，全部写 stderr）
    2 = 用法/输入错误

说明: 聚焦本 change 实际用到的约束（必填字段、digest 正则、role 枚举、数据包/溯源结构），
      非完整 JSON Schema 解释器；schema.json 仅作为字段契约留档。

2026-12-10 修正:
1. 失败明细原本写 stdout、汇总写 stderr，CI 日志里两股流交错，复制证据时容易只留一半。
   现在**所有诊断都走 stderr**；stdout 只在通过时输出一行，或 `--json` 时输出结构化结果。
2. `digest` 是非字符串（数字 / null / 数组）时原实现静默跳过（`isinstance` 守卫），
   等于「类型错的 manifest 也能绿」。现在按非法 digest 报错。
3. 组件重名、空组件数组、`data_packages` 子结构、`capabilities` / `host_deltas` 结构
   原本不校验；现在逐项校验（含 included=true 时清单不得为空）。
4. 未知顶层键默认只 WARN（`pending_components` 这类台账字段是合法的）；`--strict-keys`
   可升级为错误。
"""
from __future__ import annotations

import datetime as _dt
import json
import re
import sys
from pathlib import Path
from typing import Any, Dict, List, Optional

# 尾锚必须用 \Z：Python 的 `$` 同时匹配「串尾」与「末尾换行符之前」，
# `"sha256:<64hex>\n"` / `"1.0.0\n"` / 时间戳尾带 `\n` 旧口径判绿（实测）。
DIGEST_RE = re.compile(r"^sha256:[a-f0-9]{64}\Z")
VERSION_RE = re.compile(r"^[0-9]+\.[0-9]+\.[0-9]+(-[a-z0-9]+(\.[a-z0-9]+)*)?\Z")
# schema 写的是 `format: date-time`；旧口径只查字符串类型，`build_timestamp: ""` /
# `"not a timestamp"` 都判绿（实测）。
TIMESTAMP_RE = re.compile(
    r"^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(\.[0-9]+)?(Z|[+-][0-9]{2}:[0-9]{2})\Z"
)
ROLES = {"infra", "core", "app", "fleet", "ops"}
# design §2：reference.components 是闭集（law_db / law_catalog / guide_cases）
REFERENCE_COMPONENTS = {"law_db", "law_catalog", "guide_cases"}

TOP_REQUIRED = [
    "bundle_version",
    "build_timestamp",
    "builder_version",
    "components",
    "data_packages",
    "capabilities",
    "host_deltas",
    "provenance",
]
COMP_REQUIRED = ["name", "image", "digest", "role"]
DATA_PACKAGES = {
    "reference": ("included", "components", "sha256_manifest"),
    "corpus": ("included", "sha256_manifest"),
    "wenshu": ("included", "legal_review_record", "sha256_manifest"),
}
KNOWN_TOP_KEYS = set(TOP_REQUIRED) | {"pending_components", "$schema"}


def _nonempty_str(value: Any) -> bool:
    return isinstance(value, str) and bool(value.strip())


def _timestamp_problem(value: str) -> Optional[str]:
    """格式 + 日历双重校验（schema `format: date-time`）。

    旧口径只有正则形状校验：`2026-13-45T25:99:99Z` / `2026-02-30T00:00:00Z` 这类
    不可能存在的日期时间同样 exit 0（实测）。形状对不代表是真实可复核的构建时刻。
    """
    if not TIMESTAMP_RE.match(value):
        return "不符合 ISO 8601 date-time"
    try:
        _dt.datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError:
        return "不是真实存在的日期/时间"
    return None


def validate(manifest: Any) -> Dict[str, Any]:
    """纯函数：返回 {ok, errors, warnings, component_count, bundle_version}。"""
    errors: List[str] = []
    warnings: List[str] = []

    if not isinstance(manifest, dict):
        return {
            "ok": False,
            "errors": ["顶层必须是 object"],
            "warnings": [],
            "component_count": 0,
            "bundle_version": None,
        }

    for key in TOP_REQUIRED:
        if key not in manifest:
            errors.append(f"顶层缺必填字段 '{key}'")
    for key in sorted(set(manifest) - KNOWN_TOP_KEYS):
        warnings.append(f"未知顶层字段 '{key}'（若为台账字段可忽略；--strict-keys 视为错误）")

    version = manifest.get("bundle_version")
    if not isinstance(version, str):
        errors.append(f"bundle_version 必须是字符串: {version!r}")
    elif not VERSION_RE.match(version):
        errors.append(f"bundle_version 不符合语义化版本: {version!r}")

    # 必填顶层 section 写成 null：旧口径 `if components is None: pass`（注释说由
    # TOP_REQUIRED 覆盖）把「键存在但值是 null」当成「未给」，schema 的 object/array
    # 类型从不校验——`"components": null` 的清单实测 exit 0、报「0 个组件 OK」。
    for key, expected in (
        ("components", "array"),
        ("data_packages", "object"),
        ("capabilities", "object"),
        ("host_deltas", "object"),
        ("provenance", "object"),
    ):
        if key in manifest and manifest[key] is None:
            errors.append(f"{key} 不得为 null（schema 要求 {expected}）")

    for key in ("build_timestamp", "builder_version"):
        value = manifest.get(key)
        if key in manifest and value is None:
            # 必填字段的 null 不是「未给」：schema 要求 string，旧口径
            # `value is not None and not isinstance(...)` 把 null 当「跳过校验」，
            # 于是 `build_timestamp: null` / `builder_version: null` 的清单照样绿（实测）。
            errors.append(f"{key} 不得为 null（schema 要求非空字符串）")
        elif value is not None and not isinstance(value, str):
            errors.append(f"{key} 必须是字符串: {value!r}")
        elif key == "build_timestamp" and isinstance(value, str):
            timestamp_problem = _timestamp_problem(value)
            if timestamp_problem:
                errors.append(
                    f"build_timestamp {timestamp_problem}: {value!r}"
                )
        elif key == "builder_version" and isinstance(value, str) and not value.strip():
            # 空构建器版本无法回答「哪个构建器产出这份 bundle」，与 build_timestamp 空串同型。
            errors.append("builder_version 不得为空（须为构建器版本/commit）")

    # ---- 组件 ----
    components = manifest.get("components")
    component_count = 0
    if components is None:
        pass  # 已由 TOP_REQUIRED 覆盖
    elif not isinstance(components, list):
        errors.append("components 必须是 array")
    elif not components:
        errors.append("components 为空：bundle 至少要有 1 个组件")
    else:
        component_count = len(components)
        seen: Dict[str, int] = {}
        for index, component in enumerate(components):
            prefix = f"components[{index}]"
            if not isinstance(component, dict):
                errors.append(f"{prefix} 必须是 object")
                continue
            for field in COMP_REQUIRED:
                if field not in component:
                    errors.append(f"{prefix} 缺必填字段 '{field}'")
            name = component.get("name")
            if "name" in component and name is None:
                # 必填字段写 null 不是「未给」：schema 要求非空字符串。旧口径
                # `name is not None and ...` 把 null 跳过，`name: null` 的组件校验全绿
                # （与顶层 build_timestamp: null 同型，第 26 轮只修了顶层）。
                errors.append(f"{prefix}.name 不得为 null（schema 要求非空字符串）")
            elif name is not None and not isinstance(name, str):
                errors.append(f"{prefix}.name 必须是字符串: {name!r}")
            elif isinstance(name, str):
                if not name.strip():
                    errors.append(f"{prefix}.name 不得为空")
                elif name in seen:
                    errors.append(
                        f"{prefix}.name 与 components[{seen[name]}] 重名: {name!r}"
                        "（镜像会互相覆盖）"
                    )
                else:
                    seen[name] = index
            image = component.get("image")
            if "image" in component and image is None:
                errors.append(f"{prefix}.image 不得为 null（schema 要求非空字符串）")
            elif image is not None and not isinstance(image, str):
                errors.append(f"{prefix}.image 必须是字符串: {image!r}")
            elif isinstance(image, str) and not image.strip():
                errors.append(f"{prefix}.image 不得为空")
            if "digest" in component:
                digest = component["digest"]
                if not isinstance(digest, str):
                    errors.append(
                        f"{prefix} digest 必须是字符串(sha256:64hex): {digest!r}"
                    )
                elif not DIGEST_RE.match(digest):
                    errors.append(f"{prefix} digest 非法(须 sha256:64hex): {digest!r}")
            role = component.get("role")
            if "role" in component and role is None:
                errors.append(f"{prefix}.role 不得为 null（schema 要求枚举值）")
            elif role is not None and not isinstance(role, str):
                errors.append(f"{prefix}.role 必须是字符串: {role!r}")
            elif isinstance(role, str) and role not in ROLES:
                errors.append(f"{prefix} role 非法: {role!r} (允许 {sorted(ROLES)})")
            # schema: healthcheck 是 string；resources 是 object，两个 memory 字段是 string。
            # 旧口径完全不看这三项：`healthcheck: 42`、`resources: "2G"`、
            # `memory_limit: 512` 全部 exit 0（实测）。
            if "healthcheck" in component:
                healthcheck = component["healthcheck"]
                if not _nonempty_str(healthcheck):
                    errors.append(
                        f"{prefix}.healthcheck 必须是非空字符串: {healthcheck!r}"
                    )
            if "resources" in component:
                resources = component["resources"]
                if not isinstance(resources, dict):
                    errors.append(f"{prefix}.resources 必须是 object: {resources!r}")
                else:
                    for field in ("memory_limit", "memory_reservation"):
                        if field in resources and not _nonempty_str(resources[field]):
                            errors.append(
                                f"{prefix}.resources.{field} 必须是非空字符串: "
                                f"{resources[field]!r}"
                            )

    # ---- 数据包 ----
    packages = manifest.get("data_packages")
    if packages is None:
        pass
    elif not isinstance(packages, dict):
        errors.append("data_packages 必须是 object")
    else:
        for name, required_fields in DATA_PACKAGES.items():
            if name not in packages:
                errors.append(f"data_packages 缺 '{name}'")
                continue
            block = packages[name]
            if not isinstance(block, dict):
                errors.append(f"data_packages.{name} 必须是 object")
                continue
            for field in required_fields:
                if field not in block:
                    errors.append(f"data_packages.{name} 缺 '{field}'")
            included = block.get("included")
            if "included" in block and not isinstance(included, bool):
                errors.append(f"data_packages.{name}.included 必须是 bool: {included!r}")
            if name == "reference" and included is False:
                # schema 对 reference 写的是 `"included": { "const": true }`：引用包是
                # 离线供给的地基，声明不随包与 schema 相悖；旧口径只看 bool 类型，
                # `reference.included=false` + `components=[]` 实测 exit 0。
                errors.append(
                    "data_packages.reference.included 必须为 true（schema const:true）"
                )
            if "sha256_manifest" in block:
                sha_path = block["sha256_manifest"]
                if not isinstance(sha_path, str):
                    # schema 要求 string（未随包时允许空串，但不允许 null/数字）。
                    errors.append(
                        f"data_packages.{name}.sha256_manifest 必须是字符串: {sha_path!r}"
                    )
            if included is True:
                manifest_path = block.get("sha256_manifest")
                # 纯空白不是路径：旧口径只查 `not manifest_path`（空串），`"   "` 判绿（实测）。
                if not _nonempty_str(manifest_path):
                    errors.append(
                        f"data_packages.{name}.included=true 时 sha256_manifest 不得为空"
                    )
                if name == "reference":
                    components = block.get("components")
                    if not isinstance(components, list):
                        errors.append(
                            "data_packages.reference.components 必须是 array"
                            f"（允许 {sorted(REFERENCE_COMPONENTS)}）"
                        )
                    elif not components:
                        errors.append(
                            "data_packages.reference.included=true 时 components 不得为空"
                            "（至少一个数据组件随包）"
                        )
                    else:
                        unknown = sorted(
                            {str(item) for item in components} - REFERENCE_COMPONENTS
                        )
                        if unknown:
                            errors.append(
                                "data_packages.reference.components 含非法项: "
                                f"{unknown}（允许 {sorted(REFERENCE_COMPONENTS)}）"
                            )
                if name == "wenshu":
                    record = block.get("legal_review_record")
                    # 空白审核记录不是「有法务审核」：旧口径只查空串（实测 `"   "` 判绿）。
                    if not _nonempty_str(record):
                        errors.append(
                            "data_packages.wenshu.included=true 时 legal_review_record 不得为空"
                        )

    # ---- 能力 / 宿主差异 ----
    capabilities = manifest.get("capabilities")
    if capabilities is not None:
        if not isinstance(capabilities, dict):
            errors.append("capabilities 必须是 object")
        else:
            for field in ("public", "private", "host_deltas"):
                if field not in capabilities:
                    errors.append(f"capabilities 缺 '{field}'")
                elif field in ("public", "private") and not isinstance(
                    capabilities[field], list
                ):
                    errors.append(f"capabilities.{field} 必须是 array")
                elif field in ("public", "private") and any(
                    not _nonempty_str(item) for item in capabilities[field]
                ):
                    # 空串 / 数字能力名在 registry 侧无法路由；旧口径只查 array 类型。
                    errors.append(
                        f"capabilities.{field} 的每一项必须是非空字符串: {capabilities[field]!r}"
                    )
                elif field == "host_deltas" and not isinstance(capabilities[field], dict):
                    errors.append(
                        f"capabilities.host_deltas 必须是 object: {capabilities[field]!r}"
                    )
                elif field == "host_deltas":
                    # schema: additionalProperties 是 object，内部 available 是 bool、
                    # reason 是 string。旧口径只查外层 object 类型（实测 `{"x": "y"}`
                    # 与 `available: "false"` 都 exit 0）。
                    for delta_name, delta in capabilities[field].items():
                        prefix = f"capabilities.host_deltas.{delta_name}"
                        if not isinstance(delta, dict):
                            errors.append(f"{prefix} 必须是 object: {delta!r}")
                            continue
                        if "available" in delta and not isinstance(delta["available"], bool):
                            errors.append(
                                f"{prefix}.available 必须是 bool: {delta['available']!r}"
                            )
                        if "reason" in delta and not isinstance(delta["reason"], str):
                            errors.append(
                                f"{prefix}.reason 必须是字符串: {delta['reason']!r}"
                            )

    host_deltas = manifest.get("host_deltas")
    if host_deltas is not None:
        if not isinstance(host_deltas, dict):
            errors.append("host_deltas 必须是 object")
        else:
            for field in ("cloud", "onprem"):
                if field not in host_deltas:
                    errors.append(f"host_deltas 缺 '{field}'")
                elif not isinstance(host_deltas[field], list):
                    errors.append(
                        f"host_deltas.{field} 必须是 array: {host_deltas[field]!r}"
                    )
                elif any(not _nonempty_str(item) for item in host_deltas[field]):
                    errors.append(
                        f"host_deltas.{field} 的每一项必须是非空字符串: {host_deltas[field]!r}"
                    )

    # ---- 溯源 ----
    provenance = manifest.get("provenance")
    if provenance is not None:
        if not isinstance(provenance, dict):
            errors.append("provenance 必须是 object")
        else:
            for field in ("source_repos", "build_command", "builder_sha"):
                if field not in provenance:
                    errors.append(f"provenance 缺 '{field}'")
            repos = provenance.get("source_repos")
            if "source_repos" in provenance and not isinstance(repos, list):
                errors.append("provenance.source_repos 必须是 array")
            elif isinstance(repos, list):
                # 空 source_repos = 构建来源一条都不可复核；design §2 的骨架与
                # sample/bundle-manifest.sample.json 都要求三条来源仓。旧口径只查
                # 逐项形状，`"source_repos": []` 直接判绿（实测，round 30）。
                if not repos:
                    errors.append(
                        "provenance.source_repos 不得为空（至少一条来源仓，否则构建来源不可复核）"
                    )
                # schema 要求每项是 {name,url,commit} object；旧口径只查 list 类型，
                # `[123]` / `[""]` 都能通过，构建来源不可复核。
                for index, repo in enumerate(repos):
                    if not isinstance(repo, dict):
                        errors.append(
                            f"provenance.source_repos[{index}] 必须是 object: {repo!r}"
                        )
                        continue
                    for field in ("name", "url", "commit"):
                        if not _nonempty_str(repo.get(field)):
                            errors.append(
                                f"provenance.source_repos[{index}].{field} 必须是非空字符串: "
                                f"{repo.get(field)!r}"
                            )
            command = provenance.get("build_command")
            if "build_command" in provenance and not _nonempty_str(command):
                errors.append(f"provenance.build_command 必须是非空字符串: {command!r}")
            sha = provenance.get("builder_sha")
            # 空白提交号无法复核「这份 bundle 由谁构建」：旧口径只查空串（实测 `"   "` 判绿）。
            if "builder_sha" in provenance and not _nonempty_str(sha):
                errors.append(f"provenance.builder_sha 必须是非空字符串: {sha!r}")

    return {
        "ok": not errors,
        "errors": errors,
        "warnings": warnings,
        "component_count": component_count,
        "bundle_version": version if isinstance(version, str) else None,
    }


def main(argv: Optional[List[str]] = None) -> int:
    args = list(sys.argv[1:] if argv is None else argv)
    strict_keys = "--strict-keys" in args
    as_json = "--json" in args
    positional = [arg for arg in args if not arg.startswith("--")]

    if not positional:
        print(
            "Usage: validate-manifest.py <manifest.json> [schema.json] [--json] [--strict-keys]",
            file=sys.stderr,
        )
        return 2

    manifest_path = Path(positional[0])
    try:
        manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    except FileNotFoundError:
        print(f"[manifest][FAIL] 文件不存在: {manifest_path}", file=sys.stderr)
        return 2
    except (OSError, UnicodeDecodeError) as exc:
        # 目录 / 无权限 / 非 UTF-8：输入错误（exit 2），不抛裸栈冒充「校验失败」。
        print(
            f"[manifest][FAIL] 无法读取 {manifest_path}: {type(exc).__name__}: {exc}",
            file=sys.stderr,
        )
        return 2
    except json.JSONDecodeError as exc:
        print(f"[manifest][FAIL] JSON 解析失败: {exc}", file=sys.stderr)
        return 2

    result = validate(manifest)
    if strict_keys and result["warnings"]:
        result["errors"].extend(result["warnings"])
        result["warnings"] = []
        result["ok"] = False

    if as_json:
        print(json.dumps(result, ensure_ascii=False, indent=2))

    for warning in result["warnings"]:
        print(f"[manifest][WARN] {warning}", file=sys.stderr)
    if result["ok"]:
        if not as_json:
            print(
                f"[manifest] OK: {result['component_count']} 个组件, "
                f"版本 {result['bundle_version']}"
            )
        return 0

    print(f"[manifest][FAIL] {len(result['errors'])} 项校验失败:", file=sys.stderr)
    for error in result["errors"]:
        print(f"  - {error}", file=sys.stderr)
    return 1


if __name__ == "__main__":
    sys.exit(main())
