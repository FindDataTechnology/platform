// ── Ability display localization (ability-i18n) ─────────────────────────────
//
// Ability display content follows the same discipline as pack manifests:
// Base fields (`name`/`label` and `description`) are the default display text.
// An optional `i18n` map carries overrides for ANY lower-case BCP-47 locale —
// including `zh` / `zh-*`, so an English-base ability can ship a Chinese
// overlay without changing the base fields.
//
// Static ability-catalog entries use `{ label, description }` inside each
// locale block; versioned `ability/1` manifests use `{ name, description }`.
// The resolver accepts either alias so read faces never need to branch on the
// source shape. Display resolution falls back:
//   requested locale -> requested primary subtag -> en -> legacy `*_en` -> base.
// For zh locales with no zh overlay, Chinese base fields remain the fallback
// instead of falling through to English.

export const ABILITY_LOCALE_KEY_RE = /^[a-z]{2,3}(-[a-zA-Z0-9]{2,8})*$/;

// The five locales the platform shell currently ships. Not a hard validation
// cap — any lower-case BCP-47 locale key is accepted — but repo/catalog gates
// require the 64 public abilities to carry all of them.
export const PLATFORM_LOCALES = ["zh-CN", "en", "es", "fr", "ja"];
export const ABILITY_OVERLAY_LOCALES = ["en", "es", "fr", "ja"];

export function isPlainObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

export function normalizeAbilityLocale(tag) {
  if (typeof tag !== "string") return null;
  const trimmed = tag.trim().toLowerCase();
  if (!ABILITY_LOCALE_KEY_RE.test(trimmed)) return null;
  return trimmed;
}

function blockField(block, field) {
  if (!isPlainObject(block)) return "";
  const primary = block[field];
  if (typeof primary === "string" && primary.trim()) return primary;
  // Accept the label/name alias across static catalog and manifest shapes.
  if (field === "label") {
    const alt = block.name;
    if (typeof alt === "string" && alt.trim()) return alt;
  } else if (field === "name") {
    const alt = block.label;
    if (typeof alt === "string" && alt.trim()) return alt;
  }
  return "";
}

function blockAt(i18n, locale) {
  if (!isPlainObject(i18n) || !locale) return null;
  // BCP-47 tags are case-insensitive. Query locales are normalized to lower
  // case, while a user-authored manifest may write `zh-CN` / `pt-BR`; match
  // exact-lower first, then scan keys case-insensitively.
  const exact = i18n[locale];
  if (isPlainObject(exact)) return exact;
  for (const [key, value] of Object.entries(i18n)) {
    if (key.toLowerCase() === locale && isPlainObject(value)) return value;
  }
  const primary = locale.split("-")[0];
  if (primary !== locale) {
    if (isPlainObject(i18n[primary])) return i18n[primary];
    for (const [key, value] of Object.entries(i18n)) {
      if (key.toLowerCase() === primary && isPlainObject(value)) return value;
    }
  }
  return null;
}

/** Resolve one display field for `locale` with `locale -> primary -> en -> legacyEn -> base`. */
export function pickAbilityLocalized({ base, legacyEn = "", i18n = null, locale = "zh", field = "label" }) {
  const baseText = typeof base === "string" ? base : "";
  const tag = normalizeAbilityLocale(locale) || "zh";
  const requested = blockField(blockAt(i18n, tag), field);
  if (requested) return requested;
  // zh/zh-* without an explicit Chinese overlay falls back to the base fields
  // (Chinese main track), not to the English overlay.
  if (tag === "zh" || tag.startsWith("zh-")) return baseText;
  const en = blockField(blockAt(i18n, "en"), field);
  if (en) return en;
  if (typeof legacyEn === "string" && legacyEn.trim()) return legacyEn;
  return baseText;
}

/** Project a versioned `ability/1` summary/detail for one locale. */
export function projectAbilitySummaryForLocale(ability, locale) {
  if (!isPlainObject(ability)) return ability;
  const tag = normalizeAbilityLocale(locale) || "zh";
  return {
    ...ability,
    locale: tag,
    name: pickAbilityLocalized({ base: ability.name, i18n: ability.i18n, locale: tag, field: "name" }),
    description: pickAbilityLocalized({ base: ability.description, i18n: ability.i18n, locale: tag, field: "description" }),
  };
}

