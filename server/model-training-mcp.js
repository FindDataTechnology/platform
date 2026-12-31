// ── Model Training MCP server (model-training-toolkit/1) ───────────────────
//
// Thin stdio MCP bridge for the model-training Pack toolkit. It exposes:
//   1. the versioned model-training ontology + artifact/event validation;
//   2. the Pack memory recipe (typed memory over fd-memory);
//   3. an allowlisted wrapper around the external bench_obs.py training loop;
//   4. read-only toolkit/pack status.
//
// It does not copy training logic or store model weights. Real export/training/
// evaluation execution stays in the external bench_obs CLI; when that CLI is not
// configured the tool returns an explicit error instead of fabricating results.

import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { ListToolsRequestSchema, CallToolRequestSchema } from "@modelcontextprotocol/sdk/types.js";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PACK_DIR = path.join(REPO_ROOT, "packs", "model-training");
const ONTOLOGY_PATH = path.join(PACK_DIR, "ontology", "model-training-ontology.json");
const MEMORY_RECIPE_PATH = path.join(PACK_DIR, "memory", "memory-recipe.json");
const MANIFEST_PATH = path.join(PACK_DIR, "manifest.json");

export const ALLOWED_CLI_COMMANDS = Object.freeze([
  "export-training",
  "validate-export",
  "assess-export",
  "package-export",
  "validate-package",
  "index-exports",
  "merge-export",
  "diff-export",
  "prepare-training-job",
  "run-training-job",
  "export-eval-set",
  "validate-eval-set",
  "build-eval-report",
  "run-eval",
  "apply-eval-gate",
  "rollback-adapter",
  "adapter-status",
  "validate-adapter-registry",
  "resolve-active-adapter",
]);

export const TOOLS = [
  {
    name: "model_training_toolkit_info",
    description:
      "Read-only status of the model-training Pack toolkit: declared toolkits/MCP servers, memory scope, ontology version/counts, and whether the external training CLI is available.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "model_training_ontology",
    description:
      "Return the versioned model-training ontology (entities, relations, events, event contract, measurement units, lifecycle, guardrails). Optionally select one section.",
    inputSchema: {
      type: "object",
      properties: {
        section: {
          type: "string",
          enum: ["all", "entities", "relations", "events", "event_contract", "measurement", "lifecycle", "guardrails"],
          description: "Section to return (default all).",
        },
      },
    },
  },
  {
    name: "model_training_ontology_validate",
    description:
      "Validate a training artifact or event against the model-training ontology: required entity fields by artifact kind, plus event contract (event_type closed set, occurred_at/ends_at, external_key prefix). Never fabricates missing values.",
    inputSchema: {
      type: "object",
      properties: {
        artifact_kind: {
          type: "string",
          enum: ["auto", "training_dataset", "training_package", "training_job", "training_run", "eval_set", "eval_report", "adapter", "gate_decision", "event"],
          description: "Entity kind, or auto to infer from schema.",
        },
        artifact: { type: "object", description: "Artifact JSON object to validate." },
        path: { type: "string", description: "Optional absolute artifact JSON path (used when artifact is omitted)." },
      },
    },
  },
  {
    name: "model_training_memory_recipe",
    description:
      "Return the Pack memory recipe over fd-memory: five typed memories (run/decision/evidence/preference/artifact_index), page namespaces, write policy, retention and scenario recipes.",
    inputSchema: {
      type: "object",
      properties: {
        type: {
          type: "string",
          enum: ["run_memory", "decision_memory", "evidence_memory", "preference_memory", "artifact_index"],
          description: "Optional single memory type.",
        },
      },
    },
  },
  {
    name: "model_training_cli",
    description:
      "Run an allowlisted bench_obs.py training-loop command (export/package/job/eval/gate/adapter registry). Arguments are passed as argv without a shell; command output is returned verbatim. Requires MODEL_TRAINING_CLI (or an auto-discovered bench_obs.py).",
    inputSchema: {
      type: "object",
      required: ["command"],
      properties: {
        command: { type: "string", enum: [...ALLOWED_CLI_COMMANDS] },
        args: { type: "array", items: { type: "string" }, description: "Extra argv passed verbatim after the subcommand." },
        timeout_ms: { type: "number", description: "Timeout in ms (default 300000, max 3600000)." },
      },
    },
  },
];

