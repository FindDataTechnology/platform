// ── Context Surface Contract Tests (agent-context-injection 1.1) ─────────────
//
// Tests for lib/context-surface.js covering:
// - validateContextSurfaceDeclaration: rejects unknown fields, invalid access/scope/layer
// - resolveContextSurface: deterministic, sections with source/status/target/reason, visibleFiles with layer/access/scope
// - Team member visibility (non-members excluded from shared root)
// - Private data only belongs to declaring agent
// - unmapped items don't appear in layer=context
// - contextSurfaceCounts reuses summarizeInjectionSurface (null for missing, not 0)
// - Receipt: surfaceId + file I/O

import { describe, it, before, after } from "node:test";
import assert from "node:assert";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { mkdtempSync, rmSync, existsSync } from "node:fs";
import {
  SURFACE_SECTION_KINDS,
  SURFACE_ACCESS,
  SURFACE_SCOPES,
  SURFACE_LAYERS,
  CONTEXT_SURFACE_VERSION,
  RECEIPT_FILE,
  validateContextSurfaceDeclaration,
  resolveContextSurface,
  issueContextSurfaceReceipt,
  contextSurfaceCounts,
  writeContextSurfaceReceipt,
  readContextSurfaceReceipt,
} from "../lib/context-surface.js";
import { summarizeInjectionSurface } from "../lib/injection-surface.js";

// ── Test fixtures ────────────────────────────────────────────────────────────

const VALID_DECLARATION = {
  version: 1,
  persona: "You are a helpful assistant.",
  skills: [
    { name: "skill-one", source: "pack:a" },
    { name: "skill-two", source: "pack:b" },
  ],
  mcpServers: [
    { name: "server-1", url: "http://localhost:1234" },
    { name: "server-2", url: "http://localhost:5678" },
  ],
  workspace: {
    enabled: true,
    shared: {
      root: "/shared/team",
      members: ["m1", "m2"],
    },
  },
};

const MINIMAL_DECLARATION = {
  persona: "Minimal persona",
};

// ── Helpers ──────────────────────────────────────────────────────────────────

function _deepEqual(a, b) {
  return JSON.stringify(a) === JSON.stringify(b);
}

// ── Tests ────────────────────────────────────────────────────────────────────

