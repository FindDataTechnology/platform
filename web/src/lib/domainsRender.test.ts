import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { groupDomains, domainById, domainTrialPrompt, evidenceState, backingKind, packLabels, cardEvidenceState, packHref, filterDomains, filterBuckets, coverageStats, readVerdict, verdictView, employerAnchorKind, capabilityUsesRows, capabilityUsedByRows, abilityRows, catalogAbilities, filterCatalogAbilities, hydrateDomainAbilities, employerReadingStale, type DomainPayload } from "./domainsRender.ts";

const payload: DomainPayload = {
  lines: [
    { id: "wire", label: "Wire" },
    { id: "erp", label: "ERP" },
  ],
  domains: [
    { id: "a", label: "A", tagline: "t", line: "wire", entry: { kind: "web", name: "A", url: "https://a" }, state: "clickable", externalLinkAllowed: true },
    { id: "b", label: "B", tagline: "t", line: "erp", entry: { kind: "web", name: "B", url: "https://b" }, state: "clickable", externalLinkAllowed: true },
    { id: "c", label: "C", tagline: "t", line: "wire", entry: { kind: "web", name: "C", url: "https://c" }, state: "clickable", externalLinkAllowed: true },
  ],
};

const ids = (groups: ReturnType<typeof groupDomains>) => groups.flatMap((g) => g.items.map((d) => d.id)).sort();

test("groupDomains keeps every domain and groups by line", () => {
  const groups = groupDomains(payload);
  assert.deepEqual(ids(groups), ["a", "b", "c"]);
  assert.deepEqual(groups.map((g) => g.line.id), ["wire", "erp"]);
});

test("an undeclared line is surfaced, never dropped", () => {
  const p = structuredClone(payload);
  p.domains[0]!.line = "ghost";
  const groups = groupDomains(p);
  assert.deepEqual(ids(groups), ["a", "b", "c"]);
  assert.ok(groups.some((g) => g.line.id === "__other"));
});

test("a dropped domain is visible as a set mismatch", () => {
  const p = structuredClone(payload);
  p.domains.pop();
  assert.notDeepEqual(ids(groupDomains(p)), ["a", "b", "c"]);
});

test("domainById finds or returns null", () => {
  assert.equal(domainById(payload, "b")?.id, "b");
  assert.equal(domainById(payload, "nope"), null);
});

test("evidenceState recomputes freshness at render time", () => {
  const now = Date.parse("2026-11-29T12:00:00Z");
  const base = { present: true, checked_at: "2026-11-29T00:00:00Z", public_ok: true, click_ok: true, reset_ok: true, fresh: true };
  assert.equal(evidenceState(base, now), "fresh");
  assert.equal(evidenceState({ ...base, checked_at: "2026-11-27T00:00:00Z" }, now), "stale");
  assert.equal(evidenceState({ ...base, present: false, checked_at: null }, now), "none");
  assert.equal(evidenceState(null, now), "none");
});

test("backingKind never invents a bundle", () => {
  assert.equal(backingKind({ kind: "pack", packs: ["x"], recipe: null }), "pack");
  assert.equal(backingKind({ kind: "pack", packs: [], recipe: null }), "none");
  assert.equal(backingKind({ kind: "recipe", packs: [], recipe: "stock" }), "recipe");
  assert.equal(backingKind({ kind: "none", packs: [], recipe: null }), "none");
  assert.equal(backingKind(null), "none");
});

