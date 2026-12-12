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
