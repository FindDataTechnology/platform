// facet mode CLI: list / show / validate / use development-mode plugins (tide-development-mode/1).

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DEV_MODE_SCHEMA, listDevModes, loadDevModeSnapshot, resolveDevModesDir, summarizeDevMode } from "../../lib/development-modes.js";
import { recommendDevModes } from "../../lib/development-mode-recommend.js";
import { loadModeHistory } from "../../lib/development-mode-stats.js";

const BOOLEAN_FLAGS = new Set(["json", "help", "no-history", "force"]);
const USAGE = [
  "facet mode list [--repo .] [--dir modes dir] [--file active-mode-file]",
  "facet mode init <id> [--from fast-sprint] [--name ...] [--description ...] [--version 0.1.0] [--repo .] [--dir modes dir] [--force]",
  "facet mode show [--id fast-sprint] [--repo .] [--dir modes dir]",
  "facet mode validate [--id fast-sprint] [--repo .] [--dir modes dir]",
  "facet mode recommend [--goal \"...\"] [--strategy balanced|reliability|speed] [--repo .] [--dir modes dir] [--sprint-dir dir] [--no-history]",
  "facet mode export <id> [--out file] [--repo .] [--dir modes dir]",
  "facet mode import <bundle-file> [--id newId] [--force] [--repo .] [--dir modes dir]",
  "facet mode stats [--sprint-dir dir]",
  "facet mode use <id|none> [--repo .] [--dir modes dir] [--file active-mode-file]",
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
  const dispatchDir = process.env.TIDE_DISPATCH_DIR
    ? path.resolve(process.env.TIDE_DISPATCH_DIR)
    : path.join(os.homedir(), ".facet", "dispatch");
  return path.join(dispatchDir, "dev-mode");
}

function activeFileOf(flags) {
  return flags.file ? path.resolve(String(flags.file)) : defaultActiveFile();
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
  if (!keys.length || !Object.prototype.hasOwnProperty.call(files, "mode.json")) throw Object.assign(new Error("bundle.files must contain mode.json"), { code: "DEV_MODE_BUNDLE_INVALID" });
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
    if (positional.length > (["use", "init", "export", "import"].includes(cmd) ? 2 : 1)) throw Object.assign(new Error("unexpected positional arguments for mode " + cmd), { code: "USAGE" });
    const repoRoot = path.resolve(flags.repo ?? process.cwd());
    const dir = flags.dir ? path.resolve(flags.dir) : null;
    const activeFile = activeFileOf(flags);

    if (cmd === "list") {
      const listed = listDevModes({ repoRoot, dir });
      const validCount = listed.modes.filter((m) => m.ok).length;
      log(JSON.stringify({ ok: true, dir: listed.dir, count: listed.modes.length, validCount, active: readActiveMode(activeFile), activeFile, modes: listed.modes }));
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
      const id = String(flags.id ?? "fast-sprint").trim();
      const snapshot = loadDevModeSnapshot(id, { repoRoot, dir });
      log(JSON.stringify({ ok: true, active: readActiveMode(activeFile), activeFile, summary: summarizeDevMode(snapshot), mode: snapshot }));
      return 0;
    }

    if (cmd === "validate") {
      const onlyId = flags.id !== undefined ? String(flags.id).trim() : "";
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
      const ok = results.length > 0 && results.every((r) => r.ok);
      log(JSON.stringify({ ok, checked: results.length, active: readActiveMode(activeFile), activeFile, results }));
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

    if (cmd === "export") {
      const id = String(positional[1] ?? flags.id ?? "").trim();
      if (!id) throw Object.assign(new Error("usage: facet mode export <id> [--out file] [--repo .] [--dir modes dir]"), { code: "USAGE" });
      const snapshot = loadDevModeSnapshot(id, { repoRoot, dir });
      const modeDir = path.dirname(snapshot.manifestPath);
      const packed = readModeDirFiles(modeDir);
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
        files: packed.files,
      };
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
      if (!bundle || bundle.schema !== MODE_BUNDLE_SCHEMA) throw Object.assign(new Error(`unsupported mode bundle schema: ${bundle?.schema ?? "missing"}`), { code: "DEV_MODE_BUNDLE_INVALID" });
      validateBundleFiles(bundle.files);
      let manifest;
      try { manifest = JSON.parse(bundle.files["mode.json"]); } catch { throw Object.assign(new Error("bundle mode.json is not valid JSON"), { code: "DEV_MODE_BUNDLE_INVALID" }); }
      const targetId = String(flags.id ?? manifest?.id ?? "").trim();
      if (!/^[a-z][a-z0-9-]{1,63}$/.test(targetId)) throw Object.assign(new Error("mode bundle requires a valid mode id (a-z0-9-)"), { code: "DEV_MODE_BUNDLE_INVALID" });
      if (flags.id) {
        manifest.id = targetId;
        bundle.files["mode.json"] = JSON.stringify(manifest, null, 2) + "\n";
      }
      const modesDir = resolveDevModesDir({ repoRoot, dir });
      const targetDir = path.join(modesDir, targetId);
      if (fs.existsSync(targetDir) && !flags.force) {
        throw Object.assign(new Error(`development mode already exists: ${targetId} (${targetDir}); pass --force to overwrite`), { code: "DEV_MODE_EXISTS", details: { id: targetId, dir: targetDir } });
      }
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
        log(JSON.stringify({ ok: true, id: targetId, dir: targetDir, manifestPath: path.join(targetDir, "mode.json"), fileCount: Object.keys(bundle.files).length, summary: summarizeDevMode(snapshot) }));
        return 0;
      } catch (err) {
        fs.rmSync(targetDir, { recursive: true, force: true });
        if (existed && fs.existsSync(backupDir)) fs.renameSync(backupDir, targetDir);
        throw err;
      }
    }

    if (cmd === "stats") {
      const history = loadModeHistory({ dir: flags["sprint-dir"] ?? null });
      log(JSON.stringify({ ok: true, ...history }));
      return 0;
    }

    if (cmd === "use") {
      const id = String(positional[1] ?? flags.id ?? "").trim();
      if (!id) throw Object.assign(new Error("usage: facet mode use <id|none> [--repo .] [--file active-mode-file]"), { code: "USAGE" });
      let summary = null;
      const snapshot = id === "none" ? null : loadDevModeSnapshot(id, { repoRoot, dir });
      if (snapshot) summary = summarizeDevMode(snapshot);
      writeActiveMode(activeFile, id);
      log(JSON.stringify({ ok: true, active: id, file: activeFile, mode: summary }));
      return 0;
    }

    throw Object.assign(new Error("unknown mode subcommand: " + cmd), { code: "USAGE" });
  } catch (err) {
    logError(JSON.stringify({ ok: false, error: errorOf(err) }));
    return err?.code === "USAGE" ? 2 : 1;
  }
}

export default { modeMain };
