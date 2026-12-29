// ── ability-domain-import tests (openspec: ability-domain-import) ────────────
//
//   node --test scripts/test-ability-domain-import.mjs
//
// Covers: ready/blocked classification, manifest validity through
// validateAbilityManifest, deterministic digest/report, MCP dedupe +
// allowTools merge, packBindings aggregation, remote skill content fetch,
// stub HTTP apply idempotency (second run skips) and blocked never published.
// Never touches the network: only loopback stub servers on 127.0.0.1:0.

import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  abilityDigest,
  validateAbilityManifest,
} from "../packages/facet-kernel/src/ability.js";
import {
  aggregateMcpServers,
  buildRequestHeaders,
} from "./ability-domain-import.mjs";

const SCRIPT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "ability-domain-import.mjs");

function makeTempRoot(t, prefix = "ability-domain-import-") {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}

function writeSkill(root, dirName, skillName, content) {
  const dir = path.join(root, dirName, skillName);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "SKILL.md"), content);
  return path.join(root, dirName);
}

function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`);
}

function cleanEnv(extra = {}) {
  const env = { ...process.env, ...extra };
  if (!("FACET_ABILITY_SKILLS_DIRS" in extra)) delete env.FACET_ABILITY_SKILLS_DIRS;
  return env;
}

function runCli(args, { env = {}, cwd = process.cwd() } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [SCRIPT, ...args], { cwd, env: cleanEnv(env) });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk) => { stdout += chunk; });
    child.stderr.on("data", (chunk) => { stderr += chunk; });
    child.on("error", reject);
    child.on("close", (code) => resolve({ code, stdout, stderr }));
  });
}

async function startStub({ skills = {}, published = {}, failPostStatus = null } = {}) {
  const state = {
    published: new Map(),
    posts: [],
    gets: [],
    skillGets: [],
    requests: [],
  };
  for (const [id, versions] of Object.entries(published)) {
    state.published.set(id, versions.map((v) => ({ ...v })));
  }
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      const rawBody = Buffer.concat(chunks).toString("utf8");
      const url = new URL(req.url, "http://127.0.0.1");
      state.requests.push({ method: req.method, path: url.pathname, headers: req.headers });
      const send = (status, body) => {
        res.writeHead(status, { "content-type": "application/json" });
        res.end(JSON.stringify(body));
      };
      const skillMatch = /^\/api\/skills-catalog\/([^/]+)\/content$/.exec(url.pathname);
      if (req.method === "GET" && skillMatch) {
        const name = decodeURIComponent(skillMatch[1]);
        state.skillGets.push({ name, headers: req.headers });
        if (!(name in skills)) return send(404, { error: "Skill not found" });
        return send(200, { name, content: skills[name] });
      }
      const abilityMatch = /^\/api\/abilities\/([^/]+)$/.exec(url.pathname);
      if (req.method === "GET" && abilityMatch) {
        const id = decodeURIComponent(abilityMatch[1]);
        state.gets.push(id);
        const versions = state.published.get(id);
        if (!versions) return send(404, { error: "ability_not_found" });
        return send(200, {
          ok: true,
          ability: {
            id,
            version: versions[versions.length - 1].version,
            versions: versions.map((v) => ({ version: v.version, digest: v.digest })),
          },
        });
      }
      if (req.method === "POST" && url.pathname === "/api/abilities") {
        let payload = {};
        try { payload = JSON.parse(rawBody || "{}"); } catch { payload = {}; }
        const manifest = payload.manifest ?? payload;
        state.posts.push({ manifest, headers: req.headers });
        if (failPostStatus) return send(failPostStatus, { error: "forbidden", message: "publishing forbidden" });
        const list = state.published.get(manifest.id) ?? [];
        if (list.some((v) => v.version === manifest.version)) {
          return send(200, { ok: true, unchanged: true, abilityId: manifest.id, version: manifest.version });
        }
        const digest = abilityDigest(manifest);
        list.push({ version: manifest.version, digest, manifest });
        state.published.set(manifest.id, list);
        return send(201, { ok: true, abilityId: manifest.id, version: manifest.version, digest });
      }
      return send(404, { error: "not_found" });
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  return {
    base: `http://127.0.0.1:${port}`,
    state,
    close: () => new Promise((resolve) => {
      server.closeAllConnections?.();
      server.close(() => resolve());
    }),
  };
}

