import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { WATERMARK_API_SCHEMA, readSourceWatermark } from "./gov-watermark-api.js";

const FIXTURE = JSON.parse(
  readFileSync(new URL("../test/fixtures/gov/watermark-api.json", import.meta.url), "utf8"),
);
const STREAM_HEALTH = FIXTURE.stream_health;
const SOURCE = FIXTURE.expected_source;
const NEVER_SUCCEEDED = FIXTURE.never_succeeded_source;
const MISSING_WATERMARK = FIXTURE.missing_watermark_source;
const clone = (value) => JSON.parse(JSON.stringify(value));

function read(source, extra = {}, options = {}) {
  return readSourceWatermark({ source, stream_health: STREAM_HEALTH, ...extra }, options);
}

test("fixture is explicitly a synthetic contract fixture, not a live receipt", () => {
  assert.equal(FIXTURE._fixture?.kind, "synthetic-contract-shape");
  assert.equal(FIXTURE._fixture?.not_a_receipt, true);
  assert.ok(FIXTURE._fixture?.note);
});

test("source with a watermark returns value, item id and update time machine-readably", () => {
  const out = read(SOURCE);
  assert.equal(out.schema, WATERMARK_API_SCHEMA);
  assert.equal(out.ok, true);
  assert.deepEqual(out.gaps, []);
  assert.equal(out.source, SOURCE);
  assert.equal(out.state, "watermark");
  assert.equal(out.has_watermark, true);
  assert.equal(out.reason, null);
  assert.equal(out.source_status, "ok");

  assert.equal(out.watermark_published, "2026-12-04T00:00:00Z");
  assert.equal(out.watermark_item_id, "fe660be18facca16f3f5a3c688b4043ad74cba8f");
  assert.equal(out.last_success_at, "2026-12-06T12:16:45Z");
  assert.equal(out.updated_at, "2026-12-06T12:16:45Z");
  assert.equal(out.watermark_updated_at, "2026-12-06T12:16:45Z");
  assert.equal(out.updated_ms, Date.parse("2026-12-06T12:16:45Z"));
  assert.equal(out.lag_p95_seconds, 124219.0);

  assert.equal(out.watermark.published_at, out.watermark_published);
  assert.equal(out.watermark.published_ms, Date.parse("2026-12-04T00:00:00Z"));
  assert.equal(out.watermark.item_id, out.watermark_item_id);
  assert.equal(out.watermark.updated_at, out.updated_at);
  assert.equal(out.watermark.updated_ms, out.updated_ms);
  assert.equal(out.watermark.last_success_at, "2026-12-06T12:16:45Z");
  assert.equal(out.watermark.lag_p95_seconds, 124219.0);

  // Everything is JSON-machine-readable (no Date objects, undefined, NaN).
  const roundTripped = JSON.parse(JSON.stringify(out));
  assert.deepEqual(roundTripped, out);
  assert.equal(Number.isFinite(out.watermark.published_ms), true);
});

test("each source is answered independently from the same snapshot", () => {
  const cninfo = read("cninfo");
  assert.equal(cninfo.ok, true);
  assert.equal(cninfo.state, "watermark");
  assert.equal(cninfo.watermark_item_id, "ffd4d686beba82f65991ca82a1185884d3ee3336");
  assert.equal(cninfo.updated_at, "2026-12-06T12:15:16Z");
  assert.equal(cninfo.watermark_published, "2026-12-04T00:00:00Z");

  const again = readSourceWatermark({ source: SOURCE, stream_health: STREAM_HEALTH });
  assert.equal(again.watermark_item_id, "fe660be18facca16f3f5a3c688b4043ad74cba8f");
});

