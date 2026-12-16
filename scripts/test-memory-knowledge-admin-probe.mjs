// probe-memory-knowledge-admin 的三态判据（memory-knowledge-admin-surface 1.3）。
//
// The probe must distinguish three outcomes, never collapse them:
//   0 — all three faces are up
//   1 — at least one face is broken, and the output NAMES the broken face
//   2 — a face could not be judged (missing sibling repo / library root), never a pass
//
// The negative that matters most (task note): deleting a role key from
// memory-scopes.json must yield rc=1 naming that role — not rc=0 and not rc=2.
//
// Run: node --test scripts/test-memory-knowledge-admin-probe.mjs

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { createServer } from "node:http";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  ROLES,
  computeRc,
  checkMemoryFaces,
  evaluateKnowledgeRoute,
  validateScopesData,
  checkScopesFile,
  evaluateKnowledgePrefixes,
  runProbe,
} from "./probe-memory-knowledge-admin.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, "..");
const PROBE = path.join(HERE, "probe-memory-knowledge-admin.mjs");
const REAL_SCOPES = path.join(REPO, "fleet-packs/tide/tide-coding-roles/memory-scopes.json");

function validScopes() {
  const roles = {};
  for (const r of ROLES) {
    roles[r] = {
      short: r.replace("tide-", ""),
      project: `d/tide-coding-roles/${r}`,
      knowledgePaths: ["facts/memory/foo"],
      sharedGrants: [{ kind: "pack", mode: "r" }],
    };
  }
  return { pack: "tide-coding-roles", roles };
}

// ── computeRc: three states, broken wins over unknown ─────────────────────

test("computeRc: all pass → 0; any broken → 1; only unknown → 2", () => {
  assert.equal(computeRc([], []), 0);
  assert.equal(computeRc([], ["unknown thing"]), 2);
  assert.equal(computeRc(["broken thing"], []), 1);
  assert.equal(computeRc(["broken thing"], ["unknown thing"]), 1, "a broken face outranks an unknown one");
});

// ── face 1: memory service ────────────────────────────────────────────────

test("checkMemoryFaces: 200/302/401 all count as the face being up", async () => {
  const statusByPath = { "/healthz": 200, "/portal": 302, "/feeds": 401 };
  const fetchImpl = async (url) => ({ status: statusByPath[new URL(url).pathname] });
  assert.deepEqual(await checkMemoryFaces("http://mem.test", { fetchImpl }), []);
});

test("checkMemoryFaces: 404/5xx/connection failure are broken and name the face", async () => {
  const fetchImpl = async (url) => {
    const p = new URL(url).pathname;
    if (p === "/healthz") return { status: 200 };
    if (p === "/portal") return { status: 404 };
    throw Object.assign(new Error("refused"), { cause: { code: "ECONNREFUSED" } });
  };
  const broken = await checkMemoryFaces("http://mem.test", { fetchImpl });
  assert.equal(broken.length, 2);
  assert.ok(broken.some((b) => b.includes("永忆/portal") && b.includes("404")), broken.join("\n"));
  assert.ok(broken.some((b) => b.includes("永忆/feeds") && b.includes("ECONNREFUSED")), broken.join("\n"));
});

test("checkMemoryFaces: 5xx on healthz is broken", async () => {
  const fetchImpl = async () => ({ status: 503 });
  const broken = await checkMemoryFaces("http://mem.test", { fetchImpl });
  assert.equal(broken.length, 3);
  assert.ok(broken[0].includes("永忆/healthz") && broken[0].includes("503"));
});

// ── face 2: knowledge feeds route (static source assertion) ───────────────

test("evaluateKnowledgeRoute: route present → pass; missing route → broken; missing source → unknown", () => {
  const src = `app.post("/api/knowledge/feeds", (req, res) => {});`;
  assert.deepEqual(evaluateKnowledgeRoute("/k.js", { exists: () => true, read: () => src }), { broken: [], unknown: [] });

  const noRoute = evaluateKnowledgeRoute("/k.js", { exists: () => true, read: () => `app.get("/x", () => {});` });
  assert.equal(noRoute.unknown.length, 0);
  assert.equal(noRoute.broken.length, 1);
  assert.match(noRoute.broken[0], /知库\/feeds/);

  const missing = evaluateKnowledgeRoute("/nope.js", { exists: () => false });
  assert.equal(missing.broken.length, 0);
  assert.equal(missing.unknown.length, 1);
  assert.match(missing.unknown[0], /知库源码不在/);
});

// ── face 3a: scopes structure ─────────────────────────────────────────────

test("validateScopesData: real repo memory-scopes.json passes all seven roles", () => {
  const data = JSON.parse(readFileSync(REAL_SCOPES, "utf8"));
  assert.deepEqual(validateScopesData(data), []);
});

