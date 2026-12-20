// ── satellite-roots.test.mjs (openspec: satellite-repo-dispatch, task 1.1) ──
//
// Pure-fn tests for lib/satellite-roots.js. Everything runs on an in-memory
// fake fs (no disk fixtures): whitelisted valid repos are listed, missing /
// non-git / no-openspec roots are named-skipped (negative cases), and
// malformed maintenance-roots content never throws.
//
// Run: node --test lib/satellite-roots.test.mjs

import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";

import {
  DEFAULT_SATELLITE_WHITELIST,
  SKIP_REASONS,
  parseMaintenanceRoots,
  satelliteRoots,
} from "./satellite-roots.js";

const WORKSPACE = "/ws";
const HOME = "/home/tester";

/** Build an injected fs from a list of existing paths. */
function makeFs(existing = [], { readFileSync } = {}) {
  const set = new Set(existing.map((p) => path.resolve(p)));
  return {
    existsSync: (p) => set.has(path.resolve(p)),
    realpathSync: (p) => {
      if (!set.has(path.resolve(p))) throw new Error(`ENOENT: ${p}`);
      return path.resolve(p);
    },
    readFileSync: readFileSync ?? (() => {
      throw new Error("ENOENT");
    }),
  };
}

/** A valid satellite repo: directory + .git marker (dir or worktree file) + openspec/. */
function repoPaths(root, { git = true, openspec = true } = {}) {
  const abs = path.resolve(root);
  const out = [abs];
  if (git) out.push(path.join(abs, ".git"));
  if (openspec) out.push(path.join(abs, "openspec"));
  return out;
}

function reasonOf(result, name) {
  const hit = result.skipped.find((s) => s.name === name);
  return hit ? hit.reason : null;
}

test("default whitelist names the two engine repos and is frozen", () => {
  assert.deepEqual([...DEFAULT_SATELLITE_WHITELIST], ["fd-memory", "fd-knowledge"]);
  assert.equal(Object.isFrozen(DEFAULT_SATELLITE_WHITELIST), true);
});

test("whitelisted valid repos are listed; missing / non-git / no-openspec are named-skipped", () => {
  const fs = makeFs([
    ...repoPaths(path.join(WORKSPACE, "fd-memory")),
    ...repoPaths(path.join(WORKSPACE, "fd-knowledge"), { git: false, openspec: true }), // non-git
    ...repoPaths(path.join(WORKSPACE, "fd-nogit"), { git: false }),
    ...repoPaths(path.join(WORKSPACE, "fd-noopenspec"), { openspec: false }),
    // fd-ghost does not exist at all
  ]);

  const result = satelliteRoots({
    workspaceRoot: WORKSPACE,
    homeDir: HOME,
    rootsText: "",
    whitelist: ["fd-memory", "fd-ghost", "fd-nogit", "fd-noopenspec"],
    fs,
  });

  assert.equal(result.degraded, false);
  assert.deepEqual(
    result.roots.map((r) => r.name),
    ["fd-memory"],
    "only existing git repo with openspec is listed",
  );
  assert.equal(result.roots[0].path, path.join(WORKSPACE, "fd-memory"));
  assert.equal(result.roots[0].source, "whitelist");

  assert.equal(reasonOf(result, "fd-ghost"), SKIP_REASONS.missing);
  assert.equal(reasonOf(result, "fd-nogit"), SKIP_REASONS.notGit);
  assert.equal(reasonOf(result, "fd-noopenspec"), SKIP_REASONS.noOpenspec);

  const listedNames = result.roots.map((r) => r.name);
  assert.equal(listedNames.includes("fd-ghost"), false);
  assert.equal(listedNames.includes("fd-nogit"), false);
  assert.equal(listedNames.includes("fd-noopenspec"), false);
});

