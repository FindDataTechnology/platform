#!/usr/bin/env python3
"""4.1 法律域供给收敛：非交互 GO/NO-GO 闸 + provenance 对齐核对。

为什么不是交互脚本：检查表里的 `convergence-checklist.sh` 用 `read -p` 逐项问人，
既不能进 CI，也会把「有人敲了 y」当成证据。本闸只认**落盘的结构化记录**：
每一项除 `true` 外还必须带非空 `evidence`（会签文档 / 通告 / 计量导出路径），
`"true"` 字符串、`1`、缺字段一律按未确认处理（fail-closed）。

两个入口：
    # 1) 全量闸：前置 + 执行步骤 + 验收 + provenance 报告
    python3 convergence_gate.py gate --record signoff.json --provenance prov.json

    # 2) 只核对抽样 provenance（S2.2 的双轨比对产物）
    python3 convergence_gate.py provenance --samples lex-samples.jsonl --min-samples 100

退出码：0=GO/PASS；1=NO-GO/FAIL；2=输入不可读或用错。
"""
from __future__ import annotations

import argparse
import json
import math
import sys
from datetime import datetime, timezone
from pathlib import Path

PRECONDITIONS = (
    "PRE-01",  # wire 导流名单（会签）
    "PRE-02",  # 下线窗口（会签）
    "PRE-03",  # 存量法律客户名单
    "PRE-04",  # 在册调用量基线
    "PRE-05",  # lex 承接能力验证
    "PRE-06",  # 主窗口裁决 GO
)
STEPS = (
    "S1.1", "S1.2", "S1.3", "S1.4", "S1.5",
    "S2.1", "S2.2", "S2.3", "S2.4",
    "S3.1", "S3.2", "S3.3", "S3.4", "S3.5",
    "S4.1", "S4.2", "S4.3", "S4.4",
)
ACCEPTANCE = ("V1", "V2", "V3", "V4")
EXPECTED_SOURCE = "lex-legal"
MIN_MIGRATION_RATE = 0.9
# checklist「S2.2 启动双轨等价抽样（≥100 查询）」与 provenance 节的 `--min-samples 100`：
# 全量闸只接受达到这条下限的抽样报告。
PROVENANCE_MIN_SAMPLES = 100


def _as_list(payload) -> list[dict]:
    """接受 JSON 数组、JSONL、或 {"samples": [...]} 包装。"""
    if isinstance(payload, dict) and isinstance(payload.get("samples"), list):
        return payload["samples"]
    if isinstance(payload, list):
        return payload
    raise ValueError("samples must be a JSON array, JSONL, or {'samples': [...]}")


def load_samples(path: Path) -> list[dict]:
    text = path.read_text().strip()
    if not text:
        return []
    if text.startswith("["):
        return _as_list(json.loads(text))
    if text.startswith("{"):
        try:
            parsed = json.loads(text)
        except json.JSONDecodeError:
            pass  # 多行对象就是 JSONL，逐行解析
        else:
            if isinstance(parsed, dict) and isinstance(parsed.get("samples"), list):
                return parsed["samples"]
            if isinstance(parsed, dict) and ("query_id" in parsed or "stable_id" in parsed):
                return [parsed]  # 单行 JSONL
            raise ValueError("JSON object is neither {'samples': [...]} nor a sample row")
    rows = []
    for lineno, line in enumerate(text.splitlines(), 1):
        line = line.strip()
        if not line:
            continue
        try:
            rows.append(json.loads(line))
        except json.JSONDecodeError as exc:
            raise ValueError(f"{path}:{lineno}: not JSON: {exc}") from exc
    return rows


def parse_as_of(value: str, now: datetime) -> datetime | None:
    """ISO 8601（允许 Z 结尾）；解析失败返回 None。"""
    if not isinstance(value, str) or not value.strip():
        return None
    text = value.strip().replace("Z", "+00:00")
    try:
        parsed = datetime.fromisoformat(text)
    except ValueError:
        return None
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=timezone.utc)
    return parsed


