// ── Local ACP harness spawn specs — DERIVED from the harness catalog ────────
//
// lib/harness-catalog.json is the single source of harness facts (its own note:
// "Do not add a duplicate table without pinning it to this file by test"). An
// ACP harness is SPAWNABLE exactly when its catalog row says `adapter: "acp"`
// and one of its `execute.names` resolves on this host (PATH, or the doubao
// native bin dir). Nothing here is a hand-maintained per-harness table — that
// was the shape the user rejected (「这应该是 facet 的一种能力… 应该是 facet 的
// 机制来加」): installing any harness's ACP entrypoint must make it selectable
// with zero code change.
//
// Two facts cannot be derived from "the name is on PATH" and are measured into
// the catalog instead of this file:
//   · doubao's serve argv (`execute.acpArgs`: `acp serve -y`) and its model
//     alias table (display names; person-* ids dropped in 2.39.2);
//   · claude's adapter needs CLAUDE_CODE_EXECUTABLE pointing at a working
//     native CLI (`execute.acpEnv`) because the SDK-bundled binary fails to
//     exec on this host (spawn -88; measured 2026-12-10).
import { existsSync } from "node:fs";
import os from "node:os";
import { HARNESSES } from "../lib/harness-catalog.js";
import {
  acpRuntimeRoot,
  registryEntryFor,
  registryIdForCatalogHarness,
  resolveRegistryLaunch,
} from "./acp-registry.js";

const HOME = os.homedir();

// ACP harnesses whose binary is not on PATH by default: catalog id → the
// candidate install locations on this host, in preference order. The first
// candidate that exists wins; no candidate means "probe by name on PATH" (the
// common case: codex-acp, qwen, gemini, opencode, …).
//
// Why doubao lists TWO candidates (measured 2026-12-21, Mac mini M1 / 8GB):
// `~/.local/share/doubao-native/node_modules/.bin/doubao` is only a symlink to
// the npm package's `scripts/run.cjs`, which does an update-check round-trip and
// then `spawn()`s the real Mach-O binary under
// `~/Library/Application Support/doubao_cli/app/current/doubao`. Spawning the
// binstub therefore costs one whole extra node process per ACP session (10–12MB
// RSS, 18 extra PIDs at TIDE_SLOT_TARGET=18) whose only job is argv forwarding.
// Spawning the native binary directly removes that layer and the per-session
// update check. The binstub stays as the fallback so a host that only has the
// npm installation keeps working.
function doubaoAppBinary() {
  if (process.platform === "darwin") {
    return `${HOME}/Library/Application Support/doubao_cli/app/current/doubao`;
  }
  if (process.platform === "win32") {
    const base = process.env.LOCALAPPDATA || `${HOME}/AppData/Local`;
    return `${base}/doubao_cli/app/current/doubao.exe`;
  }
  const dataHome = process.env.XDG_DATA_HOME || `${HOME}/.local/share`;
  return `${dataHome}/doubao_cli/app/current/doubao`;
}

const INSTALL_PATHS = Object.freeze({
  doubao: [
    doubaoAppBinary(),
    `${HOME}/.local/share/doubao-native/node_modules/.bin/doubao`,
  ],
});

/** First existing path among a candidate list (a bare string works too). */
function firstExisting(candidates) {
  for (const p of Array.isArray(candidates) ? candidates : [candidates]) {
    if (p && !p.includes("undefined/") && existsSync(p)) return p;
  }
  return null;
}

// Friendly model slugs → doubao's own model ids. `doubao acp serve --model`
// rejects an unknown value by refusing the whole session, so a config written
// with a short slug (user's wording: "deepseek-v4.1-flash") must be mapped
// before it reaches argv. Both the native id and the display name work.
// 2026-12-13: doubao-native 2.39.2 dropped the internal person-* ids — the
// catalog now speaks DISPLAY NAMES ("DeepSeek V4.1 Flash", "豆包 2.1 Lite").
const DOUBAO_MODEL_ALIASES = Object.freeze({
  "deepseek-v4.1-flash": "DeepSeek V4.1 Flash",
  "deepseek-flash": "DeepSeek V4.1 Flash",
  "person-deepseek-v4-1-flash-261017": "DeepSeek V4.1 Flash",
});

// Models that actually accept `--effort max` (from `doubao model list --json`).
// Forcing max on every model breaks ones capped at high/medium (e.g. 豆包 2.1
// Lite / Auto → "此模型不支持所选的推理强度"). Only the default worker model
// keeps the explicit max default; other models fall back to doubao's own
// default_effort unless the caller passes `effort` explicitly.
const DOUBAO_MAX_EFFORT_MODELS = new Set([
  "DeepSeek V4.1 Flash",
  "DeepSeek V4 Pro",
  "Kimi K3.2 Flash",
  "Kimi K3.1 Pro 高速",
  "Kimi K3.1 Pro",
  "Kimi K3",
  "GLM 5.4",
  "GLM 5.3",
  "GLM 5.3 Flash",
  "MiniMax M4",
  "MiniMax M4 高速",
  "Step 5",
]);

