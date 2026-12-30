#!/usr/bin/env node
// ── Gate: the tide six-role packs must declare the dev domain's `change` key ─
//
// openspec: add-tide-memory-domains (task 1.2). Spec:
// openspec/changes/add-tide-memory-domains/specs/tide-memory-domains/spec.md
// 「读面与门必须区分 declared 与 pending，不得把未声明报成绿」。
//
// WHY A SEPARATE GATE (design D5)
// `scripts/verify-tide-pack-facts.mjs` walks the same two manifests, but it is
// currently red on two assertions unrelated to this change. Wiring this decision
// to its exit code would make "is the declaration missing" depend on someone
// else's stale check — a false red; grepping its output would hide that red — a
// false green. This gate reads exactly one fact (`memory.schema.key_by`) and
// classifies it through lib/tide-memory-domain.js, whose compile step is the
// platform's own (lib/pack-memory-policy.js). No second vocabulary lives here.
//
// WHAT IT PRINTS / EXITS
// One line per pack with the four fields the spec pins — pack, declared,
// effective, state. `pending` means "nothing declared": the pack root gets no
// policy row (an empty document is the CLEAR operation, so the landing path
// writes nothing), which means verdict pages are not indexed by change. It is
// NOT green, and this gate never prints the words green/ok/pass in any mode.
//
//   --strict  exit 0 only when roles compiles to key_by:"change" AND the fleet
//             template either agrees or stays silent. This is the gate.
//   --report  exit 0 for declared and pending, 1 for a refused declaration:
//             report downgrades ABSENCE, never a defect. The printed state is
//             the same in both modes; only the exit code moves.
//   no mode, both modes, or an unknown flag -> exit 2 (usage). A gate that
//             guesses its own severity is the ambiguity this file exists to
//             remove: `--strict` typed as `--stirct` must not read as report.
//
// Manifest missing, unparsable, or not a JSON object -> exit 2 naming file and
// error, and NOT `pending`: a broken checkout is a tool failure, and calling it
// "nothing declared" would let a deleted manifest report a healthy absence.
//
// Read-only: two manifest reads, no network, no writes, no tokens.
//
//   node scripts/check-tide-memory-domain.mjs --report
//   node scripts/check-tide-memory-domain.mjs --strict
//   FLEET_PACKS_ROOT=/path/to/fleet-packs node scripts/check-tide-memory-domain.mjs --strict

import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { isEntrypoint } from "./lib/entrypoint.mjs";
import {
  TIDE_MEMORY_KEY_BY,
  TIDE_MEMORY_KEY_BY_PATH,
  tideMemoryPolicyState,
} from "../lib/tide-memory-domain.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, "..");

/** The two packs, and the manifest paths under FLEET_PACKS_ROOT. */
export const GATE_PACKS = Object.freeze({
  roles: "tide-coding-roles",
  fleet: "tide-coding-fleet",
});

const MANIFEST_OF = Object.freeze({
  roles: "tide/tide-coding-roles/manifest.json",
  fleet: "tide/tide-coding-fleet/manifest.json",
});

class ToolFailure extends Error {}

/** A literal or `none` — never a cleaned-up value, so one line carries one account. */
const shown = (value) => (typeof value === "string" ? JSON.stringify(value) : "none");

/**
 * The fleet template is the SECOND root (`d-tide-coding-fleet`), not the members'
 * root, so it is checked for agreement only (design D1). Silence is `pending`
 * and blocks nothing; a key other than `change` is `fleet_conflict`, because
 * picking either side silently would leave one of the two roots indexing a
 * subject the reviewer cards do not file by.
 *
 * Compiled with `expectKeyBy: null` first: an unknown literal must be reported
 * as `schema_key_by_invalid` (the vocabulary's own refusal), not relabelled as
 * "some other key".
 */
