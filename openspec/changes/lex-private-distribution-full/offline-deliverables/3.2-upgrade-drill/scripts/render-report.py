#!/usr/bin/env python3
"""从对账/对比 JSON 渲染 3.2 升级演练报告（含回退验证）。

三类输入，每类五份：
    <kind>_N_baseline.json   N 版基线对账
    <kind>_N1_post.json      升级后对账
    <kind>_diff.json         N vs N+1 对比
    <kind>_rollback.json     回退到 N 后对账
    <kind>_rollback_diff.json N vs 回退后对比

缺文件时如实写 BLOCKED，不填伪数；判定只认 PASS / FAIL，其余字符串记 INVALID。
退出码：0=升级与回退均 PASS；1=任一项 FAIL；2=BLOCKED（缺数据）或报告写不出（输入/IO）；
        3=INVALID（对账文件形状不对）。
"""
from __future__ import annotations

import json
import sys
from pathlib import Path

KINDS = (
    # (kind, 中文名, 计数行 table_name 或 None=全表求和)
    ("corpus", "语料", None),
    ("generated", "生成物(合同)", "contracts"),
    ("config", "配置", None),
)

VALID_VERDICTS = ("PASS", "FAIL")


def load(path: Path):
    """读 JSON；不存在返回 None（= BLOCKED，不是 0）。坏 JSON 由调用方记 INVALID。

    目录 / 非 UTF-8 / 无权限同样返回 INVALID 标记：旧口径在这里抛栈退出 1，
    而 exit 1 在渲染器里是「任一项 FAIL」的判定，坏输入会被渲染成升级失败、
    连报告都写不出来。
    """
    if not path.exists():
        return None
    if path.is_dir():
        return {"__invalid__": f"路径是目录不是文件: {path}"}
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (OSError, UnicodeDecodeError) as exc:
        return {"__invalid__": f"无法读取 {path}: {exc}"}


def normalize_verdict(diff) -> str:
    """对账文件的 verdict 只认精确的 PASS / FAIL，别的值不猜。"""
    if not isinstance(diff, dict):
        return "BLOCKED"
    verdict = diff.get("verdict")
    return verdict if verdict in VALID_VERDICTS else "INVALID"


def row_count(rows, table=None) -> int | None:
    """返回行数；数据缺失/形状不对时返回 None 而不是 0（0 是真实的空表）。

    空对账（`[]`）也不当 0：对账脚本退化成什么都没抓时正是这个输出，
    「10 → 0 行 PASS」是假绿；正确结论是这份对账没有证据（BLOCKED）。
    行形状不对（字符串/列表/非 int row_count）同样返回 None，不抛栈。
    """
    if rows is None or rows == []:
        return None
    if not isinstance(rows, list):
        return None
    # 审计错误会以字符串形式追加进对账数组；过滤掉它们会把「审计中止」渲染成 PASS
    if any(not isinstance(item, dict) for item in rows):
        return None
    if not rows or any(not isinstance(item.get("row_count"), int) or isinstance(item.get("row_count"), bool) for item in rows):
        return None
    # table_name 是行的身份：缺失/空白/非字符串旧口径被 str() 成 "None" 或同 key 覆盖，
    # 重复 table_name 时签名只看最后一行——第一行内容变了也能判「校验和一致」（实测）。
    names = [item.get("table_name") for item in rows]
    if any(not isinstance(name, str) or not name.strip() for name in names):
        return None
    if len(set(names)) != len(names):
        return None
    if table is not None:
        for item in rows:
            if item.get("table_name") == table:
                return item.get("row_count", 0)
        # 指定表的行缺席不是「0 行」，是没抓到该项对账：旧口径 return 0 让
        # 「生成物 contracts 47 → 缺席」渲染成「47 → 0 PASS」（实测）。
        return None
    return sum(item.get("row_count", 0) for item in rows)


def audit_signature(rows, table=None) -> dict | None:
    """对账数据签名：{table_name: (row_count, 校验和)}；形状不认识返回 None。

    用途是**交叉核对 diff 文件**：`<kind>_diff.json` 是被对比脚本写出来的自述判定，
    渲染器旧口径照抄它（`verdict=PASS` 即 PASS）。实测把「10 行 → 4 行、校验和变了」
    的一对审计配上一份 `{"verdict": "PASS"}` 的 diff（换了文件 / 手工写 / 产物错配），
    报告照样渲染「10 → 4 PASS」并 exit 0。design §5 判定标准写的是「行数不变、
    校验和一致」，所以行数/校验和对不上时 diff 的 PASS 不成立。

    校验和缺失/空串同样返回 None：只有行数的对账回答不了「内容有没有变」。
    旧口径把缺席的 `content_checksum` 记成 (row_count, None)，两份都缺时签名相等，
    纯行数对照会被渲染成「校验和一致」PASS（实测 exit 0）。
    """
    if row_count(rows, table) is None:
        return None
    selected = [item for item in rows if table is None or item.get("table_name") == table]
    signature = {}
    for item in selected:
        name = item.get("table_name")
        checksum = item.get("content_checksum", item.get("config_hash"))
        if not isinstance(checksum, str) or not checksum.strip():
            return None
        signature[str(name)] = (item.get("row_count"), checksum)
    return signature


