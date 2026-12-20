// Per-attempt Authorization headers for the mini program's transport.
//
// core snapshots config.headers() into init BEFORE the transport runs, so a
// 401 replay that reuses init.headers resends the expired token and 401s
// forever. Rebuild from the LIVE token each attempt; when there is no token,
// drop any stale Authorization the snapshot left behind.

export function freshAuthHeaders(
  snapshot: Record<string, string> | undefined,
  live: Record<string, string>,
): Record<string, string> {
  const headers = { ...(snapshot ?? {}) };
  delete headers.Authorization;
  delete headers.authorization;
  return { ...headers, ...live };
}
