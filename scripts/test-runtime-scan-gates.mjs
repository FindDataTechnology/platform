// Negative controls for the two runtime import gates. Each case builds a
// fixture the OLD gate would have passed and asserts the gate now fails — the
// gates only earn their names if their scan domain actually reaches these dirs.
//
//   node --test scripts/test-runtime-scan-gates.mjs

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const SCRIPTS = path.resolve(import.meta.dirname);

function fixture(files) {
  const root = mkdtempSync(path.join(tmpdir(), "gate-"));
  for (const [rel, body] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    writeFileSync(path.join(root, rel), body);
  }
  return root;
}

function run(script, root) {
  try {
    const out = execFileSync(process.execPath, [path.join(SCRIPTS, script), "--root", root], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
    return { status: 0, out };
  } catch (e) {
    return { status: e.status, out: `${e.stdout ?? ""}${e.stderr ?? ""}` };
  }
}

function gitFixture() {
  const root = mkdtempSync(path.join(tmpdir(), "gate-git-"));
  const git = (...args) => execFileSync("git", ["-c", "user.email=t@t", "-c", "user.name=t", ...args], { cwd: root });
  git("init", "-q");
  return { root, git };
}

// ── check-import-integrity ────────────────────────────────────────────────
test("import-integrity fails on a broken import in each previously-blind dir", () => {
  for (const dir of ["supervisor", "agent-runner", "services", "bootstrap"]) {
    const root = fixture({ [`${dir}/x.js`]: 'import "./missing.js";\n' });
    const r = run("check-import-integrity.mjs", root);
    assert.equal(r.status, 1, `${dir}/ broken import must be red (got ${r.status})`);
    assert.match(r.out, new RegExp(`${dir}/x\\.js`));
    rmSync(root, { recursive: true, force: true });
  }
});

test("import-integrity resolves extensionless TS imports under packages/core/src", () => {
  const root = fixture({
    "packages/core/src/lib/roles.ts": 'export const x = 1;\n',
    "packages/core/src/uses.ts": 'import { x } from "./lib/roles";\n',
    "packages/core/src/broken.ts": 'import { y } from "./lib/nope";\n',
  });
  const r = run("check-import-integrity.mjs", root);
  assert.equal(r.status, 1);
  assert.match(r.out, /broken\.ts/);
  assert.doesNotMatch(r.out, /uses\.ts/);
  rmSync(root, { recursive: true, force: true });
});

// ── check-committed-tree ──────────────────────────────────────────────────
test("committed-tree passes a clean commit", () => {
  const { root, git } = gitFixture();
  mkdirSync(path.join(root, "server"));
  writeFileSync(path.join(root, "server", "a.js"), 'import "./b.js";\n');
  writeFileSync(path.join(root, "server", "b.js"), "export const b = 1;\n");
  git("add", ".");
  git("commit", "-qm", "init");
  const r = run("check-committed-tree.mjs", root);
  assert.equal(r.status, 0, r.out);
  rmSync(root, { recursive: true, force: true });
});

test("committed-tree fails when a committed import targets an untracked module", () => {
  const { root, git } = gitFixture();
  mkdirSync(path.join(root, "supervisor"));
  writeFileSync(path.join(root, "supervisor", "a.js"), 'import "./b.js";\n');
  writeFileSync(path.join(root, "supervisor", "b.js"), "export const b = 1;\n");
  git("add", "supervisor/a.js");
  git("commit", "-qm", "init");
  const r = run("check-committed-tree.mjs", root);
  assert.equal(r.status, 1);
  assert.match(r.out, /supervisor\/a\.js\s+->\s+supervisor\/b\.js/);
  rmSync(root, { recursive: true, force: true });
});

test("committed-tree fails on an untracked runtime file (nothing imports it)", () => {
  const { root, git } = gitFixture();
  writeFileSync(path.join(root, "README"), "x\n");
  git("add", "README");
  git("commit", "-qm", "init");
  mkdirSync(path.join(root, "lib"));
  writeFileSync(path.join(root, "lib", "orphan.js"), "export const x = 1;\n");
  const r = run("check-committed-tree.mjs", root);
  assert.equal(r.status, 1);
  assert.match(r.out, /lib\/orphan\.js/);
  rmSync(root, { recursive: true, force: true });
});

test("committed-tree fails on an untracked TS target under packages/core/src", () => {
  const { root, git } = gitFixture();
  mkdirSync(path.join(root, "packages/core/src/lib"), { recursive: true });
  writeFileSync(path.join(root, "packages/core/src/use.ts"), 'import { x } from "./lib/roles";\n');
  writeFileSync(path.join(root, "packages/core/src/lib/roles.ts"), "export const x = 1;\n");
  git("add", "packages/core/src/use.ts");
  git("commit", "-qm", "init");
  const r = run("check-committed-tree.mjs", root);
  assert.equal(r.status, 1);
  assert.match(r.out, /packages\/core\/src\/lib\/roles\.ts/);
  rmSync(root, { recursive: true, force: true });
});