def combine(verdicts: list[str]) -> str:
    """把三类判定收敛成一个：任一 INVALID > FAIL > BLOCKED > PASS。"""
    if any(v == "INVALID" for v in verdicts):
        return "INVALID"
    if any(v == "FAIL" for v in verdicts):
        return "FAIL"
    if any(v == "BLOCKED" for v in verdicts):
        return "BLOCKED"
    return "PASS"


def collect(rdir: Path) -> dict:
    docs = {}
    for kind, _, _ in KINDS:
        for suffix in ("N_baseline", "N1_post", "diff", "rollback", "rollback_diff"):
            name = f"{kind}_{suffix}.json"
            try:
                docs[name] = load(rdir / name)
            except json.JSONDecodeError as exc:
                docs[name] = {"__invalid__": str(exc)}
    return docs


def render(docs: dict, rdir_label: str) -> tuple[list[str], dict]:
    """纯渲染：吃已加载的文档，吐 (markdown 行, 机器判定)。"""
    def invalid(name: str) -> bool:
        value = docs.get(name)
        return isinstance(value, dict) and "__invalid__" in value

    upgrade_verdicts: list[str] = []
    rollback_verdicts: list[str] = []
    missing: list[str] = []
    contradictions: list[str] = []
    core_missing = False
    table_lines: list[str] = []
    rollback_lines: list[str] = []

    for kind, label, table in KINDS:
        base_name = f"{kind}_N_baseline.json"
        post_name = f"{kind}_N1_post.json"
        diff_name = f"{kind}_diff.json"
        rb_name = f"{kind}_rollback.json"
        rb_diff_name = f"{kind}_rollback_diff.json"

        base = docs.get(base_name)
        post = docs.get(post_name)
        diff = docs.get(diff_name)
        rb = docs.get(rb_name)
        rb_diff = docs.get(rb_diff_name)

        # 空对账（[]）不是「0 行」而是「没抓到证据」：沿用「缺文件→BLOCKED」的纪律。
        # 形状不是 list 的对账（把 diff 对象塞进对账槽）同样不是证据。
        def no_evidence(doc) -> bool:
            # 行形状不对（错误字符串 / 缺 row_count）也是没有证据，不是 0 行 PASS
            # 缺校验和（content_checksum/config_hash 缺席或空串）同样没有可比的摘要：
            # design §5 要的是「行数不变、校验和一致」两半，少一半就不是证据。
            return (
                doc is None or doc == [] or not isinstance(doc, list)
                or audit_signature(doc, table) is None
            )

        if no_evidence(post):
            missing.append(post_name)
            core_missing = True
        if no_evidence(base):
            missing.append(base_name)
            core_missing = True

        upgrade_verdict = "INVALID" if invalid(diff_name) else normalize_verdict(diff)
        if upgrade_verdict == "BLOCKED" and diff is None:
            missing.append(diff_name)
        if no_evidence(base) or no_evidence(post):
            upgrade_verdict = "BLOCKED"
        base_sig = audit_signature(base, table)
        post_sig = audit_signature(post, table)
        if base_sig is not None and post_sig is not None and base_sig != post_sig:
            # 对账数据本身说「变了」，与 diff 自述的 PASS 矛盾：以数据为准判 FAIL。
            contradictions.append(
                "{}: 对账数据存在行数/校验和差异，但 {} 自称 PASS".format(kind, diff_name)
            )
            if upgrade_verdict in ("PASS", "BLOCKED"):
                upgrade_verdict = "FAIL"
        upgrade_verdicts.append(upgrade_verdict)

        base_n = row_count(base, table)
        post_n = row_count(post, table)
        table_lines.append(
            "| {} | {} | {} | {} |".format(
                label,
                "BLOCKED" if base_n is None else base_n,
                "BLOCKED" if post_n is None else post_n,
                upgrade_verdict,
            )
        )

        if no_evidence(rb):
            missing.append(rb_name)
        rollback_verdict = "INVALID" if invalid(rb_diff_name) else normalize_verdict(rb_diff)
        if rollback_verdict == "BLOCKED" and rb_diff is None:
            missing.append(rb_diff_name)
        if no_evidence(base) or no_evidence(rb):
            rollback_verdict = "BLOCKED"
        rb_sig = audit_signature(rb, table)
        if base_sig is not None and rb_sig is not None and base_sig != rb_sig:
            contradictions.append(
                "{}: 回退后对账与 N 基线存在行数/校验和差异，但 {} 自称 PASS".format(
                    kind, rb_diff_name
                )
            )
            if rollback_verdict in ("PASS", "BLOCKED"):
                rollback_verdict = "FAIL"
        rollback_verdicts.append(rollback_verdict)

        rb_n = row_count(rb, table)
        rollback_lines.append(
            "| {} | {} | {} | {} |".format(
                label,
                "BLOCKED" if base_n is None else base_n,
                "BLOCKED" if rb_n is None else rb_n,
                rollback_verdict,
            )
        )

    upgrade = combine(upgrade_verdicts)
    rollback = combine(rollback_verdicts)
    # 基线/升级后对账缺任何一份：升级结论不得为 PASS（对比再漂亮也没数据支撑）
    if core_missing:
        upgrade = "BLOCKED"
    # 回退判定还要求升级本身不是 BLOCKED（没升级就谈不上回退）
    if upgrade == "BLOCKED" and rollback == "PASS":
        rollback = "BLOCKED"

    status = "已实演" if not missing else "BLOCKED_ENV（缺 {} 份输入，未实演）".format(len(missing))

    lines = [
        "# 重装式升级演练报告（N → N+1）",
        "",
        f"- 演练目录: `{rdir_label}`",
        f"- 状态: {status}",
        "",
        "## 1. 升级后对账（N+1 版）",
        "| 类别 | N 基线 | N+1 | 判定 |",
        "|---|---|---|---|",
        *table_lines,
        "",
        "## 2. 回退验证（N+1 → N）",
        "| 类别 | N 基线 | 回退后 | 判定 |",
        "|---|---|---|---|",
        *rollback_lines,
        "",
        "## 3. 结论",
        f"- 升级数据完整性: {upgrade}",
        f"- 回退可用性: {rollback}",
    ]
    if missing:
        lines += ["", "缺输入（按 BLOCKED 计，不以 0 代替）:"]
        lines += [f"- `{name}`" for name in sorted(set(missing))]
    if contradictions:
        lines += ["", "对账数据与 diff 自述矛盾（按数据判 FAIL）:"]
        lines += [f"- {item}" for item in contradictions]

    verdict_block = {
        "audit": "3.2-upgrade-drill",
        "upgrade_integrity": upgrade.lower(),
        "rollback_viability": rollback.lower(),
        "missing": sorted(set(missing)),
        "contradictions": contradictions,
    }
    lines += ["", "<!-- gate-verdict: {} -->".format(json.dumps(verdict_block, ensure_ascii=False, sort_keys=True))]
    return lines, verdict_block


