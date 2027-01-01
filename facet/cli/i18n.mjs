// ── CLI i18n: human-facing text, English default (global project) ───────────
//
// The CLI is a global project; its human-readable output defaults to English,
// switchable to 中文 via FACET_LANG=zh-CN (or LC_ALL/LANG). Machine surfaces
// (command names, flags, --json keys, exit codes) stay English always — they
// are contracts, never translated (docker/kubectl/gh precedent).
//
// Locale resolution: FACET_LANG > LC_ALL > LANG > "en". Unknown/missing locale
// falls back to "en". A missing key in the active locale also falls back to en,
// so the CLI never prints a raw key.
//
// Catalogs: facet/cli/locales/<locale>/cli.json, flat key→string maps. Params
// interpolate as {name}.

import { readFileSync, existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
// dist bundle: locales sit beside the bundle (dist/locales); repo: cli/locales.
const LOCALES_ROOT_CANDIDATES = [path.join(HERE, "locales"), path.join(HERE, "cli", "locales")];

export const SUPPORTED_LOCALES = Object.freeze(["en", "zh-CN"]);

function pickLocale() {
  const raw = String(process.env.FACET_LANG || process.env.LC_ALL || process.env.LANG || "").trim();
  if (!raw) return "en";
  // Match zh-CN / zh_CN / zh; everything else English.
  const norm = raw.replace(/_/g, "-").toLowerCase();
  if (norm === "zh" || norm.startsWith("zh-")) return "zh-CN";
  return "en";
}

let ACTIVE = null;
const catalogs = new Map();

function loadCatalog(locale) {
  if (catalogs.has(locale)) return catalogs.get(locale);
  let doc = {};
  for (const root of LOCALES_ROOT_CANDIDATES) {
    const dir = path.join(root, locale);
    const cliFile = path.join(dir, "cli.json");
    const msgFile = path.join(dir, "msg.json");
    const exists = existsSync(cliFile) || existsSync(msgFile);
    if (!exists) continue;
    try { if (existsSync(cliFile)) Object.assign(doc, JSON.parse(readFileSync(cliFile, "utf8"))); } catch { /* ignore */ }
    try { if (existsSync(msgFile)) Object.assign(doc, JSON.parse(readFileSync(msgFile, "utf8"))); } catch { /* ignore */ }
    break;
  }
  catalogs.set(locale, doc);
  return doc;
}

/** Active locale (resolved once, override with setLocale for tests). */
export function getLocale() {
  if (!ACTIVE) ACTIVE = pickLocale();
  return ACTIVE;
}

/** Test seam: force a locale (e.g. setLocale("zh-CN") in a test). */
export function setLocale(locale) {
  ACTIVE = SUPPORTED_LOCALES.includes(locale) ? locale : "en";
}

/**
 * Translate a key. The COMMANDS table literals in facet.js are the SOURCE
 * language (Chinese). So the fallback chain is:
 *   active-locale catalog → caller `fallback` (the Chinese source literal) → en catalog → key.
 * This means zh-CN (empty catalog) renders the Chinese literal, en pulls from
 * en/cli.json, and any other locale falls to en. A key with no translation
 * anywhere renders the caller's literal — never a raw key.
 * `params` interpolate `{name}` placeholders.
 */
export function t(key, params = null, fallback = undefined) {
  const locale = getLocale();
  let s = loadCatalog(locale)[key];
  if (s === undefined && fallback !== undefined) s = fallback;
  if (s === undefined) s = loadCatalog("en")[key];
  if (s === undefined) s = key;
  if (params && typeof s === "string") {
    s = s.replace(/\{(\w+)\}/g, (m, k) => (params[k] !== undefined ? String(params[k]) : m));
  }
  return s;
}

/** Translate a value that is itself a list of keys (details/examples/usageLines). */
export function tList(keys) {
  return Array.isArray(keys) ? keys.map((k) => t(k)) : [];
}

/**
 * Translate a runtime message whose identity is its Chinese SOURCE text. Used
 * for errors/banners where carving a named key per call site is impractical:
 * the source string itself is the key (a stable slug), the en catalog maps it
 * to English, and anything untranslated renders the source unchanged. `{name}`
 * placeholders in the English value interpolate from `params`.
 */
export function tmsg(source, params = null) {
  if (typeof source !== "string") return source;
  const locale = getLocale();
  // zh-CN is the SOURCE language (the literals ARE Chinese) → return as-is.
  let s = locale === "zh-CN" ? source : loadCatalog(locale)[source];
  if (s === undefined) s = loadCatalog("en")[source];
  if (s === undefined) s = source;
  if (params && typeof s === "string") {
    s = s.replace(/\{(\w+)\}/g, (m, k) => (params[k] !== undefined ? String(params[k]) : m));
  }
  return s;
}

/**
 * Translate an INTERPOLATED message. The template's dynamic parts are numbered
 * `{0}`, `{1}`, … (source order). The catalog is keyed by the numbered template
 * (e.g. `--pack 需要一个值（{0}）`) and the English value uses the same `{n}`.
 * `params` is the positional array of dynamic values. zh-CN renders the template
 * with the values spliced in; untranslated renders the source template spliced.
 */
export function tmsgT(template, params = []) {
  if (typeof template !== "string") return template;
  const locale = getLocale();
  let tpl = locale === "zh-CN" ? template : loadCatalog(locale)[template];
  if (tpl === undefined) tpl = loadCatalog("en")[template];
  if (tpl === undefined) tpl = template;
  return String(tpl).replace(/\{(\d+)\}/g, (m, i) => (params[Number(i)] !== undefined ? String(params[Number(i)]) : m));
}