test("packLabels never renders [object Object] for structured packs", () => {
  // 线上形态（2026-12-06 实测）：backing.packs 已是对象数组，且带 packBindings。
  const live = {
    kind: "pack" as const,
    packs: [{ packId: "zxuH617", displayName: "识律 · 法律检索套件" }],
    packBindings: [{ packId: "zxuH617", displayName: "识律 · 法律检索套件", role: "primary", requirement: "required" }],
    recipe: null,
  };
  assert.deepEqual(packLabels(live), ["识律 · 法律检索套件"]);

  // 迁移前的字符串数组仍必须工作（老归档页/旧 payload）。
  assert.deepEqual(packLabels({ kind: "pack", packs: ["a", "b"], recipe: null }), ["a", "b"]);

  // 只有对象数组、没有 bindings 时，也不能把对象丢进 JSX。
  assert.deepEqual(
    packLabels({ kind: "pack", packs: [{ packId: "p1", displayName: "包一" }, { packId: "p2" }], recipe: null }),
    ["包一", "p2"],
  );

  // 空/缺省。
  assert.deepEqual(packLabels(null), []);
  assert.deepEqual(packLabels({ kind: "none", packs: [], recipe: null }), []);
});

test("cardEvidenceState: internal badge precedence over access", () => {
  const now = Date.parse("2026-11-29T12:00:00Z");
  // internal + access=login → internal (not login)
  assert.equal(cardEvidenceState({
    status: { kind: "internal", last_verified: null, time_to_try_sec: null },
    access: "login", visibility: "internal",
    evidence: { present: true, checked_at: "2026-11-29T00:00:00Z", public_ok: true, click_ok: true, reset_ok: true, fresh: true },
  }, now), "internal");
  // status.kind=internal but visibility=public → still internal (status authoritative)
  assert.equal(cardEvidenceState({
    status: { kind: "internal", last_verified: null, time_to_try_sec: null },
    access: "login", visibility: "public",
    evidence: { present: false, checked_at: null, public_ok: null, click_ok: null, reset_ok: null, fresh: false },
  }, now), "internal");
  // visibility=internal but status=available → still internal (visibility is authoritative)
  assert.equal(cardEvidenceState({
    status: { kind: "available", last_verified: "2026-11-29", time_to_try_sec: 60 },
    access: "public", visibility: "internal",
    evidence: { present: true, checked_at: "2026-11-29T00:00:00Z", public_ok: true, click_ok: true, reset_ok: true, fresh: true },
  }, now), "internal");
});

test("cardEvidenceState: available ∧ fresh → access-based", () => {
  const now = Date.parse("2026-11-29T12:00:00Z");
  const fresh = { present: true, checked_at: "2026-11-29T00:00:00Z", public_ok: true, click_ok: true, reset_ok: true, fresh: true };
  assert.equal(cardEvidenceState({
    status: { kind: "available", last_verified: "2026-11-29", time_to_try_sec: 60 },
    access: "public", visibility: "public", evidence: fresh,
  }, now), "available");
  assert.equal(cardEvidenceState({
    status: { kind: "available", last_verified: "2026-11-29", time_to_try_sec: 60 },
    access: "login", visibility: "public", evidence: fresh,
  }, now), "login");
  assert.equal(cardEvidenceState({
    status: { kind: "available", last_verified: "2026-11-29", time_to_try_sec: 60 },
    access: "tool", visibility: "public", evidence: fresh,
  }, now), "tool");
});

test("cardEvidenceState: web/none/unknown access values keep their own badge, auth folds to login", () => {
  const now = Date.parse("2026-11-29T12:00:00Z");
  const fresh = { present: true, checked_at: "2026-11-29T00:00:00Z", public_ok: true, click_ok: true, reset_ok: true, fresh: true };
  const d = (access: string | undefined) => cardEvidenceState({
    status: { kind: "available", last_verified: "2026-11-29", time_to_try_sec: 60 },
    access, visibility: "public", evidence: fresh,
  }, now);
  assert.equal(d("web"), "web");
  assert.equal(d("none"), "none");
  assert.equal(d("auth"), "login");
  assert.equal(d("bogus"), "unknown");
  assert.equal(d(undefined), "unknown");
});

