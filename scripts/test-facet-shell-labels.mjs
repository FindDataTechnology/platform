#!/usr/bin/env node
// ── Facet shell labels: naming contract guard (overhaul-facet-shell-ia-and-space) ──
//
// The shell names each module by the task a viewer performs there, in the
// viewer's own language (facet-platform spec: "Navigation names modules by the
// viewer's task"). Before this suite, "Studio" survived untranslated in all
// five locales and 策展 read as museum curation — both lived only in locale
// JSON, so nothing caught a regression. This pins the contract:
//
//   1. every locale carries the same entry/account keys;
//   2. no translated locale is left holding the English source string;
//   3. zh-CN carries no Latin word outside the MCP whitelist;
//   4. the zh-CN label set is exactly the decided one;
//   5. docs copy refers to the author surface by the label the entry uses
//      (one concept, one name), and never by an internal architecture term.
//
//   node --test scripts/test-facet-shell-labels.mjs

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const LOCALES = ["en", "zh-CN", "es", "fr", "ja"];
const SOURCE = "en";

/** Acronyms that stay in Latin script by decision, not by omission. */
const LATIN_WHITELIST = ["MCP", "Tide"];

/** Labels whose correct translation IS the English word (cognate, not a
 *  missed translation). Recorded per `locale.group.key` — adding one here is a
 *  claim that the target language really uses the same word, so the guard stays
 *  strict for everything else. */
const COGNATES = new Set(["fr.entries.docs", "fr.entries.rbac", "fr.entries.infra"]); // « Guide », « Permissions », « Infrastructure » sont des mots français

/** The decided label set (proposal: naming by task, one concept one name). */
const ZH_ENTRIES = {
  intro: "介绍",
  packs: "方案市场",
  mcp: "MCP 与技能",
  docs: "使用指南",
  studio: "创作台",
  fleets: "我的团队",
  // 2026-11-22: the material catalog entry (2d5c0f19a, "one material catalog, six
  // species") added a shell entry; the decided set predated it.
  catalog: "素材目录",
  // 2026-11-29: FACET/壹座 接入领域方案页（与官网 /domains 同源）加了这一格。
  // 五语都已就位（Domains/Dominios/Domaines/領域）；这里补的是断言，不是文案。
  domains: "能力域",
  // 2026-12-07: CO/EJ added recruitment entry for FACET 招聘投递页; all five locales in sync.
  recruitment: "招聘投递",
  // 2026-12-19: add-facet-pack-dashboard-ia 的 mine 子视图标题（#/packs?view=mine）
  // 需要一个 entries 键；五语已就位（My charts / マイチャート / Mis gráficos /
  // Mes graphiques）。同前几格：这里补的是断言，不是文案。
  mypacks: "我的方案",
  // 2026-12-24: Facet 级看板目录与 Tide 人工看板入口（#/dashboards、#/tide）。
  // 2026-12-27: #/dashboards 升级为 Pack 工作台（Pack 看板 + 平台看板统一入口），
  // 五语同步由「看板」改为「工作台」。
  tide: "Tide 构建",
  dashboards: "工作台",
  // 2026-12-24: agent-rbac 可见面入口（origin/main 已加五语文案，这里补断言）。
  rbac: "权限与决策",
  // 2026-12-24: 本地 Facet 六层基础层观测台（#/infra）入口。
  infra: "运行观测",
  // 2026-12-25: 交流中心（#/comm，agent 交流单账本可见面；五语已就位，这里补断言）。
  comm: "交流中心",
  // 2026-12-27: 能力目录（#/abilities，领域能力目录可见面；五语已就位，这里补断言）。
  abilities: "能力目录",
  // 2026-12-27: 方案对象入口（#/objects，对象模板与方案对象可见面；五语已就位，这里补断言）。
  objects: "方案对象",
  // 2026-12-31: 对外入口（#/expose，cross-machine-expose 控制台可见面；五语已就位，这里补断言）。
  expose: "对外入口",
  // 2026-12-31: 工作台入口（#/home，已登录后的默认工作面；五语已就位，这里补断言）。
  home: "工作台",
  // 2027-01-02: 凭据可见面（#/credentials，f3fd360a18；五语已就位，这里补断言）。
  credentials: "凭据",
};
const ZH_ACCOUNT = {
  menuLabel: "账号",
  mine: "我的发布",
  curate: "内容运营",
  // facet-settings-surface (D): the account menu gains the settings doorway.
  settings: "设置",
  // 2026-12-19: 账号菜单的「我的功能集」入口（与 entries.mypacks 同文案）。
  mypacks: "我的方案",
};

