#!/usr/bin/env python3
"""pack-memory-scope-runtime — the MEMORY-SCOPE gate for pack/fleet manifests.

Why this file exists next to a full catalog validator
----------------------------------------------------
`fleet-packs/tooling/validate_manifest.py` validates a manifest's whole shape
(name, skills, casting, console…). It knows nothing about the memory axes, and it
must not grow a second copy of them: this repo already carries the one vocabulary
(`lib/pack-memory.js`) that the publish gate, the install path and the read face
share, and a Python re-typing of `fleet / member / person` would be the fourth
implementation of the same words — the drift that made `read.scope: own` mean
three different things in three repos.

So this gate is deliberately thin: it reads manifests, hands every memory
question to that module through `node`, and renders the answer. **No memory rule
is implemented here.** If a check cannot be expressed by a function in
`lib/pack-memory.js`, the check belongs there, not in this file.

What it proves (tasks 1.1 / 4.1 / 4.2 / 5.2 of the change)
----------------------------------------------------------
  · the declaration validates for the pack and for every role;
  · `store.home` RESOLVES to a partition under the token's root — and every
    address form is still refused in this build (probes, not assumptions);
  · a declared axis the runtime cannot apply is reported as `unverified`, never
    as "in force" (the read face's `declared / effective / enforced`);
  · `write.authority` yields the per-role verdict the data plane would return
    (conductor/steward may write shared, the implementation roles may not);
  · with `--profile tide`, the per-role matrix that tasks 4.1 names is checked
    against the manifest's own `agents[]` declarations.

Usage (from the repo root, or from this directory — no path comes from the cwd)
------------------------------------------------------------------------------
  ./openspec/changes/pack-memory-scope-runtime/validate_manifest.py            # the change's fixture
  ./openspec/changes/pack-memory-scope-runtime/validate_manifest.py --profile tide
  ./openspec/changes/pack-memory-scope-runtime/validate_manifest.py --profile tide --discover
  ./openspec/changes/pack-memory-scope-runtime/validate_manifest.py --profile tide ../fleet-packs/tide/tide-coding-roles/manifest.json
  ./openspec/changes/pack-memory-scope-runtime/validate_manifest.py --print-declaration
  ./openspec/changes/pack-memory-scope-runtime/validate_manifest.py --self-test

The repo root is the nearest ancestor of this file that holds `lib/pack-memory.js`
(override with `--repo`), and `--discover` looks in `<repo>/../fleet-packs` (override
with `--tide-root`). Both are derived from `__file__`, never from the cwd: this gate
was once reproducible only from whichever directory the file happened to sit in, and
a gate that answers differently after a move proves nothing about the change.

Exit codes: 0 = every check ran and passed, 1 = at least one FAIL, 2 = the gate
itself could not run (no node, no module, unreadable manifest).
"""

from __future__ import annotations

import argparse
import json
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

HERE = Path(__file__).resolve().parent
MODULE_RELPATH = Path("lib") / "pack-memory.js"
FIXTURE = HERE / "fixtures" / "tide-coding-roles" / "manifest.json"


def find_repo_root(start: Path) -> Path | None:
    """The nearest ancestor of this file that carries `lib/pack-memory.js`.

    Not the cwd, and not this file's own directory: the gate is run from the change
    directory as often as from the repo root, and a `--repo` default that followed
    the caller's shoes made every invocation after the file moved report "does not
    exist". Walking up from `__file__` answers the same way in both places.
    """
    for candidate in (start, *start.parents):
        if (candidate / MODULE_RELPATH).is_file():
            return candidate
    return None


# The roles task 4.1 pins. `tide-proposer` is not named there, so it stays on the
# pack default (`private`) — the proposer drafts a change, it does not decide for
# the fleet. An unknown role is a WARN, not a silent pass: the matrix is meant to
# be edited deliberately.
TIDE_PROFILE = {
    "name": "tide (pack-memory-scope-runtime 4.1)",
    "pack": {"store.home": "member", "read.scope": "own+shared"},
    "roles": {
        "tide-dispatch": "shared",
        "tide-steward": "shared",
        "tide-proposer": "private",
        "tide-implementer": "private",
        "tide-reviewer": "private",
        "tide-verifier": "private",
    },
}