def check_provenance(
    samples: list[dict],
    *,
    expected_source: str = EXPECTED_SOURCE,
    min_samples: int = 100,
    now: datetime | None = None,
) -> dict:
    """核对抽样返回的 source / stable_id / as_of。空样本不是 PASS。

    `min_samples` 必须 ≥ 1：0 / 负数会让「unique query_id < min_samples」恒假，
    抽样下限判据整条失效（实测 1 条样本 + --min-samples 0 判 ok=True exit 0）。
    """
    if not isinstance(min_samples, int) or isinstance(min_samples, bool) or min_samples < 1:
        raise ValueError(f"min_samples 必须是 ≥1 的整数（收到 {min_samples!r}）")
    # expected_source 是这条判据本身：空/空白让 `source != expected_source` 对
    # 全空样本恒假，双轨来源比对被整条关掉（实测 `--expected-source ''` 判 ok exit 0）。
    if not isinstance(expected_source, str) or not expected_source.strip():
        raise ValueError(
            f"expected_source 必须是非空字符串（收到 {expected_source!r}）；"
            "空值会让来源比对恒通过"
        )
    now = now or datetime.now(timezone.utc)
    errors: list[dict] = []
    namespaces: set[str] = set()
    query_ids: set[str] = set()

    for index, sample in enumerate(samples):
        if not isinstance(sample, dict):
            errors.append({"index": index, "code": "SAMPLE_NOT_OBJECT", "detail": type(sample).__name__})
            continue
        query_id = sample.get("query_id")
        if not isinstance(query_id, str) or not query_id.strip():
            errors.append({"index": index, "code": "QUERY_ID_EMPTY", "detail": query_id})
        else:
            query_ids.add(query_id)

        source = sample.get("source")
        if source != expected_source:
            errors.append({"index": index, "code": "SOURCE_MISMATCH", "detail": f"expected {expected_source!r}, got {source!r}"})

        stable_id = sample.get("stable_id")
        if not isinstance(stable_id, str) or not stable_id.strip():
            errors.append({"index": index, "code": "STABLE_ID_EMPTY", "detail": stable_id})
        else:
            if any(ch.isspace() for ch in stable_id):
                errors.append({"index": index, "code": "STABLE_ID_WHITESPACE", "detail": stable_id})
            if not (4 <= len(stable_id) <= 256):
                errors.append({"index": index, "code": "STABLE_ID_LENGTH", "detail": len(stable_id)})
            # 「格式统一」只看命名空间前缀；没有冒号的 ID 归入同一类，不按整串算前缀
            namespaces.add(stable_id.split(":", 1)[0] if ":" in stable_id else "<no-colon>")

        as_of = sample.get("as_of")
        parsed = parse_as_of(as_of, now)
        if not isinstance(as_of, str) or not as_of.strip():
            errors.append({"index": index, "code": "AS_OF_EMPTY", "detail": as_of})
        elif parsed is None:
            errors.append({"index": index, "code": "AS_OF_UNPARSABLE", "detail": as_of})
        elif parsed > now:
            # 口径（checklist「口径」节）：as_of 晚于当前时间即 FAIL，不给 1 天宽限
            # （旧口径 now+1d 内放行，实测 +12h 判 ok）。
            errors.append({"index": index, "code": "AS_OF_FUTURE", "detail": as_of})

    if not samples:
        errors.append({"index": None, "code": "NO_SAMPLES", "detail": "0 rows"})
    if len(query_ids) < min_samples:
        errors.append({
            "index": None,
            "code": "SAMPLE_TOO_SMALL",
            "detail": f"unique query_id {len(query_ids)} < {min_samples}",
        })
    if len(namespaces) > 1:
        errors.append({"index": None, "code": "STABLE_ID_NAMESPACE_MIXED", "detail": sorted(namespaces)})

    return {
        "ok": not errors,
        "expected_source": expected_source,
        "min_samples": min_samples,
        "sample_count": len(samples),
        "unique_queries": len(query_ids),
        "namespaces": sorted(namespaces),
        "errors": errors,
    }


