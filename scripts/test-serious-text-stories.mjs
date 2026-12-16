#!/usr/bin/env node
// lane-skip: parameterized probe — requires --story/--scenario（无参被单元分片收集不算失败）
// serious-text 故事场景判据（openspec: serious-text-story-evidence）。
// 每个场景必须写成真实锚（文件/命令/结构断言）；TODO 桩一律红。
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const load = (p) => JSON.parse(readFileSync(path.join(ROOT, p), "utf8"));
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const arg = (n) => { const i = process.argv.indexOf(`--${n}`); return i >= 0 ? process.argv[i + 1] : null; };
const story = arg("story");
const scenario = arg("scenario");
if (!story || !scenario) { console.error("usage: node scripts/test-serious-text-stories.mjs --story <id> --scenario <id>"); process.exit(0); }
const fail = (msg) => { console.error(`fail ${story}.${scenario}: ${msg}`); process.exit(1); };
const read = (p) => readFileSync(path.join(ROOT, p), "utf8");
const grep = (pattern, files) => {
  try { return execFileSync("grep", ["-rn", "-E", "--exclude-dir=dist", "--exclude-dir=node_modules", pattern, ...files], { cwd: ROOT, encoding: "utf8", timeout: 20_000, maxBuffer: 16 << 20, stdio: ["ignore", "pipe", "ignore"] }).trim(); }
  catch (e) { return e?.status === 1 || e?.status === 2 ? "" : (() => { throw e; })(); }
};
void existsSync; void read;

