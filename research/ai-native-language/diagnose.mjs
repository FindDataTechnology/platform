#!/usr/bin/env node
// AI-native language kernel checker + dialect extension seam (research prototype).
// Pure API: diagnose(text, { dialect }) -> Diagnostic[]; parse/ParseError/evaluateBound re-exported.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { evaluateBound, ParseError, parse } from "./parser.mjs";

export { evaluateBound, ParseError, parse };
export const DIAGNOSTIC_CODES = Object.freeze(["MODALITY_AMBIGUOUS", "BOUND_UNSPECIFIED", "DIALECT_LEAK"]);

const REGISTERED_DIALECTS = new Map(); // constructId -> { id, concepts: string[] }
const INTERVAL_LITERAL_RE = /以上|以下|超过|不超过|数额较大|至[0-9一二三四五六七八九十]+/;

/** Register a dialect construct in the extension registry (kernel text never changes). */
export function registerDialectConstruct(constructId, { concepts = [] } = {}) {
  if (typeof constructId !== "string" || !constructId.trim()) throw new Error("registerDialectConstruct: constructId is required");
  const list = Array.isArray(concepts) ? concepts.filter((c) => typeof c === "string" && c.trim()) : [];
  const entry = { id: constructId.trim(), concepts: [...new Set([constructId.trim(), ...list])] };
  REGISTERED_DIALECTS.set(entry.id, entry);
  return entry;
}

/** Normalize an extension declaration without mutating kernel specs. */
export function createDialectExtension({ name = "dialect", constructs = [] } = {}) {
  const input = Array.isArray(constructs)
    ? constructs
    : Object.entries(constructs ?? {}).map(([id, v]) => ({ id, ...(v && typeof v === "object" ? v : {}) }));
  const normalized = input.map((c) => {
    if (typeof c === "string") return { id: c, concepts: [c] };
    const id = String(c?.id ?? "").trim();
    if (!id) throw new Error("createDialectExtension: construct id is required");
    const concepts = Array.isArray(c.concepts) ? c.concepts.filter((x) => typeof x === "string" && x.trim()) : [];
    return { id, concepts: [...new Set([id, ...concepts])] };
  });
  return { name, constructs: normalized };
}

function dialectAllowed(dialect) {
  const allowed = new Set();
  const conceptsById = new Map();
  for (const [id, entry] of REGISTERED_DIALECTS) conceptsById.set(id, entry.concepts);
  if (!dialect) return { allowed, conceptsById };
  const list = Array.isArray(dialect.constructs)
    ? dialect.constructs
    : dialect.constructs && typeof dialect.constructs === "object"
      ? Object.entries(dialect.constructs).map(([id, v]) => ({ id, ...(v && typeof v === "object" ? v : {}) }))
      : [];
  for (const c of list) {
    const id = typeof c === "string" ? c : c?.id;
    if (!id) continue;
    allowed.add(id);
    const concepts = typeof c === "object" && Array.isArray(c.concepts) ? c.concepts : [id];
    conceptsById.set(id, [...new Set([id, ...concepts])]);
  }
  for (const id of dialect.allowedConstructs ?? []) allowed.add(id);
  return { allowed, conceptsById };
}

/**
 * Run the three kernel diagnostics. Negative cases (explicit modality, explicit
 * bound, allowed dialect extension) return zero diagnostics — the checker is not
 * a constant-red stub.
 */
export function diagnose(text, { dialect = null } = {}) {
  const ast = parse(text, { dialect });
  const diagnostics = [];
  const { allowed, conceptsById } = dialectAllowed(dialect);
  const allConcepts = [];
  for (const [id, concepts] of conceptsById) for (const concept of concepts) allConcepts.push({ constructId: id, concept });

  for (const clause of ast.clauses) {
    const mod = clause.modality;
    if (mod?.ambiguous) {
      diagnostics.push({
        code: "MODALITY_AMBIGUOUS",
        span: mod.span,
        message: `clause ${clause.id}: modality mixes constructs ${mod.candidates.join(" / ")}; pick one explicit construct`,
        candidates: [...mod.candidates],
        candidateSpans: mod.candidateSpans.map((c) => ({ construct: c.construct, span: { ...c.span } })),
      });
    }

    const hasBoundSubject = Boolean(clause.threshold || clause.range || INTERVAL_LITERAL_RE.test(clause.text?.value ?? ""));
    if (clause.bound.mode === "unspecified" && hasBoundSubject) {
      const span = clause.bound.declared ? clause.bound.span : (clause.threshold?.span ?? clause.range?.span ?? clause.text?.span ?? clause.span);
      diagnostics.push({
        code: "BOUND_UNSPECIFIED",
        span,
        message: `clause ${clause.id}: boundary comparisons must declare bound_inclusive or bound_exclusive explicitly`,
        candidates: ["bound_inclusive", "bound_exclusive"],
      });
    }

    const clauseDialect = clause.dialect?.constructId ?? null;
    const dialectOk = Boolean(clauseDialect && allowed.has(clauseDialect));
    if (clauseDialect && !dialectOk) {
      diagnostics.push({
        code: "DIALECT_LEAK",
        span: clause.dialect.span,
        concept: clauseDialect,
        message: `clause ${clause.id}: dialect construct "${clauseDialect}" is not allowed in the kernel layer`,
      });
    }
    if (!dialectOk && clause.text?.value) {
      const seen = new Set();
      for (const { constructId, concept } of allConcepts) {
        if (concept === constructId) continue; // construct id leak is handled by the dialect field / explicit scan below
        if (seen.has(concept)) continue;
        if (clause.text.value.includes(concept)) {
          seen.add(concept);
          diagnostics.push({
            code: "DIALECT_LEAK",
            span: clause.text.span,
            concept,
            message: `clause ${clause.id}: dialect concept "${concept}" (from ${constructId}) leaked into the kernel layer`,
          });
        }
      }
      // A registered construct id written literally in a kernel clause is also a leak.
      for (const constructId of conceptsById.keys()) {
        if (seen.has(constructId)) continue;
        if (!clauseDialect && clause.text.value.includes(constructId)) {
          seen.add(constructId);
          diagnostics.push({
            code: "DIALECT_LEAK",
            span: clause.text.span,
            concept: constructId,
            message: `clause ${clause.id}: dialect construct "${constructId}" leaked into the kernel layer`,
          });
        }
      }
    }
  }
  return diagnostics;
}