test("default whitelist resolves fd-memory and fd-knowledge under workspaceRoot", () => {
  const fs = makeFs([
    ...repoPaths(path.join(WORKSPACE, "fd-memory")),
    ...repoPaths(path.join(WORKSPACE, "fd-knowledge")),
  ]);

  const result = satelliteRoots({ workspaceRoot: WORKSPACE, homeDir: HOME, rootsText: "", fs });

  assert.deepEqual(
    result.roots.map((r) => r.name),
    ["fd-memory", "fd-knowledge"],
  );
  assert.equal(result.skipped.length, 0);
});

test("maintenance-roots satellite entries with openspec are added; others named-skipped", () => {
  const fs = makeFs([
    ...repoPaths(path.join(HOME, "sat", "engine-a")),
    ...repoPaths(path.join(HOME, "sat", "no-openspec"), { openspec: false }),
    path.resolve(path.join(HOME, "not-a-repo")), // exists, no .git
    // ~/sat/ghost missing
  ]);

  const rootsText = [
    "# maintenance scope",
    `root ${path.join(HOME, "finddata")}`,
    "satellite ~/sat/engine-a",
    "satellite ~/sat/ghost",
    "satellite ~/not-a-repo",
    "satellite ~/sat/no-openspec",
    "snapshot ~/snap",
    "ignore ~/Library # system dir",
  ].join("\n");

  const result = satelliteRoots({
    workspaceRoot: WORKSPACE,
    homeDir: HOME,
    rootsText,
    whitelist: [],
    fs,
  });

  assert.equal(result.degraded, false);
  assert.deepEqual(
    result.roots.map((r) => ({ name: r.name, path: r.path, source: r.source })),
    [{
      name: "engine-a",
      path: path.resolve(path.join(HOME, "sat", "engine-a")),
      source: "maintenance-roots",
    }],
  );

  assert.equal(reasonOf(result, "ghost"), SKIP_REASONS.missing);
  assert.equal(reasonOf(result, "not-a-repo"), SKIP_REASONS.notGit);
  assert.equal(reasonOf(result, "no-openspec"), SKIP_REASONS.noOpenspec);

  // non-satellite lines (root/snapshot/ignore) are never candidates
  const skippedNames = result.skipped.map((s) => s.name);
  assert.equal(skippedNames.includes("snap"), false);
  assert.equal(skippedNames.includes("Library"), false);
});

test("duplicate repo across whitelist and maintenance-roots is listed once (whitelist wins)", () => {
  const repo = path.join(WORKSPACE, "fd-memory");
  const fs = makeFs(repoPaths(repo));

  const result = satelliteRoots({
    workspaceRoot: WORKSPACE,
    homeDir: HOME,
    rootsText: `satellite ${repo}`,
    whitelist: ["fd-memory"],
    fs,
  });

  assert.deepEqual(result.roots.map((r) => r.name), ["fd-memory"]);
  assert.equal(result.roots[0].source, "whitelist");
  assert.equal(result.skipped.length, 0);
});

test("worktree-style .git file counts as a git repo", () => {
  const repo = path.join(HOME, "wt-repo");
  // .git is a file in a worktree, but existence of the marker is all we check
  const fs = makeFs([...repoPaths(repo)]);

  const result = satelliteRoots({
    workspaceRoot: WORKSPACE,
    homeDir: HOME,
    rootsText: `satellite ${repo}`,
    whitelist: [],
    fs,
  });

  assert.deepEqual(result.roots.map((r) => r.name), ["wt-repo"]);
});

