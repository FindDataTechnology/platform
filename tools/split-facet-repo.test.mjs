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

test("scope: facet face + Dockerfile.facet build inputs, and no private/paas-only files", () => {
  const mustInclude = [
    "facet/index.js",
    "facet/web/src/app.tsx",
    "packages/facet-runtime/package.json",
    "packages/core/src/index.ts",
    "gateway/market/index.js",
    "server/index.js",
    "lib/foo.js",
    "fd-payments/x.js",
    "scripts/check-facet-image-modules.mjs",
    "scripts/lib/entrypoint.mjs",
    "rbac/services/erp.json",
    "packs/knowledge/manifest.json",
    "site-plaza/index.html",
    "web/src/App.tsx",
    "web/package.json",
    "app/src/i18n/en.json",
    "miniapp/src/app.ts",
    "services/search-relay/scoped-token.js",
    "dsh-matrix/prune-control-plane.mjs",
    "Dockerfile.facet",
    ".dockerignore",
    "package.json",
    "package-lock.json",
    "requirements-office.txt",
    "platform.bundle.json",
    "mcp.example.json",
    "agents.json",
    "market-catalog.json",
    "builtin-annotations.json",
    "chart-replay-allowlist.json",
    "db.js",
    ".github/workflows/facet-image.yml",
  ];
  const mustExclude = [
    "openspec/changes/x/proposal.md",
    "docs/internal.md",
    "AGENTS.md",
    ".github/workflows/image.yml",
    "facet2/not-facet.js",
    "services/ops-console/index.js",
    "services/search-relay/keys.json",
    "electron/main.js",
  ];
  const out = selectMirrorPaths([...mustInclude, ...mustExclude]);
  for (const rel of mustInclude) assert.ok(out.includes(rel), `${rel} must be mirrored for facet-image`);
  for (const rel of mustExclude) assert.ok(!out.includes(rel), `${rel} must stay out of the mirror`);
  assert.equal(out.length, mustInclude.length);
});

test("real tree: export list carries the Dockerfile.facet inputs and nothing private", () => {
  const paths = selectMirrorPaths(trackedFiles(REPO));
  for (const must of [
    "facet/index.js",
    "packages/facet-runtime/package.json",
    ".github/workflows/facet-image.yml",
    "Dockerfile.facet",
    "scripts/check-facet-image-modules.mjs",
    "scripts/lib/entrypoint.mjs",
    "package.json",
    "web/package.json",
    "gateway/app-auth.js",
    "server/a2a-client.js",
    "lib/action-executor.js",
  ]) {
    assert.ok(paths.includes(must), `${must} must be mirrored`);
  }
  assert.ok(paths.length > 500, `mirror list looks truncated: ${paths.length}`);
  for (const p of paths) {
    assert.ok(!p.startsWith("openspec/") && !p.startsWith("docs/"), `private face leaked: ${p}`);
    assert.ok(p !== "AGENTS.md" && p !== ".github/workflows/image.yml", `private face leaked: ${p}`);
  }
});

test("mirror is idempotent: second run over the same source writes zero files", () => {
  const files = fixtures([
    "facet/index.js",
    "packages/facet-runtime/src/runtime.js",
    ".github/workflows/facet-image.yml",
    "server/index.js",
    "openspec/changes/x/proposal.md",
  ]);
  const src = makeSource(files);
  const dst = mkdtempSync(path.join(tmpdir(), "split-facet-dst-"));
  try {
    const first = mirrorTree({ sourceRoot: src, targetRoot: dst, tracked: files.map(([rel]) => rel) });
    assert.equal(first.written.length, 4);
    assert.equal(first.unchanged.length, 0);
    assert.equal(readFileSync(path.join(dst, "facet/index.js"), "utf8"), "// fixture facet/index.js\n");
    assert.ok(existsSync(path.join(dst, "server/index.js")), "server/ is a Dockerfile.facet runtime input");
    assert.ok(!existsSync(path.join(dst, "openspec")), "openspec/ must never be written");

    const second = mirrorTree({ sourceRoot: src, targetRoot: dst, tracked: files.map(([rel]) => rel) });
    assert.equal(second.written.length, 0, `expected zero writes, got ${second.written.join(", ")}`);
    assert.equal(second.unchanged.length, 4);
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
