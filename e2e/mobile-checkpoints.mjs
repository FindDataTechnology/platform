#!/usr/bin/env node
// Mobile E2E visual checkpoint catalog: single source of truth + guard rails.
//
// AI edits `e2e/mobile-checkpoints.json` and `app/.maestro/<flow>.yaml` together.
// This module gives that workflow a fast, deterministic contract:
//   - static: every Maestro flow is registered; every declared checkpoint has
//     exactly one takeScreenshot in the same order; every takeScreenshot is
//     declared; ids are unique and metadata is complete.
//   - runtime: `mobile-evidence-index.mjs` reconciles the catalog with the
//     screenshots CI actually produced (missing / unexpected / duplicate).
//
// Usage:
//   node e2e/mobile-checkpoints.mjs validate [--json]
//   node e2e/mobile-checkpoints.mjs list [--json]
//   node e2e/mobile-checkpoints.mjs snippet <checkpoint-id> "<label>"

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { isEntrypoint } from "../scripts/lib/entrypoint.mjs";

export const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const DEFAULT_CATALOG_PATH = path.join(REPO_ROOT, "e2e/mobile-checkpoints.json");
export const DEFAULT_FLOWS_DIR = path.join(REPO_ROOT, "app/.maestro");
export const CATALOG_SCHEMA = "mobile-e2e-checkpoints/1";
const SUPPORTED_PLATFORMS = new Set(["android", "ios"]);
const FLOW_NAME_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const CHECKPOINT_ID_RE = /^[a-z0-9]+(?:-[a-z0-9]+)+$/;

