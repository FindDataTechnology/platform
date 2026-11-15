#!/usr/bin/env node
// Read-only acceptance scan for the investment fleet (Monday tick).
//
// Why this file exists: the 11-15 reports documented a `monday-acceptance.sh`
// with ①–⑧ checks and recorded it as "实跑", but nothing of it existed on any
// ref — every reading came from hand-run probes that left no artifact. A gate
// that lives only in a transcript cannot be re-run on the morning it decides
// something, which is exactly the morning it is needed. This is the file
// version; scripts/monday-acceptance.sh wraps it (first screen + pod plumbing).
//
// Contract:
//   node acceptance-scan.js --scan [--root /data] [--now ISO8601]
//   node acceptance-scan.js --self-test
// Exit codes: 0 = every judged reading is good, 1 = at least one ✗,
//             2 = 判不出 (cannot read the platform's own persistence).
//
// Read paths (verified 2026-11-15, see the report's §7 references):
//   jobs         <cell>/data/cron-store/jobs.json   (task-engine, NOT sqlite)
//   fleets+dbs   <cell>/data/data/fleets.db         (fleet_members, member_turn_events, member_reports)
// There is no `settlements` table in this repo: settlement is fd-quant's own
// ledger, and its first due date is 11-20 — before then "0 settlements" is the
// correct reading, so this scan prints it as a fact and does not judge it.
'use strict';

const fs = require('fs');
const path = require('path');

const GRACE_MIN = 60; // measured: a tick can start +39min late behind the cell's serial slot
const MAX_LATE_MS = 180 * 60e3; // outside this, a run belongs to another tick, not this one
const LOOKBACK_MS = 120e3; // a run recording itself slightly before its tick still belongs to it
const TZ_DEFAULT = 'Asia/Shanghai'; // cron is rendered in CST for this fleet

// Sections whose fix is not shipped yet. Same discipline as check_line_endpoints'
// KNOWN_GAPS: only "verified missing + reason written down in the repo", it still
// prints every line, it just does not set the exit code. Delete the entry the day
// the fix lands — that is what turns the section red again.
const KNOWN_OPEN = {
  kpi_slots: 'W1-1b 未上产（重启清单 B1 未执行）；目标 ≥3 个数字',
  provenance: 'W1-1 未上产（报告 resources 仍为空）',
};

// ── cron (enough for `m h * * dow` shapes, evaluated in the fleet's tz) ──────
function parseField(spec, lo, hi) {
  const out = new Set();
  for (const part of String(spec).split(',')) {
    const [range, stepRaw] = part.split('/');
    const step = stepRaw ? Number(stepRaw) : 1;
    if (!step || step < 1) return null;
    let start;
    let end;
    if (range === '*') { start = lo; end = hi; } else if (range.includes('-')) {
      const [a, b] = range.split('-').map(Number);
      start = a; end = b;
    } else { start = Number(range); end = Number(range); }
    if (!Number.isInteger(start) || !Number.isInteger(end)) return null;
    if (start < lo || end > hi || start > end) return null;
    for (let v = start; v <= end; v += step) out.add(v);
  }
  return out.size ? out : null;
}

function parseCron(cron) {
  const parts = String(cron || '').trim().split(/\s+/);
  if (parts.length !== 5) return null;
  const mins = parseField(parts[0], 0, 59);
  const hours = parseField(parts[1], 0, 23);
  const doms = parseField(parts[2], 1, 31);
  const months = parseField(parts[3], 1, 12);
  const dows = parseField(parts[4], 0, 6);
  if (!mins || !hours || !doms || !months || !dows) return null;
  return { mins, hours, doms, months, dows };
}

// Local wall-clock parts for a UTC instant in `tz`.
function localParts(ms, tz) {
  const f = new Intl.DateTimeFormat('en-US', {
    timeZone: tz, hour12: false,
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', weekday: 'short',
  });
  const p = {};
  for (const { type, value } of f.formatToParts(new Date(ms))) p[type] = value;
  const dowMap = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
  return {
    minute: Number(p.minute), hour: Number(p.hour) % 24,
    dom: Number(p.day), month: Number(p.month), dow: dowMap[p.weekday],
  };
}

function cronMatches(c, ms, tz) {
  if (!c) return false;
  const p = localParts(ms, tz);
  const domOk = c.doms.has(p.dom);
  // Standard cron semantics: when BOTH dom and dow are restricted, either may match.
  const dowOk = c.dows.has(p.dow);
  const domRestricted = !(c.doms.size === 31);
  const dowRestricted = !(c.dows.size === 7);
  const dayOk = domRestricted && dowRestricted ? (domOk || dowOk) : (domOk && dowOk);
  return c.mins.has(p.minute) && c.hours.has(p.hour) && c.months.has(p.month) && dayOk;
}