test("aggregateMcpServers dedupes servers and merges allowTools in first-seen order", () => {
  const catalog = new Map([
    ["s1", { name: "s1", mcpServers: ["mcp-a", "mcp-b"], mcpToolsByServer: { "mcp-a": ["t1", "t2"] } }],
    ["s2", { name: "s2", mcpServers: ["mcp-a"], mcpToolsByServer: { "mcp-a": ["t2", "t3"], "mcp-b": ["tb"] } }],
  ]);
  const servers = aggregateMcpServers(["s1", "s2", "s1", "unknown"], catalog);
  assert.deepEqual(servers, [
    { registryName: "mcp-a", allowTools: ["t1", "t2", "t3"] },
    { registryName: "mcp-b", allowTools: ["tb"] },
  ]);
  for (const s of servers) {
    assert.equal("required" in s, false);
  }
  assert.deepEqual(aggregateMcpServers(["s2"], new Map([["s2", { mcpServers: ["only-server"] }]])), [
    { registryName: "only-server", allowTools: [] },
  ]);
});

test("buildRequestHeaders only emits auth headers when explicit flags are given", () => {
  assert.deepEqual(buildRequestHeaders({}), { accept: "application/json" });
  const h = buildRequestHeaders({ token: "tok", user: "dev@example.com", groups: ["creators", "platform"] });
  assert.equal(h["x-facet-token"], "tok");
  const decoded = JSON.parse(Buffer.from(h["x-facet-user"], "base64url").toString("utf8"));
  assert.deepEqual(decoded, { email: "dev@example.com", groups: ["creators", "platform"] });
  const raw = buildRequestHeaders({ token: "tok", user: "x@y", facetUser: "RAW_HEADER" });
  assert.equal(raw["x-facet-user"], "RAW_HEADER");
});

