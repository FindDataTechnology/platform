// ── facet adm: ADM (Ability Decision Model) command family ─────────────────
//
// User-facing read/build surface for the learning option-scorer track
// (product-blueprints/ability-decision-model.yaml):
//
//   facet adm dataset build [--root <dir>] [--space <name>]
//          [--store postgres://user@host:5432/db]
//          [--since <iso|ms>] [--until <iso|ms>] [--domain <d>]
//          [--out <dir>] [--min-label-coverage 0.8]
//          [--max-ambiguity 0.15] [--max-rejected 0.05] [--json]
//       Project work_records(kind=decision) ⋈ work tasks/evidence/ledger into
//       adm-dataset/1 (manifest.json + examples.jsonl). Gates G1–G4 are hard:
//       any gate failing exits non-zero and writes NO dataset package.
//
//   facet adm registry diff [--root <dir>] [--space <name>]
//          [--packs-dir <dir>] [--store postgres://user@host:5432/db]
//          [--probes <file>] [--drop-threshold 0.05] [--replay-ratio 0.25]
//          [--kl-coefficient 0.5] [--kl-temperature 2.0]
//          [--no-derive] [--dry-run] [--json]
//       Compare the current packs registryDigest with the last observed one.
//       On change: replay the fixed 50–100 probes on current vs previous
//       registry; a drop above the threshold derives an ADM retrain work card
//       (20–30% stratified replay + KL anchor). The active adapter pointer is
//       never touched here — only a passing eval gate moves it.
//
//   facet adm adapter register --file <adapter.json> [--root <dir>] [--json]
//       Record a (re)trained adapter (parentAdapterId + trainingWindow) and
//       evaluate its adm-eval/1 report; only a passing eval gate moves the
//       active pointer. A failing gate records status=candidate and leaves the
//       active pointer untouched.
//
//   facet adm adapter promote --id <adapterId> --stage <shadow|canary|active>
//          [--root <dir>] [--packs-dir <dir>] [--registry-digest <digest>]
//          [--now <iso|ms>] [--by <actor>] [--json]
//       Advance a gate-passed adapter one stage at a time along
//       candidate → shadow → canary → active and append an audit entry. The
//       active transition moves the active pointer and requires the adapter's
//       training registryDigest coverage to include the current registry.
//
//   facet adm adapter rollback [--root <dir>] [--id <adapterId>|--to <id>]
//          [--now <iso|ms>] [--by <actor>] [--json]
//       Point the active pointer back to the previous adapter; both adapter
//       records are retained and an audit entry is appended.
//
//   facet adm mode
//       Show the effective FACET_ADM mode (off | shadow | canary:<pct> | enforce).
//
//   facet adm plan submit --file <resource-plan.json> [--owner <id>]
//          [--root <dir>] [--now <iso|ms>] [--json]
//       Validate a resource-plan/1 (dataset.rows >= minRequiredRows, estimate,
//       cap = estimate × 1.2, gate) and move it draft → pending_approval; the
//       plan is queued into the unified attention queue as kind=adm.resource_plan
//       (itemId adm:plan:<planId>, sourceRef/owner/deadline). Resubmitting the
//       same plan is idempotent; nothing runs before approval.
//
//   facet adm plan list [--status <status>] [--root <dir>] [--json]
//   facet adm plan show --id <planId> [--root <dir>] [--json]
//   facet adm plan approve|reject --id <planId> --actor <id> [--reason <text>]
//          [--root <dir>] [--now <iso|ms>] [--json]
//       Human decision via the unified attention queue: writes the plan ledger
//       status back (idempotent for repeated identical actions) and records one
//       resolved decision in agent_messages.
//
//   facet adm train --plan <planId|plan.json> [--gpu-minutes <n>]
//          [--root <dir>] [--now <iso|ms>] [--json]
//       Execute an APPROVED plan under a hard GPU-minute meter: reaching 100%
//       of cap force-stops the run as over_budget and appends an adm-alert/1
//       to <root>/adm/alerts.jsonl. On exit the actual-vs-estimate
//       reconciliation is written back to the plan; a deviation above 20%
//       mints an estimate revision draft (resource-plan/1, status=draft).
//
// Output is one JSON object per line; errors are structured JSON on stderr.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createWorkStore } from "../../packages/facet-kernel/src/work-store.js";
import { buildAdmDataset, ADM_DATASET_DEFAULT_THRESHOLDS } from "../../lib/adm-dataset.js";
import { admModeFromEnv, ADM_ENV_KEY } from "../../lib/capability-assembly-service.js";
import {
  runAdmRegistryDiff,
  registerRetrainedAdapter,
  promoteAdapter,
  rollbackAdapter,
  readActiveAdapterPointer,
  readRegistryState,
  resolveRegistryStateFile,
  ADM_DEFAULT_DROP_THRESHOLD,
  ADM_DEFAULT_REPLAY_RATIO,
  ADM_REPLAY_RATIO_MIN,
  ADM_REPLAY_RATIO_MAX,
  ADM_DEFAULT_KL_COEFFICIENT,
  ADM_DEFAULT_KL_TEMPERATURE,
} from "../../lib/adm-registry-smoke.js";
import { resolveWorkRoot, resolveWorkSpace } from "./work-session.mjs";
import { catalogFromPacksDir } from "../../lib/capability-catalog.js";
import { registryDigestOf } from "../../packages/facet-kernel/src/capability-assembly.js";
import {
  ADM_RESOURCE_PLAN_STATUSES,
  admPlanAttentionItemId,
  createAdmResourcePlanStore,
  listResourcePlans,
  readResourcePlan,
  runAdmTrain,
  submitResourcePlan,
  syncAdmPlanAttention,
} from "../../lib/adm-resource-plan.js";
import { collaborationOwnersFromEnv, resolveAttentionProfile } from "../../lib/collab-attention.js";

