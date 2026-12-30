/**
 * workbench-spec/1 — the declarative shape a workbench or dashboard is rendered from.
 *
 * A board is data, not a page. `<Workbench>` maps the spec onto `DashboardGrid`, every
 * data widget names the ability + op that feeds it, actions carry their gate, and inline
 * rendering fields are rejected outright. This module is the pure contract half: no
 * React, no DOM — the CLI (`packages/ds`), the renderer and the pack gate all read it.
 *
 * Error codes are stable API: `WIDGET_ABILITY_REQUIRED`, `SPEC_INLINE_RENDER_FORBIDDEN`,
 * `SOURCE_NOT_DECLARED`, `SURFACE_FIELD_NOT_ALLOWED`, plus the field-level ones below.
 */

export const WORKBENCH_SPEC_SCHEMA = "workbench-spec/1";
export const WORKBENCH_SURFACES = ["dashboard", "workbench"];

/** Widget types with a built-in renderer in `<Workbench>` (KPI / chart / table / prose). */
export const WORKBENCH_CORE_WIDGET_TYPES = ["metric", "chart", "table", "text"];
/** Widget types that come from the provider registry (`src/spec/registry.ts`). */
export const WORKBENCH_PROVIDER_WIDGET_TYPES = ["timeline", "status-grid", "log-viewer", "graph", "action-form", "iframe"];
export const WORKBENCH_WIDGET_TYPES = [...WORKBENCH_CORE_WIDGET_TYPES, ...WORKBENCH_PROVIDER_WIDGET_TYPES];

/** The same five gates the ability interface declares (bind-ability-to-dashboard). */
export const WORKBENCH_GATES = ["dashboard.read", "dashboard.run", "dashboard.update_self", "dashboard.publish", "dashboard.evaluate"];

const INLINE_RENDER_KEYS = new Set(["render", "html", "script", "innerHTML", "dangerouslySetInnerHTML"]);
/** Widget types / spec fields that only make sense on the `workbench` surface. */
const WORKBENCH_ONLY = { field: "actions", widgetType: "action-form" };

const isObject = (value) => Boolean(value) && typeof value === "object" && !Array.isArray(value);
const nonEmpty = (value) => typeof value === "string" && value.trim().length > 0;

/** Every string inside `spec.sources` — what an iframe url is checked against. */
export function declaredSourceUrls(spec) {
  const urls = new Set();
  const walk = (value) => {
    if (typeof value === "string") urls.add(value.trim());
    else if (Array.isArray(value)) value.forEach(walk);
    else if (isObject(value)) Object.values(value).forEach(walk);
  };
  walk(spec?.sources);
  return urls;
}

/** Every inline-render key found anywhere below `value`, as dotted paths. */
function findInlineRender(value, path, hits) {
  if (Array.isArray(value)) {
    value.forEach((item, index) => {
      findInlineRender(item, `${path}[${index}]`, hits);
    });
    return hits;
  }
  if (!isObject(value)) return hits;
  for (const [key, child] of Object.entries(value)) {
    const childPath = path ? `${path}.${key}` : key;
    if (INLINE_RENDER_KEYS.has(key)) hits.push({ path: childPath, key });
    findInlineRender(child, childPath, hits);
  }
  return hits;
}

/** Groups in declaration order; a flat `widgets` list is treated as one unnamed group. */
export function workbenchGroups(spec) {
  if (Array.isArray(spec?.groups)) {
    return spec.groups.map((group, index) => ({
      id: nonEmpty(group?.id) ? group.id : `group-${index + 1}`,
      title: group?.title,
      widgets: Array.isArray(group?.widgets) ? group.widgets : [],
    }));
  }
  if (Array.isArray(spec?.widgets)) return [{ id: "main", title: spec.title, widgets: spec.widgets }];
  return [];
}

/**
 * Validate a spec. Returns every problem at once.
 *
 * `options.abilities` (optional): registered ability ids — when given, a widget
 * bound to an unregistered ability is reported as `ABILITY_NOT_IN_CATALOG`.
 * Unknown widget *types* are a warning, not an error: `<Workbench>` renders an
 * `unsupported` placeholder and reports it rather than hiding the widget.
 */