test("cardEvidenceState: available ∧ stale → stale", () => {
  const now = Date.parse("2026-11-29T12:00:00Z");
  const stale = { present: true, checked_at: "2026-11-20T00:00:00Z", public_ok: true, click_ok: true, reset_ok: true, fresh: false };
  assert.equal(cardEvidenceState({
    status: { kind: "available", last_verified: "2026-11-20", time_to_try_sec: 60 },
    access: "public", visibility: "public", evidence: stale,
  }, now), "stale");
  // Page opened a day after snapshot → still stale, not green
  const late = Date.parse("2026-11-30T12:00:00Z");
  assert.equal(cardEvidenceState({
    status: { kind: "available", last_verified: "2026-11-30", time_to_try_sec: 60 },
    access: "public", visibility: "public", evidence: stale,
  }, late), "stale");
});

test("cardEvidenceState: evidence missing/present=false → fallback to access", () => {
  const now = Date.parse("2026-11-29T12:00:00Z");
  assert.equal(cardEvidenceState({
    status: { kind: "available", last_verified: null, time_to_try_sec: null },
    access: "public", visibility: "public", evidence: null,
  }, now), "available");
  assert.equal(cardEvidenceState({
    status: { kind: "available", last_verified: null, time_to_try_sec: null },
    access: "login", visibility: "public", evidence: { present: false, checked_at: null, public_ok: null, click_ok: null, reset_ok: null, fresh: false },
  }, now), "login");
});

test("cardEvidenceState: stale status stays stale even with fresh evidence", () => {
  const now = Date.parse("2026-11-29T12:00:00Z");
  const fresh = { present: true, checked_at: "2026-11-29T00:00:00Z", public_ok: true, click_ok: true, reset_ok: true, fresh: true };
  assert.equal(cardEvidenceState({
    status: { kind: "stale", last_verified: "2026-11-29", time_to_try_sec: 60 },
    access: "public", visibility: "public", evidence: fresh,
  }, now), "stale");
});

test("cardEvidenceState: unparseable checked_at → fallback to access", () => {
  const now = Date.parse("2026-11-29T12:00:00Z");
  const broken = { present: true, checked_at: "not-a-date", public_ok: true, click_ok: true, reset_ok: true, fresh: true };
  assert.equal(cardEvidenceState({
    status: { kind: "available", last_verified: "2026-11-29", time_to_try_sec: 60 },
    access: "public", visibility: "public", evidence: broken,
  }, now), "available");
});

test("packHref: surface-specific routes", () => {
  assert.equal(packHref("zxuH617", "facet"), "#/packs/zxuH617");
  assert.equal(packHref("zxuH617", "app"), "/agents/zxuH617");
  assert.equal(packHref("zxuH617", "official"), "https://facet.finddatatech.cloud/#/packs/zxuH617");
  // empty packId → market homepage
  assert.equal(packHref("", "facet"), "https://facet.finddatatech.cloud/#/packs");
  assert.equal(packHref("", "app"), "/agents");
  // encodeURIComponent
  assert.equal(packHref("a/b c", "facet"), "#/packs/a%2Fb%20c");
});

// ── domain-solution-filters ──────────────────────────────────────────────
const NOW = Date.parse("2026-11-29T12:00:00Z");
const freshEv = { present: true, checked_at: "2026-11-29T00:00:00Z", public_ok: true, click_ok: true, reset_ok: true, fresh: true };
const staleEv = { present: true, checked_at: "2026-11-20T00:00:00Z", public_ok: true, click_ok: true, reset_ok: true, fresh: true };
const mk = (id: string, over: Record<string, unknown> = {}) => ({
  id, label: id, tagline: `tag ${id}`, line: "wire",
  entry: { kind: "web", name: id, url: `https://${id}` }, state: "clickable", externalLinkAllowed: true,
  ...over,
});
const filterPayload = {
  lines: [{ id: "wire", label: "Wire" }],
  domains: [
    mk("serious-text", { label: "识律", status: { kind: "available", last_verified: null, time_to_try_sec: null }, access: "public", visibility: "public", evidence: freshEv }),
    mk("overdue", { status: { kind: "available", last_verified: null, time_to_try_sec: null }, access: "public", visibility: "public", evidence: staleEv }),
    mk("login-one", { status: { kind: "available", last_verified: null, time_to_try_sec: null }, access: "login", visibility: "public", evidence: freshEv }),
    mk("tool-one", { status: { kind: "available", last_verified: null, time_to_try_sec: null }, access: "tool", visibility: "public", evidence: freshEv }),
    mk("internal-one", { status: { kind: "internal", last_verified: null, time_to_try_sec: null }, access: "public", visibility: "public" }),
  ],
} as unknown as DomainPayload;

