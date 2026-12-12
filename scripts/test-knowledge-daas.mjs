import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "knowledge-daas-"));
process.env.PLATFORM_DATA_DIR = tmp;
process.env.DB_PATH = path.join(tmp, "app.db");
process.env.KNOWLEDGE_DIR = path.join(tmp, "knowledge");

const ENV_KEYS = ["KNOWLEDGE_DAAS_URL", "KNOWLEDGE_DAAS_TOKEN", "KNOWLEDGE_DAAS_ALLOWLIST"];
for (const k of ENV_KEYS) delete process.env[k];

const db = await import("../db.js");
const store = await import("../knowledge-store.js");
const attest = await import("../knowledge-attest.js");
const daas = await import("../knowledge-daas.js");
const { lintBundle } = await import("../knowledge-lint.js");
await db.initDb();

function computation(id, extra = {}) {
  return store.writeConcept({
    id,
    frontmatter: {
      type: "Attested Computation",
      title: id,
      description: "x",
      status: "draft",
      runtime: "daas",
      computation: "daas.pe_ratio",
      generated: { by: "agent:test/1", at: new Date().toISOString() },
      ...extra,
    },
    body: "computed",
  });
}

// Run `fn` against a fake sanctioned daas endpoint and restore config after.
async function withDaas(handler, fn) {
  const requests = [];
  const server = http.createServer((req, res) => {
    requests.push({ url: req.url, auth: req.headers.authorization });
    handler(req, res, requests);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  process.env.KNOWLEDGE_DAAS_URL = `http://127.0.0.1:${port}/api`;
  process.env.KNOWLEDGE_DAAS_TOKEN = "test-token";
  process.env.KNOWLEDGE_DAAS_ALLOWLIST = "pe_ratio,shares";
  try {
    return await fn({ requests, port });
  } finally {
    await new Promise((resolve) => server.close(resolve));
    for (const k of ENV_KEYS) delete process.env[k];
  }
}

function json(res, body) {
  res.writeHead(200, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
}

test("unconfigured daas keeps runtime_unavailable", async () => {
  computation("computations/daas-unconfigured");
  const r = await attest.runComputation(store.getConcept("computations/daas-unconfigured"));
  assert.equal(r.verdict, "unavailable");
  assert.match(r.reason, /runtime_unavailable/);
  assert.equal(r.receipt, undefined);
});

test("configured daas fetches the allowlisted indicator and attests", async () => {
  computation("computations/daas-ok");
  await withDaas(
    (_req, res) => json(res, { result: 12.5 }),
    async ({ requests }) => {
      const r = await attest.runComputation(store.getConcept("computations/daas-ok"), {
        symbol: "600519",
        period: "2024",
      });
      assert.equal(r.verdict, "attested");
      assert.equal(r.receipt.result, 12.5);
      assert.equal(r.receipt.computation, "daas.pe_ratio");
      assert.equal(typeof r.receipt.digest, "string");

      // Deterministic attester re-runs through the same sanctioned path.
      assert.equal(requests.length, 2);
      assert.equal(requests[0].auth, "Bearer test-token");
      const url = new URL(requests[0].url, "http://x");
      assert.equal(url.pathname, "/api/indicators/pe_ratio");
      assert.equal(url.searchParams.get("symbol"), "600519");
      assert.equal(url.searchParams.get("period"), "2024");

      // Receipt/audit parity: the run lands in the audit ledger.
      const recorded = await attest.runAndRecord(store.getConcept("computations/daas-ok"), { symbol: "600519" });
      assert.equal(recorded.verdict, "attested");
      const latest = attest.latestAttestation("computations/daas-ok");
      assert.equal(latest.verdict, "attested");
      assert.equal(latest.digest, recorded.receipt.digest);

      // Retrieval annotation parity: the daas-backed hit carries the verdict.
      const hit = store.searchConcepts("daas-ok").find((h) => h.id === "computations/daas-ok");
      assert.equal(hit.attested, "attested");
      assert.ok(hit.computedAt);
    },
  );
});

test("divergent re-run fails attestation", async () => {
  computation("computations/daas-drift");
  let n = 0;
  await withDaas(
    (_req, res) => json(res, { result: ++n }),
    async () => {
      const r = await attest.runComputation(store.getConcept("computations/daas-drift"));
      assert.equal(r.verdict, "failed");
      assert.equal(r.reason, "recomputed digest differs");
      assert.ok(r.receipt);
    },
  );
});

test("non-allowlisted indicator is refused without a request", async () => {
  computation("computations/daas-secret", { computation: "daas.secret" });
  await withDaas(
    (_req, res) => json(res, { result: 1 }),
    async ({ requests }) => {
      const r = await attest.runComputation(store.getConcept("computations/daas-secret"));
      assert.equal(r.verdict, "invalid");
      assert.match(r.reason, /not allowlisted/);
      assert.equal(requests.length, 0);
      await assert.rejects(() => daas.fetchDaasResult("secret"), /not allowlisted/);
    },
  );
});

test("page cannot supply a URL or SQL; parameters are values only", async () => {
  computation("computations/daas-injection");
  await withDaas(
    (_req, res) => json(res, { result: "ok" }),
    async ({ requests }) => {
      const r = await attest.runComputation(store.getConcept("computations/daas-injection"), {
        url: "http://evil.example/steal",
        sql: "SELECT 1; DROP TABLE knowledge_pages",
        q: "a&b=c",
      });
      assert.equal(r.verdict, "attested");
      assert.equal(requests.length, 2);
      for (const req of requests) {
        assert.ok(req.url.startsWith("/api/indicators/pe_ratio?"), req.url);
      }
      const url = new URL(requests[0].url, "http://x");
      assert.equal(url.searchParams.get("url"), "http://evil.example/steal");
      assert.equal(url.searchParams.get("sql"), "SELECT 1; DROP TABLE knowledge_pages");
      assert.equal(url.searchParams.get("q"), "a&b=c");

      // A URL-shaped computation id is not an allowlisted indicator.
      const urlId = computation("computations/daas-urlid", { computation: "daas.http://evil.example" });
      assert.equal((await attest.runComputation(urlId)).verdict, "invalid");

      // Nested values are not a call surface.
      assert.equal(
        (await attest.runComputation(store.getConcept("computations/daas-injection"), { nested: { a: 1 } })).verdict,
        "invalid",
      );
    },
  );
});

test("configured indicators are listed and lint flags unlisted ones", async () => {
  await withDaas(
    (_req, res) => json(res, { result: 1 }),
    async () => {
      const ids = attest.listComputations().map((c) => c.id);
      assert.ok(ids.includes("daas.pe_ratio"));
      assert.ok(ids.includes("daas.shares"));
      computation("computations/daas-unlisted", { computation: "daas.other" });
      const lint = lintBundle(path.join(tmp, "knowledge"));
      assert.ok(
        lint.diagnostics.some(
          (d) => d.ruleId === "attested-daas-indicator-not-allowlisted" && d.rel === "computations/daas-unlisted.md",
        ),
      );
    },
  );
});

test.after(() => {
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
});
