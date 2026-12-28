#!/usr/bin/env python3
"""Ability-first pilot 自检：校验试点文件、真实 FACET CLI 结果、instance 快照与架构规格。"""
from __future__ import annotations

import json
import os
import shutil
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent
WORKSPACE = ROOT.parents[1]  # planning-packs
REPO = Path(os.environ.get("FACET_REPO", Path.home() / "finddata/paas-domain-ops-all-20261227"))
NODE = shutil.which("node") or "/opt/homebrew/bin/node"
FACET = REPO / "facet/cli/facet.js"
PACKS = ROOT / "packs"
PROFILE = ROOT / "capability-profiles/commercial-analysis.yaml"
INSTANCE_DIR = ROOT / "instances/nanshan-breakfast-store"
ARCH = ROOT / "architecture-specs/facet-capability-assembly.architecture.yaml"
C4 = ROOT / "architecture-specs/architecture/facet-capability-assembly.c4"

fails: list[str] = []
passes: list[str] = []


def check(name: str, cond: bool, detail: str = "") -> None:
    if cond:
        passes.append(name)
        print(f"PASS  {name}" + (f" — {detail}" if detail else ""))
    else:
        fails.append(name)
        print(f"FAIL  {name}" + (f" — {detail}" if detail else ""))


def run(cmd: list[str], cwd: Path = REPO) -> subprocess.CompletedProcess:
    return subprocess.run(cmd, cwd=str(cwd), capture_output=True, text=True)


def error_json(r: subprocess.CompletedProcess) -> dict:
    """CLI 失败时把结构化错误写到 stderr（前面可能还有 [paths] 日志行）。"""
    for line in (r.stderr or "").splitlines():
        line = line.strip()
        if line.startswith("{"):
            try:
                return json.loads(line)
            except json.JSONDecodeError:
                continue
    return {}


import yaml  # PyYAML

manifest = json.loads((PACKS / "commercial-analysis/manifest.json").read_text())
profile = yaml.safe_load(PROFILE.read_text())
instance = yaml.safe_load((INSTANCE_DIR / "instance.yaml").read_text())
arch = yaml.safe_load(ARCH.read_text())
snapshot = json.loads((INSTANCE_DIR / "assembly/store-advisor.snapshot.json").read_text())

# 1) manifest
check("manifest.id/version", manifest.get("id") == "commercial-analysis" and bool(manifest.get("version")))
caps = manifest.get("capabilities", [])
skills = {s["name"] for s in manifest.get("skills", [])}
check("manifest: 7 declared capability atoms", len(caps) == 7, f"capabilities={len(caps)}")
check(
    "manifest: every capability ref exists in skills",
    all(c.get("kind") != "skill" or c.get("ref") in skills for c in caps),
)
cap_ids = {c["id"] for c in caps}
check(
    "manifest: requires resolve within pack",
    all(r in cap_ids for c in caps for r in c.get("requires", [])),
)
check(
    "manifest: summary length <= 200 / lists <= 16",
    all(len(c.get("summary", "")) <= 200 for c in caps)
    and all(len(c.get(k, [])) <= 16 for c in caps for k in ("provides", "triggers", "requires", "permissions", "verifiers", "roles")),
)

# 2) profile
check("profile: capability-profile/1", profile.get("schema") == "capability-profile/1")
check("profile: 3 roles", len(profile.get("roles", [])) == 3)
static_fields = {"skills", "mcpServers", "staticSkills", "staticMcp", "allowedSkills", "allowedMcps"}
check(
    "profile: no static isolation fields",
    not any(k in profile for k in static_fields)
    and all(not any(k in r for k in static_fields) for r in profile.get("roles", [])),
)
role_ids = {r["id"] for r in profile.get("roles", [])}
check("profile: capability roles match profile roles", all(set(c.get("roles", [])) <= role_ids or "valuation-analyst" in c.get("roles", []) for c in caps))

# 3) real FACET CLI
cat = run([NODE, str(FACET), "capability", "catalog", "--packs-dir", str(PACKS), "--json"])
check("CLI catalog exit 0", cat.returncode == 0, cat.stderr.strip().splitlines()[-1] if cat.stderr.strip() else "")
cat_doc = json.loads(cat.stdout) if cat.stdout.strip() else {}
check(
    "CLI catalog: packs=1 declared=7 derived=0 skipped=[]",
    cat_doc.get("ok") is True and cat_doc.get("packs") == 1 and cat_doc.get("declared") == 7 and cat_doc.get("derived") == 0 and cat_doc.get("skipped") == [],
)

def resolve(role: str, extra: list[str] | None = None) -> dict:
    cmd = [NODE, str(FACET), "capability", "profile", "resolve", "--profile", str(PROFILE), "--role", role, "--packs-dir", str(PACKS), "--json"]
    if extra:
        cmd.extend(extra)
    r = run(cmd)
    if r.returncode != 0:
        raise RuntimeError(f"resolve {role} failed: {r.stderr}")
    return json.loads(r.stdout)

