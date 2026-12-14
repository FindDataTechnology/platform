// ── Harness catalog loader (openspec: unify-harness-capability-domain, D1) ──
//
// One record per harness id (lib/harness-catalog.json). Consumers that cannot
// import JSON directly use these helpers; the web app and the CLI pin their own
// tables to the same file by test (scripts/test-facet-docs-facts.mjs).
//
// Server, gateway and agent-runner are plain ESM: read + parse here rather than
// relying on JSON import attributes at every call site.

import { readFileSync } from "node:fs";
import { RUNTIME_KNOBS } from "./runtime-profiles.js";

export const HARNESS_CATALOG_PATH = new URL("./harness-catalog.json", import.meta.url);
export const HARNESS_CATALOG = JSON.parse(readFileSync(HARNESS_CATALOG_PATH, "utf8"));
export const HARNESSES = HARNESS_CATALOG.harnesses;

// ── flotilla session layer (openspec: flotilla-multi-device-session-layer) ───
//
// The execute face this change ADDS is one entry: `flotilla`, adapter
// "flotilla". A serving declaration may name it bare (`flotilla` = the default
// acpx profile) or per profile (`flotilla:doubao`). The profile suffix is a
// ROUTE, not a second harness record: `canonicalHarnessId("flotilla:doubao")`
// resolves to `doubao` so hosting/verification checks agree with the profile's
// own catalog record, while `flotillaTarget()` keeps the layer information the
// runner needs to start the right argv.
export const FLOTILLA_HARNESS = "flotilla";
export const FLOTILLA_PREFIX = "flotilla:";
export const EXECUTE_ADAPTERS = Object.freeze(["dsh", "acp", "cursor-agent", "cli", "flotilla"]);
const SEMVER_EXACT = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;

/**
 * Parse a flotilla declaration. Returns null when the name is not flotilla at
 * all; `{layer, profile, harnessId}` otherwise (`profile` null = default
 * profile, `harnessId` null = the suffix names no catalog harness).
 */
export function flotillaTarget(name) {
  const raw = String(name ?? "").trim();
  if (raw === FLOTILLA_HARNESS) return { layer: "flotilla", profile: null, harnessId: FLOTILLA_HARNESS };
  if (!raw.startsWith(FLOTILLA_PREFIX)) return null;
  const profile = raw.slice(FLOTILLA_PREFIX.length).trim();
  if (!profile) return { layer: "flotilla", profile: null, harnessId: FLOTILLA_HARNESS, malformed: true };
  return { layer: "flotilla", profile, harnessId: BY_NAME.get(profile) ?? null };
}

/** The acpx profile a declaration routes to, or null. */
export function flotillaProfileOf(name) {
  return flotillaTarget(name)?.profile ?? null;
}

/**
 * Parse a flotilla target for PRODUCTION routing (task 14.3).
 * Returns { layer: "flotilla", profile } | null.
 * - "flotilla" → { layer: "flotilla", profile: null }
 * - "flotilla:<profile>" → { layer: "flotilla", profile } if profile is in the catalog's flotilla.profiles whitelist
 * - unknown profile or non-flotilla name → null (caller distinguishes)
 */
export function parseFlotillaTarget(name) {
  const raw = String(name ?? "").trim();
  if (raw === FLOTILLA_HARNESS) return { layer: "flotilla", profile: null };
  if (!raw.startsWith(FLOTILLA_PREFIX)) return null;
  const profile = raw.slice(FLOTILLA_PREFIX.length).trim();
  if (!profile) return null;
  const rec = getHarness(FLOTILLA_HARNESS);
  const profiles = Array.isArray(rec?.execute?.profiles) ? rec.execute.profiles : [];
  if (!profiles.includes(profile)) return null;
  return { layer: "flotilla", profile };
}

/** True when the catalog record is the flotilla layer itself. */
export function isFlotillaHarness(name) {
  return flotillaTarget(name)?.harnessId === FLOTILLA_HARNESS;
}