function diagnoseFile(file) {
  const text = fs.readFileSync(file, "utf8");
  try {
    return { ok: true, diagnostics: diagnose(text) };
  } catch (err) {
    if (err instanceof ParseError) return { ok: false, diagnostics: [], error: `${file}: line ${err.line}, column ${err.column}: ${err.message}` };
    throw err;
  }
}

function runSamples(dir) {
  const abs = path.resolve(dir);
  const files = fs.readdirSync(abs).filter((f) => f.endsWith(".ainl")).sort();
  if (files.length === 0) {
    console.error(`diagnose: no .ainl samples in ${abs}`);
    return 1;
  }
  const redCodes = new Set();
  const undisambiguated = [];
  const disambiguated = [];
  for (const name of files) {
    const res = diagnoseFile(path.join(abs, name));
    if (!res.ok) {
      console.error(`FAIL parse ${res.error}`);
      return 1;
    }
    const codes = [...new Set(res.diagnostics.map((d) => d.code))];
    if (name.includes(".undisambiguated.")) {
      undisambiguated.push({ name, diagnostics: res.diagnostics, codes });
      for (const c of codes) redCodes.add(c);
      if (res.diagnostics.length === 0) {
        console.error(`FAIL ${name}: undisambiguated sample must trigger at least one diagnostic`);
        return 1;
      }
      for (const d of res.diagnostics) {
        console.log(`${name}: RED ${d.code}${d.candidates ? ` candidates=${d.candidates.join("|")}` : ""}${d.concept ? ` concept=${d.concept}` : ""} @${d.span.line}:${d.span.column}`);
      }
    } else if (name.includes(".disambiguated.")) {
      disambiguated.push({ name, diagnostics: res.diagnostics });
      if (res.diagnostics.length !== 0) {
        console.error(`FAIL ${name}: disambiguated sample must have zero diagnostics, got ${res.diagnostics.map((d) => d.code).join(",")}`);
        return 1;
      }
      console.log(`${name}: GREEN (0 diagnostics)`);
    } else {
      console.error(`FAIL ${name}: sample name must contain .undisambiguated. or .disambiguated.`);
      return 1;
    }
  }
  const missing = DIAGNOSTIC_CODES.filter((c) => !redCodes.has(c));
  if (missing.length) {
    console.error(`FAIL: undisambiguated samples never triggered codes: ${missing.join(", ")}`);
    return 1;
  }
  if (disambiguated.length === 0) {
    console.error("FAIL: no .disambiguated. samples found");
    return 1;
  }
  console.log(`samples: ${undisambiguated.length} undisambiguated file(s) red across ${DIAGNOSTIC_CODES.length}/${DIAGNOSTIC_CODES.length} codes; ${disambiguated.length} disambiguated file(s) green`);
  console.log("SAMPLES-OK");
  return 0;
}

function main(argv = process.argv.slice(2)) {
  const samplesIdx = argv.indexOf("--samples");
  if (samplesIdx >= 0) {
    const dir = argv[samplesIdx + 1];
    if (!dir) { console.error("diagnose: --samples requires a directory"); return 2; }
    return runSamples(dir);
  }
  const asJson = argv.includes("--json");
  const files = argv.filter((a) => !a.startsWith("--"));
  if (files.length === 0) {
    console.error("usage: diagnose.mjs <file.ainl> [--json] | diagnose.mjs --samples <dir>");
    return 2;
  }
  let exit = 0;
  for (const file of files) {
    const res = diagnoseFile(file);
    if (!res.ok) { console.error(res.error); exit = Math.max(exit, 2); continue; }
    if (asJson) console.log(JSON.stringify({ file, diagnostics: res.diagnostics }, null, 2));
    else if (res.diagnostics.length === 0) console.log(`${file}: OK (0 diagnostics)`);
    else for (const d of res.diagnostics) {
      console.log(`${file}: ${d.code} @${d.span.line}:${d.span.column} ${d.message}`);
    }
    if (res.diagnostics.length > 0) exit = Math.max(exit, 1);
  }
  return exit;
}

const self = fileURLToPath(import.meta.url);
if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(self)) {
  process.exitCode = main();
}
