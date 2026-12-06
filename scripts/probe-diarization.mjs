#!/usr/bin/env node
// Probe: does the 词元 audio lane return SPEAKER information?
// (openspec: add-speaker-attribution, tasks 1.1 / 1.2)
//
// This decides the scope of a whole capability: if the lane returns speaker
// labels, L1 (anonymous clustering) is buildable; if it returns plain text only,
// the capability is L0 + L2 and the product must SAY the recording was not
// separated instead of inventing speakers.
//
// So the script has two halves:
//   • `classify()` — a pure function that reads one upstream response and answers
//     supported / unsupported / inconclusive, with the reason. Pure so both real
//     response shapes can be tested offline (an answer you cannot test is a guess).
//   • live mode — synthesises a short clip with the lane's own TTS, sends it to
//     /v1/audio/transcriptions under several response formats, and prints what
//     came back.
//
// A credential/auth refusal is `inconclusive`, never `unsupported`: "I could not
// ask" is not the same answer as "the answer is no", and treating them alike is
// how a capability gets silently canned.
//
//   node scripts/probe-diarization.mjs            # live probe
//   node scripts/probe-diarization.mjs --json     # machine-readable

import fs from "node:fs";
import path from "node:path";

const SPEAKER_KEYS = ["speaker", "speaker_id", "speakerId", "speaker_label", "speakerLabel", "spk", "diarization"];

/** Any field anywhere in the payload that names a speaker. */
export function findSpeakerEvidence(payload) {
  const hits = [];
  const walk = (node, prefix) => {
    if (!node || typeof node !== "object") return;
    if (Array.isArray(node)) {
      node.forEach((item, i) => {
        walk(item, `${prefix}[${i}]`);
      });
      return;
    }
    for (const [k, v] of Object.entries(node)) {
      if (SPEAKER_KEYS.includes(k) || /^speaker/i.test(k)) hits.push(`${prefix}${prefix ? "." : ""}${k}`);
      walk(v, `${prefix}${prefix ? "." : ""}${k}`);
    }
  };
  walk(payload, "");
  return hits;
}

/** Segment/word time granularity, if the payload carries any. */
export function findGranularity(payload) {
  if (Array.isArray(payload?.segments) && payload.segments.length) {
    const s = payload.segments[0];
    return { kind: "segment", hasStart: typeof s?.start === "number", hasEnd: typeof s?.end === "number" };
  }
  if (Array.isArray(payload?.words) && payload.words.length) {
    const w = payload.words[0];
    return { kind: "word", hasStart: typeof w?.start === "number", hasEnd: typeof w?.end === "number" };
  }
  return { kind: "none", hasStart: false, hasEnd: false };
}

/**
 * Read one upstream response. Three readings, and the difference between them is
 * the whole point of this file:
 *   supported    — some speaker-labelled field exists
 *   unsupported  — a usable transcript came back with no speaker field anywhere
 *   inconclusive — we were refused / got nothing parseable, so we learned nothing
 */
export function classify(status, bodyText) {
  let payload = null;
  try {
    payload = JSON.parse(bodyText);
  } catch {
    payload = null;
  }
  const code = String(payload?.code ?? payload?.error?.code ?? "");
  if (status === 401 || status === 403) {
    return {
      verdict: "inconclusive",
      reason: `credential rejected by the lane (${status}${code ? ` ${code}` : ""}) — this says nothing about diarization`,
      code: code || null,
    };
  }
  if (status !== 200) {
    return {
      verdict: "inconclusive",
      reason: `lane answered ${status}${code ? ` (${code})` : ""}; no transcript to inspect`,
      code: code || null,
    };
  }
  if (!payload || typeof payload !== "object") {
    return { verdict: "inconclusive", reason: "response was not JSON; cannot inspect it" };
  }
  const text = typeof payload.text === "string" ? payload.text : typeof payload.transcript === "string" ? payload.transcript : "";
  if (!text.trim() && !Array.isArray(payload.segments)) {
    return { verdict: "inconclusive", reason: "empty transcript — the clip may have been silent or rejected" };
  }
  const evidence = findSpeakerEvidence(payload);
  const granularity = findGranularity(payload);
  if (evidence.length) {
    return {
      verdict: "supported",
      reason: `speaker field(s) present: ${evidence.slice(0, 4).join(", ")}`,
      evidence,
      granularity,
      text,
    };
  }
  return {
    verdict: "unsupported",
    reason: "a transcript came back with no speaker field anywhere",
    evidence: [],
    granularity,
    text,
  };
}

// ── live probe ──────────────────────────────────────────────────────────────

