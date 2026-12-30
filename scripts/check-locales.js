#!/usr/bin/env node
// check-locales: enforce translation-resource parity.
//
// Loads every web/src/locales/<locale>/common.json and asserts:
//   1. each non-English locale exposes exactly the same key set as `en`
//      (no missing keys, no extra/stale keys);
//   2. no value is empty.
//
// Exits non-zero on any drift so a mis-translated or half-translated bundle
// fails the build (wired into `web:build`). English is the source of truth.
//
// Run: `npm run check:locales` (root) or `node scripts/check-locales.js`.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { collectKeys, diffLocale, emptyKeys } from "./locale-parity.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SOURCE = "en";
let errors = 0;

// The web locale set is data, not a hard-coded list: registry.json is the one
// place that declares which locales ship. Adding a language means adding its
// locale directory + a registry entry (no gate/code edit).
function readWebLocaleRegistry() {
  const file = path.join(root, "web", "src", "locales", "registry.json");
  if (!fs.existsSync(file)) return null;
  const registry = JSON.parse(fs.readFileSync(file, "utf8"));
  if (!registry || !Array.isArray(registry.locales) || registry.locales.length === 0) return null;
  const codes = registry.locales.map((entry) => entry && entry.code).filter((code) => typeof code === "string" && code.trim());
  if (codes.length !== registry.locales.length) return null;
  if (new Set(codes).size !== codes.length) return null;
  if (registry.default && !codes.includes(registry.default)) return null;
  return { codes, defaultLocale: registry.default };
}
const webLocaleRegistry = readWebLocaleRegistry();
if (!webLocaleRegistry) {
  console.error("[check-locales] web/src/locales/registry.json is missing or malformed");
  errors++;
}

// Each source tree is judged against ITS OWN locale bundle. Comparing an Expo
// `t("inbox.x")` against web/src/locales would be a false red; comparing it
// against nothing (the old gate) is a false green.
const localeSources = {
  web: {
    dir: path.join(root, "web", "src", "locales"),
    // Declared language set. Comparing whatever directories happen to exist
    // proves parity INSIDE the set, not that the set is whole: deleting `fr/`
    // entirely left the remaining locales in perfect agreement and the gate
    // green (measured 2026-12-04). Missing locale or zero-key bundle = failure.
    expected: webLocaleRegistry ? webLocaleRegistry.codes : [],
    locales: () =>
      fs.readdirSync(localeSources.web.dir).filter((d) => fs.statSync(path.join(localeSources.web.dir, d)).isDirectory()),
    load: (locale) => loadJson(path.join(localeSources.web.dir, locale, "common.json")),
  },
  app: {
    dir: path.join(root, "app", "src", "i18n"),
    expected: ["en", "zh-CN"],
    locales: () =>
      fs.readdirSync(localeSources.app.dir)
        .filter((f) => f.endsWith(".json"))
        .map((f) => f.slice(0, -5)),
    load: (locale) => loadJson(path.join(localeSources.app.dir, `${locale}.json`)),
  },
};

const localeKeySets = {}; // source name → union of keys across its locales
let localeCount = 0;

function loadJson(file) {
  const text = fs.readFileSync(file, "utf8");
  assertNoDuplicateKeys(file, text);
  return JSON.parse(text);
}