// The most recent scheduled instant at or before `nowMs` (null if none in 8d).
function lastTickMs(cron, nowMs, tz = TZ_DEFAULT) {
  const c = parseCron(cron);
  if (!c) return null;
  const start = Math.floor(nowMs / 60e3) * 60e3;
  for (let i = 0; i <= 8 * 24 * 60; i += 1) {
    const ms = start - i * 60e3;
    if (cronMatches(c, ms, tz)) return ms;
  }
  return null;
}

function nextTickMs(cron, nowMs, tz = TZ_DEFAULT) {
  const c = parseCron(cron);
  if (!c) return null;
  const start = Math.ceil(nowMs / 60e3) * 60e3;
  for (let i = 0; i <= 8 * 24 * 60; i += 1) {
    const ms = start + i * 60e3;
    if (cronMatches(c, ms, tz)) return ms;
  }
  return null;
}

const iso = (v) => (v == null ? '—' : typeof v === 'number' ? new Date(v).toISOString() : String(v));
const short = (v) => (v == null ? '—' : iso(v).replace('T', ' ').replace(/:\d\d\.\d+Z$/, 'Z').replace(/Z$/, 'Z'));

// ── judging: pure functions over already-read rows (so the self-test needs no db) ──

// One scheduled role: did THAT tick run, did a turn row appear, did a report land?
// The distinction that matters (§7.29): a manual/catch-up run also writes
// lastRun, so "lastRun is recent" never proves the scheduled tick ran. Only a
// history entry at/after the tick does.
function judgeRole({ role, memberId, jobId }, ctx) {
  const { nowMs, jobs, turns, reports, tickMs } = ctx;
  const out = [];
  let hit = 0; let warn = 0; let undet = 0;
  const job = jobs.find((j) => j.id === jobId);
  const memberTurns = turns.filter((t) => t.member_id === memberId);
  const memberReports = reports.filter((r) => r.member_id === memberId);

  if (!job) {
    out.push(`  ✗ ${role}: 作业 ${jobId} 不在 jobs.json 里（派发面没有它）`);
    return { lines: out, hit: 1, warn: 0, undet: 0 };
  }
  // Attribution window for one tick: [tick - 2min, tick + MAX_LATE_MS].
  // Measured on 11-13 (real data): 行业's 01:10 tick started at 01:49 (+39min)
  // and 宏观's 01:00 tick at 01:25 — a tick legitimately starts late while it
  // waits behind the cell's serial slot, so "started 39min late" must still be
  // attributed to its own tick. The upper bound is what keeps a catch-up run on
  // a later day OUT: 首席's Friday 01:30 tick has no record, and its
  // 11-15T00:52 run (a cell_restart, not a scheduled fire) would otherwise be
  // read as "Friday ran" — the exact misread §4.2 warns about.
  const windowEnd = tickMs + MAX_LATE_MS;
  const hist = (job.history || []).filter((h) => {
    const t = Date.parse(h.time);
    return t >= tickMs - LOOKBACK_MS && t <= windowEnd;
  });
  const last = hist.length ? hist[hist.length - 1] : null;
  const tooEarly = nowMs < tickMs + GRACE_MIN * 60e3;
  let tickOk = false;

  if (last) {
    const okRun = last.success === true || last.state === 'done';
    if (okRun) {
      tickOk = true;
      out.push(`  ✓ ${role}: ${short(tickMs)} 那轮跑了（${last.state}，${Math.round((last.duration || 0) / 1000)}s）`);
    } else {
      // skipped-by-staleness is a lost round, not a soft signal: the tick's work
      // never happened and nothing will catch it up.
      out.push(`  ✗ ${role}: ${short(tickMs)} 那轮 ${last.state} —— ${String(last.error || '无原文').slice(0, 150)}`);
      hit += 1;
    }
  } else if (tooEarly) {
    out.push(`  · ${role}: ${short(tickMs)} 那轮到点还没过宽限（+${GRACE_MIN}min），不判`);
  } else {
    out.push(`  ✗ ${role}: ${short(tickMs)} 那个排期 tick 在其后 ${Math.round(MAX_LATE_MS / 60e3)} 分钟内没有任何 history 记录（作业 paused=${job.paused}, state=${job.state}, lastRun=${short(job.lastRun)}）`);
    hit += 1;
  }

  // Turn / report only count as evidence of THIS tick when they fall in the
  // same window, and they must not be counted as separate hits after the tick
  // itself already failed — one problem is one hit (a gate that reports the
  // same fault three times gets triaged as three faults, then ignored).
  const inWindow = (ms) => ms >= tickMs - LOOKBACK_MS && ms <= windowEnd;
  const turnsIn = memberTurns.filter((t) => inWindow(Number(t.started_at)));
  const reportsIn = memberReports.filter((r) => inWindow(Number(r.created_at)));

  if (tickOk) {
    let turnOk = false;
    if (turnsIn.length) {
      const t = turnsIn[turnsIn.length - 1];
      const label = `回合 ${t.status}${t.error_kind ? `/${t.error_kind}` : ''}`;
      if (t.status === 'ok') { turnOk = true; out.push(`  ✓ ${role}: ${label}（${short(Number(t.ended_at))}）`); }
      else { out.push(`  ✗ ${role}: ${label} —— ${String(t.error || t.detail || '无原文').slice(0, 150)}`); hit += 1; }
    } else {
      out.push(`  ✗ ${role}: 作业说跑了，回合表这一窗口内一行都没有（派发面与回合面不一致）`);
      hit += 1;
    }
    if (reportsIn.length) {
      const r = reportsIn[reportsIn.length - 1];
      const res = safeArray(r.resources);
      out.push(`  ✓ ${role}: 报告落地（${short(Number(r.created_at))}，resources ${res.length} 条，metrics ${Object.keys(safeObj(r.metrics)).length} 键）`);
    } else if (turnOk) {
      // Only a GOOD turn makes a missing report its own fault; after a failed or
      // absent turn the missing report is the same fault seen twice.
      out.push(`  ✗ ${role}: 回合 ok 但这一窗口内没有报告落地`);
      hit += 1;
    } else {
      out.push(`  · ${role}: 这一窗口内没有报告（回合本身已计入上面那条，不重复计）`);
    }
  } else if (!tooEarly) {
    // Facts only — the tick itself is already the hit. Printing these as ✗
    // would turn one lost tick into three independent alarms.
    out.push(`  · ${role}: 同窗口内回合 ${turnsIn.length} 行、报告 ${reportsIn.length} 份（tick 本身已计入上面那条，不重复计）`);
  }
  void warn; void undet;
  return { lines: out, hit, warn, undet };
}

