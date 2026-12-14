// ── The `.claude/settings.json` tool-face channel — read half ────────────────
//    (acp-readonly-role-tool-face 2.3 / design D2 · D4 · D5)
//
// `resources.toolFace` is materialized as `permissions.allow` / `permissions.deny`
// in the ACP workspace by `agent-runner/harness/acp-config-dir.js`
// (`applyToolFaceSettings`). This module is the READ half over that same file,
// so a deployment/role read surface can answer three questions without
// re-deriving the table:
//
//   toolFace          which face the role DECLARED (null = legacy, no face)
//   effectiveRules    which rules are actually ON DISK right now
//   lastDenials       what the rules have actually refused
//   verified          whether "on disk" also means "was enforced"
//
// Two honesty rules the design insists on (D4/D5), both encoded below:
//
// 1. "规则已写" is not "规则已生效". A face whose rules are present but which
//    has never refused anything is `unverified` — never `effective`. Only a
//    recorded DENIAL promotes a face to `effective`, because a denial is the one
//    observable proof that the harness read the file and applied the rule.
// 2. The face is layer ONE of three (workspace + credentials + rules). Settings
//    cannot stop `Bash` redirection (`echo x > src/x.js`) and cannot strip a
//    push credential. `evaluateToolCall` therefore reports exactly what the
//    SETTINGS decide — "pass" means "no tool-face rule matched, the harness
//    default applies", not "the action is safe".
// 3. ALLOW rows are inert in an UNTRUSTED workspace (measured 2026-12-10,
//    Claude Code 2.1.337): "Ignoring N permissions.allow entries from
//    .claude/settings.json: this workspace has not been trusted." DENY rows
//    apply either way — every live probe was refused exactly where its face
//    says it should be — so today the deny half enforces and the allow half
//    documents. A fresh `<homeRoot>/ws/<agentKey>` is always untrusted; making
//    the allow rows live needs the project marked trusted in the harness's own
//    global config, which is the config-dir owner's half
//    (agent-runner/harness/acp-config-dir.js ownAcpConfigDir).
//
// Dependency discipline: node builtins plus the runner's rules table only. The
// unit gate (`node --test scripts/test-claude-settings.mjs`) must run on a
// checkout with NO node_modules — that is what keeps this readable/testable on
// the 8GB worker boxes where the rest of the suite cannot even import.

