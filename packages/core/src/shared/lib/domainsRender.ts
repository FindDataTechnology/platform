// Pure domain-payload shaping shared by the platform and facet SPAs (facet
// aliases @ -> ../../web/src). No React here: node --test runs this file
// directly, and the workspace parity gate imports it to prove the rendered id
// set equals the payload's visible set.
import type { LocalizedFieldMap } from "./localizedContent.ts";
export type DomainEntry = { kind: string; name: string; name_en?: string; url: string };
export type DomainLine = { id: string; label: string; label_en?: string; label_i18n?: LocalizedFieldMap; note?: string; note_en?: string; note_i18n?: LocalizedFieldMap };
export type DomainOutcome = { zh: string; en: string };
export type DomainDossier = {
  problem: string; problem_en?: string;
  outcomes: DomainOutcome[];
  quickstart: string; quickstart_en?: string;
  audience?: { fit: DomainOutcome[]; not_fit: DomainOutcome[] };
  how_it_works?: DomainOutcome[];
  included?: { packs: string[]; skills: string[]; mcp: string[]; tools: number | null };
  boundaries?: DomainOutcome[];
  faq?: { q_zh: string; q_en: string; a_zh: string; a_en: string }[];
  example_exchange?: { source: string; as_of: string; turns: { role: string; zh: string; en: string }[] } | null;
  /** What this solution does that its neighbours do not (onboard-commitment-market-solution 2.1).
   *  Optional: dossiers written before 2026-12 omit it, and those pages must not grow an empty block. */
  distinct?: string; distinct_en?: string;
  /** Three steps from registration to a re-runnable result, each with the evidence that proves
   *  the step happened. Optional for the same reason as `distinct`. */
  solves?: { step: DomainOutcome; evidence: DomainOutcome }[];
  /** 2.4: set true to render the six locale-backed boundary lines. */
  boundary?: boolean;
  /** Capability domain slugs this solution depends on (projections of the capability card's
   *  used_by reverse index). Empty array requires a reason. */
  uses?: string[];
  /** Reason for an empty `uses` array (per spec capability-domain-usage). */
  uses_reason?: { zh: string; en: string };
  /** 2.3 (onboard-commitment-market-solution): the latest employer-attestation
   *  reading, written by the probe. Optional — a dossier without a live read
   *  keeps the discipline-only block and never prints a result it does not have. */
  employer?: {
    as_of: string;
    source: string;
    anchor?: { kind: "credit_code" | "legal_name"; value: string };
    disputes?: { hit: number; zero: number; channel: string };
    wage?: { urban_unit: number | null; urban_on_post: number | null };
    channel_state?: "ok" | "unavailable";
    unavailable_reason?: string;
  };
};
export type DomainEvidence = {
  present: boolean;
  checked_at: string | null;
  public_ok: boolean | null;
  click_ok: boolean | null;
  reset_ok: boolean | null;
  fresh: boolean;
};
type PackRef = string | { displayName?: string; packId?: string };
export type DomainBacking = { kind: "pack" | "recipe" | "none"; packs: PackRef[]; packBindings?: { packId: string; displayName: string; role: string; requirement: string }[] | null; recipe: string | null };
/** Reusable ability grouped from domain packs (skills/toolkits). The domain
 *  keeps a small number of agent packs; display and capability discovery can
 *  still enumerate the abilities those packs expose. Optional so older
 *  payloads render unchanged. */
export type DomainAbility = {
  id: string;
  label: string;
  label_en?: string;
  description?: string;
  description_en?: string;
  i18n?: LocalizedFieldMap | null;
  packId?: string;
  pack?: string;
  pack_i18n?: LocalizedFieldMap | null;
  audience?: "professional" | "self-service" | string;
  skills?: string[];
  toolkits?: string[];
  /** 可选界面出口声明（ability-interface）：出现在哪些界面、由哪些 widget 取数、
   *  可触发哪些动作。实现形式见 lib/ability-forms.ts。 */
  surfaces?: string[];
  widgets?: Array<{ title?: string; title_i18n?: Record<string, string>; type?: string; op?: string; gate?: string } | string>;
  actions?: string[];
  ops?: string[];
  /** 结构化解释（何时用 / 交付什么 / 边界）。缺省 = 还没写，不是「什么都不做」。 */
  explain?: DomainAbilityExplain | null;
};
export type DomainAbilityExplainBlock = {
  whenToUse?: string;
  delivers?: string[];
  boundaries?: string[];
};
export type DomainAbilityExplain = DomainAbilityExplainBlock & {
  i18n?: Record<string, DomainAbilityExplainBlock | undefined> | null;
};
export type DomainMedia = {
  type: "video" | "image";
  src: string;
  poster?: string;
  caption_zh?: string;
  caption_en?: string;
};
/** Pack names for display, tolerant of both payload shapes.
 *
 *  `packs[]` used to be plain names; the structured-binding migration (2026-11)
 *  turned each entry into `{ packId, displayName, ... }` in the same field.
 *  Structured bindings win when present; otherwise accept both element shapes. */
