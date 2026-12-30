#!/usr/bin/env node
/**
 * Which hand-written dashboard page can actually be retired today?
 *
 *   node scripts/dashboard-retirement-plan.mjs [--json] [--strict]
 *
 * The migration moved every builtin/layer board into a `workbench-spec/1` with
 * data widgets bound to ability ops, but each spec still embeds its original
 * page as an iframe — the page keeps whatever interaction the widgets do not
 * carry. "Delete the old page" is therefore not a mechanical step: deleting it
 * before the widgets cover its content silently removes sections from the
 * product. This script makes that trade-off inspectable instead of guessed.
 *
 * For every board it reports:
 *   · widgets    — what the spec already renders from real data
 *   · pageOnly   — the <h2> section titles the page still owns exclusively
 *   · retireable — true only when the page contributes NO section of its own
 *
 * `--strict` exits 1 if any board still has page-only sections, which is the
 * state a retirement PR must drive to zero before removing the page.
 */

import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { BUILTIN_DASHBOARDS } from "../facet/dashboard-catalog.js";
import { BOARD_WIDGETS, PLATFORM_PAGE_BOARDS } from "../lib/platform-board-spec.js";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const asJson = args.includes("--json");
const strict = args.includes("--strict");

// Sections are the page's <h2> headings. The single <h1> is the page title — it
// becomes the board title, not a section a widget has to re-declare.
const sectionRe = /<h2[^>]*>([\s\S]*?)<\/h2>/gi;
const stripTags = (value) => value.replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim();
/**
 * The static title of a heading. Badges inside the heading — live counter
 * `<span class="pill">…</span>` chips and trailing `<a>` links — are page chrome
 * whose text is filled by script at runtime; reading them into the title made
 * the comparison against a widget title impossible ("数字工位墙（固定席位） 真实在跑 — / — …").
 * The heading's own text is everything before the first badge.
 */
function headingTitle(inner) {
  let text = inner;
  for (const marker of ["<span", "<a"]) {
    const cut = text.indexOf(marker);
    if (cut >= 0) text = text.slice(0, cut);
  }
  return stripTags(text);
}

/** The static page behind a builtin board, if the repo still ships one. */
function readPageSections(href) {
  if (!href) return { file: null, sections: [] };
  const rel = href.replace(/^\//, "").split("?")[0];
  for (const candidate of [path.join(repoRoot, "facet/web/public", rel), path.join(repoRoot, "facet/web/dist", rel)]) {
    if (!existsSync(candidate)) continue;
    const html = readFileSync(candidate, "utf8");
    const sections = [...html.matchAll(sectionRe)].map((match) => headingTitle(match[1])).filter(Boolean);
    return { file: path.relative(repoRoot, candidate), sections };
  }
  return { file: null, sections: [] };
}

const rows = BUILTIN_DASHBOARDS.map((board) => {
  const key = `builtin:${board.id}`;
  const widgets = BOARD_WIDGETS[key] ?? [];
  const page = readPageSections(board.href);
  const isPlatformPage = PLATFORM_PAGE_BOARDS.includes(key);
  // A page's own section is "covered" when a widget carries the same subject;
  // the check is deliberately conservative — a near-miss means "still page-only"
  // because a wrong deletion is unrecoverable, a late deletion is not.
  const widgetTitles = new Set(widgets.map((widget) => widget.title));
  const pageOnly = page.sections.filter((title) => !widgetTitles.has(title));
  return {
    key,
    title: board.title,
    page: page.file ?? board.href ?? null,
    widgets: widgets.map((widget) => `${widget.type}:${widget.title}`),
    pageSections: page.sections,
    pageOnly,
    platformPage: isPlatformPage,
    retireable: !isPlatformPage && Boolean(page.file) && pageOnly.length === 0,
  };
});

const summary = {
  boards: rows.length,
  retireable: rows.filter((row) => row.retireable).length,
  pageOnlySections: rows.reduce((total, row) => total + row.pageOnly.length, 0),
  handwrittenPages: rows.filter((row) => String(row.page ?? "").endsWith(".html")).length,
};

if (asJson) {
  console.log(JSON.stringify({ summary, boards: rows }, null, 2));
} else {
  console.log(
    `dashboard retirement plan: ${summary.boards} boards, ${summary.retireable} retireable now, ` +
      `${summary.pageOnlySections} page-only sections across ${summary.handwrittenPages} hand-written pages`,
  );
  for (const row of rows) {
    const flag = row.retireable ? "retire " : row.platformPage ? "keep   " : "blocked";
    console.log(`  ${flag} ${row.key}`);
    console.log(`          page ${row.page} · widgets ${row.widgets.length}`);
    if (row.pageOnly.length) console.log(`          page-only: ${row.pageOnly.slice(0, 6).join(" / ")}${row.pageOnly.length > 6 ? " …" : ""}`);
  }
  if (summary.pageOnlySections === 0) console.log("✓ no page-only sections left; the hand-written pages can be removed");
  else console.log("→ retirement is blocked on the page-only sections listed above (that is the work, not a TODO)");
}

process.exit(strict && summary.pageOnlySections > 0 ? 1 : 0);