# ── the bridge: every memory judgement happens in lib/pack-memory.js ─────────
#
# Reads one JSON payload on stdin, writes one JSON document on stdout. It is a
# string rather than a file because a second importable JavaScript module in the
# repo root would itself become a second place where the rules could drift; this
# scope lives exactly as long as the gate run.
BRIDGE = r"""
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const payload = JSON.parse(readFileSync(0, "utf8"));
const mod = await import(pathToFileURL(payload.module).href);
const {
  MEMORY_ENFORCEMENT_STATES,
  SCOPE_RUNTIME_SUBKEYS,
  describeMemoryScope,
  resolveStoreHome,
  validateAgentMemory,
  validateMemoryBlock,
} = mod;

const REQUIRED = ["store.home", "read.scope", "write.authority"];
const addressForms = (packId) => [
  `d-${packId}`,
  "u-alice",
  `d/${packId}/agentA`,
  "/var/lib/fd-memory/u-alice",
  "sqlite:///x.db",
];

const out = [];
for (const manifest of payload.manifests) {
  const findings = [];
  const add = (level, code, message) => findings.push({ level, code, message });
  const fail = (code, message) => add("FAIL", code, message);
  const warn = (code, message) => add("WARN", code, message);

  let doc;
  try {
    doc = JSON.parse(manifest.text);
  } catch (error) {
    fail("manifest_json_invalid", `${manifest.path}: ${error.message}`);
    out.push({ path: manifest.path, packId: manifest.packId, findings, roles: [], pack: null });
    continue;
  }

  const packBlock = doc.memory ?? null;
  const agents = Array.isArray(doc.agents) ? doc.agents : [];

  // Silence is legal (D6: undeclared packs keep legacy behaviour) but it must not
  // read as "checked and fine" — nothing is narrowed, and the reader should know
  // that this run proved nothing about the members' memory.
  if (!payload.profile && !packBlock && !agents.some((agent) => agent?.memory || agent?.memory_scope)) {
    warn("memory_not_declared", "no memory block anywhere: this pack keeps legacy behaviour, and no axis is narrowed");
  }

  for (const error of validateMemoryBlock(packBlock, "memory")) fail(error.code, error.error);
  agents.forEach((agent, index) => {
    for (const error of validateAgentMemory(agent?.memory, agent?.memory_scope, `agents[${index}].memory`)) {
      fail(error.code, `${agent?.id ?? `agents[${index}]`}: ${error.error}`);
    }
  });

  const levelsFor = (agent) => [["agent", agent?.memory ?? {}], ["pack", packBlock ?? {}]];
  // `grantPackRw: false` is how the gate drives task 5.2's composition (declared
  // shared, grant narrower). The default is a working grant: the ordinary run asks
  // "would this declaration be honoured", not "is this token authorized".
  const grant = manifest.grantPackRw === false ? { packRw: false } : { packRw: true };
  const faceFor = (agent, identity) =>
    describeMemoryScope({
      levels: levelsFor(agent),
      identity,
      grant,
      enforcedBy: SCOPE_RUNTIME_SUBKEYS,
    });

  const packFace = describeMemoryScope({
    levels: [["pack", packBlock ?? {}]],
    identity: { family: "member", packId: manifest.packId },
    grant,
    enforcedBy: SCOPE_RUNTIME_SUBKEYS,
  });

  // A declared axis this runtime cannot apply must be reported, never rendered as
  // in force. With SCOPE_RUNTIME_SUBKEYS this can only fire if the set and the
  // decision functions drift apart — which is exactly what it is here to catch.
  const audit = (rows, label) => {
    for (const sub of REQUIRED) {
      const row = rows[sub];
      if (row.declared !== null && row.enforced === MEMORY_ENFORCEMENT_STATES.UNVERIFIED) {
        fail("declared_not_applied", `${label}: ${sub} = ${JSON.stringify(row.declared)} is declared but nothing applies it`);
      }
    }
  };
  audit(packFace.rows, "pack");

  // Probes: the boundary has to be live in THIS build, not merely in a test file.
  const probeIdentity = { family: "member", packId: manifest.packId, agentId: "probe-agent" };
  for (const home of addressForms(manifest.packId)) {
    const refused = resolveStoreHome({ home, identity: probeIdentity });
    if (refused.ok || refused.code !== "store_home_addressed") {
      fail("store_home_address_probe", `probe: store.home=${JSON.stringify(home)} must be refused as an address (got ${refused.code ?? "accepted"})`);
    }
  }
  const mismatch = resolveStoreHome({ home: "person", identity: probeIdentity });
  if (mismatch.ok || mismatch.code !== "store_home_family_mismatch") {
    fail("store_home_family_probe", `probe: a member token declaring store.home=person must be refused (got ${mismatch.code ?? "accepted"})`);
  }

  const roles = [];
  for (const agent of agents) {
    const id = typeof agent?.id === "string" && agent.id ? agent.id : null;
    const identity = { family: "member", packId: manifest.packId, agentId: id };
    const face = faceFor(agent, identity);
    const resolved = resolveStoreHome({ home: face.rows["store.home"].effective, identity });
    if (!resolved.ok) {
      fail(resolved.code ?? "store_home_unresolved", `${id ?? "agent"}: store.home=${JSON.stringify(face.rows["store.home"].effective)} does not resolve (${resolved.error})`);
    }
    audit(face.rows, id ?? "agent");
    roles.push({
      id,
      rows: {
        "store.home": face.rows["store.home"],
        "read.scope": face.rows["read.scope"],
        "write.authority": face.rows["write.authority"],
      },
      namespace: resolved.ok ? resolved.namespace : null,
      write: { allowed: face.write.allowed, status: face.write.status, code: face.write.code },
    });
  }

  const profile = payload.profile ? payload.profiles[payload.profile] : null;
  if (profile) {
    if (!packBlock) {
      fail("memory_not_declared", `${profile.name}: the pack declares no memory block, so store.home/read.scope cannot be enforced for its members`);
    }
    for (const [sub, want] of Object.entries(profile.pack)) {
      const [axis, key] = sub.split(".");
      const got = packFace.rows[sub].effective;
      if (got !== want) {
        fail("profile_pack_mismatch", `${profile.name}: memory.${axis}.${key} must resolve to ${JSON.stringify(want)} (got ${JSON.stringify(got)})`);
      }
    }
    for (const agent of agents) {
      const id = agent?.id;
      if (!id) continue;
      const want = profile.roles[id];
      if (want === undefined) {
        warn("profile_role_unknown", `${id}: not in the profile's matrix; add it deliberately instead of inheriting an answer`);
        continue;
      }
      // Both spellings count: `memory_scope` is the legacy shorthand for the same
      // axis, so a role using it has declared, not inherited.
      const declared = agent?.memory?.write?.authority ?? agent?.memory_scope ?? null;
      if (declared !== want) {
        fail("profile_role_authority", `${id}: agents[].memory.write.authority must be literally ${JSON.stringify(want)} (declared ${JSON.stringify(declared)})`);
      }
    }
    for (const [role, want] of Object.entries(profile.roles)) {
      // Only a pack that carries roles can be missing one. A fleet template
      // declares the roster elsewhere (`fleet.members`), so warning there would
      // teach the reader to ignore the warning.
      if (agents.length && !agents.some((agent) => agent?.id === role)) {
        warn("profile_role_missing", `${role} (${want}): the matrix names this role but the manifest has no such agent`);
      }
    }
  }

  out.push({
    path: manifest.path,
    packId: manifest.packId,
    findings,
    pack: packBlock
      ? {
          rows: {
            "store.home": packFace.rows["store.home"],
            "read.scope": packFace.rows["read.scope"],
            "write.authority": packFace.rows["write.authority"],
          },
          namespace: packFace.store ? packFace.store.namespace : null,
        }
      : null,
    roles,
  });
}

process.stdout.write(JSON.stringify({ manifests: out }));
"""


