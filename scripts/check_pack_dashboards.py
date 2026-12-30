#!/usr/bin/env python3
"""E14 (upgraded): a pack dashboard must be generated from `dashboard/web/spec.json`.

For every `packs/<id>` that carries a dashboard:
  * a generated board (no `facet:custom-dashboard` marker) MUST have
    `dashboard/web/spec.json` on disk, valid under `workbench-spec/1`
    (`ds workbench check`), and its manifest `dashboards[0].files["web/spec.json"]`
    MUST be byte-identical to the disk file (manifest is the only install channel);
  * its `web/index.html` MUST be a static preview: no `<script>`, no fetch/XHR;
  * a custom board (marked `<!-- facet:custom-dashboard -->`) is reported as legacy
    and does not fail `--strict` (it is explicitly hand-authored, not generated).

Exit code 1 on any violation. `--strict` also fails when a generated board regresses
to the old hand-written HTML shape.
"""
from __future__ import annotations

import argparse
import json
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
PACKS_DIR = ROOT / "packs"
CUSTOM_MARKER = "<!-- facet:custom-dashboard -->"
GENERATED_ID = "pack-overview"
PREVIEW_MARKER = "facet:static-preview"
SCRIPT_TOKENS = ("<script", "fetch(", "XMLHttpRequest")
DS_CLI = ROOT / "packages" / "ds" / "scripts" / "cli.mjs"


def ds_check(spec_path: Path) -> tuple[bool, str]:
    proc = subprocess.run(
        ["node", str(DS_CLI), "workbench", "check", str(spec_path)],
        cwd=str(ROOT),
        capture_output=True,
        text=True,
    )
    return proc.returncode == 0, (proc.stdout + proc.stderr).strip()


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--strict", action="store_true")
    ap.add_argument("--quiet", action="store_true")
    ap.add_argument("--packs-dir", default=str(PACKS_DIR), help="packs root to scan (default: repo packs/)")
    args = ap.parse_args()
    packs_dir = Path(args.packs_dir)

    failures: list[str] = []
    generated = 0
    legacy: list[str] = []
    for manifest_path in sorted(packs_dir.glob("*/manifest.json")):
        pack_id = manifest_path.parent.name
        manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
        dashboards = manifest.get("dashboards") if isinstance(manifest.get("dashboards"), list) else []
        if not dashboards:
            continue
        entry = dashboards[0] if isinstance(dashboards[0], dict) else {}
        files = entry.get("files") if isinstance(entry.get("files"), dict) else {}
        disk_html = manifest_path.parent / "dashboard" / "web" / "index.html"
        disk_spec = manifest_path.parent / "dashboard" / "web" / "spec.json"
        html = files.get("web/index.html", "") if isinstance(files.get("web/index.html"), str) else ""
        # Custom boards (bench 工作台、steward 值班台、词元控制台) are explicitly hand-authored:
        # a generated board is the one with the generator's fixed id `pack-overview`.
        is_custom = entry.get("id") != GENERATED_ID or CUSTOM_MARKER in html or (
            disk_html.exists() and CUSTOM_MARKER in disk_html.read_text(encoding="utf-8")
        )
        if is_custom:
            legacy.append(pack_id)
            continue
        generated += 1
        if not disk_spec.exists():
            failures.append(f"{pack_id}: missing dashboard/web/spec.json")
            continue
        spec_text = disk_spec.read_text(encoding="utf-8")
        embedded = files.get("web/spec.json")
        if not isinstance(embedded, str) or embedded != spec_text:
            failures.append(f"{pack_id}: manifest files['web/spec.json'] differs from disk spec.json")
        try:
            json.loads(spec_text)
        except Exception as exc:  # noqa: BLE001
            failures.append(f"{pack_id}: spec.json is not valid JSON ({exc})")
            continue
        ok, out = ds_check(disk_spec)
        if not ok:
            failures.append(f"{pack_id}: ds workbench check failed: {out[-300:]}")
        preview = disk_html.read_text(encoding="utf-8") if disk_html.exists() else html
        if not preview.strip():
            failures.append(f"{pack_id}: missing preview html")
            continue
        if PREVIEW_MARKER not in preview and args.strict:
            failures.append(f"{pack_id}: index.html is not a static preview (legacy hand-written HTML)")
        for token in SCRIPT_TOKENS:
            if token in preview:
                failures.append(f"{pack_id}: preview html contains {token!r} (must be static preview)")
                break

    if not args.quiet:
        print(f"pack dashboards: generated={generated} spec-backed / custom(legacy)={len(legacy)} {legacy}")
    for f in failures:
        print(f"FAIL {f}")
    if failures:
        print("✗ pack dashboard check failed")
        return 1
    print("✓ pack dashboards: every generated board has a valid spec-backed preview")
    return 0


if __name__ == "__main__":
    sys.exit(main())