describe("validateContextSurfaceDeclaration", () => {
  it("accepts a valid declaration", () => {
    const result = validateContextSurfaceDeclaration(VALID_DECLARATION);
    assert.strictEqual(result.ok, true);
  });

  it("accepts a minimal declaration", () => {
    const result = validateContextSurfaceDeclaration(MINIMAL_DECLARATION);
    assert.strictEqual(result.ok, true);
  });

  it("rejects unknown fields", () => {
    const decl = { ...VALID_DECLARATION, unknownField: "value" };
    const result = validateContextSurfaceDeclaration(decl);
    assert.strictEqual(result.ok, false);
    assert.ok(result.errors.some((e) => e.code === "UNKNOWN_FIELD" && e.path === "unknownField"));
  });

  it("rejects invalid persona type", () => {
    const decl = { ...VALID_DECLARATION, persona: 123 };
    const result = validateContextSurfaceDeclaration(decl);
    assert.strictEqual(result.ok, false);
    assert.ok(result.errors.some((e) => e.code === "INVALID_TYPE" && e.path === "persona"));
  });

  it("rejects skills as non-array", () => {
    const decl = { ...VALID_DECLARATION, skills: "not-array" };
    const result = validateContextSurfaceDeclaration(decl);
    assert.strictEqual(result.ok, false);
    assert.ok(result.errors.some((e) => e.code === "INVALID_TYPE" && e.path === "skills"));
  });

  it("rejects skill without name", () => {
    const decl = { ...VALID_DECLARATION, skills: [{ source: "pack:a" }] };
    const result = validateContextSurfaceDeclaration(decl);
    assert.strictEqual(result.ok, false);
    assert.ok(result.errors.some((e) => e.code === "INVALID_TYPE" && e.path === "skills[0].name"));
  });

  it("rejects mcpServers as non-array", () => {
    const decl = { ...VALID_DECLARATION, mcpServers: "not-array" };
    const result = validateContextSurfaceDeclaration(decl);
    assert.strictEqual(result.ok, false);
    assert.ok(result.errors.some((e) => e.code === "INVALID_TYPE" && e.path === "mcpServers"));
  });

  it("rejects mcpServer without name", () => {
    const decl = { ...VALID_DECLARATION, mcpServers: [{ url: "http://x" }] };
    const result = validateContextSurfaceDeclaration(decl);
    assert.strictEqual(result.ok, false);
    assert.ok(result.errors.some((e) => e.code === "INVALID_TYPE" && e.path === "mcpServers[0].name"));
  });

  it("rejects workspace as non-object", () => {
    const decl = { ...VALID_DECLARATION, workspace: "not-object" };
    const result = validateContextSurfaceDeclaration(decl);
    assert.strictEqual(result.ok, false);
    assert.ok(result.errors.some((e) => e.code === "INVALID_TYPE" && e.path === "workspace"));
  });

  it("rejects workspace.enabled as non-boolean", () => {
    const decl = { ...VALID_DECLARATION, workspace: { enabled: "yes" } };
    const result = validateContextSurfaceDeclaration(decl);
    assert.strictEqual(result.ok, false);
    assert.ok(result.errors.some((e) => e.code === "INVALID_TYPE" && e.path === "workspace.enabled"));
  });

  it("rejects workspace.shared without root", () => {
    const decl = { ...VALID_DECLARATION, workspace: { shared: { members: ["m1"] } } };
    const result = validateContextSurfaceDeclaration(decl);
    assert.strictEqual(result.ok, false);
    assert.ok(result.errors.some((e) => e.code === "INVALID_TYPE" && e.path === "workspace.shared.root"));
  });

  it("rejects workspace.shared.members as non-array", () => {
    const decl = { ...VALID_DECLARATION, workspace: { shared: { root: "/x", members: "not-array" } } };
    const result = validateContextSurfaceDeclaration(decl);
    assert.strictEqual(result.ok, false);
    assert.ok(result.errors.some((e) => e.code === "INVALID_TYPE" && e.path === "workspace.shared.members"));
  });

  it("rejects invalid version", () => {
    const decl = { ...VALID_DECLARATION, version: 2 };
    const result = validateContextSurfaceDeclaration(decl);
    assert.strictEqual(result.ok, false);
    assert.ok(result.errors.some((e) => e.code === "INVALID_VALUE" && e.path === "version"));
  });

  it("rejects non-object declaration", () => {
    const result = validateContextSurfaceDeclaration("not-object");
    assert.strictEqual(result.ok, false);
    assert.ok(result.errors.some((e) => e.code === "NOT_OBJECT"));
  });

  it("rejects unknown fields inside workspace and workspace.shared", () => {
    const decl = {
      ...VALID_DECLARATION,
      workspace: {
        enabled: true,
        shared: { root: "/shared/team", members: ["m1"], mystery: 1 },
        extra: true,
      },
    };
    const result = validateContextSurfaceDeclaration(decl);
    assert.strictEqual(result.ok, false);
    assert.ok(result.errors.some((e) => e.path === "workspace.extra" && e.code === "UNKNOWN_FIELD"));
    assert.ok(result.errors.some((e) => e.path === "workspace.shared.mystery" && e.code === "UNKNOWN_FIELD"));
  });

  it("rejects invalid access and names the legal values (read, read-write)", () => {
    const decl = {
      ...VALID_DECLARATION,
      visibleFiles: [{ path: "/shared/ro", layer: "workspace", access: "admin", scope: "team" }],
    };
    const result = validateContextSurfaceDeclaration(decl);
    assert.strictEqual(result.ok, false);
    const err = result.errors.find((e) => e.path === "visibleFiles[0].access");
    assert.ok(err, "must point at visibleFiles[0].access");
    assert.strictEqual(err.code, "INVALID_VALUE");
    assert.match(err.message, /read, read-write/);
  });

  it("rejects invalid scope and layer on declared visibleFiles", () => {
    const decl = {
      ...VALID_DECLARATION,
      visibleFiles: [{ path: "/x", layer: "disk", access: "read", scope: "world" }],
    };
    const result = validateContextSurfaceDeclaration(decl);
    assert.strictEqual(result.ok, false);
    assert.ok(result.errors.some((e) => e.path === "visibleFiles[0].scope" && /team, private, agent/.test(e.message)));
    assert.ok(result.errors.some((e) => e.path === "visibleFiles[0].layer" && /context, workspace/.test(e.message)));
  });

  it("rejects unknown fields inside declared visibleFiles and sections", () => {
    const decl = {
      ...VALID_DECLARATION,
      sections: [{ kind: "skills", source: "x", mystery: 1 }],
      visibleFiles: [{ path: "/x", layer: "context", access: "read", scope: "agent", extra: true }],
    };
    const result = validateContextSurfaceDeclaration(decl);
    assert.strictEqual(result.ok, false);
    assert.ok(result.errors.some((e) => e.path === "sections[0].mystery" && e.code === "UNKNOWN_FIELD"));
    assert.ok(result.errors.some((e) => e.path === "visibleFiles[0].extra" && e.code === "UNKNOWN_FIELD"));
  });

  it("rejects declared visibleFiles entries missing layer/access/scope", () => {
    // A path alone is not a visible file: without layer/access/scope the
    // resolver echo would carry a 1-field entry the spec forbids.
    for (const missing of ["layer", "access", "scope"]) {
      const entry = { path: "/x", layer: "context", access: "read", scope: "agent" };
      delete entry[missing];
      const result = validateContextSurfaceDeclaration({ ...VALID_DECLARATION, visibleFiles: [entry] });
      assert.strictEqual(result.ok, false, `missing ${missing} must be rejected`);
      assert.ok(
        result.errors.some((e) => e.path === `visibleFiles[0].${missing}` && e.code === "INVALID_VALUE"),
        `must point at visibleFiles[0].${missing}`,
      );
    }
    const surface = resolveContextSurface({
      declaration: { ...VALID_DECLARATION, visibleFiles: [{ path: "/x" }] },
      harness: "claude-code",
      subject: { memberId: "m1", homeDir: "/home/user" },
    });
    for (const vf of surface.visibleFiles) {
      assert.ok(vf.layer && vf.access && vf.scope, `resolved visibleFiles entry missing fields: ${JSON.stringify(vf)}`);
    }
  });

  it("accepts a valid declared visibleFiles entry", () => {
    const decl = {
      ...VALID_DECLARATION,
      visibleFiles: [{ path: "/shared/ro", layer: "workspace", access: "read", scope: "team" }],
    };
    assert.strictEqual(validateContextSurfaceDeclaration(decl).ok, true);
    const surface = resolveContextSurface({ declaration: decl, harness: "claude-code", subject: { memberId: "m1", homeDir: "/home/user" } });
    const vf = surface.visibleFiles.find((f) => f.path === "/shared/ro");
    assert.deepStrictEqual(vf, { path: "/shared/ro", layer: "workspace", access: "read", scope: "team" });
  });
});

