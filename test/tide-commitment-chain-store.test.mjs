// ── tide-commitment-chain-store.test.mjs ───────────────────────────────────
//
// tide-commitment-chain-gate 1.1 验收（落盘形态 + --change 读面）：
//   (G1) 落盘形态：openspec/changes/<id>/commitment.json；change.id / change.specs
//        可省略，由 change 目录补全；已写明的值不被覆盖；归档后从 archive 目录也能找到；
//        声明但损坏 → fail-closed；未声明 → null；
//   (G2) `tide-commitment-chain --change <id>` 读同一份链（只读）；未声明 → exit 2；
//   node --test test/tide-commitment-chain-store.test.mjs
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

import { makeEvidenceId, SCHEMA } from "../lib/commitment-chain.js";
import {
  COMMITMENT_FILENAME,
  findCommitmentFile,
  loadCommitmentGate,
  withChangeDefaults,
} from "../lib/commitment-chain-store.js";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const CLI = path.join(REPO, "scripts", "tide-commitment-chain.mjs");
const CHANGE = "bl-cc-store";
const CAP = "commitment-chain";
const HEAD = "0123456789abcdef0123456789abcdef01234567";

const tmpDirs = [];
after(() => {
  for (const dir of tmpDirs) rmSync(dir, { recursive: true, force: true });
});

function tmpDir(prefix) {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  tmpDirs.push(dir);
  return dir;
}

/** 夹具 openspec 根：openspec/changes/<change>/specs/<cap>/ + 可选 commitment.json。 */
function openspecFixture(changeId, commitment = null) {
  const root = tmpDir("tide-cc-root-");
  const changeDir = path.join(root, "openspec", "changes", changeId);
  mkdirSync(path.join(changeDir, "specs", CAP), { recursive: true });
  writeFileSync(path.join(changeDir, "specs", CAP, "spec.md"), "# delta\n");
  if (commitment) {
    writeFileSync(path.join(changeDir, COMMITMENT_FILENAME), JSON.stringify(commitment, null, 2));
  }
  return { root, changeDir };
}

function makeEv(over = {}) {
  const content = {
    vc: "vc:bl-cc-store/unit",
    commit: HEAD,
    run_id: "run-1",
    observed: "pass",
    reproduce: "node --test lib/commitment-chain.test.mjs",
    ...over,
  };
  return { id: makeEvidenceId(content), ...content };
}

/** 五段齐全的链；change.id / change.specs 故意省略，由 change 目录补全（G1）。 */
function goodChain() {
  const ev = makeEv();
  return {
    schema: SCHEMA,
    change: { head: HEAD, state: "landed" },
    verifyConditions: [
      {
        id: "vc:bl-cc-store/unit",
        kind: "command",
        target: "node --test lib/commitment-chain.test.mjs",
        expect: "exit-0",
        bound_to: `spec:${CAP}`,
        state: "active",
      },
    ],
    evidence: [ev],
    decisions: [
      {
        id: "dec:bl-cc-store/1",
        issuer: "role:tide-verifier",
        verdict: "approve",
        cites: [ev.id],
        rationale: "夹具：五段齐全",
        issued_at: "2026-12-21T08:05:00.000Z",
        state: "active",
      },
    ],
  };
}

function runCli(args, env = {}) {
  return spawnSync(process.execPath, [CLI, ...args], {
    cwd: REPO,
    encoding: "utf8",
    timeout: 60_000,
    env: { ...process.env, ...env },
  });
}

function snapshotDir(dir) {
  const walk = (d) =>
    readdirSync(d, { withFileTypes: true })
      .sort((a, b) => a.name.localeCompare(b.name))
      .flatMap((e) => {
        const p = path.join(d, e.name);
        if (e.isDirectory()) return [`${path.relative(dir, p)}/`, ...walk(p)];
        return [`${path.relative(dir, p)}:${statSync(p).mtimeMs}`];
      });
  return walk(dir);
}