export function packLabels(backing: DomainBacking | null | undefined): string[] {
  const bindings = backing?.packBindings ?? [];
  if (bindings.length) return bindings.map((b) => b.displayName).filter(Boolean);
  return (backing?.packs ?? [])
    .map((p) => (typeof p === "string" ? p : p?.displayName ?? p?.packId ?? ""))
    .filter(Boolean);
}
/** Normalize the optional domain-level ability layer for display. Keeps the
 *  authored order, strips empty labels, and dedupes by id so a bad payload
 *  cannot render duplicate rows. */
export function abilityRows(abilities: DomainAbility[] | null | undefined): DomainAbility[] {
  const seen = new Set<string>();
  const out: DomainAbility[] = [];
  for (const a of abilities ?? []) {
    const id = String(a?.id ?? "").trim();
    const label = String(a?.label ?? a?.label_en ?? "").trim();
    if (!id || !label || seen.has(id)) continue;
    seen.add(id);
    out.push({
      ...a,
      id,
      label,
      skills: (a.skills ?? []).map((s) => String(s).trim()).filter(Boolean),
      toolkits: (a.toolkits ?? []).map((s) => String(s).trim()).filter(Boolean),
    });
  }
  return out;
}

export type Domain = {
  id: string; label: string; label_en?: string; label_i18n?: LocalizedFieldMap;
  tagline: string; tagline_en?: string;
  intro?: string; intro_en?: string;
  line: string; lineLabel?: string; lineLabel_en?: string; lineLabel_i18n?: LocalizedFieldMap; entry: DomainEntry;
  faces?: { kind: string; url?: string; verified_at?: string }[];
  state: string; visibility?: string; access?: string; externalLinkAllowed: boolean;
  dossier?: DomainDossier | null;
  evidence?: DomainEvidence | null;
  backing?: DomainBacking | null;
  abilities?: DomainAbility[] | null;
  /** Capability domain slugs this solution uses (top-level mirror of the dossier field). */
  uses?: string[];
  uses_reason?: { zh: string; en: string };
  status?: { kind: string; last_verified: string | null; time_to_try_sec: number | null } | null;
  demo?: {
    kind: string; prompt: string; prompt_en?: string; channels?: string[];
    channel_evidence?: Record<string, { verified_at: string; evidence: string }>;
    agent?: { name: string; name_en: string; blurb: string; blurb_en: string };
    steps?: { zh: string; en: string }[];
    expected?: { zh: string; en: string; source: string; as_of: string };
    cold_start?: { typical_sec: number; message_zh: string; message_en: string };
    sample?: { kind: string; title?: string; title_en?: string; source: string; as_of: string; body: string; body_en?: string };
    screens?: { src: string; alt: string; alt_en?: string; captured_at: string }[];
    media?: DomainMedia;
    entry?: { kind: string; label: string; url: string };
    account?: { email: string; password: string };
  } | null;
};
/** Capability-domain card (restore-solution-distinctiveness 5.2): the payload's
 *  `capabilities` is the forward/backward projection source. A solution's
 *  `uses` and a card's `used_by` must resolve to each other, so both sides read
 *  the same data here instead of hard-coding names in two places. */
export type DomainCapability = {
  id: string; label: string; label_en?: string;
  tagline?: string; tagline_en?: string;
  description?: string; description_en?: string;
  faces?: { kind: string; url?: string }[];
  used_by?: string[];
};
export type DomainAbilityBinding = {
  domainId: string;
  abilityId: string;
  relation?: string;
  channel?: string;
};
export type DomainPayload = {
  lines: DomainLine[];
  domains: Domain[];
  capabilities?: DomainCapability[];
  /** Canonical global ability catalog (top-level, not owned by a domain). */
  abilityCatalog?: DomainAbility[];
  /** Many-to-many bindings from capability domains to global abilities. */
  domainBindings?: DomainAbilityBinding[];
};