function textResult(payload, { isError = false } = {}) {
  return {
    content: [{ type: "text", text: JSON.stringify(payload) }],
    ...(isError ? { isError: true } : {}),
  };
}

function errorResult(code, message, details = undefined) {
  return textResult({ ok: false, error: code, message, ...(details !== undefined ? { details } : {}) }, { isError: true });
}

function readJsonFile(file, label) {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch (err) {
    throw Object.assign(new Error(`cannot read ${label} at ${file}: ${err?.message ?? err}`), { code: "PACK_ASSET_UNREADABLE" });
  }
}

function loadOntology() {
  return readJsonFile(ONTOLOGY_PATH, "ontology");
}

function loadMemoryRecipe() {
  return readJsonFile(MEMORY_RECIPE_PATH, "memory recipe");
}

function loadPackManifest() {
  return readJsonFile(MANIFEST_PATH, "pack manifest");
}

function trimmed(v) {
  return typeof v === "string" ? v.trim() : "";
}

export function resolveModelTrainingCli({ env = process.env } = {}) {
  const candidates = [];
  for (const key of ["MODEL_TRAINING_CLI", "BENCH_OBS_CLI"]) {
    const raw = trimmed(env?.[key]);
    if (!raw) continue;
    const resolved = path.resolve(raw);
    candidates.push(existsSync(resolved) && path.extname(resolved) === "" ? path.join(resolved, "scripts", "bench_obs.py") : resolved);
  }
  const roots = [
    trimmed(env?.BENCH_OBS_ROOT),
    path.resolve(REPO_ROOT, "..", "zhiyantai-internal-ability-obs-20261229"),
    path.resolve(REPO_ROOT, "..", "zhiyantai-internal-obs-p0-wt"),
    path.join(os.homedir(), "finddata", "zhiyantai-internal-ability-obs-20261229"),
    path.join(os.homedir(), "finddata", "zhiyantai-internal-obs-p0-wt"),
  ];
  for (const root of roots) {
    if (root) candidates.push(path.join(root, "scripts", "bench_obs.py"));
  }
  for (const candidate of candidates) {
    if (candidate && existsSync(candidate)) return candidate;
  }
  return null;
}

export function resolveModelTrainingPython({ env = process.env, cliPath = null } = {}) {
  const explicit = trimmed(env?.MODEL_TRAINING_PYTHON);
  if (explicit) return explicit;
  const candidates = [
    path.join(os.homedir(), ".facet", "venvs", "model-training", "bin", "python"),
  ];
  if (cliPath) {
    const projectRoot = path.dirname(path.dirname(cliPath));
    candidates.push(path.join(projectRoot, ".venv", "bin", "python"));
    candidates.push(path.join(projectRoot, "venv", "bin", "python"));
  }
  for (const candidate of candidates) {
    if (candidate && existsSync(candidate)) return candidate;
  }
  return "python3";
}

function truncateOutput(text, max = 200000) {
  if (typeof text !== "string" || text.length <= max) return text;
  return `${text.slice(0, max)}\n...[truncated ${text.length - max} chars]`;
}