// JSON.parse silently keeps the LAST of two identical keys — duplicate keys are
// legal JSON, so a merge that leaves `"unknown"` twice (measured 2026-12-06 in
// ja/common.json) parses clean and every downstream gate stays green unless the
// comma was also dropped. Scan the raw text for same-object repeats.
// A string token is a key iff the next structural char is `:`; the object it
// belongs to is whatever is on top of the brace stack when the string is read.
// shortcut: keys are compared after JSON.parse of their own literal, so
// `"a"` and `"a"` are NOT equated; upgrade if locale files ever escape keys.
function assertNoDuplicateKeys(file, text) {
  const stack = []; // per open object: Set of seen keys; null marks an array
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === "{") { stack.push(new Set()); continue; }
    if (c === "[") { stack.push(null); continue; }
    if (c === "}" || c === "]") { stack.pop(); continue; }
    if (c !== '"') continue;
    let j = i + 1;
    while (j < text.length && text[j] !== '"') j += text[j] === "\\" ? 2 : 1;
    const key = JSON.parse(text.slice(i, j + 1));
    i = j;
    let k = j + 1;
    while (k < text.length && /\s/.test(text[k])) k++;
    if (text[k] !== ":") continue; // a string value, not a key
    const seen = stack[stack.length - 1];
    if (!seen) continue;
    if (seen.has(key)) {
      errors++;
      console.error(`[check-locales] duplicate key "${key}" in ${path.relative(root, file)}`);
    } else {
      seen.add(key);
    }
  }
}

for (const [srcName, src] of Object.entries(localeSources)) {
  if (!fs.existsSync(src.dir)) {
    console.error(`[check-locales] ${srcName} locales dir not found: ${src.dir}`);
    errors++;
    continue;
  }
  const locales = src.locales();
  if (!locales.includes(SOURCE)) {
    console.error(`[check-locales] ${srcName}: source locale '${SOURCE}' missing from ${src.dir}`);
    errors++;
    continue;
  }
  for (const locale of src.expected) {
    if (!locales.includes(locale)) {
      console.error(`[check-locales] ${srcName}: declared locale '${locale}' is missing from ${src.dir}`);
      errors++;
    } else if (collectKeys(src.load(locale)).length === 0) {
      console.error(`[check-locales] ${srcName}/${locale}: empty bundle (0 keys)`);
      errors++;
    }
  }
  localeCount += locales.length;
  const sourceKeys = new Set(collectKeys(src.load(SOURCE)));
  const allKeys = new Set();
  for (const locale of locales) {
    const data = src.load(locale);
    for (const k of collectKeys(data)) allKeys.add(k);
    if (locale === SOURCE) {
      for (const key of emptyKeys(data)) {
        console.error(`[check-locales] ${srcName}/${SOURCE}: empty value at '${key}'`);
        errors++;
      }
      continue;
    }
    const { keys, missing, extra, empty } = diffLocale(sourceKeys, data);
    if (missing.length || extra.length || empty.length) {
      errors++;
      console.error(`[check-locales] ${srcName}/${locale}: drift from '${SOURCE}'`);
      for (const k of missing) console.error(`  - missing: ${k}`);
      for (const k of extra) console.error(`  - extra:   ${k}`);
      for (const k of empty) console.error(`  - empty:   ${k}`);
    } else {
      console.log(`[check-locales] ${srcName}/${locale}: OK (${keys.size} keys)`);
    }
  }
  localeKeySets[srcName] = allKeys;
}

// Dynamic-key enumeration below is web-only (zhiyu.kind).
const sourceKeys = localeKeySets.web ?? new Set();

if (errors) {
  console.error(`\n[check-locales] ${errors} locale bundle(s) with drift. Fix the above.`);
  process.exit(1);
}

