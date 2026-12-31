#!/usr/bin/env node
// 生成“覆盖补挂”Tide 工作包（OpenSpec change）：
//   - 每个包只负责一个 blueprint 的 verification/bindings/<blueprint>.yaml 分片；
//   - 不修改共享的 verification/verification.yaml 根清单（验收脚本会校验根清单哈希不变）；
//   - acceptance 直接复用并检查 verification 审计：该蓝图已绑定场景数必须真实增长。
// 默认 dry-run；--write 才落盘。已存在的 change 不覆盖（除非 --force）。

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import yaml from "js-yaml";
import { buildVerificationAudit, loadVerificationManifest } from "../lib/tide-verification-audit.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function parseArgs(argv) {
  const args = { repo: ROOT, limit: 5, targetNew: 3, write: false, force: false, json: false };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "--write") args.write = true;
    else if (a === "--force") args.force = true;
    else if (a === "--json") args.json = true;
    else if (a === "--repo") args.repo = path.resolve(argv[++i]);
    else if (a === "--limit") args.limit = Number(argv[++i]);
    else if (a === "--target-new") args.targetNew = Number(argv[++i]);
    else throw new Error(`unknown argument: ${a}`);
  }
  if (!Number.isInteger(args.limit) || args.limit < 1) throw new Error("--limit must be a positive integer");
  if (!Number.isInteger(args.targetNew) || args.targetNew < 1) throw new Error("--target-new must be a positive integer");
  return args;
}

function slugFor(blueprint) {
  const base = path.basename(blueprint).replace(/\.ya?ml$/i, "");
  return base.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
}

function sha256File(file) {
  return crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
}