// Hourly role (常务 `50 * * * *`): one lost fire is a flake; a lane that loses
// a quarter of a day's fires is a lane problem. Judging "2 of the last 4" alone
// would flip red/green every hour, and a flapping gate is read as noise.
function judgeHourly({ role, jobId, recentN = 4, dayH = 24 }, ctx) {
  const out = [];
  let hit = 0; let warn = 0;
  const job = (ctx.jobs || []).find((j) => j.id === jobId);
  if (!job) {
    out.push(`  ✗ ${role}: 作业 ${jobId} 不在 jobs.json 里`);
    return { lines: out, hit: 1, warn: 0, undet: 0 };
  }
  const nowMs = ctx.nowMs ?? Date.now();
  const hist = job.history || [];
  const dayAgo = nowMs - dayH * 3600e3;
  const day = hist.filter((h) => Date.parse(h.time) >= dayAgo);
  const dayLost = day.filter((h) => !(h.success === true || h.state === 'done'));
  const recent = hist.slice(-recentN);
  const burst = recent.filter((h) => !(h.success === true || h.state === 'done'));
  if (!day.length) {
    out.push(`  · ${role}: 近 ${dayH}h 没有 history 可判（判不出，不装绿）`);
    return { lines: out, hit: 0, warn: 0, undet: 1 };
  }
  const ratio = dayLost.length / day.length;
  if (dayLost.length >= 2 && ratio > 0.25) {
    out.push(`  ✗ ${role}: 近 ${dayH}h ${day.length} 轮丢 ${dayLost.length} 轮（${Math.round(ratio * 100)}% > 25%）`);
    for (const h of dayLost.slice(-4)) out.push(`      · ${short(h.time)} ${h.state} — ${String(h.error || '无原文').slice(0, 120)}`);
    hit += 1;
  } else if (burst.length >= 2) {
    out.push(`  ⚠ ${role}: 最近 ${recent.length} 轮丢 ${burst.length} 轮（突发，未达全天 25% 门槛）`);
    for (const h of burst) out.push(`      · ${short(h.time)} ${h.state} — ${String(h.error || '无原文').slice(0, 120)}`);
    warn += 1;
  } else {
    out.push(`  ✓ ${role}: 近 ${dayH}h ${day.length} 轮丢 ${dayLost.length} 轮（最近 ${recent.length} 轮丢 ${burst.length}）`);
  }
  out.push(`  · ${role}: missed=${job.missed ?? 0} state=${job.state} nextRun=${short(job.nextRun)}`);
  return { lines: out, hit, warn, undet: 0 };
}


