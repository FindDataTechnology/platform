// Publish gates as data (creator-pack-forge-support D1) — extracted from
// gateway/packs.js under optimize-paas-module-audit N-9.
//
// The publish route's gate sequence (manifest presence, structural limits, the
// files gate, the tool-declaration gate, sellability, official-EN coverage) is
// collected as ordered verdict items instead of early returns. Publish answers
// the FIRST failing item (its status and body are byte-identical to the
// pre-extraction route); the validate dry-run reports EVERY item so a creator
// sees all problems in one pass. One collector, so the two faces cannot drift.
//
// This unit lifts out cleanly because it depends on nothing but pure helpers and
// the registry's server index: no closures from registerPackRoutes, no store.
// `projectManifestForDetail` deliberately stayed in packs.js — it is a read
// projection, not a gate, and it shares nothing with this file.

import { PACK_LIMITS, skillAggregateChars, validatePackManifest as validateManifest, missingDisplayFields } from "../lib/pack-manifest.js";
import {
  declaredToolsByServer,
  toolGateErrors,
  probeMcpToolNames,
  toolFaceErrors,
  toolClosureErrors,
  skillDeclarationErrors,
  mcpReferenceErrors,
} from "../lib/publish-tool-gate.js";
import { localeCoverage, officialEnGateBody, officialEnGateEnabled } from "../lib/pack-locale-coverage.js";
import { resolveBundleSafe } from "../bundle-manifest.js";
import { parseFleetTemplate } from "../server/fleet-template.js";
import { registryServerIndex, resolveMcpReference } from "../registry-bridge.js";
import { sellabilityGate } from "./pack-sellability-gate.js";

// Explicit tool-face gate mode (pack-tool-declaration-gate): off skips the
// gate, warn (the default, and the authoring repo's backfill window) logs the
// violation surface and lets the publish through, enforce rejects. Read per
// request so rollout and rollback never need a restart.
const TOOL_FACE_GATE_MODES = new Set(["off", "warn", "enforce"]);
const toolFaceGateMode = () => {
  const raw = String(process.env.PACK_TOOL_FACE_GATE || "").trim().toLowerCase();
  return TOOL_FACE_GATE_MODES.has(raw) ? raw : "warn";
};

// Display-face gate (enforce-pack-display-face-gate D5): an official author's
// NEW pack must declare the display surface (promise + the six DISPLAY_FIELDS)
// and its en counterparts — otherwise `displayGaps` only surfaced the gap
// AFTER publish. A version-append defaults to warn so the existing official
// packs are not cut off mid-iteration; the env switch can force either mode.
const DISPLAY_FACE_GATE_MODES = new Set(["warn", "enforce"]);
const displayFaceGateMode = (env = process.env, newPack = false) => {
  const raw = String(env.PACK_DISPLAY_FACE_GATE || "").trim().toLowerCase();
  if (DISPLAY_FACE_GATE_MODES.has(raw)) return raw;
  return newPack ? "enforce" : "warn";
};

// The en-translatable subset of DISPLAY_FIELDS (identity/audience/domain are
// slugs and marks, not copy) — the rest of the org surface stays the existing
// officialEnCoverage gate's business.
const DISPLAY_EN_FIELDS = new Set(["promise", "outcomes", "examples"]);

