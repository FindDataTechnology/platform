// Tests for the tide-adopt skill / docs surface (us-tide-adoption-mode A2).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PACK = path.join(ROOT, "packs/tide-guide");

test("tide-guide manifest registers tide-adopt with matching frontmatter version", () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(PACK, "manifest.json"), "utf8"));
  const skill = manifest.skills.find((s) => s.name === "tide-adopt");
  assert.ok(skill, "tide-adopt missing from tide-guide manifest");
  assert.match(skill.description, /存量|传统项目/);
  assert.ok(manifest.i18n?.en?.skills?.["tide-adopt"]?.description, "missing en i18n description");
  assert.ok(manifest.capabilities?.some((c) => c.id === "tide-adopt" && c.ref === "tide-adopt"));
  const content = fs.readFileSync(path.join(PACK, "skills/tide-adopt/SKILL.md"), "utf8");
  assert.match(content, new RegExp(`version: "${manifest.version.replace(/\./g, "\\.")}"`));
  assert.match(fs.readFileSync(path.join(PACK, "README.md"), "utf8"), /tide-adopt/);
});

test("tide-adopt skill keeps the concise flow-skill surface", () => {
  const content = fs.readFileSync(path.join(PACK, "skills/tide-adopt/SKILL.md"), "utf8");
  assert.match(content, /第 0 步：入口自检/);
  assert.match(content, /audit --workspace/);
  assert.match(content, /bootstrap/);
  assert.match(content, /L0-traditional/);
  assert.match(content, /L4-tide-native/);
  assert.ok(!content.includes("references/"), "tide-adopt must not point at missing references/");
  const bodyLines = content.replace(/^---[\s\S]*?---\n/, "").trimEnd().split("\n").length;
  assert.ok(bodyLines <= 90, `tide-adopt body too long: ${bodyLines}`);
});

test("adoption doc exists and records the six-face model and first case", () => {
  const doc = fs.readFileSync(path.join(ROOT, "docs/tide/adoption.md"), "utf8");
  assert.match(doc, /六步迁移法/);
  assert.match(doc, /L4-tide-native/);
  assert.match(doc, /coverage-backfill/);
  for (const name of ["AGENTS.md", "docs/development-flows.md"]) {
    const file = path.join(ROOT, name);
    // AGENTS.md is a workspace-only file (make-public-snapshot excludes it: it
    // names internal cluster hosts), so the public repo checks only what ships.
    if (name === "AGENTS.md" && !fs.existsSync(file)) continue;
    assert.match(fs.readFileSync(file, "utf8"), /tide-adopt/);
  }
});