test("filterBuckets reuses cardEvidenceState; a stale domain lands in stale, not available", () => {
  const b = filterBuckets(filterPayload, NOW);
  assert.deepEqual(b, { available: 1, stale: 1, login: 1, tool: 1, internal: 1 });
  // negative: the overdue domain is NOT in the available bucket
  const avail = filterDomains(filterPayload, { status: "available" }, NOW).map((d) => d.id);
  assert.deepEqual(avail, ["serious-text"]);
  // and the stale one is reachable only via the internal chip (un-tryable side)
  const internal = filterDomains(filterPayload, { status: "internal" }, NOW).map((d) => d.id).sort();
  assert.deepEqual(internal, ["internal-one", "overdue", "tool-one"]);
});

test("filterDomains text search is case-insensitive across label and tagline", () => {
  assert.deepEqual(filterDomains(filterPayload, { q: "SERIOUS" }, NOW).map((d) => d.id), ["serious-text"]);
  assert.deepEqual(filterDomains(filterPayload, { q: "识律" }, NOW).map((d) => d.id), ["serious-text"]);
  assert.deepEqual(filterDomains(filterPayload, { q: "tag login" }, NOW).map((d) => d.id), ["login-one"]);
});

test("filterDomains falls back to all on empty or unknown status", () => {
  assert.equal(filterDomains(filterPayload, {}, NOW).length, 5);
  assert.equal(filterDomains(filterPayload, { status: "unknown-value" }, NOW).length, 5);
  assert.equal(filterDomains({ lines: [], domains: [] } as DomainPayload, { status: "available" }, NOW).length, 0);
});

// ── domain-solution-coverage-stats ───────────────────────────────────────
test("coverageStats counts from the payload; dossier and realRun stay side by side", () => {
  const stats = coverageStats(filterPayload, NOW);
  assert.equal(stats.total, 5);
  assert.deepEqual(stats.dossier, { covered: 0, total: 5 }); // fixture has no dossiers
  assert.deepEqual(stats.demo, { covered: 0, total: 5 });
  assert.deepEqual(stats.evidencePresent, { covered: 4, total: 5 });
  // staleEv is present but overdue -> present counts, fresh does not
  assert.deepEqual(stats.evidenceFresh, { covered: 3, total: 5 });
  assert.deepEqual(stats.backing, { covered: 0, total: 5 });
  // anti-mask: a full dossier count must never be substituted for the evidence count
  const rich = structuredClone(filterPayload) as unknown as { domains: Record<string, unknown>[] };
  for (const d of rich.domains) d.dossier = { outcomes: [{ zh: "x", en: "y" }], problem: "p", quickstart: "q" };
  (rich.domains[0] as Record<string, unknown>).dossier = { outcomes: [], problem: "p", quickstart: "q", example_exchange: { source: "s", as_of: "2026-11-29", turns: [] } };
  (rich.domains[1] as Record<string, unknown>).dossier = { outcomes: [], problem: "p", quickstart: "q", example_exchange: { source: "", as_of: "2026-11-29", turns: [] } };
  const s2 = coverageStats(rich as unknown as DomainPayload, NOW);
  assert.equal(s2.dossier.covered, 5);
  assert.equal(s2.realRun.covered, 1); // missing source is not a real run
  assert.notEqual(s2.dossier.covered, s2.realRun.covered); // the two must be distinct, not masked
});

