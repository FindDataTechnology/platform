#!/usr/bin/env node
// facet-init-pack-factory 5.4: the packaged CLI's `facet init --factory` needs
// TWO server chains (blueprint validation + openspec verdict). They must be
// reachable from the BUNDLE — i.e. statically imported — and their module graph
// must not touch better-sqlite3 (an ESM bundle cannot carry it).
//
// Run: node --test scripts/test-facet-bundle-chains.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(path.join(REPO, rel), "utf8");

test("facet.js imports both chains statically (the bundle carries them)", () => {
  const src = read("facet/cli/facet.js");
  assert.match(src, /^import \{ validateBlueprint as validateBlueprintChain \} from "\.\.\/\.\.\/server\/blueprint-validate\.js";/m);
  assert.match(src, /^import \{ openspecVerdict \} from "\.\.\/\.\.\/server\/tide-gate-probes\.js";/m);
  // No `new URL(...).href` dynamic import may remain for these two — that was
  // the shape that left them OUT of the bundle.
  assert.doesNotMatch(src, /import\(new URL\("\.\.\/\.\.\/server\/(blueprint-validate|tide-gate-probes)\.js"/);
});

test("the chain module graph never reaches db.js / better-sqlite3", async () => {
  const seen = new Set();
  const walk = async (spec, from) => {
    const url = new URL(spec, from);
    if (!url.pathname.endsWith(".js") || seen.has(url.href)) return;
    seen.add(url.href);
    const src = readFileSync(fileURLToPath(url), "utf8");
    for (const m of src.matchAll(/^\s*import[^"]*from "(\.[^"]+)"/gm)) await walk(m[1], url);
    for (const m of src.matchAll(/^\s*import "(\.[^"]+)"/gm)) await walk(m[1], url);
  };
  await walk("../server/blueprint-validate.js", import.meta.url);
  await walk("../server/tide-gate-probes.js", import.meta.url);
  const bad = [...seen].filter((s) => /\/(db|llm-providers)\.js$/.test(s));
  assert.deepEqual(bad, [], `db-reachable modules: ${bad.join(", ")}`);
});

test("the db-free provider-doc module exports the four functions the chain needs", async () => {
  const mod = await import("../lib/llm-provider-doc.js");
  for (const fn of ["buildUserProviderEntries", "getDefault", "envRefForProvider", "credentialRefsForUserProviders"]) {
    assert.equal(typeof mod[fn], "function", `${fn} must be exported from lib/llm-provider-doc.js`);
  }
});
