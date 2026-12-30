// ── Bundle materialization (add-a2a-agent-serving 4.2, design D2) ───────────
//
// Composes one PRIVATE DSH_HOME per deployed role. The file formats that
// USED to be mirrored here (presets overlay, settings.yaml, .credentials.yaml)
// now come from dsh-profile.js's parameterized writers directly
// (add-dsh-matrix-lock design D6): one composition pipeline, two execution
// targets, zero format drift — a dsh-profile format change IS the change.
// What remains local: the skills root layout, the override-by-id skills
// patch and the insert-only MCP patch (cordis loader contract, not mirrors
// of platform writers), and the seeded scaffold copy. The notify overlay
// (writeNotifyPatch) is a dsh-profile writer again — it swaps the preset
// bridge row for its bot_notify subclass (add-agent-notifications D1).

import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import path from "node:path";
import yaml from "js-yaml";

// The child's credentials file is read by agent skills with shell one-liners
// (grep/sed/awk). js-yaml's default lineWidth folds a long secret into a BLOCK
// SCALAR (`git_pat: >-` with the value on the next line) — a one-line reader
// then returns an empty string, and the 2026-10-12 credential-leak incident
// started exactly there (the skill re-read the raw file to debug and echoed
// the full PAT). Dumping with lineWidth -1 keeps every scalar on ONE line, so
// the file is unambiguous for both YAML parsers and shell readers. forceQuotes
// keeps it that way regardless of which writer touched the file last: another
// path (dsh-profile.js ensureCredentialsStore, called above at the preset
// compose) writes the same file, and mixing bare/quoted scalars there would
// make "is my value quoted?" depend on history. One invariant, both writers.
const YAML_DUMP_OPTS = { lineWidth: -1, forceQuotes: true };
import {
  ensureCredentialsStore,
  rosterPresetId,
  writeLlmProfile,
  writeNotifyPatch,
  writePresetsPatch,
  writeToolFilterPatch,
  writeServingQuestionsPatch,
  writeMattersPatch,
  writeConnectorPatch,
  writeToolFacePatch,
  writeRuntimeProfilePatch,
  resolveRuntimeProfile,
  filterCoreStartupMcp,
  applyMcpStartupBudget,
  PUBLIC_FACING_DENIED_TOOLS,
  isPublicFace,
  loadResidentCapabilityWindow,
  residentViewEnabled,
} from "../dsh-profile.js";
import { runtimeKnobsFor, mcpDeferredMountFor } from "../lib/harness-catalog.js";
import { tierRequiredKnobs } from "../lib/pack-manifest.js";
// The deploy gate's shape definition, re-checked here before pinning
// (add-deployment-secrets: one definition, two enforcement points — the
// descriptor arrives from the registry, so the runner never assumes it was
// validated).
import { SECRET_NAME_RE, maskSecretRef, deriveSharedWorkspaceUnit, normalizeWorkspaceTenant } from "../lib/agent-serving.js";
import { computeRuntimeFingerprint } from "../lib/runtime-fingerprint.js";

// ── Home ownership guard (fix-agent-serving-stability 3.1) ───────────────────
// The home tree must be owned by the identity the child runtime runs as: a
// root-context write into a uid-1000 volume (or a root-era volume meeting a
// uid-1000 runner) leaves restrictive files (0600 credentials, 0700 dirs)
// that the child hits with EACCES on its own skills — the agent bricks on
// every pack update until someone chowns by hand. The verdict on the home
// ROOT is the tripwire: ours by construction or by target → proceed; a
// foreign owner → a privileged runner repairs the whole tree, an
// unprivileged one refuses loudly with the fix in hand.
export function homeOwnershipVerdict({ exists, uid, euid, targetUid }) {
  if (!exists) return "ours"; // fresh home — this process owns what it writes
  if (uid === euid || uid === targetUid) return "ours";
  return euid === 0 ? "repair" : "refuse";
}

// Shared with compose-acp.js (add-harness-materializer D2): every runner-
// written tree — dsh home or ACP workspace — falls under the same discipline.
export function ensureHomeOwnership(home, log) {
  if (process.platform !== "linux") return; // dev hosts carry no uid discipline
  const targetUid = Number(process.env.AGENT_RUNNER_HOME_UID ?? 1000);
  const targetGid = Number(process.env.AGENT_RUNNER_HOME_GID ?? targetUid);
  let st;
  try {
    st = statSync(home);
  } catch {
    return; // absent home — the guard below materializes under our own uid
  }
  const euid = typeof process.geteuid === "function" ? process.geteuid() : 0;
  const verdict = homeOwnershipVerdict({ exists: true, uid: st.uid, euid, targetUid });
  if (verdict === "ours") return;
  if (verdict === "repair") {
    // chown -R does not follow the node_modules symlink (it chowns the link
    // itself at most), so the shared dsh bundle is never touched.
    execFileSync("chown", ["-R", `${targetUid}:${targetGid}`, home], { stdio: "ignore" });
    (log ?? console).log(`[agent-runner] home ownership repaired to ${targetUid}:${targetGid} — ${home} was uid ${st.uid} (a differently-privileged generation)`);
    return;
  }
  throw Object.assign(
    new Error(
      `refusing to compose into ${home}: the home is owned by uid ${st.uid} but the runner runs as ${euid} and cannot repair it. ` +
      `Run once as root: chown -R ${targetUid}:${targetGid} ${home} (or the whole ${path.dirname(home)} volume), or start the runner under the volume's identity.`,
    ),
    { code: "FOREIGN_HOME_OWNERSHIP" },
  );
}

