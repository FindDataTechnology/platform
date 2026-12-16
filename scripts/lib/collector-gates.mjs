// Collector repo gates: pure decision + execution helpers.
// Mirrors lint-changed.mjs isCode() logic (CODE_PATH / CODE_EXT + scripts|e2e|test prefixes)
// and check-locales.js locale tree detection (web/src/locales/, app/src/i18n/).

import path from "node:path";

// ---- isCode (mirrors scripts/lint-changed.mjs:31-32,137-142) ----
// Kept in sync with lint-changed.mjs: if that file changes its CODE_PATH/CODE_EXT
// or the prefix allowlist, update here and the comment pointers.
const CODE_PATH = /^(web\/src|packages|server|server\.js|lib|gateway|app\/src|agent-runner|scripts|facet|electron|miniapp|app)\/|^(server|task-engine|cron|db|pack-store|dsh-bridge)\.js$/;
const CODE_EXT = /\.(tsx?|jsx?|mjs|cjs)$/;

export function isCode(rel) {
  if (!CODE_EXT.test(rel)) return false;
  // Tests and e2e count too (lint-changed.mjs:147-149)
  if (/^(scripts|e2e|test)\//.test(rel)) return true;
  return CODE_PATH.test(rel);
}

// ---- Locale detection (mirrors scripts/check-locales.js:25-47) ----
// Locale trees: web/src/locales/ and app/src/i18n/
const LOCALE_PREFIXES = ["web/src/locales/", "app/src/i18n/"];

export function touchesLocales(files) {
  if (!Array.isArray(files)) return false;
  return files.some((f) => LOCALE_PREFIXES.some((p) => f.startsWith(p)));
}

// ---- Pure decision: what gates to run for a given file set ----
/**
 * @param {string[]} files - relative paths from repo root
 * @param {boolean} hasBiome - whether biome binary exists (caller decides logging; lint-changed.mjs itself exits 1 if missing)
 * @returns {{ biomeFiles: string[], locales: boolean }}
 */
export function collectorGatePlan({ files, hasBiome }) {
  void hasBiome; // decision stays biome-agnostic; lint-changed.mjs exits 1 when the binary is missing
  const biomeFiles = Array.isArray(files) ? files.filter(isCode) : [];
  const locales = touchesLocales(files);
  return { biomeFiles, locales };
}

// lint-changed.mjs:153 honors SKIP_LINT_HOOK=1 as a silent pass (emergency push
// escape hatch). The collector must actually judge every delivery, so never let
// that inherited bypass reach a gate child; everything else stays identical.
function gateEnv() {
  const env = { ...process.env };
  delete env.SKIP_LINT_HOOK;
  return env;
}

// ---- Execution: run the actual gate commands ----
/**
 * @param {Object} opts
 * @param {string} opts.cwd - worktree root (lint-changed.mjs uses cwd to resolve node_modules/.bin/biome)
 * @param {string[]} opts.biomeFiles - files to pass to lint-changed.mjs --files
 * @param {boolean} opts.locales - whether to run check-locales.js
 * @param {Function} opts.exec - exec function (cmd, args, opts) -> output string; throws with err.status/err.stdout/err.stderr
 * @param {number} [opts.timeout=120000] - child timeout (design D3: 120s, same as other gate calls)
 * @returns {{ ok: boolean, code: number, output: string, failedCommand?: string }}
 */
export function runCollectorGates({ cwd, biomeFiles, locales, exec, timeout = 120000 }) {
  // No gates to run
  if (!biomeFiles.length && !locales) {
    return { ok: true, code: 0, output: "" };
  }

  let combinedOutput = "";
  let firstFailure = null;

  // 1) lint-changed.mjs --files <space-joined-list>
  if (biomeFiles.length > 0) {
    const lintChangedPath = path.join(cwd, "scripts", "lint-changed.mjs");
    // lint-changed.mjs expects --files as ONE argv item (it splits itself at :104-111)
    const filesArg = biomeFiles.join(" ");
    try {
      const out = exec("node", [lintChangedPath, "--files", filesArg], { cwd, encoding: "utf8", timeout, stdio: "pipe", env: gateEnv() });
      combinedOutput += out;
    } catch (err) {
      // execFileSync sets stdout/stderr to empty strings (not undefined) when no output on that stream.
      // Use || to fall through on empty strings.
      const output = String(err.stdout || err.stderr || err.message || "");
      combinedOutput += output;
      firstFailure = {
        code: err.status ?? 1,
        output: combinedOutput,
        failedCommand: `node ${lintChangedPath} --files ${filesArg}`,
      };
      return { ok: false, ...firstFailure };
    }
  }

  // 2) check-locales.js (only if lint passed)
  if (locales) {
    const checkLocalesPath = path.join(cwd, "scripts", "check-locales.js");
    try {
      const out = exec("node", [checkLocalesPath], { cwd, encoding: "utf8", timeout, stdio: "pipe", env: gateEnv() });
      combinedOutput += out;
    } catch (err) {
      const output = String(err.stdout || err.stderr || err.message || "");
      combinedOutput += output;
      firstFailure = {
        code: err.status ?? 1,
        output: combinedOutput,
        failedCommand: `node ${checkLocalesPath}`,
      };
      return { ok: false, ...firstFailure };
    }
  }

  return { ok: true, code: 0, output: combinedOutput };
}
