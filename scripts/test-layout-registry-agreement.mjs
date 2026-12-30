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
//
// The second half of this file pins what `facetize-settings-surface` promises
// about the sections' *engines*: every section's pure view models answer what
// the v1 JSX answered (imported directly — they carry no React), and the
// settings subtree renders its loading/empty/error/confirm surfaces through the
// paradigm kit instead of the legacy states module. Those two live here because
// this is the change's settings-surface gate (`proposal.md` → Impact names this
// file) and because the unit lane runs `scripts/test-*.mjs` only: a test beside
// the component would be born orphaned.

import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { SETTINGS_SURFACES } from "../packages/core/src/lib/surfaces.ts";
import {
  BACKUP_STATE_KEY,
  DEFAULT_POLICY_KINDS,
  backupStateKey,
  draftsFromPolicy,
  policyRows,
  restoreCandidates,
  usageEntries,
} from "../web/src/components/settings/storage-view.ts";
import {
  assignmentPayload,
  mergeAssignment,
  secondaryChoices,
  toggleSecondary,
} from "../web/src/components/settings/roles-view.ts";
import {
  groupBindingsByPack,
  needsRoleMapping,
  visibleBindings,
} from "../web/src/components/settings/bindings-view.ts";
import {
  sharedServiceSaveBody,
  userKeySaveBody,
} from "../web/src/components/settings/search-service-view.ts";
import {
  EMPTY_BLOCK,
  dayToEpoch,
  domainBlock,
  epochToDay,
  ledgerWindow,
  parseLimitInput,
  toggleLevel,
} from "../web/src/components/settings/mandate-view.ts";
import {
  DEFAULT_REVOKE_WINDOW,
  clampDailyBudget,
  clampRevokeWindow,
  modelValue,
  routeState,
  toggleUnlocked,
} from "../web/src/components/settings/delegation-view.ts";
import {
  hideable,
  toggleHidden,
  withRoleValue,
} from "../web/src/components/settings/layout-view.ts";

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

/* ── settings view models (facetize-settings-surface 2.x) ─────────────────────
 *
 * Each migrated section's answer-producing logic lives in a pure `*-view.ts`
 * beside it; these cases are what "the rendered information is identical" means
 * when there is no browser to ask. */

const SETTINGS_DIR = path.join(ROOT, "web", "src", "components", "settings");

const USAGE = {
  chat: { sessions: 3, messages: 12, bytes: 3000 },
  cron: { sessions: 1, messages: 2, bytes: 1000 },
  bot: { sessions: 2, messages: 5, bytes: 2000 },
  transcripts: { bytes: 4000, files: 7 },
  resources: { bytes: 5000, files: 9 },
};

test("storage usage keeps the v1 row order and the session/file noun split", () => {
  const entries = usageEntries(USAGE);
  assert.deepEqual(
    entries.map((entry) => entry.key),
    ["chat", "cron", "bot", "transcripts", "resources"],
    "the usage readout reordered — v1 listed the three session kinds, then transcripts, then resources",
  );
  assert.deepEqual(entries[0], { key: "chat", count: 3, unit: "sessions", bytes: 3000 });
  assert.deepEqual(entries[3], { key: "transcripts", count: 7, unit: "files", bytes: 4000 });
  assert.deepEqual(entries[4], { key: "resources", count: 9, unit: "files", bytes: 5000 });
});

test("retention rows fall back to the v1 kinds and a 0/0 policy, and start clean", () => {
  const rows = policyRows(null, null, null);
  assert.deepEqual(
    rows.map((row) => row.kind),
    [...DEFAULT_POLICY_KINDS],
    "without a retention response the editor must still show the kinds v1 showed",
  );
  for (const row of rows) {
    assert.deepEqual(row.current, { windowDays: 0, keepLast: 0 });
    assert.deepEqual(row.draft, { windowDays: "0", keepLast: "0" });
    assert.equal(row.dirty, false, "a row the user has not touched must not enable Save");
  }
});

test("a retention row is dirty only when a draft field differs from the stored value", () => {
  const policy = { chat: { windowDays: 30, keepLast: 2 } };
  const draft = { chat: { windowDays: "30", keepLast: "2" } };
  assert.equal(policyRows(["chat"], policy, draft)[0].dirty, false);

  const windowEdit = policyRows(["chat"], policy, { chat: { windowDays: "31", keepLast: "2" } });
  assert.equal(windowEdit[0].dirty, true);
  assert.equal(windowEdit[0].current.windowDays, 30, "the stored value stays the comparison base");

  const keepEdit = policyRows(["chat"], policy, { chat: { windowDays: "30", keepLast: "3" } });
  assert.equal(keepEdit[0].dirty, true);

  // "" is not "0": clearing an input is an edit, not a no-op.
  const cleared = policyRows(["chat"], policy, { chat: { windowDays: "", keepLast: "2" } });
  assert.equal(cleared[0].dirty, true);
});