/** Default packs directory: deps.packsDir > FACET_PACKS_DIR > repo packs/ > dist/guides. */
function defaultAdmPacksDir({ env = process.env, deps = {} } = {}) {
  if (typeof deps.packsDir === "string" && deps.packsDir) return path.resolve(deps.packsDir);
  if (typeof env?.FACET_PACKS_DIR === "string" && env.FACET_PACKS_DIR.trim()) return path.resolve(env.FACET_PACKS_DIR.trim());
  const here = path.dirname(fileURLToPath(import.meta.url));
  for (const cand of [path.resolve(here, "..", "..", "packs"), path.resolve(here, "..", "dist", "guides")]) {
    if (fs.existsSync(path.join(cand, "facet-guide", "manifest.json"))) return cand;
  }
  return null;
}

export const ADM_USAGE = [
  "usage: facet adm <dataset build|registry diff|adapter register|adapter promote|adapter rollback|plan submit|plan list|plan show|plan approve|plan reject|train|mode> [options]",
  "",
  "  dataset build [--root <dir>] [--space <name>]",
  "                [--store postgres://user@host:5432/db]",
  "                [--since <iso|ms>] [--until <iso|ms>] [--domain <d>]",
  "                [--out <dir>] [--min-label-coverage 0.8]",
  "                [--max-ambiguity 0.15] [--max-rejected 0.05] [--json]",
  "                builds adm-dataset/1 (manifest.json + examples.jsonl) from",
  "                adm-decision/1 records and settlement facts; gates G1–G4",
  "                failing exits non-zero and writes no package",
  "  registry diff [--root <dir>] [--space <name>] [--packs-dir <dir>]",
  "                [--probes <file>] [--drop-threshold 0.05]",
  "                [--replay-ratio 0.25] [--kl-coefficient 0.5]",
  "                [--kl-temperature 2.0] [--no-derive] [--dry-run] [--json]",
  "                diffs the packs capability registryDigest against the last",
  "                observed registry; on change replays the fixed 50–100 probes",
  "                and derives a retrain work card only when the drop exceeds",
  "                the threshold (20–30% stratified replay + KL anchor)",
  "  adapter register --file <adapter.json> [--root <dir>] [--json]",
  "                records a retrained adapter (parentAdapterId + training",
  "                window) and applies the eval gate; active pointer only moves",
  "                after the gate passes",
  "  adapter promote --id <adapterId> --stage <shadow|canary|active>",
  "                [--root <dir>] [--packs-dir <dir>] [--registry-digest <d>]",
  "                [--now <iso|ms>] [--by <actor>] [--json]",
  "                advances a gate-passed adapter candidate→shadow→canary→active",
  "                with audit; active requires matching training registryDigest",
  "  adapter rollback [--root <dir>] [--id <id>|--to <id>]",
  "                [--now <iso|ms>] [--by <actor>] [--json]",
  "                points active pointer back to the previous adapter; keeps",
  "                both adapter records and writes audit",
  "  mode          show effective FACET_ADM mode (default off)",
  "",
  "  plan submit --file <resource-plan.json> [--owner <id>] [--root <dir>]",
  "              [--now <iso|ms>] [--json]",
  "                validates resource-plan/1 (dataset rows >= minRequiredRows,",
  "                estimate, cap = estimate×1.2, gate), moves draft →",
  "                pending_approval and queues a kind=adm.resource_plan item",
  "                in the attention queue (sourceRef / owner / deadline)",
  "  plan list [--status <status>] [--root <dir>] [--json]",
  "  plan show --id <planId> [--root <dir>] [--json]",
  "  plan approve|reject --id <planId> --actor <id> [--reason <text>]",
  "              [--root <dir>] [--now <iso|ms>] [--json]",
  "                decides through the attention queue (idempotent, one",
  "                resolved decision in agent_messages, plan ledger writeback)",
  "  train --plan <planId|plan.json> [--gpu-minutes <n>] [--root <dir>]",
  "        [--now <iso|ms>] [--json]",
  "                runs an APPROVED plan under a hard GPU-minute cap; reaching",
  "                100% of cap force-stops as over_budget with an alert;",
  "                reconciliation writes actual vs estimate back and a >20%",
  "                deviation mints an estimate revision draft (status=draft)",
  "",
  `environment: ${ADM_ENV_KEY}=off|shadow|canary:<0-100>|enforce`,
  "             FACET_ROOT / FACET_WORK_STORE_URL / FACET_WORK_SPACE",
].join("\n");