import { appendFileSync, mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { toolFaceRules } from "../agent-runner/harness/acp-config-dir.js";

/** Workspace-relative landing spot of the settings file the harness reads. */
export const TOOL_FACE_SETTINGS_REL = path.join(".claude", "settings.json");
/** Workspace-relative denial ledger (one JSON row per refused tool call). */
export const TOOL_FACE_DENIALS_REL = path.join(".claude", ".tool-face-denials.jsonl");

// How many refusal rows a read face returns. Evidence is a sample, not a log
// dump — the full ledger stays on disk next to the settings file.
export const TOOL_FACE_DENIAL_SAMPLE = 20;

// Tools a path-scoped `Edit(<path>)` rule governs. Claude Code applies Edit
// path rules to every file-editing tool (Write/NotebookEdit included); that is
// why the docs face declares `Edit(openspec/changes/**)` and does NOT bare-deny
// `Edit` (a bare deny would also kill the allowed proposal write).
const FILE_EDIT_TOOLS = new Set(["Edit", "Write", "NotebookEdit", "MultiEdit"]);

export function toolFaceSettingsPath(workspace) {
  return path.join(workspace, TOOL_FACE_SETTINGS_REL);
}

export function toolFaceDenialsPath(workspace) {
  return path.join(workspace, TOOL_FACE_DENIALS_REL);
}

function settingsError(file, reason, code = "TOOL_FACE_SETTINGS_INVALID") {
  return Object.assign(
    new Error(`tool-face settings at ${file} is not a usable settings object (${reason})`),
    { code, path: file, reason },
  );
}

// Parse a settings file body into a permissions view. Throws the same
// `TOOL_FACE_SETTINGS_INVALID` vocabulary the writer refuses with, so an
// operator sees one error for one defect.
export function parseSettingsText(text, file = TOOL_FACE_SETTINGS_REL) {
  let value;
  try {
    value = JSON.parse(text);
  } catch {
    throw settingsError(file, "not valid JSON");
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw settingsError(file, "not a JSON object");
  }
  const permissions = value.permissions;
  if (permissions !== undefined && (!permissions || typeof permissions !== "object" || Array.isArray(permissions))) {
    throw settingsError(file, "permissions must be an object");
  }
  return value;
}

// The rule arrays as they exist on disk. A non-array (or a row that is not a
// string) is a defect worth naming: silently filtering it would report a rule
// set the harness cannot possibly be applying.
export function rulesOnDisk(settings, file = TOOL_FACE_SETTINGS_REL) {
  const lists = { allow: [], deny: [] };
  const permissions = settings?.permissions ?? {};
  for (const key of ["allow", "deny"]) {
    const raw = permissions[key];
    if (raw === undefined) continue;
    if (!Array.isArray(raw) || raw.some((v) => typeof v !== "string")) {
      throw settingsError(file, `permissions.${key} must be an array of strings`);
    }
    lists[key] = [...raw];
  }
  return lists;
}

// Declared rows that are no longer on disk, as `"<list>:<rule>"`. Extras on
// disk are NOT drift: the writer merges into a channel the agent may also
// write, so an added row is co-ownership, a missing row is a broken gate.
export function missingRules(declared, disk) {
  const out = [];
  for (const list of ["allow", "deny"]) {
    for (const rule of declared[list] ?? []) {
      if (!(disk[list] ?? []).includes(rule)) out.push(`${list}:${rule}`);
    }
  }
  return out;
}

// One JSONL row per refused call. A torn line is not a denial — skip it, never
// let the ledger's corruption masquerade as "nothing was ever refused".
export function parseDenialLog(text) {
  const rows = [];
  for (const line of String(text ?? "").split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const value = JSON.parse(trimmed);
      if (value && typeof value === "object" && !Array.isArray(value)) rows.push(value);
    } catch { /* torn write — not evidence of enforcement */ }
  }
  return rows;
}

// Append one refusal. The caller (harness adapter / permission policy) owns the
// decision; this only records what was decided, so the read face can upgrade a
// face from `unverified` to `effective` with a real observation.
export function recordToolFaceDenial(workspace, entry = {}) {
  const file = toolFaceDenialsPath(workspace);
  mkdirSync(path.dirname(file), { recursive: true });
  const row = {
    at: typeof entry.at === "string" && entry.at ? entry.at : new Date().toISOString(),
    toolFace: entry.toolFace == null ? null : String(entry.toolFace),
    tool: String(entry.tool ?? ""),
    rule: entry.rule == null ? null : String(entry.rule),
    input: entry.input ?? null,
  };
  appendFileSync(file, `${JSON.stringify(row)}\n`, { mode: 0o644 });
  return row;
}

function normalizeDenials(rows, limit) {
  return rows.slice(-limit).map((row) => ({
    at: typeof row.at === "string" ? row.at : null,
    tool: String(row.tool ?? ""),
    rule: row.rule == null ? null : String(row.rule),
    input: row.input ?? null,
  }));
}