// ── G1：落盘形态与目录补全 ─────────────────────────────────────────────────
test("(G1) 目录补全 change.id / change.specs；已写明值不被覆盖", () => {
  const { changeDir } = openspecFixture(CHANGE);
  const filled = withChangeDefaults({ change: { head: HEAD, state: "decided" } }, CHANGE, changeDir);
  assert.equal(filled.change.id, `change:${CHANGE}`);
  assert.deepEqual(filled.change.specs, [`spec:${CAP}`]);
  const explicit = withChangeDefaults(
    { change: { id: "change:other", specs: ["spec:other"], state: "decided" } },
    CHANGE,
    changeDir,
  );
  assert.equal(explicit.change.id, "change:other");
  assert.deepEqual(explicit.change.specs, ["spec:other"]);
});

test("(G1) loadCommitmentGate：未声明 → null；声明但损坏 → fail-closed；archive 里也找得到", () => {
  const { root, changeDir } = openspecFixture(CHANGE);
  assert.equal(loadCommitmentGate(CHANGE, { localRepoRoot: root }), null);

  const bad = path.join(changeDir, COMMITMENT_FILENAME);
  writeFileSync(bad, "{ not-json");
  const corrupt = loadCommitmentGate(CHANGE, { localRepoRoot: root });
  assert.equal(corrupt?.declared, true);
  assert.equal(corrupt.ok, false);
  assert.ok(corrupt.error, "损坏的链必须带 error 说明并 fail-closed");

  writeFileSync(bad, JSON.stringify(goodChain()));
  const ok = loadCommitmentGate(CHANGE, { localRepoRoot: root });
  assert.equal(ok.ok, true);
  assert.deepEqual(ok.violations, []);
  assert.deepEqual(ok.missing, []);

  // 归档目录：archive/YYYY-MM-DD-<id>/commitment.json
  const archivedRoot = tmpDir("tide-cc-archive-");
  const archivedDir = path.join(archivedRoot, "openspec", "changes", "archive", `2026-12-21-${CHANGE}`);
  mkdirSync(archivedDir, { recursive: true });
  writeFileSync(path.join(archivedDir, COMMITMENT_FILENAME), JSON.stringify(goodChain()));
  const found = findCommitmentFile(CHANGE, { localRepoRoot: archivedRoot });
  assert.equal(found, path.join(archivedDir, COMMITMENT_FILENAME));
});

// ── G2：--change 读面 ──────────────────────────────────────────────────────
test("(G2) CLI --change：读 change 目录的 commitment.json，补全后在 JSON 里可见且只读", () => {
  const { root } = openspecFixture(CHANGE, goodChain());
  const before = snapshotDir(path.join(root, "openspec"));
  const r = runCli(["--change", CHANGE, "--json"], { TIDE_OPENSPEC_LOCAL_ROOT: root });
  assert.equal(r.status, 0, `exit 应为 0，实得 ${r.status}，stderr=${r.stderr}`);
  const out = JSON.parse(r.stdout);
  assert.equal(out.ok, true);
  assert.equal(out.change.id, `change:${CHANGE}`);
  assert.equal(out.change.state, "landed");
  assert.deepEqual(out.specs, [`spec:${CAP}`]);
  assert.equal(out.decisions.length, 1);
  assert.deepEqual(snapshotDir(path.join(root, "openspec")), before, "CLI 不得改夹具文件");

  // 未声明 commitment.json → exit 2 且 stderr 点名 commitment.json
  const plain = openspecFixture(CHANGE);
  const none = runCli(["--change", CHANGE, "--json"], { TIDE_OPENSPEC_LOCAL_ROOT: plain.root });
  assert.equal(none.status, 2);
  assert.match(none.stderr, /commitment\.json/);

  // --file 与 --change 同时给 → exit 2
  const both = runCli(["--file", "/tmp/x.json", "--change", CHANGE]);
  assert.equal(both.status, 2);
});