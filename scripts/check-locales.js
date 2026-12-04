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
    expected: ["en", "zh-CN", "ja", "fr", "es"],
    locales: () =>
      fs.readdirSync(localeSources.web.dir).filter((d) => fs.statSync(path.join(localeSources.web.dir, d)).isDirectory()),
    load: (locale) =>
      JSON.parse(fs.readFileSync(path.join(localeSources.web.dir, locale, "common.json"), "utf8")),
  },
  app: {
    dir: path.join(root, "app", "src", "i18n"),
    expected: ["en", "zh-CN"],
    locales: () =>
      fs.readdirSync(localeSources.app.dir)
        .filter((f) => f.endsWith(".json"))
        .map((f) => f.slice(0, -5)),
    load: (locale) => JSON.parse(fs.readFileSync(path.join(localeSources.app.dir, `${locale}.json`), "utf8")),
  },
};

let errors = 0;
const localeKeySets = {}; // source name → union of keys across its locales
let localeCount = 0;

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

// ── 动态键的枚举完整性（redesign-zhiyu-surfaces 实证） ─────────────────────
//
// 上面的字面量扫描看不见 `t(\`a.b.${x}\`)` 这种动态键——而漏配恰恰发生在这里：
// 房间花名册对六个访客席位渲染出了裸键 `zhiyu.kind.guest`，因为 `zhiyu.kind`
// 只有 user/facade/agent 三档，而 `m.kind` 的联合类型里也没有 guest，
// **类型检查因此也拦不住**。
//
// 这里枚举那些「值域是有限集合、且被拼进键里」的前缀：每个已知取值都必须在
// en 词表里存在。加一个新 seat kind 而不加词条，这条立刻红。
const DYNAMIC_KEY_PREFIXES = ["zhiyu.kind."];
const DYNAMIC_KEY_VALUES = {
  // 与 ZhiyuRoomPage 的 MemberRow.kind 联合类型保持一致。
  "zhiyu.kind.": ["user", "facade", "agent", "guest"],
};
let dynErrors = 0;
for (const prefix of DYNAMIC_KEY_PREFIXES) {
  for (const value of DYNAMIC_KEY_VALUES[prefix] ?? []) {
    if (!sourceKeys.has(prefix + value)) {
      console.error(`[check-locales] dynamic key ${prefix}${value} is referenced in code but missing from '${SOURCE}'`);
      dynErrors++;
    }
  }
}
if (dynErrors) {
  console.error("\nA value the code can produce has no translation — it would render as a raw key.");
  process.exit(1);
}

console.log(`[check-locales] all ${localeCount} locale bundles OK.`);
