// ── Capability profiles (host side of capability-profile/1) ─────────────────
//
// Host glue between team/role capability-profile files and the pure kernel
// (`packages/facet-kernel/src/capability-profile.js`). A profile is a YAML or
// JSON document declaring a team's roles and each role's capability needs
// (goals / required / permissions request / budget) — never a static skills or
// MCP list. Files live in the repo's `capability-profiles/` directory by
// default (`FACET_PROFILES_DIR` overrides; `--profile <file>` reads one file).

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import yaml from "js-yaml";
import { validateCapabilityProfile } from "../packages/facet-kernel/src/capability-profile.js";

function profileFileError(code, message, details) {
  return Object.assign(new Error(message), { code, ...(details ? { details } : {}) });
}

/** Parse + validate one profile document (YAML or JSON text). Throws INVALID_PROFILE. */
export function parseCapabilityProfileText(text, { file = null } = {}) {
  let doc;
  try {
    doc = yaml.load(String(text ?? ""));
  } catch (err) {
    throw profileFileError("INVALID_PROFILE", `capability profile${file ? ` '${file}'` : ""} is not valid YAML/JSON: ${err?.message || err}`, {
      ...(file ? { file } : {}),
    });
  }
  const checked = validateCapabilityProfile(doc);
  if (!checked.ok) {
    throw profileFileError("INVALID_PROFILE", `capability profile${file ? ` '${file}'` : ""} is invalid: ${checked.errors.join("; ")}`, {
      ...(file ? { file } : {}),
      errors: checked.errors,
    });
  }
  return doc;
}

/** Load one profile file (`--profile <file>`). Missing/unreadable → structured error. */
export function loadCapabilityProfileFile(file) {
  if (typeof file !== "string" || !file.trim()) throw profileFileError("INVALID_PROFILE", "profile file path is required");
  const abs = path.resolve(file);
  let text;
  try {
    text = fs.readFileSync(abs, "utf8");
  } catch (err) {
    throw profileFileError("PROFILE_NOT_FOUND", `cannot read capability profile '${abs}': ${err?.code ?? err?.message ?? err}`, { file: abs });
  }
  return { file: abs, profile: parseCapabilityProfileText(text, { file: abs }) };
}

/** Default profiles directory: deps.profilesDir > FACET_PROFILES_DIR > repo capability-profiles/. */
export function defaultProfilesDir(deps = {}) {
  if (typeof deps.profilesDir === "string" && deps.profilesDir) return path.resolve(deps.profilesDir);
  const env = deps.env ?? process.env;
  if (typeof env?.FACET_PROFILES_DIR === "string" && env.FACET_PROFILES_DIR.trim()) return path.resolve(env.FACET_PROFILES_DIR.trim());
  const here = path.dirname(fileURLToPath(import.meta.url));
  const cand = path.resolve(here, "..", "capability-profiles");
  return fs.existsSync(cand) ? cand : null;
}

const PROFILE_EXT_RE = /\.(ya?ml|json)$/i;

/**
 * Load every profile file in a directory (non-recursive, sorted). Invalid
 * entries are reported in `skipped`, never silently swallowed; an unreadable
 * directory throws PROFILE_NOT_FOUND (a listing must not look like "0 profiles").
 */
export function loadCapabilityProfilesDir(dir) {
  const abs = path.resolve(String(dir ?? ""));
  let names;
  try {
    names = fs
      .readdirSync(abs, { withFileTypes: true })
      .filter((d) => d.isFile() && PROFILE_EXT_RE.test(d.name))
      .map((d) => d.name)
      .sort();
  } catch (err) {
    throw profileFileError("PROFILE_NOT_FOUND", `cannot read capability profiles directory '${abs}': ${err?.code ?? err?.message ?? err}`, { dir: abs });
  }
  const profiles = [];
  const skipped = [];
  for (const name of names) {
    const file = path.join(abs, name);
    try {
      const { profile } = loadCapabilityProfileFile(file);
      profiles.push({ file, profile });
    } catch (err) {
      skipped.push({ file: name, reason: err?.message || String(err) });
    }
  }
  return { dir: abs, profiles, skipped };
}