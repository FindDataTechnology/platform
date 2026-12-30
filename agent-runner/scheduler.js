// ── Rhythm scheduler (add-agent-residency 4.1, design D2/D3) ────────────────
//
// Fires self-turns at the effective rhythm's due times. Every fire rides the
// manager's SAME acquire/queue face as messages (one queueing discipline),
// lands in the agent's tz-day session (the stream the rollover digest
// summarizes), and is observable + metered (kind "self"). Missed dues are
// skipped — restart, pause, and warm-zone gaps all re-anchor; a restart never
// fires a catch-up burst (spec: agent-residency "Missed dues are skipped").

import { nextDue, zonedParts, parseEveryMinutes } from "../lib/rhythm.js";

export const DEFAULT_SELF_PROMPT =
  "按你的角色职责，执行本轮节奏工作：回顾当前状态，完成应做的推进，并简述结果。";

export class RhythmScheduler {
  constructor({ manager, rollover = null, config, log = console, now = () => Date.now() }) {
    this.manager = manager;
    this.rollover = rollover; // optional: injects the pending digest at the day's head
    this.config = config;
    this.log = log;
    this.now = now;
    this.anchors = new Map(); // `${key}#${idx}` → Date the schedule is anchored at
    this.firing = new Set(); // keys with a self-turn in flight (one per agent)
  }

  // The autonomous day-session id — one per agent per tz-day (design D4).
  daySessionId() {
    const p = zonedParts(new Date(this.now()), this.config.tz);
    return `srv-day-${p.year}${String(p.month).padStart(2, "0")}${String(p.day).padStart(2, "0")}`;
  }

  async tick() {
    for (const [key, entry] of this.manager.entries) {
      const rhythm = entry.metadata?.effective_rhythm;
      if (this.manager.pausedKeys.has(key) || this.manager.isParked?.(key) || !Array.isArray(rhythm) || rhythm.length === 0) {
        // Paused, billing-parked (add-billing-failure-parking), or rhythm-less:
        // drop anchors so a resume re-anchors from now — the skipped window's
        // dues are skipped by definition.
        for (const id of [...this.anchors.keys()]) {
          if (id.startsWith(`${key}#`)) this.anchors.delete(id);
        }
        continue;
      }
      for (let i = 0; i < rhythm.length; i++) {
        const id = `${key}#${i}`;
        if (!this.anchors.has(id)) this.anchors.set(id, new Date(this.now())); // first seen: fires one period later
        const anchor = this.anchors.get(id);
        const due = nextDue(rhythm[i], anchor, this.config.tz);
        if (!due || this.now() < due.getTime()) continue;
        this.anchors.set(id, due); // keep the schedule aligned, not wall-clock sloppy
        // Stale due (we're a full period past it — restart/pause/warm gap):
        // skip this occurrence and re-anchor from now, so the schedule RESUMES
        // at the next due instead of staying missed forever. Never catch up.
        const period = periodMs(rhythm[i]);
        if (period !== null && this.now() - due.getTime() >= period) {
          this.anchors.set(id, new Date(this.now()));
          continue;
        }
        if (this.firing.has(key)) continue; // one in-flight self-turn per agent
        this.firing.add(key);
        this.#fire(key, entry, rhythm[i]).catch(() => {}).finally(() => this.firing.delete(key));
      }
    }
  }

  async #fire(key, entry, rhythmEntry) {
    const base = typeof rhythmEntry.do === "string" && rhythmEntry.do.trim() ? rhythmEntry.do : DEFAULT_SELF_PROMPT;
    // The day's first fire carries the pending digest at the session head
    // (design D4: the new day opens with the 昨日纪要 injected).
    const digest = this.rollover?.takePendingDigest?.(key);
    const prompt = digest ? `【昨日纪要】\n${digest}\n\n（以上为昨日纪要，今日工作在此基础上继续。）\n\n${base}` : base;
    this.log.log(`[agent-runner] rhythm: self-turn for ${key} (${rhythmEntry.every ?? rhythmEntry.daily ?? "?"})`);
    try {
      await this.manager.selfTurn(entry, prompt, this.daySessionId());
    } catch (e) {
      // Paused mid-flight, spawn failure, or turn error: logged, never retried
      // out of band — the next due time fires naturally.
      this.log.warn(`[agent-runner] rhythm self-turn failed for ${key}: ${e.message}`);
    }
  }
}

