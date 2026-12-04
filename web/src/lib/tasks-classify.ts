// Source classification for /tasks (separate-and-search-tasks-by-source 1.1).
//
// Fleet posts materialize their cadence as ordinary cron jobs; the owner's own
// automations share the same list. The authoritative marker is the engine's
// sourceTag passthrough ({ fleetId, memberId }). Older cluster-bound jobs may
// lack it, so clusterId/clusterName and the "舰队 · 岗位" title shape are
// fallbacks. Pure and dependency-free so node --test can exercise it directly.

export type TaskSource = "mine" | "fleet";

export interface ClassifiableJob {
  sourceTag?: { fleetId?: string | null; memberId?: string | null } | null;
  clusterId?: string | null;
  clusterName?: string | null;
  sessionTitle?: string | null;
}

export function classifyJob(job: ClassifiableJob): TaskSource {
  if (job.sourceTag?.fleetId) return "fleet";
  if (job.clusterId || job.clusterName) return "fleet";
  if (job.sessionTitle && job.sessionTitle.includes("·")) return "fleet";
  return "mine";
}