describe("resolveContextSurface", () => {
  it("returns deterministic output for same input", () => {
    const subject = { memberId: "m1", homeDir: "/home/user" };
    const r1 = resolveContextSurface({ declaration: VALID_DECLARATION, harness: "claude-code", subject });
    const r2 = resolveContextSurface({ declaration: VALID_DECLARATION, harness: "claude-code", subject });
    assert.strictEqual(JSON.stringify(r1), JSON.stringify(r2));
  });

  it("includes version and harness in output", () => {
    const subject = { memberId: "m1", homeDir: "/home/user" };
    const result = resolveContextSurface({ declaration: VALID_DECLARATION, harness: "claude-code", subject });
    assert.strictEqual(result.version, CONTEXT_SURFACE_VERSION);
    assert.strictEqual(result.harness, "claude-code");
  });

  it("produces sections with kind, source, status, target/reason", () => {
    const subject = { memberId: "m1", homeDir: "/home/user" };
    const result = resolveContextSurface({ declaration: VALID_DECLARATION, harness: "claude-code", subject });

    assert.ok(Array.isArray(result.sections));
    assert.ok(result.sections.length > 0);

    for (const s of result.sections) {
      assert.ok(SURFACE_SECTION_KINDS.includes(s.kind), `Unknown kind: ${s.kind}`);
      assert.ok(typeof s.source === "string" && s.source.length > 0, "section missing source");
      assert.ok(s.status === "landed" || s.status === "unmapped", `Invalid status: ${s.status}`);
      if (s.status === "landed") {
        assert.ok(typeof s.target === "string" && s.target.length > 0, "landed section missing target");
        assert.strictEqual(s.reason, undefined, "landed section should not have reason");
      } else {
        assert.ok(typeof s.reason === "string" && s.reason.length > 0, "unmapped section missing reason");
        assert.strictEqual(s.target, undefined, "unmapped section should not have target");
      }
    }
  });

  it("claude-code: instructions lands with target path", () => {
    const subject = { memberId: "m1", homeDir: "/home/user" };
    const result = resolveContextSurface({ declaration: VALID_DECLARATION, harness: "claude-code", subject });
    const inst = result.sections.find((s) => s.kind === "instructions");
    assert.ok(inst, "instructions section missing");
    assert.strictEqual(inst.status, "landed");
    assert.ok(inst.target.includes(".claude/CLAUDE.md") || inst.target.includes("CLAUDE.md"));
    // visibleFiles should include the landed instructions file
    const vf = result.visibleFiles.find((f) => f.layer === "context" && f.path.includes("CLAUDE.md"));
    assert.ok(vf, "visibleFiles missing landed instructions file");
    assert.strictEqual(vf.access, "read");
    assert.strictEqual(vf.scope, "agent");
  });

  it("claude-code: skills lands with skillsDir target", () => {
    const subject = { memberId: "m1", homeDir: "/home/user" };
    const result = resolveContextSurface({ declaration: VALID_DECLARATION, harness: "claude-code", subject });
    const skills = result.sections.find((s) => s.kind === "skills");
    assert.ok(skills, "skills section missing");
    assert.strictEqual(skills.status, "landed");
    assert.ok(skills.target.includes(".claude/skills"));
    const vf = result.visibleFiles.find((f) => f.layer === "context" && f.path.includes(".claude/skills"));
    assert.ok(vf, "visibleFiles missing landed skills dir");
    assert.strictEqual(vf.access, "read");
    assert.strictEqual(vf.scope, "agent");
  });

  it("claude-code: mcp always landed with session target", () => {
    const subject = { memberId: "m1", homeDir: "/home/user" };
    const result = resolveContextSurface({ declaration: VALID_DECLARATION, harness: "claude-code", subject });
    const mcp = result.sections.find((s) => s.kind === "mcp");
    assert.ok(mcp, "mcp section missing");
    assert.strictEqual(mcp.status, "landed");
    assert.strictEqual(mcp.target, "session:mcpServers");
  });

  it("doubao: instructions unmapped with reason", () => {
    const subject = { memberId: "m1", homeDir: "/home/user" };
    const result = resolveContextSurface({ declaration: VALID_DECLARATION, harness: "doubao", subject });
    const inst = result.sections.find((s) => s.kind === "instructions");
    assert.ok(inst, "instructions section missing");
    assert.strictEqual(inst.status, "unmapped");
    assert.ok(inst.reason && inst.reason.length > 0);
    assert.strictEqual(inst.target, undefined);
    // unmapped must NOT appear in visibleFiles layer=context
    const vf = result.visibleFiles.find((f) => f.layer === "context" && f.path.includes("CLAUDE.md"));
    assert.strictEqual(vf, undefined, "unmapped instructions must not appear in visibleFiles");
  });

  it("doubao: skills unmapped with reason", () => {
    const subject = { memberId: "m1", homeDir: "/home/user" };
    const result = resolveContextSurface({ declaration: VALID_DECLARATION, harness: "doubao", subject });
    const skills = result.sections.find((s) => s.kind === "skills");
    assert.ok(skills, "skills section missing");
    assert.strictEqual(skills.status, "unmapped");
    assert.ok(skills.reason && skills.reason.length > 0);
    assert.strictEqual(skills.target, undefined);
    // unmapped must NOT appear in visibleFiles layer=context
    const vf = result.visibleFiles.find((f) => f.layer === "context" && f.path.includes(".claude/skills"));
    assert.strictEqual(vf, undefined, "unmapped skills must not appear in visibleFiles");
  });

  it("doubao: mcp still landed (session-based)", () => {
    const subject = { memberId: "m1", homeDir: "/home/user" };
    const result = resolveContextSurface({ declaration: VALID_DECLARATION, harness: "doubao", subject });
    const mcp = result.sections.find((s) => s.kind === "mcp");
    assert.ok(mcp, "mcp section missing");
    assert.strictEqual(mcp.status, "landed");
    assert.strictEqual(mcp.target, "session:mcpServers");
  });

  it("unmapped array matches sections with status=unmapped", () => {
    const subject = { memberId: "m1", homeDir: "/home/user" };
    const result = resolveContextSurface({ declaration: VALID_DECLARATION, harness: "doubao", subject });

    const expectedUnmapped = result.sections
      .filter((s) => s.status === "unmapped")
      .map((s) => ({ kind: s.kind, reason: s.reason, source: s.source }));

    assert.strictEqual(JSON.stringify(result.unmapped), JSON.stringify(expectedUnmapped));
  });

  it("visibleFiles layer=context only includes landed items", () => {
    const subject = { memberId: "m1", homeDir: "/home/user" };
    const result = resolveContextSurface({ declaration: VALID_DECLARATION, harness: "doubao", subject });

    for (const vf of result.visibleFiles) {
      if (vf.layer === "context") {
        const matchingSection = result.sections.find((s) => s.target === vf.path);
        assert.ok(matchingSection, `visibleFiles entry ${vf.path} has no matching section`);
        assert.strictEqual(matchingSection.status, "landed", `visibleFiles context entry from unmapped section`);
      }
    }
  });

  it("private data dir (workspace.enabled) appears only for declaring agent", () => {
    const subject1 = { memberId: "m1", homeDir: "/home/user1" };
    const subject2 = { memberId: "m2", homeDir: "/home/user2" };

    const r1 = resolveContextSurface({ declaration: VALID_DECLARATION, harness: "claude-code", subject: subject1 });
    const r2 = resolveContextSurface({ declaration: VALID_DECLARATION, harness: "claude-code", subject: subject2 });

    const vf1 = r1.visibleFiles.find((f) => f.layer === "workspace" && f.scope === "private");
    const vf2 = r2.visibleFiles.find((f) => f.layer === "workspace" && f.scope === "private");

    assert.ok(vf1, "agent1 should have private data dir");
    assert.strictEqual(vf1.path, `${subject1.homeDir}/data`);
    assert.strictEqual(vf1.access, "read-write");
    assert.strictEqual(vf1.scope, "private");

    assert.ok(vf2, "agent2 should have private data dir");
    assert.strictEqual(vf2.path, `${subject2.homeDir}/data`);
  });

  it("private data dir absent when workspace.enabled is false", () => {
    const decl = { ...VALID_DECLARATION, workspace: { enabled: false } };
    const subject = { memberId: "m1", homeDir: "/home/user" };
    const result = resolveContextSurface({ declaration: decl, harness: "claude-code", subject });
    const vf = result.visibleFiles.find((f) => f.layer === "workspace" && f.scope === "private");
    assert.strictEqual(vf, undefined, "private data dir must not appear when workspace.enabled is false");
  });

  it("shared root appears only for members in members list", () => {
    const memberSubject = { memberId: "m1", homeDir: "/home/user" };
    const nonMemberSubject = { memberId: "m3", homeDir: "/home/user" };

    const rMember = resolveContextSurface({ declaration: VALID_DECLARATION, harness: "claude-code", subject: memberSubject });
    const rNonMember = resolveContextSurface({ declaration: VALID_DECLARATION, harness: "claude-code", subject: nonMemberSubject });

    const vfMember = rMember.visibleFiles.find((f) => f.layer === "workspace" && f.scope === "team");
    const vfNonMember = rNonMember.visibleFiles.find((f) => f.layer === "workspace" && f.scope === "team");

    assert.ok(vfMember, "member should see shared root");
    assert.strictEqual(vfMember.path, "/shared/team");
    assert.strictEqual(vfMember.access, "read-write");
    assert.strictEqual(vfMember.scope, "team");

    assert.strictEqual(vfNonMember, undefined, "non-member must not see shared root");
  });

  it("shared root absent when members array is empty or missing", () => {
    const declNoMembers = {
      ...VALID_DECLARATION,
      workspace: { enabled: true, shared: { root: "/shared/team", members: [] } },
    };
    const subject = { memberId: "m1", homeDir: "/home/user" };
    const result = resolveContextSurface({ declaration: declNoMembers, harness: "claude-code", subject });
    const vf = result.visibleFiles.find((f) => f.layer === "workspace" && f.scope === "team");
    assert.strictEqual(vf, undefined, "empty members list should not expose shared root");
  });

  it("throws on unknown harness", () => {
    const subject = { memberId: "m1", homeDir: "/home/user" };
    assert.throws(() => {
      resolveContextSurface({ declaration: VALID_DECLARATION, harness: "unknown-harness", subject });
    }, /Unknown harness/);
  });

  it("visibleFiles entries have required fields: path, layer, access, scope", () => {
    const subject = { memberId: "m1", homeDir: "/home/user" };
    const result = resolveContextSurface({ declaration: VALID_DECLARATION, harness: "claude-code", subject });

    for (const vf of result.visibleFiles) {
      assert.ok(typeof vf.path === "string" && vf.path.length > 0, "visibleFiles entry missing path");
      assert.ok(SURFACE_LAYERS.includes(vf.layer), `Invalid layer: ${vf.layer}`);
      assert.ok(SURFACE_ACCESS.includes(vf.access), `Invalid access: ${vf.access}`);
      assert.ok(SURFACE_SCOPES.includes(vf.scope), `Invalid scope: ${vf.scope}`);
    }
  });
});