test("drafts seeded from the server keep string inputs and skip unlisted kinds", () => {
  assert.deepEqual(draftsFromPolicy({ chat: { windowDays: 0, keepLast: 4 } }), {
    chat: { windowDays: "0", keepLast: "4" },
  });
  assert.deepEqual(draftsFromPolicy(null), {});
});

test("every backup state maps to a non-empty, distinct copy key", () => {
  const states = [
    "none",
    "unreachable",
    "drill-failed",
    "unverified",
    "usable",
    "backup-failed",
    "in-progress",
  ];
  const keys = states.map((state) => backupStateKey(state));
  assert.deepEqual(
    keys,
    ["none", "unreachable", "drillFailed", "unverified", "usable", "backupFailed", "inProgress"],
    "the backup-state copy key drifted — the section would render the raw key",
  );
  assert.equal(new Set(keys).size, states.length, "two states share one copy key");
  assert.deepEqual(Object.keys(BACKUP_STATE_KEY).sort(), [...states].sort());
});

test("only ready backups are offered for restore", () => {
  const rows = [
    { id: "a", status: "ready" },
    { id: "b", status: "running" },
    { id: "c", status: "failed" },
  ];
  assert.deepEqual(
    restoreCandidates(rows).map((row) => row.id),
    ["a"],
    "a running/failed backup must never reach the restore entry",
  );
});

test("the roles PUT body always carries primary, secondary and admin", () => {
  const row = { email: "a@example.com", primary: "stock", secondary: ["legal"], admin: false };
  assert.deepEqual(assignmentPayload(row), {
    primary: "stock",
    secondary: ["legal"],
    admin: false,
  });
  assert.deepEqual(assignmentPayload(row, { admin: true }), {
    primary: "stock",
    secondary: ["legal"],
    admin: true,
  });
  assert.deepEqual(Object.keys(assignmentPayload(row)).sort(), ["admin", "primary", "secondary"]);
});

test("merging a patch does not mutate the row it came from", () => {
  const row = { email: "a@example.com", primary: "stock", secondary: [], admin: false };
  const merged = mergeAssignment(row, { secondary: ["legal"] });
  assert.deepEqual(row.secondary, [], "the list row must be left untouched for React's diff");
  assert.deepEqual(merged.secondary, ["legal"]);
  assert.equal(merged.primary, "stock");
});

test("secondary chips exclude the primary role and toggle one slug at a time", () => {
  assert.deepEqual(secondaryChoices(["stock", "legal", "technical"], "stock"), [
    "legal",
    "technical",
  ]);
  assert.deepEqual(toggleSecondary(["legal"], "technical"), ["legal", "technical"]);
  assert.deepEqual(toggleSecondary(["legal", "technical"], "legal"), ["technical"]);
  assert.deepEqual(toggleSecondary([], "legal"), ["legal"]);
});

test("deprecated bindings are history and never render as requirements", () => {
  const rows = [
    { packId: "erp", key: "kingdee", status: "satisfied" },
    { packId: "erp", key: "gone", status: "deprecated" },
  ];
  assert.deepEqual(visibleBindings(rows).map((row) => row.key), ["kingdee"]);
});

test("bindings group per pack in first-seen order, rows keep the ledger's order", () => {
  const rows = [
    { packId: "erp", key: "kingdee", status: "satisfied" },
    { packId: "wms", key: "warehouse", status: "unmapped" },
    { packId: "erp", key: "carrier", status: "unwired" },
  ];
  const groups = groupBindingsByPack(rows);
  assert.deepEqual(groups.map((group) => group.packId), ["erp", "wms"]);
  assert.deepEqual(groups[0].rows.map((row) => row.key), ["kingdee", "carrier"]);
  assert.deepEqual(groups[1].rows.map((row) => row.key), ["warehouse"]);
});

test("the role picker's data is fetched only when a live role row exists", () => {
  assert.equal(needsRoleMapping([{ packId: "p", key: "k", status: "missing" }]), false);
  assert.equal(
    needsRoleMapping([{ packId: "p", key: "k", status: "unmapped", role: "wms" }]),
    true,
  );
  assert.equal(
    needsRoleMapping([{ packId: "p", key: "k", status: "deprecated", role: "wms" }]),
    false,
    "a deprecated role row is not rendered, so it must not cost a round trip",
  );
});

test("the user-key body never writes the empty string unless the user cleared", () => {
  assert.deepEqual(userKeySaveBody("", false), {}, "blank = keep the stored key (G10)");
  assert.deepEqual(userKeySaveBody("   ", false), {});
  assert.deepEqual(userKeySaveBody(" sk-1 ", false), { key: "sk-1" }, "the key is trimmed, never echoed");
  assert.deepEqual(userKeySaveBody("ignored", true), { key: "" }, "only the clear action sends the empty string");
});