/** The execute harness new deployments should declare (the session layer). */
export function preferredExecuteHarness() {
  return FLOTILLA_HARNESS;
}

// Optional per-harness landing spots for the four declarative module kinds
// (harness-library-modules D4). Install facets only; absence = unsupported.
export const MODULE_DIR_FIELDS = Object.freeze(["commandsDir", "rulesDir", "subagentsDir", "instructionsFile"]);

// execute.capabilities keys with no reader in the cell yet (honor-declared-
// execution-harness 3.1/3.2). This table is a RUNNER-SIDE fact — the cell's
// post turns (server/cron-runner.js) do not dispatch by harness, so none of
// these flags change cell behavior. Register a key here when it is honestly
// advisory, or move it to CAPABILITY_CONSUMERS once a real reader exists; the
// test (lib/harness-catalog.test.js) fails on any key in neither set.
export const ADVISORY_CAPABILITIES = Object.freeze(["liveModelSwitch", "sessionCancel", "streaming", "perSessionPersona"]);

// Capability keys that DO have a unique consumer (cell or read face) and
// therefore may stay in the catalog without an advisory mark. Empty today.
export const CAPABILITY_CONSUMERS = Object.freeze([]);

// Optional skill-routing stub landing spot. `commands-dir` writes a command
// file; `skill-frontmatter` writes a disable-model-invocation skill stub.
// Absent/null means the harness keeps every skill direct.
const SKILL_ROUTER_STUBS = Object.freeze(["commands-dir", "skill-frontmatter"]);

/** Skill-router capability declared by either facet (dsh is execute-only). */
export function skillRouterCapability(harness) {
  const rec = typeof harness === "string" ? getHarness(harness) : harness;
  return rec?.install?.skillRouter ?? rec?.execute?.skillRouter ?? null;
}

/** Landing spot for one module kind, or null when the harness does not declare it. */
export function moduleTarget(harness, kind) {
  const id = canonicalHarnessId(harness);
  const rec = id ? BY_ID.get(id) : null;
  const map = { instructions: "instructionsFile", commands: "commandsDir", rules: "rulesDir", subagents: "subagentsDir" };
  const key = map[kind];
  return key && rec?.install?.[key] ? rec.install[key] : null;
}

/** Declared support level for one module kind (landing / mapped / unsupported). */
export function moduleSupport(harness, kind) {
  const id = canonicalHarnessId(harness);
  const rec = id ? BY_ID.get(id) : null;
  const declared = rec?.modules?.[kind];
  if (declared?.level) {
    return { level: declared.level, ...(declared.reason ? { reason: declared.reason } : {}) };
  }
  const path = moduleTarget(harness, kind);
  return path
    ? { level: "landing", path }
    : { level: "unsupported", reason: `Harness '${id ?? String(harness)}' declares no landing spot for module kind '${kind}'` };
}

const BY_ID = new Map(HARNESSES.map((h) => [h.id, h]));
const BY_NAME = new Map();
for (const h of HARNESSES) {
  BY_NAME.set(h.id, h.id);
  for (const alias of h.aliases ?? []) BY_NAME.set(alias, h.id);
  for (const name of h.execute?.names ?? []) BY_NAME.set(name, h.id);
}
// `flotilla:<profile>` aliases resolve to the profile's own record. Registered
// in a SECOND pass so they can never shadow a real id/alias declared later.
for (const h of HARNESSES) {
  const names = new Set([h.id, ...(h.aliases ?? []), ...(h.execute?.names ?? [])]);
  for (const name of names) {
    const alias = `${FLOTILLA_PREFIX}${name}`;
    if (!BY_NAME.has(alias)) BY_NAME.set(alias, h.id);
  }
}

/** Canonical id for an id or any declared alias/runner name, else null. */
export function canonicalHarnessId(name) {
  return BY_NAME.get(String(name ?? "")) ?? null;
}

/**
 * Compare two harness names across spaces (catalog id, alias, runner-side name).
 * Both are normalized through canonicalHarnessId; when neither resolves,
 * the original strings are compared (falls back, normalized=false).
 * Returns { same: boolean, normalized: boolean }.
 */
