#!/usr/bin/env node
// scripts/probe-transcription-containers.mjs — what does the 词元 audio lane
// actually accept? (openspec: fix-voice-transcription-container, task 1.1)
//
// The accepted set is an EMPIRICAL fact about the lane, not a documented
// contract, and it is the whole reason the platform records WAV instead of the
// browser's streaming container. So it is measured by a script, not remembered:
//
//   node scripts/probe-transcription-containers.mjs --self-test
//       Offline. Classifies in-code fixtures with the SAME sniffer the server
//       gate uses, and asserts the verdicts. No network, no credentials.
//
//   node scripts/probe-transcription-containers.mjs --file a.wav --file b.webm
//       Posts each file to the lane and prints container → HTTP status → text.
//       Endpoint/key come from --url/--key or VOICE_API_BASE/VOICE_API_KEY/
//       LLM_API_KEY (the same resolution the platform uses).
//
//   --model <name>   also send `model` (default: omitted, which the lane accepts)
//   --json           machine-readable output
//
// Measured 2026-11-15 (production, real speech): wav 200, mp3 200, finalized
// m4a 200; webm 400, ogg 400, fragmented mp4 400. `model` changed nothing.

import { readFileSync } from "node:fs";
import { isEntrypoint } from "./lib/entrypoint.mjs";
import { sniffAudioContainer, isRejectedContainer, describeContainer } from "../server/voice-containers.js";

// ── fixtures (synthetic, minimal, enough to be classified) ──────────────────

function box(type, body = []) {
  const size = 8 + body.length;
  return [size >>> 24, (size >>> 16) & 0xff, (size >>> 8) & 0xff, size & 0xff, ...[...type].map((c) => c.charCodeAt(0)), ...body];
}

function ftyp() {
  return box("ftyp", [..."isom"].map((c) => c.charCodeAt(0)).concat([0, 0, 2, 0]));
}

const FIXTURES = {
  // 44-byte canonical header; enough for RIFF/WAVE recognition.
  wav: () => [
    ...[..."RIFF"].map((c) => c.charCodeAt(0)), 0x24, 0, 0, 0,
    ...[..."WAVEfmt "].map((c) => c.charCodeAt(0)), 16, 0, 0, 0, 1, 0, 1, 0,
    0x80, 0x3e, 0, 0, 0, 0x7d, 0, 0, 2, 0, 16, 0,
    ...[..."data"].map((c) => c.charCodeAt(0)), 0, 0, 0, 0,
  ],
  mp3: () => [..."ID3"].map((c) => c.charCodeAt(0)).concat([4, 0, 0, 0, 0, 0, 0].concat(new Array(16).fill(0))),
  "mp3-frame": () => [0xff, 0xfb, 0x90, 0x64].concat(new Array(32).fill(0)),
  // ftyp → mdat → moov: the shape ffmpeg writes for a FINISHED file.
  "mp4-finalized": () => ftyp().concat(box("mdat", new Array(16).fill(0)), box("moov", [..."mvhd"].map((c) => c.charCodeAt(0)))),
  // ftyp → moov(mvex) → moof → mdat: exactly what MediaRecorder emits live.
  "mp4-fragmented-mvex": () => ftyp().concat(box("moov", [..."mvex"].map((c) => c.charCodeAt(0))), box("moof"), box("mdat", new Array(8).fill(0))),
  "mp4-fragmented-moof": () => ftyp().concat(box("moof"), box("mdat", new Array(8).fill(0))),
  webm: () => [0x1a, 0x45, 0xdf, 0xa3].concat(new Array(24).fill(0)),
  ogg: () => [..."OggS"].map((c) => c.charCodeAt(0)).concat(new Array(24).fill(0)),
  unknown: () => [..."NOTAUDIO12345"].map((c) => c.charCodeAt(0)),
};

/** Exported so the gate test can assert the two tables stay in sync. */
export const PROBE_CASES = Object.freeze([
  { name: "wav", build: FIXTURES.wav, container: "wav", accepted: true },
  { name: "mp3 (ID3)", build: FIXTURES.mp3, container: "mp3", accepted: true },
  { name: "mp3 (frame sync)", build: FIXTURES["mp3-frame"], container: "mp3", accepted: true },
  { name: "mp4 finalized", build: FIXTURES["mp4-finalized"], container: "mp4", accepted: true },
  { name: "mp4 fragmented (mvex)", build: FIXTURES["mp4-fragmented-mvex"], container: "mp4-fragmented", accepted: false },
  { name: "mp4 fragmented (moof)", build: FIXTURES["mp4-fragmented-moof"], container: "mp4-fragmented", accepted: false },
  { name: "webm", build: FIXTURES.webm, container: "webm", accepted: false },
  { name: "ogg", build: FIXTURES.ogg, container: "ogg", accepted: false },
  { name: "unknown", build: FIXTURES.unknown, container: "unknown", accepted: true },
]);

// ── self-test ───────────────────────────────────────────────────────────────

