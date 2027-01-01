// Human-facing projection of a versioned Ability manifest.
//
// One source of truth: `ability.json` is semantic and machine-readable. The
// presentation block is an optional, explicitly declared hint for the human
// projection; when it is absent we derive a conservative human view from the
// manifest itself (summary, contract, toolkit descriptions, explain). The
// manifest is never rewritten by the UI — this file only projects it.

export type AbilityPreviewKind = "chat" | "meeting" | "generic";

export interface AbilityPresentationScenario {
  title: string;
  description?: string;
  prompt?: string;
}

export interface AbilityPresentationLocaleBlock {
  title?: string;
  tagline?: string;
  audience?: string[];
  highlights?: string[];
  scenarios?: AbilityPresentationScenario[];
}

export interface AbilityPresentation {
  title?: string;
  tagline?: string;
  audience?: string[];
  highlights?: string[];
  scenarios?: AbilityPresentationScenario[];
  preview?: AbilityPreviewKind;
  i18n?: Record<string, AbilityPresentationLocaleBlock>;
}

export interface AbilityHumanProjection {
  displayName: string;
  tagline: string;
  audience: string[];
  highlights: string[];
  scenarios: AbilityPresentationScenario[];
  preview: AbilityPreviewKind;
  /** True when the manifest carries a curated presentation block. */
  curated: boolean;
}

export interface AbilityHumanProjectionInput {
  id?: string;
  name?: string;
  description?: string;
  summary?: string;
  domainLabel?: string;
  explainDelivers?: string[];
  manifest?: Record<string, unknown> | null;
  locale?: string | null;
}

function isObj(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function cleanString(value: unknown, max = 400): string {
  if (typeof value !== "string") return "";
  const trimmed = value.trim();
  return trimmed.length > max ? `${trimmed.slice(0, max - 1)}…` : trimmed;
}

function stringList(value: unknown, maxItems = 8, maxLength = 240): string[] {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of value) {
    const text = cleanString(item, maxLength);
    if (!text || seen.has(text)) continue;
    seen.add(text);
    out.push(text);
    if (out.length >= maxItems) break;
  }
  return out;
}

function normalizeScenarios(value: unknown, maxItems = 5): AbilityPresentationScenario[] {
  if (!Array.isArray(value)) return [];
  const out: AbilityPresentationScenario[] = [];
  for (const item of value) {
    if (!isObj(item)) continue;
    const title = cleanString(item.title, 120);
    if (!title) continue;
    const description = cleanString(item.description, 400);
    const prompt = cleanString(item.prompt, 600);
    out.push({ title, ...(description ? { description } : {}), ...(prompt ? { prompt } : {}) });
    if (out.length >= maxItems) break;
  }
  return out;
}

function normalizeBlock(source: unknown): AbilityPresentationLocaleBlock | null {
  if (!isObj(source)) return null;
  const title = cleanString(source.title, 160);
  const tagline = cleanString(source.tagline, 240);
  const audience = stringList(source.audience, 6, 80);
  const highlights = stringList(source.highlights, 6, 240);
  const scenarios = normalizeScenarios(source.scenarios);
  if (!title && !tagline && audience.length === 0 && highlights.length === 0 && scenarios.length === 0) return null;
  return {
    ...(title ? { title } : {}),
    ...(tagline ? { tagline } : {}),
    ...(audience.length ? { audience } : {}),
    ...(highlights.length ? { highlights } : {}),
    ...(scenarios.length ? { scenarios } : {}),
  };
}

export function normalizeAbilityPresentation(source: unknown): AbilityPresentation | null {
  if (!isObj(source)) return null;
  const preview =
    source.preview === "chat" || source.preview === "meeting" || source.preview === "generic"
      ? source.preview
      : undefined;
  const base = normalizeBlock(source);
  const i18n: Record<string, AbilityPresentationLocaleBlock> = {};
  if (isObj(source.i18n)) {
    for (const [locale, block] of Object.entries(source.i18n)) {
      const normalized = normalizeBlock(block);
      if (normalized) i18n[locale] = normalized;
    }
  }
  if (!base && Object.keys(i18n).length === 0 && !preview) return null;
  return {
    ...(base ?? {}),
    ...(preview ? { preview } : {}),
    ...(Object.keys(i18n).length ? { i18n } : {}),
  };
}

function localeMatches(blockLocale: string, requested: string): boolean {
  const a = blockLocale.toLowerCase();
  const b = requested.toLowerCase();
  return a === b || a.split("-")[0] === b.split("-")[0];
}