test("coverageStats is read-only and tolerates an empty payload", () => {
  const before = JSON.stringify(filterPayload);
  coverageStats(filterPayload, NOW);
  assert.equal(JSON.stringify(filterPayload), before);
  const empty = coverageStats({ lines: [], domains: [] } as DomainPayload, NOW);
  assert.deepEqual(empty.dossier, { covered: 0, total: 0 });
  assert.equal(empty.total, 0);
});

// 2.2 (onboard-commitment-market-solution): the verdict block reads the real
// get_verdict reply out of example_exchange; a stale pass must NOT present as
// a green pass, and undecidable must be its own tone with a missing list.
const verdictEx = {
  source: "fd-commitment-registry", as_of: "2026-12-06",
  turns: [
    { role: "user", zh: "读一下承诺", en: "read it" },
    { role: "agent", zh: JSON.stringify({ status: "ok", verdict: { state: "pass", stale: true, staleReasons: ["criterion_bumped(x:1->2)"], missing: [], evidence: [{ rerun: "python3 verdict_stale_reader.py" }] } }), en: "{}" },
  ],
};

test("readVerdict extracts state/stale/reasons/reruns from the agent turn", () => {
  const v = readVerdict(verdictEx as never);
  assert.equal(v?.state, "pass");
  assert.equal(v?.stale, true);
  assert.deepEqual(v?.staleReasons, ["criterion_bumped(x:1->2)"]);
  assert.deepEqual(v?.reruns, ["python3 verdict_stale_reader.py"]);
});

test("readVerdict returns null when no structured verdict is present", () => {
  assert.equal(readVerdict(null), null);
  assert.equal(readVerdict({ source: "s", as_of: "a", turns: [{ role: "agent", zh: "not json", en: "" }] } as never), null);
});

test("verdictView: a stale pass is never the green tone; undecidable lists missing", () => {
  const stalePass = readVerdict(verdictEx as never)!;
  assert.equal(verdictView(stalePass, true).tone, "stale");
  assert.notEqual(verdictView(stalePass, true).tone, "pass");
  assert.equal(verdictView({ state: "pass", stale: false, staleReasons: [], missing: [], reruns: [] }, true).tone, "pass");
  assert.equal(verdictView({ state: "undecidable", stale: false, staleReasons: [], missing: ["criterion-x"], reruns: [] }, true).tone, "undecidable");
});

test("domainTrialPrompt: en takes prompt_en when present", () => {
  assert.equal(domainTrialPrompt({ kind: "script", prompt: "中文提示", prompt_en: "English prompt" }, "en-US"), "English prompt");
});

test("domainTrialPrompt: en without prompt_en falls back to zh", () => {
  assert.equal(domainTrialPrompt({ kind: "script", prompt: "中文提示" }, "en"), "中文提示");
});

test("domainTrialPrompt: zh always takes prompt", () => {
  assert.equal(domainTrialPrompt({ kind: "script", prompt: "中文提示", prompt_en: "English prompt" }, "zh-CN"), "中文提示");
});

test("domainTrialPrompt: a missing demo yields empty", () => {
  assert.equal(domainTrialPrompt(null, "en"), "");
  assert.equal(domainTrialPrompt(undefined, "zh"), "");
});

// 2.3 (onboard-commitment-market-solution): a brand name is not an anchor.
test("employerAnchorKind accepts credit codes and legal names, rejects brands", () => {
  assert.equal(employerAnchorKind("91440300708461136T"), "credit_code");
  assert.equal(employerAnchorKind(" 华为技术有限公司 "), "legal_name");
  assert.equal(employerAnchorKind("腾讯"), "rejected");
  assert.equal(employerAnchorKind(""), "rejected");
});