function classifyFleet(manifest) {
  const state = tideMemoryPolicyState({ manifest, packId: GATE_PACKS.fleet, expectKeyBy: null });
  if (state.state !== "declared") return state; // pending | invalid
  if (state.keyBy === TIDE_MEMORY_KEY_BY) return state;
  return {
    ...state,
    ok: false,
    state: "fleet_conflict",
    errors: [
      ...state.errors,
      {
        code: "fleet_conflict",
        path: TIDE_MEMORY_KEY_BY_PATH,
        error: `${GATE_PACKS.fleet} declares ${JSON.stringify(state.keyBy)} while ${GATE_PACKS.roles} must declare ${JSON.stringify(TIDE_MEMORY_KEY_BY)}; one key per pack root, so the template must agree or stay silent`,
      },
    ],
  };
}

/**
 * Classify both manifests. Pure: two objects in, one verdict out.
 *
 * `violating` collects the rows a reader must be told about (roles not declared,
 * fleet refused/conflicting). Report mode returns 0 only when EVERY violating
 * row is `pending` — absence is what report downgrades; a written-but-refused
 * declaration stays fatal in both modes.
 *
 * @param {{roles?: unknown, fleet?: unknown, mode?: "strict"|"report"}} [input]
 * @returns {{mode: string,
 *            roles: {pack: string, declared: string|null, keyBy: string|null,
 *                    state: string, errors: Array<object>},
 *            fleet: {pack: string, declared: string|null, keyBy: string|null,
 *                    state: string, errors: Array<object>},
 *            reason: string|null, exitCode: 0|1}}
 */
export function classifyTideMemoryPacks({ roles, fleet, mode = "strict" } = {}) {
  if (mode !== "strict" && mode !== "report") {
    throw new TypeError(`mode must be "strict" or "report" (got ${JSON.stringify(mode)})`);
  }

  const rolesRow = { pack: GATE_PACKS.roles, ...tideMemoryPolicyState({ manifest: roles, packId: GATE_PACKS.roles }) };
  const fleetRow = { pack: GATE_PACKS.fleet, ...classifyFleet(fleet) };

  const violating = [];
  if (rolesRow.state !== "declared") violating.push(rolesRow);
  if (fleetRow.state === "invalid" || fleetRow.state === "fleet_conflict") violating.push(fleetRow);

  let exitCode = 0;
  if (violating.length > 0) {
    if (mode === "strict") exitCode = 1;
    else exitCode = violating.every((row) => row.state === "pending") ? 0 : 1;
  }

  return {
    mode,
    roles: rolesRow,
    fleet: fleetRow,
    reason: violating.length ? violating.map((row) => `${row.pack}:${row.state}`).join(",") : null,
    exitCode,
  };
}

/** The spec's four fields, fixed order, one line per pack. */
function packLine(row) {
  return `pack=${row.pack} declared=${shown(row.declared)} effective=${shown(row.keyBy)} state=${row.state}`;
}

/**
 * Split the diagnostics by what the chosen mode means: in `--report` an absence
 * is a NOTE on stdout (the run exits 0, so a stderr complaint would claim a
 * failure that did not happen); in `--strict` it is fatal. A refused or
 * conflicting declaration is fatal in both modes. Every message states the
 * consequence (no policy row -> no change index), because "pending" alone reads
 * like a synonym for "fine" to anyone who has not read the design.
 *
 * @returns {{notes: string[], fatal: string[]}}
 */
