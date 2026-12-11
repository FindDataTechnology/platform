#!/usr/bin/env node
// ── Harness delivery matrix — four faces, one value each, one evidence path ──
//
// openspec: flotilla-multi-device-session-layer, task 11.2. The spec it serves
// is the existing `harness-delivery-matrix` (install / skills / toolface /
// capture / recall), which this change does not modify — flotilla is just
// another implementer that must satisfy it.
//
// What this rig answers is NOT "is a config file present". It answers "for each
// (profile, face), is there EVIDENCE that the face is actually delivered" —
// the same distinction facet/cli/facet.js:4116 draws when it refuses to call a
// written config a working capability.
//
//   skills   ← acpx conformance        the agent really starts and answers a turn
//   toolface ← acpx conformance        tool calls round-trip over the ACP wire
//   capture  ← contracts suite         our wire contracts (incl. ㉒ session layer)
//   recall   ← flotilla doubao gun     one real turn: handshake → data → exit 0
//
// The rig never runs those guns itself. That is deliberate: the guns need a
// host with the pinned acpx installed, BYOK credentials and (for the doubao
// profile) @bytedance/doubao-cli — none of which a daily probe may assume. So a
// face is `present` only when a real-machine run left an artifact behind; the
// rig reads it, checks ok + freshness + profile coverage, and prints the path
// it actually read. Everything else is `missing`/`stale` WITH the reason.
// A green line this machine cannot produce is worse than a red one — and a red
// matrix is exactly what tasks 7.2 / 7.8 are waiting on.
//
// Artifact contract (all three sources, versioned):
//
//   {
//     "kind": "harness-delivery-matrix-evidence",
//     "version": 1,
//     "source": "acpx-conformance" | "contracts-suite" | "flotilla-doubao-real-gun",
//     "ok": true,
//     "at": "2026-12-11T02:00:00.000Z",              // when the run happened
//     "artifact": "evidence/acpx-conformance.log",   // raw log the claim points at
//     "profiles": ["doubao", "claude-code"],         // which profiles it covered
//     "detail": "14/14 PASS"                         // optional, printed on failure
//   }
//
// Usage
//   node scripts/lib/harness-delivery-matrix.mjs                # human table
//   node scripts/lib/harness-delivery-matrix.mjs --json         # structured only
//   node scripts/lib/harness-delivery-matrix.mjs --print-runbook
//   node scripts/lib/harness-delivery-matrix.mjs --profiles doubao,claude-code
//   node scripts/lib/harness-delivery-matrix.mjs --evidence-root /tmp/evidence
//   node scripts/lib/harness-delivery-matrix.mjs --no-alert
//
//   exit 0  all four faces present for every profile
//   exit 1  at least one face missing/stale (matrix printed, Mattermost alerted)
//   exit 2  usage / configuration error (bad flag, unreadable catalog)
//
// Alerting: a red matrix POSTs to Mattermost `#facet-harness-matrix` through an
// incoming webhook (MATTERMOST_HARNESS_MATRIX_WEBHOOK, falling back to
// MATTERMOST_WEBHOOK_URL). With no webhook configured the report carries
// `{delivered:false, code:"no_webhook"}` — the rig never claims it warned
// anyone it could not reach.

import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { isEntrypoint } from "./entrypoint.mjs";

/** The four delivery faces, in spec order. A face missing here is a bug. */
export const FACES = Object.freeze(["skills", "toolface", "capture", "recall"]);

/** face → the one source allowed to prove it. */
export const FACE_SOURCE = Object.freeze({
  skills: "acpx-conformance",
  toolface: "acpx-conformance",
  capture: "contracts-suite",
  recall: "flotilla-doubao-real-gun",
});

/**
 * The evidence sources. `perProfile: true` means the artifact must name the
 * profile it ran (a single doubao run cannot prove `kimi` recall); false means
 * one run covers the whole layer (our wire contracts are profile-agnostic).
 */
