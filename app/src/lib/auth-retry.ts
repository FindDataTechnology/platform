// One-401 retry policy (task 1.2): the App mirror of the mini program's
// taro-http.ts — a 401 mints a fresh token once, then the SAME request is
// replayed exactly once. A failed refresh or a second 401 surfaces unchanged.
//
// The replay asks authProvider() AGAIN: core snapshots config.headers() into
// init BEFORE the transport runs, so a captured Authorization would still be
// the expired one and the replay would 401 forever.

export interface RefreshResult {
  ok: boolean;
}

export async function retryOnceAfter401<T extends { status: number }>(
  send: (auth: string | null) => Promise<T>,
  refresh: () => Promise<RefreshResult>,
  authProvider: () => string | null,
): Promise<T> {
  const res = await send(authProvider());
  if (res.status !== 401) return res;
  if (!(await refresh()).ok) return res;
  return send(authProvider());
}
