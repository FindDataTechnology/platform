// ── Ability layer (ability/1, ability-mount/1) ──────────────────────────────
//
// Ability is a first-class, independently versioned delivery object: skills,
// tool declarations, contract and permissions travel together, while packs and
// agents only hold `{ id, range, channel }` references. Pure functions here:
// manifest validation, semver range selection, digest and mount snapshot.
// No IO, no clock: the host passes `now` explicitly.

import { createHash } from "node:crypto";

export const ABILITY_SCHEMA = "ability/1";
export const ABILITY_MOUNT_SCHEMA = "ability-mount/1";
export const ABILITY_VERSION_LIFECYCLES = ["active", "deprecated", "archived", "retired"];
const ID_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const SEMVER_RE = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/;

function isObj(v) {
  return Boolean(v) && typeof v === "object" && !Array.isArray(v);
}

function str(v) {
  return typeof v === "string" ? v.trim() : "";
}

/** Deterministic JSON (sorted object keys) used for content digests. */
export function canonicalJson(value) {
  if (Array.isArray(value)) return `[${value.map((v) => canonicalJson(v)).join(",")}]`;
  if (isObj(value)) {
    const keys = Object.keys(value).filter((k) => value[k] !== undefined).sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k])}`).join(",")}}`;
  }
  return JSON.stringify(value ?? null);
}

export function sha256Hex(text) {
  return createHash("sha256").update(String(text)).digest("hex");
}

export function abilityDigest(manifest) {
  return sha256Hex(canonicalJson(manifest));
}

export function parseSemver(version) {
  const m = SEMVER_RE.exec(str(version));
  if (!m) return null;
  return {
    major: Number(m[1]),
    minor: Number(m[2]),
    patch: Number(m[3]),
    prerelease: m[4] ? m[4].split(".") : [],
  };
}

export function isValidSemver(version) {
  return Boolean(parseSemver(version));
}

function comparePrerelease(a, b) {
  if (!a.length && !b.length) return 0;
  if (!a.length) return 1; // release > prerelease
  if (!b.length) return -1;
  const len = Math.max(a.length, b.length);
  for (let i = 0; i < len; i++) {
    if (a[i] === undefined) return -1;
    if (b[i] === undefined) return 1;
    if (a[i] === b[i]) continue;
    const an = /^\d+$/.test(a[i]);
    const bn = /^\d+$/.test(b[i]);
    if (an && bn) return Number(a[i]) - Number(b[i]);
    return String(a[i]).localeCompare(String(b[i]));
  }
  return 0;
}

export function compareSemver(a, b) {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  if (!pa || !pb) throw new Error(`invalid semver: ${!pa ? a : b}`);
  for (const k of ["major", "minor", "patch"]) {
    if (pa[k] !== pb[k]) return pa[k] - pb[k];
  }
  return comparePrerelease(pa.prerelease, pb.prerelease);
}

function upperBoundForCaret(p) {
  if (p.major > 0) return `${p.major + 1}.0.0`;
  if (p.minor > 0) return `0.${p.minor + 1}.0`;
  return `0.0.${p.patch + 1}`;
}

function upperBoundForTilde(p) {
  return `${p.major}.${p.minor + 1}.0`;
}

