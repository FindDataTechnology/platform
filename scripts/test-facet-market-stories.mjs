#!/usr/bin/env node
// lane-skip: parameterized probe — requires --story/--scenario; invoked by change acceptance.yaml
// facet-market 2 条 ready 故事的场景判据（openspec: facet-market-story-evidence）。
// 证据源：本仓 supply-catalog 常量与 marketplace-json 的单一准入实现。
import { readFileSync, readdirSync, existsSync, mkdtempSync, rmSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import os from "node:os";
import express from "express";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { SUPPLY_SPECIES } from "../facet/supply-catalog.js";
const execFileAsync = promisify(execFile);

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const arg = (n) => {
  const i = process.argv.indexOf(`--${n}`);
  return i >= 0 ? process.argv[i + 1] : null;
};
const story = arg("story"); const scenario = arg("scenario");
if (!story || !scenario) { console.log("usage: --story <id> --scenario <A1|A2>（acceptance 探针，无参即空跑）"); process.exit(0); }
const fail = (m) => { console.error(`FAIL ${story}.${scenario}: ${m}`); process.exit(1); };

const BLUEPRINT = path.join(ROOT, "product-blueprints/facet-market.yaml");

/** 从蓝图 O2 outcome 的「按物种（a/b/c）」括号里取声明物种清单（真实 YAML 文本，不手抄）。 */
function blueprintSpecies() {
  const doc = readFileSync(BLUEPRINT, "utf8");
  const o2 = /id:\s*O2\b[\s\S]*?text:\s*[^\n]*按物种（([^）]+)）/.exec(doc);
  if (!o2) fail("facet-market.yaml O2 找不到「按物种（…）」声明");
  return o2[1].split("/").map((s) => s.trim()).filter(Boolean);
}

/** 递归数 loadListedPacks 的定义处数（不含 node_modules/dist）。 */
function countDefinitions(dir, acc = []) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (["node_modules", ".git", "dist", "dist-opensource", "archive"].includes(e.name)) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) { countDefinitions(p, acc); continue; }
    if (!/\.(mjs|js|ts)$/.test(e.name)) continue;
    const src = readFileSync(p, "utf8");
    if (/function\s+loadListedPacks\s*\(/.test(src)) acc.push(path.relative(ROOT, p));
  }
  return acc;
}

