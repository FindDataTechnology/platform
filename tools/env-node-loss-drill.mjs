#!/usr/bin/env node
// Environment node-loss drill CLI — wires the REAL fs / S3 migration adapters
// into a live cluster run (openspec: virtualized-agent-environments, task 3.3b).
//
// Runs inside a pod (`cd /app && node /tmp/fd-drill/cli.mjs <cmd> ...`); lib
// imports resolve from CWD so the same file works from the repo root locally.
//
// Cross-host drill (real node-loss simulation at the env level):
//   host A: phase-source  seed env → snapshot to S3 (PUT) → DESTROY source
//   host B: phase-rebuild  provision → restore (GET) → resume → verify no drift
//   either: cleanup        remove scratch dirs + delete the snapshot object
// The node itself is never cordoned; the source env dir is destroyed instead.
//
// Flags: --k v / --k=v. Credentials come from env RUSTFS_AK / RUSTFS_SK only
// (never argv — argv is visible in `ps`).

import { rm, stat } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";
import path from "node:path";
import { pathToFileURL } from "node:url";

const cwd = process.cwd();
const lib = (name) => pathToFileURL(path.join(cwd, "lib", name)).href;

const { runNodeLossDrill, makeManifest, diffManifests, seedScratchEnv, destroyEnvDir, tamperIdentityFile } = await import(lib("environment-loss-drill.js"));
const { fsMigrationAdapters } = await import(lib("environment-migration-adapters-fs.js"));
const { s3MigrationAdapters } = await import(lib("environment-migration-adapters-s3.js"));
const { s3PutObject, s3GetObject } = await import(lib("s3.js"));

const [cmd, ...rest] = process.argv.slice(2);
const flags = {};
for (let i = 0; i < rest.length; i += 1) {
  if (!rest[i].startsWith("--")) continue;
  const key = rest[i].slice(2);
  const next = rest[i + 1];
  if (next !== undefined && !next.startsWith("--")) { flags[key] = next; i += 1; } else flags[key] = true;
}

const out = (o) => process.stdout.write(`${JSON.stringify(o, null, 2)}\n`);
const die = (o) => { out({ ok: false, error: o }); process.exit(1); };
const envIdOf = () => flags["env-id"] || `scratch-drill-${Date.now()}`;

function s3Client() {
  const endpoint = flags["s3-endpoint"];
  const bucket = flags.bucket;
  const ak = process.env.RUSTFS_AK;
  const sk = process.env.RUSTFS_SK;
  if (!endpoint || !bucket || !ak || !sk) die("phase needs --s3-endpoint --bucket and env RUSTFS_AK/RUSTFS_SK");
  return {
    endpoint, bucket,
    async putObject(key, body) {
      const r = await s3PutObject({ endpoint, bucket, key, body, accessKey: ak, secretKey: sk });
      if (!r.ok) throw new Error(`PUT ${key} → ${r.status} ${r.error ?? ""}`);
    },
    async getObject(key) {
      const r = await s3GetObject({ endpoint, bucket, key, accessKey: ak, secretKey: sk });
      return r.ok ? r.body : null;
    },
  };
}

// DELETE is the one verb lib/s3.js does not expose; same SigV4 signing as GET,
// empty-body payload hash, so the drill's snapshot object does not linger.
async function s3Delete(endpoint, bucket, key) {
  const crypto = await import("node:crypto");
  const ak = process.env.RUSTFS_AK;
  const sk = process.env.RUSTFS_SK;
  const base = endpoint.replace(/\/+$/, "");
  const host = new URL(base).host;
  const enc = (s) => String(s).split("/").map((seg) => encodeURIComponent(seg).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)).join("/");
  const uri = `${enc(bucket)}/${enc(key)}`;
  const amzDate = new Date().toISOString().replace(/[:-]|\.\d{3}/g, "");
  const dateStamp = amzDate.slice(0, 8);
  const payloadHash = crypto.createHash("sha256").update(Buffer.alloc(0)).digest("hex");
  const signedHeaders = "host;x-amz-content-sha256;x-amz-date";
  const canonicalHeaders = `host:${host}\nx-amz-content-sha256:${payloadHash}\nx-amz-date:${amzDate}\n`;
  const canonicalRequest = `DELETE\n/${uri}\n\n${canonicalHeaders}\n${signedHeaders}\n${payloadHash}`;
  const scope = `${dateStamp}/us-east-1/s3/aws4_request`;
  const sts = `AWS4-HMAC-SHA256\n${amzDate}\n${scope}\n${crypto.createHash("sha256").update(canonicalRequest).digest("hex")}`;
  const hmac = (k, m) => crypto.createHmac("sha256", k).update(m).digest();
  let k = hmac(Buffer.from(`AWS4${sk}`), dateStamp);
  k = hmac(k, "us-east-1"); k = hmac(k, "s3"); k = hmac(k, "aws4_request");
  const sig = crypto.createHmac("sha256", k).update(sts).digest("hex");
  const r = await fetch(`${base}/${uri}`, { method: "DELETE", headers: { "x-amz-content-sha256": payloadHash, "x-amz-date": amzDate, authorization: `AWS4-HMAC-SHA256 Credential=${ak}/${scope}, SignedHeaders=${signedHeaders}, Signature=${sig}` } });
  return { status: r.status, ok: r.status === 204 || r.status === 200 };
}

async function readStdinJson() {
  const chunks = [];
  for await (const c of process.stdin) chunks.push(c);
  return JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
}

