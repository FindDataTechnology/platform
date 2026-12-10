// Registry ↔ Settings-definitions agreement (openspec: restructure-yizuo-ia,
// layout-configuration `Unified surface registry`).
//
// The Settings modal renders ONLY server-resolved slugs, so a section that
// exists in `sections.ts` but not in the surface registry is permanently
// unreachable — that is exactly how `delegation` (委托策略) disappeared. The
// invariant is bidirectional: every definition has a registry entry with the
// same slug, and every registry slug has a definition.
//
// `facetize-settings-surface` fixes the canonical set at THIRTEEN sections and
// adds the group/position invariant: a declared group that disagrees with the
// canonical list order must fail here rather than render an interleaved heading.
// It also pins that every section labelKey resolves in every web locale — the
// modal resolves labels via `t(section.labelKey)`, which the literal `t("…")`
// scan in check-locales cannot see.
//
// `sections.ts` imports React components (lazy + lucide icons), so it cannot be
// imported by the node test runner. The canonical metadata is read from source
// text instead: `slug:` with a quoted literal is the definition's own key
// (the interface's `slug: string;` is unquoted).

import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { SETTINGS_SURFACES } from "../packages/core/src/lib/surfaces.ts";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SECTIONS_TS = new URL("../web/src/components/settings/sections.ts", import.meta.url);

// The canonical section set, in order, with the group each position belongs to.
// Source of truth: the settings-surface spec delta (`facetize-settings-surface`).
// The spec predates `mandate`, `mandate-intake` and `storage` and said "ten
// sections"; this list is what the modal actually renders.
const CANONICAL = [
  ["general", "basics"],
  ["account", "basics"],
  ["pairing", "basics"],
  ["connections", "capabilities"],
  ["models", "capabilities"],
  ["roles", "management"],
  ["layout", "management"],
  ["delegation", "management"],
  ["mandate", "management"],
  ["mandate-intake", "management"],
  ["branding", "management"],
  ["status", "management"],
  ["storage", "management"],
];

const CANONICAL_SLUGS = CANONICAL.map(([slug]) => slug);
const CANONICAL_GROUPS = CANONICAL.map(([, group]) => group);
const GROUP_ORDER = ["basics", "capabilities", "management"];

function readSectionDefinitions() {
  const src = readFileSync(SECTIONS_TS, "utf8");
  const definitions = [];
  let current = null;
  let inArray = false;

  for (const raw of src.split("\n")) {
    const line = raw.trim();
    if (!inArray) {
      if (/^export const SETTINGS_SECTIONS[^=]*=\s*\[/.test(line)) inArray = true;
      continue;
    }
    if (line.startsWith("];")) break;
    if (!line || line.startsWith("//") || line.startsWith("/*") || line.startsWith("*")) continue;

    const slug = line.match(/^slug:\s*"([^"]+)",$/);
    if (slug) {
      current = {
        slug: slug[1],
        group: null,
        labelKey: null,
        testId: null,
        adminOnly: false,
        aliases: [],
      };
      definitions.push(current);
      continue;
    }
    if (!current) continue;

    const group = line.match(/^group:\s*"([^"]+)",$/);
    if (group) {
      current.group = group[1];
      continue;
    }
    const labelKey = line.match(/^labelKey:\s*"([^"]+)",$/);
    if (labelKey) {
      current.labelKey = labelKey[1];
      continue;
    }
    const testId = line.match(/^testId:\s*"([^"]+)",$/);
    if (testId) {
      current.testId = testId[1];
      continue;
    }
    if (/^adminOnly:\s*true,?$/.test(line)) {
      current.adminOnly = true;
      continue;
    }
    const aliases = line.match(/^aliases:\s*\[(.*)\],$/);
    if (aliases) {
      current.aliases = [...aliases[1].matchAll(/"([^"]+)"/g)].map((m) => m[1]);
    }
  }

  return definitions;
}

function definitionSlugs() {
  return readSectionDefinitions().map((definition) => definition.slug);
}

function registryBySlug() {
  return new Map(SETTINGS_SURFACES.map((entry) => [entry.slug, entry]));
}

function groupRuns(definitions) {
  const runs = [];
  for (const definition of definitions) {
    if (runs[runs.length - 1] !== definition.group) runs.push(definition.group);
  }
  return runs;
}

test("sections.ts defines exactly the thirteen canonical slugs, in canonical order", () => {
  assert.deepEqual(
    definitionSlugs(),
    CANONICAL_SLUGS,
    "the Settings modal's definitions drifted from the canonical thirteen: general, account, pairing, connections, models, roles, layout, delegation, mandate, mandate-intake, branding, status, storage",
  );
});

test("the surface registry carries exactly the thirteen canonical slugs, in canonical order", () => {
  assert.deepEqual(
    SETTINGS_SURFACES.map((entry) => entry.slug),
    CANONICAL_SLUGS,
    "the `settings` registry drifted from the canonical thirteen — the modal renders only registry slugs, so anything missing is unreachable and anything extra renders an empty pane",
  );
});

test("every Settings definition has a registry entry with the same slug", () => {
  const registry = new Set(SETTINGS_SURFACES.map((s) => s.slug));
  const missing = definitionSlugs().filter((slug) => !registry.has(slug));
  assert.deepEqual(
    missing,
    [],
    `sections.ts defines ${missing.join(", ")} but the surface registry does not — the modal renders only registry slugs, so these would be unreachable`,
  );
});