export const EVIDENCE_SOURCES = Object.freeze({
  "acpx-conformance": Object.freeze({
    id: "acpx-conformance",
    faces: Object.freeze(["skills", "toolface"]),
    artifact: "evidence/acpx-conformance.json",
    command: "pnpm --filter acpx run conformance:run",
    covers: "per-profile",
    producedBy: "the acpx 0.23.0 conformance runner on a host with the pin installed (tasks.md 4.3)",
  }),
  "contracts-suite": Object.freeze({
    id: "contracts-suite",
    faces: Object.freeze(["capture"]),
    artifact: "evidence/dsh-contracts.json",
    command: "node scripts/dsh-contracts.mjs",
    covers: "layer",
    producedBy: "our own ACP wire contracts, including ㉒ flotilla session layer (tasks.md 4.4)",
  }),
  "flotilla-doubao-real-gun": Object.freeze({
    id: "flotilla-doubao-real-gun",
    faces: Object.freeze(["recall"]),
    artifact: "evidence/flotilla-doubao-real-gun.json",
    command:
      "node scripts/flotilla-doubao-real-gun.mjs --agent 'doubao acp serve' -s test-task --timeout 60 '读取 CPI_YOY @ 2024-02-01'",
    covers: "per-profile",
    producedBy: "one real ACP turn through flotilla: start → handshake → real data → exit 0 (tasks.md 5.2)",
  }),
});

export const EVIDENCE_KIND = "harness-delivery-matrix-evidence";
export const EVIDENCE_VERSION = 1;

/** The channel task 11.2 names. Not configurable: the alert has one home. */
export const MATTERMOST_CHANNEL = "#facet-harness-matrix";

/**
 * How old an artifact may be before it stops counting as evidence. The probe is
 * a daily job (tasks.md 11.1, interval: daily); 36h tolerates one skipped run
 * without letting a week-old green masquerade as today's.
 */
export const DEFAULT_MAX_AGE_HOURS = 36;

/** Face-level roll-up vocabulary: the four values a reader scans for. */
export const FACE_VALUES = Object.freeze(["present", "partial", "stale", "missing"]);

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

// ── evidence reading ────────────────────────────────────────────────────────

/**
 * Normalise a parsed artifact. Strict on purpose: an artifact that cannot be
 * tied to a source and a run time is not evidence, it is a note.
 *
 * @returns {{ok: boolean, reason?: string, detail?: string, at?: string, profiles?: string[], artifact?: string|null}}
 */
export function normalizeArtifact(doc, sourceId) {
  if (!doc || typeof doc !== "object" || Array.isArray(doc)) {
    return { ok: false, reason: "artifact_not_an_object" };
  }
  if (doc.kind !== EVIDENCE_KIND) {
    return { ok: false, reason: "artifact_kind_mismatch", detail: `kind=${JSON.stringify(doc.kind ?? null)} want ${EVIDENCE_KIND}` };
  }
  if (Number(doc.version) !== EVIDENCE_VERSION) {
    return { ok: false, reason: "artifact_version_unsupported", detail: `version=${JSON.stringify(doc.version ?? null)} want ${EVIDENCE_VERSION}` };
  }
  if (doc.source !== sourceId) {
    return { ok: false, reason: "artifact_source_mismatch", detail: `source=${JSON.stringify(doc.source ?? null)} want ${sourceId}` };
  }
  if (doc.ok !== true) {
    return { ok: false, reason: "artifact_run_not_ok", detail: String(doc.detail ?? doc.error ?? "") || "the recorded run did not succeed" };
  }
  const at = typeof doc.at === "string" ? doc.at : null;
  if (!at || Number.isNaN(Date.parse(at))) {
    return { ok: false, reason: "artifact_at_invalid", detail: `at=${JSON.stringify(doc.at ?? null)}` };
  }
  const profiles = Array.isArray(doc.profiles) ? doc.profiles.filter((p) => typeof p === "string" && p) : [];
  if (EVIDENCE_SOURCES[sourceId]?.covers === "per-profile" && profiles.length === 0) {
    // A per-profile source that does not say which profile it ran proves
    // nothing about any profile. Say so instead of spreading it over all.
    return { ok: false, reason: "artifact_profiles_missing", at, profiles, artifact: doc.artifact ?? null };
  }
  return {
    ok: true,
    at,
    profiles,
    artifact: typeof doc.artifact === "string" && doc.artifact ? doc.artifact : null,
    detail: typeof doc.detail === "string" ? doc.detail : null,
  };
}