function runCli({ command, args = [], env = process.env, cliPath, pythonPath, timeoutMs = 300000 } = {}) {
  return new Promise((resolve) => {
    const argv = [cliPath, command, ...args];
    const cwd = path.dirname(path.dirname(cliPath));
    const child = spawn(pythonPath, argv, {
      cwd,
      env: {
        ...env,
        PYTHONUNBUFFERED: "1",
        PYTHONPATH: [cwd, env?.PYTHONPATH].filter(Boolean).join(path.delimiter),
      },
      shell: false,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    let finished = false;
    const timer = setTimeout(() => {
      if (finished) return;
      finished = true;
      try { child.kill("SIGTERM"); } catch { /* best-effort */ }
      resolve({
        ok: false,
        error: "MODEL_TRAINING_CLI_TIMEOUT",
        message: `bench_obs.py ${command} timed out after ${timeoutMs}ms`,
        stdout: truncateOutput(stdout),
        stderr: truncateOutput(stderr),
      });
    }, timeoutMs);
    child.stdout.on("data", (chunk) => { stdout += String(chunk); });
    child.stderr.on("data", (chunk) => { stderr += String(chunk); });
    child.on("error", (err) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      resolve({
        ok: false,
        error: "MODEL_TRAINING_CLI_SPAWN_FAILED",
        message: String(err?.message ?? err),
        stdout: truncateOutput(stdout),
        stderr: truncateOutput(stderr),
      });
    });
    child.on("close", (code, signal) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      resolve({
        ok: code === 0,
        command,
        args,
        exitCode: code,
        signal: signal ?? null,
        stdout: truncateOutput(stdout),
        stderr: truncateOutput(stderr),
      });
    });
  });
}

const SCHEMA_TO_KIND = Object.freeze({
  "bench-observation-training-job.v1": "training_job",
  "bench-observation-training-run.v1": "training_run",
  "bench-observation-eval-report.v1": "eval_report",
  "bench-observation-eval-set-manifest.v1": "eval_set",
  "bench-observation-adapter.v1": "adapter",
  "bench-observation-adapter-gate.v1": "gate_decision",
});

function inferArtifactKind(artifact) {
  const schema = trimmed(artifact?.schema);
  if (schema && SCHEMA_TO_KIND[schema]) return SCHEMA_TO_KIND[schema];
  if (artifact?.package_id && artifact?.readiness && artifact?.source) return "training_package";
  if (artifact?.dataset_id && artifact?.files && artifact?.counts) return "training_dataset";
  if (artifact?.event_type) return "event";
  return "unknown";
}

function validateEventContract(event, ontology) {
  const errors = [];
  const contract = ontology.event_contract ?? {};
  const allowed = new Set(Array.isArray(contract.event_types) ? contract.event_types : []);
  const eventType = trimmed(event?.event_type);
  if (!eventType) {
    errors.push({ field: "event_type", reason: "required" });
  } else if (!allowed.has(eventType)) {
    errors.push({ field: "event_type", reason: "not_in_closed_set", allowed: [...allowed] });
  }
  const occurred = trimmed(event?.occurred_at);
  if (!occurred) {
    errors.push({ field: "occurred_at", reason: "required" });
  } else if (Number.isNaN(Date.parse(occurred))) {
    errors.push({ field: "occurred_at", reason: "invalid_iso8601" });
  }
  const ends = trimmed(event?.ends_at);
  if (ends) {
    if (Number.isNaN(Date.parse(ends))) errors.push({ field: "ends_at", reason: "invalid_iso8601" });
    else if (!Number.isNaN(Date.parse(occurred)) && Date.parse(ends) < Date.parse(occurred)) {
      errors.push({ field: "ends_at", reason: "before_occurred_at" });
    }
  }
  const key = trimmed(event?.external_key);
  const expectedPrefix = eventType ? `event:${eventType}:` : "event:<event_type>:";
  if (!key) {
    errors.push({ field: "external_key", reason: "required", expected_prefix: expectedPrefix });
  } else if (!eventType || !key.startsWith(expectedPrefix)) {
    errors.push({ field: "external_key", reason: "bad_prefix", expected_prefix: expectedPrefix });
  }
  if (eventType && allowed.has(eventType)) {
    const eventDef = (ontology.events ?? []).find((e) => e.type === eventType);
    for (const req of eventDef?.payload_required ?? []) {
      if (event?.payload && typeof event.payload === "object" && !Object.hasOwn(event.payload, req)) {
        errors.push({ field: `payload.${req}`, reason: "required_for_event" });
      }
    }
  }
  return errors;
}

