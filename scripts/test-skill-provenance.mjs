#!/usr/bin/env node
// pack-skill-provenance: skills[].provenance shape + publish preflight +
// read face + the inline/vendor regression (same bytes, same tool face).
//   node --test scripts/test-skill-provenance.mjs
import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtempSync, readFileSync, rmSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  validatePackManifest,
  preflightSkillProvenance,
  skillProvenanceView,
  packSkillProvenanceViews,
  effectiveMcpTools,
} from "../lib/pack-manifest.js";
import { planSkillAuxFiles, AUX_SKIP_REASONS, isTextFilePath } from "../lib/skill-files.js";
import { writeSkillTree } from "../skill-materialize.js";

const SHA = "3f9a2c1d8e7b6a5f4c3d2e1b0a9f8e7d6c5b4a39"; // full 40-hex, the only commit form accepted
const vendorOK = { kind: "vendor", origin: "https://github.com/x/y", revision: SHA, license: "MIT" };

function manifest(skill) {
  return { name: "p", title: "P", description: "d", version: "1.0.0", skills: [{ name: "s1", description: "d", content: "# S\n", ...skill }] };
}
const codes = (errs) => errs.map((e) => e.code).filter(Boolean);

// ── 1.1 / 2.1 manifest + preflight ─────────────────────────────────────────
test("absent provenance = inline, valid", () => {
  assert.deepEqual(validatePackManifest(manifest({})), []);
});

test("valid vendor passes (full 40-hex commit)", () => {
  assert.deepEqual(validatePackManifest(manifest({ provenance: vendorOK })), []);
});

test("vendor missing license is red, names the skill+field", () => {
  const errs = validatePackManifest(manifest({ provenance: { kind: "vendor", origin: "https://x/y", revision: SHA } }));
  const hit = errs.find((e) => /license/.test(e.error));
  assert.ok(hit, JSON.stringify(errs));
  assert.match(hit.error, /s1/);
  assert.equal(hit.entry, "skills[0].provenance.license");
});

test("revision=main (moving branch) is red", () => {
  const errs = validatePackManifest(manifest({ provenance: { ...vendorOK, revision: "main" } }));
  assert.deepEqual(codes(errs), ["skill_provenance_revision_moving"]);
  assert.match(errs[0].error, /immutable commit or signed tag/);
});

test("abbreviated commit is red — 'a1b2c3d' is not a pinned revision", () => {
  const errs = validatePackManifest(manifest({ provenance: { ...vendorOK, revision: "a1b2c3d" } }));
  assert.deepEqual(codes(errs), ["skill_provenance_revision_short"]);
  assert.equal(errs[0].entry, "skills[0].provenance.revision");
});

test("version-shaped signed tag is accepted", () => {
  assert.deepEqual(validatePackManifest(manifest({ provenance: { ...vendorOK, revision: "v1.4.2" } })), []);
});

test("bad kind is red", () => {
  const errs = validatePackManifest(manifest({ provenance: { ...vendorOK, kind: "remote" } }));
  assert.deepEqual(codes(errs), ["skill_provenance_kind_invalid"]);
  assert.equal(errs[0].entry, "skills[0].provenance.kind");
});

test("unknown provenance key is red rather than ignored", () => {
  const errs = validatePackManifest(manifest({ provenance: { ...vendorOK, commit: SHA } }));
  assert.deepEqual(codes(errs), ["skill_provenance_key_unknown"]);
  assert.equal(errs[0].entry, "skills[0].provenance.commit");
});

test("kind=inline carrying origin is self-contradictory, red", () => {
  const errs = validatePackManifest(manifest({ provenance: { kind: "inline", origin: "https://x/y" } }));
  assert.deepEqual(codes(errs), ["skill_provenance_inline_has_upstream"]);
});

test("provenance without kind defaults to inline (D1)", () => {
  assert.deepEqual(validatePackManifest(manifest({ provenance: {} })), []);
});

test("external needs no repeated provenance — the install record owns it", () => {
  assert.deepEqual(validatePackManifest(manifest({ provenance: { kind: "external" } })), []);
  // …but a shape that IS declared must still be sane.
  const errs = validatePackManifest(manifest({ provenance: { kind: "external", revision: "HEAD" } }));
  assert.deepEqual(codes(errs), ["skill_provenance_revision_moving"]);
});

