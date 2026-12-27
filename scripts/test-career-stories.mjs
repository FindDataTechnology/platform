#!/usr/bin/env node
// lane-skip: parameterized probe — requires --story/--scenario（无参被单元分片收集不算失败）
// career 故事场景判据（openspec: career-story-evidence）。
// 每个场景必须写成真实锚（文件/命令/结构断言）；TODO 桩一律红。
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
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

// career 域探针：锚 jobseeker-presets 仓的技能文档（判「技能是否声明了该行为
// 纪律」）与仓内 career-board 命令的真实输出（看板刷新：两通道合并/空态）。
const SKILLS = process.env.JOBSEEKER_DIR || path.join(ROOT, "..", "jobseeker-presets", "skills");
const skill = (name) => {
  const p = path.join(SKILLS, name, "SKILL.md");
  if (!existsSync(p)) fail(`技能不在：${name}/SKILL.md`);
  return readFileSync(p, "utf8");
};

const runBoardRefresh = (dataDir, out, now) =>
  JSON.parse(
    execFileSync(
      process.execPath,
      [path.join(ROOT, "scripts/career-board.mjs"), "refresh", "--data-dir", dataDir, "--out", out, "--json", "--now", now],
      { cwd: ROOT, encoding: "utf8", timeout: 30_000, stdio: ["ignore", "pipe", "pipe"] },
    ),
  );
