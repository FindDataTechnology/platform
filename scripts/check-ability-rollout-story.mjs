#!/usr/bin/env node
// 证据校验：ability-layer 多领域并行推广 4 条故事（每条 3 个验收场景）。
// 仅本地读文件/跑导入器 dry-run 与导入器单测，不写线上数据，不需要生产凭据。
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const skillRoot = path.join(repoRoot, "docs/vertical-packs/skills");
const evidenceRoot = path.join(repoRoot, "docs/tide/sprints/fast-sprint-ability-layer/evidence");

const STORIES = {
  "us-ability-education-catalog-watch": {
    ability: "edu-catalog-watch",
    domain: "education",
    skills: ["edu-watch-sentinel"],
    evidence: "edu-catalog-watch.md",
    skillDirs: ["docs/vertical-packs/skills"],
    keywords: [
      ["订阅", "零增量", "撤回"],
    ],
  },
  "us-ability-gov-source-readiness": {
    ability: "source-readiness-monitoring",
    domain: "gov-politics",
    skills: ["zx-source-readiness-gate", "zx-timeseries-anomaly-card"],
    evidence: "source-readiness-monitoring.md",
    skillDirs: ["docs/vertical-packs/skills"],
    keywords: [
      ["元数据", "水位", "证据"],
      ["时间窗", "基线", "样本不足"],
    ],
  },
  "us-ability-investment-info-source": {
    ability: "info-source-dashboard",
    domain: "investment-research",
    skills: ["securities-market-structure-read"],
    evidence: "info-source-dashboard.md",
    skillDirs: ["docs/vertical-packs/skills", "finddata/DAAS/.claude/skills"],
    keywords: [
      ["口径", "时间窗", "来源", "只读"],
    ],
  },
  "us-ability-investment-industry-chain": {
    ability: "industry-chain-analysis",
    domain: "investment-research",
    skills: [
      "securities-quote-whitelist-read",
      "corporate-business-composition-read",
      "corporate-financial-indicators-read",
      "corporate-financial-statements-read",
    ],
    evidence: "industry-chain-analysis.md",
    skillDirs: ["docs/vertical-packs/skills", "finddata/docs/wire-presets/skills"],
    keywords: [
      ["白名单", "报价"],
      ["业务", "产品", "地区", "报告期"],
      ["定义", "报告期", "来源"],
      ["三表", "同比", "环比", "局限"],
    ],
  },
};

function fail(message) {
  console.error(`FAIL: ${message}`);
  process.exit(1);
}

function readSkill(skill) {
  const file = path.join(skillRoot, skill, "SKILL.md");
  if (!fs.existsSync(file)) fail(`missing skill file ${path.relative(repoRoot, file)}`);
  const text = fs.readFileSync(file, "utf8");
  if (!text.startsWith("---\n")) fail(`${skill}: missing front matter`);
  const end = text.indexOf("\n---\n", 4);
  if (end < 0) fail(`${skill}: unterminated front matter`);
  const fm = text.slice(4, end);
  const name = (fm.match(/^name:\s*(.+)$/m) || [])[1]?.trim();
  const description = (fm.match(/^description:\s*(.+)$/m) || [])[1]?.trim();
  if (name !== skill) fail(`${skill}: front matter name=${name || "<missing>"}`);
  if (!description) fail(`${skill}: empty description`);
  if (/(TODO|TBD|FIXME|待补|占位)/.test(text)) fail(`${skill}: contains placeholder marker`);
  return text;
}

