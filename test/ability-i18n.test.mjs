import test from "node:test";
import assert from "node:assert/strict";

import { validateAbilityManifest, diffAbilityManifests } from "../packages/facet-kernel/src/ability.js";
import {
  normalizeAbilityLocale,
  normalizeAbilityFieldI18n,
  pickAbilityLocalized,
  projectAbilityDisplayForLocale,
  projectAbilitySummaryForLocale,
  validateAbilityI18n,
  ABILITY_OVERLAY_LOCALES,
} from "../lib/ability-i18n.js";

const baseManifest = {
  schema: "ability/1",
  id: "legal-research",
  name: "法律检索",
  description: "检索法律法规并核验效力",
  version: "1.0.0",
  skills: [{ name: "research", content: "检索指引" }],
};

test("validateAbilityManifest accepts any lower-case BCP-47 overlay (including zh) and rejects bad shapes", () => {
  const valid = {
    ...baseManifest,
    i18n: {
      en: { name: "Legal research", description: "Search statutes and verify force." },
      es: { name: "Investigación legal" },
      "pt-BR": { name: "Pesquisa jurídica" },
      "zh-CN": { name: "法律检索（简体覆盖）" },
      zh: { name: "法律检索（覆盖）" },
    },
  };
  assert.equal(validateAbilityManifest(valid).ok, true);

  const cases = [
    [{ i18n: {} }, "ABILITY_I18N_INVALID"],
    [{ i18n: { zh: {} } }, "ABILITY_I18N_INVALID"],
    [{ i18n: { "zh-CN": { name: "" } } }, "ABILITY_I18N_INVALID"],
    [{ i18n: { EN: { name: "Legal" } } }, "ABILITY_I18N_INVALID"],
    [{ i18n: { en: {} } }, "ABILITY_I18N_INVALID"],
    [{ i18n: { en: { label: "Legal" } } }, "ABILITY_I18N_INVALID"],
    [{ i18n: { en: { name: "" } } }, "ABILITY_I18N_INVALID"],
    [{ i18n: { en: { description: "x".repeat(4001) } } }, "ABILITY_I18N_INVALID"],
    [{ i18n: "en" }, "ABILITY_I18N_INVALID"],
  ];
  const dup = validateAbilityManifest({
    ...baseManifest,
    i18n: { "zh-CN": { name: "甲" }, "zh-cn": { name: "乙" } },
  });
  assert.equal(dup.ok, false);
  assert.ok(dup.errors.some((e) => e.code === "ABILITY_I18N_INVALID" && /duplicate locale/i.test(e.error)));
  assert.ok(
    validateAbilityI18n({ "zh-CN": { name: "甲" }, "zh-cn": { name: "乙" } }).some((e) => /duplicate locale/i.test(e)),
  );
  for (const [patch, code] of cases) {
    const result = validateAbilityManifest({ ...baseManifest, ...patch });
    assert.equal(result.ok, false, JSON.stringify(patch));
    assert.ok(result.errors.some((e) => e.code === code), `${JSON.stringify(patch)} -> ${JSON.stringify(result.errors)}`);
  }
});

test("pickAbilityLocalized falls back locale -> primary -> en -> legacy -> base, with zh overlays supported", () => {
  const i18n = {
    en: { name: "Legal research", description: "English description" },
    "pt-br": { name: "Pesquisa jurídica", description: "Descrição" },
  };
  assert.equal(pickAbilityLocalized({ base: "法律检索", i18n, locale: "zh-CN", field: "name" }), "法律检索");
  // An explicit zh-CN or zh overlay wins; an English-base ability can localize to Chinese.
  assert.equal(
    pickAbilityLocalized({ base: "Legal research", i18n: { "zh-cn": { name: "法律检索" } }, locale: "zh-CN", field: "name" }),
    "法律检索",
  );
  assert.equal(
    pickAbilityLocalized({ base: "Legal research", i18n: { "zh-CN": { name: "法律检索（大写区域）" } }, locale: "zh-CN", field: "name" }),
    "法律检索（大写区域）",
  );
  assert.equal(
    pickAbilityLocalized({ base: "Legal research", i18n: { "pt-BR": { name: "Pesquisa" } }, locale: "pt-br", field: "name" }),
    "Pesquisa",
  );
  assert.equal(
    pickAbilityLocalized({ base: "Legal research", i18n: { zh: { name: "法律检索" } }, locale: "zh-CN", field: "name" }),
    "法律检索",
  );
  assert.equal(
    pickAbilityLocalized({ base: "法律检索", i18n: { "zh-cn": { name: "法律检索（覆盖）" } }, locale: "zh-CN", field: "name" }),
    "法律检索（覆盖）",
  );
  assert.equal(pickAbilityLocalized({ base: "法律检索", i18n, locale: "pt-BR", field: "name" }), "Pesquisa jurídica");
  assert.equal(pickAbilityLocalized({ base: "法律检索", i18n, locale: "es", field: "name" }), "Legal research");
  assert.equal(pickAbilityLocalized({ base: "法律检索", legacyEn: "Legacy", i18n: null, locale: "es", field: "name" }), "Legacy");
  assert.equal(pickAbilityLocalized({ base: "法律检索", i18n: null, locale: "es", field: "name" }), "法律检索");
  assert.equal(pickAbilityLocalized({ base: "法律检索", i18n: { en: { description: "D" } }, locale: "fr", field: "name" }), "法律检索");
  // label/name alias across manifest and static catalog shapes
  assert.equal(pickAbilityLocalized({ base: "法律检索", i18n: { ja: { label: "法務調査" } }, locale: "ja", field: "name" }), "法務調査");
  assert.equal(pickAbilityLocalized({ base: "法律检索", i18n: { ja: { name: "法務調査" } }, locale: "ja", field: "label" }), "法務調査");
});

