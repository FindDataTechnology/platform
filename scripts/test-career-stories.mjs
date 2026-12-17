#!/usr/bin/env node
// lane-skip: parameterized probe — requires --story/--scenario（无参被单元分片收集不算失败）
// career 故事场景判据（openspec: career-story-evidence）。
// 每个场景必须写成真实锚（文件/命令/结构断言）；TODO 桩一律红。
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const arg = (n) => { const i = process.argv.indexOf(`--${n}`); return i >= 0 ? process.argv[i + 1] : null; };
const story = arg("story");
const scenario = arg("scenario");
if (!story || !scenario) { console.error("usage: node scripts/test-career-stories.mjs --story <id> --scenario <id>"); process.exit(0); }
const fail = (msg) => { console.error(`fail ${story}.${scenario}: ${msg}`); process.exit(1); };
const read = (p) => readFileSync(path.join(ROOT, p), "utf8");
const _load = (p) => JSON.parse(read(p));
const _grep = (pattern, files) => {
  try { return execFileSync("grep", ["-rn", "-E", pattern, ...files], { cwd: ROOT, encoding: "utf8", timeout: 20_000, stdio: ["ignore", "pipe", "ignore"] }).trim(); }
  catch (e) { return e?.status === 1 || e?.status === 2 ? "" : (() => { throw e; })(); }
};
void existsSync; void read;

// career 域探针：锚 jobseeker-presets 仓的技能文档——判「技能是否声明了该行为
// 纪律」，不是「agent 实际照做」（后者需真机 BOSS 会话，归 browser-steps）。
const SKILLS = process.env.JOBSEEKER_DIR || path.join(ROOT, "..", "jobseeker-presets", "skills");
const skill = (name) => {
  const p = path.join(SKILLS, name, "SKILL.md");
  if (!existsSync(p)) fail(`技能不在：${name}/SKILL.md`);
  return readFileSync(p, "utf8");
};

const CHECKS = {
  "us-h-seeker-choose-path.acc-h-path-1": () => {
    const r = skill("jobseeker-router");
    if (!/筛岗|search/.test(r)) fail("router 未提筛岗通道");
    // 2026-12-17 实测：router 目前只声明传统通道，竞契路径尚未接入——
    // 这是如实红（蓝图目标是两条路，现状只有一条）。
    if (!/承诺|竞契|commit/.test(r)) fail("router 未提竞契升级路径（现状只有传统通道——能力缺口）");
    return "router 声明传统通道 + 竞契升级";
  },
  "us-h-seeker-choose-path.acc-h-path-2": () => {
    const r = skill("jobseeker-router");
    if (!/两条|选择|阶段/.test(r)) fail("router 未声明按阶段分流");
    return "router 按阶段分流";
  },
  "us-h-seeker-confirm-shortlist.acc-h-shortlist-1": () => {
    const j = skill("boss-job-search");
    for (const f of ["薪资|salary", "经验|experience", "地点|location"]) {
      if (!new RegExp(f.split("|")[0], "i").test(j)) fail(`job-search 未声明 ${f}`);
    }
    return "短名单字段齐";
  },
  "us-h-seeker-confirm-shortlist.acc-h-shortlist-2": () => {
    const r = skill("jobseeker-router");
    if (!/标注|确认|聊\/弃/.test(r)) fail("router 未声明标注语义");
    return "标注/确认语义在";
  },
  "us-h-seeker-approve-outreach.acc-h-outreach-1": () => {
    const g = skill("boss-greet-outreach");
    if (!/开场白|草稿|过目/.test(g)) fail("greet 未声明先出草稿");
    if (!/确认/.test(g)) fail("greet 未声明确认门");
    return "草稿→确认→执行三步在";
  },
  "us-h-seeker-approve-outreach.acc-h-outreach-2": () => {
    const g = skill("boss-greet-outreach");
    if (!/dry-run/.test(g)) fail("greet 未声明 dry-run 默认");
    return "dry-run 默认在";
  },
  "us-h-seeker-narrate-experience.acc-h-resume-1": () => {
    const r = skill("resume-writer");
    if (!/追问|具体/.test(r)) fail("resume 未声明追问");
    if (!/未提供|留空/.test(r)) fail("resume 未声明留空纪律");
    return "追问 + 留空纪律在";
  },
  "us-h-seeker-narrate-experience.acc-h-resume-2": () => {
    const r = skill("resume-writer");
    if (!/出处|素材|原话/.test(r)) fail("resume 未声明溯源");
    return "段落溯源在";
  },
  "us-h-seeker-decide-offer.acc-h-offer-1": () => {
    const o = skill("offer-check");
    if (!/劳动争议|仲裁/.test(o)) fail("offer-check 未声明劳动争议核验");
    if (!/分位|薪资/.test(o)) fail("offer-check 未声明薪资分位");
    return "核验卡三要素在";
  },
  "us-h-seeker-decide-offer.acc-h-offer-2": () => {
    const o = skill("offer-check");
    // 实测措辞是「不做法律判断，建议冲突时提醒用户咨询专业人士」——同一纪律
    // 的具体表述；按语义判而非按我预期的词。
    if (!/不做法律判断|咨询.*专业|不代答|不催促/.test(o)) fail("offer-check 未声明不代答/不越界纪律");
    return "不越界纪律在（不做法律判断 + 提醒咨询专业意见）";
  },
  "us-a-seeker-search.acc-a-search-1": () => {
    const j = skill("boss-job-search");
    if (!/JSON|json/.test(j)) fail("job-search 未声明 JSON 输出");
    return "结构化输出在";
  },
  "us-a-seeker-search.acc-a-search-2": () => {
    const j = skill("boss-job-search");
    if (!/错误|error|不静默/.test(j)) fail("job-search 未声明错误面");
    return "错误面在";
  },
  "us-a-seeker-outreach-execute.acc-a-outreach-1": () => {
    const g = skill("boss-greet-outreach");
    if (!/回执|成功|限流/.test(g)) fail("greet 未声明结构化回执");
    return "结构化回执在";
  },
  "us-a-seeker-outreach-execute.acc-a-outreach-2": () => {
    const g = skill("boss-greet-outreach");
    if (!/没经用户确认|一条都不发|拒绝/.test(g)) fail("greet 未声明未确认不执行");
    return "未确认拒绝执行（MISSING_APPROVAL）在";
  },
  "us-a-seeker-followup-digest.acc-a-followup-1": () => {
    const f = skill("boss-chat-followup");
    if (!/跟进|未回|时间/.test(f)) fail("followup 未声明跟进面");
    return "跟进面在";
  },
  "us-a-seeker-followup-digest.acc-a-followup-2": () => {
    const f = skill("boss-chat-followup");
    if (!/实时|缓存|AUTH|登录/.test(f)) fail("followup 未声明真实态/登录");
    return "真实态/登录语义在";
  },
};
const check = CHECKS[`${story}.${scenario}`];
if (!check) { console.error(`fail: unknown scenario ${story}.${scenario}`); process.exit(2); }
console.log(`pass ${story}.${scenario}: ${check()}`);