test("dry-run: ready/blocked split, manifest passes validateAbilityManifest, packBindings grouped by packId, deterministic report", async (t) => {
  const root = makeTempRoot(t);
  const dirA = writeSkill(root, "skills-a", "s1", "# s1\n\n第一份技能正文\n");
  const dirB = writeSkill(root, "skills-b", "s2", "# s2\n\n第二份技能正文\n");
  const domainsPath = path.join(root, "domains.json");
  const catalogPath = path.join(root, "skills-catalog.json");
  writeJson(domainsPath, {
    schema: "domains-site/v1",
    domains: [
      {
        id: "d1",
        abilities: [
          { id: "a-ready", label: "就绪能力", description: "就绪能力描述", packId: "p1", pack: "包一", skills: ["s1", "s2"] },
          { id: "a-blocked", label: "阻塞能力", description: "阻塞能力描述", packId: "p1", pack: "包一", skills: ["s1", "missing-skill"] },
        ],
      },
      {
        id: "d2",
        abilities: [
          { id: "a-ready-2", label: "就绪二", description: "第二个就绪能力", packId: "p2", pack: "包二", skills: ["s2"] },
        ],
      },
    ],
  });
  writeJson(catalogPath, {
    schema: "skill-catalog/1",
    skills: [
      { name: "s1", mcpServers: ["mcp-a", "mcp-b"], mcpToolsByServer: { "mcp-a": ["t1", "t2"] } },
      { name: "s2", mcpServers: ["mcp-a"], mcpToolsByServer: { "mcp-a": ["t2", "t3"], "mcp-b": ["tb"] } },
    ],
  });

  const reportPath = path.join(root, "report.json");
  const outPath = path.join(root, "manifests.json");
  const run = await runCli(
    ["--domains", domainsPath, "--catalog", catalogPath, "--skills-dir", dirA, "--report", reportPath, "--out", outPath],
    { env: { FACET_ABILITY_SKILLS_DIRS: dirB } },
  );
  assert.equal(run.code, 0, run.stderr);
  const summary = JSON.parse(run.stdout);
  assert.equal(summary.schema, "ability-import-summary/1");
  assert.equal(summary.mode, "dry-run");
  assert.deepEqual(summary.totals, { declared: 3, ready: 2, blocked: 1, missingSkills: 1 });

  const report = JSON.parse(fs.readFileSync(reportPath, "utf8"));
  assert.equal(report.schema, "ability-import-report/1");
  assert.deepEqual(report.totals, { declared: 3, ready: 2, blocked: 1, missingSkills: 1 });
  assert.deepEqual(report.items.map((i) => [i.id, i.domain, i.status]), [
    ["a-ready", "d1", "ready"],
    ["a-blocked", "d1", "blocked"],
    ["a-ready-2", "d2", "ready"],
  ]);

  const blocked = report.items[1];
  assert.deepEqual(blocked.missingSkills, ["missing-skill"]);
  assert.deepEqual(blocked.skills, ["s1"]);
  assert.equal("digest" in blocked, false);

  const manifests = JSON.parse(fs.readFileSync(outPath, "utf8"));
  assert.equal(manifests.length, 2);
  for (const m of manifests) {
    const verdict = validateAbilityManifest(m);
    assert.equal(verdict.ok, true, JSON.stringify(verdict.errors));
  }
  const ready = manifests.find((m) => m.id === "a-ready");
  assert.equal(ready.schema, "ability/1");
  assert.equal(ready.name, "就绪能力");
  assert.equal(ready.description, "就绪能力描述");
  assert.equal(ready.owner, "finddata/d1");
  assert.equal(ready.domain, "d1");
  assert.equal(ready.version, "1.0.0");
  assert.equal(ready.permissions.length, 0);
  assert.equal(ready.contract.output, "就绪能力描述");
  assert.match(ready.contract.boundary, /domains\.json/);
  assert.deepEqual(ready.contract.verifiers, []);
  assert.deepEqual(ready.skills, [
    { name: "s1", content: "# s1\n\n第一份技能正文\n" },
    { name: "s2", content: "# s2\n\n第二份技能正文\n" },
  ]);
  assert.deepEqual(ready.mcpServers, [
    { registryName: "mcp-a", allowTools: ["t1", "t2", "t3"] },
    { registryName: "mcp-b", allowTools: ["tb"] },
  ]);
  assert.equal("required" in ready.mcpServers[0], false);
  assert.equal(report.items[0].digest, abilityDigest(ready));
  assert.equal(report.items[2].digest, abilityDigest(manifests.find((m) => m.id === "a-ready-2")));

  assert.deepEqual(report.packBindings, {
    p1: {
      pack: "包一",
      abilityRefs: [
        { id: "a-ready", range: "*" },
        { id: "a-blocked", range: "*" },
      ],
    },
    p2: {
      pack: "包二",
      abilityRefs: [{ id: "a-ready-2", range: "*" }],
    },
  });

  // Without --report the same report is printed on stdout (deterministic).
  const stdoutRun = await runCli(
    ["--domains", domainsPath, "--catalog", catalogPath, "--skills-dir", dirA],
    { env: { FACET_ABILITY_SKILLS_DIRS: dirB } },
  );
  assert.equal(stdoutRun.code, 0, stdoutRun.stderr);
  assert.deepEqual(JSON.parse(stdoutRun.stdout), report);

  // --version overrides the manifest version and therefore the digest.
  const versionRun = await runCli(
    ["--domains", domainsPath, "--catalog", catalogPath, "--skills-dir", dirA, "--version", "2.1.0"],
    { env: { FACET_ABILITY_SKILLS_DIRS: dirB } },
  );
  assert.equal(versionRun.code, 0, versionRun.stderr);
  const versioned = JSON.parse(versionRun.stdout);
  assert.equal(versioned.items[0].version, "2.1.0");
  assert.notEqual(versioned.items[0].digest, report.items[0].digest);
});