// Materialize `<homeRoot>/<agentKey>/` for one deployed role. `bundle` is the
// registry agent entry; the descriptor is entry.metadata. `skillContents`
// maps descriptor.skills paths → SKILL.md bodies (fetched by the caller).
// Returns { home, presetId, patchPaths } — the spawn inputs for the child.
// Frontmatter synthesis for materialized skills (fix-skill-catalog-frontmatter):
// dsh's skill provider parses YAML frontmatter (name/description REQUIRED) and
// silently drops a file without it. Pack bodies are bare Markdown. The
// description rides the body's own first heading + first paragraph — the
// catalog's retrieval surface the model's skill tool matches on.
export function withSkillFrontmatter(body, name) {
  if (/^---\r?\n/.test(body)) return body; // authored frontmatter wins
  const lines = body.split(/\r?\n/);
  const heading = lines.find((l) => /^#{1,3}\s+\S/.test(l))?.replace(/^#{1,3}\s+/, "").trim() ?? name;
  const para = lines
    .filter((l) => l.trim() && !l.startsWith("#"))
    .map((l) => l.trim())
    .find((l) => !l.startsWith("|")) ?? "";
  const description = `${heading}${para ? ` — ${para}` : ""}`.replace(/\s+/g, " ").slice(0, 300);
  return `---\nname: ${name}\ndescription: ${JSON.stringify(description)}\n---\n\n${body}`;
}

export async function materializeAgentHome({ homeRoot, agentKey, entry, skillContents, mcpServers, mcpTools = null, memoryDiscipline = null, seedHome }) {
  const descriptor = entry.metadata;
  // Public face (fix-serving-public-facing D2/D3): hoisted beside the
  // descriptor because BOTH the MCP narrowing below and the tool deny list
  // further down read it — one flag, two enforcement points.
  const publicFacing = descriptor.public_facing === true;
  // Runtime profile tier (runtime-profile-tier): resolved from the descriptor
  // (agent → pack → deploy resolution landed server-side). An absent/unknown
  // descriptor tier falls back to the standard shape — the pre-change runtime,
  // byte-identical. The writers below no-op for standard and write no file.
  const runtimeTier = resolveRuntimeProfile(descriptor.runtime_profile) ?? resolveRuntimeProfile("standard");
  const home = path.join(homeRoot, agentKey);
  const profileDir = path.join(home, "profiles", "platform");
  ensureHomeOwnership(home);

  // 0. Seed the profile scaffold from the image's baked home (Dockerfile's
  //    /opt/dsh-home): scaffold files copied, node_modules SYMLINKED — the
  //    dsh-base bundle install is hundreds of MB and is never duplicated per
  //    agent; patches and state live in this home beside the scaffold.
  if (seedHome) {
    const srcProfile = path.join(seedHome, "profiles", "platform");
    if (existsSync(srcProfile)) {
      mkdirSync(profileDir, { recursive: true });
      for (const ent of readdirSync(srcProfile, { withFileTypes: true })) {
        if (ent.name === "node_modules") continue;
        const target = path.join(profileDir, ent.name);
        if (!existsSync(target)) copyFileSync(path.join(srcProfile, ent.name), target);
      }
      const nm = path.join(srcProfile, "node_modules");
      const nmTarget = path.join(profileDir, "node_modules");
      if (!existsSync(nmTarget) && existsSync(nm)) {
        try {
          symlinkSync(nm, nmTarget, "dir");
        } catch { /* unsupported FS — the child's boot error will name it */ }
      }
    }
  }

  // 1. Skills: flat compose root — dsh-skill-filesystem's customSkillDirs is a
  //    flat root list (the same constraint the platform's persona compose
  //    roots dance around); here the root is the whole role scope.
  //    Frontmatter synthesis (fix-skill-catalog-frontmatter): the dsh skill
  //    provider REQUIRES YAML frontmatter (name/description) and drops files
  //    without it — pack skill bodies are bare Markdown, so the catalog never
  //    carried them and the model could only reach its corpus by reading the
  //    files (the very channel serving.toolFace "chat" removes). Synthesize
  //    the frontmatter from the manifest's own name/description; a body that
  //    already carries frontmatter passes through untouched.
  const skillsRoot = path.join(home, "skills");
  rmSync(skillsRoot, { recursive: true, force: true });
  for (const skillPath of descriptor.skills ?? []) {
    const name = String(skillPath).split("/").pop();
    const body = skillContents[skillPath];
    if (typeof body !== "string") {
      throw new Error(`skill content unavailable for ${skillPath} (cannot compose ${agentKey})`);
    }
    const dir = path.join(skillsRoot, name);
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, "SKILL.md"), withSkillFrontmatter(body, name));
  }

  // 2. Persona preset: a declarative definition the preset overlay composes
  //    from the platform-owned standard composition (the "same composition,
  //    two execution targets" promise — the persona row swap now happens
  //    inside writePresetsPatchSync, 0.2.0 D7.2).
  let presetId = null;
  let extraPresets = [];
  {
    // The registry's roster alphabet is lowercase-only (the old containment
    // regex, kept for id hygiene); marketplace pack ids are case-mixed
    // base64url — normalize, or the roster row id would be unstable.
    const name = entry.name || descriptor.agentName || null;
    const persona = descriptor.persona || name;
    if (persona) {
      presetId = rosterPresetId(`srv-${descriptor.packId}-${descriptor.agentId}`).toLowerCase();
      extraPresets = [
        {
          id: presetId,
          name: name || presetId,
          description: entry.description || name || presetId,
          order: 60,
          persona: `${persona}\n\nYou are serving as a standing A2A agent service; answer in text.${memoryDiscipline ?? ""}`,
        },
      ];
    } else {
      console.warn(`[agent-runner] no persona for ${agentKey}; the child boots on the bare standard preset`);
    }
  }

  // 3. Presets overlay — the deployment composer's own writer, aimed at this
  //    private home (add-dsh-matrix-lock D6): disables the stock sdk server,
  //    inserts the platform bridge, the preset registry, and this role's
  //    persona preset row (plus the always-present standard row).
  mkdirSync(profileDir, { recursive: true });
  const presetsPatchPath = await writePresetsPatch({
    dirs: { dshHome: home, profileName: "platform" },
    default: presetId || "standard",
    extraPresets,
  });

  writeFileSync(
    path.join(profileDir, "skills.patch.yml"),
    // Override-by-id: skill-filesystem exists in the base bundle (unlike the
    // mcp inserts below). includeDefaultRoots keeps built-in discovery.
    yaml.dump([{ id: "skill-filesystem", config: { customSkillDirs: [skillsRoot] } }]),
  );

  // Harness facts, hoisted: both the MCP deferred channel below and the tier
  // knob coverage pass further down read the SAME harness record — one source.
  const harnessId = typeof descriptor.harness === "string" && descriptor.harness ? descriptor.harness : "dsh";
  const patchPaths = [presetsPatchPath, path.join(profileDir, "skills.patch.yml")].filter(Boolean);
  // Public-face MCP narrowing (fix-serving-public-facing D3): drop every server
  // outside the public face BEFORE the patch is written, so a customer-facing
  // deployment never even composes the fleet / fleet-architect / owner-memory
  // clients. This is the same rule the cell path applies to a publicFacing pack
  // (dsh-profile.js keeps only isPublicFace names) — an unlisted server here
  // would be a client whose tools the deny list cannot un-declare.
  const publicMcp = publicFacing ? mcpServers.filter((s) => isPublicFace(s?.config?.serverName ?? s?.id)) : mcpServers;
  // mcpStartup axis (runtime-profile-tier D9 + deferred-mcp-mount-after-ready):
  //   all  → one-shot full write; the artifact stays byte-identical to the
  //          pre-change shape (no budget keys added here — dsh's own client
  //          defaults are what the all tier always used). Task 2.3 pins it.
  //   core → the FIRST write carries ONLY the core startup set, which is what
  //          the child mounts before it is ready. The rest is a DEFERRED PLAN
  //          (`spec.deferredMcp`), written by the runner lifecycle AFTER the
  //          child is ready — never at spawn time (task 1.1: spawn 前不再一次性
  //          写死非核心 server 的最终集).
  // The deferred half is only deliverable on a harness that declares a
  // post-ready channel (mcpDeferredMount). Without one it has no delivery
  // channel, so the tier degrades to the one-shot full write TODAY (byte for
  // byte) and the materialization says which harness forced it (task 2.2) —
  // tiering without a delivery channel is a promise with no mechanism.
  const mcpPatchPath = path.join(profileDir, "mcp.patch.yml");
  const coreStartup = runtimeTier.mcpStartup === "core";
  let servedMcp = coreStartup ? filterCoreStartupMcp(publicMcp) : publicMcp;
  /** @type {null | { patchPath: string, entries: any[], deferredNames: string[], coreNames: string[], delivery: "restart" | "hotswap" }} */
  let deferredMcp = null;
  if (coreStartup) {
    const kept = new Set(servedMcp);
    const deferredEntries = publicMcp.filter((s) => !kept.has(s));
    const nameOf = (s) => String(s?.config?.serverName ?? s?.id ?? "");
    if (deferredEntries.length > 0) {
      if (mcpDeferredMountFor(harnessId)) {
        deferredMcp = {
          patchPath: mcpPatchPath,
          // The FULL narrowed set (core + deferred) — the post-ready write must
          // be the complete patch, not just the two-way difference.
          entries: publicMcp,
          deferredNames: deferredEntries.map(nameOf).filter(Boolean),
          coreNames: servedMcp.map(nameOf).filter(Boolean),
          // dsh 0.2.2 does not hot-apply a server-set change (the cell learned
          // this live on 2026-12-08 and runs its rebuild path); the runner
          // therefore defaults to an in-place restart, and an operator who
          // knows the watch channel is live opts into the hot-swap branch.
          delivery: process.env.PLATFORM_MCP_HOTSWAP === "1" ? "hotswap" : "restart",
        };
      } else {
        console.warn(
          `[agent-runner] runtime profile '${runtimeTier.id}' declares mcpStartup: core, but harness '${harnessId}' declares no ` +
          `'mcpDeferredMount' capability — the deferred server(s) (${deferredEntries.map(nameOf).filter(Boolean).join(", ")}) ` +
          `would have no delivery channel after ready; writing the full set once instead (no deferred mount is promised)`,
        );
        // One-shot full write, exactly today's bytes: no budget keys, no plan.
        servedMcp = publicMcp;
      }
    }
  }
  if (servedMcp.length > 0 || deferredMcp) {
    // A deferred plan keeps the patch FILE present even when the core set is
    // empty: the spawn carries this path, and the post-ready rebuild must read
    // the same file rather than a path that only exists after the fact.
    writeFileSync(mcpPatchPath, yaml.dump([{ insert: servedMcp }]));
    patchPaths.push(mcpPatchPath);
  }

  // Tool allowlists (add-mcp-tool-scoping D1/D6): the shared writer aims at
  // this private home — tool-filter.json + the scope module land beside the
  // preset bridge the presets overlay already copied, so the deployed role
  // filters tools with the cell's exact mechanism (one composition pipeline,
  // two execution targets). Empty/null = no filtering, legacy deployments.
  //
  // Public face (fix-serving-public-facing D2): a customer-facing pack must
  // lose the workspace/shell tools the cell path already denies plus every MCP
  // server outside the public face, or the deployed agent keeps `bash`,
  // `read`(owner files), fleet dispatch, and owner memory while the pack says
  // it faces visitors. Same definition the cell uses — PUBLIC_FACING_DENIED_TOOLS
  // and publicFaceNames live in dsh-profile.js; importing beats copying.
  // (`publicFacing` is hoisted beside the descriptor — the MCP narrowing above
  // reads the same flag.)
  writeToolFilterPatch(mcpTools ?? descriptor.mcpTools ?? null, {
    dirs: { dshHome: home, profileName: "platform" },
    ...(publicFacing ? { denyTools: PUBLIC_FACING_DENIED_TOOLS } : {}),
  });

  // 3b. Notify overlay (add-agent-notifications D1/D3): swaps the preset
  //     bridge row for its notify subclass, so this child's roster gains the
  //     `bot_notify` tool. LAST in patch order — it disables the row the
  //     presets overlay inserted. The relay credential and the bound channel
  //     stay on the runner; nothing here reads them.
  const notifyPatchPath = writeNotifyPatch({ dirs: { dshHome: home, profileName: "platform" } });
  if (notifyPatchPath) patchPaths.push(notifyPatchPath);

  // 3c. Serving questions overlay (add-serving-ask-bridge D1): swaps the
  //     notify row for its questions subclass, so this child's
  //     `ask_user_question` gains the serving answerer — the ask parks in
  //     the bridge and the harness's collector forwards it to the turn's caller.
  //     LAST after notify — it disables the row the notify overlay inserted.
  const questionsPatchPath = writeServingQuestionsPatch({ dirs: { dshHome: home, profileName: "platform" } });
  if (questionsPatchPath) patchPaths.push(questionsPatchPath);

  // 3d. Matters overlay (add-matter-threads D2): swaps the questions row for
  //     its matters subclass — the facade reception's matter trio. GATED on
  //     the descriptor's `facade` block: non-facade children keep the
  //     questions row and structurally never see the tools (the gate is at
  //     mount time, not runtime). LAST after questions — it disables the row
  //     the questions overlay inserted. Solo children only in v1 (pod members
  //     share one face; a facade reception rides solo deployments).
  if (descriptor.facade) {
    const mattersPatchPath = writeMattersPatch({ dirs: { dshHome: home, profileName: "platform" } });
    if (mattersPatchPath) patchPaths.push(mattersPatchPath);

    // 3d'. Connector overlay (add-served-agent-connector-access D2): swaps the
    //      matters row for its connector subclass, adding connector_bindings /
    //      connector_call. Same gate and same reason as matters — a served
    //      agent's connector calls must run as the visitor, so the static MCP
    //      rows are gone (connectorBindingEntries' facade gate) and this row is
    //      the only connector surface the child has. LAST, for the same reason
    //      matters is: it disables the row the previous overlay inserted.
    const connectorPatchPath = writeConnectorPatch({ dirs: { dshHome: home, profileName: "platform" } });
    if (connectorPatchPath) patchPaths.push(connectorPatchPath);
  }

  // 3e. Tool-face overlay (add-serving-tool-face D1): the contract's declared
  //     built-in tool reduction — pure row disables over the dsh-base face.
  //     Gated on descriptor.tool_face (absent = byte-identical legacy); an
  //     unknown tier throws here, refusing the materialization loud (the
  //     publish gate should have caught it; no silent full-face fallback).
  // Harness knob coverage (runtime-profile-tier 4.5): warn per knob the tier
  // moves but the executing harness does not declare. Advisory only — the
  // materialization still completes; the publish gate already refused an
  // undeclared-knob tier at pack validation time.
  const harnessKnobs = runtimeKnobsFor(harnessId);
  for (const knob of tierRequiredKnobs(runtimeTier.id)) {
    if (!harnessKnobs.includes(knob)) {
      console.warn(`[agent-runner] runtime profile '${runtimeTier.id}' needs the '${knob}' knob, but harness '${harnessId}' does not declare it; this axis will not apply`);
    }
  }

  // toolFace axis: an explicit legacy declaration wins; otherwise the tier's
  // own face applies. The overlay always lands: even the `full` face must
  // disable the fork dispatch row (D5 — one dispatch tool, spawn only).
  const effectiveFace = descriptor.tool_face ?? (runtimeTier.toolFace === "chat" ? "chat" : "full");
  if (effectiveFace) {
    const toolFacePatchPath = writeToolFacePatch({
      dirs: { dshHome: home, profileName: "platform" },
      face: effectiveFace,
      subagentMax: runtimeTier.subagents.max,
    });
    if (toolFacePatchPath) patchPaths.push(toolFacePatchPath);
  }

  // Runtime-profile overlay (composition disable list + narrowed subagent
  // pool). Standard returns null and writes nothing; a non-standard tier
  // lands one row patch beside the overlays above.
  const runtimePatchPath = writeRuntimeProfilePatch({
    dirs: { dshHome: home, profileName: "platform" },
    tier: runtimeTier.id,
  });
  if (runtimePatchPath) patchPaths.push(runtimePatchPath);

  // LLM wiring — the deployment composer's writers into the PRIVATE home:
  // settings.yaml carries the llm-pi-ai provider routes (env route + the
  // Models page's user providers), .credentials.yaml carries their keys (the
  // layer dsh-credentials-local reads when the child env is scrubbed). Both
  // derive from the runner's own deployment config, so a key rotation lands
  // on the next materialization.
  try {
    await writeLlmProfile({ dirs: { dshHome: home, profileName: "platform" } });
    await ensureCredentialsStore({ dirs: { dshHome: home, profileName: "platform" } });
  } catch (e) {
    console.warn(`[agent-runner] LLM profile unavailable for ${agentKey}; the child may boot without chat: ${e?.message || e}`);
  }

  // 4. Data workspace (facet-mcp-foundation-v1 3.1): when the descriptor
  //    declares one, `<home>/data/` is CREATED here and never removed — the
  //    upgrade path above rmSync's ONLY skillsRoot. Undeploy leaves the whole
  //    home on disk (workspace data stays durable like the rest of the
  //    DSH_HOME); a stale home whose agent left the served set is reclaimed
  //    by manager's orphan-home pass once AGENT_RUNNER_ORPHAN_HOME_RETAIN_DAYS
  //    elapses (0 = measure only). Zero declaration ⇒ zero change: no dir, no env, no keys.
  let dataDir = null;
  let dataQuotaMb = null;
  // Shared-workspace shape (openspec: shared-agent-workspace): instead of a
  // private `<home>/data`, a descriptor MAY declare a SHARED workspace, whose
  // root is a common directory every member of that workspace writes to. The
  // claim that gates writes is held by the runner on the member's behalf
  // (see manager spawn env below). No declaration ⇒ zero change.
  let sharedWorkspace = null;
  if (descriptor.workspace?.enabled === true) {
    if (descriptor.workspace.shared && typeof descriptor.workspace.shared === "object") {
      // Only a string root names a disk. The registry entry can be older than
      // the composition gate (`composeDescriptor`) or hand-written, so this
      // consumer must apply the same contract: trim before deciding, and a
      // root that is blank / non-string / absent is NO declaration — otherwise
      // `String(42)` would materialize a disk named "42" and `"   "` a disk
      // nobody can name. A rejected declaration falls back to the private data
      // dir below, never to a directory derived from the bad value.
      const rawRoot = descriptor.workspace.shared.root;
      const root = typeof rawRoot === "string" ? rawRoot.trim() : "";
      const tenant = normalizeWorkspaceTenant(descriptor.workspace.shared.tenant);
      // The lease key names the DISK: a blank (or non-string) unit is not a
      // key, so it derives from the root like `lib/agent-serving.js` does.
      const rawUnit = descriptor.workspace.shared.unit;
      const unit = typeof rawUnit === "string" ? rawUnit.trim() : "";
      if (root) {
        // The shared root is owned by the workspace host; the runner does NOT
        // create per-member dirs under it — members share one directory.
        dataDir = root;
        // The lease key names the DISK, so a descriptor that arrives without a
        // unit (an older registry entry, a hand-written one) must fall back to
        // the root — never to `descriptor.agentId`: that keyed two members of one
        // team onto one directory under two leases, each believing it held the
        // lock. Same single rule as lib/agent-serving.js.
        sharedWorkspace = { root, tenant, unit: unit || deriveSharedWorkspaceUnit(root) };
      } else {
        dataDir = path.join(home, "data");
        mkdirSync(dataDir, { recursive: true });
      }
    } else {
      dataDir = path.join(home, "data");
      mkdirSync(dataDir, { recursive: true });
    }
    const quotaMb = Number(descriptor.workspace.quotaMb);
    if (Number.isInteger(quotaMb) && quotaMb > 0) dataQuotaMb = quotaMb;
  }

  // Runtime fingerprint (runtime-fingerprint): computed from what was ACTUALLY
  // materialized above — the preset text this home now carries, the skill
  // bodies on disk, the MCP set that survived the public-face narrowing, and
  // the allowlist the filter received. Not from the registry entry: an entry
  // can drift from the home that exists (a failed upgrade, a stale cache), and
  // the home is what the child boots on.
  //
  // Model/provider/effort/matrix are NOT reachable here (they are deployment
  // config the runner reads at spawn); they ride in on `spec` when the caller
  // has them, and their absence is recorded as absent rather than guessed.
  const runtimeFingerprint = computeRuntimeFingerprint({
    persona: extraPresets[0]?.persona ?? descriptor.persona ?? null,
    skills: (descriptor.skills ?? []).map((p) => ({ name: String(p).split("/").pop(), body: skillContents?.[p] ?? "" })),
    // The FULL post-narrowing set, not the first-write subset: the deferred
    // half is part of this home's composition, so a change landing only in a
    // deferred server must still move the identity (and thereby re-spawn).
    mcpServers: (publicMcp ?? []).map((s) => ({
      name: s?.config?.serverName ?? s?.id ?? "",
      url: s?.config?.url ?? "",
    })),
    toolAllowlist: mcpTools ?? descriptor.mcpTools ?? null,
  });

  return {
    home, presetId, patchPaths, skillsRoot, dataDir, dataQuotaMb, sharedWorkspace, runtimeFingerprint,
    // Post-ready deferred mount plan (openspec: deferred-mcp-mount-after-ready):
    // null for the all tier, for a fully-core deployment, and for a harness
    // that cannot deliver it (that case warns above and writes the full set).
    deferredMcp,
  };
}

