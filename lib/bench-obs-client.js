/**
 * Thin FACET/Tide client for the unified bench observation read API.
 *
 * The client is deliberately dumb: it calls `/api/v1/obs/*` (kernel-owned) and
 * returns the response JSON unchanged. It has no direct database access and no
 * metric formulas, so every consumer sees the same catalog definitions and
 * snapshots as the kernel API / MCP surface.
 *
 * Auth: pass headers explicitly, or set `BENCH_OBS_GATEWAY_SECRET` +
 * `BENCH_OBS_EMAIL` (+ optional `BENCH_OBS_GROUPS`) in the environment.
 */

const DEFAULT_BASE_URL = 'http://127.0.0.1:8110';

import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';

/**
 * Local-only credentials fallback (`~/.facet/bench-obs.json` or
 * `BENCH_OBS_CONFIG_FILE`). Deployment env vars always win; a malformed or
 * missing file is ignored so hosted paths never depend on local files.
 */
export function loadLocalBenchObsConfig(env = process.env) {
  const file = env.BENCH_OBS_CONFIG_FILE || path.join(homedir(), '.facet', 'bench-obs.json');
  if (!existsSync(file)) return {};
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8'));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

/** Construct a client from env (with local config file fallback for dev). */
export function createBenchObsClientFromEnv(env = process.env) {
  const local = loadLocalBenchObsConfig(env);
  const baseUrl = env.BENCH_OBS_API_URL || local.baseUrl || '';
  const secret = env.BENCH_OBS_GATEWAY_SECRET || env.FACET_GATEWAY_SECRET || local.gatewaySecret;
  const email = env.BENCH_OBS_EMAIL || local.email;
  const groups = env.BENCH_OBS_GROUPS || local.groups;
  const headers = {};
  if (secret) headers['x-cloud-gateway-secret'] = secret;
  if (email) headers['x-forwarded-email'] = email;
  if (groups) headers['x-forwarded-groups'] = groups;
  return new BenchObsClient({ baseUrl: baseUrl || DEFAULT_BASE_URL, headers });
}


export class BenchObsContractError extends Error {
  constructor(message, { field } = {}) {
    super(message);
    this.name = 'BenchObsContractError';
    this.code = 'bench_obs_contract_violation';
    this.field = field || null;
  }
}

const REQUIRED_SNAPSHOT_FIELDS = [
  'snapshot_id',
  'definition_id',
  'definition_version',
  'catalog_digest',
  'bucket',
  'window',
  'sample_count',
  'quality',
  'source',
  'value',
  'computed_at',
];

export function validateSnapshot(snapshot) {
  if (!snapshot || typeof snapshot !== 'object') {
    throw new BenchObsContractError('snapshot must be an object');
  }
  for (const field of REQUIRED_SNAPSHOT_FIELDS) {
    if (!(field in snapshot) || snapshot[field] === undefined) {
      throw new BenchObsContractError(`snapshot missing required field: ${field}`, { field });
    }
  }
  for (const field of ['snapshot_id', 'definition_id', 'catalog_digest', 'bucket']) {
    if (typeof snapshot[field] !== 'string' || !snapshot[field]) {
      throw new BenchObsContractError(`snapshot.${field} must be a non-empty string`, { field });
    }
  }
  if (!Number.isInteger(snapshot.definition_version) || snapshot.definition_version < 1) {
    throw new BenchObsContractError('snapshot.definition_version must be a positive integer', { field: 'definition_version' });
  }
  if (!snapshot.window || typeof snapshot.window !== 'object' || !snapshot.window.start || !snapshot.window.end) {
    throw new BenchObsContractError('snapshot.window must carry start and end', { field: 'window' });
  }
  if (!Number.isInteger(snapshot.sample_count) || snapshot.sample_count < 0) {
    throw new BenchObsContractError('snapshot.sample_count must be a non-negative integer', { field: 'sample_count' });
  }
  if (!snapshot.quality || typeof snapshot.quality !== 'object' || typeof snapshot.quality.status !== 'string') {
    throw new BenchObsContractError('snapshot.quality.status is required', { field: 'quality' });
  }
  if (snapshot.quality.status === 'no_denominator' && snapshot.value !== null) {
    throw new BenchObsContractError('no_denominator snapshot must have null value', { field: 'value' });
  }
  if (!snapshot.source || typeof snapshot.source !== 'object') {
    throw new BenchObsContractError('snapshot.source is required', { field: 'source' });
  }
  return snapshot;
}

export function validateSnapshotsResponse(body) {
  if (!body || typeof body !== 'object' || !Array.isArray(body.snapshots)) {
    throw new BenchObsContractError('response must contain a snapshots array', { field: 'snapshots' });
  }
  for (const snapshot of body.snapshots) validateSnapshot(snapshot);
  return body;
}

export function validateTimelineResponse(body) {
  if (!body || typeof body !== 'object' || !Array.isArray(body.points) || !Array.isArray(body.snapshots)) {
    throw new BenchObsContractError('timeline response must contain points and snapshots arrays');
  }
  for (const snapshot of body.snapshots) validateSnapshot(snapshot);
  return body;
}

export function defaultBenchObsHeaders(env = process.env) {
  const headers = {};
  const secret = env.BENCH_OBS_GATEWAY_SECRET || env.FACET_GATEWAY_SECRET;
  if (secret) headers['x-cloud-gateway-secret'] = secret;
  if (env.BENCH_OBS_EMAIL) headers['x-forwarded-email'] = env.BENCH_OBS_EMAIL;
  if (env.BENCH_OBS_GROUPS) headers['x-forwarded-groups'] = env.BENCH_OBS_GROUPS;
  return headers;
}

export class BenchObsClient {
  constructor({ baseUrl, headers } = {}) {
    this.baseUrl = String(baseUrl || process.env.BENCH_OBS_API_URL || DEFAULT_BASE_URL).replace(/\/+$/, '');
    this.headers = { ...defaultBenchObsHeaders(), ...(headers || {}) };
  }

  async request(path, params = {}) {
    const url = new URL(`${this.baseUrl}${path}`);
    for (const [key, value] of Object.entries(params)) {
      if (value !== undefined && value !== null && value !== '') {
        url.searchParams.set(key, String(value));
      }
    }
    const response = await fetch(url, { headers: this.headers });
    const text = await response.text();
    let body;
    try {
      body = text ? JSON.parse(text) : {};
    } catch {
      body = { raw: text };
    }
    if (!response.ok) {
      const err = new Error(`bench obs API ${response.status} ${path}: ${text.slice(0, 300)}`);
      err.status = response.status;
      err.body = body;
      throw err;
    }
    return body;
  }

  definitions(params = {}) {
    return this.request('/api/v1/obs/definitions', params);
  }

  async snapshots(params = {}) {
    return validateSnapshotsResponse(await this.request('/api/v1/obs/snapshots', params));
  }

  async timeline(params = {}) {
    return validateTimelineResponse(await this.request('/api/v1/obs/timeline', params));
  }

  // Fail-closed wrappers for UI/dashboard consumers: a contract violation or
  // transport error returns available=false with a named gap; it never guesses
  // values and never silently falls back to a legacy formula.
  async snapshotsSafe(params = {}) {
    try {
      const data = await this.snapshots(params);
      return { available: true, ...data };
    } catch (err) {
      return {
        available: false,
        schema: 'bench-observation-api/v1',
        tenant_id: params.tenant ?? null,
        definition_id: params.definition ?? null,
        snapshots: [],
        quality: { status: 'unavailable', gaps: [{ code: err.code || 'bench_obs_unavailable', detail: err.message }] },
      };
    }
  }

  async timelineSafe(params = {}) {
    try {
      const data = await this.timeline(params);
      return { available: true, ...data };
    } catch (err) {
      return {
        available: false,
        schema: 'bench-observation-api/v1',
        definition_id: params.definition ?? null,
        points: [],
        snapshots: [],
        quality: { status: 'unavailable', gaps: [{ code: err.code || 'bench_obs_unavailable', detail: err.message }] },
      };
    }
  }

  compare(params = {}) {
    return this.request('/api/v1/obs/compare', params);
  }

  health(params = {}) {
    return this.request('/api/v1/obs/health', params);
  }

  catalogRelease(params = {}) {
    return this.request('/api/v1/obs/catalog-release', params);
  }
}

export default BenchObsClient;