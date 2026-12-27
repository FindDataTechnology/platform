#!/usr/bin/env node
// lane-skip: parameterized probe — requires --story/--scenario（无参被单元分片收集不算失败）
// mobile-cloud-dev 故事场景判据（openspec: mobile-cloud-dev-story-evidence）。
// 每个场景必须写成真实锚（文件/命令/结构断言）；TODO 桩一律红。
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  validateRoundtripReceipt,
  validateMissingDeviceReceipt,
  untestedWindowsHostClaimErrors,
} from "../lib/agent-device-device-layer.js";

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

// ── us-mcd-agent-device-layer 的回执定位（active / 归档后都认） ──
const AGENT_DEVICE_CHANGE = "mobile-cloud-dev-agent-device-evidence";
const changeFile = (rel) => {
  const active = `openspec/changes/${AGENT_DEVICE_CHANGE}/${rel}`;
  if (existsSync(path.join(ROOT, active))) return active;
  try {
    const dir = readdirSync(path.join(ROOT, "openspec", "changes", "archive"))
      .find((n) => n.endsWith(`-${AGENT_DEVICE_CHANGE}`));
    if (dir) {
      const archived = `openspec/changes/archive/${dir}/${rel}`;
      if (existsSync(path.join(ROOT, archived))) return archived;
    }
  } catch { /* archive 目录可能还不存在 */ }
  fail(`证据缺失：${active}（也未在 archive 找到）`);
};
const loadReceipt = (rel) => {
  const p = changeFile(rel);
  try { return JSON.parse(read(p)); } catch (e) { fail(`${p} 不是合法 JSON：${e.message}`); }
};
// 回执里的 screenshot.file 是采集时的仓库相对路径；归档后 PNG 跟着 change 走，
// 所以按回执同目录的 basename 优先找。
const loadReceiptPng = (receiptRel, receipt) => {
  const base = path.basename(String(receipt?.screenshot?.file ?? ""));
  if (!base) fail(`${receiptRel} 的 screenshot.file 为空`);
  const pngRel = changeFile(`${path.posix.dirname(receiptRel)}/${base}`);
  return readFileSync(path.join(ROOT, pngRel));
};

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
  // ── us-mcd-agent-device-layer ──
  "us-mcd-agent-device-layer.A1": () => {
    const receiptRel = "receipts/agent-device-roundtrip-web-2026-12-28.json";
    const receipt = loadReceipt(receiptRel);
    if (receipt.scenario !== "A1") fail(`回执 scenario=${receipt.scenario}，不是 A1`);
    if (receipt.host?.transport !== "local") fail(`A1 应为本机设备主机回执（transport=local），实际 ${receipt.host?.transport}`);
    const v = validateRoundtripReceipt(receipt, { pngBuffer: loadReceiptPng(receiptRel, receipt) });
    if (!v.ok) fail(`回执校验失败：${v.errors.join("；")}`);
    // 设备主机接线：macOS runner（iOS Simulator）与 ubuntu KVM（Android 模拟器）都要挂同一条回路。
    const wf = WF("agent-device.yml");
    for (const [name, re] of [
      ["安装 agent-device", /npm install -g agent-device@/],
      ["roundtrip 驱动", /agent-device-device-layer\.mjs roundtrip/],
      ["missing-device 驱动", /agent-device-device-layer\.mjs missing-device/],
      ["iOS Simulator 设备主机", /runs-on: macos-latest/],
      ["macOS runner 用 --platform ios", /--platform ios/],
      ["Android 模拟器设备主机", /android-emulator-runner@v2/],
      ["Android 用 --platform android", /--platform android/],
      ["PNG/回执上传 artifact", /upload-artifact@v4/],
    ]) {
      if (!re.test(wf)) fail(`agent-device.yml 缺「${name}」`);
    }
    const winErrors = untestedWindowsHostClaimErrors(wf);
    if (winErrors.length > 0) fail(winErrors.join("；"));
    return "doctor 全绿 + open/snapshot/press/screenshot/close + PNG + close 后无残留 + iOS/Android 设备主机接线在";
  },
  "us-mcd-agent-device-layer.A2": () => {
    const receipt = loadReceipt("receipts/agent-device-missing-device-web-2026-12-28.json");
    if (receipt.request?.device !== "No Such Device 12345") fail("回执里的不存在设备名不对");
    const v = validateMissingDeviceReceipt(receipt);
    if (!v.ok) fail(`回执校验失败：${v.errors.join("；")}`);
    return "不存在的设备名：DEVICE_NOT_FOUND + 点名设备 + dispatched=no + 无残留 session";
  },
  "us-mcd-agent-device-layer.A3": () => {
    const receiptRel = "receipts/agent-device-proxy-ssh-l-android-cloud-2026-12-28.json";
    const receipt = loadReceipt(receiptRel);
    if (receipt.scenario !== "A3") fail(`回执 scenario=${receipt.scenario}，不是 A3`);
    if (receipt.host?.transport !== "proxy+ssh-L") fail(`A3 应走 proxy+ssh-L，实际 ${receipt.host?.transport}`);
    if (!/ssh\b.*-L/.test(String(receipt.host?.tunnel ?? ""))) fail("host.tunnel 未记录 ssh -L 隧道命令");
    if (!String(receipt.host?.daemon_host ?? "").includes("cheap9")) fail("host.daemon_host 未点名云端设备主机 cheap9");
    if (!/127\.0\.0\.1/.test(String(receipt.host?.proxy_base_url ?? ""))) fail("proxy_base_url 不是经隧道的本地回环地址");
    if (receipt.request?.platform !== "android") fail("云端设备主机上必须是模拟器（--platform android）");
    const v = validateRoundtripReceipt(receipt, { pngBuffer: loadReceiptPng(receiptRel, receipt) });
    if (!v.ok) fail(`回执校验失败：${v.errors.join("；")}`);
    if (receipt.cleanup?.disconnect?.ok !== true) fail("proxy 会话 close 后没有 disconnect 释放连接");
    if (receipt.cleanup?.connection_connected_after !== false) fail("disconnect 后 connection status 仍 connected");
    const winErrors = untestedWindowsHostClaimErrors(WF("agent-device.yml"));
    if (winErrors.length > 0) fail(winErrors.join("；"));
    if (!/未实测 Windows 原生 host/.test(read(changeFile("proposal.md")))) {
      fail("proposal 缺「未实测 Windows 原生 host 前不得写进宣称面」边界声明");
    }
    return "云端设备主机（cheap9 + Android 模拟器）经 ssh -L + proxy 的真调用回执 + Windows 宣称边界在";
  },
};
const check = CHECKS[`${story}.${scenario}`];
if (!check) { console.error(`fail: unknown scenario ${story}.${scenario}`); process.exit(2); }
console.log(`pass ${story}.${scenario}: ${check()}`);