// The post-ready deferred write (openspec: deferred-mcp-mount-after-ready 1.2).
//
// Reuses applyMcpStartupBudget's `deferredTier` branch — the ONE budget
// definition the cell path already uses — so entries written after ready never
// inherit a 4s READY deadline: a site pin at 4s is raised to the core floor
// (raise-never-lower). The write is atomic (tmp + rename): a torn patch would
// otherwise be read by the rebuild that delivers it.
export function writeDeferredMcpPatch({ patchPath, entries }) {
  // Clone per entry: the budget branch mutates config, and the caller's
  // `mcpServers` array must not silently gain post-ready keys (the all-tier
  // snapshot and any later re-read of the same objects stay pristine).
  const list = (Array.isArray(entries) ? entries : []).map((e) => ({ ...e, config: { ...(e?.config ?? {}) } }));
  applyMcpStartupBudget(list, { deferredTier: true });
  const tmpPath = `${patchPath}.tmp`;
  writeFileSync(tmpPath, yaml.dump([{ insert: list }]));
  renameSync(tmpPath, patchPath);
  return { patchPath, entries: list, count: list.length };
}

// ── Shared-disk lease: the ONE decision the runner acts on ──────────────────
// openspec:shared-agent-workspace「写入以认领租约为前提」. A declared shared root
// is only writable while the runner holds its lease, and a lease needs a tenant
// (the disk's owner). The declaration itself carries `{root, members}` only —
// the tenant is derived at composition time (lib/agent-serving.js) — so the
// decision "claim / refuse / off" is made HERE, once, and both consumers below
// (the claim loop in agent-runner/manager.js and the child env) read the same
// plan. Two implementations of this rule is exactly how the runner and the turn
// path ended up claiming under different tenants.
//
//   claim  — tenant present: acquire + heartbeat the lease.
//   refuse — tenant missing while a workspace service IS configured: the lease
//            cannot be acquired, and writing anyway would bypass it. No lease
//            keys are handed to the child, so its workspace MCP fails closed on
//            the missing tenant instead of writing unclaimed.
//   off    — tenant missing and no service configured: claiming is disabled for
//            the whole deployment (private-home legacy path), byte-identical.
// null = no shared workspace declared — every caller stays inert.
export const SHARED_CLAIM_MODE = Object.freeze({ CLAIM: "claim", REFUSE: "refuse", OFF: "off" });

