// ── flotilla manifest: the pinned acpx version + the profile extension table ──
//
// One file (flotilla-manifest.json) is the auditable answer to three questions:
//   1. WHICH acpx is this build bound to?         → acpx.version (exact pin)
//   2. WHICH profiles can a task route to?        → profiles + extensions
//   3. HOW does a non-builtin profile start?      → extensions.<name>.argv
//
// The spec (`flotilla-session-layer` → "acpx 版本必须 pin 并在 manifest 中声明")
// makes the pin a *contract*, not a comment: `validateFlotillaManifest` refuses
// ranges, tags and wildcards, and `pinMatches` lets a boot check compare the
// installed package version against the declaration. Upgrading acpx = change
// this file + `openspec/changes/<change>/.openspec.yaml`, after the conformance
// and contracts suites are both green (the upgrade gate script reads the same
// two files, so a drift between them is a test failure, not a drift).
//
// This module is pure: it reads its own JSON once at import and never touches
// the network, the clock, or process state.

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

export const FLOTILLA_MANIFEST_PATH = new URL("./flotilla-manifest.json", import.meta.url);

const SEMVER = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
const RANGE_LIKE = /^[\^~<>=*]|^latest$|^\s*$|\s|\|\||x$/i;
const ENV_NAME = /^[A-Z][A-Z0-9_]*$/;

export class FlotillaManifestError extends Error {
  constructor(message, { code = "FLOTILLA_MANIFEST_INVALID", detail = null } = {}) {
    super(message);
    this.name = "FlotillaManifestError";
    this.code = code;
    this.detail = detail;
  }
}

/** Parse without validating (callers that want partial access, e.g. tests). */
export function parseFlotillaManifest(text) {
  try {
    return JSON.parse(text);
  } catch (e) {
    throw new FlotillaManifestError(`flotilla-manifest.json is not valid JSON: ${e?.message || e}`, {
      code: "FLOTILLA_MANIFEST_NOT_JSON",
    });
  }
}

/** Read + parse the manifest shipped beside this module (or an explicit path). */
export function loadFlotillaManifest(path = FLOTILLA_MANIFEST_PATH, { validate = true } = {}) {
  const file = path instanceof URL ? fileURLToPath(path) : String(path);
  const manifest = parseFlotillaManifest(readFileSync(file, "utf8"));
  if (validate) {
    const errors = validateFlotillaManifest(manifest);
    if (errors.length) {
      throw new FlotillaManifestError(`flotilla-manifest.json is invalid: ${errors.join("; ")}`, {
        detail: { errors },
      });
    }
  }
  return manifest;
}

/**
 * Invariants the change's spec depends on. Returns a list of problems (never
 * throws) so a boot gate, a contract and a unit test can all report the same
 * facts. Empty list = valid.
 */
