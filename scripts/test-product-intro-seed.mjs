// Content red lines + routing discipline for the product-intro official seed
// (v2, 2026-12-29): external-facing team using the new FindData presentation
// architecture — FACET / Tide / Base·Platform / Constellation / domain solutions.
//
// Run: node --test scripts/test-product-intro-seed.mjs

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const dir = path.dirname(fileURLToPath(import.meta.url));
const seedPath = path.join(dir, "..", "docs", "fleet-templates", "product-intro-fleet.seed.json");
const seed = JSON.parse(fs.readFileSync(seedPath, "utf8"));

const texts = seed.agents.map((a) => ({ from: `seed.agents[${a.id}]`, text: `${a.name}\n${a.description}\n${a.persona}` }));

const FORBIDDEN = [
  // Old naming / traditional characters must never reach visitors.
  { re: /谦面|萬星|萬星词元/, why: "旧名称/繁体写法必须废弃（千面 / 万星 / 万星词元）" },
  // Internal-ops information and replaced v3 lexicon.
  { re: /舰队/, why: "v3 旧词「舰队」——词表 v4 用「智能体团队」" },
  { re: /员工/, why: "v3 框架旧词「员工」" },
  { re: /\bfleets?\b/i, why: "内部代码词 fleet" },
  { re: /cheap[-_ ]?\d/i, why: "内部节点名" },
  { re: /\b(sub2api|ciyuan|liuliang|tcr-relay|argocd|gitops|kubectl|helm|rollout)\b/i, why: "内部运维栈词" },
  { re: /fd-craw-private|registry_token|corpSecret|session-secret/, why: "内部仓/凭据词" },
  { re: /\b\d+\s*(分钟\/月|minutes?\/mo)/i, why: "内部额度/成本数字" },
  { re: /\$\s?\d{3,}/, why: "成本数字" },
  { re: /\b(10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|127\.0\.0\.1)\b/, why: "内网地址" },
  { re: /@(gmail|findmail|qq|163)\.com|aloadtree|platform-test/, why: "内部账号/邮箱" },
  { re: /\b(k8s|kubernetes|crd|pod)\b/i, why: "内部部署栈词" },
  { re: /wire-ops|facet-market|paper-trading|lex-ops|dsh-profile/i, why: "内部车道/模块名" },
];

test("every persona text is free of internal-ops information, old names and v3 lexicon", () => {
  const violations = [];
  for (const { from, text } of texts) {
    for (const { re, why } of FORBIDDEN) {
      const m = re.exec(text);
      if (m) violations.push(`${from}: /${re.source}/ → "${text.slice(Math.max(0, m.index - 20), m.index + 25)}" (${why})`);
    }
  }
  assert.deepEqual(violations, [], `红线违规（注入即红的判别断言）:\n${violations.join("\n")}`);
});

test("all new product pillars, Tide and domain solutions are covered by name", () => {
  const all = texts.map((t) => t.text).join("\n");
  for (const term of ["千面", "FACET", "Tide", "壹座", "Base", "Platform", "万星", "Constellation", "领域解决方案"]) {
    assert.ok(all.includes(term), `必须覆盖「${term}」`);
  }
  assert.ok(seed.agents.some((a) => a.id === "intro-tide"), "Tide 必须有独立专家");
  assert.ok(seed.agents.some((a) => a.id === "intro-solutions"), "领域解决方案必须有独立专家");
  assert.ok(seed.agents.some((a) => a.id === "intro-facet"), "千面必须有专家");
  assert.ok(seed.agents.some((a) => a.id === "intro-yizuo"), "壹座必须有专家");
  assert.ok(seed.agents.some((a) => a.id === "intro-constellation"), "万星必须有专家");
  assert.equal(seed.fleet.members.length, 6, "前台+五专家=6 岗");
});

test("public lexicon and dated sources are declared", () => {
  const all = texts.map((t) => t.text).join("\n") + "\n" + seed.description;
  assert.ok(all.includes("智能体团队"), "v4 词「智能体团队」必须在场");
  assert.match(seed.description, /finddatatech\.cloud/, "知识来源（官网）必须标注");
  assert.match(seed.description, /2026-12-29/, "总纲版本日期必须标注");
});

test("the front desk carries the explicit routing for domain solutions", () => {
  const guide = seed.agents.find((a) => a.id === "intro-guide");
  assert.ok(guide, "前台岗位 intro-guide 必须存在");
  const p = guide.persona;
  assert.match(p, /法律/, "分诊指令必须覆盖法律领域话题");
  assert.match(p, /领域解决方案专家/, "法律/业务方案必须转给领域解决方案专家");
  assert.match(p, /转[^。]{0,12}领域解决方案专家/, "必须存在显式转交指令");
});

test("no dedicated sub-brand experts; 永忆 stays with 壹座 and scope boundaries stay explicit", () => {
  const ids = seed.agents.map((a) => a.id);
  assert.ok(!ids.some((id) => /xingyan|research|yongyi|memory|lex|wire/.test(id)), "不得为旧子线/永忆单设岗位");
  const yizuo = seed.agents.find((a) => a.id === "intro-yizuo");
  assert.match(yizuo.persona, /永忆/, "永忆（开源记忆体）必须并入壹座专家");
  const solutions = seed.agents.find((a) => a.id === "intro-solutions");
  assert.match(solutions.persona, /不是单体 ERP/, "ERP 边界必须显式说明");
  assert.match(solutions.persona, /不承诺实盘收益/, "交易边界必须显式说明");
  const constellation = seed.agents.find((a) => a.id === "intro-constellation");
  assert.match(constellation.persona, /规划/, "万星模型训练与 Ability 强关联只能标为规划");
});

test("open-source fact + public-only red lines are pinned", () => {
  const guide = seed.agents.find((a) => a.id === "intro-guide");
  assert.match(guide.persona, /开源/, "前台必须说明壹座开源");
  assert.match(guide.persona, /github\.com\/FindDataTechnology\/platform/, "前台必须带公开仓地址");
  for (const a of seed.agents) {
    assert.match(a.persona, /只(?:依据|讲)公开信息|只依据公开信息/, `${a.id} 必须带公开信息限制`);
    assert.match(a.persona, /公开信息里没有/, `${a.id} 必须带资料不足的诚实回复`);
    assert.match(a.persona, /简体/, `${a.id} 必须带简体新命名要求`);
  }
});

test("the team is fully self-carried — six agents, every member a pack-preset", () => {
  assert.equal(seed.agents.length, 6, "六岗全部自载");
  const agentIds = new Set(seed.agents.map((a) => a.id));
  for (const m of seed.fleet.members) {
    assert.equal(m.target.kind, "pack-preset", `成员 ${m.ref} 必须指向包内岗位`);
    assert.equal(m.target.packId, "{{PACK_ID}}", `成员 ${m.ref} 的 packId 必须是 {{PACK_ID}} 占位`);
    assert.ok(agentIds.has(m.target.presetId), `成员 ${m.ref} 的 presetId ${m.target.presetId} 必须是自载 agent`);
    assert.ok(m.cadence == null, `成员 ${m.ref} 为会话型，无节奏（缺省或 null）`);
  }
  assert.ok(seed.agents.every((a) => a.name && a.persona && a.persona.length <= 16 * 1024), "每岗有人名与 persona 且不超 PACK_LIMITS.maxPersonaChars");
});