/**
 * Read + judge one evidence source.
 *
 * @param {string} sourceId
 * @param {object} [io]
 * @param {(file: string) => string} [io.readFile]   injected in tests
 * @param {(file: string) => boolean} [io.exists]
 * @param {Date} [io.now]
 * @param {number} [io.maxAgeHours]
 * @param {string|null} [io.evidenceRoot]  absolute override for the artifact dir
 * @returns {{source: string, status: "ok"|"missing"|"invalid"|"stale", evidencePath: string, artifactPath: string, at: string|null, profiles: string[], ageHours: number|null, reason: string|null, command: string}}
 */
export function evaluateSource(sourceId, io = {}) {
  const source = EVIDENCE_SOURCES[sourceId];
  if (!source) throw new Error(`unknown evidence source: ${sourceId}`);
  const readFile = io.readFile ?? ((file) => readFileSync(file, "utf8"));
  const exists = io.exists ?? existsSync;
  const now = io.now ?? new Date();
  const maxAgeHours = io.maxAgeHours ?? DEFAULT_MAX_AGE_HOURS;
  const artifactPath = io.evidenceRoot
    ? path.join(io.evidenceRoot, path.basename(source.artifact))
    : path.resolve(REPO_ROOT, source.artifact);

  const base = {
    source: sourceId,
    evidencePath: artifactPath,
    artifactPath,
    at: null,
    profiles: [],
    ageHours: null,
    reason: null,
    command: source.command,
  };

  if (!exists(artifactPath)) {
    return { ...base, status: "missing", reason: `no artifact at ${artifactPath} (produce it with: ${source.command})` };
  }

  let doc;
  try {
    doc = JSON.parse(readFile(artifactPath));
  } catch (e) {
    return { ...base, status: "invalid", reason: `artifact is not valid JSON: ${e?.message ?? e}` };
  }

  const norm = normalizeArtifact(doc, sourceId);
  if (!norm.ok) {
    return { ...base, status: "invalid", at: norm.at ?? null, profiles: norm.profiles ?? [], reason: `${norm.reason}${norm.detail ? ` — ${norm.detail}` : ""}` };
  }

  const ageHours = (now.getTime() - Date.parse(norm.at)) / 3_600_000;
  const evidencePath = norm.artifact ? path.resolve(path.dirname(artifactPath), norm.artifact) : artifactPath;
  const judged = { ...base, evidencePath, at: norm.at, profiles: norm.profiles, ageHours: Number(ageHours.toFixed(2)), detail: norm.detail };
  if (ageHours > maxAgeHours) {
    return { ...judged, status: "stale", reason: `artifact is ${judged.ageHours}h old (limit ${maxAgeHours}h) — rerun: ${source.command}` };
  }
  return { ...judged, status: "ok" };
}

// ── matrix assembly ─────────────────────────────────────────────────────────

/**
 * Decide one (profile, face) cell. No heuristics: a cell is present only when
 * its source verified ok AND that source covered this profile.
 *
 * @returns {{profile: string, face: string, value: "present"|"stale"|"missing", source: string, evidencePath: string, reason: string|null}}
 */
export function resolveCell(profile, face, sourceStatus) {
  const source = EVIDENCE_SOURCES[FACE_SOURCE[face]];
  const cell = {
    profile,
    face,
    source: source.id,
    evidencePath: sourceStatus?.evidencePath ?? path.resolve(REPO_ROOT, source.artifact),
    value: "missing",
    reason: null,
  };
  if (!sourceStatus) {
    cell.reason = "no source evaluated";
    return cell;
  }
  if (sourceStatus.status === "stale") {
    cell.value = "stale";
    cell.reason = sourceStatus.reason;
    return cell;
  }
  if (sourceStatus.status !== "ok") {
    cell.value = "missing";
    cell.reason = sourceStatus.reason ?? `source status ${sourceStatus.status}`;
    return cell;
  }
  if (source.covers === "per-profile" && !sourceStatus.profiles.includes(profile)) {
    cell.value = "missing";
    cell.reason = `artifact covered ${sourceStatus.profiles.join(",") || "(none)"}, not ${profile}`;
    return cell;
  }
  cell.value = "present";
  return cell;
}

/** Roll a face's cells up to the single value a reader scans for. */
export function faceValue(cells) {
  if (cells.length === 0) return "missing";
  const present = cells.filter((c) => c.value === "present").length;
  if (present === cells.length) return "present";
  if (present > 0) return "partial";
  // Nothing is present: say "stale" only when every cell is merely old (rerun
  // fixes it). Anything else is "missing" — there is no artifact to refresh.
  return cells.every((c) => c.value === "stale") ? "stale" : "missing";
}

