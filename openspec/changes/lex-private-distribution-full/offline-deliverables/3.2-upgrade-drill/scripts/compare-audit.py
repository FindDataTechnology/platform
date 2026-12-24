#!/usr/bin/env python3
"""
对比两次升级演练审计结果，输出差异 JSON（task 3.2 三类客户数据对账）。

用法:
    compare-audit.py <type> <baseline.json> <current.json> [--key table_name] [--ignore FIELD]...
退出码:
    0 = PASS（无新增 / 删除 / 变更）
    1 = FAIL（存在差异，逐项列出 key + 字段 + 前后值）
    2 = 输入错误（文件坏 / 缺 key 字段 / 重复 key）——不冒充「对账通过」也不冒充「有差异」

审计 JSON 结构: [{"table_name": "...", "row_count": N, "content_checksum": "..."}, ...]

2026-12-10 修正（原实现的三个真缺陷）:

1. **比对字段是写死的闭集**（`row_count/content_checksum/config_hash/...`）。审计脚本
   换一版多输出一个 `schema_fingerprint`，差异就静默消失、对账假绿。现在默认比对
   记录的**全部字段**（差值即差异），只跳过显式声明的时间戳噪声字段。
2. **缺 key 字段直接 KeyError 崩栈**。现在按输入错误退出 2，指名第几条缺什么。
3. **重复 key 被 dict 覆盖**，静默丢行。现在检测重复并报错——重复本身就是审计数据的问题。
4. **空对账 `[] vs []` 判 PASS**。渲染器把空对账当「没抓到证据」判 BLOCKED，与
   比对器口径分叉：0 条审计不是「0 行一致」，是没有证据。现在空输入按输入错误
   退出 2，指名哪一侧为空，与 render-report.py 的 no_evidence 对齐。
"""
from __future__ import annotations

import json
import sys
from typing import Any, Dict, Iterable, List, Set

# 审计运行时刻类字段：同一份数据两次审计必然不同，不参与内容对账。
VOLATILE_FIELDS: Set[str] = {"audited_at", "generated_at", "captured_at", "audit_run_id"}


class AuditInputError(ValueError):
    """审计输入不合法（不是「有差异」，是「数据不能用」）。"""


def _index(
    records: Iterable[Dict[str, Any]], key_field: str, side: str
) -> Dict[str, Dict[str, Any]]:
    if not isinstance(records, list):
        raise AuditInputError(f"{side} 顶层必须是 array")
    indexed: Dict[str, Dict[str, Any]] = {}
    for position, record in enumerate(records):
        if not isinstance(record, dict):
            raise AuditInputError(f"{side}[{position}] 不是 object: {type(record).__name__}")
        if key_field not in record:
            raise AuditInputError(f"{side}[{position}] 缺 key 字段 '{key_field}'")
        raw_key = record[key_field]
        # key 是审计行的身份：`table_name: null` 旧口径被 str() 成 "None" 字符串，
        # 两侧空 key 也能对上并判 PASS；空白/非字符串 key 同样是坏审计形状（实测）。
        if not isinstance(raw_key, str) or not raw_key.strip():
            raise AuditInputError(
                f"{side}[{position}].{key_field} 必须是非空字符串（收到 {raw_key!r}）"
            )
        key = raw_key
        if key in indexed:
            raise AuditInputError(f"{side} 出现重复 {key_field}={key!r}（会静默丢行，拒绝对账）")
        indexed[key] = record
    return indexed


def compare_lists(
    baseline: List[Dict[str, Any]],
    current: List[Dict[str, Any]],
    key_field: str = "table_name",
    ignore_fields: Iterable[str] = (),
) -> Dict[str, Any]:
    """按 key 对账。返回 {summary, added, removed, changed}，changed 逐字段给前后值。"""
    base_map = _index(baseline, key_field, "baseline")
    curr_map = _index(current, key_field, "current")
    ignored = (set(VOLATILE_FIELDS) | set(ignore_fields) | {key_field})
    # 3.2 design §5 的判定是「行数不变、校验和一致」。`--ignore row_count` /
    # `--ignore content_checksum`（或 config_hash）会把这条判据的两半一起关掉：
    # 实测 10 行 → 4 行 + 校验和全变，两个都 ignore 后判 PASS exit 0。
    # 更隐蔽的一种：只 `--ignore content_checksum`（或 config_hash）——10 行没变、
    # 校验和全变，旧口径判 PASS exit 0，校验和那一半判据整条被关掉（实测）。
    # 口径：校验和是 design §5 的必判项，任何一个都不许被 --ignore 排除；
    # 行数可与校验和一起判，单独 ignore row_count 仍允许（有校验和兜底）。
    checksum_fields = {"content_checksum", "config_hash"}
    if ignored & checksum_fields:
        raise AuditInputError(
            "ignore 不能排除校验和（content_checksum/config_hash）："
            "design §5 要求「行数不变、校验和一致」，校验和是必判项，关掉等于没判"
        )

    all_keys = set(base_map) | set(curr_map)
    added = sorted(k for k in all_keys if k in curr_map and k not in base_map)
    removed = sorted(k for k in all_keys if k in base_map and k not in curr_map)
    changed: List[Dict[str, Any]] = []
    unchanged: List[str] = []
    compared_fields: Set[str] = set()

    for key in sorted(all_keys):
        if key not in base_map or key not in curr_map:
            continue
        left, right = base_map[key], curr_map[key]
        fields = (set(left) | set(right)) - ignored
        compared_fields |= fields
        diff = {
            field: (left.get(field), right.get(field))
            for field in sorted(fields)
            if left.get(field) != right.get(field)
        }
        if diff:
            changed.append({"key": key, "diff": diff, "baseline": left, "current": right})
        else:
            unchanged.append(key)

    return {
        "summary": {
            "baseline_count": len(base_map),
            "current_count": len(curr_map),
            "added": len(added),
            "removed": len(removed),
            "changed": len(changed),
            "unchanged": len(unchanged),
            "compared_fields": sorted(compared_fields),
            "ignored_fields": sorted(ignored),
        },
        "added": added,
        "removed": removed,
        "changed": changed,
    }


