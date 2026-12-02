#!/usr/bin/env node
// ── chat-kit rendering gate (openspec: unify-conversation-surface, task 8.2) ──
//
// The conversation presentation lives in exactly one place:
// web/src/components/chat-kit/. This gate fails when a second copy appears:
//   second-markdown  — a file outside chat-kit imports `react-markdown` or
//                      defines its own `renderMarkdown` renderer
//   second-component — a file outside chat-kit defines one of the kit's
//                      signature components (MessageBubble, Markdown, cards…)
//
// Accounted exceptions (do NOT "fix" by excluding the file):
//   knowledge/KnowledgeWorkspace.tsx — the Markdown *authoring* editor, not a
//     conversation renderer. It predates the kit and renders the user's draft,
//     so it is not a second chat Markdown. Any new entry here needs the same
//     "this is not a conversation surface" justification.
//   fd-wanxing/wanxing-web/src/chat-core.js — the only host-local renderer.
//     @finddatatechnology/chat-kit@0.1.3 ships NO Markdown renderer, so the
//     outward windows still render through this shared parser. Its allowlist
//     retires when the kit ships a Markdown block; adding another renderer or
//     moving this one outside that file fails the gate.
//
// Usage: node scripts/check-chat-kit-single-source.mjs [root]
// Exits 1 on a violation, 0 otherwise.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_ROOT = path.resolve(here, "../web/src");

export const KIT_DIR = "components/chat-kit/";
export const MARKDOWN_EXCEPTIONS = new Set(["components/knowledge/KnowledgeWorkspace.tsx"]);
// Keyed by the host src root this scanner is pointed at; callers outside
// fd-wanxing get NO exception for a local `renderMarkdown` definition.
export const HOST_MARKDOWN_ALLOWLIST = new Map([["wanxing-web/src", new Set(["chat-core.js"])]]);
export const KIT_COMPONENTS = [
  "MessageBubble",
  "UserTurn",
  "AssistantTurn",
  "ToolBlock",
  "ThinkingBlock",
  "SkillBlock",
  "ActivityGroup",
  "ActionCard",
  "QuestionCard",
  "InputRequestCard",
  "FieldControl",
  "Markdown",
];

const COMPONENT_RE = new RegExp(
  `\\b(?:export\\s+)?(?:function|const)\\s+(?:${KIT_COMPONENTS.join("|")})\\b`,
);
// A second IMPLEMENTATION is the debt; call sites of an imported renderer are
// not. `renderMarkdown` is only matched where it is defined.
const RENDER_MARKDOWN_RE =
  /\b(?:export\s+)?(?:async\s+)?function\s+renderMarkdown\s*\(|\b(?:const|let|var)\s+renderMarkdown\s*=/;

function walk(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name === "dist") continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else if (/\.(ts|tsx|js|jsx|mjs)$/.test(entry.name)) out.push(full);
  }
  return out;
}

/** @returns {{file: string, rule: string, detail: string}[]} */
export function scanChatKitSingleSource(root = DEFAULT_ROOT) {
  const violations = [];
  const absRoot = path.resolve(root);
  const hostKey =
    path.basename(absRoot) === "src" && path.basename(path.dirname(absRoot)) === "wanxing-web"
      ? "wanxing-web/src"
      : null;
  const hostMarkdownAllowed = hostKey ? HOST_MARKDOWN_ALLOWLIST.get(hostKey) : null;
  for (const full of walk(absRoot)) {
    const rel = path.relative(absRoot, full).split(path.sep).join("/");
    if (rel.startsWith(KIT_DIR)) continue;
    const body = fs.readFileSync(full, "utf8");
    if (/from\s+["']react-markdown["']/.test(body) && !MARKDOWN_EXCEPTIONS.has(rel)) {
      violations.push({ file: rel, rule: "second-markdown", detail: "imports react-markdown outside chat-kit" });
    }
    if (RENDER_MARKDOWN_RE.test(body) && !hostMarkdownAllowed?.has(rel)) {
      violations.push({ file: rel, rule: "second-markdown", detail: "defines renderMarkdown outside chat-kit" });
    }
    const match = body.match(COMPONENT_RE);
    if (match) {
      violations.push({ file: rel, rule: "second-component", detail: `defines ${match[1] ?? match[0].trim()}` });
    }
  }
  return violations;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = process.argv[2] ? path.resolve(process.argv[2]) : DEFAULT_ROOT;
  const violations = scanChatKitSingleSource(root);
  for (const v of violations) console.error(`${v.rule}: ${v.file} — ${v.detail}`);
  if (violations.length > 0) {
    console.error(`\nchat-kit single-source gate: ${violations.length} violation(s)`);
    process.exit(1);
  }
  console.log("chat-kit single-source gate: ok");
}
