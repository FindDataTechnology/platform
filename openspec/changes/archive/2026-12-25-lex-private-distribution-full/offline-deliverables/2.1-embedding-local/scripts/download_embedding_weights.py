#!/usr/bin/env python3
"""
Qwen3-Embedding-0.6B 权重获取 / 离线校验（task 2.1 交付包构建侧）。

三条通道，互不干扰：

    # 1. 离线校验（构建机 / 验收机都能跑，不联网、不依赖 torch/HF）
    download_embedding_weights.py --verify-only models/qwen3-embedding-0.6b \
        [--manifest models/qwen3-embedding-0.6b.manifest.json]

    # 2. 生成 sha256 manifest（随包提供，供验收机复核）
    download_embedding_weights.py --write-manifest models/qwen3-embedding-0.6b \
        --manifest-out models/qwen3-embedding-0.6b.manifest.json

    # 3. 下载（需要网络 + `embedding-local` extra；镜像按序回退）
    download_embedding_weights.py --download models/qwen3-embedding-0.6b [--revision v1.0.0]

与 `embedding-local-design.md` §3 骨架的差异（真实缺陷修正）：

1. **不再顶层 import huggingface_hub**。骨架在 module 顶层 import，
   于是 `--help` / `--verify-only` 在无网、无 HF 库的验收机上直接 ImportError 崩掉——
   而离线校验恰恰是验收机唯一能跑的动作。现在 HF 只在 `--download` 分支内惰性导入。
2. **目录指纹改成「名字 + 内容」**。骨架的 `compute_dir_sha256` 只把 `f.read_bytes()`
   顺序喂进 hasher，不含文件名：两个文件互换内容、或把一个文件拆成两个，指纹不变。
   现在按 `sha256  relpath\n`（排序）计算，文件名参与，且跨平台用 POSIX 分隔符。
3. **补上 §4.1-A 的完整必需文件清单**（骨架只有 5 个），并加 `model.safetensors`
   的**字节数**校验（1,191,586,416 B）——截断下载是最常见的坏包形态，sha256 要读完整
   1.11 GiB 才发现，字节数可以先便宜地挡一道。
4. **维度探针可在无 torch 下完成**：读 `config.json` 的 `hidden_size` 断言 1024，
   与库里 `law_chunks_v2` 的 1024 维口径对齐；不必等模型加载。
5. 校验失败逐项指名（缺文件 / 尺寸不符 / sha 不符 / 多余文件），退出码区分
   1=校验失败、2=环境缺依赖，构建脚本可区分「坏包」与「构建机没装东西」。
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import sys
from pathlib import Path
from typing import Any, Dict, Iterable, List, Optional, Tuple

REPO_ID = "Qwen/Qwen3-Embedding-0.6B"
DEFAULT_REVISION = "v1.0.0"
EXPECTED_DIMENSIONS = 1024
CHUNK_FORMAT = "plain_text"  # 与现役 law_chunks_v2 payload 的 plain chunk_text 对齐

# 证据来源：reports/2.1-embedding-local-verification.md §4.1-A（镜像 siblings 实测清单）
REQUIRED_FILES: Tuple[str, ...] = (
    "1_Pooling/config.json",
    "config.json",
    "config_sentence_transformers.json",
    "generation_config.json",
    "merges.txt",
    "model.safetensors",
    "modules.json",
    "tokenizer.json",
    "tokenizer_config.json",
    "vocab.json",
)

# 唯一有实测字节数的文件（x-linked-size: 1191586416）
EXPECTED_SIZES: Dict[str, int] = {"model.safetensors": 1_191_586_416}

MIRRORS: Tuple[str, ...] = (
    "https://hf-mirror.finddatatech.cloud",
    "https://hf-mirror.com",
    "https://huggingface.co",
)


# --------------------------------------------------------------------------- #
# 纯函数：无 IO 之外的副作用，全部可单测
# --------------------------------------------------------------------------- #

def sha256_file(path: Path, chunk_size: int = 1024 * 1024) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for block in iter(lambda: handle.read(chunk_size), b""):
            digest.update(block)
    return digest.hexdigest()


def scan_dir(root: Path) -> Dict[str, Dict[str, Any]]:
    """扫描目录，返回 {posix_relpath: {sha256, size}}，按路径排序保证确定性。"""
    root = Path(root)
    if not root.is_dir():
        raise NotADirectoryError(f"不是目录: {root}")
    files: Dict[str, Dict[str, Any]] = {}
    for path in sorted(root.rglob("*")):
        if not path.is_file():
            continue
        rel = path.relative_to(root).as_posix()
        files[rel] = {"sha256": sha256_file(path), "size": path.stat().st_size}
    return files


def manifest_digest(files: Dict[str, Dict[str, Any]]) -> str:
    """目录级指纹：sha256 over 排序后的 `sha256  relpath\\n` 行。

    文件名参与哈希（骨架版本没有），因此换名 / 换内容 / 拆分文件都会改指纹。
    """
    digest = hashlib.sha256()
    for rel in sorted(files):
        digest.update(f"{files[rel]['sha256']}  {rel}\n".encode("utf-8"))
    return digest.hexdigest()


def declared_dimension(config: Dict[str, Any]) -> Optional[int]:
    """从 config.json 里取声明的向量维度（Qwen3 用 hidden_size）。"""
    if not isinstance(config, dict):
        return None
    for key in ("hidden_size", "embedding_dim", "dim"):
        value = config.get(key)
        if isinstance(value, int):
            return value
    return None


def build_manifest(
    files: Dict[str, Dict[str, Any]],
    repo_id: str = REPO_ID,
    revision: str = DEFAULT_REVISION,
) -> Dict[str, Any]:
    return {
        "repo_id": repo_id,
        "revision": revision,
        "format": "safetensors",
        "dimensions": EXPECTED_DIMENSIONS,
        "chunk_format": CHUNK_FORMAT,
        "directory_sha256": manifest_digest(files),
        "file_count": len(files),
        "total_bytes": sum(item["size"] for item in files.values()),
        "files": {rel: files[rel] for rel in sorted(files)},
    }


def verify(
    files: Dict[str, Dict[str, Any]],
    required: Iterable[str] = REQUIRED_FILES,
    expected_sizes: Optional[Dict[str, int]] = None,
    expected_manifest: Optional[Dict[str, Any]] = None,
    forbid_extra: bool = False,
) -> Dict[str, Any]:
    """校验扫描结果。返回结构化报告；`ok` 为 False 时各列表逐项指名。"""
    required = tuple(required)
    expected_sizes = dict(expected_sizes or {})
    missing = [rel for rel in required if rel not in files]
    size_mismatch: List[Dict[str, Any]] = []
    sha_mismatch: List[Dict[str, Any]] = []

    for rel, expected_size in expected_sizes.items():
        if rel in files and files[rel]["size"] != expected_size:
            size_mismatch.append(
                {"path": rel, "expected": expected_size, "actual": files[rel]["size"]}
            )

    expected_files: Dict[str, Any] = {}
    manifest_missing: List[str] = []
    manifest_invalid: List[str] = []
    manifest_count_mismatch: List[Dict[str, Any]] = []
    if expected_manifest is not None:
        # 传了 manifest 就必须能真判：`{}` / 缺 files / 缺目录指纹都是「无法比对」，
        # 不能等同「没传 manifest」静默放行（实测空 manifest 可给篡改目录盖绿章）。
        if not isinstance(expected_manifest, dict):
            manifest_invalid.append(f"manifest 顶层必须是 object，实际 {type(expected_manifest).__name__}")
        else:
            expected_files = expected_manifest.get("files")
            if not isinstance(expected_files, dict) or not expected_files:
                manifest_invalid.append("manifest 缺非空 files 映射（无法逐文件比对）")
                expected_files = {}
            if not expected_manifest.get("directory_sha256"):
                manifest_invalid.append("manifest 缺 directory_sha256（无法校验目录指纹）")
            # 清单自述的口径（维度 / chunk 格式）是「本地权重与现役法律库向量对齐」的
            # 判据本身；字段缺席或值与打包常量不符都按清单无效处理。旧口径只在字段
            # 「存在」时才比对（`if declared_dim is not None`），删掉这两个字段的清单
            # 绕过整条对齐判据（实测 ok=True）。
            if expected_manifest.get("dimensions") is None:
                manifest_invalid.append(
                    f"manifest 缺 dimensions（无法确认与 law_chunks_v2 的 "
                    f"{EXPECTED_DIMENSIONS} 维口径对齐）"
                )
            elif expected_manifest.get("dimensions") != EXPECTED_DIMENSIONS:
                manifest_invalid.append(
                    f"manifest.dimensions={expected_manifest.get('dimensions')!r} != {EXPECTED_DIMENSIONS}"
                    "（与 law_chunks_v2 的 1024 维口径不符）"
                )
            if expected_manifest.get("chunk_format") is None:
                manifest_invalid.append(
                    f"manifest 缺 chunk_format（无法确认库内向量按 {CHUNK_FORMAT!r} 生成）"
                )
            elif expected_manifest.get("chunk_format") != CHUNK_FORMAT:
                manifest_invalid.append(
                    f"manifest.chunk_format={expected_manifest.get('chunk_format')!r} != {CHUNK_FORMAT!r}"
                    "（库内向量按 plain chunk_text 生成）"
                )
            # file_count / total_bytes 是清单自述的目录概况；旧口径字段缺席时静默跳过，
            # 删掉这两个字段的「缩水清单」照样 [verify] OK（实测）。
            declared_count = expected_manifest.get("file_count")
            declared_bytes = expected_manifest.get("total_bytes")
            actual_bytes = sum(item["size"] for item in files.values())
            # 类型先判：`file_count: "10"` / `true` 旧口径拿字符串/布尔去比 int，
            # 只要与磁盘数不等就记 mismatch、相等则放行——规模字段本身从没按类型校验。
            if declared_count is None:
                manifest_invalid.append("manifest 缺 file_count（无法校验目录规模）")
            elif not isinstance(declared_count, int) or isinstance(declared_count, bool):
                manifest_invalid.append(
                    f"manifest.file_count 必须是整数（收到 {declared_count!r}）"
                )
            elif declared_count != len(files):
                manifest_count_mismatch.append(
                    {"field": "file_count", "expected": declared_count, "actual": len(files)}
                )
            if declared_bytes is None:
                manifest_invalid.append("manifest 缺 total_bytes（无法校验目录规模）")
            elif not isinstance(declared_bytes, int) or isinstance(declared_bytes, bool):
                manifest_invalid.append(
                    f"manifest.total_bytes 必须是整数（收到 {declared_bytes!r}）"
                )
            elif declared_bytes != actual_bytes:
                manifest_count_mismatch.append(
                    {"field": "total_bytes", "expected": declared_bytes, "actual": actual_bytes}
                )
        for rel, expected in expected_files.items():
            if not isinstance(expected, dict) or not isinstance(expected.get("sha256"), str):
                manifest_invalid.append(f"manifest.files[{rel}] 缺 sha256 字符串")
                continue
            # sha256 必须是 64 位 hex：任意字符串（"deadbeef"）旧口径只查类型，
            # 与实物比不等就记 sha mismatch；但它根本不是摘要，报「sha 不符」
            # 会把坏清单说成坏权重。单列 manifest_invalid。
            if not re.fullmatch(r"[a-f0-9]{64}", expected["sha256"]):
                manifest_invalid.append(
                    f"manifest.files[{rel}].sha256 须 64 位小写 hex: {expected['sha256']!r}"
                )
                continue
            # 尺寸字段形状同样要判：字符串尺寸与磁盘 int 不等时只落 sha 比对，
            # manifest 自述的权重规模（截断检测的前置）从未被当真。字段缺席同理——
            # 旧口径 `if "size" in expected` 让删掉 size 的清单绕过逐文件规模校验（实测）。
            if "size" not in expected or expected.get("size") is None:
                manifest_invalid.append(
                    f"manifest.files[{rel}].size 缺整数尺寸（截断检测前置不可缺）"
                )
            elif (
                not isinstance(expected["size"], int) or isinstance(expected["size"], bool)
            ):
                manifest_invalid.append(
                    f"manifest.files[{rel}].size 必须是整数（收到 {expected['size']!r}）"
                )
            actual = files.get(rel)
            if actual is None:
                if rel not in required:
                    manifest_missing.append(rel)
                continue
            # 逐文件 size 也要和磁盘比：类型对了但数值谎报（sha 仍对、total_bytes/
            # file_count/目录指纹都对）旧口径判 ok=True（实测）——清单自述的逐文件
            # 规模（截断检测的前置）从没被当真。
            if "size" in expected and isinstance(expected["size"], int) and not isinstance(
                expected["size"], bool
            ):
                if expected["size"] != actual["size"]:
                    manifest_count_mismatch.append(
                        {
                            "field": f"files[{rel}].size",
                            "expected": expected["size"],
                            "actual": actual["size"],
                        }
                    )
            if expected.get("sha256") != actual["sha256"]:
                sha_mismatch.append(
                    {
                        "path": rel,
                        "expected": expected.get("sha256"),
                        "actual": actual["sha256"],
                    }
                )

    unexpected = sorted(set(files) - set(required)) if forbid_extra else []

    report: Dict[str, Any] = {
        "ok": not (
            missing
            or size_mismatch
            or sha_mismatch
            or unexpected
            or manifest_missing
            or manifest_invalid
            or manifest_count_mismatch
        ),
        "missing": missing,
        "manifest_missing": manifest_missing,
        "manifest_invalid": manifest_invalid,
        "manifest_count_mismatch": manifest_count_mismatch,
        "size_mismatch": size_mismatch,
        "sha_mismatch": sha_mismatch,
        "unexpected": unexpected,
        "file_count": len(files),
        "total_bytes": sum(item["size"] for item in files.values()),
        "directory_sha256": manifest_digest(files),
    }
    if isinstance(expected_manifest, dict) and expected_manifest.get("directory_sha256"):
        report["expected_directory_sha256"] = expected_manifest["directory_sha256"]
        if report["directory_sha256"] != expected_manifest["directory_sha256"]:
            report["ok"] = False
            report["directory_sha256_mismatch"] = True
    return report


def check_dimension(config: Dict[str, Any], expected: int = EXPECTED_DIMENSIONS) -> Dict[str, Any]:
    declared = declared_dimension(config)
    return {
        "ok": declared == expected,
        "declared": declared,
        "expected": expected,
        "reason": None
        if declared == expected
        else (f"config.json 未声明维度" if declared is None else f"声明 {declared} 维"),
    }


# --------------------------------------------------------------------------- #
# IO / CLI
# --------------------------------------------------------------------------- #

def _read_json(path: Path) -> Any:
    return json.loads(Path(path).read_text(encoding="utf-8"))


def _read_json_or_problem(path: Path, label: str) -> Tuple[Any, Optional[str]]:
    """读 JSON；任何读/解析错误折叠为一句可判的失败原因（不抛栈）。"""
    try:
        return _read_json(path), None
    except FileNotFoundError:
        return None, f"{label} 不存在: {path}"
    except (OSError, UnicodeDecodeError) as exc:
        return None, f"{label} 读取失败: {type(exc).__name__}: {exc}"
    except json.JSONDecodeError as exc:
        return None, f"{label} JSON 解析失败: {exc}"


def _fail(lines: List[str]) -> None:
    for line in lines:
        print(line, file=sys.stderr)


def cmd_verify_only(
    target: Path,
    manifest_path: Optional[Path],
    forbid_extra: bool,
    ignore_size_check: bool = False,
) -> int:
    try:
        files = scan_dir(target)
    except (NotADirectoryError, OSError) as exc:
        _fail([f"[verify][FAIL] 目录扫描失败: {exc}"])
        return 1

    if manifest_path:
        expected_manifest, manifest_problem = _read_json_or_problem(Path(manifest_path), "manifest")
        if manifest_problem:
            _fail([f"[verify][FAIL] {manifest_problem}"])
            return 1
    else:
        expected_manifest = None
    expected_sizes = {} if ignore_size_check else EXPECTED_SIZES
    report = verify(
        files, REQUIRED_FILES, expected_sizes, expected_manifest, forbid_extra
    )

    problems: List[str] = []
    problems += [f"缺文件: {rel}" for rel in report["missing"]]
    problems += [f"清单内缺文件: {rel}" for rel in report.get("manifest_missing", [])]
    problems += [f"清单无效: {msg}" for msg in report.get("manifest_invalid", [])]
    problems += [
        f"清单规模不符: {item['field']} 声明 {item['expected']} 实际 {item['actual']}"
        for item in report.get("manifest_count_mismatch", [])
    ]
    problems += [
        f"尺寸不符: {item['path']} 期望 {item['expected']} B 实际 {item['actual']} B"
        for item in report["size_mismatch"]
    ]
    problems += [
        f"sha256 不符: {item['path']} 期望 {item['expected']} 实际 {item['actual']}"
        for item in report["sha_mismatch"]
    ]
    problems += [f"多余文件: {rel}" for rel in report["unexpected"]]
    if report.get("directory_sha256_mismatch"):
        problems.append(
            f"目录指纹不符: 期望 {report['expected_directory_sha256']} "
            f"实际 {report['directory_sha256']}"
        )

    config_path = Path(target) / "config.json"
    if config_path.is_file():
        raw_config, config_problem = _read_json_or_problem(config_path, "config.json")
        if config_problem:
            problems.append(config_problem)
        else:
            dim = check_dimension(raw_config)
            if not dim["ok"]:
                problems.append(
                    f"维度不符: {dim['reason']}，期望 {dim['expected']}（现役 law_chunks_v2 口径）"
                )

    if problems:
        _fail([f"[verify][FAIL] {len(problems)} 项:"] + [f"  - {p}" for p in problems])
        return 1

    print(
        f"[verify] OK: {report['file_count']} 个文件, "
        f"{report['total_bytes']} B, dim={EXPECTED_DIMENSIONS}, "
        f"dir_sha256={report['directory_sha256']}"
    )
    return 0


def cmd_write_manifest(target: Path, out: Path, ignore_size_check: bool = False) -> int:
    try:
        files = scan_dir(target)
    except (NotADirectoryError, OSError) as exc:
        _fail([f"[manifest][FAIL] 目录扫描失败: {exc}"])
        return 1
    expected_sizes = {} if ignore_size_check else EXPECTED_SIZES
    report = verify(files, REQUIRED_FILES, expected_sizes)
    if report["missing"]:
        _fail(
            [f"[manifest][FAIL] 权重目录不完整，拒绝生成 manifest（缺 {len(report['missing'])} 项）:"]
            + [f"  - {rel}" for rel in report["missing"]]
        )
        return 1
    # 截断下载的 model.safetensors 也是「目录不完整」：旧口径只看 missing，128 B 的
    # 截断权重也照样生成 manifest（实测 exit 0）。字节数是便宜的第一道闸，必须先挡。
    if report["size_mismatch"]:
        _fail(
            [f"[manifest][FAIL] 权重目录不完整，拒绝生成 manifest（尺寸不符 {len(report['size_mismatch'])} 项）:"]
            + [
                f"  - {item['path']} 期望 {item['expected']} B 实际 {item['actual']} B"
                for item in report["size_mismatch"]
            ]
        )
        return 1
    config_path = Path(target) / "config.json"
    if config_path.is_file():
        raw_config, config_problem = _read_json_or_problem(config_path, "config.json")
        if config_problem:
            _fail([f"[manifest][FAIL] {config_problem}"])
            return 1
        dimension = check_dimension(raw_config)
        if not dimension["ok"]:
            # 不能给一份声明 1024 的 manifest 配上非 1024 的权重
            _fail(
                [
                    f"[manifest][FAIL] 拒绝生成 manifest：{dimension['reason']}，"
                    f"期望 {dimension['expected']}（现役 law_chunks_v2 口径）"
                ]
            )
            return 1
    manifest = build_manifest(files)
    # 落盘失败（输出是目录 / 父路径是文件 / 无权限）必须具名 exit 2：旧口径裸栈落成
    # exit 1，与「权重不完整」同码，构建机分不清「包坏」还是「写不出 manifest」。
    try:
        out.parent.mkdir(parents=True, exist_ok=True)
        out.write_text(
            json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
        )
    except OSError as exc:
        _fail(
            [
                f"[manifest][FAIL] manifest 写入失败: {type(exc).__name__}: {exc}",
                "  解除: --manifest-out 指向可写的普通文件路径（不能是目录，父路径不能是文件）。",
            ]
        )
        return 2
    print(f"[manifest] 写入 {out}: dir_sha256={manifest['directory_sha256']}")
    return 0


def cmd_download(target: Path, revision: str, token: Optional[str]) -> int:
    """需要网络 + huggingface_hub；缺依赖时退出码 2（构建机缺东西，不是坏包）。"""
    try:
        from huggingface_hub import snapshot_download  # 惰性导入：离线通道不受影响
        from huggingface_hub.utils import HfHubHTTPError
    except ImportError as exc:
        _fail(
            [
                f"[download][BLOCKED_ENV] 缺 huggingface_hub: {exc}",
                "  解除: pip install '.[embedding-local]'（或 pip install huggingface-hub>=0.23）",
                "  离线机器请改用 --verify-only，或直接解包随包权重目录。",
            ]
        )
        return 2

    target.mkdir(parents=True, exist_ok=True)
    errors: List[str] = []
    for mirror in MIRRORS:
        print(f"[download] 尝试镜像 {mirror}", file=sys.stderr)
        try:
            snapshot_download(
                repo_id=REPO_ID,
                revision=revision,
                local_dir=str(target),
                endpoint=mirror,
                token=token,
                resume_download=True,
            )
            print(f"[download] 成功: {mirror}")
            return 0
        except (HfHubHTTPError, OSError) as exc:  # 网络/镜像错误按序回退
            errors.append(f"{mirror}: {exc}")
            print(f"[download] 失败: {mirror}: {exc}", file=sys.stderr)

    _fail(["[download][FAIL] 所有镜像均失败:"] + [f"  - {e}" for e in errors])
    return 1


def main(argv: Optional[List[str]] = None) -> int:
    parser = argparse.ArgumentParser(description="Qwen3-Embedding-0.6B 权重获取与离线校验")
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument("--verify-only", metavar="DIR", help="离线校验已有权重目录（不联网）")
    mode.add_argument("--write-manifest", metavar="DIR", help="为已有权重目录生成 sha256 manifest")
    mode.add_argument("--download", metavar="DIR", help="从镜像下载权重（需要网络）")
    parser.add_argument("--manifest", help="--verify-only 时比对的既有 manifest")
    parser.add_argument("--manifest-out", help="--write-manifest 的输出路径")
    parser.add_argument("--forbid-extra", action="store_true", help="出现清单外文件即失败")
    parser.add_argument(
        "--ignore-size-check",
        action="store_true",
        help="跳过内置字节数校验（--verify-only 与 --write-manifest 均生效；合成夹具/无实测尺寸时用，正式验收不得使用）",
    )
    parser.add_argument("--revision", default=DEFAULT_REVISION)
    parser.add_argument("--token", default=os.environ.get("HF_TOKEN"))
    args = parser.parse_args(argv)

    if args.verify_only:
        manifest = Path(args.manifest) if args.manifest else None
        return cmd_verify_only(
            Path(args.verify_only), manifest, args.forbid_extra, args.ignore_size_check
        )
    if args.write_manifest:
        if not args.manifest_out:
            parser.error("--write-manifest 需要 --manifest-out")
        return cmd_write_manifest(
            Path(args.write_manifest), Path(args.manifest_out), args.ignore_size_check
        )
    return cmd_download(Path(args.download), args.revision, args.token)


if __name__ == "__main__":
    sys.exit(main())