def run_bridge(repo: Path, payload: dict) -> dict:
    node = shutil.which("node")
    if not node:
        raise SystemExit("validate_manifest.py: node not found on PATH (the memory rules live in lib/pack-memory.js)")
    module = repo / MODULE_RELPATH
    if not module.exists():
        raise SystemExit(
            f"validate_manifest.py: {module} does not exist; the repo root was resolved from this script, so pass `--repo <paas checkout>` if the module lives elsewhere"
        )
    proc = subprocess.run(
        [node, "--input-type=module", "-e", BRIDGE],
        input=json.dumps({**payload, "module": str(module)}),
        text=True,
        capture_output=True,
        cwd=str(repo),
    )
    if proc.returncode != 0:
        raise SystemExit(f"validate_manifest.py: the bridge failed\n{proc.stderr.strip()}")
    return json.loads(proc.stdout)


def default_tide_root(repo: Path) -> Path:
    """`--discover` looks next to the REPO, not next to this script: the pack
    checkout (`../fleet-packs`) is a sibling of the paas checkout by construction."""
    return repo.parent / "fleet-packs"


def manifest_paths(args: list[str], tide_root: Path, discover: bool) -> tuple[list[Path], list[str]]:
    """Which manifests to check, and any discovery notes worth printing.

    No argument means THIS change's fixture, not the sibling pack checkout: the gate
    has to answer the same way on a machine that has only this repo, and a default
    that silently points at whatever happens to be checked out next door is a
    default that reports different things on different laptops. `--discover` is
    the explicit way to ask about the real tide tree.
    """
    if args:
        found: list[Path] = []
        for raw in args:
            path = Path(raw)
            if path.is_dir():
                found.extend(sorted(path.glob("*/manifest.json")))
            else:
                found.append(path)
        return found, []
    notes = []
    if discover:
        tide_dir = tide_root / "tide"
        found = sorted(tide_dir.glob("*/manifest.json")) if tide_dir.is_dir() else []
        notes.append(f"--discover: checking {len(found)} manifest(s) under {tide_dir}")
        if not found:
            notes.append(f"--discover: nothing under {tide_dir}; pass --tide-root if the pack checkout is elsewhere")
        return found, notes
    notes.append(f"no manifest given: checking the change's fixture ({FIXTURE.relative_to(HERE)})")
    return [FIXTURE], notes


