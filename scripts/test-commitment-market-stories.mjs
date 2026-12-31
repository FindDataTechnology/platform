#!/usr/bin/env node
// lane-skip: parameterized probe — requires --story/--scenario（无参被单元分片收集不算失败）
// commitment-market 故事场景判据（openspec: commitment-market-story-evidence）。
// 每个场景必须写成真实锚（文件/命令/结构断言）；TODO 桩一律红。
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const arg = (n) => { const i = process.argv.indexOf(`--${n}`); return i >= 0 ? process.argv[i + 1] : null; };
const story = arg("story");
const scenario = arg("scenario");
if (!story || !scenario) { console.error("usage: node scripts/test-commitment-market-stories.mjs --story <id> --scenario <id>"); process.exit(0); }
const fail = (msg) => { console.error(`fail ${story}.${scenario}: ${msg}`); process.exit(1); };
const read = (p) => readFileSync(path.join(ROOT, p), "utf8");
const load = (p) => JSON.parse(read(p));
const _grep = (pattern, files) => {
  try { return execFileSync("grep", ["-rn", "-E", pattern, ...files], { cwd: ROOT, encoding: "utf8", timeout: 20_000, stdio: ["ignore", "pipe", "ignore"] }).trim(); }
  catch (e) { return e?.status === 1 || e?.status === 2 ? "" : (() => { throw e; })(); }
};
void existsSync; void read;

const CAT = () => { try { return load("market-catalog.json"); } catch { fail("market-catalog 读不出"); } };
const reg = () => { const s = (CAT().mcpServers ?? []).find((x) => x?.name === "fd-commitment-registry"); if (!s) fail("market-catalog 缺 fd-commitment-registry（登记账服务不在册）"); return s; };

const CHECKS = {
  // ── us-cm-supplier-bid-evidence：竞价书须引用承诺 id/判据版本/可复跑证据 ──
  "us-cm-supplier-bid-evidence.acc-cm-bid-1": () => {
    const d = reg().description ?? "";
    if (!/判据册版本化|版本/.test(d)) fail("服务描述未声明判据册版本化（判据版本钉定的可判对象不在）");
    if (!/可复跑/.test(d)) fail("服务描述未声明「证据须可复跑」");
    return "判据版本化 + 可复跑证据声明在册";
  },
  "us-cm-supplier-bid-evidence.acc-cm-bid-2": () => {
    const d = reg().description ?? "";
    if (!/陈旧标定|陈旧/.test(d)) fail("服务描述未声明陈旧标定（证据过期需重新举证的可判对象不在）");
    if (!/过期|判据升版|上游变更/.test(d)) fail("陈旧触发条件未声明（过期/判据升版/上游变更）");
    return "陈旧标定 + 触发条件在册";
  },
  // ── us-cm-buyer-risk-budget：在险额/预算阻断 ──
  "us-cm-buyer-risk-budget.acc-cm-budget-1": () => {
    const d = reg().description ?? "";
    if (!/前置校验/.test(d)) fail("服务描述未声明承诺前置校验（预算阻断的可判对象不在）");
    if (!/边界正反两面/.test(d)) fail("前置校验未声明边界正反两面");
    return "前置校验（边界正反两面）在册";
  },
  "us-cm-buyer-risk-budget.acc-cm-budget-2": () => {
    const d = reg().description ?? "";
    if (!/陈旧标定/.test(d)) fail("未裁决承诺的悬置语义无可判对象（陈旧标定不在）");
    if (!/裁决三态/.test(d)) fail("裁决三态不在（未裁决承诺的悬置是它与陈旧标定的组合语义）");
    return "陈旧标定 + 裁决三态在册（未裁决=悬置的语义组件齐）";
  },
  // ── us-cm-arbiter-dispute-escalation：二次裁决/合议 ──
  "us-cm-arbiter-dispute-escalation.acc-cm-dispute-1": () => {
    const d = reg().description ?? "";
    if (!/裁决三态/.test(d)) fail("裁决三态声明不在（二次裁决的可判对象不在）");
    if (!/执行者不得自证/.test(d)) fail("「执行者不得自证」不在（未参与首次裁决者的指派判据）");
    return "裁决三态 + 执行者不得自证在册";
  },
  "us-cm-arbiter-dispute-escalation.acc-cm-dispute-2": () => {
    const d = reg().description ?? "";
    if (!/无法判定须带缺失清单/.test(d)) fail("「无法判定须带缺失清单」不在（合议输出分歧记录的可判对象不在）");
    if (!/判据.*钉.*版本|判据册版本化/.test(d)) fail("判据版本冻结语义不在");
    return "缺失清单 + 判据版本冻结在册";
  },
};
const check = CHECKS[`${story}.${scenario}`];
if (!check) { console.error(`fail: unknown scenario ${story}.${scenario}`); process.exit(2); }
console.log(`pass ${story}.${scenario}: ${check()}`);