export function validateFlotillaManifest(manifest) {
  const errors = [];
  if (!manifest || typeof manifest !== "object" || Array.isArray(manifest)) return ["manifest must be an object"];

  const flotilla = manifest.flotilla;
  if (!flotilla || typeof flotilla !== "object") errors.push("'flotilla' must be an object");
  else if (!SEMVER.test(String(flotilla.version ?? ""))) errors.push("'flotilla.version' must be an exact semver");

  const acpx = manifest.acpx;
  if (!acpx || typeof acpx !== "object") {
    errors.push("'acpx' must be an object");
  } else {
    if (acpx.package !== "acpx") errors.push("'acpx.package' must be \"acpx\"");
    const version = String(acpx.version ?? "");
    if (!SEMVER.test(version)) {
      // One message, naming the range shapes a float would take: "^0.23.0",
      // "~0.23.0", "latest", "0.23.x" — all of them are the bug this blocks.
      errors.push(`'acpx.version' must be an exact semver, never a range/tag/wildcard (got ${JSON.stringify(version)})`);
    }
    if (acpx.pinPolicy !== "exact") errors.push("'acpx.pinPolicy' must be \"exact\" — pre-1.0 acpx is pinned, never floated");
    if (String(acpx.specifier ?? "") !== `acpx@${version}`) {
      errors.push(`'acpx.specifier' must be "acpx@${version}" (got ${JSON.stringify(acpx.specifier ?? null)})`);
    }
  }

  const store = manifest.sessionStore;
  if (!store || typeof store !== "object") {
    errors.push("'sessionStore' must be an object");
  } else {
    if (store.table !== "flotilla_sessions") errors.push("'sessionStore.table' must be \"flotilla_sessions\"");
    const partition = Array.isArray(store.partition) ? store.partition : [];
    if (partition.join(",") !== "tenant_id,cell_id") {
      errors.push("'sessionStore.partition' must be [\"tenant_id\", \"cell_id\"]");
    }
    const expected = ["active", "interrupted", "resumed", "closed"];
    const states = Array.isArray(store.states) ? store.states : [];
    if (states.join(",") !== expected.join(",")) errors.push(`'sessionStore.states' must be ${JSON.stringify(expected)}`);
  }

  const profiles = manifest.profiles;
  if (!profiles || typeof profiles !== "object" || Array.isArray(profiles)) errors.push("'profiles' must be an object");
  else {
    for (const [name, rec] of Object.entries(profiles)) {
      if (!rec || typeof rec !== "object") {
        errors.push(`profiles.'${name}' must be an object`);
        continue;
      }
      if (rec.builtin !== true) errors.push(`profiles.'${name}'.builtin must be true (non-builtins live in extensions)`);
      if (typeof rec.acpxProfile !== "string" || !rec.acpxProfile) {
        errors.push(`profiles.'${name}'.acpxProfile must be a non-empty string`);
      }
    }
  }

  if (manifest.defaultProfile && !(profiles && Object.hasOwn(profiles, manifest.defaultProfile))) {
    errors.push(`'defaultProfile' names unknown profile '${manifest.defaultProfile}'`);
  }

  const ext = manifest.extensions;
  if (ext !== undefined) {
    if (!ext || typeof ext !== "object" || Array.isArray(ext)) errors.push("'extensions' must be an object when present");
    else {
      for (const [name, rec] of Object.entries(ext)) {
        if (!rec || typeof rec !== "object") {
          errors.push(`extensions.'${name}' must be an object`);
          continue;
        }
        if (rec.builtin === true) errors.push(`extensions.'${name}'.builtin must be false — builtins belong in profiles`);
        if (profiles && Object.hasOwn(profiles, name)) errors.push(`'${name}' is declared in both profiles and extensions`);
        const argv = rec.argv;
        if (!Array.isArray(argv) || argv.length === 0 || argv.some((a) => typeof a !== "string" || !a)) {
          errors.push(`extensions.'${name}'.argv must be a non-empty array of strings`);
        }
        if (rec.credentialEnv !== undefined) {
          if (!Array.isArray(rec.credentialEnv)) errors.push(`extensions.'${name}'.credentialEnv must be an array`);
          else {
            for (const key of rec.credentialEnv) {
              // BYOK channel only: ACPX_AUTH_* is the name acpx forwards to the
              // child. A generic env key here would silently pass the runner's
              // whole environment through, which is the leak this check stops.
              if (typeof key !== "string" || !/^ACPX_AUTH_[A-Z0-9_]+$/.test(key)) {
                errors.push(`extensions.'${name}'.credentialEnv entry must match ACPX_AUTH_* (got ${JSON.stringify(key)})`);
              }
            }
          }
        }
      }
    }
  }

  return errors;
}