// The read face (task 2.3). Always carries the four fields the contract names —
// `toolFace`, `toolSettingsPath`, `effectiveRules`, `lastDenials` — plus the two
// that keep them honest: `verified` and `status`.
//
// status ladder (first match wins):
//   undeclared  no `resources.toolFace` → legacy harness behavior, no file read
//   open        the face declares no rules at all (`code`) → there is no gate
//   missing     face declared, no settings file on disk → rules never landed
//   invalid     face unknown, or the file/permissions are unparseable
//   drift       a declared rule is gone from disk → the gate is not what was declared
//   effective   rules present AND at least one refusal was recorded
//   unverified  rules present, nothing refused yet — the honest default
//
// `denials` lets a caller inject events it already holds (the runner's session
// journal); when omitted the workspace ledger is read.
export function readToolFaceFace({
  workspace = null,
  toolFace = null,
  denials = null,
  limit = TOOL_FACE_DENIAL_SAMPLE,
} = {}) {
  const face = toolFace == null || toolFace === "" ? null : String(toolFace);
  const out = {
    toolFace: face,
    toolSettingsPath: face && workspace ? toolFaceSettingsPath(workspace) : null,
    effectiveRules: { allow: [], deny: [] },
    lastDenials: [],
    verified: false,
    status: "undeclared",
  };
  if (!face) return out; // legacy: nothing declared, nothing to verify

  let declared;
  try {
    declared = toolFaceRules(face);
  } catch (err) {
    return {
      ...out,
      status: "invalid",
      code: err?.code ?? "TOOL_FACE_UNKNOWN",
      error: String(err?.message ?? err),
    };
  }

  // An empty face (`code`) declares no rule, so there is nothing to land and
  // nothing to verify. Saying `missing` here would read as a broken gate; the
  // honest answer is that this role has no gate at all.
  if (declared.allow.length === 0 && declared.deny.length === 0) {
    return {
      ...out,
      declaredRules: declared,
      status: "open",
      note: "this face declares no rules — the harness default applies to every tool",
    };
  }

  // Evidence first: a refusal proves enforcement even if the file was later
  // damaged, and a damaged file with clean history is still unverified.
  let rows = [];
  if (Array.isArray(denials)) {
    rows = denials;
  } else if (workspace) {
    try {
      rows = parseDenialLog(readFileSync(toolFaceDenialsPath(workspace), "utf8"));
    } catch (err) {
      if (err?.code !== "ENOENT") rows = [];
    }
  }
  out.lastDenials = normalizeDenials(rows, limit);

  if (!workspace) {
    return { ...out, declaredRules: declared, status: "missing", error: "no workspace" };
  }

  let raw = null;
  try {
    raw = readFileSync(out.toolSettingsPath, "utf8");
  } catch (err) {
    if (err?.code !== "ENOENT") {
      return {
        ...out,
        declaredRules: declared,
        status: "invalid",
        code: "TOOL_FACE_SETTINGS_UNREADABLE",
        error: String(err?.message ?? err),
      };
    }
  }
  const withDeclared = { ...out, declaredRules: declared };
  if (raw === null) return { ...withDeclared, status: "missing" };

  let disk;
  try {
    disk = rulesOnDisk(parseSettingsText(raw, out.toolSettingsPath), out.toolSettingsPath);
  } catch (err) {
    return {
      ...withDeclared,
      status: "invalid",
      code: err?.code ?? "TOOL_FACE_SETTINGS_INVALID",
      error: String(err?.message ?? err),
    };
  }
  const absent = missingRules(declared, disk);
  const verified = absent.length === 0 && out.lastDenials.length > 0;
  return {
    ...out,
    effectiveRules: disk,
    declaredRules: declared,
    missingRules: absent,
    verified,
    status: absent.length > 0 ? "drift" : verified ? "effective" : "unverified",
  };
}

// ── Rule evaluation (what the SETTINGS decide for one tool call) ─────────────
//
// Mirrors the rule subset this repo writes and Claude Code documents:
//   "Edit" / "Write" / "NotebookEdit"     bare tool rules
//   "Edit(<glob>)"                        path rules, applied to every file-editing tool
//   "Bash(<prefix> *)" / "Bash(<prefix>:*)" command-prefix rules
// Deny wins over allow (the settings contract). No match = `pass`: the harness's
// own default decides, which is exactly why a bare `Bash` read is not blocked by
// a review face.
//
// Not a sandbox (D4): the prefix match is literal, so `cd /tmp && git push` is
// `pass` here. Closing that belongs to the credential/worktree layers — see
// openspec/changes/acp-readonly-role-tool-face/design.md D4.
const RULE_RE = /^([A-Za-z][A-Za-z0-9]*)(?:\((.*)\))?$/;

