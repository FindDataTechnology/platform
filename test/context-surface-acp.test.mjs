// ── ACP context surface tests (agent-context-injection 1.2) ───────────────────
//
// The receipt `materializeAcpWorkspace` writes beside the workspace:
//   claude-code (install facet present) → instructions/skills land, receipt
//     carries status=landed with target == the real on-disk path;
//   doubao (install=null, execute layout only) → instructions/skills unmapped
//     with the design's short reason codes (no_instructions_file / no_skills_dir)
//     and never listed as injected;
//   mcp → the same session plan, listed landed only when mcpServers declared.
// The pre-existing skill-tree behaviour is pinned by
// scripts/test-compose-acp-skill-tree.mjs (same acceptance command), not re-pinned here.
//
//   node --test test/context-surface-acp.test.mjs

import { describe, it, before, after } from "node:test";
import assert from "node:assert";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { mkdtempSync, rmSync, readFileSync, existsSync } from "node:fs";
import { materializeAcpWorkspace, acpMcpServers } from "../agent-runner/compose-acp.js";
import { readContextSurfaceReceipt } from "../lib/context-surface.js";

const tmpRoot = mkdtempSync(join(tmpdir(), "acp-context-surface-"));
process.on("exit", () => rmSync(tmpRoot, { recursive: true, force: true }));
const quiet = { log() {}, warn() {}, error() {} };

// harden-acp-runtime-boundary D4: materializeAcpWorkspace now REFUSES a
// deployment whose declared persona/skills did not land (throwing
// CONTEXT_LANDING_UNSUPPORTED) unless FACET_CONTEXT_LANDING=degrade is set;
// the refusal itself is pinned by test/runtime-boundary-closure.test.mjs.
// These cases are about the RECEIPT a degraded deployment leaves behind, so
// they opt into the recorded degrade mode explicitly.
function withLandingDegrade(fn) {
  const prev = process.env.FACET_CONTEXT_LANDING;
  process.env.FACET_CONTEXT_LANDING = "degrade";
  try {
    return fn();
  } finally {
    if (prev === undefined) delete process.env.FACET_CONTEXT_LANDING;
    else process.env.FACET_CONTEXT_LANDING = prev;
  }
}

function entryFor(descriptor = {}) {
  return {
    path: "/packs/p1/a1",
    name: "Test Agent",
    metadata: {
      packId: "p1",
      agentId: "a1",
      persona: "You are a test assistant.",
      skills: ["sk/test-skill"],
      workspace: { enabled: true },
      ...descriptor,
    },
  };
}

function skillContentsFor(paths) {
  const contents = {};
  for (const p of paths) contents[p] = { body: `# ${p}\nTest skill content.`, files: {} };
  return contents;
}