const CHECKS = {
  "us-fm-filter-two-axes.A1": () => {
    const species = [...SUPPLY_SPECIES];
    const declared = blueprintSpecies();
    if (species.length === 0) fail("SUPPLY_SPECIES 为空");
    const missing = species.filter((s) => !declared.includes(s));
    const extra = declared.filter((s) => !species.includes(s));
    if (missing.length || extra.length) {
      fail(`蓝图声明物种与 SUPPLY_SPECIES 不一致：蓝图缺 [${missing.join(", ")}] 蓝图多 [${extra.join(", ")}]（SUPPLY_SPECIES=${species.join("/")}；蓝图=${declared.join("/")}）`);
    }
    if (declared.length !== species.length || declared.some((s, i) => s !== species[i])) {
      fail(`蓝图声明物种顺序/重复项与 SUPPLY_SPECIES 不同：蓝图=${declared.join("/")}；SUPPLY_SPECIES=${species.join("/")}`);
    }
    if (!species.includes("pack")) fail("物种集合缺 pack");
    return `蓝图 O2 声明物种与 SUPPLY_SPECIES 逐项一致（${species.length} 项：${species.join("/")}）`;
  },
  "us-fm-filter-two-axes.A2": () => {
    // 两轴真源（2026-12-16 取证）：物种轴 = supply-catalog 的 SUPPLY_SPECIES
    // （单一常量）；分类轴 = lib/pack-category-lines.js 的归位词。目录面
    // （plugin-catalog / marketplace-json）都从这两处取，不各写一份。
    const lines = readFileSync(path.join(ROOT, "lib/pack-category-lines.js"), "utf8");
    if (!/export function lineOf|lineOf/.test(lines)) fail("pack-category-lines 未见 lineOf（分类轴归位不在）");
    const mj = readFileSync(path.join(ROOT, "facet/marketplace-json.js"), "utf8");
    if (!/lineOf/.test(mj)) fail("marketplace-json 未消费 lineOf（分类轴未接）");
    const pc = readFileSync(path.join(ROOT, "server/plugin-catalog.js"), "utf8");
    if (!/SUPPLY_SPECIES_VERSION/.test(pc)) fail("plugin-catalog 未消费 supply-catalog 的物种版本（物种轴未接）");
    return "两轴各自单一真源并被目录面消费（SUPPLY_SPECIES + lineOf）";
  },
  "us-fm-one-listing-rule.A1": () => {
    const defs = countDefinitions(ROOT);
    if (defs.length !== 1) fail(`loadListedPacks 定义 ${defs.length} 处（应恰好 1：${defs.join(", ")}）`);
    if (!defs[0].includes("marketplace-json")) fail(`唯一实现不在 marketplace-json：${defs[0]}`);
    return "loadListedPacks 唯一实现于 marketplace-json（无第二份拷贝）";
  },
  "us-fm-one-listing-rule.A2": () => {
    const t = readFileSync(path.join(ROOT, "scripts/test-facet-marketplace-repo.mjs"), "utf8");
    if (!/loadListedPacks/.test(t)) fail("repo 测试未调 loadListedPacks（单一性比对不在）");
    if (!/direct/.test(t)) fail("repo 测试未见 direct 对照");
    return "repo 测试真调 loadListedPacks 做 direct 对照（同一准入规则）";
  },
  // ── 2026-12-22: us-fm-anonymous-browse / us-fm-install-from-listing ──────
  "us-fm-anonymous-browse.A1": async () => {
    // 免登：domains.json 的 facet 域不是登录门（public/none；public = 浏览器直达）。
    const dj = JSON.parse(readFileSync(path.join(ROOT, "facet/web/public/domains.json"), "utf8"));
    const fd = (dj.domains || []).find((d) => d && d.id === "facet");
    if (!fd) fail("domains.json 缺 facet 域");
    if (!["public", "none"].includes(String(fd.access || ""))) {
      fail(`domains.json facet access=${JSON.stringify(fd.access)}（应免登：public/none）`);
    }
    // 匿名 HTTP：无 Authorization/Cookie 直取 marketplace.json 与 pack plugin.json。
    const packs = [{
      id: "pk-anon", name: "匿名可见", version: 1, visibility: "public", unlisted: false,
      description: "d", authorEmail: "a@b.c", category: "data", featured: false, manifest: { skills: [] },
    }];
    const byVer = new Map(packs.map((p) => [`${p.id}:${p.version}`, p]));
    const registry = {
      list: ({ page = 1 } = {}) => (page === 1 ? { packs, total: packs.length } : { packs: [], total: packs.length }),
      getVersionVisible: (id, version) => byVer.get(`${id}:${version}`) ?? null,
      packRowPublic: (id) => packs.find((p) => p.id === id) ?? null,
    };
    const { registerMarketplaceJson } = await import("../facet/marketplace-json.js");
    const app = express();
    registerMarketplaceJson(app, { registry, resolveUser: () => null, officialAuthors: [] });
    const server = await new Promise((resolve) => { const s = app.listen(0, "127.0.0.1", () => resolve(s)); });
    const base = `http://127.0.0.1:${server.address().port}`;
    try {
      const res = await fetch(`${base}/api/marketplace/marketplace.json`);
      if (res.status !== 200) fail(`匿名 GET marketplace.json = HTTP ${res.status}（应 200）`);
      const body = await res.json();
      const plugins = Array.isArray(body?.plugins) ? body.plugins : [];
      if (!plugins.some((p) => p?.name === "pk-anon")) fail("匿名 marketplace.json 未列出在架 pack");
      const det = await fetch(`${base}/api/marketplace/packs/pk-anon/v1/.claude-plugin/plugin.json`);
      if (det.status !== 200) fail(`匿名 GET plugin.json = HTTP ${det.status}（应 200）`);
    } finally {
      await new Promise((r) => { server.close(() => r()); server.closeAllConnections?.(); });
    }
    return `domains.json facet access=${fd.access}（免登）；匿名 marketplace.json + plugin.json 均 200 且在架 pack 可见`;
  },
  "us-fm-anonymous-browse.A2": async () => {
    const { loadListedPacks, registerMarketplaceJson } = await import("../facet/marketplace-json.js");
    const packs = [
      { id: "pub", name: "公开", version: 1, visibility: "public", unlisted: false, description: "d", authorEmail: "a@b.c", category: "data", featured: false, manifest: {} },
      { id: "priv", name: "私密", version: 1, visibility: "private", unlisted: false, description: "d", authorEmail: "a@b.c", category: "data", featured: false, manifest: {} },
      { id: "unl", name: "未列", version: 1, visibility: "public", unlisted: true, description: "d", authorEmail: "a@b.c", category: "data", featured: false, manifest: {} },
    ];
    const registry = {
      list: ({ page = 1 } = {}) => (page === 1 ? { packs, total: packs.length } : { packs: [], total: packs.length }),
      getVersionVisible: () => null,
      packRowPublic: (id) => packs.find((p) => p.id === id) ?? null,
    };
    const listed = loadListedPacks(registry, { viewer: null, env: {} });
    const ids = listed.map((p) => p.id).sort();
    if (JSON.stringify(ids) !== JSON.stringify(["pub"])) fail(`匿名 loadListedPacks = ${JSON.stringify(ids)}（应只含 public∧非 unlisted：["pub"]）`);
    // 路由面同口径：匿名 marketplace.json 的 plugins 也不得出现 priv/unl。
    const app = express();
    registerMarketplaceJson(app, { registry, resolveUser: () => null, officialAuthors: [] });
    const server = await new Promise((resolve) => { const s = app.listen(0, "127.0.0.1", () => resolve(s)); });
    const base = `http://127.0.0.1:${server.address().port}`;
    try {
      const res = await fetch(`${base}/api/marketplace/marketplace.json`);
      const body = await res.json();
      const names = (body?.plugins ?? []).map((p) => p.name);
      if (names.includes("priv") || names.includes("unl")) fail(`匿名 marketplace.json 泄露了私密/未列 pack：${JSON.stringify(names)}`);
      if (!names.includes("pub")) fail("匿名 marketplace.json 缺公开 pack");
    } finally {
      await new Promise((r) => { server.close(() => r()); server.closeAllConnections?.(); });
    }
    return `匿名准入 public∧非 unlisted：loadListedPacks=[${ids.join(",")}]；marketplace.json 未出现 priv/unl`;
  },
  "us-fm-install-from-listing.A1": async () => {
    const { home, r } = await installFromListing();
    if (r.status !== 0) fail(`install exit=${r.status}: ${String(r.stderr ?? "").slice(0, 200)}`);
    const skillMd = path.join(home, ".claude", "skills", "pk-listing-skill", "SKILL.md");
    if (!existsSync(skillMd)) fail(`技能未落进目标 harness 技能目录：${skillMd}`);
    const claudeMd = path.join(home, ".claude", "CLAUDE.md");
    if (!existsSync(claudeMd) || !readFileSync(claudeMd, "utf8").includes("persona-from-listing")) {
      fail("persona/指令内容未落进目标 harness（~/.claude/CLAUDE.md）");
    }
    const instPath = path.join(home, ".facet", "installed.json");
    if (!existsSync(instPath)) fail("缺安装记录 ~/.facet/installed.json");
    const installs = JSON.parse(readFileSync(instPath, "utf8"))?.installs ?? [];
    if (!installs.some((x) => x.packId === "pk-listing" && x.target === "claude-code")) {
      fail("installed.json 缺 pk-listing/claude-code 安装记录");
    }
    rmSync(home, { recursive: true, force: true });
    return "facet install 真跑：技能落 ~/.claude/skills/<skill>/SKILL.md，指令/persona 落 CLAUDE.md，installed.json 留下记录";
  },
  "us-fm-install-from-listing.A2": async () => {
    const { home, r } = await installFromListing();
    if (r.status !== 0) fail(`install exit=${r.status}: ${String(r.stderr ?? "").slice(0, 200)}`);
    const out = String(r.stdout ?? "");
    rmSync(home, { recursive: true, force: true });
    if (!/完成[:：]/.test(out)) fail("安装输出缺完成行");
    if (!/壹座/.test(out)) fail("安装输出缺「去哪用」的下一步指引（只说了装好了）");
    // Web 面：NextStepsFooter 不因宿主为 null 而整块消失（facet App 传了 onOpenChat）。
    const app = readFileSync(path.join(ROOT, "facet/web/src/App.tsx"), "utf8");
    if (!/onOpenChat=\{\(target\)/.test(app)) fail("facet App 未给 PackDetailPage 传 onOpenChat（下一步向导会整块消失）");
    const pd = readFileSync(path.join(ROOT, "web/src/components/packs/PackDetailPage.tsx"), "utf8");
    if (!/data-testid="pack-install-next"/.test(pd)) fail("NextStepsFooter 缺 pack-install-next 锚点");
    if (!/if \(onOpenChat === null\) return null;/.test(pd)) fail("NextStepsFooter 缺 onOpenChat===null 守卫");
    const zh = JSON.parse(readFileSync(path.join(ROOT, "web/src/locales/zh-CN/common.json"), "utf8"));
    const hint = zh?.packs?.report?.nextHint ?? "";
    if (!hint || !/对话/.test(hint)) fail("packs.report.nextHint 文案缺失或未指明去哪用");
    return `安装输出指明下一步（含「完成」「壹座」）；web NextStepsFooter 有 pack-install-next 且 facet App 传 onOpenChat（文案：${hint}）`;
  },
};
const CHECKS_KEYS = Object.keys(CHECKS);

/** Stub market: /api/packs/:id + skill md 路由（真 CLI 的 http 面）。 */
async function withStubMarket(packs, fn) {
  const app = express();
  app.get("/api/packs/:id", (req, res) => {
    const detail = packs[req.params.id];
    if (!detail) return res.status(404).json({ error: "Pack not found" });
    res.json(detail);
  });
  app.get("/api/packs/:id/versions/:v/skills/:name.md", (req, res) => {
    res.set("Content-Type", "text/markdown").send(`---\nname: "${req.params.name}"\ndescription: "d"\n---\n\n# ${req.params.name}\n`);
  });
  const server = await new Promise((resolve) => { const s = app.listen(0, "127.0.0.1", () => resolve(s)); });
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    return await fn({ base });
  } finally {
    await new Promise((r) => { server.close(() => r()); server.closeAllConnections?.(); });
  }
}