// Slot coverage: the card shows a number only when the slot is declared.
function judgeSlots(members, ctx) {
  const out = [];
  let hit = 0;
  const deputy = members.find((m) => /常务/.test(m.title || ''));
  if (!deputy) {
    out.push('  ✗ 常务岗不在成员表里');
    return { lines: out, hit: 1, warn: 0, undet: 0 };
  }
  const slots = safeArray(deputy.kpi_slots);
  const names = slots.map((s) => (typeof s === 'string' ? s : s && s.key) || '?');
  const known = KNOWN_OPEN.kpi_slots;
  if (slots.length >= 3) {
    out.push(`  ✓ 常务卡槽 ${slots.length} 个：${names.join(' / ')}`);
  } else {
    out.push(`  ${known ? '⚠' : '✗'} 常务卡槽 ${slots.length} 个：${names.join(' / ') || '（无）'}${known ? ` —— 已知未交付：${known}` : ''}`);
    if (!known) hit += 1;
  }
  void ctx;
  return { lines: out, hit, warn: known ? 1 : 0, undet: 0 };
}

// Provenance: a report without `resources` cannot be checked by anyone later.
function judgeProvenance(reports) {
  const out = [];
  const cutoff = Date.now() - 7 * 24 * 3600e3;
  void cutoff;
  if (!reports.length) {
    out.push('  · 溯源覆盖：7 天内没有报告，判不出');
    return { lines: out, hit: 0, warn: 0, undet: 1 };
  }
  const withRes = reports.filter((r) => safeArray(r.resources).length > 0).length;
  const pct = Math.round((withRes / reports.length) * 100);
  const known = KNOWN_OPEN.provenance;
  if (pct >= 80) out.push(`  ✓ 溯源覆盖 ${pct}%（${withRes}/${reports.length}）`);
  else {
    out.push(`  ${known ? '⚠' : '✗'} 溯源覆盖 ${pct}%（${withRes}/${reports.length}）${known ? ` —— 已知未交付：${known}` : ''}`);
    return { lines: out, hit: known ? 0 : 1, warn: known ? 1 : 0, undet: 0 };
  }
  return { lines: out, hit: 0, warn: 0, undet: 0 };
}

function safeArray(v) {
  if (Array.isArray(v)) return v;
  if (typeof v === 'string') { try { const x = JSON.parse(v); return Array.isArray(x) ? x : []; } catch { return []; } }
  return [];
}
function safeObj(v) {
  if (v && typeof v === 'object') return v;
  if (typeof v === 'string') { try { const x = JSON.parse(v); return x && typeof x === 'object' ? x : {}; } catch { return {}; } }
  return {};
}

// ── reading (pod only) ──────────────────────────────────────────────────────
function readWorld(root, fleetRe) {
  const Database = require('/app/node_modules/better-sqlite3');
  const cellsDir = path.join(root, 'cells');
  const found = { fleet: null, cellDir: null, members: [], turns: [], reports: [], jobs: [], scanned: 0 };
  let entries = [];
  try { entries = fs.readdirSync(cellsDir); } catch { return null; }
  for (const dir of entries) {
    const dbFile = path.join(cellsDir, dir, 'data', 'data', 'fleets.db');
    if (!fs.existsSync(dbFile)) continue;
    let db;
    try { db = new Database(dbFile, { readonly: true }); } catch { continue; }
    try {
      const fleets = db.prepare('SELECT id, name, state FROM fleets').all();
      found.scanned += 1;
      const hit = fleets.find((f) => fleetRe.test(f.name || ''));
      if (!hit) continue;
      found.fleet = hit;
      found.cellDir = path.join(cellsDir, dir);
      found.members = db.prepare('SELECT id, title, target_kind, target_id, kpi_slots, cadence FROM fleet_members WHERE fleet_id = ? ORDER BY sort_key').all(hit.id);
      // 7 days is enough for every section (tick rows + provenance share).
      const since = Date.now() - 8 * 24 * 3600e3;
      found.turns = db.prepare('SELECT member_id, status, error_kind, error, detail, started_at, ended_at FROM member_turn_events WHERE fleet_id = ? AND started_at >= ? ORDER BY started_at').all(hit.id, since);
      found.reports = db.prepare('SELECT member_id, metrics, resources, summary, source, created_at FROM member_reports WHERE fleet_id = ? AND created_at >= ? ORDER BY created_at').all(hit.id, since);
    } finally { try { db.close(); } catch {} }
    if (found.fleet) break;
  }
  if (!found.fleet) return null;
  const jobsFile = path.join(found.cellDir, 'data', 'cron-store', 'jobs.json');
  try { found.jobs = JSON.parse(fs.readFileSync(jobsFile, 'utf8')); } catch { found.jobs = []; }
  return found;
}


