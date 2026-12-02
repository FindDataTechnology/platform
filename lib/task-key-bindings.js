// ── Task key bindings: the execution plane's half of harness-key-bindings ────
//
// (openspec: unify-harness-capability-domain, spec harness-key-bindings)
//
// facet (facet/cli/key-bindings.mjs) owns the customer-facing store; this is
// the resolution the PLATFORM runs at turn time. Resolution order is
// task-specific → harness default → deployment default, then "none". A missing
// level degrades; a DECLARED level that cannot resolve is a structured failure
// — never a silent substitution with another key.
//
// The binding shape is the facet store's: { harness, task|null, key?, keyRef?,
// model? }. `keyRef` is a secret reference resolved by the caller's store; the
// raw key NEVER appears in a returned error or in the public projection.

import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";

export const TASK_BINDING_ERRORS = Object.freeze({
  UNRESOLVED: "task_binding_unresolved",
  KEY_REF: "task_key_ref_unresolved",
  INCOMPLETE: "task_binding_incomplete",
});

/** Same store path facet writes, so one binding serves CLI and platform. */
export function taskBindingsPath() {
  if (process.env.FACET_BINDINGS_PATH) return process.env.FACET_BINDINGS_PATH;
  const root = process.env.FACET_HOME || homedir();
  return path.join(root, ".facet", "key-bindings.json");
}

/** Load the shared binding list. Any read/parse failure = no bindings (never throws). */
export function loadTaskBindings({ file = taskBindingsPath() } = {}) {
  try {
    const doc = JSON.parse(readFileSync(file, "utf8"));
    return Array.isArray(doc?.bindings) ? doc.bindings : [];
  } catch {
    return [];
  }
}

export function maskBindingKey(key) {
  const s = String(key ?? "");
  if (s.length <= 8) return "sk-…";
  return `${s.slice(0, 4)}…${s.slice(-4)}`;
}

/** Safe projection for logs/events/turn detail: never the raw key. */
export function publicTaskBinding(binding) {
  if (!binding) return null;
  return {
    harness: binding.harness ?? null,
    task: binding.task ?? null,
    source: binding.source ?? null,
    model: binding.model ?? null,
    keyRef: binding.keyRef ?? null,
    maskedKey: binding.key ? maskBindingKey(binding.key) : null,
  };
}

function failure(code, { harness = null, task = null, source = null, detail = null } = {}) {
  const where = `harness=${harness ?? "(none)"} task=${task ?? "(none)"}`;
  return {
    ok: false,
    error: {
      code,
      harness,
      task,
      source,
      message: `${code}: ${where}${detail ? ` (${detail})` : ""}`,
    },
  };
}

function resolveEntry(entry, { source, harness, task, resolveRef }) {
  const key = typeof entry.key === "string" && entry.key ? entry.key : null;
  const keyRef = typeof entry.keyRef === "string" && entry.keyRef ? entry.keyRef : null;
  const model = typeof entry.model === "string" && entry.model ? entry.model : null;
  // A declared binding must carry at least one usable dimension. An empty
  // declaration is a configuration error, not "fall through".
  if (!key && !keyRef && !model) {
    return failure(TASK_BINDING_ERRORS.INCOMPLETE, { harness, task, source });
  }
  let resolvedKey = key;
  if (!resolvedKey && keyRef && typeof resolveRef === "function") {
    let value;
    try {
      value = resolveRef(keyRef);
    } catch {
      return failure(TASK_BINDING_ERRORS.KEY_REF, { harness, task, source, detail: `keyRef '${keyRef}'` });
    }
    if (value == null || value === "") {
      return failure(TASK_BINDING_ERRORS.KEY_REF, { harness, task, source, detail: `keyRef '${keyRef}'` });
    }
    resolvedKey = String(value);
  }
  return {
    ok: true,
    source,
    binding: { harness, task, key: resolvedKey, keyRef, model },
  };
}

/**
 * Resolve one turn's binding.
 *
 * @param {object} q
 * @param {Array}  [q.bindings]   facet-shaped records (task override + harness default)
 * @param {string} [q.harness]    the task's harness id
 * @param {string} [q.task]       the task id
 * @param {object} [q.fallback]   deployment default { key?, keyRef?, model? }
 * @param {boolean} [q.required]  the task explicitly requires a binding
 * @param {(ref:string)=>string|null} [q.resolveRef]  secret-reference resolver
 * @returns {{ok:true, binding:object|null, source:string}|{ok:false, error:object}}
 */
export function resolveTaskKeyBinding({ bindings = [], harness = null, task = null, fallback = null, required = false, resolveRef = null } = {}) {
  const list = Array.isArray(bindings) ? bindings : [];
  const layers = [];
  if (harness && task != null) {
    const hit = list.find((b) => b?.harness === harness && (b.task ?? null) === task);
    if (hit) layers.push(["task", hit]);
  }
  if (harness) {
    const hit = list.find((b) => b?.harness === harness && (b.task ?? null) === null);
    if (hit) layers.push(["harness", hit]);
  }
  if (fallback && typeof fallback === "object") layers.push(["default", fallback]);

  for (const [source, entry] of layers) {
    const result = resolveEntry(entry, { source, harness: harness ?? entry.harness ?? null, task: task ?? entry.task ?? null, resolveRef });
    if (result.ok === false) return result;
    if (result.binding) return result;
  }
  if (required) return failure(TASK_BINDING_ERRORS.UNRESOLVED, { harness, task });
  return { ok: true, binding: null, source: "none" };
}
