#!/usr/bin/env python3
"""能力×工具面矩阵：哪些 MCP server 已经被能力承接、哪些还没有。

回答一个具体问题——"要把方案包内嵌的工具面撤掉，得先有什么能力"。
输入：注册表的能力目录（逐个取详情，拿 manifest.mcpServers.allowTools）+ pack 目录（拿各包的 mcpServers）。
输出：{json, md}，含 server → 覆盖它的能力（含工具数）、以及"无能力承接的 server 清单 + 使用它的包"。

用法：
  python3 scripts/ability-tool-surface-matrix.py --out-dir docs/ability-portfolio
"""
import argparse, collections, datetime, json, os, urllib.request

FACET = "https://facet.finddatatech.cloud"

def fetch(url):
    with urllib.request.urlopen(url, timeout=45) as fh:
        return json.load(fh)

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--out-dir", default="docs/ability-portfolio")
    ap.add_argument("--packs-fixture", default=None, help="不传则取线上 pack 目录")
    ap.add_argument("--abilities-fixture", default=None, help="不传则逐个取线上能力详情")
    args = ap.parse_args()

    # 能力侧
    if args.abilities_fixture:
        abil = json.load(open(args.abilities_fixture, encoding="utf-8"))["abilities"]
    else:
        ids = [a["id"] for a in fetch(f"{FACET}/api/abilities?pageSize=200")["abilities"]]
        abil = []
        for aid in ids:
            try:
                abil.append(fetch(f"{FACET}/api/abilities/{aid}")["ability"])
            except Exception:
                continue
    ability_surfaces = {}
    for a in abil:
        for s in (a.get("manifest") or {}).get("mcpServers") or []:
            if not isinstance(s, dict):
                continue
            ability_surfaces.setdefault(s.get("registryName"), []).append(
                {"abilityId": a["id"], "version": a.get("version"), "tools": len(s.get("allowTools") or [])})

    # pack 侧
    if args.packs_fixture:
        packs = json.load(open(args.packs_fixture, encoding="utf-8"))["packs"]
    else:
        listed = fetch(f"{FACET}/api/packs?pageSize=200")["packs"]  # 目录只有摘要，工具面要逐个取详情
        packs = []
        for p in listed:
            try:
                detail = fetch(f"{FACET}/api/packs/{p['id']}")
                packs.append(detail.get("pack") or detail)
            except Exception:
                continue
    server_use = collections.defaultdict(list)
    for p in packs:
        for s in (p.get("manifest") or {}).get("mcpServers") or []:
            name = s if isinstance(s, str) else s.get("registryName")
            if name:
                server_use[name].append(p.get("name"))

    rows = []
    for server in sorted(server_use):
        covering = ability_surfaces.get(server, [])
        rows.append({"server": server, "covering_abilities": covering,
                     "pack_count": len(server_use[server]),
                     "packs": sorted(server_use[server])[:8],
                     "status": "covered" if covering else "no-ability"})

    orph = [r for r in rows if r["status"] == "no-ability"]
    summary = {"abilities": len(abil), "packs": len(packs), "servers": len(rows),
               "servers_with_ability": len(rows) - len(orph), "servers_without_ability": len(orph),
               "generated_at": datetime.datetime.now().astimezone().isoformat(timespec="seconds")}
    os.makedirs(args.out_dir, exist_ok=True)
    tag = datetime.date.today().isoformat()
    json.dump({"schema": "ability-tool-surface-matrix/1", "summary": summary, "rows": rows},
              open(f"{args.out_dir}/ability-tool-surface-matrix-{tag}.json", "w", encoding="utf-8"),
              ensure_ascii=False, indent=1)
    lines = ["# 能力 × 工具面矩阵", "",
             f"- 生成：{summary['generated_at']}（能力 {summary['abilities']} / pack {summary['packs']}）",
             f"- MCP server {summary['servers']}：已有能力承接 {summary['servers_with_ability']}，**无能力承接 {summary['servers_without_ability']}**",
             "", "## 无能力承接的 server（撤内嵌工具面前必须先造能力）", ""]
    for r in sorted(orph, key=lambda x: -x["pack_count"]):
        lines.append(f"- `{r['server']}`｜{r['pack_count']} 个包在用｜例：{'、'.join(r['packs'][:3])}")
    lines += ["", "## 已被承接", "", "| server | 承接能力 | 工具数 | 用它的包 |", "| --- | --- | --- | --- |"]
    for r in rows:
        if r["status"] != "covered":
            continue
        caps = "、".join(f"{c['abilityId']}@{c['version']}({c['tools']} 件)" for c in r["covering_abilities"])
        lines.append(f"| `{r['server']}` | {caps} | {r['pack_count']} |")
    open(f"{args.out_dir}/ability-tool-surface-matrix-{tag}.md", "w", encoding="utf-8").write("\n".join(lines) + "\n")
    print(json.dumps(summary, ensure_ascii=False))
    return 0

if __name__ == "__main__":
    raise SystemExit(main())