function satisfiesComparator(version, comparator, allowPrerelease) {
  const raw = str(comparator);
  const v = parseSemver(version);
  if (!v) return false;
  if (v.prerelease.length && !allowPrerelease && !raw.includes("-")) return false;
  if (!raw || raw === "*" || raw === "latest") return true;

  // Wildcards: 1.x / 1.2.x
  const wildcard = /^v?(\d+)(?:\.(\d+))?\.(?:x|\*)$/.exec(raw);
  if (wildcard) {
    if (Number(wildcard[1]) !== v.major) return false;
    if (wildcard[2] !== undefined && Number(wildcard[2]) !== v.minor) return false;
    return true;
  }

  if (raw.startsWith("^")) {
    const base = parseSemver(raw.slice(1));
    if (!base) return false;
    const allowPre = allowPrerelease || base.prerelease.length > 0;
    if (v.prerelease.length && !allowPre) return false;
    return compareSemver(version, raw.slice(1)) >= 0 && compareSemver(version, upperBoundForCaret(base)) < 0;
  }
  if (raw.startsWith("~")) {
    const base = parseSemver(raw.slice(1));
    if (!base) return false;
    const allowPre = allowPrerelease || base.prerelease.length > 0;
    if (v.prerelease.length && !allowPre) return false;
    return compareSemver(version, raw.slice(1)) >= 0 && compareSemver(version, upperBoundForTilde(base)) < 0;
  }
  for (const [op, fn] of [
    [">=", (c) => c >= 0],
    ["<=", (c) => c <= 0],
    [">", (c) => c > 0],
    ["<", (c) => c < 0],
    ["=", (c) => c === 0],
  ]) {
    if (raw.startsWith(op)) {
      const target = str(raw.slice(op.length));
      if (!isValidSemver(target)) return false;
      return fn(compareSemver(version, target));
    }
  }
  if (!isValidSemver(raw)) return false;
  return compareSemver(version, raw) === 0;
}

/**
 * True when `version` satisfies a semver range. Supports `*`, `1.x`, `^`, `~`,
 * comparison operators, exact versions and `&&`/space/comma conjunctions.
 */
export function satisfiesRange(version, range) {
  if (!isValidSemver(version)) return false;
  const raw = str(range) || "*";
  const parts = raw
    .split(/\s*(?:,|&&)\s*|\s+/)
    .map((s) => s.trim())
    .filter(Boolean);
  if (parts.length === 0) return true;
  const allowPrerelease = parts.some((p) => p.includes("-"));
  return parts.every((p) => satisfiesComparator(version, p, allowPrerelease));
}

/** Highest semver satisfying the range; prereleases require an explicit range. */
export function selectVersion(versions, range) {
  const raw = str(range) || "*";
  const list = (Array.isArray(versions) ? versions : [])
    .map((v) => String(v))
    .filter((v) => isValidSemver(v) && satisfiesRange(v, raw));
  if (list.length === 0) return null;
  list.sort((a, b) => compareSemver(b, a));
  return list[0];
}

export function validateAbilityManifest(manifest) {
  const errors = [];
  const fail = (error, entry, code) => errors.push({ error, ...(entry ? { entry } : {}), ...(code ? { code } : {}) });
  if (!isObj(manifest)) {
    fail("ability manifest must be an object");
    return { ok: false, errors };
  }
  if (manifest.schema !== ABILITY_SCHEMA) {
    fail(`schema must be '${ABILITY_SCHEMA}'`, "schema", "ABILITY_SCHEMA_INVALID");
  }
  const id = str(manifest.id);
  if (!id || !ID_RE.test(id)) fail("id must match ^[a-z0-9][a-z0-9._-]{0,63}$ (lowercase id, up to 64 chars)", "id", "ABILITY_ID_INVALID");
  if (!str(manifest.name)) fail("name is required", "name", "ABILITY_NAME_REQUIRED");
  if (!str(manifest.description)) fail("description is required", "description", "ABILITY_DESCRIPTION_REQUIRED");
  if (!isValidSemver(manifest.version)) fail("version must be valid semver (x.y.z)", "version", "ABILITY_VERSION_INVALID");

  if (manifest.contract !== undefined) {
    if (!isObj(manifest.contract)) fail("contract must be an object", "contract");
  }
  if (manifest.compatibility !== undefined) {
    if (!isObj(manifest.compatibility)) {
      fail("compatibility must be an object", "compatibility", "ABILITY_COMPATIBILITY_INVALID");
    } else {
      if (typeof manifest.compatibility.breaking !== "boolean") {
        fail("compatibility.breaking must be a boolean", "compatibility.breaking", "ABILITY_COMPATIBILITY_INVALID");
      }
      if (manifest.compatibility.notes !== undefined && typeof manifest.compatibility.notes !== "string") {
        fail("compatibility.notes must be a string", "compatibility.notes", "ABILITY_COMPATIBILITY_INVALID");
      }
    }
  }
  if (manifest.permissions !== undefined) {
    if (!Array.isArray(manifest.permissions) || manifest.permissions.some((p) => typeof p !== "string" || !p.trim())) {
      fail("permissions must be an array of non-empty strings", "permissions");
    }
  }
  if (manifest.skills !== undefined) {
    if (!Array.isArray(manifest.skills)) fail("skills must be an array", "skills");
    else {
      const seen = new Set();
      manifest.skills.forEach((skill, i) => {
        const entry = `skills[${i}]`;
        if (!isObj(skill)) return fail("skill must be an object", entry);
        const name = str(skill.name);
        if (!name) fail("skill.name is required", entry);
        else if (seen.has(name)) fail(`duplicate skill '${name}'`, entry);
        else seen.add(name);
        if (!str(skill.content)) fail("skill.content is required (the instructions the agent receives)", entry);
      });
    }
  }
  if (manifest.mcpServers !== undefined) {
    if (!Array.isArray(manifest.mcpServers)) fail("mcpServers must be an array", "mcpServers");
    else {
      manifest.mcpServers.forEach((server, i) => {
        const entry = `mcpServers[${i}]`;
        if (!isObj(server)) return fail("mcp server must be an object", entry);
        if (!str(server.registryName)) fail("mcp server registryName is required", entry);
        if (server.allowTools !== undefined && (!Array.isArray(server.allowTools) || server.allowTools.some((t) => typeof t !== "string" || !t.trim()))) {
          fail("allowTools must be an array of tool names", entry);
        }
      });
    }
  }
  const hasSkills = Array.isArray(manifest.skills) && manifest.skills.length > 0;
  const hasMcp = Array.isArray(manifest.mcpServers) && manifest.mcpServers.length > 0;
  if (!hasSkills && !hasMcp) fail("ability must provide at least one skill or mcpServers declaration", "skills", "ABILITY_EMPTY");
  return { ok: errors.length === 0, errors };
}