// The runner's claim loop takes this plan, never the raw descriptor's unit:
// an older registry entry / hand-written one can carry a unit typed by a
// deployer while the cell turn path derives the same disk's key from the root.
// Claiming the hand-written label would put two locks on one directory; this
// is the single decision point the claim loop reads. Child env keeps its
// existing contract (it only reads the plan and is unaffected by this helper).
export function claimUnitFromDescriptor(sharedWorkspace, env = {}) {
  const plan = sharedClaimPlan(sharedWorkspace, env);
  if (!plan || !sharedWorkspace?.root) return plan;
  return { ...plan, unit: deriveSharedWorkspaceUnit(sharedWorkspace.root) };
}

export function sharedClaimPlan(sharedWorkspace, env = {}) {
  if (!sharedWorkspace || typeof sharedWorkspace !== "object") return null;
  const unit = String(sharedWorkspace.unit || "");
  // Same ONE normalization as the composition and the turn path
  // (`normalizeWorkspaceTenant`: trim + lower), NOT a local `trim()`: the tenant
  // is the lease NAMESPACE (`/v1/tenants/<tenant>/claim/<unit>`), and a runner
  // that trimmed but kept the case claimed `Owner@Example.COM` while the turn
  // path claimed `owner@example.com` on the same disk — two namespaces, two
  // locks, no mutual exclusion. This module hands the descriptor in as
  // `entry.metadata` (an older registry entry / a hand-written one), so it never
  // arrives pre-normalized by `composeDescriptor`; a second normalization
  // written here is exactly how the two paths drifted before.
  // Blank stays blank: a whitespace tenant is not an owner (claiming under it
  // would create a lease namespace nobody else can reproduce), so it falls
  // through to refuse/off below.
  const tenant = normalizeWorkspaceTenant(sharedWorkspace.tenant);
  if (tenant) return { mode: SHARED_CLAIM_MODE.CLAIM, tenant, unit };
  const serviceConfigured = Boolean(String(env.WORKSPACE_SERVICE_URL || env.FD_WORKSPACE_SERVICE || "").trim());
  return { mode: serviceConfigured ? SHARED_CLAIM_MODE.REFUSE : SHARED_CLAIM_MODE.OFF, tenant: "", unit };
}