export function sameHarness(a, b) {
  const na = canonicalHarnessId(a);
  const nb = canonicalHarnessId(b);
  if (na && nb) return { same: na === nb, normalized: true };
  if (!na && !nb) return { same: String(a ?? "") === String(b ?? ""), normalized: false };
  return { same: false, normalized: true }; // one resolves, other doesn't
}

export function getHarness(name) {
  const id = canonicalHarnessId(name);
  return id ? BY_ID.get(id) ?? null : null;
}

/** Records carrying the requested facet ("install" | "execute"). */
export function harnessesWithFacet(facet) {
  return HARNESSES.filter((h) => Boolean(h[facet]));
}

/**
 * Runtime knobs one execute harness actually applies (runtime-profile-tier).
 * An absent facet or an absent `runtimeKnobs` key reads as the empty array —
 * "this harness supports no tier knob" — not as a gap to fill. The catalog
 * record is the only source; callers MUST NOT infer the set from adapter kind.
 */
export function runtimeKnobsFor(harness) {
  const rec = typeof harness === "string" ? getHarness(harness) : harness;
  const knobs = rec?.execute?.runtimeKnobs;
  return Array.isArray(knobs) ? knobs.filter((k) => typeof k === "string" && k) : [];
}

/**
 * Whether one execute harness can DELIVER a post-ready MCP patch rewrite
 * (openspec: deferred-mcp-mount-after-ready 2.2). This is not one of the four
 * tier reduction knobs: a tier declaring `mcpStartup: core` narrows the boot
 * set, while this fact says whether the omitted half can ever reach the child
 * afterwards (an in-place rebuild, a watched patch file). Absent/false means
 * the deferred half has no delivery channel here, so materialization MUST
 * degrade to the one-shot full write and say so — never promise the mount.
 */
export function mcpDeferredMountFor(harness) {
  const rec = typeof harness === "string" ? getHarness(harness) : harness;
  return rec?.execute?.mcpDeferredMount === true;
}

export function installHarnessIds() {
  return harnessesWithFacet("install").map((h) => h.id);
}

export function executeHarnessIds() {
  return harnessesWithFacet("execute").map((h) => h.id);
}

function validateSkillRouter(id, value, errors) {
  if (value === undefined || value === null) return;
  if (typeof value !== "object" || Array.isArray(value)) {
    errors.push(`'${id}'.skillRouter must be an object`);
    return;
  }
  if (!SKILL_ROUTER_STUBS.includes(value.stub)) {
    errors.push(`'${id}'.skillRouter.stub must be commands-dir|skill-frontmatter`);
    return;
  }
  if (value.stub === "commands-dir" && (typeof value.dir !== "string" || !value.dir || !/^(~\/|\/)/.test(value.dir))) {
    errors.push(`'${id}'.skillRouter.dir must be an absolute or ~/ path string`);
  }
}