test("NOASSERTION needs license_text or license_file (D3)", () => {
  const bad = validatePackManifest(manifest({ provenance: { ...vendorOK, license: "NOASSERTION" } }));
  assert.deepEqual(codes(bad), ["skill_provenance_license_text_missing"]);
  const ok = validatePackManifest(manifest({
    provenance: { ...vendorOK, license: "NOASSERTION", license_text: "Upstream grants no explicit license; see NOTICE." },
    files: { NOTICE: "Upstream grants no explicit license; see NOTICE.\n" },
  }));
  assert.deepEqual(ok, []);
});

test("license_file must name a file the skill actually ships", () => {
  const errs = validatePackManifest(manifest({ provenance: { ...vendorOK, license_file: "LICENSE" } }));
  assert.deepEqual(codes(errs), ["skill_provenance_license_file_missing"]);
  const ok = validatePackManifest(manifest({ provenance: { ...vendorOK, license_file: "LICENSE" }, files: { LICENSE: "MIT License\n\nCopyright (c) 2025 obra\n" } }));
  assert.deepEqual(ok, []);
});

test("preflight: vendor without origin fails; inline free", () => {
  const bad = preflightSkillProvenance({ skills: [{ name: "v", provenance: { kind: "vendor", revision: SHA, license: "MIT" } }] });
  assert.ok(bad.length > 0 && /origin/.test(bad[0].error));
  const inline = preflightSkillProvenance({ skills: [{ name: "i" }] });
  assert.deepEqual(inline, []);
});

// ── 2.2 license headers ────────────────────────────────────────────────────
test("header preserved as-is passes", () => {
  const m = manifest({
    provenance: { ...vendorOK, license_text: "SPDX-License-Identifier: MIT\nCopyright (c) 2025 obra" },
    files: { "scripts/run.py": "# SPDX-License-Identifier: MIT\nprint(1)\n", LICENSE: "SPDX-License-Identifier: MIT\nCopyright (c) 2025 obra\n" },
  });
  const errs = validatePackManifest({ ...m, skills: [{ ...m.skills[0], provenance: { ...m.skills[0].provenance, license_file: "LICENSE" } }] });
  assert.deepEqual(errs, []);
});

test("header disagreeing with the declared license names the file", () => {
  const errs = validatePackManifest(manifest({
    provenance: { ...vendorOK, license: "Apache-2.0", license_text: "Apache License 2.0" },
    files: { "scripts/run.py": "# SPDX-License-Identifier: MIT\nprint(1)\n", LICENSE: "Apache License 2.0\n" },
  }));
  const hit = errs.find((e) => e.code === "skill_provenance_header_mismatch");
  assert.ok(hit, JSON.stringify(errs));
  assert.equal(hit.entry, "skills[0].files['scripts/run.py']");
  assert.match(hit.error, /SPDX 'MIT'.*'Apache-2.0'/);
});

test("stripped header (declared but no file carries it) is red", () => {
  const errs = validatePackManifest(manifest({
    provenance: { ...vendorOK, license_text: "SPDX-License-Identifier: MIT\nCopyright (c) 2025 obra" },
    files: { "scripts/run.py": "print(1)\n" },
  }));
  assert.deepEqual(codes(errs), ["skill_provenance_header_stripped"]);
  assert.equal(errs[0].entry, "skills[0].files");
});

test("inline skills are never header-checked (no upstream to compare)", () => {
  const errs = validatePackManifest(manifest({ files: { "scripts/run.py": "# SPDX-License-Identifier: MIT\nprint(1)\n" } }));
  assert.deepEqual(errs, []);
});

// ── 3.1 read face ──────────────────────────────────────────────────────────
test("read face: vendor carries kind/origin/revision/license", () => {
  const view = skillProvenanceView({ name: "v", provenance: vendorOK });
  assert.deepEqual(view, { kind: "vendor", origin: "https://github.com/x/y", revision: SHA, license: "MIT", licenseDisclosed: true });
});

test("read face: inline is marked kind=inline and carries no origin key", () => {
  const view = skillProvenanceView({ name: "i" });
  assert.deepEqual(view, { kind: "inline" });
  assert.equal(Object.hasOwn(view, "origin"), false);
  assert.equal(Object.hasOwn(view, "license"), false);
});

