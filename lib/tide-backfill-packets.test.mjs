import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const GENERATOR = path.join(ROOT, "scripts", "tide-backfill-packets.mjs");

function mkRepo() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "tide-backfill-packets-"));
  fs.symlinkSync(path.join(ROOT, "lib"), path.join(tmp, "lib"), "dir");
  fs.mkdirSync(path.join(tmp, "product-blueprints"), { recursive: true });
  fs.mkdirSync(path.join(tmp, "verification", "bindings"), { recursive: true });
  fs.mkdirSync(path.join(tmp, "test"), { recursive: true });
  fs.writeFileSync(path.join(tmp, "test", "alpha.test.mjs"), "export {};\n");
  fs.writeFileSync(
    path.join(tmp, "product-blueprints", "alpha.yaml"),
    [
      "schema: product-blueprint/v1",
      "name: alpha",
      "user_stories:",
      "  - id: us-alpha-one",
      "    title: Alpha one",
      "    status: ready",
      "    acceptance:",
      "      - id: A1",
      "        given: g",
      "        when: w",
      "        then: t",
      "      - id: A2",
      "        given: g2",
      "        when: w2",
      "        then: t2",
      "",
    ].join("\n")
  );
  fs.writeFileSync(
    path.join(tmp, "verification", "verification.yaml"),
    [
      "schema: tide-verification-manifest/1",
      "version: 1",
      "bindings:",
      "  - id: alpha-one",
      "    blueprint: product-blueprints/alpha.yaml",
      "    story: us-alpha-one",
      "    scenario: A1",
      "    title: Alpha one test",
      "    evidenceMode: mock",
      "    note: fixture",
      "    tests:",
      "      - kind: node",
      "        file: test/alpha.test.mjs",
      "",
    ].join("\n")
  );
  return tmp;
}

test("backfill packet generator emits isolated fragment acceptance and enforces root-manifest immutability", () => {
  const tmp = mkRepo();
  const gen = spawnSync(process.execPath, [GENERATOR, "--repo", tmp, "--limit", "1", "--target-new", "1", "--write", "--json"], {
    encoding: "utf8",
  });
  assert.equal(gen.status, 0, gen.stderr || gen.stdout);
  const plan = JSON.parse(gen.stdout);
  assert.equal(plan.packets.length, 1);
  const p = plan.packets[0];
  assert.equal(p.changeId, "verify-backfill-alpha");
  assert.equal(p.fragmentRel, "verification/bindings/alpha.yaml");
  const changeDir = path.join(tmp, "openspec", "changes", p.changeId);
  assert.ok(fs.existsSync(path.join(changeDir, "proposal.md")));
  assert.ok(fs.existsSync(path.join(changeDir, "tasks.md")));
  assert.ok(fs.existsSync(path.join(changeDir, "acceptance.yaml")));
  assert.match(fs.readFileSync(path.join(changeDir, ".openspec.yaml"), "utf8"), /skip_specs:\s*true/);

  const acceptance = path.join(changeDir, "acceptance", `${p.changeId}.mjs`);
  const before = spawnSync(process.execPath, [acceptance], { cwd: tmp, encoding: "utf8" });
  assert.notEqual(before.status, 0, "acceptance must fail before the worker writes its fragment");

  fs.writeFileSync(
    path.join(tmp, "verification", "bindings", "alpha.yaml"),
    [
      "schema: tide-verification-bindings/1",
      "bindings:",
      "  - id: alpha-two",
      "    blueprint: product-blueprints/alpha.yaml",
      "    story: us-alpha-one",
      "    scenario: A2",
      "    title: Alpha two test",
      "    evidenceMode: mock",
      "    note: fixture",
      "    tests:",
      "      - kind: node",
      "        file: test/alpha.test.mjs",
      "",
    ].join("\n")
  );
  const ok = spawnSync(process.execPath, [acceptance], { cwd: tmp, encoding: "utf8" });
  assert.equal(ok.status, 0, ok.stderr || ok.stdout);
  assert.equal(JSON.parse(ok.stdout).boundScenarios, 2);

  fs.appendFileSync(path.join(tmp, "verification", "verification.yaml"), "# touched\n");
  const touched = spawnSync(process.execPath, [acceptance], { cwd: tmp, encoding: "utf8" });
  assert.notEqual(touched.status, 0, "acceptance must reject root manifest edits");
});
