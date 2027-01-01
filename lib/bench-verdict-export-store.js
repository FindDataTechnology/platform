// ── Bench verdict export file store ──────────────────────────────────────────
//
// The pure document builder lives in lib/bench-verdict-export.js; this module is
// the small persistence layer that writes the machine-readable JSON artifact
// (for CI gates and reports, never a screenshot) atomically to disk and reads
// it back with its schema checked.

import fs from "node:fs";
import path from "node:path";
import {
  BATCH_VERDICT_EXPORT_SCHEMA,
  renderVerdictExportJson,
} from "./bench-verdict-export.js";

/**
 * Write one verdict export document to `outputPath` atomically (temp file in
 * the same directory, then rename). Returns `{ path, bytes, schema }`.
 */
export function writeVerdictExportFile(document, outputPath) {
  if (!document || typeof document !== "object" || Array.isArray(document)) {
    throw new TypeError("writeVerdictExportFile expects an export document");
  }
  if (document.schema !== BATCH_VERDICT_EXPORT_SCHEMA) {
    throw new RangeError(
      `verdict export document has unexpected schema ${JSON.stringify(document.schema ?? null)} ` +
        `(expected ${BATCH_VERDICT_EXPORT_SCHEMA})`,
    );
  }
  const target = String(outputPath ?? "").trim();
  if (!target) {
    throw new RangeError("outputPath is required to write a verdict export file");
  }
  const file = path.resolve(target);
  const text = renderVerdictExportJson(document);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Date.now()}.${Math.random()
    .toString(16)
    .slice(2)}.tmp`;
  try {
    fs.writeFileSync(tmp, text, "utf8");
    fs.renameSync(tmp, file);
  } catch (err) {
    try {
      fs.rmSync(tmp, { force: true });
    } catch {
      // best-effort cleanup only; surface the original write failure
    }
    throw err;
  }
  return {
    path: file,
    bytes: Buffer.byteLength(text, "utf8"),
    schema: document.schema,
  };
}

/** Read and validate a written verdict export file. */
export function readVerdictExportFile(filePath) {
  const target = String(filePath ?? "").trim();
  if (!target) throw new RangeError("filePath is required");
  const file = path.resolve(target);
  let text;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch (err) {
    throw new Error(
      `verdict export unreadable at ${file}: ${err?.message || err}`,
    );
  }
  let doc;
  try {
    doc = JSON.parse(text);
  } catch (err) {
    throw new Error(
      `verdict export at ${file} is not valid JSON: ${err?.message || err}`,
    );
  }
  if (!doc || doc.schema !== BATCH_VERDICT_EXPORT_SCHEMA) {
    throw new Error(
      `verdict export at ${file} has unexpected schema ${JSON.stringify(doc?.schema ?? null)}`,
    );
  }
  return doc;
}