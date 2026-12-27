import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { expandDossierTimeline, normalizeDossierSource, parseEventTime } from "./entity-dossier-timeline.js";

const FIXTURE = JSON.parse(
  readFileSync(new URL("../test/fixtures/gov/entity-dossier.json", import.meta.url), "utf8"),
);

test("fixture expands to a chronological timeline with a source on every event and matching count", () => {
  const out = expandDossierTimeline(FIXTURE);
  assert.equal(out.count, 6);
  assert.equal(out.declared_count, 6);
  assert.equal(out.count_matches, true);
  assert.deepEqual(out.entity, { id: "person:sample-researcher-001", name: "示例人物", kind: "person" });

  // Fixture input is intentionally out of order — output must be sorted ascending.
  assert.deepEqual(
    out.events.map((e) => e.id),
    [
      "ev-2020-06-15",
      "ev-2021-09-20",
      "ev-2022-01-10",
      "ev-2023-03-01",
      "ev-2023-03-05",
      "ev-2024-11-03",
    ],
  );
  for (let i = 1; i < out.events.length; i += 1) {
    assert.ok(out.events[i - 1].time_ms <= out.events[i].time_ms);
  }
  for (const event of out.events) {
    assert.ok(event.source, `event ${event.id} must carry a source`);
    assert.ok(event.source.id);
    assert.ok(event.source.label);
    assert.equal(event.source_missing, false);
    assert.ok(event.time);
    assert.equal(typeof event.time_ms, "number");
  }
  // string source normalizes into the same {id, label, url} shape
  const archive = out.events.find((e) => e.id === "ev-2021-09-20");
  assert.deepEqual(archive.source, { id: "src-archive", label: "src-archive", url: null });
});

test("declared count mismatch is surfaced and no event is dropped", () => {
  const out = expandDossierTimeline({
    counts: { events: 5 },
    events: [
      { id: "e1", time: "2020-01-01", title: "A", source: "s1", reading: "A" },
      { id: "e2", time: "2021-01-01", title: "B", source: "s2", reading: "B" },
    ],
  });
  assert.equal(out.count, 2);
  assert.equal(out.raw_count, 2);
  assert.equal(out.declared_count, 5);
  assert.equal(out.count_matches, false);
  assert.deepEqual(
    out.events.map((e) => e.id),
    ["e1", "e2"],
  );

  // No declared count: falls back to the raw record count and reports a match.
  const derived = expandDossierTimeline({ events: [{ id: "e1", time: "2020-01-01", source: "s1" }] });
  assert.equal(derived.declared_count, 1);
  assert.equal(derived.count_matches, true);
});

test("source conflict keeps both records and marks both readings side by side", () => {
  const out = expandDossierTimeline(FIXTURE);
  assert.equal(out.conflicts.length, 1);
  const conflict = out.conflicts[0];
  assert.equal(conflict.status, "conflict");
  assert.equal(conflict.key, "bill-vote-2023");
  assert.deepEqual(conflict.event_ids, ["ev-2023-03-01", "ev-2023-03-05"]);
  assert.equal(conflict.readings.length, 2);

  const byEvent = new Map(conflict.readings.map((r) => [r.event_id, r]));
  assert.equal(byEvent.get("ev-2023-03-01").source.id, "src-wire-a");
  assert.equal(byEvent.get("ev-2023-03-01").reading, "2023年3月1日表决通过");
  assert.equal(byEvent.get("ev-2023-03-05").source.id, "src-wire-b");
  assert.equal(byEvent.get("ev-2023-03-05").reading, "2023年3月5日表决通过");
  assert.notEqual(byEvent.get("ev-2023-03-01").reading, byEvent.get("ev-2023-03-05").reading);

  // Neither conflicting record is silently dropped from the timeline.
  for (const id of conflict.event_ids) {
    const event = out.events.find((e) => e.id === id);
    assert.ok(event, `conflicting event ${id} must stay in the timeline`);
    assert.equal(event.source.id === "src-wire-a" || event.source.id === "src-wire-b", true);
    assert.deepEqual(event.conflict, { id: conflict.id, key: conflict.key, status: "conflict" });
  }
  // Expansion count still accounts for both sides of the conflict.
  assert.equal(out.count, 6);
});

test("agreeing records sharing a conflict key are corroboration, not a conflict", () => {
  const out = expandDossierTimeline({
    counts: { events: 2 },
    events: [
      { id: "a", time: "2023-01-01", title: "同一事件", conflict_key: "k1", source: "s1", reading: "同一天" },
      { id: "b", time: "2023-01-01", title: "同一事件", conflict_key: "k1", source: "s2", reading: "同一天" },
    ],
  });
  assert.equal(out.conflicts.length, 0);
  assert.equal(out.events.length, 2);
  assert.equal(out.events.every((e) => e.conflict === null), true);
});