def render(report: dict, profile: str | None) -> tuple[int, int]:
    fails = 0
    warns = 0
    for manifest in report["manifests"]:
        print(f"\n== {manifest['path']}  (pack id: {manifest['packId']})")
        pack = manifest.get("pack")
        if pack:
            for sub, row in pack["rows"].items():
                print(
                    f"   pack  {sub:<15} declared={show(row['declared'])} effective={show(row['effective'])}"
                    f" enforced={show(row['enforced'])}"
                )
        for role in manifest.get("roles", []):
            where = f"   role  {role['id'] or '<no id>':<18}"
            cells = []
            for sub in ("store.home", "read.scope", "write.authority"):
                row = role["rows"][sub]
                cells.append(f"{sub.split('.')[1]}={show(row['declared'])}->{show(row['effective'])}/{show(row['enforced'])}")
            verdict = f"allowed({role['write']['code']})" if role["write"]["allowed"] else f"403 {role['write']['code']}"
            print(f"{where} {'  '.join(cells)}  shared-write={verdict}  ns={show(role['namespace'])}")
        if not manifest.get("roles"):
            print("   role  (none: this manifest carries no agents, so only the pack block is checked)")
        for finding in manifest["findings"]:
            print(f"   {finding['level']:<4} {finding['code']}: {finding['message']}")
            if finding["level"] == "FAIL":
                fails += 1
            elif finding["level"] == "WARN":
                warns += 1
        if not manifest["findings"]:
            print("   ok   every memory check passed")
    scope = f" (profile: {profile})" if profile else ""
    print(f"\n{len(report['manifests'])} manifest(s){scope}: {fails} fail, {warns} warn")
    return fails, warns


def show(value) -> str:
    return "—" if value is None else str(value)