function periodMs(entry) {
  if (entry.every !== undefined) {
    const minutes = parseEveryMinutes(entry.every);
    return minutes === null ? null : minutes * 60_000;
  }
  return 24 * 3600 * 1000; // daily
}

// ── Tenant-fair slot queue (us-wxr-tenant-fairness) ─────────────────────────
//
// The runner's capacity slots are its live children (config.maxChildren). A
// deployment declaration carried on the registry entry metadata may name the
// owning tenant and that tenant's explicit quota + queue weight:
//
//   metadata.tenant        "acme"                        (fallback: deployer_email → "default")
//   metadata.tenant_quota  { "max_concurrent": 2, "weight": 3 }
//
// max_concurrent is the tenant's concurrent slot quota (positive integer).
// A request whose tenant is at quota QUEUES — it never preempts a live child
// and never silently bypasses the bound; an invalid declaration is refused
// with the structured code TENANT_QUOTA_INVALID. weight (positive integer,
// default 1) is the tenant's share when several tenants wait for a freed slot:
// smooth weighted round-robin, so any weight ≥ 1 can never be starved.
// Undeclared (legacy single-tenant) entries keep unlimited quota, weight 1 and
// the historical FIFO capacity queue.

export const DEFAULT_TENANT = "default";

// Which tenant a deployment belongs to: the explicit `tenant` declaration
// first, then the deployment's deployer identity (the existing descriptor
// field), then the legacy single-tenant bucket.
export function tenantOfEntry(entry) {
  const md = entry?.metadata ?? {};
  const raw = md.tenant ?? md.tenant_id ?? md.tenantId;
  if (typeof raw === "string" && raw.trim()) return raw.trim();
  const deployer = typeof md.deployer_email === "string" ? md.deployer_email.trim().toLowerCase() : "";
  return deployer || DEFAULT_TENANT;
}

// Parse the deployment declaration's tenant quota. Never throws: returns a
// structured verdict so the caller can refuse invalid declarations loudly
// instead of dropping them and silently admitting unlimited traffic.
export function tenantPolicyOf(entry) {
  const tenant = tenantOfEntry(entry);
  const md = entry?.metadata ?? {};
  const raw = md.tenant_quota ?? md.tenantQuota ?? null;
  if (raw == null) {
    return { tenant, declared: false, valid: true, maxConcurrent: Infinity, weight: 1, raw: null, error: null };
  }
  const invalid = (error) => ({ tenant, declared: true, valid: false, maxConcurrent: null, weight: 1, raw, error });
  if (typeof raw !== "object" || Array.isArray(raw)) {
    return invalid("tenant_quota must be an object { max_concurrent, weight }");
  }
  const maxConcurrent = raw.max_concurrent ?? raw.maxConcurrent;
  if (!Number.isInteger(maxConcurrent) || maxConcurrent <= 0) {
    return invalid("tenant_quota.max_concurrent must be a positive integer");
  }
  let weight = 1;
  if (raw.weight !== undefined) {
    if (!Number.isInteger(raw.weight) || raw.weight <= 0) {
      return invalid("tenant_quota.weight must be a positive integer");
    }
    weight = raw.weight;
  }
  return { tenant, declared: true, valid: true, maxConcurrent, weight, raw, error: null };
}