const BOOLEAN_FLAGS = new Set(["json", "help", "no-derive", "dry-run", "no-attention", "no-narrative"]);

function parseArgs(argv = []) {
  const flags = {};
  const positional = [];
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === "--") {
      positional.push(...argv.slice(i + 1));
      break;
    }
    if (typeof token === "string" && token.startsWith("--")) {
      const eq = token.indexOf("=");
      if (eq >= 0) {
        flags[token.slice(2, eq)] = token.slice(eq + 1);
        continue;
      }
      const name = token.slice(2);
      if (BOOLEAN_FLAGS.has(name)) {
        flags[name] = true;
        continue;
      }
      const next = argv[i + 1];
      if (next === undefined || (typeof next === "string" && next.startsWith("--"))) {
        flags[name] = true;
      } else {
        flags[name] = next;
        i += 1;
      }
      continue;
    }
    positional.push(token);
  }
  return { flags, positional };
}

function usageError(message) {
  return Object.assign(new Error(message), { code: "USAGE", exitCode: 2 });
}

function strFlag(flags, name) {
  const v = flags[name];
  if (v === undefined) return undefined;
  if (v === true) throw usageError(`--${name} needs a value`);
  return String(v);
}

function parseInstant(raw, name) {
  if (raw === true) throw usageError(`${name} needs an ISO instant or epoch milliseconds`);
  const text = String(raw ?? "").trim();
  if (!text) throw usageError(`${name} needs an ISO instant or epoch milliseconds`);
  if (/^\d+$/.test(text)) return Number(text);
  const ms = Date.parse(text);
  if (!Number.isFinite(ms)) throw usageError(`${name} is not a valid instant: ${text}`);
  return ms;
}

function ratioFlag(flags, name, fallback) {
  if (flags[name] === undefined) return fallback;
  if (flags[name] === true) throw usageError(`--${name} needs a number in [0, 1]`);
  const n = Number(flags[name]);
  if (!Number.isFinite(n) || n < 0 || n > 1) throw usageError(`--${name} must be a number in [0, 1]`);
  return n;
}

function out(deps) {
  return typeof deps.log === "function" ? deps.log : (line) => console.log(line);
}

function errOut(deps) {
  return typeof deps.logError === "function" ? deps.logError : (line) => console.error(line);
}

function errorPayload(err) {
  return {
    ok: false,
    error: {
      code: err?.code ?? "ERROR",
      message: err?.message ?? String(err),
      ...(err?.details !== undefined ? { details: err.details } : {}),
    },
  };
}

function cmdMode({ deps }) {
  const env = deps.env ?? process.env;
  const parsed = admModeFromEnv(env);
  out(deps)(JSON.stringify({ ok: true, env: ADM_ENV_KEY, ...parsed }));
  return 0;
}

function cmdDatasetBuild({ flags, deps = {} }) {
  const env = deps.env ?? process.env;
  const explicitRoot = Boolean(strFlag(flags, "root") || (typeof env.FACET_ROOT === "string" && env.FACET_ROOT.trim()));
  const root = resolveWorkRoot({ root: strFlag(flags, "root"), env, home: deps.home });
  const space = resolveWorkSpace({ space: strFlag(flags, "space"), env });
  const storeUrl = strFlag(flags, "store")
    ?? (typeof env.FACET_WORK_STORE_URL === "string" && env.FACET_WORK_STORE_URL ? env.FACET_WORK_STORE_URL : null);
  const backend = storeUrl
    ? "postgres"
    : explicitRoot && typeof env.FACET_WORK_STORE_BACKEND === "string" && env.FACET_WORK_STORE_BACKEND
      ? env.FACET_WORK_STORE_BACKEND
      : "auto";
  const store = createWorkStore({ dir: path.join(root, "work"), backend, url: storeUrl });
  try {
    const since = flags.since !== undefined ? parseInstant(flags.since, "--since") : null;
    const until = flags.until !== undefined ? parseInstant(flags.until, "--until") : null;
    const outFlag = strFlag(flags, "out");
    const outDir = outFlag ? path.resolve(outFlag) : null;
    const domain = strFlag(flags, "domain") ?? "coding";
    const thresholds = {
      ...ADM_DATASET_DEFAULT_THRESHOLDS,
      minLabelCoverage: ratioFlag(flags, "min-label-coverage", ADM_DATASET_DEFAULT_THRESHOLDS.minLabelCoverage),
      maxAmbiguityRate: ratioFlag(flags, "max-ambiguity", ADM_DATASET_DEFAULT_THRESHOLDS.maxAmbiguityRate),
      maxRejectedRate: ratioFlag(flags, "max-rejected", ADM_DATASET_DEFAULT_THRESHOLDS.maxRejectedRate),
    };
    const result = buildAdmDataset({
      store,
      since,
      until,
      domain,
      outDir,
      defaultOutBase: path.join(root, "adm", "datasets"),
      thresholds,
      now: typeof deps.now === "function" ? deps.now() : (deps.now ?? Date.now()),
    });
    if (!result.ok) {
      errOut(deps)(JSON.stringify({
        ok: false,
        error: {
          code: result.code,
          message: "ADM dataset gates failed — no dataset package was written",
          details: {
            gates: result.gates,
            counts: result.counts,
            rejectedReasons: result.rejectedReasons,
          },
        },
      }));
      return 1;
    }
    out(deps)(JSON.stringify({
      ok: true,
      root,
      space,
      datasetDigest: result.datasetDigest,
      datasetDir: result.datasetDir,
      manifestFile: result.manifestFile,
      examplesFile: result.examplesFile,
      written: result.written,
      counts: result.counts,
      gates: result.gates,
      registryDigests: result.registryDigests,
      rejectedReasons: result.rejectedReasons,
      admMode: admModeFromEnv(env).mode,
    }));
    return 0;
  } finally {
    store.close();
  }
}

