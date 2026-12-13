// ── Key bindings: per-harness / per-task model keys (facet enhancement) ─────
//
// A customer may run different harnesses (or different tasks on one harness)
// with different sk- keys and models. This store records those bindings; the
// wire bridge and the runner resolve them at turn time.
//
// Resolution order: (harness, task) → (harness, default) → null. The default
// binding is also what `facet key provision --target` writes into the harness's
// native LLM config; task bindings are applied at turn time (bridge/runner).
//
// File: <FACET_HOME or ~>/.facet/key-bindings.json (0600). Key values are stored
// as given; callers must never print them unmasked.

import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";

export function bindingsPath() {
  if (process.env.FACET_BINDINGS_PATH) return process.env.FACET_BINDINGS_PATH;
  const root = process.env.FACET_HOME || homedir();
  return path.join(root, ".facet", "key-bindings.json");
}

export function loadBindings() {
  try {
    const doc = JSON.parse(readFileSync(bindingsPath(), "utf8"));
    return Array.isArray(doc.bindings) ? doc.bindings : [];
  } catch {
    return [];
  }
}

function saveBindings(bindings) {
  const file = bindingsPath();
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify({ schema: "facet-key-bindings/v1", bindings }, null, 2) + "\n", "utf8");
  chmodSync(file, 0o600);
}

/** Resolve a binding: exact (harness, task) first, then the harness default. */
export function resolveBinding({ harness, task = null } = {}) {
  if (!harness) return null;
  const all = loadBindings();
  const hit = (t) => all.find((b) => b.harness === harness && (b.task ?? null) === t) ?? null;
  if (task) {
    const specific = hit(task);
    if (specific) return specific;
  }
  return hit(null);
}

/** Insert or replace a binding. Pass key=null to remove that exact binding. */
export function upsertBinding({ harness, task = null, key, model = null, router = null }) {
  if (!harness) throw new Error("binding needs a harness id");
  const all = loadBindings().filter((b) => !(b.harness === harness && (b.task ?? null) === (task ?? null)));
  if (key === null) {
    saveBindings(all);
    return null;
  }
  if (typeof key !== "string" || !/^sk-/.test(key)) throw new Error("binding key must be an sk- model key");
  const entry = { harness, task: task ?? null, key, model: model ?? null, router: router ?? null, updatedAt: new Date().toISOString() };
  saveBindings([...all, entry]);
  return entry;
}

export function removeBinding({ harness, task = null }) {
  return upsertBinding({ harness, task, key: null });
}

export function maskKey(key) {
  const s = String(key ?? "");
  if (s.length <= 8) return "sk-…";
  return `${s.slice(0, 4)}…${s.slice(-4)}`;
}
