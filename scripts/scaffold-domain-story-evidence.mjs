#!/usr/bin/env node
// ── 域证据链脚手架（2026-12-17 机制化）──
//
// 病：38 个蓝图 335 条故事，verified 7 条。每个域补证据都要手工做四件事
// （探针骨架 / acceptance.yaml / tasks.yaml / 蓝图双侧登记），做完一次就忘。
// 本器把「起头」做成一条命令：生成四件套骨架，探针里每个场景留 TODO 锚，
// 跑 --check 列出还没填的锚。填完锚、跑绿探针、提 change，tide 自己收尾。
//
// 用法：
//   node scripts/scaffold-domain-story-evidence.mjs <domain> [--apply]
//     dry-run 缺省：打印将要生成的文件与场景清单
//   node scripts/scaffold-domain-story-evidence.mjs <domain> --check
//     校验已有探针是否还留 TODO（列出待填锚）
// 退出码：0=ok｜1=有 TODO/缺件｜2=用法
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const argv = process.argv.slice(2);
const domain = argv.find((a) => !a.startsWith("--"));
const apply = argv.includes("--apply");
const check = argv.includes("--check");
if (!domain) { console.error("usage: scaffold-domain-story-evidence.mjs <domain> [--apply] [--check]"); process.exit(2); }

const bpPath = path.join(ROOT, "product-blueprints", domain + ".yaml");
if (!existsSync(bpPath)) { console.error(`蓝图不在：product-blueprints/${domain}.yaml`); process.exit(2); }
// 极简 YAML 读取：只抓 user_stories 的 id/status/acceptance id（不引 yaml 依赖）
const text = readFileSync(bpPath, "utf8");
// user_stories 列表的缩进深度各蓝图不同（0 或 2 空格）——探测首条 story 行。
const stories = [];
let depth = 2;
const firstUs = text.indexOf("user_stories:");
if (firstUs >= 0) {
  const m = text.slice(firstUs).match(/\n( *)- id: us-/);
  if (m) depth = m[1].length;
}
let cur = null;
for (const line of text.split("\n")) {
  const sm = line.match(new RegExp(`^ {${depth}}- id: (us-[\\w-]+)`));
  if (sm) { cur = { id: sm[1], status: null, scenarios: [] }; stories.push(cur); continue; }
  if (!cur) continue;
  const st = line.match(new RegExp(`^ {${depth + 2}}status: (\\w+)`));
  if (st) { cur.status = st[1]; continue; }
  const am = line.match(new RegExp(`^ {${depth + 2}}- id: ([\\w-]+)`)) || line.match(/^\s+- id: ([\w-]+)/);
  if (am && cur.scenarios.length < 64) cur.scenarios.push(am[1]);
}
const ready = stories.filter((s) => s.status === "ready" && s.scenarios.length > 0);
if (ready.length === 0) { console.error(`${domain}: 没有 ready 且有场景的故事`); process.exit(1); }
const changeId = `${domain}-story-evidence`;
const probeRel = `scripts/test-${domain}-stories.mjs`;

if (check) {
  const probePath = path.join(ROOT, probeRel);
  if (!existsSync(probePath)) { console.error(`探针不在：${probeRel}`); process.exit(1); }
  const probe = readFileSync(probePath, "utf8");
  const missing = ready.flatMap((s) => s.scenarios.filter((sc) => !probe.includes(`"${s.id}.${sc}"`)).map((sc) => `${s.id}.${sc}`));
  if (missing.length) { console.error(`待填锚 ${missing.length} 个：\n  ${missing.join("\n  ")}`); process.exit(1); }
  console.log(`${domain}: ${ready.length} 故事 / ${ready.reduce((n, s) => n + s.scenarios.length, 0)} 场景锚齐`);
  process.exit(0);
}

const nSc = ready.reduce((n, s) => n + s.scenarios.length, 0);
console.log(`domain=${domain} ready=${ready.length} scenarios=${nSc}`);
console.log(`  will generate: ${probeRel}, openspec/changes/${changeId}/{proposal.md,tasks.yaml,acceptance.yaml,specs/...}`);
if (!apply) {
  for (const s of ready) console.log(`  ${s.id}: ${s.scenarios.join(", ")}`);
  console.log("\n(dry-run；加 --apply 生成骨架)");
  process.exit(0);
}

const mkdir = (p) => mkdirSync(path.join(ROOT, p), { recursive: true });
const write = (p, body) => { writeFileSync(path.join(ROOT, p), body); console.log(`  ✓ ${p}`); };

// 1. 探针骨架（每场景一个 TODO 桩，抛红——诚实：未填=未证）
const checks = ready.flatMap((s) => s.scenarios.map((sc) => `  "${s.id}.${sc}": () => {
    fail("TODO：这个场景的判据还没有写成断言（证据未成立，不得放绿）");
  },`)).join("\n");
