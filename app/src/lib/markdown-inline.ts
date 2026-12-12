// Inline link parsing for the app's assistant-text renderer (openspec:
// align-app-markdown-links-and-shared-parsing 1.1–1.3).
//
// Pure and dependency-free — the FileRef import is type-only and erased, so
// `node --test` can load this module without the app's node_modules tree.
// The two SHARED rules are injected by the caller rather than copied here:
// `safeHref` (core: the URL trust boundary — javascript:/data: never pass) and
// `fileLinkRef` (core: href → workspace file reference, the chip rule). A local
// copy of either would drift from the clients that already share them.
//
// Grammar is deliberately as narrow as the renderer's old backtick split:
//   code span: one backtick pair with a non-empty body (`x`)
//   link:      [text](href), href without whitespace or ")"
// Everything unterminated stays literal text — that is what keeps a streaming
// `[text](htt` from crashing the transcript before the link settles.

import type { FileRef } from "@platform/core";

export type InlineSegment =
  | { kind: "text"; text: string }
  | { kind: "code"; text: string }
  /** A link whose href names a produced/workspace file — render as a chip. */
  | { kind: "file"; text: string; fileRef: FileRef }
  /** Any other safe link — render tappable, tap copies the href. */
  | { kind: "link"; text: string; href: string };

export interface InlineLinkRules {
  /** Core `safeHref`: "" for a rejected scheme, the href otherwise. */
  safeHref: (href: string) => string;
  /** Core `fileLinkRef`: the file an href names, or null. */
  fileRef: (href: string, workspace: string | null) => FileRef | null;
  /** The agent workspace the file rule resolves against (may be null). */
  workspace: string | null;
}

// Same shape the renderer has always split on: single backtick, non-empty
// body, no nesting — kept identical so code spans do not change behaviour.
const CODE_SPAN = /`([^`]+)`/;
// A markdown inline link; the href stops at the first whitespace or ")".
const LINK = /\[([^\]\n]+)\]\(([^)\s]+)\)/;

function pushLinks(chunk: string, out: InlineSegment[], rules: InlineLinkRules): void {
  let rest = chunk;
  while (rest.length > 0) {
    const m = LINK.exec(rest);
    if (!m) break;
    if (m.index > 0) out.push({ kind: "text", text: rest.slice(0, m.index) });
    const label = m[1] ?? "";
    const href = rules.safeHref(m[2] ?? "");
    if (!href) {
      // Trust boundary: a rejected scheme is never a target. The token stays
      // literal and inert rather than silently vanishing from the transcript.
      out.push({ kind: "text", text: m[0] });
    } else {
      const fileRef = rules.fileRef(href, rules.workspace);
      // The file rule wins over the copy rule: a produced file is a chip even
      // when its href is also a perfectly safe URL.
      out.push(fileRef ? { kind: "file", text: label, fileRef } : { kind: "link", text: label, href });
    }
    rest = rest.slice(m.index + m[0].length);
  }
  if (rest) out.push({ kind: "text", text: rest });
}

export function parseInlineLinks(md: string, rules: InlineLinkRules): InlineSegment[] {
  const segments: InlineSegment[] = [];
  // Alternating plain/code runs by construction: split keeps the capture
  // group at odd indexes, and only plain runs may host a link.
  md.split(CODE_SPAN).forEach((chunk, i) => {
    if (i % 2 === 1) segments.push({ kind: "code", text: chunk });
    else pushLinks(chunk, segments, rules);
  });
  return segments;
}
