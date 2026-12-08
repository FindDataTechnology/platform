#!/usr/bin/env node
// ── ACP workspace materializer: full skill package trees ────────────────────
//
// openspec: acp-skill-package-trees 1.1 / 2.2. The ACP half of the pack
// materializer used to write ONLY SKILL.md, so a packaged skill that ships
// scripts/ (or reference/) arrived in the harness workspace as a body telling
// the agent to run a file that was never written. `skillContents` now accepts
// both shapes — the legacy body string AND `{ body, files?, frontmatter? }` —
// and the tree lands through the SAME writer the dsh home uses
// (skill-materialize.writeSkillTree), so both serving planes produce the same
// bytes.
//
// Pinned here: the tree lands, the legacy string stays byte-identical and
// writes no extra files, the auxiliary sweep reconciles stale files away, an
// object with no body fails loud, and the platform-ownership manifest keeps
// agent-authored skills out of the delete set.
//
//   node --test scripts/test-compose-acp-skill-tree.mjs

import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

import { materializeAcpWorkspace } from "../agent-runner/compose-acp.js";

const tmpRoot = mkdtempSync(path.join(tmpdir(), "acp-skill-tree-"));
test.after(() => rmSync(tmpRoot, { recursive: true, force: true }));
const quiet = { log() {}, warn() {}, error() {} };

function entryFor(skills) {
  return {
    path: "/packs/p1/a1",
    name: "Tree Agent",
    metadata: { packId: "p1", agentId: "a1", persona: "你是树代理。", skills, workspace: { enabled: false } },
  };
}

function materialize(root, skillContents, skills) {
  return materializeAcpWorkspace({
    homeRoot: root,
    agentKey: "packs-p1-a1",
    entry: entryFor(skills),
    skillContents,
    harnessName: "acp-claude-code",
    log: quiet,
  });
}

function skillDirOf(spec, name) {
  return path.join(spec.workspace, ".claude", "skills", name);
}

// ── 1.1 the packaged shape lands SKILL.md + the auxiliary tree ───────────────

test("2.2 a packaged skill lands its whole tree, not just SKILL.md", () => {
  const root = mkdtempSync(path.join(tmpRoot, "tree-"));
  const spec = materialize(
    root,
    {
      "sk/x": {
        body: "# X\n",
        files: { "scripts/run.py": "print(1)\n" },
        frontmatter: { name: "x", description: "d" },
      },
    },
    ["sk/x"],
  );
  const dir = skillDirOf(spec, "x");
  const py = path.join(dir, "scripts", "run.py");
  assert.ok(existsSync(py), "the package's scripts/run.py must land beside SKILL.md");
  assert.equal(readFileSync(py, "utf8"), "print(1)\n");
  // The workspace is read by a harness child that may run under another uid;
  // 0600 here is the EACCES-on-its-own-skills brick ensureHomeOwnership exists
  // for. Both files stay group/other-readable, as writeFileSync produced before.
  assert.equal(statSync(path.join(dir, "SKILL.md")).mode & 0o777, 0o644, "SKILL.md is readable to the harness child");
  assert.equal(statSync(py).mode & 0o777, 0o644, "auxiliary files are readable to the harness child");
  assert.equal(
    readFileSync(path.join(dir, "SKILL.md"), "utf8"),
    // renderSkillMd's shape: frontmatter, blank line, body, terminal newline —
    // the body already ended in one, so the rendered doc ends in two. These are
    // the SAME bytes the dsh materializer writes for a row with this body.
    "---\nname: x\ndescription: d\n---\n\n# X\n\n",
    "the captured frontmatter is re-emitted with the manifest name/description",
  );
  assert.deepEqual(JSON.parse(readFileSync(path.join(spec.workspace, ".claude", "skills", ".facet-skills.json"), "utf8")), ["x"]);
});

// ── 2. the legacy string shape stays byte-identical ─────────────────────────

test("2.2 a legacy body string still writes only SKILL.md, byte-identical", () => {
  const root = mkdtempSync(path.join(tmpRoot, "legacy-"));
  const body = "---\nname: y\n---\n\n# Y\nstep";
  const spec = materialize(root, { "sk/y": body }, ["sk/y"]);
  const dir = skillDirOf(spec, "y");
  assert.equal(readFileSync(path.join(dir, "SKILL.md"), "utf8"), body, "no frontmatter is synthesized over an authored body");
  assert.deepEqual(readdirSync(dir), ["SKILL.md"], "no auxiliary files are invented for a body-only skill");
});

// ── 3. re-materialize reconciles the auxiliary set ──────────────────────────

test("2.2 re-materialization reconciles stale auxiliary files away", () => {
  const root = mkdtempSync(path.join(tmpRoot, "reconcile-"));
  const v1 = { "sk/x": { body: "# V1\n", files: { "scripts/a.py": "a1", "scripts/b.py": "b1" } } };
  const dir = skillDirOf(materialize(root, v1, ["sk/x"]), "x");
  assert.ok(existsSync(path.join(dir, "scripts", "b.py")));
  // The upgraded package dropped b.py and rewrote a.py.
  const v2 = { "sk/x": { body: "# V2\n", files: { "scripts/a.py": "a2" } } };
  materialize(root, v2, ["sk/x"]);
  assert.equal(readFileSync(path.join(dir, "scripts", "a.py"), "utf8"), "a2");
  assert.ok(!existsSync(path.join(dir, "scripts", "b.py")), "a file the new package dropped must not linger");
  assert.equal(readFileSync(path.join(dir, "SKILL.md"), "utf8"), "# V2\n");
});

// ── 4. fail loud on a malformed tree value ──────────────────────────────────

test("2.2 an object body that is missing fails the composition loudly", () => {
  const root = mkdtempSync(path.join(tmpRoot, "missing-"));
  assert.throws(
    () => materialize(root, { "sk/z": { files: { "scripts/run.py": "print(2)" } } }, ["sk/z"]),
    /skill content unavailable for sk\/z/,
    "the refusal names the skill path, exactly as the legacy string check did",
  );
});

// ── 5. ownership discipline is untouched ────────────────────────────────────

test("2.1 only platform-owned dirs are replaced; agent-authored skills survive", () => {
  const root = mkdtempSync(path.join(tmpRoot, "owned-"));
  const spec = materialize(root, { "sk/x": { body: "# X", files: { "scripts/run.py": "print(1)" } } }, ["sk/x"]);
  const ownDir = path.join(spec.workspace, ".claude", "skills", "my-own");
  mkdirSync(ownDir, { recursive: true });
  writeFileSync(path.join(ownDir, "SKILL.md"), "# mine");
  materialize(root, { "sk/x": { body: "# X2", files: { "scripts/run.py": "print(2)" } } }, ["sk/x"]);
  assert.equal(readFileSync(path.join(ownDir, "SKILL.md"), "utf8"), "# mine", "an agent-authored skill is not platform-owned");
  assert.equal(readFileSync(path.join(skillDirOf(spec, "x"), "scripts", "run.py"), "utf8"), "print(2)", "the platform dir was replaced whole");
  assert.deepEqual(
    JSON.parse(readFileSync(path.join(spec.workspace, ".claude", "skills", ".facet-skills.json"), "utf8")),
    ["x"],
    "the manifest records only what the platform wrote",
  );
});