/**
 * Build the whole matrix.
 *
 * @param {object} input
 * @param {string[]} input.profiles
 * @param {object} [input.io]   handed to evaluateSource
 * @param {Date} [input.now]
 * @returns {{
 *   ok: boolean, generatedAt: string, faces: string[], profiles: string[],
 *   sources: Record<string, object>, cells: object[],
 *   faceValues: Record<string, string|null>,
 *   summary: Record<string, {present:number, stale:number, missing:number}>,
 *   failures: object[]
 * }}
 */
export function buildMatrix({ profiles, io = {}, now = new Date() }) {
  const list = [...new Set((profiles ?? []).filter((p) => typeof p === "string" && p))];
  const usedSources = [...new Set(FACES.map((f) => FACE_SOURCE[f]))];
  const sources = {};
  for (const id of usedSources) sources[id] = evaluateSource(id, { ...io, now });

  const cells = [];
  for (const profile of list) {
    for (const face of FACES) cells.push(resolveCell(profile, face, sources[FACE_SOURCE[face]]));
  }

  const faceValues = {};
  const summary = {};
  for (const face of FACES) {
    const own = cells.filter((c) => c.face === face);
    summary[face] = {
      present: own.filter((c) => c.value === "present").length,
      stale: own.filter((c) => c.value === "stale").length,
      missing: own.filter((c) => c.value === "missing").length,
    };
    faceValues[face] = list.length === 0 ? null : faceValue(own);
  }

  return {
    ok: list.length > 0 && FACES.every((f) => faceValues[f] === "present"),
    generatedAt: now.toISOString(),
    faces: [...FACES],
    profiles: list,
    sources,
    cells,
    faceValues,
    summary,
    failures: cells.filter((c) => c.value !== "present"),
  };
}

// ── rendering ───────────────────────────────────────────────────────────────

/** The four lines task 11.2 asks for: face, value, evidence path. */
export function renderFaceLines(matrix) {
  return matrix.faces.map((face) => {
    const value = matrix.faceValues[face] ?? "missing";
    const sourceId = FACE_SOURCE[face];
    const src = matrix.sources[sourceId] ?? {};
    const counts = matrix.summary[face];
    const split = counts ? `present=${counts.present} stale=${counts.stale} missing=${counts.missing}` : "no profiles";
    return `face=${face.padEnd(8)} value=${String(value).padEnd(8)} evidence=${src.evidencePath ?? "?"}  source=${sourceId} (${split}/${matrix.profiles.length})`;
  });
}

/** Per-profile grid, printed under the four face lines. */
export function renderProfileLines(matrix) {
  const out = [];
  for (const profile of matrix.profiles) {
    const row = matrix.faces
      .map((face) => {
        const cell = matrix.cells.find((c) => c.profile === profile && c.face === face);
        return `${face}=${cell?.value ?? "missing"}`;
      })
      .join(" ");
    out.push(`  ${profile.padEnd(16)} ${row}`);
  }
  return out;
}

/** Source-level detail: why a face is not green, and which command fixes it. */
export function renderSourceLines(matrix) {
  const out = [];
  for (const [id, status] of Object.entries(matrix.sources)) {
    const head = `${id}: ${status.status}${status.at ? ` @ ${status.at}` : ""}`;
    out.push(`  ${head}`);
    if (status.reason) out.push(`    reason: ${status.reason}`);
    out.push(`    command: ${status.command}`);
  }
  return out;
}

/** The exact commands an operator runs to make a red matrix green. */
export function renderRunbook() {
  return Object.values(EVIDENCE_SOURCES).flatMap((s) => [
    `# ${s.id} → faces ${s.faces.join(",")} → ${s.artifact}`,
    s.command,
    `# then write ${s.artifact} as {kind:"${EVIDENCE_KIND}", version:${EVIDENCE_VERSION}, source:"${s.id}", ok:true, at:"<ISO>", profiles:[...], artifact:"<raw log>"}`,
    "",
  ]);
}

