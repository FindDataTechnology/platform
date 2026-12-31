#!/usr/bin/env node
// Root postinstall — build the React frontend so `npm start` works out of the box.
//
// Skips when:
//   - PLATFORM_SKIP_WEB_BUILD=1 is set (CI, contributors iterating on web/ manually)
//   - web/dist/index.html already exists (repeat installs don't rebuild)
//   - web/package.json is missing (safety, though this shouldn't happen)
//
// Spec: openspec/changes/redesign-chat-ui-react-shadcn/specs/chat-ui-shell/spec.md
//       § "A single build step produces the frontend"
import { existsSync } from "node:fs";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const webDir = path.join(root, "web");
const dist = path.join(webDir, "dist", "index.html");

// packages/core (the shared protocol package consumed by web/ via file:) is an
// in-tree source. Its imports (zustand, react types) resolve through a symlink
// onto web/node_modules so there is exactly ONE instance of each and
// tsc/esbuild/vite find react from inside the package dir (packages/core has no
// node_modules of its own).
// Runs BEFORE the skip guards: CI sets PLATFORM_SKIP_WEB_BUILD=1 yet its unit
// suites import packages/core TS sources, whose zustand must not fall back to
// the root node_modules (zustand without a sibling react → ERR_MODULE_NOT_FOUND).
// Idempotent: recreate only when missing or pointing elsewhere.
import { mkdirSync, symlinkSync, readlinkSync, rmSync } from "node:fs";
const linkTarget = path.join("..", "..", "web", "node_modules");
const webModules = path.join(webDir, "node_modules");
// Materialize the target before linking: CI's gates job deletes node_modules
// symlinks that dangle between `npm ci` and `web:install`, which would undo
// these links before web's tsc/vite run. An empty dir is enough; web install
// fills it in later.
if (!existsSync(webModules)) {
  try {
    mkdirSync(webModules, { recursive: true });
  } catch {
    /* a dangling symlink or race — the link step below still runs */
  }
}
for (const pkg of ["core"]) {
  const modules = path.join(root, "packages", pkg, "node_modules");
  let linked = false;
  try {
    linked = readlinkSync(modules) === linkTarget;
  } catch {
    /* missing or not a symlink */
  }
  if (linked) continue;
  try {
    rmSync(modules, { recursive: true, force: true });
  } catch {
    /* nothing to remove */
  }
  try {
    symlinkSync(linkTarget, modules, "dir");
    console.log(`[postinstall] linked packages/${pkg}/node_modules -> web/node_modules`);
  } catch (err) {
    console.warn(`[postinstall] could not link packages/${pkg}/node_modules: ${err.message}`);
  }
}

if (process.env.PLATFORM_SKIP_WEB_BUILD === "1") {
  console.log("[postinstall] PLATFORM_SKIP_WEB_BUILD=1, skipping web build");
  process.exit(0);
}
if (!existsSync(path.join(webDir, "package.json"))) {
  console.log("[postinstall] web/package.json not found, skipping");
  process.exit(0);
}

if (existsSync(dist)) {
  console.log("[postinstall] web/dist/index.html exists, skipping build");
  process.exit(0);
}

console.log("[postinstall] installing web/ deps...");
// shell: true so Windows resolves `npm` -> `npm.cmd` (a .cmd batch file that
// spawnSync cannot exec without a shell; without it the install silently
// fails on windows-latest).
let r = spawnSync("npm", ["install"], { cwd: webDir, stdio: "inherit", shell: true });
if (r.status !== 0) process.exit(r.status ?? 1);

// packages/facet-components carries no heavy engines of its own: echarts, shiki,
// @base-ui/react … are peers the host owns (see packages/facet-components/registry/
// kernel-boundary.json). Node resolves imports inside that package by walking UP, so
// a peer installed only under web/ is invisible from it and vite fails with
// "Rollup failed to resolve import \"@base-ui/react/combobox\"". Link the peers into
// the package BEFORE the build so every entry point that builds web/ (root npm ci,
// Docker, the android APK gate) gets the same resolution — not just the jobs where
// a workflow step happens to run the linker.
console.log("[postinstall] wiring adapter peers...");
const peers = spawnSync(process.execPath, [path.join(root, "scripts", "link-adapter-peers.mjs")], {
  cwd: root,
  stdio: "inherit",
});
if (peers.status !== 0) {
  // A peer that is genuinely absent must not hide behind a green build: the build
  // below will fail loudly and name the missing module. Keep the log, not the exit.
  console.warn(`[postinstall] adapter peer check exited ${peers.status ?? "null"} — continuing to the build`);
}

console.log("[postinstall] building web/...");
r = spawnSync("npm", ["run", "build"], { cwd: webDir, stdio: "inherit", shell: true });
process.exit(r.status ?? 0);
