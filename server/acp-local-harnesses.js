// ── Local ACP harness catalog (tide conductor's worker sources) ──────────────
//
// The catalog in lib/harness-catalog.json declares WHAT each harness is; this
// module knows HOW to start the ones installed on THIS machine, so the four
// conductor runners (and any ad-hoc dispatch script) can spawn a doubao or
// claude worker without each caller re-deriving the argv/env quirks.
//
// Two non-obvious per-harness facts are pinned here because they are measured,
// not documented:
//   · doubao: `doubao acp serve` — the official @bytedance/doubao-cli binary.
//   · claude: the @agentclientprotocol/claude-agent-acp adapter, which by
//     default spawns the native CLI bundled in @anthropic-ai/claude-agent-sdk;
//     that binary fails to exec on this host (spawn -88), so we point it at the
//     working installed `claude` via CLAUDE_CODE_EXECUTABLE. Measured: without
//     the override session/new is -32603; with it, a real turn writes a file.
import { existsSync } from "node:fs";
import os from "node:os";

const HOME = os.homedir();

// Friendly model slugs → doubao's own model ids. `doubao acp serve --model`
// rejects an unknown value by refusing the whole session, so a config written
// with a short slug (user's wording: "deepseek-v4.1-flash") must be mapped
// before it reaches argv. Both the native id and the display name work.
// 2026-12-13: doubao-native 2.39.2 dropped the internal person-* ids — the
// catalog now speaks DISPLAY NAMES ("DeepSeek V4.1 Flash", "豆包 2.1 Lite").
// Old slugs map to the display name; unknown values pass through untouched.
const DOUBAO_MODEL_ALIASES = Object.freeze({
  "deepseek-v4.1-flash": "DeepSeek V4.1 Flash",
  "deepseek-flash": "DeepSeek V4.1 Flash",
  "person-deepseek-v4-1-flash-261017": "DeepSeek V4.1 Flash",
});

export const LOCAL_ACP_HARNESSES = Object.freeze({
  doubao: {
    command: `${HOME}/.local/share/doubao-native/node_modules/.bin/doubao`,
    args: ["acp", "serve"],
    env: {},
  },
  claude: {
    command: "node",
    args: ["/opt/homebrew/lib/node_modules/@agentclientprotocol/claude-agent-acp/dist/index.js"],
    env: { CLAUDE_CODE_EXECUTABLE: "/opt/homebrew/bin/claude" },
  },
});

/**
 * Resolve a spawn spec for one local harness into a workdir. Returns null when
 * the harness is unknown or its binary is not installed (the caller decides
 * whether that is fatal) — never a half spec that fails at spawn time.
 */
export function localAcpSpawnSpec(harness, { cwd, permissionMode = "bypass", model = null, effort = null } = {}) {
  const base = LOCAL_ACP_HARNESSES[harness];
  if (!base) return null;
  if (harness === "doubao" && !existsSync(base.command)) return null;
  const args = [...base.args];
  // doubao is the only one taking `-C`/`-y` on the serve command line; claude's
  // adapter already runs in the spawned cwd and its permissions ride settings.
  if (harness === "doubao") {
    if (cwd) args.push("-C", cwd);
    if (permissionMode === "bypass") args.push("-y");
    // Doubao quota is effectively unlimited; default it to DeepSeek at max
    // reasoning (the strongest model it exposes) so worker turns are high quality.
    const wanted = model ? (DOUBAO_MODEL_ALIASES[model] ?? model) : "DeepSeek V4.1 Flash";
    args.push("--model", wanted);
    args.push("--effort", effort || "max");
  }
  return {
    harness,
    command: base.command,
    args,
    cwd,
    env: { ...process.env, NO_COLOR: "1", ...base.env },
  };
}

/** Which local harnesses can be spawned right now (binary present). */
export function availableLocalHarnesses() {
  return Object.keys(LOCAL_ACP_HARNESSES).filter((h) => {
    if (h === "doubao") return existsSync(LOCAL_ACP_HARNESSES[h].command);
    // claude adapter ships in the global node_modules; probe the file.
    const f = LOCAL_ACP_HARNESSES[h].args[0];
    return existsSync(f);
  });
}
