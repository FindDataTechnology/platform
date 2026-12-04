// One-401 retry policy (task 1.2): the App mirror of the mini program's
// taro-http.ts — a 401 mints a fresh token once, then the SAME request is
// replayed exactly once. A failed refresh or a second 401 surfaces unchanged.

export interface RefreshResult {
  ok: boolean;
}

export async function retryOnceAfter401<T extends { status: number }>(
  send: () => Promise<T>,
  refresh: () => Promise<RefreshResult>,
): Promise<T> {
  const res = await send();
  if (res.status !== 401) return res;
  if (!(await refresh()).ok) return res;
  return send();
}
