#!/usr/bin/env node
// ── design-lint ratchet tests (harden-web-design-foundation 3.3) ─────────────
// Pins the spec's three judgment criteria and the exemption rules:
//   新债即红  — a file+rule count over baseline (or absent from baseline) fails
//   存量不误伤 — counts at or under baseline pass, unrelated edits pass
//   主题引用豁免 — bg-[var(--token)] and color-mix(in .., var(..)) are NOT debt;
//                 a literal smuggled into color-mix IS
// Plus: ui/ exemption, hex-vs-arbitrary non-double-count, hairline border-l
// legal / >=2px illegal, confirm forms, and the live repo scan vs the shipped
// baseline (canary: the gate is green on HEAD).
//
//   node --test scripts/test-design-lint.mjs

import test from "node:test";
import assert from "node:assert/strict";
import fs, { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { scanText, shouldScan, compareRatchet, scanTree } from "./design-lint.mjs";

const projectRoot = path.resolve(fileURLToPath(import.meta.url), "..", "..");

// ── scanText: per-rule recognition ───────────────────────────────────────────
test("hex literals count as hex-color debt", () => {
  const c = scanText(`const k = "#e0895f"; <div style={{ color: "#000000" }} />`);
  assert.equal(c["hex-color"], 2);
});

test("tailwind arbitrary colors count once, not double as hex", () => {
  const c = scanText(`<div className="bg-[#e0895f] text-[oklch(0.4 0.1 250)]" />`);
  assert.equal(c["tw-arbitrary-color"], 2);
  assert.equal(c["hex-color"], undefined, "hex inside an arbitrary value must not double-count");
});

test("theme references are exempt; literals smuggled into color-mix are not", () => {
  assert.deepEqual(scanText(`className="bg-[var(--color-status-running)]"`), {});
  const c = scanText(`className="bg-[var(--color-status-running)] border-[color-mix(in oklab, oklch(0.5 0 0) 12%, transparent)]"`);
  assert.equal(c["tw-arbitrary-color"], 1, "only the color-mix with a literal is debt");
});

test("size arbitrary values are not color debt", () => {
  const c = scanText(`className="text-[13px] w-[240px] rounded-[10px]"`);
  assert.equal(c["tw-arbitrary-color"], undefined);
});

test("side-tab: 1px hairline legal, >=2px side accent is debt", () => {
  assert.deepEqual(scanText(`className="border-l"`), {});
  const c = scanText(`className="border-l-2 border-r-[3px] p-4 border-l"`);
  assert.equal(c["side-tab-border"], 2);
});

test("native confirm forms all counted, identifiers not mistaken", () => {
  const c = scanText(`window.confirm("x") — if (confirm("y")) — myConfirm(z) — ConfirmDialog(...) — openConfirm()`);
  assert.equal(c["native-confirm"], 2);
});

test("native prompt forms are counted too, identifiers/notes not mistaken", () => {
  const c = scanText(`window.prompt("x") — if (prompt("y")) — myPrompt(z) — openPrompt() — PromptDialog(...)`);
  assert.equal(c["native-confirm"], 2);
  // A prose mention without a call paren (ResourcesPage's note) is not debt.
  assert.deepEqual(scanText(`// the surface's own row, not a window.prompt): the`), {});
});

test("raw rgba( is debt", () => {
  const c = scanText(`boxShadow: "0 0 0 1px rgba(0,0,0,.2)"`);
  assert.equal(c["raw-rgba"], 1);
});

test("named tailwind palette shades are debt; theme tokens are not", () => {
  const c = scanText(`className="bg-emerald-500 text-amber-600 border-violet-300"`);
  assert.equal(c["named-color"], 3);
  assert.deepEqual(
    scanText(`className="bg-primary text-muted-foreground border-border text-status-failed"`),
    {},
    "theme tokens carry no numeric shade and must pass"
  );
});

// ── scan scope: ui/ exemption and file types ─────────────────────────────────
test("ui/ primitives and non-tsx files are exempt", () => {
  assert.equal(shouldScan("web/src/components/ui/button.tsx"), false);
  assert.equal(shouldScan("web/src/components/fleet/FleetCanvas.tsx"), true);
  assert.equal(shouldScan("web/src/pages/FleetsPage.tsx"), true);
  assert.equal(shouldScan("web/src/lib/appCatalog.ts"), false);
  assert.equal(shouldScan("web/src/pages/Notes.md"), false);
});

// ── compareRatchet: the three spec criteria ─────────────────────────────────
test("new debt on a baseline file fails (新债即红)", () => {
  const baseline = { "web/src/pages/A.tsx": { "hex-color": 3 } };
  const scan = new Map([["web/src/pages/A.tsx", { "hex-color": 4 }]]);
  const { newViolations } = compareRatchet(scan, baseline);
  assert.equal(newViolations.length, 1);
  assert.equal(newViolations[0].rule, "hex-color");
});

test("new violation on a file with no baseline entry fails", () => {
  const scan = new Map([["web/src/pages/Brand-new.tsx", { "native-confirm": 1 }]]);
  assert.equal(compareRatchet(scan, {}).newViolations.length, 1);
});

test("counts at or under baseline pass; decrease reports tighten hint (存量不误伤)", () => {
  const baseline = { "web/src/pages/A.tsx": { "hex-color": 3, "native-confirm": 2 } };
  const scan = new Map([["web/src/pages/A.tsx", { "hex-color": 3 }]]);
  const { newViolations, tightened } = compareRatchet(scan, baseline);
  assert.equal(newViolations.length, 0);
  assert.deepEqual(tightened, [{ file: "web/src/pages/A.tsx", rule: "native-confirm", found: 0, allowed: 2 }]);
});

test("editing an unrelated file that is not in the scan set passes", () => {
  // The --changed CLI compares only git-diff files against the full baseline;
  // an untouched baseline file never appears in that subset, so it cannot fail.
  const baseline = { "web/src/pages/Untouched.tsx": { "hex-color": 9 } };
  const changedScan = new Map([["web/src/pages/Edited.tsx", {}]]);
  assert.equal(compareRatchet(changedScan, baseline).newViolations.length, 0);
});

// ── ③ terminal state: native-confirm is FULLY blocked (baseline empty) ──────
test("native-confirm is fully blocked: zero in baseline, any new call fails", () => {
  const baseline = JSON.parse(
    fs.readFileSync(path.join(projectRoot, "scripts/design-lint-baseline.json"), "utf8")
  );
  assert.ok(
    !Object.values(baseline).some((c) => c["native-confirm"]),
    "the baseline must not carry native-confirm entries — ③ cleared them all"
  );
  // A fresh call anywhere in scan scope is new debt the gate must catch.
  const scan = new Map([["web/src/pages/Whatever.tsx", { "native-confirm": 1 }]]);
  const { newViolations } = compareRatchet(scan, baseline);
  assert.equal(newViolations.length, 1);
  assert.equal(newViolations[0].rule, "native-confirm");
});

// ── canary: live tree vs shipped baseline is green ───────────────────────────
test("repo scan has no violations over the shipped baseline", () => {
  const baseline = JSON.parse(
    fs.readFileSync(path.join(projectRoot, "scripts/design-lint-baseline.json"), "utf8")
  );
  const scan = scanTree(path.join(projectRoot, "web", "src"));
  const { newViolations } = compareRatchet(scan, baseline);
  assert.equal(
    newViolations.length,
    0,
    `shipped baseline drifted:\n${newViolations.map((v) => `  ${v.file} ${v.rule} ${v.found}>${v.allowed}`).join("\n")}`
  );
});

// ── tiny-control: the 28px hit-target floor (unify-workbench-ui) ─────────────
test("tiny-control: a sibling AFTER a closed interactive tag is not its child (stack pop)", () => {
  // JSX text runs flush into `</button>` — the close tag must still pop the
  // frame, or every later sibling inherits "inside an interactive ancestor".
  assert.equal(
    scanText('<div><button onClick={() => go()}>ok</button><p className="py-0.5">x</p></div>')["tiny-control"],
    undefined,
  );
  // `=>` must not end the tag early either (the arrow's `>` sits at depth 0).
  assert.equal(
    scanText('<div><button onClick={(e) => {}}>ok</button><span className="h-5">x</span></div>')["tiny-control"],
    undefined,
  );
  // A comparison is still not a tag.
  assert.equal(scanText("const ok = a <b> c;")["tiny-control"], undefined);
});

test("tiny-control flags authored sub-28px interactive controls", () => {
  assert.equal(scanText('<button className="py-0.5 text-xs">x</button>')["tiny-control"], 1);
  assert.equal(scanText('<button className="h-6 w-6">x</button>')["tiny-control"], 1);
  assert.equal(scanText('<a onClick={() => go()} className="py-0.5">x</a>')["tiny-control"], 1);
  assert.equal(
    scanText('<div onClick={() => go()}><span className="py-0.5">x</span></div>')["tiny-control"],
    1,
    "a tiny node inside a clickable wrapper is still a hit target",
  );
});

test("tiny-control ignores badges, skeletons and decoration (no longer miscounted)", () => {
  assert.equal(scanText('<span className="rounded-full px-2 py-0.5 text-xs">徽章</span>')["tiny-control"] ?? 0, 0);
  assert.equal(scanText('<Skeleton className="h-5 w-5" />')["tiny-control"] ?? 0, 0);
  assert.equal(scanText('<div className="h-6 w-6" />')["tiny-control"] ?? 0, 0);
  // text-[10px] is micro-label territory, not a hit-target signal.
  assert.equal(scanText('<button className="text-[10px]">x</button>')["tiny-control"] ?? 0, 0);
});

test("h-5/h-6 with a min-h floor is compliant", () => {
  assert.equal(scanText('<button className="h-5 min-h-7">x</button>')["tiny-control"] ?? 0, 0);
});

test("hex-color is red in DOM, exempt in an allow-marked SVG/canvas file", () => {
  assert.equal(scanText('<div style={{ color: "#22c55e" }} />')["hex-color"], 1);
  const svg = `// design-lint-allow hex-color: resolved SVG fills\n<svg><path fill="#6b7280" /></svg>`;
  assert.equal(scanText(svg)["hex-color"], undefined);
});

test("tiny-control leaves the compliant floor alone", () => {
  // h-7 is 28px — the shared floor for `Button size=xs` and `.inline-action`.
  assert.equal(scanText('<button className="h-7 items-center">x</button>')["tiny-control"] ?? 0, 0);
  assert.equal(scanText('<div className="py-2">ok</div>')["tiny-control"] ?? 0, 0);
});

// ── second-markdown / second-component: chat-kit single source (3.3) ─────────
// The 8.2 gate proved the invariant; here it rides the same ratchet so a new
// hand-written bubble or second Markdown can never silently regress. The
// baseline carries no entries for these rules → any occurrence is new debt.
function webSrcFixture(files) {
  const root = mkdtempSync(path.join(tmpdir(), "design-lint-kit-"));
  const src = path.join(root, "web", "src");
  for (const [rel, body] of Object.entries(files)) {
    const full = path.join(src, rel);
    mkdirSync(path.dirname(full), { recursive: true });
    writeFileSync(full, body);
  }
  return { root, src };
}

test("ratchet catches a second Markdown and a hand-written bubble (red proof)", () => {
  const { root, src } = webSrcFixture({
    "components/rogue/Md.tsx": 'import ReactMarkdown from "react-markdown";\nexport const M = () => <ReactMarkdown />;\n',
    "pages/Rogue.tsx": "export function MessageBubble({ children }: { children: string }) {\n  return <div>{children}</div>;\n}\n",
  });
  try {
    const { newViolations } = compareRatchet(scanTree(src), {});
    const rules = newViolations.map((v) => v.rule);
    assert.ok(rules.includes("second-markdown"), `second-markdown missing: ${rules}`);
    assert.ok(rules.includes("second-component"), `second-component missing: ${rules}`);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("the real tree has no second Markdown / hand-written bubble", () => {
  const scan = scanTree(path.join(projectRoot, "web", "src"));
  const offenders = [...scan].filter(([, c]) => c["second-markdown"] || c["second-component"]);
  assert.deepEqual(offenders, [], "chat-kit is the single conversation source");
});

// ── unavailable-bypass-stateskit: degraded reads must use StatesKit ─────────
test("a hand-rolled degraded-source presenter is debt (unify-degraded-source-state)", () => {
  assert.equal(
    scanText(`function SourceError({ onRetry }: { onRetry: () => void }) { return <span /> }`)["unavailable-bypass-stateskit"],
    1
  );
  assert.equal(
    scanText(`const StaleNotice = () => <p>stale</p>;`)["unavailable-bypass-stateskit"],
    1
  );
});

test("concluding empty/zero/unconnected from an unreadable source is debt", () => {
  assert.equal(scanText(`err ? <span>共 0 个</span> : null`)["unavailable-bypass-stateskit"], 1);
  assert.equal(scanText(`unreachable ? t("x.未接市场") : null`)["unavailable-bypass-stateskit"], 1);
});

test("UnavailableState is the compliant path", () => {
  assert.deepEqual(
    scanText(`<UnavailableState title={t("state.unavailable.title")} staleContent={lastGood} asOf={stamp} />`),
    {}
  );
});

// ── unknown-mapped-to-neutral: unknown must not collapse into neutral ───────
test("explicitly mapping unknown to neutral is debt (distinguish-unknown-status-kind)", () => {
  assert.equal(scanText(`const M = { unknown: "neutral" };`)["unknown-mapped-to-neutral"], 1);
  assert.equal(
    scanText(`const kind = value ?? "neutral"; // read succeeded`)["unknown-mapped-to-neutral"] ?? 0,
    0,
    "no unknown word → not this rule",
  );
});

test("unknown falling back to neutral on an unknown-valued line is debt", () => {
  assert.equal(scanText(`const kind = unknownStatus ?? "neutral"`)["unknown-mapped-to-neutral"], 1);
  assert.deepEqual(scanText(`const M = { unknown: "unknown" };`), {});
});
