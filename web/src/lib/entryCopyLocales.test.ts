import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

// 3.2 (fix-entry-copy-locale-and-public-access): 入口文案八键必须在五份 locale
// 都存在且非空；auth 是「需登录后使用」而不是通用 login 的同义词。
const LOCALES = ["zh-CN", "en", "es", "fr", "ja"] as const;
const ENTRY_KEYS = ["auth", "web", "tool", "none", "stale", "internal", "noEntry", "title"] as const;
const ACCESS_KEYS = ["auth", "web", "tool", "none", "stale", "internal"] as const;

const load = (loc: string) =>
  JSON.parse(readFileSync(new URL(`../locales/${loc}/common.json`, import.meta.url), "utf8"));

test("entry copy: eight keys exist and are non-empty in all five locales", () => {
  for (const loc of LOCALES) {
    const entry = load(loc).domainsPage?.detail?.entry ?? {};
    for (const key of ENTRY_KEYS) {
      assert.equal(typeof entry[key], "string", `${loc} domainsPage.detail.entry.${key} missing`);
      assert.ok(entry[key].trim().length > 0, `${loc} domainsPage.detail.entry.${key} empty`);
    }
    const access = load(loc).facetDomains?.access ?? {};
    for (const key of ACCESS_KEYS) {
      assert.equal(typeof access[key], "string", `${loc} facetDomains.access.${key} missing`);
      assert.ok(access[key].trim().length > 0, `${loc} facetDomains.access.${key} empty`);
    }
  }
});

test("entry copy: auth is its own copy, not the generic login label", () => {
  const zh = load("zh-CN");
  const en = load("en");
  assert.ok(zh.domainsPage.detail.entry.auth.includes("需登录后使用"));
  assert.ok(en.domainsPage.detail.entry.auth.includes("Sign-in to use"));
  assert.notEqual(zh.facetDomains.access.auth, zh.facetDomains.access.login);
  assert.notEqual(en.facetDomains.access.auth, en.facetDomains.access.login);
});