// The child-visible workspace env (facet-mcp-foundation-v1 3.1): AGENT_DATA_DIR
// points at the private data workspace, and a declared quota rides along for
// tools that want to self-limit. No dataDir (legacy deployment) → the env
// passes through untouched — not even an empty marker key.
export function workspaceChildEnv(spec, env = {}) {
  if (!spec?.dataDir) return env;
  const extra = {
    AGENT_DATA_DIR: spec.dataDir,
    ...(spec.dataQuotaMb != null ? { AGENT_DATA_QUOTA_MB: String(spec.dataQuotaMb) } : {}),
  };
  // Shared workspace: tell the child where the claim service is and which
  // tenant/unit it writes under, so its edits are gated by the same claim
  // the runner holds (openspec: shared-agent-workspace). The service address
  // comes from runner config; absent ⇒ no keys (private-data deployments
  // unchanged, not even empty markers).
  //
  // Key dispatch follows the SAME plan the claim loop acts on: only a `claim`
  // hands out lease keys. In `refuse` the keys are withheld on purpose — an
  // empty `FD_WORKSPACE_TENANT=""` would let the child claim under a tenant
  // nobody else names, which is the silent-claim bypass this change closes.
  const plan = sharedClaimPlan(spec.sharedWorkspace, env);
  if (plan?.mode === SHARED_CLAIM_MODE.CLAIM && (env.WORKSPACE_SERVICE_URL || env.FD_WORKSPACE_SERVICE)) {
    extra.FD_WORKSPACE_TENANT = plan.tenant;
    extra.FD_WORKSPACE_UNIT = plan.unit;
  }
  return { ...env, ...extra };
}

// Per-child resource boundary (story us-wxr-child-isolation,
// us-wxr-child-isolation-enforced): one policy per runner, applied to EVERY
// child it spawns. Default is OFF — when disabled the plan is the frozen
// `{ enabled: false, isolation: "off" }` marker and nothing about the spawn
// spec/env/args changes (byte-identical legacy behavior; the only new telemetry
// is the child_isolation event with isolation=off).
//
// Limits are runner-level knobs (config.js env), never descriptor fields: a
// deployment cannot lift or widen the host's own resource ceiling. When on,
// `agent-runner/child.js` resolves the concrete backend per platform (Linux
// cgroup v2; Windows native Job Object; portable RSS/CPU watchdog elsewhere or
// when the kernel boundary is unavailable).
export function resolveChildIsolationPolicy(config = {}) {
  const raw = config?.childIsolation;
  const enabled = raw === true || ["1", "true", "yes", "on", "enabled"].includes(String(raw ?? "").trim().toLowerCase());
  if (!enabled) return Object.freeze({ enabled: false, isolation: "off" });
  const positive = (value, fallback) => (Number.isFinite(Number(value)) && Number(value) > 0 ? Number(value) : fallback);
  const memoryMb = positive(config.childIsolationMemoryMb, positive(config.childMemLimitMb, 1024));
  const cpuPercent = positive(config.childIsolationCpuPercent, 100);
  const pollMs = Math.max(10, positive(config.childIsolationPollMs, 500));
  const backendRaw = String(config.childIsolationBackend ?? "auto").trim().toLowerCase();
  const backend = ["cgroup-v2", "portable", "job-object"].includes(backendRaw) ? backendRaw : "auto";
  const cgroupRoot = typeof config.childIsolationCgroupRoot === "string" && config.childIsolationCgroupRoot.trim()
    ? config.childIsolationCgroupRoot.trim()
    : "/sys/fs/cgroup";
  return Object.freeze({ enabled: true, memoryMb, cpuPercent, pollMs, backend, cgroupRoot });
}

// Overwrite the private home's LLM credential refs with the agent's own
// billing key (add-agent-platform-ops D2). The child's env is scrubbed, so
// the credentials FILE is the only channel that reaches it; everything else
// in the doc (user-provider refs) stays intact. Providers read the ref named
// by their route (`settings.yaml` `apiKeyEnv`, e.g.
// LLM_PROVIDER_KEY_FINDDATA) — pinning only a generic LLM_API_KEY left the
// deployer's key inert — so every named ref is overwritten too.
export async function applyBillingKey(home, keyValue) {
  const credentialsPath = path.join(home, ".credentials.yaml");
  let doc = {};
  try {
    doc = yaml.load(readFileSync(credentialsPath, "utf8")) ?? {};
  } catch { /* absent/malformed → recreate */ }
  doc.version = 1;
  doc.refs = doc.refs && typeof doc.refs === "object" ? doc.refs : {};
  doc.refs.LLM_API_KEY = keyValue;
  for (const ref of apiKeyEnvRefs(home)) doc.refs[ref] = keyValue;
  writeFileSync(credentialsPath, yaml.dump(doc, YAML_DUMP_OPTS), { mode: 0o600 });
}

// The key the child will actually bill with: whatever the private home's
// credentials file holds right now. `applyBillingKey` is the only writer and
// it only runs when a per-agent ref was fetched, so a home materialized under
// an earlier deploy keeps ITS key — and that is the credential the child
// sends. Probing any other key says nothing about this child (2026-11-10: the
// turn answered 403 SUBSCRIPTION_NOT_FOUND on the home's key while the
// route's own key answered 200 — "the probe passed" was evidence about a
// credential nobody was using).
export function billingKeyFromHome(home) {
  if (!home) return null;
  let doc = {};
  try {
    doc = yaml.load(readFileSync(path.join(home, ".credentials.yaml"), "utf8")) ?? {};
  } catch { return null; }
  const refs = doc?.refs && typeof doc.refs === "object" ? doc.refs : {};
  // Named refs are what the provider route resolves (`apiKeyEnv`); the generic
  // one is the fallback applyBillingKey also writes.
  for (const ref of apiKeyEnvRefs(home)) {
    const v = refs[ref];
    if (typeof v === "string" && v) return v;
  }
  const generic = refs.LLM_API_KEY;
  return typeof generic === "string" && generic ? generic : null;
}

