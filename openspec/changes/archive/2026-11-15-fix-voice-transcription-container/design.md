## Context

See proposal.md — Why, for the measurements. The constraints that shape the approach:

- **The lane's accepted set is an empirical fact, not a documented contract.** It was established on 2026-11-15 by posting real audio to `https://token.finddatatech.cloud/v1/audio/transcriptions` from inside the production pod: `wav` / `mp3` / finalized `m4a` → 200 with the correct transcript; `webm` / `ogg` / `empty_moov` fragmented `mp4` → 400 `invalid_request_error`; `model` in the request changes nothing. Both a Chrome-shaped streamed webm and an ffmpeg-finished webm were rejected, so it is the **container**, not the recording's finalization.
- **The rejection is expensive and shared.** Each 400 removes the audio account from rotation: the very next good request returns 503 `lane_upstream_unavailable`, and recovery took ~60 s in a measured sequence (503 at +15 s, 502 `status 0` at +30 s, 503 at +45 s, 200 at +60 s). The platform cannot fix that behaviour (it lives in the 词元 lane), so it must stop triggering it.
- **The platform image has no transcoder.** `ffmpeg`/`sox`/`lame` are absent from `law-bench/platform`, and Node ships no Opus decoder, so server-side "convert whatever arrives" is not available without adding a native or wasm dependency.
- **Two of the four surfaces already produce acceptable audio**: the mini-program records `mp3` (`miniapp/src/lib/recorder.ts`, format default `"mp3"`), and the native app records `m4a` through expo `RecordingPresets.LOW_QUALITY` (`app/src/components/CaptureEntry.tsx`). Only the web surfaces are broken: `web/src/lib/voice-adapter.ts` (composer) and `web/src/components/voice/CaptureSession.tsx` (meeting capture) both prefer `audio/webm;codecs=opus`.

## Goals / Non-Goals

**Goals:**
- Every audio byte the platform forwards is a container the lane accepts, on all four surfaces.
- A bad upload costs one rejected request, not a minute of downtime for everyone.
- The accepted set is a re-runnable measurement (`scripts/probe-transcription-containers.mjs`), not tribal knowledge.

**Non-Goals:**
- Changing the 词元 lane (accepting webm/ogg/fragmented mp4, or not de-rotating on a content-level 400). That is the correct long-term fix and belongs to the lane's owners; this change only stops the platform from being the trigger.
- Adding a transcoder to the platform image.
- Touching the mini-program or app recorders (their output is already accepted; they get a verification task, not a change).
- Changing the transcription response contract (`{text}`, segments, `connect` guidance) in any way.

## Decisions

**D1 — Web records PCM and writes a WAV container, instead of picking a different `MediaRecorder` mimeType.**
`audio/mp4` *is* supported by Chrome 149 (`MediaRecorder.isTypeSupported("audio/mp4;codecs=mp4a.40.2")` → true), which makes "prefer mp4" look like a one-line fix — but `MediaRecorder` emits **fragmented** MP4 (`empty_moov`), and that shape was measured as rejected (400). So the choice is not "which mime" but "which producer": PCM captured through the Web Audio graph (`AudioWorklet`, with a `ScriptProcessor` fallback) with a WAV header written at close, because a WAV is complete by construction and is in the accepted set.
*Alternatives rejected*: (a) prefer `audio/mp4` — swaps one rejected container for another; (b) server-side transcode — no ffmpeg in the image, and adding an Opus decoder pulls a native/wasm dependency into a code path that must never take the composer down; (c) `audio/wav` through `MediaRecorder` — not a supported mimeType in any browser tested.

**D2 — The encoder is a standalone, dependency-free module with node-side tests.**
A `wav-encoder` module (header + PCM interleaving + 16-bit little-endian conversion) is pure data transformation, so it is unit-testable in node with no DOM — matching how `voice-adapter.ts` is already exercised by `scripts/test-voice-web-adapter.mjs`. Keeping it out of the component also means the capture lane and the composer share one implementation.

**D3 — Sample at 16 kHz mono 16-bit.**
Speech recognition does not benefit from 48 kHz, the lane's own examples are 16 kHz, and it caps the cost at 32 KB/s: a 30 s capture slice ≈ 960 KB (against the 8 MB slice limit), a 25 MB composer take ≈ 13 minutes (against the existing 413 bound). 48 kHz would multiply the same numbers by three for no measurable accuracy gain.

**D4 — The server sniffs the container and refuses known-rejected ones with 415, before forwarding.**
Magic bytes are enough and cheap: `1A45DFA3` (EBML/WebM), `OggS`, and MP4 with an `empty_moov`/`moof`-first layout are the rejected set; `RIFF…WAVE`, `ID3`/`0xFFFx` (MP3), and `ftyp` without `empty_moov` are accepted. Refusing locally is strictly better than forwarding: the caller gets a precise, actionable error (`415 unsupported_audio_container`) instead of a generic 502, and the shared account stays in rotation. Anything unrecognised is **forwarded** — the gate exists to protect the lane from the three shapes we have measured, not to become a second, stricter contract that could reject audio the lane would have accepted.

**D5 — The same gate covers the capture lane and the composer.**
Both go through `transcribeBuffer` in `server/routes/voice.js`, so one check protects both doors. This matters more for the capture lane, which uploads repeatedly during a meeting: without the gate, one browser sends a bad slice every 30 s and keeps the account permanently de-rotated.

## Risks / Trade-offs

- **Bigger uploads (≈6× opus)** → the 8 MB slice and 25 MB take limits already bound a single request; the flow is chunked and continuous, so 32 KB/s is well inside any broadband uplink. Measured mitigation: keep the slice cadence (30 s) unchanged so the per-request size stays ~1 MB.
- **`AudioWorklet` availability** → not in very old Safari/embedded webviews. Mitigation: feature-detect and fall back to `ScriptProcessorNode`, and if neither exists keep today's behaviour (record with `MediaRecorder`) — a reduced-capability path is better than a dead microphone; the server gate then gives that user a clear 415 instead of a silent failure.
- **The gate could reject audio the lane would have accepted** (e.g. a WebM file that some future lane engine supports) → the rejected set is limited to the three measured shapes and everything unrecognised is forwarded; the probe script re-establishes the set, so the gate is updated from measurement rather than from memory.
- **WAV in the capture lane lowers nothing but disk/bandwidth headroom** — the capture store already deletes audio after transcription (`retainAudioMs = 0`), and failed slices keep their audio for retry, so a failed WAV slice still round-trips.
- **A blank `asrModel` was wrongly blamed once** → the spec now states explicitly that omitting the field is the sanctioned behaviour, and a scenario pins it, so the next investigator does not repeat the mistake.

## Migration Plan

1. Ship the encoder + web wiring + server gate together (one image). Web clients pick up the new bundle on next load; no data migration, no API break.
2. Watch the lane's own health after rollout: a re-run of `scripts/probe-transcription-containers.mjs` should show the rejected set unchanged and the accepted set transcribing.
3. Rollback: revert the image tag to the previous `sha-` (the manifests carry `回滚=` in their comments); the server gate is additive and harmless to old clients, so a partial rollback (server only) is safe.

## Open Questions

- Whether Safari's `MediaRecorder` (`audio/mp4`, AAC) produces a non-fragmented file — i.e. whether Safari alone worked before this change. Not needed to decide the approach (WAV covers every browser uniformly), and it can only be settled on a real Safari; recorded here so the eventual answer updates the accepted-set table rather than reopening the design.