function diagnostics({ mode, roles, fleet }) {
  const notes = [];
  const fatal = [];

  if (roles.state === "pending") {
    const line =
      `NOT DECLARED ${roles.pack}: ${TIDE_MEMORY_KEY_BY_PATH} is absent (state=pending). The pack root ${roles.rootKey ?? `d-${roles.pack}`} gets no policy row, so verdict pages are not indexed by change. Declare ${TIDE_MEMORY_KEY_BY_PATH}=${JSON.stringify(TIDE_MEMORY_KEY_BY)} in fleet-packs ${MANIFEST_OF.roles} (single source template.json, recast with cast_fleet_template.py).`;
    (mode === "report" ? notes : fatal).push(line);
  } else if (roles.state !== "declared") {
    for (const e of roles.errors) {
      fatal.push(`REFUSED ${roles.pack}: ${e.code}${e.path ? ` at ${e.path}` : ""}: ${e.error}`);
    }
  }

  if (fleet.state === "fleet_conflict") {
    fatal.push(
      `FLEET CONFLICT (fleet_conflict) ${fleet.pack}: declared ${JSON.stringify(fleet.declared)} but the six-role packs must declare ${JSON.stringify(TIDE_MEMORY_KEY_BY)}; neither side is silently preferred — make the template agree or drop its ${TIDE_MEMORY_KEY_BY_PATH}.`,
    );
  } else if (fleet.state === "invalid") {
    for (const e of fleet.errors) {
      fatal.push(`REFUSED ${fleet.pack}: ${e.code}${e.path ? ` at ${e.path}` : ""}: ${e.error}`);
    }
  }
  return { notes, fatal };
}

/** Read one manifest, or fail the tool — never degrade to `pending`. */
function readManifestObject(file, label) {
  let text;
  try {
    text = readFileSync(file, "utf8");
  } catch (err) {
    throw new ToolFailure(`cannot read ${label} manifest ${file}: ${err.code ?? err.message}`);
  }
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch (err) {
    throw new ToolFailure(`${label} manifest ${file} is not valid JSON: ${err.message}`);
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new ToolFailure(`${label} manifest ${file} is a JSON ${Array.isArray(parsed) ? "array" : typeof parsed}, not an object; there is no memory block to read`);
  }
  return parsed;
}

const USAGE =
  "usage: node scripts/check-tide-memory-domain.mjs --strict|--report   (FLEET_PACKS_ROOT overrides the default ../fleet-packs)";

/** Run the gate; returns the exit code. IO lives here and nowhere above. */
export function main(argv = process.argv.slice(2)) {
  const strict = argv.includes("--strict");
  const report = argv.includes("--report");
  const unknown = argv.filter((a) => a !== "--strict" && a !== "--report");
  if (unknown.length > 0 || strict === report) {
    process.stderr.write(`usage error: ${unknown.length > 0 ? `unknown argument(s) ${unknown.join(" ")}` : "exactly one mode is required"}\n${USAGE}\n`);
    return 2;
  }
  const mode = strict ? "strict" : "report";

  const root = process.env.FLEET_PACKS_ROOT
    ? path.resolve(process.env.FLEET_PACKS_ROOT)
    : path.resolve(REPO, "..", "fleet-packs");
  process.stdout.write(`fleet-packs root: ${root}\n`);

  let roles;
  let fleet;
  try {
    roles = readManifestObject(path.join(root, MANIFEST_OF.roles), GATE_PACKS.roles);
    fleet = readManifestObject(path.join(root, MANIFEST_OF.fleet), GATE_PACKS.fleet);
  } catch (err) {
    if (!(err instanceof ToolFailure)) throw err;
    process.stderr.write(`TOOL FAILURE: ${err.message}\n`);
    return 2;
  }

  const result = classifyTideMemoryPacks({ roles, fleet, mode });
  const { notes, fatal } = diagnostics(result);
  process.stdout.write(`${packLine(result.roles)}\n`);
  process.stdout.write(`${packLine(result.fleet)}\n`);
  if (result.roles.state === "declared" && result.fleet.state === "pending") {
    process.stdout.write(
      `note: ${GATE_PACKS.fleet} declares no ${TIDE_MEMORY_KEY_BY_PATH}; it is not a member memory root, so its silence does not block (design D1).\n`,
    );
  }
  for (const line of notes) process.stdout.write(`note: ${line}\n`);
  for (const line of fatal) process.stderr.write(`${line}\n`);
  process.stdout.write(`verdict: roles:${result.roles.state} fleet:${result.fleet.state} mode=${mode}\n`);
  return result.exitCode;
}

if (isEntrypoint(import.meta.url)) {
  process.exitCode = main();
}
