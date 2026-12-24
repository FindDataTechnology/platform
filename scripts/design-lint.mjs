#!/usr/bin/env node
// ── design-lint: the color-discipline ratchet gate (web-design-system) ───────
//
// Six rules, scanned over web/src/pages/** and web/src/components/** with the
// shared ui/ primitives directory EXEMPT (primitives own the one place literal
// values may live):
//   hex-color          #rgb/#rrggbb literals outside a tailwind arbitrary value
//   raw-rgba           rgba( written inline instead of a token
//   tw-arbitrary-color bg-[#..] / text-[oklch(..)] literal-color arbitrary
//                      values; -[var(...)] and color-mix(in .., var(..)) are
//                      exempt (they reference the theme)
//   named-color        Tailwind NAMED palette shades (bg-emerald-500, text-amber-600,
//                      bg-blue-400 …) — the "rainbow" tell: a state color invented
//                      locally instead of the status vocabulary. Theme tokens carry
//                      no numeric shade, so family+shade is an unambiguous signal.
//   side-tab-border    border-l-2..9 / border-[lr]-[Npx] (>=2px) — the
//                      "AI UI" side-tab tell; 1px hairline allowed
//   native-confirm     native confirm/prompt dialogs — window.confirm(,
//                      bare confirm(, window.prompt( and bare prompt(; batch ③
//                      migrates these to the themed ConfirmDialog/PromptDialog
//   tiny-control       a button/hit target authored below the 28px floor: `py-0.5`+text-xs,
//                      `px-2 py-0.5`, `text-[10px]` inside a button, or an explicit
//                      `h-5`/`h-6`. The floor exists because a 22px mouse target is a
//                      miss (unify-workbench-ui: 379/452 buttons on one page meas）
//   second-markdown    a file outside components/chat-kit/ imports react-markdown
//                      or defines its own renderMarkdown (host exception for
//                      fd-wanxing/src/chat-core.js lives in the scanner)
//   second-component   a file outside components/chat-kit/ defines one of the kit's
//                      signature components (MessageBubble, Markdown, cards…)
//                      — the conversation presentation has exactly ONE source
//                      (unify-conversation-surface 8.2 gate, folded into this
//                      ratchet at 3.3; logic lives in check-chat-kit-single-source.mjs)
//   unavailable-bypass-stateskit  a hand-rolled SourceError/StaleNotice presenter, a
//                      literal "共 0 个", or an error/unreachable branch concluding
//                      "暂无/未接/未配置" instead of StatesKit.UnavailableState
//   unknown-mapped-to-neutral  `unknown: "neutral"` (or a `?? "neutral"` fallback on
//                      an unknown-valued line) — unknown must stay `unknown`
//
// frozen-old-primitive (component-library-base-ui 5.2) — a SECOND judgment, not
// part of scanText's per-file counts:
//   The old local primitives in web/src/components/ui are FROZEN. A page or
//   component may keep the `@/components/ui/<x>` imports it already has — those
//   are pinned in FROZEN_OLD_PRIMITIVE below and may only shrink — but a NEW
//   import fails the gate and names the file. Migrated surfaces talk to
//   @finddatatechnology/facet-components instead.
//   The pin is a per-file SET of specifiers, not a count, because "new" means
//   "a primitive this surface did not reference before" — measured on a real
//   copy of ResourcesPage.tsx, dropping `page-shell` and adding `dialog` keeps
//   the count at 2 while introducing a brand-new reference, and a count-only
//   pin printed "no new violations." with rc 0.
//   Why the pin lives HERE and not in design-lint-baseline.json: --update-baseline
//   rewrites that file wholesale from the current scan, so one run would launder
//   every new import into "allowed". A freeze list is a hand-edited, one-line-at-
//   a-time, downward-only artifact. It also keeps scanText pure — the per-file
//   counts (and therefore the existing shipped baseline) are untouched.
//   Scope = web/src/pages/** + web/src/components/**, with components/ui itself
//   exempt (that directory IS the frozen set). Known gap, stated so it is not
//   mistaken for coverage: the app shell (web/src/App.tsx, main.tsx) sits outside
//   that scope, so an old-primitive import added there is not caught yet.
//
// Ratchet semantics (scripts/design-lint-baseline.json):
//   baseline maps "<file>" -> { "<rule>": allowedCount }.
//   A scan FAILS when a file+rule count EXCEEDS the baseline (or appears in a
//   file with no baseline entry). Counts BELOW baseline are fine — the gate
//   prints a "tighten" hint. This is the same posture as the xingyan
//   ai_readable_check ratchet: block new debt, reward paying old debt down.
//
// Accounted exceptions (do NOT "fix" these by excluding the file):
//   web/src/components/bots/BotPlatformIcons.tsx — hex-color. These are
//     third-party BRAND colors (Telegram blue, Feishu cyan, WeChat green,
//     Slack aubergine, Mattermost indigo…), not UI state colors. A brand mark
//     does not change with the theme and does not mean a runtime state, so it
//     must not become a design token. The file stays scanned; the count is
//     recorded so a stowaway *extra* hex still trips the gate.
//   web/src/components/{EChart,FleetGraph,FleetConfigBar,PreviewDrawer,
//     RunTimeline}.tsx — hex-color. Chart/canvas/SVG surfaces take resolved
//     colors, not classes; migrating them onto cssVar() is tracked separately
//     and the counts only move down.
//
// Usage:
//   node scripts/design-lint.mjs                 full tree vs baseline
//   node scripts/design-lint.mjs --changed       only git-diff files (HEAD+staged+untracked)
//   node scripts/design-lint.mjs --json          machine output
//   node scripts/design-lint.mjs --update-baseline  rewrite baseline from current scan
//   node scripts/design-lint.mjs --fixture <dir> [file...]  scan a fixture dir (tests)
//   node scripts/design-lint.mjs --src <dir>     scan an alternate web/src root (tests)
//
// Exits 1 on new debt, 0 otherwise.

import fs from "node:fs";
import { isEntrypoint } from "./lib/entrypoint.mjs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { scanChatKitSingleSource } from "./check-chat-kit-single-source.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "..");
const BASELINE_PATH = path.join(here, "design-lint-baseline.json");

// tiny-control judges HIT TARGETS, not any node that happens to carry a small
// class. py-0.5 is always below the 28px floor; h-5/h-6 only without a
// min-h-* floor. text-[10px] belongs to hardcoded-micro-label, not here.
const TINY_PY = /\bpy-0\.5\b/g;
const TINY_H = /\b(?:h-5|h-6)\b/g;
// A file-level opt-out for colors that are resolved values, not UI tokens
// (SVG/canvas/chart nodes cannot take Tailwind classes). Audit: grep the marker.
const HEX_ALLOW = /\/\/\s*design-lint-allow\s+hex-color\b/;

/** Minimal JSX start/close tag scan. No parser: it tracks quotes and brace
 *  depth so `onClick={() => …}` does not end at the arrow's `>`.
 *  shortcut: regex/JSX edge cases inside attributes may be missed. */
