// ── ACP workspace materialization (add-harness-materializer D2/D5) ───────────
//
// The serving plane's half of the pack materializer: a deployment whose
// harness is an ACP binary gets its pack content in the layout THAT harness
// natively reads — a private workspace, never a DSH_HOME (the pre-slice④
// runner composed a dsh home no ACP process ever opened, and the pack's
// persona/skills/MCP silently never reached the agent). The 谦面 CLI
// (facet/cli) owns the local-install half over the same manifest fields; the
// two halves converge on the pack manifest, not on shared code (different
// surfaces: a user's ~/.claude vs a runner-private workspace plus the ACP
// session wire).
//
// Path ownership (preserve-acp-workspace-agent-writes): the workspace is
// BOTH the platform's materialization surface AND the agent's own session
// cwd — the agent writes CLAUDE.md notes and puts skills under .claude/skills/
// as normal workflow. Layout discipline therefore splits ownership:
//   CLAUDE.md    — persona lives in a managed block (`facet:instructions:<packId>`);
//                  bytes outside the block are agent-authored and untouched.
//   .claude/skills/ — platform skills are tracked in .facet-skills.json;
//                  only directories listed there are deleted on re-materialize.
//                  Agent-authored skills (not in the manifest) survive restarts.
//   data/        — never removed (same as dsh home).
//   All other files in workspace — never touched by materialization.

import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { ensureHomeOwnership } from "./compose.js";
import { applyToolFaceSettings } from "./harness/acp-config-dir.js";
import { assertToolFaceSupported, readToolFaceFace } from "../claude/settings.js";
import { canonicalHarnessId, getHarness, moduleTarget } from "../lib/harness-catalog.js";
import {
  FACET_MODULE_KINDS,
  moduleEntries,
  moduleFilePath,
  moduleMarker,
  renderModuleEntry,
  upsertModuleBlock,
} from "../lib/harness-modules.js";
// The dsh tree writer (renderSkillMd + auxiliary `files` reconciliation) — one
// implementation for both serving planes: an ACP workspace must land the same
// bytes a dsh home would, or a skill that ships scripts/ reads differently in
// the cloud than on the user's machine.
import { writeSkillTree } from "../skill-materialize.js";

// The SAME suffix the dsh persona preset row carries (compose.js — one
// composition voice across harnesses). Both literals must stay in lockstep;
// the materializer suite trips the drift by reading compose.js's source.
const SERVING_SUFFIX = "\n\nYou are serving as a standing A2A agent service; answer in text.";

// The layout each harness name maps to (design D5). Names resolve through the
// canonical harness catalog (openspec: unify-harness-capability-domain); a
// harness this runner hosts but whose catalog record declares no layout serves
// bare with the gap named, never pretending content landed.
export function acpLayoutFor(harnessName) {
  return getHarness(harnessName)?.execute?.layout ?? null;
}

// The workspace-native landing spots for one ACP harness, derived from the
// catalog's install facet (one source — never a second table here):
//   persona file = the instructions file's BASENAME at the workspace root
//     (~/.claude/CLAUDE.md → CLAUDE.md, ~/.codex/AGENTS.md → AGENTS.md):
//     every ACP harness reads project-level instructions from its session cwd,
//     and the basename is the harness's own project-file convention.
//   skills dir  = the skills dir's tail under the workspace
//     (~/.claude/skills → .claude/skills, ~/.config/opencode/skills → .config/opencode/skills).
// A harness with no instructionsFile (or no skillsDir) gets null for that part:
// the caller NAMES it as unmapped, never guesses a spot.
export function acpLandingFor(harnessName) {
  const rec = getHarness(harnessName);
  if (!rec?.execute?.layout) return null;
  const instructions = rec.install?.instructionsFile ?? null;
  const skills = rec.install?.skillsDir ?? null;
  const rel = (p) => (p?.startsWith("~/") ? p.slice(2) : p && p.startsWith("/") ? p.slice(1) : p);
  return {
    personaFile: instructions ? path.basename(instructions) : null,
    skillsDir: skills ? rel(skills) : null,
  };
}