// Every `apiKeyEnv` string in the private home's llm-pi-ai patch row — the
// env-var names the provider routes resolve through the credentials store.
// (0.2.0 D7.1: the routes ride the profile patch row, not home-root
// settings.yaml.)
function apiKeyEnvRefs(home) {
  const refs = new Set();
  try {
    const rows = yaml.load(readFileSync(path.join(home, "profiles", "platform", "cordis.patch.yml"), "utf8")) ?? [];
    const llmRow = (Array.isArray(rows) ? rows : []).find((r) => r?.id === "llm-pi-ai");
    const walk = (node) => {
      if (!node || typeof node !== "object") return;
      for (const [k, v] of Object.entries(node)) {
        if (k === "apiKeyEnv" && typeof v === "string" && v) refs.add(v);
        else walk(v);
      }
    };
    walk(llmRow);
  } catch { /* no patch row → LLM_API_KEY alone */ }
  return refs;
}

// Pin the agent's deployment secrets into the private credentials file
// (add-deployment-secrets D4). Same read-modify-write shape as applyBillingKey:
// the child's environment is scrubbed, so this file is the only channel that
// reaches it. Declared names are lowercase identifiers (validated at deploy
// time; re-checked here before ANY write), so they namespace cleanly beside
// the uppercase provider refs. The whole set lands in one write — callers
// fetch every value first and composition fails before this is reached when
// one is missing, so a partial secret set is never installed.
export function applyDeploymentSecrets(home, secrets) {
  const entries = Object.entries(secrets ?? {});
  if (entries.length === 0) return;
  for (const [name] of entries) {
    if (!SECRET_NAME_RE.test(name)) {
      throw new Error(`deployment secret name '${name}' is not a valid name ([a-z0-9_]{1,32})`);
    }
  }
  const credentialsPath = path.join(home, ".credentials.yaml");
  let doc = {};
  try {
    doc = yaml.load(readFileSync(credentialsPath, "utf8")) ?? {};
  } catch { /* absent/malformed → recreate */ }
  doc.version = 1;
  doc.refs = doc.refs && typeof doc.refs === "object" ? doc.refs : {};
  for (const [name, value] of entries) doc.refs[name] = String(value);
  writeFileSync(credentialsPath, yaml.dump(doc, YAML_DUMP_OPTS), { mode: 0o600 });
}

/**
 * Deployment-scoped connector bindings as MCP rows (add-deployment-binding-grant
 * 3.x). Each row names a deployment secret; the value authenticates the server,
 * so a binding whose secret is missing is SKIPPED rather than emitted
 * unauthenticated — an unauthenticated connector row would fail at call time,
 * which is worse than an agent simply not offering that tool.
 *
 * `facade: true` returns NO rows, always (add-served-agent-connector-access D1).
 * A static row authenticates the DEPLOYER for every turn, and a served agent's
 * turns belong to other people — the row would make "the visitor asked" look
 * like "the deployer did". Facade access is mediated per turn instead
 * (lib/connector-mediation.js). The gate lives HERE rather than at the call
 * site so no future caller can reintroduce the row by forgetting a flag.
 *
 * Measured at the time of writing: no facade pack declares connector_bindings,
 * so this branch changes no deployment's output today — it fixes the invariant
 * before the first one does.
 */
export function connectorBindingEntries(connectorBindings, secretValues, { facade = false } = {}) {
  if (facade) return [];
  const rows = Array.isArray(connectorBindings) ? connectorBindings : [];
  const values = secretValues && typeof secretValues === "object" ? secretValues : {};
  const entries = [];
  for (const row of rows) {
    const name = typeof row?.serverName === "string" ? row.serverName : "";
    const url = typeof row?.url === "string" ? row.url : "";
    const secretName = typeof row?.secretName === "string" ? row.secretName : "";
    const token = secretName ? values[secretName] : undefined;
    if (!name || !url || typeof token !== "string" || token === "") continue;
    entries.push(mcpEntry(name, { url, token }));
  }
  return entries;
}

// One dsh-mcp-client loader entry per registry server — the http branch of
// dsh-profile's toMcpClientEntry, verbatim shape.
// The mcp-client plugin validates `serverName` against
// `^[A-Za-z0-9_-]{1,32}$` and, with `failOnStartupError: false`, a rejected row
// disappears silently — the post then has no such tool and nobody knows why
// (measured live 2026-11-09). Names arrive from the descriptor, so tighten here
// too rather than trusting every producer.
const MCP_SERVER_NAME_RE = /^[A-Za-z0-9_-]{1,32}$/;
export function compliantServerName(name) {
  const raw = String(name ?? "");
  if (MCP_SERVER_NAME_RE.test(raw)) return raw;
  const slug = raw.replace(/[^A-Za-z0-9_-]+/g, "_").replace(/^_+|_+$/g, "") || "server";
  const digest = createHash("sha256").update(raw).digest("hex").slice(0, 8);
  return `${slug.slice(0, 23)}_${digest}`;
}

export function mcpEntry(name, { url, token }) {
  const serverName = compliantServerName(name);
  return {
    id: `mcp-${serverName}`,
    name: "@deepseek-ai/dsh-mcp-client",
    config: {
      serverName,
      failOnStartupError: false,
      transport: "streamable-http",
      url,
      ...(token ? { headers: { Authorization: `Bearer ${token}` } } : {}),
    },
  };
}

// Directory key for one registry agent entry: its path is unique and stable
// across in-place upgrades ("packs/<packId>/<agentId>"); filesystem-safe once
// slashes map to dirs.
export function agentKeyFor(entry) {
  return String(entry.path || "")
    .replace(/^\/+/, "")
    .replace(/[^A-Za-z0-9._-]+/g, "-");
}

// ── Pod co-hosting (add-dsh-pod-adapter) ──────────────────────────────────────
//
// One dsh process may host every serving agent of ONE pack deployment (the
// co-hosting key; cross-pack/cross-owner never shares a process). The pod's
// cost is the process floor (~100-180MB measured) regardless of member count
// — the arithmetic that makes hundreds of long-tail agents viable.

// Filesystem + children-map key for one pack's pod. Sanitized with the same
// alphabet as agentKeyFor, so a pack id with hostile characters cannot escape
// the home root.
export function podKeyFor(packId) {
  return `pod-${String(packId || "").replace(/[^A-Za-z0-9._-]+/g, "-")}`;
}