/** Project one static ability-catalog entry (label/description). */
export function projectAbilityDisplayForLocale(ability, locale) {
  if (!isPlainObject(ability)) return ability;
  const tag = normalizeAbilityLocale(locale) || "zh";
  return {
    ...ability,
    locale: tag,
    label: pickAbilityLocalized({
      base: ability.label ?? ability.name,
      legacyEn: ability.label_en,
      i18n: ability.i18n,
      locale: tag,
      field: "label",
    }),
    description: pickAbilityLocalized({
      base: ability.description,
      legacyEn: ability.description_en,
      i18n: ability.i18n,
      locale: tag,
      field: "description",
    }),
  };
}

/**
 * Validate one `i18n` overlay block.
 *
 * @param {unknown} i18n
 * @param {{ fields?: string[], label?: string, maxLabel?: number, maxDescription?: number }} [opts]
 * @returns {string[]} human-readable errors (empty when valid)
 */
export function validateAbilityI18n(i18n, {
  fields = ["name", "description"],
  label = "i18n",
  maxLabel = 240,
  maxDescription = 4000,
} = {}) {
  if (i18n === undefined || i18n === null) return [];
  const errors = [];
  if (!isPlainObject(i18n)) return [`${label} must be an object mapping locale tags to display-field overrides`];
  const locales = Object.keys(i18n);
  if (locales.length === 0) return [`${label} must carry at least one locale block (omit the key instead of an empty object)`];
  const allowed = new Set(fields);
  const seenLocales = new Map();
  for (const locale of locales) {
    const lentry = `${label}.${locale}`;
    if (!ABILITY_LOCALE_KEY_RE.test(locale)) {
      errors.push(`${lentry}: locale '${locale}' must be a lower-case BCP-47 tag`);
      continue;
    }
    const canonical = locale.toLowerCase();
    if (seenLocales.has(canonical)) {
      errors.push(`${lentry}: duplicate locale '${locale}' collides case-insensitively with '${seenLocales.get(canonical)}'`);
      continue;
    }
    seenLocales.set(canonical, locale);
    const block = i18n[locale];
    if (!isPlainObject(block)) {
      errors.push(`${lentry} must be an object of display-field overrides`);
      continue;
    }
    const keys = Object.keys(block);
    if (keys.length === 0) errors.push(`${lentry} must override at least one display field`);
    for (const key of keys) {
      if (!allowed.has(key)) {
        errors.push(`${lentry}.${key}: unknown key (only ${[...allowed].join(", ")} allowed)`);
        continue;
      }
      const value = block[key];
      if (typeof value !== "string" || !value.trim()) {
        errors.push(`${lentry}.${key} must be a non-empty string`);
        continue;
      }
      const cap = key === "description" ? maxDescription : maxLabel;
      if (value.length > cap) errors.push(`${lentry}.${key} exceeds ${cap} characters`);
    }
  }
  return errors;
}

/**
 * Normalize a display-field i18n map from either manifest (`name`) or static
 * catalog (`label`) shape into canonical key names, dropping invalid blocks.
 * Read faces stay tolerant; publish/check gates call validateAbilityI18n.
 */
export function normalizeAbilityFieldI18n(rawI18n, { fields = ["label", "description"] } = {}) {
  if (!isPlainObject(rawI18n)) return null;
  const out = {};
  for (const [locale, block] of Object.entries(rawI18n)) {
    if (!ABILITY_LOCALE_KEY_RE.test(locale) || !isPlainObject(block)) continue;
    const canonicalLocale = locale.toLowerCase();
    const entry = {};
    for (const field of fields) {
      const value = blockField(block, field);
      if (value) entry[field] = value;
    }
    if (Object.keys(entry).length) out[canonicalLocale] = entry;
  }
  return Object.keys(out).length ? out : null;
}