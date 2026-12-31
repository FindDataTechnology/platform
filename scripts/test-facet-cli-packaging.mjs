#!/usr/bin/env node
// ── Facet CLI packaging gate (openspec: refactor-facet-cli-structure, 0.3) ────
//
// `npm pack` the real package, untar it, and run the shipped entry point from a
// clean HOME. This is deliberately NOT the in-repo runner
// (scripts/test-facet-cli-publish.mjs): there, `path.resolve("facet/cli/facet.js")`
// still sees `../../lib` on disk, so the broken published `files` list passes.
// Only the tarball proves the package is self-contained.
//
//   node --test scripts/test-facet-cli-packaging.mjs

import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { pathToFileURL } from "node:url";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";

const pkgDir = path.resolve("facet/cli");
const pkg = JSON.parse(readFileSync(path.join(pkgDir, "package.json"), "utf8"));
const work = mkdtempSync(path.join(tmpdir(), "facet-pack-"));
after(() => rmSync(work, { recursive: true, force: true }));

/** Run the SHIPPED entry point with an environment a real user's machine has. */
function runShipped(entry, args) {
  return spawnSync(process.execPath, [entry, ...args], {
    encoding: "utf8",
    env: { HOME: mkdtempSync(path.join(tmpdir(), "facet-home-")), PATH: "/usr/bin:/bin", TMPDIR: tmpdir() },
  });
}

let root;
let entry;
let tgzPath;

before(() => {
  // prepack runs scripts/build-facet-cli.mjs, which bundles with esbuild — a
  // root DEV dependency. A tree installed with --omit=dev otherwise fails here
  // under a wall of npm verbose output whose only real line is "esbuild not
  // found"; say it up front, with the two ways to fix it.
  const esbuildBinary = process.env.FACET_ESBUILD;
  const esbuildPresent =
    Boolean(esbuildBinary && existsSync(esbuildBinary)) ||
    existsSync(path.resolve(pkgDir, "..", "..", "node_modules", "esbuild")) ||
    existsSync(path.join(pkgDir, "node_modules", "esbuild"));
  assert.ok(
    esbuildPresent,
    "esbuild missing: it is a root dev dependency that prepack (scripts/build-facet-cli.mjs) needs — run `npm ci` at the repo root (dev deps included), or set FACET_ESBUILD=<path to the esbuild binary>",
  );
  // npm pack (not `npm pack --dry-run`) — prepack builds the bundle, exactly as
  // `npm publish` will. The tarball lands in the temp dir, never in the repo.
  const pack = spawnSync("npm", ["pack", "--pack-destination", work, "--loglevel=verbose"], { cwd: pkgDir, encoding: "utf8" });
  // 失败时把 npm 的 debug log 尾部也带上——stderr 只有一行摘要，真错在
  // ~/.npm/_logs/*-debug-0.log（2026-12-15 snapshot a09c7264 shard7 实证：
  // libc 只留 "npm error command sh -c node ../../scripts/build-facet-cli.mjs"，
  // build 自身 stderr 无处可寻）。
  const debugLogOf = () => {
    try {
      const dir = path.join(os.homedir(), ".npm", "_logs");
      const f = fs.readdirSync(dir).filter((n) => n.endsWith("debug-0.log")).sort().pop();
      return f ? fs.readFileSync(path.join(dir, f), "utf8").split("\n").slice(-40).join("\n") : "(no debug log)";
    } catch { return "(debug log unreadable)"; }
  };
  assert.equal(pack.status, 0, `npm pack failed\nstdout:${pack.stdout}\nstderr:${pack.stderr}\nnpm-debug-tail:\n${debugLogOf()}`);

  const tgzName = pack.stdout
    .trim()
    .split(/\r?\n/)
    .filter((line) => line.trim().endsWith(".tgz"))
    .pop();
  assert.ok(tgzName, `npm pack printed no tarball name\nstdout:${pack.stdout}`);
  const tgz = path.isAbsolute(tgzName) ? tgzName : path.join(work, path.basename(tgzName));
  assert.ok(existsSync(tgz), `tarball missing: ${tgz}`);
  tgzPath = tgz;

  execFileSync("tar", ["-xzf", tgz, "-C", work], { stdio: "pipe" });
  root = path.join(work, "package");
  entry = path.join(root, "dist", "facet.js");
  // Mirror what `npm i -g` does: runtime deps (better-sqlite3, acpx, dsh) are
  // DECLARED, not bundled. Install them so the "shipped CLI runs" tests judge
  // the real install shape instead of an artificially bare tree.
  const inst = spawnSync("npm", ["install", "--omit=dev", "--no-audit", "--no-fund", "--ignore-scripts"], { cwd: root, encoding: "utf8" });
  assert.equal(inst.status, 0, `npm install (prod deps) failed\nstdout:${inst.stdout}\nstderr:${inst.stderr}`);
});

