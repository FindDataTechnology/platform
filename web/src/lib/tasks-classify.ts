// Source classification for /tasks (separate-and-search-tasks-by-source 1.1).
//
// Fleet posts materialize their cadence as ordinary cron jobs; the owner's own
// automations share the same list. The authoritative marker is the same one the
// engine uses (cron-runner fleetTagOf): sourceTag.fleetId, falling back to
// origin.fleet.fleetId — pre-2026-10-24 era records carry only the latter with
// sourceTag:null. clusterId/clusterName are NOT a fleet marker: users can bind
// a task to a cluster by hand. A "舰队 · 岗位" title is only fleet when its
// prefix is a real fleet name the owner has (a middle dot in a user's own title
// is common and must not move the task out of 我的自动化).
// Pure and dependency-free so node --test can exercise it directly.

export type TaskSource = "mine" | "fleet";

export interface ClassifiableJob {
  sourceTag?: { fleetId?: string | null; memberId?: string | null } | null;
  origin?: { fleet?: { fleetId?: string | null; memberId?: string | null } | null } | null;
  sessionTitle?: string | null;
}

export function classifyJob(job: ClassifiableJob, fleetNames: readonly string[] = []): TaskSource {
  if (job.sourceTag?.fleetId ?? job.origin?.fleet?.fleetId) return "fleet";
  const title = job.sessionTitle;
  if (title) {
    for (const name of fleetNames) {
      if (name && title.startsWith(`${name} ·`)) return "fleet";
    }
  }
  return "mine";
}