test("projectAbilitySummaryForLocale projects versioned ability and keeps base fields intact", () => {
  const ability = {
    id: "legal-research",
    name: "法律检索",
    description: "检索法律法规并核验效力",
    i18n: {
      en: { name: "Legal research", description: "English" },
      ja: { name: "法務調査", description: "日本語" },
    },
  };
  const ja = projectAbilitySummaryForLocale(ability, "ja-JP");
  assert.equal(ja.name, "法務調査");
  assert.equal(ja.description, "日本語");
  assert.equal(ja.locale, "ja-jp");
  const fr = projectAbilitySummaryForLocale(ability, "fr");
  assert.equal(fr.name, "Legal research");
  assert.equal(fr.description, "English");
  const zh = projectAbilitySummaryForLocale(ability, "zh-CN");
  assert.equal(zh.name, "法律检索");
  const englishBase = { ...ability, name: "Legal research", i18n: { "zh-cn": { name: "法律检索", description: "中文" } } };
  const zhOverlay = projectAbilitySummaryForLocale(englishBase, "zh-CN");
  assert.equal(zhOverlay.name, "法律检索");
  assert.equal(zhOverlay.description, "中文");
  assert.equal(ability.name, "法律检索");
  assert.equal(normalizeAbilityLocale(" zh-CN "), "zh-cn");
  assert.equal(normalizeAbilityLocale("bad locale"), null);
});

test("projectAbilityDisplayForLocale localizes static catalog entries and alias fields", () => {
  const entry = {
    id: "a",
    label: "法律检索",
    label_en: "Legacy legal",
    description: "中文描述",
    description_en: "Legacy desc",
    i18n: { es: { label: "Investigación legal", description: "Búsqueda" } },
  };
  const es = projectAbilityDisplayForLocale(entry, "es-MX");
  assert.equal(es.label, "Investigación legal");
  assert.equal(es.description, "Búsqueda");
  assert.equal(es.locale, "es-mx");
  const fr = projectAbilityDisplayForLocale(entry, "fr");
  assert.equal(fr.label, "Legacy legal");
  assert.equal(fr.description, "Legacy desc");
  assert.equal(entry.label, "法律检索");
});

test("normalizeAbilityFieldI18n accepts manifest keys and translates label aliases", () => {
  assert.deepEqual(
    normalizeAbilityFieldI18n({ en: { name: "N", description: "D" }, zh: { label: "中文" }, "zh-cn": { name: "简体中文" }, EN: { label: "x" } }),
    { en: { label: "N", description: "D" }, zh: { label: "中文" }, "zh-cn": { label: "简体中文" } },
  );
  assert.equal(normalizeAbilityFieldI18n({}), null);
  assert.equal(validateAbilityI18n({ en: { label: "ok" } }, { fields: ["label", "description"] }).length, 0);
  assert.ok(validateAbilityI18n({ en: { name: "nope" } }, { fields: ["label", "description"] }).length > 0);
});

test("the public static ability catalog covers the four overlay locales", async () => {
  const { readFile } = await import("node:fs/promises");
  const payload = JSON.parse(await readFile(new URL("../web/public/domains.json", import.meta.url), "utf8"));
  assert.ok(Array.isArray(payload.abilityCatalog) && payload.abilityCatalog.length > 0);
  for (const ability of payload.abilityCatalog) {
    assert.ok(ability.label, `${ability.id} label`);
    assert.ok(ability.description, `${ability.id} description`);
    for (const locale of ABILITY_OVERLAY_LOCALES) {
      assert.ok(ability.i18n?.[locale]?.label, `${ability.id} i18n.${locale}.label`);
      assert.ok(ability.i18n?.[locale]?.description, `${ability.id} i18n.${locale}.description`);
    }
  }
  for (const domain of payload.domains) {
    for (const locale of ABILITY_OVERLAY_LOCALES) assert.ok(domain.label_i18n?.[locale]?.label, `${domain.id} label_i18n.${locale}`);
  }
});