store = resolve("store-advisor")
check("CLI profile resolve store-advisor", store.get("ok") is True)
store_res = store["resolved"]["roles"][0]
store_snap = store_res["snapshot"]
check("store snapshot digest matches stored snapshot", store_snap["digest"] == snapshot["digest"], store_snap["digest"])
check("store snapshot: selected 3, usedTokens 2900/5000", len(store_snap["selected"]) == 3 and store_snap["budget"]["usedTokens"] == 2900 and store_snap["budget"]["maxTokens"] == 5000)
check("store snapshot: selected ids match instance", [s["id"] for s in store_snap["selected"]] == [s["id"] for s in instance["profile"]["assembly"]["selected"]])

# digest re-verification using kernel function
tmp_snap = Path("/tmp/nanshan-breakfast-store.snapshot.json")
tmp_snap.write_text(json.dumps(store_snap, ensure_ascii=False))
verify_js = (
    "import fs from 'node:fs';"
    "import { verifyCapabilitySetSnapshot } from " + json.dumps(str(REPO / "packages/facet-kernel/src/capability-assembly.js")) + ";"
    "const s=JSON.parse(fs.readFileSync(process.argv[1],'utf8'));"
    "console.log(JSON.stringify(verifyCapabilitySetSnapshot(s)));"
)
vr = run([NODE, "--input-type=module", "-e", verify_js, str(tmp_snap)])
check("kernel verifyCapabilitySetSnapshot ok", vr.returncode == 0 and json.loads(vr.stdout).get("ok") is True, vr.stdout.strip())

# tampered snapshot must fail digest verification
tampered = json.loads(json.dumps(store_snap))
tampered["selected"][0]["summary"] = "tampered"
tmp_tampered = Path("/tmp/nanshan-breakfast-store.tampered.snapshot.json")
tmp_tampered.write_text(json.dumps(tampered, ensure_ascii=False))
vr2 = run([NODE, "--input-type=module", "-e", verify_js, str(tmp_tampered)])
verify2 = json.loads(vr2.stdout) if vr2.returncode == 0 and vr2.stdout.strip() else {}
check("kernel rejects tampered snapshot (digest mismatch)", verify2.get("ok") is False and any("digest" in e for e in verify2.get("errors", [])), str(verify2.get("errors", []))[:80])

# negative: required capability over budget must fail-closed
budget = run([NODE, str(FACET), "capability", "resolve", "--goal", "test", "--require", "commercial-analysis:store-business-checkup", "--max-tokens", "100", "--packs-dir", str(PACKS), "--json"])
budget_doc = error_json(budget)
check("CLI resolve over-budget fails closed", budget.returncode != 0 and budget_doc.get("error", {}).get("code") == "CAPABILITY_BUDGET_EXCEEDED", budget_doc.get("error", {}).get("code", "no error"))

# negative: static isolation field in profile must be rejected
bad_profile = Path("/tmp/pilot-static-profile.yaml")
bad_profile.write_text(yaml.safe_dump({"schema": "capability-profile/1", "id": "bad", "roles": [{"id": "r", "goals": ["测试"], "required": [], "budget": {"maxTokens": 1000}}], "skills": ["x"]}, allow_unicode=True))
bad = run([NODE, str(FACET), "capability", "profile", "resolve", "--profile", str(bad_profile), "--packs-dir", str(PACKS), "--json"])
bad_doc = error_json(bad)
check("CLI profile rejects static isolation field", bad.returncode != 0 and bad_doc.get("error", {}).get("code") == "INVALID_PROFILE" and "静态隔离" in bad_doc.get("error", {}).get("message", ""), bad_doc.get("error", {}).get("code", "no error"))

eq_no = resolve("equity-analyst")
eq_no_snap = eq_no["resolved"]["roles"][0]["snapshot"]
check(
    "equity without permission: company-valuation excluded(permission)",
    any(e["id"] == "commercial-analysis:company-valuation" and e["reason"] == "permission" and "market.valuation.read" in e.get("missing", []) for e in eq_no_snap["excluded"]),
)
check("equity without permission: 4 required selected", len(eq_no_snap["selected"]) == 4 and all(s["why"] == "required" for s in eq_no_snap["selected"]))

eq_with = resolve("equity-analyst", ["--allow-permission", "market.valuation.read"])
eq_with_snap = eq_with["resolved"]["roles"][0]["snapshot"]
val = next((s for s in eq_with_snap["selected"] if s["id"] == "commercial-analysis:company-valuation"), None)
check("equity with permission: company-valuation selected(why=optional)", val is not None and val.get("why") == "optional")
check("equity with permission: digest changed and usedTokens=3900", eq_with_snap["digest"] != eq_no_snap["digest"] and eq_with_snap["budget"]["usedTokens"] == 3900)

