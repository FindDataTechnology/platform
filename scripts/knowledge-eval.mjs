// Knowledge retrieval evaluation v2 (openspec: knowledge-retrieval-tuning).
//
// Adds per-language metrics, structural reachability diagnostics, and a
// slots=0 vs slots=1 comparison. Deterministic; writes nothing to the bundle.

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
const { splitFrontmatter, conceptIdFromRel, extractLinks, resolveLink, relFromConceptId } = await import("../knowledge-okf.js");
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

function neighboursOf(id) {
  const concept = store.getConcept(id);
  if (!concept) return new Set();
  return new Set(
    extractLinks(concept.body)
      .map((l) => resolveLink(relFromConceptId(id), l.target))
      .filter((r) => r.kind === "concept")
      .map((r) => r.id)
      .concat((concept.backlinks || []).map((b) => b.fromId)),
  );
}

function evaluate(questions, slots) {
  process.env.KNOWLEDGE_EXPANSION_SLOTS = String(slots);
  const trust = { "human-reviewed": 0, "machine-confirmed": 0, unverified: 0, other: 0 };
  let recall5 = 0;
  let citation = 0;
  let expansionHits = 0;
  let totalHits = 0;
  let structuralRecall = 0;
  const byLang = {};
  const perQuestion = [];

  for (const q of questions) {
    const lang = q.lang || "unknown";
    if (!byLang[lang]) byLang[lang] = { questions: 0, recall5: 0, citation: 0 };
    byLang[lang].questions++;
    const hits5 = store.searchConcepts(q.question, { limit: 5 });
    const hits10 = store.searchConcepts(q.question, { limit: 10 });
    const ids5 = hits5.map((h) => h.id);
    const ids10 = hits10.map((h) => h.id);
    const hit5 = (q.expected || []).some((id) => ids5.includes(id));
    const cite = (q.expected || []).some((id) => ids10.includes(id));
    if (hit5) { recall5++; byLang[lang].recall5++; }
    if (cite) { citation++; byLang[lang].citation++; }

    const matched = hits5.filter((h) => (q.expected || []).includes(h.id));
    if (hit5 && matched.length && matched.every((h) => h.expansion)) structuralRecall++;

    const directTop3 = hits5.filter((h) => !h.expansion && h.scope !== "team").slice(0, 3);
    const reachable = new Set();
    for (const h of directTop3) for (const n of neighboursOf(h.id)) reachable.add(n);
    const reachableByLink = (q.expected || []).some((id) => reachable.has(id));
    const expanded = (q.expected || []).some((id) => hits5.some((h) => h.id === id && h.expansion));
    const expansionRank = (q.expected || [])
      .map((id) => hits5.findIndex((h) => h.id === id && h.expansion))
      .filter((i) => i >= 0);
    const reachableButUnhit = reachableByLink && !hit5;

    for (const h of hits5) {
      totalHits++;
      if (h.expansion) expansionHits++;
      trust[h.trust] = (trust[h.trust] || 0) + 1;
    }
    perQuestion.push({
      id: q.id,
      lang,
      expected: q.expected,
      top5: ids5,
      recall5: hit5,
      citation: cite,
      reachableByLink,
      expanded,
      expansionRank: expansionRank.length ? Math.min(...expansionRank) : null,
      reachableButUnhit,
    });
  }

  const round = (x) => Number(x.toFixed(4));
  return {
    slots,
    questions: questions.length,
    recall5: round(recall5 / questions.length),
    citationHit: round(citation / questions.length),
    structuralRecall: round(structuralRecall / questions.length),
    expansionShare: totalHits ? round(expansionHits / totalHits) : 0,
    trustMix: trust,
    byLanguage: Object.fromEntries(
      Object.entries(byLang).map(([lang, v]) => [
        lang,
        { questions: v.questions, recall5: round(v.recall5 / v.questions), citationHit: round(v.citation / v.questions) },
      ]),
    ),
    perQuestion,
  };
}

const slots0 = evaluate(fixtures, 0);
const slots1 = evaluate(fixtures, 1);
const report = { bundle: bundleDir, concepts: ids.size, questions: fixtures.length, slots0, slots1 };
console.log(`[knowledge-eval] concepts=${report.concepts} questions=${fixtures.length}`);
console.log(`[knowledge-eval] slots0 recall@5=${slots0.recall5} citation=${slots0.citationHit} structuralRecall=${slots0.structuralRecall}`);
console.log(`[knowledge-eval] slots1 recall@5=${slots1.recall5} citation=${slots1.citationHit} structuralRecall=${slots1.structuralRecall}`);
console.log(`[knowledge-eval] byLanguage=${JSON.stringify(slots1.byLanguage)}`);
if (jsonOut) fs.writeFileSync(path.resolve(jsonOut), JSON.stringify(report, null, 2) + "\n");
else console.log(JSON.stringify(report, null, 2));
