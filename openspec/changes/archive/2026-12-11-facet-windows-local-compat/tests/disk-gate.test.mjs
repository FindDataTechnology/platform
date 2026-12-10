// facet-windows-local-compat 1.2 — the disk gate, exercised with an injected
// statfs instead of a filled disk.
//
//   node --test openspec/changes/facet-windows-local-compat/tests/disk-gate.test.mjs
//
// The gate lives inside facet/cli/facet.js — a single-file CLI whose import
// graph reaches the published dependency tree. Two things follow:
//
//   1. Every `statfs` here is fake. Filling a real volume to prove a refusal is
//      not a test anyone can run twice.
//   2. The module is loaded for real. On a machine WITHOUT node_modules (the
//      8 GB box this change was written on) exactly one bare specifier fails to
//      resolve — @finddatatechnology/run-card, imported only by `facet publish`
//      — so the hook below stubs that one module and nothing else. With the
//      package installed (CI), nextResolve succeeds and the real module is used.

import assert from "node:assert/strict";
import path from "node:path";
import { registerHooks } from "node:module";
import { pathToFileURL } from "node:url";
import { test } from "node:test";

const HERE = path.dirname(new URL(import.meta.url).pathname);
const FACET_JS = path.resolve(HERE, "..", "..", "..", "..", "facet", "cli", "facet.js");
const PUBLISH_ONLY_DEP = "@finddatatechnology/run-card";
const STUB =
  "data:text/javascript," +
  encodeURIComponent("export const validateListing = () => ({ ok: true, errors: [] });");

// Resolve normally; stub the publish-only import only when it is genuinely
// absent. A stub for a package that IS installed would hide a real break.
registerHooks({
  resolve(specifier, context, nextResolve) {
    try {
      return nextResolve(specifier, context);
    } catch (err) {
      if (specifier === PUBLISH_ONLY_DEP && err?.code === "ERR_MODULE_NOT_FOUND") {
        return { url: STUB, shortCircuit: true };
      }
      throw err;
    }
  },
});

const {
  DISK_GATE_DEFAULT_MB,
  assertDiskRoom,
  describeDataHome,
  diskCleanupAdvice,
  diskGateMinBytes,
  evaluateDiskGate,
  formatDiskBytes,
  offlineInstallHint,
  readFreeBytes,
} = await import(pathToFileURL(FACET_JS).href);

const GB = 1024 ** 3;
const MB = 1024 ** 2;

// ── threshold ───────────────────────────────────────────────────────────────

test("threshold defaults to 1 GiB", () => {
  assert.equal(DISK_GATE_DEFAULT_MB, 1024);
  assert.equal(diskGateMinBytes({}), GB);
});

test("FACET_DISK_MIN_MB wins, then FACET_DISK_MIN_GB", () => {
  assert.equal(diskGateMinBytes({ FACET_DISK_MIN_MB: "2048" }), 2 * GB);
  assert.equal(diskGateMinBytes({ FACET_DISK_MIN_GB: "2" }), 2 * GB);
  assert.equal(diskGateMinBytes({ FACET_DISK_MIN_MB: "512", FACET_DISK_MIN_GB: "9" }), 512 * MB);
});

test("an empty or junk threshold falls back instead of meaning zero", () => {
  // Number("") === 0 — a threshold of "any room at all" is the silent failure
  // this guard exists for.
  assert.equal(diskGateMinBytes({ FACET_DISK_MIN_MB: "" }), GB, "empty string is unset, not 0");
  assert.equal(diskGateMinBytes({ FACET_DISK_MIN_MB: "   " }), GB);
  assert.equal(diskGateMinBytes({ FACET_DISK_MIN_MB: "banana" }), GB);
  assert.equal(diskGateMinBytes({ FACET_DISK_MIN_MB: "-5" }), GB);
  assert.equal(diskGateMinBytes({ FACET_DISK_MIN_MB: "0" }), 0, "an explicit 0 disables the gate");
});

// ── verdict ─────────────────────────────────────────────────────────────────

test("room at or above the threshold passes with no message", () => {
  for (const freeBytes of [GB, 2 * GB]) {
    const v = evaluateDiskGate({ freeBytes, requiredBytes: GB });
    assert.equal(v.ok, true);
    assert.equal(v.measured, true);
    assert.equal(v.text, null);
    assert.deepEqual(v.advice, []);
  }
});

test("0 bytes free is refused in the spec's own words", () => {
  const v = evaluateDiskGate({ freeBytes: 0, requiredBytes: GB, target: "/home/u/.claude/skills", command: "facet install" });
  assert.equal(v.ok, false);
  assert.equal(v.measured, true);
  assert.match(v.text, /磁盘空间不足：可用 0\.00 GB，需至少 1\.00 GB/);
  assert.match(v.text, /还差 1\.00 GB/);
  assert.match(v.text, /facet install 未写任何文件/, "the refusal says no write happened");
  assert.match(v.text, /\/home\/u\/\.claude\/skills/, "the refusal names the volume's target");
  assert.equal(v.deficitBytes, GB);
});