export function validateWorkbenchSpec(spec, options = {}) {
  const errors = [];
  const warnings = [];
  const fail = (code, path, message) => errors.push({ code, path, message });
  const warn = (code, path, message) => warnings.push({ code, path, message });

  if (!isObject(spec)) {
    fail("SPEC_NOT_OBJECT", "", "workbench spec must be an object");
    return { ok: false, errors, warnings };
  }

  if (spec.schema !== WORKBENCH_SPEC_SCHEMA) {
    fail("SPEC_SCHEMA_UNKNOWN", "schema", `schema must be "${WORKBENCH_SPEC_SCHEMA}"`);
  }
  if (!nonEmpty(spec.id)) fail("SPEC_FIELD_MISSING", "id", "spec.id is required");
  if (!nonEmpty(spec.title)) fail("SPEC_FIELD_MISSING", "title", "spec.title is required");
  const surface = nonEmpty(spec.surface) ? spec.surface : "dashboard";
  if (!WORKBENCH_SURFACES.includes(surface)) {
    fail("SURFACE_UNKNOWN", "surface", `surface must be one of ${WORKBENCH_SURFACES.join(", ")}`);
  }
  if (spec.groups !== undefined && !Array.isArray(spec.groups)) {
    fail("SPEC_FIELD_INVALID", "groups", "groups must be an array");
  }
  if (spec.sources !== undefined && !isObject(spec.sources)) {
    fail("SPEC_FIELD_INVALID", "sources", "sources must be an object");
  }

  // No inline rendering anywhere — a special render is a registered provider, not markup.
  for (const hit of findInlineRender(spec, "", [])) {
    fail("SPEC_INLINE_RENDER_FORBIDDEN", hit.path, `inline render field "${hit.key}" is forbidden (register a provider instead)`);
  }

  // Surface profile: fields / widget types owned by the workbench surface are rejected on dashboards.
  if (surface === "dashboard") {
    if (Array.isArray(spec.actions) && spec.actions.length > 0) {
      fail("SURFACE_FIELD_NOT_ALLOWED", "actions", `field "${WORKBENCH_ONLY.field}" belongs to surface "workbench", not "dashboard"`);
    }
  }

  const abilities = Array.isArray(options.abilities) ? new Set(options.abilities) : null;
  const declaredUrls = declaredSourceUrls(spec);
  const seen = new Set();
  const groups = workbenchGroups(spec);
  if (groups.length === 0) fail("SPEC_FIELD_MISSING", "groups", "spec needs groups[] (or widgets[])");

  groups.forEach((group, groupIndex) => {
    const base = Array.isArray(spec.groups) ? `groups[${groupIndex}]` : "widgets";
    if (Array.isArray(spec.groups) && !nonEmpty(group?.title) && !nonEmpty(group?.id)) {
      fail("SPEC_FIELD_MISSING", `${base}.id`, "group needs an id or a title");
    }
    if (Array.isArray(spec.groups) && group && group.widgets !== undefined && !Array.isArray(group.widgets)) {
      fail("SPEC_FIELD_INVALID", `${base}.widgets`, "group.widgets must be an array");
      return;
    }
    group.widgets.forEach((widget, widgetIndex) => {
      const path = `${base}.widgets[${widgetIndex}]`;
      if (!isObject(widget)) {
        fail("WIDGET_NOT_OBJECT", path, "widget must be an object");
        return;
      }
      if (!nonEmpty(widget.id)) fail("SPEC_FIELD_MISSING", `${path}.id`, "widget.id is required");
      else if (seen.has(widget.id)) fail("WIDGET_ID_DUPLICATE", `${path}.id`, `duplicate widget id "${widget.id}"`);
      else seen.add(widget.id);

      if (!nonEmpty(widget.type)) {
        fail("SPEC_FIELD_MISSING", `${path}.type`, "widget.type is required");
        return;
      }
      if (!WORKBENCH_WIDGET_TYPES.includes(widget.type)) {
        warn("WIDGET_TYPE_UNKNOWN", `${path}.type`, `widget type "${widget.type}" has no provider — it will render as unsupported`);
      }
      if (surface === "dashboard" && widget.type === WORKBENCH_ONLY.widgetType) {
        fail(
          "SURFACE_FIELD_NOT_ALLOWED",
          `${path}.type`,
          `widget type "${widget.type}" belongs to surface "workbench", not "dashboard"`
        );
      }

      const isStatic = widget.static === true;
      if (!isStatic) {
        if (!nonEmpty(widget.ability)) {
          fail("WIDGET_ABILITY_REQUIRED", `${path}.ability`, `widget "${widget.id}" must declare ability (or static: true)`);
        } else if (abilities && !abilities.has(widget.ability)) {
          fail("ABILITY_NOT_IN_CATALOG", `${path}.ability`, `ability "${widget.ability}" is not in the catalog`);
        }
        if (!nonEmpty(widget.op)) {
          fail("WIDGET_ABILITY_REQUIRED", `${path}.op`, `widget "${widget.id}" must declare op (the operation it reads)`);
        }
      }
      if (widget.gate !== undefined && !WORKBENCH_GATES.includes(widget.gate)) {
        fail("WIDGET_GATE_UNKNOWN", `${path}.gate`, `gate must be one of ${WORKBENCH_GATES.join(", ")}`);
      }

      if (widget.type === "iframe") {
        const url = nonEmpty(widget.url) ? widget.url.trim() : "";
        if (!url || !declaredUrls.has(url)) {
          fail(
            "SOURCE_NOT_DECLARED",
            `${path}.url`,
            `iframe url "${url || "(missing)"}" is not declared in spec.sources — declare it before embedding`
          );
        }
      }
    });
  });

  const actions = Array.isArray(spec.actions) ? spec.actions : [];
  if (spec.actions !== undefined && !Array.isArray(spec.actions)) {
    fail("SPEC_FIELD_INVALID", "actions", "actions must be an array");
  }
  actions.forEach((action, index) => {
    const path = `actions[${index}]`;
    if (!isObject(action)) {
      fail("ACTION_NOT_OBJECT", path, "action must be an object");
      return;
    }
    if (!nonEmpty(action.id)) fail("SPEC_FIELD_MISSING", `${path}.id`, "action.id is required");
    if (!nonEmpty(action.ability)) fail("ACTION_FIELD_MISSING", `${path}.ability`, "action.ability is required");
    else if (abilities && !abilities.has(action.ability)) {
      fail("ABILITY_NOT_IN_CATALOG", `${path}.ability`, `ability "${action.ability}" is not in the catalog`);
    }
    if (!nonEmpty(action.op)) fail("ACTION_FIELD_MISSING", `${path}.op`, "action.op is required");
    if (!nonEmpty(action.gate)) fail("ACTION_GATE_REQUIRED", `${path}.gate`, `action "${action.id ?? index}" must declare gate`);
    else if (!WORKBENCH_GATES.includes(action.gate)) {
      fail("ACTION_GATE_UNKNOWN", `${path}.gate`, `gate must be one of ${WORKBENCH_GATES.join(", ")}`);
    }
  });

  return { ok: errors.length === 0, errors, warnings };
}