/** Normalize pack/agent abilityRefs from strings or ref objects. */
export function normalizeAbilityRefs(refs) {
  const out = [];
  const errors = [];
  if (refs === undefined || refs === null) return { ok: true, refs: out, errors };
  if (!Array.isArray(refs)) return { ok: false, refs: out, errors: [{ error: "abilityRefs must be an array" }] };
  refs.forEach((raw, i) => {
    const entry = `abilityRefs[${i}]`;
    let ref;
    if (typeof raw === "string") ref = { id: raw.trim(), range: "*", channel: null };
    else if (isObj(raw)) ref = { id: str(raw.id), range: str(raw.range) || "*", channel: str(raw.channel) || null };
    else return errors.push({ error: "ability reference must be a string or object", entry });
    if (!ref.id || !ID_RE.test(ref.id)) return errors.push({ error: "ability reference id is invalid", entry });
    if (ref.range && ref.range !== "*" && !/^[\x20-\x7E]+$/.test(ref.range)) return errors.push({ error: "ability reference range is invalid", entry });
    if (ref.channel && !/^[a-z][a-z0-9_-]{0,31}$/.test(ref.channel)) return errors.push({ error: "ability reference channel is invalid", entry });
    out.push(ref);
  });
  return { ok: errors.length === 0, refs: out, errors };
}

export function normalizePackAbilityRefs(manifest) {
  return normalizeAbilityRefs(manifest?.abilityRefs);
}

/**
 * Resolve bindings against a version catalog into an immutable mount snapshot.
 * `versionsById` maps ability id → array of full manifests (with version).
 */
export function normalizeLifecycleEntry(raw) {
  if (typeof raw === "string") {
    const status = ABILITY_VERSION_LIFECYCLES.includes(raw) ? raw : "active";
    return { status, replacedBy: null };
  }
  if (raw && typeof raw === "object") {
    const status = ABILITY_VERSION_LIFECYCLES.includes(raw.status) ? raw.status : "active";
    return { status, replacedBy: raw.replacedBy ?? null };
  }
  return { status: "active", replacedBy: null };
}