// Materialize `<homeRoot>/ws/<agentKey>/` for one ACP-harness deployment.
// `entry` is the registry agent entry (descriptor = entry.metadata),
// `skillContents` maps descriptor.skills paths → either the legacy SKILL.md
// body string or a packaged tree `{ body, files?, frontmatter? }` (fetched by
// the caller, exactly as the dsh path fetches). Returns
// { workspace, dataDir, dataQuotaMb, unmapped, layout, toolFace } — `unmapped`
// names the declared content parts that found no native mapping (bare layouts
// only; a mapped layout either lands content or throws), and `toolFace` is the
// role's READ face over the settings file it just wrote (null when the role
// declared no face — legacy behavior, nothing written, nothing claimed).
export function materializeAcpWorkspace({ homeRoot, agentKey, entry, skillContents, harnessName, memoryDiscipline = null, log = console }) {
  const descriptor = entry.metadata ?? {};
  const workspace = path.join(homeRoot, "ws", agentKey);
  ensureHomeOwnership(workspace);
  mkdirSync(workspace, { recursive: true });
  const layout = acpLayoutFor(harnessName);

  // Per-role built-in tool face (acp-readonly-role-tool-face 2.1/2.2). The
  // role declares it on `resources.toolFace`; composeDescriptor copies it to
  // `descriptor.toolFace` (the raw agent shape stays readable here too, so a
  // fixture/legacy entry carrying `resources` needs no second path). The face
  // is honorable only where the harness's native layout reads
  // `.claude/settings.json` — the catalog's `execute.toolSettings: true`. Any
  // other harness FAILS LOUD: serving a role with a face it cannot enforce is
  // exactly the silent divergence this declaration exists to prevent. Absent
  // declaration = legacy: no settings file, no gate.
  const toolFace = descriptor.toolFace ?? descriptor.resources?.toolFace ?? null;
  if (toolFace != null) {
    // The refusal itself lives in claude/settings.js (2.2): a fake catalog
    // record can then be judged in a unit test with no real harness. This call
    // site only supplies the catalog record and the landing layout — a harness
    // that reads settings but has no native layout has nowhere to write them,
    // and that is the same refusal, not a quiet skip.
    assertToolFaceSupported({ toolFace, harnessName, record: getHarness(harnessName), layout });
  }

  // Data workspace: harness-NEUTRAL (the env channel any process reads), so
  // it materializes for every layout — bare included. Same shape and same
  // never-remove discipline as the dsh home's data dir.
  let dataDir = null;
  let dataQuotaMb = null;
  if (descriptor.workspace?.enabled === true) {
    dataDir = path.join(workspace, "data");
    mkdirSync(dataDir, { recursive: true });
    const quotaMb = Number(descriptor.workspace.quotaMb);
    if (Number.isInteger(quotaMb) && quotaMb > 0) dataQuotaMb = quotaMb;
  }

  if (!layout) {
    const unmapped = [];
    if (descriptor.persona || entry.name || descriptor.agentName) unmapped.push("persona");
    if ((descriptor.skills ?? []).length > 0) unmapped.push("skills");
    if ((descriptor.mcpServers ?? []).length > 0) unmapped.push("mcpServers");
    if (unmapped.length > 0) {
      log.warn(`[agent-runner] harness '${harnessName}' has no native layout for ${unmapped.join(", ")} — serving bare (cwd/env/model only)`);
    }
    return { workspace, dataDir, dataQuotaMb, unmapped, layout: null, toolFace: null };
  }

  // Layout-driven materialization (D1/D2): the landing spots come from the
  // catalog's install facet, so a new ACP harness materializes with no new
  // branch here. claude-code stays byte-identical: ~/.claude/CLAUDE.md →
  // CLAUDE.md at the root, ~/.claude/skills → .claude/skills.
  const landing = acpLandingFor(harnessName);
  const unmapped = [];
  const name = entry.name || descriptor.agentName || null;
  const persona = descriptor.persona || name;
  const packId = descriptor.packId ?? "pack";
  if (persona) {
    if (!landing?.personaFile) {
      // A harness with no declared instructions file cannot take a persona.
      unmapped.push("persona");
      log.warn(`[agent-runner] harness '${harnessName}' declares no instructionsFile — persona did not land`);
    } else {
      const personaFile = path.join(workspace, landing.personaFile);
      // One-time migration: old form (whole file = persona, no marker) →
      // block form. Detect by checking if the file exists and lacks our marker.
      let current = "";
      try { current = readFileSync(personaFile, "utf8"); } catch (err) { if (err?.code !== "ENOENT") throw err; }
      const marker = moduleMarker("instructions", packId);
      const blockText = `<!-- ${marker}:begin -->\n## Persona\n\n${persona}${SERVING_SUFFIX}${memoryDiscipline ?? ""}\n<!-- ${marker}:end -->\n`;
      if (current && !current.includes(`<!-- ${marker}:begin -->`)) {
        // Old shape: entire file was persona. Replace with block form.
        writeFileSync(personaFile, blockText);
      } else {
        writeFileSync(personaFile, upsertModuleBlock(current, marker, blockText));
      }
    }
  } else {
    log.warn(`[agent-runner] no persona for ${agentKey}; the ACP harness runs on its bare preset`);
  }

  // Skills: only delete platform-owned subdirectories, never the whole root.
  // A manifest file (.facet-skills.json) tracks which dirs the platform wrote;
  // on re-materialize we delete only those, preserving agent-authored skills
  // (task 2.1). The root itself is the catalog-declared skills dir.
  const declaredSkills = (descriptor.skills ?? []);
  let currentOwned = [];
  if (declaredSkills.length > 0 && !landing?.skillsDir) {
    unmapped.push("skills");
    log.warn(`[agent-runner] harness '${harnessName}' declares no skillsDir — skills did not land`);
  } else if (landing?.skillsDir) {
    const skillsRoot = path.join(workspace, landing.skillsDir);
    const manifestPath = path.join(skillsRoot, ".facet-skills.json");
    const previousOwned = new Set();
    try {
      const raw = JSON.parse(readFileSync(manifestPath, "utf8"));
      if (Array.isArray(raw)) for (const n of raw) previousOwned.add(String(n));
    } catch { /* first materialize or corrupt manifest — nothing to clean */ }
    for (const oldName of previousOwned) {
      rmSync(path.join(skillsRoot, oldName), { recursive: true, force: true });
    }
    mkdirSync(skillsRoot, { recursive: true });
    for (const skillPath of declaredSkills) {
      const skillName = String(skillPath).split("/").pop();
      // Two accepted shapes (add-external-skill-install packaging):
      //   "body"                          — legacy, the SKILL.md body alone
      //   { body, files?, frontmatter? }  — the whole skill package tree
      const raw = skillContents?.[skillPath];
      const tree = typeof raw === "string" ? { body: raw } : raw;
      if (!tree || typeof tree.body !== "string") {
        throw new Error(`skill content unavailable for ${skillPath} (cannot compose ${agentKey})`);
      }
      const dir = path.join(skillsRoot, skillName);
      mkdirSync(dir, { recursive: true });
      // The same writer the dsh home uses: SKILL.md (the packed frontmatter
      // re-emitted when the package captured one) plus the auxiliary files,
      // stale ones reconciled. A legacy string carries no frontmatter and no
      // files, so its body lands verbatim — byte-identical to before this
      // materializer learned trees.
      writeSkillTree(dir, {
        name: skillName,
        description: tree.description,
        content: tree.body,
        frontmatter: tree.frontmatter,
        files: tree.files,
      });
      currentOwned.push(skillName);
    }
    writeFileSync(manifestPath, JSON.stringify(currentOwned));
  }

  const unmappedModules = materializeDeclaredModules({
    workspace, descriptor, harnessName, log,
  });

  // Enforce the declared face on the harness's own settings channel, after the
  // skills/modules landed (the `.claude` root exists by now either way; the
  // writer creates it when it doesn't). A `code` face declares no rules and
  // writes nothing. The read face is then taken from the FILE, not from the
  // declaration: what the caller sees is what the harness will read, and it
  // says `unverified` until a refusal is actually recorded (design D5).
  let toolFaceFace = null;
  if (toolFace != null) {
    applyToolFaceSettings(workspace, toolFace, { log });
    toolFaceFace = readToolFaceFace({ workspace, toolFace });
  }

  return { workspace, dataDir, dataQuotaMb, unmapped, unmappedModules, layout, toolFace: toolFaceFace };
}