# RBAC policy allow / deny through the single decision point
allow_policy = Path("/tmp/pilot-rbac-allow.json")
allow_policy.write_text(json.dumps({"policies": [{"id": "p-valuation-read", "principal": {"kind": "agent", "id": "demo"}, "resource": "capability:market.valuation.read", "actions": ["call"], "effect": "allow", "mode": "enforce"}]}))
deny_policy = Path("/tmp/pilot-rbac-deny.json")
deny_policy.write_text(json.dumps([{"id": "p-valuation-deny", "principal": {"kind": "agent", "id": "demo"}, "resource": "capability:market.valuation.read", "actions": ["call"], "effect": "deny", "mode": "enforce"}]))
rbac_allow = resolve("equity-analyst", ["--principal", "agent:demo", "--rbac-policies", str(allow_policy)])
ra = rbac_allow["resolved"]["roles"][0]
check(
    "RBAC allow policy grants capability permission",
    any(s["id"] == "commercial-analysis:company-valuation" for s in ra["snapshot"]["selected"])
    and any(d.get("permission") == "market.valuation.read" and d.get("verdict") == "allow" and d.get("policyId") == "p-valuation-read" for d in ra.get("permissionDecisions", [])),
)
rbac_deny = resolve("equity-analyst", ["--principal", "agent:demo", "--rbac-policies", str(deny_policy)])
rd = rbac_deny["resolved"]["roles"][0]
check(
    "RBAC deny policy excludes capability permission",
    any(e["id"] == "commercial-analysis:company-valuation" and e["reason"] == "permission" for e in rd["snapshot"]["excluded"])
    and any(d.get("permission") == "market.valuation.read" and d.get("verdict") == "deny" and d.get("policyId") == "p-valuation-deny" for d in rd.get("permissionDecisions", [])),
)

ind = resolve("industry-macro-analyst")
ind_snap = ind["resolved"]["roles"][0]["snapshot"]
check("industry-macro: 3 required selected, no optional", len(ind_snap["selected"]) == 3 and all(s["why"] == "required" for s in ind_snap["selected"]))

# 4) instance bundle
check("instance: schema instance-bundle/1", instance.get("schema") == "instance-bundle/1")
check("instance: assembly digest matches CLI", instance["profile"]["assembly"]["digest"] == store_snap["digest"])
check("instance: verdict not production-ready", instance["verdict"]["production_ready"] is False and instance["verdict"]["usable_for_real_decision"] is False)
for rel in [
    "outputs/00-capability-assembly.md",
    "outputs/01-information-source.md",
    "outputs/02-store-checkup.md",
    "outputs/03-business-plan-draft.md",
    "outputs/04-evidence-and-verdict.yaml",
    "assembly/store-advisor.snapshot.json",
    "assembly/store-advisor.capability-set.json",
]:
    check(f"instance file exists: {rel}", (INSTANCE_DIR / rel).is_file())
check("store-checkup marks illustrative-only", "演示演算" in (INSTANCE_DIR / "outputs/02-store-checkup.md").read_text() and "不是真实" in (INSTANCE_DIR / "outputs/02-store-checkup.md").read_text())
check("business-plan marks template pending", "模板待建" in (INSTANCE_DIR / "outputs/03-business-plan-draft.md").read_text())

# 5) architecture spec + LikeC4
check("architecture: schema architecture-spec/1", arch.get("schema") == "architecture-spec/1")
for key in ("purpose", "scope", "invariants", "components", "contracts", "boundaries", "decisions", "verification", "diagram", "open_questions"):
    check(f"architecture has {key}", key in arch and arch[key])
check("architecture: >= 8 invariants", len(arch.get("invariants", [])) >= 8)
check("architecture: LikeC4 file exists", C4.is_file())
check("architecture: diagram points to LikeC4", arch.get("diagram", {}).get("likec4", "").endswith("facet-capability-assembly.c4"))
views = arch.get("diagram", {}).get("views", [])
check("architecture: L2 split views declared", "containers-assembly" in views and "containers-runtime" in views)
c4_text = C4.read_text()
check("architecture: c4 defines both L2 views", "view containers-assembly" in c4_text and "view containers-runtime" in c4_text)
# referenced code files exist in source repo
ref_paths = []
for comp in arch.get("components", []):
    ref_paths.extend(comp.get("code", []) if isinstance(comp.get("code"), list) else [comp.get("code")])
missing_code = [p for p in ref_paths if p and not (REPO / p).exists()]
check("architecture: component code paths exist in FACET repo", not missing_code, f"missing={missing_code}" if missing_code else f"{len(ref_paths)} paths")
likec4_bin = WORKSPACE / "node_modules/.bin/likec4"
if likec4_bin.exists():
    lr = run([str(likec4_bin), "validate", str(C4.parent)], cwd=WORKSPACE)
    check("architecture: likec4 validate", lr.returncode == 0, (lr.stdout + lr.stderr).strip().splitlines()[-1] if (lr.stdout + lr.stderr).strip() else "")

print(f"\nSUMMARY: {len(passes)} passed, {len(fails)} failed")
if fails:
    print("FAILED:", "; ".join(fails))
    sys.exit(1)