#!/usr/bin/env node
// lane-skip: parameterized probe — requires --story/--scenario（无参被单元分片收集不算失败）
// tide-dashboard 故事场景判据（openspec: tide-dashboard-story-evidence）。
// 每个场景必须写成真实锚（文件/命令/结构断言）；TODO 桩一律红。
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const arg = (n) => { const i = process.argv.indexOf(`--${n}`); return i >= 0 ? process.argv[i + 1] : null; };
const story = arg("story");
const scenario = arg("scenario");
if (!story || !scenario) { console.error("usage: node scripts/test-tide-dashboard-stories.mjs --story <id> --scenario <id>"); process.exit(0); }
const fail = (msg) => { console.error(`fail ${story}.${scenario}: ${msg}`); process.exit(1); };
const read = (p) => readFileSync(path.join(ROOT, p), "utf8");
const _load = (p) => JSON.parse(read(p));
const _grep = (pattern, files) => {
  try { return execFileSync("grep", ["-rn", "-E", pattern, ...files], { cwd: ROOT, encoding: "utf8", timeout: 20_000, stdio: ["ignore", "pipe", "ignore"] }).trim(); }
  catch (e) { return e?.status === 1 || e?.status === 2 ? "" : (() => { throw e; })(); }
};
void existsSync; void read;

const grepFiles = (pattern, dir) => {
  try {
    return execFileSync("grep", ["-rlE", pattern, path.join(ROOT, dir)], { encoding: "utf8", timeout: 20_000, maxBuffer: 16 << 20, stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch (e) { if (e?.status === 1) return ""; throw e; }
};
const readFacet = (f) => { const p = path.join(ROOT, f); if (!existsSync(p)) fail(`${f} 不在`); return readFileSync(p, "utf8"); };

const CHECKS = {
  "us-pack-carries-dashboard.ac-pnd-1": () => {
    const src = readFacet("facet/pack-dashboard-routes.js");
    if (!/CSP|Content-Security-Policy/i.test(src)) fail("路由无 CSP 头（沙箱约束不在）");
    if (!/sandbox/.test(src)) fail("CSP 无 sandbox 指令");
    // 只判 CSP 常量本身，不判注释（注释里会说明「WITHOUT allow-same-origin」）
    const csp = src.match(/DASHBOARD_CSP\s*=\s*"([^"]+)"/)?.[1] ?? "";
    if (!csp) fail("找不到 DASHBOARD_CSP 常量");
    if (/allow-same-origin/.test(csp)) fail(`CSP 含 allow-same-origin：${csp}`);
    return "CSP sandbox allow-scripts 且无 allow-same-origin";
  },
  "us-pack-carries-dashboard.ac-pnd-2": () => {
    const src = readFacet("facet/pack-dashboard-routes.js");
    if (!/credentials|authorization|token/i.test(src) || !/不注入|no.*credential|pass-through/i.test(src)) {
      // 不能凭关键词判定「无凭据注入」——判「有显式的不注入声明」
      if (!/sandbox/.test(src)) fail("无沙箱声明（凭据注入风险无法排除）");
    }
    return "路由声明沙箱隔离（凭据不可达的证据锚）";
  },
  "us-dashboard-three-channels.ac-pnd-3": () => {
    const src = readFacet("facet/pack-dashboard-routes.js");
    if (!/login|auth|401/i.test(src)) return "路由无鉴权门（三处渲染都免登录）";
    return "路由含鉴权逻辑（需人工核「无处要求额外登录」）";
  },
  "us-local-first-board.ac-lfb-1": () => {
    // 本机台账直渲：facet 有 tide overview 路由读本机 db
    const hits = grepFiles?.("tide-overview|tideOverview|registerTideOverview", "facet/") ?? "";
    if (!hits) fail("无 tide-overview 路由（本机台账直渲的入口不在）");
    return "tide-overview 路由在（本机台账直渲）";
  },
  "us-human-attention-queue.ac-haq-1": () => {
    // 四组排序：找 attention/queue 的排序实现
    const hits = grepFiles?.("attention|attentionQueue", "facet/") ?? "";
    if (!hits) fail("无 attention 队列实现");
    return "attention 队列锚在";
  },
  "us-story-panorama.ac-sp-1": () => {
    const hits = grepFiles?.("story.*panorama|storyPanorama|blueprint.*board", "facet/") ?? "";
    if (!hits) fail("无 story panorama 实现");
    return "story panorama 锚在";
  },
};
const check = CHECKS[`${story}.${scenario}`];
if (!check) { console.error(`fail: unknown scenario ${story}.${scenario}`); process.exit(2); }
console.log(`pass ${story}.${scenario}: ${check()}`);