/** Hydrate canonical top-level abilityCatalog + domainBindings into the legacy
 *  domains[].abilities view used by detail/catalog components. Payloads that
 *  still carry inline domain.abilities (no canonical catalog) pass through. */
export function hydrateDomainAbilities(payload: DomainPayload): DomainPayload {
  if (!Array.isArray(payload.abilityCatalog) || !Array.isArray(payload.domainBindings)) return payload;
  const byId = new Map<string, DomainAbility>();
  for (const ability of payload.abilityCatalog) {
    const id = String(ability?.id ?? "").trim();
    if (id && !byId.has(id)) byId.set(id, ability);
  }
  const byDomain = new Map<string, DomainAbility[]>();
  for (const binding of payload.domainBindings) {
    const domainId = String(binding?.domainId ?? "").trim();
    const abilityId = String(binding?.abilityId ?? "").trim();
    const ability = byId.get(abilityId);
    if (!domainId || !ability) continue;
    if (!byDomain.has(domainId)) byDomain.set(domainId, []);
    byDomain.get(domainId)!.push(ability);
  }
  return {
    ...payload,
    domains: payload.domains.map((domain) => ({
      ...domain,
      abilities: byDomain.get(domain.id) ?? domain.abilities ?? [],
    })),
  };
}

/** Cross-domain ability catalog entry: the authored domain ability plus the
 *  domain/line context needed to browse abilities across solutions. */
export type DomainAbilityEntry = DomainAbility & {
  domainId: string;
  domainLabel: string;
  domainLabel_en?: string;
  domainLabel_i18n?: LocalizedFieldMap;
  line?: string;
  lineLabel?: string;
  lineLabel_en?: string;
  lineLabel_i18n?: LocalizedFieldMap;
};

/** Flatten the ability layers of every domain into one catalog, preserving
 *  domain and authored ability order. Domains without abilities contribute none. */
export function catalogAbilities(domains: Domain[] | null | undefined): DomainAbilityEntry[] {
  const out: DomainAbilityEntry[] = [];
  for (const d of domains ?? []) {
    for (const a of abilityRows(d.abilities)) {
      out.push({
        ...a,
        domainId: d.id,
        domainLabel: d.label,
        domainLabel_en: d.label_en,
        domainLabel_i18n: d.label_i18n,
        line: d.line,
        lineLabel: d.lineLabel,
        lineLabel_en: d.lineLabel_en,
        lineLabel_i18n: d.lineLabel_i18n,
      });
    }
  }
  return out;
}

/** Filter catalog abilities by audience and free-text query (label, description,
 *  domain, pack, skill ids, toolkit ids). An unknown audience matches nothing
 *  except "all"/empty, so a bad filter cannot silently widen the result. */
export function filterCatalogAbilities(
  entries: DomainAbilityEntry[] | null | undefined,
  { q, audience, domainId }: { q?: string; audience?: string; domainId?: string } = {},
): DomainAbilityEntry[] {
  const needle = String(q ?? "").trim().toLowerCase();
  const aud = String(audience ?? "").trim();
  const dom = String(domainId ?? "").trim();
  return (entries ?? []).filter((e) => {
    if (aud && aud !== "all" && e.audience !== aud) return false;
    if (dom && dom !== "all" && e.domainId !== dom) return false;
    if (!needle) return true;
    const localized = [
      ...Object.values(e.i18n ?? {}),
      ...Object.values(e.pack_i18n ?? {}),
      ...Object.values(e.domainLabel_i18n ?? {}),
    ].flatMap((block) => (block ? [block.label, block.name, block.description] : []));
    const haystack = [
      e.label, e.label_en, e.description, e.description_en,
      e.domainId, e.domainLabel, e.domainLabel_en, e.pack, ...localized,
      ...(e.skills ?? []), ...(e.toolkits ?? []),
    ].filter(Boolean).join(" ").toLowerCase();
    return haystack.includes(needle);
  });
}

/** Forward projection: the capability rows a solution page lists under `uses`.
 *  Unknown ids stay visible (as the raw id) — hiding them would make a broken
 *  projection look like "no capability", which is the failure this fix is for. */