// A member's target_id is a catalog id (`persona:user.deputy-4iuzp0`) while the
// job stores a preset name (`user-deputy-4iuzp0`): the same thing spelled with a
// dot vs a dash. Trying only the raw form silently skipped 常务 entirely — no
// line, no error — which is the failure mode this whole script exists to avoid.
function presetCandidates(targetId) {
  const raw = String(targetId || '').split(':').pop();
  if (!raw) return [];
  return [...new Set([raw, raw.replace(/\./g, '-'), raw.replace(/-/g, '.')])];
}
function findJobForMember(member, jobs) {
  const cands = presetCandidates(member.target_id);
  const matches = jobs.filter((j) => cands.includes(String(j.preset || '')));
  return matches.find((j) => !j.paused) || matches[0] || null;
}

function roleBindings(members, jobs) {
  // A role is (member, job) where the job's preset is the member's persona.
  // Matching by preset rather than by title keeps this working after renames.
  const roles = [
    { role: '首席分析师', re: /chief/i },
    { role: '宏观研究员', re: /macro/i },
    { role: '行业研究员', re: /sector/i },
  ];
  const out = [];
  for (const r of roles) {
    const m = members.find((x) => r.re.test(String(x.target_id || '')));
    if (!m) continue;
    const job = findJobForMember(m, jobs);
    // No job for a member that HAS a cadence is a real gap (the schedule exists
    // in the roster but nothing dispatches it); no cadence at all is not armed
    // yet and is reported as a fact elsewhere.
    if (job) out.push({ role: r.role, memberId: m.id, jobId: job.id, cron: job.cron });
    else out.push({ role: r.role, memberId: m.id, jobId: null, cron: null });
  }
  return out;
}

function scan({ root = '/data', nowMs = Date.now(), fleetRe = /投研/ } = {}) {
  const world = readWorld(root, fleetRe);
  if (!world) {
    return { lines: ['  ✗ 判不出：在 ' + root + '/cells 下找不到名称匹配 ' + String(fleetRe) + ' 的舰队'], hit: 0, warn: 0, undet: 1, world: null };
  }
  const lines = [];
  let hit = 0; let warn = 0; let undet = 0;
  lines.push(`  舰队：${world.fleet.name}（${world.fleet.id}，${String(world.fleet.state)}）· 成员 ${world.members.length} · 作业 ${world.jobs.length} · 扫描 cell ${world.scanned} 个`);

  const roles = roleBindings(world.members, world.jobs);
  if (!roles.length) {
    lines.push('  ✗ 判不出：三个研究岗的成员与作业对不上（preset 名不匹配）');
    undet += 1;
  }
  for (const r of roles) {
    if (!r.jobId) {
      lines.push(`  ✗ ${r.role}: 成员在册但没有任何作业在派发它（名册与派发面不一致）`);
      hit += 1;
      continue;
    }
    const tickMs = lastTickMs(r.cron, nowMs);
    if (!tickMs) { lines.push(`  · ${r.role}: cron "${r.cron}" 解析不出，跳过`); undet += 1; continue; }
    const res = judgeRole(r, { nowMs, jobs: world.jobs, turns: world.turns, reports: world.reports, tickMs });
    lines.push(...res.lines);
    hit += res.hit; warn += res.warn; undet += res.undet;
  }

  const deputyMember = world.members.find((m) => /常务/.test(String(m.title || '')));
  if (deputyMember) {
    const job = findJobForMember(deputyMember, world.jobs);
    if (job) {
      const res = judgeHourly({ role: '常务岗', jobId: job.id }, { jobs: world.jobs, nowMs });
      lines.push(...res.lines);
      hit += res.hit; warn += res.warn; undet += res.undet;
    } else {
      lines.push('  ✗ 常务岗: 成员在册但没有任何作业在派发它（名册与派发面不一致）');
      hit += 1;
    }
  }

  // Members with no cadence are not "failing" — they are not armed. Say so
  // instead of letting them vanish from the report (风控官 waits on D1).
  const unarmed = world.members.filter((m) => {
    let c = null; try { c = m.cadence ? JSON.parse(m.cadence) : null; } catch {}
    return !c || !c.cron;
  });
  for (const m of unarmed) {
    lines.push(`  · 未武装：${m.title}（无 cadence，不派发；${/风控/.test(String(m.title)) ? '等 D1 裁决' : '待配置'}）`);
  }

  const slotRes = judgeSlots(world.members, { nowMs });
  lines.push(...slotRes.lines);
  hit += slotRes.hit; warn += slotRes.warn; undet += slotRes.undet;

  const provRes = judgeProvenance(world.reports);
  lines.push(...provRes.lines);
  hit += provRes.hit; warn += provRes.warn; undet += provRes.undet;

  lines.push('  · 结算：首个出厂日 11-20 之前，settlements=0 是正确读数，不判');
  return { lines, hit, warn, undet, world };
}