function loadEnv(file) {
  const out = {};
  if (!fs.existsSync(file)) return out;
  for (const line of fs.readFileSync(file, "utf8").split("\n")) {
    const m = /^([A-Z0-9_]+)=(.*)$/.exec(line.trim());
    if (m) out[m[1]] = m[2].replace(/^["']|["']$/g, "");
  }
  return out;
}

async function live({ base, key, log }) {
  const results = [];

  // A real clip, made by the lane's own TTS — no fixtures to mis-place, and it
  // proves the same credential can produce the audio it is asked to transcribe.
  let clip = null;
  try {
    const r = await fetch(`${base}/v1/audio/speech`, {
      method: "POST",
      headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
      body: JSON.stringify({ input: "我们先确认预算，然后讨论排期。", response_format: "mp3" }),
    });
    if (r.status === 200) clip = Buffer.from(await r.arrayBuffer());
    else log(`tts: ${r.status} ${(await r.text()).slice(0, 160)}`);
  } catch (e) {
    log(`tts transport error: ${e.message}`);
  }
  results.push({ step: "tts", ok: Boolean(clip && clip.length > 1000), bytes: clip?.length ?? 0 });
  if (!clip) {
    return { results, verdict: "inconclusive", reason: "could not synthesise a probe clip; nothing to transcribe" };
  }

  const formats = [
    { label: "json (the shape the platform sends today)", fields: { response_format: "json" } },
    { label: "verbose_json", fields: { response_format: "verbose_json" } },
    { label: "verbose_json + word granularity", fields: { response_format: "verbose_json", timestamp_granularities: "word" } },
    { label: "diarized_json", fields: { response_format: "diarized_json" } },
    { label: "json + diarize=true", fields: { response_format: "json", diarize: "true" } },
    { label: "json + speakers=3", fields: { response_format: "json", speakers: "3" } },
  ];

  let verdict = "inconclusive";
  let reason = "no format produced an inspectable transcript";
  for (const f of formats) {
    const form = new FormData();
    form.append("file", new Blob([clip], { type: "audio/mpeg" }), "diarization-probe.mp3");
    for (const [k, v] of Object.entries(f.fields)) form.append(k, v);
    let status = 0;
    let text = "";
    try {
      const r = await fetch(`${base}/v1/audio/transcriptions`, {
        method: "POST",
        headers: { authorization: `Bearer ${key}` },
        body: form,
      });
      status = r.status;
      text = await r.text();
    } catch (e) {
      text = `transport error: ${e.message}`;
    }
    const c = classify(status, text);
    results.push({ step: "transcribe", format: f.label, status, ...c });
    // First DEFINITE answer wins: a refusal on one shape must not hide a `yes`
    // or a `no` on another.
    if (c.verdict === "supported") {
      verdict = "supported";
      reason = `${f.label}: ${c.reason}`;
      break;
    }
    if (c.verdict === "unsupported" && verdict !== "supported") {
      verdict = "unsupported";
      reason = `${f.label}: ${c.reason}`;
    }
  }
  return { results, verdict, reason };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname);
if (isMain) {
  const env = { ...loadEnv(path.join(process.cwd(), ".env")) };
  const base = String(process.env.VOICE_API_BASE || env.VOICE_API_BASE || env.CIYUAN_API_BASE || "https://token.finddatatech.cloud").replace(/\/+$/, "");
  const key = process.env.VOICE_API_KEY || env.VOICE_API_KEY || process.env.LLM_API_KEY || env.LLM_API_KEY || "";
  const asJson = process.argv.includes("--json");
  const log = asJson ? () => {} : (m) => console.log(`[probe] ${m}`);

  if (!key) {
    console.log(
      JSON.stringify(
        { verdict: "inconclusive", reason: "no credential available (VOICE_API_KEY / LLM_API_KEY)", results: [] },
        null,
        2,
      ),
    );
    process.exit(2);
  }

  const out = await live({ base, key, log });
  const summary = {
    base,
    at: new Date().toISOString(),
    verdict: out.verdict,
    reason: out.reason,
    // Named failure codes, so a later reader knows what was actually observed.
    failureNames: [
      ...new Set(
        out.results
          .filter((r) => r.verdict === "inconclusive" && r.code)
          .map((r) => (r.status === 401 ? "upstream_no_diarization_credential_rejected" : `lane_${r.status}`)),
      ),
    ],
    results: out.results,
  };
  if (asJson) {
    console.log(JSON.stringify(summary, null, 2));
  } else {
    console.log(`\nverdict: ${summary.verdict}\nreason:  ${summary.reason}`);
    for (const r of out.results) {
      if (r.step === "tts") console.log(`  tts ok=${r.ok} bytes=${r.bytes}`);
      else console.log(`  [${r.status}] ${r.format} → ${r.verdict}: ${r.reason}`);
    }
    if (summary.failureNames.length) console.log(`\nfailure names: ${summary.failureNames.join(", ")}`);
    console.log("\nRecord this in docs/voice-diarization-probe.md (shape / granularity / limits).");
  }
  process.exit(out.verdict === "inconclusive" ? 2 : 0);
}