def self_test(repo: Path) -> int:
    """The gate's own red/green: every arm this change promises, driven through the module."""
    payload = {
        "profile": None,
        "profiles": {},
        "manifests": [
            {
                "path": "self-test/address.json",
                "packId": "self-test",
                "text": json.dumps({"memory": {"store": {"home": "d-self-test"}}}),
            },
            {
                "path": "self-test/role-private.json",
                "packId": "self-test",
                "text": json.dumps(
                    {
                        "memory": {"store": {"home": "member"}, "read": {"scope": "own+shared"}},
                        "agents": [{"id": "tide-implementer", "memory": {"write": {"authority": "private"}}}],
                    }
                ),
            },
            {
                "path": "self-test/grant-narrower.json",
                "packId": "self-test",
                "grantPackRw": False,
                "text": json.dumps({"memory": {"write": {"authority": "shared"}}}),
            },
            {
                "path": "self-test/clean.json",
                "packId": "self-test",
                "text": json.dumps(
                    {
                        "memory": {
                            "store": {"home": "member"},
                            "read": {"scope": "own+shared"},
                            "write": {"authority": "private"},
                        },
                        "agents": [
                            {"id": "tide-dispatch", "memory": {"write": {"authority": "shared"}}},
                            {"id": "tide-implementer", "memory": {"write": {"authority": "private"}}},
                        ],
                    }
                ),
            },
        ],
    }
    report = run_bridge(repo, payload)
    problems = []

    # Defaults are part of the gate, not cosmetics: with the fixture path resolved
    # against the file's own directory twice, every documented invocation exited 2
    # after the gate moved into this change directory. Pin the resolution here so a
    # future move fails the self-test instead of failing the operator.
    if not (repo / MODULE_RELPATH).is_file():
        problems.append(f"the repo root {repo} carries no {MODULE_RELPATH}")
    if not FIXTURE.is_file():
        problems.append(f"the default fixture does not resolve: {FIXTURE}")
    if manifest_paths([], default_tide_root(repo), discover=False)[0] != [FIXTURE]:
        problems.append("no-argument runs no longer default to the change's fixture")
    # A `--discover` that finds nothing must NAME the directory it looked in: the
    # original bug reported "nothing to check" and left the operator to guess which
    # of `openspec/changes/fleet-packs` / `<repo>/../fleet-packs` was meant.
    missing_root = Path(tempfile.gettempdir()) / "pmgate-no-such-tide-root"
    missing = manifest_paths([], missing_root, discover=True)[1]
    if not any(f"nothing under {missing_root / 'tide'}" in note for note in missing):
        problems.append(f"--discover with an empty root does not say where it looked: {missing}")

    by_path = {manifest["path"]: manifest for manifest in report["manifests"]}

    address = by_path["self-test/address.json"]["findings"]
    if [finding["code"] for finding in address if finding["level"] == "FAIL"] != ["store_home_addressed"]:
        problems.append(f"an address-form store.home was not refused cleanly (findings: {address})")

    private = by_path["self-test/role-private.json"]["roles"]
    if not private or private[0]["write"]["allowed"] or private[0]["write"]["code"] != "write_authority_private":
        problems.append("a private role's shared write was not refused with write_authority_private")

    # Task 5.2: declared shared + no pack rw must read declared=shared /
    # effective=none / enforced=denied, and must NOT look in force.
    narrow = by_path["self-test/grant-narrower.json"]
    row = (narrow.get("pack") or {}).get("rows", {}).get("write.authority", {})
    if (row.get("declared"), row.get("effective"), row.get("enforced")) != ("shared", "none", "denied"):
        problems.append(f"declared shared + no pack rw read {row.get('declared')}/{row.get('effective')}/{row.get('enforced')} instead of shared/none/denied")
    narrow_roles = narrow["roles"]
    if narrow_roles and narrow_roles[0]["write"]["code"] != "write_authority_grant_narrower":
        problems.append("the narrow-grant write verdict did not report write_authority_grant_narrower")

    clean = by_path["self-test/clean.json"]
    clean_fails = [finding for finding in clean["findings"] if finding["level"] == "FAIL"]
    if clean_fails:
        problems.append(f"a valid tide-shaped declaration was refused: {clean_fails[0]['code']}")
    verdicts = {role["id"]: role["write"]["allowed"] for role in clean["roles"]}
    if verdicts.get("tide-dispatch") is not True or verdicts.get("tide-implementer") is not False:
        problems.append(f"per-role verdicts came back {verdicts}")

    # The paste the gate hands the operator (`--print-declaration`) must itself pass
    # the gate. Task 4.1 is unblocked by pasting that block into the roles pack, so a
    # block the gate would then refuse is the one failure that wastes the round trip.
    paste = run_bridge(
        repo,
        {
            "profile": "tide",
            "profiles": {"tide": TIDE_PROFILE},
            "manifests": [
                {
                    "path": "self-test/paste-ready.json",
                    "packId": "tide-coding-roles",
                    "text": json.dumps(declaration_manifest()),
                }
            ],
        },
    )["manifests"][0]
    paste_findings = [finding for finding in paste["findings"] if finding["level"] in ("FAIL", "WARN")]
    if paste_findings:
        problems.append(f"--print-declaration does not pass this gate: {paste_findings[0]['code']}: {paste_findings[0]['message']}")
    paste_verdicts = {role["id"]: role["write"]["allowed"] for role in paste["roles"]}
    if paste_verdicts.get("tide-dispatch") is not True or paste_verdicts.get("tide-implementer") is not False:
        problems.append(f"the paste-ready block's per-role verdicts came back {paste_verdicts}")

    for problem in problems:
        print(f"FAIL self-test: {problem}")
    if not problems:
        print("ok   self-test: defaults resolve, address refused, private role refused, declared-shared-without-rw reads none/denied, valid matrix accepted, --print-declaration round-trips green")
    return 0 if not problems else 1


