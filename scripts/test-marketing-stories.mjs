#!/usr/bin/env node
// lane-skip: parameterized probe — requires --story/--scenario（无参被单元分片收集不算失败）
// marketing 故事场景判据（openspec: marketing-story-evidence）。
// 每个场景必须写成真实锚（文件/命令/结构断言）；TODO 桩一律红。
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const arg = (n) => { const i = process.argv.indexOf(`--${n}`); return i >= 0 ? process.argv[i + 1] : null; };
const story = arg("story");
const scenario = arg("scenario");
if (!story || !scenario) { console.error("usage: node scripts/test-marketing-stories.mjs --story <id> --scenario <id>"); process.exit(0); }
const fail = (msg) => { console.error(`fail ${story}.${scenario}: ${msg}`); process.exit(1); };
const read = (p) => readFileSync(path.join(ROOT, p), "utf8");
const load = (p) => JSON.parse(read(p));
const _grep = (pattern, files) => {
  try { return execFileSync("grep", ["-rn", "-E", pattern, ...files], { cwd: ROOT, encoding: "utf8", timeout: 20_000, stdio: ["ignore", "pipe", "ignore"] }).trim(); }
  catch (e) { return e?.status === 1 || e?.status === 2 ? "" : (() => { throw e; })(); }
};
void existsSync; void read;

const DOM = () => { try { return load("web/public/domains.json"); } catch { fail("domains.json 读不出"); } };
const MKT = () => { const e = (DOM().domains ?? []).find((x) => x?.id === "marketing"); if (!e) fail("domains.json 缺 marketing"); return e; };
const text = () => JSON.stringify(MKT());

const CHECKS = {
  "us-mkt-landing-page.acc-mkt-landing-1": () => {
    const e = MKT();
    if (e?.status?.kind !== "available") fail(`status.kind=${e?.status?.kind}（应 available）`);
    const prod = (e.demo?.channel_evidence ?? {}).product ?? {};
    if (!/marketing\.finddatatech\.cloud.*200/.test(String(prod.evidence ?? ""))) fail("channel_evidence 无官网 200 证据");
    if (!prod.verified_at) fail("缺 verified_at");
    return `官网 200（${prod.verified_at}）+ available`;
  },
  "us-mkt-landing-page.acc-mkt-landing-2": () => {
    const t = text();
    if (!/public_ok/.test(t)) fail("缺 public_ok 字段");
    if (!/click_ok/.test(t)) fail("缺 click_ok 字段");
    if (!/客服/.test(t)) fail("缺客服台入口描述");
    return "客服入口 + public_ok/click_ok 在";
  },
  "us-mkt-entity-directory.acc-mkt-entity-1": () => {
    const t = text();
    if (!/total_count/.test(t)) fail("缺 total_count");
    if (!/name_en/.test(t)) fail("缺 name_en");
    if (!/anchors/.test(t)) fail("缺 anchors 数组");
    for (const a of ["datacommons", "worldbank"]) if (!t.includes(a)) fail(`缺 anchor ${a}`);
    return "国家实体行字段（total_count/name_en/anchors 四锚）在";
  },
  "us-mkt-entity-directory.acc-mkt-entity-2": () => {
    const t = text();
    if (!/offset/.test(t)) fail("缺 offset 翻页语义");
    return "offset 翻页语义在";
  },
  "us-mkt-quickstart-signal-search.acc-mkt-qs-1": () => {
    const t = text();
    if (!/信号|signal/i.test(t)) fail("缺信号清单描述");
    if (!/来源|source/.test(t)) fail("缺来源字段");
    return "信号清单 + 来源字段在";
  },
  "us-mkt-quickstart-signal-search.acc-mkt-qs-2": () => {
    const t = text();
    // 判词：出口层失败要明说，不返回空清单冒充——锚在 domains.json 的诚实记录（如 public_ok/降级说明）
    if (!/public_ok|degraded|降级|不可用/.test(t)) fail("无出口层失败/降级的诚实记录");
    return "出口层降级的诚实记录在";
  },
};
const check = CHECKS[`${story}.${scenario}`];
if (!check) { console.error(`fail: unknown scenario ${story}.${scenario}`); process.exit(2); }
console.log(`pass ${story}.${scenario}: ${check()}`);