test("the deficit is what is missing, not the whole threshold", () => {
  const v = evaluateDiskGate({ freeBytes: 256 * MB, requiredBytes: GB });
  assert.equal(v.ok, false);
  assert.equal(v.deficitBytes, 768 * MB);
  assert.match(v.text, /可用 0\.25 GB，需至少 1\.00 GB/);
  assert.match(v.text, /还差 0\.75 GB/);
});

test("refusal advice covers cache, temp, tarball and FACET_HOME (Windows wording)", () => {
  const home = "C:\\Users\\Admin";
  const v = evaluateDiskGate({ freeBytes: 0, requiredBytes: GB, platform: "win32", home });
  const text = v.text;
  assert.match(text, /npm cache clean --force/);
  assert.match(text, /%LOCALAPPDATA%\\npm-cache/);
  assert.match(text, /%TEMP%/);
  // path.join, not a hardcoded separator: the real CLI runs on the platform it
  // prints for, so this suite must not assume win32 separators on posix.
  assert.ok(text.includes(path.join(home, ".facet")), "points at the facet home's own logs");
  assert.match(text, /finddatatechnology-facet-[\d.]+\.tgz/, "offline tarball path");
  assert.match(text, /registry\.npmmirror\.com/, "mirror path for a dead network");
  assert.match(text, /\$env:FACET_HOME="D:\\facet-home"/);
  assert.match(text, /FACET_DISK_MIN_MB 调整（当前 1024 MB）/);
  assert.equal(v.advice.length >= 7, true, "advice is structured, not only prose");
});

test("advice follows the platform it is printed on", () => {
  const v = evaluateDiskGate({ freeBytes: 0, requiredBytes: GB, platform: "darwin", home: "/Users/x" });
  assert.match(v.text, /~\/\.npm\/_cacache/);
  assert.match(v.text, /\$TMPDIR/);
  assert.match(v.text, /FACET_HOME=\/data\/facet-home/);
  assert.doesNotMatch(v.text, /%TEMP%/);
});

test("cleanup advice and offline hint are reusable on their own (doctor prints them)", () => {
  const cleanup = diskCleanupAdvice({ platform: "linux", home: "/home/u" }).join("\n");
  assert.match(cleanup, /本命令不删任何东西/, "never claims to delete");
  assert.match(cleanup, /\/home\/u\/\.facet/);
  const offline = offlineInstallHint({ platform: "linux", version: "9.9.9" }).join("\n");
  assert.match(offline, /finddatatechnology-facet-9\.9\.9\.tgz/);
});

test("an unmeasured volume fails OPEN, never closed", () => {
  // A probe that cannot read the disk must not block every command on a machine
  // that is probably fine (risk noted in design.md: 阈值误判).
  const v = evaluateDiskGate({ freeBytes: null, requiredBytes: GB });
  assert.equal(v.ok, true);
  assert.equal(v.measured, false);
  assert.equal(v.text, null);
});

test("bytes render as the 1024-based GB df and Explorer show", () => {
  assert.equal(formatDiskBytes(0), "0.00");
  assert.equal(formatDiskBytes(GB / 2), "0.50");
  assert.equal(formatDiskBytes(3.52 * GB), "3.52");
  assert.equal(formatDiskBytes(null), "?", "an unknown size never renders as zero");
});

// ── the probe ───────────────────────────────────────────────────────────────

test("the probe walks up to the nearest existing ancestor", async () => {
  const root = path.parse(process.cwd()).root;
  const existing = path.join(root, "facet-gate-fake", "a");
  const target = path.join(existing, "b", "skills");
  const probed = [];
  const r = await readFreeBytes(target, {
    existsFn: (p) => p === existing,
    statfsFn: async (p) => {
      probed.push(p);
      return { bavail: 10, bfree: 99, bsize: GB };
    },
  });
  assert.deepEqual(probed, [existing], "measured the ancestor, not a path that does not exist");
  assert.deepEqual(r, { ok: true, path: existing, freeBytes: 10 * GB });
});

test("the probe stops at the fs root when nothing exists", async () => {
  const root = path.parse(process.cwd()).root;
  const probed = [];
  const r = await readFreeBytes(path.join(root, "nope-1", "nope-2"), {
    existsFn: () => false,
    statfsFn: async (p) => {
      probed.push(p);
      return { bavail: 1, bsize: 1 };
    },
  });
  assert.equal(probed[0], root);
  assert.equal(r.ok, true);
});