describe("issueContextSurfaceReceipt", () => {
  it("adds surfaceId and generatedAt to surface", () => {
    const subject = { memberId: "m1", homeDir: "/home/user" };
    const surface = resolveContextSurface({ declaration: VALID_DECLARATION, harness: "claude-code", subject });
    const receipt = issueContextSurfaceReceipt(surface, { now: "2026-12-19T00:00:00.000Z" });

    assert.ok(typeof receipt.surfaceId === "string" && receipt.surfaceId.length === 16);
    assert.strictEqual(receipt.generatedAt, "2026-12-19T00:00:00.000Z");
    // surfaceId is deterministic for same surface
    const receipt2 = issueContextSurfaceReceipt(surface, { now: "2026-12-19T00:00:00.000Z" });
    assert.strictEqual(receipt.surfaceId, receipt2.surfaceId);
  });

  it("surfaceId hashes the content: key order irrelevant, nested differences split", () => {
    const subject = { memberId: "m1", homeDir: "/home/user" };
    const surface = resolveContextSurface({ declaration: VALID_DECLARATION, harness: "claude-code", subject });
    const receipt = issueContextSurfaceReceipt(surface, { now: "2026-12-19T00:00:00.000Z" });
    assert.match(receipt.surfaceId, /^[0-9a-f]{16}$/);

    // Key order does not change the id (canonical serialization)
    const reordered = {};
    for (const k of Object.keys(surface).reverse()) reordered[k] = surface[k];
    assert.strictEqual(issueContextSurfaceReceipt(reordered).surfaceId, receipt.surfaceId);

    // A nested-only change must change the id — same keys, same array lengths
    const twin = JSON.parse(JSON.stringify(surface));
    twin.sections[0].source = `${twin.sections[0].source}--different`;
    assert.notStrictEqual(issueContextSurfaceReceipt(twin).surfaceId, receipt.surfaceId, "nested content must reach the hash");
  });

  it("preserves all surface fields", () => {
    const subject = { memberId: "m1", homeDir: "/home/user" };
    const surface = resolveContextSurface({ declaration: VALID_DECLARATION, harness: "claude-code", subject });
    const receipt = issueContextSurfaceReceipt(surface);

    assert.strictEqual(receipt.version, surface.version);
    assert.strictEqual(receipt.harness, surface.harness);
    assert.deepStrictEqual(receipt.sections, surface.sections);
    assert.deepStrictEqual(receipt.visibleFiles, surface.visibleFiles);
    assert.deepStrictEqual(receipt.unmapped, surface.unmapped);
  });

  it("carries counts, with null for faces it cannot read", () => {
    const subject = { memberId: "m1", homeDir: "/home/user" };
    const surface = resolveContextSurface({ declaration: VALID_DECLARATION, harness: "claude-code", subject });
    const receipt = issueContextSurfaceReceipt(surface);
    assert.ok(receipt.counts && typeof receipt.counts === "object");
    assert.strictEqual(receipt.counts.servers, null);

    const withCounts = issueContextSurfaceReceipt(surface, {
      counts: contextSurfaceCounts(surface, { serverNames: ["a"], skillRoots: 2 }),
    });
    assert.strictEqual(withCounts.counts.servers, 1);
    assert.strictEqual(withCounts.counts.skillRoots, 2);
    assert.strictEqual(withCounts.counts.skillBytes, null);
  });
});

