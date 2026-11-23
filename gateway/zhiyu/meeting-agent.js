// ── Meeting agent bridge: a LiveKit meeting's audio becomes room messages ────
//
// add-ai-native-meeting (2.1/2.2). This module is the CONTRACT half of the
// meeting agent: it does not touch WebRTC itself (an agent worker process does,
// via livekit-agents). It answers two questions the worker asks:
//
//   1. "I heard these words from this person in this meeting — put them in the
//      room."  → `ingestUtterance()`, which reuses the SAME transport rules as
//      capture-ingest (one message, one speaker, evidence required, the meeting
//      must be open, the speaker must have joined).
//   2. "The agent should speak this text in the meeting voice." → `synthesize()`,
//      which reuses the deployment TTS lane + the voice catalog's three-layer
//      resolution. The worker never holds a key.
//
// Why not let the worker talk to the platform STT/TTS directly: the worker is a
// separate process with no business holding the deployment credential, and the
// room's voice resolution (seat > post > deployment) lives here. Keeping the
// two calls here means the worker is a dumb media pump: audio in, audio out.
//
// The evidence shape is the one `capture-ingest` already validates
// (`captureEvidence`), so a meeting utterance and a phone-capture stretch land
// by the same route, with the same "one message never claims two people" rule.

import { createHash } from "node:crypto";
import { voiceCatalog, resolveVoice } from "../../server/voice-catalog.js";

/**
 * Build the capture evidence for a meeting utterance. `per_stream` because the
 * worker received this audio from ONE participant's track — that is the whole
 * point of subscribing per participant rather than mixing.
 *
 * @param {{meetingId:string, seatRef:string, streamId?:string}} args
 */
export function meetingEvidence({ meetingId, seatRef, streamId }) {
  if (!meetingId || !seatRef) return null;
  return {
    streamId: streamId || `${meetingId}#${seatRef}`,
    mode: "per_stream",
    declaredMemberId: String(seatRef).toLowerCase(),
  };
}

/**
 * Turn one recognised utterance into the `messages[]` entry `capture-ingest`
 * accepts. Returns null when it cannot be attributed (empty text / no meeting).
 *
 * Deliberately does NOT guess a speaker: with no seat, it returns a `mixed`
 * evidence (attributed to nobody → the room asks), never a default person.
 */
export function utteranceToMessage({ meetingId, seatRef, text }) {
  const content = String(text ?? "").trim();
  if (!meetingId || !content) return null;
  const evidence = seatRef
    ? meetingEvidence({ meetingId, seatRef })
    : { streamId: `${meetingId}#mixed`, mode: "mixed" };
  return {
    content,
    capture: evidence,
    ...(seatRef ? { memberRef: String(seatRef).toLowerCase() } : {}),
  };
}

/**
 * The voice an agent utterance should use in a given meeting seat, resolved by
 * the same three-layer rule the room speech path uses. Returns a
 * `{model, voice, format}` the worker passes to the platform TTS call, or the
 * deployment default when nothing is declared.
 */
export function agentVoiceFor({ seat = null, deployment = null, catalog = voiceCatalog } = {}) {
  const r = resolveVoice({ seat, deployment }, { catalog });
  if (!r.entry) return null;
  return { model: r.entry.model, voice: r.entry.voice };
}

/** Stable cache key for one synthesis, so a repeated line is not re-sent. */
export function speechKey(text, { model, voice, format = "mp3" } = {}) {
  return createHash("sha256").update(`${text}\u0000${model}\u0000${voice}\u0000${format}`).digest("hex").slice(0, 32);
}