/** Validate catalog invariants without throwing; returns a list of problems. */
export function validateHarnessCatalog(catalog = HARNESS_CATALOG) {
  const errors = [];
  const seenIds = new Set();
  const seenNames = new Map();
  for (const h of catalog.harnesses ?? []) {
    if (!h.id || typeof h.id !== "string") {
      errors.push("a record has no id");
      continue;
    }
    if (seenIds.has(h.id)) errors.push(`duplicate id '${h.id}'`);
    seenIds.add(h.id);
    if (!h.install && !h.execute) errors.push(`'${h.id}' has neither an install nor an execute facet`);
    for (const name of [h.id, ...(h.aliases ?? []), ...(h.execute?.names ?? [])]) {
      const owner = seenNames.get(name);
      if (owner && owner !== h.id) errors.push(`name '${name}' is claimed by both '${owner}' and '${h.id}'`);
      seenNames.set(name, h.id);
    }
    if (h.install) {
      for (const key of ["skillsDir", "mcpFile"]) {
        if (typeof h.install[key] !== "string" || !h.install[key]) errors.push(`'${h.id}'.install.${key} must be a non-empty string`);
      }
      if (!["json", "toml", "yaml"].includes(h.install.mcpShape?.format)) errors.push(`'${h.id}'.install.mcpShape.format must be json|toml|yaml`);
      // Module landing spots (openspec: harness-library-modules 2.2). Absent
      // means "this harness does not support that module" — a meaningful state,
      // not a gap — so only present values are checked, never required.
      for (const key of MODULE_DIR_FIELDS) {
        const v = h.install[key];
        if (v === undefined || v === null) continue;
        if (typeof v !== "string" || !v || !/^(~\/|\/)/.test(v)) {
          errors.push(`'${h.id}'.install.${key} must be an absolute or ~/ path string`);
        }
      }
      validateSkillRouter(h.id, h.install?.skillRouter, errors);
    }
    if (h.execute) validateSkillRouter(h.id, h.execute?.skillRouter, errors);
    if (h.execute && !EXECUTE_ADAPTERS.includes(h.execute.adapter)) {
      errors.push(`'${h.id}'.execute.adapter must be ${EXECUTE_ADAPTERS.join("|")}`);
    }
    // The flotilla record carries the session layer's own contract: a pinned
    // acpx and the closed profile vocabulary it can route to. A record without
    // them would pass the deploy gate and then fail at spawn time.
    if (h.execute?.adapter === "flotilla") {
      const profiles = h.execute.profiles;
      if (!Array.isArray(profiles) || profiles.length === 0 || profiles.some((p) => typeof p !== "string" || !p)) {
        errors.push(`'${h.id}'.execute.profiles must be a non-empty array of profile names`);
      }
      const pinned = String(h.execute.acpxVersion ?? "");
      if (!SEMVER_EXACT.test(pinned)) {
        errors.push(`'${h.id}'.execute.acpxVersion must be an exact semver (got ${JSON.stringify(pinned)})`);
      }
      if (h.execute.toolSettings === true) {
        errors.push(`'${h.id}'.execute.toolSettings must not be true: flotilla profiles own their settings file`);
      }
    }
    // Tool-face settings channel (acp-readonly-role-tool-face): a boolean
    // declaration that this harness's layout reads `.claude/settings.json` and
    // therefore can carry a role's `resources.toolFace`. Absent = cannot.
    if (h.execute && h.execute.toolSettings !== undefined && typeof h.execute.toolSettings !== "boolean") {
      errors.push(`'${h.id}'.execute.toolSettings must be a boolean when declared`);
    }
    // Runtime knobs (runtime-profile-tier): an absent key reads as the empty
    // array (unsupported) — old records must not fail. A PRESENT value that is
    // not an array, or names a knob outside the closed vocabulary, is refused.
    if (h.execute && h.execute.runtimeKnobs !== undefined) {
      const knobs = h.execute.runtimeKnobs;
      if (!Array.isArray(knobs) || knobs.some((k) => typeof k !== "string" || !k)) {
        errors.push(`'${h.id}'.execute.runtimeKnobs must be an array of knob name strings`);
      } else {
        for (const k of knobs) {
          if (!RUNTIME_KNOBS.includes(k)) {
            errors.push(`'${h.id}'.execute.runtimeKnobs has unknown knob '${k}' (known: ${RUNTIME_KNOBS.join(", ")})`);
          }
        }
      }
    }
    // Deferred MCP mount (openspec: deferred-mcp-mount-after-ready 2.2): the
    // one harness fact the tier table cannot express — whether a post-ready
    // MCP patch rewrite has a delivery channel on this harness at all (an
    // in-place rebuild, a watched patch file). Absent reads as false: an old
    // record means "no deferred channel", never a silent promise. A PRESENT
    // value must be a boolean — a truthy string is how a capability silently
    // becomes a claim.
    if (h.execute && h.execute.mcpDeferredMount !== undefined && typeof h.execute.mcpDeferredMount !== "boolean") {
      errors.push(`'${h.id}'.execute.mcpDeferredMount must be a boolean when declared`);
    }
  }
  return errors;
}
