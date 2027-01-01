#!/usr/bin/env python3
"""把 on-disk pack 目录（fleet-packs 形态）转成分层闸可吃的 fixture。

fleet-packs 的 manifest 没有 badge/team/id 这些注册表字段，但有 agents/board/fleet/mcpServers/skills。
分类只按 pack 自己的结构判，不推测注册表 badge，也不发明 team 字段：
- solution：manifest 里有 agents / board / fleet（说明它是编排型方案）
- ability：没有编排结构，且 skills ≤ 2 且有 mcpServers（单职责工具包）
- bundle：其余（混装）
转出来的每条都带 source 路径，便于回溯到底哪个文件被判了什么。

用法：
  python3 scripts/pack-fixture-from-fleet.py --fleet-dir ~/finddata/fleet-packs/erp --out /tmp/erp.fixture.json
"""

from __future__ import annotations

import argparse
import glob
import json
import os
import subprocess


def skill_names(manifest):
    out = []
    for s in manifest.get("skills") or []:
        if isinstance(s, str):
            out.append(s)
        elif isinstance(s, dict) and (s.get("name") or s.get("id")):
            out.append(str(s.get("name") or s.get("id")))
    return out


def mcp_names(manifest):
    """保留 allowTools：工具面判据要能分辨「整面」和「只给某几件」，降成纯名字会丢掉这个区别。"""
    out = []
    for s in manifest.get("mcpServers") or []:
        if isinstance(s, str):
            out.append(s)
        elif isinstance(s, dict) and s.get("registryName"):
            tools = s.get("allowTools") or []
            out.append({"registryName": str(s["registryName"]), "allowTools": list(tools)} if tools else str(s["registryName"]))
    return out


def ability_refs(manifest):
    raw = manifest.get("abilityRefs")
    if isinstance(raw, str):
        raw = [raw]
    refs = []
    for r in raw or []:
        if isinstance(r, str):
            refs.append(r.strip())
        elif isinstance(r, dict) and r.get("id"):
            rng = str(r.get("range") or "*")
            refs.append(str(r["id"]) if rng == "*" else f"{r['id']}@{rng}")
    return [r for r in refs if r]


def classify(manifest):
    if any(manifest.get(k) for k in ("agents", "board", "fleet")):
        return "solution"
    skills = skill_names(manifest)
    if mcp_names(manifest) and len(skills) <= 2:
        return "ability"
    return "bundle"


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--fleet-dir", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--depth", type=int, default=2)
    ap.add_argument("--source-repo", default=None, help="来源仓库标识（默认取 git remote.origin.url）")
    ap.add_argument("--source-commit", default=None, help="来源提交（默认取该目录 git HEAD）")
    args = ap.parse_args()

    pattern = os.path.join(args.fleet_dir, *(["*"] * (args.depth - 1)), "manifest.json")
    rows = []
    for path in sorted(glob.glob(pattern)):
        try:
            m = json.load(open(path, "r", encoding="utf-8"))
        except Exception as err:  # 坏文件不静默跳过
            rows.append({"name": os.path.relpath(path, args.fleet_dir), "bad_manifest": str(err)})
            continue
        klass = classify(m)
        rows.append({
            "id": m.get("id") or os.path.basename(os.path.dirname(path)),
            "name": str(m.get("name") or os.path.basename(os.path.dirname(path))),
            # 无 badge 时按结构给一个判据用的 badge，保证闸与转换器分类一致
            "badge": m.get("badge") or ("toolkit" if classify(m) == "ability" else None),
            "team": {"state": "present" if klass == "solution" else "undeclared"},
            "manifest": {
                "skills": skill_names(m),
                "mcpServers": mcp_names(m),
                "abilityRefs": ability_refs(m),
            },
            "source": os.path.relpath(path, args.fleet_dir),
        })

    def git(*cmd):
        try:
            return subprocess.run(["git", "-C", args.fleet_dir, *cmd], capture_output=True, text=True, check=True).stdout.strip()
        except Exception:
            return None

    provenance = {
        "source_repo": args.source_repo or git("config", "--get", "remote.origin.url") or args.fleet_dir,
        "source_path": os.path.abspath(args.fleet_dir),
        "source_commit": args.source_commit or git("rev-parse", "HEAD"),
        "generated_by": "scripts/pack-fixture-from-fleet.py",
        "generated_at": __import__("datetime").datetime.now().astimezone().isoformat(timespec="seconds"),
        "depth": args.depth,
    }
    os.makedirs(os.path.dirname(os.path.abspath(args.out)) or ".", exist_ok=True)
    json.dump({"schema": "pack-ability-layering-fixture/1", "provenance": provenance, "packs": rows},
              open(args.out, "w", encoding="utf-8"), ensure_ascii=False, indent=1)
    dist = {}
    for r in rows:
        k = r.get("team", {}).get("state") == "present" and "solution" or ("ability" if r["manifest"]["mcpServers"] and len(r["manifest"]["skills"]) <= 2 else "bundle")
        dist[k] = dist.get(k, 0) + 1
    print(f"pack {len(rows)}｜{dist}｜写出 {args.out}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
