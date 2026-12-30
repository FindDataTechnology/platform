// ── Entity dossier timeline expansion (gov-politics us-gov-dossier-timeline) ──
//
// Downstream of us-gov-entity-dossier: takes an entity dossier carrying
// timeline records (event + source + time) and expands it into the complete
// timeline the dossier page renders:
//
//   · events are sorted by parsed time ascending (ties keep dossier order);
//     records whose time cannot be parsed stay in the timeline flagged
//     `undated: true` at the end — nothing is silently dropped
//   · every entry carries its normalized source ({id, label, url}); a record
//     with no source is kept with `source: null` and `source_missing: true`
//     rather than inventing provenance
//   · the expanded count is compared with the dossier's declared count
//     (`count_matches`), so a mismatch is surfaced instead of papered over
//   · records about the same fact whose sources disagree (shared conflict key
//     / claim id, or same title with different readings/times across sources)
//     become a conflict group: all records stay in the timeline and
//     `conflicts[].readings[]` shows each source's own reading side by side

const CONFLICT_KEY_FIELDS = Object.freeze([
  "conflict_key",
  "conflictKey",
  "fact_key",
  "factKey",
  "claim_id",
  "claimId",
  "topic_key",
  "topicKey",
  "event_key",
  "eventKey",
]);

const EVENT_ARRAY_KEYS = Object.freeze(["events", "timeline", "entries", "records"]);

function text(value) {
  if (value === null || value === undefined) return "";
  return typeof value === "string" ? value.trim() : String(value).trim();
}

function normalizeForKey(value) {
  return text(value).replace(/\s+/g, " ").toLowerCase();
}

/** Parse ISO strings, date-only strings, Date objects, epoch ms or epoch seconds → epoch ms. */
export function parseEventTime(value) {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) {
    const t = value.getTime();
    return Number.isFinite(t) ? t : null;
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value)) return null;
    return value < 1e12 ? Math.round(value * 1000) : Math.round(value);
  }
  const raw = String(value).trim();
  if (!raw) return null;
  if (/^\d+(\.\d+)?$/.test(raw)) return parseEventTime(Number(raw));
  const parsed = Date.parse(raw);
  return Number.isFinite(parsed) ? parsed : null;
}

/** Normalize a source reference (string, URL, or object) to {id, label, url} | null. */
export function normalizeDossierSource(value) {
  if (value === null || value === undefined) return null;
  if (typeof value === "string") {
    const raw = value.trim();
    if (!raw) return null;
    if (/^https?:\/\//i.test(raw)) {
      let label = raw;
      try {
        label = new URL(raw).hostname;
      } catch {
        // keep the raw URL as label
      }
      return { id: raw, label, url: raw };
    }
    return { id: raw, label: raw, url: null };
  }
  if (typeof value !== "object") return null;
  const id = text(
    value.id ??
      value.source_id ??
      value.sourceId ??
      value.slug ??
      value.source ??
      value.name ??
      value.label ??
      value.publisher ??
      value.outlet,
  );
  const label = text(value.label ?? value.name ?? value.title ?? value.publisher ?? value.outlet ?? id);
  const url = text(value.url ?? value.link ?? value.href) || null;
  if (!id && !label && !url) return null;
  return { id: id || label || url, label: label || id || url, url };
}

