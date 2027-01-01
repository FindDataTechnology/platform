#!/usr/bin/env python3
"""从「能力的工具面」反推「方案包该声明哪些 abilityRefs」。

判据只有一条：方案包 `mcpServers` 的每一个 (registryName, allowTools) 都被某个能力的
`mcpServers` 覆盖（同名 server，且能力 tools 是包 tools 的超集；包只写 registryName 视为整面 `*`）。
覆盖得上就建议挂那个能力；覆盖不上就列缺口——不猜、不按包名相近凑。

用法：
  python3 scripts/derive-ability-refs.py --packs-dir ~/finddata/fleet-packs/erp \
    --ability-source https://facet.finddatatech.cloud/api/abilities --out /tmp/refs.json
  python3 scripts/derive-ability-refs.py ... --apply          # 写回各包 manifest.abilityRefs（合并已有）
"""
import argparse, glob, json, os, sys, urllib.request

def fetch_json(url):
    with urllib.request.urlopen(url, timeout=40) as fh:
        return json.load(fh)

def load_abilities(src):
    """返回 [{id, version, surfaces: {registryName: set(tools)}}]；src 可以是 URL 或本地 JSON 文件。"""
    if src.startswith("http"):
        listing = fetch_json(src)
        ids = [a["id"] for a in listing.get("abilities", [])]
        out = []
        for aid in ids:
            try:
                detail = fetch_json(f"{src}/{aid}")["ability"]
            except Exception:
                continue
            out.append(_ability_entry(detail))
        return out
    data = json.load(open(src, encoding="utf-8"))
    items = data.get("abilities") or []
    out = []
    for a in items:
        entry = a if "manifest" in a else {"manifest": a, "id": a.get("id"), "version": a.get("version")}
        out.append(_ability_entry(entry))
    return out

def _ability_entry(detail):
    manifest = detail.get("manifest") or {}
    surfaces = {}
    for s in manifest.get("mcpServers") or []:
        if isinstance(s, str):
            surfaces[s] = None
            continue
        tools = s.get("allowTools") or []
        surfaces[s.get("registryName")] = set(tools) if tools else None  # None = 整面
    return {"id": manifest.get("id") or detail.get("id"),
            "version": manifest.get("version") or detail.get("version"),
            "deprecated": bool(detail.get("deprecated")) or (detail.get("lifecycle") not in (None, "active")),
            "surfaces": surfaces}

def pack_surfaces(manifest):
    """返回 {registryName: 工具集 | None}；None 表示整面（fixture 里 mcpServers 可能只是名字字符串）。"""
    out = {}
    for s in manifest.get("mcpServers") or []:
        if isinstance(s, str):
            out[s] = None
            continue
        tools = s.get("allowTools") or []
        out[s.get("registryName")] = set(tools) if tools else None
    return out

def covers(ability_surface, pack_surface):
    for server, tools in pack_surface.items():
        if server not in ability_surface:
            return False
        if tools is None:            # 包要整面，能力必须有整面
            if ability_surface[server] is not None:
                return False
        elif ability_surface[server] is not None and not tools <= ability_surface[server]:
            return False
    return True

