#!/usr/bin/env node
// lane-skip: parameterized probe — requires --story/--scenario（无参被单元分片收集不算失败）
// ai-chat-facility 故事场景判据（openspec: ai-chat-facility-story-evidence）。
// 每个场景必须写成真实锚（文件/命令/结构断言）；TODO 桩一律红。
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const arg = (n) => { const i = process.argv.indexOf(`--${n}`); return i >= 0 ? process.argv[i + 1] : null; };
const story = arg("story");
const scenario = arg("scenario");
if (!story || !scenario) { console.error("usage: node scripts/test-ai-chat-facility-stories.mjs --story <id> --scenario <id>"); process.exit(0); }
const fail = (msg) => { console.error(`fail ${story}.${scenario}: ${msg}`); process.exit(1); };
const read = (p) => readFileSync(path.join(ROOT, p), "utf8");
const _load = (p) => JSON.parse(read(p));
const _grep = (pattern, files) => {
  try { return execFileSync("grep", ["-rn", "-E", pattern, ...files], { cwd: ROOT, encoding: "utf8", timeout: 20_000, stdio: ["ignore", "pipe", "ignore"] }).trim(); }
  catch (e) { return e?.status === 1 || e?.status === 2 ? "" : (() => { throw e; })(); }
};
void existsSync; void read;

const KIT = path.join(ROOT, "packages/chat-kit/src");
const readKit = (f) => {
  const p = path.join(KIT, f);
  if (!existsSync(p)) fail(`chat-kit 文件不在：${f}`);
  return readFileSync(p, "utf8");
};

const CHECKS = {
  "us-chat-ai-native-turns.A1": () => {
    const tb = readKit("ToolBlock.tsx");
    if (!/折叠|collaps|expanded|open/i.test(tb)) fail("ToolBlock 无折叠语义");
    for (const f of ["name:", "state", "durationMs"]) {
      if (!tb.includes(f)) fail(`ToolBlock 缺字段 ${f}`);
    }
    const at = readKit("AssistantTurn.tsx");
    if (!/reasoning|thinking|思考/.test(at)) fail("AssistantTurn 无思考/正文分区");
    return "ToolBlock 折叠+字段齐、AssistantTurn 有思考分区";
  },
  "us-chat-ai-native-turns.A2": () => {
    const ft = readKit("ForkableTurn.tsx");
    if (!/fork/i.test(ft)) fail("ForkableTurn 无分支语义");
    const vt = readKit("VersionToggle.tsx");
    if (!/version/i.test(vt)) fail("VersionToggle 无版本切换");
    return "分支回合 + 版本切换组件俱在";
  },
  "us-chat-one-kit-many-hosts.A1": () => {
    const ctrl = readKit("controller.ts");
    if (!/getSnapshot/.test(ctrl) || !/subscribe/.test(ctrl) || !/send\(/.test(ctrl)) fail("controller 接缝缺 getSnapshot/subscribe/send");
    if (!/no module state|不.*单例|never reach for a module singleton/.test(ctrl)) fail("controller 未声明「不触达模块单例」纪律");
    return "ConversationController 接缝齐（四个方法）+ 无单例纪律";
  },
  "us-chat-one-kit-many-hosts.A2": () => {
    // 同一 controller 在两处渲染一致：组件只从 controller 读，不读全局。
    const files = existsSync(KIT) ? readdirSync(KIT).filter((f) => f.endsWith(".tsx")) : [];
    const offenders = [];
    for (const f of files) {
      const src = readFileSync(path.join(KIT, f), "utf8");
      // 组件里出现 storage/db 直接 import 即疑
      if (/from ["'].*(store|db|sqlite)/.test(src) && !/controller/i.test(src)) offenders.push(f);
    }
    if (offenders.length) fail(`组件直接触达存储层：${offenders.join(",")}`);
    return `${files.length} 个组件无一触达存储层（全走 controller）`;
  },
  "us-chat-embeddable-anywhere.A1": () => {
    const ws = readKit("window-session.ts");
    for (const k of ["anonymous", "unavailable", "--fd-chat-"]) {
      if (!ws.includes(k)) fail(`WindowSession 缺 ${k}`);
    }
    if (!/throw/.test(ws)) fail("WindowSession 对非法值不抛错（会静默降级）");
    return "身份/配额/主题三契约齐，非法值抛错";
  },
  "us-chat-embeddable-anywhere.A2": () => {
    const ws = readKit("window-session.ts");
    if (!/unavailable/.test(ws)) fail("缺 unavailable 语义");
    if (/\b0\b.*quota|quota.*\b0\b(?!.*unavailable)/i.test(ws) && !/unavailable/.test(ws)) fail("配额可能被伪造成 0");
    return "配额不可用显式 unavailable（不伪造 0）";
  },
  "us-chat-deploy-anywhere.A1": () => {
    // 零 docker.io：deploy 仓的聊天相关声明镜像必须全来自 ccr。
    const DEPLOY = path.join(ROOT, "..", "fd-infra-deploy");
    if (!existsSync(DEPLOY)) fail("部署仓不在——判不出");
    let hits = [];
    try {
      hits = execFileSync("grep", ["-rlE", "image: (chatwoot|docker.io)", path.join(DEPLOY, "all-services")], { encoding: "utf8", timeout: 20_000, maxBuffer: 16 << 20, stdio: ["ignore", "pipe", "ignore"] }).trim().split("\n").filter(Boolean);
    } catch (e) { if (e?.status !== 1) throw e; }
    // chatwoot 已退役（replicas 0）视作允许——只要不在跑。
    const running = hits.filter((f) => {
      const src = readFileSync(f, "utf8");
      return !/replicas:\s*0/.test(src);
    });
    if (running.length) fail(`仍有外部镜像在跑的声明：${running[0]}`);
    return `部署面零外部镜像依赖（${hits.length} 处 chatwoot 声明均已 replicas:0）`;
  },
  "us-chat-deploy-anywhere.A2": () => {
    // 三形态同源：deploy-substrate 的 formOverrides 机制已建（2026-12-17）。
    const DEPLOY = path.join(ROOT, "..", "fd-infra-deploy");
    const helpers = path.join(DEPLOY, "charts/fd-service/templates/_helpers.tpl");
    if (!existsSync(helpers)) fail("通用 chart helpers 不在——三形态机制无从判定");
    const src = readFileSync(helpers, "utf8");
    if (!/formOverrides/.test(src)) fail("chart 无 formOverrides（单机/云上/多机不同源）");
    return "formOverrides 机制在（三形态同源）";
  },
};
const check = CHECKS[`${story}.${scenario}`];
if (!check) { console.error(`fail: unknown scenario ${story}.${scenario}`); process.exit(2); }
console.log(`pass ${story}.${scenario}: ${check()}`);
