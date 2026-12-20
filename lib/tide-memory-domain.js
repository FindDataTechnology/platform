// ── Tide memory domain declaration: read, classify, never copy ──────────────
//
// Task 1.1 of add-tide-memory-domains. This module reads a pack manifest's
// `memory.schema.key_by` and classifies it into three states — declared, pending,
// or invalid — by delegating all vocabulary validation to the shared compile
// step (pack-memory-policy.js) rather than carrying a second copy of the closed
// domain-key set. It also provides the single source of truth for the verdict
// page's change-metadata instruction sentence.
//
// Zero I/O: no fs, no network, no child processes. The only import is the
// compile step, which is itself pure.

import { compilePackMemoryPolicy, packMemoryRootKey } from "./pack-memory-policy.js";

/** The tide pack's expected domain key (design D2: change, not wave). */
export const TIDE_MEMORY_KEY_BY = "change";

/** The manifest path this module reads. */
export const TIDE_MEMORY_KEY_BY_PATH = "memory.schema.key_by";

/** Root segment of every verdict page path. */
export const TIDE_VERDICT_PAGE_ROOT = "tide";

/**
 * Read the raw `memory.schema.key_by` without compiling or validating.
 *
 * @param {unknown} manifest a pack manifest (or null)
 * @returns {{declared: string|null, path: string}} the literal the author wrote,
 *   or null when nothing string-shaped was written. The compile step is the one
 *   that names a non-string value invalid; this read stays honest about what
 *   was actually written.
 */
export function tideMemoryKeyOf(manifest) {
  const raw = manifest?.memory?.schema?.key_by;
  return {
    declared: typeof raw === "string" ? raw : null,
    path: TIDE_MEMORY_KEY_BY_PATH,
  };
}

/**
 * Classify a pack manifest's memory declaration.
 *
 * @param {{manifest?: unknown, packId?: string, expectKeyBy?: string|null}} [input]
 * @returns {{
 *   state: "declared"|"pending"|"invalid",
 *   ok: boolean,
 *   declared: string|null,
 *   doc: object|null,
 *   errors: Array<{error: string, path?: string, code: string}>,
 *   keyBy: string|null,
 *   rootKey: string|null,
 * }}
 *
 * Three states, no fourth:
 *   declared — compiled doc carries key_by and it matches the expectation;
 *   pending  — nothing declared; the compile produced no key_by;
 *   invalid  — declared but refused by the shared vocabulary, or the root
 *              is missing/broken, or a valid key was not the expected one.
 */
export function tideMemoryPolicyState({ manifest, packId, expectKeyBy } = {}) {
  // Validate the expectation knob before touching the manifest: a caller bug
  // must not be data-dependent.
  if (expectKeyBy !== undefined && expectKeyBy !== null) {
    if (typeof expectKeyBy !== "string" || expectKeyBy.trim() === "" || /\s/.test(expectKeyBy)) {
      throw new TypeError("expectKeyBy must be a non-empty string or null");
    }
  }
  const expected = expectKeyBy === null ? null : (expectKeyBy ?? TIDE_MEMORY_KEY_BY);

  const rootKey = packMemoryRootKey(packId);
  if (!rootKey) {
    return {
      state: "invalid",
      ok: false,
      declared: tideMemoryKeyOf(manifest).declared,
      doc: null,
      errors: [{ error: "a pack memory root needs a valid packId", path: "packId", code: "pack_id_invalid" }],
      keyBy: null,
      rootKey: null,
    };
  }

  const raw = tideMemoryKeyOf(manifest);
  const compiled = compilePackMemoryPolicy(manifest?.memory, { packId });

  // A refused block is invalid even when key_by was present — the platform
  // refuses at materialization, so the index is announced but never written.
  if (!compiled.ok) {
    return {
      state: "invalid",
      ok: false,
      declared: raw.declared,
      doc: null,
      errors: compiled.errors,
      keyBy: null,
      rootKey,
    };
  }

  const keyBy = compiled.doc.key_by ?? null;

  if (keyBy === null) {
    return {
      state: "pending",
      ok: false,
      declared: raw.declared,
      doc: compiled.doc,
      errors: [],
      keyBy: null,
      rootKey: compiled.rootKey,
    };
  }

  // A valid key that is not the one this pack expects is a blocker, not
  // "declared" — the gate must go red, not green.
  if (expected !== null && keyBy !== expected) {
    return {
      state: "invalid",
      ok: false,
      declared: raw.declared,
      doc: compiled.doc,
      errors: [{
        error: `schema.key_by = ${JSON.stringify(keyBy)} is not the expected ${JSON.stringify(expected)} for this pack`,
        path: TIDE_MEMORY_KEY_BY_PATH,
        code: "schema_key_by_not_expected",
      }],
      keyBy: keyBy,
      rootKey: compiled.rootKey,
    };
  }

  return {
    state: "declared",
    ok: true,
    declared: raw.declared,
    doc: compiled.doc,
    errors: [],
    keyBy: keyBy,
    rootKey: compiled.rootKey,
  };
}

// ── Verdict page path & metadata sentence ────────────────────────────────────

/**
 * Validate a change or wave id for use in a page path.
 *
 * Rejects whitespace (leading, trailing, interior), path separators, `.` and
 * `..` segments, control characters, and backticks. Never trims or sanitizes —
 * a padded name is a typo, not an encoding.
 */
function checkName(value, label) {
  if (typeof value !== "string" || value.trim() === "") {
    throw new TypeError(`${label} must be a non-empty string`);
  }
  if (/\s/.test(value[0]) || /\s/.test(value[value.length - 1])) {
    throw new TypeError(`${label}: whitespace is refused, not trimmed`);
  }
  if (/[\s\\/]/.test(value)) {
    throw new TypeError(`${label}: no whitespace`);
  }
  if (value === "..") {
    throw new TypeError(`${label}: bare .. is parent traversal`);
  }
  if (value === ".") {
    throw new TypeError(`${label}: bare . segment`);
  }
  // biome-ignore lint/suspicious/noControlCharactersInRegex: rejecting control chars is the point
  if (/[\x00-\x1f\x7f`]/.test(value)) {
    throw new TypeError(`${label}: control character or backtick`);
  }
  return value;
}

/**
 * The verdict page path: `tide/<wave>/review/<change>`.
 *
 * @param {string} change an OpenSpec change id
 * @param {string} wave a backlog wave id
 * @returns {string} the page path
 */
export function verdictPagePath(change, wave) {
  checkName(change, "change");
  checkName(wave, "wave");
  return `${TIDE_VERDICT_PAGE_ROOT}/${wave}/review/${change}`;
}

/**
 * The fixed instruction sentence for verdict pages.
 *
 * Every judge prompt (reviewer + combined) must contain this exact sentence so
 * page metadata is written by one source, not two drifting copies. A missing
 * wave keeps the visible `<wave>` placeholder instead of inventing one.
 *
 * @param {string} change an OpenSpec change id
 * @param {string} wave a backlog wave id (may be `"<wave>"` placeholder)
 * @returns {string} one-line instruction (no \n — prompts join via \n)
 */
export function verdictPageMetaLine(change, wave) {
  const path = verdictPagePath(change, wave);
  return `写判词页 ${path}，frontmatter 必带 change: ${change}、ledger_ref: task_ledger:change=${change}、verdict、reasons；wave_reviews 行是准入唯一权威（tide review-state），页只是投影，不得反写台账；缺 \`change\` 键的页不计入按 change 的判词召回`;
}