describe("contextSurfaceCounts", () => {
  it("reuses summarizeInjectionSurface", () => {
    const subject = { memberId: "m1", homeDir: "/home/user" };
    const surface = resolveContextSurface({ declaration: VALID_DECLARATION, harness: "claude-code", subject });

    // Provide serverNames from declaration.mcpServers
    const counts = contextSurfaceCounts(surface, {
      serverNames: VALID_DECLARATION.mcpServers.map((s) => s.name),
      skillRoots: 2, // from skills array
      skillBytes: 1024,
    });

    const expected = summarizeInjectionSurface({
      serverNames: VALID_DECLARATION.mcpServers.map((s) => s.name),
      skillRoots: 2,
      skillBytes: 1024,
    });

    assert.deepStrictEqual(counts, expected);
  });

  it("returns null for missing faces (not 0)", () => {
    const subject = { memberId: "m1", homeDir: "/home/user" };
    const surface = resolveContextSurface({ declaration: MINIMAL_DECLARATION, harness: "claude-code", subject });

    const counts = contextSurfaceCounts(surface, {});
    assert.strictEqual(counts.servers, null);
    assert.strictEqual(counts.skillRoots, null);
    assert.strictEqual(counts.skillBytes, null);

    const partial = contextSurfaceCounts(surface, { serverNames: ["a", "b"] });
    assert.strictEqual(partial.servers, 2);
    assert.strictEqual(partial.skillRoots, null);
    assert.strictEqual(partial.skillBytes, null);
  });

  it("counts the faces the surface already landed, without re-deriving the declaration", () => {
    const subject = { memberId: "m1", homeDir: "/home/user" };
    const surface = resolveContextSurface({ declaration: VALID_DECLARATION, harness: "claude-code", subject });

    // Two declared MCP servers; two declared skills that share one landing dir → one root.
    const derived = contextSurfaceCounts(surface);
    assert.strictEqual(derived.servers, 2);
    assert.strictEqual(derived.skillRoots, 1);
    assert.strictEqual(derived.skillBytes, null);

    // A surface that landed no mcp/skills face must stay null, not 0.
    const bare = resolveContextSurface({ declaration: MINIMAL_DECLARATION, harness: "doubao", subject });
    const bareCounts = contextSurfaceCounts(bare);
    assert.strictEqual(bareCounts.servers, null);
    assert.strictEqual(bareCounts.skillRoots, null);
  });
});

