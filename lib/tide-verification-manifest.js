// ── Tide verification manifest + auto-discovered per-blueprint fragments ─────
//
// verification/verification.yaml stays the root manifest. Parallel Tide packets
// must not all edit that single file. Instead each packet owns a disjoint
// fragment under verification/bindings/<blueprint>-<packet>.yaml:
//
//   schema: tide-verification-bindings/1
//   bindings:
//     - id: ...
//
// loadVerificationManifestDocument() merges root + every *.yaml in the sibling
// `bindings/` directory (sorted) and hashes both root and fragments for
// provenance. Duplicate binding ids / scenarios are still rejected by
// validateManifest() on the merged list.

import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { load as loadYaml } from "js-yaml";

export const TIDE_VERIFICATION_BINDINGS_FRAGMENT_SCHEMA = "tide-verification-bindings/1";

const toPosix = (p) => String(p).split(path.sep).join("/");

export function verificationFragmentsDir({ workspace = process.cwd(), manifestPath = "verification/verification.yaml" } = {}) {
  const root = path.resolve(workspace);
  const manifestAbs = path.isAbsolute(manifestPath) ? path.resolve(manifestPath) : path.resolve(root, manifestPath);
  return path.join(path.dirname(manifestAbs), "bindings");
}

export function loadVerificationManifestDocument({ workspace = process.cwd(), manifestPath = "verification/verification.yaml" } = {}) {
  const ws = path.resolve(workspace);
  const manifestAbs = path.isAbsolute(manifestPath) ? path.resolve(manifestPath) : path.resolve(ws, manifestPath);
  const manifestRel = toPosix(path.relative(ws, manifestAbs));
  if (!existsSync(manifestAbs)) {
    return { ok: false, errors: [`manifest missing: ${manifestRel}`], workspace: ws, manifestAbs, manifestRel, fragments: [] };
  }
  let rootDoc;
  const rootRaw = readFileSync(manifestAbs, "utf8");
  try {
    rootDoc = loadYaml(rootRaw);
  } catch (err) {
    return { ok: false, errors: [`manifest YAML unreadable: ${err?.message ?? err}`], workspace: ws, manifestAbs, manifestRel, fragments: [] };
  }
  if (!rootDoc || typeof rootDoc !== "object" || Array.isArray(rootDoc)) {
    return { ok: false, errors: ["manifest must be a YAML object"], workspace: ws, manifestAbs, manifestRel, fragments: [] };
  }

  const dirAbs = verificationFragmentsDir({ workspace: ws, manifestPath });
  const errors = [];
  const fragments = [];
  const fragmentBindings = [];
  const hash = createHash("sha256");
  hash.update(rootRaw);
  if (existsSync(dirAbs)) {
    const stat = statSync(dirAbs);
    if (!stat.isDirectory()) {
      errors.push(`bindings fragments path is not a directory: ${toPosix(path.relative(ws, dirAbs))}`);
    } else {
      const names = readdirSync(dirAbs)
        .filter((n) => n.endsWith(".yaml") || n.endsWith(".yml"))
        .sort();
      for (const name of names) {
        const abs = path.join(dirAbs, name);
        const rel = toPosix(path.relative(ws, abs));
        let raw;
        let doc;
        try {
          raw = readFileSync(abs, "utf8");
          doc = loadYaml(raw);
        } catch (err) {
          errors.push(`fragment ${rel} YAML unreadable: ${err?.message ?? err}`);
          continue;
        }
        if (!doc || typeof doc !== "object" || Array.isArray(doc)) {
          errors.push(`fragment ${rel}: must be a YAML object`);
          continue;
        }
        if (doc.schema !== TIDE_VERIFICATION_BINDINGS_FRAGMENT_SCHEMA) {
          errors.push(`fragment ${rel}: schema must be ${TIDE_VERIFICATION_BINDINGS_FRAGMENT_SCHEMA}`);
          continue;
        }
        if (!Array.isArray(doc.bindings)) {
          errors.push(`fragment ${rel}: bindings must be an array`);
          continue;
        }
        hash.update(`\n---fragment:${rel}\n`);
        hash.update(raw);
        fragments.push({ file: rel, bindingCount: doc.bindings.length });
        for (const b of doc.bindings) fragmentBindings.push(b);
      }
    }
  }
  if (errors.length > 0) {
    return { ok: false, errors, workspace: ws, manifestAbs, manifestRel, fragments };
  }
  const rootBindings = Array.isArray(rootDoc.bindings) ? rootDoc.bindings : [];
  const merged = { ...rootDoc, bindings: [...rootBindings, ...fragmentBindings] };
  return {
    ok: true,
    errors: [],
    workspace: ws,
    manifestAbs,
    manifestRel,
    manifestSha256: hash.digest("hex"),
    raw: merged,
    rootRaw: rootDoc,
    fragments,
  };
}
