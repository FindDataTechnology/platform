// ── Pack-native toolkit spec (multiple toolkits per pack) ───────────────────
//
// A pack already carries `mcpServers` (its connection references) and `skills`.
// A `toolkits[]` entry is a NAMED, versioned view over a subset of the pack's
// own MCP references — a tool bundle that a role can bind as one unit:
//
//   "toolkits": [
//     { "id": "ops", "title": "运维工具包", "description": "…",
//       "mcpServers": [
//         { "registryName": "fd-memory", "allowTools": ["memory_query"] },
//         "fd-info"
//       ] }
//   ]
//
// Rules (one source, shared by publish gate, install gate and runtime):
//   · `toolkits` is optional; absent ⇒ byte-identical behavior for old packs.
//   · Each toolkit id is URL/name-safe (`[a-z0-9][a-z0-9._-]{0,63}`), unique.
//   · Every referenced server MUST already be declared in the pack's own
//     `mcpServers`; a toolkit only selects/narrows, it never introduces a new
//     connection (that would make declaration itself a credential injection).
//   · `allowTools` is narrowing-only against the pack reference's allowTools.
//   · Roles opt in through `agents[].resources.toolkits: ["ops", ...]`; the
//     effective tool face is the intersection of toolkit, role and pack limits.
//   · No URL/credential keys at any depth (same structural discipline as the
//     console/dashboard sections).

import { findForbiddenKey } from "./console-blocks-spec.js";

export const TOOLKIT_LIMITS = Object.freeze({
  maxToolkitsPerPack: 8,
  maxTitleChars: 80,
  maxDescriptionChars: 500,
  maxServersPerToolkit: 16,
});

export const TOOLKIT_ID_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/;
export const TOOLKIT_LEAF_RE = /^[A-Za-z0-9._-]{1,128}$/;
export const TOOLKIT_KEYS = Object.freeze(["id", "title", "description", "mcpServers"]);
export const TOOLKIT_SERVER_KEYS = Object.freeze(["registryName", "allowTools"]);

function isPlainObject(v) {
  return Boolean(v) && typeof v === "object" && !Array.isArray(v);
}

function fail(errors, error, entry, code) {
  errors.push({ error, ...(entry ? { entry } : {}), ...(code ? { code } : {}) });
}

function packServerMap(manifest) {
  const map = new Map();
  for (const entry of Array.isArray(manifest?.mcpServers) ? manifest.mcpServers : []) {
    if (isPlainObject(entry) && typeof entry.registryName === "string") {
      map.set(entry.registryName, entry);
    }
  }
  return map;
}

/**
 * Normalize one toolkit server entry (string or `{ registryName, allowTools? }`)
 * into `{ registryName, allowTools: string[] | null }`. Never validates
 * against the pack; pure shape conversion for read/runtime callers.
 */
export function normalizeToolkitServer(ref) {
  if (typeof ref === "string") return { registryName: ref, allowTools: null };
  if (!isPlainObject(ref) || typeof ref.registryName !== "string") return null;
  const allowTools = Array.isArray(ref.allowTools)
    ? ref.allowTools.filter((t) => typeof t === "string" && TOOLKIT_LEAF_RE.test(t))
    : null;
  return { registryName: ref.registryName, allowTools };
}

/** Normalize every valid toolkit entry in a manifest. Totality: invalid
 *  entries are skipped; validators are responsible for rejecting them earlier. */