function normalizeSources(obj) {
  const list = [];
  const push = (value) => {
    const source = normalizeDossierSource(value);
    if (source) list.push(source);
  };
  if (obj.source !== undefined && obj.source !== null) push(obj.source);
  if (Array.isArray(obj.sources)) for (const source of obj.sources) push(source);
  if (list.length === 0) {
    if (obj.publisher !== undefined) push(obj.publisher);
    if (list.length === 0 && obj.outlet !== undefined) push(obj.outlet);
    if (list.length === 0 && obj.origin !== undefined) push(obj.origin);
  }
  const seen = new Set();
  const out = [];
  for (const source of list) {
    const key = `${source.id}|${source.url ?? ""}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(source);
  }
  return out;
}

function findEvents(dossier) {
  if (!dossier || typeof dossier !== "object") return { events: null, container: null };
  for (const key of EVENT_ARRAY_KEYS) {
    const value = dossier[key];
    if (Array.isArray(value)) return { events: value, container: dossier };
    if (value && typeof value === "object") {
      for (const innerKey of EVENT_ARRAY_KEYS) {
        if (Array.isArray(value[innerKey])) return { events: value[innerKey], container: dossier };
      }
    }
  }
  for (const key of ["dossier", "data", "result", "structuredContent"]) {
    const nested = dossier[key];
    if (nested && typeof nested === "object") {
      const found = findEvents(nested);
      if (found.events) return found;
    }
  }
  return { events: null, container: dossier };
}

function containersOf(dossier) {
  const out = [];
  const seen = new Set();
  const visit = (value) => {
    if (!value || typeof value !== "object" || seen.has(value)) return;
    seen.add(value);
    out.push(value);
    for (const key of ["dossier", "data", "result", "structuredContent"]) visit(value[key]);
  };
  visit(dossier);
  return out;
}

function readDeclaredCount(dossier) {
  for (const container of containersOf(dossier)) {
    const timeline = container.timeline;
    const candidates = [
      container.event_count,
      container.eventCount,
      container.timeline_count,
      container.timelineCount,
      container.total_events,
      container.totalEvents,
      container.counts?.events,
      container.counts?.timeline,
      timeline && !Array.isArray(timeline) ? timeline.count : undefined,
      timeline && !Array.isArray(timeline) ? timeline.total : undefined,
      timeline && !Array.isArray(timeline) ? timeline.event_count : undefined,
    ];
    for (const candidate of candidates) {
      if (candidate === undefined || candidate === null || candidate === "") continue;
      const n = Number(candidate);
      if (Number.isFinite(n) && n >= 0) return Math.trunc(n);
    }
  }
  return null;
}

function readEntity(dossier, container) {
  const containers = [container, ...containersOf(dossier)];
  const entity = containers.find((c) => c && typeof c === "object" && (c.entity || c.subject))?.entity;
  const subject = containers.find((c) => c && typeof c === "object" && (c.entity || c.subject))?.subject;
  const provider = containers.find((c) => c && typeof c === "object" && (c.entity || c.subject));
  const record = entity ?? subject ?? {};
  const pick = (...values) => values.map(text).find(Boolean) || null;
  return {
    id: pick(
      record.id,
      record.entity_id,
      record.entityId,
      provider?.entity_id,
      provider?.entityId,
      ...containers.map((c) => c?.entity_id ?? c?.entityId),
    ),
    name: pick(
      record.name,
      record.label,
      record.title,
      provider?.entity_name,
      provider?.entityName,
      ...containers.map((c) => c?.entity_name ?? c?.entityName ?? c?.name),
    ),
    kind: pick(
      record.kind,
      record.type,
      provider?.entity_kind,
      provider?.entityKind,
      ...containers.map((c) => c?.entity_kind ?? c?.entityKind),
    ),
  };
}

function eventTitle(obj) {
  return text(obj.title ?? obj.event ?? obj.name ?? obj.label ?? obj.summary ?? obj.description);
}

function eventSummary(obj) {
  return text(obj.summary ?? obj.description ?? obj.detail);
}

function eventReading(obj, timeRaw) {
  const explicit = obj.reading ?? obj.value ?? obj.claim ?? obj.statement ?? obj.position;
  if (explicit !== undefined && explicit !== null && text(explicit) !== "") {
    return typeof explicit === "string" ? explicit.trim() : JSON.stringify(explicit);
  }
  if (timeRaw !== undefined && timeRaw !== null && text(timeRaw) !== "") return text(timeRaw);
  return eventTitle(obj);
}

function conflictKeyOf(obj, title) {
  for (const field of CONFLICT_KEY_FIELDS) {
    const value = text(obj[field]);
    if (value) return { key: `k:${normalizeForKey(value)}`, raw: value, explicit: true };
  }
  const normalizedTitle = normalizeForKey(title);
  if (normalizedTitle) return { key: `t:${normalizedTitle}`, raw: title, explicit: false };
  return null;
}

function conflictSignature(event) {
  return `${normalizeForKey(event.reading)}|${event.time_ms ?? normalizeForKey(event.time)}`;
}

/**
 * Expand an entity dossier into a chronological timeline.
 *
 * @param {object} dossier upstream us-gov-entity-dossier payload (event array under
 *   `events`/`timeline`/`entries`/`records`, or nested under `dossier`/`data`/`result`/`structuredContent`)
 * @param {{direction?: "asc"|"desc"}} [options]
 */
export function expandDossierTimeline(dossier, options = {}) {
  const direction = options.direction === "desc" ? "desc" : "asc";
  const { events: rawEvents, container } = findEvents(dossier);
  const records = Array.isArray(rawEvents) ? rawEvents : [];
  const events = records.map((raw, index) => {
    const obj = raw && typeof raw === "object" ? raw : { title: raw };
    const timeRaw =
      obj.time ?? obj.date ?? obj.at ?? obj.timestamp ?? obj.occurred_at ?? obj.occurredAt ?? obj.when ?? obj.published_at;
    const timeMs = parseEventTime(timeRaw);
    const sources = normalizeSources(obj);
    const source = sources[0] ?? null;
    const title = eventTitle(obj);
    const keyInfo = conflictKeyOf(obj, title);
    return {
      id: text(obj.id ?? obj.event_id ?? obj.eventId ?? obj.key) || `event-${index + 1}`,
      title,
      summary: eventSummary(obj),
      time:
        timeRaw === null || timeRaw === undefined || text(timeRaw) === ""
          ? null
          : timeRaw instanceof Date
            ? timeRaw.toISOString()
            : String(timeRaw),
      time_ms: timeMs,
      undated: timeMs === null,
      reading: eventReading(obj, timeRaw),
      source,
      sources,
      source_missing: source === null,
      conflict: null,
      _index: index,
      _conflictKey: keyInfo?.key ?? null,
      _conflictRaw: keyInfo?.raw ?? null,
      _explicitConflictKey: keyInfo?.explicit ?? false,
    };
  });

  const sorted = events.slice().sort((a, b) => {
    if (a.time_ms === null && b.time_ms === null) return a._index - b._index;
    if (a.time_ms === null) return 1;
    if (b.time_ms === null) return -1;
    const delta = a.time_ms - b.time_ms;
    if (delta !== 0) return direction === "desc" ? -delta : delta;
    return a._index - b._index;
  });

  const grouped = new Map();
  for (const event of sorted) {
    if (!event._conflictKey) continue;
    let group = grouped.get(event._conflictKey);
    if (!group) {
      group = { raw: event._conflictRaw, explicit: event._explicitConflictKey, events: [] };
      grouped.set(event._conflictKey, group);
    }
    group.events.push(event);
  }

  const conflicts = [];
  for (const group of grouped.values()) {
    if (group.events.length < 2) continue;
    const signatures = new Set(group.events.map(conflictSignature));
    if (signatures.size < 2) continue; // sources agree — corroboration, not a conflict
    const distinctSources = new Set(group.events.map((e) => e.source?.id).filter(Boolean));
    // An implicit title match only counts as a source conflict when two sources disagree.
    if (!group.explicit && distinctSources.size < 2) continue;
    const readings = group.events.map((e) => ({
      event_id: e.id,
      source: e.source ? { ...e.source } : null,
      reading: e.reading,
      time: e.time,
      time_ms: e.time_ms,
    }));
    const conflict = {
      id: `conflict-${conflicts.length + 1}`,
      key: group.raw,
      status: "conflict",
      event_ids: group.events.map((e) => e.id),
      readings,
    };
    conflicts.push(conflict);
    for (const event of group.events) {
      event.conflict = { id: conflict.id, key: conflict.key, status: conflict.status };
    }
  }

  const timeline = sorted.map(
    ({ _index, _conflictKey, _conflictRaw, _explicitConflictKey, ...event }) => event,
  );
  const count = timeline.length;
  const declaredCount = readDeclaredCount(dossier) ?? count;
  return {
    entity: readEntity(dossier, container),
    direction,
    count,
    raw_count: records.length,
    declared_count: declaredCount,
    count_matches: count === declaredCount,
    events: timeline,
    conflicts,
  };
}