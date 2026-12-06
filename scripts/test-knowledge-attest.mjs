import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "knowledge-attest-"));
process.env.PLATFORM_DATA_DIR = tmp;
process.env.DB_PATH = path.join(tmp, "app.db");
process.env.KNOWLEDGE_DIR = path.join(tmp, "knowledge");
for (const k of ["KNOWLEDGE_DAAS_URL", "KNOWLEDGE_DAAS_TOKEN", "KNOWLEDGE_DAAS_ALLOWLIST"]) delete process.env[k];

const db = await import("../db.js");
const store = await import("../knowledge-store.js");
const attest = await import("../knowledge-attest.js");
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
      runtime: "bundle-stats",
      computation: "bundle.concept-count",
      generated: { by: "agent:test/1", at: new Date().toISOString() },
      ...extra,
    },
    body: "computed",
  });
}

test("registered computation runs and attests with a stable digest", async () => {
  store.createConcept({ id: "notes/a", type: "Note", title: "A", body: "a", by: "human:x", description: "x" });
  computation("computations/total");

  const first = await attest.runComputation(store.getConcept("computations/total"));
  assert.equal(first.verdict, "attested");
  assert.equal(typeof first.receipt.result, "number");
  const second = await attest.runComputation(store.getConcept("computations/total"));
  assert.equal(second.receipt.digest, first.receipt.digest, "digest excludes computed_at");
});

test("parameter validation and injection-looking values are refused", async () => {
  computation("computations/notes", { computation: "bundle.type-count" });

  assert.equal((await attest.runComputation(store.getConcept("computations/notes"), {})).verdict, "invalid");
  assert.equal((await attest.runComputation(store.getConcept("computations/notes"), { type: 5 })).verdict, "invalid");
  const ok = await attest.runComputation(store.getConcept("computations/notes"), { type: "Note" });
  assert.equal(ok.verdict, "attested");
  assert.ok(ok.receipt.result >= 1);

  const injected = store.getConcept("computations/notes");
  injected.frontmatter.computation = "os.system('rm -rf /')";
  assert.equal((await attest.runComputation(injected)).verdict, "invalid");
});

test("daas runtime is explicitly unavailable, never prose", async () => {
  computation("computations/daas", { runtime: "daas" });
  const r = await attest.runComputation(store.getConcept("computations/daas"));
  assert.equal(r.verdict, "unavailable");
  assert.match(r.reason, /runtime_unavailable/);
  assert.equal(r.receipt, undefined);
});

test("missing runtime is invalid at run time and an error in lint", async () => {
  computation("computations/noruntime", { runtime: undefined });
  assert.equal((await attest.runComputation(store.getConcept("computations/noruntime"))).verdict, "invalid");
  const lint = lintBundle(path.join(tmp, "knowledge"));
  assert.ok(lint.diagnostics.some((d) => d.ruleId === "attested-missing-runtime" && d.severity === "error"));
});

test("runs are audited and the latest verdict drives the read model", async () => {
  const c = store.getConcept("computations/total");
  const r = await attest.runAndRecord(c);
  assert.equal(r.verdict, "attested");
  const latest = attest.latestAttestation("computations/total");
  assert.equal(latest.verdict, "attested");
  assert.ok(latest.computedAt);
  const bad = await attest.runAndRecord(store.getConcept("computations/notes"), { type: 9 });
  assert.equal(bad.verdict, "invalid");
  assert.equal(attest.latestAttestation("computations/notes").verdict, "invalid");
});

test("lint enforces computation structure", () => {
  const lint = lintBundle(path.join(tmp, "knowledge"));
  const rules = lint.diagnostics.map((d) => `${d.severity}:${d.ruleId}`);
  assert.ok(rules.includes("error:attested-missing-runtime"));
  assert.ok(rules.includes("warning:attested-unknown-runtime") === false, "daas is a known runtime");
  assert.ok(lint.errorCount >= 1);
});

test("search hit carries attestation verdict", () => {
  const hits = store.searchConcepts("computations/total");
  const hit = hits.find((h) => h.id === "computations/total");
  assert.ok(hit);
  assert.equal(hit.attested, "attested");
  assert.ok(hit.computedAt);
});

test.after(() => {
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
});