// Catalog id aliases the tide lanes have historically used by friendly name.
const CATALOG_ALIASES = Object.freeze({
  claude: "claude-code",
  acp: "claude-code",
});

/** catalog row for a harness name (friendly alias resolved); null if unknown. */
export function catalogRowFor(harness) {
  const id = CATALOG_ALIASES[harness] ?? harness;
  return HARNESSES.find((h) => h.id === id || (h.aliases ?? []).includes(harness)) ?? null;
}

/** Where this harness's ACP entrypoint lives on this host, or null. */
function resolveEntrypoint(row) {
  const install = firstExisting(INSTALL_PATHS[row.id] ?? []);
  if (install) return install;
  for (const name of row.execute?.names ?? []) {
    for (const dir of String(process.env.PATH ?? "").split(":")) {
      if (!dir) continue;
      const p = `${dir}/${name}`;
      if (existsSync(p)) return p;
    }
  }
  return null;
}

/** ACP harness ids this host can spawn right now (the board/config picker reads this). */
export function availableLocalHarnesses() {
  return HARNESSES
    .filter((h) => h.execute?.adapter === "acp" && resolveEntrypoint(h))
    .map((h) => h.id);
}

/**
 * Compose the child env for a catalog harness. Catalog `acpEnv` may point at a
 * host-specific absolute binary (e.g. claude-code's `/opt/homebrew/bin/claude`,
 * needed by the macOS dev host). On another host that path does not exist —
 * dropping it lets the adapter fall back to its bundled binary instead of
 * spawning a missing path (seen on the Linux prod image: auth status failed:
 * spawn /opt/homebrew/bin/claude ENOENT). Explicit process env always wins.
 */
export function mergeHarnessEnv(row, baseEnv = process.env) {
  const env = { ...baseEnv, NO_COLOR: "1" };
  for (const [key, value] of Object.entries(row?.execute?.acpEnv ?? {})) {
    if (Object.prototype.hasOwnProperty.call(baseEnv, key)) continue;
    if (typeof value === "string" && value.startsWith("/") && !existsSync(value)) continue;
    env[key] = value;
  }
  return env;
}

/**
 * Resolve a spawn spec for one local harness into a workdir. Returns null when
 * the harness is unknown, is not an ACP harness, or its entrypoint is not
 * installed (the caller decides whether that is fatal) — never a half spec that
 * fails at spawn time.
 */
export function localAcpSpawnSpec(
  harness,
  { cwd, permissionMode = "bypass", model = null, effort = null, dataRoot = null, runtimeDir = null } = {},
) {
  const row = catalogRowFor(harness);
  if (row) {
    if (row.execute?.adapter !== "acp") return null;
    const command = resolveEntrypoint(row);
    if (command) {
      const args = [...(row.execute.acpArgs ?? [])];
      if (row.id === "doubao") {
        if (cwd) args.push("-C", cwd);
        if (permissionMode === "bypass" && !args.includes("-y")) args.push("-y");
        // Doubao default worker model stays DeepSeek at max reasoning; other
        // models only get max when they advertise support for it.
        const wanted = model ? (DOUBAO_MODEL_ALIASES[model] ?? model) : "DeepSeek V4.1 Flash";
        args.push("--model", wanted);
        if (effort) args.push("--effort", effort);
        else if (DOUBAO_MAX_EFFORT_MODELS.has(wanted)) args.push("--effort", "max");
      }
      // codex-acp takes config overrides, not a --model flag (its --help).
      if (row.id === "codex" && model) {
        args.push("-c", `model=${JSON.stringify(String(model))}`);
      }
      return {
        harness,
        // A bare command name (no slash) means "spawn the catalog adapter by name";
        // the ACP adapter layer resolves it via PATH itself.
        command,
        args,
        cwd,
        env: mergeHarnessEnv(row),
      };
    }
  }

  // Catalog row not installed (or a pure registry id): let the official ACP
  // Registry supply the launch — a verified cached binary, or npx/uvx on
  // demand. This is what turns one catalog table into dozens of harnesses.
  const registryId = row ? registryIdForCatalogHarness(row.id) : harness;
  const entry = registryId ? registryEntryFor(registryId, { dataRoot }) : null;
  if (!entry) return null;
  const launch = resolveRegistryLaunch(entry, { runtimeDir: acpRuntimeRoot(runtimeDir) });
  if (!launch.installed || !launch.command) return null;
  const args = [...(launch.args ?? [])];
  if (row?.id === "codex" && model && launch.transport === "npx") {
    // Registry codex-acp runs through npx; pass the model override the same way.
    args.push("-c", `model=${JSON.stringify(String(model))}`);
  }
  return {
    harness,
    command: launch.command,
    args,
    cwd,
    env: {
      ...mergeHarnessEnv(row),
      ...(launch.env ?? {}),
    },
  };
}
