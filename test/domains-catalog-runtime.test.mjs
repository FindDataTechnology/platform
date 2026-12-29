import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import express from "express";
import {
  DOMAINS_CATALOG_ENV,
  ABILITY_CATALOG_ENV,
  readDomainsCatalogText,
  resolveDomainsCatalogCandidates,
  sendDomainsCatalog,
} from "../lib/domains-catalog.js";
import { registerSolutionRoutes } from "../facet/solution-routes.js";

function tmpdir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "domains-catalog-"));
}

function writeDomains(file, domains) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ domains }));
}

async function listen(app) {
  const server = app.listen(0);
  await new Promise((resolve) => server.once("listening", resolve));
  const { port } = server.address();
  return { server, base: `http://127.0.0.1:${port}` };
}

test("runtime catalog candidate order: DOMAINS_CATALOG_FILE before bundled fallback", () => {
  const candidates = resolveDomainsCatalogCandidates({
    env: { [DOMAINS_CATALOG_ENV]: "/etc/domains-catalog/domains.json" },
    fallbackFile: "/app/web/dist/domains.json",
  });
  assert.deepEqual(candidates, ["/etc/domains-catalog/domains.json", "/app/web/dist/domains.json"]);
});

test("readDomainsCatalogText: runtime file wins, invalid runtime falls back, missing both returns null", () => {
  const dir = tmpdir();
  const fallbackFile = path.join(dir, "dist", "domains.json");
  const runtimeFile = path.join(dir, "runtime", "domains.json");
  writeDomains(fallbackFile, [{ id: "law-workbench", tagline: "bundled" }]);
  writeDomains(runtimeFile, [{ id: "law-workbench", tagline: "mounted" }]);

  const runtime = readDomainsCatalogText({ env: { [DOMAINS_CATALOG_ENV]: runtimeFile }, fallbackFile });
  assert.equal(runtime.file, runtimeFile);
  assert.equal(runtime.data.domains[0].tagline, "mounted");

  fs.writeFileSync(runtimeFile, "{not json");
  const fallback = readDomainsCatalogText({ env: { [DOMAINS_CATALOG_ENV]: runtimeFile }, fallbackFile });
  assert.equal(fallback.file, fallbackFile);
  assert.equal(fallback.data.domains[0].tagline, "bundled");

  const none = readDomainsCatalogText({
    env: { [DOMAINS_CATALOG_ENV]: path.join(dir, "missing.json") },
    fallbackFile: path.join(dir, "also-missing.json"),
  });
  assert.equal(none, null);
});

test("runtime split mount: domains.json + ability-catalog.json merge into one payload", () => {
  const dir = tmpdir();
  const runtimeFile = path.join(dir, "runtime", "domains.json");
  const abilityFile = path.join(dir, "runtime", "ability-catalog.json");
  writeDomains(runtimeFile, [{ id: "alpha", tagline: "mounted" }]);
  fs.writeFileSync(abilityFile, JSON.stringify({
    schema: "ability-catalog/v1",
    abilityCatalog: [{ id: "a1", label: "A1", skills: [] }],
    domainBindings: [{ domainId: "alpha", abilityId: "a1", relation: "owns" }],
  }));

  const merged = readDomainsCatalogText({
    env: { [DOMAINS_CATALOG_ENV]: runtimeFile },
    fallbackFile: path.join(dir, "missing.json"),
  });
  assert.equal(merged.file, runtimeFile);
  assert.equal(merged.companionFile, abilityFile);
  assert.equal(merged.data.domains[0].tagline, "mounted");
  assert.equal(merged.data.abilityCatalog[0].id, "a1");
  assert.equal(merged.data.domainBindings[0].domainId, "alpha");
  assert.equal(JSON.parse(merged.raw).abilityCatalog[0].id, "a1");

  const explicit = readDomainsCatalogText({
    env: {
      [DOMAINS_CATALOG_ENV]: runtimeFile,
      [ABILITY_CATALOG_ENV]: abilityFile,
    },
    fallbackFile: path.join(dir, "missing.json"),
  });
  assert.equal(explicit.companionFile, abilityFile);
});

test("GET /domains.json serves mounted file and picks up an in-place edit without restart", async () => {
  const dir = tmpdir();
  const fallbackFile = path.join(dir, "dist", "domains.json");
  const runtimeFile = path.join(dir, "runtime", "domains.json");
  writeDomains(fallbackFile, [{ id: "law-workbench", tagline: "bundled" }]);
  writeDomains(runtimeFile, [{ id: "law-workbench", tagline: "v1" }]);

  const prev = process.env[DOMAINS_CATALOG_ENV];
  process.env[DOMAINS_CATALOG_ENV] = runtimeFile;
  const app = express();
  app.get("/domains.json", (_req, res) => sendDomainsCatalog(res, { fallbackFile }));
  const { server, base } = await listen(app);
  try {
    let res = await fetch(`${base}/domains.json`);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("cache-control"), "no-cache");
    assert.equal((await res.json()).domains[0].tagline, "v1");

    writeDomains(runtimeFile, [{ id: "law-workbench", tagline: "v2-hot" }]);
    res = await fetch(`${base}/domains.json`);
    assert.equal(res.status, 200);
    assert.equal((await res.json()).domains[0].tagline, "v2-hot");
  } finally {
    server.close();
    if (prev === undefined) delete process.env[DOMAINS_CATALOG_ENV];
    else process.env[DOMAINS_CATALOG_ENV] = prev;
  }
});

test("hosted gateway wires runtime /domains.json before express.static", () => {
  const src = fs.readFileSync(new URL("../gateway/index.js", import.meta.url), "utf8");
  const routeAt = src.indexOf('app.get("/domains.json"');
  const staticAt = src.indexOf("app.use(express.static(WEB_DIST");
  assert.ok(routeAt > 0, "/domains.json route must exist in gateway/index.js");
  assert.ok(staticAt > routeAt, "/domains.json route must be registered before express.static(WEB_DIST)");
  assert.match(src, /sendDomainsCatalog\(res, \{ fallbackFile: path\.join\(WEB_DIST, "domains\.json"\) \}\)/);
});

test("facet /api/solutions re-reads the mounted catalog per request", async () => {
  const dir = tmpdir();
  const webDist = path.join(dir, "dist");
  const runtimeFile = path.join(dir, "runtime", "domains.json");
  writeDomains(path.join(webDist, "domains.json"), [{ id: "alpha", tagline: "bundled" }]);
  writeDomains(runtimeFile, [{ id: "alpha", tagline: "v1" }]);

  const prev = process.env[DOMAINS_CATALOG_ENV];
  process.env[DOMAINS_CATALOG_ENV] = runtimeFile;
  const app = express();
  registerSolutionRoutes(app, {
    resolveUser: () => null,
    dataRoot: path.join(dir, "data"),
    webDist,
  });
  const { server, base } = await listen(app);
  try {
    let res = await fetch(`${base}/api/solutions/alpha`);
    assert.equal(res.status, 200);
    assert.equal((await res.json()).tagline, "v1");

    writeDomains(runtimeFile, [{ id: "alpha", tagline: "v2-hot" }]);
    res = await fetch(`${base}/api/solutions/alpha`);
    assert.equal(res.status, 200);
    assert.equal((await res.json()).tagline, "v2-hot");

    res = await fetch(`${base}/api/solutions/missing`);
    assert.equal(res.status, 404);
  } finally {
    server.close();
    if (prev === undefined) delete process.env[DOMAINS_CATALOG_ENV];
    else process.env[DOMAINS_CATALOG_ENV] = prev;
  }
});