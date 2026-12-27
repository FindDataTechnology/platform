// facet mode CLI: list / show / validate development-mode plugins (tide-development-mode/1).

import path from "node:path";
import { listDevModes, loadDevModeSnapshot, summarizeDevMode } from "../../lib/development-modes.js";

const BOOLEAN_FLAGS = new Set(["json", "help"]);
const USAGE = [
  "facet mode list [--repo .] [--dir modes dir]",
  "facet mode show [--id fast-sprint] [--repo .] [--dir modes dir]",
  "facet mode validate [--id fast-sprint] [--repo .] [--dir modes dir]",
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
    if (positional.length > 1) throw Object.assign(new Error("unexpected positional arguments for mode " + cmd), { code: "USAGE" });
    const repoRoot = path.resolve(flags.repo ?? process.cwd());
    const dir = flags.dir ? path.resolve(flags.dir) : null;

    if (cmd === "list") {
      const listed = listDevModes({ repoRoot, dir });
      const validCount = listed.modes.filter((m) => m.ok).length;
      log(JSON.stringify({ ok: true, dir: listed.dir, count: listed.modes.length, validCount, modes: listed.modes }));
      return 0;
    }

    if (cmd === "show") {
      const id = String(flags.id ?? "fast-sprint").trim();
      const snapshot = loadDevModeSnapshot(id, { repoRoot, dir });
      log(JSON.stringify({ ok: true, summary: summarizeDevMode(snapshot), mode: snapshot }));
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
      log(JSON.stringify({ ok, checked: results.length, results }));
      return ok ? 0 : 1;
    }

    throw Object.assign(new Error("unknown mode subcommand: " + cmd), { code: "USAGE" });
  } catch (err) {
    logError(JSON.stringify({ ok: false, error: errorOf(err) }));
    return err?.code === "USAGE" ? 2 : 1;
  }
}

export default { modeMain };