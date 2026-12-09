// Owner → provider-context mapping. The security spine: the login state of one
// owner must never leak into another owner's session, so the map is keyed by the
// identity `resolveUser` returned (never a request body) and lives only here.
//
// Steel's login state is a PortableContext we store ourselves (cookies/local/
// session storage/IndexedDB as JSON) — Steel persists nothing across our
// sessions, so isolation is enforced entirely by which context this store hands
// the provider. An in-memory map is the v1 home (a live login is a running
// service's state, same posture as BYOK provider creds); persistence across
// restarts is a deliberate non-goal — a restart forces a re-login, which is the
// safe default for a credential.

export function createContextStore() {
  // key: `${provider}\u0000${owner}` → context JSON
  const map = new Map();
  const key = (owner, provider) => `${provider}\u0000${owner}`;

  return {
    get(owner, provider) {
      if (!owner) return null;
      return map.get(key(owner, provider)) ?? null;
    },
    set(owner, provider, context) {
      if (!owner) throw new Error("CONTEXT_STORE_OWNER_REQUIRED");
      if (context == null) map.delete(key(owner, provider));
      else map.set(key(owner, provider), context);
    },
    has(owner, provider) {
      return Boolean(owner) && map.has(key(owner, provider));
    },
  };
}
