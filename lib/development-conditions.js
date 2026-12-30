// Deterministic document-gate conditions.
//
// A document in a development mode may declare `when: <condition>`. The
// condition is active when it is present on the packet/candidate (explicit
// conditions, from blueprint story metadata or the scanner) OR when it can be
// derived deterministically from the files the packet actually changed.
//
// Keeping this in one dependency-free module lets the sprint planner, the
// object-document scaffolder and the gate evaluator agree on the same rules.

const ARCHITECTURE_PREFIXES = [
  "docs/adr/",
  "docs/architecture",
  "docs/tide/architecture",
  "modes/",
  "objects/modes/",
  "objects/templates/",
  "packs/architecture-artifacts/",
  "schemas/",
];

const ARCHITECTURE_EXACT = new Set([
  "lib/development-conditions.js",
  "lib/development-doc-objects.js",
  "lib/development-gates.js",
  "lib/development-methods.js",
  "lib/development-modes.js",
  "lib/facet-sprint.js",
  "facet/cli/sprint-commands.mjs",
]);

function normalizePath(file) {
  return String(file ?? "")
    .trim()
    .replace(/\\/g, "/")
    .replace(/^\.\//, "");
}

/** Normalize arbitrary condition input to a deduplicated string array. */
export function normalizeConditions(input) {
  const raw = Array.isArray(input) ? input : input === undefined || input === null ? [] : [input];
  const out = [];
  for (const item of raw) {
    const value = String(item ?? "").trim();
    if (value && !out.includes(value)) out.push(value);
  }
  return out;
}

/** True when a repo-relative path is an architecture-affecting path. */
export function isArchitecturePath(file) {
  const rel = normalizePath(file);
  if (!rel) return false;
  if (ARCHITECTURE_EXACT.has(rel)) return true;
  return ARCHITECTURE_PREFIXES.some((prefix) => rel === prefix.replace(/\/$/, "") || rel.startsWith(prefix));
}

/** Derive conditions from the files changed by one packet. */
export function deriveConditionsFromChangedFiles(files) {
  const list = Array.isArray(files) ? files : [];
  const conditions = [];
  if (list.some((file) => isArchitecturePath(file))) conditions.push("architecture_changed");
  return conditions;
}

/**
 * Effective conditions for a packet: explicit packet/candidate metadata plus
 * derived conditions from `changedFiles`. Never mutates the packet.
 */
export function resolvePacketConditions(packet) {
  const explicit = [
    ...normalizeConditions(packet?.conditions),
    ...normalizeConditions(packet?.metadata?.conditions),
  ];
  const derived = deriveConditionsFromChangedFiles(packet?.changedFiles);
  return normalizeConditions([...explicit, ...derived]);
}