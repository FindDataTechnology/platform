import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

import {
  MOBILE_CHROME_KEYS,
  MOBILE_MISSING_TERM_MARK,
  MOBILE_SHIPPED_LOCALES,
  chromeTermKey,
  isShippedLocale,
  missingTermLabel,
  termFallbackLng,
  unshippedLocaleNote,
} from "../packages/core/src/mobile-terms.ts";
import { evaluateMobileTerms, renderMobileTermsMarkdown } from "../scripts/mobile-parity-gate.mjs";

const ROOT = path.resolve(import.meta.dirname, "..");
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8");
const json = (rel) => JSON.parse(read(rel));

const coreSource = () => read("packages/core/src/mobile-terms.ts");
const appI18nSource = () => read("app/src/i18n/index.ts");
const miniappSource = () => read("miniapp/src/app.config.ts");
const registry = () => json("web/src/locales/registry.json");
const webLocales = () => {
  const out = {};
  for (const entry of registry().locales) out[entry.code] = json(`web/src/locales/${entry.code}/common.json`);
  return out;
};
const appLocales = () => ({ "zh-CN": json("app/src/i18n/zh-CN.json"), en: json("app/src/i18n/en.json") });

const green = () =>
  evaluateMobileTerms({
    coreSource: coreSource(),
    registry: registry(),
    webLocales: webLocales(),
    appLocales: appLocales(),
    miniappSource: miniappSource(),
    appI18nSource: appI18nSource(),
  });

test("the three ends say the same words today", () => {
  const report = green();
  assert.equal(report.ok, true, report.problems.join("; "));
  assert.deepEqual(report.miniappTabBar.map((x) => x.text), ["对话", "项目", "机器", "待办"]);
  assert.deepEqual(report.shipped, [...MOBILE_SHIPPED_LOCALES]);
});

test("a missing word never renders as a blank or a bare key", () => {
  assert.equal(missingTermLabel("tabs.chat", "zh-CN"), `${MOBILE_MISSING_TERM_MARK} · tabs.chat`);
  assert.equal(missingTermLabel("tabs.chat", "en"), "TODO · tabs.chat");
  assert.ok(!missingTermLabel("x", "zh-CN").includes("x x"));
});

test("a shipped locale does not silently fall back to English", () => {
  assert.equal(termFallbackLng("zh-CN"), false);
  assert.equal(termFallbackLng("en"), false);
  // A language we do not ship still gets English, but says so out loud.
  assert.equal(termFallbackLng("ja"), "en");
  assert.equal(isShippedLocale("zh-CN"), true);
  assert.equal(isShippedLocale("EN"), true);
  // Exact tags only: zh-Hant is traditional Chinese, which we do not ship, and
  // pretending it is zh-CN would be the same lie in a different direction.
  assert.equal(isShippedLocale("zh-Hant"), false);
  assert.equal(isShippedLocale("ja"), false);
  assert.match(unshippedLocaleNote("ja") ?? "", /尚未上线/);
  assert.equal(unshippedLocaleNote("en"), null);
});

test("chrome keys are a closed set", () => {
  assert.deepEqual([...MOBILE_CHROME_KEYS], ["nav.chat", "nav.projects", "nav.machines", "nav.inbox", "nav.more"]);
  assert.equal(chromeTermKey("chat"), "nav.chat");
  assert.equal(chromeTermKey("flows"), null);
});

test("the gate turns red when the native app renames a shared tab", () => {
  const app = appLocales();
  app["zh-CN"] = structuredClone(app["zh-CN"]);
  app["zh-CN"].tabs.chat = "聊天";
  const red = evaluateMobileTerms({
    coreSource: coreSource(),
    registry: registry(),
    webLocales: webLocales(),
    appLocales: app,
    miniappSource: miniappSource(),
    appI18nSource: appI18nSource(),
  });
  assert.equal(red.ok, false);
  assert.ok(red.problems.some((p) => p.includes("原生") && p.includes("chat")));
});

test("the gate turns red when the mini program tabBar drifts", () => {
  const red = evaluateMobileTerms({
    coreSource: coreSource(),
    registry: registry(),
    webLocales: webLocales(),
    appLocales: appLocales(),
    miniappSource: miniappSource().replace('text: "对话"', 'text: "聊天"'),
    appI18nSource: appI18nSource(),
  });
  assert.equal(red.ok, false);
  assert.ok(red.problems.some((p) => p.includes("小程序第 1 格")));
});

test("the gate turns red when a shipped web locale loses a chrome key", () => {
  const locales = webLocales();
  locales.ja = structuredClone(locales.ja);
  delete locales.ja.nav.more;
  const red = evaluateMobileTerms({
    coreSource: coreSource(),
    registry: registry(),
    webLocales: locales,
    appLocales: appLocales(),
    miniappSource: miniappSource(),
    appI18nSource: appI18nSource(),
  });
  assert.equal(red.ok, false);
  assert.ok(red.problems.some((p) => p.includes("ja") && p.includes("nav.more")));
});

test("the gate turns red when the native client starts falling back to English again", () => {
  const red = evaluateMobileTerms({
    coreSource: coreSource(),
    registry: registry(),
    webLocales: webLocales(),
    appLocales: appLocales(),
    miniappSource: miniappSource(),
    appI18nSource: appI18nSource().replace("fallbackLng: termFallbackLng(stored ?? systemLocale()),", 'fallbackLng: "en",'),
  });
  assert.equal(red.ok, false);
  assert.ok(red.problems.some((p) => p.includes("fallbackLng")));
});

test("the gate turns red when the missing-word marker is gone from the kernel", () => {
  const red = evaluateMobileTerms({
    coreSource: coreSource().replace('MOBILE_MISSING_TERM_MARK = "待补"', 'MOBILE_MISSING_TERM_MARK = ""'),
    registry: registry(),
    webLocales: webLocales(),
    appLocales: appLocales(),
    miniappSource: miniappSource(),
    appI18nSource: appI18nSource(),
  });
  assert.equal(red.ok, false);
  assert.ok(red.problems.some((p) => p.includes("待补")));
});

test("the report states the gap instead of implying full language coverage", () => {
  const lines = renderMobileTermsMarkdown(green()).join("\n");
  assert.match(lines, /PASS/);
  assert.match(lines, /es \/ fr \/ ja/);
  assert.match(lines, /深色模式/);
});