function numberFlag(flags, name, fallback) {
  if (flags[name] === undefined) return fallback;
  if (flags[name] === true) throw usageError(`--${name} needs a number`);
  const n = Number(flags[name]);
  if (!Number.isFinite(n)) throw usageError(`--${name} must be a number (got '${flags[name]}')`);
  return n;
}

function openAdmWorkStore({ flags, deps, env }) {
  const explicitRoot = Boolean(strFlag(flags, "root") || (typeof env.FACET_ROOT === "string" && env.FACET_ROOT.trim()));
  const root = resolveWorkRoot({ root: strFlag(flags, "root"), env, home: deps.home });
  const space = resolveWorkSpace({ space: strFlag(flags, "space"), env });
  const storeUrl = strFlag(flags, "store")
    ?? (typeof env.FACET_WORK_STORE_URL === "string" && env.FACET_WORK_STORE_URL ? env.FACET_WORK_STORE_URL : null);
  const backend = storeUrl
    ? "postgres"
    : explicitRoot && typeof env.FACET_WORK_STORE_BACKEND === "string" && env.FACET_WORK_STORE_BACKEND
      ? env.FACET_WORK_STORE_BACKEND
      : "auto";
  const store = createWorkStore({ dir: path.join(root, "work"), backend, url: storeUrl });
  return { root, space, store };
}

function resolveNowFlag(flags, deps) {
  if (flags.now !== undefined) return parseInstant(flags.now, "--now");
  return typeof deps.now === "function" ? deps.now() : (deps.now ?? Date.now());
}

function cmdRegistryDiff({ flags, deps = {} }) {
  const env = deps.env ?? process.env;
  const packsFlag = strFlag(flags, "packs-dir");
  const packsDir = packsFlag ? path.resolve(packsFlag) : defaultAdmPacksDir({ env, deps });
  if (!packsDir) {
    throw Object.assign(new Error("no packs directory found — pass --packs-dir <dir> or set FACET_PACKS_DIR"), {
      code: "ADM_PACKS_DIR_REQUIRED",
    });
  }
  const dropThreshold = ratioFlag(flags, "drop-threshold", ADM_DEFAULT_DROP_THRESHOLD);
  const replayRatio = numberFlag(flags, "replay-ratio", ADM_DEFAULT_REPLAY_RATIO);
  if (replayRatio < ADM_REPLAY_RATIO_MIN || replayRatio > ADM_REPLAY_RATIO_MAX) {
    throw usageError(`--replay-ratio must be within [${ADM_REPLAY_RATIO_MIN}, ${ADM_REPLAY_RATIO_MAX}]`);
  }
  const klAnchor = {
    coefficient: numberFlag(flags, "kl-coefficient", ADM_DEFAULT_KL_COEFFICIENT),
    temperature: numberFlag(flags, "kl-temperature", ADM_DEFAULT_KL_TEMPERATURE),
  };
  const probeFile = strFlag(flags, "probes");
  const { root, space, store } = openAdmWorkStore({ flags, deps, env });
  try {
    const result = runAdmRegistryDiff({
      root,
      space,
      store,
      packsDir,
      probeSetFile: probeFile ? path.resolve(probeFile) : null,
      dropThreshold,
      replayRatio,
      klAnchor,
      deriveRetrain: flags["no-derive"] !== true,
      dryRun: flags["dry-run"] === true,
      now: resolveNowFlag(flags, deps),
      env,
      home: deps.home,
    });
    const smoke = result.smoke
      ? {
          probeCount: result.smoke.probeCount,
          passed: result.smoke.passed,
          failed: result.smoke.failed,
          score: result.smoke.score,
          baselineScore: result.smoke.baselineScore,
          baselineSource: result.smoke.baselineSource,
          drop: result.smoke.drop,
          threshold: result.smoke.threshold,
          exceeded: result.smoke.exceeded,
          probeSetDigest: result.smoke.probeSetDigest,
          failures: result.smoke.failures.slice(0, 20),
        }
      : null;
    out(deps)(JSON.stringify({
      ok: true,
      root,
      space,
      packsDir,
      changed: Boolean(result.changed),
      baselineEstablished: Boolean(result.baselineEstablished),
      registryDigest: result.registry.digest,
      atomCount: result.registry.atomCount,
      previousRegistryDigest: result.diff?.previous?.digest ?? null,
      diff: result.diff
        ? {
            atomDiffAvailable: Boolean(result.diff.atomDiffAvailable),
            added: result.diff.added,
            removed: result.diff.removed,
            changedAtoms: result.diff.changedAtoms,
            counts: result.diff.counts,
          }
        : null,
      smoke,
      retrainCard: result.retrainCard,
      activeAdapterId: result.activeAdapterId,
      registryStateFile: resolveRegistryStateFile({ root, env, home: deps.home }),
      dryRun: Boolean(result.dryRun),
    }));
    return 0;
  } finally {
    store.close();
  }
}

