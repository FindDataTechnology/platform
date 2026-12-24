#!/usr/bin/env python3
"""按环境渲染 compose 模板：``{{VAR}}`` 占位，缺一即 fail-closed。

背景：build-bundle.sh 原来用 ``envsubst`` 渲染，但模板用的是 ``{{VAR}}`` 而非
``$VAR``，envsubst 一个都替换不了却仍会写出「成功」的半成品 compose；缺
envsubst 时更直接 ``cp``。本脚本把渲染做成可测的纯函数 + 显式退出码：

    0  渲染成功（--check: 全部占位可解析）
    1  写输出失败（IO）
    2  输入非法：模板不存在、env 文件坏行、占位缺失/为空、渲染后仍残留占位

用法：
    render-compose.py TEMPLATE OUTPUT [--env-file FILE] [--check] [--allow-empty NAME]...
"""
from __future__ import annotations

import argparse
import os
import re
import sys
import tempfile
from pathlib import Path

# 只认大写占位；小写 {{foo}} 不替换，渲染后会作为残留被拒绝（fail-closed）。
PLACEHOLDER = re.compile(r"\{\{([A-Z0-9_]+)\}\}")
RESIDUE = re.compile(r"\{\{.*?\}\}")


class RenderError(Exception):
    """带退出码的渲染错误；missing 供调用方/测试断言具体缺了谁。"""

    def __init__(self, code, message, missing=None):
        super().__init__(message)
        self.code = code
        self.missing = list(missing or [])


def parse_env_file(text):
    """解析 KEY=VALUE；支持 # 注释、export 前缀、单/双引号包裹、值内含 '='。"""
    env = {}
    for lineno, raw in enumerate(str(text).splitlines(), 1):
        line = raw.strip()
        if not line or line.startswith("#"):
            continue
        if line.startswith("export "):
            line = line[len("export "):].strip()
        if "=" not in line:
            raise RenderError(2, "env 文件第 %d 行不是 KEY=VALUE: %r" % (lineno, raw))
        key, value = line.split("=", 1)
        key = key.strip()
        value = value.strip()
        if not key:
            raise RenderError(2, "env 文件第 %d 行 KEY 为空" % lineno)
        if len(value) >= 2 and value[0] == value[-1] and value[0] in "\"'":
            value = value[1:-1]
        env[key] = value
    return env


def find_placeholders(text):
    """模板里出现过的占位名（排序去重）。"""
    return sorted(set(PLACEHOLDER.findall(str(text))))


def render(text, env, allow_empty=()):
    """返回替换后的文本；缺失或空值抛 RenderError(2)，残留占位同样拒绝。"""
    allow = set(allow_empty or ())
    missing = []
    values = {}
    for name in find_placeholders(text):
        value = env.get(name)
        if value is None or (value == "" and name not in allow):
            missing.append(name)
        else:
            values[name] = value
    if missing:
        raise RenderError(2, "缺少占位变量: " + ", ".join(missing), missing=missing)
    out = PLACEHOLDER.sub(lambda m: values[m.group(1)], str(text))
    leftover = RESIDUE.search(out)
    if leftover:
        raise RenderError(2, "渲染后仍有未解析占位: %s" % leftover.group(0))
    return out


def _write_atomic(path, text):
    target = Path(path)
    target.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp = tempfile.mkstemp(prefix=target.name + ".", dir=str(target.parent))
    try:
        with os.fdopen(fd, "w", encoding="utf-8", newline="\n") as fh:
            fh.write(text)
        os.replace(tmp, str(target))
    except Exception:
        try:
            os.unlink(tmp)
        except OSError:
            pass
        raise


def main(argv=None):
    parser = argparse.ArgumentParser(
        description="渲染 {{VAR}} 占位的 compose 模板；缺变量即 fail-closed。",
        add_help=True,
    )
    parser.add_argument("template")
    parser.add_argument("output", nargs="?")
    parser.add_argument("--env-file", default=None)
    parser.add_argument("--check", action="store_true", help="只校验占位可解析，不写文件")
    parser.add_argument("--allow-empty", action="append", default=[], metavar="NAME",
                        help="允许为空但仍必须存在的变量（可重复）")
    args = parser.parse_args(argv)

    if not args.check and not args.output:
        print("[render][FAIL] 未给 OUTPUT（或用 --check 只校验）", file=sys.stderr)
        return 2

    template_path = Path(args.template)
    if not template_path.is_file():
        print("[render][FAIL] 模板不存在: %s" % template_path, file=sys.stderr)
        return 2

    env = {}
    if args.env_file:
        env_path = Path(args.env_file)
        if not env_path.is_file():
            print("[render][FAIL] env 文件不存在: %s" % env_path, file=sys.stderr)
            return 2
        try:
            env.update(parse_env_file(env_path.read_text(encoding="utf-8")))
        except RenderError as exc:
            print("[render][FAIL] %s" % exc, file=sys.stderr)
            return exc.code
        except (OSError, UnicodeDecodeError) as exc:
            # 非 UTF-8 / 读不了：输入非法（exit 2），不抛裸栈落成 exit 1（那在
            # 本脚本是「写输出失败」的 IO 码）。
            print("[render][FAIL] env 文件读取失败: %s: %s" % (type(exc).__name__, exc), file=sys.stderr)
            return 2
    # 进程环境优先于 env 文件（CI 注入覆盖构建机残留）
    env.update({k: v for k, v in os.environ.items()})

    try:
        text = template_path.read_text(encoding="utf-8")
    except (OSError, UnicodeDecodeError) as exc:
        print("[render][FAIL] 模板读取失败: %s: %s" % (type(exc).__name__, exc), file=sys.stderr)
        return 2
    try:
        rendered = render(text, env, allow_empty=args.allow_empty)
    except RenderError as exc:
        print("[render][FAIL] %s" % exc, file=sys.stderr)
        if exc.missing:
            print("[render]       缺: %s" % " ".join(exc.missing), file=sys.stderr)
        return exc.code

    names = find_placeholders(text)
    if args.check:
        print("[render] OK(check): %d 个变量, %d 处占位" % (len(names), len(PLACEHOLDER.findall(text))))
        return 0

    try:
        _write_atomic(args.output, rendered)
    except Exception as exc:  # noqa: BLE001 - 写失败必须显式 exit 1，不吞
        print("[render][FAIL] 写输出失败: %s" % exc, file=sys.stderr)
        return 1
    print("[render] OK: %s (%d 个变量, %d 处占位)" % (args.output, len(names), len(PLACEHOLDER.findall(text))))
    return 0


if __name__ == "__main__":
    sys.exit(main())