// 5.2 (restore-solution-distinctiveness): forward/backward capability projections.
const caps = [
  { id: "LEX", label: "法律文本", label_en: "Legal text", used_by: ["serious-text", "bench"] },
  { id: "ONTOLOGY", label: "本体", label_en: "Ontology", used_by: [] },
];
const capDomains = [
  { id: "serious-text", label: "严肃文本", label_en: "Serious text", tagline: "t", line: "l", entry: { kind: "web", name: "s", url: "https://s" }, state: "clickable", externalLinkAllowed: true },
];

test("capabilityUsesRows: labels come from the same payload, unknown ids stay visible", () => {
  const zh = capabilityUsesRows(["LEX", "MISSING"], caps, true);
  assert.deepEqual(zh.map((r) => r.label), ["法律文本", "MISSING"]);
  assert.equal(zh[0]!.href, "https://facet.finddatatech.cloud/#/?cap=LEX");
  const en = capabilityUsesRows(["LEX"], caps, false);
  assert.deepEqual(en.map((r) => r.label), ["Legal text"]);
  assert.deepEqual(capabilityUsesRows(undefined, caps, true), []);
});

test("capabilityUsedByRows: reverse projection links back to the solution page", () => {
  const zh = capabilityUsedByRows(["serious-text", "ghost"], capDomains, true);
  assert.deepEqual(zh.map((r) => r.label), ["严肃文本", "ghost"]);
  assert.equal(zh[0]!.href, "#/domains/serious-text");
  assert.deepEqual(capabilityUsedByRows([], capDomains, true), []);
});

test("payload contract: uses and used_by resolve to each other on the checked-in payload", () => {
  const raw = readFileSync(new URL("../../public/domains.json", import.meta.url), "utf8");
  const payload = JSON.parse(raw) as DomainPayload;
  const capabilityIds = new Set((payload.capabilities ?? []).map((c) => c.id));
  const domainIds = new Set(payload.domains.map((d) => d.id));
  assert.ok((payload.capabilities ?? []).length > 0, "capabilities must be present");
  for (const d of payload.domains) {
    for (const use of d.dossier?.uses ?? []) {
      assert.ok(capabilityIds.has(use), `${d.id} uses ${use} but the capability card is missing`);
    }
  }
  for (const c of payload.capabilities ?? []) {
    for (const usedBy of c.used_by ?? []) {
      assert.ok(domainIds.has(usedBy), `capability ${c.id} points at ${usedBy} but no such domain`);
    }
  }
});

// 2.3: the employer reading is a snapshot; 30 days is the freshness window.
test("employerReadingStale: within 30 days is current, older is needs-re-check", () => {
  const now = Date.parse("2026-12-08T00:00:00Z");
  assert.equal(employerReadingStale("2026-12-07", now), false);
  assert.equal(employerReadingStale("2026-10-01", now), true);
  assert.equal(employerReadingStale("", now), false);
  assert.equal(employerReadingStale(null, now), false);
  assert.equal(employerReadingStale("not-a-date", now), false);
});

test("abilityRows: normalizes skill lists, keeps order, drops empty labels and duplicate ids", () => {
  const rows = abilityRows([
    { id: "research", label: "法律检索", skills: [" statute-validity-check ", ""], toolkits: ["legal-research"] },
    { id: "research", label: "重复", skills: ["x"] },
    { id: "", label: "无 id" },
    { id: "blank", label: "   " },
    { id: "selfhelp", label: "法律自助", label_en: "Self-service", audience: "self-service" },
  ]);
  assert.deepEqual(rows.map((r) => r.id), ["research", "selfhelp"]);
  assert.deepEqual(rows[0]!.skills, ["statute-validity-check"]);
  assert.deepEqual(rows[0]!.toolkits, ["legal-research"]);
  assert.equal(rows[1]!.label, "法律自助");
  assert.deepEqual(abilityRows(undefined), []);
});

