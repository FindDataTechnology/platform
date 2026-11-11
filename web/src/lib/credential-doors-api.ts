// Thin client for the credential-doors read face
// (converge-line-identity-and-keys 4.2).
//
// The settings connect surface is organised by product; this endpoint answers
// the other question — "how many keys does this actually cost me, and which
// one is missing". It returns state only: no token, no hint, no prefix.

export type DoorId = "customer-key" | "member-assertion" | "third-party";

export type DoorRefState = "connected" | "missing" | "unknown";

export interface DoorRef {
  ref: string;
  state: DoorRefState;
  panel: string | null;
}

export interface DoorLine {
  line: string;
  ref: string;
  track: string;
  enabled: boolean;
  ownTrack: string | null;
  jitPolicy: string;
  exchangeUrl: string | null;
  state: DoorRefState;
}

export interface Door {
  id: DoorId;
  refs: DoorRef[];
  lines: DoorLine[];
  declared?: boolean;
  enabled?: boolean;
}

export interface CredentialDoors {
  asOf: string;
  doors: Door[];
}

async function jsonOrThrow(res: Response) {
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body?.error ?? `HTTP ${res.status}`);
  return body;
}

export function fetchCredentialDoors(): Promise<CredentialDoors> {
  return fetch("/api/credentials/doors", { credentials: "same-origin" }).then(jsonOrThrow);
}