// §6: the four declaration-only module kinds, into the landing spots the
// harness catalog names. Modules land in the private workspace (never the
// user's home — a hosted deployment has no user home to write to), so the
// declared `~/…` spot is re-rooted under `workspace/` and keeps its tail. A
// kind the harness declares no spot for is NAMED, never guessed: the same
// honesty rule the CLI applies, because a silently dropped module is a pack
// that reads different in the cloud than on the user's machine.
function materializeDeclaredModules({ workspace, descriptor, harnessName, log }) {
  // The descriptor itself carries the four sets (lib/agent-serving.js); a
  // test fixture that only supplies them on a nested manifest still works.
  const manifest = descriptor.packManifest ?? descriptor;
  const harness = canonicalHarnessId(harnessName) ?? harnessName;
  const packId = descriptor.packId ?? "pack";
  const unmapped = [];
  for (const kind of FACET_MODULE_KINDS) {
    const entries = moduleEntries(manifest, kind);
    if (entries.length === 0) continue;
    const declared = moduleTarget(harness, kind);
    if (!declared) {
      unmapped.push(kind);
      continue;
    }
    // `~/.claude/commands` → `<workspace>/.claude/commands`; the tail is the
    // harness's own convention, which is what makes it native.
    const rel = declared.startsWith("~/") ? declared.slice(2) : declared;
    const target = path.join(workspace, rel);
    try {
      if (kind === "instructions") mkdirSync(path.dirname(target), { recursive: true });
      else mkdirSync(target, { recursive: true });
      for (const entry of entries) {
        const file = moduleFilePath(kind, entry, target, harness);
        const { marker, text } = renderModuleEntry(kind, entry, { packId, harness });
        let current = "";
        try { current = readFileSync(file, "utf8"); } catch (err) { if (err?.code !== "ENOENT") throw err; }
        writeFileSync(file, upsertModuleBlock(current, marker, text));
      }
    } catch (err) {
      // A module that cannot land must not sink the deployment: the agent is
      // still useful without it, and the warning is the record.
      unmapped.push(kind);
      log.warn(`[agent-runner] ${kind} could not materialize for '${harnessName}': ${err?.message || err}`);
    }
  }
  if (unmapped.length > 0) {
    log.warn(`[agent-runner] harness '${harnessName}' declares no location for ${unmapped.join(", ")} — those modules did not land`);
  }
  return unmapped;
}