test("negative: deleting a role key is broken and names the missing role", () => {
  const data = validScopes();
  delete data.roles["tide-reviewer"];
  const broken = validateScopesData(data);
  assert.equal(broken.length, 1);
  assert.equal(broken[0], "scope 缺岗位：tide-reviewer");
});

test("validateScopesData catches wrong project prefix, non-array paths, bad grants", () => {
  const d1 = validScopes();
  d1.roles["tide-dispatch"].project = "d/other/tide-dispatch";
  assert.ok(validateScopesData(d1).some((b) => b.includes("tide-dispatch.project 前缀不对")));

  const d2 = validScopes();
  d2.roles["tide-proposer"].knowledgePaths = "facts/memory/foo";
  assert.ok(validateScopesData(d2).some((b) => b.includes("tide-proposer.knowledgePaths 不是数组")));

  const d3 = validScopes();
  d3.roles["tide-steward"].sharedGrants = [{ kind: "pack", mode: "admin" }];
  assert.ok(validateScopesData(d3).some((b) => b.includes("tide-steward.sharedGrants 条目非法")));

  assert.deepEqual(validateScopesData(null), ["scope 数据缺 roles 对象"]);
});

test("checkScopesFile: missing file and invalid JSON are broken (not unknown)", () => {
  const missing = checkScopesFile("/nope.json", { exists: () => false });
  assert.equal(missing.data, null);
  assert.equal(missing.broken.length, 1);
  assert.match(missing.broken[0], /scope 数据缺/);

  const bad = checkScopesFile("/bad.json", { exists: () => true, read: () => "{not json" });
  assert.equal(bad.data, null);
  assert.equal(bad.broken.length, 1);
  assert.match(bad.broken[0], /scope 数据解析失败/);
});

// ── face 3b: whitelist prefixes hit real library files ────────────────────

test("evaluateKnowledgePrefixes: matching prefix passes, missing prefix is broken", () => {
  const data = validScopes();
  const exists = (p) => p === "/lib/facts" || p === "/lib/docs";
  const listMd = (root) => (root.endsWith("facts") ? ["memory/foo.md", "memory/bar.md"] : ["adr/0001.md"]);

  assert.deepEqual(evaluateKnowledgePrefixes(data, { libBase: "/lib", exists, listMd }), { broken: [], unknown: [] });

  data.roles["tide-verifier"].knowledgePaths = ["facts/memory/does-not-exist"];
  const r = evaluateKnowledgePrefixes(data, { libBase: "/lib", exists, listMd });
  assert.equal(r.unknown.length, 0);
  assert.equal(r.broken.length, 1);
  assert.match(r.broken[0], /tide-verifier: facts\/memory\/does-not-exist/);
});

test("evaluateKnowledgePrefixes: missing library root is unknown, not broken; bad lib prefix is broken", () => {
  const data = validScopes();
  const r = evaluateKnowledgePrefixes(data, { libBase: "/lib", exists: () => false });
  assert.equal(r.broken.length, 0);
  assert.ok(r.unknown.length > 0);
  assert.match(r.unknown[0], /知识库目录不在/);

  data.roles["tide-operator"].knowledgePaths = ["elsewhere/foo"];
  const r2 = evaluateKnowledgePrefixes(data, { libBase: "/lib", exists: () => true, listMd: () => [] });
  assert.ok(r2.broken.some((b) => b.includes("不在 facts/ 或 docs/ 下")));
});

// ── runProbe aggregation ──────────────────────────────────────────────────

test("runProbe: all three faces up → rc 0", async () => {
  const data = validScopes();
  const out = await runProbe({
    memory: "http://mem.test",
    knowledgeHttp: "/k.js",
    scopes: "/scopes.json",
    libBase: "/lib",
    fetchImpl: async () => ({ status: 200 }),
    exists: (p) => p === "/k.js" || p === "/scopes.json" || p === "/lib/facts" || p === "/lib/docs",
    read: (p) => (p === "/k.js" ? `app.post("/api/knowledge/feeds", () => {})` : JSON.stringify(data)),
    listMd: (root) => (root.endsWith("facts") ? ["memory/foo.md"] : []),
  });
  assert.equal(out.rc, 0, JSON.stringify(out));
  assert.deepEqual(out.broken, []);
  assert.deepEqual(out.unknown, []);
});

test("runProbe: broken scopes role → rc 1 and names the role", async () => {
  const data = validScopes();
  delete data.roles["tide-implementer"];
  const out = await runProbe({
    memory: "http://mem.test",
    knowledgeHttp: "/k.js",
    scopes: "/scopes.json",
    libBase: "/lib",
    fetchImpl: async () => ({ status: 200 }),
    exists: (p) => p === "/k.js" || p === "/scopes.json" || p === "/lib/facts" || p === "/lib/docs",
    read: (p) => (p === "/k.js" ? `app.post("/api/knowledge/feeds", () => {})` : JSON.stringify(data)),
    listMd: (root) => (root.endsWith("facts") ? ["memory/foo.md"] : []),
  });
  assert.equal(out.rc, 1, JSON.stringify(out));
  assert.ok(out.broken.some((b) => b.includes("tide-implementer")), out.broken.join("\n"));
});

