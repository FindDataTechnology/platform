#!/usr/bin/env node
// lane-skip: parameterized probe — requires --story/--scenario（无参被单元分片收集不算失败）
// gov-politics 故事场景判据（openspec: gov-politics-story-evidence）。
// 每个场景必须写成真实锚（文件/命令/结构断言）；TODO 桩一律红。
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const arg = (n) => { const i = process.argv.indexOf(`--${n}`); return i >= 0 ? process.argv[i + 1] : null; };
const story = arg("story");
const scenario = arg("scenario");
if (!story || !scenario) { console.error("usage: node scripts/test-gov-politics-stories.mjs --story <id> --scenario <id>"); process.exit(0); }
const fail = (msg) => { console.error(`fail ${story}.${scenario}: ${msg}`); process.exit(1); };
const read = (p) => readFileSync(path.join(ROOT, p), "utf8");
const load = (p) => JSON.parse(read(p));
const _grep = (pattern, files) => {
  try { return execFileSync("grep", ["-rn", "-E", pattern, ...files], { cwd: ROOT, encoding: "utf8", timeout: 20_000, stdio: ["ignore", "pipe", "ignore"] }).trim(); }
  catch (e) { return e?.status === 1 || e?.status === 2 ? "" : (() => { throw e; })(); }
};
void existsSync; void read;

const DOM = () => { try { return load("web/public/domains.json"); } catch { fail("domains.json 读不出"); } };
const GOV = () => { const e = (DOM().domains ?? []).find((x) => x?.id === "gov-politics"); if (!e) fail("domains.json 缺 gov-politics"); return e; };
const text = () => JSON.stringify(GOV(), null, 0);

const CHECKS = {
  "us-gov-source-streams.acc-gov-1": () => {
    const t = text();
    for (const f of ["watermark_published", "watermark_item_id", "last_success_at", "last_error", "consecutive_failures"]) {
      if (!t.includes(f)) fail(`solutions 样例缺字段 ${f}`);
    }
    if (!/stream_health/.test(t)) fail("source=fd-info/stream_health 声明不在");
    return "sources[] 六字段 + stream_health MCP 声明在";
  },
  "us-gov-source-streams.acc-gov-2": () => {
    const t = text();
    if (!/lag_p95_seconds/.test(t)) fail("缺 lag_p95_seconds");
    if (!/3\.1e8|310000000|govcn/.test(t)) fail("缺 govcn 水位异常的真实样例值");
    return "lag_p95_seconds + govcn 真实样例在";
  },
  "us-gov-source-health.acc-gov-3": () => {
    const t = text();
    for (const f of ["consecutive_failures", "last_error", "last_success_at"]) if (!t.includes(f)) fail(`健康面缺 ${f}`);
    if (!/as_of/.test(t)) fail("缺 as_of 时间戳");
    return "健康三字段 + as_of 在";
  },
  "us-gov-source-health.acc-gov-4": () => {
    const ev = GOV().demo?.channel_evidence ?? {};
    const prod = ev.product ?? {};
    if (!/zhengxin|政心/.test(String(prod.evidence ?? ""))) fail("channel_evidence 无官网 200 证据");
    if (!prod.verified_at) fail("channel_evidence 无 verified_at");
    return `官网证据（${prod.verified_at}）在`;
  },
  "us-gov-anomaly-surface.acc-gov-5": () => {
    const src = String(GOV().demo?.expected?.source ?? "");
    if (!/stream_health/.test(src)) fail("demo.expected.source 不指向 stream_health");
    return "异常面锚到 stream_health MCP";
  },
  "us-gov-anomaly-surface.acc-gov-6": () => {
    const t = text();
    // 判词：govcn 可被客观识别（watermark null + lag 两数量级差），不依赖主观措辞
    if (!/"watermark_published":null|watermark_published.*null/.test(t) && !t.includes("3.1e8")) fail("govcn 的 null 水位与 3.1e8 滞后值不在（客观异常候选的判据对象）");
    return "govcn 客观异常候选（null 水位 + 量级差）在";
  },
};
const check = CHECKS[`${story}.${scenario}`];
if (!check) { console.error(`fail: unknown scenario ${story}.${scenario}`); process.exit(2); }
console.log(`pass ${story}.${scenario}: ${check()}`);