function cmdAdapterRegister({ flags, deps = {} }) {
  const env = deps.env ?? process.env;
  const fileFlag = strFlag(flags, "file");
  if (!fileFlag) throw usageError("adapter register needs --file <adapter.json>");
  const file = path.resolve(fileFlag);
  let spec;
  try {
    spec = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (err) {
    throw Object.assign(new Error(`cannot read adapter file '${file}': ${err?.message || err}`), {
      code: "ADM_ADAPTER_FILE_INVALID",
    });
  }
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw Object.assign(new Error(`adapter file '${file}' must contain a JSON object`), { code: "ADM_ADAPTER_FILE_INVALID" });
  }
  const root = resolveWorkRoot({ root: strFlag(flags, "root"), env, home: deps.home });
  const result = registerRetrainedAdapter({
    root,
    env,
    home: deps.home,
    adapter: spec,
    now: resolveNowFlag(flags, deps),
  });
  out(deps)(JSON.stringify({
    ok: true,
    root,
    adapterId: result.adapterId,
    status: result.adapter.status,
    parentAdapterId: result.adapter.parentAdapterId,
    trainingWindow: result.adapter.trainingWindow,
    activated: result.activated,
    deduped: result.deduped,
    gate: { ok: result.gate.ok, checks: result.gate.checks, metrics: result.gate.metrics },
    activeAdapterId: result.activePointer?.activeAdapterId ?? null,
    activePointerFile: result.activePointerFile,
    adapterFile: result.adapterFile,
  }));
  return 0;
}

function currentRegistryDigestsForPromote({ flags, deps = {}, env, root }) {
  const explicitDigest = strFlag(flags, "registry-digest");
  if (explicitDigest) return { digests: [explicitDigest.trim()], packsDir: null };
  const packsFlag = strFlag(flags, "packs-dir");
  const packsDir = packsFlag ? path.resolve(packsFlag) : defaultAdmPacksDir({ env, deps });
  const digests = [];
  if (packsDir) {
    const catalog = catalogFromPacksDir(packsDir);
    if (!Array.isArray(catalog.atoms) || catalog.atoms.length === 0) {
      throw Object.assign(new Error(`capability catalog is empty (packsDir=${packsDir})`), { code: "ADM_REGISTRY_EMPTY" });
    }
    digests.push(registryDigestOf(catalog.atoms).digest);
  }
  if (!packsFlag) {
    const state = readRegistryState({ root, env, home: deps.home });
    if (typeof state?.registryDigest === "string" && state.registryDigest.trim()) {
      digests.push(state.registryDigest.trim());
    }
  }
  return { digests: [...new Set(digests)], packsDir: packsDir ?? null };
}