def _evidence_problem(records: List[Dict[str, Any]], label: str) -> str | None:
    """一侧记录里「可对账字段」的形状问题；None = 可用。

    实测两处假绿：
    - 校验和字段存在但值是空串：字段名进了 `compared_fields`，内容从未被比，
      两份空串对账判 PASS（content_checksum 是 design §5 的必判项）；
    - `row_count: true`（布尔）：Python 里 True == 1，布尔计数与真实 1 行对账判 PASS。
    """
    for position, record in enumerate(records):
        if not isinstance(record, dict):
            continue
        for field in ("content_checksum", "config_hash"):
            if field not in record:
                continue
            value = record[field]
            if not isinstance(value, str) or not value.strip():
                return (
                    f"{label}[{position}].{field} 不是非空字符串（{value!r}）："
                    "design §5 要求校验和一致，空校验和等于没比内容"
                )
        if "row_count" in record:
            count = record["row_count"]
            if not isinstance(count, int) or isinstance(count, bool):
                return (
                    f"{label}[{position}].row_count 不是整数（{count!r}）："
                    "布尔/字符串计数不能当行数比对"
                )
            if count < 0:
                # 行数是 SQL COUNT(*)：负数不可能是真实审计结果（旧口径 -5 vs -5 判 PASS）。
                return (
                    f"{label}[{position}].row_count 不能为负（{count!r}）："
                    "负数行数是坏审计数据，不可对账"
                )
    return None


def verdict_of(
    result: Dict[str, Any],
    baseline: List[Dict[str, Any]] | None = None,
    current: List[Dict[str, Any]] | None = None,
    key_field: str = "table_name",
) -> str:
    """PASS 必须真的比过 design §5 的两半：行数不变 + 校验和一致。

    实测旧口径：记录只剩 `table_name`（没有 row_count / 校验和）时，
    `compared_fields` 为空也判 PASS——「什么都没比」被盖成「一致」。
    没有可对账字段不是「0 行一致」，是没有证据：按输入错误（exit 2）处理。
    另外两处字段「在场但不可比」同样按输入错误处理（见 `_evidence_problem`）：
    空校验和与布尔/字符串行数都会让两半判据名存实亡。
    """
    summary = result["summary"]
    if not summary["compared_fields"]:
        raise AuditInputError(
            "没有可对账字段（记录只含 key/时间戳或被 --ignore 排空）："
            "design §5 要求行数与校验和可比，未比过不能判 PASS"
        )
    # 只有 row_count 没有校验和：字段名进了 compared_fields，但 design §5 的另一半
    # （「校验和一致」）从未判过。两侧都缺校验和时签名相同、判 PASS exit 0（实测
    # `[{"table_name":"law_chunks","row_count":10}]` 两份对账 → PASS）。记录里存在
    # 校验和字段却全为空串/garbage 时，`_evidence_problem` 会给更具体的指名。
    present_checksums = {
        field
        for field in ("content_checksum", "config_hash")
        if field in summary["compared_fields"]
    }
    if not present_checksums:
        raise AuditInputError(
            "没有任何校验和字段（content_checksum/config_hash 均缺席）："
            "只有行数回答不了「内容有没有变」，design §5 的校验和一致判据未比过"
        )
    for label, records in (("baseline", baseline), ("current", current)):
        if not isinstance(records, list) or not records:
            continue
        for position, record in enumerate(records):
            if not isinstance(record, dict):
                continue
            if not any(field in record for field in present_checksums):
                raise AuditInputError(
                    f"{label}[{position}] 缺校验和字段"
                    f"（{sorted(present_checksums)} 均缺席）：行数相同不能证明内容未变"
                )
    # 只有校验和没有 row_count：与上面「只有行数没有校验和」对称——design §5 的
    # 两半判据（行数不变 + 校验和一致）少了一半。实测
    # `[{"table_name":"law_chunks","content_checksum":"abc"}]` 两份对账 → verdict PASS
    # exit 0（旧口径），而同输入在 render-report.py 的 row_count() 里判 BLOCKED——
    # 比对器说「一致」、渲染器说「无证据」两副判词。`--ignore row_count` 时记录本身
    # 仍带 row_count，只是显式不比，不触发这条。
    for label, records in (("baseline", baseline), ("current", current)):
        if not isinstance(records, list):
            continue
        for position, record in enumerate(records):
            if not isinstance(record, dict):
                continue
            if "row_count" not in record:
                raise AuditInputError(
                    f"{label}[{position}] 缺 row_count：design §5 要求行数不变 + "
                    "校验和一致，没有行数回答不了「行数有没有变」"
                )
    for label, records in (("baseline", baseline), ("current", current)):
        if records is None:
            continue
        problem = _evidence_problem(records, label)
        if problem:
            raise AuditInputError(problem)
    return (
        "PASS"
        if summary["added"] == 0 and summary["removed"] == 0 and summary["changed"] == 0
        else "FAIL"
    )