export function normalizeToolkits(manifest) {
  const raw = manifest?.toolkits;
  if (!Array.isArray(raw)) return [];
  const out = [];
  for (const entry of raw) {
    if (!isPlainObject(entry)) continue;
    const id = typeof entry.id === "string" && TOOLKIT_ID_RE.test(entry.id) ? entry.id : null;
    if (!id) continue;
    const servers = [];
    for (const ref of Array.isArray(entry.mcpServers) ? entry.mcpServers : []) {
      if (typeof ref === "string") {
        if (ref.trim()) servers.push({ registryName: ref.trim(), allowTools: null });
        continue;
      }
      if (!isPlainObject(ref) || typeof ref.registryName !== "string") continue;
      const allowTools = Array.isArray(ref.allowTools)
        ? ref.allowTools.filter((t) => typeof t === "string" && TOOLKIT_LEAF_RE.test(t))
        : null;
      servers.push({ registryName: ref.registryName.trim(), allowTools });
    }
    out.push({
      id,
      title: typeof entry.title === "string" && entry.title.trim() ? entry.title.trim() : id,
      description: typeof entry.description === "string" ? entry.description : "",
      mcpServers: servers,
    });
  }
  return out;
}

export function findToolkit(manifest, id) {
  if (typeof id !== "string" || !id) return null;
  return normalizeToolkits(manifest).find((t) => t.id === id) ?? null;
}

/** Per-server effective tool allowlist for one toolkit: map server → array |
 *  null (null = full surface). Missing server references are skipped. */
export function toolkitMcpTools(manifest, toolkit) {
  const servers = packServerMap(manifest);
  const out = new Map();
  const tk = typeof toolkit === "string" ? findToolkit(manifest, toolkit) : toolkit;
  if (!tk || !Array.isArray(tk.mcpServers)) return out;
  for (const ref of tk.mcpServers) {
    const norm = normalizeToolkitServer(ref);
    if (!norm) continue;
    const packEntry = servers.get(norm.registryName);
    if (!packEntry) continue;
    const packList = Array.isArray(packEntry.allowTools) ? packEntry.allowTools : null;
    const tkList = norm.allowTools;
    const effective = tkList !== null
      ? (packList !== null ? tkList.filter((t) => packList.includes(t)) : tkList)
      : packList;
    if (!out.has(norm.registryName)) {
      out.set(norm.registryName, effective === null ? null : [...new Set(effective)]);
      continue;
    }
    const prev = out.get(norm.registryName);
    if (prev === null || effective === null) out.set(norm.registryName, null);
    else out.set(norm.registryName, [...new Set([...prev, ...effective])]);
  }
  return out;
}

/**
 * Validate a manifest `toolkits` array. `manifest` supplies the pack's own
 * MCP references and allowTools for the narrowing-only gate. Pure; returns []
 * when absent.
 */