async function installFromListing() {
  const home = mkdtempSync(path.join(os.tmpdir(), "facet-market-install-"));
  const packs = {
    "pk-listing": {
      id: "pk-listing", name: "清单包", version: 1, visibility: "public",
      manifest: {
        skills: [{ name: "pk-listing-skill", description: "d" }],
        instructions: [{ title: "指引", content: "persona-from-listing" }],
        commands: [{ name: "pk-listing-cmd", description: "做一件事", prompt: "p" }],
      },
    },
  };
  const r = await withStubMarket(packs, async ({ base }) => {
    const env = { ...process.env, FACET_LANG: "zh-CN", FACET_HOME: home, FACET_APPLIED_PATH: path.join(home, ".facet", "applied.json") };
    // 必须异步 spawn（execFile）：同步 spawnSync 会卡死本进程事件循环，
    // 同进程里的 stub market 永远答不了 CLI 的 HTTP 请求（实测 ETIMEDOUT）。
    try {
      const { stdout, stderr } = await execFileAsync(process.execPath, [path.join(ROOT, "facet/cli/facet.js"), "install", "pk-listing", "--target", "claude-code", "--base", base], { env, maxBuffer: 32 << 20, timeout: 120_000 });
      return { status: 0, stdout, stderr };
    } catch (e) {
      return { status: e?.code ?? 1, stdout: String(e?.stdout ?? ""), stderr: String(e?.stderr ?? "") };
    }
  });
  return { home, r };
}
void spawnSync;
void CHECKS_KEYS;
const check = CHECKS[`${story}.${scenario}`];
if (!check) fail("unknown story/scenario pair");
Promise.resolve().then(check).then((reason) => console.log(`pass ${story}.${scenario}: ${reason}`)).catch((err) => fail(`断言异常：${err?.message ?? err}`));