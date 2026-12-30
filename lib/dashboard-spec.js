// ── Dashboard render contract（看板渲染契约）─────────────────────────────────
//
// A board entry in `/api/dashboards` has exactly two ways to exist:
//
//   renderMode: "spec"  → the entry carries a validated surface spec; any host
//                         (FACET, 壹座, a pack preview) renders it with
//                         `<Surface>` and never needs board-specific code.
//   renderMode: "href"  → a hand-written page. Legal only as *legacy*: the entry
//                         is marked `legacy: true`, `specDigest: null`, and the
//                         gate lists it until it is migrated.
//
// The digest is the same FNV-1a `specDigest` the renderer uses, so "the board on
// screen is the spec in the declaration" is checkable instead of asserted.
// An invalid spec never degrades into a half-drawn board: it comes back with
// `specErrors` and `renderMode: "href"`, and the gate fails on it.

import { specDigest, surfaceAbilities, validateSurfaceSpec } from "../packages/facet-components/src/surface/spec.mjs";
import {
  WORKBENCH_SPEC_SCHEMA,
  validateWorkbenchSpec,
  workbenchAbilities,
  workbenchSpecDigest,
} from "../packages/facet-components/src/workbench/spec.mjs";

// "spec"      → surface/1（<Surface>）
// "workbench" → workbench-spec/1（<Workbench>，看板迁移的目标格式）
// "href"      → 手写页（legacy：specDigest:null）
export const RENDER_MODES = Object.freeze(["spec", "workbench", "href"]);

/** Fields every catalog entry must carry, whatever its source. */
export function specFields(declaration, { abilities } = {}) {
  const spec = declaration && typeof declaration.spec === "object" && declaration.spec ? declaration.spec : null;
  if (!spec) {
    return {
      spec: null,
      specDigest: null,
      specErrors: [],
      surfaceAbilities: [],
      renderMode: "href",
      legacy: declaration?.legacy === true || declaration?.legacy === undefined,
    };
  }
  const workbench = spec.schema === WORKBENCH_SPEC_SCHEMA;
  const result = workbench
    ? validateWorkbenchSpec(spec, abilities ? { abilities } : {})
    : validateSurfaceSpec(spec, abilities ? { abilities } : {});
  if (!result.ok) {
    return {
      spec: null,
      specDigest: null,
      specErrors: result.errors,
      surfaceAbilities: [],
      renderMode: "href",
      legacy: false,
    };
  }
  return workbench
    ? {
        spec,
        specDigest: workbenchSpecDigest(spec),
        specErrors: [],
        surfaceAbilities: workbenchAbilities(spec),
        renderMode: "workbench",
        specFormat: WORKBENCH_SPEC_SCHEMA,
        legacy: false,
      }
    : {
        spec,
        specDigest: specDigest(spec),
        specErrors: [],
        surfaceAbilities: surfaceAbilities(spec),
        renderMode: "spec",
        legacy: false,
      };
}

/** Counts + the legacy list, for the gate's honest baseline line. */
export function dashboardSpecReport(entries) {
  const list = Array.isArray(entries) ? entries : [];
  const spec = list.filter((entry) => entry?.renderMode === "spec" || entry?.renderMode === "workbench");
  const href = list.filter((entry) => entry?.renderMode !== "spec" && entry?.renderMode !== "workbench");
  return {
    total: list.length,
    spec: spec.length,
    workbench: list.filter((entry) => entry?.renderMode === "workbench").length,
    surface: list.filter((entry) => entry?.renderMode === "spec").length,
    href: href.length,
    invalid: list.filter((entry) => Array.isArray(entry?.specErrors) && entry.specErrors.length > 0).length,
    legacyKeys: href.filter((entry) => entry?.legacy !== false).map((entry) => entry.key ?? entry.id),
    digests: spec.map((entry) => ({ key: entry.key, digest: entry.specDigest })),
  };
}