/** Resolve one profile name (builtin or extension) to its launch contract. */
export function resolveProfile(manifest, name = null) {
  const wanted = name == null || name === "" ? manifest.defaultProfile : String(name);
  if (!wanted) throw new FlotillaManifestError("no profile requested and no defaultProfile declared", { code: "FLOTILLA_PROFILE_UNKNOWN" });
  const ext = manifest.extensions?.[wanted];
  if (ext) {
    return {
      name: wanted,
      builtin: false,
      argv: [...ext.argv],
      credentialEnv: [...(ext.credentialEnv ?? [])],
      acpxProfile: null,
    };
  }
  const builtin = manifest.profiles?.[wanted];
  if (builtin) {
    return {
      name: wanted,
      builtin: true,
      argv: null, // acpx resolves built-ins from its own AGENT_DEFINITIONS
      credentialEnv: [...(builtin.credentialEnv ?? [])],
      acpxProfile: builtin.acpxProfile,
    };
  }
  const known = [...Object.keys(manifest.profiles ?? {}), ...Object.keys(manifest.extensions ?? {})];
  throw new FlotillaManifestError(`unknown flotilla profile '${wanted}' (known: ${known.join(", ")})`, {
    code: "FLOTILLA_PROFILE_UNKNOWN",
    detail: { profile: wanted, known },
  });
}

/** `'doubao acp serve'` — the `--agent` string acpx expects for an extension. */
export function profileArgvString(manifest, name) {
  const profile = resolveProfile(manifest, name);
  if (!profile.argv) throw new FlotillaManifestError(`profile '${name}' is an acpx built-in; it has no argv override`, {
    code: "FLOTILLA_PROFILE_BUILTIN_NO_ARGV",
  });
  return profile.argv.map((a) => (/[\s"']/.test(a) ? JSON.stringify(a) : a)).join(" ");
}

/**
 * The credential channel: exactly the declared ACPX_AUTH_* vars that are
 * present in `env`, plus the names that were declared but missing. The child
 * gets the subset — never the runner's whole environment (the same
 * "credentials ARE the channel" rule the acp harness already follows).
 */
export function credentialEnvFor(manifest, name, env = process.env) {
  const profile = resolveProfile(manifest, name);
  const injected = {};
  const missing = [];
  for (const key of profile.credentialEnv) {
    const value = env?.[key];
    if (typeof value === "string" && value !== "") injected[key] = value;
    else missing.push(key);
  }
  return { injected, missing, declared: [...profile.credentialEnv] };
}

/** Exact-pin comparison. `installed` may come from acpx/package.json. */
export function pinMatches(manifest, installed) {
  const pinned = String(manifest?.acpx?.version ?? "");
  const got = String(installed ?? "");
  if (!SEMVER.test(got)) return { ok: false, code: "FLOTILLA_ACPX_VERSION_UNREADABLE", pinned, installed: got || null };
  if (got !== pinned) return { ok: false, code: "FLOTILLA_ACPX_VERSION_MISMATCH", pinned, installed: got };
  return { ok: true, pinned, installed: got };
}

// ── lane selection (rollback switch, task 9.1) ──────────────────────────────
//
// `FLOTILLA_ENABLED=0` (the default) keeps the hand-rolled acp.js lane byte for
// byte; `1` routes turns through the flotilla session layer. Anything else is a
// configuration error, not a silent fallback — a typo must not decide which
// executor runs production traffic.
export const FLOTILLA_ENABLED_ENV = "FLOTILLA_ENABLED";

export function flotillaEnabled(env = process.env) {
  const raw = env?.[FLOTILLA_ENABLED_ENV];
  if (raw === undefined || raw === null || raw === "") return false;
  const v = String(raw).trim().toLowerCase();
  if (["1", "true", "on", "yes"].includes(v)) return true;
  if (["0", "false", "off", "no"].includes(v)) return false;
  throw new FlotillaManifestError(`${FLOTILLA_ENABLED_ENV} must be 0|1 (got ${JSON.stringify(raw)})`, {
    code: "FLOTILLA_ENABLED_INVALID",
  });
}

export function flotillaLane(env = process.env) {
  return flotillaEnabled(env) ? "flotilla" : "legacy";
}
