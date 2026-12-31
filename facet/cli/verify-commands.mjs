// ── facet verify: the verification ability layer CLI ───────────────────────
//
// `lib/verify-abilities.js` is the single registry of objective evidence
// sources (ci-evidence / ui-evidence / metric-assertion). This command family
// exposes that registry and invokes the same deterministic evaluators the
// gate uses:
//
//   facet verify abilities [--json]
//   facet verify ability ci-evidence --workspace <dir> --change <changeId>
//         [--head <sha>] [--changed-file <path> ...] [--bundle <bundle.json>]
//   facet verify ability ui-evidence --bundle <bundle.json>
//         [--changed-file <path> ...]
//   facet verify ability metric-assertion --workspace <dir>
//         --metric <id> --op <op> --threshold <n> [--evidence <rel>]
//         [--change <changeId>] [--max-age-sec N] [--id <assertionId>] [--now <ts>]
//
// Recording a metric assertion from the existing facet-metrics layer stays in
// `scripts/tide-verify-metric.mjs` (one writer); this CLI evaluates recorded
// evidence through the ability registry, never re-running collectors or LLMs.

import { existsSync, readFileSync } from "node:fs";
import {
  listVerifyAbilities,
  evaluateVerifyAbility,
  verifyAbilityById,
  VERIFY_ABILITY_SCHEMA,
} from "../../lib/verify-abilities.js";

const USAGE = `usage: facet verify <abilities|ability> [options]

  facet verify abilities [--json]
  facet verify ability ci-evidence --workspace <dir> --change <changeId> [--head <sha>] [--changed-file <path> ...] [--bundle <bundle.json>] [--json]
  facet verify ability ui-evidence --bundle <bundle.json> [--changed-file <path> ...] [--json]
  facet verify ability metric-assertion --workspace <dir> --metric <id> --op <op> --threshold <n> [--evidence <rel>] [--change <changeId>] [--max-age-sec N] [--id <id>] [--now <ts>] [--json]
`;

function parse(argv) {
  const values = new Map();
  const booleans = new Set();
  const positionals = [];
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--") {
      positionals.push(...argv.slice(i + 1));
      break;
    }
    if (arg.startsWith("--")) {
      const name = arg.slice(2);
      const next = argv[i + 1];
      if (next !== undefined && !next.startsWith("--")) {
        if (!values.has(name)) values.set(name, []);
        values.get(name).push(next);
        i += 1;
      } else {
        booleans.add(name);
      }
      continue;
    }
    positionals.push(arg);
  }
  return {
    positionals,
    has: (name) => booleans.has(name) || values.has(name),
    values: (name) => values.get(name) ?? [],
    value: (name, fallback = null) => {
      const list = values.get(name);
      return list && list.length > 0 ? list[list.length - 1] : fallback;
    },
  };
}

function parseNow(raw) {
  if (raw === null) return { ok: true, now: Date.now() };
  const ms = /^\d+$/.test(String(raw)) ? Number(raw) : Date.parse(String(raw));
  if (!Number.isFinite(ms)) return { ok: false, error: `--now is not a timestamp or epoch ms: ${raw}` };
  return { ok: true, now: ms };
}

function usageError(message, json) {
  if (json) console.log(JSON.stringify({ ok: false, code: 2, error: message }));
  else console.error(`facet verify: ${message}`);
  return 2;
}

export async function verifyAbilities({ json = false, out = console.log } = {}) {
  const abilities = listVerifyAbilities();
  if (json) {
    out(JSON.stringify({ ok: true, schema: VERIFY_ABILITY_SCHEMA, abilities }, null, 2));
    return 0;
  }
  out(`facet verify abilities · schema=${VERIFY_ABILITY_SCHEMA} · ${abilities.length} registered`);
  for (const a of abilities) {
    out(`  ${a.id.padEnd(18)} ${a.title}`);
    out(`    evidence: ${a.evidenceSchema}  gateCheck: ${a.gateCheckId}  acceptanceKind: ${a.acceptanceKind ?? "—"}`);
    out(`    ${a.summary}`);
  }
  return 0;
}