test("the shared-service body omits what the user did not change", () => {
  assert.deepEqual(
    sharedServiceSaveBody({ url: "https://relay.test/api", token: "" }, { url: "https://relay.test/api" }),
    {},
    "an untouched URL and a blank token must both be omitted — blank means keep (G10)",
  );
  assert.deepEqual(
    sharedServiceSaveBody({ url: " https://new.test/api ", token: "tok" }, { url: "https://relay.test/api" }),
    { url: "https://new.test/api", token: "tok" },
  );
  assert.deepEqual(sharedServiceSaveBody({ url: "https://new.test", token: "tok" }, { url: "x" }, "url"), {
    url: "",
  });
  assert.deepEqual(sharedServiceSaveBody({ url: "https://new.test", token: "tok" }, { url: "x" }, "token"), {
    token: "",
  });
});

/* ── kit adoption (facetize-settings-surface 2.x / 5.1) ──────────────────── */

function walk(dir) {
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walk(full));
    else if (/\.(ts|tsx)$/.test(entry.name)) out.push(full);
  }
  return out;
}

function readSection(name) {
  return readFileSync(path.join(SETTINGS_DIR, name), "utf8");
}

test("the settings subtree has no legacy states-module consumer left", () => {
  const offenders = walk(SETTINGS_DIR)
    .filter((file) => readFileSync(file, "utf8").includes("states-kit"))
    .map((file) => path.relative(ROOT, file));
  assert.deepEqual(
    offenders,
    [],
    `settings/ still imports the legacy states module — the migration leaves states-kit to the pages outside this subtree:\n  ${offenders.join("\n  ")}`,
  );
});

test("each migrated section renders its states through the paradigm kit", () => {
  const expectations = [
    ["StorageSection.tsx", ["KPIRow", "DashboardGrid", "LoadingState", "ErrorState", "ConfirmDialog"]],
    ["RolesSection.tsx", ["DataTable"]],
    ["CredentialDoors.tsx", ["LoadingState", "ErrorState"]],
    ["ConnectorBindingsView.tsx", ["DataTable", "LoadingState", "ErrorState"]],
    ["SearchServiceCard.tsx", ["LoadingState", "ErrorState"]],
    ["MandateSection.tsx", ["DataTable", "LoadingState", "ErrorState"]],
    ["DelegationSection.tsx", ["LoadingState", "ErrorState"]],
    ["LayoutSection.tsx", ["DataTable", "LoadingState", "ErrorState"]],
  ];
  const missing = [];
  for (const [file, parts] of expectations) {
    const src = readSection(file);
    const kitImport = src.match(/import\s*\{[\s\S]*?\}\s*from\s*"@finddatatechnology\/facet-components"/);
    const imported = kitImport ? kitImport[0] : "";
    for (const part of parts) {
      if (!new RegExp(`\\b${part}\\b`).test(imported)) {
        missing.push(`${file}: ${part} is not imported from the kit`);
      }
    }
  }
  assert.deepEqual(missing, [], `a migrated section fell back to a hand-written surface:\n  ${missing.join("\n  ")}`);
});


/* ── wave 3 view models (facetize-settings-surface 4.x) ──────────────────── */

test("an unconfigured mandate domain is advise-only with no quota and no scope", () => {
  assert.deepEqual(domainBlock(null, "ops"), EMPTY_BLOCK);
  const merged = domainBlock(
    { domains: { ops: { mode: "draft", limits: { count: 3 }, readScope: ["public"] } } },
    "ops",
  );
  assert.equal(merged.mode, "draft", "a stored mode wins over the default");
  assert.deepEqual(merged.limits, { amount: null, count: 3 }, "a partial limits object keeps the missing half null");
  assert.deepEqual(merged.readScope, ["public"]);
  assert.deepEqual(merged.discloseScope, [], "read scope never implies disclose scope");
});

test("the mandate expiry input round-trips local days through the stored instant", () => {
  assert.equal(dayToEpoch(""), null, "a cleared date stores null, never NaN");
  const epoch = dayToEpoch("2026-03-09");
  assert.ok(epoch !== null);
  assert.equal(epochToDay(epoch), "2026-03-09");
  assert.equal(new Date(epoch).getHours(), 23, "the stored instant is the day's last hour, as v1 wrote it");
  assert.equal(epochToDay(null), "");
});

test("a mandate scope level toggles one level at a time without mutating the list", () => {
  const before = ["internal"];
  assert.deepEqual(toggleLevel(before, "finance"), ["internal", "finance"]);
  assert.deepEqual(toggleLevel(before, "internal"), []);
  assert.deepEqual(before, ["internal"], "the stored list is never mutated in place");
});