test("implicit same-title disagreement across sources is flagged; same-source records are not", () => {
  const crossSource = expandDossierTimeline({
    events: [
      { id: "a", time: "2023-01-01", title: "同一事件", source: "s1", reading: "3月1日" },
      { id: "b", time: "2023-01-05", title: "同一事件", source: "s2", reading: "3月5日" },
    ],
  });
  assert.equal(crossSource.conflicts.length, 1);
  assert.equal(crossSource.conflicts[0].readings.length, 2);

  const sameSourceOnly = expandDossierTimeline({
    events: [
      { id: "a", time: "2023-01-01", title: "同一事件", source: "s1", reading: "3月1日" },
      { id: "b", time: "2023-01-05", title: "同一事件", source: "s1", reading: "3月5日" },
    ],
  });
  assert.equal(sameSourceOnly.conflicts.length, 0);
  assert.equal(sameSourceOnly.events.length, 2);
});

test("a record without a source is kept and flagged instead of inventing provenance", () => {
  const out = expandDossierTimeline({
    events: [{ id: "e1", time: "2020-01-01", title: "无来源记录" }],
  });
  assert.equal(out.events.length, 1);
  assert.equal(out.events[0].source, null);
  assert.equal(out.events[0].source_missing, true);
});

test("undated records stay at the end flagged, and equal timestamps keep dossier order", () => {
  const out = expandDossierTimeline({
    events: [
      { id: "same-1", time: "2021-01-01", source: "s1" },
      { id: "later", time: "2022-01-01", source: "s1" },
      { id: "undated", title: "无时间", source: "s1" },
      { id: "same-2", time: "2021-01-01", source: "s1" },
      { id: "invalid", time: "not-a-date", source: "s1" },
    ],
  });
  assert.deepEqual(
    out.events.map((e) => e.id),
    ["same-1", "same-2", "later", "undated", "invalid"],
  );
  assert.equal(out.events[0].undated, false);
  assert.equal(out.events[3].undated, true);
  assert.equal(out.events[3].time_ms, null);
  assert.equal(out.events[4].undated, true);

  const desc = expandDossierTimeline(
    {
      events: [
        { id: "a", time: "2021-01-01", source: "s1" },
        { id: "b", time: "2022-01-01", source: "s1" },
        { id: "c", time: "2020-01-01", source: "s1" },
        { id: "u", source: "s1" },
      ],
    },
    { direction: "desc" },
  );
  assert.deepEqual(
    desc.events.map((e) => e.id),
    ["b", "a", "c", "u"],
  );
});

test("supports nested timeline/data wrappers and alternate count fields", () => {
  const timelineShape = expandDossierTimeline({
    entity: { id: "party:demo", name: "示例政党" },
    timeline: {
      count: 1,
      events: [{ id: "e1", date: "2020-05-01", source: { id: "s1" }, reading: "r1" }],
    },
  });
  assert.equal(timelineShape.count, 1);
  assert.equal(timelineShape.declared_count, 1);
  assert.equal(timelineShape.count_matches, true);
  assert.equal(timelineShape.entity.id, "party:demo");

  const wrapped = expandDossierTimeline({
    data: {
      entity_id: "event:demo",
      entity_name: "示例事件",
      event_count: 2,
      events: [
        { event_id: "x", occurred_at: "2021-01-01T00:00:00Z", source: { name: "来源甲" } },
        { event_id: "y", occurred_at: "2020-01-01T00:00:00Z", source: { name: "来源乙" } },
      ],
    },
  });
  assert.equal(wrapped.entity.id, "event:demo");
  assert.equal(wrapped.entity.name, "示例事件");
  assert.equal(wrapped.declared_count, 2);
  assert.equal(wrapped.count_matches, true);
  assert.deepEqual(
    wrapped.events.map((e) => e.id),
    ["y", "x"],
  );
  assert.deepEqual(wrapped.events[0].source, { id: "来源乙", label: "来源乙", url: null });
});

test("parseEventTime and normalizeDossierSource accept the upstream shapes", () => {
  assert.equal(parseEventTime("2020-01-01"), Date.parse("2020-01-01"));
  assert.equal(parseEventTime("2020-01-01T08:00:00+08:00"), Date.parse("2020-01-01T00:00:00Z"));
  assert.equal(parseEventTime(1577836800), 1577836800000);
  assert.equal(parseEventTime("1577836800"), 1577836800000);
  assert.equal(parseEventTime("not-a-date"), null);
  assert.equal(parseEventTime(""), null);
  assert.equal(parseEventTime(null), null);

  assert.equal(normalizeDossierSource(""), null);
  assert.deepEqual(normalizeDossierSource("新华社"), { id: "新华社", label: "新华社", url: null });
  assert.deepEqual(normalizeDossierSource("https://example.com/a"), {
    id: "https://example.com/a",
    label: "example.com",
    url: "https://example.com/a",
  });
  assert.deepEqual(normalizeDossierSource({ id: "src-1", label: "来源一", url: "https://example.com/1" }), {
    id: "src-1",
    label: "来源一",
    url: "https://example.com/1",
  });
});

test("empty or missing dossier expands to an empty consistent timeline", () => {
  for (const input of [null, undefined, {}, { events: [] }]) {
    const out = expandDossierTimeline(input);
    assert.equal(out.count, 0);
    assert.equal(out.declared_count, 0);
    assert.equal(out.count_matches, true);
    assert.deepEqual(out.events, []);
    assert.deepEqual(out.conflicts, []);
  }
});