// Eligibility (design D2): fail-open to solo — an ineligible pack's members
// each keep their dedicated child; a deployment is never refused for pod
// ineligibility. Structural gates only (the runtime-capabilities gate runs
// after spawn, in the manager):
//   • billing key: applyBillingKey OVERWRITES the whole credential route set,
//     so two different keys cannot coexist in one home — all members must
//     share one billing_key_ref or none declare one;
//   • secrets: same-named deployment secrets must reference the same value
//     across members (otherwise the merged pin is last-write-wins = wrong);
//   • persona: every member must resolve its own preset row — the per-member
//     exact tool face keys byPreset by preset id, so a persona-less member
//     would widen to the pack union;
//   • notify channel: the child's bot_notify calls carry no session identity,
//     so members with distinct bound channels could not be routed — one
//     shared channel (or none) only.
export function packPodEligibility(entries) {
  // Harness: the pod runtime is the dsh harness only. A member that declares
  // another harness (acp-claude-code, …) must serve SOLO through its own
  // adapter — absorbing it into the pod silently downgraded the declared
  // harness (live 2026-12-31: a pack whose ACP member declared persona+skill
  // was served by the dsh pod and never materialized .claude/skills).
  for (const entry of entries) {
    const h = entry?.metadata?.harness;
    if (typeof h === "string" && h && h !== "dsh") {
      return { ok: false, reason: `member ${agentKeyFor(entry)} declares harness '${h}' — the pod hosts dsh only, it serves solo` };
    }
  }
  const keys = new Set();
  for (const entry of entries) {
    const ref = entry?.metadata?.billing_key_ref ?? null;
    if (ref != null) keys.add(ref);
  }
  if (keys.size > 1) {
    return { ok: false, reason: `distinct billing key refs (${[...keys].map((r) => maskSecretRef(r)).join(", ")})` };
  }
  const secretRefs = new Map(); // name → ref
  for (const entry of entries) {
    for (const [name, ref] of Object.entries(entry?.metadata?.secret_refs ?? {})) {
      const prev = secretRefs.get(name);
      if (prev !== undefined && prev !== ref) {
        return { ok: false, reason: `secret '${name}' pinned to two different refs across members` };
      }
      secretRefs.set(name, ref);
    }
  }
  for (const entry of entries) {
    const persona = entry?.metadata?.persona || entry?.name || entry?.metadata?.agentName;
    if (!persona) return { ok: false, reason: `member ${agentKeyFor(entry)} has no persona (no preset row to key its tool face)` };
  }
  const channels = new Set();
  for (const entry of entries) {
    const ch = entry?.metadata?.notify_channel ?? null;
    if (ch != null) channels.add(ch);
  }
  if (channels.size > 1) {
    return { ok: false, reason: `distinct notify channels across members (${[...channels].join(", ")})` };
  }
  return { ok: true, reason: null };
}

// The preset row id for one member inside a pack home — the SAME id the solo
// home would compose (`srv-<packId>-<agentId>`), so a pack migrating between
// solo and pod shapes keeps its conversation composition nameable.
export function packMemberPresetId(entry) {
  const descriptor = entry.metadata;
  return rosterPresetId(`srv-${descriptor.packId}-${descriptor.agentId}`).toLowerCase();
}