test("accepts MCP wrappers, JSON strings, arrays and single-row payloads", () => {
  const viaMcp = readSourceWatermark(
    { content: [{ type: "text", text: JSON.stringify(STREAM_HEALTH) }] },
    { source: SOURCE },
  );
  assert.equal(viaMcp.ok, true);
  assert.equal(viaMcp.watermark_item_id, "fe660be18facca16f3f5a3c688b4043ad74cba8f");

  const viaStructured = readSourceWatermark({ structuredContent: STREAM_HEALTH }, { source: SOURCE });
  assert.equal(viaStructured.ok, true);
  assert.equal(viaStructured.watermark_item_id, "fe660be18facca16f3f5a3c688b4043ad74cba8f");

  const viaString = readSourceWatermark(JSON.stringify(STREAM_HEALTH), { source: SOURCE });
  assert.equal(viaString.ok, true);
  assert.equal(viaString.updated_at, "2026-12-06T12:16:45Z");

  const viaArray = readSourceWatermark(STREAM_HEALTH.sources, { source: SOURCE });
  assert.equal(viaArray.ok, true);
  assert.equal(viaArray.watermark_published, "2026-12-04T00:00:00Z");

  const row = clone(STREAM_HEALTH.sources[0]);
  const viaRow = readSourceWatermark(row);
  assert.equal(viaRow.ok, true);
  assert.equal(viaRow.source, SOURCE);
  assert.equal(viaRow.watermark_item_id, row.watermark_item_id);
});

test("source that never succeeded returns explicit no_watermark state, not 0 or {}", () => {
  const out = read(NEVER_SUCCEEDED);
  assert.equal(out.schema, WATERMARK_API_SCHEMA);
  assert.equal(out.ok, true);
  assert.deepEqual(out.gaps, []);
  assert.equal(out.source, NEVER_SUCCEEDED);
  assert.equal(out.state, "no_watermark");
  assert.equal(out.has_watermark, false);
  assert.equal(out.reason, "never_succeeded");
  assert.equal(out.source_status, "error");
  assert.equal(out.watermark, null);
  assert.notEqual(out.watermark, 0);
  assert.equal(typeof out.watermark, "object");
  assert.deepEqual(out.watermark, null);
  assert.equal(out.watermark_published, null);
  assert.equal(out.watermark_item_id, null);
  assert.equal(out.updated_at, null);
  assert.equal(out.updated_ms, null);
  assert.equal(out.last_success_at, null);
  const roundTripped = JSON.parse(JSON.stringify(out));
  assert.equal(roundTripped.state, "no_watermark");
  assert.equal(roundTripped.watermark, null);
});

test("source that succeeded but has no watermark returns no_watermark with last_success_at kept", () => {
  const out = read(MISSING_WATERMARK);
  assert.equal(out.ok, true);
  assert.equal(out.state, "no_watermark");
  assert.equal(out.has_watermark, false);
  assert.equal(out.reason, "watermark_missing");
  assert.equal(out.watermark, null);
  assert.equal(out.watermark_published, null);
  assert.equal(out.watermark_item_id, null);
  assert.equal(out.updated_at, null);
  assert.equal(out.last_success_at, "2026-12-05T21:17:06Z");
  assert.equal(out.lag_p95_seconds, 312802713.0);
});

test("prefers an explicit watermark update time over last_success_at", () => {
  const snapshot = clone(STREAM_HEALTH);
  const row = snapshot.sources.find((item) => item.source === SOURCE);
  row.watermark_updated_at = "2026-12-06T12:30:00Z";
  const out = read(SOURCE, { stream_health: snapshot });
  assert.equal(out.ok, true);
  assert.equal(out.updated_at, "2026-12-06T12:30:00Z");
  assert.equal(out.last_success_at, "2026-12-06T12:16:45Z");
  assert.equal(out.watermark.updated_at, "2026-12-06T12:30:00Z");
});

test("numeric epoch seconds and milliseconds parse into comparable milliseconds", () => {
  const snapshot = clone(STREAM_HEALTH);
  const row = snapshot.sources.find((item) => item.source === SOURCE);
  row.watermark_published = 1796342400; // 2026-12-04T00:00:00Z epoch seconds
  row.last_success_at = 1796559405000; // 2026-12-06T12:16:45Z epoch ms
  const out = read(SOURCE, { stream_health: snapshot });
  assert.equal(out.ok, true);
  assert.equal(out.watermark.published_ms, Date.parse("2026-12-04T00:00:00Z"));
  assert.equal(out.watermark.updated_ms, Date.parse("2026-12-06T12:16:45Z"));
});