test("every Settings registry slug has exactly one definition", () => {
  const slugs = definitionSlugs();
  const dupes = slugs.filter((slug, i) => slugs.indexOf(slug) !== i);
  assert.deepEqual(dupes, [], "duplicate section slugs");
  const defined = new Set(slugs);
  const orphans = SETTINGS_SURFACES.map((s) => s.slug).filter((slug) => !defined.has(slug));
  assert.deepEqual(orphans, [], `registry carries ${orphans.join(", ")} with no section definition — it would render an empty pane`);
});

test("each definition's labelKey, testId and admin gate agree with its registry entry", () => {
  const registry = registryBySlug();
  const mismatches = [];
  for (const definition of readSectionDefinitions()) {
    const entry = registry.get(definition.slug);
    if (!entry) continue; // the missing-entry test reports it
    if (entry.i18nKey !== definition.labelKey) {
      mismatches.push(`${definition.slug}: labelKey ${definition.labelKey} ≠ registry i18nKey ${entry.i18nKey}`);
    }
    if (entry.testId !== definition.testId) {
      mismatches.push(`${definition.slug}: testId ${definition.testId} ≠ registry testId ${entry.testId}`);
    }
    if (Boolean(entry.predicates?.adminOnly) !== definition.adminOnly) {
      mismatches.push(
        `${definition.slug}: adminOnly ${definition.adminOnly} ≠ registry predicates.adminOnly ${Boolean(entry.predicates?.adminOnly)}`,
      );
    }
  }
  assert.deepEqual(mismatches, [], `section metadata disagrees between sections.ts and the surface registry:\n  ${mismatches.join("\n  ")}`);
});

test("each declared group agrees with its position in the canonical list", () => {
  const definitions = readSectionDefinitions();
  const wrong = definitions
    .map((definition, index) => ({ definition, expected: CANONICAL_GROUPS[index] }))
    .filter(({ definition, expected }) => definition.group !== expected)
    .map(({ definition, expected }) => `${definition.slug}: group "${definition.group}" but position ${CANONICAL_SLUGS.indexOf(definition.slug)} is "${expected}"`);
  assert.deepEqual(wrong, [], `declared groups disagree with canonical positions:\n  ${wrong.join("\n  ")}`);
});

test("groups are listed contiguously and in Basics → Capabilities → Management order", () => {
  assert.deepEqual(
    groupRuns(readSectionDefinitions()),
    GROUP_ORDER,
    "each of Basics, Capabilities, Management must be one contiguous run, in order — a split run renders a group heading twice",
  );
});

test("mandate and mandate-intake stay separate non-alias doors", () => {
  const definitions = readSectionDefinitions();
  const mandate = definitions.find((definition) => definition.slug === "mandate");
  const intake = definitions.find((definition) => definition.slug === "mandate-intake");
  assert.ok(mandate, "mandate section definition missing");
  assert.ok(intake, "mandate-intake section definition missing");
  assert.ok(!mandate.aliases.includes("mandate-intake"), "mandate-intake must not alias mandate");
  assert.ok(!intake.aliases.includes("mandate"), "mandate must not alias mandate-intake");
});

test("alias deep links stay attached to their canonical section", () => {
  const definitions = readSectionDefinitions();
  const aliases = new Map();
  for (const definition of definitions) {
    for (const alias of definition.aliases) {
      assert.ok(!CANONICAL_SLUGS.includes(alias), `alias "${alias}" is also a canonical slug — one URL would address two sections`);
      assert.ok(!aliases.has(alias), `alias "${alias}" is claimed by both ${aliases.get(alias)} and ${definition.slug}`);
      aliases.set(alias, definition.slug);
    }
  }
  assert.equal(aliases.get("devices"), "pairing");
  assert.equal(aliases.get("wechat-app"), "pairing");
  assert.equal(aliases.get("diagnostics"), "status");
});

test("marketplace slugs are sections on neither side", () => {
  const defined = new Set(definitionSlugs());
  const registered = new Set(SETTINGS_SURFACES.map((entry) => entry.slug));
  for (const slug of ["mcp", "skills", "plugins"]) {
    assert.ok(!defined.has(slug), `${slug} must not be a Settings section definition (it is a redirect into the materials market)`);
    assert.ok(!registered.has(slug), `${slug} must not be in the settings registry (it is a redirect into the materials market)`);
  }
});

test("every section labelKey resolves in every web locale", () => {
  const localesDir = path.join(ROOT, "web", "src", "locales");
  assert.ok(existsSync(localesDir), `web locales dir missing: ${localesDir}`);
  const locales = readdirSync(localesDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();

  const missing = [];
  for (const definition of readSectionDefinitions()) {
    assert.ok(definition.labelKey, `${definition.slug}: definition carries no labelKey`);
    for (const locale of locales) {
      const bundle = JSON.parse(readFileSync(path.join(localesDir, locale, "common.json"), "utf8"));
      const label = definition.labelKey.split(".").reduce((node, part) => (node == null ? undefined : node[part]), bundle);
      if (typeof label !== "string" || label.length === 0) {
        missing.push(`${locale}: ${definition.labelKey} (${definition.slug})`);
      }
    }
  }
  assert.deepEqual(
    missing,
    [],
    `section labels would render as raw keys because these locale entries are missing or empty:\n  ${missing.join("\n  ")}`,
  );
});

test("known-unreachable case stays closed: delegation is in both lists", () => {
  // Regression pin for the bug this invariant exists for.
  assert.ok(SETTINGS_SURFACES.some((s) => s.slug === "delegation"));
  assert.ok(definitionSlugs().includes("delegation"));
});