function globToRegExp(pattern) {
  const p = String(pattern).replace(/\\/g, "/").replace(/^\.\//, "");
  let source = "";
  for (let i = 0; i < p.length; i += 1) {
    const ch = p[i];
    if (ch === "*") {
      if (p[i + 1] === "*") {
        i += 1;
        if (p[i + 1] === "/") {
          i += 1;
          source += "(?:.*/)?"; // `**/` = zero or more directories
        } else {
          source += ".*";
        }
      } else {
        source += "[^/]*";
      }
    } else if ("\\^$.|?+()[]{}".includes(ch)) {
      source += `\\${ch}`;
    } else {
      source += ch;
    }
  }
  return new RegExp(`^${source}$`);
}

function pathMatches(pattern, target) {
  if (typeof target !== "string" || !target) return false;
  const clean = target.replace(/\\/g, "/").replace(/^\.\//, "");
  const pat = String(pattern).replace(/\\/g, "/").replace(/^\.\//, "");
  if (pat.endsWith("/**")) {
    const base = pat.slice(0, -3);
    return clean === base || clean.startsWith(`${base}/`);
  }
  return globToRegExp(pat).test(clean);
}

function bashPrefixMatches(pattern, command) {
  let prefix = String(pattern).trim();
  if (!prefix) return false;
  if (prefix.endsWith(":*")) prefix = prefix.slice(0, -2);
  else if (prefix.endsWith(" *")) prefix = prefix.slice(0, -2);
  else if (prefix.endsWith("*")) prefix = prefix.slice(0, -1);
  prefix = prefix.trim();
  if (!prefix) return false;
  const cmd = String(command ?? "").trim();
  if (cmd === prefix) return true;
  if (!cmd.startsWith(prefix)) return false;
  const next = cmd[prefix.length];
  return next === " " || next === "\t" || next === ";";
}

function ruleMatches(rule, tool, target, command) {
  const parsed = RULE_RE.exec(String(rule));
  if (!parsed) return false;
  const [, name, arg] = parsed;
  if (arg === undefined) return name === tool; // bare tool rule
  if (name === "Bash") return tool === "Bash" && bashPrefixMatches(arg, command);
  if (name !== tool && !(name === "Edit" && FILE_EDIT_TOOLS.has(tool))) return false;
  return pathMatches(arg, target);
}

function targetPathOf(input) {
  const value = input?.file_path ?? input?.notebook_path ?? input?.path ?? null;
  return typeof value === "string" ? value : null;
}

/**
 * Decide one tool call against a face's rules.
 *
 * @returns {{decision: "deny"|"allow"|"pass", rule: string|null}}
 *   `deny`/`allow` name the rule that fired; `pass` means no tool-face rule
 *   matched and the harness default applies.
 */
export function evaluateToolCall(toolFace, { tool, input = {} } = {}) {
  const rules = toolFaceRules(toolFace);
  const name = String(tool ?? "");
  const target = targetPathOf(input);
  const command = typeof input?.command === "string" ? input.command : "";
  for (const rule of rules.deny) {
    if (ruleMatches(rule, name, target, command)) return { decision: "deny", rule };
  }
  for (const rule of rules.allow) {
    if (ruleMatches(rule, name, target, command)) return { decision: "allow", rule };
  }
  return { decision: "pass", rule: null };
}

// ── Harness capability gate (2.2) ────────────────────────────────────────────
//
// A declared face is a promise; a harness with no settings-file channel cannot
// keep it, and serving anyway is the silent divergence the declaration exists
// to prevent. Extracted from the materializer so a fake catalog record can be
// judged without a real harness (task 2.2's criterion).
//
// `layout` is optional: pass `null` (not `undefined`) to also refuse a harness
// that reads settings but has no native workspace layout to land them in.
export function assertToolFaceSupported({ toolFace = null, harnessName = null, record = null, layout = undefined } = {}) {
  if (toolFace == null || toolFace === "") return null;
  if (record?.execute?.toolSettings !== true) {
    throw Object.assign(
      new Error(
        `[TOOL_FACE_UNSUPPORTED] descriptor declares resources.toolFace '${toolFace}' but harness '${harnessName}' does not read .claude/settings.json (execute.toolSettings is not declared)`,
      ),
      { code: "TOOL_FACE_UNSUPPORTED", harness: harnessName, toolFace, reason: "no_tool_settings_channel" },
    );
  }
  if (layout === null) {
    throw Object.assign(
      new Error(
        `[TOOL_FACE_UNSUPPORTED] descriptor declares resources.toolFace '${toolFace}' but harness '${harnessName}' has no native workspace layout — the settings file has no landing spot`,
      ),
      { code: "TOOL_FACE_UNSUPPORTED", harness: harnessName, toolFace, reason: "no_layout" },
    );
  }
  return { toolFace: String(toolFace), harness: harnessName };
}
