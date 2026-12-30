// Pure-rule tests for the phone primary entries contract.
//
// What these pin (openspec: mobile-clients / S-mobile-shell-one-nav): the three
// clients may only ADAPT one kernel-owned entry list. The gate has to fail when
// a client re-declares the order, when a "ready" target does not actually exist
// on that client, and when a gap is not explained. A gate that silently passed
// those would let the ends drift again while looking green.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  MOBILE_ENTRIES_CORE_REL,
  MOBILE_ENTRIES_SCHEMA,
  MOBILE_ENTRY_ADAPTERS,
  evaluateMobileEntries,
  parseAppRoutes,
  parseMiniappConfig,
  parseMobileEntryDeclarations,
  parseMobileEntrySlugs,
} from "../scripts/mobile-parity-gate.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const adapter = (extra = "") =>
  `import { mobileEntryDeclarations } from "@platform/core";\nexport const X = mobileEntryDeclarations("miniapp");\n${extra}`;

const CORE = `
export const MOBILE_PRIMARY_SLUGS = ["chat", "inbox"] as const;
export const MOBILE_ENTRIES = [
  {
    slug: "chat",
    webPath: "/chat",
    miniapp: { target: "pages/chat/index", ready: true },
    app: { target: "/", ready: true },
  },
  {
    slug: "inbox",
    webPath: "/inbox",
    miniapp: { target: "pages/inbox/index", ready: true },
    app: { target: "inbox", ready: true },
  },
];
`;

test("slugs: parses the kernel literal and refuses a missing one", () => {
  assert.deepEqual(parseMobileEntrySlugs(CORE).slugs, ["chat", "inbox"]);
  const missing = parseMobileEntrySlugs("export const OTHER = []");
  assert.equal(missing.error !== null, true);
  assert.deepEqual(missing.slugs, []);
});

test("declarations: reads webPath + both client destinations out of each block", () => {
  const { declarations, problems } = parseMobileEntryDeclarations(CORE);
  assert.deepEqual(problems, []);
  assert.equal(declarations.length, 2);
  assert.equal(declarations[0].webPath, "/chat");
  assert.deepEqual(declarations[0].miniapp, { target: "pages/chat/index", ready: true, pendingReason: null });
  // "/" is the app's root route and must survive parsing as a real target.
  assert.equal(declarations[0].app.target, "/");
});

test("evaluate: passes when every ready target exists and every gap is explained", () => {
  const section = evaluateMobileEntries({
    coreSource: CORE,
    adapters: { miniapp: adapter(), app: adapter() },
    miniappPages: ["pages/chat/index", "pages/inbox/index"],
    appRoutes: ["/", "/inbox"],
  });
  assert.deepEqual(section.problems, []);
  assert.equal(section.ok, true);
  assert.equal(section.schema, MOBILE_ENTRIES_SCHEMA);
  assert.equal(section.counts.canonical, 2);
  assert.deepEqual(section.counts.perClient.miniapp, { ready: 2, pending: 0 });
});

test("evaluate: a ready target that the client did not register fails the gate", () => {
  const section = evaluateMobileEntries({
    coreSource: CORE,
    adapters: { miniapp: adapter(), app: adapter() },
    // inbox page never registered on the mini-program
    miniappPages: ["pages/chat/index"],
    appRoutes: ["/", "/inbox"],
  });
  assert.equal(section.ok, false);
  assert.match(section.problems.join("\n"), /miniapp\.inbox: 声明 ready 但落点/);
});

test("evaluate: pending without a reason fails, pending with one is a named gap", () => {
  const core = CORE.replace(
    'miniapp: { target: "pages/inbox/index", ready: true },',
    'miniapp: { target: "pages/inbox/index", ready: false },',
  );
  const noReason = evaluateMobileEntries({
    coreSource: core,
    adapters: { miniapp: adapter(), app: adapter() },
    miniappPages: ["pages/chat/index"],
    appRoutes: ["/", "/inbox"],
  });
  assert.equal(noReason.ok, false);
  assert.match(noReason.problems.join("\n"), /ready=false 但没有 pendingReason/);

  const withReason = evaluateMobileEntries({
    coreSource: core.replace(
      'ready: false },',
      'ready: false, pendingReason: "待办页尚未注册" },',
    ),
    adapters: { miniapp: adapter(), app: adapter() },
    miniappPages: ["pages/chat/index"],
    appRoutes: ["/", "/inbox"],
  });
  assert.equal(withReason.ok, true);
  assert.equal(withReason.counts.perClient.miniapp.pending, 1);
});

test("evaluate: a client that re-declares the order locally fails", () => {
  const section = evaluateMobileEntries({
    coreSource: CORE,
    adapters: {
      miniapp: adapter('const OWN = ["chat", "inbox"];'),
      app: adapter(),
    },
    miniappPages: ["pages/chat/index", "pages/inbox/index"],
    appRoutes: ["/", "/inbox"],
  });
  assert.equal(section.ok, false);
  assert.match(section.problems.join("\n"), /自建的 slug 字面量数组/);
});

test("evaluate: a missing adapter or one that ignores the kernel fails", () => {
  const missing = evaluateMobileEntries({
    coreSource: CORE,
    adapters: { miniapp: adapter() },
    miniappPages: ["pages/chat/index", "pages/inbox/index"],
    appRoutes: ["/", "/inbox"],
  });
  assert.equal(missing.ok, false);
  assert.match(missing.problems.join("\n"), /app: 适配层缺失/);

  const rogue = evaluateMobileEntries({
    coreSource: CORE,
    adapters: { miniapp: adapter(), app: 'export const Y = ["chat"];' },
    miniappPages: ["pages/chat/index", "pages/inbox/index"],
    appRoutes: ["/", "/inbox"],
  });
  assert.equal(rogue.ok, false);
  assert.match(rogue.problems.join("\n"), /没有从 @platform\/core 引入/);
});

test("evaluate: duplicate or unexplained slugs fail", () => {
  const duped = CORE.replace('"chat", "inbox"', '"chat", "chat"');
  const section = evaluateMobileEntries({
    coreSource: duped,
    adapters: { miniapp: adapter(), app: adapter() },
    miniappPages: ["pages/chat/index"],
    appRoutes: ["/"],
  });
  assert.equal(section.ok, false);
  assert.match(section.problems.join("\n"), /slug 重复/);
});

test("repo: the live kernel + adapters + registrations satisfy the contract", () => {
  const core = readFileSync(path.join(ROOT, MOBILE_ENTRIES_CORE_REL), "utf8");
  const adapters = Object.fromEntries(
    Object.entries(MOBILE_ENTRY_ADAPTERS).map(([client, rel]) => [client, readFileSync(path.join(ROOT, rel), "utf8")]),
  );
  // Real inventories, not fixtures: this is the assertion that the repo as it
  // stands right now satisfies the contract (pending entries included — a named
  // gap is allowed, an unregistered "ready" target is not).
  const miniappPages = parseMiniappConfig(readFileSync(path.join(ROOT, "miniapp/src/app.config.ts"), "utf8")).pages;
  const appRoutes = parseAppRoutes(path.join(ROOT, "app/src/app"));
  const section = evaluateMobileEntries({ coreSource: core, adapters, miniappPages, appRoutes });
  assert.deepEqual(section.problems, []);
  assert.equal(section.counts.canonical, 4);
});