function cmdAdapterPromote({ flags, deps = {} }) {
  const env = deps.env ?? process.env;
  const adapterId = strFlag(flags, "id");
  if (!adapterId) throw usageError("adapter promote needs --id <adapterId>");
  const stage = strFlag(flags, "stage");
  if (!stage) throw usageError("adapter promote needs --stage <shadow|canary|active>");
  if (!["shadow", "canary", "active"].includes(stage)) {
    throw usageError(`--stage must be shadow|canary|active (got '${stage}')`);
  }
  const root = resolveWorkRoot({ root: strFlag(flags, "root"), env, home: deps.home });
  let digests = [];
  let packsDir = null;
  if (stage === "active") {
    const resolved = currentRegistryDigestsForPromote({ flags, deps, env, root });
    digests = resolved.digests;
    packsDir = resolved.packsDir;
  }
  const result = promoteAdapter({
    root,
    env,
    home: deps.home,
    adapterId,
    stage,
    currentRegistryDigests: digests,
    now: resolveNowFlag(flags, deps),
    actor: strFlag(flags, "by") ?? strFlag(flags, "actor") ?? null,
  });
  out(deps)(JSON.stringify({
    ok: true,
    root,
    adapterId: result.adapterId,
    stage: result.toStage,
    fromStage: result.fromStage,
    toStage: result.toStage,
    transitioned: result.transitioned,
    activated: result.activated,
    unchanged: result.unchanged,
    status: result.adapter.status,
    activeAdapterId: result.activePointer?.activeAdapterId ?? null,
    previousActiveAdapterId: result.activePointer?.previousActiveAdapterId ?? null,
    adapter: result.adapter,
    adapterFile: result.adapterFile,
    activePointerFile: result.activePointerFile,
    auditFile: result.auditFile,
    auditEntry: result.auditEntry,
    currentRegistryDigests: result.currentRegistryDigests ?? (stage === "active" ? digests : null),
    packsDir,
  }));
  return 0;
}

function cmdAdapterRollback({ flags, deps = {} }) {
  const env = deps.env ?? process.env;
  const root = resolveWorkRoot({ root: strFlag(flags, "root"), env, home: deps.home });
  const idFlag = strFlag(flags, "id");
  const toFlag = strFlag(flags, "to");
  let targetAdapterId = toFlag ?? null;
  if (!targetAdapterId && idFlag) {
    const pointer = readActiveAdapterPointer({ root, env, home: deps.home });
    // rollback --id <currentActive> behaves like plain rollback (restores
    // previousActiveAdapterId); --id <oldAdapter> restores that adapter.
    targetAdapterId = pointer?.activeAdapterId === idFlag ? null : idFlag;
  }
  const result = rollbackAdapter({
    root,
    env,
    home: deps.home,
    targetAdapterId,
    now: resolveNowFlag(flags, deps),
    actor: strFlag(flags, "by") ?? strFlag(flags, "actor") ?? null,
  });
  out(deps)(JSON.stringify({
    ok: true,
    root,
    adapterId: result.restoredAdapterId,
    rolledBackAdapterId: result.rolledBackAdapterId,
    restoredAdapterId: result.restoredAdapterId,
    activeAdapterId: result.activeAdapterId,
    previousActiveAdapterId: result.activePointer?.previousActiveAdapterId ?? null,
    status: result.rolledBackAdapter.status,
    activePointer: result.activePointer,
    rolledBackAdapter: result.rolledBackAdapter,
    restoredAdapter: result.restoredAdapter,
    activePointerFile: result.activePointerFile,
    rolledBackAdapterFile: result.rolledBackAdapterFile,
    restoredAdapterFile: result.restoredAdapterFile,
    auditFile: result.auditFile,
    auditEntry: result.auditEntry,
  }));
  return 0;
}

// ── facet adm plan / train: 预估 → 人批 → 封顶 → 对账 ───────────────────────

function sumPlan(plan) {
  return {
    planId: plan.planId,
    title: plan.title,
    status: plan.status,
    owner: plan.owner ?? null,
    revisionOf: plan.revisionOf ?? null,
    estimate: plan.estimate ?? null,
    cap: plan.cap ?? null,
    dataset: plan.dataset ?? null,
    gate: plan.gate ?? null,
    deadlineAt: plan.deadlineAt ?? null,
    createdAt: plan.createdAt ?? null,
    updatedAt: plan.updatedAt ?? null,
    submittedAt: plan.submittedAt ?? null,
    decidedAt: plan.decidedAt ?? null,
    decisions: Array.isArray(plan.decisions) ? plan.decisions : [],
    runs: Array.isArray(plan.runs) ? plan.runs.length : 0,
    lastReconciliation: plan.lastReconciliation ?? null,
    estimateRevisionDraft: plan.estimateRevisionDraft ?? null,
  };
}