// The admission discipline: global capacity (slots) + per-tenant quota, with
// a weighted round-robin queue across tenants whenever a slot frees.
//
// `submit()` resolves with a lease once the caller may take a slot; the
// caller owns the slot until `lease.release()` (idempotent). Waiting requests
// stay queued in their tenant's FIFO and are dispatched by weight, never by
// poll race and never by preempting a live slot.
export class TenantFairQueue {
  #capacity;
  #tenants = new Map(); // tenant → { active, queue: waiter[], credit }
  #policies = new Map(); // tenant → { maxConcurrent, weight }
  #onEvent;
  #log;
  #seq = 0;
  #closed = false;
  #draining = false;

  constructor({ capacity = Infinity, onEvent = null, log = null } = {}) {
    this.#capacity = Number.isFinite(capacity) && capacity >= 0 ? capacity : Infinity;
    this.#onEvent = onEvent;
    this.#log = log;
  }

  get capacity() {
    return this.#capacity;
  }

  get active() {
    let n = 0;
    for (const state of this.#tenants.values()) n += state.active;
    return n;
  }

  get waiting() {
    let n = 0;
    for (const state of this.#tenants.values()) n += state.queue.length;
    return n;
  }

  // Waiters that would be admissible the moment a global slot freed (their
  // tenant is under quota). Only these justify demoting an idle resident; a
  // request parked behind its own tenant quota must not evict anyone.
  get capacityBlockedWaiting() {
    if (this.active < this.#capacity) return 0;
    let n = 0;
    for (const [tenant, state] of this.#tenants) {
      if (state.queue.length === 0) continue;
      if (state.active < this.policyOf(tenant).maxConcurrent) n += state.queue.length;
    }
    return n;
  }

  policyOf(tenant) {
    return this.#policies.get(tenant) ?? { maxConcurrent: Infinity, weight: 1 };
  }

  declare(tenant, { maxConcurrent = Infinity, weight = 1 } = {}) {
    const prev = this.#policies.get(tenant) ?? null;
    if (prev && prev.maxConcurrent === maxConcurrent && prev.weight === weight) return;
    this.#policies.set(tenant, { maxConcurrent, weight });
    if (prev) {
      this.#log?.warn?.(`[agent-runner] tenant ${tenant} quota redeclared: max_concurrent=${maxConcurrent}, weight=${weight}`);
    }
    this.#drain();
  }

  setCapacity(capacity) {
    const next = Number.isFinite(capacity) && capacity >= 0 ? capacity : Infinity;
    if (next === this.#capacity) return;
    this.#capacity = next;
    this.#drain();
  }

  submit({ tenant = DEFAULT_TENANT, entry = null, meta = {} } = {}) {
    if (this.#closed) {
      return Promise.reject(
        Object.assign(new Error("runner stopped while waiting for a slot"), { code: "TENANT_QUEUE_CLOSED", tenant }),
      );
    }
    const state = this.#state(tenant);
    const policy = this.policyOf(tenant);
    if (this.#canAdmit(state, policy)) return Promise.resolve(this.#lease(tenant, state));
    const reason = state.active >= policy.maxConcurrent ? "tenant_quota" : "capacity";
    const code = reason === "tenant_quota" ? "TENANT_QUOTA_EXCEEDED" : "TENANT_CAPACITY_QUEUED";
    return new Promise((resolve, reject) => {
      const waiter = {
        id: ++this.#seq,
        tenant,
        resolve,
        reject,
        entry,
        meta,
        reason,
        code,
        enqueuedAt: Date.now(),
      };
      state.queue.push(waiter);
      // Structured, observable admission decision: the caller's request is
      // queued (not silently admitted) and the event names tenant + quota.
      this.#emit("tenant_quota_exceeded", entry, {
        tenant,
        quota: policy.maxConcurrent === Infinity ? null : policy.maxConcurrent,
        active: state.active,
        weight: policy.weight,
        waiting: this.waiting,
        reason,
        code,
        queued: true,
        agent: meta.agent ?? null,
        child_key: meta.childKey ?? null,
      });
    });
  }

  // Shutdown: refuse queued requests with a structured code; no later release
  // may admit a waiter into a stopping manager.
  close() {
    if (this.#closed) return;
    this.#closed = true;
    for (const state of this.#tenants.values()) {
      const pending = state.queue.splice(0, state.queue.length);
      for (const waiter of pending) {
        waiter.reject(
          Object.assign(new Error("runner stopped while waiting for a slot"), {
            code: "TENANT_QUEUE_CLOSED",
            tenant: waiter.tenant,
          }),
        );
      }
    }
  }

  snapshot() {
    const tenants = [];
    for (const [tenant, state] of this.#tenants) {
      const policy = this.policyOf(tenant);
      tenants.push({
        tenant,
        active: state.active,
        waiting: state.queue.length,
        declared: this.#policies.has(tenant),
        quota: policy.maxConcurrent === Infinity ? null : policy.maxConcurrent,
        weight: policy.weight,
        queued: state.queue.map((w) => ({
          id: w.id,
          reason: w.reason,
          code: w.code,
          agent: w.meta?.agent ?? null,
          enqueued_at: new Date(w.enqueuedAt).toISOString(),
        })),
      });
    }
    return {
      capacity: this.#capacity === Infinity ? null : this.#capacity,
      active: this.active,
      waiting: this.waiting,
      tenants,
    };
  }

  #state(tenant) {
    let state = this.#tenants.get(tenant);
    if (!state) {
      state = { active: 0, queue: [], credit: 0 };
      this.#tenants.set(tenant, state);
    }
    return state;
  }

  #canAdmit(state, policy) {
    return this.active < this.#capacity && state.active < policy.maxConcurrent;
  }

  #lease(tenant, state) {
    state.active += 1;
    let released = false;
    return {
      tenant,
      release: () => {
        if (released) return;
        released = true;
        state.active = Math.max(0, state.active - 1);
        this.#drain();
      },
    };
  }

  #drain() {
    // Re-entrancy: a resolved waiter's continuation runs as a microtask, but a
    // lease release inside another drain iteration must not recurse — the outer
    // loop re-checks capacity/waiters on its next turn anyway.
    if (this.#closed || this.#draining) return;
    this.#draining = true;
    try {
      while (this.active < this.#capacity) {
        const next = this.#pick();
        if (!next) break;
        const { tenant, state, waiter } = next;
        state.queue.shift();
        waiter.resolve(this.#lease(tenant, state));
      }
    } finally {
      this.#draining = false;
    }
  }

  #pick() {
    const eligible = [];
    for (const [tenant, state] of this.#tenants) {
      if (state.queue.length === 0) {
        state.credit = 0;
        continue;
      }
      const policy = this.policyOf(tenant);
      if (state.active >= policy.maxConcurrent) {
        // At quota: not eligible this round and no credit accrues while blocked
        // (a blocked tenant must not bank weight to burst past others later).
        state.credit = 0;
        continue;
      }
      eligible.push({ tenant, state, policy });
    }
    if (eligible.length === 0) return null;
    let totalWeight = 0;
    for (const e of eligible) {
      e.state.credit += e.policy.weight;
      totalWeight += e.policy.weight;
    }
    // Smooth weighted round-robin: highest credit wins; ties break on the
    // oldest queued request so equal weights degenerate to FIFO across tenants.
    eligible.sort((a, b) => b.state.credit - a.state.credit || a.state.queue[0].id - b.state.queue[0].id);
    const chosen = eligible[0];
    chosen.state.credit -= totalWeight;
    return { tenant: chosen.tenant, state: chosen.state, waiter: chosen.state.queue[0] };
  }

  #emit(kind, entry, payload) {
    if (typeof this.#onEvent !== "function") return;
    try {
      this.#onEvent({ kind, entry, payload });
    } catch {
      /* observability must never break admission */
    }
  }
}
