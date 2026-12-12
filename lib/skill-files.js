// lib/skill-files.js — shared skill-package file rules (add-packaged-skills D3).
//
// One definition of "which files a skill package may carry", consumed by every
// surface that must agree: the external-market package parser
// (external-sources.js, 刀二), the pack-manifest validator (both the facet
// publish gate and the cell install gate), the zip upload endpoint, and the
// CLI packager. Living in lib/ (no jszip/js-yaml imports) keeps the validator's
// import graph light — heavyweight adapters depend on this module, never the
// reverse.

// Text extensions stored alongside SKILL.md. Everything else is omitted from
// storage but MUST be listed in whatever preview the entry surface shows
// (omission is visible, not silent).
export const TEXT_EXTENSIONS = new Set([
  "md", "txt", "json", "yaml", "yml", "toml", "csv", "tsv",
  "py", "sh", "bash", "zsh", "js", "mjs", "cjs", "ts", "rb", "pl", "ps1", "bat", "cmd",
  "sql", "html", "css", "ini", "cfg", "conf", "env", "gitignore", "dockerfile", "xml",
]);

// Well-known text filenames without a recognized extension.
const TEXT_FILENAMES = new Set(["Dockerfile", "Makefile"]);

// License files (pack-skill-provenance D4). A vendored skill carries its
// upstream license as a FILE with no extension, so the plain extension test
// classified `LICENSE` as non-text and the materializer dropped it with a
// warn — the one artifact a vendor skill must never lose. Matched
// case-insensitively (upstreams ship `LICENSE`, `License`, `licence`).
export const LICENSE_FILE_NAMES = Object.freeze([
  "license", "licence", "copying", "notice", "unlicense",
  "license-mit", "license-apache", "license-bsd", "license-gpl",
  "license.txt", "license.md", "license.rst",
]);
const LICENSE_NAME_SET = new Set(LICENSE_FILE_NAMES);

export function isLicenseFileName(relPath) {
  const name = String(relPath ?? "").split("/").pop() || "";
  return LICENSE_NAME_SET.has(name.toLowerCase());
}

// Script extensions — files the platform treats as executable-when-run. Used
// for the inventory's script highlight, the pack-install confirm gate, and the
// install report's scriptFiles disclosure (one set, three consumers).
const SCRIPT_EXTENSIONS = new Set([
  "py", "sh", "bash", "zsh", "js", "mjs", "cjs", "ts", "rb", "pl", "ps1", "bat", "cmd",
]);

// Does this relative path name a text file the platform stores? `head` is the
// first ~64 bytes of content: an extensionless file starting with a shebang is
// a script and counts as text (the same sniff 刀二's parser applies).
export function isTextFilePath(relPath, head = null) {
  const name = relPath.split("/").pop() || relPath;
  if (TEXT_FILENAMES.has(name)) return true;
  if (isLicenseFileName(name)) return true;
  const ext = name.includes(".") ? name.split(".").pop().toLowerCase() : "";
  if (TEXT_EXTENSIONS.has(ext)) return true;
  if (!ext && typeof head === "string" && head.startsWith("#!")) return true;
  return false;
}

export function isScriptFilePath(relPath) {
  const name = relPath.split("/").pop() || relPath;
  const ext = name.includes(".") ? name.split(".").pop().toLowerCase() : "";
  return SCRIPT_EXTENSIONS.has(ext);
}

// A package/skill entry path is accepted only when it stays inside the package
// root: no absolute paths, no drive letters, no NUL, no backslash tricks, no
// `..` segments. Returns the normalized relative path or null.
export function safePackagePath(rawPath) {
  if (typeof rawPath !== "string" || !rawPath) return null;
  if (rawPath.includes("\0") || rawPath.includes("\\")) return null;
  if (/^[A-Za-z]:/.test(rawPath)) return null;
  if (rawPath.startsWith("/")) return null;
  const parts = rawPath.split("/").filter((p) => p !== "" && p !== ".");
  if (parts.some((p) => p === "..")) return null;
  if (parts.length === 0) return null;
  return parts.join("/");
}

// The rendered SKILL.md is GENERATED from the entry's content/name/description
// (skill-materialize.renderSkillMd) — a files key whose basename is SKILL.md in
// any casing would clobber it on case-insensitive filesystems (the materializer
// writes the rendered doc first, then the auxiliary tree).
export function isSkillMdCollision(relPath) {
  return /(^|\/)skill\.md$/i.test(relPath);
}