export function validateArtifactAgainstOntology(artifact, { kind = "auto", ontology = loadOntology() } = {}) {
  if (!artifact || typeof artifact !== "object" || Array.isArray(artifact)) {
    return { ok: false, entity_kind: kind, errors: [{ field: "$", reason: "artifact_must_be_object" }] };
  }
  const entityKind = kind && kind !== "auto" ? kind : inferArtifactKind(artifact);
  if (entityKind === "event") {
    const errors = validateEventContract(artifact, ontology);
    return { ok: errors.length === 0, entity_kind: "event", ontology_version: ontology.version, errors };
  }
  const entity = (ontology.entities ?? []).find((e) => e.type === entityKind);
  if (!entity) {
    return {
      ok: false,
      entity_kind: entityKind,
      ontology_version: ontology.version,
      errors: [{ field: "artifact_kind", reason: "unknown_entity_kind", allowed: (ontology.entities ?? []).map((e) => e.type).concat("event") }],
    };
  }
  const errors = [];
  for (const field of entity.required_fields ?? []) {
    if (!Object.hasOwn(artifact, field) || artifact[field] === undefined) {
      errors.push({ field, reason: "required" });
    }
  }
  // A payload that is explicitly an event still has to satisfy the event gate.
  if (artifact.event_type) {
    for (const e of validateEventContract(artifact, ontology)) errors.push({ ...e, from: "event_contract" });
  }
  return {
    ok: errors.length === 0,
    entity_kind: entityKind,
    ontology_version: ontology.version,
    checked_required_fields: entity.required_fields ?? [],
    errors,
  };
}

function allowedToolsFromEnv(env) {
  const raw = trimmed(env?.FACET_PACK_ALLOW_TOOLS);
  if (!raw) return null;
  const set = new Set(raw.split(",").map((s) => s.trim()).filter(Boolean));
  return set.size ? set : null;
}