export class WorkbenchSpecError extends Error {
  constructor(code, message, path) {
    super(message);
    this.name = "WorkbenchSpecError";
    this.code = code;
    this.path = path ?? null;
  }
}

/** Same validation, throws on the first error — the renderer's fast path. */
export function normalizeWorkbenchSpec(spec, options = {}) {
  const result = validateWorkbenchSpec(spec, options);
  if (!result.ok) {
    const [first] = result.errors;
    throw new WorkbenchSpecError(first.code, `${first.path}: ${first.message}`.replace(/^: /, ""), first.path);
  }
  return spec;
}

/** FNV-1a over key-sorted JSON — same spec, same digest, any key order. */
export function workbenchSpecDigest(spec) {
  const stable = (value) => {
    if (Array.isArray(value)) return `[${value.map(stable).join(",")}]`;
    if (value && typeof value === "object") {
      const keys = Object.keys(value).sort();
      return `{${keys.map((key) => `${JSON.stringify(key)}:${stable(value[key])}`).join(",")}}`;
    }
    return JSON.stringify(value ?? null);
  };
  const text = stable(spec);
  let hash = 0x811c9dc5;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return `wspec_${hash.toString(16).padStart(8, "0")}`;
}

/** Flattened widgets with their group, in declaration order. */
export function workbenchWidgets(spec) {
  const out = [];
  for (const group of workbenchGroups(spec)) {
    for (const widget of group.widgets) {
      if (!isObject(widget) || !nonEmpty(widget.id)) continue;
      out.push({
        id: widget.id,
        type: typeof widget.type === "string" ? widget.type : "unknown",
        title: widget.title,
        ability: nonEmpty(widget.ability) ? widget.ability : null,
        op: nonEmpty(widget.op) ? widget.op : null,
        gate: nonEmpty(widget.gate) ? widget.gate : null,
        static: widget.static === true,
        group: group.id,
        span: isObject(widget.span) ? widget.span : {},
        raw: widget,
      });
    }
  }
  return out;
}

/** Every ability the spec touches (widgets + actions), sorted. */
export function workbenchAbilities(spec) {
  const found = new Set();
  for (const widget of workbenchWidgets(spec)) {
    if (widget.ability) found.add(widget.ability);
  }
  for (const action of Array.isArray(spec?.actions) ? spec.actions : []) {
    if (nonEmpty(action?.ability)) found.add(action.ability);
  }
  return [...found].sort();
}

/**
 * Binding state of one widget against the host's ability catalog:
 * `"static"` (no ability needed), `"wired"`, or `"unwired"` (the host lacks the ability).
 * Absent catalog ⇒ wired (the host chose not to narrow).
 */
export function widgetBindingState(widget, abilities) {
  if (!isObject(widget)) return "unwired";
  if (widget.static === true) return "static";
  if (!nonEmpty(widget.ability)) return "unwired";
  if (!Array.isArray(abilities)) return "wired";
  return abilities.includes(widget.ability) ? "wired" : "unwired";
}
