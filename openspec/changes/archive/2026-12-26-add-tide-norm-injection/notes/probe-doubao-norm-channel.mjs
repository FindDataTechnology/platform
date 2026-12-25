#!/usr/bin/env node
// 探针：规范承载技能是否真的进了「要发给 doubao 的提示词」。
//
// 判点（不是本地单测，走 paas 的真实实现）：
//   facet/cli/facet.js::buildPackSystemPrompt  —— 真实系统提示组装函数
//   facet/cli/facet.js::packSkillBudget        —— 真实预算裁剪函数
// 输入：fleet-packs 真身 manifest（运行时真身，不是 template）。
//
// doubao 的投递通道（facet.js:6777-6791 实测注释）：
//   ACP_HONORS_META_SYSTEM_PROMPT = new Set(["claude","acp"])
//   → doubao 不在集合内 ⇒ systemPrompt 被 prepend 进 prompt 文本
//     `${systemPrompt}\n\n---\n\n${prompt}`
//   所以「systemPrompt 里有没有 _Avoid_」等价于「doubao 模型输入里有没有 _Avoid_」。
//
// 用法：node openspec/changes/add-tide-norm-injection/notes/probe-doubao-norm-channel.mjs
// 退出码：0 = 四岗 prompt 都含承载技能正文；1 = 有岗缺；2 = 环境错误（pack 不在）。

import { readFileSync, existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, "../../../..");
const PACK_DIR = process.env.FLEET_PACKS_ROOT
  ? path.join(process.env.FLEET_PACKS_ROOT, "tide/tide-coding-roles")
  : path.resolve(REPO, "../fleet-packs/tide/tide-coding-roles");
const MANIFEST = path.join(PACK_DIR, "manifest.json");

if (!existsSync(MANIFEST)) {
  console.error(`probe: pack manifest missing: ${MANIFEST} → rc=2（环境错误，不当绿）`);
  process.exit(2);
}

const { buildPackSystemPrompt, packSkillBudget } = await import(
  path.join(REPO, "facet/cli/facet.js")
);

const manifest = JSON.parse(readFileSync(MANIFEST, "utf8"));
const pack = {
  id: manifest.id ?? "tide-coding-roles",
  name: manifest.name ?? "潮汐开发舰队",
  version: manifest.version ?? "?",
  source: { kind: "local", path: PACK_DIR },
};
const skillIndex = new Map((manifest.skills ?? []).map((s) => [s.name, s]));

const TARGET = ["tide-implementer", "tide-reviewer", "tide-verifier", "tide-proposer"];
const CONTROL = ["tide-dispatch", "tide-steward"];

function compose(agentId) {
  const agent = (manifest.agents ?? []).find((a) => a.id === agentId);
  if (!agent) return null;
  const declared = (agent.resources?.skills ?? []).map(String);
  const skills = declared.map((name) => {
    const s = skillIndex.get(name);
    return {
      name,
      description: s?.description ?? "",
      body: s?.content ?? null,
      bodySource: s?.content ? "manifest" : "missing",
      files: [],
    };
  });
  const persona = { text: agent.persona ?? "", source: "manifest" };
  const root = path.join(PACK_DIR, "agents", agentId);
  const skillBudget = packSkillBudget({ pack, agent, persona, skills, root });
  const systemPrompt = buildPackSystemPrompt({
    pack, agent, persona, skills, mcpTools: [], mcpServers: [], root, skillBudget,
  });
  return { agent, skills, systemPrompt, skillBudget };
}

const carrier = skillIndex.get("tide-norm-carrier");
console.log(`pack manifest: ${MANIFEST}`);
console.log(`carrier body chars: ${carrier ? carrier.content.length : "MISSING"}（spec 上限 2500）`);

let bad = 0;
for (const id of [...TARGET, ...CONTROL]) {
  const c = compose(id);
  if (!c) { console.log(`\n[${id}] NOT IN PACK`); bad++; continue; }
  const hasAvoid = c.systemPrompt.includes("_Avoid_");
  const hasOwner = c.systemPrompt.includes("集群主人");
  const hasCarrierBody = c.systemPrompt.includes("词汇（受闸副本");
  const injectedChars = c.systemPrompt.length;
  const used = c.skillBudget.usedChars;
  const excluded = (c.skillBudget.excluded ?? []).map((e) => e.name);
  const isTarget = TARGET.includes(id);
  const ok = isTarget ? (hasAvoid && hasOwner && hasCarrierBody) : true;
  if (!ok) bad++;
  console.log(
    `\n[${id}] ${isTarget ? "TARGET" : "CONTROL"} ${ok ? "OK" : "MISSING"}` +
    `\n  skills=${c.skills.map((s) => s.name).join(",")}` +
    `\n  systemPrompt chars=${injectedChars} usedChars=${used} budget=${c.skillBudget.budgetChars} excluded=[${excluded.join(",")}]` +
    `\n  contains _Avoid_=${hasAvoid} 集群主人=${hasOwner} carrierBody=${hasCarrierBody}`,
  );
  if (isTarget) {
    // doubao 投递通道等价物（facet.js:6788-6791 promptForHarness）
    const prompt = "巡检：请按岗位职责回应";
    const doubaoInput = `${c.systemPrompt}\n\n---\n\n${prompt}`;
    console.log(`  → doubao 模型输入含 _Avoid_=${doubaoInput.includes("_Avoid_")}（prompt 前缀 ${c.systemPrompt.length} 字）`);
  }
}

console.log(`\nRESULT: ${bad === 0 ? "PASS" : "FAIL"}（四岗承载正文均在 systemPrompt 中）`);
process.exit(bad === 0 ? 0 : 1);
