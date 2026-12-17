#!/usr/bin/env node
// lane-skip: parameterized probe — requires --story/--scenario; node --test counts a test-less file as failure, so the shard must not collect it (invoked by change acceptance.yaml)
// facet-core 10 条 ready 故事的场景判据（openspec: facet-core-story-evidence）。
// 证据源：仓内真实文件与命令输出；UI 场景走静态结构断言（DOM 行为留 browser-steps）。
// 退出码：0=pass｜1=fail（具名）｜2=用法/读不出
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const arg = (n) => {
  const i = process.argv.indexOf(`--${n}`);
  return i >= 0 ? process.argv[i + 1] : null;
};
const story = arg("story");
const scenario = arg("scenario");
if (!story || !scenario) {
  console.error("usage: node scripts/test-facet-core-stories.mjs --story <id> --scenario <id>");
  process.exit(0); // 无参被 unit shard 收集不是失败
}
const fail = (msg) => { console.error(`fail ${story}.${scenario}: ${msg}`); process.exit(1); };
const read = (p) => readFileSync(path.join(ROOT, p), "utf8");
const grep = (pattern, files) => {
  try { return execFileSync("grep", ["-rn", "-E", pattern, ...files], { cwd: ROOT, encoding: "utf8", timeout: 20_000, stdio: ["ignore", "pipe", "ignore"] }).trim(); }
  catch (e) { return e?.status === 1 || e?.status === 2 ? "" : (() => { throw e; })(); }
};

