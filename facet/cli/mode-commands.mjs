// facet mode CLI: list / show / validate / use development-mode plugins (tide-development-mode/1).

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DEV_MODE_SCHEMA, activeDevModeFile, findDefaultDevModeId, listDevModes, loadDevModeSnapshot, readActiveDevModeSelector, resolveDevModeSelection, resolveDevModesDir, summarizeDevMode } from "../../lib/development-modes.js";
import { recommendDevModes } from "../../lib/development-mode-recommend.js";
import { compareDevModeExplanations, diffDevModeFromDefault, explainDevMode } from "../../lib/development-mode-explain.js";
import { resolveTemplate, publishTemplate } from "../../lib/object-templates/store.js";
import { upgradeModeDocuments } from "../../lib/development-document-upgrade.js";
import { buildPackInventory, resolveAbilityBinding } from "../../lib/development-bindings.js";
import { loadModeHistory, loadModeHistoryRecords } from "../../lib/development-mode-stats.js";
import {
  defaultExperimentsFile,
  experimentStatus,
  experimentReport,
  loadExperiments,
  saveExperiments,
  startExperiment,
  stopExperiment,
} from "../../lib/development-mode-experiments.js";
import {
  checkModeUpdates,
  loadPublicKeys,
  publishBundleToRegistry,
  readAssetBytes,
  readRegistry,
  resolveInstallPlan,
  verifyAndParseBundle,
} from "../../lib/development-mode-market.js";
import { buildModeScorecards } from "../../lib/tide-evaluation.js";
import { buildTideHealth, ackAlert, clearAlertAck, loadAlertState, resolveAlertStateFile } from "../../lib/tide-monitoring.js";
import { notifyTideAlerts, resolveNotifyStateFile } from "../../lib/tide-alert-notify.js";
import { loadDispatchHealth } from "../../lib/tide-dispatch-health.js";
import { listWorkstreamModeDrifts, migrateWorkstreamMode, resolveModeEvaluationProfile, validateModeContract } from "../../lib/tide-mode-lifecycle.js";
import { recommendModesForTask } from "../../lib/tide-mode-router.js";
import { benchmarkTagsOf, createBenchmarkPlan, evaluateBenchmarkReport, tagRunForBenchmark, validateBenchmarkPlan } from "../../lib/tide-mode-benchmark.js";
import { loadBenchmarkRecords, runBaselineRow, runBenchmarkBatch, selectBenchmarkRows, benchmarkStoreDir, saveBenchmarkPlan, saveBenchmarkReport } from "../../lib/tide-benchmark-runner.js";
import { readSprintRecord, saveSprintRecord } from "../../lib/facet-sprint.js";
import { inferTaskProfile, normalizeTaskProfile } from "../../lib/tide-task-profile.js";
import { readTideEvents, resolveTideTelemetryFile, summarizeTideEvents } from "../../lib/tide-telemetry.js";
import { listWorkstreams } from "../../lib/tide-workstreams.js";

const BOOLEAN_FLAGS = new Set(["json", "help", "no-history", "force", "require-signature", "allow-unsigned", "clear", "activate", "auto-apply", "strict-abilities", "strict", "write", "verbose", "apply", "all", "list-acks", "dry-run", "force", "notify", "force-notify"]);
const USAGE = [
  "facet mode list [--verbose] [--repo .] [--dir modes dir] [--file active-mode-file]",
  "facet mode init <id> [--from fast-sprint] [--name ...] [--description ...] [--version 0.1.0] [--repo .] [--dir modes dir] [--force]",
  "facet mode show [--id <id>] [--repo .] [--dir modes dir]",
  "facet mode explain [<id>] [--strict] [--repo .] [--dir modes dir]",
  "facet mode compare [id ...] [--ids a,b] [--strict] [--repo .] [--dir modes dir]",
  "facet mode validate [--id fast-sprint] [--strict-abilities] [--repo .] [--dir modes dir]",
  "facet mode upgrade-documents [--id fast-sprint] [--to <templateId@version>] [--write] [--repo .] [--dir modes dir]",
  "facet mode recommend [--goal \"...\"] [--strategy balanced|reliability|speed] [--repo .] [--dir modes dir] [--sprint-dir dir] [--no-history]",
  "facet mode export <id> [--out file] [--repo .] [--dir modes dir]",
  "facet mode import <bundle-file> [--id newId] [--force] [--repo .] [--dir modes dir]",
  "facet mode stats [--sprint-dir dir]",
  "facet mode scorecards [--no-history] [--out file]",
  "facet mode monitor [--out file] [--ack-alert <id>] [--unack-alert <id>] [--hours 24] [--note text] [--list-acks] [--notify] [--channels webhook,email] [--notify-hours 6] [--force-notify]",
  "facet mode doctor [--id workstream-id] [--apply] [--all]",
  "facet mode route [--goal \"...\"] [--profile json] [--strategy balanced|reliability|speed] [--repo .] [--no-history]",
  "facet mode benchmark plan --id <id> --tasks tasks.json [--arms fast-sprint,spec-driven] [--samples 3] [--out plan.json] [--repo .]",
  "facet mode benchmark report --plan plan.json [--out report.json] [--sprint-dir dir]",
  "facet mode benchmark tag --plan plan.json --run <runId> --task <taskId> --arm <armId> [--sample 1] [--packet pkt-001] [--sprint-dir dir]",
  "facet mode benchmark run --plan plan.json [--task id] [--arm id] [--sample n] [--limit n] [--concurrency 4] [--harness doubao] [--timeout-ms ms] [--verify-command cmd] [--bench-dir dir] [--dry-run] [--force]",
  "facet mode use <id|none|auto> [--repo .] [--dir modes dir] [--file active-mode-file]",
  "facet mode experiment start <id> --modes bdd,tdd [--goal \"...\"] [--strategy balanced|reliability|speed] [--min-samples 3] [--fallback-mode fast-sprint] [--guardrail-min-completion-rate 0.5] [--guardrail-max-retry-rate 0.8] [--guardrail-max-attention-rate 0.6] [--experiments-file file] [--activate] [--repo .] [--dir modes dir] [--file active-mode-file]",
  "facet mode experiment status [--id exp-id] [--sprint-dir dir] [--experiments-file file]",
  "facet mode experiment stop [<id>] [--auto-apply] [--sprint-dir dir] [--experiments-file file] [--repo .] [--dir modes dir] [--file active-mode-file]",
  "facet mode experiment apply [<id>] [--sprint-dir dir] [--experiments-file file] [--repo .] [--dir modes dir] [--file active-mode-file]",
  "facet mode experiment report [<id>] [--out file] [--sprint-dir dir] [--experiments-file file]",
  "facet mode market publish <id> --out-dir dir [--base-url url] [--key private.pem] [--key-id id] [--repo .] [--dir modes dir]",
  "facet mode market list --registry <url|file>",
  "facet mode market install <id> --registry <url|file> [--version range] [--force] [--repo .] [--dir modes dir] [--public-key pem] [--key-id id] [--require-signature]",
  "facet mode market check [<id>] --registry <url|file> [--repo .] [--dir modes dir]",
  "facet mode market update [<id>] --registry <url|file> [--repo .] [--dir modes dir] [--public-key pem] [--key-id id] [--require-signature]",
];

function parseModeArgs(argv) {
  const flags = {};
  const positional = [];
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (typeof token !== "string") continue;
    if (token === "--") { positional.push(...argv.slice(i + 1)); break; }
    if (token.startsWith("--")) {
      const eq = token.indexOf("=");
      const name = eq >= 0 ? token.slice(2, eq) : token.slice(2);
      if (BOOLEAN_FLAGS.has(name)) {
        flags[name] = eq >= 0 ? token.slice(eq + 1) !== "false" : true;
        continue;
      }
      let value;
      if (eq >= 0) value = token.slice(eq + 1);
      else if (i + 1 < argv.length) { value = argv[i + 1]; i += 1; }
      else throw Object.assign(new Error("missing value for --" + name), { code: "USAGE" });
      flags[name] = value;
    } else positional.push(token);
  }
  return { flags, positional };
}

function errorOf(err) {
  return { code: err?.code ?? "DEV_MODE_ERROR", message: err?.message ?? String(err), ...(err?.details ? { details: err.details } : {}) };
}

