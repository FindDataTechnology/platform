// The phone's read-only project list: one normalizer for both native clients.
//
// Why in the kernel (openspec: mobile-clients / S-mobile-shell-one-nav): the
// mini program and the Expo app both land on `/api/projects`, and both need the
// same three answers — what counts as a project, what order they come in, and
// how a timestamp is shortened to fit one line on a phone. Writing that twice
// is how the two ends start disagreeing about "the project list" while each
// looks correct in isolation. The shape here is deliberately narrow: phones do
// not create or rename projects, so there is no write path to share.
//
// Fail-closed rules, mirrored from the inbox client:
//   • a row without a non-empty id is dropped (never rendered as a blank card);
//   • a row without a name falls back to its id — a project always has a label;
//   • an instance that answers 404 has no projects face at all: that is an
//     honest absence (`isProjectsAbsent`), not an empty list and not an error.

import { http } from "./api/http";
import { readTimestamp } from "./mobile-time";

export const PROJECTS_ROUTE = "/api/projects";

export interface ProjectSummary {
  id: string;
  name: string;
  /** ISO strings as the server sent them, or null when it sent neither. */
  updatedAt: string | null;
  createdAt: string | null;
}

/** A 404 from /api/projects: this instance has no projects face yet. */
export class ProjectsAbsentError extends Error {
  constructor() {
    super("projects: absent on this instance");
    this.name = "ProjectsAbsentError";
  }
}

export function isProjectsAbsent(err: unknown): boolean {
  return err instanceof ProjectsAbsentError;
}

function readString(...values: unknown[]): string | null {
  for (const v of values) {
    if (typeof v === "string" && v.trim()) return v;
  }
  return null;
}

/**
 * Normalize whatever `/api/projects` returned into summaries, newest first.
 * Accepts `{ projects: [...] }` and a bare array — the endpoint has answered
 * both shapes across instances, and a client that only knows one of them would
 * show "no projects" on the other.
 */
export function normalizeProjects(data: unknown): ProjectSummary[] {
  const raw: unknown[] = Array.isArray(data)
    ? data
    : Array.isArray((data as { projects?: unknown })?.projects)
      ? ((data as { projects: unknown[] }).projects as unknown[])
      : [];
  const rows: ProjectSummary[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const r = item as Record<string, unknown>;
    const id = readString(r.id, r.slug, r.key);
    if (!id) continue;
    rows.push({
      id,
      name: readString(r.name, r.title, r.label) ?? id,
      updatedAt: readTimestamp(r.updatedAt, r.updated_at, r.updated),
      createdAt: readTimestamp(r.createdAt, r.created_at, r.created),
    });
  }
  // Newest first; rows with no timestamp keep their server order at the tail
  // (sort is not stable across array lengths, so compare on index as tiebreak).
  const stamp = (p: ProjectSummary) => p.updatedAt ?? p.createdAt ?? "";
  return rows
    .map((p, i) => ({ p, i }))
    .sort((a, b) => {
      const sa = stamp(a.p);
      const sb = stamp(b.p);
      if (sa === sb) return a.i - b.i;
      if (!sa) return 1; // unscheduled rows after scheduled ones
      if (!sb) return -1;
      return sb.localeCompare(sa);
    })
    .map((x) => x.p);
}

/**
 * One-line timestamp for a phone row: same day ⇒ `HH:MM`, otherwise `MM-DD`.
 * Unparsable/absent ⇒ "" (the caller joins with " · " and drops empties).
 */
export function shortProjectTime(iso: string | null, now: Date = new Date()): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  const sameDay = d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() && d.getDate() === now.getDate();
  return sameDay ? `${pad(d.getHours())}:${pad(d.getMinutes())}` : `${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** Read the project list. Throws `ProjectsAbsentError` on 404. */
export async function fetchProjects(): Promise<ProjectSummary[]> {
  const r = await http(PROJECTS_ROUTE);
  if (r.status === 404) throw new ProjectsAbsentError();
  if (!r.ok) throw new Error(`projects ${r.status}`);
  return normalizeProjects(await r.json());
}
