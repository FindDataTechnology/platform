// Pure key-parity helpers for scripts/check-locales.js.
//
// Kept out of the CLI so the judgment can be exercised with fixtures without
// running the whole gate (which has fs side effects and exits the process).

/** Collect every leaf key path (dotted) from a nested object. Arrays are leaves. */
export function collectKeys(obj, prefix = "") {
  const keys = [];
  for (const [k, v] of Object.entries(obj)) {
    const full = prefix ? `${prefix}.${k}` : k;
    if (v && typeof v === "object" && !Array.isArray(v)) {
      keys.push(...collectKeys(v, full));
    } else {
      keys.push(full);
    }
  }
  return keys;
}

function valueAt(data, dottedKey) {
  let val = data;
  for (const p of dottedKey.split(".")) val = val?.[p];
  return val;
}

/** Leaf keys whose value is empty ("" or null/undefined). */
export function emptyKeys(data) {
  return collectKeys(data).filter((k) => {
    const v = valueAt(data, k);
    return v === "" || v == null;
  });
}

/** Compare one locale's keys against the source (`en`) key set. */
export function diffLocale(sourceKeys, data) {
  const keys = new Set(collectKeys(data));
  const missing = [...sourceKeys].filter((k) => !keys.has(k));
  const extra = [...keys].filter((k) => !sourceKeys.has(k));
  const empty = emptyKeys(data);
  return { keys, missing, extra, empty };
}

// ── code-side raw-key gate ──────────────────────────────────────────────────
//
// Bundle-vs-bundle parity cannot see a key that is missing from EVERY bundle:
// five locales in perfect agreement still render `composer.roleMention.current`
// as a raw string. That is the shape that reddened public image run 50477506221
// (2026-12-19, `npm run web:build` → check-locales). The scan below is kept pure
// so the judgment is exercised against the real bundle and real component text
// instead of a hand-written payload (see scripts/test-locale-parity-gate.mjs).

// i18next resolves `t("x.y", { count })` to `x.y_one` / `x.y_other` (and
// `_zero`/`_two`/`_few`/`_many`). The base name alone is not in the bundle.
export const PLURAL_SUFFIXES = ["_zero", "_one", "_two", "_few", "_many", "_other"];

/** True when a bundle resolves `base` directly or through a plural suffix. */
export function hasLocaleKey(keySet, base) {
  return keySet.has(base) || PLURAL_SUFFIXES.some((s) => keySet.has(base + s));
}

const LITERAL_T_RE = /\bt\(\s*["'`]([A-Za-z0-9_$][A-Za-z0-9_$.\-]*)["'`]/g;

/**
 * Collect literal `t("a.b")` references. Only dotted identifiers count (a bare
 * word is usually a variable, not a resource key) and the allowlist is dropped
 * here. `sources` is any iterable of `{file, text, localeSource?}`.
 *
 * Returns Map<key, {files: string[], localeSources: string[]}> preserving
 * first-seen order, with files and sources sorted for a stable report.
 */
export function collectLiteralKeyRefs(sources) {
  const refs = new Map();
  for (const { file, text, localeSource } of sources) {
    for (const m of String(text).matchAll(LITERAL_T_RE)) {
      const key = m[1];
      if (!key.includes(".")) continue;
      if (!refs.has(key)) refs.set(key, { files: new Set(), localeSources: new Set() });
      const ref = refs.get(key);
      ref.files.add(file);
      if (localeSource) ref.localeSources.add(localeSource);
    }
  }
  const out = new Map();
  for (const [key, ref] of refs) {
    out.set(key, { files: [...ref.files].sort(), localeSources: [...ref.localeSources].sort() });
  }
  return out;
}

/**
 * Split unknown key references into the three buckets check-locales reports.
 *
 * - `enforced`: keys under an enforced prefix (minus exemptions) — never
 *   baselined, because the owning change must ship them fully.
 * - `baselined`: known pre-existing gaps, recorded with lane + date.
 * - `fresh`: NEW keys missing from every bundle → the gate exits 1.
 * - `staleBaseline`: baseline lines no longer needed (key resolved or unused),
 *   which must be deleted — an exemption is not a state.
 *
 * `hasKey(key, localeSource)` answers "does that tree's bundle resolve it?".
 * A key referenced from two trees is unknown only if some tree lacks it.
 */
export function classifyUnknownKeys(refs, { baselineKeys = new Set(), enforcedPrefixes = [], enforcedExempt = [], hasKey, allowlist = new Set() } = {}) {
  const isEnforced = (k) => enforcedPrefixes.some((p) => k.startsWith(p)) && !enforcedExempt.some((p) => k.startsWith(p));
  const unknown = [];
  for (const [key, { files, localeSources }] of refs) {
    if (allowlist.has(key)) continue;
    const sources = localeSources.length ? localeSources : [undefined];
    if (sources.every((ls) => hasKey(key, ls))) continue;
    unknown.push([key, files]);
  }
  const enforced = unknown.filter(([k]) => isEnforced(k));
  const baselined = unknown.filter(([k]) => !isEnforced(k) && baselineKeys.has(k));
  const fresh = unknown.filter(([k]) => !isEnforced(k) && !baselineKeys.has(k));
  const stillMissing = new Set([...enforced, ...baselined].map(([k]) => k));
  const staleBaseline = [...baselineKeys].filter((k) => !stillMissing.has(k)).sort();
  return { enforced, baselined, fresh, staleBaseline };
}