test("apply: publishes only ready manifests with auth headers; second run skips; blocked never published", async (t) => {
  const root = makeTempRoot(t);
  const skillsDir = writeSkill(root, "skills", "s1", "# s1\n\napply body\n");
  const domainsPath = path.join(root, "domains.json");
  const catalogPath = path.join(root, "skills-catalog.json");
  writeJson(domainsPath, {
    domains: [
      {
        id: "d1",
        abilities: [
          { id: "ready-one", label: "可发布", description: "可发布描述", packId: "p1", pack: "包一", skills: ["s1"] },
          { id: "blocked-one", label: "被阻塞", description: "被阻塞描述", packId: "p1", pack: "包一", skills: ["missing-skill"] },
        ],
      },
    ],
  });
  writeJson(catalogPath, { schema: "skill-catalog/1", skills: [{ name: "s1", mcpServers: [], mcpToolsByServer: {} }] });

  const stub = await startStub();
  t.after(() => stub.close());
  const args = [
    "--domains", domainsPath,
    "--catalog", catalogPath,
    "--skills-dir", skillsDir,
    "--base-url", stub.base,
    "--token", "tok-123",
    "--user", "dev@example.com",
    "--groups", "creators,platform",
    "--apply",
  ];

  const first = await runCli(args);
  assert.equal(first.code, 0, first.stderr);
  const firstSummary = JSON.parse(first.stdout);
  assert.equal(firstSummary.schema, "ability-import-apply/1");
  assert.deepEqual(firstSummary.applied.map((a) => [a.id, a.version]), [["ready-one", "1.0.0"]]);
  assert.deepEqual(firstSummary.skipped, []);
  assert.deepEqual(firstSummary.blocked, ["blocked-one"]);
  assert.deepEqual(firstSummary.failed, []);
  assert.equal(stub.state.posts.length, 1);
  assert.equal(stub.state.posts[0].manifest.id, "ready-one");
  assert.equal(validateAbilityManifest(stub.state.posts[0].manifest).ok, true);
  assert.equal(stub.state.posts[0].headers["x-facet-token"], "tok-123");
  const sentUser = JSON.parse(Buffer.from(stub.state.posts[0].headers["x-facet-user"], "base64url").toString("utf8"));
  assert.deepEqual(sentUser, { email: "dev@example.com", groups: ["creators", "platform"] });
  assert.deepEqual(stub.state.gets, ["ready-one"]);
  assert.equal(stub.state.posts.some((p) => p.manifest.id === "blocked-one"), false);

  const second = await runCli(args);
  assert.equal(second.code, 0, second.stderr);
  const secondSummary = JSON.parse(second.stdout);
  assert.deepEqual(secondSummary.applied, []);
  assert.deepEqual(secondSummary.skipped, [{ id: "ready-one", version: "1.0.0", reason: "exists" }]);
  assert.deepEqual(secondSummary.blocked, ["blocked-one"]);
  assert.deepEqual(secondSummary.failed, []);
  assert.equal(stub.state.posts.length, 1, "second apply must not POST again");
  assert.deepEqual(stub.state.gets, ["ready-one", "ready-one"]);
});

test("--base-url fetches skill content from /api/skills-catalog/:name/content and rejects empty content", async (t) => {
  const root = makeTempRoot(t);
  const domainsPath = path.join(root, "domains.json");
  const catalogPath = path.join(root, "skills-catalog.json");
  writeJson(domainsPath, {
    domains: [
      {
        id: "d1",
        abilities: [
          { id: "remote-ready", label: "远端就绪", description: "远端内容可用", packId: "p1", pack: "包一", skills: ["remote-s1"] },
          { id: "remote-empty", label: "远端空内容", description: "空内容不得当占位", packId: "p1", pack: "包一", skills: ["remote-empty"] },
          { id: "remote-404", label: "远端缺失", description: "不存在即阻塞", packId: "p1", pack: "包一", skills: ["remote-404"] },
        ],
      },
    ],
  });
  writeJson(catalogPath, { schema: "skill-catalog/1", skills: [] });
  const stub = await startStub({
    skills: {
      "remote-s1": "# remote-s1\n\n远端技能正文\n",
      "remote-empty": "   \n\n",
    },
  });
  t.after(() => stub.close());

  const outPath = path.join(root, "out.json");
  const run = await runCli([
    "--domains", domainsPath,
    "--catalog", catalogPath,
    "--base-url", stub.base,
    "--token", "tok-remote",
    "--out", outPath,
  ]);
  assert.equal(run.code, 0, run.stderr);
  const report = JSON.parse(run.stdout);
  assert.deepEqual(report.totals, { declared: 3, ready: 1, blocked: 2, missingSkills: 2 });
  assert.deepEqual(report.items.map((i) => [i.id, i.status]), [
    ["remote-ready", "ready"],
    ["remote-empty", "blocked"],
    ["remote-404", "blocked"],
  ]);
  assert.deepEqual(report.items[1].missingSkills, ["remote-empty"]);
  assert.deepEqual(report.items[2].missingSkills, ["remote-404"]);
  assert.equal(stub.state.skillGets.length, 3);
  for (const call of stub.state.skillGets) assert.equal(call.headers["x-facet-token"], "tok-remote");
  assert.ok(report.items[0].digest);
  // Content came from the stub — manifest embeds exact remote content.
  const out = JSON.parse(fs.readFileSync(outPath, "utf8"));
  assert.equal(out.length, 1);
  assert.equal(out[0].skills[0].content, "# remote-s1\n\n远端技能正文\n");
});

