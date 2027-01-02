// ── ACP workspace materialization (add-harness-materializer D2/D5) ───────────
//
// The serving plane's half of the pack materializer: a deployment whose
// harness is an ACP binary gets its pack content in the layout THAT harness
// natively reads — a private workspace, never a DSH_HOME (the pre-slice④
// runner composed a dsh home no ACP process ever opened, and the pack's
// persona/skills/MCP silently never reached the agent). The FACET CLI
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
// 内容寻址缓存（任务 2.5）：同一份技能在 N 个会话里只落一份字节，其余是硬链。
import { landSkillFromCache } from "./skill-cache.js";
// Context surface contract (agent-context-injection 1.2)
import {
  CONTEXT_SURFACE_VERSION,
  validateContextSurfaceDeclaration,
  resolveContextSurface,
  issueContextSurfaceReceipt,
  writeContextSurfaceReceipt,
  contextSurfaceCounts,
} from "../lib/context-surface.js";

// The SAME suffix the dsh persona preset row carries (compose.js — one
// composition voice across harnesses). Both literals must stay in lockstep;
// the materializer suite trips the drift by reading compose.js's source.
const SERVING_SUFFIX = "\n\nYou are serving as a standing A2A agent service; answer in text.";

// The pre-change `unmapped` array spoke bare part names ("persona" / "skills" /
// "mcpServers") while the receipt speaks section kinds. Keep the old shape for
// callers that still read it, derived from the receipt so there is one source
// of truth (tasks.md 1.2: legacy unmapped is receipt-derived).
const LEGACY_UNMAPPED_NAME = { instructions: "persona", skills: "skills", mcp: "mcpServers" };

export function legacyUnmappedFromReceipt(receipt) {
  const out = [];
  for (const entry of receipt?.unmapped ?? []) {
    const name = LEGACY_UNMAPPED_NAME[entry.kind];
    if (name && !out.includes(name)) out.push(name);
  }
  return out;
}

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

// harden-acp-runtime-boundary D4: a deployment that declares a persona or
// skills but lands neither is not "deployed" — it is an agent running bare
// while every visible surface (receipt, job status) says the context pack was
// applied. Measured on origin/main: doubao and kimi both came up with
// persona/skills unmapped (reason no_instructions_file / no_skills_dir) and the
// call still returned success. Refuse by default; FACET_CONTEXT_LANDING=degrade
// keeps the old behaviour and is recorded on the receipt.
export function assertContextLanding({ harnessName, parts, log = console }) {
  const missing = [...new Set((parts ?? []).filter((p) => p === "persona" || p === "skills"))];
  if (missing.length === 0) return { contextLanding: "landed" };
  if (process.env.FACET_CONTEXT_LANDING === "degrade") {
    log.warn(`[agent-runner] harness '${harnessName}' cannot land ${missing.join(", ")} — degraded (FACET_CONTEXT_LANDING=degrade)`);
    return { contextLanding: "degraded" };
  }
  const err = new Error(
    `CONTEXT_LANDING_UNSUPPORTED: harness '${harnessName}' has no native spot for ${missing.join(", ")}; deploying would serve an agent with the declared context silently missing. Set FACET_CONTEXT_LANDING=degrade to accept a degraded deployment.`,
  );
  err.code = "CONTEXT_LANDING_UNSUPPORTED";
  err.details = { harness: harnessName, missing, degradeSwitch: "FACET_CONTEXT_LANDING=degrade" };
  throw err;
}