def _load(path: str) -> List[Dict[str, Any]]:
    try:
        with open(path, encoding="utf-8") as handle:
            payload = json.load(handle)
    except FileNotFoundError as exc:
        raise AuditInputError(f"文件不存在: {path}") from exc
    except json.JSONDecodeError as exc:
        raise AuditInputError(f"JSON 解析失败 {path}: {exc}") from exc
    except IsADirectoryError as exc:
        raise AuditInputError(f"路径是目录不是文件: {path}") from exc
    except UnicodeDecodeError as exc:
        raise AuditInputError(f"不是合法 UTF-8: {path}: {exc}") from exc
    except OSError as exc:
        # 权限/IO 错误：不能抛栈退出 1——exit 1 在本脚本与演练链路里是「有差异」的
        # 合法判定（upgrade-drill 把 0/1 都当 compare 正常完成），读不了文件不是差异。
        raise AuditInputError(f"无法读取 {path}: {exc}") from exc
    if not isinstance(payload, list):
        raise AuditInputError(f"{path} 顶层必须是 array（审计脚本输出 json_agg 数组）")
    return payload


def main(argv: List[str] | None = None) -> int:
    args = list(sys.argv[1:] if argv is None else argv)
    if len(args) < 3:
        print(
            "Usage: compare-audit.py <type> <baseline.json> <current.json> "
            "[--key table_name] [--ignore FIELD]",
            file=sys.stderr,
        )
        return 2

    audit_type, baseline_file, current_file = args[0], args[1], args[2]
    key_field = "table_name"
    ignore_fields: List[str] = []
    rest = args[3:]
    position = 0
    while position < len(rest):
        flag = rest[position]
        if flag in ("--key", "--ignore") and position + 1 < len(rest):
            if flag == "--key":
                key_field = rest[position + 1]
            else:
                ignore_fields.append(rest[position + 1])
            position += 2
        else:
            print(f"[audit][FAIL] 未知参数: {flag}", file=sys.stderr)
            return 2

    try:
        baseline = _load(baseline_file)
        current = _load(current_file)
    except AuditInputError as exc:
        print(f"[audit][FAIL] 输入无效: {exc}", file=sys.stderr)
        return 2

    # 空对账 = 没有证据（render-report.py no_evidence 同口径），不冒充「0 行一致」PASS
    if not baseline:
        print(
            f"[audit][FAIL] 对账输入为空（{baseline_file}）："
            "空审计不是 0 行一致，是没有证据",
            file=sys.stderr,
        )
        return 2
    if not current:
        print(
            f"[audit][FAIL] 对账输入为空（{current_file}）："
            "空审计不是 0 行一致，是没有证据",
            file=sys.stderr,
        )
        return 2

    try:
        result = compare_lists(baseline, current, key_field, ignore_fields)
    except AuditInputError as exc:
        print(f"[audit][FAIL] 输入无效: {exc}", file=sys.stderr)
        return 2

    try:
        verdict = verdict_of(result, baseline, current, key_field)
    except AuditInputError as exc:
        # 没有可对账字段 = 没有证据（不是有差异）：不得落成 exit 1 的 FAIL，也不得抛栈。
        print(f"[audit][FAIL] 输入无效: {exc}", file=sys.stderr)
        return 2
    print(
        json.dumps(
            {
                "audit_type": audit_type,
                "verdict": verdict,
                "summary": result["summary"],
                "details": {
                    "added": result["added"],
                    "removed": result["removed"],
                    "changed": result["changed"],
                },
            },
            ensure_ascii=False,
            indent=2,
        )
    )
    if verdict != "PASS":
        for entry in result["changed"]:
            for field, (before, after) in entry["diff"].items():
                print(
                    f"[audit][FAIL] {entry['key']}.{field}: {before!r} -> {after!r}",
                    file=sys.stderr,
                )
        for key in result["added"]:
            print(f"[audit][FAIL] 新增 {key}", file=sys.stderr)
        for key in result["removed"]:
            print(f"[audit][FAIL] 缺失 {key}", file=sys.stderr)
    return 0 if verdict == "PASS" else 1


if __name__ == "__main__":
    sys.exit(main())
