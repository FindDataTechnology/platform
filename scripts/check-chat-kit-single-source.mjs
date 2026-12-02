#!/usr/bin/env node
// ── chat-kit rendering gate (openspec: unify-conversation-surface, task 8.2) ──
//
// The conversation presentation lives in exactly one place:
// web/src/components/chat-kit/. This gate fails when a second copy appears:
//   second-markdown  — a file outside chat-kit imports `react-markdown`
//   second-component — a file outside chat-kit defines one of the kit's
//                      signature components (MessageBubble, Markdown, cards…)
//
// Accounted exceptions (do NOT "fix" by excluding the file):
//   knowledge/KnowledgeWorkspace.tsx — the Markdown *authoring* editor, not a
//     conversation renderer. It predates the kit and renders the user's draft,
//     so it is not a second chat Markdown. Any new entry here needs the same
//     "this is not a conversation surface" justification.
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

function walk(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name === "dist") continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else if (/\.(ts|tsx)$/.test(entry.name)) out.push(full);
  }
  return out;
}

/** @returns {{file: string, rule: string, detail: string}[]} */
export function scanChatKitSingleSource(root = DEFAULT_ROOT) {
  const violations = [];
  for (const full of walk(root)) {
    const rel = path.relative(root, full).split(path.sep).join("/");
    if (rel.startsWith(KIT_DIR)) continue;
    const body = fs.readFileSync(full, "utf8");
    if (/from\s+["']react-markdown["']/.test(body) && !MARKDOWN_EXCEPTIONS.has(rel)) {
      violations.push({ file: rel, rule: "second-markdown", detail: "imports react-markdown outside chat-kit" });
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
