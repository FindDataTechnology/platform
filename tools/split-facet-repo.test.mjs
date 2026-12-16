// Tests for tools/split-facet-repo.mjs (openspec: facet-own-repo, task 1.3).
//
// NOTE (lane gap, reported to dispatcher): `tools/` is not in
// scripts/unit-shard.mjs UNIT_DIRS, so scripts/test-unit-shard-coverage.mjs
// will flag this file as a stray until that one-line entry lands. The entry is
// outside card 1.3's whitelist; the card's own acceptance is this file's run.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { mirrorTree, selectMirrorPaths, trackedFiles } from "./split-facet-repo.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const TOOL = path.join(REPO, "tools", "split-facet-repo.mjs");
const fixtures = (tracked) => tracked.map((rel) => [rel, `// fixture ${rel}\n`]);

function makeSource(files) {
  const dir = mkdtempSync(path.join(tmpdir(), "split-facet-src-"));
  for (const [rel, body] of files) {
    mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    writeFileSync(path.join(dir, rel), body);
  }
  return dir;
}

function runCli(args) {
  const out = execFileSync("node", [TOOL, ...args], { encoding: "utf8" });
  return JSON.parse(out);
}

test("scope: facet/**, packages/facet-*/**, facet-image.yml — and nothing paas-face", () => {
  const tracked = [
    "facet/index.js",
    "facet/web/src/app.tsx",
    "packages/facet-runtime/package.json",
    "packages/facet-components/schemas/x.json",
    ".github/workflows/facet-image.yml",
    // paas face planted as a negative fixture — each must fall out of scope:
    "server/index.js",
    "gateway/market/index.js",
    "packages/chat-kit/package.json",
    "db.js",
    ".github/workflows/image.yml",
    "facet2/not-facet.js",
  ];
  assert.deepEqual(selectMirrorPaths(tracked), [
    ".github/workflows/facet-image.yml",
    "facet/index.js",
    "facet/web/src/app.tsx",
    "packages/facet-components/schemas/x.json",
    "packages/facet-runtime/package.json",
  ]);
});

test("real tree: export list carries the facet face and no server/ or gateway/ prefix", () => {
  const paths = selectMirrorPaths(trackedFiles(REPO));
  for (const must of ["facet/index.js", "packages/facet-runtime/package.json", ".github/workflows/facet-image.yml"]) {
    assert.ok(paths.includes(must), `${must} must be mirrored`);
  }
  assert.ok(paths.length > 100, `mirror list looks truncated: ${paths.length}`);
  for (const p of paths) {
    assert.ok(!p.startsWith("server/") && !p.startsWith("gateway/"), `paas face leaked: ${p}`);
  }
});

test("mirror is idempotent: second run over the same source writes zero files", () => {
  const files = fixtures([
    "facet/index.js",
    "packages/facet-runtime/src/runtime.js",
    ".github/workflows/facet-image.yml",
    "server/index.js",
  ]);
  const src = makeSource(files);
  const dst = mkdtempSync(path.join(tmpdir(), "split-facet-dst-"));
  try {
    const first = mirrorTree({ sourceRoot: src, targetRoot: dst, tracked: files.map(([rel]) => rel) });
    assert.equal(first.written.length, 3);
    assert.equal(first.unchanged.length, 0);
    assert.equal(readFileSync(path.join(dst, "facet/index.js"), "utf8"), "// fixture facet/index.js\n");
    assert.ok(!existsSync(path.join(dst, "server")), "server/ must never be written");

    const second = mirrorTree({ sourceRoot: src, targetRoot: dst, tracked: files.map(([rel]) => rel) });
    assert.equal(second.written.length, 0, `expected zero writes, got ${second.written.join(", ")}`);
    assert.equal(second.unchanged.length, 3);
  } finally {
    rmSync(src, { recursive: true, force: true });
    rmSync(dst, { recursive: true, force: true });
  }
});

test("--dry-run plans the same work and touches no disk", () => {
  const files = fixtures(["facet/index.js"]);
  const src = makeSource(files);
  const dst = path.join(mkdtempSync(path.join(tmpdir(), "split-facet-dry-")), "new-target");
  try {
    const result = mirrorTree({ sourceRoot: src, targetRoot: dst, tracked: ["facet/index.js"], dryRun: true });
    assert.deepEqual(result.written, ["facet/index.js"]);
    assert.ok(!existsSync(dst), "dry run must not create the target directory");
  } finally {
    rmSync(src, { recursive: true, force: true });
    rmSync(path.dirname(dst), { recursive: true, force: true });
  }
});

test("CLI end-to-end on the real tree: --dry-run writes nothing, then two real runs are 0-diff", () => {
  const root = mkdtempSync(path.join(tmpdir(), "split-facet-cli-"));
  const dst = path.join(root, "facet-repo");
  try {
    const dry = runCli(["--source", REPO, "--target", dst, "--dry-run"]);
    assert.equal(dry.dryRun, true);
    assert.ok(dry.written.length > 100);
    assert.ok(!existsSync(dst), "dry run must not create the target");

    const first = runCli(["--source", REPO, "--target", dst]);
    assert.equal(first.written.length, dry.written.length);
    assert.ok(existsSync(path.join(dst, "facet/index.js")));

    const second = runCli(["--source", REPO, "--target", dst]);
    assert.deepEqual(second.written, [], "second mirror run must be a zero-diff no-op");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
