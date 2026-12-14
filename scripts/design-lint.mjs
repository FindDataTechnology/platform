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

/** Recursively collect scanned files under a directory (forward-slash paths
 *  relative to that dir's parent root). */
export function collectFiles(dir, rootDir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name.startsWith(".")) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...collectFiles(full, rootDir));
    else {
      const rel = path.relative(rootDir, full).split(path.sep).join("/");
      if (shouldScan(rel)) out.push({ rel, full });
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

  let scan;
  if (fixtureIdx >= 0) {
    const dir = args[fixtureIdx + 1];
    const files = args.slice(fixtureIdx + 2).filter((a) => !a.startsWith("--"));
    scan = new Map();
    for (const f of files.length ? files : []) {
      scan.set(path.basename(f), scanText(fs.readFileSync(path.join(dir, f), "utf8")));
    }
  } else {
    scan = scanTree(path.join(root, "web", "src"));
  }

  if (update) {
    const obj = {};
    for (const [f, c] of scan) obj[f] = c;
    fs.writeFileSync(BASELINE_PATH, JSON.stringify(obj, null, 2) + "\n");
    console.log(`baseline written: ${obj ? Object.keys(obj).length : 0} files with findings`);
    process.exit(0);
  }

  const baseline = fs.existsSync(BASELINE_PATH) ? JSON.parse(fs.readFileSync(BASELINE_PATH, "utf8")) : {};
  let scanToCompare = scan;
  if (changed && fixtureIdx < 0) {
    const set = gitChangedFiles();
    scanToCompare = new Map([...scan].filter(([rel]) => set.has(rel)));
  }
  const { newViolations, tightened } = compareRatchet(scanToCompare, baseline);

  if (asJson) {
    console.log(JSON.stringify({ newViolations, tightened }, null, 1));
  } else if (newViolations.length) {
    console.error(`design-lint: ${newViolations.length} NEW violation(s) over baseline:`);
    for (const v of newViolations) {
      console.error(`  ${v.file}: ${v.rule} found ${v.found}, allowed ${v.allowed}`);
    }
  } else {
    console.log("design-lint: no new violations.");
    if (tightened.length) {
      console.log(`  hint: ${tightened.length} rule(s) below baseline — run --update-baseline to lock in the progress`);
    }
  }
  process.exit(newViolations.length ? 1 : 0);
}