/** Mattermost incoming-webhook payload. Channel is fixed by task 11.2. */
export function alertPayload(matrix, { repoName = "paas" } = {}) {
  const failingFaces = matrix.faces.filter((f) => (matrix.faceValues[f] ?? "missing") !== "present");
  const detail = failingFaces.map((face) => {
    const first = matrix.failures.find((c) => c.face === face);
    const src = matrix.sources[FACE_SOURCE[face]] ?? {};
    return `- **${face}**: ${matrix.faceValues[face]} (${matrix.summary[face]?.present ?? 0}/${matrix.profiles.length} present) — \`${src.evidencePath ?? "?"}\` — ${first?.reason ?? src.reason ?? "no artifact"}`;
  });
  return {
    channel: MATTERMOST_CHANNEL,
    username: "harness-delivery-matrix",
    text: [
      `#### harness-delivery-matrix: RED — ${repoName}`,
      `${failingFaces.length}/${matrix.faces.length} faces are not \`present\` (${matrix.profiles.length} flotilla profiles).`,
      ...detail,
      "",
      `_generated ${matrix.generatedAt}_`,
    ].join("\n"),
  };
}

// ── alerting ────────────────────────────────────────────────────────────────

/**
 * POST the alert. Never throws and never reports a delivery it did not get.
 *
 * @returns {Promise<{delivered: boolean, code: string, status?: number, channel?: string, body?: string, error?: string}>}
 */
export async function postAlert({ webhookUrl, payload, fetchImpl = globalThis.fetch, timeoutMs = 5_000 } = {}) {
  const channel = payload?.channel;
  if (!webhookUrl) return { delivered: false, code: "no_webhook", channel };
  if (typeof fetchImpl !== "function") return { delivered: false, code: "no_fetch", channel };
  try {
    const res = await fetchImpl(webhookUrl, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ...payload, text: payload.text }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    const body = typeof res?.text === "function" ? await res.text().catch(() => "") : "";
    return { delivered: res?.ok === true, code: res?.ok === true ? "delivered" : "http_error", status: res?.status ?? null, channel, body: String(body).slice(0, 300) };
  } catch (e) {
    return { delivered: false, code: "network_error", channel, error: e?.message ?? String(e) };
  }
}

// ── profiles ────────────────────────────────────────────────────────────────

/** flotilla's claimed profiles, read from the catalog — never a second copy. */
export function loadFlotillaProfiles(repoRoot = REPO_ROOT, readFile = (f) => readFileSync(f, "utf8")) {
  const file = path.join(repoRoot, "lib", "harness-catalog.json");
  const catalog = JSON.parse(readFile(file));
  const record = (catalog?.harnesses ?? []).find((h) => h?.id === "flotilla");
  const profiles = record?.execute?.profiles;
  if (!Array.isArray(profiles) || profiles.length === 0) {
    throw Object.assign(new Error(`lib/harness-catalog.json has no flotilla.execute.profiles (${file})`), { code: "CATALOG_FLOTILLA_PROFILES_MISSING" });
  }
  return [...profiles];
}

// ── orchestration ───────────────────────────────────────────────────────────

/**
 * One full pass: build the matrix, alert if red (and asked to).
 *
 * @param {object} [opts]
 * @param {string[]|null} [opts.profiles]
 * @param {object} [opts.io]              handed to buildMatrix (readFile/exists/evidenceRoot)
 * @param {Date} [opts.now]
 * @param {boolean} [opts.alert]          default true
 * @param {string|null} [opts.webhookUrl]
 * @param {Function} [opts.fetchImpl]
 * @param {(faceMatrix: object) => Promise<object>} [opts.send]  injected in tests
 */
export async function runMatrix(opts = {}) {
  const profiles = opts.profiles ?? loadFlotillaProfiles(opts.repoRoot ?? REPO_ROOT, opts.io?.readFile);
  const matrix = buildMatrix({ profiles, io: opts.io ?? {}, now: opts.now ?? new Date() });
  const wantAlert = opts.alert !== false;
  let alert = { delivered: false, code: "not_attempted", channel: MATTERMOST_CHANNEL };
  if (matrix.ok) {
    alert = { delivered: false, code: "not_needed", channel: MATTERMOST_CHANNEL };
  } else if (!wantAlert) {
    alert = { delivered: false, code: "suppressed", channel: MATTERMOST_CHANNEL };
  } else if (typeof opts.send === "function") {
    alert = await opts.send(matrix);
  } else {
    alert = await postAlert({
      webhookUrl: opts.webhookUrl ?? process.env.MATTERMOST_HARNESS_MATRIX_WEBHOOK ?? process.env.MATTERMOST_WEBHOOK_URL ?? null,
      payload: alertPayload(matrix),
      fetchImpl: opts.fetchImpl,
    });
  }
  return { matrix, alert };
}