test("bavail missing falls back to bfree; a shapeless answer is not 0 bytes", async () => {
  const root = path.parse(process.cwd()).root;
  const a = await readFreeBytes(root, { existsFn: () => true, statfsFn: async () => ({ bfree: 7, bsize: 2 }) });
  assert.equal(a.freeBytes, 14);
  const b = await readFreeBytes(root, { existsFn: () => true, statfsFn: async () => ({}) });
  assert.deepEqual(b, { ok: false, path: root, reason: "statfs-shape" });
  const c = await readFreeBytes(root, { existsFn: () => true, statfsFn: async () => ({ bavail: null, bsize: null }) });
  assert.equal(c.ok, false, "null is not zero");
});

test("a failed statfs is reported, not swallowed into 0 free", async () => {
  const root = path.parse(process.cwd()).root;
  const err = Object.assign(new Error("denied"), { code: "EACCES" });
  const r = await readFreeBytes(root, {
    existsFn: () => true,
    statfsFn: async () => {
      throw err;
    },
  });
  assert.deepEqual(r, { ok: false, path: root, reason: "EACCES" });
});

// ── the gate the commands call ──────────────────────────────────────────────

test("a full volume throws DISK_FULL carrying the whole verdict", async () => {
  const root = path.parse(process.cwd()).root;
  await assert.rejects(
    () =>
      assertDiskRoom({
        target: path.join(root, "skills"),
        command: "facet key provision",
        env: {},
        platform: "win32",
        home: "C:\\Users\\Admin",
        existsFn: () => true,
        statfsFn: async () => ({ bavail: 0, bfree: 0, bsize: 4096 }),
      }),
    (e) => {
      assert.equal(e.code, "DISK_FULL");
      assert.match(e.message, /磁盘空间不足：可用 0\.00 GB/);
      assert.match(e.message, /facet key provision 未写任何文件/);
      assert.equal(e.disk.ok, false);
      assert.equal(e.disk.freeBytes, 0);
      return true;
    },
  );
});

test("the gate takes its threshold from env, like the error text says", async () => {
  const root = path.parse(process.cwd()).root;
  await assert.rejects(
    () =>
      assertDiskRoom({
        target: root,
        env: { FACET_DISK_MIN_MB: "4096" },
        existsFn: () => true,
        statfsFn: async () => ({ bavail: 2, bsize: GB }), // 2 GB free
      }),
    (e) => {
      assert.equal(e.code, "DISK_FULL");
      assert.match(e.message, /可用 2\.00 GB，需至少 4\.00 GB/);
      assert.match(e.message, /当前 4096 MB/);
      return true;
    },
  );
});

test("the gate passes with room, and never blocks an unreadable volume", async () => {
  const root = path.parse(process.cwd()).root;
  const ok = await assertDiskRoom({
    target: root,
    env: {},
    existsFn: () => true,
    statfsFn: async () => ({ bavail: 8, bsize: GB }),
  });
  assert.equal(ok.ok, true);
  assert.equal(ok.measured, true);
  assert.equal(ok.freeBytes, 8 * GB);

  const skipped = await assertDiskRoom({
    target: root,
    existsFn: () => true,
    statfsFn: async () => {
      throw Object.assign(new Error("no statfs here"), { code: "ENOSYS" });
    },
  });
  assert.equal(skipped.ok, true);
  assert.equal(skipped.measured, false);
  assert.equal(skipped.skipped, "ENOSYS");
});

// ── where state lands (doctor row) ──────────────────────────────────────────

test("data home defaults to <home>/.facet and says so", () => {
  // facetHome: null, not undefined — undefined would fall through to the
  // process env, which the test runner may well have set.
  const d = describeDataHome({ facetHome: null, home: "/Users/x", env: {} });
  assert.deepEqual(d, { set: false, base: "/Users/x", dir: "/Users/x/.facet", source: "default", platformDataDir: null });
});

test("FACET_HOME moves the data dir; PLATFORM_DATA_DIR is reported separately", () => {
  const d = describeDataHome({
    facetHome: "D:\\facet-home",
    home: "C:\\Users\\Admin",
    env: { PLATFORM_DATA_DIR: "D:\\facet-home\\data" },
  });
  assert.equal(d.set, true);
  assert.equal(d.base, "D:\\facet-home");
  assert.equal(d.dir, path.join("D:\\facet-home", ".facet"));
  assert.equal(d.source, "FACET_HOME");
  assert.equal(d.platformDataDir, "D:\\facet-home\\data");
});

test("an empty FACET_HOME is 'unset', not a relative directory", () => {
  const d = describeDataHome({ facetHome: "  ", home: "/home/u", env: { PLATFORM_DATA_DIR: "" } });
  assert.equal(d.set, false);
  assert.equal(d.dir, "/home/u/.facet");
  assert.equal(d.platformDataDir, null);
});