const boardKpis = (html) => {
  const map = {};
  for (const m of html.matchAll(/data-kpi="([^"]+)"[^>]*>([^<]*)</g)) map[m[1]] = m[2];
  return map;
};
const boardSection = (html, channel) => {
  const m = html.match(new RegExp(`<section[^>]*data-channel="${channel}"[\\s\\S]*?</section>`));
  if (!m) fail(`看板缺少独立的 ${channel} 通道区块`);
  return m[0];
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
  // ── us-a-board-refresh：两通道合并单文件看板（真实命令输出锚） ──
  "us-a-board-refresh.acc-a-board-1": () => {
    const dir = mkdtempSync(path.join(tmpdir(), "career-board-probe-"));
    try {
      const dataDir = path.join(dir, "data");
      mkdirSync(dataDir, { recursive: true });
      writeFileSync(
        path.join(dataDir, "search.json"),
        JSON.stringify({
          fetched_at: "2026-12-20T08:00:00.000Z",
          jobs: [
            { jobName: "平台工程师", brandName: "甲公司", jobSalary: "20-30K", cityName: "深圳" },
            { jobName: "后端工程师", brandName: "乙公司", jobSalary: "未标", cityName: "深圳" },
          ],
        }),
      );
      writeFileSync(
        path.join(dataDir, "chats.json"),
        JSON.stringify([
          { name: "招聘者A", company: "甲公司", job: "平台工程师", lastFrom: "them", lastAt: "2026-12-21T09:00:00.000Z" },
          { name: "招聘者B", company: "乙公司", job: "后端工程师", lastFrom: "me", lastAt: "2026-12-18T09:00:00.000Z" },
        ]),
      );
      writeFileSync(
        path.join(dataDir, "applied.json"),
        JSON.stringify({ applied: [{ company: "甲公司", job: "平台工程师", status: "已投", date: "2026-12-19" }] }),
      );
      writeFileSync(
        path.join(dataDir, "commitments.json"),
        JSON.stringify({
          commitments: [
            { id: "cm-1", deliver: "交付A", verdict: "pass", state: "active", deadline: "2026-12-31" },
            { id: "cm-2", deliver: "交付B", verdict: "fail", state: "active", deadline: "2026-12-31" },
            { id: "cm-3", deliver: "交付C", verdict: "undecided", stale: true, deadline: "2026-12-31" },
            { id: "cm-4", deliver: "交付D", state: "active", deadline: "2026-12-31" },
          ],
        }),
      );
      const out = path.join(dir, "board.html");
      const now = "2026-12-27T12:00:00.000Z";
      const report = runBoardRefresh(dataDir, out, now);
      if (!report.ok || report.empty !== false) fail("刷新结果应为有数据（ok 且 empty=false）");
      const t = report.channels?.traditional?.counts ?? {};
      const c = report.channels?.commitment?.counts ?? {};
      if (t.search !== 2 || t.chats !== 2 || t.applied !== 1) fail(`传统通道计数与输入不符：${JSON.stringify(t)}`);
      if (c.commitments !== 4 || c.pass !== 1 || c.fail !== 1 || c.undecided !== 1 || c.pending !== 1 || c.stale !== 1) {
        fail(`承诺通道计数与输入不符：${JSON.stringify(c)}`);
      }
      if (report.totals?.all !== 9) fail(`合计计数应为 9：${JSON.stringify(report.totals)}`);
      if (!existsSync(out)) fail("未生成单文件 HTML");
      const html = readFileSync(out, "utf8");
      if (!/^<!doctype html>/i.test(html) || !/<style>/.test(html)) fail("HTML 非自包含单文件（缺 doctype/style）");
      if (/<(?:link|script|img)[^>]+(?:src|href)\s*=\s*["']https?:/i.test(html) || /https?:\/\//.test(html)) {
        fail("HTML 引用了外部资源，不是单文件看板");
      }
      // 数字与命令 JSON 输出逐项一致
      const kpis = boardKpis(html);
      const expected = {
        "traditional.search": t.search,
        "traditional.chats": t.chats,
        "traditional.applied": t.applied,
        "commitment.commitments": c.commitments,
        "commitment.pass": c.pass,
        "commitment.fail": c.fail,
        "commitment.undecided": c.undecided,
        "commitment.pending": c.pending,
        "commitment.stale": c.stale,
        "total.all": report.totals.all,
      };
      for (const [k, v] of Object.entries(expected)) {
        if (kpis[k] !== String(v)) fail(`KPI ${k} 页面上是 ${kpis[k] ?? "(缺失)"}，JSON 输出是 ${v}`);
      }
      // 两通道分开区块并各自标注来源，记录不跨通道
      const trad = boardSection(html, "traditional");
      const comm = boardSection(html, "commitment");
      for (const src of ["boss search --json", "boss chat --json", "boss applied --json"]) {
        if (!trad.includes(src)) fail(`传统通道区块未标注来源 ${src}`);
      }
      if (!comm.includes("承诺登记账") || !comm.includes("commitments.json")) fail("承诺通道区块未标注承诺来源");
      if (trad.includes("交付A") || comm.includes("平台工程师")) fail("两通道数据混排，未按通道分开");
      return "单文件 HTML；KPI 与 --json 逐项一致；两通道分区并标来源";
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
  "us-a-board-refresh.acc-a-board-2": () => {
    const dir = mkdtempSync(path.join(tmpdir(), "career-board-empty-probe-"));
    try {
      const dataDir = path.join(dir, "empty-data");
      mkdirSync(dataDir, { recursive: true });
      const out = path.join(dir, "empty.html");
      const now = "2026-12-27T12:34:56.000Z";
      const report = runBoardRefresh(dataDir, out, now);
      if (report.empty !== true) fail("无数据目录刷新应识别为空态");
      if (report.generatedAt !== now) fail(`刷新时间应为 ${now}，实际 ${report.generatedAt}`);
      if (report.dataTime !== now || report.dataTimeSource !== "refresh") fail("空态必须以刷新时间注明数据时间");
      const allCounts = [
        ...Object.values(report.channels?.traditional?.counts ?? {}),
        ...Object.values(report.channels?.commitment?.counts ?? {}),
        report.totals?.all,
      ];
      if (!allCounts.length || allCounts.some((n) => n !== 0)) fail(`空态计数必须全为 0：${JSON.stringify(allCounts)}`);
      const html = readFileSync(out, "utf8");
      if (!html.includes('data-empty-state="true"')) fail("空态页面缺少空态标记");
      if (!/暂无本地数据/.test(html)) fail("空态页面缺少空态说明");
      if (!html.includes(now)) fail("空态页面未注明数据时间");
      const kpis = boardKpis(html);
      if (!Object.keys(kpis).length || Object.values(kpis).some((v) => v !== "0")) fail("空态页面 KPI 出现非 0 数字（造数）");
      return "空态看板全 0 不造数，标注数据时间（刷新时间）";
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
};
const check = CHECKS[`${story}.${scenario}`];
if (!check) { console.error(`fail: unknown scenario ${story}.${scenario}`); process.exit(2); }
console.log(`pass ${story}.${scenario}: ${check()}`);