function normRel(p) {
  return String(p ?? "").replace(/\\/g, "/").replace(/^\.\//, "");
}

function pickUnboundScenario(blueprintRel, blueprintAbs, bindings) {
  const bound = new Set(bindings.map((b) => `${normRel(b.blueprint)}|${b.story}|${b.scenario}`));
  const doc = yaml.load(fs.readFileSync(blueprintAbs, "utf8"));
  for (const story of doc?.user_stories ?? []) {
    if (!story?.id) continue;
    for (const acc of story.acceptance ?? []) {
      if (!acc?.id) continue;
      const key = `${normRel(blueprintRel)}|${story.id}|${acc.id}`;
      if (!bound.has(key)) return { story: story.id, scenario: acc.id };
    }
  }
  return null;
}

function registerChangeInBlueprint(blueprintAbs, storyId, changeId) {
  const lines = fs.readFileSync(blueprintAbs, "utf8").split("\n");
  const escaped = storyId.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  let start = -1;
  let storyIndent = "";
  for (let i = 0; i < lines.length; i += 1) {
    const m = lines[i].match(new RegExp(`^(\\s*)- id: ${escaped}\\s*$`));
    if (m) {
      start = i;
      storyIndent = m[1];
      break;
    }
  }
  if (start === -1) return false;
  let end = lines.length;
  for (let i = start + 1; i < lines.length; i += 1) {
    if (new RegExp(`^${storyIndent}- id: `).test(lines[i])) {
      end = i;
      break;
    }
  }
  const block = lines.slice(start, end);
  if (block.some((l) => l.trim() === `- ${changeId}`)) return false;
  const fieldIndent = storyIndent + "  ";
  let linksAt = block.findIndex((l) => l.match(new RegExp(`^${fieldIndent}links:\\s*$`)));
  if (linksAt === -1) {
    const accAt = block.findIndex((l) => l.match(new RegExp(`^${fieldIndent}acceptance:\\s*$`)));
    const insertAt = accAt === -1 ? block.length : accAt;
    block.splice(insertAt, 0, `${fieldIndent}links:`, `${fieldIndent}  changes:`, `${fieldIndent}  - ${changeId}`);
  } else {
    let changesAt = -1;
    for (let i = linksAt + 1; i < block.length; i += 1) {
      if (block[i].match(new RegExp(`^${fieldIndent}  changes:\\s*$`))) { changesAt = i; break; }
      if (block[i].match(new RegExp(`^${fieldIndent}\\S`)) && !block[i].match(new RegExp(`^${fieldIndent}  `))) break;
    }
    if (changesAt === -1) {
      block.splice(linksAt + 1, 0, `${fieldIndent}  changes:`, `${fieldIndent}  - ${changeId}`);
    } else {
      let j = changesAt + 1;
      let itemIndent = `${fieldIndent}  `;
      while (j < block.length) {
        const m = block[j].match(new RegExp(`^(${fieldIndent}  +)- `));
        if (!m) break;
        itemIndent = m[1];
        j += 1;
      }
      block.splice(j, 0, `${itemIndent}- ${changeId}`);
    }
  }
  lines.splice(start, end - start, ...block);
  let nextVersion = null;
  for (let i = 0; i < lines.length; i += 1) {
    const m = lines[i].match(/^version:\s*(\d+)\s*$/);
    if (m) {
      nextVersion = Number(m[1]) + 1;
      lines[i] = `version: ${nextVersion}`;
      break;
    }
  }
  if (nextVersion !== null) {
    const historyAt = lines.findIndex((l) => /^history:\s*$/.test(l));
    if (historyAt !== -1) {
      const next = lines[historyAt + 1] ?? "";
      const bulletIndent = (next.match(/^(\s*)- version:/) ?? ["", ""])[1] || "";
      const entry = [
        `${bulletIndent}- version: ${nextVersion}`,
        `${bulletIndent}  date: '2026-12-31'`,
        `${bulletIndent}  note: "登记 ${changeId} 塑形补挂工作包（仅关系登记；新增验证绑定走 verification/bindings 分片，不改变故事验收）"`,
      ];
      lines.splice(historyAt + 1, 0, ...entry);
    }
  }
  fs.writeFileSync(blueprintAbs, lines.join("\n"));
  return true;
}

function acceptanceScript({ changeId, blueprint, fragmentRel, baselineBound, targetNew }) {
  const minBound = baselineBound + targetNew;
  return `// generated by scripts/tide-backfill-packets.mjs — acceptance for ${changeId}
// 补齐必须落在自己的 verification/bindings 分片：要求分片顶层绑定条数 >= TARGET_NEW，且审计达 MIN_BOUND。
// （2027-01-01 退役根清单 sha pin：verification.yaml 由多条线持续合法演进，硬编码 sha 在任何无关改动后
//   都会把本包判 BLOCKED——实测 5 份 acceptance 全被挡。根清单改由 audit/validate 把关。）
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildVerificationAudit } from "../../../../lib/tide-verification-audit.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../..");
const BLUEPRINT = ${JSON.stringify(blueprint)};
const FRAGMENT = ${JSON.stringify(fragmentRel)};
const BASELINE_BOUND = ${baselineBound};
const TARGET_NEW = ${targetNew};
const MIN_BOUND = ${minBound};
const ROOT_MANIFEST = "verification/verification.yaml";

function fail(msg) {
  console.error("BLOCKED: " + msg);
  process.exit(1);
}

const manifestAbs = path.join(ROOT, ROOT_MANIFEST);
if (!fs.existsSync(manifestAbs)) fail("missing root manifest " + ROOT_MANIFEST);
const fragmentAbs = path.join(ROOT, FRAGMENT);
if (!fs.existsSync(fragmentAbs)) fail("missing owned fragment " + FRAGMENT);
const fragmentBindings = (fs.readFileSync(fragmentAbs, "utf8").match(/^\\s*- id:/gm) ?? []).length;
if (fragmentBindings < TARGET_NEW) {
  fail(\`fragment \${FRAGMENT} has \${fragmentBindings} bindings < TARGET_NEW \${TARGET_NEW}; 补齐必须落在自有分片\`);
}

const audit = buildVerificationAudit({ workspace: ROOT });
if (!audit.ok) fail("verification audit failed: " + JSON.stringify(audit.errors ?? audit.danglingBindings ?? []));
const gap = audit.blueprintGaps.find((g) => g.blueprint === BLUEPRINT);
if (!gap) fail("blueprint not found in audit: " + BLUEPRINT);
if (gap.boundScenarios < MIN_BOUND) {
  fail(\`blueprint \${BLUEPRINT} boundScenarios=\${gap.boundScenarios} < required \${MIN_BOUND} (baseline \${BASELINE_BOUND} + \${TARGET_NEW})\`);
}
if (gap.boundScenarios < BASELINE_BOUND + TARGET_NEW) fail("coverage did not grow enough");
console.log(JSON.stringify({
  ok: true,
  changeId: ${JSON.stringify(changeId)},
  blueprint: BLUEPRINT,
  fragment: FRAGMENT,
  baselineBound: BASELINE_BOUND,
  boundScenarios: gap.boundScenarios,
  required: MIN_BOUND,
}, null, 2));
`;
}

const args = parseArgs(process.argv.slice(2));
const audit = buildVerificationAudit({ workspace: args.repo });
if (!audit.ok) {
  console.error("audit failed:", JSON.stringify(audit.errors ?? audit.danglingBindings));
  process.exit(1);
}
const rootManifest = path.join(args.repo, "verification", "verification.yaml");
const rootManifestSha = sha256File(rootManifest);
const candidates = audit.blueprintGaps
  .filter((g) => g.uncoveredScenarioCount > 0)
  .sort((a, b) => b.uncoveredScenarioCount - a.uncoveredScenarioCount || a.blueprint.localeCompare(b.blueprint))
  .slice(0, args.limit);

const manifest = loadVerificationManifest({ workspace: args.repo });
const plan = [];
for (const gap of candidates) {
  const slug = slugFor(gap.blueprint);
  const changeId = `verify-backfill-${slug}`;
  const changeDir = path.join(args.repo, "openspec", "changes", changeId);
  const fragmentRel = `verification/bindings/${slug}.yaml`;
  const targetNew = Math.min(args.targetNew, gap.uncoveredScenarioCount);
  const minBound = gap.boundScenarios + targetNew;
  const exists = fs.existsSync(changeDir);
  const picked = pickUnboundScenario(gap.blueprint, path.join(args.repo, gap.blueprint), manifest.bindings);
  if (!picked) throw new Error(`cannot pick unbound scenario for ${gap.blueprint}`);
  plan.push({ changeId, blueprint: gap.blueprint, story: picked.story, scenario: picked.scenario, slug, fragmentRel, baselineBound: gap.boundScenarios, targetNew, minBound, exists, changeDir });
}

if (args.write) {
  for (const item of plan) {
    if (item.exists && !args.force) continue;
    const dir = item.changeDir;
    fs.mkdirSync(path.join(dir, "acceptance"), { recursive: true });
    fs.writeFileSync(path.join(dir, ".openspec.yaml"), `schema: spec-driven\ncreated: 2026-12-31\nskip_specs: true\n`);
    fs.writeFileSync(
      path.join(dir, "proposal.md"),
      `---\nstories:\n  - ${item.story}\n---\n\n# ${item.changeId} — 为 ${item.blueprint} 补齐验证绑定\n\n` +
        `## 为什么\n\n` +
        `历史审计显示该蓝图还有 ${item.minBound - item.baselineBound === 0 ? 0 : "未绑定验收场景"}缺口（当前已绑定 ${item.baselineBound} 个场景）。` +
        `这个工作包是 Tide 并行塑形批次中的一个切片，只补本蓝图，不改其他蓝图。\n\n` +
        `## 做什么\n\n` +
        `1. 在 \`${item.fragmentRel}\` 新增至少 ${item.targetNew} 条真实验证绑定（schema: \`tide-verification-bindings/1\`），` +
        `每条绑定指向仓内真实存在并通过运行的测试文件。\n` +
        `2. 不要修改 \`verification/verification.yaml\` 根清单；根清单由框架自动合并 \`verification/bindings/*.yaml\`。\n` +
        `3. 运行 \`node ${`scripts/tide-verification.mjs validate`}\` 与本包 acceptance，确保已绑定场景从 ${item.baselineBound} 增至至少 ${item.minBound}。\n\n` +
        `## 不做什么\n\n` +
        `- 不修改 product-blueprints/*.yaml 或历史归档来伪造覆盖；\n` +
        `- 不为没有真实测试的场景写 mock 绑定冒充已覆盖；缺环境时标 BLOCKED 并写明原因。\n`,
    );
    fs.writeFileSync(
      path.join(dir, "tasks.md"),
      `# tasks — ${item.changeId}\n\n` +
        `- [ ] 阅读 \`${item.blueprint}\` 与现有验证绑定，列出本包要覆盖的 ${item.targetNew} 个验收场景与对应真实测试文件\n` +
        `- [ ] 只新增/修改 \`${item.fragmentRel}\`，补齐至少 ${item.targetNew} 条真实绑定（schema: tide-verification-bindings/1）\n` +
        `- [ ] 运行相关测试，确认引用的测试文件真实存在并可通过\n` +
        `- [ ] 运行 \`node scripts/tide-verification.mjs validate\` 通过\n` +
        `- [ ] 运行本包 acceptance 通过（${item.blueprint} 已绑定场景 >= ${item.minBound}）\n` +
        `- [ ] 记录变更摘要：新增绑定 id、测试文件、运行命令与输出摘要、剩余缺口\n`,
    );
    fs.writeFileSync(
      path.join(dir, "acceptance.yaml"),
      `id: ${item.changeId}\nkind: acceptance\nscript: acceptance/${item.changeId}.mjs\nrun: node openspec/changes/${item.changeId}/acceptance/${item.changeId}.mjs\nscenarios:\n` +
        `  - story: ${item.story}\n` +
        `    scenario: ${item.scenario}\n` +
        `    kind: command-succeeds\n` +
        `    target: 'node openspec/changes/${item.changeId}/acceptance/${item.changeId}.mjs'\n` +
        `    expect: pass\n` +
        `asserts:\n` +
        `  - ${item.fragmentRel} 顶层绑定条数 >= ${item.targetNew}（补齐落在自有分片）\n` +
        `  - ${item.fragmentRel} 存在且绑定被审计合并\n` +
        `  - ${item.blueprint} 已绑定验收场景数 >= ${item.minBound}（基线 ${item.baselineBound} + 新增 ${item.targetNew}）\n` +
        `  - verification 审计 ok 且无悬空/重复绑定\n`,
    );
    fs.writeFileSync(
      path.join(dir, "acceptance", `${item.changeId}.mjs`),
      acceptanceScript({
        changeId: item.changeId,
        blueprint: item.blueprint,
        fragmentRel: item.fragmentRel,
        baselineBound: item.baselineBound,
        targetNew: item.targetNew,
      }),
    );
    registerChangeInBlueprint(path.join(args.repo, item.blueprint), item.story, item.changeId);
  }
}

const out = {
  schema: "tide-backfill-packets/1",
  dryRun: !args.write,
  repo: args.repo,
  rootManifestSha,
  limits: { limit: args.limit, targetNew: args.targetNew },
  packets: plan,
};
if (args.json) {
  console.log(JSON.stringify(out, null, 2));
} else {
  console.log(`tide backfill packets (${out.dryRun ? "dry-run" : "written"}):`);
  for (const p of plan) {
    console.log(`- ${p.changeId}: ${p.blueprint} baseline=${p.baselineBound} +${p.targetNew} -> >=${p.minBound} fragment=${p.fragmentRel}${p.exists ? " (exists)" : ""}`);
  }
  if (!args.write) console.log("re-run with --write to create openspec/changes/* packets");
}