function defaultActiveFile() {
  return activeDevModeFile({ env: process.env });
}

function selectionEnvFor(activeFile) {
  if (!activeFile || path.resolve(activeFile) === path.resolve(defaultActiveFile())) return process.env;
  return { ...process.env, TIDE_DISPATCH_DIR: path.dirname(path.resolve(activeFile)), TIDE_DEV_MODE: "", TIDE_SPRINT_DEV_MODE: "" };
}

function activeFileOf(flags) {
  return flags.file ? path.resolve(String(flags.file)) : defaultActiveFile();
}

function experimentsFileOf(flags) {
  return flags["experiments-file"] ? path.resolve(String(flags["experiments-file"])) : defaultExperimentsFile();
}

function readActiveMode(file) {
  try {
    const value = fs.readFileSync(file, "utf8").trim();
    return value || null;
  } catch {
    return null;
  }
}

function writeActiveMode(file, id) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, `${id}\n`, "utf8");
  fs.renameSync(tmp, file);
}

const MODE_BUNDLE_SCHEMA = "tide-development-mode-bundle/1";
const MAX_BUNDLE_FILES = 200;
const MAX_BUNDLE_BYTES = 5 * 1024 * 1024;

function readModeDirFiles(rootDir) {
  const files = {};
  let count = 0;
  let totalBytes = 0;
  const walk = (dir, relBase) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name.startsWith(".")) continue;
      const rel = relBase ? `${relBase}/${entry.name}` : entry.name;
      const abs = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(abs, rel);
        continue;
      }
      if (!entry.isFile()) continue;
      const buf = fs.readFileSync(abs);
      count += 1;
      totalBytes += buf.length;
      if (count > MAX_BUNDLE_FILES) throw Object.assign(new Error(`mode bundle exceeds ${MAX_BUNDLE_FILES} files`), { code: "DEV_MODE_BUNDLE_TOO_LARGE" });
      if (totalBytes > MAX_BUNDLE_BYTES) throw Object.assign(new Error("mode bundle exceeds 5MB"), { code: "DEV_MODE_BUNDLE_TOO_LARGE" });
      if (buf.includes(0)) throw Object.assign(new Error(`binary mode asset is not supported: ${rel}`), { code: "DEV_MODE_BUNDLE_BINARY" });
      files[rel] = buf.toString("utf8");
    }
  };
  walk(rootDir, "");
  return { files, count, totalBytes };
}

function validateBundleFiles(files) {
  if (!files || typeof files !== "object" || Array.isArray(files)) throw Object.assign(new Error("bundle.files must be an object"), { code: "DEV_MODE_BUNDLE_INVALID" });
  const keys = Object.keys(files);
  if (!keys.length || !Object.hasOwn(files, "mode.json")) throw Object.assign(new Error("bundle.files must contain mode.json"), { code: "DEV_MODE_BUNDLE_INVALID" });
  if (keys.length > MAX_BUNDLE_FILES) throw Object.assign(new Error(`mode bundle exceeds ${MAX_BUNDLE_FILES} files`), { code: "DEV_MODE_BUNDLE_TOO_LARGE" });
  let total = 0;
  for (const rel of keys) {
    const normalized = rel.replace(/\\/g, "/");
    if (!normalized || path.isAbsolute(normalized) || normalized.split("/").includes("..") || normalized.startsWith("/")) {
      throw Object.assign(new Error(`unsafe file path in mode bundle: ${rel}`), { code: "DEV_MODE_BUNDLE_INVALID" });
    }
    if (typeof files[rel] !== "string") throw Object.assign(new Error(`bundle file must be text: ${rel}`), { code: "DEV_MODE_BUNDLE_INVALID" });
    total += Buffer.byteLength(files[rel], "utf8");
  }
  if (total > MAX_BUNDLE_BYTES) throw Object.assign(new Error("mode bundle exceeds 5MB"), { code: "DEV_MODE_BUNDLE_TOO_LARGE" });
}

function readTemplateDirFiles(rootDir) {
  const files = {};
  let count = 0;
  let totalBytes = 0;
  const walk = (dir, relBase) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name.startsWith(".") || entry.name === ".DS_Store") continue;
      const rel = relBase ? `${relBase}/${entry.name}` : entry.name;
      const abs = path.join(dir, entry.name);
      if (entry.isSymbolicLink()) throw Object.assign(new Error(`object template contains symlink: ${rel}`), { code: "DEV_MODE_BUNDLE_INVALID" });
      if (entry.isDirectory()) { walk(abs, rel); continue; }
      if (!entry.isFile()) continue;
      const buf = fs.readFileSync(abs);
      count += 1;
      totalBytes += buf.length;
      if (count > MAX_BUNDLE_FILES) throw Object.assign(new Error(`mode bundle object template exceeds ${MAX_BUNDLE_FILES} files`), { code: "DEV_MODE_BUNDLE_TOO_LARGE" });
      if (totalBytes > MAX_BUNDLE_BYTES) throw Object.assign(new Error("mode bundle object template exceeds 5MB"), { code: "DEV_MODE_BUNDLE_TOO_LARGE" });
      if (buf.includes(0)) throw Object.assign(new Error(`binary object template asset is not supported: ${rel}`), { code: "DEV_MODE_BUNDLE_BINARY" });
      files[rel] = buf.toString("utf8");
    }
  };
  walk(rootDir, "");
  return { files, count, totalBytes };
}

function collectReferencedTemplates(snapshot, repoRoot) {
  const refs = new Map();
  for (const doc of Array.isArray(snapshot?.documents) ? snapshot.documents : []) {
    const pin = doc?.template;
    if (!pin?.id || !pin?.version) continue;
    const key = `${pin.id}@${pin.version}`;
    if (!refs.has(key)) refs.set(key, { id: pin.id, version: pin.version, digest: pin.digest ?? null });
    else if (pin.digest && refs.get(key).digest && refs.get(key).digest !== pin.digest) {
      throw Object.assign(new Error(`mode ${snapshot?.id ?? ""} pins conflicting digests for template ${key}`), { code: "DEV_MODE_BUNDLE_INVALID" });
    }
  }
  const objectsRoot = path.join(path.resolve(repoRoot), "objects");
  const out = [];
  for (const pin of refs.values()) {
    let resolved;
    try {
      resolved = resolveTemplate(objectsRoot, `${pin.id}@${pin.version}`);
    } catch (err) {
      throw Object.assign(new Error(`cannot bundle referenced object template ${pin.id}@${pin.version}: ${err?.message ?? err}`), { code: "DEV_MODE_BUNDLE_TEMPLATE_MISSING" });
    }
    if (pin.digest && resolved.digest !== pin.digest) {
      throw Object.assign(new Error(`cannot bundle referenced object template ${pin.id}@${pin.version}: pin ${pin.digest} != registry ${resolved.digest}`), { code: "DEV_MODE_BUNDLE_TEMPLATE_MISMATCH" });
    }
    const packedTemplate = readTemplateDirFiles(resolved.dir);
    out.push({
      id: pin.id,
      version: pin.version,
      digest: resolved.digest,
      files: packedTemplate.files,
    });
  }
  return out;
}

function buildBundleForMode(id, { repoRoot, dir }) {
  const snapshot = loadDevModeSnapshot(id, { repoRoot, dir });
  const modeDir = path.dirname(snapshot.manifestPath);
  const packed = readModeDirFiles(modeDir);
  const objectTemplates = collectReferencedTemplates(snapshot, repoRoot);
  const bundle = {
    schema: MODE_BUNDLE_SCHEMA,
    exportedAt: new Date().toISOString(),
    modeId: id,
    name: snapshot.name ?? null,
    version: snapshot.version ?? null,
    description: snapshot.description ?? "",
    sourceDigest: snapshot.digest ?? null,
    references: {
      documents: snapshot.documents ?? [],
      materials: Array.isArray(snapshot.materials) ? snapshot.materials.map((m) => ({ id: m.id, title: m.title, file: m.file, path: m.path })) : [],
      method: snapshot.method ?? null,
    },
    ...(objectTemplates.length ? { objectTemplates } : {}),
    files: packed.files,
  };
  return { snapshot, modeDir, packed, bundle };
}