test("diffAbilityManifests reports i18n metadata changes", () => {
  const before = { ...baseManifest };
  const after = { ...baseManifest, i18n: { en: { name: "Legal research" } } };
  const diff = diffAbilityManifests(before, after);
  assert.ok(diff.metadata.changedFields.includes("i18n"));
  assert.ok(!diffAbilityManifests(after, after).metadata.changedFields.includes("i18n"));
});
test("GET /api/abilities and /api/abilities/:id project the requested locale without mutating stored data", async () => {
  const express = (await import("express")).default;
  const { registerAbilityRoutes } = await import("../facet/ability-routes.js");
  const stored = {
    id: "legal-research",
    name: "法律检索",
    description: "检索法律法规并核验效力",
    i18n: { en: { name: "Legal research", description: "English" }, es: { name: "Investigación legal" } },
  };
  let current = stored;
  const store = {
    listAbilities: () => [current],
    getAbility: (id) => (id === current.id ? current : null),
    publish: ({ manifest, channel }) => {
      current = {
        id: manifest.id,
        name: manifest.name,
        description: manifest.description,
        i18n: manifest.i18n,
        version: manifest.version,
      };
      return { abilityId: manifest.id, version: manifest.version, digest: "sha256:test", channel, publishedAt: new Date().toISOString() };
    },
  };
  const app = express();
  app.use(express.json());
  registerAbilityRoutes(app, {
    store,
    resolveUser: () => ({ email: "creator@test", groups: ["creators"] }),
  });
  const server = await new Promise((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    let res = await fetch(`${base}/api/abilities?locale=es`);
    assert.equal(res.status, 200);
    let body = await res.json();
    assert.equal(body.locale, "es");
    assert.equal(body.abilities[0].name, "Investigación legal");
    assert.equal(body.abilities[0].description, "English");

    res = await fetch(`${base}/api/abilities?locale=ja`);
    body = await res.json();
    assert.equal(body.locale, "ja");
    assert.equal(body.abilities[0].name, "Legal research");

    res = await fetch(`${base}/api/abilities/legal-research?locale=en`);
    body = await res.json();
    assert.equal(body.locale, "en");
    assert.equal(body.ability.name, "Legal research");

    res = await fetch(`${base}/api/abilities`);
    body = await res.json();
    assert.equal(body.locale, undefined);
    assert.equal(body.abilities[0].name, "法律检索");
    assert.equal(stored.name, "法律检索");

    // End-to-end: publish an English-base ability with a zh overlay, then read it back by arbitrary locale.
    const englishBase = {
      schema: "ability/1",
      id: "english-zh-overlay",
      name: "English base ability",
      description: "Base description",
      version: "1.0.0",
      skills: [{ name: "main", content: "Do the thing." }],
      i18n: {
        "zh-CN": { name: "英文基础能力的覆盖", description: "中文覆盖描述" },
        "zh": { name: "中文统一覆盖" },
      },
    };
    res = await fetch(`${base}/api/abilities`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ manifest: englishBase, channel: "stable" }),
    });
    assert.equal(res.status, 201);
    body = await res.json();
    assert.equal(body.ok, true);
    assert.equal(body.abilityId, "english-zh-overlay");

    res = await fetch(`${base}/api/abilities/english-zh-overlay?locale=zh-CN`);
    body = await res.json();
    assert.equal(body.ability.name, "英文基础能力的覆盖");
    assert.equal(body.ability.description, "中文覆盖描述");

    res = await fetch(`${base}/api/abilities/english-zh-overlay?locale=zh`);
    body = await res.json();
    assert.equal(body.ability.name, "中文统一覆盖");

    res = await fetch(`${base}/api/abilities/english-zh-overlay?locale=pt-BR`);
    body = await res.json();
    assert.equal(body.ability.name, "English base ability");

    // Validation rejects case-insensitive duplicate locale keys over HTTP.
    res = await fetch(`${base}/api/abilities/validate`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        manifest: {
          ...englishBase,
          i18n: { "zh-CN": { name: "甲" }, "zh-cn": { name: "乙" } },
        },
      }),
    });
    assert.equal(res.status, 400);
    body = await res.json();
    assert.equal(body.ok, false);
    assert.ok(body.errors.some((e) => e.code === "ABILITY_I18N_INVALID" && /duplicate locale/i.test(e.error)));
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