export function capabilityUsesRows(
  uses: string[] | null | undefined,
  capabilities: DomainCapability[] | null | undefined,
  zh: boolean,
): { id: string; label: string; href: string }[] {
  const byId = new Map((capabilities ?? []).map((c) => [c.id, c]));
  return (uses ?? []).map((id) => {
    const cap = byId.get(id);
    return {
      id,
      label: cap ? (zh ? cap.label : cap.label_en || cap.label) : id,
      href: `https://facet.finddatatech.cloud/#/?cap=${encodeURIComponent(id)}`,
    };
  });
}

/** 2.3: the employer reading is a snapshot; older than 30 days must read
 *  "needs re-check" rather than a current result. */
export function employerReadingStale(asOf: string | null | undefined, nowMs: number = Date.now()): boolean {
  if (!asOf) return false;
  const t = Date.parse(asOf);
  return Number.isFinite(t) && nowMs - t > 30 * 86400_000;
}

/** Reverse projection: the solution rows a capability card lists under `used_by`.
 *  The card links back to `#/domains/<id>` on the same facet surface. */
export function capabilityUsedByRows(
  usedBy: string[] | null | undefined,
  domains: Domain[] | null | undefined,
  zh: boolean,
): { id: string; label: string; href: string }[] {
  const byId = new Map((domains ?? []).map((d) => [d.id, d]));
  return (usedBy ?? []).map((id) => {
    const d = byId.get(id);
    return {
      id,
      label: d ? (zh ? d.label : d.label_en || d.label) : id,
      href: `#/domains/${encodeURIComponent(id)}`,
    };
  });
}

export const FRESH_HOURS = 24;
const OTHER_LINE: DomainLine = { id: "__other", label: "Other", label_en: "Other", note: "", note_en: "" };

/** Group domains by product line, in payload order. A domain whose line is not
 *  declared is NOT dropped: it lands in an `__other` group so the parity gate
 *  can see it. (A silent drop is exactly the failure the gate exists for.) */
export function groupDomains(payload: DomainPayload): { line: DomainLine; items: Domain[] }[] {
  const groups = payload.lines.map((line) => ({ line, items: [] as Domain[] }));
  const orphans: Domain[] = [];
  for (const d of payload.domains) {
    const g = groups.find((x) => x.line.id === d.line);
    if (g) g.items.push(d);
    else orphans.push(d);
  }
  if (orphans.length) groups.push({ line: OTHER_LINE, items: orphans });
  return groups.filter((g) => g.items.length > 0);
}

export function domainById(payload: DomainPayload, id: string): Domain | null {
  return payload.domains.find((d) => d.id === id) ?? null;
}

/** The prompt a reader carries from a solution page into chat / a trial. English
 *  uses `prompt_en` when present, else falls back to the Chinese `prompt`; a
 *  missing demo yields "". Keeps copy, sandbox and trial handoff on one rule so
 *  an English reader never gets a Chinese prompt pasted in. */
export function domainTrialPrompt(demo: Domain["demo"] | null | undefined, locale: string): string {
  if (!demo) return "";
  const en = String(locale || "").toLowerCase().startsWith("en");
  return (en && demo.prompt_en) || demo.prompt || "";
}

/** Evidence freshness at render time. The payload's `fresh` is a snapshot-time
 *  hint; a page opened a day later must not keep showing green, so this
 *  recomputes from checked_at against the caller's clock. */
export function evidenceState(e: DomainEvidence | null | undefined, nowMs = Date.now()): "fresh" | "stale" | "none" {
  if (!e || !e.present || !e.checked_at) return "none";
  const t = Date.parse(e.checked_at);
  if (Number.isNaN(t)) return "none";
  return nowMs - t <= FRESH_HOURS * 3600_000 ? "fresh" : "stale";
}

/**
 * List-card evidence-aware classification. The payload's `status.kind` and
 * `evidence.fresh` are snapshot-time hints; a page opened a day later must
 * recompute against the current clock. Internal badge takes precedence:
 * `status.kind=internal` or `visibility=internal` SHALL be internal regardless
 * of access; access only distinguishes available/login/tool when fresh.
 */
