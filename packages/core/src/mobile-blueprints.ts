// The phone's read-only view of product-blueprint stories.
//
// Why in the kernel (openspec: mobile-clients / S-mobile-control-plane-read): the
// mini program and the Expo app both answer "这条故事跑到哪一步了" from the same
// read-only face (`/api/product-blueprints`, schema `product-blueprints/1`). If
// each end mapped the rows itself, the two phones would disagree about which
// stories are done the first time the payload moves.
//
// The rules that matter more than the field mapping:
//   • NO STATUS IS NOT "ready". A story whose `status` is missing or unknown
//     stays `unknown` with `statusDeclared: false`; the phone prints「未声明」
//     rather than promoting it to a state the blueprint never claimed.
//   • ABSENCE IS NOT ZERO. When the payload carries neither `stories` nor
//     `blueprints`, the digest numbers are `null` so the phone says「读不到」
//     instead of「0 条故事」. An explicit empty array is a real zero.
//   • A missing `acceptanceCount` is `null`, never `0` (0 means「这条故事没有
//     验收条目」, which is a finding of its own).
//   • Read-only. There is no write path here and none is wanted.

import { http } from "./api/http";
import { ControlPlaneAbsentError, ControlPlaneUnavailableError } from "./mobile-control-plane";

export const PRODUCT_BLUEPRINTS_ROUTE = "/api/product-blueprints";

export interface BlueprintStory {
  id: string;
  blueprint: string;
  blueprintVersion: number | null;
  /** `i_want`, else the story id — a phone row needs one line of subject. */
  title: string;
  asA: string | null;
  status: string;
  /** The status word is one the blueprint contract defines. */
  statusKnown: boolean;
  /** The blueprint wrote a status at all (false ⇒ `unknown`). */
  statusDeclared: boolean;
  /** Verdict recorded in the blueprint, when one was; otherwise null. */
  verdict: string | null;
  acceptanceCount: number | null;
  roles: string[];
}

export interface BlueprintDoc {
  id: string;
  version: number | null;
  updated: string | null;
  storyCount: number | null;
  verified: number | null;
  error: string | null;
}

export interface StoryDigest {
  total: number | null;
  verified: number | null;
  ready: number | null;
  unknown: number | null;
  byStatus: Record<string, number>;
}

export interface BlueprintReport {
  absent: boolean;
  stories: BlueprintStory[];
  blueprints: BlueprintDoc[];
  digest: StoryDigest;
  /** Server-side rows it could not read (bad YAML, story without id). */
  problems: number;
}

function readString(...values: unknown[]): string | null {
  for (const v of values) {
    if (typeof v === "string" && v.trim()) return v;
  }
  return null;
}

function readNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function readList(value: unknown): string[] {
  return Array.isArray(value) ? value.map((v) => String(v)).filter((v) => v.trim()) : [];
}

const NULL_DIGEST: StoryDigest = { total: null, verified: null, ready: null, unknown: null, byStatus: {} };

function digestOf(stories: BlueprintStory[]): StoryDigest {
  const byStatus: Record<string, number> = {};
  for (const s of stories) byStatus[s.status] = (byStatus[s.status] ?? 0) + 1;
  return {
    total: stories.length,
    verified: byStatus.verified ?? 0,
    ready: byStatus.ready ?? 0,
    unknown: byStatus.unknown ?? 0,
    byStatus,
  };
}

/** One story row, or null when the row has no id (nothing to print). */
export function normalizeBlueprintStory(raw: unknown): BlueprintStory | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const id = readString(r.id, r.storyId, r.story_id);
  if (!id) return null;
  const declaredWord = readString(r.status);
  const status = declaredWord ? declaredWord.toLowerCase() : "unknown";
  return {
    id,
    blueprint: readString(r.blueprint, r.blueprintId, r.blueprint_id) ?? "",
    blueprintVersion: readNumber(r.blueprintVersion ?? r.blueprint_version),
    title: readString(r.title, r.iWant, r.i_want) ?? id,
    asA: readString(r.asA, r.as_a),
    status,
    statusKnown: r.statusKnown === true,
    statusDeclared: r.statusDeclared === true || Boolean(declaredWord),
    verdict: readString(r.verdict),
    acceptanceCount: readNumber(r.acceptanceCount ?? r.acceptance_count),
    roles: readList(r.roles),
  };
}