const load = (locale) =>
  JSON.parse(readFileSync(path.join(root, "web", "src", "locales", locale, "common.json"), "utf8"));

const shellOf = (locale) => load(locale).facetShell;

test("every locale carries the same entry and account keys", () => {
  const source = shellOf(SOURCE);
  for (const locale of LOCALES) {
    const shell = shellOf(locale);
    assert.deepEqual(Object.keys(shell.entries).sort(), Object.keys(source.entries).sort(), `${locale} entries`);
    assert.deepEqual(Object.keys(shell.account).sort(), Object.keys(source.account).sort(), `${locale} account`);
    // The retired namespace must not linger: a leftover `tabs` block means a
    // half-done rename that silently renders raw keys at runtime.
    assert.equal(shell.tabs, undefined, `${locale} still carries facetShell.tabs`);
  }
});

test("no translated locale is left holding the English source string", () => {
  const source = shellOf(SOURCE);
  for (const locale of LOCALES.filter((l) => l !== SOURCE)) {
    for (const group of ["entries", "account"]) {
      for (const [key, value] of Object.entries(source[group])) {
        if (COGNATES.has(`${locale}.${group}.${key}`)) continue;
        assert.notEqual(
          shellOf(locale)[group][key],
          value,
          `${locale}.${group}.${key} still reads the English source (${JSON.stringify(value)})`,
        );
      }
    }
  }
});

test("zh-CN carries no Latin word outside the MCP whitelist", () => {
  const shell = shellOf("zh-CN");
  for (const group of ["entries", "account"]) {
    for (const [key, value] of Object.entries(shell[group])) {
      let stripped = value;
      for (const ok of LATIN_WHITELIST) stripped = stripped.replaceAll(ok, "");
      assert.equal(
        /[A-Za-z]/.test(stripped),
        false,
        `zh-CN.${group}.${key} = ${JSON.stringify(value)} carries untranslated Latin text`,
      );
    }
  }
});

test("zh-CN labels are exactly the decided set", () => {
  assert.deepEqual(shellOf("zh-CN").entries, ZH_ENTRIES);
  assert.deepEqual(shellOf("zh-CN").account, ZH_ACCOUNT);
});

test("the view titles agree with their entries", () => {
  // The creation face's own title bar is gone (single chrome row); the docs
  // view's title names the same module as the entries row.
  const zh = load("zh-CN");
  assert.equal(zh.facetDocs.title, ZH_ENTRIES.docs, "facetDocs.title must match entries.docs");
  assert.equal(zh.facetCurate.title, ZH_ACCOUNT.curate, "facetCurate.title must match account.curate");
  // 我的发布 had TWO names: the account entry (and every doc reference) said
  // 我的发布 while its own page heading said 我的智能体 — the exact
  // one-concept-two-names drift this change exists to remove. Pinned in every
  // locale, not just zh: the other four had the same split.
  for (const locale of LOCALES) {
    const doc = load(locale);
    assert.equal(
      doc.facetMine.title,
      doc.facetShell.account.mine,
      `${locale}: facetMine.title must match facetShell.account.mine`,
    );
  }
});

test("docs name the author surface with the entry's label", () => {
  for (const locale of LOCALES) {
    const doc = load(locale);
    const label = doc.facetShell.account.mine;
    assert.equal(
      doc.facetDocs.create.route3.includes(label),
      true,
      `${locale}: facetDocs.create.route3 must name the author surface ${JSON.stringify(label)}`,
    );
  }
});

test("docs carry no internal architecture term for the author surface", () => {
  // "作者面" / "creator console" read as platform structure, not as a place the
  // author recognizes; the entry label replaced them.
  const banned = ["作者面", "author surface", "creator console", "consola del autor", "console d'auteur", "作者コンソール"];
  for (const locale of LOCALES) {
    const doc = load(locale);
    const haystack = JSON.stringify(doc.facetDocs);
    for (const term of banned) {
      assert.equal(haystack.includes(term), false, `${locale}: facetDocs still says ${JSON.stringify(term)}`);
    }
  }
});