// One ACP wire row per registry MCP reference — the http branch of the
// installed SDK's schema (0.14.1 McpServerHttp: {type:"http", name, url,
// headers}, where headers is an ARRAY of {name,value} entries — NOT a record;
// claude-code-acp maps the entries onto its SDK's header map). URL source
// and token discipline are mcpEntry's: the runner's registry credential
// rides the Authorization header, the same credential the dsh loader row
// uses.
export function acpMcpServers(names, registryClient, token) {
  return (names ?? []).map((name) => ({
    type: "http",
    name: String(name),
    url: registryClient.mcpUrlFor(name),
    headers: token ? [{ name: "Authorization", value: `Bearer ${token}` }] : [],
  }));
}

// The per-deployment credential override for an ACP spawn (design D4). The
// standing credential arrives through the runner's acpEnv; the deployer's
// billing key replaces it through these two vars — BOTH, because the
// standing credential sets API_KEY and AUTH_TOKEN and the SDK may prefer
// either; overriding one would leave the agent authenticating (and billing)
// on the other. Pure on purpose: the policy is testable without a process.
export function acpCredentialEnv(billingKeyValue) {
  if (typeof billingKeyValue !== "string" || !billingKeyValue) return null;
  return { ANTHROPIC_API_KEY: billingKeyValue, ANTHROPIC_AUTH_TOKEN: billingKeyValue };
}

// The fail-closed refusal for deployment secrets on an ACP harness (design
// D4): the process env is not a controlled channel for an arbitrary ACP
// binary (proc-visible, no file discipline), and the pre-slice④ behavior —
// pinning them into a DSH_HOME the harness never opens — silently lost
// them. Structured so the manager's error is distinguishable from a secret
// FETCH failure: the code names the missing channel, not the ref.
export function acpSecretsRefusal(secretRefs, harnessName) {
  const names = Object.keys(secretRefs ?? {});
  if (names.length === 0) return null;
  return Object.assign(
    new Error(
      `deployment secrets declared (${names.join(", ")}) but harness '${harnessName}' has no controlled secrets channel — ` +
      `deploy this agent on the dsh harness or drop the secrets`,
    ),
    { code: "HARNESS_SECRETS_UNSUPPORTED", harness: harnessName, secrets: names },
  );
}

// The owner of owner-scoped tools on a runner-carried harness
// (add-acp-input-request-owner). There is no per-user profile here to inject
// one, so the precedence is: the deployment descriptor's deployer identity
// (written from the deploying session's authorization context at deploy time)
// → the runner deployment's standing INPUT_REQUEST_OWNER_EMAIL. Empty means
// "no owner": the caller must then NOT mount the tool, because a card with no
// owner is a row nobody can answer.
export function inputRequestOwnerOf(descriptor, config) {
  const raw = descriptor?.deployer_email || config?.inputRequestMcpOwner || "";
  return String(raw).trim().toLowerCase();
}