function validateBundledTemplates(bundle) {
  const list = bundle?.objectTemplates;
  if (list === undefined) return [];
  if (!Array.isArray(list)) throw Object.assign(new Error("bundle.objectTemplates must be an array"), { code: "DEV_MODE_BUNDLE_INVALID" });
  if (list.length > 32) throw Object.assign(new Error("bundle.objectTemplates exceeds 32 entries"), { code: "DEV_MODE_BUNDLE_INVALID" });
  const out = [];
  for (let i = 0; i < list.length; i += 1) {
    const item = list[i];
    if (!item || typeof item !== "object" || Array.isArray(item)) throw Object.assign(new Error(`bundle.objectTemplates[${i}] must be an object`), { code: "DEV_MODE_BUNDLE_INVALID" });
    const id = String(item.id ?? "").trim();
    const version = String(item.version ?? "").trim();
    const digest = String(item.digest ?? "").trim();
    if (!/^[a-z0-9][a-z0-9-]{0,95}$/.test(id)) throw Object.assign(new Error(`bundle.objectTemplates[${i}].id is invalid`), { code: "DEV_MODE_BUNDLE_INVALID" });
    if (!/^\d+\.\d+\.\d+(?:[-+].*)?$/.test(version)) throw Object.assign(new Error(`bundle.objectTemplates[${i}].version must be semver`), { code: "DEV_MODE_BUNDLE_INVALID" });
    if (!/^sha256:[a-f0-9]{64}$/.test(digest)) throw Object.assign(new Error(`bundle.objectTemplates[${i}].digest must be sha256`), { code: "DEV_MODE_BUNDLE_INVALID" });
    const files = item.files;
    if (!files || typeof files !== "object" || Array.isArray(files) || !Object.hasOwn(files, "template.json")) {
      throw Object.assign(new Error(`bundle.objectTemplates[${i}].files must be an object including template.json`), { code: "DEV_MODE_BUNDLE_INVALID" });
    }
    const fileKeys = Object.keys(files);
    if (fileKeys.length > MAX_BUNDLE_FILES) throw Object.assign(new Error(`bundled object template ${id}@${version} exceeds ${MAX_BUNDLE_FILES} files`), { code: "DEV_MODE_BUNDLE_TOO_LARGE" });
    let total = 0;
    for (const rel of fileKeys) {
      const normalized = rel.replace(/\\/g, "/");
      if (!normalized || path.isAbsolute(normalized) || normalized.split("/").includes("..") || normalized.startsWith("/")) {
        throw Object.assign(new Error(`unsafe file path in bundled object template ${id}@${version}: ${rel}`), { code: "DEV_MODE_BUNDLE_INVALID" });
      }
      if (typeof files[rel] !== "string") throw Object.assign(new Error(`bundled object template file must be text: ${rel}`), { code: "DEV_MODE_BUNDLE_INVALID" });
      total += Buffer.byteLength(files[rel], "utf8");
    }
    if (total > MAX_BUNDLE_BYTES) throw Object.assign(new Error(`bundled object template ${id}@${version} exceeds 5MB`), { code: "DEV_MODE_BUNDLE_TOO_LARGE" });
    out.push({ id, version, digest, files });
  }
  return out;
}

function installBundledTemplates(assets, { repoRoot }) {
  if (!assets.length) return [];
  if (!repoRoot) throw Object.assign(new Error("installing bundled object templates requires a repo root (--repo)"), { code: "DEV_MODE_BUNDLE_TEMPLATE_ROOT_MISSING" });
  const objectsRoot = path.join(path.resolve(repoRoot), "objects");
  fs.mkdirSync(objectsRoot, { recursive: true });
  const results = [];
  for (const asset of assets) {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "facet-bundle-template-"));
    try {
      for (const [rel, content] of Object.entries(asset.files)) {
        const dest = path.join(tmpDir, rel);
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        fs.writeFileSync(dest, content, "utf8");
      }
      const published = publishTemplate(objectsRoot, tmpDir);
      if (!published.ok) {
        const message = (published.errors ?? []).map((e) => `${e.code || "ERROR"}: ${e.message || e}`).join("; ");
        const code = (published.errors ?? []).some((e) => e.code === "TEMPLATE_VERSION_IMMUTABLE") ? "TEMPLATE_VERSION_IMMUTABLE" : "DEV_MODE_BUNDLE_TEMPLATE_INVALID";
        throw Object.assign(new Error(`bundled object template ${asset.id}@${asset.version} install failed: ${message}`), { code });
      }
      if (published.digest !== asset.digest) {
        throw Object.assign(new Error(`bundled object template ${asset.id}@${asset.version} digest mismatch: bundle ${asset.digest}, package ${published.digest}`), { code: "DEV_MODE_BUNDLE_TEMPLATE_MISMATCH" });
      }
      results.push({ id: asset.id, version: asset.version, digest: published.digest, status: published.status });
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  }
  return results;
}

function installBundleIntoModes(bundle, { repoRoot, dir, id = null, force = false }) {
  if (!bundle || bundle.schema !== MODE_BUNDLE_SCHEMA) {
    throw Object.assign(new Error(`unsupported mode bundle schema: ${bundle?.schema ?? "missing"}`), { code: "DEV_MODE_BUNDLE_INVALID" });
  }
  validateBundleFiles(bundle.files);
  const bundledTemplates = validateBundledTemplates(bundle);
  let manifest;
  try { manifest = JSON.parse(bundle.files["mode.json"]); } catch {
    throw Object.assign(new Error("bundle mode.json is not valid JSON"), { code: "DEV_MODE_BUNDLE_INVALID" });
  }
  const targetId = String(id ?? manifest?.id ?? "").trim();
  if (!/^[a-z][a-z0-9-]{1,63}$/.test(targetId)) {
    throw Object.assign(new Error("mode bundle requires a valid mode id (a-z0-9-)"), { code: "DEV_MODE_BUNDLE_INVALID" });
  }
  if (id) {
    manifest.id = targetId;
    bundle = { ...bundle, files: { ...bundle.files, "mode.json": JSON.stringify(manifest, null, 2) + "\n" } };
  }
  const modesDir = resolveDevModesDir({ repoRoot, dir });
  const targetDir = path.join(modesDir, targetId);
  if (fs.existsSync(targetDir) && !force) {
    throw Object.assign(new Error(`development mode already exists: ${targetId} (${targetDir}); pass --force to overwrite`), { code: "DEV_MODE_EXISTS", details: { id: targetId, dir: targetDir } });
  }
  const templatesInstalled = installBundledTemplates(bundledTemplates, { repoRoot });
  fs.mkdirSync(modesDir, { recursive: true });
  const backupDir = `${targetDir}.backup-${process.pid}`;
  const existed = fs.existsSync(targetDir);
  if (existed) fs.renameSync(targetDir, backupDir);
  try {
    for (const [rel, content] of Object.entries(bundle.files)) {
      const dest = path.join(targetDir, rel);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.writeFileSync(dest, content, "utf8");
    }
    const snapshot = loadDevModeSnapshot(targetId, { repoRoot, dir: modesDir });
    if (existed) fs.rmSync(backupDir, { recursive: true, force: true });
    return {
      ok: true,
      id: targetId,
      dir: targetDir,
      manifestPath: path.join(targetDir, "mode.json"),
      fileCount: Object.keys(bundle.files).length,
      ...(templatesInstalled.length ? { templatesInstalled } : {}),
      summary: summarizeDevMode(snapshot),
    };
  } catch (err) {
    fs.rmSync(targetDir, { recursive: true, force: true });
    if (existed && fs.existsSync(backupDir)) fs.renameSync(backupDir, targetDir);
    throw err;
  }
}

function installedModesMap(repoRoot, dir) {
  const listed = listDevModes({ repoRoot, dir });
  const map = {};
  for (const mode of listed.modes) {
    if (mode.ok && mode.id) map[mode.id] = { id: mode.id, version: mode.version ?? "0.0.0" };
  }
  return map;
}