export function resolveAbilityBindings({
  bindings,
  versionsById,
  channelsById = {},
  lifecycleById = {},
  agentId = null,
  mode = "spawn",
  now = null,
} = {}) {
  const normalized = normalizeAbilityRefs(bindings);
  if (!normalized.ok) return { ok: false, errors: normalized.errors };
  const errors = [];
  const abilities = [];
  const lifecycleOf = (abilityId, version) => normalizeLifecycleEntry(lifecycleById?.[`${abilityId}@${version}`]);
  for (const binding of normalized.refs) {
    const all = Array.isArray(versionsById?.[binding.id]) ? versionsById[binding.id] : [];
    if (all.length === 0) {
      errors.push({ abilityId: binding.id, error: `ability '${binding.id}' is not published` });
      continue;
    }
    const allVersions = all.map((m) => m.version);
    let candidates = allVersions;
    // Channel narrowing: an explicit channel picks its recorded version if any;
    // otherwise '*' / range is applied across all published versions.
    const channel = binding.channel || "stable";
    const channelMap = channelsById?.[binding.id] || {};
    const pinnedChannel = channelMap[channel] ?? (channel !== "stable" ? channelMap.stable : undefined);
    const pinnedOnly = Boolean((!binding.range || binding.range === "*" || binding.range === "latest") && pinnedChannel);
    if (pinnedOnly) {
      candidates = [pinnedChannel];
    } else {
      // Normal semver ranges only consider active versions. Channel-pinned
      // pointers are checked explicitly below so a stale pointer reports the
      // real lifecycle instead of silently falling through to another version.
      candidates = candidates.filter((v) => lifecycleOf(binding.id, v).status === "active");
    }
    const match = selectVersion(candidates, binding.range || "*");
    if (match && lifecycleOf(binding.id, match).status !== "active") {
      const lc = lifecycleOf(binding.id, match);
      errors.push({
        abilityId: binding.id,
        range: binding.range || "*",
        channel,
        version: match,
        lifecycle: lc.status,
        replacedBy: lc.replacedBy,
        error: `ability '${binding.id}@${match}' is ${lc.status} and cannot be selected for a new binding`,
      });
      continue;
    }
    const manifest = match ? all.find((m) => m.version === match) : null;
    if (!manifest) {
      const matching = allVersions.filter((v) => satisfiesRange(v, binding.range || "*"));
      const unavailable = matching
        .map((v) => ({ version: v, ...lifecycleOf(binding.id, v) }))
        .filter((entry) => entry.status !== "active");
      if (unavailable.length > 0) {
        const chosen = unavailable
          .slice()
          .sort((a, b) => compareSemver(b.version, a.version))[0];
        errors.push({
          abilityId: binding.id,
          range: binding.range || "*",
          channel,
          version: chosen.version,
          lifecycle: chosen.status,
          replacedBy: chosen.replacedBy,
          unavailable,
          error: `no active version of '${binding.id}' satisfies ${binding.range || "*"} (${chosen.version} is ${chosen.status})`,
        });
        continue;
      }
      errors.push({ abilityId: binding.id, range: binding.range || "*", channel, error: `no version of '${binding.id}' satisfies ${binding.range || "*"}` });
      continue;
    }
    abilities.push(manifest);
  }
  if (errors.length > 0) return { ok: false, errors };
  abilities.sort((a, b) => String(a.id).localeCompare(String(b.id)));
  const resolved = abilities.map((m) => ({
    id: m.id,
    version: m.version,
    digest: abilityDigest(m),
    name: m.name,
    description: m.description,
    contract: m.contract ?? null,
    skills: Array.isArray(m.skills) ? m.skills : [],
    mcpServers: Array.isArray(m.mcpServers) ? m.mcpServers : [],
    permissions: Array.isArray(m.permissions) ? m.permissions : [],
  }));
  const digest = sha256Hex(canonicalJson(resolved));
  return {
    ok: true,
    snapshot: {
      schema: ABILITY_MOUNT_SCHEMA,
      agentId: agentId || null,
      mode: mode === "resident" ? "resident" : "spawn",
      refs: normalized.refs,
      resolvedAt: now || null,
      digest,
      abilities: resolved,
    },
  };
}
