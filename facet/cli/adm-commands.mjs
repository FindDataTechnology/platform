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
//   facet adm mode
//       Show the effective FACET_ADM mode (off | shadow | canary:<pct> | enforce).
//
// Output is one JSON object per line; errors are structured JSON on stderr.

import path from "node:path";
import { createWorkStore } from "../../packages/facet-kernel/src/work-store.js";
import { buildAdmDataset, ADM_DATASET_DEFAULT_THRESHOLDS } from "../../lib/adm-dataset.js";
import { admModeFromEnv, ADM_ENV_KEY } from "../../lib/capability-assembly-service.js";
import { resolveWorkRoot, resolveWorkSpace } from "./work-session.mjs";

export const ADM_USAGE = [
  "usage: facet adm <dataset build|mode> [options]",
  "",
  "  dataset build [--root <dir>] [--space <name>]",
  "                [--store postgres://user@host:5432/db]",
  "                [--since <iso|ms>] [--until <iso|ms>] [--domain <d>]",
  "                [--out <dir>] [--min-label-coverage 0.8]",
  "                [--max-ambiguity 0.15] [--max-rejected 0.05] [--json]",
  "                builds adm-dataset/1 (manifest.json + examples.jsonl) from",
  "                adm-decision/1 records and settlement facts; gates G1–G4",
  "                failing exits non-zero and writes no package",
  "  mode          show effective FACET_ADM mode (default off)",
  "",
  `environment: ${ADM_ENV_KEY}=off|shadow|canary:<0-100>|enforce`,
  "             FACET_ROOT / FACET_WORK_STORE_URL / FACET_WORK_SPACE",
].join("\n");

const BOOLEAN_FLAGS = new Set(["json", "help"]);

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
    throw Object.assign(new Error(`unknown adm subcommand '${sub}'`), { code: "UNKNOWN_COMMAND", exitCode: 2 });
  } catch (err) {
    errOut(deps)(JSON.stringify(errorPayload(err)));
    if (Number.isInteger(err?.exitCode)) return err.exitCode;
    return 1;
  }
}