// Materialize `<homeRoot>/pod-<packId>/` for one pack deployment. Mirrors
// materializeAgentHome's shape but for N members: N persona preset rows, the
// union of skills (pack-scoped names are unique) and MCP references, secrets
// merged (eligibility guaranteed same-name-same-ref), ONE billing key (same
// discipline), and the pod tool filter — top-level union for the guard /
// register-shadow, per-preset exact faces for composition-time restrict.
// `memberSpecs`: [{ entry, skillContents: {path: body}, billingKeyValue,
// secrets: {name: value} }] — the manager fetches per member, exactly as it
// does for solo children, and this writer stays fetch-free.
// Returns { home, presetIds: Map<agentKey, presetId>, patchPaths, skillsRoot,
// dataDir, dataQuotaMb }.
export async function materializePackHome({ homeRoot, packId: _packId, memberSpecs, mcpServers, memoryDiscipline = null, seedHome }) {
  if (!memberSpecs?.length) throw new Error("materializePackHome requires at least one memberSpec");
  const first = memberSpecs[0].entry;
  const descriptor = first.metadata;
  if (memberSpecs.some((s) => s.entry?.metadata?.packId !== descriptor.packId)) {
    throw new Error("materializePackHome: every memberSpec must belong to the same pack deployment");
  }
  const home = path.join(homeRoot, podKeyFor(descriptor.packId));
  const profileDir = path.join(home, "profiles", "platform");
  ensureHomeOwnership(home);

  // 0. Seed the profile scaffold from the image's baked home — same shape as
  //    the solo home (files copied, node_modules symlinked, never duplicated).
  if (seedHome) {
    const srcProfile = path.join(seedHome, "profiles", "platform");
    if (existsSync(srcProfile)) {
      mkdirSync(profileDir, { recursive: true });
      for (const ent of readdirSync(srcProfile, { withFileTypes: true })) {
        if (ent.name === "node_modules") continue;
        const target = path.join(profileDir, ent.name);
        if (!existsSync(target)) copyFileSync(path.join(srcProfile, ent.name), target);
      }
      const nm = path.join(srcProfile, "node_modules");
      const nmTarget = path.join(profileDir, "node_modules");
      if (!existsSync(nmTarget) && existsSync(nm)) {
        try {
          symlinkSync(nm, nmTarget, "dir");
        } catch { /* unsupported FS — the child's boot error will name it */ }
      }
    }
  }

  // 1. Skills: union across members; a name written by two members carries
  //    the same pack-scoped skill (registry names are pack-unique), and the
  //    per-path bodies come from the same registry rows either way.
  const skillsRoot = path.join(home, "skills");
  rmSync(skillsRoot, { recursive: true, force: true });
  const skillBodies = new Map(); // name → body (first writer wins; identical rows)
  for (const spec of memberSpecs) {
    for (const skillPath of spec.entry.metadata?.skills ?? []) {
      const name = String(skillPath).split("/").pop();
      const body = spec.skillContents?.[skillPath];
      if (typeof body === "string" && !skillBodies.has(name)) skillBodies.set(name, body);
    }
  }
  for (const [name, body] of skillBodies) {
    const dir = path.join(skillsRoot, name);
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, "SKILL.md"), body);
  }
  for (const spec of memberSpecs) {
    for (const skillPath of spec.entry.metadata?.skills ?? []) {
      if (typeof spec.skillContents?.[skillPath] !== "string") {
        throw new Error(`skill content unavailable for ${skillPath} (cannot compose pod ${podKeyFor(descriptor.packId)})`);
      }
    }
  }

  // 2. Persona presets: one row per member, the same ids solo homes compose.
  const presetIds = new Map(); // agentKey → presetId
  const extraPresets = [];
  for (const spec of memberSpecs) {
    const entry = spec.entry;
    const d = entry.metadata;
    const name = entry.name || d.agentName || null;
    const persona = d.persona || name;
    if (!persona) continue; // eligibility already refused this pack shape
    const presetId = packMemberPresetId(entry);
    presetIds.set(agentKeyFor(entry), presetId);
    extraPresets.push({
      id: presetId,
      name: name || presetId,
      description: entry.description || name || presetId,
      order: 60,
      persona: `${persona}\n\nYou are serving as a standing A2A agent service; answer in text.${memoryDiscipline ?? ""}`,
    });
  }

  // 3. Presets overlay — N persona rows ride beside the always-present
  //    standard row; the process-level default only matters for sessions no
  //    host parked a preset for (pod sessions always park their member's).
  mkdirSync(profileDir, { recursive: true });
  const presetsPatchPath = await writePresetsPatch({
    dirs: { dshHome: home, profileName: "platform" },
    default: presetIds.values().next().value ?? "standard",
    extraPresets,
  });

  writeFileSync(
    path.join(profileDir, "skills.patch.yml"),
    yaml.dump([{ id: "skill-filesystem", config: { customSkillDirs: [skillsRoot] } }]),
  );

  const patchPaths = [presetsPatchPath, path.join(profileDir, "skills.patch.yml")].filter(Boolean);
  // Public-face narrowing on the POD path too (fix-serving-public-facing D3):
  // a co-habited pack home composes ONE mcp.patch.yml for every member, so the
  // flag is read per member and the server is dropped when NO member needs it
  // as an internal face. A pack whose members all declare publicFacing loses
  // the internal servers exactly as the solo path does; a mixed pack keeps them
  // (the per-preset tool filter is what bounds those members).
  const packPublicFacing = memberSpecs.length > 0
    && memberSpecs.every((s) => s.entry.metadata?.public_facing === true);
  const servedMcp = packPublicFacing
    ? (mcpServers ?? []).filter((s) => isPublicFace(s?.config?.serverName ?? s?.id))
    : mcpServers;
  if (servedMcp?.length > 0) {
    writeFileSync(path.join(profileDir, "mcp.patch.yml"), yaml.dump([{ insert: servedMcp }]));
    patchPaths.push(path.join(profileDir, "mcp.patch.yml"));
  }

  // 3a. Pod tool filter: top-level UNION (the guard's upper bound — never
  //     narrower than a member's own allowlist) + per-preset exact faces.
  //     Members without allowlists contribute nothing (their exact face is
  //     the union, which readMcpToolFilterFor falls back to).
  const union = {};
  const byPreset = {};
  for (const spec of memberSpecs) {
    const tools = spec.entry.metadata?.mcpTools ?? null;
    if (!tools || typeof tools !== "object") continue;
    const presetId = presetIds.get(agentKeyFor(spec.entry));
    if (!presetId) continue;
    const memberMap = {};
    for (const [server, leafs] of Object.entries(tools)) {
      if (!Array.isArray(leafs)) continue;
      memberMap[server] = [...leafs];
      union[server] = [...new Set([...(union[server] ?? []), ...leafs])];
    }
    if (Object.keys(memberMap).length) {
      const face = { mcpTools: memberMap };
      // Resident capability window (deliver-capability-scoped-views 5.3):
      // pack.needs ∩ this role's effective face. Same pattern as the cell
      // (dsh-profile.js packPersonaToolFaces). Needs rides the descriptor;
      // when absent the face is unchanged. A catalog failure logs the fact
      // and keeps tool-level trim — never a refusal, never a silent widening.
      const descriptor = spec.entry.metadata;
      if (residentViewEnabled() && Array.isArray(descriptor.needs) && descriptor.needs.length) {
        const serverAccess = JSON.stringify(
          Object.entries(memberMap).map(([server, granted]) => ({ server, tools: granted })),
        );
        const resident = await loadResidentCapabilityWindow({
          serverAccess,
          needs: descriptor.needs,
          packUsed: descriptor.needs,
          agentId: descriptor.agentId,
          cacheKey: `${descriptor.packId}@${descriptor.version ?? "?"}:${descriptor.agentId}:${descriptor.needs.join(",")}`,
        });
        if (resident?.ok) face.capabilities = resident.ids;
        else if (resident) console.warn(`[agent-runner] capabilityResident: unavailable (${resident.reason})`);
      }
      byPreset[presetId] = face;
    }
  }
  writeToolFilterPatch(
    Object.keys(union).length || Object.keys(byPreset).length ? { mcpTools: union, byPreset } : null,
    { dirs: { dshHome: home, profileName: "platform" } },
  );

  // 3b. Notify overlay — the pod's roster gains `bot_notify` exactly like a
  //     solo child (per-member bindings live manager-side).
  const notifyPatchPath = writeNotifyPatch({ dirs: { dshHome: home, profileName: "platform" } });
  if (notifyPatchPath) patchPaths.push(notifyPatchPath);

  // 3c. Serving questions overlay — the pod's members ask through the same
  //     subclass chain as a solo child (asks route by wire session id).
  const questionsPatchPath = writeServingQuestionsPatch({ dirs: { dshHome: home, profileName: "platform" } });
  if (questionsPatchPath) patchPaths.push(questionsPatchPath);

  // LLM wiring — same writers, same private-home discipline as solo.
  try {
    await writeLlmProfile({ dirs: { dshHome: home, profileName: "platform" } });
    await ensureCredentialsStore({ dirs: { dshHome: home, profileName: "platform" } });
  } catch (e) {
    console.warn(`[agent-runner] LLM profile unavailable for pod ${podKeyFor(descriptor.packId)}; the child may boot without chat: ${e?.message || e}`);
  }

  // 4. Billing key: eligibility guaranteed one shared ref — pin the one value.
  //    Secrets: merged set (same-name-same-ref guaranteed), one write.
  const billingKeyValue = memberSpecs.find((s) => typeof s.billingKeyValue === "string" && s.billingKeyValue)?.billingKeyValue ?? null;
  if (billingKeyValue) await applyBillingKey(home, billingKeyValue);
  const mergedSecrets = {};
  for (const spec of memberSpecs) Object.assign(mergedSecrets, spec.secrets ?? {});
  applyDeploymentSecrets(home, mergedSecrets);

  // 5. Data workspace: any member's declaration turns the pack-shared volume
  //    on (one pod = one cwd/env); the quota bound is the strictest declared.
  let dataDir = null;
  let dataQuotaMb = null;
  // Shared workspace (openspec: shared-agent-workspace): if any member declares
  // a shared workspace, the pod writes to that common root instead of its own
  // `<home>/data` — members of the same workspace converge on one directory.
  let sharedWorkspace = null;
  const quotas = [];
  for (const spec of memberSpecs) {
    const ws = spec.entry.metadata?.workspace;
    if (ws?.enabled === true && Number.isInteger(ws.quotaMb) && ws.quotaMb > 0) quotas.push(ws.quotaMb);
  }
  // The pod path consumes the same registry-entry shape as the solo path, so
  // it applies the same contract: a string root is trimmed before deciding,
  // and a blank / non-string root never opens a disk.
  const rootOf = (s) => {
    const shared = s.entry.metadata?.workspace?.shared;
    if (s.entry.metadata?.workspace?.enabled !== true || !shared || typeof shared !== "object") return "";
    return typeof shared.root === "string" ? shared.root.trim() : "";
  };
  const sharedMember = memberSpecs.find((s) => rootOf(s));
  if (sharedMember) {
    const sw = sharedMember.entry.metadata.workspace.shared;
    dataDir = rootOf(sharedMember);
    const unit = typeof sw.unit === "string" ? sw.unit.trim() : "";
    sharedWorkspace = {
      root: dataDir,
      tenant: normalizeWorkspaceTenant(sw.tenant),
      // One pod, one disk, one lease key — derived from the disk (not from a
      // member's agent id) so co-hosted members and the single-member path
      // agree on the key the claim loop and the child both use.
      unit: unit || deriveSharedWorkspaceUnit(dataDir),
    };
    if (quotas.length) dataQuotaMb = Math.max(...quotas);
  } else if (memberSpecs.some((s) => s.entry.metadata?.workspace?.enabled === true)) {
    dataDir = path.join(home, "data");
    mkdirSync(dataDir, { recursive: true });
    if (quotas.length) dataQuotaMb = Math.max(...quotas);
  }

  // Fingerprint from the materialized shape (see materializeAgentHome's note):
  // the union of skill bodies the pod carries, the MCP set that survived the
  // public-face narrowing, and the union allowlist the tool filter received.
  // Persona text is the concatenation of every member preset — for a co-hosted
  // pod the CONFIG is the set of members, so two pods differing in one member's
  // persona are two versions.
  const runtimeFingerprint = computeRuntimeFingerprint({
    persona: extraPresets.map((p) => `${p.id}:${p.persona}`).sort().join("\n---\n"),
    skills: [...skillBodies].map(([name, body]) => ({ name, body })),
    mcpServers: (servedMcp ?? []).map((s) => ({
      name: s?.config?.serverName ?? s?.id ?? "",
      url: s?.config?.url ?? "",
    })),
    toolAllowlist: Object.keys(union).length || Object.keys(byPreset).length ? { mcpTools: union, byPreset } : null,
  });

  return { home, presetIds, patchPaths, skillsRoot, dataDir, dataQuotaMb, sharedWorkspace, runtimeFingerprint };
}
