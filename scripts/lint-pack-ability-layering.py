#!/usr/bin/env python3
"""Pack → Ability 分层闸（静态）。四条规则，可跑在 CI，也可手动核对。

R1 solution 必须用 uses.abilities 声明能力，不许靠内嵌 skills 顶替
R2 混装包 skill 数超阈值必须带拆分/退役计划
R3 同一个 skill 名不许出现在两个包里（能力只应存在于 Ability 层）
R4 若提供能力目录（--ability-source），solution 声明的 ability 必须能解析

能力目录缺省为"未知"：这时 R4 判 unknown，不判 pass——没有目录就如实说没核对，
不拿"没报错"当通过。

用法：
  python3 scripts/lint-pack-ability-layering.py --self-test
  python3 scripts/lint-pack-ability-layering.py --out-dir docs/evidence
  python3 scripts/lint-pack-ability-layering.py --ability-source <url|file>
"""

from __future__ import annotations

import argparse
import concurrent.futures
import json
import os
import urllib.request
from collections import Counter, defaultdict
from datetime import datetime

FACET = os.environ.get("FACET_READ_BASE", "https://facet.finddatatech.cloud")
BUNDLE_SKILL_LIMIT = 3  # 超过就视为混装，必须有拆分/退役计划


def fetch(url: str):
    req = urllib.request.Request(url, headers={"user-agent": "fd-ability-layering-lint/1"})
    with urllib.request.urlopen(req, timeout=25) as resp:
        return json.load(resp)


def classify(badge, team_state, skills: int) -> str:
    if team_state == "present" or badge == "blueprint":
        return "solution"
    if badge == "toolkit" and skills <= 2:
        return "ability"
    return "bundle"


def load_abilities(source):
    if not source:
        return None, "unknown"
    try:
        doc = fetch(source) if source.startswith("http") else json.load(open(source, "r", encoding="utf-8"))
    except Exception as err:
        return None, f"unknown（能力目录不可读：{err}）"
    items = doc.get("abilities") if isinstance(doc, dict) else doc
    ids = set()
    for it in items or []:
        if isinstance(it, str):
            ids.add(it)
        else:
            for key in ("id", "ability_id", "slug", "name"):
                if it.get(key):
                    ids.add(str(it[key]))
                    break
    return ids, f"{source}（{len(ids)} 条）"


def evaluate(details, abilities, ability_note):
    skill_owner = defaultdict(list)
    rows = []
    for d in details:
        manifest = d.get("manifest") or {}
        skills = [
            str(s if isinstance(s, str) else (s.get("name") or s.get("id") or ""))
            for s in (manifest.get("skills") or [])
        ]
        skills = [s for s in skills if s]
        uses = None
        # 真实字段是 manifest.abilityRefs（pack-manifest 校验器 + 解析内核都认它）；
        # uses.abilities / abilities 只作历史形态兼容，不是新写法
        raw = manifest.get("abilityRefs")
        if raw is None and isinstance(manifest.get("uses"), dict):
            raw = manifest["uses"].get("abilities")
        if raw is None:
            raw = manifest.get("abilities")
        if isinstance(raw, str):
            raw = [raw]
        uses = []
        for r in (raw or []):
            if isinstance(r, str):
                uses.append(r.strip())
            elif isinstance(r, dict) and r.get("id"):
                rid = str(r["id"])
                rng = str(r.get("range") or "*")
                uses.append(rid if rng == "*" else f"{rid}@{rng}")
        uses = [u for u in uses if u]
        for s in skills:
            skill_owner[s].append(str(d.get("name")))
        rows.append({
            "id": d.get("id"),
            "name": d.get("name"),
            "badge": d.get("badge"),
            "klass": classify(d.get("badge"), ((d.get("team") or {}).get("state")), len(skills)),
            "skills": len(skills),
            "uses_abilities": uses,
            "detail_ok": not d.get("_detail_failed"),
        })

    violations = []
    for r in rows:
        if r["klass"] == "solution":
            if not r["uses_abilities"]:
                violations.append({"rule": "R1", "pack": r["name"], "severity": "fail",
                                   "detail": f"solution 没有 abilityRefs 声明（内嵌 {r['skills']} 个 skill）"})
            elif abilities is None:
                violations.append({"rule": "R4", "pack": r["name"], "severity": "unknown",
                                   "detail": f"声明了 {len(r['uses_abilities'])} 个 ability，但没有能力目录可核对"})
            else:
                missing = [a for a in r["uses_abilities"] if a.split("@")[0] not in abilities]
                if missing:
                    violations.append({"rule": "R4", "pack": r["name"], "severity": "fail",
                                       "detail": f"引用未注册 ability：{', '.join(missing[:5])}"})
        if r["klass"] == "bundle" and r["skills"] > BUNDLE_SKILL_LIMIT:
            violations.append({"rule": "R2", "pack": r["name"], "severity": "warn",
                               "detail": f"混装 {r['skills']} 个 skill（阈值 {BUNDLE_SKILL_LIMIT}），需拆分或退役计划"})

    for skill, owners in skill_owner.items():
        if len(owners) > 1:
            violations.append({"rule": "R3", "pack": ", ".join(owners), "severity": "warn",
                               "detail": f"skill '{skill}' 在 {len(owners)} 个包里各存一份，应上收到 Ability 层"})

    summary = {
        "packs": len(rows),
        "class_dist": dict(Counter(r["klass"] for r in rows)),
        "ability_source": ability_note,
        "violations": dict(Counter(v["rule"] for v in violations)),
        "fail": sum(1 for v in violations if v["severity"] == "fail"),
        "warn": sum(1 for v in violations if v["severity"] == "warn"),
        "unknown": sum(1 for v in violations if v["severity"] == "unknown"),
    }
    return summary, violations, rows


