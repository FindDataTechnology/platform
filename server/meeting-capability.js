// ── Meeting capability switch (add-ai-native-meeting, task 1.3) ─────────────
//
// The self-hosted meeting face is OFF by default and turns on only with an
// explicit deployment decision. This is deliberately the OPPOSITE default from
// the copilot dock (which predates its flag and defaults on): a media service
// that is not deployed — or deployed but not yet bandwidth-verified — must not
// render an entry that fails on first click.
//
// Two facts the flag carries to the client, and only these:
//   • enabled — should any meeting entry exist at all
//   • livekitUrl — where to connect (null when disabled)
//
// It carries NO key: the LiveKit API secret stays server-side. The client asks
// the server for a join token (POST /api/meeting/token); the secret never ships.
export function meetingEnabled(env = process.env) {
  return env.MEETING_ENABLED === "1";
}

/** The LiveKit signalling URL the browser would connect to (ws:// or wss://). */
export function meetingLivekitUrl(env = process.env) {
  if (!meetingEnabled(env)) return null;
  const url = String(env.MEETING_LIVEKIT_URL || "").trim();
  return url || null;
}

/**
 * What the boot config exposes. Absent (older servers) ⇒ the web reads it as
 * disabled, which is the safe direction: no entry, no failed click.
 */
export function meetingCapability(env = process.env) {
  const enabled = meetingEnabled(env) && Boolean(meetingLivekitUrl(env));
  return { enabled, livekitUrl: meetingLivekitUrl(env) };
}
