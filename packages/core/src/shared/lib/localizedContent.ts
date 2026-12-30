// Locale-aware display helpers for ability / domain catalog content.
//
// Base fields are the default display text. Optional `i18n` blocks keyed by
// lower-case BCP-47 tags carry overrides for any locale, including zh/zh-*.
// Resolution order:
// requested locale -> primary subtag -> en -> legacy `*_en` -> base (zh
// locales without a zh overlay fall back to the base instead of English).
export type LocalizedTextBlock = {
  name?: string;
  label?: string;
  description?: string;
  note?: string;
  [key: string]: unknown;
};

export type LocalizedFieldMap = Record<string, LocalizedTextBlock | undefined>;

export function normalizeUiLocale(tag?: string | null): string {
  const raw = String(tag ?? "").trim().toLowerCase().replace(/_/g, "-");
  return raw || "zh";
}

function textAt(block: LocalizedTextBlock | undefined, field: string): string {
  if (!block || typeof block !== "object") return "";
  const primary = block[field];
  if (typeof primary === "string" && primary.trim()) return primary;
  if (field === "label" && typeof block.name === "string" && block.name.trim()) return block.name;
  if (field === "name" && typeof block.label === "string" && block.label.trim()) return block.label;
  return "";
}

function blockAt(map: LocalizedFieldMap | null | undefined, locale: string): LocalizedTextBlock | null {
  if (!map || typeof map !== "object" || !locale) return null;
  // BCP-47 tags are case-insensitive: match `zh-CN` in a user manifest for a
  // normalized `zh-cn` query (and same for the primary subtag fallback).
  const exact = map[locale];
  if (exact && typeof exact === "object") return exact;
  for (const [key, value] of Object.entries(map)) {
    if (key.toLowerCase() === locale && value && typeof value === "object") return value;
  }
  const primary = locale.split("-")[0] ?? "";
  if (primary && primary !== locale) {
    if (map[primary] && typeof map[primary] === "object") return map[primary];
    for (const [key, value] of Object.entries(map)) {
      if (key.toLowerCase() === primary && value && typeof value === "object") return value;
    }
  }
  return null;
}

export function pickLocalizedText({
  base,
  legacyEn = "",
  i18n = null,
  locale = "zh",
  field = "label",
}: {
  base?: string | null;
  legacyEn?: string | null;
  i18n?: LocalizedFieldMap | null;
  locale?: string | null;
  field?: string;
}): string {
  const baseText = typeof base === "string" ? base : "";
  const tag = normalizeUiLocale(locale);
  const requested = textAt(blockAt(i18n, tag) ?? undefined, field);
  if (requested) return requested;
  if (tag === "zh" || tag.startsWith("zh-")) return baseText;
  const en = textAt(blockAt(i18n, "en") ?? undefined, field);
  if (en) return en;
  if (typeof legacyEn === "string" && legacyEn.trim()) return legacyEn;
  return baseText;
}

type AbilityI18nShape = {
  label?: string;
  label_en?: string;
  name?: string;
  description?: string;
  description_en?: string;
  i18n?: LocalizedFieldMap | null;
  pack?: string;
  pack_i18n?: LocalizedFieldMap | null;
};

/**
 * 这项能力在 `locale` 上有没有「自己的」解释（overlay 块，或者中文底盘）。
 * 和 localizeAbilityDescription 不同：后者一定会回退出一个字符串，这里回答的是
 * 「这一句是这种语言写的，还是从别的语言回退来的」——多语言解释的覆盖度、
 * 以及回退提示都靠它。
 */
export function abilityHasOwnExplanation(
  ability: (AbilityI18nShape & { i18n?: LocalizedFieldMap | null }) | null | undefined,
  locale: string,
): boolean {
  if (!ability) return false;
  const tag = normalizeUiLocale(locale);
  const block = blockAt(ability.i18n ?? null, tag);
  if (block && (textAt(block, "description") || textAt(block, "label"))) return true;
  // 底盘字段是中文正文（本文件顶部的回退规则）：zh / zh-* 有中文底盘即算自有解释。
  if (tag === "zh" || tag.startsWith("zh-")) {
    return Boolean((ability.description ?? "").trim() || (ability.label ?? "").trim());
  }
  return false;
}

export function localizeAbilityLabel(ability: AbilityI18nShape | null | undefined, locale: string): string {
  if (!ability) return "";
  return pickLocalizedText({
    base: ability.label ?? ability.name,
    legacyEn: ability.label_en,
    i18n: ability.i18n,
    locale,
    field: "label",
  });
}

export function localizeAbilityDescription(ability: AbilityI18nShape | null | undefined, locale: string): string {
  if (!ability) return "";
  return pickLocalizedText({
    base: ability.description,
    legacyEn: ability.description_en,
    i18n: ability.i18n,
    locale,
    field: "description",
  });
}

export function localizePackLabel(ability: AbilityI18nShape | null | undefined, locale: string): string {
  if (!ability) return "";
  return pickLocalizedText({
    base: ability.pack,
    i18n: ability.pack_i18n,
    locale,
    field: "label",
  });
}

export function localizeDomainLabel(
  domain: { label?: string; label_en?: string; label_i18n?: LocalizedFieldMap | null } | null | undefined,
  locale: string,
): string {
  if (!domain) return "";
  return pickLocalizedText({
    base: domain.label,
    legacyEn: domain.label_en,
    i18n: domain.label_i18n,
    locale,
    field: "label",
  });
}

export function localizeLineLabel(
  line: { lineLabel?: string; lineLabel_en?: string; lineLabel_i18n?: LocalizedFieldMap | null } | null | undefined,
  locale: string,
): string {
  if (!line) return "";
  return pickLocalizedText({
    base: line.lineLabel,
    legacyEn: line.lineLabel_en,
    i18n: line.lineLabel_i18n,
    locale,
    field: "label",
  });
}

export function localizeLineNote(
  line: { note?: string; note_en?: string; note_i18n?: LocalizedFieldMap | null } | null | undefined,
  locale: string,
): string {
  if (!line) return "";
  return pickLocalizedText({
    base: line.note,
    legacyEn: line.note_en,
    i18n: line.note_i18n,
    locale,
    field: "note",
  });
}

export function localizeNamedLabel(
  entity: { label?: string; label_en?: string; label_i18n?: LocalizedFieldMap | null } | null | undefined,
  locale: string,
): string {
  return localizeDomainLabel(entity, locale);
}