export function validateToolkitsSection(toolkits, { manifest = {}, limits = TOOLKIT_LIMITS } = {}) {
  const errors = [];
  if (toolkits === undefined || toolkits === null) return errors;
  if (!Array.isArray(toolkits)) {
    return [{ error: "toolkits must be an array of named tool bundles", entry: "toolkits" }];
  }
  if (toolkits.length === 0) {
    return [{ error: "toolkits must declare at least one toolkit when present (omit the section for none)", entry: "toolkits" }];
  }
  if (toolkits.length > limits.maxToolkitsPerPack) {
    fail(errors, `toolkits accepts at most ${limits.maxToolkitsPerPack} entries`, "toolkits");
  }
  const servers = packServerMap(manifest);
  const seenIds = new Map();

  toolkits.forEach((entry, i) => {
    const at = `toolkits[${i}]`;
    if (!isPlainObject(entry)) {
      fail(errors, `${at} must be an object`, at);
      return;
    }
    for (const key of Object.keys(entry)) {
      if (!TOOLKIT_KEYS.includes(key)) {
        fail(errors, `${at} has unknown key '${key}' (only ${TOOLKIT_KEYS.join(", ")})`, at);
      }
    }
    const forbidden = findForbiddenKey(entry, at);
    if (forbidden) {
      fail(errors, `${at} must not carry a data-access key (found '${forbidden}')`, forbidden);
    }
    const id = typeof entry.id === "string" ? entry.id : "";
    if (!TOOLKIT_ID_RE.test(id)) {
      fail(errors, `${at}.id must match [a-z0-9][a-z0-9._-]{0,63}`, `${at}.id`);
    } else if (seenIds.has(id)) {
      fail(errors, `toolkit id '${id}' is declared twice (first at ${seenIds.get(id)})`, `${at}.id`, "toolkit_id_duplicate");
    } else {
      seenIds.set(id, at);
    }
    if (entry.title !== undefined) {
      if (typeof entry.title !== "string" || !entry.title.trim()) {
        fail(errors, `${at}.title must be a non-empty string when present`, `${at}.title`);
      } else if (entry.title.length > limits.maxTitleChars) {
        fail(errors, `${at}.title must be at most ${limits.maxTitleChars} characters`, `${at}.title`);
      }
    }
    if (entry.description !== undefined) {
      if (typeof entry.description !== "string") {
        fail(errors, `${at}.description must be a string when present`, `${at}.description`);
      } else if (entry.description.length > limits.maxDescriptionChars) {
        fail(errors, `${at}.description must be at most ${limits.maxDescriptionChars} characters`, `${at}.description`);
      }
    }
    if (!Array.isArray(entry.mcpServers) || entry.mcpServers.length === 0) {
      fail(errors, `${at}.mcpServers must be a non-empty array of MCP references declared by this pack`, `${at}.mcpServers`);
      return;
    }
    if (entry.mcpServers.length > limits.maxServersPerToolkit) {
      fail(errors, `${at}.mcpServers accepts at most ${limits.maxServersPerToolkit} entries`, `${at}.mcpServers`);
    }
    const seenServers = new Set();
    entry.mcpServers.forEach((ref, j) => {
      const sat = `${at}.mcpServers[${j}]`;
      let registryName;
      let allowTools = null;
      if (typeof ref === "string") {
        registryName = ref.trim();
      } else if (isPlainObject(ref)) {
        for (const key of Object.keys(ref)) {
          if (!TOOLKIT_SERVER_KEYS.includes(key)) {
            fail(errors, `${sat} has unknown key '${key}' (only ${TOOLKIT_SERVER_KEYS.join(", ")})`, sat);
          }
        }
        if (typeof ref.registryName !== "string" || !ref.registryName.trim()) {
          fail(errors, `${sat}.registryName must be a non-empty string`, `${sat}.registryName`);
          return;
        }
        registryName = ref.registryName.trim();
        if (ref.allowTools !== undefined) {
          if (!Array.isArray(ref.allowTools) || ref.allowTools.some((t) => typeof t !== "string" || !TOOLKIT_LEAF_RE.test(t))) {
            fail(errors, `${sat}.allowTools must be an array of tool leaf names matching [A-Za-z0-9._-], 1-128 chars`, `${sat}.allowTools`);
            return;
          }
          allowTools = ref.allowTools;
        }
      } else {
        fail(errors, `${sat} must be a registryName string or { registryName, allowTools? }`, sat);
        return;
      }
      if (!registryName) {
        fail(errors, `${sat} must name a registryName declared in this pack's mcpServers`, sat);
        return;
      }
      const packEntry = servers.get(registryName);
      if (!packEntry) {
        fail(errors, `${sat} references '${registryName}', which the pack itself does not declare in mcpServers`, sat);
        return;
      }
      if (seenServers.has(registryName)) {
        fail(errors, `${at}.mcpServers declares '${registryName}' twice`, sat, "toolkit_server_duplicate");
        return;
      }
      seenServers.add(registryName);
      if (allowTools !== null) {
        const packList = Array.isArray(packEntry.allowTools) ? packEntry.allowTools : null;
        const seenTools = new Set();
        allowTools.forEach((tool) => {
          if (seenTools.has(tool)) {
            fail(errors, `${sat}.allowTools declares '${tool}' twice`, `${sat}.allowTools`);
          } else if (packList !== null && !packList.includes(tool)) {
            fail(errors, `${sat}.allowTools declares '${tool}', outside the pack reference's allowTools (toolkits may only narrow)`, `${sat}.allowTools`);
          } else {
            seenTools.add(tool);
          }
        });
      }
    });
  });
  return errors;
}