// ── CLI ─────────────────────────────────────────────────────────────────────

function usage() {
  return [
    "usage: node scripts/lib/harness-delivery-matrix.mjs [options]",
    "",
    "  --json                    print only the structured report",
    "  --profiles a,b            restrict profiles (default: catalog flotilla.execute.profiles)",
    "  --evidence-root <dir>     read artifacts from <dir> instead of <repo>/evidence",
    "  --max-age-hours <n>       artifact freshness limit (default 36)",
    "  --print-runbook           print the commands that produce each artifact, then exit 0",
    "  --no-alert                never POST to Mattermost",
    "  --webhook <url>           Mattermost incoming webhook (env MATTERMOST_HARNESS_MATRIX_WEBHOOK / MATTERMOST_WEBHOOK_URL)",
    "  -h, --help                this text",
    "",
    `alert channel: ${MATTERMOST_CHANNEL}`,
    "exit: 0 all faces present | 1 red matrix | 2 usage error",
  ].join("\n");
}

export function parseArgs(argv) {
  const opts = { json: false, profiles: null, evidenceRoot: null, maxAgeHours: DEFAULT_MAX_AGE_HOURS, runbook: false, alert: true, webhook: null, help: false };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "--json") opts.json = true;
    else if (a === "--profiles") {
      const raw = argv[++i];
      if (!raw) throw new Error("--profiles needs a comma-separated list");
      opts.profiles = raw.split(",").map((p) => p.trim()).filter(Boolean);
    } else if (a === "--evidence-root") {
      opts.evidenceRoot = argv[++i] ?? null;
      if (!opts.evidenceRoot) throw new Error("--evidence-root needs a directory");
    } else if (a === "--max-age-hours") {
      const raw = Number(argv[++i]);
      if (!Number.isFinite(raw) || raw <= 0) throw new Error("--max-age-hours needs a positive number");
      opts.maxAgeHours = raw;
    } else if (a === "--print-runbook") opts.runbook = true;
    else if (a === "--no-alert") opts.alert = false;
    else if (a === "--webhook") {
      opts.webhook = argv[++i] ?? null;
      if (!opts.webhook) throw new Error("--webhook needs a URL");
    } else if (a === "--help" || a === "-h") opts.help = true;
    else throw new Error(`unknown argument: ${a}`);
  }
  return opts;
}

export async function main(argv = process.argv.slice(2), { log = console.log, error = console.error } = {}) {
  let opts;
  try {
    opts = parseArgs(argv);
  } catch (e) {
    error(`[harness-delivery-matrix] ${e.message}`);
    error(usage());
    return 2;
  }
  if (opts.help) {
    log(usage());
    return 0;
  }
  if (opts.runbook) {
    for (const line of renderRunbook()) log(line);
    return 0;
  }

  let result;
  try {
    result = await runMatrix({
      profiles: opts.profiles,
      io: { evidenceRoot: opts.evidenceRoot, maxAgeHours: opts.maxAgeHours },
      alert: opts.alert,
      webhookUrl: opts.webhook,
    });
  } catch (e) {
    error(`[harness-delivery-matrix] ${e?.code ?? "error"}: ${e?.message ?? e}`);
    return 2;
  }

  const { matrix, alert } = result;
  if (!opts.json) {
    log(`[harness-delivery-matrix] ${matrix.profiles.length} flotilla profiles × ${matrix.faces.length} faces | generated ${matrix.generatedAt} | ${matrix.ok ? "GREEN" : "RED"}`);
    for (const line of renderFaceLines(matrix)) log(line);
    log("  ── per profile ──");
    for (const line of renderProfileLines(matrix)) log(line);
    if (!matrix.ok) {
      log("  ── sources ──");
      for (const line of renderSourceLines(matrix)) log(line);
      log(`  alert: ${alert.code}${alert.code === "delivered" ? ` (${MATTERMOST_CHANNEL}, ${alert.status})` : ""}`);
    }
  }
  log(JSON.stringify({ ok: matrix.ok, faceValues: matrix.faceValues, summary: matrix.summary, sources: matrix.sources, failures: matrix.failures, alert, report: matrix }, null, 2));
  return matrix.ok ? 0 : 1;
}

if (isEntrypoint(import.meta.url)) {
  main().then((code) => process.exit(code));
}