describe("materializeAcpWorkspace context surface (1.2)", () => {
  before(() => { process.env.FACET_CONTEXT_LANDING = "degrade"; });
  after(() => { delete process.env.FACET_CONTEXT_LANDING; });

  it("claude-code: lands CLAUDE.md + .claude/skills, receipt sections target the real paths", () => {
    const root = mkdtempSync(join(tmpRoot, "claude-"));
    const spec = materializeAcpWorkspace({
      homeRoot: root,
      agentKey: "packs-p1-a1",
      entry: entryFor({ mcpServers: ["server-1"] }),
      skillContents: skillContentsFor(["sk/test-skill"]),
      harnessName: "claude-code",
      log: quiet,
    });

    // Real landing on disk.
    const claudeMd = resolve(spec.workspace, "CLAUDE.md");
    assert.ok(existsSync(claudeMd), "CLAUDE.md exists");
    assert.ok(readFileSync(claudeMd, "utf8").includes("<!-- facet:instructions:p1:begin -->"), "managed block marker present");
    const skillMd = resolve(spec.workspace, ".claude", "skills", "test-skill", "SKILL.md");
    assert.ok(existsSync(skillMd), "skill SKILL.md exists");
    const manifest = JSON.parse(readFileSync(resolve(spec.workspace, ".claude", "skills", ".facet-skills.json"), "utf8"));
    assert.deepStrictEqual(manifest, ["test-skill"], ".facet-skills.json tracks the platform-owned skill dir");

    // Receipt written to <workspace>/.facet-context-surface.json and returned.
    const receiptFile = resolve(spec.workspace, ".facet-context-surface.json");
    assert.ok(existsSync(receiptFile), "receipt file exists");
    const receipt = JSON.parse(readFileSync(receiptFile, "utf8"));
    // The caller's returned surface must be the same receipt the harness reads.
    // Compare through JSON: the file drops undefined-valued keys ("reason" on
    // landed sections), the in-memory object keeps them — same wire shape.
    assert.deepStrictEqual(JSON.parse(JSON.stringify(spec.contextSurface)), receipt, "returned surface == written receipt");
    assert.deepStrictEqual(receipt.counts, { servers: 1, skillRoots: 1, skillBytes: null }, "counts reflect the landed faces");
    assert.strictEqual(receipt.surfaceId.length, 16, "surfaceId is 16 hex chars");
    assert.strictEqual(receipt.version, 1, "version = 1");
    assert.strictEqual(receipt.harness, "claude-code", "harness recorded");
    assert.strictEqual(spec.contextSurface.surfaceId, receipt.surfaceId, "returned contextSurface matches file");
    // The receipt is readable back by workspace through the contract's reader.
    assert.deepStrictEqual(readContextSurfaceReceipt(spec.workspace), receipt, "readContextSurfaceReceipt returns the same receipt");

    // instructions landed, target == the real CLAUDE.md path.
    const inst = receipt.sections.find((s) => s.kind === "instructions");
    assert.strictEqual(inst.status, "landed", "instructions landed");
    assert.strictEqual(inst.target, claudeMd, "instructions target == real CLAUDE.md path");
    assert.strictEqual(inst.source, "declaration.persona");
    assert.strictEqual(inst.reason, undefined, "landed section has no reason");

    // skills landed, target == the real skills dir.
    const skills = receipt.sections.find((s) => s.kind === "skills");
    assert.strictEqual(skills.status, "landed", "skills landed");
    assert.strictEqual(skills.target, resolve(spec.workspace, ".claude", "skills"), "skills target == real skills dir");
    assert.strictEqual(skills.source, "sk/test-skill", "skills source = declared skill's source");

    // mcp: session plan row, landed.
    const mcp = receipt.sections.find((s) => s.kind === "mcp");
    assert.strictEqual(mcp.status, "landed", "mcp landed");
    assert.strictEqual(mcp.target, "session:mcpServers", "mcp target = session:mcpServers");
    assert.strictEqual(mcp.source, "mcp:server-1", "mcp source = per-server identifier");

    // visibleFiles: landed context files + private data dir, with access/scope.
    const vfInst = receipt.visibleFiles.find((f) => f.layer === "context" && f.path === claudeMd);
    assert.ok(vfInst, "visibleFiles has landed instructions file");
    assert.strictEqual(vfInst.access, "read");
    assert.strictEqual(vfInst.scope, "agent");
    const vfSkills = receipt.visibleFiles.find((f) => f.layer === "context" && f.path === skills.target);
    assert.ok(vfSkills, "visibleFiles has landed skills dir");
    const vfPrivate = receipt.visibleFiles.find((f) => f.layer === "workspace" && f.scope === "private");
    assert.ok(vfPrivate, "visibleFiles has private data dir");
    assert.strictEqual(vfPrivate.access, "read-write");
    assert.strictEqual(vfPrivate.path, spec.dataDir, "private data path == the materialized data dir (AGENT_DATA_DIR), not the machine HOME");
    assert.ok(existsSync(vfPrivate.path), "private data dir exists on disk");

    // Backwards compat: legacy arrays present.
    assert.deepStrictEqual(spec.unmapped, [], "legacy unmapped empty for claude-code");
    assert.ok(Array.isArray(spec.unmappedModules), "legacy unmappedModules present");

    rmSync(root, { recursive: true, force: true });
  });

  it("doubao: instructions/skills unmapped with short reasons, no mcp section without mcpServers", () => {
    const root = mkdtempSync(join(tmpRoot, "doubao-"));
    const spec = withLandingDegrade(() => materializeAcpWorkspace({
      homeRoot: root,
      agentKey: "packs-p1-a1",
      entry: entryFor(),
      skillContents: skillContentsFor(["sk/test-skill"]),
      harnessName: "doubao",
      log: quiet,
    }));

    // Nothing landed on disk (install facet absent).
    assert.ok(!existsSync(resolve(spec.workspace, "CLAUDE.md")), "no CLAUDE.md");
    assert.ok(!existsSync(resolve(spec.workspace, ".claude", "skills")), "no .claude/skills");

    const receipt = JSON.parse(readFileSync(resolve(spec.workspace, ".facet-context-surface.json"), "utf8"));
    assert.strictEqual(receipt.harness, "doubao");

    const inst = receipt.sections.find((s) => s.kind === "instructions");
    assert.strictEqual(inst.status, "unmapped", "instructions unmapped");
    assert.strictEqual(inst.reason, "no_instructions_file", "instructions reason code");
    assert.strictEqual(inst.target, undefined, "unmapped has no target");
    assert.strictEqual(inst.source, "declaration.persona");

    const skills = receipt.sections.find((s) => s.kind === "skills");
    assert.strictEqual(skills.status, "unmapped", "skills unmapped");
    assert.strictEqual(skills.reason, "no_skills_dir", "skills reason code");
    assert.strictEqual(skills.target, undefined, "unmapped has no target");
    assert.strictEqual(skills.source, "sk/test-skill", "skills source = declared skill's source even when unmapped");

    // No mcpServers declared → no mcp section (the plan had nothing to send).
    assert.strictEqual(receipt.sections.find((s) => s.kind === "mcp"), undefined, "no mcp section");

    // Unmapped items never appear as injected context files.
    assert.strictEqual(receipt.visibleFiles.find((f) => f.layer === "context"), undefined, "no context visibleFiles");

    // Private data dir still visible (workspace.enabled is harness-neutral).
    const priv = receipt.visibleFiles.find((f) => f.layer === "workspace" && f.scope === "private");
    assert.ok(priv, "private data dir visible");
    assert.strictEqual(priv.path, spec.dataDir, "private data path == the materialized data dir");

    // Receipt unmapped array mirrors the unmapped sections.
    assert.deepStrictEqual(
      receipt.unmapped,
      receipt.sections.filter((s) => s.status === "unmapped").map((s) => ({ kind: s.kind, reason: s.reason, source: s.source })),
    );

    // Backwards compat: legacy unmapped names the bare parts.
    assert.ok(spec.unmapped.includes("persona"), "legacy unmapped includes persona");
    assert.ok(spec.unmapped.includes("skills"), "legacy unmapped includes skills");

    rmSync(root, { recursive: true, force: true });
  });

  it("visibleFiles land once per path, not once per declared skill", () => {
    // One skills section per declared skill, one skills DIRECTORY: a naive
    // rebuild listed the dir N times for N skills (caught here).
    const root = mkdtempSync(join(tmpRoot, "dedupe-"));
    const spec = materializeAcpWorkspace({
      homeRoot: root,
      agentKey: "packs-p1-a1",
      entry: entryFor({ skills: ["sk/one", "sk/two"] }),
      skillContents: skillContentsFor(["sk/one", "sk/two"]),
      harnessName: "claude-code",
      log: quiet,
    });

    const skillsDir = resolve(spec.workspace, ".claude", "skills");
    const landings = spec.contextSurface.visibleFiles.filter((f) => f.path === skillsDir);
    assert.strictEqual(landings.length, 1, "the shared skills dir appears once");
    const paths = spec.contextSurface.visibleFiles.map((f) => f.path);
    assert.deepStrictEqual(paths, [...new Set(paths)], "no duplicate visibleFiles paths");
    // workspace entries still come from the resolver (private data dir survives the rebuild)
    assert.ok(
      spec.contextSurface.visibleFiles.some((f) => f.layer === "workspace" && f.scope === "private" && f.path === spec.dataDir),
      "private data dir kept after the context rebuild",
    );

    rmSync(root, { recursive: true, force: true });
  });

  it("unknown harness: a receipt still lands, every declared part unmapped", () => {
    // The catalog has no record for this binary: serving bare is the contract,
    // and the receipt must name the gap rather than throw or pretend landed.
    const root = mkdtempSync(join(tmpRoot, "unknown-"));
    const spec = withLandingDegrade(() => materializeAcpWorkspace({
      homeRoot: root,
      agentKey: "packs-p1-a1",
      entry: entryFor({ mcpServers: ["server-1"] }),
      skillContents: skillContentsFor(["sk/test-skill"]),
      harnessName: "acp-unregistered-x",
      log: quiet,
    }));

    const receipt = JSON.parse(readFileSync(resolve(spec.workspace, ".facet-context-surface.json"), "utf8"));
    assert.strictEqual(receipt.harness, "acp-unregistered-x");
    assert.deepStrictEqual(
      receipt.sections.map((s) => s.kind),
      ["instructions", "skills", "mcp"],
      "every declared part has a section",
    );
    for (const s of receipt.sections) {
      assert.strictEqual(s.status, "unmapped", `${s.kind} unmapped`);
      assert.match(s.reason, /unknown_harness/, `${s.kind} names why`);
    }
    assert.strictEqual(receipt.visibleFiles.find((f) => f.layer === "context"), undefined, "nothing pretended as injected");
    assert.ok(spec.dataDir && existsSync(spec.dataDir), "data workspace is harness-neutral and still lands");
    assert.ok(
      receipt.visibleFiles.some((f) => f.layer === "workspace" && f.scope === "private" && f.path === spec.dataDir),
      "private data dir visible",
    );

    rmSync(root, { recursive: true, force: true });
  });

  it("mcp section mirrors the declared mcpServers as session rows", () => {
    const root = mkdtempSync(join(tmpRoot, "mcp-"));
    const spec = materializeAcpWorkspace({
      homeRoot: root,
      agentKey: "packs-p1-a1",
      entry: entryFor({ mcpServers: ["server-1", "server-2"] }),
      skillContents: skillContentsFor(["sk/test-skill"]),
      harnessName: "claude-code",
      log: quiet,
    });

    const receipt = JSON.parse(readFileSync(resolve(spec.workspace, ".facet-context-surface.json"), "utf8"));
    const mcp = receipt.sections.find((s) => s.kind === "mcp");
    assert.strictEqual(mcp.status, "landed");
    assert.strictEqual(mcp.target, "session:mcpServers");
    assert.strictEqual(mcp.source, "mcp:server-1", "first mcp section = first declared server");
    // Both declared servers surface as session rows from the same declared list.
    const mcpSources = receipt.sections.filter((s) => s.kind === "mcp").map((s) => s.source);
    assert.deepStrictEqual(mcpSources, ["mcp:server-1", "mcp:server-2"], "one mcp section per declared server, same order");

    // Same plan: the session rows acpMcpServers builds from the SAME declared
    // server list carry the same names and per-server endpoints (no second
    // endpoint resolution inside the receipt).
    const rows = acpMcpServers(["server-1", "server-2"], { mcpUrlFor: (n) => `https://reg.example.test/${n}/mcp` }, "tok");
    assert.deepStrictEqual(rows.map((r) => r.name), mcpSources.map((s) => s.replace(/^mcp:/, "")), "session row names == receipt mcp sources");
    assert.deepStrictEqual(rows.map((r) => r.url), [
      "https://reg.example.test/server-1/mcp",
      "https://reg.example.test/server-2/mcp",
    ], "each server's endpoint comes from its own declared name");

    rmSync(root, { recursive: true, force: true });
  });

  it("legacy unmapped is derived from the receipt's structured unmapped sections", () => {
    // Unknown harness (no catalog record): all three declared parts unmapped.
    const unknownRoot = mkdtempSync(join(tmpRoot, "legacy-unknown-"));
    const unknown = withLandingDegrade(() => materializeAcpWorkspace({
      homeRoot: unknownRoot,
      agentKey: "packs-p1-a1",
      entry: entryFor({ mcpServers: ["server-1"] }),
      skillContents: skillContentsFor(["sk/test-skill"]),
      harnessName: "acp-unregistered-x",
      log: quiet,
    }));
    assert.deepStrictEqual(unknown.unmapped, ["persona", "skills", "mcpServers"], "legacy names mirror receipt kinds in receipt order");
    const kindToLegacy = { instructions: "persona", skills: "skills", mcp: "mcpServers" };
    assert.deepStrictEqual(
      unknown.unmapped,
      unknown.contextSurface.unmapped.map((u) => kindToLegacy[u.kind]),
      "legacy array is a projection of the receipt's unmapped sections",
    );
    rmSync(unknownRoot, { recursive: true, force: true });

    // Partial catalog record (cursor: skillsDir declared, instructionsFile absent):
    // only the persona is unmapped — the skills landed, so the legacy array
    // must not name them just because the harness has no instructions file.
    const cursorRoot = mkdtempSync(join(tmpRoot, "legacy-cursor-"));
    const cursor = withLandingDegrade(() => materializeAcpWorkspace({
      homeRoot: cursorRoot,
      agentKey: "packs-p1-a1",
      entry: entryFor(),
      skillContents: skillContentsFor(["sk/test-skill"]),
      harnessName: "cursor",
      log: quiet,
    }));
    assert.deepStrictEqual(cursor.contextSurface.unmapped.map((u) => u.kind), ["instructions"]);
    assert.deepStrictEqual(cursor.unmapped, ["persona"], "legacy unmapped derived from receipt (skills landed)");
    assert.strictEqual(cursor.contextSurface.unmapped[0].reason, "no_instructions_file");
    rmSync(cursorRoot, { recursive: true, force: true });
  });
});