test("read face: NOASSERTION is marked undisclosed, not blank", () => {
  const view = skillProvenanceView({ name: "x", provenance: { ...vendorOK, license: "NOASSERTION", license_text: "none" } });
  assert.equal(view.license, "NOASSERTION");
  assert.equal(view.licenseDisclosed, false);
});

test("read face: pack projection keeps declaration order and names", () => {
  assert.deepEqual(packSkillProvenanceViews({ skills: [{ name: "a", provenance: vendorOK }, { name: "b" }] }), [
    { name: "a", kind: "vendor", origin: "https://github.com/x/y", revision: SHA, license: "MIT", licenseDisclosed: true },
    { name: "b", kind: "inline" },
  ]);
});

// ── 3.2 inline vs vendor: same bytes, same tool face ────────────────────────
test("regression: inline and vendor twins have identical tool faces", () => {
  const mcp = [{ registryName: "docs", allowTools: ["search", "read"] }];
  const agent = { id: "a", resources: { mcpServers: ["docs"], mcpTools: { docs: ["read", "search"] } } };
  const base = { mcpServers: mcp, agents: [agent] };
  const inlinePack = { ...base, skills: [{ name: "s", description: "d", content: "# S\n" }] };
  const vendorPack = { ...base, skills: [{ name: "s", description: "d", content: "# S\n", provenance: vendorOK }] };
  assert.deepEqual(effectiveMcpTools(inlinePack, agent), effectiveMcpTools(vendorPack, agent));
  assert.deepEqual(skillProvenanceView(inlinePack.skills[0]).kind, "inline");
  assert.deepEqual(skillProvenanceView(vendorPack.skills[0]).kind, "vendor");
});

test("regression: both twins materialize to byte-identical SKILL.md (real disk)", () => {
  const root = mkdtempSync(join(tmpdir(), "provenance-"));
  try {
    const a = join(root, "inline");
    const b = join(root, "vendor");
    mkdirSync(a, { recursive: true });
    mkdirSync(b, { recursive: true });
    const body = "# S\n\nSame body.\n";
    writeSkillTree(a, { name: "s", description: "d", content: body });
    writeSkillTree(b, { name: "s", description: "d", content: body, provenance: vendorOK });
    assert.equal(readFileSync(join(a, "SKILL.md"), "utf8"), readFileSync(join(b, "SKILL.md"), "utf8"));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// ── 2.2 / D4 materialization: the license file must land, bytes verbatim ───
test("LICENSE is a text file the platform stores (was skipped before)", () => {
  assert.equal(isTextFilePath("LICENSE"), true);
  assert.equal(isTextFilePath("NOTICE"), true);
  assert.equal(isTextFilePath("licence"), true);
});

test("plan: a vendored LICENSE/script pair is written, an escape is skipped", () => {
  const plan = planSkillAuxFiles({
    "scripts/run.py": "# SPDX-License-Identifier: MIT\n",
    LICENSE: "MIT License\n",
    "../escape.sh": "echo hi\n",
    "SKILL.md": "clobber\n",
    "logo.png": "\x89PNG",
  });
  assert.deepEqual(plan.write.map((w) => w.path), ["scripts/run.py", "LICENSE"]);
  assert.deepEqual(plan.skipped.map((s) => [s.path, s.reason]), [
    ["../escape.sh", AUX_SKIP_REASONS.UNSAFE_PATH],
    ["SKILL.md", AUX_SKIP_REASONS.SKILL_MD],
    ["logo.png", AUX_SKIP_REASONS.NON_TEXT],
  ]);
});

test("materialize keeps the SPDX header and the LICENSE bytes verbatim (real disk)", () => {
  const dir = mkdtempSync(join(tmpdir(), "license-"));
  try {
    const script = "#!/usr/bin/env bash\n# SPDX-License-Identifier: MIT\nset -e\necho hi\n";
    const license = "MIT License\n\nCopyright (c) 2025 obra\n";
    writeSkillTree(dir, { name: "v", description: "d", content: "# V\n", files: { "scripts/run.sh": script, LICENSE: license }, provenance: vendorOK });
    assert.equal(readFileSync(join(dir, "scripts/run.sh"), "utf8"), script);
    assert.equal(readFileSync(join(dir, "LICENSE"), "utf8"), license);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
