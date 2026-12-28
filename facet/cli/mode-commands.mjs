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
  "facet mode recommend [--goal \"...\"] [--repo .] [--dir modes dir] [--sprint-dir dir] [--no-history]",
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
    if (positional.length > (cmd === "use" || cmd === "init" ? 2 : 1)) throw Object.assign(new Error("unexpected positional arguments for mode " + cmd), { code: "USAGE" });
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
      const picked = recommendDevModes({ goal: flags.goal ?? "", modes: listed.modes, history });
      log(JSON.stringify({
        ok: Boolean(picked.recommended),
        dir: listed.dir,
        goal: picked.goal,
        recommended: picked.recommended,
        candidates: picked.candidates,
        ...(picked.historySummary ? { historySummary: picked.historySummary } : {}),
        ...(history ? { historyDir: history.dir, historySprints: history.totalSprints } : {}),
        active: readActiveMode(activeFile),
      }));
      return picked.recommended ? 0 : 1;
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