test("failures exit non-zero with clear errors (apply without base-url, invalid version, publish rejected)", async (t) => {
  const root = makeTempRoot(t);
  const skillsDir = writeSkill(root, "skills", "s1", "# s1\n\nbody\n");
  const domainsPath = path.join(root, "domains.json");
  const catalogPath = path.join(root, "skills-catalog.json");
  writeJson(domainsPath, {
    domains: [
      {
        id: "d1",
        abilities: [{ id: "a1", label: "能力一", description: "描述一", packId: "p1", pack: "包一", skills: ["s1"] }],
      },
    ],
  });
  writeJson(catalogPath, { schema: "skill-catalog/1", skills: [] });

  const noBase = await runCli(["--domains", domainsPath, "--catalog", catalogPath, "--skills-dir", skillsDir, "--apply"]);
  assert.equal(noBase.code, 1);
  assert.match(noBase.stderr, /--apply requires --base-url/);

  const badVersion = await runCli(["--domains", domainsPath, "--catalog", catalogPath, "--skills-dir", skillsDir, "--version", "not-semver"]);
  assert.equal(badVersion.code, 1);
  assert.match(badVersion.stderr, /invalid --version/);

  const unknown = await runCli(["--nope"]);
  assert.equal(unknown.code, 1);
  assert.match(unknown.stderr, /unknown argument/);

  const stub = await startStub({ failPostStatus: 403 });
  t.after(() => stub.close());
  const rejected = await runCli([
    "--domains", domainsPath,
    "--catalog", catalogPath,
    "--skills-dir", skillsDir,
    "--base-url", stub.base,
    "--apply",
  ]);
  assert.equal(rejected.code, 1);
  const summary = JSON.parse(rejected.stdout);
  assert.deepEqual(summary.applied, []);
  assert.equal(summary.failed.length, 1);
  assert.equal(summary.failed[0].id, "a1");
  assert.equal(summary.failed[0].status, 403);
  assert.match(rejected.stderr, /forbidden: publishing forbidden/);
});
test("mergePackAbilityRefs preserves existing refs and only appends missing ids", async () => {
  const { mergePackAbilityRefs, buildPackRefPlan } = await import("../lib/ability-pack-refs.js");
  const merged = mergePackAbilityRefs(
    [
      { id: "a", range: "^1.0.0" },
      "b@2.0.0",
      { id: "c", channel: "stable" },
    ],
    [
      { id: "a", range: "*" },
      { id: "d", range: "*" },
      { id: "b", range: "*" },
      { id: "e", range: "*" },
    ],
  );
  assert.deepEqual(merged.refs, [
    { id: "a", range: "^1.0.0" },
    "b@2.0.0",
    { id: "c", channel: "stable" },
    { id: "d", range: "*" },
    { id: "e", range: "*" },
  ]);
  assert.deepEqual(merged.added, ["d", "e"]);
  assert.equal(merged.changed, true);
  const noop = mergePackAbilityRefs(merged.refs, [{ id: "d", range: "*" }]);
  assert.equal(noop.changed, false);
  assert.deepEqual(noop.added, []);

  const plan = buildPackRefPlan({
    packBindings: { p1: { pack: "包一", abilityRefs: [] } },
    items: [
      { id: "ready-b", packId: "p1", status: "ready" },
      { id: "blocked-x", packId: "p1", status: "blocked" },
      { id: "ready-a", packId: "p1", status: "ready" },
    ],
  });
  assert.deepEqual(plan.p1.desiredRefs, [{ id: "ready-a", range: "*" }, { id: "ready-b", range: "*" }]);
  assert.deepEqual(plan.p1.blockedAbilityIds, ["blocked-x"]);
});