def iter_packs(src):
    """逐个给出 (pack 标识, manifest)。src 可以是 pack 目录，也可以是分层闸 fixture（含 packs 列表）。"""
    if src.endswith(".json"):
        data = json.load(open(src, encoding="utf-8"))
        if isinstance(data, list):
            packs = data
        else:
            packs = data.get("packs") or data.get("rows") or []
        for row in packs:
            manifest = dict(row.get("manifest") or {})
            manifest.setdefault("name", row.get("name"))
            yield row.get("dir") or row.get("id") or row.get("name"), manifest
        return
    seen = set()
    for pattern in ("*/manifest.json", "*/*/manifest.json"):
        for path in sorted(glob.glob(os.path.join(src, pattern))):
            rel = os.path.relpath(os.path.dirname(path), src)
            if rel in seen:
                continue
            seen.add(rel)
            yield rel, json.load(open(path, encoding="utf-8"))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--packs-dir", required=True)
    ap.add_argument("--ability-source", required=True)
    ap.add_argument("--exclude-pack", action="append", default=[],
                    help="排除的包目录名（能力自身的供给包不该挂自己）")
    ap.add_argument("--out", default=None)
    ap.add_argument("--apply", action="store_true")
    ap.add_argument("--self-ref-range", default="^1", help="写入的版本范围，默认 ^1")
    ap.add_argument("--coverage", choices=["pack", "server"], default="pack",
                    help="pack=一个能力必须覆盖整包（默认，ERP 试点的口径）；server=按 server 逐个找覆盖它的能力，"
                         "部分覆盖也写引用并把未覆盖 server 如实列为缺口")
    ap.add_argument("--only-abilities", default="", help="逗号分隔的能力 id 白名单（server 模式下限定候选能力）")
    args = ap.parse_args()

    abilities = [a for a in load_abilities(args.ability_source) if not a["deprecated"]]
    only = {x.strip() for x in args.only_abilities.split(",") if x.strip()}
    if only:
        abilities = [a for a in abilities if a["id"] in only]
    ability_ids = [a["id"] for a in abilities]
    rows, gaps, applied = [], [], []

    def apply_refs(pack_dir, manifest, hits, extra):
        refs = list(manifest.get("abilityRefs") or [])
        wanted = [f"{aid}@{args.self_ref_range}" if aid in ability_ids else aid for aid in hits]
        added = [r for r in wanted if not any(str(x).split("@")[0] == r.split("@")[0] for x in refs)]
        if added:
            extra["added_refs"] = added
            if args.apply:
                if args.packs_dir.endswith(".json"):
                    raise SystemExit("--apply 只对 pack 目录有效；对 fixture 只做判定")
                refs.extend(added)
                manifest["abilityRefs"] = refs
                target = os.path.join(args.packs_dir, pack_dir, "manifest.json")
                json.dump(manifest, open(target, "w", encoding="utf-8"), ensure_ascii=False, indent=2)
                open(target, "a", encoding="utf-8").write("\n")
                applied.append({"dir": pack_dir, "added": added})
        return added

    for pack_dir, manifest in iter_packs(args.packs_dir):
        if pack_dir in args.exclude_pack:
            continue
        ps = pack_surfaces(manifest)
        if args.coverage == "pack":
            hits = [a["id"] for a in abilities if ps and covers(a["surfaces"], ps)]
            uncovered = [] if hits else sorted(ps)
            row = {"pack": manifest.get("name"), "dir": pack_dir,
                   "servers": sorted(ps), "covered_by": hits, "uncovered_servers": uncovered,
                   "existing_refs": manifest.get("abilityRefs") or []}
            rows.append(row)
            if not hits:
                gaps.append(row)
                continue
            apply_refs(pack_dir, manifest, hits, row)
            continue
        # server 模式：每个 server 单独找「同名且工具超集」的能力；整包全覆 / 部分覆盖 分开记。
        per_server, hits, uncovered = {}, [], []
        for server, tools in sorted(ps.items()):
            covers_here = []
            for a in abilities:
                if server not in a["surfaces"]:
                    continue
                surface = a["surfaces"][server]
                if tools is None:
                    if surface is None:
                        covers_here.append(a["id"])
                elif surface is None or tools <= surface:
                    covers_here.append(a["id"])
            per_server[server] = covers_here
            if covers_here:
                if len(covers_here) == 1:
                    hits.append(covers_here[0])
            else:
                uncovered.append(server)
        hits = sorted(set(hits))
        full = not uncovered
        row = {"pack": manifest.get("name"), "dir": pack_dir, "servers": sorted(ps),
               "covered_by": hits, "per_server": per_server, "uncovered_servers": uncovered,
               "coverage": "full" if full else ("partial" if hits else "none"),
               "existing_refs": manifest.get("abilityRefs") or []}
        rows.append(row)
        if not full:
            gaps.append(row)
        if hits:
            apply_refs(pack_dir, manifest, hits, row)

    if args.coverage == "pack":
        print(f"pack {len(rows)}｜可挂 {len(rows)-len(gaps)}｜缺口 {len(gaps)}｜写回 {len(applied)}")
        for r in rows:
            mark = "✔" if r["covered_by"] else "✖"
            print(f"  {mark} {r['pack']}｜servers {r['servers']}｜ability {r['covered_by'] or '—'}｜新增 {r.get('added_refs', [])}")
        if gaps:
            print("缺口（需要新能力，不是加引用能解决的）：")
            for g in gaps:
                print(f"  · {g['pack']}｜未覆盖工具面 {g['uncovered_servers']}")
    else:
        full_n = sum(1 for r in rows if r["coverage"] == "full")
        part_n = sum(1 for r in rows if r["coverage"] == "partial")
        none_n = sum(1 for r in rows if r["coverage"] == "none")
        print(f"pack {len(rows)}｜全覆 {full_n}｜部分 {part_n}｜缺口 {none_n}｜写回 {len(applied)}")
        for r in rows:
            mark = "✔" if r["coverage"] == "full" else ("◐" if r["coverage"] == "partial" else "✖")
            print(f"  {mark} {r['pack']}｜servers {r['servers']}｜未覆盖 {r['uncovered_servers']}｜ability {r['covered_by']}｜新增 {r.get('added_refs', [])}")
    if args.out:
        json.dump({"packs_dir": args.packs_dir, "ability_source": args.ability_source, "coverage": args.coverage,
                   "only_abilities": sorted(only),
                   "rows": rows, "gaps": [g["dir"] for g in gaps], "applied": applied},
                  open(args.out, "w", encoding="utf-8"), ensure_ascii=False, indent=1)
        print(f"已写 {args.out}")
    return 0

if __name__ == "__main__":
    sys.exit(main())