def exit_code_of(verdict_block: dict) -> int:
    if verdict_block["upgrade_integrity"] == "invalid" or verdict_block["rollback_viability"] == "invalid":
        return 3
    if verdict_block["upgrade_integrity"] == "fail" or verdict_block["rollback_viability"] == "fail":
        return 1
    if verdict_block["upgrade_integrity"] == "blocked" or verdict_block["rollback_viability"] == "blocked":
        return 2
    return 0


def main(argv: list[str] | None = None) -> int:
    args = list(sys.argv[1:] if argv is None else argv)
    if len(args) < 2:
        print("Usage: render-report.py <report_dir> <out.md>", file=sys.stderr)
        return 1
    rdir = Path(args[0])
    out = Path(args[1])
    docs = collect(rdir)
    lines, verdict_block = render(docs, str(rdir))
    # 报告写不出是输入/IO 错误（exit 2），不是「任一项 FAIL」（exit 1）：旧口径
    # 裸栈落成 exit 1，写不出报告的机器被读成升级数据有差异（实测 IsADirectoryError）。
    try:
        out.parent.mkdir(parents=True, exist_ok=True)
        out.write_text("\n".join(lines) + "\n")
    except OSError as exc:
        print(
            f"[render-report][FAIL] 报告写入失败: {type(exc).__name__}: {exc}",
            file=sys.stderr,
        )
        print(
            "[render-report] 解除: 输出路径须指向可写普通文件（不能是目录，父路径不能是文件）。",
            file=sys.stderr,
        )
        return 2
    print(f"Report rendered: {out}")
    print("upgrade_integrity={} rollback_viability={} missing={}".format(
        verdict_block["upgrade_integrity"],
        verdict_block["rollback_viability"],
        len(verdict_block["missing"]),
    ))
    return exit_code_of(verdict_block)


if __name__ == "__main__":
    sys.exit(main())