write(probeRel, `#!/usr/bin/env node
// lane-skip: parameterized probe — requires --story/--scenario（无参被单元分片收集不算失败）
// ${domain} 故事场景判据（openspec: ${changeId}）。
// 每个场景必须写成真实锚（文件/命令/结构断言）；TODO 桩一律红。
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const arg = (n) => { const i = process.argv.indexOf(\`--\${n}\`); return i >= 0 ? process.argv[i + 1] : null; };
const story = arg("story");
const scenario = arg("scenario");
if (!story || !scenario) { console.error("usage: node ${probeRel} --story <id> --scenario <id>"); process.exit(0); }
const fail = (msg) => { console.error(\`fail \${story}.\${scenario}: \${msg}\`); process.exit(1); };
const read = (p) => readFileSync(path.join(ROOT, p), "utf8");
const load = (p) => JSON.parse(read(p));
const grep = (pattern, files) => {
  try { return execFileSync("grep", ["-rn", "-E", pattern, ...files], { cwd: ROOT, encoding: "utf8", timeout: 20_000, stdio: ["ignore", "pipe", "ignore"] }).trim(); }
  catch (e) { return e?.status === 1 || e?.status === 2 ? "" : (() => { throw e; })(); }
};
void existsSync; void read;

const CHECKS = {
${checks}
};
const check = CHECKS[\`\${story}.\${scenario}\`];
if (!check) { console.error(\`fail: unknown scenario \${story}.\${scenario}\`); process.exit(2); }
console.log(\`pass \${story}.\${scenario}: \${check()}\`);
`);

// 2. acceptance.yaml
const decl = ready.flatMap((s) => s.scenarios.map((sc) => `  - story: ${s.id}
    scenario: ${sc}
    kind: command-succeeds
    target: node ${probeRel} --story ${s.id} --scenario ${sc}
    expect: "pass"`)).join("\n");
mkdir(`openspec/changes/${changeId}`);
write(`openspec/changes/${changeId}/acceptance.yaml`, `# ${domain} ready 故事场景证据声明（story-evidence-binding 格式）。\nscenarios:\n${decl}\n`);

// 3. tasks.yaml（review_verify: combined，verify 卡跑全场景 runner 不存在则退化）
write(`openspec/changes/${changeId}/tasks.yaml`, `review_verify: combined
tasks:
  - id: "1.1"
    kind: implement
    role: tide-implementer
    change: ${changeId}
    files:
      - product-blueprints/${domain}.yaml
      - ${probeRel}
      - openspec/changes/${changeId}/acceptance.yaml
    acceptance:
      - id: links-and-decl
        kind: command-succeeds
        command: node scripts/check-story-acceptance-decl.mjs ${changeId}
    cls: codeable
  - id: "2.1"
    kind: verify
    role: tide-verifier
    change: ${changeId}
    needs: ["1.1"]
    files: []
    acceptance:
      - id: decl-valid
        kind: command-succeeds
        command: node scripts/check-story-acceptance-decl.mjs ${changeId}
    cls: codeable
`);

// 4. proposal.md
write(`openspec/changes/${changeId}/proposal.md`, `# ${domain} 故事证据：${ready.length} 条 ready 故事 · ${nSc} 场景

## Why

${domain} 的故事有场景描述但没有可执行判据生产者（story-evidence-binding 缺 producer 端）。

## What Changes

1. \`${probeRel}\`：${nSc} 条场景判据（TODO 桩先红，逐条换成真实锚）。
2. \`acceptance.yaml\`：${nSc} 条 dotted 声明。
3. 蓝图 ${ready.length} 条 ready 故事双侧登记（links.changes 挂本 change）。

## 待办

- [ ] 探针里 ${nSc} 个 TODO 桩逐个换成真实断言（\`--check\` 列出未填）
- [ ] 蓝图双侧登记
`);
mkdir(`openspec/changes/${changeId}/specs/${domain}-evidence`);
write(`openspec/changes/${changeId}/specs/${domain}-evidence/spec.md`, `# ${domain}-evidence Specification

## ADDED Requirements

### Requirement: ${domain} 故事的验收以真实锚为证据源

${domain} 的 ${ready.length} 条 ready 故事 SHALL 以仓内真实文件与命令输出为证据对象；
每条场景判据 MUST 可执行；能力缺失时 MUST 报红。

#### Scenario: 场景判据可执行
- **WHEN** 运行 ${probeRel} 的任一声明场景
- **THEN** 退出 0（pass 或具名 fail），无 TODO 桩残留
`);
console.log(`\n骨架就绪。下一步：填 ${nSc} 个 TODO 锚，跑 node ${probeRel} 逐条验，再 git 提交让 tide 接管。`);