export function cardEvidenceState(
  d: Pick<Domain, "status" | "access" | "visibility" | "evidence">,
  nowMs = Date.now(),
): "available" | "stale" | "login" | "tool" | "internal" | "web" | "none" | "unknown" {
  const status = d.status ?? { kind: "internal" as const, last_verified: null, time_to_try_sec: null };
  const vis = d.visibility ?? "";
  // Internal badge precedence: status.kind=internal or visibility=internal → internal.
  if (status.kind === "internal" || vis === "internal") return "internal";
  const ev = evidenceState(d.evidence, nowMs);
  // status.kind is authoritative for non-available kinds (stale stays stale, etc.)
  if (status.kind !== "available") {
    if (status.kind === "stale") return "stale";
    // Other non-available kinds fall back to access mapping
    return _accessFallback(d.access);
  }
  // available: evidence recalculated
  if (ev === "stale") return "stale";
  if (ev === "none") return _accessFallback(d.access);
  // fresh: access distinguishes available/login/tool
  return _accessFallback(d.access);
}

function _accessFallback(access?: string): "available" | "login" | "tool" | "internal" | "web" | "none" | "unknown" {
  if (access === "public") return "available";
  if (access === "tool") return "tool";
  if (access === "internal") return "internal";
  if (access === "web") return "web";
  if (access === "none") return "none";
  if (access === "login" || access === "auth") return "login";
  return "unknown";
}

export type Surface = "app" | "facet" | "official";

/**
 * Pack detail link by surface. app→same-domain /agents/<id> (AgentPackDetailPage
 * reads useParams), facet→#/packs/<id>, official→facet market external link.
 * Empty packId → facet market homepage.
 */
export function packHref(packId: string, surface: Surface = "facet"): string {
  if (!packId) {
    if (surface === "app") return "/agents";
    return "https://facet.finddatatech.cloud/#/packs";
  }
  const id = encodeURIComponent(packId);
  if (surface === "app") return `/agents/${id}`;
  if (surface === "facet") return `#/packs/${id}`;
  return `https://facet.finddatatech.cloud/#/packs/${id}`;
}

export function backingKind(b: DomainBacking | null | undefined): "pack" | "recipe" | "none" {
  if (!b) return "none";
  if (b.kind === "pack" && b.packs.length > 0) return "pack";
  if (b.kind === "recipe" && b.recipe) return "recipe";
  return "none";
}

export type FilterBucket = "available" | "stale" | "login" | "tool" | "internal";

/** Raw status counts, reusing cardEvidenceState so the SPA filter chips and the
 *  card badges can never disagree (domain-solution-filters). tool+stale are
 *  counted separately here even though the "internal" chip collapses them. */
export function filterBuckets(payload: DomainPayload, nowMs = Date.now()): Record<FilterBucket, number> {
  const out: Record<FilterBucket, number> = { available: 0, stale: 0, login: 0, tool: 0, internal: 0 };
  for (const d of payload.domains ?? []) {
    const k = cardEvidenceState(d, nowMs);
    // web 落在「可打开」侧，none/unknown 落在不可试的一侧，与 filterDomains 同口径。
    out[k === "web" ? "available" : k === "none" || k === "unknown" ? "internal" : k]++;
  }
  return out;
}

/** Status filter + text search over a payload. status: ""|"all" → everything;
 *  "available"/"login"/"internal" → the chip buckets (tool and stale join the
 *  un-tryable internal side, design decision 4); any other value falls back to
 *  everything so a malformed URL param never blanks the list. q matches
 *  id/label/label_en/tagline/tagline_en, case-insensitive. */
export function filterDomains(payload: DomainPayload, filter: { status?: string; q?: string } = {}, nowMs = Date.now()): Domain[] {
  const q = (filter.q ?? "").trim().toLowerCase();
  const status = filter.status ?? "";
  return (payload.domains ?? []).filter((d) => {
    if (q) {
      const hay = [d.id, d.label, d.label_en, d.tagline, d.tagline_en].filter(Boolean).join(" ").toLowerCase();
      if (!hay.includes(q)) return false;
    }
    if (!status || status === "all") return true;
    const cls = cardEvidenceState(d, nowMs);
    if (status === "available") return cls === "available" || cls === "web";
    if (status === "login") return cls === "login";
    if (status === "internal") return cls === "internal" || cls === "tool" || cls === "stale" || cls === "none" || cls === "unknown";
    return true; // unknown value → all
  });
}

export type CoverageCount = { covered: number; total: number };
export type CoverageStats = {
  total: number;
  dossier: CoverageCount;
  realRun: CoverageCount;
  demo: CoverageCount;
  evidencePresent: CoverageCount;
  evidenceFresh: CoverageCount;
  backing: CoverageCount;
};