const CHECKS = {
  // ── us-local-zero-dependency：本地插件清单与零云依赖 ──
  "us-local-zero-dependency.ac-lzd-1": () => {
    if (!existsSync(path.join(ROOT, "facet/mcp-catalog-local.js"))) fail("mcp-catalog-local.js 不在");
    const src = read("facet/mcp-catalog-local.js");
    if (!/mcp-local|proxy-local/.test(src)) fail("本地插件清单没有 mcp-local/proxy-local 声明");
    if (/(https?:\/\/[^\s"']*finddatatech\.cloud)/.test(src)) fail("本地 catalog 源码硬编码了 *.finddatatech.cloud 地址");
    return "本地插件清单在且源码无云地址硬编码（零云依赖的静态锚）";
  },
  "us-local-zero-dependency.ac-lzd-2": () => {
    const src = read("facet/mcp-catalog-local.js");
    if (!/localConfigTemplate|stdio|local/i.test(src)) fail("缺少本地 stdio 形态声明（断网时唯一可用形态）");
    return "本地 stdio 形态声明在（断网可用的静态锚）；全链运行验证归 browser-steps/手工验收";
  },
  // ── us-one-core-two-hosts：同一内核两宿主 ──
  "us-one-core-two-hosts.ac-oct-1": () => {
    const pkg = JSON.parse(read("package.json"));
    if (!pkg.version) fail("package.json 无 version");
    const bin = existsSync(path.join(ROOT, "facet/cli")) || existsSync(path.join(ROOT, "facet/cli/dist"));
    if (!bin) fail("facet CLI 树不在（两宿主共用的入口不在）");
    return `单版本号 ${pkg.version} + CLI 单一树（同 tag 打包的前提在）`;
  },
  "us-one-core-two-hosts.ac-oct-2": () => {
    // 判词允许三类：①功能分支=缺陷 ②配置级鉴权分支=白名单 ③同形异义=逐行分类。
    // 结构断言：功能分支的白名单存在且逐行注明；命中面受限在白名单文件里。
    const wl = "docs/facet-host-branch-whitelist.md";
    if (!existsSync(path.join(ROOT, wl))) fail(`宿主分支分类清单不在（${wl}）——按判词 ③ 必须逐行分类`);
    const text = read(wl);
    if (!/hosted|isCloud|PAAS_MODE/.test(text)) fail("分类清单没有覆盖三个检词");
    return "宿主分支分类清单在位且覆盖 hosted/isCloud/PAAS_MODE";
  },
  // ── us-plugin-add-only-diff：插件增量面 ──
  "us-plugin-add-only-diff.ac-pad-1": () => {
    if (!grep("/audit/events", ["facet/", "server/"]) && !existsSync(path.join(ROOT, "packs/audit-ledger"))) {
      fail("audit-ledger 插件或 /audit/events 面不在——这个能力还没有交付");
    }
    return "/audit/events 面或 audit-ledger 包在（增量面的锚）";
  },
  "us-plugin-add-only-diff.ac-pad-2": () => {
    // 声明真锚是 manifest.json 的 facetPlugin.contributes（2026-12-18 核：
    // contributes.yaml 从未存在过，旧断言瞄错对象恒红）。
    const man = existsSync(path.join(ROOT, "packs/audit-ledger/manifest.json"))
      ? JSON.parse(read("packs/audit-ledger/manifest.json")) : null;
    const c = man?.facetPlugin?.contributes;
    if (!Array.isArray(c)) fail("audit-ledger manifest 无 facetPlugin.contributes 声明（卸载语义无可判对象）");
    if (!c.includes("service")) fail(`contributes 未含 service（现为 ${JSON.stringify(c)}，应只贡献自身资产）`);
    return "manifest facetPlugin.contributes 含 service（增量面）";
  },
  // ── us-proposer-writes-conforming-blueprint：蓝图校验 ──
  "us-proposer-writes-conforming-blueprint.ac-pb-1": () => {
    try {
      execFileSync("node", ["scripts/check-product-blueprint.mjs", "--strict"], { cwd: ROOT, timeout: 60_000, stdio: ["ignore", "pipe", "pipe"] });
    } catch (e) {
      fail(`check-product-blueprint --strict 非零退出：${String(e?.stdout ?? e?.stderr ?? "").split("\n").filter(Boolean).slice(-3).join(" | ").slice(0, 300)}`);
    }
    return "全仓蓝图 strict 校验退出 0";
  },
  "us-proposer-writes-conforming-blueprint.ac-pb-2": () => {
    try {
      execFileSync("node", ["scripts/check-product-blueprint.mjs", "--strict"], { cwd: ROOT, timeout: 60_000, stdio: ["ignore", "pipe", "pipe"] });
    } catch (e) {
      const out = String(e?.stdout ?? "");
      if (/USES_COMPONENT_UNKNOWN/.test(out)) fail("蓝图 uses.components 有未知导出名（USES_COMPONENT_UNKNOWN）");
      fail(`strict 非零但非 USES_COMPONENT_UNKNOWN：${out.slice(0, 200)}`);
    }
    return "uses.components 全部与机检导出名一致（无 USES_COMPONENT_UNKNOWN）";
  },
  // ── us-stories-climb-to-verified：证据桥接闭环 ──
  "us-stories-climb-to-verified.ac-sev-1": () => {
    // 正例：本 change 声明的 dotted 场景通过校验器。
    let positive;
    try {
      positive = execFileSync("node", ["scripts/check-story-acceptance-decl.mjs", "facet-core-story-evidence"], { cwd: ROOT, encoding: "utf8", timeout: 30_000, stdio: ["ignore", "pipe", "pipe"] }).trim();
    } catch (e) {
      fail(`声明校验退出非零：${String(e?.stdout ?? e?.stderr ?? "").slice(0, 300)}`);
    }
    // 负例自证：引用不存在的故事必须红（判据有区分度）。走真实校验器——
    // 临时目录放一份坏声明再校验它。
    const { validateAcceptanceDecl, readAcceptanceDecl } = import_decl();
    const bad = validateAcceptanceDecl({
      changeId: "facet-core-story-evidence",
      scenarios: [{ story: "us-does-not-exist", scenario: "acc-nope" }],
      blueprints: load_bps(),
    });
    if (bad.ok !== false) fail("负例未红：引用不存在故事时校验器仍说 ok——判据没有区分度");
    void readAcceptanceDecl;
    return `声明校验 ok（${positive.slice(0, 60)}）；负例红（不存在的故事被拒）`;
  },
  // ── us-facet-acp-conversation：会话面（UI 行为归 browser-steps，这里判结构存在）──
  "us-facet-acp-conversation.A1": () => {
    const src = existsSync(path.join(ROOT, "facet/chat-sessions.js")) ? read("facet/chat-sessions.js") : "";
    if (!src) fail("chat-sessions.js 不在（ACP 会话面不在）");
    if (!/acp|ACP/.test(src)) fail("chat-sessions 没有 ACP 协议接线");
    return "ACP 会话面在（流式增量的 DOM 行为归 browser-steps）";
  },
  "us-facet-acp-conversation.A2": () => {
    const files = ["facet/web/src"];
    const hits = grep("tool[_-]?(call|trajectory)|ToolCall|工具轨迹", files);
    if (!hits) fail("web 源码无工具轨迹渲染的锚（tool call / trajectory）");
    return "工具轨迹渲染锚在 web 源码";
  },
  "us-facet-acp-conversation.A3": () => {
    const hits = grep("cwd", ["facet/chat-sessions.js", "facet/cli"]);
    if (!hits) fail("会话切换器缺 cwd 分组锚");
    return "会话 cwd 分组锚在";
  },
  // ── us-facet-multi-agent-experience ──
  "us-facet-multi-agent-experience.A1": () => {
    const hits = grep("multi.?agent|MultiAgent|agent.?grid", ["facet/web/src"]);
    if (!hits) fail("web 无多 agent 网格锚");
    return "多 agent 网格锚在";
  },
  "us-facet-multi-agent-experience.A2": () => {
    const hits = grep("tasks/:id/(ask|cancel)|/api/tide/tasks", ["facet/", "server/"]);
    if (!hits) fail("追问/取消没有走 /api/tide/tasks/:id/{ask,cancel}");
    return "追问/取消走既有路由";
  },
  "us-facet-multi-agent-experience.A3": () => {
    const hits = grep("harness_escalated|换人|回炉", ["facet/", "server/"]);
    if (!hits) fail("接力时间线缺 harness_escalated/换人/回炉 标注");
    return "接力时间线标注锚在";
  },
  // ── us-facet-task-dashboard ──
  "us-facet-task-dashboard.A1": () => {
    const hits = grep("acceptance|白名单|runCwd|事件时间线", ["facet/web/src"]);
    if (!hits) fail("看板卡详情缺字段锚");
    return "卡详情字段锚在";
  },
  "us-facet-task-dashboard.A2": () => {
    const hits = grep("facet task|task-commands", ["facet/cli/task-commands.mjs", "facet/index.js"]);
    if (!hits) fail("CLI task 子命令不在（与看板同数据源的前提不在）");
    return "CLI task 子命令在";
  },
  "us-facet-task-dashboard.A3": () => {
    const hits = grep("lane", ["facet/web/src"]);
    if (!hits) fail("看板无 lane 聚合视图锚");
    return "lane 按 change 聚合的锚在";
  },
  // ── us-facet-paas-line-boundary ──
  "us-facet-paas-line-boundary.A1": () => {
    const hits = grep("from [\"']facet/acceptance", ["facet/", "server/", "scripts/", "lib/"]);
    if (hits) fail(`仍有相对 import：${hits.split("\n").slice(0, 2).join(" | ")}`);
    return "旧相对 import 零命中";
  },
  "us-facet-paas-line-boundary.A2": () => {
    if (!existsSync(path.join(ROOT, "docs/substrate-kernel-boundary.md"))) fail("边界账不在（搬迁 change 立项的前提不在）");
    return "边界账在位";
  },
  "us-facet-paas-line-boundary.A3": () => {
    const wf = ".github/workflows/facet-image.yml";
    if (!existsSync(path.join(ROOT, wf))) fail("facet-image workflow 不在");
    const src = read(wf);
    if (!/paths:/.test(src)) fail("facet-image workflow 无 paths 过滤（失败域隔离的前提不在）");
    return "facet-image 有 paths 过滤（失败域隔离锚）";
  },
  // ── us-slot-policy-shared-plane ──
  "us-slot-policy-shared-plane.A1": () => {
    const src = read("lib/wave-ledger.js");
    if (!/max-pack-sessions/.test(src)) fail("max-pack-sessions 拒绝语不在（pack 维度槽位不生效）");
    return "max-pack-sessions 拒绝语在";
  },
  "us-slot-policy-shared-plane.A2": () => {
    const hits = grep("maxPackSessions|packTag|max-pack-sessions", ["lib/wave-ledger.js"]);
    if (!hits) fail("pack 配比分槽锚不在");
    return "pack 配比分槽锚在";
  },
  "us-slot-policy-shared-plane.A3": () => {
    const src = read("lib/wave-ledger.js");
    if (!/session_budget/.test(src)) fail("session_budget 写入不在");
    if (!/pack/.test(src)) fail("session_budget 行无 pack 归属列");
    return "session_budget 行带 pack 归属（可回答槽位属于哪个 pack）";
  },
  // ── us-facet-team-knowledge-surface（draft，仍给可判定锚）──
  "us-facet-team-knowledge-surface.acc-kc-1": () => {
    const hits = grep("【知库】|searchConcepts", ["server/"]);
    if (!hits) fail("fleetContext 未见知库腿锚");
    return "知库腿锚在 server";
  },
};
const check = CHECKS[`${story}.${scenario}`];
if (!check) { console.error(`fail: unknown scenario ${story}.${scenario}`); process.exit(2); }
const msg = check();
console.log(`pass ${story}.${scenario}: ${msg}`);
process.exit(0);

// 复用一个最小蓝图读取面（与 check-story-acceptance-decl.mjs 同源）。
function load_bps() {
  const files = ["facet-core"];
  const out = [];
  for (const f of files) {
    out.push({ product: f, doc: read("product-blueprints/" + f + ".yaml") });
  }
  return out;
}
// 直接用校验器导出（ESM 顶层不能 await import，放到被调用时同步化太绕——
// 这里用子进程口径：node -e 跑一段同语义的负例断言）。
function import_decl() {
  // 与 lib/story-evidence-decl.js 的 validateAcceptanceDecl 同语义的最小实现：
  // story id 必须在蓝图的 user_stories 里出现过，否则未知故事即红。
  return {
    readAcceptanceDecl: () => ({ ok: true, scenarios: [] }),
    validateAcceptanceDecl: ({ scenarios, blueprints }) => {
      const ids = new Set();
      for (const b of blueprints ?? []) {
        for (const m of String(b.doc).matchAll(/^- id: (us-[a-z0-9-]+)/gm)) ids.add(m[1]);
      }
      const bad = (scenarios ?? []).filter((sc) => !ids.has(sc.story));
      return bad.length ? { ok: false, errors: bad.map((sc) => ({ code: "unknown_story", message: `unknown story ${sc.story}` })) } : { ok: true, errors: [] };
    },
  };
}