def declaration_block() -> dict:
    """The paste-ready block the tide roles pack needs (tasks 4.1 / 4.2).

    One builder for both `--print-declaration` and the self-test's round trip: the
    printed bytes and the bytes the gate checks must be the same bytes.
    """
    return {
        "memory": {
            "store": {"home": "member"},
            "read": {"scope": "own+shared"},
            "write": {"authority": "private"},
            "process": {"distill": "on"},
        },
        "agents": [
            {"id": role, "memory": {"write": {"authority": authority}}}
            for role, authority in TIDE_PROFILE["roles"].items()
        ],
    }


def declaration_manifest() -> dict:
    """The block as a whole manifest, shaped like the file it would be merged into."""
    return {"name": "tide-coding-roles", "description": "pack-memory-scope-runtime 4.1 declaration", **declaration_block()}


def print_declaration() -> None:
    print("# tasks 4.1 — merge into fleet-packs/tide/tide-coding-roles/manifest.json")
    print("# (pack block on the manifest, the per-role `memory` block inside each agents[] entry)")
    print(json.dumps(declaration_block(), ensure_ascii=False, indent=2))


def main(argv: list[str]) -> int:
    parser = argparse.ArgumentParser(description="memory-scope gate for pack/fleet manifests")
    parser.add_argument("manifests", nargs="*", help="manifest.json files (or pack directories); default: the change's fixture, else the tide tree")
    parser.add_argument("--repo", default=None, help="repo root holding lib/pack-memory.js (default: the nearest ancestor of this script that has it)")
    parser.add_argument("--tide-root", default=None, help="where to look for tide packs with --discover (default: <repo>/../fleet-packs)")
    parser.add_argument("--discover", action="store_true", help="check the tide tree under --tide-root instead of this repo's fixture")
    parser.add_argument("--profile", choices=["tide"], help="apply the per-role matrix this change pins")
    parser.add_argument("--json", action="store_true", help="emit the raw bridge report")
    parser.add_argument("--print-declaration", action="store_true", help="print the declaration the tide roles pack should carry")
    parser.add_argument("--self-test", action="store_true", help="check the gate's own red arms")
    args = parser.parse_args(argv)

    if args.repo:
        repo = Path(args.repo).resolve()
    else:
        found = find_repo_root(HERE)
        if found is None:
            print(
                f"validate_manifest.py: no ancestor of {HERE.parent} carries {MODULE_RELPATH}; pass `--repo <paas checkout>`",
                file=sys.stderr,
            )
            return 2
        repo = found
    tide_root = Path(args.tide_root).resolve() if args.tide_root else default_tide_root(repo)

    if args.print_declaration:
        print_declaration()
        return 0
    if args.self_test:
        return self_test(repo)

    paths, notes = manifest_paths(args.manifests, tide_root, args.discover)
    if not paths:
        print("validate_manifest.py: nothing to check", file=sys.stderr)
        return 2
    # `--json` promises a machine-readable stdout: keep the human notes on stderr so
    # `... --json | jq` does not have to strip a prose line first.
    for note in notes:
        print(note, file=sys.stderr if args.json else sys.stdout)

    manifests = []
    for path in paths:
        if not path.exists():
            print(f"validate_manifest.py: {path} does not exist", file=sys.stderr)
            return 2
        # The parent directory name is the stable pack id: the manifests carry a
        # display name (`潮汐开发六岗岗位包`) and a cast-time packId, and neither is a
        # namespace segment. A namespace built from a display name would be a
        # namespace no lookup could reproduce.
        manifests.append(
            {
                "path": str(path),
                "packId": path.parent.name,
                "text": path.read_text(encoding="utf-8"),
            }
        )

    report = run_bridge(
        repo,
        {
            "manifests": manifests,
            "profile": args.profile,
            "profiles": {"tide": TIDE_PROFILE},
        },
    )
    if args.json:
        print(json.dumps(report, ensure_ascii=False, indent=2))
        return 0 if not any(f["level"] == "FAIL" for m in report["manifests"] for f in m["findings"]) else 1

    fails, _warns = render(report, args.profile)
    return 0 if fails == 0 else 1


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
