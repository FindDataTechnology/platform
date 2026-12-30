/**
 * Surface spec — the declarative shape a surface is rendered from.
 *
 * A surface (workbench / dashboard / entry / detail) is data, not a page: the same
 * spec renders in 壹座, FACET and any embedded host through one renderer. This
 * module is the contract half — pure, no React, no DOM, testable in a bare checkout.
 *
 * Two rules are enforced here rather than documented and hoped for:
 *
 *   1. every data widget must name the ability + op that feeds it (`source`), so a
 *      dashboard can never be an orphan page of hand-written queries;
 *   2. when the caller passes the ability catalog, a spec that binds to an ability
 *      which is not registered fails at render — not months later in an audit.
 */

export const SURFACE_KINDS = ["workbench", "dashboard", "entry", "detail"];
export const WIDGET_KINDS = ["chart", "table", "text"];
/** Widget kinds that must declare where their data comes from. */
const DATA_WIDGET_KINDS = ["chart", "table"];

export class SurfaceSpecError extends Error {
  constructor(code, message, path) {
    super(message);
    this.name = "SurfaceSpecError";
    this.code = code;
    this.path = path ?? null;
  }
}

const fail = (errors, code, path, message) => errors.push({ code, path, message });

const isObject = (value) => Boolean(value) && typeof value === "object" && !Array.isArray(value);
const nonEmpty = (value) => typeof value === "string" && value.trim().length > 0;

/**
 * Validate a spec. Returns every problem at once (a surface with three broken
 * widgets should report three, not one per reload).
 *
 * @param {unknown} spec
 * @param {{ abilities?: readonly string[] }} [options]
 * @returns {{ ok: boolean, errors: Array<{code: string, path: string, message: string}> }}
 */
export function validateSurfaceSpec(spec, options = {}) {
  const errors = [];
  if (!isObject(spec)) {
    fail(errors, "SPEC_NOT_OBJECT", "", "surface spec must be an object");
    return { ok: false, errors };
  }

  if (!nonEmpty(spec.id)) fail(errors, "SPEC_FIELD_MISSING", "id", "spec.id is required (stable surface id)");
  if (!nonEmpty(spec.title)) fail(errors, "SPEC_FIELD_MISSING", "title", "spec.title is required");
  if (!SURFACE_KINDS.includes(spec.kind)) {
    fail(errors, "SURFACE_KIND_UNKNOWN", "kind", `kind must be one of ${SURFACE_KINDS.join(", ")}`);
  }

  if (spec.kpis !== undefined && !Array.isArray(spec.kpis)) {
    fail(errors, "SPEC_FIELD_INVALID", "kpis", "kpis must be an array");
  }
  const abilities = Array.isArray(options.abilities) ? new Set(options.abilities) : null;

  const seen = new Set();
  const widgets = Array.isArray(spec.widgets) ? spec.widgets : [];
  if (spec.widgets !== undefined && !Array.isArray(spec.widgets)) {
    fail(errors, "SPEC_FIELD_INVALID", "widgets", "widgets must be an array");
  }
  widgets.forEach((widget, index) => {
    const path = `widgets[${index}]`;
    if (!isObject(widget)) {
      fail(errors, "WIDGET_NOT_OBJECT", path, "widget must be an object");
      return;
    }
    if (!nonEmpty(widget.id)) fail(errors, "SPEC_FIELD_MISSING", `${path}.id`, "widget.id is required");
    else if (seen.has(widget.id)) fail(errors, "WIDGET_ID_DUPLICATE", `${path}.id`, `duplicate widget id "${widget.id}"`);
    else seen.add(widget.id);

    if (!WIDGET_KINDS.includes(widget.kind)) {
      fail(errors, "WIDGET_KIND_UNKNOWN", `${path}.kind`, `kind must be one of ${WIDGET_KINDS.join(", ")}`);
      return;
    }

    if (DATA_WIDGET_KINDS.includes(widget.kind)) {
      if (!isObject(widget.source) || !nonEmpty(widget.source.ability) || !nonEmpty(widget.source.op)) {
        fail(
          errors,
          "WIDGET_NO_ABILITY",
          `${path}.source`,
          `${widget.kind} widget must declare source.ability + source.op — a surface is an ability outlet, not a page`
        );
      } else if (abilities && !abilities.has(widget.source.ability)) {
        fail(
          errors,
          "ABILITY_NOT_IN_CATALOG",
          `${path}.source.ability`,
          `ability "${widget.source.ability}" is not in the catalog — bind the widget to a registered ability`
        );
      }
    }

    if (widget.kind === "chart" && !isObject(widget.chart)) {
      fail(errors, "SPEC_FIELD_MISSING", `${path}.chart`, "chart widget needs a chart payload (type + data)");
    }
    if (widget.kind === "table") {
      if (!Array.isArray(widget.columns) || widget.columns.length === 0) {
        fail(errors, "COLUMNS_MISSING", `${path}.columns`, "table widget needs at least one column");
      }
      if (!Array.isArray(widget.rows)) {
        fail(errors, "SPEC_FIELD_MISSING", `${path}.rows`, "table widget needs rows (an array, possibly empty)");
      }
      if (!nonEmpty(widget.rowKey)) {
        fail(errors, "SPEC_FIELD_MISSING", `${path}.rowKey`, "table widget needs rowKey (field name)");
      }
    }
    if (widget.kind === "text" && !nonEmpty(widget.text)) {
      fail(errors, "SPEC_FIELD_MISSING", `${path}.text`, "text widget needs text");
    }
  });

  return { ok: errors.length === 0, errors };
}