def verdict_exit_code(*, expect_mode: bool, expect_bad: list, ratchet_fail: int,
                      baseline_mode: bool, fail_count: int) -> int:
    """闸的退出码裁决（纯函数，便于自检）。

    expect_mode：给了 --expect-clean，只对被点名的 pack 裁决，域内其他包的历史欠账不构成本次失败；
    baseline_mode：给了 --baseline，历史欠账不阻断，只看增量；
    否则：有任何 fail 级违规即非零退出。
    """
    if expect_mode and expect_bad:
        return 1
    if ratchet_fail:
        return 1
    if expect_mode or baseline_mode:
        return 0
    return 1 if fail_count else 0


def ratchet_growth(current: dict, base_counts: dict) -> dict:
    """相对基线的增量（只算正向增长，即新增违规）。"""
    growth = {}
    for rule in set(base_counts) | set(current):
        delta = int(current.get(rule, 0)) - int(base_counts.get(rule, 0))
        if delta > 0:
            growth[rule] = delta
    return growth


def self_test() -> int:
    """离线自检：四条规则各造一个必触发 / 必不触发的样本。"""
    ok_team = {"name": "ok-team", "badge": "blueprint", "team": {"state": "present"},
               "manifest": {"skills": [], "uses": {"abilities": ["ab-core"]}}}
    bad_team = {"name": "bad-team", "badge": "blueprint", "team": {"state": "present"},
                "manifest": {"skills": ["s-a", "s-b"]}}
    bundle = {"name": "bundle-pack", "badge": "assistant",
              "manifest": {"skills": ["s-x1", "s-x2", "s-x3", "s-x4"]}}
    dup1 = {"name": "dup-1", "badge": "toolkit", "manifest": {"skills": ["shared-skill"]}}
    dup2 = {"name": "dup-2", "badge": "toolkit", "manifest": {"skills": ["shared-skill"]}}
    ghost = {"name": "dangling", "badge": "blueprint", "team": {"state": "present"},
             "manifest": {"skills": [], "uses": {"abilities": ["ab-ghost"]}}}

    refs_team = {"name": "refs-team", "badge": "blueprint", "team": {"state": "present"},
                 "manifest": {"skills": [], "abilityRefs": ["ab-core", {"id": "ab-ledger", "range": "^1"}]}}
    cases = [
        ("合规 solution 零违规", [ok_team], {"ab-core"}, set(), True),
        ("用真实字段 abilityRefs 的 solution 零违规", [refs_team], {"ab-core", "ab-ledger"}, set(), True),
        ("solution 内嵌 skills 报 R1", [bad_team], {"ab-core"}, {"R1"}, False),
        ("混装超阈值报 R2", [bundle], None, {"R2"}, False),
        ("重复 skill 报 R3", [dup1, dup2], None, {"R3"}, False),
        ("悬空引用报 R4", [ghost], {"ab-core"}, {"R4"}, False),
        ("无目录时 R4 判 unknown", [ok_team], None, {"R4"}, False),
    ]
    failures = []
    for name, packs, abil, expect, must_be_clean in cases:
        summary, violations, _ = evaluate(packs, abil, "self-test")
        hit = {v["rule"] for v in violations}
        if must_be_clean and (hit or summary["fail"] or summary["warn"] or summary["unknown"]):
            failures.append(f"{name}: 期望零违规，实际 {sorted(hit) or '有定级'} ")
        if not must_be_clean and not (expect & hit):
            failures.append(f"{name}: 期望命中 {sorted(expect)}，实际 {sorted(hit) or '无'}")

    # 棘轮：基线内不拦，新增即拦，减少不算违规
    if ratchet_growth({"R1": 1}, {"R1": 1}):
        failures.append("棘轮：与基线持平时不该拦")
    if not ratchet_growth({"R1": 2}, {"R1": 1}):
        failures.append("棘轮：增量必须拦")
    if ratchet_growth({"R1": 0}, {"R1": 5}):
        failures.append("棘轮：减少不该拦")

    # 退出码裁决：--expect-clean 只对被点名的 pack 负责（域内其他包欠账不算本次失败）
    if verdict_exit_code(expect_mode=True, expect_bad=[], ratchet_fail=0, baseline_mode=False, fail_count=17) != 0:
        failures.append("退出码：expect-clean 零违规必须 0，即使域内还有别的包 fail")
    if verdict_exit_code(expect_mode=True, expect_bad=["x"], ratchet_fail=0, baseline_mode=False, fail_count=0) != 1:
        failures.append("退出码：expect-clean 命中违规必须非零")
    if verdict_exit_code(expect_mode=False, expect_bad=[], ratchet_fail=0, baseline_mode=False, fail_count=3) != 1:
        failures.append("退出码：默认模式有 fail 必须非零")
    if verdict_exit_code(expect_mode=False, expect_bad=[], ratchet_fail=0, baseline_mode=True, fail_count=3) != 0:
        failures.append("退出码：棘轮模式不该被历史欠账阻断")
    if verdict_exit_code(expect_mode=True, expect_bad=[], ratchet_fail=1, baseline_mode=True, fail_count=0) != 1:
        failures.append("退出码：棘轮增量必须阻断（即使 expect-clean 绿）")

    if failures:
        print(json.dumps({"self_test": "fail", "cases": len(cases), "failures": failures}, ensure_ascii=False, indent=1))
        return 1
    print(json.dumps({"self_test": "pass", "cases": len(cases), "verdict_cases": 5, "bundle_limit": BUNDLE_SKILL_LIMIT}, ensure_ascii=False))
    return 0


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--out-dir", default=None)
    ap.add_argument("--ability-source", default=None)
    ap.add_argument("--packs-fixture", default=None, help="离线 pack 详情 JSON（列表）")
    ap.add_argument("--baseline", default=None, help="基线 JSON：只拦超出基线的增量违规（棘轮）")
    ap.add_argument("--write-baseline", default=None, help="把当前计数写成基线 JSON")
    ap.add_argument("--expect-clean", action="append", default=None,
                    help="指定某个 pack 必须零违规（按域迁移完成判据用），可重复")
    ap.add_argument("--self-test", action="store_true")
    ap.add_argument("--json", action="store_true")
    args = ap.parse_args()

    if args.self_test:
        return self_test()

    if args.packs_fixture:
        details = json.load(open(args.packs_fixture, "r", encoding="utf-8"))
        if isinstance(details, dict):
            details = details.get("packs") or details.get("rows") or []
    else:
        packs = fetch(f"{FACET}/api/packs?pageSize=200").get("packs", [])

        def detail(p):
            try:
                return fetch(f"{FACET}/api/packs/{p['id']}")
            except Exception:
                return {**p, "_detail_failed": True}

        with concurrent.futures.ThreadPoolExecutor(max_workers=8) as pool:
            details = list(pool.map(detail, packs))

    abilities, ability_note = load_abilities(args.ability_source)
    summary, violations, rows = evaluate(details, abilities, ability_note)
    summary["generated_at"] = datetime.now().astimezone().isoformat(timespec="seconds")
    payload = {"summary": summary, "violations": violations, "packs": rows}

    if args.json:
        print(json.dumps(payload, ensure_ascii=False, indent=1))
    else:
        print(f"pack {summary['packs']}｜分类 {summary['class_dist']}")
        print(f"能力目录：{summary['ability_source']}")
        print(f"违规 {summary['violations']}｜fail {summary['fail']} / warn {summary['warn']} / unknown {summary['unknown']}")

    if args.write_baseline:
        os.makedirs(os.path.dirname(args.write_baseline) or ".", exist_ok=True)
        with open(args.write_baseline, "w", encoding="utf-8") as fh:
            json.dump({"change": "ability-pack-layering-gate", "generated_at": summary["generated_at"],
                       "class_dist": summary["class_dist"], "counts": summary["violations"],
                       "note": "棘轮基线：只允许减少，不允许新增同类违规"}, fh, ensure_ascii=False, indent=1)
        print(f"已写基线 {args.write_baseline}")

    ratchet_fail = 0
    if args.baseline:
        base = json.load(open(args.baseline, "r", encoding="utf-8"))
        base_counts = base.get("counts") or {}
        grown = ratchet_growth(summary["violations"], base_counts)
        print(f"棘轮基线 {args.baseline}｜基线 {base_counts}｜增量 {grown or '无'}")
        ratchet_fail = sum(grown.values())

    if args.out_dir:
        os.makedirs(args.out_dir, exist_ok=True)
        today = datetime.now().date().isoformat()
        with open(os.path.join(args.out_dir, f"ability-layering-lint-{today}.json"), "w", encoding="utf-8") as fh:
            json.dump(payload, fh, ensure_ascii=False, indent=1)
        with open(os.path.join(args.out_dir, f"ability-layering-lint-{today}.md"), "w", encoding="utf-8") as fh:
            fh.write(render(payload))
        print(f"已写 {args.out_dir}/ability-layering-lint-{today}.md")

    if args.expect_clean:
        bad = []
        for want in args.expect_clean:
            hit = [v for v in violations if want in str(v.get("pack") or "")]
            print(f"--expect-clean {want}：{'零违规' if not hit else f'{len(hit)} 条违规 {[v["rule"] for v in hit]}'}")
            if hit:
                bad.append(want)
        if bad:
            return 1

    if ratchet_fail:
        return 1
    if args.baseline:
        return 0
    if args.expect_clean:
        # 只对 --expect-clean 指定的 pack 裁决：域内其他包的历史欠账不构成本次失败，
        # 否则「一个包迁移到位」永远无法单独转绿。
        return 0
    return 1 if summary["fail"] > 0 else 0