function* jsxTags(text) {
  for (let i = 0; i < text.length; i++) {
    if (text[i] !== "<") continue;
    const prev = text[i - 1] || "";
    // `a < b` / `Array<T>` — a lone `<`; but `</` is ALWAYS a close tag, even
    // when JSX text runs flush into it (`>ok</button>`), and dropping it leaves
    // the open frame on the stack so later siblings inherit "inside an
    // interactive ancestor" (measured: a badge after a button counted).
    if (/[A-Za-z0-9_$]/.test(prev) && text[i + 1] !== "/") continue;
    if (text[i + 1] === "/") {
      const m = /^<\/\s*([A-Za-z][\w.-]*)/.exec(text.slice(i));
      if (m) yield { close: m[1] };
      continue;
    }
    const open = /^<([A-Za-z][\w.-]*)/.exec(text.slice(i));
    if (!open) continue;
    const after = text.slice(i + open[0].length);
    if (!/^[\s>/{A-Za-z_]/.test(after)) continue; // not a tag (e.g. `a < b)`)
    let depth = 0, quote = "", end = -1;
    for (let k = i + open[0].length; k < text.length; k++) {
      const ch = text[k];
      if (quote) {
        if (ch === quote && text[k - 1] !== "\\") quote = "";
        continue;
      }
      if (ch === '"' || ch === "'" || ch === "`") quote = ch;
      else if (ch === "{" || ch === "(" || ch === "[") depth++;
      else if (ch === "}" || ch === ")" || ch === "]") depth--;
      // `=>` is an arrow, not the tag end: the `(` of the parameter list was
      // already closed, so the arrow's `>` sits at depth 0 and would end the
      // tag early — which then swallows the real `</tag>` (its `<` follows an
      // identifier) and leaves the frame on the stack, mis-attributing every
      // later sibling as "inside an interactive ancestor".
      else if (ch === ">" && depth === 0 && text[k - 1] !== "=") { end = k; break; }
    }
    if (end < 0) continue;
    const attrs = text.slice(i + open[0].length, end);
    yield { tag: open[1], attrs, selfClosing: attrs.trimEnd().endsWith("/") };
    i = end;
  }
}

const INTERACTIVE_TAGS = new Set(["button", "a", "input", "select", "textarea", "summary"]);
const INTERACTIVE_ROLE = /\brole\s*=\s*(?:"(?:button|tab|menuitem|link|switch|checkbox|radio)"|'(?:button|tab|menuitem|link|switch|checkbox|radio)'|\{\s*["'](?:button|tab|menuitem|link|switch|checkbox|radio)["']\s*\})/;
function isInteractive(tag, attrs) {
  if (INTERACTIVE_TAGS.has(tag.toLowerCase())) return true;
  if (/\bonClick\b/.test(attrs)) return true;
  if (/\b(?:tabIndex|contentEditable)\b/.test(attrs)) return true; // focusable
  return INTERACTIVE_ROLE.test(attrs);
}

/** The className value's inner text (string literal or braced expression). */
function classNameOf(attrs) {
  const m = /\bclassName\s*=\s*/.exec(attrs);
  if (!m) return "";
  const i = m.index + m[0].length;
  const q = attrs[i];
  if (q === '"' || q === "'") {
    const end = attrs.indexOf(q, i + 1);
    return end < 0 ? "" : attrs.slice(i + 1, end);
  }
  if (q === "{") {
    let depth = 0, quote = "";
    for (let k = i; k < attrs.length; k++) {
      const ch = attrs[k];
      if (quote) { if (ch === quote && attrs[k - 1] !== "\\") quote = ""; continue; }
      if (ch === '"' || ch === "'" || ch === "`") quote = ch;
      else if (ch === "{") depth++;
      else if (ch === "}" && --depth === 0) return attrs.slice(i + 1, k);
    }
  }
  return "";
}

function tinyCount(className) {
  let n = (className.match(TINY_PY) || []).length;
  if (!/\bmin-h-/.test(className)) n += (className.match(TINY_H) || []).length;
  return n;
}

export const RULES = [
  "hex-color",
  "raw-rgba",
  "tw-arbitrary-color",
  "named-color",
  "side-tab-border",
  "native-confirm",
  "tiny-control",
  // openspec: web-design-system — micro-labels are script-aware. A label that
  // hardcodes its own tiny size (or re-adds uppercase/tracking on the label
  // roles) defeats the one semantic class and reads broken in Chinese: 10-11px
  // Han strokes mush together and positive tracking pulls the characters apart.
  "hardcoded-micro-label",
  // unify-conversation-surface 3.3: the chat-kit single-source invariant, folded
  // into the same ratchet. Whole-tree (not just pages/components) — the gate
  // logic is reused from check-chat-kit-single-source.mjs, not duplicated.
  "second-markdown",
  "second-component",
  // unify-degraded-source-state: a source that could not be READ must flow
  // through StatesKit.UnavailableState, never a hand-rolled parallel presenter
  // or a fake "共 0 个"/"暂无"/"未接" conclusion.
  "unavailable-bypass-stateskit",
  // distinguish-unknown-status-kind: unknown must stay unknown — mapping it to
  // the ordinary `neutral` kind (or a `?? "neutral"` fallback) erases it.
  "unknown-mapped-to-neutral",
];

// Tailwind named palette families + a numeric shade (theme tokens never take a
// numeric shade, so this cannot collide with bg-primary / text-muted-foreground).
const NAMED_COLOR =
  /\b(?:bg|text|border|ring|fill|stroke|from|via|to|decoration|outline|divide|caret|accent|shadow)-(?:slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)-\d{2,3}\b/g;

// Tailwind color-prop arbitrary values with a literal color payload.
const ARB_COLOR =
  /(?:bg|text|border|ring|fill|stroke|from|via|to|shadow|outline|caret|decoration|accent)-\[[^\]]+\]/g;
const isLiteralArbColor = (m) => {
  const inner = m.slice(m.indexOf("[") + 1, -1).trim();
  if (inner.startsWith("var(") || inner.startsWith("color-mix(")) {
    // color-mix may still smuggle a literal inside — inspect its arguments.
    return /(?:#[0-9a-fA-F]{3,8}|\boklch\(|\bhsla?\(|\brgba?\()/.test(inner);
  }
  return /^(?:#[0-9a-fA-F]{3,8}|oklch\(|hsla?\(|rgba?\()/.test(inner);
};

/**
 * Scan one file's source text. Returns { rule: count }. Pure: usable from
 * tests without touching disk.
 */
/** Blank out JS comments (not strings — see shortcut note in scanText). */
function stripComments(src) {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, " "))
    .replace(/(^|[^:\\])\/\/[^\n]*/g, (m, lead) => lead + " ".repeat(m.length - lead.length));
}

export function scanText(rawText) {
  // A `<button>` written in a COMMENT is documentation, not a control; it used
  // to open an interactive frame that leaked onto every later sibling.
  // shortcut: JS string literals holding JSX-looking text still leak a frame,
  // rare enough to leave (upgrade: a real JSX parser).
  const text = stripComments(rawText);
  const counts = {};
  const bump = (rule, n) => {
    if (n) counts[rule] = (counts[rule] || 0) + n;
  };

  // tw-arbitrary-color first; its matched spans are removed from the text the
  // hex-color rule sees, so `bg-[#fff]` counts as arbitrary-value (not twice).
  const arb = (text.match(ARB_COLOR) || []).filter(isLiteralArbColor);
  bump("tw-arbitrary-color", arb.length);
  let stripped = text;
  for (const m of arb) stripped = stripped.replace(m, "·");

  // The allow marker lives IN a comment — judge it on the raw source, not the
  // comment-stripped text.
  if (!HEX_ALLOW.test(rawText)) {
    bump("hex-color", (stripped.match(/#[0-9a-fA-F]{3,8}\b/g) || []).length);
  }
  bump("raw-rgba", (stripped.match(/\brgba?\(/g) || []).length);
  bump("named-color", (stripped.match(NAMED_COLOR) || []).length);
  bump("side-tab-border", (stripped.match(/\bborder-[lr]-(?:[2-9]\b|\[([2-9]\d*)px\])/g) || []).length);
  // Only interactive hit targets (or a tiny-classed node inside one) count.
  let tiny = 0;
  const stack = [];
  for (const el of jsxTags(text)) {
    if (el.close) {
      for (let k = stack.length - 1; k >= 0; k--) if (stack[k].tag === el.close) { stack.length = k; break; }
      continue;
    }
    const interactive = isInteractive(el.tag, el.attrs);
    const n = tinyCount(classNameOf(el.attrs));
    if (n && (interactive || stack.some((s) => s.interactive))) tiny += n;
    if (!el.selfClosing) stack.push({ tag: el.tag, interactive });
  }
  bump("tiny-control", tiny);
  bump(
    "native-confirm",
    (stripped.match(/window\.(?:confirm|prompt)\(|(?<![A-Za-z0-9_$.])(?:confirm|prompt)\(/g) || []).length
  );
  // A label role that sets its own micro size instead of using `.micro-label`.
  // Matched only when the same className also carries the old label idiom
  // (uppercase or tracking-wide), so ordinary 10-11px body micro-copy (badges,
  // chip numerals) is not caught — the rule targets the label roles.
  bump(
    "hardcoded-micro-label",
    (stripped.match(/className=(?:"[^"]*\btext-\[(?:10|11)px\][^"]*"|\{"[^"]*\btext-\[(?:10|11)px\][^"]*")/g) || [])
      .filter((m) => /uppercase|tracking-wide/.test(m)).length,
  );
  // A self-made degraded-source presenter, or an unreadable source concluded as
  // empty/zero/unconnected (unify-degraded-source-state). Legitimate use goes
  // through StatesKit.UnavailableState; the literal patterns below are the
  // tells the proposal identified.
  const parallelPresenter =
    stripped.match(/\b(?:function|const|let|var)\s+(?:SourceError|StaleNotice|UnavailableNotice|SourceNotice)\b/g) || [];
  const fakeZero = stripped.match(/共\s*0\s*个/g) || [];
  const errConcludedEmpty =
    stripped.match(/\b(?:error|err|failed|unreachable|offline)\b[^\n]{0,60}\?[^\n]{0,80}(?:暂无|未接|未配置)/g) || [];
  bump("unavailable-bypass-stateskit", parallelPresenter.length + fakeZero.length + errConcludedEmpty.length);
  // Explicitly mapping an unknown state to neutral, or falling back to neutral
  // on an unknown-valued line (distinguish-unknown-status-kind).
  let unknownToNeutral = (stripped.match(/\b(?:unknown|unrecognized|undetermined)\s*:\s*["']neutral["']/g) || []).length;
  for (const line of stripped.split("\n")) {
    if (/(?:unknown|unrecognized|undetermined|unreadable)/i.test(line) && /(?:\?\?|\|\|)\s*["']neutral["']/.test(line)) {
      unknownToNeutral++;
    }
  }
  bump("unknown-mapped-to-neutral", unknownToNeutral);
  return counts;
}

/** Is a path scanned at all? pages/** and components/** yes; components/ui/**
 *  and everything else no. Works with repo-relative forward-slash paths. */
export function shouldScan(rel) {
  if (!/\.(tsx|jsx)$/.test(rel)) return false;
  const inUi = rel.includes("/components/ui/");
  if (inUi) return false;
  return rel.includes("/pages/") || rel.includes("/components/");
}

/** Recursively collect files under a directory (forward-slash paths
 *  relative to that dir's parent root) that pass `predicate`. */
export function collectFiles(dir, rootDir, predicate = shouldScan) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name.startsWith(".")) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...collectFiles(full, rootDir, predicate));
    else {
      const rel = path.relative(rootDir, full).split(path.sep).join("/");
      if (predicate(rel)) out.push({ rel, full });
    }
  }
  return out;
}

// ── frozen-old-primitive: the old-primitive freeze gate ─────────────────────
// See the header note. `OLD_PRIMITIVE` are the 19 local primitives; an adopted
// page keeps its existing imports (pinned below) and any NEW one is debt.
export const FROZEN_RULE = "frozen-old-primitive";
export const OLD_PRIMITIVE_PREFIX = "@/components/ui/";

// Module specifiers only: `from "…"` (import/export-from, incl. `import type`),
// dynamic `import("…")`, side-effect `import "…"`, and `require("…")`. A bare
// prose mention of the path (a comment, a doc string) is NOT a reference, which
// is why this is matched on the comment-stripped text and why the match needs
// the import/require keyword rather than the path alone.
const MODULE_SPECIFIER =
  /\bfrom\s*["']([^"']+)["']|\bimport\s*\(\s*["']([^"']+)["']|\bimport\s+["']([^"']+)["']|\brequire\s*\(\s*["']([^"']+)["']/g;

/** Comment-free view of the source, tracked line by line: block comments stay
 *  open across lines, and a `//` only starts a comment OUTSIDE a string literal.
 *  Why not the shared `stripComments` above: that one blanks `/*`…`*/` before it
 *  looks at line comments, so a line comment that merely MENTIONS `/*` (measured:
 *  App.tsx's "the older /extensions/*)") opens a phantom block and swallows the
 *  next 22k characters. For the color rules that only loses counts; for a freeze
 *  gate that must name a file, a masked import is a silent pass — so this
 *  detector owns a stripper that cannot be fooled by prose. */
export function stripCommentsLineAware(rawText) {
  const out = [];
  let inBlock = false;
  for (const line of rawText.split("\n")) {
    let code = "";
    let quote = "";
    let i = 0;
    while (i < line.length) {
      const ch = line[i];
      if (inBlock) {
        const close = line.indexOf("*/", i);
        if (close < 0) {
          i = line.length;
          break;
        }
        i = close + 2;
        inBlock = false;
        code += " ";
        continue;
      }
      if (quote) {
        code += ch;
        if (ch === quote && line[i - 1] !== "\\") quote = "";
        i++;
        continue;
      }
      if (ch === '"' || ch === "'" || ch === "`") {
        quote = ch;
        code += ch;
        i++;
        continue;
      }
      if (ch === "/" && line[i + 1] === "/") break; // rest of the line is prose
      if (ch === "/" && line[i + 1] === "*") {
        inBlock = true;
        i += 2;
        code += " ";
        continue;
      }
      code += ch;
      i++;
    }
    out.push(code);
  }
  return out.join("\n");
}

/** Every old-primitive module specifier imported by one file's source. Pure. */
export function oldPrimitiveRefs(rawText) {
  const text = stripCommentsLineAware(rawText);
  const refs = [];
  for (const m of text.matchAll(MODULE_SPECIFIER)) {
    const spec = m[1] ?? m[2] ?? m[3] ?? m[4];
    if (!spec) continue;
    // Exact alias or a subpath of it; `@/components/ui-kit/x` is a different
    // module and `@/components/uiplay` is not a directory.
    if (spec === "@/components/ui" || spec.startsWith(OLD_PRIMITIVE_PREFIX)) refs.push(spec);
  }
  return refs;
}

/** Is this path inside the freeze scope? pages/** and components/**, with the
 *  frozen primitives directory itself exempt. Same path form as shouldScan. */
export function shouldFreezeScan(rel) {
  if (!/\.(tsx|jsx|ts)$/.test(rel)) return false;
  if (rel.includes("/components/ui/")) return false;
  return rel.includes("/pages/") || rel.includes("/components/");
}

// The freeze set. Pinned from the live tree on 2026-12-21 (component-library-
// base-ui 5.2): `<file>` -> the exact `@/components/ui/*` specifiers that file
// already imports — a SET, so "new" means "a primitive this file never
// referenced". This map is edited by hand and only ever goes DOWN: deleting one
// name pays part of the debt off, deleting a whole line pays it off entirely.
// Adding a name back (or a new file appearing) is exactly what the gate exists
// to refuse, so it happens only when 主理人 decides a surface stays on the old
// primitives.
export const FROZEN_OLD_PRIMITIVE = {
  "web/src/components/agents/AgentRosterView.tsx": ["@/components/ui/button", "@/components/ui/states-kit", "@/components/ui/table"],
  "web/src/components/AssistantPicker.tsx": ["@/components/ui/button", "@/components/ui/input"],
  "web/src/components/bots/BotQrPanel.tsx": ["@/components/ui/button", "@/components/ui/input", "@/components/ui/toast"],
  "web/src/components/bots/ChannelBindingPanel.tsx": ["@/components/ui/button", "@/components/ui/input", "@/components/ui/label", "@/components/ui/select", "@/components/ui/toast"],
  "web/src/components/chat-kit/ActionCard.tsx": ["@/components/ui/button", "@/components/ui/checkbox", "@/components/ui/input", "@/components/ui/textarea"],
  "web/src/components/chat-kit/ActivityGroup.tsx": ["@/components/ui/button"],
  "web/src/components/chat-kit/AssistantTurn.tsx": ["@/components/ui/button", "@/components/ui/toast"],
  "web/src/components/chat-kit/Chat.tsx": ["@/components/ui/button"],
  "web/src/components/chat-kit/ChatHeader.tsx": ["@/components/ui/button", "@/components/ui/input"],
  "web/src/components/chat-kit/ChatHeaderKit.tsx": ["@/components/ui/button"],
  "web/src/components/chat-kit/ChatOutline.tsx": ["@/components/ui/button"],
  "web/src/components/chat-kit/ChatWelcome.tsx": ["@/components/ui/button"],
  "web/src/components/chat-kit/Composer.tsx": ["@/components/ui/button", "@/components/ui/file-input", "@/components/ui/textarea", "@/components/ui/toast"],
  "web/src/components/chat-kit/ControlStrip.tsx": ["@/components/ui/button", "@/components/ui/checkbox", "@/components/ui/confirm-dialog", "@/components/ui/dialog", "@/components/ui/input"],
  "web/src/components/chat-kit/InputRequestCard.tsx": ["@/components/ui/button", "@/components/ui/checkbox", "@/components/ui/input", "@/components/ui/textarea"],
  "web/src/components/chat-kit/Markdown.tsx": ["@/components/ui/button", "@/components/ui/table", "@/components/ui/toast"],
  "web/src/components/chat-kit/PlanPanel.tsx": ["@/components/ui/button"],
  "web/src/components/chat-kit/QuestionCard.tsx": ["@/components/ui/button", "@/components/ui/input"],
  "web/src/components/chat-kit/RoleMentionPicker.tsx": ["@/components/ui/button"],
  "web/src/components/chat-kit/SkillBlock.tsx": ["@/components/ui/button"],
  "web/src/components/chat-kit/ThinkingBlock.tsx": ["@/components/ui/button"],
  "web/src/components/chat-kit/ToolBlock.tsx": ["@/components/ui/button"],
  "web/src/components/chat-kit/TurnArtifactStrip.tsx": ["@/components/ui/button", "@/components/ui/toast"],
  "web/src/components/chat-kit/UserTurn.tsx": ["@/components/ui/button"],
  "web/src/components/chat-kit/Welcome.tsx": ["@/components/ui/button"],
  "web/src/components/ChatSessionMenu.tsx": ["@/components/ui/button", "@/components/ui/dialog"],
  "web/src/components/CommandPalette.tsx": ["@/components/ui/button", "@/components/ui/input"],
  "web/src/components/ConnectCta.tsx": ["@/components/ui/button"],
  "web/src/components/console/ConsoleBody.tsx": ["@/components/ui/button", "@/components/ui/card", "@/components/ui/states-kit", "@/components/ui/status-pill"],
  "web/src/components/console/ConsolePublishBar.tsx": ["@/components/ui/button", "@/components/ui/status-pill"],
  "web/src/components/console/TeamConsole.tsx": ["@/components/ui/states-kit"],
  "web/src/components/CopilotDock.tsx": ["@/components/ui/button"],
  "web/src/components/CronToolCard.tsx": ["@/components/ui/button", "@/components/ui/confirm-dialog"],
  "web/src/components/domain/DomainSolutionView.tsx": ["@/components/ui/button", "@/components/ui/input"],
  "web/src/components/DomainGuide.tsx": ["@/components/ui/button"],
  "web/src/components/extensions/ChatwootConnectPanel.tsx": ["@/components/ui/button", "@/components/ui/icon", "@/components/ui/input", "@/components/ui/label"],
  "web/src/components/extensions/CiyuanAccountConnectPanel.tsx": ["@/components/ui/button", "@/components/ui/icon", "@/components/ui/input"],
  "web/src/components/extensions/ConnectorConnectPanel.tsx": ["@/components/ui/button", "@/components/ui/icon", "@/components/ui/input", "@/components/ui/label"],
  "web/src/components/extensions/ExternalInstallDialog.tsx": ["@/components/ui/button", "@/components/ui/checkbox", "@/components/ui/dialog", "@/components/ui/icon"],
  "web/src/components/extensions/ExternalSourceTab.tsx": ["@/components/ui/button", "@/components/ui/dialog", "@/components/ui/icon", "@/components/ui/input"],
  "web/src/components/extensions/ExternalUpdateDialog.tsx": ["@/components/ui/button", "@/components/ui/checkbox", "@/components/ui/dialog"],
  "web/src/components/extensions/FacetMarketConnectPanel.tsx": ["@/components/ui/button", "@/components/ui/icon", "@/components/ui/input", "@/components/ui/label"],
  "web/src/components/extensions/LineOpsConnectPanel.tsx": ["@/components/ui/button", "@/components/ui/icon", "@/components/ui/label"],
  "web/src/components/extensions/McpCredentialPanel.tsx": ["@/components/ui/button", "@/components/ui/input", "@/components/ui/toast"],
  "web/src/components/extensions/McpInstalledView.tsx": ["@/components/ui/button", "@/components/ui/switch"],
  "web/src/components/extensions/McpMarketCard.tsx": ["@/components/ui/button"],
  "web/src/components/extensions/McpServerCard.tsx": ["@/components/ui/button", "@/components/ui/confirm-dialog", "@/components/ui/switch"],
  "web/src/components/extensions/McpServerForm.tsx": ["@/components/ui/button", "@/components/ui/dialog", "@/components/ui/icon", "@/components/ui/input", "@/components/ui/label", "@/components/ui/radio", "@/components/ui/switch", "@/components/ui/textarea"],
  "web/src/components/extensions/PaperTradingConnectPanel.tsx": ["@/components/ui/button", "@/components/ui/icon", "@/components/ui/input", "@/components/ui/label"],
  "web/src/components/extensions/RegistryConnectPanel.tsx": ["@/components/ui/button", "@/components/ui/icon", "@/components/ui/input", "@/components/ui/label"],
  "web/src/components/extensions/SkillCard.tsx": ["@/components/ui/button", "@/components/ui/confirm-dialog", "@/components/ui/switch"],
  "web/src/components/extensions/SkillForm.tsx": ["@/components/ui/button", "@/components/ui/dialog", "@/components/ui/icon", "@/components/ui/input", "@/components/ui/label", "@/components/ui/switch", "@/components/ui/textarea"],
  "web/src/components/extensions/SkillMarketCard.tsx": ["@/components/ui/button"],
  "web/src/components/extensions/SkillPackageDialog.tsx": ["@/components/ui/button", "@/components/ui/checkbox", "@/components/ui/dialog", "@/components/ui/file-input", "@/components/ui/icon", "@/components/ui/input", "@/components/ui/label"],
  "web/src/components/extensions/SkillsInstalledView.tsx": ["@/components/ui/button"],
  "web/src/components/FirstResultGuidance.tsx": ["@/components/ui/button"],
  "web/src/components/FirstRunCard.tsx": ["@/components/ui/button"],
  "web/src/components/fleet/FleetCanvas.tsx": ["@/components/ui/button"],
  "web/src/components/fleet/FleetCapabilityPanel.tsx": ["@/components/ui/card", "@/components/ui/select"],
  "web/src/components/fleet/FleetCredentialPack.tsx": ["@/components/ui/button", "@/components/ui/card", "@/components/ui/status-pill"],
  "web/src/components/fleet/FleetGeneralView.tsx": ["@/components/ui/button", "@/components/ui/card"],
  "web/src/components/fleet/FleetOrchestrationPanel.tsx": ["@/components/ui/button"],
  "web/src/components/fleet/FleetRoleTrail.tsx": ["@/components/ui/card", "@/components/ui/table"],
  "web/src/components/fleet/FleetStructureTree.tsx": ["@/components/ui/button"],
  "web/src/components/fleet/InputRequestInbox.tsx": ["@/components/ui/button"],
  "web/src/components/fleet/InspectorDrawer.tsx": ["@/components/ui/button", "@/components/ui/checkbox", "@/components/ui/confirm-dialog", "@/components/ui/input", "@/components/ui/label", "@/components/ui/select"],
  "web/src/components/fleet/MemoryDrawer.tsx": ["@/components/ui/button", "@/components/ui/table"],
  "web/src/components/fleet/OwnerBoardStrip.tsx": ["@/components/ui/button", "@/components/ui/textarea"],
  "web/src/components/fleet/PublishTeamCardDialog.tsx": ["@/components/ui/button", "@/components/ui/confirm-dialog", "@/components/ui/dialog", "@/components/ui/input", "@/components/ui/label", "@/components/ui/radio", "@/components/ui/status-pill", "@/components/ui/switch", "@/components/ui/textarea"],
  "web/src/components/fleet/RunTimeline.tsx": ["@/components/ui/button", "@/components/ui/confirm-dialog", "@/components/ui/range", "@/components/ui/select", "@/components/ui/status-pill"],
  "web/src/components/fleet/TeamApprovalsDialog.tsx": ["@/components/ui/button", "@/components/ui/confirm-dialog", "@/components/ui/dialog", "@/components/ui/select"],
  "web/src/components/fleet/TeamCallDialog.tsx": ["@/components/ui/button", "@/components/ui/dialog", "@/components/ui/label", "@/components/ui/textarea"],
  "web/src/components/fleet/TeamProfileRail.tsx": ["@/components/ui/button"],
  "web/src/components/fleet/TeamsManagementView.tsx": ["@/components/ui/button", "@/components/ui/checkbox", "@/components/ui/confirm-dialog", "@/components/ui/input", "@/components/ui/select", "@/components/ui/table"],
  "web/src/components/fleet/TeamsOverviewBoard.tsx": ["@/components/ui/button", "@/components/ui/states-kit"],
  "web/src/components/HelpDialog.tsx": ["@/components/ui/button", "@/components/ui/dialog", "@/components/ui/tabs"],
  "web/src/components/InputRequestInboxCard.tsx": ["@/components/ui/button"],
  "web/src/components/IntentOnboarding.tsx": ["@/components/ui/button", "@/components/ui/input"],
  "web/src/components/knowledge/KnowledgePortal.tsx": ["@/components/ui/button", "@/components/ui/card", "@/components/ui/confirm-dialog", "@/components/ui/input", "@/components/ui/label", "@/components/ui/select", "@/components/ui/states-kit", "@/components/ui/toast"],
  "web/src/components/knowledge/KnowledgeWorkspace.tsx": ["@/components/ui/button", "@/components/ui/card", "@/components/ui/checkbox", "@/components/ui/confirm-dialog", "@/components/ui/file-input", "@/components/ui/input", "@/components/ui/label", "@/components/ui/prompt-dialog", "@/components/ui/select", "@/components/ui/states-kit", "@/components/ui/textarea", "@/components/ui/toast"],
  "web/src/components/llm/ModelList.tsx": ["@/components/ui/button", "@/components/ui/select"],
  "web/src/components/llm/ModelListEditor.tsx": ["@/components/ui/button", "@/components/ui/input", "@/components/ui/toast"],
  "web/src/components/llm/ProviderCard.tsx": ["@/components/ui/button", "@/components/ui/input"],
  "web/src/components/llm/ProviderForm.tsx": ["@/components/ui/button", "@/components/ui/dialog", "@/components/ui/input"],
  "web/src/components/llm/SyncModelsButton.tsx": ["@/components/ui/button", "@/components/ui/toast"],
  "web/src/components/llm/TestConnectionButton.tsx": ["@/components/ui/button"],
  "web/src/components/llm/VoiceCard.tsx": ["@/components/ui/button", "@/components/ui/input", "@/components/ui/label", "@/components/ui/select", "@/components/ui/switch", "@/components/ui/toast"],
  "web/src/components/login/OfficialShowcaseStrip.tsx": ["@/components/ui/button"],
  "web/src/components/MemoryRecallCard.tsx": ["@/components/ui/button"],
  "web/src/components/office/DeckEditor.tsx": ["@/components/ui/button", "@/components/ui/input"],
  "web/src/components/office/SheetReadonly.tsx": ["@/components/ui/table"],
  "web/src/components/OverlayPanel.tsx": ["@/components/ui/button", "@/components/ui/dialog"],
  "web/src/components/packs/AgentSpecSheet.tsx": ["@/components/ui/select", "@/components/ui/status-pill"],
  "web/src/components/packs/ConnectorTable.tsx": ["@/components/ui/table"],
  "web/src/components/packs/FacadeMattersPanel.tsx": ["@/components/ui/button", "@/components/ui/textarea"],
  "web/src/components/packs/FleetTemplateWizard.tsx": ["@/components/ui/button", "@/components/ui/checkbox", "@/components/ui/input", "@/components/ui/select"],
  "web/src/components/packs/MyPacksView.tsx": ["@/components/ui/button"],
  "web/src/components/packs/PackCard.tsx": ["@/components/ui/site-mark", "@/components/ui/status-pill"],
  "web/src/components/packs/PackDeployPanel.tsx": ["@/components/ui/button", "@/components/ui/input", "@/components/ui/select"],
  "web/src/components/packs/PackDetailPage.tsx": ["@/components/ui/button"],
  "web/src/components/packs/PackDraftsView.tsx": ["@/components/ui/button", "@/components/ui/checkbox", "@/components/ui/file-input", "@/components/ui/input", "@/components/ui/label", "@/components/ui/select", "@/components/ui/switch", "@/components/ui/textarea"],
  "web/src/components/packs/PackInstallReport.tsx": ["@/components/ui/button"],
  "web/src/components/packs/PackMarketView.tsx": ["@/components/ui/button", "@/components/ui/input", "@/components/ui/select", "@/components/ui/states-kit"],
  "web/src/components/packs/PackPillarsEditor.tsx": ["@/components/ui/button", "@/components/ui/input", "@/components/ui/label", "@/components/ui/select", "@/components/ui/textarea"],
  "web/src/components/packs/PackVersionList.tsx": ["@/components/ui/button"],
  "web/src/components/packs/PackVersionSection.tsx": ["@/components/ui/button", "@/components/ui/table"],
  "web/src/components/packs/PresetPublishFlow.tsx": ["@/components/ui/button", "@/components/ui/checkbox", "@/components/ui/dialog", "@/components/ui/input", "@/components/ui/label", "@/components/ui/select", "@/components/ui/textarea"],
  "web/src/components/packs/PublishChecklist.tsx": ["@/components/ui/button", "@/components/ui/status-pill"],
  "web/src/components/packs/RhythmEditor.tsx": ["@/components/ui/button", "@/components/ui/input", "@/components/ui/select", "@/components/ui/textarea"],
  "web/src/components/persona/PersonaAmendmentsView.tsx": ["@/components/ui/button"],
  "web/src/components/plugins/PluginCatalogView.tsx": ["@/components/ui/button", "@/components/ui/states-kit", "@/components/ui/status-pill", "@/components/ui/switch", "@/components/ui/toast"],
  "web/src/components/preview/LocalFileButton.tsx": ["@/components/ui/button", "@/components/ui/file-input"],
  "web/src/components/preview/PreviewDrawer.tsx": ["@/components/ui/button", "@/components/ui/table", "@/components/ui/toast"],
  "web/src/components/recruitment/DeviceStatusPanel.tsx": ["@/components/ui/button"],
  "web/src/components/recruitment/RecruitmentApplyModal.tsx": ["@/components/ui/button", "@/components/ui/checkbox"],
  "web/src/components/recruitment/RecruitmentJobCard.tsx": ["@/components/ui/button"],
  "web/src/components/recruitment/RecruitmentResult.tsx": ["@/components/ui/button"],
  "web/src/components/resources/ChartBinding.tsx": ["@/components/ui/button", "@/components/ui/confirm-dialog", "@/components/ui/toast"],
  "web/src/components/SessionToPresetDialog.tsx": ["@/components/ui/button", "@/components/ui/checkbox", "@/components/ui/dialog", "@/components/ui/input", "@/components/ui/label", "@/components/ui/select", "@/components/ui/textarea"],
  "web/src/components/settings/BrandingSection.tsx": ["@/components/ui/button", "@/components/ui/input", "@/components/ui/select", "@/components/ui/textarea"],
  "web/src/components/settings/ConnectionsSection.tsx": ["@/components/ui/input"],
  "web/src/components/settings/ConnectorBindingsView.tsx": ["@/components/ui/button", "@/components/ui/icon", "@/components/ui/select"],
  "web/src/components/settings/CredentialDoors.tsx": ["@/components/ui/button", "@/components/ui/card", "@/components/ui/status-pill"],
  "web/src/components/settings/DelegationSection.tsx": ["@/components/ui/button", "@/components/ui/checkbox", "@/components/ui/input", "@/components/ui/select"],
  "web/src/components/settings/DevicesSection.tsx": ["@/components/ui/button"],
  "web/src/components/settings/GeneralSection.tsx": ["@/components/ui/button", "@/components/ui/select", "@/components/ui/toast"],
  "web/src/components/settings/LayoutSection.tsx": ["@/components/ui/button", "@/components/ui/select"],
  "web/src/components/settings/MandateIntakeSection.tsx": ["@/components/ui/button"],
  "web/src/components/settings/MandateSection.tsx": ["@/components/ui/button", "@/components/ui/input", "@/components/ui/select"],
  "web/src/components/settings/PairingSection.tsx": ["@/components/ui/tabs"],
  "web/src/components/settings/RolesSection.tsx": ["@/components/ui/button", "@/components/ui/select"],
  "web/src/components/settings/SearchServiceCard.tsx": ["@/components/ui/button", "@/components/ui/input"],
  "web/src/components/settings/SettingsDialog.tsx": ["@/components/ui/button", "@/components/ui/dialog", "@/components/ui/input"],
  "web/src/components/settings/StatusSection.tsx": ["@/components/ui/tabs"],
  "web/src/components/settings/StorageSection.tsx": ["@/components/ui/button", "@/components/ui/input"],
  "web/src/components/settings/WeChatAppSection.tsx": ["@/components/ui/button"],
  "web/src/components/ShellErrorBoundary.tsx": ["@/components/ui/button"],
  "web/src/components/Sidebar.tsx": ["@/components/ui/button", "@/components/ui/confirm-dialog", "@/components/ui/input", "@/components/ui/recipes"],
  "web/src/components/skills/SkillCandidatesView.tsx": ["@/components/ui/button"],
  "web/src/components/SlashCommandPicker.tsx": ["@/components/ui/button"],
  "web/src/components/studio/AcceptanceEditor.tsx": ["@/components/ui/button", "@/components/ui/input", "@/components/ui/select", "@/components/ui/textarea"],
  "web/src/components/studio/AdoptPanel.tsx": ["@/components/ui/button", "@/components/ui/tooltip"],
  "web/src/components/studio/AgentBucketsEditor.tsx": ["@/components/ui/button", "@/components/ui/input", "@/components/ui/select", "@/components/ui/textarea"],
  "web/src/components/studio/AiDraftOverlay.tsx": ["@/components/ui/button", "@/components/ui/textarea"],
  "web/src/components/studio/BuildConversation.tsx": ["@/components/ui/button", "@/components/ui/textarea"],
  "web/src/components/studio/DocumentLibrary.tsx": ["@/components/ui/button", "@/components/ui/input", "@/components/ui/status-pill"],
  "web/src/components/studio/LifecycleRibbon.tsx": ["@/components/ui/button", "@/components/ui/tooltip"],
  "web/src/components/studio/PostDrawer.tsx": ["@/components/ui/button", "@/components/ui/input", "@/components/ui/label", "@/components/ui/select", "@/components/ui/textarea"],
  "web/src/components/studio/ValidationPanel.tsx": ["@/components/ui/button", "@/components/ui/toast"],
  "web/src/components/TaskCard.tsx": ["@/components/ui/button"],
  "web/src/components/TeamBuildingDoor.tsx": ["@/components/ui/button"],
  "web/src/components/voice/AttributionPanel.tsx": ["@/components/ui/button", "@/components/ui/select"],
  "web/src/components/voice/CaptureSession.tsx": ["@/components/ui/button", "@/components/ui/confirm-dialog", "@/components/ui/dialog", "@/components/ui/input", "@/components/ui/label", "@/components/ui/status-pill", "@/components/ui/textarea"],
  "web/src/components/WorkbenchPanel.tsx": ["@/components/ui/button"],
  "web/src/components/zhiyu/ControlDeck.tsx": ["@/components/ui/button", "@/components/ui/confirm-dialog", "@/components/ui/dialog", "@/components/ui/input", "@/components/ui/label", "@/components/ui/select", "@/components/ui/textarea"],
  "web/src/components/zhiyu/DecisionCard.tsx": ["@/components/ui/button", "@/components/ui/textarea"],
  "web/src/components/zhiyu/MeetingPanel.tsx": ["@/components/ui/button", "@/components/ui/input", "@/components/ui/label"],
  "web/src/components/zhiyu/RoomComposer.tsx": ["@/components/ui/button", "@/components/ui/file-input", "@/components/ui/textarea"],
  "web/src/components/zhiyu/RoomRoster.tsx": ["@/components/ui/button", "@/components/ui/select"],
  "web/src/components/zhiyu/RoomRun.tsx": ["@/components/ui/button"],
  "web/src/components/zhiyu/TeamAccountsCard.tsx": ["@/components/ui/button", "@/components/ui/card", "@/components/ui/input", "@/components/ui/label", "@/components/ui/select", "@/components/ui/states-kit", "@/components/ui/status-pill"],
  "web/src/components/zhiyu/ZhiyuProposalCard.tsx": ["@/components/ui/button"],
  "web/src/pages/AgentMarketPage.tsx": ["@/components/ui/button", "@/components/ui/page-shell", "@/components/ui/states-kit", "@/components/ui/tabs"],
  "web/src/pages/AgentPackDetailPage.tsx": ["@/components/ui/page-shell"],
  "web/src/pages/AgentStudioPage.tsx": ["@/components/ui/button", "@/components/ui/confirm-dialog", "@/components/ui/input", "@/components/ui/select", "@/components/ui/status-pill", "@/components/ui/textarea", "@/components/ui/toast"],
  "web/src/pages/AppCenterPage.tsx": ["@/components/ui/button", "@/components/ui/card", "@/components/ui/page-shell", "@/components/ui/states-kit", "@/components/ui/status-pill"],
  "web/src/pages/BlueprintsPage.tsx": ["@/components/ui/page-shell"],
  "web/src/pages/BoardsPage.tsx": ["@/components/ui/button", "@/components/ui/page-shell", "@/components/ui/states-kit", "@/components/ui/tabs"],
  "web/src/pages/BotsPage.tsx": ["@/components/ui/button", "@/components/ui/dialog", "@/components/ui/input", "@/components/ui/label", "@/components/ui/page-shell", "@/components/ui/select", "@/components/ui/states-kit", "@/components/ui/switch", "@/components/ui/textarea", "@/components/ui/toast"],
  "web/src/pages/ChatPage.tsx": ["@/components/ui/button"],
  "web/src/pages/CustomPresetsPage.tsx": ["@/components/ui/button", "@/components/ui/confirm-dialog", "@/components/ui/input", "@/components/ui/label", "@/components/ui/states-kit", "@/components/ui/textarea", "@/components/ui/toast"],
  "web/src/pages/DashboardPage.tsx": ["@/components/ui/button", "@/components/ui/page-shell", "@/components/ui/states-kit"],
  "web/src/pages/DocumentsPage.tsx": ["@/components/ui/button", "@/components/ui/checkbox", "@/components/ui/confirm-dialog", "@/components/ui/file-input", "@/components/ui/icon", "@/components/ui/input", "@/components/ui/page-shell", "@/components/ui/select", "@/components/ui/states-kit", "@/components/ui/switch", "@/components/ui/tabs", "@/components/ui/textarea", "@/components/ui/toast"],
  "web/src/pages/DomainDetailPage.tsx": ["@/components/ui/states-kit"],
  "web/src/pages/DomainsPage.tsx": ["@/components/ui/button", "@/components/ui/input", "@/components/ui/page-shell", "@/components/ui/states-kit"],
  "web/src/pages/ExtensionsPage.tsx": ["@/components/ui/states-kit", "@/components/ui/tabs"],
  "web/src/pages/FacetComponentsSentinel.tsx": ["@/components/ui/button"],
  "web/src/pages/FleetConsolePage.tsx": ["@/components/ui/page-shell", "@/components/ui/states-kit"],
  "web/src/pages/FleetPage.tsx": ["@/components/ui/button", "@/components/ui/table"],
  "web/src/pages/FleetsPage.tsx": ["@/components/ui/button", "@/components/ui/checkbox", "@/components/ui/confirm-dialog", "@/components/ui/dialog", "@/components/ui/input", "@/components/ui/label", "@/components/ui/select", "@/components/ui/states-kit", "@/components/ui/textarea", "@/components/ui/toast"],
  "web/src/pages/FlowBoardPage.tsx": ["@/components/ui/button", "@/components/ui/checkbox", "@/components/ui/dialog", "@/components/ui/input", "@/components/ui/label", "@/components/ui/page-shell", "@/components/ui/prompt-dialog", "@/components/ui/select", "@/components/ui/states-kit", "@/components/ui/textarea", "@/components/ui/toast"],
  "web/src/pages/InboxPage.tsx": ["@/components/ui/button", "@/components/ui/checkbox", "@/components/ui/page-shell", "@/components/ui/select", "@/components/ui/states-kit"],
  "web/src/pages/LoginPage.tsx": ["@/components/ui/select"],
  "web/src/pages/MachinesPage.tsx": ["@/components/ui/button", "@/components/ui/input", "@/components/ui/page-shell", "@/components/ui/states-kit"],
  "web/src/pages/MeetingRoomPage.tsx": ["@/components/ui/button"],
  "web/src/pages/MemoryPage.tsx": ["@/components/ui/button", "@/components/ui/input", "@/components/ui/page-shell", "@/components/ui/states-kit", "@/components/ui/tabs", "@/components/ui/toast"],
  "web/src/pages/ModelsPage.tsx": ["@/components/ui/button", "@/components/ui/dialog", "@/components/ui/page-shell", "@/components/ui/states-kit", "@/components/ui/toast"],
  "web/src/pages/OfficeDocsPage.tsx": ["@/components/ui/button", "@/components/ui/prompt-dialog"],
  "web/src/pages/ResourcesPage.tsx": ["@/components/ui/button", "@/components/ui/checkbox", "@/components/ui/input", "@/components/ui/page-shell", "@/components/ui/toast"],
  "web/src/pages/TasksPage.tsx": ["@/components/ui/button", "@/components/ui/confirm-dialog", "@/components/ui/input", "@/components/ui/page-shell", "@/components/ui/select", "@/components/ui/states-kit", "@/components/ui/textarea", "@/components/ui/toast"],
  "web/src/pages/TeamDirectoryPage.tsx": ["@/components/ui/button", "@/components/ui/dialog", "@/components/ui/input", "@/components/ui/page-shell", "@/components/ui/states-kit", "@/components/ui/status-pill", "@/components/ui/switch"],
  "web/src/pages/TideBoardPage.tsx": ["@/components/ui/page-shell"],
  "web/src/pages/TracePage.tsx": ["@/components/ui/button", "@/components/ui/checkbox", "@/components/ui/page-shell", "@/components/ui/states-kit", "@/components/ui/table"],
  "web/src/pages/TuningPage.tsx": ["@/components/ui/page-shell"],
  "web/src/pages/ZhiyuEmbedPage.tsx": ["@/components/ui/button", "@/components/ui/confirm-dialog"],
  "web/src/pages/ZhiyuPage.tsx": ["@/components/ui/button", "@/components/ui/card", "@/components/ui/dialog", "@/components/ui/input", "@/components/ui/label", "@/components/ui/page-shell", "@/components/ui/states-kit", "@/components/ui/status-pill"],
  "web/src/pages/ZhiyuRoomPage.tsx": ["@/components/ui/button", "@/components/ui/checkbox", "@/components/ui/dialog", "@/components/ui/input", "@/components/ui/label", "@/components/ui/select", "@/components/ui/states-kit"],
};

/** Scan the freeze scope under a web/src root.
 *  Returns Map rel -> {count, refs, names} (names = the distinct specifiers, which
 *  is what the set pin is written in). */
export function scanFrozenImports(webSrcDir) {
  const srcRoot = path.resolve(webSrcDir);
  const projectRoot = path.resolve(srcRoot, "..", "..");
  const out = new Map();
  for (const dir of ["pages", "components"]) {
    const d = path.join(srcRoot, dir);
    if (!fs.existsSync(d)) continue;
    for (const { rel, full } of collectFiles(d, projectRoot, shouldFreezeScan)) {
      const refs = oldPrimitiveRefs(fs.readFileSync(full, "utf8"));
      if (refs.length) out.set(rel, { count: refs.length, refs, names: [...new Set(refs)] });
    }
  }
  return out;
}

/** Full scan of the tree. Returns Map rel -> counts. */
export function scanTree(webSrcDir) {
  const srcRoot = path.resolve(webSrcDir);
  const projectRoot = path.resolve(srcRoot, "..", "..");
  const results = new Map();
  for (const dir of ["pages", "components"]) {
    const d = path.join(srcRoot, dir);
    if (!fs.existsSync(d)) continue;
    for (const { rel, full } of collectFiles(d, projectRoot)) {
      const c = scanText(fs.readFileSync(full, "utf8"));
      if (Object.keys(c).length) results.set(rel, c);
    }
  }
  // The chat-kit single-source invariant covers the WHOLE src tree, not just
  // pages/components. Reuse the 8.2 gate's scanner; fold its violations into
  // the same per-file counts so one ratchet baseline governs everything.
  const prefix = path.relative(projectRoot, srcRoot).split(path.sep).join("/");
  for (const v of scanChatKitSingleSource(srcRoot)) {
    const key = `${prefix}/${v.file}`;
    const c = results.get(key) || {};
    c[v.rule] = (c[v.rule] || 0) + 1;
    results.set(key, c);
  }
  return results;
}

/** Ratchet comparison. scan: Map|Object rel->counts; baseline: plain object.
 *  Returns { newViolations: [{file, rule, found, allowed}], tightened: [...] }. */
export function compareRatchet(scan, baseline) {
  const newViolations = [];
  const tightened = [];
  for (const [file, counts] of entriesOf(scan)) {
    const base = baseline[file] || {};
    for (const rule of RULES) {
      const found = counts[rule] || 0;
      const allowed = base[rule] || 0;
      if (found > allowed) newViolations.push({ file, rule, found, allowed });
      else if (found < allowed && allowed > 0 && base[rule] != null) tightened.push({ file, rule, found, allowed });
    }
  }
  return { newViolations, tightened };
}

const entriesOf = (s) => (s instanceof Map ? s.entries() : Object.entries(s).map(([k, v]) => [k, v]));

/** Freeze comparison. scan: Map|Object rel -> {refs} (or a bare array of specs);
 *  pinned: rel -> the exact specifiers that surface is allowed to keep. A file
 *  with no pin may not import a frozen primitive at all (allowed = []).
 *  Returns { violations: [{file, rule, found, allowed, added}], tightened: [...] };
 *  tightened is the "pay the freeze down" hint — never a failure.
 *
 *  Set semantics, deliberately: the judgment is "does this surface reference a
 *  primitive that was NOT already in its pin", not "does it reference more of
 *  them than before". A same-count swap introduces a new reference and must
 *  fail — measured on the real tree, ResourcesPage.tsx dropping `page-shell` for
 *  `dialog` kept the count at 2 and a count-only pin said "no new violations."
 *
 *  options.reportVanished: a pinned file missing from the scan counts as a
 *  tightening. True for a full-tree scan; false for --changed / partial trees,
 *  where "missing" only means "not in this diff". */
export function compareFrozen(scan, pinned, { reportVanished = true } = {}) {
  const violations = [];
  const tightened = [];
  const present = new Set();
  for (const [file, v] of entriesOf(scan)) {
    present.add(file);
    const refs = Array.isArray(v) ? v : v && v.refs ? v.refs : [];
    const foundSet = new Set(refs);
    const allowed = pinned[file] || [];
    const added = [...foundSet].filter((spec) => !allowed.includes(spec));
    const removed = allowed.filter((spec) => !foundSet.has(spec));
    if (added.length) {
      violations.push({ file, rule: FROZEN_RULE, found: foundSet.size, allowed: allowed.length, added });
    } else if (removed.length) {
      tightened.push({ file, rule: FROZEN_RULE, found: foundSet.size, allowed: allowed.length, removed });
    }
  }
  if (!reportVanished) return { violations, tightened };
  // A pinned file that no longer imports anything at all is also a tightening.
  for (const [file, allowed] of Object.entries(pinned)) {
    if (present.has(file)) continue;
    tightened.push({ file, rule: FROZEN_RULE, found: 0, allowed: allowed.length, removed: allowed });
  }
  return { violations, tightened };
}

function gitChangedFiles() {
  const out = execFileSync("git", ["-C", root, "diff", "--name-only", "HEAD"], { encoding: "utf8" });
  const staged = execFileSync("git", ["-C", root, "diff", "--cached", "--name-only"], { encoding: "utf8" });
  const untracked = execFileSync("git", ["-C", root, "ls-files", "--others", "--exclude-standard"], { encoding: "utf8" });
  return new Set([...out.split("\n"), ...staged.split("\n"), ...untracked.split("\n")].filter(Boolean));
}

// ── CLI ──────────────────────────────────────────────────────────────────────
// Exact-name entrypoint guard: `test-design-lint.mjs` IMPORTS this module from
// node --test, and a loose endsWith() check would run (and exit) the CLI mid-import.
import process from "node:process";
if (isEntrypoint(import.meta.url)) {
  const args = process.argv.slice(2);
  const asJson = args.includes("--json");
  const update = args.includes("--update-baseline");
  const changed = args.includes("--changed");
  const fixtureIdx = args.indexOf("--fixture");
  const srcIdx = args.indexOf("--src");
  const srcRoot = srcIdx >= 0 ? path.resolve(args[srcIdx + 1]) : path.join(root, "web", "src");

  let scan;
  let freezeScan = new Map();
  if (fixtureIdx >= 0) {
    const dir = args[fixtureIdx + 1];
    const files = args.slice(fixtureIdx + 2).filter((a) => !a.startsWith("--"));
    scan = new Map();
    for (const f of files.length ? files : []) {
      const text = fs.readFileSync(path.join(dir, f), "utf8");
      scan.set(path.basename(f), scanText(text));
      // The freeze gate judges fixtures too, so a test can prove it red through
      // the real CLI exit code instead of only through the exported functions.
      // Fixture keys are basenames, which never collide with the repo-relative
      // pin — a fixture may therefore only hold what the pin allows (0).
      const refs = oldPrimitiveRefs(text);
      if (refs.length) freezeScan.set(path.basename(f), { count: refs.length, refs });
    }
  } else {
    scan = scanTree(srcRoot);
    freezeScan = scanFrozenImports(srcRoot);
  }

  if (update) {
    const obj = {};
    for (const [f, c] of scan) obj[f] = c;
    fs.writeFileSync(BASELINE_PATH, JSON.stringify(obj, null, 2) + "\n");
    console.log(`baseline written: ${obj ? Object.keys(obj).length : 0} files with findings`);
    console.log("  note: the freeze set (FROZEN_OLD_PRIMITIVE in design-lint.mjs) is hand-edited; --update-baseline never widens it");
    process.exit(0);
  }

  const baseline = fs.existsSync(BASELINE_PATH) ? JSON.parse(fs.readFileSync(BASELINE_PATH, "utf8")) : {};
  let scanToCompare = scan;
  let freezeToCompare = freezeScan;
  if (changed && fixtureIdx < 0) {
    const set = gitChangedFiles();
    scanToCompare = new Map([...scan].filter(([rel]) => set.has(rel)));
    freezeToCompare = new Map([...freezeScan].filter(([rel]) => set.has(rel)));
  }
  const ratchet = compareRatchet(scanToCompare, baseline);
  const frozen = compareFrozen(freezeToCompare, FROZEN_OLD_PRIMITIVE, { reportVanished: !changed });
  const newViolations = [...ratchet.newViolations, ...frozen.violations];
  const tightened = [...ratchet.tightened, ...frozen.tightened];

  if (asJson) {
    console.log(JSON.stringify({ newViolations, tightened, frozen }, null, 1));
  } else if (newViolations.length) {
    console.error(`design-lint: ${newViolations.length} NEW violation(s) over baseline:`);
    for (const v of newViolations) {
      console.error(`  ${v.file}: ${v.rule} found ${v.found}, allowed ${v.allowed}`);
      if (v.rule === FROZEN_RULE) {
        console.error(
          `    ↳ the old primitives in web/src/components/ui are frozen: a NEW "${OLD_PRIMITIVE_PREFIX}<x>" import is refused` +
            ` (new here: ${(v.added || []).join(", ") || "—"}).` +
            " Migrate this surface to @finddatatechnology/facet-components (docs/component-library-migration.md)."
        );
      }
    }
  } else {
    console.log("design-lint: no new violations.");
    if (tightened.length) {
      console.log(`  hint: ${tightened.length} rule(s) below baseline — run --update-baseline to lock in the progress`);
      const freezeTightened = tightened.filter((t) => t.rule === FROZEN_RULE);
      if (freezeTightened.length) {
        console.log(
          `  hint: ${freezeTightened.length} frozen surface(s) below the pin — shrink (or delete) their entries in FROZEN_OLD_PRIMITIVE to pay the debt down` +
            ` (${freezeTightened.slice(0, 5).map((t) => `${t.file} ${t.found}/${t.allowed}`).join(", ")}${freezeTightened.length > 5 ? ", …" : ""})`
        );
      }
    }
  }
  process.exit(newViolations.length ? 1 : 0);
}