def sample_scale(provenance: dict) -> int:
    """抽样规模按「查询」算：有 unique_queries 就用它，否则退回 sample_count。

    check_provenance 一次抽样可能一个查询返回多行（row > query），只数 row 会把
    5 个查询 × 30 行读成「150 ≥ 100」。两个字段缺哪个都退到另一个，形状不对时
    由调用方的 shape 检查先挡（这里只被 ok=true 的报告调用）。
    """
    unique = provenance.get("unique_queries")
    if isinstance(unique, int) and not isinstance(unique, bool):
        return unique
    return provenance["sample_count"]


def sample_scale_label(provenance: dict) -> str:
    unique = provenance.get("unique_queries")
    return "unique_queries" if isinstance(unique, int) and not isinstance(unique, bool) else "sample_count"


def _confirmed(item) -> bool:
    """只认 JSON 的 true；"true" / 1 / 缺字段都不算确认。"""
    return isinstance(item, dict) and item.get("confirmed") is True


def _evidence(item) -> str | None:
    value = item.get("evidence") if isinstance(item, dict) else None
    return value.strip() if isinstance(value, str) and value.strip() else None


def provenance_report_problem(provenance) -> str | None:
    """provenance 报告形状问题；None 表示形状可用（不判 ok 值本身）。

    只认 `check_provenance()` 的产物形状。手写对象（如三键
    `{"ok": true, "sample_count": 100, "errors": []}`）缺少真实产物必带的
    `expected_source` / `unique_queries` / `namespaces`，回答不了「抽样来自哪个供给面、
    覆盖多少查询、命名空间是否一致」；旧口径只看 ok 标志就 GO（实测 exit 0）。

    `errors` 无论 ok 真假都必须是 list：`{"ok": false, "errors": 5}` 旧口径走
    `len(provenance.get("errors") or [])` 抛 TypeError 崩栈，闸落成非约定退出码。
    """
    if not isinstance(provenance, dict):
        return f"报告必须是 object（收到 {type(provenance).__name__}）"
    errors = provenance.get("errors")
    if not isinstance(errors, list):
        return f"errors 必须是 array（收到 {type(errors).__name__}）"
    ok = provenance.get("ok")
    if not isinstance(ok, bool):
        return f"ok 必须是 JSON 布尔（收到 {ok!r}）"
    if not ok:
        # 失败报告不要求抽样规模字段：check_provenance 在 0 样本时也产 sample_count=0。
        if not isinstance(provenance.get("sample_count"), int) or isinstance(
            provenance.get("sample_count"), bool
        ):
            return f"sample_count 必须是整数（收到 {provenance.get('sample_count')!r}）"
        return None

    sample_count = provenance.get("sample_count")
    if not isinstance(sample_count, int) or isinstance(sample_count, bool) or sample_count <= 0:
        return f"ok=true 时 sample_count 须为正整数（收到 {sample_count!r}）"
    if errors:
        return "ok=true 但 errors 非空（自相矛盾，不可能出自 check_provenance）"
    unique_queries = provenance.get("unique_queries")
    if not isinstance(unique_queries, int) or isinstance(unique_queries, bool) or unique_queries < 0:
        return f"unique_queries 必须是非负整数（收到 {unique_queries!r}）"
    if unique_queries > sample_count:
        # 一个查询至少要有一行结果：unique_queries > sample_count 只可能是手写/错配。
        # 旧口径会读 1000 个「unique 查询」配 1 行样本，把抽样规模判据整条绕过。
        return f"unique_queries {unique_queries} > sample_count {sample_count}（形状不可能）"
    expected_source = provenance.get("expected_source")
    if not isinstance(expected_source, str) or not expected_source.strip():
        return f"expected_source 必须是非空字符串（收到 {expected_source!r}）"
    namespaces = provenance.get("namespaces")
    if not isinstance(namespaces, list) or any(
        not isinstance(item, str) or not item.strip() for item in namespaces
    ):
        return f"namespaces 必须是字符串数组（收到 {namespaces!r}）"
    if not namespaces:
        # 真实 check_provenance 对 ok=true 的样本至少产出一个 stable_id 命名空间
        # （ok 要求样本非空且每个 stable_id 非空）。空数组是「形状不可能」的手写报告：
        # 旧口径放过它，「命名空间统一」判据整条空转 → 全绿记录直接 GO（实测）。
        return "ok=true 时 namespaces 不能为空（check_provenance 对 ok 样本至少产出一个命名空间）"
    if "min_samples" in provenance:
        min_samples = provenance["min_samples"]
        if (
            not isinstance(min_samples, int)
            or isinstance(min_samples, bool)
            or min_samples < 1
        ):
            # 字符串 "1" 旧口径不参与比较，`min_samples < 100` 永假 → WEAK 判据失效。
            return f"min_samples 须为 ≥1 的整数（收到 {min_samples!r}）"
    return None