def render(payload: dict) -> str:
    s = payload["summary"]
    lines = [
        "# Pack → Ability 分层闸（静态）",
        "",
        f"- 生成时间：{s['generated_at']}",
        f"- pack 数：{s['packs']}｜分类：`{s['class_dist']}`",
        f"- 能力目录：{s['ability_source']}",
        f"- 违规：**{s['violations']}**（fail {s['fail']} / warn {s['warn']} / unknown {s['unknown']}）",
        "",
        "| 规则 | 含义 |",
        "|---|---|",
        "| R1 | solution 必须在 `abilityRefs` 里声明能力引用，不许用内嵌 skills 顶替 |",
        "| R2 | 混装包 skill 超阈值必须带拆分/退役计划 |",
        "| R3 | 同一 skill 名不许出现两个包（能力应只在 Ability 层） |",
        "| R4 | 声明的 ability 必须能在能力目录解析 |",
        "",
        "## 违规明细",
        "",
        "| 规则 | 严重度 | pack | 说明 |",
        "|---|---|---|---|",
    ]
    for v in payload["violations"]:
        lines.append(f"| {v['rule']} | {v['severity']} | {v['pack']} | {v['detail']} |")
    return "\n".join(lines) + "\n"


if __name__ == "__main__":
    raise SystemExit(main())
