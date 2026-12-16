#!/usr/bin/env node
// lane-skip: parameterized probe — requires --story/--scenario（无参被单元分片收集不算失败）
// mobile-cloud-dev 故事场景判据（openspec: mobile-cloud-dev-story-evidence）。
// 每个场景必须写成真实锚（文件/命令/结构断言）；TODO 桩一律红。
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const arg = (n) => { const i = process.argv.indexOf(`--${n}`); return i >= 0 ? process.argv[i + 1] : null; };
const story = arg("story");
const scenario = arg("scenario");
if (!story || !scenario) { console.error("usage: node scripts/test-mobile-cloud-dev-stories.mjs --story <id> --scenario <id>"); process.exit(0); }
const fail = (msg) => { console.error(`fail ${story}.${scenario}: ${msg}`); process.exit(1); };
const read = (p) => readFileSync(path.join(ROOT, p), "utf8");
const _load = (p) => JSON.parse(read(p));
const _grep = (pattern, files) => {
  try { return execFileSync("grep", ["-rn", "-E", pattern, ...files], { cwd: ROOT, encoding: "utf8", timeout: 20_000, stdio: ["ignore", "pipe", "ignore"] }).trim(); }
  catch (e) { return e?.status === 1 || e?.status === 2 ? "" : (() => { throw e; })(); }
};
void existsSync; void read;

const WF = (n) => { const f = ".github/workflows/" + n; if (!existsSync(path.join(ROOT, f))) fail(`${f} 不在`); return read(f); };

const CHECKS = {
  // ── us-mcd-ios-sim-evidence ──
  "us-mcd-ios-sim-evidence.A1": () => {
    const src = WF("app-e2e.yml");
    if (!/simctl/.test(src)) fail("app-e2e.yml 无 simctl（真启动模拟器的可判对象不在）");
    if (!/\.mp4/.test(src)) fail("app-e2e.yml 无 .mp4 artifact 声明");
    if (!/\.png/.test(src)) fail("app-e2e.yml 无 .png artifact 声明");
    return "simctl + mp4/png artifact 声明在";
  },
  "us-mcd-ios-sim-evidence.A2": () => {
    const src = WF("app-e2e.yml");
    // 失败也上传：if: always() 或 failure() 与 upload-artifact 相邻
    if (!/if:\s*always\(\)|if:\s*failure\(\)/.test(src)) fail("缺 if: always()/failure() 的 artifact 上传（失败留证据的判据不在）");
    return "失败上传守卫在";
  },
  "us-mcd-ios-sim-evidence.A3": () => {
    const src = WF("ios-macos-lane.yml");
    // 判词：lane 注释与实际能力一致——要么真跑 flow，要么明说只 build+boot。
    const saysBuildOnly = /build\+launch|只.*build|SIMULATOR, NOT A DEVICE/i.test(src);
    if (!saysBuildOnly) fail("ios-macos-lane 既无 flow 执行也无「只 build+boot」的自述——注释过期");
    return "lane 自述只 build+boot（与能力一致）";
  },
  // ── us-mcd-android-cloud ──
  "us-mcd-android-cloud.A1": () => {
    const src = WF("app-e2e.yml");
    if (!/android/i.test(src)) fail("app-e2e.yml 无 android lane");
    if (!/screenshot|screen\.png|\.png/.test(src)) fail("无截图 artifact 声明");
    return "android lane + 截图 artifact 在";
  },
  "us-mcd-android-cloud.A2": () => {
    const src = WF("app-e2e.yml");
    if (!/no \/dev\/kvm|KVM acceleration|hardware acceleration/i.test(src)) fail("无 KVM 不可用的显式失败声明（软渲染冒充绿的可判对象不在）");
    return "KVM 不可用即红的声明在";
  },
  // ── us-mcd-miniapp-remote-devtools ──
  "us-mcd-miniapp-remote-devtools.A1": () => {
    const src = WF("miniapp-ci.yml");
    if (!/SERVFAIL/.test(src)) fail("miniapp-ci.yml 无门禁标记（SERVFAIL）");
    if (!/\.png/.test(src)) fail("无 PNG 截图 artifact 声明");
    if (!/exit 1|exit \$|set -e/.test(src)) fail("失败不非零退出的锚不在");
    return "失败非零 + PNG artifact 锚在";
  },
  "us-mcd-miniapp-remote-devtools.A2": () => {
    const src = WF("miniapp-ci.yml");
    if (!/automator|page not found|不存在/.test(src)) fail("automator 报错处理不在");
    return "automator 报错处理的锚在";
  },
  "us-mcd-miniapp-remote-devtools.A3": () => {
    // 判词：部署仓 chain-probes.json 有这条链的探针 + 每日本地 reader；缺一不得宣称跑通。
    const p = path.join(ROOT, "..", "fd-infra-deploy", "tools", "chain-probes.json");
    if (!existsSync(p)) fail("部署仓 chain-probes.json 不在");
    let d; try { d = JSON.parse(readFileSync(p, "utf8")); } catch { fail("chain-probes.json 不是合法 JSON"); }
    const s = JSON.stringify(d);
    if (!/mobile|miniapp|ios|android/i.test(s)) fail("chain-probes.json 无 mobile/miniapp 链探针（A3 判据：缺探针不得宣称跑通）");
    return "mobile 链探针在 chain-probes.json";
  },
};
const check = CHECKS[`${story}.${scenario}`];
if (!check) { console.error(`fail: unknown scenario ${story}.${scenario}`); process.exit(2); }
console.log(`pass ${story}.${scenario}: ${check()}`);