// ── 代码侧键存在性（2026-10-29 增补） ─────────────────────────────────────
//
// 上面的比对只证「各语言之间一致」——**一致地缺失**照样全绿。真实事故：
// BlueprintStudioPage 用的是 `blueprints.judge.model.*`，而资源里那批键躺在
// `blueprints.model.*` 下（无人引用的孤儿块），于是评审模型下拉的标签与提示
// 全渲染成原始键名，而 locale 门五语「OK (2456 keys)」照过。
//
// 分级处置（fix-zhiyu-pass-mark-and-delivery-failure-surface 2026-11-18 改版）：
//   · 存量缺口进 scripts/locale-coverage-baseline.txt（一行一键，带车道与日期）；
//   · 覆盖门只对**基线之外**的缺键判红——存量按各自车道的节奏清，新代码再也进不来裸键；
//   · ENFORCED_PREFIXES 保留：本 change 直属的界面（zhiyu）连存量都不许有。
//
// 旧版是「白名单前缀判红 + 其余只告警（156 条长年告警）」。告警没人看，等于没有门：
// 11-18 的 `zhiyu.event.im_delivery_failed` 就是这么漏到生产屏幕上的。棘轮把
// 「永远绿的告警」换成「一次记账、之后一步不许退」。
// 两个源树共用同一套 locale 资源：`web/src`（壹座主应用）和 `facet/web/src`
// （谦面壳；通过 `@` 别名引入 web/src 的 i18n）。只扫前者会让谦面子树的裸键
// 一路绿灯（真实事故：CurateView 的 common.search / facetCurate.loading）。
// 每个源树按**它自己的** locale 资源判定。web 与 facet 共用 web/src/locales
// （facet 通过 @ 别名引入 web/src 的 i18n）；Expo app 有自己的
// app/src/i18n/{zh-CN,en}.json；小程序没有 i18n 运行时（文案是中文字面量），
// 未来若出现 t() 则按它镜像的 web 词表校验。
const sourceTrees = [
  { name: "web", scanDir: path.join(root, "web", "src"), localeSource: "web" },
  { name: "facet", scanDir: path.join(root, "facet", "web", "src"), localeSource: "web" },
  { name: "app", scanDir: path.join(root, "app", "src"), localeSource: "app" },
  { name: "miniapp", scanDir: path.join(root, "miniapp", "src"), localeSource: "web" },
];
const LITERAL_T_RE = /\bt\(\s*["'`]([A-Za-z0-9_$][A-Za-z0-9_$.\-]*)["'`]/g;
const KEY_ALLOWLIST = new Set();
// 本 change 直属的界面：连存量都不豁免。
const ENFORCED_PREFIXES = ["blueprints.", "zhiyu."];
// ...但 zhiyu 下有一个前缀不属于本 change：会议采集（MeetingPanel /
// CaptureSession）是 meeting-capture 那条在途车道的界面，它自己缺 18 个键，
// 归它自己清。把它划出去而不是替它补文案，理由同基线文件的开头。
const ENFORCED_EXEMPT = ["zhiyu.meeting."];
const BASELINE_FILE = path.join(root, "scripts", "locale-coverage-baseline.txt");

const baselineKeys = new Set();
let baselineStale = 0;
let baselineDateErrors = 0;
if (fs.existsSync(BASELINE_FILE)) {
  for (const raw of fs.readFileSync(BASELINE_FILE, "utf8").split("\n")) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    baselineKeys.add(line.split(/\s+#/)[0].trim());
    // 豁免不是状态：每行都得住明车道 + 日期（YYYY-MM-DD），否则无从判断何时该清。
    const comment = (line.split(/\s+#/)[1] ?? "").trim();
    if (!/\d{4}-\d{2}-\d{2}/.test(comment)) {
      console.error(`[check-locales] baseline entry lacks a date (YYYY-MM-DD): ${line}`);
      baselineDateErrors++;
    }
  }
}

// i18next 把 `t("x.y", { count })` 解析成 `x.y_one` / `x.y_other`（以及
// `_zero`/`_two`/`_few`/`_many`）。代码写的是不带后缀的基名，资源里只有带后缀
// 的复数形式——只按字面查会把真存在的键报成缺失（首版就这样误报了
// `fleet.live.summary`）。任一带复数后缀的形式在场即视为已解析。
const PLURAL_SUFFIXES = ["_zero", "_one", "_two", "_few", "_many", "_other"];
// 判的是「该树的全部 locale 都缺」——某个 t() 键只有在**每个** locale 都查不到时
// 才会渲染成裸键。逐语比较（上面）已兜住单语漂移，这里再看一眼全体。
const hasKey = (localeSource, base) => {
  const keys = localeKeySets[localeSource];
  return keys.has(base) || PLURAL_SUFFIXES.some((s) => keys.has(base + s));
};

function* walk(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === "node_modules" || entry.name === "dist") continue;
      yield* walk(full);
    } else if (/\.(ts|tsx|js|jsx|mjs)$/.test(entry.name)) {
      yield full;
    }
  }
}

const unknownKeys = new Map(); // key → Set(files)
for (const tree of sourceTrees) {
  if (!fs.existsSync(tree.scanDir)) continue;
  for (const file of walk(tree.scanDir)) {
    const text = fs.readFileSync(file, "utf8");
    for (const m of text.matchAll(LITERAL_T_RE)) {
      const key = m[1];
      // 只审「像资源键」的字面量（含点）；纯单词多为变量名或非 i18n 调用。
      if (!key.includes(".")) continue;
      if (KEY_ALLOWLIST.has(key)) continue;
      if (hasKey(tree.localeSource, key)) continue;
      if (!unknownKeys.has(key)) unknownKeys.set(key, new Set());
      unknownKeys.get(key).add(path.relative(root, file));
    }
  }
}

const isEnforced = (k) =>
  ENFORCED_PREFIXES.some((p) => k.startsWith(p)) && !ENFORCED_EXEMPT.some((p) => k.startsWith(p));
const enforced = [...unknownKeys.entries()].filter(([k]) => isEnforced(k));
const baselined = [...unknownKeys.entries()].filter(([k]) => !isEnforced(k) && baselineKeys.has(k));
const fresh = [...unknownKeys.entries()].filter(([k]) => !isEnforced(k) && !baselineKeys.has(k));

// 基线缩水（键补上了 / 那处 t() 删了）本身是好事，但基线行留着就变成无人问的
// 永久豁免。所以 stale 判红，强制删行——空基线是目标状态。
const stillMissing = new Set([...enforced.map(([k]) => k), ...baselined.map(([k]) => k)]);
for (const k of baselineKeys) if (!stillMissing.has(k)) baselineStale++;

if (baselined.length) {
  console.log(
    `[check-locales] ${baselined.length} key(s) still missing but baselined (see scripts/locale-coverage-baseline.txt).`,
  );
}
if (baselineStale) {
  console.error(
    `[check-locales] ${baselineStale} baseline line(s) no longer needed — delete them from scripts/locale-coverage-baseline.txt.`,
  );
}

if (enforced.length) {
  console.error(`\n[check-locales] ${enforced.length} key(s) referenced in code but absent from every locale:`);
  for (const [key, files] of enforced) console.error(`  - ${key}  ← ${[...files].join(", ")}`);
  console.error(`\nThese are in ${ENFORCED_PREFIXES.join(" / ")} — this change owns them and they cannot be baselined.`);
}

if (fresh.length) {
  console.error(`\n[check-locales] ${fresh.length} NEW key(s) referenced in code but absent from every locale:`);
  for (const [key, files] of fresh) console.error(`  - ${key}  ← ${[...files].join(", ")}`);
  console.error("\nThese would render as raw key strings at runtime. Add the string to every locale,");
  console.error("or (rarely) record it in scripts/locale-coverage-baseline.txt with a lane and a date.");
}

// One exit, after both lists — a run that trips both must show both.
if (enforced.length || fresh.length || baselineStale || baselineDateErrors) process.exit(1);
console.log(`[check-locales] code-side key references OK (${ENFORCED_PREFIXES.join(", ")}; baseline ${baselineKeys.size}).`);

// ── 动态键枚举完整性（gate-dynamic-i18n-keys 2026-12-05） ──────────────────
//
// 字面量扫描看不见 `t(\`a.b.${x}\`)`、`t(cond ? "a" : "b")`、`t(keyFromServer)`
// 这类动态键。三种形态分别处理：
//
//   1. 模板字面量 `t(\`a.${b}\`)` — 静态前缀 "a." 可提取，查 DYNAMIC_KEY_PREFIXES
//      展开校验；不在值表里则报「前缀不在词表」提醒。
//   2. 条件三元 `t(cond ? "a" : "b")` — 两个分支都是字面量，逐一校验。
//   3. 纯变量 `t(keyFromServer)` — 真运行时，建立显式白名单（scripts/dynamic-key-whitelist.txt），
//      逐条带理由，不静默放过。
//
// 负例（scripts/test-dynamic-key-gate.mjs）：造一个动态键缺失场景断言会红。

const DYNAMIC_KEY_PREFIXES = [
  // 工作台首页（IA 收紧）两张固定枚举表：四份读面的名字与四个规模格子。
  "facetHome.faces.",
  "facetHome.stats.",
  // 五区呈现层（redesign-tide-workbench）：NAV_ZONES 的 id 固定五值。
  "nav.zone.",
  "zhiyu.kind.",
  "console.wave.status.",
  "console.wave.escalationMode.",
  "facetDomains.access.",
  "domainsPage.face.",
  "domainsPage.detail.demo.channel.",
  "botsPage.toolsOffReason.",
  "settings.connections.doors.refPurpose.",
  "settings.connections.doors.refName.",
  "settings.connections.doors.lineName.",
];
const DYNAMIC_KEY_VALUES = {
  // HomeView 的四份读面（与 home-model.ts 的 FACE_LABELS 一一对应）。
  "facetHome.faces.": ["dashboards", "mypacks", "specs", "catalog"],
  // HomeView 的规模格子（顺序即页面顺序）。
  "facetHome.stats.": ["boards", "specs", "abilities", "domains"],
  // 五区呈现层（redesign-tide-workbench）：NAV_ZONES 的 id 固定五值。
  "nav.zone.": ["workbench", "chat", "assets", "capabilities", "run"],
  // 与 ZhiyuRoomPage 的 MemberRow.kind 联合类型保持一致。
  "zhiyu.kind.": ["user", "facade", "agent", "guest"],
  // tide 波次泳道（add-tide-coding-domain 4.5）：簇状态三态 + 升级处置三档
  "console.wave.status.": ["ready", "claimed", "merged"],
  "console.wave.escalationMode.": ["block-until-human", "record-and-continue", "silent"],
  // 谦面领域卡徽章：DomainsView 的 accessLabel(cls) 拼 cardEvidenceState 分类
  // （available/stale/login/tool/internal/web/none/unknown 各自一义）。登记以免动态键漏检。
  "facetDomains.access.": ["available", "stale", "login", "tool", "internal", "web", "none", "unknown"],
  // 方案详情共享体（DomainSolutionView）的 12 个 face kind；动态键 t(`domainsPage.face.${kind}`)。
  "domainsPage.face.": ["site", "web", "console", "workspace", "board", "mcp", "gateway_mcp", "cli", "embed", "facet_pack", "product", "in_platform"],
  // 演示通道按钮：channelLabel 把任意 channel 归到三桶（workspace/sandbox/product）。
  "domainsPage.detail.demo.channel.": ["workspace", "sandbox", "product"],
  // BotsPage 的工具关闭原因（server/bots.js TOOL_POSTURE_REASONS 去掉 on）。
  "botsPage.toolsOffReason.": ["ceiling_off", "bot_switch_off", "allowlist_empty"],
  // CredentialDoors 按连接 id / 线 id 取展示名与用途；值来自 /api/connections。
  "settings.connections.doors.refPurpose.": [
    "ciyuan-account", "registry", "facet-market", "connector", "connector-bindings",
    "search", "paper-trading", "line-wire-customer", "line-lex",
  ],
  "settings.connections.doors.refName.": [
    "ciyuan-account", "registry", "facet-market", "connector", "connector-bindings",
    "search", "paper-trading", "line-wire-customer", "line-lex",
  ],
  "settings.connections.doors.lineName.": ["wire", "wire-customer", "lex"],
};

// App (Expo) has its own locale bundle; these prefixes live there, not in web/.
// `pair.err` is camelCased by cap() in app/src/app/pair.tsx, so values append
// directly to the prefix rather than after a dot.
const APP_DYNAMIC_KEY_VALUES = {
  "resources.type.": ["all", "chart", "file"],
  "cron.interval.": ["minute", "hour", "day", "week"],
  "zhiyu.handoff.": ["private_window", "invite", "subscription"],
  "pair.err": ["Code", "Network", "OldServer", "Unknown"],
};

// t(\`prefix.${var}\`)  — 捕获模板字面量静态前缀（首个 ${ 之前的部分）
const TEMPLATE_T_RE = /\bt\(\s*`([^`$]*(?:\$\{[^}]*\}[^`$]*)*)`/g;
// 从模板字面量内容提取第一个静态前缀（到首个 ${ 为止）
function extractStaticPrefix(template) {
  const dollar = template.indexOf("${");
  return dollar === -1 ? template : template.slice(0, dollar);
}

// t(cond ? "a" : "b") — 捕获两个字面量分支
const TERNARY_T_RE = /\bt\([^)]*?\?\s*["'`]([A-Za-z0-9_$][A-Za-z0-9_$.\-]*)["'`]\s*:\s*["'`]([A-Za-z0-9_$][A-Za-z0-9_$.\-]*)["'`]/g;

// 纯变量 t(key) — 真运行时，建立显式白名单
const DYNAMIC_KEY_WHITELIST_FILE = path.join(root, "scripts", "dynamic-key-whitelist.txt");
const dynamicWhitelist = new Set();
if (fs.existsSync(DYNAMIC_KEY_WHITELIST_FILE)) {
  for (const raw of fs.readFileSync(DYNAMIC_KEY_WHITELIST_FILE, "utf8").split("\n")) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const key = line.split(/\s+#/)[0].trim();
    const reason = (line.split(/\s+#/)[1] ?? "").trim();
    if (!reason) {
      console.error(`[check-locales] whitelist entry '${key}' lacks a reason (# ...)`);
      process.exit(1);
    }
    dynamicWhitelist.add(key);
  }
}

let dynErrors = 0;
const dynMissingPrefixes = new Map(); // prefix → Set(files)
const dynWarnPrefixes = new Set();   // prefix 有前缀但不在 DYNAMIC_KEY_PREFIXES
const dynamicVarKeys = new Set();     // 纯变量调用（t(var)）

for (const tree of sourceTrees) {
  if (!fs.existsSync(tree.scanDir)) continue;
  for (const file of walk(tree.scanDir)) {
    const text = fs.readFileSync(file, "utf8");

    const treeKeys = tree.localeSource === "app" ? (localeKeySets.app ?? new Set()) : sourceKeys;

    // 1. 模板字面量 t(\`prefix.${var}\`)
    for (const m of text.matchAll(TEMPLATE_T_RE)) {
      const template = m[1];
      const prefix = extractStaticPrefix(template);
      if (!prefix.includes(".")) continue;
      // App 树按自己的词表校验（web 词表里没有 app 键，不能混用）。
      const appValues = tree.localeSource === "app" ? APP_DYNAMIC_KEY_VALUES[prefix] : null;
      // 前缀已覆盖在 DYNAMIC_KEY_PREFIXES 里 → 逐个值展开校验
      if (appValues) {
        for (const value of appValues) {
          if (!treeKeys.has(prefix + value)) {
            console.error(`[check-locales] dynamic key ${prefix}${value} is referenced in code but missing from app/${SOURCE}`);
            dynErrors++;
          }
        }
      } else if (DYNAMIC_KEY_PREFIXES.includes(prefix)) {
        for (const value of DYNAMIC_KEY_VALUES[prefix] ?? []) {
          if (!treeKeys.has(prefix + value)) {
            console.error(`[check-locales] dynamic key ${prefix}${value} is referenced in code but missing from '${SOURCE}'`);
            dynErrors++;
          }
        }
      } else {
        // 前缀不在 DYNAMIC_KEY_PREFIXES 里：检查前缀节点是否在词表里。
        // prefix 已含尾部点（如 "tasks.status."），直接看是否有 key 以其开头。
        const prefixExists = [...treeKeys].some((k) => k === prefix.slice(0, -1) || k.startsWith(prefix));
        if (prefixExists) {
          dynWarnPrefixes.add(prefix);
        } else {
          if (!dynMissingPrefixes.has(prefix)) dynMissingPrefixes.set(prefix, new Set());
          dynMissingPrefixes.get(prefix).add(path.relative(root, file));
        }
      }
    }

    // 2. 条件三元 t(cond ? "a" : "b")
    for (const m of text.matchAll(TERNARY_T_RE)) {
      for (const key of [m[1], m[2]]) {
        if (!key.includes(".")) continue;
        if (hasKey(tree.localeSource, key)) continue;
        if (!dynamicVarKeys.has(key)) dynamicVarKeys.add(key);
        // 三元分支也是字面量缺失 → 与字面量扫描同样判红
        if (!KEY_ALLOWLIST.has(key)) {
          console.error(`[check-locales] ternary branch key '${key}' is missing from '${SOURCE}'`);
          dynErrors++;
        }
      }
    }
  }
}

// 3. 纯变量 t(key) — 扫描所有 t( 调用（非字面量、非模板字面量）
// 负向后行断言防 setTimeout(fn) 误匹配
const PURE_VAR_T_RE = /(?<![a-zA-Z0-9_$])t\(\s*([A-Za-z_$][A-Za-z0-9_$.]*)\s*[,)]/g;
for (const tree of sourceTrees) {
  if (!fs.existsSync(tree.scanDir)) continue;
  for (const file of walk(tree.scanDir)) {
    const text = fs.readFileSync(file, "utf8");
    // 排除已被字面量/模板字面量/三元覆盖的调用
    const covered = new Set();
    for (const m of text.matchAll(LITERAL_T_RE)) covered.add(m.index);
    for (const m of text.matchAll(TEMPLATE_T_RE)) covered.add(m.index);
    for (const m of text.matchAll(TERNARY_T_RE)) covered.add(m.index);
    for (const m of text.matchAll(PURE_VAR_T_RE)) {
      if (covered.has(m.index)) continue;
      const key = m[1];
      if (!key.includes(".")) continue;
      // this.x / this._foo — React class property access, not i18n keys
      if (key.startsWith("this.")) continue;
      if (dynamicWhitelist.has(key)) continue;
      if (!dynamicVarKeys.has(`${key} (t(var))`)) dynamicVarKeys.add(`${key} (t(var))`);
      dynErrors++;
      console.error(`[check-locales] t(${key}) — truly dynamic key not in whitelist (scripts/dynamic-key-whitelist.txt)`);
    }
  }
}

if (dynMissingPrefixes.size) {
  console.error(`\n[check-locales] ${dynMissingPrefixes.size} dynamic prefix(es) not found in '${SOURCE}':`);
  for (const [prefix, files] of dynMissingPrefixes) {
    console.error(`  - ${prefix}  ← ${[...files].join(", ")}`);
  }
  console.error("Add the prefix + all possible values to every locale, or add it to DYNAMIC_KEY_PREFIXES with values.");
}

if (dynWarnPrefixes.size) {
  console.log(`[check-locales] ${dynWarnPrefixes.size} dynamic prefix(es) exist in '${SOURCE}' but not in DYNAMIC_KEY_PREFIXES (values not enumerated): ${[...dynWarnPrefixes].join(", ")}`);
}

if (dynamicVarKeys.size) {
  console.error(`\n[check-locales] ${dynamicVarKeys.size} dynamic key reference(s) that may render as raw keys:`);
  for (const k of dynamicVarKeys) console.error(`  - ${k}`);
}

if (dynErrors) {
  console.error(`\nDynamic key values/keys are missing from '${SOURCE}' — would render as raw key strings.`);
  process.exit(1);
}

console.log(`[check-locales] dynamic key references OK (template ${dynWarnPrefixes.size}, whitelist ${dynamicWhitelist.size}).`);
console.log(`[check-locales] all ${localeCount} locale bundles OK.`);
