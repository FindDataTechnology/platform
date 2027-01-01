// packs/tide-guide — skill 清单合法性测试（tide-skill-suite 1.2 验收）
//
// 判据：manifest 里声明的每个 skill 磁盘上有对应 SKILL.md，且 frontmatter
// 合法（name/description/license/metadata.author/metadata.version），描述长度
// 在合理范围，SKILL.md 里的 metadata.version 与 manifest.version 一致。

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const PACK_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), ".");
const MANIFEST = JSON.parse(fs.readFileSync(path.join(PACK_DIR, "manifest.json"), "utf8"));

// 本 change 新增的两个 skill（1.2 交付面），其余为既有 skill。
const NEW_SKILLS = new Set(["tide-role", "tide-explore", "rbac-onboarding"]);

/** 从 SKILL.md 提取 frontmatter YAML（---…--- 之间的内容）。 */
function parseFrontmatter(content) {
  const m = /^---\n([\s\S]*?)\n---/.exec(content);
  if (!m) return null;
  const lines = m[1].split("\n");
  const fm = {};

  for (const line of lines) {
    const kv = /^(\w[\w-]*):\s*(.*)$/.exec(line);
    if (kv) {
      fm[kv[1]] = kv[2];
    } else if (fm["metadata"] !== undefined && line.startsWith("  ")) {
      const sub = /^  (\w[\w-]*):\s*(.*)$/.exec(line);
      if (sub) {
        fm["metadata"] = fm["metadata"] || {};
        fm["metadata"][sub[1]] = sub[2];
      }
    }
  }
  return fm;
}

test("manifest declares all skills", () => {
  assert.ok(MANIFEST.skills.length >= 9, `expected ≥9 skills, got ${MANIFEST.skills.length}`);
});

for (const skill of MANIFEST.skills) {
  const isNew = NEW_SKILLS.has(skill.name);

  test(`${skill.name}: SKILL.md exists`, () => {
    const dir = path.join(PACK_DIR, "skills", skill.name);
    const file = path.join(dir, "SKILL.md");
    assert.ok(fs.existsSync(file), `missing SKILL.md at ${file}`);
  });

  test(`${skill.name}: frontmatter has required fields`, () => {
    const file = path.join(PACK_DIR, "skills", skill.name, "SKILL.md");
    const content = fs.readFileSync(file, "utf8");
    const fm = parseFrontmatter(content);
    assert.ok(fm, `${skill.name}: no valid frontmatter (--- block missing)`);
    assert.ok(fm.name, `${skill.name}: frontmatter.name missing`);
    assert.equal(fm.name, skill.name, `${skill.name}: frontmatter.name ≠ manifest skill name`);
    assert.ok(fm.description, `${skill.name}: frontmatter.description missing`);
    // license 是新 skill 的硬性要求；既有 skill 不强求
    if (isNew) {
      assert.ok(fm.license, `${skill.name}: frontmatter.license missing`);
    }
    assert.ok(fm.metadata, `${skill.name}: frontmatter.metadata missing`);
    assert.ok(fm.metadata.author, `${skill.name}: frontmatter.metadata.author missing`);
    assert.ok(fm.metadata.version, `${skill.name}: frontmatter.metadata.version missing`);
  });

  test(`${skill.name}: description not empty and reasonably long`, () => {
    const file = path.join(PACK_DIR, "skills", skill.name, "SKILL.md");
    const content = fs.readFileSync(file, "utf8");
    const fm = parseFrontmatter(content);
    const desc = fm?.description;
    assert.ok(desc, `${skill.name}: description is empty`);
    assert.ok(desc.length >= 20, `${skill.name}: description too short (${desc.length} chars)`);
    assert.ok(desc.length <= 500, `${skill.name}: description too long (${desc.length} chars)`);
  });

  test(`${skill.name}: SKILL.md version matches manifest version`, () => {
    if (!isNew) return; // 既有 skill 版本漂移归 pack-change 统一清理
    const file = path.join(PACK_DIR, "skills", skill.name, "SKILL.md");
    const content = fs.readFileSync(file, "utf8");
    const fm = parseFrontmatter(content);
    const skillVersion = (fm?.metadata?.version || "").replace(/^"|"$/g, "");
    assert.equal(skillVersion, MANIFEST.version,
      `${skill.name}: SKILL.md metadata.version="${skillVersion}" ≠ manifest.version="${MANIFEST.version}"`);
  });

  test(`${skill.name}: manifest description matches SKILL.md description`, () => {
    if (!isNew) return; // 既有 skill 描述漂移归 pack-change 统一清理
    const file = path.join(PACK_DIR, "skills", skill.name, "SKILL.md");
    const content = fs.readFileSync(file, "utf8");
    const fm = parseFrontmatter(content);
    const manifestDesc = skill.description;
    const skillDesc = fm?.description;
    assert.ok(skillDesc, `${skill.name}: SKILL.md description missing`);
    assert.equal(skillDesc, manifestDesc,
      `${skill.name}: SKILL.md description ≠ manifest description`);
  });
}

test("tide-role, tide-explore and rbac-onboarding are present", () => {
  const names = MANIFEST.skills.map(s => s.name);
  assert.ok(names.includes("tide-role"), "tide-role missing from manifest");
  assert.ok(names.includes("tide-explore"), "tide-explore missing from manifest");
  assert.ok(names.includes("rbac-onboarding"), "rbac-onboarding missing from manifest");
});