async function cmdPlanSubmit({ flags, deps = {} }) {
  const env = deps.env ?? process.env;
  const fileFlag = strFlag(flags, "file");
  if (!fileFlag) throw usageError("adm plan submit needs --file <resource-plan.json>");
  const file = path.resolve(fileFlag);
  let spec;
  try {
    spec = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (err) {
    throw Object.assign(new Error(`cannot read resource plan file '${file}': ${err?.message || err}`), {
      code: "ADM_PLAN_FILE_INVALID",
    });
  }
  const root = resolveWorkRoot({ root: strFlag(flags, "root"), env, home: deps.home });
  const now = resolveNowFlag(flags, deps);
  const result = submitResourcePlan({
    root,
    env,
    home: deps.home,
    plan: spec,
    owner: strFlag(flags, "owner") ?? null,
    now,
  });
  const itemId = admPlanAttentionItemId(result.plan.planId);
  let attention = { queued: false, itemId, itemIds: [], sync: null, error: null };
  if (flags["no-attention"] !== true) {
    const ownsStore = !deps.attentionStore;
    let store = deps.attentionStore ?? null;
    try {
      if (!store) {
        const { createCollabAttentionStore } = await import("../../lib/collab-attention-store.js");
        store = createCollabAttentionStore({ env });
      }
      const profile = deps.attentionProfile ?? resolveAttentionProfile({ env });
      const synced = await syncAdmPlanAttention({ store, root, env, home: deps.home, profile, now });
      attention = { queued: true, itemId, itemIds: synced.itemIds, sync: synced.sync, error: null };
    } catch (err) {
      attention = {
        queued: false,
        itemId,
        itemIds: [],
        sync: null,
        error: { code: err?.code ?? "ATTENTION_QUEUE_FAILED", message: String(err?.message ?? err).slice(0, 300) },
      };
    } finally {
      if (ownsStore && store) {
        try { await store.close?.(); } catch { /* best-effort close */ }
      }
    }
  }
  out(deps)(JSON.stringify({
    ok: true,
    root,
    planId: result.plan.planId,
    status: result.plan.status,
    created: result.created,
    deduped: result.deduped,
    plan: result.plan,
    planFile: result.file,
    attention,
  }));
  return 0;
}

function cmdPlanList({ flags, deps = {} }) {
  const env = deps.env ?? process.env;
  const root = resolveWorkRoot({ root: strFlag(flags, "root"), env, home: deps.home });
  const status = strFlag(flags, "status") ?? null;
  if (status && !ADM_RESOURCE_PLAN_STATUSES.includes(status)) {
    throw usageError(`--status must be one of ${ADM_RESOURCE_PLAN_STATUSES.join("|")}`);
  }
  const plans = listResourcePlans({ root, env, home: deps.home, status });
  out(deps)(JSON.stringify({ ok: true, root, count: plans.length, plans: plans.map(sumPlan) }));
  return 0;
}

function cmdPlanShow({ flags, deps = {} }) {
  const env = deps.env ?? process.env;
  const planId = strFlag(flags, "id") ?? null;
  if (!planId) throw usageError("adm plan show needs --id <planId>");
  const root = resolveWorkRoot({ root: strFlag(flags, "root"), env, home: deps.home });
  const plan = readResourcePlan({ root, env, home: deps.home, planId });
  if (!plan) {
    throw Object.assign(new Error(`plan 不存在：${planId}`), { code: "ADM_PLAN_NOT_FOUND" });
  }
  out(deps)(JSON.stringify({
    ok: true,
    root,
    planId,
    plan,
    attentionItemId: admPlanAttentionItemId(planId),
  }));
  return 0;
}

async function cmdPlanDecide({ flags, deps = {}, action }) {
  const env = deps.env ?? process.env;
  const planId = strFlag(flags, "id");
  if (!planId) throw usageError(`adm plan ${action} needs --id <planId>`);
  const actor = strFlag(flags, "actor") ?? strFlag(flags, "by");
  if (!actor) throw usageError(`adm plan ${action} needs --actor <id>`);
  const reason = strFlag(flags, "reason") ?? null;
  const root = resolveWorkRoot({ root: strFlag(flags, "root"), env, home: deps.home });
  const now = resolveNowFlag(flags, deps);
  const plan = readResourcePlan({ root, env, home: deps.home, planId });
  if (!plan) {
    throw Object.assign(new Error(`plan 不存在：${planId}`), { code: "ADM_PLAN_NOT_FOUND" });
  }

  const ownsStore = !deps.attentionStore;
  let store = deps.attentionStore ?? null;
  let narrativeStore = null;
  let agentDb = null;
  let ownsNarrative = false;
  const itemId = admPlanAttentionItemId(planId);
  try {
    if (!store) {
      const { createCollabAttentionStore } = await import("../../lib/collab-attention-store.js");
      store = createCollabAttentionStore({ env });
    }
    const profile = deps.attentionProfile ?? resolveAttentionProfile({ env });
    await syncAdmPlanAttention({ store, root, env, home: deps.home, profile, now });
    const item = await store.getItem(itemId);
    if (!item) {
      throw Object.assign(
        new Error(`attention item ${itemId} 不存在（plan 状态 ${plan.status}）`),
        { code: "ADM_PLAN_ATTENTION_MISSING" },
      );
    }

    let agentMessageStore = null;
    if (deps.agentMessageStore !== undefined) {
      agentMessageStore = deps.agentMessageStore;
    } else {
      try {
        const mod = await import("../../lib/agent-message-store.js");
        const opened = mod.openAgentMessageDb({ env });
        agentDb = opened?.db ?? null;
        agentMessageStore = mod.createAgentMessageStore(opened.db);
      } catch {
        agentMessageStore = null;
      }
    }

    if (deps.narrativeStore !== undefined) {
      narrativeStore = deps.narrativeStore;
    } else if (flags["no-narrative"] !== true) {
      try {
        const mod = await import("../../lib/work-narrative-store.js");
        narrativeStore = mod.createWorkNarrativeStore({ env });
        ownsNarrative = Boolean(narrativeStore);
      } catch {
        narrativeStore = null;
      }
    }

    const { decideAttentionItem } = await import("../../lib/collab-attention-actions.js");
    const admPlanStore = deps.admPlanStore ?? createAdmResourcePlanStore({ root, env, home: deps.home });
    const result = await decideAttentionItem({
      store,
      narrativeStore,
      topicSink: null,
      agentMessageStore,
      admPlanStore,
      itemId,
      action,
      actor: { id: actor, email: /@/.test(actor) ? actor : null },
      reason,
      policies: deps.policies ?? [],
      collaborationOwners: deps.collaborationOwners ?? collaborationOwnersFromEnv(env),
      now,
    });
    const updatedPlan = readResourcePlan({ root, env, home: deps.home, planId }) ?? plan;
    out(deps)(JSON.stringify({
      ok: true,
      root,
      planId,
      action,
      idempotent: Boolean(result.idempotent),
      agentMessageId: result.agentMessageId ?? null,
      sourceResult: result.sourceResult ?? null,
      decision: result.action ?? null,
      item: result.item
        ? {
            itemId: result.item.itemId,
            kind: result.item.kind,
            status: result.item.status,
            owner: result.item.owner,
            deadlineAt: result.item.deadlineAt,
            decisionAction: result.item.decisionAction ?? null,
            decisionActor: result.item.decisionActor ?? null,
            agentMessageId: result.item.agentMessageId ?? null,
          }
        : null,
      plan: updatedPlan,
    }));
    return 0;
  } finally {
    if (ownsStore && store) {
      try { await store.close?.(); } catch { /* best-effort close */ }
    }
    if (ownsNarrative && narrativeStore) {
      try { await narrativeStore.close?.(); } catch { /* best-effort close */ }
    }
    try { agentDb?.close?.(); } catch { /* best-effort close */ }
  }
}

async function cmdTrain({ flags, deps = {} }) {
  const env = deps.env ?? process.env;
  const planArg = strFlag(flags, "plan");
  if (!planArg) throw usageError("adm train needs --plan <planId|plan.json>");
  const root = resolveWorkRoot({ root: strFlag(flags, "root"), env, home: deps.home });
  const now = resolveNowFlag(flags, deps);
  const gpuMinutes = flags["gpu-minutes"] !== undefined ? numberFlag(flags, "gpu-minutes", null) : null;
  const result = await runAdmTrain({
    root,
    env,
    home: deps.home,
    plan: planArg,
    gpuMinutes,
    trainer: deps.trainer ?? null,
    now,
  });
  out(deps)(JSON.stringify({ ok: true, root, ...result }));
  return 0;
}

export async function admMain(argv = [], deps = {}) {
  const { flags, positional } = parseArgs(Array.isArray(argv) ? argv : []);
  const sub = positional[0] ?? "help";
  try {
    if (sub === "help" || flags.help === true) {
      out(deps)(ADM_USAGE);
      return 0;
    }
    if (sub === "mode") return cmdMode({ flags, deps });
    if (sub === "dataset") {
      const action = positional[1] ?? "help";
      if (action === "build") return cmdDatasetBuild({ flags, deps });
      throw usageError(`unknown adm dataset action '${action}' (expected build)`);
    }
    if (sub === "registry") {
      const action = positional[1] ?? "help";
      if (action === "diff") return cmdRegistryDiff({ flags, deps });
      throw usageError(`unknown adm registry action '${action}' (expected diff)`);
    }
    if (sub === "adapter") {
      const action = positional[1] ?? "help";
      if (action === "register") return cmdAdapterRegister({ flags, deps });
      if (action === "promote") return cmdAdapterPromote({ flags, deps });
      if (action === "rollback") return cmdAdapterRollback({ flags, deps });
      throw usageError(`unknown adm adapter action '${action}' (expected register|promote|rollback)`);
    }
    if (sub === "plan") {
      const action = positional[1] ?? "help";
      if (action === "submit") return await cmdPlanSubmit({ flags, deps });
      if (action === "list") return cmdPlanList({ flags, deps });
      if (action === "show") return cmdPlanShow({ flags, deps });
      if (action === "approve") return await cmdPlanDecide({ flags, deps, action: "approve" });
      if (action === "reject") return await cmdPlanDecide({ flags, deps, action: "reject" });
      throw usageError(`unknown adm plan action '${action}' (expected submit|list|show|approve|reject)`);
    }
    if (sub === "train") return await cmdTrain({ flags, deps });
    throw Object.assign(new Error(`unknown adm subcommand '${sub}'`), { code: "UNKNOWN_COMMAND", exitCode: 2 });
  } catch (err) {
    errOut(deps)(JSON.stringify(errorPayload(err)));
    if (Number.isInteger(err?.exitCode)) return err.exitCode;
    return 1;
  }
}