/** Same validation, but throws on the first problem — for the renderer's fast path. */
export function normalizeSurfaceSpec(spec, options = {}) {
  const result = validateSurfaceSpec(spec, options);
  if (!result.ok) {
    const [first] = result.errors;
    throw new SurfaceSpecError(first.code, `${first.path}: ${first.message}`.replace(/^: /, ""), first.path);
  }
  return spec;
}

/** Deterministic JSON — key order is part of the digest contract. */
function stableStringify(value) {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  if (value && typeof value === "object") {
    const keys = Object.keys(value).sort();
    return `{${keys.map((key) => `${JSON.stringify(key)}:${stableStringify(value[key])}`).join(",")}}`;
  }
  return JSON.stringify(value ?? null);
}

/** FNV-1a over the stable JSON: same spec → same digest, any key order. */
export function specDigest(spec) {
  const text = stableStringify(spec);
  let hash = 0x811c9dc5;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return `spec_${hash.toString(16).padStart(8, "0")}`;
}

/** Every ability a surface touches — what an authorization check reads. */
export function surfaceAbilities(spec) {
  const abilities = new Set();
  for (const action of spec?.actions ?? []) {
    if (nonEmpty(action?.ability)) abilities.add(action.ability);
  }
  for (const widget of spec?.widgets ?? []) {
    const ability = widget?.source?.ability;
    if (nonEmpty(ability)) abilities.add(ability);
  }
  return [...abilities].sort();
}

/** Widgets flattened to DashboardGrid's `DashboardWidget` shape (layout + state only). */
export function surfaceWidgets(spec) {
  return (spec?.widgets ?? []).map((widget) => ({
    id: widget.id,
    /* A prose widget is a note, not a titled panel: falling back to the id printed
       "note" as a header over the paragraph. Charts and tables keep the id fallback so
       an untitled panel still says what it is. */
    title: widget.title ?? (widget.kind === "text" ? undefined : widget.id),
    colSpan: widget.span?.col ?? (widget.kind === "text" ? 1 : 2),
    rowSpan: widget.span?.row,
    minHeight: widget.span?.minHeight,
    testId: `surface-widget-${widget.id}`,
  }));
}
