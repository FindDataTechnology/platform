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
    for path in sorted(glob.glob(os.path.join(src, "*/manifest.json"))):
        yield os.path.basename(os.path.dirname(path)), json.load(open(path, encoding="utf-8"))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--packs-dir", required=True)
    ap.add_argument("--ability-source", required=True)
    ap.add_argument("--exclude-pack", action="append", default=[],
                    help="排除的包目录名（能力自身的供给包不该挂自己）")
    ap.add_argument("--out", default=None)
    ap.add_argument("--apply", action="store_true")
    ap.add_argument("--self-ref-range", default="^1", help="写入的版本范围，默认 ^1")
    args = ap.parse_args()

    abilities = [a for a in load_abilities(args.ability_source) if not a["deprecated"]]
    rows, gaps, applied = [], [], []
    for pack_dir, manifest in iter_packs(args.packs_dir):
        if pack_dir in args.exclude_pack:
            continue
        ps = pack_surfaces(manifest)
        hits = [a["id"] for a in abilities if ps and covers(a["surfaces"], ps)]
        uncovered = [] if hits else sorted(ps)
        row = {"pack": manifest.get("name"), "dir": pack_dir,
               "servers": sorted(ps), "covered_by": hits, "uncovered_servers": uncovered,
               "existing_refs": manifest.get("abilityRefs") or []}
        rows.append(row)
        if not hits:
            gaps.append(row)
            continue
        refs = list(manifest.get("abilityRefs") or [])
        wanted = [f"{aid}@{args.self_ref_range}" if aid in [a["id"] for a in abilities] else aid for aid in hits]
        added = [r for r in wanted if not any(str(x).split("@")[0] == r.split("@")[0] for x in refs)]
        if added:
            row["added_refs"] = added
            if args.apply:
                if args.packs_dir.endswith(".json"):
                    raise SystemExit("--apply 只对 pack 目录有效；对 fixture 只做判定")
                refs.extend(added)
                manifest["abilityRefs"] = refs
                target = os.path.join(args.packs_dir, pack_dir, "manifest.json")
                json.dump(manifest, open(target, "w", encoding="utf-8"), ensure_ascii=False, indent=2)
                open(target, "a", encoding="utf-8").write("\n")
                applied.append({"dir": pack_dir, "added": added})

    print(f"pack {len(rows)}｜可挂 {len(rows)-len(gaps)}｜缺口 {len(gaps)}｜写回 {len(applied)}")
    for r in rows:
        mark = "✔" if r["covered_by"] else "✖"
        print(f"  {mark} {r['pack']}｜servers {r['servers']}｜ability {r['covered_by'] or '—'}｜新增 {r.get('added_refs', [])}")
    if gaps:
        print("缺口（需要新能力，不是加引用能解决的）：")
        for g in gaps:
            print(f"  · {g['pack']}｜未覆盖工具面 {g['uncovered_servers']}")
    if args.out:
        json.dump({"packs_dir": args.packs_dir, "ability_source": args.ability_source,
                   "rows": rows, "gaps": [g["dir"] for g in gaps], "applied": applied},
                  open(args.out, "w", encoding="utf-8"), ensure_ascii=False, indent=1)
        print(f"已写 {args.out}")
    return 0

if __name__ == "__main__":
    sys.exit(main())