def evaluate_gate(record: dict, provenance: dict | None, now: datetime | None = None) -> dict:
    """fail-closed：缺项、非布尔 true、无证据、迁移率 < 0.9 都不给 GO。"""
    blockers: list[dict] = []

    def section(name: str) -> dict:
        value = record.get(name)
        if not isinstance(value, dict):
            blockers.append({"id": name, "code": "MISSING_SECTION", "detail": f"record.{name} 缺失"})
            return {}
        return value

    pre = section("preconditions")
    for key in PRECONDITIONS:
        item = pre.get(key)
        if item is None:
            blockers.append({"id": key, "code": "MISSING_ITEM", "detail": key})
        elif not _confirmed(item):
            blockers.append({"id": key, "code": "NOT_CONFIRMED", "detail": item.get("status") if isinstance(item, dict) else None})
        elif not _evidence(item):
            blockers.append({"id": key, "code": "EVIDENCE_MISSING", "detail": key})

    steps = section("steps")
    for key in STEPS:
        item = steps.get(key)
        if item is None:
            blockers.append({"id": key, "code": "MISSING_ITEM", "detail": key})
        elif not (isinstance(item, dict) and item.get("done") is True):
            blockers.append({"id": key, "code": "NOT_DONE", "detail": item.get("status") if isinstance(item, dict) else None})
        elif not _evidence(item):
            blockers.append({"id": key, "code": "EVIDENCE_MISSING", "detail": key})

    acceptance = section("acceptance")
    for key in ACCEPTANCE:
        item = acceptance.get(key)
        if item is None:
            blockers.append({"id": key, "code": "MISSING_ITEM", "detail": key})
        elif not (isinstance(item, dict) and item.get("passed") is True):
            blockers.append({"id": key, "code": "NOT_PASSED", "detail": item.get("status") if isinstance(item, dict) else None})
        elif not _evidence(item):
            blockers.append({"id": key, "code": "EVIDENCE_MISSING", "detail": key})

    # V3 不能只凭记录自称：必须有 provenance 报告且 ok=true。
    # 报告自称 ok 时形状也要真判：`{"ok": true}` 这种缺 sample_count/errors 的单键对象，
    # 不是 check_provenance 的产物，不能当证据（实测旧口径直接 GO）。
    problem = None if provenance is None else provenance_report_problem(provenance)
    if provenance is None:
        blockers.append({"id": "V3", "code": "PROVENANCE_REPORT_MISSING", "detail": "未提供 --provenance 报告"})
    elif problem is not None:
        blockers.append({"id": "V3", "code": "PROVENANCE_REPORT_INVALID", "detail": problem})
    elif provenance.get("ok") is not True:
        blockers.append({
            "id": "V3",
            "code": "PROVENANCE_MISMATCH",
            "detail": f"{len(provenance.get('errors') or [])} 条抽样错误",
        })
    elif sample_scale(provenance) < PROVENANCE_MIN_SAMPLES:
        # 形状对不等于证据够：`--min-samples 1` 跑出来的 1 条样本同样是「ok=true」，
        # 旧口径直接给 GO（实测 sample_count=1 + 全绿记录 → verdict GO、exit 0），
        # 与 checklist 的「≥100 查询」相悖。
        blockers.append({
            "id": "V3",
            "code": "PROVENANCE_SAMPLE_TOO_SMALL",
            "detail": f"{sample_scale_label(provenance)} {sample_scale(provenance)} "
            f"< {PROVENANCE_MIN_SAMPLES}（checklist S2.2 要求 ≥100 查询）",
        })
    elif isinstance(provenance.get("min_samples"), int) and not isinstance(
        provenance.get("min_samples"), bool
    ) and provenance["min_samples"] < PROVENANCE_MIN_SAMPLES:
        # check_provenance 会把调用时的 --min-samples 写进报告；报告自己承认抽样下限
        # 低于 100，说明它是放宽口径跑的，不能冒充 checklist 的抽样证据。
        blockers.append({
            "id": "V3",
            "code": "PROVENANCE_MIN_SAMPLES_WEAK",
            "detail": f"报告 min_samples={provenance['min_samples']} < {PROVENANCE_MIN_SAMPLES}",
        })
    # 报告自称的抽样来源/命名空间也要真判：checklist 写「source 非 lex-legal、
    # stable_id 命名空间混用 → FAIL」，而这两条只在 check_provenance 内部执行。
    # 一份手写/放宽口径跑出的 ok=true 报告（expected_source=business-mcp）旧口径直接 GO
    # （实测 120 条 business-mcp 样本 → verdict GO、exit 0），等于 V3 的「双轨比对证据」
    # 换成对侧工具自己的抽样也成立。
    # provenance 可能为 None（缺 --provenance）或非 dict（报告形状坏）：上面的分支已记
    # PROVENANCE_REPORT_MISSING/INVALID，这里不能再裸解引用——旧口径在缺报告时抛
    # AttributeError，闸不是判 NO-GO 而是崩栈，CLI 落成非约定退出码。
    if isinstance(provenance, dict) and provenance.get("ok") is True and isinstance(provenance.get("expected_source"), str):
        if provenance["expected_source"] != EXPECTED_SOURCE:
            blockers.append({
                "id": "V3",
                "code": "PROVENANCE_SOURCE_MISMATCH",
                "detail": f"报告 expected_source={provenance['expected_source']!r}，"
                f"checklist 要求 {EXPECTED_SOURCE!r}",
            })
    if isinstance(provenance, dict) and provenance.get("ok") is True and isinstance(provenance.get("namespaces"), list):
        if len(provenance["namespaces"]) > 1:
            blockers.append({
                "id": "V3",
                "code": "PROVENANCE_NAMESPACE_MIXED",
                "detail": f"stable_id 命名空间混用: {sorted(map(str, provenance['namespaces']))}",
            })

    # V4 迁移率按数值判定，不认字符串；只在 V4 自称通过时才查率
    v4 = acceptance.get("V4") if isinstance(acceptance, dict) else None
    if isinstance(v4, dict) and v4.get("passed") is True:
        rate = v4.get("migration_rate")
        if not isinstance(rate, (int, float)) or isinstance(rate, bool) or not math.isfinite(rate):
            blockers.append({"id": "V4", "code": "MIGRATION_RATE_MISSING", "detail": rate})
        elif rate < MIN_MIGRATION_RATE:
            blockers.append({"id": "V4", "code": "MIGRATION_RATE_LOW", "detail": rate})
        elif rate > 1.0:
            # 迁移率是比例：>100% 不是「比门槛高」，是自报数据不可能为真
            # （实测 `migration_rate: 2.0` / 1e308 旧口径直接 GO）。
            blockers.append({"id": "V4", "code": "MIGRATION_RATE_INVALID", "detail": rate})

    return {
        "verdict": "GO" if not blockers else "NO-GO",
        "blockers": blockers,
        "summary": {
            "preconditions": len(PRECONDITIONS),
            "steps": {key: len([b for b in blockers if b["id"].startswith(key)]) for key in ("S1", "S2", "S3", "S4")},
            "acceptance": len(ACCEPTANCE),
            "blocker_count": len(blockers),
        },
    }