export async function runTool({ name, args = {}, env = process.env, cliRunner = runCli } = {}) {
  const allowed = allowedToolsFromEnv(env);
  if (allowed && !allowed.has(name)) {
    return errorResult("TOOL_NOT_ALLOWED", `${name} is not in FACET_PACK_ALLOW_TOOLS`);
  }
  try {
    if (name === "model_training_toolkit_info") {
      const manifest = loadPackManifest();
      const ontology = loadOntology();
      const cliPath = resolveModelTrainingCli({ env });
      const pythonPath = cliPath ? resolveModelTrainingPython({ env, cliPath }) : null;
      return textResult({
        ok: true,
        pack: { id: manifest.id, version: manifest.version },
        toolkits: (manifest.toolkits ?? []).map((t) => ({ id: t.id, title: t.title, mcpServers: t.mcpServers })),
        mcpServers: (manifest.mcpServers ?? []).map((m) => ({ registryName: m.registryName, tools: m.allowTools ?? null })),
        memory: manifest.memory ?? null,
        ontology: {
          schema: ontology.schema,
          version: ontology.version,
          entities: (ontology.entities ?? []).length,
          relations: (ontology.relations ?? []).length,
          events: (ontology.events ?? []).length,
          event_contract: ontology.event_contract?.write_gate ?? null,
        },
        memory_recipe: { schema: "model-training-memory-recipe/1", types: 5 },
        cli: {
          available: Boolean(cliPath),
          path: cliPath,
          python: pythonPath,
          allowed_commands: [...ALLOWED_CLI_COMMANDS],
        },
      });
    }

    if (name === "model_training_ontology") {
      const ontology = loadOntology();
      const section = trimmed(args?.section) || "all";
      if (section === "all") return textResult({ ok: true, ...ontology });
      if (!Object.hasOwn(ontology, section)) {
        return errorResult("ONTOLOGY_SECTION_NOT_FOUND", `unknown ontology section: ${section}`);
      }
      return textResult({ ok: true, schema: ontology.schema, version: ontology.version, section, value: ontology[section] });
    }

    if (name === "model_training_memory_recipe") {
      const recipe = loadMemoryRecipe();
      const type = trimmed(args?.type);
      if (!type) return textResult({ ok: true, ...recipe });
      const hit = (recipe.types ?? []).find((entry) => entry.type === type);
      if (!hit) return errorResult("MEMORY_TYPE_NOT_FOUND", `unknown memory type: ${type}`, { types: (recipe.types ?? []).map((t) => t.type) });
      return textResult({ ok: true, schema: recipe.schema, version: recipe.version, type: hit });
    }

    if (name === "model_training_ontology_validate") {
      let artifact = args?.artifact;
      if ((!artifact || typeof artifact !== "object") && trimmed(args?.path)) {
        const file = path.resolve(trimmed(args.path));
        if (!existsSync(file)) return errorResult("ARTIFACT_NOT_FOUND", `artifact file not found: ${file}`);
        artifact = readJsonFile(file, "artifact");
      }
      if (!artifact || typeof artifact !== "object" || Array.isArray(artifact)) {
        return errorResult("ARTIFACT_REQUIRED", "provide artifact object or absolute path to a JSON file");
      }
      const result = validateArtifactAgainstOntology(artifact, { kind: trimmed(args?.artifact_kind) || "auto" });
      return textResult(result, { isError: !result.ok });
    }

    if (name === "model_training_cli") {
      const command = trimmed(args?.command);
      if (!ALLOWED_CLI_COMMANDS.includes(command)) {
        return errorResult("CLI_COMMAND_NOT_ALLOWED", `command must be one of: ${ALLOWED_CLI_COMMANDS.join(", ")}`);
      }
      const cliArgs = Array.isArray(args?.args) ? args.args.map((v) => String(v)) : [];
      const cliPath = resolveModelTrainingCli({ env });
      if (!cliPath) {
        return errorResult(
          "MODEL_TRAINING_CLI_NOT_CONFIGURED",
          "bench_obs.py not found; set MODEL_TRAINING_CLI (or BENCH_OBS_CLI) to the external training loop CLI script",
        );
      }
      const pythonPath = resolveModelTrainingPython({ env, cliPath });
      const timeout = Math.min(3600000, Math.max(1000, Number(args?.timeout_ms) || 300000));
      const out = await cliRunner({ command, args: cliArgs, env, cliPath, pythonPath, timeoutMs: timeout });
      return textResult(out, { isError: !out.ok });
    }

    return errorResult("UNKNOWN_TOOL", `unknown tool: ${name}`);
  } catch (err) {
    return errorResult(err?.code ?? "MODEL_TRAINING_TOOL_FAILED", String(err?.message ?? err));
  }
}

export function createServer({ env = process.env } = {}) {
  const server = new Server(
    { name: "model-training", version: "1.0.0" },
    { capabilities: { tools: {} } },
  );
  const allowed = allowedToolsFromEnv(env);
  const visibleTools = allowed ? TOOLS.filter((tool) => allowed.has(tool.name)) : TOOLS;
  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: visibleTools }));
  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const { name, arguments: args } = request.params;
    return runTool({ name, args: args ?? {}, env });
  });
  return server;
}

async function run() {
  // A stdio child must never let logs write onto stdout (MCP frame channel).
  console.log = (...args) => console.error(...args);
  const server = createServer();
  await server.connect(new StdioServerTransport());
}

const launchedDirectly = (() => {
  try {
    return process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
  } catch {
    return false;
  }
})();

if (launchedDirectly) {
  run().catch((err) => {
    console.error("[model-training-mcp] failed to start:", err);
    process.exit(1);
  });
}