// ── self-test (offline; no db, no cluster) ──────────────────────────────────
function selfTest() {
  const fails = [];
  let total = 0; // counted, never written down: a hardcoded count drifts the first time one is added
  const arm = (name, cond, detail) => {
    total += 1;
    if (!cond) fails.push(`${name}${detail ? ` — ${detail}` : ''}`);
  };
  // Past the grace window (tick+60min). Arms that must show "the tick did not
  // run" have to sit OUTSIDE grace or they measure the grace branch instead.
  const NOW = Date.parse('2026-11-16T03:00:00Z'); // 11:00 CST, well after all three ticks
  const TICK = lastTickMs('30 9 * * 1-5', NOW);
  arm('cron 解析：周一 09:30 CST = 01:30Z', TICK === Date.parse('2026-11-16T01:30:00Z'), String(TICK && new Date(TICK).toISOString()));
  arm('cron 解析：下一个 tick 是周二', nextTickMs('30 9 * * 1-5', NOW) === Date.parse('2026-11-17T01:30:00Z'), String(new Date(nextTickMs('30 9 * * 1-5', NOW)).toISOString()));
  arm('cron 解析：周六不排期', lastTickMs('30 9 * * 1-5', Date.parse('2026-11-14T01:45:00Z')) === Date.parse('2026-11-13T01:30:00Z'));
  arm('cron 解析：小时级 50 * * * *', lastTickMs('50 * * * *', NOW) === Date.parse('2026-11-16T02:50:00Z'), String(new Date(lastTickMs('50 * * * *', NOW)).toISOString()));

  const member = { id: 'm1', title: '首席分析师', target_kind: 'persona', target_id: 'persona:invest-chief', kpi_slots: '[]' };
  const job = (over = {}) => ({ id: 'j1', preset: 'invest-chief', paused: false, state: 'done', history: [], ...over });
  const base = { nowMs: NOW, turns: [], reports: [], tickMs: TICK };
  const okTurn = (at = '2026-11-16T01:31:00Z') => ({ member_id: 'm1', status: 'ok', started_at: Date.parse(at), ended_at: Date.parse(at) + 9 * 60e3 });
  const okReport = (at = '2026-11-16T01:40:00Z') => ({ member_id: 'm1', created_at: Date.parse(at), resources: '[]', metrics: '{}' });
  const okHist = (at = '2026-11-16T01:31:00Z') => ({ time: at, state: 'done', success: true, duration: 540e3 });

  // 1. the tick ran, turn ok, report landed ⇒ green
  let r = judgeRole({ role: 'R', memberId: 'm1', jobId: 'j1' }, {
    ...base, jobs: [job({ history: [okHist()] })], turns: [okTurn()], reports: [okReport()],
  });
  arm('1 全绿不命中', r.hit === 0, JSON.stringify(r.lines));

  // 2. no history at all past the tick ⇒ 缺轮
  r = judgeRole({ role: 'R', memberId: 'm1', jobId: 'j1' }, { ...base, jobs: [job({ lastRun: '2026-11-15T00:52:00Z' })] });
  arm('2 无 history ⇒ 命中', r.hit === 1, JSON.stringify(r.lines));

  // 3. same, but the tick is still inside grace ⇒ not judged
  r = judgeRole({ role: 'R', memberId: 'm1', jobId: 'j1' }, { ...base, nowMs: TICK + 5 * 60e3, jobs: [job()] });
  arm('3 宽限内不判', r.hit === 0 && r.lines.some((l) => /不判/.test(l)), JSON.stringify(r.lines));

  // 4. a manual/catch-up run before the tick must not be read as "the tick ran"
  r = judgeRole({ role: 'R', memberId: 'm1', jobId: 'j1' }, {
    ...base, jobs: [job({ lastRun: '2026-11-16T00:52:00Z', history: [okHist('2026-11-16T00:52:00Z')] })],
  });
  arm('4 排期前的手工轮不算这一轮', r.hit === 1, JSON.stringify(r.lines));

  // 5. REAL SHAPE (首席 11-13): the catch-up two days later must not be read as
  //    "the Friday tick ran". MAX_LATE is what keeps it out.
  r = judgeRole({ role: 'R', memberId: 'm1', jobId: 'j1' }, {
    ...base,
    tickMs: Date.parse('2026-11-13T01:30:00Z'),
    nowMs: Date.parse('2026-11-16T03:00:00Z'),
    jobs: [job({ history: [okHist('2026-11-15T00:52:00Z')] })],
    turns: [{ member_id: 'm1', status: 'interrupted', error_kind: 'cell_restart', started_at: Date.parse('2026-11-15T00:52:00Z'), ended_at: Date.parse('2026-11-15T00:53:00Z') }],
  });
  arm('5 隔两天的补跑不算周五那一轮', r.hit === 1 && /没有任何 history 记录/.test(r.lines[0]), JSON.stringify(r.lines));

  // 6. REAL SHAPE (行业 11-13): a +39min late start IS this tick.
  r = judgeRole({ role: 'R', memberId: 'm1', jobId: 'j1' }, {
    ...base,
    tickMs: Date.parse('2026-11-16T01:10:00Z'),
    jobs: [job({ history: [okHist('2026-11-16T01:49:00Z')] })],
    turns: [okTurn('2026-11-16T01:49:00Z')],
    reports: [okReport('2026-11-16T01:47:00Z')],
  });
  arm('6 晚 39 分钟起步仍属本轮', r.hit === 0, JSON.stringify(r.lines));

  // 7. skipped for queue staleness is a lost round, not a soft signal
  r = judgeRole({ role: 'R', memberId: 'm1', jobId: 'j1' }, {
    ...base, jobs: [job({ history: [{ time: '2026-11-16T01:30:30Z', state: 'skipped', success: false, error: 'queue staleness' }] })],
  });
  arm('7 skipped ⇒ 命中', r.hit === 1 && r.lines.some((l) => /skipped/.test(l)), JSON.stringify(r.lines));

  // 8. job ran but the turn table has no row ⇒ the two faces disagree
  r = judgeRole({ role: 'R', memberId: 'm1', jobId: 'j1' }, { ...base, jobs: [job({ history: [okHist()] })] });
  arm('8 作业跑了但无回合行 ⇒ 命中', r.hit === 1 && /回合表/.test(r.lines.join('\n')), JSON.stringify(r.lines));

  // 9. turn ok without a report ⇒ 命中 ("turn ok" ≠ "report landed")
  r = judgeRole({ role: 'R', memberId: 'm1', jobId: 'j1' }, { ...base, jobs: [job({ history: [okHist()] })], turns: [okTurn()] });
  arm('9 回合 ok 但无报告 ⇒ 命中', r.hit === 1 && /没有报告落地/.test(r.lines.join('\n')), JSON.stringify(r.lines));

  // 10. timeout is an error_kind, not a status (status set is ok|failed|interrupted|skipped)
  r = judgeRole({ role: 'R', memberId: 'm1', jobId: 'j1' }, {
    ...base,
    jobs: [job({ history: [okHist()] })],
    turns: [{ member_id: 'm1', status: 'failed', error_kind: 'timeout', error: 'budget soft stop (576s of 720s)', started_at: Date.parse('2026-11-16T01:31:00Z'), ended_at: Date.parse('2026-11-16T01:41:00Z') }],
  });
  arm('10 failed/timeout 带原文 ⇒ 命中', r.hit === 1 && /576s of 720s/.test(r.lines.join('\n')), JSON.stringify(r.lines));

  // 11. one problem is one hit: a lost tick with empty turn/report tables must
  //     not read as three independent alarms.
  r = judgeRole({ role: 'R', memberId: 'm1', jobId: 'j1' }, { ...base, jobs: [job()] });
  arm('11 一次缺轮只算一次命中', r.hit === 1, JSON.stringify(r.lines));

  // 12. hourly lane losing 2 of 6 fires (33% > 25%) ⇒ 命中
  const hourly = (hist) => judgeHourly({ role: 'H', jobId: 'j2' }, { jobs: [job({ id: 'j2', history: hist })], nowMs: NOW });
  const fire = (at, ok = true, extra = {}) => ({ time: at, state: ok ? 'done' : 'skipped', success: ok, ...extra });
  r = hourly([
    fire('2026-11-16T00:50:00Z'), fire('2026-11-16T01:31:00Z', false, { error: 'queue staleness: waited 10min' }),
    fire('2026-11-16T01:50:00Z', false, { state: 'failed', error: 'budget soft stop (576s of 720s)' }),
    fire('2026-11-16T02:10:00Z'), fire('2026-11-16T02:30:00Z'), fire('2026-11-16T02:50:00Z'),
  ]);
  arm('12 小时级丢 2/6（33%）⇒ 命中', r.hit === 1, JSON.stringify(r.lines));

  // 13. a single burst inside an otherwise healthy day ⇒ ⚠ only, so the gate
  //     does not flap red/green every hour.
  r = hourly([
    fire('2026-11-15T04:50:00Z'), fire('2026-11-15T08:50:00Z'), fire('2026-11-15T12:50:00Z'),
    fire('2026-11-15T16:50:00Z'), fire('2026-11-15T20:50:00Z'), fire('2026-11-15T21:50:00Z'),
    fire('2026-11-15T22:50:00Z'), fire('2026-11-15T23:50:00Z'),
    fire('2026-11-16T00:50:00Z'), fire('2026-11-16T01:31:00Z', false, { error: 'queue staleness' }),
    fire('2026-11-16T01:50:00Z', false, { state: 'failed', error: 'budget soft stop' }),
    fire('2026-11-16T02:50:00Z'),
  ]);
  arm('13 全天 2/12（17%）但最近 4 轮丢 2 ⇒ 只 ⚠', r.hit === 0 && r.warn === 1, JSON.stringify(r.lines));

  // 14. slots: 0 declared ⇒ ⚠ under KNOWN_OPEN, ✗ once the entry is removed
  const deputy = { ...member, title: '常务岗', kpi_slots: '[]' };
  r = judgeSlots([deputy], {});
  arm('14 卡槽 0 个 ⇒ 已知未交付报 ⚠', r.hit === 0 && r.lines[0].startsWith('  ⚠'), JSON.stringify(r.lines));
  const saved = KNOWN_OPEN.kpi_slots;
  delete KNOWN_OPEN.kpi_slots;
  r = judgeSlots([deputy], {});
  arm('15 摘掉已知条目即转 ✗', r.hit === 1, JSON.stringify(r.lines));
  KNOWN_OPEN.kpi_slots = saved;

  // 16. provenance: empty resources ⇒ ⚠ now (known-open), green at 80%
  r = judgeProvenance([{ member_id: 'm1', created_at: NOW, resources: '[]' }, { member_id: 'm2', created_at: NOW, resources: '[{"u":1}]' }]);
  arm('16 溯源 50% ⇒ 已知未交付报 ⚠', r.hit === 0 && r.warn === 1, JSON.stringify(r.lines));
  r = judgeProvenance([
    { member_id: 'm1', created_at: NOW, resources: '[{"u":1}]' }, { member_id: 'm2', created_at: NOW, resources: '[]' },
    { member_id: 'm3', created_at: NOW, resources: '[{"u":2}]' }, { member_id: 'm4', created_at: NOW, resources: '[{"u":3}]' },
    { member_id: 'm5', created_at: NOW, resources: '[{"u":4}]' },
  ]);
  arm('17 溯源 80% ⇒ 绿', r.hit === 0 && r.warn === 0, JSON.stringify(r.lines));

  // 18. role binding: a paused duplicate must not shadow the live job
  const roles = roleBindings([member], [
    job({ id: 'job_a', preset: 'invest-chief', paused: true }),
    job({ id: 'job_b', preset: 'invest-chief', paused: false }),
  ]);
  arm('18 绑活作业而非暂停的重复件', roles.length === 1 && roles[0].jobId === 'job_b', JSON.stringify(roles));

  // 19. a job that is not in jobs.json at all is a hit, not a silent skip
  r = judgeRole({ role: 'R', memberId: 'm1', jobId: 'nope' }, { ...base, jobs: [] });
  arm('19 作业不存在 ⇒ 命中', r.hit === 1, JSON.stringify(r.lines));

  console.log(`自证：${total - fails.length}/${total} 通过`);
  for (const f of fails) console.log('  ✗ ' + f);
  return fails.length ? 1 : 0;
}