test("tarball ships every asset the bundle reads beside itself", () => {
  // facet.js resolves VERSION and three asset kinds from import.meta.url — after
  // bundling that is dist/, so each MUST be packed next to dist/facet.js.
  const expected = [
    "dist/facet.js",
    "dist/harness-catalog.json",
    "dist/runtime-profiles.json",
    "dist/package.json",
    "dist/schemas/capability-listing-1.schema.json",
    "dist/schemas/run-card-1.schema.json",
    "dist/schemas/evidence-bundle-1.schema.json",
  ];
  for (const rel of expected) {
    assert.ok(existsSync(path.join(root, rel)), `tarball is missing ${rel}`);
  }
  // The tarball itself must not carry node_modules (runtime deps are declared
  // and installed by npm at install time). The extracted dir DOES have one now
  // because before() installs prod deps to mirror `npm i -g`.
  const listing = execFileSync("tar", ["-tzf", tgzPath], { encoding: "utf8" });
  assert.ok(!/^package\/node_modules\//m.test(listing), "tarball must not ship node_modules");
  assert.ok(!existsSync(path.join(root, "lib")), "tarball must not ship the repo lib/ it cannot reach");
  // facet-pack-slim-no-board: the default package carries core only — no board
  // host bundle and no platform SPA. The unpacked core dist stays under 6 MiB
  // (2026-12-30: 5.0 MiB after Tide workflow-governance, ability and work
  // commands landed; the ceiling still catches a leaked board/SPA bundle).
  if (process.env.FACET_BUILD_BOARD !== "1") {
    assert.ok(!existsSync(path.join(root, "dist", "board")), "default tarball must not ship dist/board");
    // Count actual file bytes, not `du -sk`: block allocation differs across
    // filesystems (Linux ext4 rounds each small guide file up to 4 KiB, while
    // APFS/CI cache can report lower), which made the same 3899 KiB dist read
    // as 4144 KiB on GitHub's ubuntu runner.
    const distBytes = (dir) => fs.readdirSync(dir, { withFileTypes: true }).reduce((sum, ent) => {
      const p = path.join(dir, ent.name);
      return sum + (ent.isDirectory() ? distBytes(p) : statSync(p).size);
    }, 0);
    const distKb = Math.ceil(distBytes(path.join(root, "dist")) / 1024);
    assert.ok(distKb <= 6144, `unpacked dist is ${distKb} KiB (> 6144 KiB): board assets leaked back in`);
  }
});

test("packed tarball runs `facet version` from a clean HOME", () => {
  const run = runShipped(entry, ["version"]);
  assert.equal(run.status, 0, `shipped CLI failed to run\nstdout:${run.stdout}\nstderr:${run.stderr}`);
  assert.doesNotMatch(run.stderr, /ERR_MODULE_NOT_FOUND|Cannot find (package|module)/);
  assert.equal(run.stdout.trim(), pkg.version, "shipped CLI must print the packaged version");
});

if (process.env.FACET_BUILD_BOARD === "1") {
test("packed tarball boots the board host (GET /api/tide/tasks 200)", async () => {
  // facet-core-package: the second entry must start from the INSTALLED tree —
  // the point of shipping it is that `facet board` works on a clean machine.
  // NOTE the endpoint: /api/config is the PLATFORM server's route, not facet's
  // (the board's own read face is /api/tide/tasks — asserting /api/config
  // failed every run with 404 even on a healthy board; measured 2026-12-11).
  // Port discovery reads facet's own listening log (installed BEFORE the
  // import — the log fires during it; the _getActiveHandles probe returned a
  // handle with no address and looped out with port undefined).
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "board-pkg-"));
  const boot = spawn("node", ["-e", `
    process.env.PLATFORM_DATA_DIR = ${JSON.stringify(dataDir)};
    process.env.PORT = "0"; process.env.HOST = "127.0.0.1"; process.env.AUTH_MODE = "none";
    let listeningLine = null;
    const origLog = console.log;
    console.log = (...a) => {
      const line = a.map(String).join(" ");
      if (line.includes("listening on http://")) listeningLine = line;
      origLog(...a);
    };
    await import(${JSON.stringify(pathToFileURL(path.join(root, "dist/board/index.js")).href)});
    const t0 = Date.now();
    while (Date.now() - t0 < 15000 && !listeningLine) await new Promise((r) => setTimeout(r, 100));
    console.log = origLog;
    const marker = "listening on http://";
    const at = (listeningLine ?? "").indexOf(marker);
    const digits = at === -1 ? null : ((listeningLine.slice(at + marker.length).match(/^[^:]+:(\\d+)/) ?? [])[1]);
    if (!digits) { console.error("no listening server"); process.exit(1); }
    const res = await fetch("http://127.0.0.1:" + digits + "/api/tide/tasks");
    console.log("STATUS", res.status);
    process.exit(res.status === 200 ? 0 : 1);
  `]);
  let out = "";
  boot.stdout.on("data", (d) => (out += d));
  boot.stderr.on("data", (d) => (out += d));
  const code = await new Promise((resolve) => boot.on("exit", resolve));
  fs.rmSync(dataDir, { recursive: true, force: true });
  assert.equal(code, 0, `shipped board did not boot:\n${out}`);
  assert.match(out, /STATUS 200/);
});
} else {
  test("packed tarball without board resources: facet board reports the prerequisite honestly", () => {
    const run = runShipped(entry, ["board", "--port", "39999"]);
    assert.notEqual(run.status, 0, "facet board must not pretend to start without dist/board/index.js");
    assert.match(`${run.stdout}${run.stderr}`, /dist\/board\/index\.js|带 board 资源的完整包/);
  });
}

test("packed tarball resolves run-card's schemas (no ENOENT before the network)", () => {
  // `publish --listing` validates through run-card, whose loadSchema reads
  // dist/schemas/ — the asset most likely to vanish when bundling. A listing
  // that fails v1 rules must be REJECTED by the validator; if the schema were
  // missing this would die earlier with ENOENT instead.
  const manifestFile = path.join(work, "manifest.json");
  const listingFile = path.join(work, "listing.json");
  writeFileSync(manifestFile, JSON.stringify({ name: "packaging probe", version: "0.0.0" }));
  writeFileSync(listingFile, JSON.stringify({ asset: { kind: "facet" } }));

  const run = runShipped(entry, ["publish", manifestFile, "--listing", listingFile, "--dry-run"]);
  assert.notEqual(run.status, 0, "an invalid listing must not be accepted");
  assert.doesNotMatch(run.stderr, /ENOENT|no such file/i, `schema asset missing at runtime:\n${run.stderr}`);
  assert.match(run.stderr, /挂牌段不合法/, `validator did not run:\n${run.stderr}`);
});