test("malformed maintenance-roots input never throws and is reported by line", () => {
  const parsed = parseMaintenanceRoots([
    "",
    "# comment only",
    "satellite",              // missing path
    "bogus ~/x",              // unknown type
    "satellite ~/ok # note",  // valid
    "satellite ~/a ~/b",      // extra token ignored (real file has a run-together line)
  ].join("\n"));

  assert.deepEqual(parsed.entries, [
    { type: "satellite", path: "~/ok", line: 5 },
    { type: "satellite", path: "~/a", line: 6 },
  ]);
  assert.deepEqual(
    parsed.malformed.map((m) => ({ line: m.line, reason: m.reason })),
    [
      { line: 3, reason: "missing-path" },
      { line: 4, reason: "unknown-type" },
    ],
  );

  // satelliteRoots never throws on malformed content and records named skips
  const fs = makeFs(repoPaths(path.join(HOME, "ok")));
  const result = satelliteRoots({
    workspaceRoot: WORKSPACE,
    homeDir: HOME,
    rootsText: "satellite\nbogus ~/x\nsatellite ~/ok\n",
    whitelist: [],
    fs,
  });
  assert.deepEqual(result.roots.map((r) => r.name), ["ok"]);
  const malformedSkips = result.skipped.filter((s) => s.reason === SKIP_REASONS.malformedLine);
  assert.deepEqual(
    malformedSkips.map((s) => ({ line: s.line, detail: s.detail })),
    [
      { line: 1, detail: "missing-path: satellite" },
      { line: 2, detail: "unknown-type: bogus ~/x" },
    ],
  );
});

test("non-string / null inputs do not crash (negative cases)", () => {
  assert.deepEqual(parseMaintenanceRoots(null), { entries: [], malformed: [] });
  assert.deepEqual(parseMaintenanceRoots(42), { entries: [], malformed: [] });
  assert.deepEqual(parseMaintenanceRoots(undefined), { entries: [], malformed: [] });

  const fs = makeFs([]);
  for (const bad of [null, undefined, "not-an-object", 42]) {
    assert.doesNotThrow(() => satelliteRoots(bad));
  }

  const result = satelliteRoots({
    workspaceRoot: WORKSPACE,
    homeDir: HOME,
    rootsText: 42, // malformed input: treated as no roots text → degraded
    whitelist: "not-an-array",
    fs,
  });
  assert.equal(result.degraded, true);
  assert.ok(result.note && result.note.includes("降级"));
  assert.ok(result.skipped.some((s) => s.reason === SKIP_REASONS.rootsFileUnreadable));
  // whitelist stays usable (falls back to default), missing repos named-skipped
  assert.equal(reasonOf(result, "fd-memory"), SKIP_REASONS.missing);
});

test("unreadable roots file degrades to whitelist with a named skip row", () => {
  const fs = makeFs(repoPaths(path.join(WORKSPACE, "fd-memory")), {
    readFileSync: () => { throw new Error("EACCES: permission denied"); },
  });

  const result = satelliteRoots({
    workspaceRoot: WORKSPACE,
    homeDir: HOME,
    rootsPath: "/missing/maintenance-roots.txt",
    whitelist: ["fd-memory"],
    fs,
  });

  assert.equal(result.degraded, true);
  assert.ok(result.note && result.note.includes("/missing/maintenance-roots.txt"));
  assert.deepEqual(result.roots.map((r) => r.name), ["fd-memory"]);
  const rootSkip = result.skipped.find((s) => s.reason === SKIP_REASONS.rootsFileUnreadable);
  assert.ok(rootSkip, "roots file skip must be named");
  assert.equal(rootSkip.path, "/missing/maintenance-roots.txt");
  assert.match(rootSkip.detail, /EACCES/);
});

test("rootsPath is read through injected fs when rootsText is absent", () => {
  const repo = path.join(HOME, "sat", "engine-b");
  const fs = makeFs(repoPaths(repo), {
    readFileSync: (p) => {
      assert.equal(p, "/etc/roots.txt");
      return `satellite ${repo}\n`;
    },
  });

  const result = satelliteRoots({
    workspaceRoot: WORKSPACE,
    homeDir: HOME,
    rootsPath: "/etc/roots.txt",
    whitelist: [],
    fs,
  });

  assert.equal(result.degraded, false);
  assert.deepEqual(result.roots.map((r) => r.name), ["engine-b"]);
});
