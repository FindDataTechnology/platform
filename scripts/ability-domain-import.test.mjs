import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import { validateAbilityManifest } from "../packages/facet-kernel/src/ability.js";
import { buildImportPlan } from "./ability-domain-import.mjs";

const execFileAsync = promisify(execFile);
const SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), "ability-domain-import.mjs");

function writeFixture(root) {
  const skillsDir = path.join(root, "skills");
  fs.mkdirSync(path.join(skillsDir, "skill-one"), { recursive: true });
  fs.mkdirSync(path.join(skillsDir, "skill-two"), { recursive: true });
  fs.writeFileSync(path.join(skillsDir, "skill-one", "SKILL.md"), "# skill-one\n真实内容一\n");
  fs.writeFileSync(path.join(skillsDir, "skill-two", "SKILL.md"), "# skill-two\n真实内容二\n");
  const domains = {
    schema: "domains/1",
    domains: [
      {
        id: "d1",
        label: "领域一",
        abilities: [
          { id: "a-ready", label: "A 能力", description: "A 描述", packId: "pack-1", pack: "工作台一", skills: ["skill-one", "skill-two"] },
          { id: "a-blocked", label: "B 能力", description: "B 描述", packId: "pack-1", pack: "工作台一", skills: ["skill-one", "missing-skill"] },
        ],
      },
      {
        id: "d2",
        label: "领域二",
        abilities: [
          { id: "b-ready", label: "C 能力", description: "C 描述", packId: "pack-2", pack: "工作台二", skills: ["skill-two"] },
        ],
      },
    ],
  };
  const catalog = {
    skills: [
      { id: "skill-one", mcpServers: ["srv-a"], mcpToolsByServer: { "srv-a": ["t2"] } },
      { id: "skill-two", mcpServers: ["srv-a", "srv-b"], mcpToolsByServer: { "srv-a": ["t1", "t2"], "srv-b": ["x"] } },
    ],
  };
  const domainsPath = path.join(root, "domains.json");
  const catalogPath = path.join(root, "catalog.json");
  fs.writeFileSync(domainsPath, JSON.stringify(domains));
  fs.writeFileSync(catalogPath, JSON.stringify(catalog));
  return { skillsDir, domainsPath, catalogPath };
}

function baseArgs(root, fixture) {
  const { skillsDir, domainsPath, catalogPath } = fixture;
  return {
    domains: domainsPath,
    catalog: catalogPath,
    skillsDirs: [skillsDir],
    baseUrl: null,
    token: null,
    user: null,
    version: "1.0.0",
    report: null,
    out: null,
    apply: false,
  };
}