test("hydrateDomainAbilities: canonical catalog + domainBindings hydrate legacy domain.abilities", () => {
  const p = {
    lines: [],
    domains: [
      { id: "a", label: "A", tagline: "t", line: "l", entry: { kind: "web", name: "A", url: "https://a" }, state: "clickable", externalLinkAllowed: true },
      { id: "b", label: "B", tagline: "t", line: "l", entry: { kind: "web", name: "B", url: "https://b" }, state: "clickable", externalLinkAllowed: true },
    ],
    abilityCatalog: [
      { id: "shared", label: "共享", skills: ["s1"] },
      { id: "only-a", label: "A 专属", skills: ["s2"] },
    ],
    domainBindings: [
      { domainId: "a", abilityId: "shared", relation: "owns" },
      { domainId: "a", abilityId: "only-a", relation: "owns" },
      { domainId: "b", abilityId: "shared", relation: "calls" },
    ],
  } as DomainPayload;
  const hydrated = hydrateDomainAbilities(p);
  assert.deepEqual(hydrated.domains[0]!.abilities?.map((x) => x.id), ["shared", "only-a"]);
  assert.deepEqual(hydrated.domains[1]!.abilities?.map((x) => x.id), ["shared"]);
  assert.deepEqual(catalogAbilities(hydrated.domains).map((x) => `${x.domainId}:${x.id}`), ["a:shared", "a:only-a", "b:shared"]);
});

test("payload contract: serious-text converges to three agent packs with an ability layer", () => {
  const raw = readFileSync(new URL("../../public/domains.json", import.meta.url), "utf8");
  const payload = hydrateDomainAbilities(JSON.parse(raw) as DomainPayload);
  const legal = payload.domains.find((d) => d.id === "serious-text");
  assert.ok(legal, "serious-text domain must exist");
  const bindings = legal.backing?.packBindings ?? [];
  assert.equal(bindings.length, 3, "serious-text should bind three agent packs");
  assert.deepEqual(bindings.map((b) => b.displayName).sort(), ["识律 · 法律工作台", "识律 · 法律自助", "文本引擎工作台"].sort());
  assert.deepEqual((legal.backing?.packs ?? []).map((p) => (typeof p === "string" ? p : p.displayName)).sort(), ["识律 · 法律工作台", "识律 · 法律自助", "文本引擎工作台"].sort());
  const abilities = abilityRows(legal.abilities);
  assert.equal(abilities.length, 9, "serious-text exposes nine ability groups");
  const packIds = new Set(bindings.map((b) => b.packId));
  for (const a of abilities) {
    assert.ok(a.packId && packIds.has(a.packId), `ability ${a.id} must point at a bound pack`);
    assert.ok(a.skills?.length, `ability ${a.id} must list skills`);
  }
  assert.equal(abilities.filter((a) => a.audience === "professional").length, 8);
  assert.equal(abilities.filter((a) => a.audience === "self-service").length, 1);
  // The old eight suite packs are deleted, not kept as hidden compatibility aliases.
  assert.ok(!("legacyPackBindings" in (legal.backing ?? {})), "serious-text must not carry legacy pack bindings");
  for (const retired of [
    "zxuH617BsFnj1QQk81QY-A", "mfaIAXHRVFQJaXPXyiAzKQ", "rz-ebXHD5astVGcyqlhmqA",
    "UzMQPvaZqdmpluQsbY-eng", "ndVkyAg2NfIVXg7oSDAWxw", "3uOELnBMA6WiWSTQxrV93g",
    "ga7V-ooqKKzTRcnZeoqdOw", "LPHBHv2K-Su5GjlQu9W5Hg",
  ]) {
    assert.ok(!raw.includes(retired), `retired legal pack ${retired} must not remain in domains.json`);
  }
});


