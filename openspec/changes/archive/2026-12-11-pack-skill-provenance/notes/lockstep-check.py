#!/usr/bin/env python3
"""pack-skill-provenance 1.2 — lockstep check: mirrored rules vs the real validator.

`validate_manifest.py` is a CROSS-REPO artifact
(~/.claude/skills/facet-pack-builder/scripts/validate_manifest.py) that prefers
the real paas validator and falls back to a mirrored rule set when node or the
paas checkout is missing. "Lockstep" means: for the same illegal manifest, both
paths must name the same FIELD.

Run (from the paas worktree that carries this change):

    python3 openspec/changes/pack-skill-provenance/notes/lockstep-check.py
    python3 openspec/changes/pack-skill-provenance/notes/lockstep-check.py --paas /path/to/paas

Exit 0 = every case agrees; 1 = at least one field-naming difference.

Needs python3 on PATH. The mirrored run also needs node for the real validator
(the whole point); it uses --paas explicitly so a stale default clone cannot
silently serve old rules.
"""

from __future__ import annotations

import json
import os
import re
import subprocess
import sys
import tempfile
from pathlib import Path

VALIDATOR = Path(
    os.environ.get("FACET_VALIDATE", "~/.claude/skills/facet-pack-builder/scripts/validate_manifest.py")
).expanduser()
PAAS_DEFAULT = Path(__file__).resolve().parents[4]
SHA = "3f9a2c1d8e7b6a5f4c3d2e1b0a9f8e7d6c5b4a39"


def manifest(skill: dict) -> dict:
    return {
        "name": "p",
        "title": "P",
        "description": "d",
        "version": "1.0.0",
        "skills": [{"name": "s1", "description": "d", "content": "# S\n", **skill}],
    }


VENDOR = {"kind": "vendor", "origin": "https://github.com/x/y", "revision": SHA, "license": "MIT"}

CASES: dict[str, dict] = {
    "ok": manifest({
        "provenance": {**VENDOR, "license_text": "SPDX-License-Identifier: MIT", "license_file": "LICENSE"},
        "files": {"a.py": "# SPDX-License-Identifier: MIT\n", "LICENSE": "SPDX-License-Identifier: MIT\n"},
    }),
    "no_license": manifest({"provenance": {"kind": "vendor", "origin": "https://x/y", "revision": SHA}}),
    "rev_main": manifest({"provenance": {**VENDOR, "revision": "main"}}),
    "rev_short": manifest({"provenance": {**VENDOR, "revision": "a1b2c3d"}}),
    "bad_kind": manifest({"provenance": {**VENDOR, "kind": "remote"}}),
    "inline_origin": manifest({"provenance": {"kind": "inline", "origin": "https://x/y"}}),
    "hdr_mismatch": manifest({
        "provenance": {**VENDOR, "license": "Apache-2.0", "license_text": "Apache License 2.0"},
        "files": {"a.py": "# SPDX-License-Identifier: MIT\n", "LICENSE": "Apache License 2.0\n"},
    }),
    "hdr_stripped": manifest({
        "provenance": {**VENDOR, "license_text": "SPDX-License-Identifier: MIT\nCopyright (c) 2025 obra"},
        "files": {"a.py": "print(1)\n"},
    }),
    "noassertion": manifest({"provenance": {**VENDOR, "license": "NOASSERTION"}}),
    "license_file_missing": manifest({"provenance": {**VENDOR, "license_file": "LICENSE"}}),
    "unknown_key": manifest({"provenance": {**VENDOR, "commit": SHA}}),
}


def run(mode: str, paas: Path, files: list[str]) -> dict[str, list[str]]:
    args = ["--mirror"] if mode == "mirror" else ["--paas", str(paas)]
    cmd = [sys.executable, str(VALIDATOR), "--no-live", *args, *files]
    out = subprocess.run(cmd, capture_output=True, text=True).stdout
    found: dict[str, list[str]] = {}
    current = None
    for line in out.splitlines():
        head = re.match(r"^[✗✓] (\S+) \((.*?)\)", line.strip())
        if head:
            current = head.group(1)
            found.setdefault(current, [])
            continue
        entry = re.match(r"^\s+- (.*?)(?: \[(.*)\])?$", line)
        if entry and current:
            found[current].append(entry.group(2) or "(top-level)")
    return found


def main(argv: list[str]) -> int:
    paas = PAAS_DEFAULT
    if "--paas" in argv:
        paas = Path(argv[argv.index("--paas") + 1]).resolve()
    if not (paas / "lib" / "pack-manifest.js").exists():
        print(f"! {paas} has no lib/pack-manifest.js", file=sys.stderr)
        return 2

    with tempfile.TemporaryDirectory() as tmp:
        paths = []
        for name, body in CASES.items():
            path = Path(tmp) / f"{name}.json"
            path.write_text(json.dumps(body, indent=2), encoding="utf-8")
            paths.append(str(path))
        mirror = run("mirror", paas, paths)
        real = run("real", paas, paths)

        bad = 0
        for path in paths:
            f = Path(path).name
            a, b = mirror.get(f, []), real.get(f, [])
            same = a == b
            bad += 0 if same else 1
            print(f"{'OK  ' if same else 'DIFF'} {f:24} mirror={a} real={b}")
        print()
        print(f"lockstep: {'PASS' if bad == 0 else f'FAIL ({bad} case(s) differ)'}")
        return 0 if bad == 0 else 1


if __name__ == "__main__":
    raise SystemExit(main(sys.argv))