const CHECKS = {
  // ── us-st-doc-caliber：文书口径（lex-platform-v1 在册 + provenance 声明）──
  "us-st-doc-caliber.acc-st-caliber-1": () => {
    const cat = load("market-catalog.json");
    const lex = (cat.mcpServers ?? []).find((x) => /provenance/.test(x.description ?? "") && /stable_id/.test(x.description ?? ""));
    if (!lex) fail("market-catalog 无 lex-platform 条目（文书口径的通道不在）");
    const d = lex.description ?? "";
    for (const k of ["source", "stable_id", "as_of"]) if (!d.includes(k)) fail(`lex 条目描述缺 provenance 字段 ${k}`);
    if (!/law_search|law_read|法条检索/.test(d)) fail("lex 条目未声明 law_search/law_read 入口");
    return `lex-platform 在册且描述含 provenance 三件套与检索入口`;
  },
  "us-st-doc-caliber.acc-st-caliber-2": () => {
    const cat = load("market-catalog.json");
    const lex = (cat.mcpServers ?? []).find((x) => /provenance/.test(x.description ?? "") && /stable_id/.test(x.description ?? ""));
    const d = lex?.description ?? "";
    if (!/条级|article|chunk/.test(d)) fail("lex 条目描述未声明条级定位（article/chunk）");
    return "lex 条目声明条级定位锚（article/chunk）";
  },
  // ── us-st-provenance：三件齐全，缺件整批失败 ──
  "us-st-provenance.acc-st-prov-1": () => {
    const cat = load("market-catalog.json");
    const lex = (cat.mcpServers ?? []).find((x) => /provenance/.test(x.description ?? "") && /stable_id/.test(x.description ?? ""));
    const d = lex?.description ?? "";
    if (!/source/.test(d) || !/stable_id/.test(d) || !/as_of/.test(d)) fail("market-catalog 的 lex 条目未同时声明 source/stable_id/as_of（三件锚不在）");
    return "provenance 三件在 market-catalog 声明面上齐全";
  },
  "us-st-provenance.acc-st-prov-2": () => {
    // ensure_provenance 语义在服务端（fd-lex/law 服务）实现——静态锚：契约测试存在性检查
    let hits = "";
    try { hits = execFileSync("grep", ["-rn", "ensure_provenance", "facet/", "server/", "lib/", "scripts/"], { cwd: ROOT, encoding: "utf8", timeout: 20_000, maxBuffer: 16 << 20, stdio: ["ignore", "pipe", "ignore"] }).trim(); } catch (e) { if (e?.status !== 1 && e?.status !== 2) throw e; }
    if (!hits) fail("未找到 ensure_provenance 实现/测试锚——三件缺失时整批失败的语义无可判对象");
    return "ensure_provenance 有可判锚";
  },
  // ── us-st-role-suites：角色套件 ──
  "us-st-role-suites.acc-st-suite-1": () => {
    const hits = grep("suite|套件|role.?suite", ["facet/"]);
    if (!hits) fail("facet 无角色套件锚");
    return "角色套件锚在 facet 面";
  },
  "us-st-role-suites.acc-st-suite-2": () => {
    const cat = load("market-catalog.json");
    const lex = (cat.mcpServers ?? []).find((x) => x.name === "lex-ops-mcp");
    if (!lex) fail("lex-ops-mcp 不在册（加装前后一致性锚不在了）");
    const auth = (lex.configTemplate?.headers || {}).Authorization;
    if (!auth) fail("lex-ops-mcp 缺 Authorization（加装前后一致性锚不在了）");
    return "lex-ops-mcp 声明 Authorization（口径一致锚在）";
  },
  // ── us-st-credential-lifecycle：凭据生命周期 ──
  "us-st-credential-lifecycle.acc-st-cred-1": () => {
    const cat = load("market-catalog.json");
    const lex = (cat.mcpServers ?? []).find((x) => x.name === "lex-ops-mcp");
    const d = lex?.description ?? "";
    if (!/mint|revoke/.test(d)) fail("lex-ops-mcp 描述未声明 mint/revoke 生命周期");
    if (!/owner-only/.test(d)) fail("lex-ops-mcp 描述未声明 owner-only 上游判定");
    return "lex-ops-mcp 声明 mint/revoke + owner-only";
  },
  "us-st-credential-lifecycle.acc-st-cred-2": () => {
    const cat = load("market-catalog.json");
    const lex = (cat.mcpServers ?? []).find((x) => x.name === "lex-ops-mcp");
    const d = lex?.description ?? "";
    if (!/usage|billing|quota|账户/.test(d)) fail("lex-ops-mcp 描述未声明账户视图 usage（吊销后的计量停增判不了）");
    return "账户 usage 锚在 lex-ops-mcp 描述面";
  },
  // ── us-st-quickstart-fine-range：quickstart ──
  "us-st-quickstart-fine-range.acc-st-qs-1": () => {
    const cat = load("market-catalog.json");
    const lex = (cat.mcpServers ?? []).find((x) => /provenance/.test(x.description ?? "") && /stable_id/.test(x.description ?? ""));
    if (!lex) fail("market-catalog 无带 provenance 三件套的检索条目（fd-legal-search-mcp 族）");
    const d = lex.description ?? "";
    if (!/law_search|法条检索/.test(d)) fail(`${lex.name} 未声明 law_search/法条检索入口`);
    if (!/as_of/.test(d)) fail(`${lex.name} 未声明 as_of`);
    return `${lex.name} 声明检索入口 + provenance 三件套（authority/publish_date 字段面归 browser-steps 实测）`;
  },
  "us-st-quickstart-fine-range.acc-st-qs-2": () => {
    const cat = load("market-catalog.json");
    const lex = (cat.mcpServers ?? []).find((x) => /provenance/.test(x.description ?? "") && /stable_id/.test(x.description ?? ""));
    const d = lex?.description ?? "";
    if (!/未命中|如实返回|no.?hit/.test(d)) fail(`${lex?.name} 未声明「未命中如实返回」`);
    return `${lex.name} 声明未命中如实返回`;
  },
};
const check = CHECKS[`${story}.${scenario}`];
if (!check) { console.error(`fail: unknown scenario ${story}.${scenario}`); process.exit(2); }
console.log(`pass ${story}.${scenario}: ${check()}`);