def render_markdown(result: dict) -> str:
    lines = [
        "# 4.1 收敛 GO/NO-GO 判定",
        "",
        f"- 判定: **{result['verdict']}**",
        f"- 阻塞项: {result['summary']['blocker_count']}",
        "",
        "| 项 | 代码 | 说明 |",
        "|---|---|---|",
    ]
    for blocker in result["blockers"]:
        lines.append(f"| {blocker['id']} | {blocker['code']} | {blocker.get('detail')} |")
    if not result["blockers"]:
        lines.append("| — | — | 全部前置、步骤、验收与 provenance 均通过 |")
    return "\n".join(lines) + "\n"


class OutputWriteError(OSError):
    """--out / --markdown 落盘失败（写不出证据 ≠ 判定为 NO-GO）。"""


def _write_output(path: Path, text: str) -> None:
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(text)
    except OSError as exc:
        raise OutputWriteError(f"{path}: {type(exc).__name__}: {exc}") from exc


def _load_json(path: str) -> dict:
    return json.loads(Path(path).read_text())


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="4.1 收敛 GO/NO-GO 闸")
    sub = parser.add_subparsers(dest="command", required=True)

    gate = sub.add_parser("gate", help="前置+步骤+验收+provenance 全量判定")
    gate.add_argument("--record", required=True, help="结构化签署记录 JSON")
    gate.add_argument("--provenance", help="check_provenance 产出的报告 JSON")
    gate.add_argument("--out", help="判定 JSON 输出路径")
    gate.add_argument("--markdown", help="判定 Markdown 输出路径")

    prov = sub.add_parser("provenance", help="只核对抽样 provenance")
    prov.add_argument("--samples", required=True, help="JSON 数组 / JSONL / {'samples': [...]}")
    prov.add_argument("--min-samples", type=int, default=100)
    prov.add_argument("--expected-source", default=EXPECTED_SOURCE)
    prov.add_argument("--out", help="核对报告 JSON 输出路径")

    args = parser.parse_args(argv)
    # CLI 面先挡：0 / 负数在 check_provenance 里会抛 ValueError，落进「输入不可读」的
    # 泛化报错；这里给具名原因，让调用方知道是参数错而不是文件错。
    if args.command == "provenance" and args.min_samples < 1:
        print(
            f"[convergence-gate][ERROR] --min-samples 必须是 ≥1 的整数（收到 {args.min_samples}）",
            file=sys.stderr,
        )
        return 2
    if args.command == "provenance" and (
        not isinstance(args.expected_source, str) or not args.expected_source.strip()
    ):
        print(
            f"[convergence-gate][ERROR] --expected-source 必须是非空字符串"
            f"（收到 {args.expected_source!r}）；空值会让来源比对恒通过",
            file=sys.stderr,
        )
        return 2
    try:
        if args.command == "provenance":
            report = check_provenance(
                load_samples(Path(args.samples)),
                expected_source=args.expected_source,
                min_samples=args.min_samples,
            )
            text = json.dumps(report, ensure_ascii=False, indent=2, sort_keys=True)
            print(text)
            if args.out:
                _write_output(Path(args.out), text + "\n")
            return 0 if report["ok"] else 1

        record = _load_json(args.record)
        if not isinstance(record, dict):
            raise ValueError(f"record 顶层必须是 object，实际 {type(record).__name__}")
        provenance = _load_json(args.provenance) if args.provenance else None
        result = evaluate_gate(record, provenance)
        text = json.dumps(result, ensure_ascii=False, indent=2, sort_keys=True)
        print(text)
        if args.out:
            _write_output(Path(args.out), text + "\n")
        if args.markdown:
            _write_output(Path(args.markdown), render_markdown(result))
        return 0 if result["verdict"] == "GO" else 1
    except OutputWriteError as exc:
        # 判定已算出但落不了盘：具名 exit 2，不把「写不出证据」冒充成 NO-GO(1)
        print(f"[convergence-gate][ERROR] 判定写入失败: {exc}", file=sys.stderr)
        return 2
    except (OSError, ValueError, json.JSONDecodeError) as exc:
        print(f"[convergence-gate][ERROR] 输入不可读: {exc}", file=sys.stderr)
        return 2


if __name__ == "__main__":
    sys.exit(main())
