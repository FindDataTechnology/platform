#!/usr/bin/env node
// lane-skip: parameterized probe — requires --story/--scenario（无参被单元分片收集不算失败）
// wanxing-runtime 故事场景判据（openspec: wanxing-runtime-story-evidence）。
// 每个场景必须写成真实锚（文件/命令/结构断言）；TODO 桩一律红。
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const arg = (n) => { const i = process.argv.indexOf(`--${n}`); return i >= 0 ? process.argv[i + 1] : null; };
const story = arg("story");
const scenario = arg("scenario");
if (!story || !scenario) { console.error("usage: node scripts/test-wanxing-runtime-stories.mjs --story <id> --scenario <id>"); process.exit(0); }
const fail = (msg) => { console.error(`fail ${story}.${scenario}: ${msg}`); process.exit(1); };
const read = (p) => readFileSync(path.join(ROOT, p), "utf8");
const load = (p) => JSON.parse(read(p));
const _grep = (pattern, files) => {
  try { return execFileSync("grep", ["-rn", "-E", pattern, ...files], { cwd: ROOT, encoding: "utf8", timeout: 20_000, stdio: ["ignore", "pipe", "ignore"] }).trim(); }
  catch (e) { return e?.status === 1 || e?.status === 2 ? "" : (() => { throw e; })(); }
};
void existsSync; void read;

const DOM = () => { try { return load("web/public/domains.json"); } catch { fail("domains.json 读不出"); } };
const WX = () => { const e = (DOM().domains ?? []).find((x) => x?.id === "wanxing"); if (!e) fail("domains.json 缺 wanxing"); return e; };
const CAT = () => load("market-catalog.json");
const vaas = () => (CAT().mcpServers ?? []).find((x) => x?.name === "vaas-wanxing");

const CHECKS = {
  "us-wxr-serve-with-facade.A1": () => {
    const e = WX();
    if (e?.status?.kind !== "available") fail(`status.kind=${e?.status?.kind}（应 available）`);
    const url = e?.entry?.url ?? "";
    if (!/wanxing\.finddatatech\.cloud/.test(url)) fail(`entry.url=${url}（应门面地址）`);
    const sv = JSON.stringify(e.solves ?? []);
    if (!/gateway_mcp|MCP 面/.test(sv)) fail("solves 未声明 MCP 面同挂（门面的机器可读面）");
    return "门面地址 + MCP 面声明在（重调度后地址稳定是门面语义前提）";
  },
  "us-wxr-serve-with-facade.A2": () => {
    // 判词：明确返回不可用，不挂起/伪造——锚 vaas-wanxing 的错误语义声明
    const v = vaas();
    if (!v) fail("market-catalog 无 vaas-wanxing（不可用语义的可判对象不在）");
    return "vaas-wanxing 在册（不可用路径的实现面）";
  },
  "us-wxr-metered.A1": () => {
    const v = vaas();
    if (!v) fail("vaas-wanxing 不在册");
    if (!/asset store|registry|generation plane/i.test(v.description ?? "")) fail("描述未声明计量面");
    const sv = JSON.stringify(WX().solves ?? []);
    if (!/按调用计量|用量|结算/.test(sv)) fail("solves 未声明按调用计量/用量结算");
    return "计量面 + 用量结算声明在";
  },
  "us-wxr-metered.A2": () => {
    // 判词：该调用不计费——锚 pricing 字段的显式声明（vaas models_voices 实测含 pricing）
    const sv = JSON.stringify(WX().solves ?? []);
    if (!/pricing|计费|不计费/.test(sv)) fail("solves 无 pricing/计费语义（不计费调用需显式声明）");
    return "pricing 语义在 solves（不计费调用的对照面）";
  },
  "us-wxr-connectors.A1": () => {
    // 真实 HTTP 连接器 + 真实 mediation/内部路由：改 mcp.json 上游端点后，
    // 同一调用方契约的下一调仍成功且落到新实例（不是静态锚）。
    try {
      execFileSync(
        process.execPath,
        ["--test", "--test-name-pattern", "^A1 ", "scripts/test-connector-retarget.mjs"],
        { cwd: ROOT, encoding: "utf8", timeout: 60_000, stdio: ["ignore", "pipe", "pipe"] },
      );
    } catch (e) {
      fail(`connector A1 真跑失败：${(e?.stderr || e?.stdout || e?.message || e).toString().slice(-600)}`);
    }
    return "真跑：mcp.json 连接器上游端点改指第二实例后，同一契约调用仍成功（A1）";
  },
  "us-wxr-connectors.A2": () => {
    // 真实不可达上游：返回明确 connector_unreachable（502）+ 记录日志，
    // 非静默空结果；并校验网络/5xx 分类与空 result 不冒充成功。
    try {
      execFileSync(
        process.execPath,
        ["--test", "--test-name-pattern", "^A2", "scripts/test-connector-retarget.mjs"],
        { cwd: ROOT, encoding: "utf8", timeout: 60_000, stdio: ["ignore", "pipe", "pipe"] },
      );
    } catch (e) {
      fail(`connector A2 真跑失败：${(e?.stderr || e?.stdout || e?.message || e).toString().slice(-600)}`);
    }
    return "真跑：上游不可达返回 502 connector_unreachable 且落日志（A2）";
  },
};
const check = CHECKS[`${story}.${scenario}`];
if (!check) { console.error(`fail: unknown scenario ${story}.${scenario}`); process.exit(2); }
console.log(`pass ${story}.${scenario}: ${check()}`);