async function marketInstallFromRegistry({ registryInfo, id, version, repoRoot, dir, flags, fetchImpl, force = false }) {
  const installed = installedModesMap(repoRoot, dir);
  const plan = resolveInstallPlan({
    registry: registryInfo.registry,
    id,
    version: version || "*",
    installedModes: id === undefined ? {} : installed,
    repoRoot,
  });
  // `resolveInstallPlan` already treats installed satisfying modes as local
  // dependencies; filter them out of the fetched entries by re-selecting.
  const entries = plan.entries;
  const publicKeys = loadPublicKeys({ publicKeyFile: flags["public-key"] ?? null, keyId: flags["key-id"] ?? null });
  const requireSignature = Boolean(flags["require-signature"]);
  const installedResults = [];
  for (const entry of entries) {
    if (installed[entry.id]?.version === entry.version && !force) {
      // Same version already installed: the plan should have skipped it as a
      // local dependency for non-root modes; for the root target keep the
      // explicit surface but report it as skipped.
      installedResults.push({ id: entry.id, version: entry.version, skipped: true, reason: "already_installed" });
      continue;
    }
    const fetched = await readAssetBytes(registryInfo.source, entry.bundleUrl, { fetchImpl });
    const verified = verifyAndParseBundle(fetched.buffer, entry, { publicKeys, requireSignature });
    const result = installBundleIntoModes(verified.bundle, { repoRoot, dir, id: entry.id, force: force || Boolean(flags.force) });
    installedResults.push({
      ...result,
      version: entry.version,
      bundleSource: fetched.source,
      integrity: verified.integrity,
    });
  }
  return installedResults;
}

