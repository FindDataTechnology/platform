// Knowledge retrieval evaluation (openspec: knowledge-seed-and-eval).
//
// Runs the SAME structure-aware search over a bundle with the committed
// question set. Deterministic: rebuilds the derived index for the bundle and
// writes nothing into the bundle. Output is JSON plus a human summary.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const args = process.argv.slice(2);
const argValue = (name, fallback) => {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};
const bundleDir = path.resolve(argValue("--bundle", process.env.KNOWLEDGE_DIR || "knowledge"));
const fixturesPath = path.resolve(argValue("--fixtures", "scripts/knowledge-eval.fixtures.json"));
const jsonOut = argValue("--json", null);

if (!fs.existsSync(bundleDir)) {
  console.error(`[knowledge-eval] bundle not found: ${bundleDir}`);
  process.exit(2);
}
if (!fs.existsSync(fixturesPath)) {
  console.error(`[knowledge-eval] fixtures not found: ${fixturesPath}`);
  process.exit(2);
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "knowledge-eval-"));
process.env.PLATFORM_DATA_DIR = tmp;
process.env.DB_PATH = path.join(tmp, "app.db");
process.env.KNOWLEDGE_DIR = bundleDir;

const db = await import("../db.js");
const store = await import("../knowledge-store.js");
const { listConceptFiles } = await import("../knowledge-map.js");
const { splitFrontmatter, conceptIdFromRel } = await import("../knowledge-okf.js");
await db.initDb();
store.rebuildIndex();

const ids = new Set();
for (const rel of listConceptFiles(bundleDir)) {
  try {
    const page = splitFrontmatter(fs.readFileSync(path.join(bundleDir, rel), "utf8"));
    if (page.frontmatter?.type) ids.add(conceptIdFromRel(rel));
  } catch {
    // skip
  }
}

const fixtures = JSON.parse(fs.readFileSync(fixturesPath, "utf8")).questions || [];
if (!fixtures.length) {
  console.error("[knowledge-eval] no questions");
  process.exit(2);
}
for (const q of fixtures) {
  for (const id of q.expected || []) {
    if (!ids.has(id)) {
      console.error(`[knowledge-eval] ${q.id}: expected id not in bundle: ${id}`);
      process.exit(2);
    }
  }
}

const trust = { "human-reviewed": 0, "machine-confirmed": 0, unverified: 0, other: 0 };
let recall5 = 0;
let citation = 0;
let expansionHits = 0;
let totalHits = 0;
let structuralRecall = 0;
const perQuestion = [];

for (const q of fixtures) {
  const hits5 = store.searchConcepts(q.question, { limit: 5 });
  const hits10 = store.searchConcepts(q.question, { limit: 10 });
  const ids5 = hits5.map((h) => h.id);
  const ids10 = hits10.map((h) => h.id);
  const hit5 = (q.expected || []).some((id) => ids5.includes(id));
  const cite = (q.expected || []).some((id) => ids10.includes(id));
  if (hit5) recall5++;
  if (cite) citation++;
  const matched = hits5.filter((h) => (q.expected || []).includes(h.id));
  if (hit5 && matched.length && matched.every((h) => h.expansion)) structuralRecall++;
  for (const h of hits5) {
    totalHits++;
    if (h.expansion) expansionHits++;
    trust[h.trust] = (trust[h.trust] || 0) + 1;
  }
  perQuestion.push({ id: q.id, expected: q.expected, top5: ids5, recall5: hit5, citation: cite });
}

const n = fixtures.length;
const report = {
  bundle: bundleDir,
  concepts: ids.size,
  questions: n,
  recall5: Number((recall5 / n).toFixed(4)),
  citationHit: Number((citation / n).toFixed(4)),
  structuralRecall: Number((structuralRecall / n).toFixed(4)),
  expansionShare: totalHits ? Number((expansionHits / totalHits).toFixed(4)) : 0,
  trustMix: trust,
  perQuestion,
};
const summary = [
  `[knowledge-eval] bundle=${bundleDir}`,
  `[knowledge-eval] concepts=${report.concepts} questions=${n}`,
  `[knowledge-eval] recall@5=${report.recall5} citationHit=${report.citationHit} structuralRecall=${report.structuralRecall}`,
  `[knowledge-eval] expansionShare=${report.expansionShare} trust=${JSON.stringify(trust)}`,
].join("\n");
console.log(summary);
if (jsonOut) fs.writeFileSync(path.resolve(jsonOut), JSON.stringify(report, null, 2) + "\n");
else console.log(JSON.stringify(report, null, 2));
