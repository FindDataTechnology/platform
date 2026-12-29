import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { openFacetDatabase } from "../../lib/facet-pg-store.js";
import { createAbilityStore } from "../../lib/ability-store.js";
import { abilityMain } from "./ability-commands.mjs";

let seq = 0;

async function invoke(argv, deps = {}) {
  const out = [];
  const err = [];
  const code = await abilityMain(argv, {
    ...deps,
    log: (line) => out.push(String(line)),
    logError: (line) => err.push(String(line)),
  });
  return {
    code,
    out: out.map((line) => {
      try { return JSON.parse(line); } catch { return line; }
    }),
    err: err.map((line) => {
      try { return JSON.parse(line); } catch { return line; }
    }),
  };
}

function manifest(over = {}) {
  return {
    schema: "ability/1",
    id: "legal-research",
    name: "法律检索",
    description: "检索法律法规与案例并核验效力",
    version: "1.0.0",
    domain: "legal",
    skills: [{ name: "research", content: "检索指引" }],
    ...over,
  };
}

function setupStore() {
  seq += 1;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `ability-cli-${process.pid}-${seq}-`));
  const { db } = openFacetDatabase({ file: path.join(dir, "packs.db"), label: "packs" });
  return { dir, db, store: createAbilityStore({ db }) };
}

test("ability validate accepts a valid manifest and rejects an invalid one", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `ability-cli-validate-${process.pid}-`));
  const validFile = path.join(dir, "valid.json");
  fs.writeFileSync(validFile, JSON.stringify(manifest()));
  let r = await invoke(["validate", "--file", validFile]);
  assert.equal(r.code, 0);
  assert.equal(r.out[0].ok, true);
  assert.equal(r.out[0].valid, true);
  assert.deepEqual(r.out[0].errors, []);

  const invalidFile = path.join(dir, "invalid.json");
  fs.writeFileSync(invalidFile, JSON.stringify({ schema: "ability/1", id: "Legal Research", version: "nope" }));
  r = await invoke(["validate", "--file", invalidFile]);
  assert.equal(r.code, 1);
  assert.equal(r.out[0].ok, false);
  assert.equal(r.out[0].valid, false);
  assert.ok(Array.isArray(r.out[0].errors));
  assert.ok(r.out[0].errors.length > 0);
});

test("ability publish is immutable and idempotent; list/show read the local store", async () => {
  const { dir, db, store } = setupStore();
  try {
    const file = path.join(dir, "ability.json");
    fs.writeFileSync(file, JSON.stringify(manifest()));
    let r = await invoke(["publish", "--file", file, "--published-by", "local-test"], { store });
    assert.equal(r.code, 0);
    assert.equal(r.out[0].ok, true);
    assert.equal(r.out[0].unchanged, false);
    assert.equal(r.out[0].abilityId, "legal-research");
    assert.equal(r.out[0].version, "1.0.0");
    assert.match(r.out[0].digest, /^[a-f0-9]{64}$/);
    assert.equal(r.out[0].publishedBy, "local-test");
    assert.equal(store.getVersion("legal-research", "1.0.0").publishedBy, "local-test");

    r = await invoke(["publish", "--file", file, "--published-by", "local-test"], { store });
    assert.equal(r.code, 0);
    assert.equal(r.out[0].unchanged, true);

    const changedFile = path.join(dir, "ability-changed.json");
    fs.writeFileSync(changedFile, JSON.stringify(manifest({ description: "修改后的描述" })));
    r = await invoke(["publish", "--file", changedFile], { store });
    assert.equal(r.code, 1);
    assert.equal(r.err[0].ok, false);
    assert.equal(r.err[0].error.code, "ability_version_immutable");

    r = await invoke(["list"], { store });
    assert.equal(r.code, 0);
    assert.equal(r.out[0].schema, "ability-catalog/2");
    assert.equal(r.out[0].count, 1);
    assert.equal(r.out[0].abilities[0].id, "legal-research");
    assert.equal(r.out[0].abilities[0].stableVersion, "1.0.0");

    r = await invoke(["show", "legal-research"], { store });
    assert.equal(r.code, 0);
    assert.equal(r.out[0].ability.version, "1.0.0");
    assert.equal(r.out[0].ability.manifest.name, "法律检索");
    assert.equal(r.out[0].ability.versions.length, 1);

    r = await invoke(["show", "missing-ability"], { store });
    assert.equal(r.code, 1);
    assert.equal(r.err[0].error.code, "ability_not_found");
  } finally {
    db.close?.();
  }
});

test("ability CLI usage errors are structured and unknown subcommands exit 2", async () => {
  let r = await invoke(["nope"]);
  assert.equal(r.code, 2);
  assert.equal(r.err[0].error.code, "unknown_command");
  r = await invoke(["publish"]);
  assert.equal(r.code, 2);
  assert.equal(r.err[0].error.code, "usage");
  r = await invoke(["--help"]);
  assert.equal(r.code, 0);
  assert.ok(String(r.out[0]).startsWith("usage: facet ability"));
});