function checkAcc1(storyId, story) {
  const texts = story.skills.map((skill) => readSkill(skill));
  for (const text of texts) if (text.length < 500) fail(`${storyId}: skill body too short`);

  // 构造该领域的 domains.json 临时切片，验证原始 domains.json 中该 ability 声明完整可解析。
  const domains = JSON.parse(fs.readFileSync(path.join(repoRoot, "web/public/domains.json"), "utf8"));
  const slice = { ...domains, domains: domains.domains.filter((d) => d.id === story.domain) };
  const slicePath = path.join(os.tmpdir(), `ability-rollout-${story.ability}-gate.json`);
  const reportPath = path.join(os.tmpdir(), `ability-rollout-${story.ability}-gate-report.json`);
  fs.writeFileSync(slicePath, JSON.stringify(slice));
  const skillsDirs = story.skillDirs.map((d) => (d.startsWith("/") ? d : d.startsWith("docs/") ? path.join(repoRoot, d) : path.join(os.homedir(), d)));
  for (const dir of skillsDirs) if (!fs.existsSync(dir)) fail(`missing skills dir ${dir}`);
  const args = ["scripts/ability-domain-import.mjs", "--domains", slicePath, "--report", reportPath];
  for (const dir of skillsDirs) args.push("--skills-dir", dir);
  execFileSync(process.execPath, args, { cwd: repoRoot, stdio: "pipe" });
  const report = JSON.parse(fs.readFileSync(reportPath, "utf8"));
  const item = (report.items || []).find((x) => x.id === story.ability);
  if (!item) fail(`${storyId}: ability ${story.ability} not found in import report`);
  if (item.status !== "ready") fail(`${storyId}: ${story.ability} status=${item.status} missing=${(item.missingSkills || []).join(",")}`);
  if ((item.missingSkills || []).length) fail(`${storyId}: missingSkills not empty`);
  for (const skill of story.skills) if (!(item.skills || []).includes(skill)) fail(`${storyId}: report missing ${skill}`);
}

function checkAcc2(storyId, story) {
  story.skills.forEach((skill, i) => {
    const text = readSkill(skill);
    for (const kw of story.keywords[i] || []) {
      if (!text.includes(kw)) fail(`${storyId}: ${skill} missing keyword "${kw}"`);
    }
    if (!/(不编造|不估算|不伪造|不预测|未观测)/.test(text)) fail(`${storyId}: ${skill} missing no-fabrication boundary`);
  });
  if (storyId === "us-ability-education-catalog-watch") {
    const text = readSkill("edu-watch-sentinel");
    if (!text.includes("订阅工具") && !text.includes("订阅")) fail(`${storyId}: missing subscription write boundary`);
  }
  if (storyId === "us-ability-gov-source-readiness") {
    const gate = readSkill("zx-source-readiness-gate");
    if (!/(来源就绪|就绪门)/.test(gate)) fail(`${storyId}: gate semantics missing`);
  }
  if (storyId === "us-ability-investment-info-source") {
    const text = readSkill("securities-market-structure-read");
    if (!/(不改写|不修改|只读)/.test(text)) fail(`${storyId}: read-only boundary missing`);
  }
}

function checkAcc3(storyId, story) {
  const evidence = path.join(evidenceRoot, story.evidence);
  if (!fs.existsSync(evidence) || fs.statSync(evidence).size < 100) fail(`${storyId}: missing evidence doc ${story.evidence}`);
  const text = fs.readFileSync(evidence, "utf8");
  if (!text.includes(story.ability)) fail(`${storyId}: evidence doc does not mention ${story.ability}`);
  execFileSync(process.execPath, ["scripts/test-ability-domain-import.mjs"], { cwd: repoRoot, stdio: "pipe" });
}

const [storyId, scenario] = process.argv.slice(2);
const story = STORIES[storyId];
if (!story || !scenario) {
  console.error(`Usage: node scripts/check-ability-rollout-story.mjs <storyId> <acc-1|acc-2|acc-3>`);
  console.error(`Stories: ${Object.keys(STORIES).join(", ")}`);
  process.exit(2);
}
if (scenario === "acc-1") checkAcc1(storyId, story);
else if (scenario === "acc-2") checkAcc2(storyId, story);
else if (scenario === "acc-3") checkAcc3(storyId, story);
else fail(`unknown scenario ${scenario}`);
console.log(`OK: ${storyId} ${scenario}`);