// 「一份能力，双面呈现」单源契约回归：
//   - 仓库内 45 个注册表 Ability 的 manifest 全部携带 presentation（人类投影单源）；
//   - 每个 presentation 通过 kernel fail-closed 校验，且至少含 zh + en 展示文案；
//   - chat / meeting 使用交互预览（chat / meeting），其余能力使用 generic 预览；
//   - 人类展示文案不含已退役品牌名（为避免仓内留存字面量，清单以码点转义书写）。
//
// 运行：node scripts/test-ability-dual-presentation.mjs
import assert from "node:assert/strict";
import { loadAbilityManifests } from "../lib/ability-composition.js";
import { validateAbilityManifest, validateAbilityPresentation, ABILITY_PREVIEW_KINDS } from "../packages/facet-kernel/src/ability.js";

const ROOT = process.cwd();
const { manifests } = loadAbilityManifests(ROOT);
const withPresentation = [...manifests.values()].filter((m) => m.presentation);

assert.equal(withPresentation.length, 45, `注册表 45 个 Ability 都必须带 presentation，当前 ${withPresentation.length}`);
assert.deepEqual([...ABILITY_PREVIEW_KINDS].sort(), ["chat", "generic", "meeting"]);

const ids = new Set();
for (const manifest of withPresentation) {
  ids.add(manifest.id);
  const kernel = validateAbilityManifest(manifest);
  assert.equal(kernel.ok, true, `${manifest.id}: kernel 校验失败 ${JSON.stringify(kernel.errors)}`);
  const pres = validateAbilityPresentation(manifest.presentation);
  assert.equal(pres.ok, true, `${manifest.id}: presentation 校验失败 ${JSON.stringify(pres.errors)}`);

  const p = manifest.presentation;
  assert.ok(p.tagline && p.tagline.length > 4, `${manifest.id}: 缺少 tagline`);
  assert.ok(Array.isArray(p.audience) && p.audience.length > 0, `${manifest.id}: 缺少 audience`);
  assert.ok(Array.isArray(p.highlights) && p.highlights.length > 0, `${manifest.id}: 缺少 highlights`);
  assert.ok(Array.isArray(p.scenarios) && p.scenarios.length >= 1, `${manifest.id}: 缺少 scenarios`);
  assert.ok(p.i18n && p.i18n.en, `${manifest.id}: 缺少英文展示块`);
  const expectedPreview = manifest.id === "chat" || manifest.id === "meeting" ? manifest.id : "generic";
  assert.equal(p.preview, expectedPreview, `${manifest.id}: preview 应为 ${expectedPreview}`);

  const raw = JSON.stringify(p);
  for (const bad of ["\u8c26\u9762", "Qianmian", "\u842c\u661f"]) {
    assert.equal(raw.includes(bad), false, `${manifest.id}: presentation 不应包含旧品牌名 ${bad}`);
  }
}

for (const id of ["chat", "meeting", "bench-eval-query", "market-supply", "legal-research", "file-preview", "commercial-analysis-company", "model-training-eval-gate"]) {
  assert.ok(ids.has(id), `缺少带 presentation 的能力：${id}`);
}

console.log(`PASS ability dual presentation: ${withPresentation.length} manifests valid`);