export async function verifyAbility({ id, argv = [], json = false, out = console.log } = {}) {
  const parsed = parse(argv);
  const ability = verifyAbilityById(id);
  if (!ability) {
    return usageError(`unknown verify ability "${id}" (known: ${listVerifyAbilities().map((a) => a.id).join(", ")})`, json);
  }
  const workspace = parsed.value("workspace");
  const changeId = parsed.value("change");
  const nowParsed = parseNow(parsed.value("now"));
  if (!nowParsed.ok) return usageError(nowParsed.error, json);

  let input;
  if (id === "ci-evidence") {
    if (!workspace) return usageError("--workspace <dir> is required for ci-evidence", json);
    if (!changeId) return usageError("--change <changeId> is required for ci-evidence", json);
    input = {
      workspace,
      changeId,
      headSha: parsed.value("head"),
      changedFiles: parsed.values("changed-file"),
      bundlePath: parsed.value("bundle"),
      acceptableCommits: parsed.values("acceptable-commit"),
    };
  } else if (id === "ui-evidence") {
    const bundleFile = parsed.value("bundle");
    if (!bundleFile) return usageError("--bundle <bundle.json> is required for ui-evidence", json);
    if (!existsSync(bundleFile)) return usageError(`bundle file not found: ${bundleFile}`, json);
    let bundle;
    try {
      bundle = JSON.parse(readFileSync(bundleFile, "utf8"));
    } catch (err) {
      return usageError(`bundle is not valid JSON: ${err?.message ?? err}`, json);
    }
    input = { bundle, changedFiles: parsed.values("changed-file") };
  } else if (id === "metric-assertion") {
    if (!workspace) return usageError("--workspace <dir> is required for metric-assertion", json);
    const metric = parsed.value("metric");
    const op = parsed.value("op");
    const thresholdRaw = parsed.value("threshold");
    if (!metric) return usageError("--metric <id> is required for metric-assertion", json);
    if (!op) return usageError("--op <op> is required for metric-assertion", json);
    if (thresholdRaw === null) return usageError("--threshold <number> is required for metric-assertion", json);
    const maxAgeRaw = parsed.value("max-age-sec");
    input = {
      workspace,
      changeId,
      now: nowParsed.now,
      assertion: {
        id: parsed.value("id"),
        kind: "metric-assertion",
        metric,
        op,
        threshold: Number(thresholdRaw),
        ...(maxAgeRaw !== null ? { maxAgeSec: Number(maxAgeRaw) } : {}),
        ...(parsed.value("evidence") ? { evidence: parsed.value("evidence") } : {}),
      },
    };
  }

  const result = evaluateVerifyAbility(id, input);
  if (json) {
    out(JSON.stringify(result, null, 2));
  } else {
    const status = result.status ?? (result.ok ? "pass" : "fail");
    out(`verify ability: ${id}`);
    out(`  status: ${status}`);
    if (result.detail) out(`  detail: ${result.detail}`);
    if (result.code) out(`  code: ${result.code}`);
    if (Array.isArray(result.errors) && result.errors.length > 0) {
      for (const e of result.errors) out(`  ✗ ${typeof e === "string" ? e : JSON.stringify(e)}`);
    }
    if (Array.isArray(result.storyEvidence) && result.storyEvidence.length > 0) {
      for (const e of result.storyEvidence) out(`  evidence: ${e.storyId}.${e.scenarioId} ← ${e.path}`);
    }
    if (result.proof) out(`  proof: ${JSON.stringify(result.proof)}`);
  }
  return result.ok === true ? 0 : 1;
}

export async function verifyMain(argv = [], deps = {}) {
  const parsed = parse(argv);
  const json = parsed.has("json");
  const out = deps.out ?? console.log;
  const sub = parsed.positionals[0] ?? "help";
  if (parsed.has("help") || sub === "help") {
    out(USAGE.trimEnd());
    return 0;
  }
  if (sub === "abilities") return verifyAbilities({ json, out });
  if (sub === "ability" || sub === "run") {
    const id = parsed.positionals[1] ?? parsed.value("id");
    if (!id) return usageError("ability id is required: facet verify ability <id> ...", json);
    return verifyAbility({ id, argv, json, out });
  }
  return usageError(`unknown subcommand "${sub}" — use abilities|ability`, json);
}
