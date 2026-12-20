// ── Surface spec (openspec: flexible-surface-composition) ───────────────────
//
// A surface is a VIEW over items: { id, audience, items[], layout[], mutability,
// authored_by, version }. It is not a pack publish-time property — items may
// come from several packs. The validator is pure and free of express/DB/server
// imports so the gateway can load it (same posture as console-blocks-spec.js).
//
// Declaration is exposure, not configuration: the forbidden-key walk is the
// SAME one console uses, so a surface cannot smuggle a URL/query/credential in
// through a layout param even though it lives in a different object.

import { CONSOLE_BLOCK_IDS, findForbiddenKey, validateConsoleSection } from "./console-blocks-spec.js";
import { MUTABILITY } from "./capability-layer.js";
import { derivePillars } from "./pack-pillars.js";

export const SURFACE_AUDIENCES = Object.freeze(["human", "ai"]);
export const SURFACE_AUTHORS = Object.freeze(["ai", "human"]);
export const SURFACE_MUTABILITY = MUTABILITY;

// item_refs are federated ids until object-lens-foundation lands; a surface
// MUST NOT invent a second address space, so the accepted shapes are a plain
// federated id string or { id, kind?, source? } with the same id shape.
const REF_RE = /^[A-Za-z0-9][A-Za-z0-9._:\/-]{0,199}$/;

const isObj = (v) => Boolean(v) && typeof v === "object" && !Array.isArray(v);

function validateItemRef(ref, at, errors) {
  if (typeof ref === "string") {
    if (!REF_RE.test(ref)) errors.push({ error: "item ref must be a non-empty federated id", entry: at });
    return;
  }
  if (!isObj(ref)) {
    errors.push({ error: "item ref must be a federated id string or { id, kind?, source? }", entry: at });
    return;
  }
  for (const key of Object.keys(ref)) {
    if (!["id", "kind", "source"].includes(key)) {
      errors.push({ error: `item ref has unknown key '${key}' (only id, kind, source)`, entry: `${at}.${key}` });
    }
  }
  if (typeof ref.id !== "string" || !REF_RE.test(ref.id)) {
    errors.push({ error: "item ref.id must be a non-empty federated id", entry: `${at}.id` });
  }
  for (const key of ["kind", "source"]) {
    if (ref[key] !== undefined && (typeof ref[key] !== "string" || !ref[key].trim())) {
      errors.push({ error: `item ref.${key} must be a non-empty string when present`, entry: `${at}.${key}` });
    }
  }
}

/**
 * Validate a surface spec. Pure; errors use the manifest-validator shape
 * ({ error, entry }) so callers can concat them directly.
 */
export function validateSurfaceSpec(spec) {
  const errors = [];
  if (!isObj(spec)) return [{ error: "surface must be an object", entry: "surface" }];
  const known = ["id", "audience", "items", "layout", "mutability", "authored_by", "version"];
  for (const key of Object.keys(spec)) {
    if (!known.includes(key)) errors.push({ error: `surface has unknown key '${key}' (only ${known.join(", ")})`, entry: `surface.${key}` });
  }
  const forbidden = findForbiddenKey(spec, "surface");
  if (forbidden) errors.push({ error: `surface must not carry a data-access key (found '${forbidden}')`, entry: forbidden });

  if (typeof spec.id !== "string" || !REF_RE.test(spec.id)) {
    errors.push({ error: "surface.id must be a non-empty stable id", entry: "surface.id" });
  }
  if (!SURFACE_AUDIENCES.includes(spec.audience)) {
    errors.push({ error: `audience must be one of ${SURFACE_AUDIENCES.join(" / ")}`, entry: "surface.audience" });
  }
  if (!SURFACE_AUTHORS.includes(spec.authored_by)) {
    errors.push({ error: `authored_by must be one of ${SURFACE_AUTHORS.join(" / ")}`, entry: "surface.authored_by" });
  }
  if (!MUTABILITY.includes(spec.mutability)) {
    errors.push({ error: `mutability must be one of ${MUTABILITY.join(" / ")}`, entry: "surface.mutability" });
  }
  if (!Number.isInteger(spec.version) || spec.version < 1) {
    errors.push({ error: "version must be a positive integer", entry: "surface.version" });
  }
  if (!Array.isArray(spec.items)) {
    errors.push({ error: "surface.items must be an array", entry: "surface.items" });
  } else {
    spec.items.forEach((ref, i) => { validateItemRef(ref, `surface.items[${i}]`, errors); });
  }
  if (!Array.isArray(spec.layout) || spec.layout.length === 0) {
    errors.push({ error: "surface.layout must be a non-empty array", entry: "surface.layout" });
  } else {
    spec.layout.forEach((entry, i) => {
      const at = `surface.layout[${i}]`;
      if (!isObj(entry)) {
        errors.push({ error: "layout entry must be an object", entry: at });
        return;
      }
      for (const key of Object.keys(entry)) {
        if (!["block", "params", "surfaces"].includes(key)) {
          errors.push({ error: `layout entry has unknown key '${key}' (only block, params, surfaces)`, entry: `${at}.${key}` });
        }
      }
      if (typeof entry.block !== "string" || !CONSOLE_BLOCK_IDS.includes(entry.block)) {
        errors.push({
          error: `block '${entry.block}' is not a registered console block (registered: ${CONSOLE_BLOCK_IDS.join(", ")})`,
          entry: `${at}.block`,
        });
      }
      if (entry.params !== undefined) {
        if (!isObj(entry.params)) {
          errors.push({ error: "params must be an object when present", entry: `${at}.params` });
        } else {
          // Reuse the console validator's param whitelist — one source of truth
          // for which block accepts which params.
          for (const e of validateConsoleSection({ blocks: [{ block: entry.block, params: entry.params }] })) {
            if (/data-access key/.test(e.error)) continue; // global walk above already reports it
            errors.push({ error: e.error, entry: e.entry.replace(/^console\.blocks\[0\]/, at) });
          }
        }
      }
      if (entry.surfaces !== undefined && (!Array.isArray(entry.surfaces) || entry.surfaces.some((s) => !["platform", "share"].includes(s)))) {
        errors.push({ error: "surfaces must be a subset of platform / share", entry: `${at}.surfaces` });
      }
    });
  }
  return errors;
}

/** Throwing form for the candidate store boundary. */
export function assertSurfaceSpec(spec) {
  const errors = validateSurfaceSpec(spec);
  if (errors.length) {
    const err = new Error(errors[0].error);
    err.errors = errors;
    throw err;
  }
  return spec;
}

/**
 * Read face: the effective view over a manifest's default surface spec and an
 * optional accepted override. No override ⇒ the deriveDashboard output rides
 * through unchanged (byte-identical to before this change).
 */
export function resolveEffectiveSurface(manifest, override = null) {
  const dashboard = derivePillars(manifest).dashboard;
  if (!override) return { state: "default", source: "console", dashboard, surface: null };
  return { state: "overridden", source: "surface", dashboard, surface: override };
}