test("runProbe: missing knowledge source and missing library root → rc 2 (never green)", async () => {
  const data = validScopes();
  const out = await runProbe({
    memory: "http://mem.test",
    knowledgeHttp: "/missing.js",
    scopes: "/scopes.json",
    libBase: "/missing-lib",
    fetchImpl: async () => ({ status: 200 }),
    exists: (p) => p === "/scopes.json",
    read: () => JSON.stringify(data),
  });
  assert.equal(out.rc, 2, JSON.stringify(out));
  assert.deepEqual(out.broken, []);
  assert.ok(out.unknown.length >= 2);
});

// ── CLI end-to-end against a local fixture (three exit codes) ─────────────

const execFileAsync = promisify(execFile);

// Async spawn is required here: the fixture HTTP server lives in this process,
// so a blocking spawnSync would starve it and every request would time out.
async function runCli(env) {
  let code = 0;
  let stdout = "";
  let stderr = "";
  try {
    const r = await execFileAsync(process.execPath, [PROBE, "--json"], {
      encoding: "utf8",
      env: { ...process.env, ...env },
    });
    stdout = r.stdout;
    stderr = r.stderr;
  } catch (err) {
    code = typeof err.code === "number" ? err.code : -1;
    stdout = err.stdout ?? "";
    stderr = err.stderr ?? "";
  }
  let json = null;
  try {
    json = JSON.parse(stdout);
  } catch {
    // leave null; assertions print stdout below
  }
  return { code, stdout, stderr, json };
}

test("CLI: fixture all-up → rc 0; removed role key → rc 1 naming it; unjudgeable → rc 2", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "mk-admin-probe-"));
  const server = createServer((req, res) => {
    if (req.url === "/healthz" || req.url === "/portal") {
      res.statusCode = 200;
      res.end("ok");
    } else if (req.url === "/feeds") {
      res.statusCode = 401;
      res.end("unauthorized");
    } else {
      res.statusCode = 404;
      res.end("not found");
    }
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = server.address().port;
  try {
    const libBase = path.join(dir, "lib");
    mkdirSync(path.join(libBase, "facts", "memory"), { recursive: true });
    writeFileSync(path.join(libBase, "facts", "memory", "foo.md"), "hello\n");
    const knowledgeSrc = path.join(dir, "fd-knowledge", "src", "http", "index.js");
    mkdirSync(path.dirname(knowledgeSrc), { recursive: true });
    writeFileSync(knowledgeSrc, `app.post("/api/knowledge/feeds", (req, res) => {});\n`);
    const scopesPath = path.join(dir, "memory-scopes.json");
    const scopes = validScopes();
    writeFileSync(scopesPath, JSON.stringify(scopes));

    const baseEnv = {
      FD_MEMORY_BASE: `http://127.0.0.1:${port}`,
      FD_KNOWLEDGE_HTTP_SRC: knowledgeSrc,
      TIDE_MEMORY_SCOPES_PATH: scopesPath,
      TIDE_KNOWLEDGE_LIB_ROOT: libBase,
    };

    const ok = await runCli(baseEnv);
    assert.equal(ok.code, 0, `stdout=${ok.stdout}\nstderr=${ok.stderr}`);
    assert.equal(ok.json?.rc, 0);
    assert.deepEqual(ok.json?.broken, []);
    assert.deepEqual(ok.json?.unknown, []);

    // Negative required by the task note: delete a role key from the scopes file.
    const brokenScopes = validScopes();
    delete brokenScopes.roles["tide-reviewer"];
    writeFileSync(scopesPath, JSON.stringify(brokenScopes));
    const broken = await runCli(baseEnv);
    assert.equal(broken.code, 1, `stdout=${broken.stdout}\nstderr=${broken.stderr}`);
    assert.ok(broken.json?.broken.some((b) => b.includes("scope 缺岗位：tide-reviewer")), broken.stdout);
    writeFileSync(scopesPath, JSON.stringify(scopes));

    // Unjudgeable face: knowledge source and library root absent → rc 2.
    const unknown = await runCli({
      ...baseEnv,
      FD_KNOWLEDGE_HTTP_SRC: path.join(dir, "no-such-fd-knowledge.js"),
      TIDE_KNOWLEDGE_LIB_ROOT: path.join(dir, "no-such-lib-root"),
    });
    assert.equal(unknown.code, 2, `stdout=${unknown.stdout}\nstderr=${unknown.stderr}`);
    assert.equal(unknown.json?.rc, 2);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    rmSync(dir, { recursive: true, force: true });
  }
});