test("a ledger row is revoked over its window, reversible only before it", () => {
  const now = 1_000_000;
  assert.equal(ledgerWindow({ revoked_at: "2026-01-01T00:00:00Z", reversible_until: now + 1 }, now), "revoked");
  assert.equal(ledgerWindow({ revoked_at: null, reversible_until: now + 1 }, now), "reversible");
  assert.equal(ledgerWindow({ revoked_at: null, reversible_until: now }, now), "irreversible", "the window closes at the instant");
  assert.equal(ledgerWindow({ revoked_at: null, reversible_until: null }, now), "irreversible");
});

test("mandate number inputs clear to null and never go negative", () => {
  assert.equal(parseLimitInput(""), null);
  assert.equal(parseLimitInput("  "), null);
  assert.equal(parseLimitInput("3"), 3);
  assert.equal(parseLimitInput("-2"), 0);
  assert.equal(parseLimitInput("abc"), 0);
});

test("a locked delegation category reports owner whatever the stored route says", () => {
  const policy = {
    enabled: true,
    routes: { "config-change": "deputy", default: "deputy" },
    maxSeverity: "normal",
    dailyBudget: 5,
    digest: "daily",
    model: null,
  };
  const locked = routeState(policy, "config-change");
  assert.equal(locked.lockedByDefault, true);
  assert.equal(locked.selectable, false);
  assert.equal(locked.value, "owner", "an unlocked-but-not-selectable row must not show a widened route");

  const unlocked = routeState({ ...policy, unlocked: ["config-change"] }, "config-change");
  assert.equal(unlocked.selectable, true);
  assert.equal(unlocked.value, "deputy");

  assert.equal(routeState(policy, "routine-ops").value, "deputy", "an unlisted category inherits routes.default");
  assert.equal(routeState({ ...policy, routes: {} }, "routine-ops").value, "owner");
});

test("unlocking a delegation category seeds the revoke window the server requires", () => {
  const base = {
    enabled: true,
    routes: {},
    maxSeverity: "normal",
    dailyBudget: 5,
    digest: "daily",
    model: null,
  };
  const first = toggleUnlocked(base, "hr", true);
  assert.deepEqual(first.unlocked, ["hr"]);
  assert.equal(first.revokeWindowMinutes, DEFAULT_REVOKE_WINDOW, "an unlock with no window would be refused");

  const kept = toggleUnlocked({ ...base, unlocked: ["hr"], revokeWindowMinutes: 15 }, "hr", true);
  assert.equal(kept.revokeWindowMinutes, 15, "an existing window is not reset");

  const last = toggleUnlocked({ ...base, unlocked: ["hr"], revokeWindowMinutes: 15 }, "hr", false);
  assert.deepEqual(last.unlocked, [], "unchecking removes the category");
});

test("delegation window, budget and model inputs clamp exactly as v1 did", () => {
  assert.equal(clampRevokeWindow(0), DEFAULT_REVOKE_WINDOW, "an empty input falls back to the default, as v1 did");
  assert.equal(clampRevokeWindow(-5), 1);
  assert.equal(clampRevokeWindow(99_999), 7 * 24 * 60);
  assert.equal(clampRevokeWindow(Number.NaN), DEFAULT_REVOKE_WINDOW);
  assert.equal(clampDailyBudget(0), 1);
  assert.equal(clampDailyBudget(7), 7);
  assert.equal(modelValue("  "), null, "a blank model means inherit");
  assert.equal(modelValue(" qwen-max "), "qwen-max");
});

test("a role picker clears its entry when the user goes back to inherit", () => {
  assert.deepEqual(withRoleValue({ ops: "simple" }, "ops", ""), {}, "inherit deletes the key, it never stores an empty string");
  assert.deepEqual(withRoleValue({ ops: "simple" }, "ops", "standard-snapshot"), { ops: "standard-snapshot" });
  assert.deepEqual(withRoleValue(undefined, "ops", "simple"), { ops: "simple" });
  const before = { ops: "simple" };
  withRoleValue(before, "ops", "standard-snapshot");
  assert.deepEqual(before, { ops: "simple" }, "the config record is never mutated in place");
});

test("hiding a surface toggles it, and the layout section can never hide itself", () => {
  assert.deepEqual(toggleHidden([], "chat"), ["chat"]);
  assert.deepEqual(toggleHidden(["chat", "agents"], "chat"), ["agents"]);
  const before = ["chat"];
  toggleHidden(before, "chat");
  assert.deepEqual(before, ["chat"], "the stored list is never mutated in place");

  const surfaces = [{ slug: "layout" }, { slug: "chat" }];
  assert.deepEqual(hideable(surfaces), [{ slug: "chat" }], "hiding layout would strand the operator with no way back");
});