// One-process drill (local test parity + single-host fs mode): the source and
// target adapters may share a host; the source dir is still destroyed.
if (cmd === "run-fs") {
  const sourceRoot = flags["source-root"];
  const targetRoot = flags["target-root"];
  if (!sourceRoot || !targetRoot) die("run-fs needs --source-root --target-root");
  const adapters = () => fsMigrationAdapters({ sourceRoot, targetRoot, snapshotRoot: flags["snapshot-root"] || path.join(sourceRoot, ".snapshots") });
  const r = await runNodeLossDrill({
    seedRoot: sourceRoot, sourceAdapters: adapters(), targetAdapters: adapters(),
    envId: envIdOf(), required: { capabilities: ["node"] },
    candidates: [{ hostId: "lost-node", capabilities: {} }, { hostId: flags["target-host"] || "target-node", capabilities: { node: true }, capacity: { memMB: 4096 }, used: {}, load: 1 }],
    currentHostId: "lost-node", tamperSeeded: flags.tamper ? tamperIdentityFile : null,
  });
  out(r);
  process.exit(r.ok ? 0 : 1);
}

// Host A (source). Prints the seed manifest + snapshot ref + loss time as one
// JSON document on stdout; the next phase consumes it on stdin.
if (cmd === "phase-source") {
  const sourceRoot = flags["source-root"];
  const client = s3Client();
  if (!sourceRoot) die("phase-source needs --source-root");
  const envId = envIdOf();
  const seeded = await seedScratchEnv({ root: sourceRoot, envId });
  if (flags.tamper) await tamperIdentityFile(seeded.envDir);
  const adapters = s3MigrationAdapters({ sourceRoot, targetRoot: path.join(sourceRoot, ".unused"), bucket: client.bucket, prefix: flags.prefix || "env-drill", s3: client });
  const snap = await adapters.snapshot(envId);
  if (!snap?.ok) die({ stage: "snapshot", reason: snap?.reason });
  const lossAt = Date.now();
  const loss = await destroyEnvDir(seeded.envDir);
  out({ ok: true, envId, manifest: seeded.manifest, ref: snap.ref, sha: snap.shas?.tar ?? null, lossAt, sourceDestroyed: loss.gone, tampered: Boolean(flags.tamper), endpoint: flags["s3-endpoint"], bucket: client.bucket });
  process.exit(0);
}

// Host B (target). Consumes phase-source's JSON on stdin: real GET → untar →
// resume → manifest diff. Optionally records the snapshot/restore events into
// a ledger DB (same schema the read face reads via ENV_SNAPSHOT_LEDGER_DB).
if (cmd === "phase-rebuild") {
  const targetRoot = flags["target-root"];
  const client = s3Client();
  if (!targetRoot) die("phase-rebuild needs --target-root");
  const src = await readStdinJson();
  if (!src?.ok || !src.envId) die("phase-rebuild needs phase-source JSON on stdin");
  const target = flags["target-host"] || "rebuilt-node";
  const adapters = s3MigrationAdapters({ sourceRoot: path.join(targetRoot, ".unused"), targetRoot, bucket: client.bucket, prefix: flags.prefix || "env-drill", s3: client });
  const prov = await adapters.provision(src.envId, target);
  if (!prov?.ok) die({ stage: "provision" });
  const restore = await adapters.restore(src.envId, src.ref);
  if (!restore?.ok) die({ stage: "restore", reason: restore?.reason });
  const resume = await adapters.resume(src.envId);
  if (!resume?.ok) die({ stage: "resume", reason: resume?.reason });
  const rebuilt = await makeManifest(restore.path);
  const diff = diffManifests(src.manifest, rebuilt);
  const resumedAt = Date.now();

  let ledgerRows = null;
  if (flags.ledger) {
    const { recordEnvEvent } = await import(lib("environment-snapshot-ledger.js"));
    const db = new DatabaseSync(flags.ledger);
    const ref = `s3://${client.endpoint}/${client.bucket}/${src.ref.key}`;
    recordEnvEvent(db, { envId: src.envId, kind: "snapshot", ref, sha: src.sha, result: "ok", at: src.lossAt });
    recordEnvEvent(db, { envId: src.envId, kind: "restore", ref, sha: src.sha, target, result: diff.ok ? "ok" : "failed", at: resumedAt });
    ledgerRows = db.prepare("SELECT env_id, kind, target, result, at FROM env_snapshot_events WHERE env_id = ? ORDER BY id").all(src.envId);
    db.close();
  }

  const evidence = {
    ok: diff.ok,
    envId: src.envId,
    target,
    snapshotRef: `s3://${client.endpoint}/${client.bucket}/${src.ref.key}`,
    snapshotSha: src.sha,
    lossAt: src.lossAt,
    resumedAt,
    rtoSeconds: Math.round(((resumedAt - src.lossAt) / 1000) * 1000) / 1000,
    sourceDestroyed: src.sourceDestroyed,
    identityNoDrift: diff.ok,
    drift: diff.drift,
    rebuiltManifest: { db: rebuilt.db, identity: rebuilt.identity },
    rebuiltPath: restore.path,
    tampered: Boolean(src.tampered),
    ledgerRows,
  };
  out(evidence);
  process.exit(evidence.ok ? 0 : 1);
}

if (cmd === "cleanup") {
  const dirs = String(flags.dirs || "").split(",").map((s) => s.trim()).filter(Boolean);
  const removedDirs = [];
  for (const d of dirs) {
    await rm(d, { recursive: true, force: true });
    removedDirs.push({ dir: d, gone: !(await stat(d).then(() => true).catch(() => false)) });
  }
  let deleted = null;
  if (flags["s3-endpoint"] && flags.bucket && flags.key) deleted = await s3Delete(flags["s3-endpoint"], flags.bucket, flags.key);
  out({ ok: true, removedDirs, deleted });
  process.exit(0);
}

die(`unknown command '${cmd}' (run-fs | phase-source | phase-rebuild | cleanup)`);