function normalizeDoc(raw: unknown): BlueprintDoc | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const id = readString(r.id, r.blueprint);
  if (!id) return null;
  return {
    id,
    version: readNumber(r.version),
    updated: readString(r.updated, r.updatedAt, r.updated_at),
    storyCount: readNumber(r.storyCount ?? r.story_count),
    verified: readNumber(r.done ?? r.verified),
    error: readString(r.error),
  };
}

/**
 * Normalize `/api/product-blueprints` (`product-blueprints/1`).
 *
 * Stories come from the flat `stories` array when the server sent one; otherwise
 * they are expanded from each blueprint's own `stories`, so a server that only
 * nests them still works. Neither key present ⇒ `absent: true`.
 */
export function normalizeBlueprintReport(data: unknown): BlueprintReport {
  const root = (data ?? {}) as Record<string, unknown>;
  const rawDocs = Array.isArray(root.blueprints) ? root.blueprints : null;
  const rawStories = Array.isArray(root.stories) ? root.stories : null;
  if (!rawDocs && !rawStories) {
    return { absent: true, stories: [], blueprints: [], digest: NULL_DIGEST, problems: 0 };
  }

  const blueprints: BlueprintDoc[] = [];
  const stories: BlueprintStory[] = [];
  let problems = 0;

  for (const raw of rawDocs ?? []) {
    const doc = normalizeDoc(raw);
    if (!doc) {
      problems += 1;
      continue;
    }
    blueprints.push(doc);
    const nested = (raw as Record<string, unknown>).stories;
    if (!rawStories && Array.isArray(nested)) {
      for (const s of nested) {
        const row = normalizeBlueprintStory(s);
        if (row) stories.push({ ...row, blueprint: row.blueprint || doc.id, blueprintVersion: row.blueprintVersion ?? doc.version });
        else problems += 1;
      }
    }
  }
  if (rawStories) {
    for (const s of rawStories) {
      const row = normalizeBlueprintStory(s);
      if (row) stories.push(row);
      else problems += 1;
    }
  }

  const serverDigest = root.summary && typeof root.summary === "object" ? (root.summary as Record<string, unknown>) : null;
  const digest = serverDigest && readNumber(serverDigest.stories) !== null
    ? {
        total: readNumber(serverDigest.stories),
        verified: readNumber(serverDigest.verified),
        ready: readNumber(serverDigest.ready),
        unknown: readNumber(serverDigest.unknown),
        byStatus: digestOf(stories).byStatus,
      }
    : digestOf(stories);

  return {
    absent: root.absent === true && stories.length === 0,
    stories,
    blueprints,
    digest,
    problems: problems + (Array.isArray(root.errors) ? root.errors.length : 0),
  };
}

/** Rows grouped by blueprint: blueprint order first, orphan stories last; story order kept. */
export function groupStoriesByBlueprint(report: BlueprintReport): Array<{ doc: BlueprintDoc | null; stories: BlueprintStory[] }> {
  const map = new Map<string, BlueprintStory[]>();
  const appearance: string[] = [];
  for (const s of report.stories) {
    const key = s.blueprint || "unknown";
    if (!map.has(key)) {
      map.set(key, []);
      appearance.push(key);
    }
    map.get(key)?.push(s);
  }
  const docs = new Map(report.blueprints.map((d) => [d.id, d]));
  const declared = report.blueprints.map((d) => d.id).filter((id) => map.has(id));
  const orphans = appearance.filter((k) => !docs.has(k));
  return [...declared, ...orphans].map((id) => ({ doc: docs.get(id) ?? null, stories: map.get(id) ?? [] }));
}

/** Read the blueprint story index. 404 ⇒ face absent; 503 ⇒ unavailable. */
export async function fetchBlueprintReport(options: { blueprint?: string | null } = {}): Promise<BlueprintReport> {
  const params = new URLSearchParams();
  if (options.blueprint) params.set("blueprint", options.blueprint);
  const query = params.toString() ? `?${params.toString()}` : "";
  const r = await http(`${PRODUCT_BLUEPRINTS_ROUTE}${query}`);
  if (r.status === 404) throw new ControlPlaneAbsentError(PRODUCT_BLUEPRINTS_ROUTE);
  if (r.status === 503) throw new ControlPlaneUnavailableError(PRODUCT_BLUEPRINTS_ROUTE);
  if (!r.ok) throw new Error(`product-blueprints ${r.status}`);
  return normalizeBlueprintReport(await r.json());
}
