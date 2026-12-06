#!/usr/bin/env node
// ── Fleet memory coordinate probe (align-fleet-member-memory-coordinate 1.2) ─
//
// Writes one page through a fleet member's memory-mount coordinate and reads
// the fleet digest at the member's own coordinate, then reports one of four
// states: 0 consistent / 1 inconsistent (both coordinates named) / 2
// indeterminate / 3 not applicable. Exit code === state.
//
// Run inside the cell that owns the fleet (it already has CELL_MEMORY_URL and
// CELL_MEMORY_PLATFORM_TOKEN):
//
//   PROBE_FLEET=fleet_… PROBE_MEMBER=m_… \
//   PROBE_MPACK=<entry.packId> PROBE_MAGENT=<entry.agentId> \
//   PROBE_OWNER=owner@example.com \
//   node scripts/probe-fleet-memory-coordinate.mjs
//
// Without explicit mount coordinates the probe reads FLEETS_DB (default
// $CELL_MEMORY_DATA/data/fleets.db) and uses member.pack_id / member.target_id
// when the member declares a pack. An a2a member's entry path needs the
// catalog, which the operator must resolve to MOUNT_* explicitly.
//
// The probe page is deleted afterwards (best effort) so the root is not
// polluted; the write→read is the evidence.

import { existsSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import {
  FLEET_MEMORY_PROBE,
  probeFleetMemoryCoordinate,
  describeFleetMemoryCoordinate,
} from "../lib/fleet-memory-coordinate.js";

function env(name, fallback = "") {
  return String(process.env[name] ?? fallback).trim();
}

function readMember(dbPath, fleetId, memberId) {
  if (!dbPath || !existsSync(dbPath)) return { member: null, fleet: null, reason: `fleets db not found: ${dbPath || "(unset)"}` };
  try {
    const db = new DatabaseSync(dbPath, { readOnly: true });
    const fleet = db.prepare("SELECT id, name, state, source_template FROM fleets WHERE id = ?").get(fleetId) ?? null;
    const row = memberId
      ? db.prepare("SELECT * FROM fleet_members WHERE id = ?").get(memberId) ?? null
      : db.prepare("SELECT * FROM fleet_members WHERE fleet_id = ? ORDER BY created_at ASC LIMIT 1").get(fleetId) ?? null;
    return { fleet, member: row };
  } catch (err) {
    return { member: null, fleet: null, reason: `fleets db read failed: ${err.message}` };
  }
}

function resolveMount({ explicitPack, explicitAgent, member }) {
  if (explicitPack && explicitAgent) return { packId: explicitPack, agentId: explicitAgent };
  if (member?.pack_id && member?.target_id) return { packId: member.pack_id, agentId: member.target_id };
  return null;
}

function memoryConfig() {
  const url = env("CELL_MEMORY_URL").replace(/\/+$/, "");
  const platformToken = env("CELL_MEMORY_PLATFORM_TOKEN");
  const owner = env("PROBE_OWNER") || env("CELL_USER_EMAIL");
  if (!url || !platformToken || !owner) {
    return { error: "missing CELL_MEMORY_URL / CELL_MEMORY_PLATFORM_TOKEN / PROBE_OWNER" };
  }
  return { url, platformToken, owner, timeoutMs: Number(env("PROBE_TIMEOUT_MS", "15000")) };
}

function makeHttpIo(cfg) {
  const post = async (path, token, body) => {
    const res = await fetch(cfg.url + path, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(cfg.timeoutMs),
    });
    const json = await res.json().catch(() => null);
    return { status: res.status, json };
  };
  const mint = async (coord) => {
    const ns = `d/${coord.root.slice(2)}/${coord.project}`;
    const out = await post("/admin/mint", cfg.platformToken, {
      namespace: ns,
      owner: `u/${cfg.owner}`,
      label: `coordinate-probe:${ns}`,
    });
    if (out.status !== 200 || !out.json?.token) throw new Error(`mint ${ns} HTTP ${out.status}`);
    return out.json.token;
  };
  return {
    async writePage(coord, marker) {
      const token = await mint(coord);
      const out = await post("/pages", token, {
        project: coord.project,
        title: `坐标探针 ${marker}`,
        body: `member-mount write marker ${marker}`,
      });
      if (out.status !== 200) throw new Error(`pages HTTP ${out.status}`);
      return out.json?.path ?? null;
    },
    async readDigest(coord, marker) {
      const token = await mint(coord);
      const u = new URL(cfg.url + "/digest");
      u.searchParams.set("project", coord.project);
      u.searchParams.set("q", marker);
      u.searchParams.set("k", "5");
      u.searchParams.set("budget", "800");
      const res = await fetch(u, { headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(cfg.timeoutMs) });
      if (!res.ok) throw new Error(`digest HTTP ${res.status}`);
      const json = await res.json().catch(() => null);
      return typeof json?.digest === "string" ? json.digest : "";
    },
    async cleanup(coord, _marker, path) {
      if (!path) return null;
      const out = await post("/forget", cfg.platformToken, { rootKey: coord.root, path, confirm: true });
      return out.status;
    },
  };
}

async function main() {
  const fleetId = env("PROBE_FLEET");
  const dbPath = env("FLEETS_DB") || `${env("CELL_MEMORY_DATA")}/data/fleets.db`;
  const { fleet, member, reason } = readMember(dbPath, fleetId, env("PROBE_MEMBER"));
  const memberId = env("PROBE_MEMBER") || member?.id || "";
  const mount = resolveMount({
    explicitPack: env("PROBE_MPACK"),
    explicitAgent: env("PROBE_MAGENT"),
    member,
  });

  const coordinates = describeFleetMemoryCoordinate({ fleetId, memberId, mount });
  if (!fleetId || !memberId) {
    return { state: FLEET_MEMORY_PROBE.NOT_APPLICABLE, stateName: "not-applicable", coordinates, reason: reason || "no fleet member" };
  }
  if (!mount) {
    return {
      state: FLEET_MEMORY_PROBE.INDETERMINATE,
      stateName: "indeterminate",
      coordinates,
      reason: "member mount coordinate unresolved; pass PROBE_MPACK/PROBE_MAGENT (a2a entry packId/agentId)",
    };
  }
  const cfg = memoryConfig();
  if (cfg.error) {
    return { state: FLEET_MEMORY_PROBE.INDETERMINATE, stateName: "indeterminate", coordinates, reason: cfg.error };
  }

  const io = makeHttpIo(cfg);
  const result = await probeFleetMemoryCoordinate({ fleetId, memberId, mount, io });
  return {
    ...result,
    coordinates,
    fleet: fleet ? { id: fleet.id, name: fleet.name, state: fleet.state } : null,
  };
}

const result = await main();
console.log(JSON.stringify(result, null, 1));
process.exit(Number.isInteger(result.state) ? result.state : FLEET_MEMORY_PROBE.INDETERMINATE);
