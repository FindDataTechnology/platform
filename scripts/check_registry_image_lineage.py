#!/usr/bin/env python3
"""Registry image lineage gate (unify-supply-spine-lineage 1.3).

Three facts must agree, and this script is the only thing that checks them
mechanically:

  1. what the production deployment manifest pins   (fd-infra-deploy/.../registry.yaml)
  2. what the ledger records production running     (docs/registry-lineage.json)
  3. that the pinned commit is reachable in the     (the release repo named in
     RELEASE repo, and that GHA built an image        the ledger — never the fork)
     for it

Fact 3's repository choice is the whole point. On 2026-11-21 a lineage check
run against `~/code/mcp-gateway-registry` concluded "commit not found" for a
tag that was fine — that checkout is the upstream FORK (ADR-0017, independent
lineage), not the release repo. A gate that queries the wrong repository is
worse than no gate: it reports a defect that does not exist.

Usage:
    python3 scripts/check_registry_image_lineage.py [--manifest PATH] [--ledger PATH] [--offline]

`--offline` checks only facts 1 and 2 (no network) — enough for CI on a
machine without repo access; the reachability check is skipped and reported as
SKIPPED rather than silently passing.

Exit codes: 0 all checked facts agree; 1 a disagreement; 2 could not determine.
"""

from __future__ import annotations

import argparse
import json
import re
import subprocess
import sys
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent
DEFAULT_MANIFEST = REPO_ROOT.parent / "fd-infra-deploy" / "mcp-registry" / "prod" / "registry.yaml"
DEFAULT_LEDGER = REPO_ROOT / "docs" / "registry-lineage.json"

TAG_RE = re.compile(r"mcp-registry:(sha-[0-9a-f]{7,40})")


def read_manifest_tag(path: Path) -> str | None:
    """The image line the deployment actually pins."""
    if not path.is_file():
        return None
    match = TAG_RE.search(path.read_text(encoding="utf-8"))
    return match.group(1) if match else None


def read_ledger(path: Path) -> dict:
    return json.loads(path.read_text(encoding="utf-8"))


def gh_json(*args: str) -> object | None:
    try:
        out = subprocess.run(
            ["gh", "api", *args], capture_output=True, text=True, timeout=60, check=False
        )
    except (FileNotFoundError, subprocess.TimeoutExpired):
        return None
    if out.returncode != 0:
        return None
    try:
        return json.loads(out.stdout)
    except json.JSONDecodeError:
        return None


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--manifest", type=Path, default=DEFAULT_MANIFEST)
    ap.add_argument("--ledger", type=Path, default=DEFAULT_LEDGER)
    ap.add_argument("--offline", action="store_true", help="skip the release-repo reachability check")
    args = ap.parse_args()

    failures: list[str] = []
    undetermined: list[str] = []

    manifest_tag = read_manifest_tag(args.manifest)
    if manifest_tag is None:
        failures.append(f"manifest pins no mcp-registry tag: {args.manifest}")

    if not args.ledger.is_file():
        failures.append(f"ledger missing: {args.ledger}")
        ledger = {}
    else:
        ledger = read_ledger(args.ledger)

    registry = (ledger.get("production") or {}).get("registry") or {}
    ledger_tag = registry.get("tag")
    ledger_commit = registry.get("commit")
    release_repo = ledger.get("release_repo")

    if not ledger_tag:
        failures.append("ledger records no production registry tag")
    elif manifest_tag and ledger_tag != manifest_tag:
        failures.append(
            f"manifest pins {manifest_tag} but ledger records {ledger_tag} "
            "(one of the two is stale)"
        )

    if not release_repo:
        failures.append("ledger names no release_repo — the lineage check has no repository to query")

    # Fact 3: the pinned commit must be in the RELEASE repo, and GHA must have
    # built an image for it. Never query the fork.
    if args.offline:
        print(f"SKIPPED  release-repo reachability for {ledger_tag} (--offline)")
    elif manifest_tag and release_repo:
        commit = gh_json(f"repos/{release_repo}/commits/{ledger_commit or manifest_tag}")
        if commit is None:
            failures.append(
                f"{release_repo} has no commit {ledger_commit or manifest_tag} "
                f"(pinned tag {manifest_tag}) — if you queried a fork checkout, that is the bug"
            )
        elif ledger_commit and commit.get("sha") not in (None, ledger_commit):
            failures.append(
                f"ledger commit {ledger_commit} disagrees with {release_repo}'s {commit.get('sha')}"
            )

        runs = gh_json(
            f"repos/{release_repo}/actions/runs?per_page=40",
        )
        if runs is None:
            undetermined.append(f"could not list {release_repo} workflow runs — image build unproven")
        else:
            sha = (commit or {}).get("sha") or ledger_commit or ""
            image_runs = [
                r
                for r in runs.get("workflow_runs", [])
                if r.get("name") == "image" and str(r.get("head_sha", "")).startswith(sha[:12])
            ]
            if not image_runs:
                undetermined.append(
                    f"no 'image' workflow run found for {sha[:12]} in the last 40 runs "
                    "— the tag exists but no GHA build proves the artifact"
                )
            elif not any(r.get("conclusion") == "success" for r in image_runs):
                failures.append(
                    f"image workflow for {sha[:12]} never succeeded "
                    f"(conclusions: {[r.get('conclusion') for r in image_runs]})"
                )

    for line in failures:
        print(f"FAIL     {line}")
    for line in undetermined:
        print(f"UNDETE   {line}")

    if failures:
        return 1
    if undetermined:
        return 2
    print(f"OK       manifest={manifest_tag} ledger={ledger_tag} repo={release_repo}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