test("buildImportPlan marks ready/blocked honestly, embeds real skills, aggregates MCP and packBindings", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ability-import-"));
  try {
    const fixture = writeFixture(root);
    const { report, readyManifests } = await buildImportPlan(baseArgs(root, fixture));
    assert.equal(report.schema, "ability-import-report/1");
    assert.equal(report.totals.declared, 3);
    assert.equal(report.totals.ready, 2);
    assert.equal(report.totals.blocked, 1);
    assert.equal(report.totals.missingSkills, 1);
    const blocked = report.items.find((item) => item.id === "a-blocked");
    assert.equal(blocked.status, "blocked");
    assert.deepEqual(blocked.missingSkills, ["missing-skill"]);
    assert.equal(blocked.digest, undefined);

    assert.equal(readyManifests.length, 2);
    for (const manifest of readyManifests) {
      const verdict = validateAbilityManifest(manifest);
      assert.equal(verdict.ok, true, JSON.stringify(verdict.errors));
      assert.equal(manifest.owner.startsWith("finddata/"), true);
      assert.equal(manifest.permissions.length, 0);
      for (const server of manifest.mcpServers) assert.equal(server.required, undefined, "never marks MCP required");
    }
    const aReady = readyManifests.find((m) => m.id === "a-ready");
    assert.deepEqual(aReady.skills.map((s) => s.name), ["skill-one", "skill-two"]);
    assert.match(aReady.skills[0].content, /真实内容一/);
    assert.equal(aReady.contract.output, "A 描述");
    assert.deepEqual(aReady.contract.verifiers, []);
    assert.match(aReady.contract.boundary, /domains\.json/);
    assert.deepEqual(aReady.mcpServers, [
      { registryName: "srv-a", allowTools: ["t1", "t2"] },
      { registryName: "srv-b", allowTools: ["x"] },
    ]);
    assert.deepEqual(report.packBindings, {
      "pack-1": { pack: "工作台一", abilityRefs: [{ id: "a-ready", range: "*" }] },
      "pack-2": { pack: "工作台二", abilityRefs: [{ id: "b-ready", range: "*" }] },
    });
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("CLI --apply publishes only ready manifests once and skips existing versions on repeat", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ability-import-cli-"));
  const published = new Map();
  const posts = [];
  const seenHeaders = [];
  const server = http.createServer((req, res) => {
    const send = (status, body) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(body));
    };
    if (req.method === "GET" && req.url.startsWith("/api/abilities/")) {
      seenHeaders.push(req.headers);
      const id = decodeURIComponent(req.url.split("/api/abilities/")[1].split("?")[0]);
      const versions = published.get(id) || [];
      if (!versions.length) return send(404, { error: "ability_not_found" });
      return send(200, { id, version: versions.at(-1), versions: versions.map((v) => ({ version: v })) });
    }
    if (req.method === "POST" && req.url === "/api/abilities") {
      seenHeaders.push(req.headers);
      let raw = "";
      req.on("data", (chunk) => { raw += chunk; });
      req.on("end", () => {
        const body = JSON.parse(raw || "{}");
        const manifest = body.manifest;
        posts.push(manifest.id);
        const versions = published.get(manifest.id) || [];
        versions.push(manifest.version);
        published.set(manifest.id, versions);
        send(201, { ok: true, id: manifest.id, version: manifest.version });
      });
      return;
    }
    send(404, { error: "not_found" });
  });
  try {
    const fixture = writeFixture(root);
    const port = await new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server.address().port)));
    const baseUrl = `http://127.0.0.1:${port}`;
    const reportFile = path.join(root, "report.json");
    const outFile = path.join(root, "manifests.json");
    const runArgs = [
      SCRIPT,
      "--domains", fixture.domainsPath,
      "--catalog", fixture.catalogPath,
      "--skills-dir", fixture.skillsDir,
      "--base-url", baseUrl,
      "--token", "test-token",
      "--user", "owner@example.com",
      "--apply",
      "--report", reportFile,
      "--out", outFile,
    ];
    const first = await execFileAsync(process.execPath, runArgs);
    const firstReport = JSON.parse(first.stdout);
    assert.equal(firstReport.apply.published, 2);
    assert.equal(firstReport.apply.skippedExisting, 0);
    assert.equal(firstReport.apply.blocked, 1);
    assert.equal(firstReport.apply.httpPosts, 2);
    assert.deepEqual(posts.sort(), ["a-ready", "b-ready"], "blocked ability must never be posted");
    const outManifests = JSON.parse(fs.readFileSync(outFile, "utf8"));
    assert.equal(outManifests.length, 2);
    assert.equal(JSON.parse(fs.readFileSync(reportFile, "utf8")).totals.ready, 2);
    assert.equal(seenHeaders.every((h) => h["x-facet-token"] === "test-token" && h["x-facet-user"] === "owner@example.com"), true);

    const second = await execFileAsync(process.execPath, runArgs);
    const secondReport = JSON.parse(second.stdout);
    assert.equal(secondReport.apply.published, 0);
    assert.equal(secondReport.apply.skippedExisting, 2);
    assert.equal(secondReport.apply.httpPosts, 0);
    assert.equal(posts.length, 2, "repeat apply must not POST again");
  } finally {
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(root, { recursive: true, force: true });
  }
});