function resolvePresentationBlock(
  presentation: AbilityPresentation,
  locale: string | null | undefined,
): AbilityPresentationLocaleBlock {
  const tag = String(locale ?? "zh-CN").trim().toLowerCase() || "zh-cn";
  const base: AbilityPresentationLocaleBlock = {
    ...(presentation.title ? { title: presentation.title } : {}),
    ...(presentation.tagline ? { tagline: presentation.tagline } : {}),
    ...(presentation.audience?.length ? { audience: presentation.audience } : {}),
    ...(presentation.highlights?.length ? { highlights: presentation.highlights } : {}),
    ...(presentation.scenarios?.length ? { scenarios: presentation.scenarios } : {}),
  };
  const pick = (candidate: string) => {
    if (!presentation.i18n) return null;
    const found = Object.entries(presentation.i18n).find(([key]) => localeMatches(key, candidate));
    return found ? found[1] : null;
  };
  // Base fields are written in the default content language (Chinese, matching
  // the rest of the manifest convention). Non-Chinese locales take their own
  // block first, then English, then the base text.
  const overlay = tag === "zh" || tag.startsWith("zh-") ? pick(tag) : pick(tag) ?? pick("en");
  if (!overlay) return base;
  return {
    title: overlay.title || base.title,
    tagline: overlay.tagline || base.tagline,
    audience: overlay.audience?.length ? overlay.audience : base.audience,
    highlights: overlay.highlights?.length ? overlay.highlights : base.highlights,
    scenarios: overlay.scenarios?.length ? overlay.scenarios : base.scenarios,
  };
}

function firstSentence(text: string, max = 150): string {
  const compact = text.replace(/\s+/g, " ").trim();
  if (!compact) return "";
  const cut = compact.split(/[。！？.!?]\s*/)[0]?.trim() ?? compact;
  const picked = cut || compact;
  return picked.length > max ? `${picked.slice(0, max - 1)}…` : picked;
}

function listFromContract(value: unknown): string[] {
  if (typeof value === "string") {
    return value
      .split(/[；;\n]/)
      .map((part) => part.trim())
      .filter(Boolean)
      .slice(0, 4);
  }
  return stringList(value, 6);
}

function toolDescriptions(manifest?: Record<string, unknown> | null): string[] {
  const toolkit = manifest?.toolkit;
  if (!Array.isArray(toolkit)) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const group of toolkit) {
    if (!isObj(group) || !Array.isArray(group.tools)) continue;
    for (const tool of group.tools) {
      if (!isObj(tool)) continue;
      const description = cleanString(tool.description, 180);
      if (!description || seen.has(description)) continue;
      seen.add(description);
      out.push(description);
      if (out.length >= 4) break;
    }
    if (out.length >= 4) break;
  }
  return out;
}

function previewKindFor(id: string, presentation: AbilityPresentation | null): AbilityPreviewKind {
  if (presentation?.preview) return presentation.preview;
  if (id === "chat") return "chat";
  if (id === "meeting") return "meeting";
  return "generic";
}

/**
 * Build the human-facing projection for an Ability. The same manifest powers
 * both the machine view (kit surfaces, contract, verifiers, digests) and this
 * human view; nothing here mutates or replaces manifest semantics.
 */
export function buildAbilityHumanProjection(input: AbilityHumanProjectionInput): AbilityHumanProjection {
  const manifest = input.manifest ?? null;
  const rawPresentation = manifest?.presentation;
  const presentation = normalizeAbilityPresentation(rawPresentation);
  const id = cleanString(input.id ?? manifest?.id, 80);
  const name = cleanString(input.name ?? manifest?.name, 160);
  const summary = cleanString(manifest?.summary ?? input.summary, 320);
  const description = cleanString(input.description ?? manifest?.description, 600);
  const explainDelivers = stringList(input.explainDelivers, 6, 240);
  const preview = previewKindFor(id, presentation);

  const block = presentation ? resolvePresentationBlock(presentation, input.locale) : null;
  const contract = isObj(manifest?.contract) ? manifest.contract : null;
  const derivedHighlights = explainDelivers.length
    ? explainDelivers.slice(0, 4)
    : toolDescriptions(manifest).slice(0, 4);
  const contractOutput = contract ? listFromContract(contract.output) : [];

  const highlights = block?.highlights?.length
    ? block.highlights
    : derivedHighlights.length
      ? derivedHighlights
      : contractOutput.length
        ? contractOutput
        : description
          ? [firstSentence(description, 180)]
          : [];

  const tagline =
    block?.tagline ||
    firstSentence(summary || description, 160) ||
    (name ? `${name}：交给 AI 直接使用。` : "");

  const audience = block?.audience?.length
    ? block.audience
    : [input.domainLabel, preview === "chat" ? "对话用户" : preview === "meeting" ? "会议协作者" : "AI 使用者"].filter(Boolean) as string[];

  const scenarios = block?.scenarios?.length
    ? block.scenarios
    : highlights.slice(0, 3).map((highlight) => ({
        title: highlight,
        ...(preview === "generic" && id ? { prompt: `请用 ${name || id} 能力帮我完成这个任务：${highlight}` } : {}),
      }));

  return {
    displayName: block?.title || name || id,
    tagline,
    audience,
    highlights,
    scenarios,
    preview,
    curated: Boolean(presentation && rawPresentation),
  };
}