export async function modeMain(argv = [], deps = {}) {
  const log = deps.log ?? ((line) => console.log(line));
  const logError = deps.logError ?? ((line) => console.error(line));
  try {
    const { flags, positional } = parseModeArgs(argv);
    const cmd = String(positional[0] ?? (flags.help ? "help" : "list")).trim();
    if (flags.help || cmd === "help") {
      log(JSON.stringify({ ok: true, usage: USAGE }));
      return 0;
    }
    const maxPositional = cmd === "compare" ? 64 : (cmd === "experiment" || cmd === "market" || cmd === "benchmark") ? 3 : (["use", "init", "export", "import", "explain"].includes(cmd) ? 2 : 1);
    if (positional.length > maxPositional) throw Object.assign(new Error("unexpected positional arguments for mode " + cmd), { code: "USAGE" });
    const repoRoot = path.resolve(flags.repo ?? process.cwd());
    const dir = flags.dir ? path.resolve(flags.dir) : null;
    const activeFile = activeFileOf(flags);

    if (cmd === "list") {
      const listed = listDevModes({ repoRoot, dir });
      const validCount = listed.modes.filter((m) => m.ok).length;
      const selEnv = selectionEnvFor(activeFile);
      const activeInfo = readActiveDevModeSelector({ env: selEnv });
      const activeSelector = readActiveMode(activeFile) || (path.resolve(activeFile) === path.resolve(activeInfo.file) ? activeInfo.selector : null);
      const defaultInfo = findDefaultDevModeId({ repoRoot, dir });
      const effectiveSelection = resolveDevModeSelection({ repoRoot, dir, env: selEnv });
      const inventory = flags.verbose ? buildPackInventory(repoRoot) : null;
      const modes = listed.modes.map((mode) => {
        if (!mode.ok) return mode;
        const enriched = mode.id === defaultInfo?.id ? { ...mode, isDefault: true } : { ...mode, isDefault: false };
        if (!flags.verbose) return enriched;
        const abilityBinding = mode.method?.bindings?.abilities ? resolveAbilityBinding(mode.method.bindings, { inventory }) : null;
        const explain = explainDevMode(mode, { abilityBinding });
        return { ...enriched, playbook: explain.playbook, diffFromDefault: diffDevModeFromDefault(mode, defaultInfo ? loadDevModeSnapshot(defaultInfo.id, { repoRoot, dir }) : null) };
      });
      log(JSON.stringify({
        ok: true,
        dir: listed.dir,
        count: listed.modes.length,
        validCount,
        active: activeSelector,
        activeSource: activeInfo.source,
        activeFile: activeFile,
        defaultMode: defaultInfo?.id ?? null,
        defaultSource: defaultInfo?.source ?? null,
        effective: { id: effectiveSelection.id, source: effectiveSelection.source, selector: effectiveSelection.selector },
        modes,
      }));
      return 0;
    }

    if (cmd === "init") {
      const newId = String(positional[1] ?? "").trim();
      if (!/^[a-z][a-z0-9-]{1,63}$/.test(newId)) {
        throw Object.assign(new Error("usage: facet mode init <id> [--from <baseId>] [--name ...] [--description ...] [--version ...] [--repo .] [--dir modes dir] [--force]"), { code: "USAGE" });
      }
      const fromId = String(flags.from ?? "fast-sprint").trim();
      const modesDir = resolveDevModesDir({ repoRoot, dir });
      const base = loadDevModeSnapshot(fromId, { repoRoot, dir: modesDir });
      const targetDir = path.join(modesDir, newId);
      const manifestFile = path.join(targetDir, "mode.json");
      if (fs.existsSync(manifestFile) && !flags.force) {
        throw Object.assign(new Error(`development mode already exists: ${newId} (${manifestFile}); pass --force to overwrite`), { code: "DEV_MODE_EXISTS", details: { id: newId, manifestFile } });
      }
      const manifest = {
        schema: DEV_MODE_SCHEMA,
        id: newId,
        extends: fromId,
        name: typeof flags.name === "string" && flags.name.trim() ? flags.name.trim() : newId,
        version: typeof flags.version === "string" && flags.version.trim() ? flags.version.trim() : "0.1.0",
        description: typeof flags.description === "string" && flags.description.trim() ? flags.description.trim() : `基于 ${fromId} 扩展的自定义开发模式。`,
      };
      fs.mkdirSync(targetDir, { recursive: true });
      const existed = fs.existsSync(manifestFile);
      const tmp = `${manifestFile}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(manifest, null, 2) + "\n", "utf8");
      fs.renameSync(tmp, manifestFile);
      let snapshot;
      try {
        snapshot = loadDevModeSnapshot(newId, { repoRoot, dir: modesDir });
      } catch (err) {
        if (!existed) {
          try { fs.rmSync(manifestFile, { force: true }); fs.rmdirSync(targetDir); } catch { /* ignore cleanup */ }
        }
        throw err;
      }
      log(JSON.stringify({ ok: true, id: newId, extends: fromId, baseMode: base.id, manifestPath: manifestFile, summary: summarizeDevMode(snapshot) }));
      return 0;
    }

    if (cmd === "show") {
      const explicit = flags.id !== undefined ? String(flags.id).trim() : "";
      const selection = resolveDevModeSelection({ explicit, repoRoot, dir, env: selectionEnvFor(activeFile) });
      const id = selection.id || "fast-sprint";
      const snapshot = loadDevModeSnapshot(id, { repoRoot, dir });
      const defaultInfo = findDefaultDevModeId({ repoRoot, dir });
      const defaultSnapshot = defaultInfo && defaultInfo.id !== snapshot.id ? loadDevModeSnapshot(defaultInfo.id, { repoRoot, dir }) : null;
      const explained = explainDevMode(snapshot);
      log(JSON.stringify({
        ok: true,
        active: readActiveMode(activeFile),
        activeFile,
        selection,
        defaultMode: defaultInfo?.id ?? null,
        summary: summarizeDevMode(snapshot),
        mode: snapshot,
        playbook: explained.playbook,
        diffFromDefault: diffDevModeFromDefault(snapshot, defaultSnapshot),
      }));
      return 0;
    }

    if (cmd === "explain") {
      const rawId = String(positional[1] ?? flags.id ?? "").trim();
      const selection = resolveDevModeSelection({ explicit: rawId, repoRoot, dir, env: selectionEnvFor(activeFile) });
      const id = selection.id || "fast-sprint";
      const snapshot = loadDevModeSnapshot(id, { repoRoot, dir });
      const defaultInfo = findDefaultDevModeId({ repoRoot, dir });
      const defaultSnapshot = defaultInfo && defaultInfo.id !== snapshot.id ? loadDevModeSnapshot(defaultInfo.id, { repoRoot, dir }) : null;
      const inventory = buildPackInventory(repoRoot);
      const bindings = snapshot.method?.bindings ?? null;
      const abilityBinding = bindings?.abilities ? resolveAbilityBinding(bindings, { inventory }) : null;
      const explained = explainDevMode(snapshot, { abilityBinding });
      const diffFromDefault = diffDevModeFromDefault(snapshot, defaultSnapshot);
      log(JSON.stringify({
        ok: true,
        active: readActiveMode(activeFile),
        activeFile,
        selection: rawId ? selection : { ...selection, id: snapshot.id },
        defaultMode: defaultInfo?.id ?? null,
        ...explained,
        ...(diffFromDefault ? { diffFromDefault } : {}),
      }));
      return flags.strict && !explained.readiness.ok ? 1 : 0;
    }

    if (cmd === "compare") {
      let ids = positional.slice(1).map((id) => String(id).trim()).filter(Boolean);
      if (flags.ids) ids = String(flags.ids).split(",").map((id) => id.trim()).filter(Boolean);
      if (!ids.length) {
        ids = listDevModes({ repoRoot, dir }).modes.filter((mode) => mode.ok !== false).map((mode) => mode.id);
      }
      const inventory = buildPackInventory(repoRoot);
      const explanations = ids.map((id) => {
        const snapshot = loadDevModeSnapshot(id, { repoRoot, dir });
        const bindings = snapshot.method?.bindings ?? null;
        const abilityBinding = bindings?.abilities ? resolveAbilityBinding(bindings, { inventory }) : null;
        return explainDevMode(snapshot, { abilityBinding });
      });
      const comparison = compareDevModeExplanations(explanations);
      log(JSON.stringify({ ok: true, active: readActiveMode(activeFile), activeFile, ...comparison }));
      return flags.strict && !comparison.allReady ? 1 : 0;
    }

    if (cmd === "upgrade-documents") {
      const result = upgradeModeDocuments({
        repoRoot,
        modesDir: dir,
        modeId: flags.id !== undefined ? String(flags.id).trim() : null,
        toRef: flags.to !== undefined ? String(flags.to).trim() : null,
        write: Boolean(flags.write),
      });
      log(JSON.stringify(result));
      return result.ok ? 0 : 1;
    }

    if (cmd === "validate") {
      const onlyId = flags.id !== undefined ? String(flags.id).trim() : "";
      const inventory = buildPackInventory(repoRoot);
      const results = [];
      if (onlyId) {
        try {
          const snapshot = loadDevModeSnapshot(onlyId, { repoRoot, dir });
          results.push({ id: onlyId, ok: true, summary: summarizeDevMode(snapshot) });
        } catch (err) {
          results.push({ id: onlyId, ok: false, error: errorOf(err) });
        }
      } else {
        const listed = listDevModes({ repoRoot, dir });
        for (const mode of listed.modes) results.push(mode);
      }
      let abilityWarnings = 0;
      for (const item of results) {
        if (!item.ok) continue;
        const summary = item.summary || item;
        const bindings = summary?.method?.bindings ?? null;
        const abilities = bindings?.abilities ? resolveAbilityBinding(bindings, { inventory }) : null;
        if (!abilities) continue;
        const missingPacks = Array.isArray(abilities.missingPacks) ? abilities.missingPacks : [];
        const missingSkills = Array.isArray(abilities.missingSkills) ? abilities.missingSkills : [];
        const warnings = [];
        if (missingPacks.length) warnings.push("missing ability packs: " + missingPacks.join(", "));
        if (missingSkills.length) warnings.push("missing ability skills: " + missingSkills.join(", "));
        item.abilities = abilities;
        if (warnings.length) {
          item.warnings = warnings;
          abilityWarnings += warnings.length;
        }
      }
      const strictAbilities = Boolean(flags["strict-abilities"]);
      const ok = results.length > 0 && results.every((r) => r.ok) && (!strictAbilities || abilityWarnings === 0);
      log(JSON.stringify({ ok, checked: results.length, active: readActiveMode(activeFile), activeFile, ...(strictAbilities ? { strictAbilities: true } : {}), abilityWarnings, results }));
      return ok ? 0 : 1;
    }

    if (cmd === "recommend") {
      const listed = listDevModes({ repoRoot, dir });
      const history = flags["no-history"] ? null : loadModeHistory({ dir: flags["sprint-dir"] ?? null });
      const strategy = String(flags.strategy ?? "balanced").trim();
      if (!["balanced", "reliability", "speed"].includes(strategy)) {
        throw Object.assign(new Error("mode recommend --strategy must be balanced|reliability|speed"), { code: "USAGE" });
      }
      const picked = recommendDevModes({ goal: flags.goal ?? "", modes: listed.modes, history, strategy });
      log(JSON.stringify({
        ok: Boolean(picked.recommended),
        dir: listed.dir,
        goal: picked.goal,
        strategy: picked.strategy,
        recommended: picked.recommended,
        candidates: picked.candidates,
        ...(picked.historySummary ? { historySummary: picked.historySummary } : {}),
        ...(history ? { historyDir: history.dir, historySprints: history.totalSprints } : {}),
        active: readActiveMode(activeFile),
      }));
      return picked.recommended ? 0 : 1;
    }


    if (cmd === "experiment") {
      const sub = String(positional[1] ?? "status").trim();
      const file = experimentsFileOf(flags);
      const state = loadExperiments(file);
      const history = loadModeHistoryRecords({ dir: flags["sprint-dir"] ?? null });
      if (sub === "start") {
        const id = String(positional[2] ?? flags.id ?? "").trim();
        if (!flags.modes) throw Object.assign(new Error("usage: facet mode experiment start <id> --modes bdd,tdd [--goal ...]"), { code: "USAGE" });
        const rawModes = String(flags.modes).split(",").map((part) => {
          const [mode, weight] = part.split(":");
          return { mode: mode.trim(), ...(weight !== undefined ? { weight: Number(weight) } : {}) };
        }).filter((m) => m.mode);
        const fallbackMode = flags["fallback-mode"] ? String(flags["fallback-mode"]).trim() : "";
        for (const item of rawModes) loadDevModeSnapshot(item.mode, { repoRoot, dir });
        if (fallbackMode) loadDevModeSnapshot(fallbackMode, { repoRoot, dir });
        const { previousStopped } = startExperiment({
          id,
          modes: rawModes,
          goal: flags.goal ?? "",
          strategy: flags.strategy ?? "balanced",
          minSamples: flags["min-samples"],
          fallbackMode,
          createdBy: flags.by ?? "operator",
          guardrail: {
            minCompletionRate: flags["guardrail-min-completion-rate"],
            maxRetryRate: flags["guardrail-max-retry-rate"],
            maxAttentionRate: flags["guardrail-max-attention-rate"],
          },
        }, state);
        saveExperiments(state, file);
        const activate = Boolean(flags.activate);
        if (activate) writeActiveMode(activeFile, "auto");
        const status = experimentStatus(state, { records: history.records }).experiments.find((e) => e.experimentId === id);
        log(JSON.stringify({ ok: true, file, experiment: status, previousStopped, ...(activate ? { activated: true, active: "auto", activeFile } : {}) }));
        return 0;
      }
      if (sub === "status") {
        const status = experimentStatus(state, { records: history.records });
        const onlyId = flags.id !== undefined ? String(flags.id).trim() : "";
        const experiments = onlyId ? status.experiments.filter((e) => e.experimentId === onlyId) : status.experiments;
        log(JSON.stringify({ ok: true, file, historyDir: history.dir, historyRecords: history.records.length, ...status, experiments }));
        return 0;
      }
      if (sub === "stop") {
        const id = String(positional[2] ?? flags.id ?? "").trim();
        const stopped = stopExperiment(state, id, { reason: flags.note ? String(flags.note) : "manual", records: history.records });
        saveExperiments(state, file);
        let applied = null;
        if (flags["auto-apply"]) {
          const decision = stopped.result?.decision ?? null;
          if (decision) {
            loadDevModeSnapshot(decision, { repoRoot, dir });
            writeActiveMode(activeFile, decision);
            applied = { mode: decision, active: decision, activeFile };
          }
        }
        log(JSON.stringify({ ok: true, file, experimentId: stopped.id, status: stopped.status, stoppedAt: stopped.stoppedAt, stoppedReason: stopped.stoppedReason, activeExperimentId: state.activeExperimentId, verdict: stopped.result ?? null, result: stopped.result ?? null, ...(flags["auto-apply"] ? { autoApply: true, applied } : {}) }));
        return 0;
      }
      if (sub === "apply") {
        const id = String(positional[2] ?? flags.id ?? "").trim();
        const targetId = id || state.activeExperimentId || "";
        const exp = targetId ? state.experiments?.[targetId] : null;
        if (!exp) throw Object.assign(new Error("mode experiment not found: " + (targetId || "(none)")), { code: "MODE_EXPERIMENT_NOT_FOUND" });
        const status = experimentStatus(state, { records: history.records });
        const summary = status.experiments.find((e) => e.experimentId === exp.id);
        const decision = exp.status === "running" ? summary?.verdict?.decision ?? null : (exp.result?.decision ?? summary?.verdict?.decision ?? null);
        if (!decision) {
          throw Object.assign(new Error("experiment verdict has no decision yet: " + (summary?.verdict?.kind ?? "unknown")), { code: "MODE_EXPERIMENT_NO_DECISION", details: { verdict: summary?.verdict ?? null } });
        }
        loadDevModeSnapshot(decision, { repoRoot, dir });
        const wasRunning = exp.status === "running";
        let source = wasRunning ? "verdict" : "result";
        if (wasRunning) {
          stopExperiment(state, exp.id, { reason: `applied verdict: ${decision}`, records: history.records });
          saveExperiments(state, file);
        }
        writeActiveMode(activeFile, decision);
        log(JSON.stringify({ ok: true, file, experimentId: exp.id, decision, applied: true, active: decision, activeFile, stopped: wasRunning, source, verdict: summary?.verdict ?? null }));
        return 0;
      }
      if (sub === "report") {
        const id = String(positional[2] ?? flags.id ?? "").trim();
        const report = experimentReport(state, { experimentId: id || null, records: history.records });
        if (flags.out) {
          const outFile = path.resolve(String(flags.out));
          fs.mkdirSync(path.dirname(outFile), { recursive: true });
          fs.writeFileSync(outFile, `${JSON.stringify(report, null, 2)}\n`, "utf8");
          log(JSON.stringify({ ok: true, out: outFile, report }));
        } else {
          log(JSON.stringify({ ok: true, ...report }));
        }
        return 0;
      }
      throw Object.assign(new Error("unknown mode experiment subcommand: " + sub), { code: "USAGE" });
    }

    if (cmd === "export") {
      const id = String(positional[1] ?? flags.id ?? "").trim();
      if (!id) throw Object.assign(new Error("usage: facet mode export <id> [--out file] [--repo .] [--dir modes dir]"), { code: "USAGE" });
      const { packed, bundle } = buildBundleForMode(id, { repoRoot, dir });
      const outFile = path.resolve(String(flags.out ?? `${id}.tide-mode.json`));
      fs.mkdirSync(path.dirname(outFile), { recursive: true });
      fs.writeFileSync(outFile, JSON.stringify(bundle, null, 2) + "\n", "utf8");
      log(JSON.stringify({ ok: true, id, out: outFile, fileCount: packed.count, bytes: packed.totalBytes, schema: MODE_BUNDLE_SCHEMA }));
      return 0;
    }

    if (cmd === "import") {
      const fileArg = String(positional[1] ?? flags.file ?? "").trim();
      if (!fileArg) throw Object.assign(new Error("usage: facet mode import <bundle-file> [--id newId] [--force] [--repo .] [--dir modes dir]"), { code: "USAGE" });
      const bundleFile = path.resolve(fileArg);
      let bundle;
      try { bundle = JSON.parse(fs.readFileSync(bundleFile, "utf8")); } catch (err) {
        throw Object.assign(new Error(`cannot read mode bundle ${bundleFile}: ${err?.message ?? err}`), { code: "DEV_MODE_BUNDLE_INVALID" });
      }
      const result = installBundleIntoModes(bundle, { repoRoot, dir, id: flags.id ? String(flags.id) : null, force: Boolean(flags.force) });
      log(JSON.stringify(result));
      return 0;
    }

    if (cmd === "market") {
      const sub = String(positional[1] ?? "list").trim();
      if (sub === "publish") {
        const id = String(positional[2] ?? flags.id ?? "").trim();
        if (!id) throw Object.assign(new Error("usage: facet mode market publish <id> --out-dir dir [--repo .] [--dir modes dir] [--base-url url] [--key private.pem] [--key-id id]"), { code: "USAGE" });
        const outDir = String(flags["out-dir"] ?? "").trim();
        if (!outDir) throw Object.assign(new Error("market publish requires --out-dir directory"), { code: "USAGE" });
        const { bundle } = buildBundleForMode(id, { repoRoot, dir });
        const privateKeyPem = flags.key ? fs.readFileSync(path.resolve(String(flags.key)), "utf8") : null;
        const result = publishBundleToRegistry({
          bundle,
          outDir,
          baseUrl: flags["base-url"] ?? null,
          privateKeyPem,
          keyId: flags["key-id"] ?? null,
        });
        log(JSON.stringify({ ok: true, ...result }));
        return 0;
      }
      if (sub === "list") {
        const registryInfo = await readRegistry(flags.registry, { fetchImpl: deps.fetch ?? globalThis.fetch });
        log(JSON.stringify({
          ok: true,
          source: registryInfo.source,
          name: registryInfo.registry.name,
          updatedAt: registryInfo.registry.updatedAt,
          count: registryInfo.registry.modes.length,
          modes: registryInfo.registry.modes,
        }));
        return 0;
      }
      if (sub === "install") {
        const id = String(positional[2] ?? flags.id ?? "").trim();
        if (!id) throw Object.assign(new Error("usage: facet mode market install <id> --registry <url|file> [--version range] [--force] [--repo .] [--dir modes dir]"), { code: "USAGE" });
        const registryInfo = await readRegistry(flags.registry, { fetchImpl: deps.fetch ?? globalThis.fetch });
        const installed = await marketInstallFromRegistry({
          registryInfo,
          id,
          version: flags.version ?? "*",
          repoRoot,
          dir,
          flags,
          fetchImpl: deps.fetch ?? globalThis.fetch,
        });
        const target = installed.find((r) => r.id === id) ?? null;
        const skipped = installed.every((r) => r.skipped);
        log(JSON.stringify({
          ok: true,
          id,
          version: flags.version ?? "*",
          registry: registryInfo.source,
          installed,
          target,
          alreadyInstalled: skipped,
        }));
        return 0;
      }
      if (sub === "check" || sub === "update") {
        const onlyId = String(positional[2] ?? flags.id ?? "").trim();
        const registryInfo = await readRegistry(flags.registry, { fetchImpl: deps.fetch ?? globalThis.fetch });
        const listed = listDevModes({ repoRoot, dir });
        const installedModes = listed.modes.filter((m) => m.ok).map((m) => ({ id: m.id, version: m.version }));
        const updates = checkModeUpdates({ registry: registryInfo.registry, installedModes });
        const selected = onlyId ? updates.updates.filter((u) => u.id === onlyId) : updates.updates;
        if (sub === "check") {
          log(JSON.stringify({
            ok: true,
            registry: registryInfo.source,
            installedCount: installedModes.length,
            updateCount: selected.length,
            updates: selected,
            upToDate: updates.upToDate,
            ...(onlyId && !selected.length && !updates.upToDate.some((u) => u.id === onlyId) ? { note: "mode not found in registry or not installed" } : {}),
          }));
          return 0;
        }
        if (!selected.length) {
          log(JSON.stringify({ ok: true, registry: registryInfo.source, updated: [], message: onlyId ? `no update available for ${onlyId}` : "no updates available" }));
          return 0;
        }
        const updated = [];
        for (const item of selected) {
          const installed = await marketInstallFromRegistry({
            registryInfo,
            id: item.id,
            version: item.entry.version,
            repoRoot,
            dir,
            flags,
            fetchImpl: deps.fetch ?? globalThis.fetch,
            force: true,
          });
          updated.push({ id: item.id, fromVersion: item.currentVersion, toVersion: item.latestVersion, installed });
        }
        log(JSON.stringify({ ok: true, registry: registryInfo.source, updated }));
        return 0;
      }
      throw Object.assign(new Error("unknown mode market subcommand: " + sub), { code: "USAGE" });
    }

    if (cmd === "stats") {
      const history = loadModeHistory({ dir: flags["sprint-dir"] ?? null });
      log(JSON.stringify({ ok: true, ...history }));
      return 0;
    }

    if (cmd === "scorecards") {
      const history = loadModeHistoryRecords({ dir: flags["sprint-dir"] ?? null });
      const events = readTideEvents({ env: process.env, limit: 10_000 });
      const scorecards = buildModeScorecards(history.records, { events });
      const payload = {
        ok: true,
        ...scorecards,
        historyDir: history.dir,
        telemetryFile: resolveTideTelemetryFile({ env: process.env }),
        telemetry: summarizeTideEvents(events),
        definitions: {
          verifiedSuccess: "integrated/landed packet + batch CI passed on exact integration head SHA",
          firstPass: "verified success with no retry/recovery",
          canceled: "excluded from completion",
          noChange: "excluded from completion",
        },
      };
      if (flags.out) fs.writeFileSync(path.resolve(String(flags.out)), JSON.stringify(payload, null, 2) + "\n", "utf8");
      log(JSON.stringify(payload));
      return 0;
    }

    if (cmd === "monitor") {
      if (flags["list-acks"]) {
        const state = loadAlertState(null, { env: process.env });
        log(JSON.stringify({ ok: true, stateFile: resolveAlertStateFile(process.env), backend: state.backend ?? "file", state }));
        return 0;
      }
      if (flags["ack-alert"]) {
        const ack = ackAlert(String(flags["ack-alert"]), { hours: flags.hours ?? 24, note: String(flags.note ?? ""), by: String(flags.by ?? "operator"), env: process.env });
        log(JSON.stringify({ ok: true, stateFile: resolveAlertStateFile(process.env), backend: ack.backend ?? "file", ack }));
        return 0;
      }
      if (flags["unack-alert"]) {
        const out = clearAlertAck(String(flags["unack-alert"]), { env: process.env });
        log(JSON.stringify({ ok: true, stateFile: resolveAlertStateFile(process.env), ...out }));
        return 0;
      }
      const history = loadModeHistoryRecords({ dir: flags["sprint-dir"] ?? null });
      const events = readTideEvents({ env: process.env, limit: 10_000 });
      const workstreams = listWorkstreams();
      const modeDrifts = listWorkstreamModeDrifts({ env: process.env });
      const generatedAt = Date.now();
      const dispatch = loadDispatchHealth({ now: generatedAt, env: process.env });
      const health = buildTideHealth({ records: history.records, events, workstreams, modeDrifts, now: generatedAt, dispatch, env: process.env });
      const payload = {
        ok: true,
        schema: "tide-monitor/1",
        generatedAt,
        historyDir: history.dir,
        telemetryFile: resolveTideTelemetryFile({ env: process.env }),
        eventSummary: summarizeTideEvents(events),
        health,
        dispatch,
        scorecards: buildModeScorecards(history.records, { events }),
        modeDrifts,
      };
      if (flags.notify) {
        payload.notification = await notifyTideAlerts({
          health,
          env: process.env,
          channels: flags.channels ? String(flags.channels) : undefined,
          dedupeHours: flags["notify-hours"] ?? 6,
          force: Boolean(flags["force-notify"]),
          now: generatedAt,
        });
        payload.notificationStateFile = resolveNotifyStateFile(process.env);
      }
      if (flags.out) fs.writeFileSync(path.resolve(String(flags.out)), JSON.stringify(payload, null, 2) + "\n", "utf8");
      log(JSON.stringify(payload));
      return payload.health.status === "healthy" ? 0 : 1;
    }

    if (cmd === "doctor") {
      const listed = listDevModes({ repoRoot, dir });
      const contracts = listed.modes.map((mode) => {
        if (!mode.ok) return { id: mode.id, ok: false, errors: [mode.error?.message ?? "invalid mode"] };
        const check = validateModeContract(mode, { repoRoot, env: process.env });
        return { id: mode.id, version: mode.version ?? null, ...check, profile: resolveModeEvaluationProfile(mode.id, { repoRoot, env: process.env }) };
      });
      const onlyId = flags.id ? String(flags.id).trim() : "";
      let drifts = listWorkstreamModeDrifts({ env: process.env, repoRoot });
      if (onlyId) drifts = drifts.filter((d) => d.workstreamId === onlyId);
      const apply = Boolean(flags.apply);
      if (apply && !onlyId && !flags.all) {
        throw Object.assign(new Error("mode doctor --apply requires --id <workstream-id> or --all"), { code: "USAGE" });
      }
      const migrations = [];
      if (apply) {
        for (const drift of drifts.filter((d) => d.repairable)) {
          try {
            migrations.push(migrateWorkstreamMode(drift.workstreamId, { apply: true, by: String(flags.by ?? "mode-doctor"), note: String(flags.note ?? ""), env: process.env, repoRoot }));
          } catch (err) {
            migrations.push({ ok: false, applied: false, workstreamId: drift.workstreamId, error: String(err?.message ?? err) });
          }
        }
      }
      const contractsOk = contracts.every((c) => c.ok !== false && (c.errors?.length ?? 0) === 0);
      const payload = {
        ok: contractsOk,
        schema: "tide-mode-doctor/1",
        generatedAt: Date.now(),
        repoRoot,
        contracts,
        workstreamModeDrifts: drifts,
        ...(apply ? { migrations, remainingDrifts: listWorkstreamModeDrifts({ env: process.env, repoRoot }) } : {}),
      };
      log(JSON.stringify(payload));
      return payload.ok && (!apply || migrations.every((m) => m.ok !== false)) ? 0 : 1;
    }

    if (cmd === "route") {
      const strategy = String(flags.strategy ?? "balanced").trim();
      if (!["balanced", "reliability", "speed"].includes(strategy)) {
        throw Object.assign(new Error("mode route --strategy must be balanced|reliability|speed"), { code: "USAGE" });
      }
      let profile = null;
      if (flags.profile) {
        const raw = String(flags.profile).trim();
        try {
          profile = raw.startsWith("{") ? JSON.parse(raw) : JSON.parse(fs.readFileSync(path.resolve(raw), "utf8"));
        } catch (err) {
          throw Object.assign(new Error("mode route --profile must be valid JSON or a JSON file: " + String(err?.message ?? err)), { code: "USAGE" });
        }
      }
      const goal = String(flags.goal ?? "");
      const inputProfile = profile ? normalizeTaskProfile(profile) : inferTaskProfile({ goal });
      const listed = listDevModes({ repoRoot, dir });
      const history = flags["no-history"] ? { records: [] } : loadModeHistoryRecords({ dir: flags["sprint-dir"] ?? null });
      const events = flags["no-history"] ? [] : readTideEvents({ env: process.env, limit: 10_000 });
      const picked = recommendModesForTask({
        profile: inputProfile,
        goal,
        modes: listed.modes,
        repoRoot,
        env: process.env,
        records: history.records,
        events,
        strategy,
      });
      log(JSON.stringify({ ok: true, repoRoot, active: readActiveMode(activeFile), historyDir: history.dir, ...picked }));
      return 0;
    }

    if (cmd === "benchmark") {
      const sub = String(positional[1] ?? "report").trim();
      if (sub === "plan") {
        const id = String(positional[2] ?? flags.id ?? "").trim();
        if (!id) throw Object.assign(new Error("usage: facet mode benchmark plan --id <id> --tasks tasks.json"), { code: "USAGE" });
        if (!flags.tasks) throw Object.assign(new Error("benchmark plan requires --tasks <json>"), { code: "USAGE" });
        const tasksRaw = JSON.parse(fs.readFileSync(path.resolve(String(flags.tasks)), "utf8"));
        const tasks = Array.isArray(tasksRaw) ? tasksRaw : (Array.isArray(tasksRaw?.tasks) ? tasksRaw.tasks : []);
        const arms = flags.arms ? String(flags.arms).split(",").map((s) => s.trim()).filter(Boolean) : undefined;
        const plan = createBenchmarkPlan({
          id,
          tasks,
          ...(arms ? { arms } : {}),
          requiredSamples: flags.samples ?? 3,
          createdBy: flags.by ?? "operator",
        });
        const storedPlan = saveBenchmarkPlan(plan, { dir: flags["bench-dir"] ?? null });
        if (flags.out) fs.writeFileSync(path.resolve(String(flags.out)), JSON.stringify(plan, null, 2) + "\n", "utf8");
        log(JSON.stringify({ ok: true, ...(flags.out ? { out: path.resolve(String(flags.out)) } : {}), storedPlan, plan }));
        return 0;
      }
      if (sub === "report") {
        if (!flags.plan) throw Object.assign(new Error("benchmark report requires --plan <plan.json>"), { code: "USAGE" });
        const plan = validateBenchmarkPlan(JSON.parse(fs.readFileSync(path.resolve(String(flags.plan)), "utf8")));
        const history = loadModeHistoryRecords({ dir: flags["sprint-dir"] ?? null });
        const benchRecords = loadBenchmarkRecords(plan.id, { dir: flags["bench-dir"] ?? null });
        const report = evaluateBenchmarkReport({ plan, records: [...history.records, ...benchRecords] });
        const storedReport = saveBenchmarkReport(report, { dir: flags["bench-dir"] ?? null });
        if (flags.out) fs.writeFileSync(path.resolve(String(flags.out)), JSON.stringify(report, null, 2) + "\n", "utf8");
        log(JSON.stringify({ ok: true, ...(flags.out ? { out: path.resolve(String(flags.out)) } : {}), storedReport, report }));
        return report.conclusionAllowed ? 0 : 1;
      }
      if (sub === "run") {
        if (!flags.plan) throw Object.assign(new Error("usage: facet mode benchmark run --plan plan.json [--task id] [--arm id] [--sample n] [--limit n] [--dry-run]"), { code: "USAGE" });
        const plan = validateBenchmarkPlan(JSON.parse(fs.readFileSync(path.resolve(String(flags.plan)), "utf8")));
        const selected = selectBenchmarkRows(plan, { task: flags.task ?? null, arm: flags.arm ?? null, sample: flags.sample ?? null, limit: flags.limit ?? null });
        const armById = new Map((plan.arms ?? []).map((a) => [a.id, a]));
        const existing = new Set(loadBenchmarkRecords(plan.id, { dir: flags["bench-dir"] ?? null }).flatMap((r) => benchmarkTagsOf(r).filter((b) => b.benchmarkId === plan.id).map((b) => `${b.taskId}/${b.arm}/s${b.sample}`)));
        const rows = selected.filter((row) => flags.force || !existing.has(`${row.taskId}/${row.armId}/s${row.sample}`));
        if (flags["dry-run"]) {
          log(JSON.stringify({ ok: true, dryRun: true, storeDir: benchmarkStoreDir(plan.id, { dir: flags["bench-dir"] ?? null }), rows: rows.map((r) => ({ rowId: r.rowId, taskId: r.taskId, armId: r.armId, sample: r.sample, kind: armById.get(r.armId)?.kind ?? "tide" })) }));
          return 0;
        }
        if (!rows.length) {
          log(JSON.stringify({ ok: true, ran: 0, reason: "no pending selected rows" }));
          return 0;
        }
        const concurrency = flags.concurrency === undefined ? 4 : Number(flags.concurrency);
        if (!Number.isFinite(concurrency) || concurrency < 1) throw Object.assign(new Error("benchmark run --concurrency must be a positive integer"), { code: "USAGE" });
        const results = await runBenchmarkBatch({
          plan,
          rows,
          concurrency,
          runRow: ({ plan: p, row }) => runBaselineRow({
            plan: p,
            row,
            harness: flags.harness ?? undefined,
            timeoutMs: flags["timeout-ms"] ? Number(flags["timeout-ms"]) : undefined,
            verifyCommand: flags["verify-command"] ?? null,
            benchDir: flags["bench-dir"] ?? null,
          }),
        });
        log(JSON.stringify({ ok: true, ran: results.length, concurrency: Math.max(1, Math.min(16, Math.floor(concurrency))), results }));
        return 0;
      }
      if (sub === "tag") {
        if (!flags.plan || !flags.run || !flags.task || !flags.arm) throw Object.assign(new Error("usage: facet mode benchmark tag --plan plan.json --run <runId> --task <taskId> --arm <armId> [--sample 1] [--packet pkt-001]"), { code: "USAGE" });
        const plan = validateBenchmarkPlan(JSON.parse(fs.readFileSync(path.resolve(String(flags.plan)), "utf8")));
        const taskId = String(flags.task);
        const armId = String(flags.arm);
        const sample = Number(flags.sample ?? 1) || 1;
        const row = (plan.rows ?? []).find((r) => r.taskId === taskId && r.armId === armId && Number(r.sample) === sample);
        if (!row) throw Object.assign(new Error(`benchmark row not found: ${taskId}/${armId}/s${sample}`), { code: "BENCHMARK_ROW_NOT_FOUND" });
        const sprintDir = flags["sprint-dir"] ? path.resolve(String(flags["sprint-dir"])) : null;
        const record = readSprintRecord(String(flags.run), { dir: sprintDir });
        if (!record) throw Object.assign(new Error(`sprint record not found: ${flags.run}`), { code: "SPRINT_NOT_FOUND" });
        const packets = Array.isArray(record.packets) ? record.packets : [];
        let packetId = flags.packet ? String(flags.packet).trim() : null;
        if (packetId) {
          if (!packets.some((p) => String(p?.id ?? p?.packetId ?? "") === packetId)) {
            throw Object.assign(new Error(`packet not found in run ${record.sprintId}: ${packetId}`), { code: "BENCHMARK_PACKET_NOT_FOUND" });
          }
        } else if (packets.length === 1) {
          packetId = String(packets[0]?.id ?? packets[0]?.packetId ?? "") || null;
        } else if (packets.length > 1) {
          throw Object.assign(new Error(`run ${record.sprintId} has ${packets.length} packets; pass --packet <packetId> so the benchmark evaluates the matching packet`), { code: "BENCHMARK_PACKET_REQUIRED" });
        }
        const tagged = tagRunForBenchmark(record, { benchmarkId: plan.id, taskId, arm: armId, sample, packetId });
        saveSprintRecord(tagged, { dir: sprintDir });
        log(JSON.stringify({ ok: true, runId: tagged.sprintId, benchmark: tagged.benchmark, taggedSamples: tagged.benchmarks?.length ?? 1 }));
        return 0;
      }
      throw Object.assign(new Error("unknown mode benchmark subcommand: " + sub), { code: "USAGE" });
    }

    if (cmd === "use") {
      const rawId = String(positional[1] ?? flags.id ?? "").trim();
      if (!rawId) throw Object.assign(new Error("usage: facet mode use <id|none|auto> [--repo .] [--file active-mode-file]"), { code: "USAGE" });
      const selector = rawId === "auto" || rawId === "recommend" ? "auto" : null;
      let summary = null;
      let effective = null;
      if (selector) {
        const listed = listDevModes({ repoRoot, dir });
        if (!listed.modes.some((m) => m.ok)) {
          throw Object.assign(new Error("no valid development modes available for auto selection"), { code: "DEV_MODE_NOT_FOUND" });
        }
        effective = { selector: "auto", id: null, source: "auto" };
      } else if (rawId !== "none") {
        const snapshot = loadDevModeSnapshot(rawId, { repoRoot, dir });
        if (snapshot) summary = summarizeDevMode(snapshot);
        effective = { selector: rawId, id: snapshot?.id ?? rawId, source: "active-override" };
      } else {
        const defaultInfo = findDefaultDevModeId({ repoRoot, dir });
        if (defaultInfo?.id) {
          const snapshot = loadDevModeSnapshot(defaultInfo.id, { repoRoot, dir });
          summary = summarizeDevMode(snapshot);
          effective = { selector: "none", id: snapshot.id, source: defaultInfo.source, note: "active override cleared; default mode applies" };
        } else {
          effective = { selector: "none", id: null, source: "none" };
        }
      }
      writeActiveMode(activeFile, selector ?? rawId);
      log(JSON.stringify({
        ok: true,
        active: selector ?? rawId,
        ...(selector ? { selector } : {}),
        file: activeFile,
        effective,
        mode: summary,
      }));
      return 0;
    }

    throw Object.assign(new Error("unknown mode subcommand: " + cmd), { code: "USAGE" });
  } catch (err) {
    logError(JSON.stringify({ ok: false, error: errorOf(err) }));
    return err?.code === "USAGE" ? 2 : 1;
  }
}

export default { modeMain };
