// ── chat-kit package-name import guard ──────────────────────────────────────
//
// A static named import from "@finddatatechnology/chat-kit" resolves against
// the PUBLISHED package pinned in web/package.json, not the in-tree source.
// When the in-tree `packages/chat-kit/src` exports a symbol the published dist
// does not, importing it by package name breaks the web build with
// "X is not exported" before any image can ship.
//
// Adoption now imports from the package name everywhere (0.1.3 publishes
// ChatHeader/AssistantTurn/...). This test still pins the line: only symbols in
// the published export set may be imported by package name; source-path imports
// are tolerated for a future pre-publish iteration.
//
//   node --test scripts/test-chat-kit-package-imports.mjs

import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PKG = "@finddatatechnology/chat-kit";

// package/dist/index.d.ts of the published version web/package.json pins
// (^0.1.3 → npm 0.1.3). Bump this list when a published version adds exports.
export const PUBLISHED_EXPORTS = new Set([
  // values
  "MessageBubble",
  "ComposerShell",
  "AssistantTurn",
  "UserTurn",
  "ToolBlock",
  "Composer",
  "ControlStrip",
  "ChatHeader",
  "ActionCard",
  "useConversationSnapshot",
  "Welcome",
  "StatusLine",
  "SiteCopilot",
  "buildWindowSession",
  "Try",
  // types
  "BubbleRole",
  "AssistantTurnLabels",
  "AssistantTurnProps",
  "TurnBlockLike",
  "TurnLike",
  "UserTurnLabels",
  "UserTurnProps",
  "ToolBlockLike",
  "ToolBlockState",
  "ToolBlockLabels",
  "ToolBlockPreview",
  "ToolBlockProps",
  "ComposerProps",
  "ControlStripProps",
  "ControlStripController",
  "ControlStripModel",
  "ControlStripMessage",
  "ControlStripPendingKind",
  "ControlStripLabels",
  "ChatHeaderProps",
  "ChatHeaderSlice",
  "ChatHeaderCluster",
  "ChatHeaderLabels",
  "ActionCardProps",
  "ActionCardLabels",
  "ActionCardTransport",
  "ActionOutcome",
  "ActionProposal",
  "ActionFieldError",
  "UserFilledArg",
  "UserValue",
  "ConversationController",
  "ConversationSnapshot",
  "ConversationStatus",
  "SendOptions",
  "WelcomeSuggestion",
  "SiteCopilotProps",
  "SiteCopilotLocation",
  "WindowSession",
  "WindowSessionInput",
  "WindowPlacement",
  "WindowIdentityKind",
  "WindowQuotaSource",
  "WindowColorScheme",
  "WindowTheme",
  "WindowHostBar",
  "TryTarget",
  "TryTargetKind",
  "TryIntent",
]);

// Named imports resolved against the package name that the published dist does
// not export. Source-path and relative imports are intentionally ignored.
export function packageImportViolations(source, published = PUBLISHED_EXPORTS) {
  const found = [];
  const re = /import\s+(?:type\s+)?\{([^}]*)\}\s*from\s*["']@finddatatechnology\/chat-kit["']/g;
  for (const match of source.matchAll(re)) {
    for (const raw of match[1].split(",")) {
      const spec = raw.trim().replace(/^type\s+/, "");
      if (!spec) continue;
      const name = spec.split(/\s+as\s+/)[0].trim();
      if (!published.has(name)) found.push(name);
    }
  }
  return found;
}

function webSources(dir = path.join(REPO, "web", "src")) {
  const files = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) files.push(...webSources(full));
    else if (/\.(ts|tsx)$/.test(entry.name)) files.push(full);
  }
  return files;
}

test("web/src only imports published symbols from the chat-kit package name", () => {
  const offenders = [];
  for (const file of webSources()) {
    const names = packageImportViolations(readFileSync(file, "utf8"));
    if (names.length) offenders.push(`${path.relative(REPO, file)}: ${names.join(", ")}`);
  }
  assert.deepEqual(
    offenders,
    [],
    `static import of symbol(s) the published ${PKG} does not export. ` +
      `Publish a version that exports them and bump web/package.json + PUBLISHED_EXPORTS.`,
  );
});

test("guard fires on an unexported symbol and passes the current conventions", () => {
  // The exact break this guards against.
  assert.deepEqual(
    packageImportViolations(
      'import { NotPublished } from "@finddatatechnology/chat-kit";',
    ),
    ["NotPublished"],
  );
  // Published symbol, aliased and type-prefixed — allowed.
  assert.deepEqual(
    packageImportViolations(
      'import { MessageBubble as KitMessageBubble } from "@finddatatechnology/chat-kit";\n' +
        'import type { BubbleRole } from "@finddatatechnology/chat-kit";',
    ),
    [],
  );
  // Source-path adoption imports are the sanctioned escape hatch — ignored.
  assert.deepEqual(
    packageImportViolations(
      'import { ChatHeader } from "../../../../packages/chat-kit/src/ChatHeader";',
    ),
    [],
  );
});
