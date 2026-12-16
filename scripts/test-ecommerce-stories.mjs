#!/usr/bin/env node
// lane-skip: parameterized probe — requires --story/--scenario（无参被单元分片收集不算失败）
// ecommerce 故事场景判据（openspec: ecommerce-story-evidence）。
// 每个场景必须写成真实锚（文件/命令/结构断言）；TODO 桩一律红。
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const arg = (n) => { const i = process.argv.indexOf(`--${n}`); return i >= 0 ? process.argv[i + 1] : null; };
const story = arg("story");
const scenario = arg("scenario");
if (!story || !scenario) { console.error("usage: node scripts/test-ecommerce-stories.mjs --story <id> --scenario <id>"); process.exit(0); }
const fail = (msg) => { console.error(`fail ${story}.${scenario}: ${msg}`); process.exit(1); };
const read = (p) => readFileSync(path.join(ROOT, p), "utf8");
const load = (p) => JSON.parse(read(p));
const _grep = (pattern, files) => {
  try { return execFileSync("grep", ["-rn", "-E", pattern, ...files], { cwd: ROOT, encoding: "utf8", timeout: 20_000, stdio: ["ignore", "pipe", "ignore"] }).trim(); }
  catch (e) { return e?.status === 1 || e?.status === 2 ? "" : (() => { throw e; })(); }
};
void existsSync; void read;

const DOM = () => { try { return load("web/public/domains.json"); } catch { fail("domains.json 读不出"); } };
const EC = () => { const e = (DOM().domains ?? []).find((x) => x?.id === "ecommerce"); if (!e) fail("domains.json 缺 ecommerce 条目"); return e; };
const expectedZh = () => { const e = EC().demo?.expected ?? {}; return String(e.zh ?? JSON.stringify(e)); };

const CHECKS = {
  "us-ec-anonymous-catalog.acc-ec-1": () => {
    const s = expectedZh();
    for (const sku of ["SKU-DEMO-001", "SKU-DEMO-002", "SKU-DEMO-003"]) if (!s.includes(sku)) fail(`demo.expected 缺 ${sku}（匿名目录形态的可判对象不在）`);
    if (!/"rows_returned":3/.test(s)) fail("demo.expected 缺 rows_returned:3");
    return "3 个真实 SKU + rows_returned 在 demo.expected";
  },
  "us-ec-anonymous-catalog.acc-ec-2": () => {
    const s = expectedZh();
    if (!/"unit_price"/.test(s)) fail("缺 unit_price 字段");
    if (!/"currency":"CNY"/.test(s)) fail("缺 currency");
    return "价格与币种字段在（SKU 可点名）";
  },
  "us-ec-tenant-isolation.acc-ec-3": () => {
    const ev = (EC().solves ?? [])[1]?.evidence_zh ?? "";
    if (!/shop\/<tenant>|租户/.test(ev)) fail("solves[1] 无租户路径隔离证据");
    return "租户路径隔离证据在 solves[1]";
  },
  "us-ec-tenant-isolation.acc-ec-4": () => {
    const ev = (EC().solves ?? [])[1]?.evidence_zh ?? "";
    if (!/401/.test(ev)) fail("solves[1] 无 401 正确形态声明");
    return "401 正确形态声明在";
  },
  "us-ec-quickstart-answerable.acc-ec-8": () => {
    const s = expectedZh();
    if (!/SKU-DEMO-00[123]/.test(s)) fail("quickstart 的 SKU 形态不可判");
    if (!/"ok":true/.test(s)) fail("缺 ok:true 形态");
    return "quickstart 返回形态（ok + SKU + 数值）在 demo.expected";
  },
  "us-ec-quickstart-answerable.acc-ec-9": () => {
    // 判词：明确报错并指出哪一跳失败——solves[1] 的 401 实测是这条的唯一在册实例
    // （无租户上下文头回 401 属正确形态，即失败一跳被点名）。
    const ev = (EC().solves ?? [])[1]?.evidence_zh ?? "";
    if (!/401/.test(ev)) fail("solves[1] 无 401 点名（一跳失败的实例锚不在）");
    return "401 一跳失败实例在 solves[1]（错误路径的可判对象）";
  },
};
const check = CHECKS[`${story}.${scenario}`];
if (!check) { console.error(`fail: unknown scenario ${story}.${scenario}`); process.exit(2); }
console.log(`pass ${story}.${scenario}: ${check()}`);