function displayFaceErrors(manifest) {
  const errors = missingDisplayFields(manifest).map((field) => ({
    error: `display field '${field}' is not declared`,
    field,
    code: "display_field_missing",
  }));
  for (const path of localeCoverage(manifest, "en").missing) {
    if (DISPLAY_EN_FIELDS.has(path.split(/\.|\[/)[0])) {
      errors.push({
        error: `display field '${path}' has no i18n.en counterpart`,
        field: path,
        code: "display_en_missing",
      });
    }
  }
  return errors;
}

// True when any skill entry carries an auxiliary file set (add-packaged-skills)
// — the operator gate's consultation predicate (see the publish route).
// Shape-tolerant: validate's collect mode reaches it with a manifest whose
// structural errors were already reported (skills present but not an array).
const declaresFiles = (manifest) =>
  (Array.isArray(manifest?.skills) ? manifest.skills : []).some(
    (s) => s?.files && typeof s.files === "object" && !Array.isArray(s.files) && Object.keys(s.files).length > 0,
  );

// The gate's data plumbing: the registry server index (one cached fetch) as
// serverInfo, the minimal streamable-http probe as the staleness fallback, and
// the shipped bundle's own server list as the builtin-capability answer
// (declare-builtin-capability-surface D1/D2). A reference that is neither a
// market entry nor a bundled capability can never bind at install time, so the
// publish face must be able to say so instead of waving it through.
const BUILTIN_REF_MODES = new Set(["off", "warn", "enforce"]);
const builtinRefMode = () => {
  const raw = String(process.env.PACK_BUILTIN_REF_GATE || "").trim().toLowerCase();
  return BUILTIN_REF_MODES.has(raw) ? raw : "warn";
};

let builtinServerNames = null;
function builtinServers() {
  if (builtinServerNames) return builtinServerNames;
  const bundle = resolveBundleSafe({ log: () => {} });
  builtinServerNames = new Set(Object.keys(bundle?.mcpServers ?? {}));
  return builtinServerNames;
}

// Names in this manifest that exist BOTH as a backend server and as an enabled
// aggregated face (openspec: pack-face-references D3). Detecting one needs the
// registry index but nothing else, so it can be asked on its own — a manifest
// that declares no tools and carries no face reference still must not publish
// an ambiguous name silently.
function ambiguousFaceServerNames(manifest, index) {
  const names = new Set();
  for (const ref of Array.isArray(manifest?.mcpServers) ? manifest.mcpServers : []) {
    if (!ref || typeof ref.registryName !== "string" || ref.face === true) continue;
    if (resolveMcpReference({ name: ref.registryName }, { index, mode: "publish" }).kind === "ambiguous") {
      names.add(ref.registryName);
    }
  }
  return [...names];
}

// Registry/gateway-derived endpoints need the registry service bearer for the
// live tools/list probe (registry-retirement-ledger: since 2026-12-24 the same
// URL is served by fd-mcp-gateway, whose compat rows pin tool_list: null and
// whose public MCP routes answer 401 without a bearer — so without the token
// every allowTools declaration would read as "no registry snapshot entry").
// Scope the header to the registry base URL only: a manifest-declared
// third-party endpoint must never receive the service token.
export function probeHeadersFor(endpoint, env = process.env) {
  const token = String(env.MARKET_REGISTRY_TOKEN || "").trim();
  const base = String(env.MARKET_REGISTRY_URL || env.REGISTRY_URL || "").trim().replace(/\/+$/, "");
  if (!token || !base) return {};
  if (!String(endpoint || "").startsWith(`${base}/`)) return {};
  return { Authorization: `Bearer ${token}` };
}

async function runPublishToolGate(manifest, env = process.env) {
  const index = await registryServerIndex();
  const builtin = builtinServers();
  // A face reference validates against the FACE's alias set, not a same-named
  // backend server's surface — the index holds both, so pick by the declared
  // face flag (openspec: pack-face-references).
  const faceNames = new Set(
    (Array.isArray(manifest?.mcpServers) ? manifest.mcpServers : [])
      .filter((m) => m?.face === true && typeof m.registryName === "string")
      .map((m) => m.registryName),
  );
  const serverInfo = (name) =>
    resolveMcpReference({ name, face: faceNames.has(name) }, { index, mode: "publish" }).entry ?? null;
  const gate = await toolGateErrors(manifest, serverInfo, {
    probe: (endpoint) => probeMcpToolNames(endpoint, { headers: probeHeadersFor(endpoint, env) }),
    logger: console,
    isBuiltinServer: (name) => builtin.has(name),
    builtinRefMode: builtinRefMode(),
  });
  const referenceErrors = mcpReferenceErrors(manifest, { index, mode: "publish" });
  return { errors: [...gate.errors, ...referenceErrors], notes: gate.notes };
}

//
// Builder packs must declare a face (add-team-building-first-run 5.4). The
// tool-face gate above only inspects DECLARED references — a manifest with zero
// `mcpServers` entries passes it silently, and at runtime "declares nothing"
// means "do not narrow" (dsh-profile faceForPresetFromPacks → trimServersToFace
// safety valve). For a Builder that is the opposite of the product intent: the
// four official Builders are supposed to draft and stop, so shipping one with a
// full tool surface is exactly the failure `builder-team-templates` forbids.
//
// Scoped narrowly on purpose: only an OFFICIAL author's manifest is checked
// (the deployment roster is the authority — authors cannot self-declare), so
// every existing community pack keeps its behavior byte-for-byte.
const BUILDER_PACK_NAMES = new Set(["团队架构师", "蓝图构造师", "智能体作者"]);

// 分身工坊 is deliberately NOT in this set: it is a pure skill guide with no MCP
// surface of its own (its output is manifest text), so "declare a narrow face"
// does not apply — its guarantee is "introduce no tool surface at all". A gate
// that demanded a declaration here would push an author to invent one.

// The authored seeds carry a display suffix ("团队架构师（官方种子）"), so the
// match strips a trailing parenthetical before comparing — exact on the base
// name, never a prefix match (a community pack called "团队架构师助手" must not
// be swept in, though the officialAuthor scope already bounds the blast radius).
const builderBaseName = (raw) =>
  String(raw ?? "")
    .trim()
    .replace(/[（(][^（()）]*[)）]\s*$/, "")
    .trim();

export function builderFaceErrors(manifest, { officialAuthor = false } = {}) {
  if (!officialAuthor) return [];
  const name = builderBaseName(manifest?.name);
  if (!BUILDER_PACK_NAMES.has(name)) return [];
  const servers = Array.isArray(manifest?.mcpServers) ? manifest.mcpServers : [];
  if (servers.length > 0) return [];
  return [
    {
      error:
        `pack '${name}' is an official Builder and declares no MCP servers — ` +
        `at runtime an empty declaration means NO narrowing, which hands the full tool surface ` +
        `to a role that must only draft. Declare the server it builds with and its allowTools.`,
      entry: "mcpServers",
      code: "builder_face_empty",
    },
  ];
}


// the files gate, the tool-declaration gate — collected as ordered verdict
// items instead of early returns. Publish answers the FIRST item (its status
// and body are byte-identical to the pre-extraction route); the validate
// dry-run reports EVERY item so a creator sees all problems in one pass. One
// collector, so the two faces can never drift apart.
//
// Item shape: { stage, status, body } — `body` is exactly the JSON a publish
// rejection would carry at that gate (wording, `code`, `toolGate` markers).
// shortCircuit=true (publish) stops at the first failing gate, preserving the
// documented "invalid attempts cost only a pure-function validation" property
// — no registry round-trip on a rejection a cheaper gate already explained.
// shortCircuit=false (validate) collects every gate's verdict in one pass.
// Exported: the N-9 extraction moved this out of gateway/packs.js, which still
// answers it on the publish gate and as the validate route's caller finding.
// Exported: the validate route reports publish eligibility with this same
// reason string, and it stayed in packs.js — one vocabulary, one definition.
export const CREATOR_GROUP_REQUIRED = "Creator group required";

export async function collectPublishVerdict(manifest, { shortCircuit = false, pricing = null, officialAuthor = false, newPack = false, env = process.env } = {}) {
  const items = [];
  const push = (stage, status, body) => items.push({ stage, status, body });
  if (!manifest) {
    push("request", 400, { error: "manifest required" });
    return items;
  }
  const structural = validateManifest(manifest);
  if (structural.length > 0) {
    push("structural", 400, { error: "Invalid manifest", errors: structural });
    if (shortCircuit) return items;
  }
  // Display-face gate (enforce-pack-display-face-gate D5): official authors only
  // — the community catalog has no display-field debt and must not be surprised.
  // A new pack enforces by default; a version-append warns by default so the
  // 16 existing official packs are not blocked mid-iteration. The missing
  // fields are named individually, not counted.
  if (officialAuthor) {
    const errors = displayFaceErrors(manifest);
    if (errors.length > 0) {
      const mode = displayFaceGateMode(env, newPack);
      if (mode === "enforce") {
        push("displayFace", 400, { error: "Invalid manifest", errors, displayFace: true });
        if (shortCircuit) return items;
      } else {
        console.warn(
          `[publish-display-face-gate] warn-only pack='${manifest?.name ?? "unnamed"}' ` +
            `fields=${errors.map((e) => e.field).join(",")}`,
        );
      }
    }
  }
  // Pack-wide skill-content aggregate (raise-pack-skill-ceiling D2): the skill
  // COUNT is market policy (maxSkills, PACK_MAX_SKILLS); total inline content
  // is the structural bound. Publish-side only — already-published versions
  // must keep installing, so this deliberately does not ride
  // validatePackManifest (the install path's shape validator).
  const skillChars = skillAggregateChars(manifest);
  if (skillChars > PACK_LIMITS.maxSkillPackChars) {
    push("structural", 400, {
      error: `skills carry ${skillChars} characters in total, exceeding the pack-wide limit of ${PACK_LIMITS.maxSkillPackChars}`,
      code: "skills_aggregate_too_large",
    });
    if (shortCircuit) return items;
  }
  // Official en-coverage publish gate (overhaul-market-catalog-presentation
  // 4.6): a roster-official author's publish is held to full en coverage of
  // the ORG SURFACE (every declared display field carries its i18n.en
  // counterpart — design D11, specs/official-locale-coverage). Community
  // authors are never constrained; the door itself opens by deployment flag
  // (PACK_OFFICIAL_EN_GATE=1) AFTER P4 fills the catalog's coverage, so
  // in-flight publishes are not cut off mid-flight. The body itemizes the
  // missing field paths — the workbench (4.7) jumps to each gap.
  if (officialAuthor && officialEnGateEnabled(env)) {
    const gate = officialEnGateBody(manifest);
    if (gate) {
      push("officialEnCoverage", 422, gate);
      if (shortCircuit) return items;
    }
  }
  // Attribution discipline (pack-marketplace delta): vendor署名 is stamped
  // server-side from the verified binding, NEVER written into the manifest —
  // a manifest's vendor key is an author-controlled identity claim and fails
  // the gate outright (same for legacy packs: they simply never carry one).
  if (manifest && Object.hasOwn(manifest, "vendor")) {
    push("attribution", 400, {
      error: "Manifests may not carry a vendor attribution claim — attribute at publish time with the verified vendor slug",
      code: "manifest-attribution-forbidden",
    });
    if (shortCircuit) return items;
  }
  // Explicit tool-face gate (pack-tool-declaration-gate D1/D2): every reference
  // must carry an allowlist or a reasoned full-surface marker, and every tool
  // its skills name must sit inside that declaration. Pure functions — no
  // registry round-trip, so it runs before the name gate. The shared shape
  // validator deliberately still accepts "neither" (install compatibility);
  // this gate is where a PUBLISHED version must have decided. Read per request:
  // off skips, warn (default) logs the violation surface and lets the publish
  // through, enforce rejects. The authoring repo's backfill runs in the warn
  // window; enforce flips after it.
  const faceMode = toolFaceGateMode();
  if (faceMode !== "off") {
    const violations = [...toolFaceErrors(manifest), ...toolClosureErrors(manifest)];
    if (violations.length > 0) {
      if (faceMode === "enforce") {
        push("toolFace", 400, { error: "Invalid manifest", errors: violations, toolFace: true });
        if (shortCircuit) return items;
      } else {
        console.warn(
          `[publish-tool-face-gate] warn-only pack='${manifest?.name ?? "unnamed"}' ` +
            `violations=${violations.length}: ${violations.map((v) => v.error).join(" | ")}`,
        );
      }
    }
  }
  // Declaration coherence (fix-trading-pack-composition): what a skill NAMES
  // must be what the pack GRANTS. Enforced unconditionally — the spec forbids
  // letting this one ride as a warning (MUST NOT 以警告代替): a skill telling
  // the model to call an ungranted tool is the silent-degradation shape that
  // shipped 柏讯·模拟交易套件 16/19 on 2026-11-25. Fenced hits warn and are
  // never fatal; only prose hits reject. Pure functions — no registry round-trip.
  const coherence = skillDeclarationErrors(manifest);
  for (const w of coherence.warnings) {
    console.warn(`[publish-skill-coherence-gate] warn-only pack='${manifest?.name ?? "unnamed"}': ${w.error}`);
  }
  if (coherence.errors.length > 0) {
    push("skillCoherence", 400, { error: "Invalid manifest", errors: coherence.errors, skillCoherence: true });
    if (shortCircuit) return items;
  }
  // Builder face gate (add-team-building-first-run 5.4): unscoped when the
  // publisher is an official author — see builderFaceErrors.
  const builderFace = builderFaceErrors(manifest, { officialAuthor });
  if (builderFace.length > 0) {
    push("builderFace", 400, { error: "Invalid manifest", errors: builderFace, builderFace: true });
    if (shortCircuit) return items;
  }
  // Fleet-template gate (agent-fleet-templates D2): a manifest that carries a
  // fleet section must pass the shared template parser — cycles, bad crons,
  // missing fields AND the orchestration section (validated by the same pure
  // validator the live write face uses, over the template member set —
  // mixed-fleet D3) stop at the mint, never reaching the market. A manifest
  // WITHOUT the section skips this gate entirely: plain packs are untouched.
  if (manifest && manifest.fleet !== undefined && manifest.fleet !== null) {
    const fleet = parseFleetTemplate(manifest);
    if (!fleet.ok) {
      push("fleetTemplate", 400, { error: "Invalid fleet template", errors: fleet.errors ?? [fleet.error] });
      if (shortCircuit) return items;
    }
  }
  // Operator gate (add-packaged-skills D9): files-bearing publishes stay
  // refused until PACK_FILES_ENABLED is switched on. Cells running
  // pre-package validators accept unknown manifest keys silently — without
  // the gate, such a cell would install a degraded, files-dropped skill.
  // Read per-request so operations can flip the switch without a restart.
  if (declaresFiles(manifest) && process.env.PACK_FILES_ENABLED !== "1") {
    push("files", 400, {
      error: "Skill packages are not enabled on this market yet (PACK_FILES_ENABLED); publish without auxiliary files or ask the operator to enable them",
      code: "pack-files-disabled",
    });
    if (shortCircuit) return items;
  }
  // Tool-declaration and reference-resolution gate (add-mcp-tool-scoping D5;
  // openspec: pack-face-references): registry tool_list cross-check with one
  // live-probe fallback per server, commercial closure for surface-registered
  // entries, and same-name face/backend ambiguity refusal. Consulted when the
  // manifest declares tool names (the original predicate) OR carries a
  // `face: true` reference — the face's alias set is only knowable from the
  // registry, so that reference cannot be verified offline. A legacy manifest
  // with neither (plain URN-style registryName references and no declarations)
  // keeps today's bypass: no registry round-trip, so an unreachable registry
  // cannot turn an already-publishable pack into a 503.
  const declaresTools = declaredToolsByServer(manifest).size > 0;
  const hasFaceRefs =
    Array.isArray(manifest?.mcpServers) && manifest.mcpServers.some((m) => m?.face === true);
  if (declaresTools || hasFaceRefs) {
    let gate;
    try {
      gate = await runPublishToolGate(manifest);
    } catch (err) {
      // The registry index itself is unreachable: for a DECLARING manifest
      // that is a fail-closed verdict (the names cannot be verified), never
      // a silent pass — with the registry back, the publish retried.
      push("tools", 503, { error: `Tool declarations could not be verified against the registry (${err?.message || err}); retry shortly` });
      return items;
    }
    if (gate.errors.length > 0) push("tools", 400, { error: "Invalid manifest", errors: gate.errors, toolGate: true });
  } else if (Array.isArray(manifest?.mcpServers) && manifest.mcpServers.length > 0) {
    // Legacy manifest: no declarations, no face refs. It keeps today's bypass
    // of the tool gate, but a name that is now BOTH a server and an enabled
    // face is still refused (D3). Registry unreachable here does not fail the
    // publish — the ambiguity answer is an enhancement, not a precondition, so
    // a stale/unreachable registry behaves exactly as before.
    try {
      const index = await registryServerIndex();
      const ambiguous = ambiguousFaceServerNames(manifest, index);
      if (ambiguous.length > 0) {
        push("tools", 400, {
          error: "Invalid manifest",
          errors: ambiguous.map((name) => ({
            error: `MCP reference '${name}' is ambiguous: a backend server and an aggregated face share this name — declare face: true or reference a distinct backend server name`,
            entry: `mcpServers:${name}`,
            code: "mcp_face_ambiguous",
          })),
          toolGate: true,
        });
      }
    } catch {
      /* registry unreachable: the legacy publish path is unchanged */
    }
  }
  // Sellability gate (add-blueprint-studio 4.2): a PRICED cluster template must
  // carry its casting provenance and a GREEN trial report — assertion-green is
  // the only source of sellability. Free publishes pass (internal distribution
  // is free today, 2026-10-28 decision) but the gap is reported as a note, so
  // the day distribution turns paid the gate bites without a second rewrite.
  const sellability = sellabilityGate(manifest, { pricing });
  if (sellability.errors.length > 0) {
    push("sellability", 400, { error: sellability.errors[0].error, code: sellability.errors[0].code, errors: sellability.errors });
  }
  for (const note of sellability.notes) {
    console.warn(`[publish-sellability-gate] ${note}`);
  }
  return items;
}