test("partial or corrupt watermarks fail closed and never return a partial object", () => {
  // missing item id
  let snapshot = clone(STREAM_HEALTH);
  snapshot.sources.find((item) => item.source === SOURCE).watermark_item_id = null;
  let out = read(SOURCE, { stream_health: snapshot });
  assert.equal(out.ok, false);
  assert.equal(out.state, "invalid");
  assert.equal(out.has_watermark, false);
  assert.equal(out.watermark, null);
  assert.equal(out.gaps[0].reason, "watermark_item_id_missing");

  // invalid watermark time
  snapshot = clone(STREAM_HEALTH);
  snapshot.sources.find((item) => item.source === SOURCE).watermark_published = "not-a-time";
  out = read(SOURCE, { stream_health: snapshot });
  assert.equal(out.ok, false);
  assert.equal(out.state, "invalid");
  assert.equal(out.watermark, null);
  assert.equal(out.gaps[0].reason, "watermark_time_invalid");

  // zero watermark must never be presented as a valid watermark value
  snapshot = clone(STREAM_HEALTH);
  const row = snapshot.sources.find((item) => item.source === SOURCE);
  row.watermark_published = 0;
  out = read(SOURCE, { stream_health: snapshot });
  assert.equal(out.has_watermark, false);
  assert.equal(out.watermark, null);
  assert.equal(out.ok, false);
  assert.equal(out.state, "invalid");
  assert.equal(out.gaps[0].reason, "watermark_time_invalid");

  // missing update time
  snapshot = clone(STREAM_HEALTH);
  snapshot.sources.find((item) => item.source === SOURCE).last_success_at = undefined;
  out = read(SOURCE, { stream_health: snapshot });
  assert.equal(out.ok, false);
  assert.equal(out.state, "invalid");
  assert.equal(out.watermark, null);
  assert.equal(out.gaps[0].reason, "updated_at_missing");

  // invalid update time
  snapshot = clone(STREAM_HEALTH);
  snapshot.sources.find((item) => item.source === SOURCE).last_success_at = "junk";
  out = read(SOURCE, { stream_health: snapshot });
  assert.equal(out.ok, false);
  assert.equal(out.state, "invalid");
  assert.equal(out.watermark, null);
  assert.equal(out.gaps[0].reason, "updated_at_invalid");
});

test("missing query, unknown source and unreadable payload fail closed with explicit gaps", () => {
  let out = readSourceWatermark({ stream_health: STREAM_HEALTH });
  assert.equal(out.ok, false);
  assert.equal(out.state, "error");
  assert.equal(out.gaps[0].reason, "source_missing");

  out = read("does-not-exist");
  assert.equal(out.ok, false);
  assert.equal(out.state, "error");
  assert.equal(out.gaps[0].reason, "source_not_found");
  assert.equal(out.watermark, null);

  out = readSourceWatermark({ source: SOURCE });
  assert.equal(out.ok, false);
  assert.equal(out.state, "error");
  assert.equal(out.gaps[0].reason, "payload_missing");

  out = readSourceWatermark("{not json", { source: SOURCE });
  assert.equal(out.ok, false);
  assert.equal(out.state, "error");
  assert.equal(out.gaps[0].reason, "payload_unreadable");

  out = readSourceWatermark({ source: SOURCE, stream_health: { unrelated: true } });
  assert.equal(out.ok, false);
  assert.equal(out.state, "error");
  assert.equal(out.gaps[0].reason, "payload_invalid");

  // single-row payload for a different source must not be returned under the
  // requested source id
  out = readSourceWatermark({ source: SOURCE, stream_health: clone(STREAM_HEALTH.sources[1]) });
  assert.equal(out.ok, false);
  assert.equal(out.state, "error");
  assert.equal(out.gaps[0].reason, "source_mismatch");
});