function runSelfTest() {
  let failures = 0;
  const fail = (msg) => {
    failures += 1;
    console.error(`  ✗ ${msg}`);
  };
  console.log("container sniffer — offline self-test");
  for (const c of PROBE_CASES) {
    const container = sniffAudioContainer(Uint8Array.from(c.build()));
    const rejected = isRejectedContainer(container);
    const ok = container === c.container && rejected === !c.accepted;
    if (!ok) {
      fail(`${c.name}: 期望 ${c.container}/${c.accepted ? "收" : "不收"}，实际 ${container}/${rejected ? "不收" : "收"}`);
      continue;
    }
    console.log(`  ✓ ${c.name.padEnd(22)} → ${container.padEnd(14)} ${rejected ? "拒收" : "透传"}`);
  }
  // The three shapes that cost a minute of lane availability must be rejected,
  // and no accepted shape may be — that is the whole point of the table.
  const rejectedContainers = new Set(PROBE_CASES.filter((c) => !c.accepted).map((c) => c.container));
  for (const want of ["webm", "ogg", "mp4-fragmented"]) {
    if (!rejectedContainers.has(want)) fail(`拒收集合里缺 ${want} —— 守卫会放它上去打崩车道`);
  }
  for (const c of PROBE_CASES.filter((x) => x.accepted)) {
    if (isRejectedContainer(c.container)) fail(`${c.name} 被误判为拒收：守卫比车道更严会拒掉合法音频`);
  }
  if (failures) {
    console.error(`self-test FAILED: ${failures} 项`);
    return 1;
  }
  console.log("self-test OK");
  return 0;
}

// ── online probe ────────────────────────────────────────────────────────────

function apiBase() {
  return String(process.env.VOICE_API_BASE || process.env.CIYUAN_API_BASE || "https://token.finddatatech.cloud").replace(/\/+$/, "");
}

function apiKey() {
  return String(process.env.VOICE_API_KEY || process.env.LLM_API_KEY || "").trim();
}

function fileNameFor(path, container) {
  const ext = container === "mp4" || container === "mp4-fragmented" ? "m4a" : container === "unknown" ? "bin" : container;
  return path.split("/").pop() || `probe.${ext}`;
}

const MIME = {
  wav: "audio/wav",
  mp3: "audio/mpeg",
  mp4: "audio/mp4",
  "mp4-fragmented": "audio/mp4",
  webm: "audio/webm",
  ogg: "audio/ogg",
  unknown: "application/octet-stream",
};

async function probeOne(path, { url, key, model }) {
  const bytes = readFileSync(path);
  const container = sniffAudioContainer(bytes);
  const form = new FormData();
  form.append("file", new Blob([bytes], { type: MIME[container] || "application/octet-stream" }), fileNameFor(path, container));
  if (model) form.append("model", model);
  form.append("response_format", "json");
  const started = Date.now();
  let status = 0;
  let body = null;
  try {
    const res = await fetch(`${url}/v1/audio/transcriptions`, {
      method: "POST",
      headers: { authorization: `Bearer ${key}` },
      body: form,
    });
    status = res.status;
    body = await res.json().catch(() => null);
  } catch (e) {
    return { path, container, status: 0, ms: Date.now() - started, text: "", error: String(e?.message || e) };
  }
  return {
    path,
    container,
    status,
    ms: Date.now() - started,
    text: typeof body?.text === "string" ? body.text : "",
    error: body?.error ? `${body.error.type || ""} ${body.error.message || ""}`.trim() : "",
  };
}

async function runOnline(files, opts) {
  const url = opts.url || apiBase();
  const key = opts.key || apiKey();
  if (!key) {
    console.error("缺少凭据：给 --key 或设置 VOICE_API_KEY / LLM_API_KEY");
    return 2;
  }
  console.log(`endpoint ${url}/v1/audio/transcriptions  model=${opts.model || "(省略)"}`);
  const rows = [];
  for (const f of files) {
    const r = await probeOne(f, { url, key, model: opts.model });
    rows.push(r);
    const verdict = r.status === 200 ? "收" : r.status === 400 ? "不收" : `HTTP ${r.status}`;
    console.log(
      `  ${verdict.padEnd(6)} ${describeContainer(r.container).padEnd(34)} ${String(r.status).padStart(3)} ${String(r.ms).padStart(6)}ms ${f}`,
    );
    if (r.text) console.log(`         text=${JSON.stringify(r.text.slice(0, 60))}`);
    if (r.error) console.log(`         ${r.error.slice(0, 160)}`);
    // A rejected-content request takes the lane account out of rotation for
    // ~60s. Spacing keeps the next row honest instead of reporting the fallout.
    if (r.status === 400) await new Promise((res) => setTimeout(res, 70_000));
  }
  if (opts.json) console.log(JSON.stringify(rows, null, 2));
  return 0;
}

// ── cli ─────────────────────────────────────────────────────────────────────

function parseArgs(argv) {
  const opts = { selfTest: false, files: [], json: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--self-test") opts.selfTest = true;
    else if (a === "--json") opts.json = true;
    else if (a === "--file") opts.files.push(argv[++i]);
    else if (a === "--url") opts.url = argv[++i];
    else if (a === "--key") opts.key = argv[++i];
    else if (a === "--model") opts.model = argv[++i];
    else if (a === "--no-wait") opts.noWait = true;
    else if (a === "--help" || a === "-h") opts.help = true;
    else if (a.startsWith("--")) {
      console.error(`未知参数 ${a}`);
      opts.help = true;
    } else opts.files.push(a);
  }
  return opts;
}

const isMain = isEntrypoint(import.meta.url);

if (isMain) {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    console.log(`用法:
  node scripts/probe-transcription-containers.mjs --self-test
  node scripts/probe-transcription-containers.mjs --file <音频> [--file ...] [--url URL] [--key KEY] [--model M] [--json]
不收（400）之后会等 70s 再打下一个：一次坏内容会把车道账号摘出轮换约一分钟，
不等就会把「上一行的后果」读成「这一行的结论」；--no-wait 关闭（只用于观察该后果）。`);
    process.exit(0);
  }
  if (opts.selfTest) process.exit(runSelfTest());
  if (opts.files.length === 0) {
    console.error("要么 --self-test，要么至少一个 --file <音频>");
    process.exit(2);
  }
  runOnline(opts.files, opts).then((code) => process.exit(code));
}