test("catalogAbilities: flattens ability layers across domains with domain/line context", () => {
  const p: DomainPayload = {
    lines: [{ id: "serious", label: "严肃文本", label_en: "Serious text" }],
    domains: [
      {
        id: "serious-text", label: "法律", label_en: "Legal", tagline: "t", line: "serious",
        lineLabel: "严肃文本", lineLabel_en: "Serious text",
        entry: { kind: "web", name: "法律", url: "https://x" }, state: "clickable", externalLinkAllowed: true,
        abilities: [
          { id: "research", label: "法律检索", label_en: "Legal research", packId: "p-work", pack: "识律 · 法律工作台", audience: "professional", skills: ["s1"], toolkits: ["legal-research"] },
          { id: "selfhelp", label: "法律自助", packId: "p-self", audience: "self-service", skills: ["s2"] },
        ],
      },
      {
        id: "plain", label: "无能力层", tagline: "t", line: "serious",
        entry: { kind: "web", name: "x", url: "https://y" }, state: "clickable", externalLinkAllowed: true,
      },
    ],
  };
  const rows = catalogAbilities(p.domains);
  assert.deepEqual(rows.map((r) => `${r.domainId}:${r.id}`), ["serious-text:research", "serious-text:selfhelp"]);
  assert.equal(rows[0]!.domainLabel, "法律");
  assert.equal(rows[0]!.domainLabel_en, "Legal");
  assert.equal(rows[0]!.lineLabel, "严肃文本");
  assert.deepEqual(rows[0]!.toolkits, ["legal-research"]);
  assert.deepEqual(catalogAbilities(undefined), []);
});

test("filterCatalogAbilities: filters by audience and free-text across label/domain/pack/skill/toolkit", () => {
  const p: DomainPayload = {
    lines: [],
    domains: [{
      id: "serious-text", label: "法律", label_en: "Legal", tagline: "t", line: "serious",
      entry: { kind: "web", name: "法律", url: "https://x" }, state: "clickable", externalLinkAllowed: true,
      abilities: [
        { id: "research", label: "法律检索", label_en: "Legal research", packId: "p-work", pack: "识律 · 法律工作台", audience: "professional", skills: ["statute-validity-check"], toolkits: ["legal-research"] },
        { id: "selfhelp", label: "法律自助", packId: "p-self", pack: "识律 · 法律自助", audience: "self-service", skills: ["self-help-guide"] },
      ],
    }],
  };
  const rows = catalogAbilities(p.domains);
  assert.equal(filterCatalogAbilities(rows, {}).length, 2);
  assert.equal(filterCatalogAbilities(rows, { audience: "all" }).length, 2);
  assert.deepEqual(filterCatalogAbilities(rows, { audience: "self-service" }).map((r) => r.id), ["selfhelp"]);
  assert.deepEqual(filterCatalogAbilities(rows, { q: "statute" }).map((r) => r.id), ["research"]);
  assert.deepEqual(filterCatalogAbilities(rows, { q: "legal-research" }).map((r) => r.id), ["research"]);
  assert.deepEqual(filterCatalogAbilities(rows, { q: "工作台" }).map((r) => r.id), ["research"]);
  assert.deepEqual(filterCatalogAbilities(rows, { q: "legal", audience: "professional" }).map((r) => r.id), ["research"]);
  assert.equal(filterCatalogAbilities(rows, { q: "不存在" }).length, 0);
  assert.equal(filterCatalogAbilities(rows, { audience: "unknown" }).length, 0);
});

test("catalog contract: serious-text contributes all nine abilities to the cross-domain catalog", () => {
  const raw = readFileSync(new URL("../../public/domains.json", import.meta.url), "utf8");
  const payload = hydrateDomainAbilities(JSON.parse(raw) as DomainPayload);
  const rows = catalogAbilities(payload.domains);
  const legal = rows.filter((r) => r.domainId === "serious-text");
  assert.equal(legal.length, 9);
  assert.equal(legal.filter((r) => r.audience === "professional").length, 8);
  assert.equal(legal.filter((r) => r.audience === "self-service").length, 1);
  assert.ok(legal.some((r) => r.id === "legal-research" && r.toolkits?.includes("legal-research")));
});