function unquote(value) {
  const trimmed = value.trim();
  if (
    (trimmed.startsWith("'") && trimmed.endsWith("'")) ||
    (trimmed.startsWith('"') && trimmed.endsWith('"'))
  ) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

/**
 * Parse top-level Maestro `takeScreenshot` commands in source order.
 * The format is intentionally narrow (the same shape capture.yaml already
 * uses) so the catalog stays dependency-free and works in CI without npm ci.
 */
export function parseTakeScreenshotCommands(yamlText) {
  const lines = yamlText.split(/\r?\n/);
  const commands = [];
  for (let i = 0; i < lines.length; i++) {
    const head = /^(\s*)-\s+takeScreenshot:\s*$/.exec(lines[i]);
    if (!head) continue;
    const indent = head[1].length;
    const fields = {};
    let j = i + 1;
    for (; j < lines.length; j++) {
      const line = lines[j];
      if (!line.trim() || /^\s*#/.test(line)) continue;
      const lineIndent = line.match(/^\s*/)[0].length;
      if (lineIndent <= indent) break;
      const kv = /^\s*([a-zA-Z0-9_-]+):\s*(.*?)\s*$/.exec(line);
      if (kv) fields[kv[1]] = unquote(kv[2]);
    }
    if (!fields.path) {
      throw new Error(`takeScreenshot at line ${i + 1} is missing a path`);
    }
    commands.push({ path: fields.path, label: fields.label || "", line: i + 1 });
  }
  return commands;
}

/**
 * Parse top-level Maestro `startRecording` / `stopRecording` commands.
 * Every flow records one walkthrough video named `<flow>-walkthrough`.
 */
export function parseRecordingCommands(yamlText) {
  const lines = String(yamlText ?? "").split(/\r?\n/);
  const starts = [];
  let stops = 0;
  for (let i = 0; i < lines.length; i++) {
    const head = /^(\s*)-\s+startRecording:\s*$/.exec(lines[i]);
    if (head) {
      const indent = head[1].length;
      const fields = {};
      let j = i + 1;
      for (; j < lines.length; j++) {
        const line = lines[j];
        if (!line.trim() || /^\s*#/.test(line)) continue;
        const lineIndent = line.match(/^\s*/)[0].length;
        if (lineIndent <= indent) break;
        const kv = /^\s*([a-zA-Z0-9_-]+):\s*(.*?)\s*$/.exec(line);
        if (kv) fields[kv[1]] = unquote(kv[2]);
      }
      starts.push({ path: fields.path || "", optional: fields.optional === "true", line: i + 1 });
      continue;
    }
    if (/^(\s*)-\s+stopRecording\s*$/.test(lines[i])) {
      stops += 1;
      if (starts.length) starts[starts.length - 1].stopLine = i + 1;
    }
  }
  return { starts, stops };
}

export function expectedRecordingPath(flow) {
  return `${flow}-walkthrough`;
}

/**
 * Resolve story acceptance refs declared in `catalog.acceptanceByStory` into
 * full `<storyId>.<scenarioId>` refs. Empty array when the story declares none.
 */
export function resolveAcceptanceForStory(acceptanceByStory, storyId) {
  if (!acceptanceByStory || typeof acceptanceByStory !== "object" || Array.isArray(acceptanceByStory)) return [];
  if (typeof storyId !== "string" || !storyId.trim()) return [];
  const scenarios = acceptanceByStory[storyId];
  if (!Array.isArray(scenarios)) return [];
  const out = [];
  const seen = new Set();
  for (const raw of scenarios) {
    if (typeof raw !== "string" || !raw.trim()) continue;
    const scenario = raw.trim();
    const ref = scenario.startsWith(`${storyId}.`) ? scenario : `${storyId}.${scenario}`;
    if (seen.has(ref)) continue;
    seen.add(ref);
    out.push(ref);
  }
  return out;
}

/** Resolve `story` (string, null, or {platform: storyId}) for a platform. */
export function resolveStoryForPlatform(story, platform) {
  if (story === undefined || story === null) return null;
  if (typeof story === "string") return story.trim() || null;
  if (typeof story === "object" && !Array.isArray(story)) {
    const value = story[platform];
    return typeof value === "string" && value.trim() ? value.trim() : null;
  }
  return null;
}

function validateStoryValue(story, platforms) {
  if (story === undefined || story === null) return null;
  if (typeof story === "string") return story.trim() ? null : "story must be null or a non-empty string";
  if (typeof story !== "object" || Array.isArray(story)) {
    return "story must be null, a non-empty string, or a {android, ios} story-id map";
  }
  const keys = Object.keys(story);
  if (keys.length === 0) return "story map must contain at least one platform";
  for (const key of keys) {
    if (!SUPPORTED_PLATFORMS.has(key)) return `story map has unsupported platform "${key}"`;
    if (!platforms.includes(key)) return `story map platform "${key}" is not in catalog.platforms`;
    if (typeof story[key] !== "string" || !story[key].trim()) {
      return `story.${key} must be a non-empty string`;
    }
  }
  return null;
}

export function listMaestroFlowNames(flowsDir = DEFAULT_FLOWS_DIR) {
  if (!fs.existsSync(flowsDir)) return [];
  return fs
    .readdirSync(flowsDir)
    .filter((name) => name.endsWith(".yaml"))
    .map((name) => name.slice(0, -".yaml".length))
    .sort();
}

export function loadCatalog(catalogPath = DEFAULT_CATALOG_PATH) {
  return JSON.parse(fs.readFileSync(catalogPath, "utf8"));
}

export function catalogCoverage(catalog) {
  const byFlow = {};
  let total = 0;
  for (const [flow, entry] of Object.entries(catalog.flows || {})) {
    const count = Array.isArray(entry.checkpoints) ? entry.checkpoints.length : 0;
    byFlow[flow] = count;
    total += count;
  }
  return {
    flows: Object.keys(catalog.flows || {}).length,
    checkpoints: total,
    byFlow,
    platforms: Array.isArray(catalog.platforms) ? [...catalog.platforms] : [],
  };
}

/**
 * Validate catalog structural metadata and its exact sync with Maestro flows.
 * Returns { ok, errors, catalog, coverage }.
 */
export function validateCatalog({
  root = REPO_ROOT,
  catalogPath = path.join(root, "e2e/mobile-checkpoints.json"),
  flowsDir = path.join(root, "app/.maestro"),
} = {}) {
  const errors = [];
  let catalog;
  try {
    catalog = JSON.parse(fs.readFileSync(catalogPath, "utf8"));
  } catch (err) {
    return {
      ok: false,
      errors: [`cannot read catalog ${catalogPath}: ${err.message}`],
      catalog: null,
      coverage: null,
    };
  }

  if (catalog.schema !== CATALOG_SCHEMA) {
    errors.push(`catalog.schema must be "${CATALOG_SCHEMA}"`);
  }
  if (!Number.isInteger(catalog.version) || catalog.version < 1) {
    errors.push("catalog.version must be a positive integer");
  }
  if (!Array.isArray(catalog.platforms) || catalog.platforms.length === 0) {
    errors.push("catalog.platforms must be a non-empty array");
  } else {
    for (const platform of catalog.platforms) {
      if (!SUPPORTED_PLATFORMS.has(platform)) {
        errors.push(`catalog.platforms contains unsupported platform "${platform}"`);
      }
    }
  }
  if (!catalog.flows || typeof catalog.flows !== "object" || Array.isArray(catalog.flows)) {
    errors.push("catalog.flows must be an object");
    return { ok: false, errors, catalog, coverage: catalogCoverage(catalog) };
  }

  if (catalog.acceptanceByStory !== undefined) {
    const abs = catalog.acceptanceByStory;
    if (!abs || typeof abs !== "object" || Array.isArray(abs)) {
      errors.push("catalog.acceptanceByStory must be an object mapping storyId to scenario ids");
    } else {
      const referencedStories = new Set();
      for (const flow of Object.keys(catalog.flows || {})) {
        const entry = catalog.flows[flow];
        for (const cp of Array.isArray(entry?.checkpoints) ? entry.checkpoints : []) {
          if (typeof cp?.story === "string" && cp.story.trim()) referencedStories.add(cp.story.trim());
          else if (cp?.story && typeof cp.story === "object") {
            for (const v of Object.values(cp.story)) if (typeof v === "string" && v.trim()) referencedStories.add(v.trim());
          }
        }
      }
      for (const [storyId, scenarios] of Object.entries(abs)) {
        if (!storyId.trim()) {
          errors.push("acceptanceByStory has an empty story id");
          continue;
        }
        if (!Array.isArray(scenarios) || scenarios.length === 0) {
          errors.push(`acceptanceByStory.${storyId} must be a non-empty array of scenario ids`);
          continue;
        }
        if (!referencedStories.has(storyId)) {
          errors.push(`acceptanceByStory.${storyId} is not referenced by any checkpoint story mapping`);
        }
        for (const scenario of scenarios) {
          if (typeof scenario !== "string" || !/^[A-Za-z0-9_-]+$/.test(scenario.trim())) {
            errors.push(`acceptanceByStory.${storyId} scenario ${JSON.stringify(scenario)} must be a non-empty scenario id (letters/digits/_/-)`);
          }
        }
      }
    }
  }

  const catalogFlows = Object.keys(catalog.flows).sort();
  const diskFlows = listMaestroFlowNames(flowsDir);
  const diskFlowSet = new Set(diskFlows);
  for (const flow of diskFlows) {
    if (!catalogFlows.includes(flow)) {
      errors.push(`flow "${flow}" has a Maestro YAML but is not registered in the catalog`);
    }
  }

  const seenIds = new Map();
  for (const flow of catalogFlows) {
    const entry = catalog.flows[flow];
    if (!FLOW_NAME_RE.test(flow)) {
      errors.push(`flow key "${flow}" must match ${FLOW_NAME_RE}`);
    }
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
      errors.push(`flow "${flow}" must be an object`);
      continue;
    }
    for (const field of ["capability", "title"]) {
      if (typeof entry[field] !== "string" || !entry[field].trim()) {
        errors.push(`flow "${flow}" is missing non-empty ${field}`);
      }
    }
    if (!Array.isArray(entry.checkpoints) || entry.checkpoints.length === 0) {
      errors.push(`flow "${flow}" must declare at least one checkpoint`);
      continue;
    }
    const declaredIds = [];
    for (const [index, cp] of entry.checkpoints.entries()) {
      const where = `flow "${flow}" checkpoint #${index + 1}`;
      if (!cp || typeof cp !== "object" || Array.isArray(cp)) {
        errors.push(`${where} must be an object`);
        continue;
      }
      if (typeof cp.id !== "string" || !CHECKPOINT_ID_RE.test(cp.id)) {
        errors.push(`${where} has invalid id "${cp.id}" (expected ${CHECKPOINT_ID_RE})`);
        continue;
      }
      declaredIds.push(cp.id);
      const previous = seenIds.get(cp.id);
      if (previous) {
        errors.push(`checkpoint id "${cp.id}" is declared twice (${previous} and ${flow})`);
      } else {
        seenIds.set(cp.id, flow);
      }
      for (const field of ["title", "description"]) {
        if (typeof cp[field] !== "string" || !cp[field].trim()) {
          errors.push(`checkpoint "${cp.id}" is missing non-empty ${field}`);
        }
      }
      const storyError = validateStoryValue(cp.story, Array.isArray(catalog.platforms) ? catalog.platforms : []);
      if (storyError) errors.push(`checkpoint "${cp.id}" ${storyError}`);
    }

    if (!diskFlowSet.has(flow)) {
      errors.push(`flow "${flow}" is declared in the catalog but app/.maestro/${flow}.yaml does not exist`);
      continue;
    }
    const yamlPath = path.join(flowsDir, `${flow}.yaml`);
    const yamlText = fs.readFileSync(yamlPath, "utf8");
    let commands;
    try {
      commands = parseTakeScreenshotCommands(yamlText);
    } catch (err) {
      errors.push(`flow "${flow}" YAML parse error: ${err.message}`);
      continue;
    }
    const recording = parseRecordingCommands(yamlText);
    if (recording.starts.length !== 1) {
      errors.push(`flow "${flow}" must declare exactly one startRecording (found ${recording.starts.length})`);
    } else {
      const start = recording.starts[0];
      if (start.path !== expectedRecordingPath(flow)) {
        errors.push(`flow "${flow}" startRecording path must be "${expectedRecordingPath(flow)}" (found "${start.path}")`);
      }
      if (!start.stopLine) errors.push(`flow "${flow}" startRecording is not paired with a later stopRecording`);
      if (!start.optional) errors.push(`flow "${flow}" startRecording must be optional: true so video hiccups never fail the lane`);
    }
    if (recording.stops !== recording.starts.length) {
      errors.push(`flow "${flow}" must pair every startRecording with one stopRecording (starts=${recording.starts.length}, stops=${recording.stops})`);
    }
    const observedIds = commands.map((c) => c.path);
    const declaredSet = new Set(declaredIds);
    const observedSet = new Set(observedIds);
    for (const id of declaredIds) {
      if (!observedSet.has(id)) {
        errors.push(`flow "${flow}" declares checkpoint "${id}" but the YAML has no matching takeScreenshot`);
      }
    }
    for (const cmd of commands) {
      if (!declaredSet.has(cmd.path)) {
        errors.push(
          `flow "${flow}" has undeclared takeScreenshot "${cmd.path}" at line ${cmd.line}; add it to e2e/mobile-checkpoints.json`,
        );
      }
    }
    if (observedSet.size !== observedIds.length) {
      const duplicates = observedIds.filter((id, i) => observedIds.indexOf(id) !== i);
      errors.push(`flow "${flow}" repeats takeScreenshot id(s): ${[...new Set(duplicates)].join(", ")}`);
    }
    if (
      declaredIds.length === observedIds.length &&
      declaredIds.every((id, i) => id === observedIds[i]) === false &&
      declaredIds.every((id) => observedSet.has(id)) &&
      observedIds.every((id) => declaredSet.has(id))
    ) {
      errors.push(
        `flow "${flow}" checkpoint order differs from YAML: catalog=[${declaredIds.join(", ")}], YAML=[${observedIds.join(", ")}]`,
      );
    }
  }

  return {
    ok: errors.length === 0,
    errors,
    catalog,
    coverage: catalogCoverage(catalog),
  };
}

/**
 * Reconcile the catalog with the screenshots observed in a CI evidence root.
 * Pure function so unit tests can pin every failure mode without filesystem.
 */
export function reconcileEvidence(catalog, { flows, checkpoints }) {
  const declaredFlows = Object.keys(catalog.flows || {}).sort();
  const presentFlows = new Set(flows || []);
  const missingFlows = declaredFlows.filter((flow) => !presentFlows.has(flow));
  const checkpointsByFlow = new Map();
  for (const cp of checkpoints || []) {
    if (!checkpointsByFlow.has(cp.flow)) checkpointsByFlow.set(cp.flow, []);
    checkpointsByFlow.get(cp.flow).push(cp);
  }

  const missingCheckpoints = [];
  const unexpectedCheckpoints = [];
  const duplicateCheckpoints = [];
  const declaredFlowSet = new Set(declaredFlows);

  for (const flow of declaredFlows) {
    if (missingFlows.includes(flow)) continue;
    const expected = catalog.flows[flow].checkpoints.map((cp) => cp.id);
    const expectedSet = new Set(expected);
    const actual = checkpointsByFlow.get(flow) || [];
    const actualIds = actual.map((cp) => cp.id);
    for (const id of expected) {
      if (!actualIds.includes(id)) missingCheckpoints.push({ flow, id });
    }
    for (const id of actualIds) {
      if (!expectedSet.has(id)) unexpectedCheckpoints.push({ flow, id });
    }
    const seen = new Set();
    for (const id of actualIds) {
      if (seen.has(id)) duplicateCheckpoints.push({ flow, id });
      seen.add(id);
    }
  }

  for (const flow of presentFlows) {
    if (!declaredFlowSet.has(flow)) {
      for (const cp of checkpointsByFlow.get(flow) || []) {
        unexpectedCheckpoints.push({ flow, id: cp.id });
      }
    }
  }

  return {
    ok:
      missingFlows.length === 0 &&
      missingCheckpoints.length === 0 &&
      unexpectedCheckpoints.length === 0 &&
      duplicateCheckpoints.length === 0,
    missingFlows,
    missingCheckpoints,
    unexpectedCheckpoints,
    duplicateCheckpoints,
  };
}

/**
 * Check that every catalog flow produced its expected walkthrough recording.
 * Returns { ok, missing, unexpected, duplicate }.
 */
export function reconcileRecordings(catalog, recordings = []) {
  const expectedByFlow = new Map();
  for (const flow of Object.keys(catalog.flows || {})) {
    expectedByFlow.set(flow, expectedRecordingPath(flow));
  }
  const byFlow = new Map();
  const unexpected = [];
  const duplicate = [];
  for (const rec of recordings || []) {
    if (!byFlow.has(rec.flow)) byFlow.set(rec.flow, []);
    byFlow.get(rec.flow).push(rec);
    const base = rec.id || path.basename(String(rec.path ?? ""), path.extname(String(rec.path ?? "")));
    if (!expectedByFlow.has(rec.flow) || base !== expectedByFlow.get(rec.flow)) {
      unexpected.push({ flow: rec.flow, path: rec.path || base });
    }
  }
  const missing = [];
  for (const [flow, expected] of expectedByFlow) {
    const list = byFlow.get(flow) || [];
    if (list.length === 0) missing.push({ flow, path: expected });
    if (list.length > 1) duplicate.push({ flow, count: list.length });
  }
  return { ok: missing.length === 0 && unexpected.length === 0 && duplicate.length === 0, missing, unexpected, duplicate };
}

function formatCoverage(coverage) {
  const lines = [];
  for (const [flow, count] of Object.entries(coverage.byFlow || {})) {
    lines.push(`  ${flow.padEnd(18)} ${count}`);
  }
  lines.push(
    `  ${"TOTAL".padEnd(18)} ${coverage.checkpoints} checkpoint(s) across ${coverage.flows} flow(s) [${coverage.platforms.join(", ")}]`,
  );
  return lines.join("\n");
}

function printUsage() {
  console.error(`usage:
  node e2e/mobile-checkpoints.mjs validate [--json]
  node e2e/mobile-checkpoints.mjs list [--json]
  node e2e/mobile-checkpoints.mjs snippet <checkpoint-id> "<label>"`);
}

export function main(argv = process.argv.slice(2)) {
  const [command, ...rest] = argv;
  if (command === "snippet") {
    const [id, label] = rest;
    if (!id || !label) {
      printUsage();
      return 2;
    }
    if (!CHECKPOINT_ID_RE.test(id)) {
      console.error(`invalid checkpoint id "${id}" (expected ${CHECKPOINT_ID_RE})`);
      return 2;
    }
    console.log(`- takeScreenshot:\n    path: ${id}\n    label: ${label}`);
    return 0;
  }
  if (command === "list") {
    const result = validateCatalog();
    if (!result.catalog) {
      console.error(result.errors.join("\n"));
      return 1;
    }
    if (rest.includes("--json")) {
      const payload = {
        schema: result.catalog.schema,
        version: result.catalog.version,
        platforms: result.catalog.platforms,
        flows: Object.fromEntries(
          Object.entries(result.catalog.flows).map(([flow, entry]) => [
            flow,
            {
              capability: entry.capability,
              title: entry.title,
              checkpoints: entry.checkpoints.map((cp) => ({ id: cp.id, title: cp.title })),
            },
          ]),
        ),
      };
      console.log(JSON.stringify(payload, null, 2));
    } else {
      for (const [flow, entry] of Object.entries(result.catalog.flows)) {
        console.log(`${flow} (${entry.capability}) — ${entry.title}`);
        for (const cp of entry.checkpoints) {
          console.log(`  ${cp.id}  ${cp.title}`);
        }
      }
    }
    return result.ok ? 0 : 1;
  }
  if (!command || command === "validate" || command === "coverage") {
    const result = validateCatalog();
    if (rest.includes("--json")) {
      console.log(JSON.stringify(result, null, 2));
    } else if (result.ok) {
      console.log("mobile checkpoint catalog OK");
      console.log(formatCoverage(result.coverage));
    } else {
      console.error(`mobile checkpoint catalog INVALID (${result.errors.length} error(s)):`);
      for (const error of result.errors) console.error(`  - ${error}`);
      if (result.coverage) console.error(formatCoverage(result.coverage));
    }
    return result.ok ? 0 : 1;
  }
  printUsage();
  return 2;
}

if (isEntrypoint(import.meta.url)) {
  process.exitCode = main();
}