describe("writeContextSurfaceReceipt / readContextSurfaceReceipt", () => {
  let testDir;

  before(() => {
    testDir = mkdtempSync(join(tmpdir(), "context-surface-test-"));
  });

  after(() => {
    rmSync(testDir, { recursive: true, force: true });
  });

  it("writes and reads back receipt", () => {
    const subject = { memberId: "m1", homeDir: "/home/user" };
    const surface = resolveContextSurface({ declaration: VALID_DECLARATION, harness: "claude-code", subject });
    const receipt = issueContextSurfaceReceipt(surface, { now: "2026-12-19T00:00:00.000Z" });

    writeContextSurfaceReceipt(testDir, receipt);
    const receiptFile = resolve(testDir, RECEIPT_FILE);
    assert.ok(existsSync(receiptFile));

    const readBack = readContextSurfaceReceipt(testDir);
    assert.ok(readBack);
    assert.strictEqual(readBack.surfaceId, receipt.surfaceId);
    assert.strictEqual(readBack.generatedAt, receipt.generatedAt);
    // JSON omits undefined properties, so landed sections won't have 'reason' in read-back
    // Compare sections without checking for 'reason' on landed items
    const normalizeSections = (sections) =>
      sections.map((s) => (s.status === "landed" ? { ...s, reason: undefined } : s));
    assert.deepStrictEqual(normalizeSections(readBack.sections), normalizeSections(receipt.sections));
    assert.deepStrictEqual(readBack.visibleFiles, receipt.visibleFiles);
    assert.deepStrictEqual(readBack.unmapped, receipt.unmapped);
  });

  it("returns null for non-existent workspace", () => {
    const nonExistent = join(tmpdir(), "does-not-exist-" + Date.now());
    const result = readContextSurfaceReceipt(nonExistent);
    assert.strictEqual(result, null);
  });

  it("receipt file is hidden (starts with .)", () => {
    const subject = { memberId: "m1", homeDir: "/home/user" };
    const surface = resolveContextSurface({ declaration: VALID_DECLARATION, harness: "claude-code", subject });
    const receipt = issueContextSurfaceReceipt(surface);

    writeContextSurfaceReceipt(testDir, receipt);
    const _receiptFile = resolve(testDir, RECEIPT_FILE);
    assert.ok(RECEIPT_FILE.startsWith("."));
  });

  it("not included in .facet-skills.json accounting", () => {
    // This test verifies the receipt file name doesn't collide with .facet-skills.json
    assert.notStrictEqual(RECEIPT_FILE, ".facet-skills.json");
  });
});

describe("Constants exported", () => {
  it("SURFACE_SECTION_KINDS includes expected kinds", () => {
    assert.deepStrictEqual(SURFACE_SECTION_KINDS, ["instructions", "skills", "mcp", "memory", "knowledge"]);
  });

  it("SURFACE_ACCESS includes read and read-write", () => {
    assert.deepStrictEqual(SURFACE_ACCESS, ["read", "read-write"]);
  });

  it("SURFACE_SCOPES includes team, private, agent", () => {
    assert.deepStrictEqual(SURFACE_SCOPES, ["team", "private", "agent"]);
  });

  it("SURFACE_LAYERS includes context and workspace", () => {
    assert.deepStrictEqual(SURFACE_LAYERS, ["context", "workspace"]);
  });
});