/** Read-only coverage tally over the derived payload (domain-solution-coverage
 *  -stats). Denominator is the visible domain count (infra already filtered
 *  upstream). evidenceFresh recomputes from checked_at at the caller's clock,
 *  never the snapshot `fresh` hint; realRun needs example_exchange with both
 *  source and as_of (same rule as check_domain_dossiers.py). Never mutates. */
export function coverageStats(payload: DomainPayload, nowMs = Date.now()): CoverageStats {
  const doms = payload.domains ?? [];
  const total = doms.length;
  let dossier = 0;
  let realRun = 0;
  let demo = 0;
  let evidencePresent = 0;
  let evidenceFresh = 0;
  let backing = 0;
  for (const d of doms) {
    if (d.dossier) dossier++;
    const ex = d.dossier?.example_exchange;
    if (ex && ex.source && ex.as_of) realRun++;
    if (d.demo) demo++;
    if (d.evidence?.present) evidencePresent++;
    if (evidenceState(d.evidence, nowMs) === "fresh") evidenceFresh++;
    const kind = backingKind(d.backing);
    if (kind === "pack" || kind === "recipe") backing++;
  }
  const c = (n: number): CoverageCount => ({ covered: n, total });
  return {
    total,
    dossier: c(dossier),
    realRun: c(realRun),
    demo: c(demo),
    evidencePresent: c(evidencePresent),
    evidenceFresh: c(evidenceFresh),
    backing: c(backing),
  };
}

export type SolutionVerdict = {
  state: string;
  stale: boolean;
  staleReasons: string[];
  missing: string[];
  reruns: string[];
};

/** The dossier's `example_exchange` carries the registry's raw `get_verdict`
 *  reply as an agent turn (JSON text). Extract it so the page can render the
 *  three-state reading (pass/fail/undecidable + stale) instead of only dumping
 *  the raw JSON bubble. Returns null when no structured verdict is present, so
 *  dossiers without a ledger example grow no empty block.
 *  shortcut: reads the first agent turn whose JSON has `verdict`; if a dossier
 *  ever carries several, promote it to an explicit payload field. */
export function readVerdict(ex: DomainDossier["example_exchange"] | null | undefined): SolutionVerdict | null {
  for (const turn of ex?.turns ?? []) {
    if (turn.role !== "agent") continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(turn.zh);
    } catch {
      continue;
    }
    const v = (parsed as { verdict?: Record<string, unknown> } | null)?.verdict;
    if (!v || typeof v.state !== "string") continue;
    const strs = (x: unknown) => (Array.isArray(x) ? x.map(String) : []);
    return {
      state: v.state,
      stale: Boolean(v.stale),
      staleReasons: strs(v.staleReasons),
      missing: strs(v.missing),
      reruns: Array.isArray(v.evidence)
        ? (v.evidence as { rerun?: unknown }[]).map((e) => e?.rerun).filter((r): r is string => typeof r === "string" && r.length > 0)
        : [],
    };
  }
  return null;
}

/** Three-state verdict presentation. Green ("pass" tone) is ONLY for
 *  pass && !stale; a stale pass reads as "passed, now outdated" (amber), never
 *  green, and undecidable gets its own tone + a missing list. */
export function verdictView(v: SolutionVerdict, zh: boolean): { label: string; tone: "pass" | "stale" | "fail" | "undecidable" } {
  if (v.state === "pass" && !v.stale) return { label: zh ? "通过" : "Passed", tone: "pass" };
  if (v.state === "pass") return { label: zh ? "曾通过 · 已陈旧" : "Passed, now stale", tone: "stale" };
  if (v.state === "fail") return { label: zh ? "未通过" : "Failed", tone: "fail" };
  return { label: zh ? "不能判定" : "Undecidable", tone: "undecidable" };
}

/** 2.3 (employer translation): an employer anchor must be a unified social
 *  credit code or a legal entity name. A brand name ("腾讯") does not anchor a
 *  company, so the UI rejects it instead of running a fuzzy search. */
export function employerAnchorKind(raw: string): "credit_code" | "legal_name" | "rejected" {
  const v = raw.trim();
  if (/^[0-9A-HJ-NPQRTUWXY]{18}$/.test(v)) return "credit_code";
  if (v.length >= 4 && /(公司|企业|事务所|中心|集团|合作社|研究院|大学|医院|协会|基金会)$/.test(v)) return "legal_name";
  return "rejected";
}