// ── License headers (pack-skill-provenance D4) ──────────────────────────────
//
// A vendored file usually repeats a one-line SPDX header ("SPDX-License-
// Identifier: MIT") at the top. Provenance declares what the upstream said;
// the header is the only in-file evidence that the bytes still match it, so
// both the publish preflight (lib/pack-manifest.js) and the materializer read
// the header through THIS definition — one scan window, one regex.
//
// The scan window is the file head, not the whole body: an SPDX string quoted
// deep inside a doc is a citation, not a header, and treating it as one would
// flag a compliant pack.
export const LICENSE_HEADER_SCAN_CHARS = 2048;

const SPDX_IN_LINE_RE = /SPDX-License-Identifier:[ \t]*([^\s*]+)/g;

/** The SPDX ids a text body's head declares, in first-seen order (deduped).
 *  Trailing punctuation from a comment closer or a `;` is trimmed. */
export function licenseHeaderIds(text) {
  if (typeof text !== "string" || !text) return [];
  const head = text.slice(0, LICENSE_HEADER_SCAN_CHARS);
  const ids = [];
  for (const m of head.matchAll(SPDX_IN_LINE_RE)) {
    const id = m[1].trim().replace(/[;,]+$/, "").replace(/\*+\/$/, "").trim();
    if (id && !ids.includes(id)) ids.push(id);
  }
  return ids;
}

export function hasLicenseHeader(text) {
  return licenseHeaderIds(text).length > 0;
}

/** The first non-empty line of a declared license text, with comment markers
 *  and surrounding punctuation stripped — the anchor a shipped file must
 *  still carry. `null` when the text has no line worth anchoring on. */
export function licenseAnchorLine(text) {
  if (typeof text !== "string") return null;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw
      .replace(/^\s*(?:\/\/|#|--|\*|\/\*|;|<!--)+\s?/, "")
      .replace(/\s*(?:\*\/|-->)\s*$/, "")
      .trim();
    if (line.length >= 4) return line;
  }
  return null;
}

// ── Auxiliary-tree plan (one decision, two consumers) ───────────────────────
//
// What the auxiliary `files` map becomes on disk. The pack validators reject
// the same cases at publish/install time, but a hand-edited DB row can skip
// those layers, so the writer decides again — through this pure function, so
// the decision is testable without touching a filesystem. `reason` values are
// stable tokens; the materializer maps them to its warn lines.
export const AUX_SKIP_REASONS = Object.freeze({
  UNSAFE_PATH: "unsafe_path",
  SKILL_MD: "skill_md_collision",
  NON_TEXT: "non_text",
  OVERSIZED: "oversized",
});

export function planSkillAuxFiles(files, { maxFiles = 64, maxFileChars = 512 * 1024 } = {}) {
  const entries = files && typeof files === "object" ? Object.entries(files) : [];
  if (entries.length > maxFiles) {
    // Fail the whole aux set rather than writing a partial tree that would
    // read as a complete skill while silently missing files.
    return {
      write: [],
      skipped: entries.map(([path]) => ({ path, reason: AUX_SKIP_REASONS.OVERSIZED, detail: "too_many_files" })),
      refused: { reason: "too_many_files", count: entries.length, maxFiles },
    };
  }
  const write = [];
  const skipped = [];
  for (const [relPath, text] of entries) {
    const clean = safePackagePath(relPath);
    if (!clean) {
      skipped.push({ path: String(relPath), reason: AUX_SKIP_REASONS.UNSAFE_PATH });
      continue;
    }
    if (isSkillMdCollision(clean)) {
      skipped.push({ path: clean, reason: AUX_SKIP_REASONS.SKILL_MD });
      continue;
    }
    const body = String(text ?? "");
    if (!isTextFilePath(clean, body.slice(0, 64))) {
      skipped.push({ path: clean, reason: AUX_SKIP_REASONS.NON_TEXT });
      continue;
    }
    if (body.length > maxFileChars) {
      skipped.push({ path: clean, reason: AUX_SKIP_REASONS.OVERSIZED });
      continue;
    }
    write.push({ path: clean, body });
  }
  return { write, skipped, refused: null };
}