test("no facet-owned surface uses the retired term 功能集", () => {
  // 「功能集」 was retired on 2026-10-27 (docs/creating-packs.md §1.5: the
  // distributable unit is 能力包, the market is 能力市场). It survived in the
  // shell's own browser-tab title and in every CLI message — surfaces no
  // locale-key guard looks at, because they are not in common.json. 壹座's own
  // copy is covered by the next test (2026-11-11: both 壹座 strings shipped to
  // production still saying 功能集 — this guard had deliberately skipped them).
  const retired = "功能集";
  const surfaces = [
    "facet/web/index.html",
    "facet/cli/facet.js",
    "facet/cli/README.md",
  ];
  for (const rel of surfaces) {
    const text = readFileSync(path.join(root, rel), "utf8");
    assert.equal(text.includes(retired), false, `${rel} still says ${JSON.stringify(retired)} — the retired term`);
  }
  // And the browser tab must name the market the way the entry row does.
  const html = readFileSync(path.join(root, "facet", "web", "index.html"), "utf8");
  assert.equal(html.includes("方案市场"), true, "index.html <title> must use the same market label as the entry row");
  assert.equal(html.includes("方案市场") && html.includes("<title>"), true);
});

test("no facet-owned surface carries a truncated copy of the retired term", () => {
  // 功能集 was retired, but the corpus ALSO held 「功集」 — the same term with
  // 能 lost, in the CLI's own help text and in a doc command sample. A reader
  // copies `facet publish <功集id>` and it cannot work. The 功能集 check above
  // cannot see it (different string), so pin the fragment too.
  const fragment = "功集";
  for (const rel of ["facet/web/index.html", "facet/cli/facet.js", "facet/cli/README.md", "docs/creating-packs.md"]) {
    const text = readFileSync(path.join(root, rel), "utf8");
    assert.equal(text.includes(fragment), false, `${rel} still says ${JSON.stringify(fragment)} — truncated 功能集`);
  }
});

test("the unit is called 智能体 everywhere a reader can see it", () => {
  // 2026-11-11 ruling: user-facing copy says 智能体 (en: Agent), market =
  // 智能体市场. 能力包 was the glossary's word for ~2 weeks and never appeared in
  // the product; leaving it in the CLI while the shell/壹座/docs said 智能体 made
  // one concept carry two names. The glossary line itself may name the retired
  // term — that is the one place allowed to, and it says 停用 on the same line.
  const retired = "能力包";
  const surfaces = ["facet/web/index.html", "facet/cli/facet.js", "facet/cli/README.md", "docs/creating-packs.md"];
  for (const rel of surfaces) {
    const lines = readFileSync(path.join(root, rel), "utf8").split("\n");
    lines.forEach((line, i) => {
      if (!line.includes(retired)) return;
      assert.equal(
        line.includes("停用"),
        true,
        `${rel}:${i + 1} still says ${JSON.stringify(retired)} outside the retirement note: ${line.trim().slice(0, 80)}`,
      );
    });
  }
});

test("no user-facing zh-CN string carries a retired unit name", () => {
  // 2026-11-11 shipped a facet bundle whose 壹座 copy still read
  // 「本机已装功能集」 / 「已装的功能集仍在…」 — the guards above scan the shell's
  // own files, so nothing looked at common.json values. Scan every zh-CN value
  // (recursively) for the retired unit names; the glossary is CONTEXT.md, not
  // locale copy, so it is out of scope by construction rather than allowlisted.
  const retired = ["功能集", "功集", "能力包"];
  const walk = (node, trail) => {
    if (typeof node === "string") {
      for (const term of retired) {
        assert.equal(
          node.includes(term),
          false,
          `zh-CN common.json ${trail} still says ${JSON.stringify(term)}: ${JSON.stringify(node.slice(0, 60))}`,
        );
      }
      return;
    }
    if (node && typeof node === "object") {
      for (const [k, v] of Object.entries(node)) walk(v, trail ? `${trail}.${k}` : k);
    }
  };
  walk(load("zh-CN"), "");
});