test("--write-pack-refs dry-run plans and --apply writes ready refs idempotently without touching blocked", async (t) => {
  const root = makeTempRoot(t);
  const skillsDir = writeSkill(root, "skills", "s1", "# s1\n\n正文\n");
  const domainsPath = path.join(root, "domains.json");
  const catalogPath = path.join(root, "skills-catalog.json");
  writeJson(domainsPath, {
    domains: [{
      id: "d1",
      abilities: [
        { id: "ready-one", label: "可发布", description: "可发布描述", packId: "p1", pack: "包一", skills: ["s1"] },
        { id: "blocked-one", label: "被阻塞", description: "被阻塞描述", packId: "p1", pack: "包一", skills: ["missing-skill"] },
      ],
    }],
  });
  writeJson(catalogPath, { schema: "skill-catalog/1", skills: [{ name: "s1", mcpServers: [], mcpToolsByServer: {} }] });
  const packsRoot = path.join(root, "packs");
  const manifestPath = path.join(packsRoot, "p1", "manifest.json");
  writeJson(manifestPath, {
    id: "p1",
    name: "包一",
    version: "1.0.0",
    abilityRefs: [{ id: "existing", range: "^1.0.0" }],
    agents: [],
    skills: [],
  });

  const dry = await runCli([
    "--domains", domainsPath, "--catalog", catalogPath, "--skills-dir", skillsDir,
    "--packs-dir", packsRoot, "--write-pack-refs",
  ]);
  assert.equal(dry.code, 0, dry.stderr);
  const dryOut = JSON.parse(dry.stdout);
  assert.equal(dryOut.packRefWriteback.schema, "ability-pack-ref-writeback/1");
  assert.equal(dryOut.packRefWriteback.mode, "dry-run");
  assert.equal(dryOut.packRefWriteback.wouldUpdate, 1);
  assert.deepEqual(dryOut.packRefWriteback.results[0].added, ["ready-one"]);
  assert.deepEqual(JSON.parse(fs.readFileSync(manifestPath, "utf8")).abilityRefs, [{ id: "existing", range: "^1.0.0" }]);

  const stub = await startStub();
  t.after(() => stub.close());
  const args = [
    "--domains", domainsPath, "--catalog", catalogPath, "--skills-dir", skillsDir,
    "--base-url", stub.base, "--user", "dev@example.com", "--groups", "creators",
    "--packs-dir", packsRoot, "--write-pack-refs", "--apply",
  ];
  const first = await runCli(args);
  assert.equal(first.code, 0, first.stderr);
  const firstOut = JSON.parse(first.stdout);
  assert.equal(firstOut.packRefWriteback.mode, "apply");
  assert.equal(firstOut.packRefWriteback.updated, 1);
  assert.deepEqual(firstOut.packRefWriteback.results[0].added, ["ready-one"]);
  assert.deepEqual(firstOut.packRefWriteback.results[0].blockedAbilityIds, ["blocked-one"]);
  const written = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  assert.deepEqual(written.abilityRefs, [
    { id: "existing", range: "^1.0.0" },
    { id: "ready-one", range: "*" },
  ]);
  assert.equal(written.abilityRefs.some((ref) => ref.id === "blocked-one"), false);

  const second = await runCli(args);
  assert.equal(second.code, 0, second.stderr);
  const secondOut = JSON.parse(second.stdout);
  assert.equal(secondOut.packRefWriteback.unchanged, 1);
  assert.equal(secondOut.packRefWriteback.updated, 0);
  assert.deepEqual(secondOut.skipped, [{ id: "ready-one", version: "1.0.0", reason: "exists" }]);

  const missing = await runCli([
    "--domains", domainsPath, "--catalog", catalogPath, "--skills-dir", skillsDir,
    "--base-url", stub.base, "--packs-dir", path.join(root, "nope"), "--write-pack-refs", "--apply",
  ]);
  assert.equal(missing.code, 1);
  const missingOut = JSON.parse(missing.stdout);
  assert.equal(missingOut.packRefWriteback.failed, 1);
  assert.equal(missingOut.packRefWriteback.results[0].error, "pack_manifest_not_found");
});