// ── entry ───────────────────────────────────────────────────────────────────
function main(argv) {
  const mode = argv[0] || '--scan';
  if (mode === '--self-test') return selfTest();
  if (mode !== '--scan') { console.error(`未知模式 ${mode}（--scan | --self-test）`); return 2; }
  const args = argv.slice(1);
  const pick = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
  const root = pick('--root') || process.env.FD_ACC_ROOT || '/data';
  const nowRaw = pick('--now') || process.env.FD_ACC_NOW;
  const nowMs = nowRaw ? Date.parse(nowRaw) : Date.now();
  if (Number.isNaN(nowMs)) { console.error('--now 解析不出'); return 2; }
  const fleetRe = new RegExp(pick('--fleet') || process.env.FD_ACC_FLEET || '投研');
  const res = scan({ root, nowMs, fleetRe });
  console.log(res.lines.join('\n'));
  console.log(`VERDICT hit=${res.hit} warn=${res.warn} undet=${res.undet}`);
  if (res.undet) return 2;
  if (res.hit) return 1;
  return 0;
}

if (require.main === module) process.exit(main(process.argv.slice(2)));

module.exports = { lastTickMs, nextTickMs, parseCron, judgeRole, judgeHourly, judgeSlots, judgeProvenance, roleBindings, scan };