// Materialize `<homeRoot>/ws/<agentKey>/` for one ACP-harness deployment.
// `entry` is the registry agent entry (descriptor = entry.metadata),
// `skillContents` maps descriptor.skills paths → either the legacy SKILL.md
// body string or a packaged tree `{ body, files?, frontmatter? }` (fetched by
// the caller, exactly as the dsh path fetches). Returns
// { workspace, dataDir, dataQuotaMb, unmapped, unmappedModules, layout, toolFace, contextSurface } —
// `contextSurface` is the receipt also written to
// `<workspace>/.facet-context-surface.json`; the legacy `unmapped` array is
// derived from that receipt (bare part names), `unmappedModules` names the
// declarative modules that found no catalog spot, and `toolFace` is the
// role's READ face over the settings file it just wrote (null when the role
// declared no face — legacy behavior, nothing written, nothing claimed).
export function materializeAcpWorkspace({ homeRoot, agentKey, workspaceDir = null, entry, skillContents, harnessName, memoryDiscipline = null, skillCacheRoot = null, log = console }) {
  const descriptor = entry.metadata ?? {};
  // 会话级能力挂载（execution-plane-decoupling P1 / C1）：调用方可以给一个
  // 会话独占的 workspace 根，物化逻辑本身不分叉——落盘位置由根决定，能力内容
  // 由同一份 code 决定。缺省仍是 `<homeRoot>/ws/<agentKey>`（老路径字节不变）。
  const workspace = workspaceDir ?? path.join(homeRoot, "ws", agentKey);
  ensureHomeOwnership(workspace);
  mkdirSync(workspace, { recursive: true });
  const layout = acpLayoutFor(harnessName);
  // 2.5：技能是否走了内容寻址缓存（null = 未启用缓存）。
  let skillCache = null;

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

  // ── Context Surface (agent-context-injection 1.2) ─────────────────────────
  const name = entry.name || descriptor.agentName || null;
  // Build declaration from descriptor for context surface resolution
  const declaration = {
    version: 1,
    persona: descriptor.persona || name,
    skills: (descriptor.skills ?? []).map((s) => ({ name: String(s).split("/").pop(), source: String(s) })),
    mcpServers: (descriptor.mcpServers ?? []).map((s) => ({ name: String(s) })),
    workspace: descriptor.workspace ?? { enabled: false },
  };

  // Validate declaration (should not throw, just for internal consistency)
  const validation = validateContextSurfaceDeclaration(declaration);
  if (!validation.ok) {
    log.warn(`[agent-runner] context surface declaration invalid: ${validation.errors.map((e) => e.message).join("; ")}`);
  }

  // Resolve context surface using actual materialization results
  // We need to update the status/target based on what actually landed
  const subject = {
    memberId: descriptor.memberId ?? null,
    homeDir: descriptor.homeDir ?? process.env.HOME,
    dataDir: dataDir,
  };
  // The resolver refuses a harness the catalog has never heard of, but an
  // unknown ACP binary still serves bare (the pre-change behavior) with every
  // declared part named — same catalog lookup the resolver does, no message sniffing.
  const knownHarness = canonicalHarnessId(harnessName) ?? null;
  let surface = knownHarness && getHarness(knownHarness)
    ? resolveContextSurface({ declaration, harness: harnessName, subject })
    : bareSurfaceFor(declaration, harnessName, subject);

  if (!layout) {
    // No native layout (bare): every declared part with no landing spot is
    // unmapped, but we still produce a receipt.
    const unmappedParts = [];
    if (descriptor.persona || entry.name || descriptor.agentName) unmappedParts.push("persona");
    if ((descriptor.skills ?? []).length > 0) unmappedParts.push("skills");
    if ((descriptor.mcpServers ?? []).length > 0) unmappedParts.push("mcpServers");

    // This branch measures nothing (no layout to probe): keep the reason the
    // resolver / bare synthesizer already gave instead of overwriting it.
    surface = updateSurfaceWithActualLanding(surface, { unmapped: unmappedParts, personaFile: null, skillsDir: null, measured: false });

    // Issue and write receipt (counts: servers from the declared mcpServers; other faces unknown → null)
    const receipt = issueContextSurfaceReceipt(surface, {
      counts: contextSurfaceCounts(surface, {
        serverNames: (descriptor.mcpServers ?? []).map((s) => String(s)),
      }),
    });
    writeContextSurfaceReceipt(workspace, receipt);

    // Legacy array derived from the receipt (not a second, independently built list).
    const unmapped = legacyUnmappedFromReceipt(receipt);
    if (unmapped.length > 0) {
      log.warn(`[agent-runner] harness '${harnessName}' has no native layout for ${unmapped.join(", ")} — serving bare (cwd/env/model only)`);
    }
    // D4: receipt is written first so the diagnosis survives the refusal.
    const landingVerdict = assertContextLanding({ harnessName, parts: unmapped, log });

    return { workspace, dataDir, dataQuotaMb, unmapped, unmappedModules: [], layout: null, toolFace: null, contextSurface: receipt, contextLanding: landingVerdict.contextLanding };
  }
  // ── End Context Surface (bare) ────────────────────────────────────────────

  // Layout-driven materialization (D1/D2): the landing spots come from the
  // catalog's install facet, so a new ACP harness materializes with no new
  // branch here. claude-code stays byte-identical: ~/.claude/CLAUDE.md →
  // CLAUDE.md at the root, ~/.claude/skills → .claude/skills.
  const landing = acpLandingFor(harnessName);
  const unmappedParts = [];
  const persona = descriptor.persona || name;
  const packId = descriptor.packId ?? "pack";
  if (persona) {
    if (!landing?.personaFile) {
      // A harness with no declared instructions file cannot take a persona.
      unmappedParts.push("persona");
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
    unmappedParts.push("skills");
    log.warn(`[agent-runner] harness '${harnessName}' declares no skillsDir — skills did not land`);
  } else if (landing?.skillsDir) {
    skillCache = { hits: 0, builds: 0, linked: 0, copied: 0, entries: [] };
    const skillsRoot = path.join(workspace, landing.skillsDir);
    const manifestPath = path.join(skillsRoot, ".facet-skills.json");
    const previousOwned = new Set();
    try {
      const raw = JSON.parse(readFileSync(manifestPath, "utf8"));
      // 两种形状都读：老的是名字数组，会话级挂载（execution-plane-decoupling P1）写
      // `[{name, digest}]` 让清点与 digest 自证共用一份记录。清理只认名字。
      if (Array.isArray(raw)) {
        for (const entry of raw) {
          const name = typeof entry === "string" ? entry : entry?.name;
          if (name) previousOwned.add(String(name));
        }
      }
    } catch { /* first materialize or corrupt manifest — nothing to clean */ }
    for (const oldName of previousOwned) {
      rmSync(path.join(skillsRoot, oldName), { recursive: true, force: true });
    }
    mkdirSync(skillsRoot, { recursive: true });
    const cacheStats = { hits: 0, builds: 0, linked: 0, copied: 0, entries: [] };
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
      if (skillCacheRoot) {
        const landed = landSkillFromCache({ cacheRoot: skillCacheRoot, skillName, dir, tree, log });
        if (landed.cache === "hit") cacheStats.hits += 1; else cacheStats.builds += 1;
        cacheStats.linked += landed.linked;
        cacheStats.copied += landed.copied;
        cacheStats.entries.push({ name: skillName, key: landed.key, cache: landed.cache });
        currentOwned.push(skillName);
        continue;
      }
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
    skillCache = cacheStats;
  }

  const unmappedModules = materializeDeclaredModules({
    workspace, descriptor, harnessName, log,
  });

  // Update surface with actual landing results (for layout-enabled harnesses)
  surface = updateSurfaceWithActualLanding(surface, {
    unmapped: unmappedParts,
    personaFile: persona && landing?.personaFile ? path.join(workspace, landing.personaFile) : null,
    skillsDir: landing?.skillsDir ? path.join(workspace, landing.skillsDir) : null,
  });

  // Issue and write receipt (counts: servers from declared mcpServers; skill root = landed skills dir; bytes unknown → null)
  const landedSkillsDir = landing?.skillsDir ? path.join(workspace, landing.skillsDir) : null;
  const receipt = issueContextSurfaceReceipt(surface, {
    counts: contextSurfaceCounts(surface, {
      serverNames: (descriptor.mcpServers ?? []).map((s) => String(s)),
      skillRoots: landedSkillsDir && !unmappedParts.includes("skills") ? 1 : 0,
    }),
  });
  writeContextSurfaceReceipt(workspace, receipt);

  // Legacy array derived from the receipt (not a second, independently built list).
  const unmapped = legacyUnmappedFromReceipt(receipt);
  // D4: refuse a deployment whose declared context did not land (persona or
  // skills). Receipt already on disk so the refusal is diagnosable.
  const landingVerdict = assertContextLanding({ harnessName, parts: unmappedParts, log });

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

  return { workspace, dataDir, dataQuotaMb, unmapped, unmappedModules, layout, toolFace: toolFaceFace, contextSurface: receipt, contextLanding: landingVerdict.contextLanding, skillCache };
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

// The surface for a harness the catalog does not know: every declared context
// part unmapped with a reason, and only the harness-neutral workspace entries
// (private data dir / team shared root) visible. Same shape as the resolver's
// output — "no record" must not be laundered into "landed" or vanish.
function bareSurfaceFor(declaration, harnessName, subject) {
  const reason = `unknown_harness:${harnessName}`;
  const sections = [];
  if (declaration.persona) sections.push({ kind: "instructions", source: "declaration.persona", status: "unmapped", reason });
  for (const skill of declaration.skills ?? []) {
    sections.push({ kind: "skills", source: skill.source ?? `skill:${skill.name}`, status: "unmapped", reason });
  }
  for (const server of declaration.mcpServers ?? []) {
    sections.push({ kind: "mcp", source: `mcp:${server.name}`, status: "unmapped", reason });
  }
  const visibleFiles = [];
  const ws = declaration.workspace ?? {};
  if (ws.enabled === true && subject.homeDir) {
    visibleFiles.push({ path: subject.dataDir ?? path.join(subject.homeDir, "data"), layer: "workspace", access: "read-write", scope: "private" });
  }
  const shared = ws.shared;
  if (shared?.root && subject.memberId && (shared.members ?? []).map(String).includes(String(subject.memberId))) {
    visibleFiles.push({ path: shared.root, layer: "workspace", access: "read-write", scope: "team" });
  }
  return { version: CONTEXT_SURFACE_VERSION, harness: harnessName, sections, visibleFiles, unmapped: sections.map((s) => ({ kind: s.kind, reason: s.reason, source: s.source })) };
}

// Update context surface sections with actual materialization results
// (agent-context-injection 1.2)
function updateSurfaceWithActualLanding(surface, { unmapped, personaFile, skillsDir, measured = true }) {
  // `measured` = this branch actually tried a landing spot, so the short reason
  // codes are the honest answer. The bare branch measures nothing and keeps
  // whatever reason the resolver/bare synthesizer already recorded.
  const reasonFor = (section, shortCode) => (measured || !section.reason ? shortCode : section.reason);
  const sections = surface.sections.map((section) => {
    // instructions: check if actually landed
    if (section.kind === "instructions") {
      if (unmapped.includes("persona")) {
        return { ...section, status: "unmapped", target: undefined, reason: reasonFor(section, "no_instructions_file") };
      }
      if (personaFile) {
        return { ...section, status: "landed", target: personaFile, reason: undefined };
      }
    }
    // skills: check if actually landed
    if (section.kind === "skills") {
      if (unmapped.includes("skills")) {
        return { ...section, status: "unmapped", target: undefined, reason: reasonFor(section, "no_skills_dir") };
      }
      if (skillsDir) {
        return { ...section, status: "landed", target: skillsDir, reason: undefined };
      }
    }
    // mcp/memory/knowledge: the resolver already marks these landed (session /
    // injected rows — nothing lands on disk for this layer to re-measure)
    return section;
  });

  // Rebuild only the CONTEXT files from the sections just re-measured. Workspace
  // entries (private data dir, team shared root) stay as the resolver scoped
  // them against the declaration — one scoping rule, one place. One section per
  // declared skill but ONE skills dir: dedupe by target, or N skills list N copies.
  const visibleFiles = surface.visibleFiles.filter((f) => f.layer !== "context");
  const seen = new Set();
  for (const section of sections) {
    if (section.status !== "landed" || !section.target) continue;
    if (section.kind !== "instructions" && section.kind !== "skills") continue;
    if (seen.has(section.target)) continue;
    seen.add(section.target);
    visibleFiles.push({ path: section.target, layer: "context", access: "read", scope: "agent" });
  }

  // unmapped = sections with status === 'unmapped', mapped to { kind, reason, source }
  const unmappedStructured = sections
    .filter((s) => s.status === "unmapped")
    .map((s) => ({ kind: s.kind, reason: s.reason, source: s.source }));

  return {
    ...surface,
    sections,
    visibleFiles,
    unmapped: unmappedStructured,
  };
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
