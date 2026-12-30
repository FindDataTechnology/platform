import test from "node:test";
import assert from "node:assert/strict";

import {
  localizeAbilityDescription,
  localizeAbilityLabel,
  localizeDomainLabel,
  localizeLineLabel,
  localizeLineNote,
  localizePackLabel,
  pickLocalizedText,
} from "./localizedContent.ts";

test("pickLocalizedText resolves locale -> primary -> en -> legacy -> zh", () => {
  const i18n = {
    en: { label: "English", description: "EN desc" },
    ja: { label: "日本語" },
    "pt-br": { label: "Português" },
  };
  assert.equal(pickLocalizedText({ base: "中文", i18n, locale: "zh-CN", field: "label" }), "中文");
  assert.equal(
    pickLocalizedText({ base: "English base", i18n: { "zh-cn": { label: "中文覆盖" } }, locale: "zh-CN", field: "label" }),
    "中文覆盖",
  );
  assert.equal(
    pickLocalizedText({ base: "English base", i18n: { "zh-CN": { label: "中文区域覆盖" } }, locale: "zh-CN", field: "label" }),
    "中文区域覆盖",
  );
  assert.equal(
    pickLocalizedText({ base: "English base", i18n: { "pt-BR": { label: "Português" } }, locale: "pt-br", field: "label" }),
    "Português",
  );
  assert.equal(
    pickLocalizedText({ base: "中文", i18n: { zh: { label: "中文统一覆盖" } }, locale: "zh-CN", field: "label" }),
    "中文统一覆盖",
  );
  assert.equal(pickLocalizedText({ base: "中文", i18n, locale: "ja-JP", field: "label" }), "日本語");
  assert.equal(pickLocalizedText({ base: "中文", i18n, locale: "pt-BR", field: "label" }), "Português");
  assert.equal(pickLocalizedText({ base: "中文", i18n, locale: "es", field: "label" }), "English");
  assert.equal(pickLocalizedText({ base: "中文", i18n: { en: { description: "D" } }, locale: "fr", field: "label" }), "中文");
  assert.equal(pickLocalizedText({ base: "中文", legacyEn: "Legacy", i18n: null, locale: "es", field: "label" }), "Legacy");
});

test("ability and catalog helpers share the label/name alias and pack/domain/line fallbacks", () => {
  assert.equal(
    localizeAbilityLabel({ name: "法律检索", i18n: { ja: { label: "法務調査" } } }, "ja"),
    "法務調査",
  );
  assert.equal(
    localizeAbilityDescription({ description: "中文描述", description_en: "Legacy", i18n: { es: { description: "Desc" } } }, "es-MX"),
    "Desc",
  );
  assert.equal(localizeAbilityDescription({ description: "中文描述", description_en: "Legacy" }, "fr"), "Legacy");
  assert.equal(localizePackLabel({ pack: "法律套装", pack_i18n: { en: { label: "Legal pack" } } }, "fr"), "Legal pack");
  assert.equal(
    localizeDomainLabel({ label: "法律", label_en: "Legal", label_i18n: { es: { label: "Legal ES" } } }, "es"),
    "Legal ES",
  );
  assert.equal(
    localizeLineLabel({ lineLabel: "专业服务", lineLabel_en: "Professional", lineLabel_i18n: { ja: { label: "専門サービス" } } }, "ja"),
    "専門サービス",
  );
  assert.equal(
    localizeLineNote({ note: "说明", note_en: "Note", note_i18n: { fr: { note: "Remarque" } } }, "fr"),
    "Remarque",
  );
});