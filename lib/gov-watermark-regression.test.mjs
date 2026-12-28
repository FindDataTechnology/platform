import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { WATERMARK_REGRESSION_SCHEMA, guardWatermarkRegression } from "./gov-watermark-regression.js";

const FIXTURE = JSON.parse(
  readFileSync(new URL("../test/fixtures/gov/watermark-regression.json", import.meta.url), "utf8"),
);
const SOURCE = FIXTURE.source;
const PREVIOUS = FIXTURE.previous_round;
const PREV_ROW = PREVIOUS.sources.find((row) => row.source === SOURCE);
const T1 = PREV_ROW.watermark_published;
const I1 = PREV_ROW.watermark_item_id;
const GOVCN_PREV = PREVIOUS.sources.find((row) => row.source === "govcn");
const clone = (value) => JSON.parse(JSON.stringify(value));

function guard(overrides = {}, options = {}) {
  return guardWatermarkRegression({ source: SOURCE, previous: PREVIOUS, ...overrides }, options);
}

test("fixture is explicitly a synthetic contract fixture, not a live receipt", () => {
  assert.equal(FIXTURE._fixture?.kind, "synthetic-contract-shape");
  assert.equal(FIXTURE._fixture?.not_a_receipt, true);
  assert.ok(FIXTURE._fixture?.note);
});

test("watermark earlier than previous round is flagged regression with T1/I1 preserved side by side", () => {
  const out = guard({ stream_health: FIXTURE.current_round_time_regressed });
  assert.equal(out.schema, WATERMARK_REGRESSION_SCHEMA);
  assert.equal(out.ok, true);
  assert.deepEqual(out.gaps, []);
  assert.equal(out.source, SOURCE);
  assert.equal(out.classification, "regression");
  assert.equal(out.regression, true);
  assert.equal(out.anomaly_candidate, false);
  assert.equal(out.flagged, true);
  assert.ok(out.reasons.includes("watermark_time_regressed"));

  // Previous watermark (T1/I1) and current reading are kept side by side.
  assert.equal(out.previous.watermark_published, T1);
  assert.equal(out.previous.watermark_item_id, I1);
  assert.equal(out.previous.watermark_published_ms, Date.parse(T1));
  const currentRow = FIXTURE.current_round_time_regressed.sources[0];
  assert.equal(out.current.watermark_published, currentRow.watermark_published);
  assert.equal(out.current.watermark_item_id, currentRow.watermark_item_id);
  assert.ok(out.current.watermark_published_ms < out.previous.watermark_published_ms);

  // The last high watermark stays at T1/I1 — not silently overwritten.
  assert.equal(out.high_watermark.watermark_published, T1);
  assert.equal(out.high_watermark.watermark_item_id, I1);
  assert.equal(out.preserved_previous, true);
  assert.equal(out.high_watermarks[SOURCE].watermark_published, T1);
  assert.equal(out.high_watermarks[SOURCE].watermark_item_id, I1);
  assert.equal(out.high_watermark_snapshot.sources[0].watermark_published, T1);
  assert.equal(out.high_watermark_snapshot.sources[0].watermark_item_id, I1);

  assert.equal(out.counts.sources, 1);
  assert.equal(out.counts.regressions, 1);
  assert.equal(out.regressions.length, 1);
  assert.equal(out.regressions[0].source, SOURCE);
  assert.equal(out.by_source[SOURCE].regression, true);

  // Machine-readable JSON round trip.
  assert.deepEqual(JSON.parse(JSON.stringify(out)), out);
});

test("item id that does not point back to I1 at the same timestamp is flagged regression", () => {
  const out = guard({ stream_health: FIXTURE.current_round_item_unlinked });
  assert.equal(out.ok, true);
  assert.equal(out.classification, "regression");
  assert.equal(out.regression, true);
  assert.ok(out.reasons.includes("watermark_item_unlinked"));
  assert.equal(out.reasons.includes("watermark_time_regressed"), false);
  assert.equal(out.previous.watermark_published, T1);
  assert.equal(out.previous.watermark_item_id, I1);
  assert.equal(out.current.watermark_published, T1);
  assert.notEqual(out.current.watermark_item_id, I1);
  assert.equal(out.high_watermark.watermark_published, T1);
  assert.equal(out.high_watermark.watermark_item_id, I1);
  assert.equal(out.preserved_previous, true);
});

test("explicit chain metadata that does not reference I1 is a regression even with a later timestamp", () => {
  const out = guard({ stream_health: FIXTURE.current_round_chain_break });
  assert.equal(out.ok, true);
  assert.equal(out.regression, true);
  assert.equal(out.classification, "regression");
  assert.ok(out.reasons.includes("watermark_item_unlinked"));
  assert.equal(out.reasons.includes("watermark_time_regressed"), false);
  assert.equal(out.high_watermark.watermark_published, T1);
  assert.equal(out.high_watermark.watermark_item_id, I1);

  // Chain metadata that does reference I1 is a legitimate advance.
  const linked = clone(FIXTURE.current_round_advance.sources[0]);
  linked.previous_watermark_item_id = I1;
  const linkedOut = guard({ stream_health: { sources: [linked] } });
  assert.equal(linkedOut.ok, true);
  assert.equal(linkedOut.regression, false);
  assert.equal(linkedOut.classification, "ok");
  assert.equal(linkedOut.high_watermark.watermark_published, linked.watermark_published);
  assert.equal(linkedOut.high_watermark.watermark_item_id, linked.watermark_item_id);
  assert.equal(linkedOut.preserved_previous, false);

  // Chain list shape works too.
  const chained = clone(FIXTURE.current_round_advance.sources[0]);
  chained.watermark_item_chain = ["cn-gov:2026-12-01:doc-0001", I1];
  const chainedOut = guard({ stream_health: { sources: [chained] } });
  assert.equal(chainedOut.ok, true);
  assert.equal(chainedOut.regression, false);
});

test("normal advance updates the high watermark and does not raise a false regression", () => {
  const out = guard({ stream_health: FIXTURE.current_round_advance });
  assert.equal(out.ok, true);
  assert.equal(out.classification, "ok");
  assert.equal(out.regression, false);
  assert.equal(out.anomaly_candidate, false);
  assert.equal(out.flagged, false);
  assert.deepEqual(out.reasons, []);
  const row = FIXTURE.current_round_advance.sources[0];
  assert.equal(out.previous.watermark_published, T1);
  assert.equal(out.current.watermark_published, row.watermark_published);
  assert.equal(out.high_watermark.watermark_published, row.watermark_published);
  assert.equal(out.high_watermark.watermark_item_id, row.watermark_item_id);
  assert.equal(out.preserved_previous, false);
  assert.equal(out.counts.ok, 1);
  assert.equal(out.counts.regressions, 0);
});

test("null watermark compared with a non-null previous watermark is an anomaly candidate with lag and failures", () => {
  const out = guard({ source: "govcn", stream_health: FIXTURE.current_round_null_govcn });
  assert.equal(out.ok, true);
  assert.equal(out.source, "govcn");
  assert.equal(out.classification, "anomaly_candidate");
  assert.equal(out.anomaly_candidate, true);
  assert.equal(out.regression, false);
  assert.equal(out.flagged, true);
  assert.ok(out.reasons.includes("watermark_missing_after_watermark"));

  // null is kept as null — never coerced to 0 or reported as healthy.
  assert.equal(out.current.watermark_published, null);
  assert.equal(out.current.watermark_published_ms, null);
  assert.notEqual(out.current.watermark_published, 0);
  assert.notEqual(out.classification, "ok");

  // The previous non-null watermark stays side by side and remains the high watermark.
  assert.equal(out.previous.watermark_published, GOVCN_PREV.watermark_published);
  assert.equal(out.previous.watermark_item_id, GOVCN_PREV.watermark_item_id);
  assert.equal(out.high_watermark.watermark_published, GOVCN_PREV.watermark_published);
  assert.equal(out.high_watermark.watermark_item_id, GOVCN_PREV.watermark_item_id);
  assert.equal(out.preserved_previous, true);

  // lag_p95_seconds and consecutive_failures are attached to the anomaly candidate.
  assert.equal(out.lag_p95_seconds, 312802713.0);
  assert.equal(out.consecutive_failures, 2);
  assert.equal(out.by_source.govcn.lag_p95_seconds, 312802713.0);
  assert.equal(out.by_source.govcn.consecutive_failures, 2);
  assert.equal(out.anomaly_candidates.length, 1);
  assert.equal(out.anomaly_candidates[0].source, "govcn");
  assert.equal(out.counts.anomaly_candidates, 1);
  assert.equal(out.counts.regressions, 0);
});

test("null watermark without any previous watermark is still an anomaly candidate, never ok", () => {
  const out = guardWatermarkRegression({
    source: "govcn",
    previous: { sources: [clone(PREV_ROW)] },
    stream_health: FIXTURE.current_round_null_govcn,
  });
  assert.equal(out.ok, true);
  assert.equal(out.classification, "anomaly_candidate");
  assert.equal(out.anomaly_candidate, true);
  assert.equal(out.previous, null);
  assert.equal(out.current.watermark_published, null);
  assert.ok(out.reasons.includes("watermark_missing"));
  assert.equal(out.high_watermark, null);
});

test("malformed / zero watermarks fail closed with gaps and never coerce to 0 or overwrite the high watermark", () => {
  for (const [label, value, reason] of [
    ["unparseable time", "not-a-time", "current_watermark_time_invalid"],
    ["zero time", 0, "current_watermark_time_invalid"],
    ["epoch-zero string", "1970-01-01T00:00:00Z", "current_watermark_time_invalid"],
  ]) {
    const row = clone(FIXTURE.current_round_advance.sources[0]);
    row.watermark_published = value;
    const out = guard({ stream_health: { sources: [row] } });
    assert.equal(out.ok, false, label);
    assert.equal(out.classification, "invalid", label);
    assert.equal(out.anomaly_candidate, true, label);
    assert.equal(out.regression, false, label);
    assert.ok(out.gaps.some((gap) => gap.reason === reason), `${label}: ${JSON.stringify(out.gaps)}`);
    assert.equal(out.current.watermark_published, String(value), label);
    assert.equal(out.high_watermark.watermark_published, T1, label);
    assert.equal(out.high_watermark.watermark_item_id, I1, label);
  }

  const noItem = clone(FIXTURE.current_round_advance.sources[0]);
  noItem.watermark_item_id = null;
  const missingItem = guard({ stream_health: { sources: [noItem] } });
  assert.equal(missingItem.ok, false);
  assert.equal(missingItem.classification, "invalid");
  assert.ok(missingItem.gaps.some((gap) => gap.reason === "current_watermark_item_id_missing"));
  assert.equal(missingItem.high_watermark.watermark_item_id, I1);
});

test("missing or unreadable rounds and unknown sources fail closed", () => {
  let out = guardWatermarkRegression({ source: SOURCE, stream_health: FIXTURE.current_round_advance });
  assert.equal(out.ok, false);
  assert.equal(out.gaps[0].reason, "previous_missing");

  out = guardWatermarkRegression({ source: SOURCE, previous: PREVIOUS });
  assert.equal(out.ok, false);
  assert.equal(out.gaps[0].reason, "current_missing");

  out = guardWatermarkRegression({ source: SOURCE, previous: "{not json", stream_health: FIXTURE.current_round_advance });
  assert.equal(out.ok, false);
  assert.equal(out.gaps[0].reason, "previous_unreadable");

  out = guardWatermarkRegression({
    source: SOURCE,
    previous: PREVIOUS,
    stream_health: "{not json",
  });
  assert.equal(out.ok, false);
  assert.equal(out.gaps[0].reason, "current_unreadable");

  out = guardWatermarkRegression({
    source: SOURCE,
    previous: { unrelated: true },
    stream_health: FIXTURE.current_round_advance,
  });
  assert.equal(out.ok, false);
  assert.equal(out.gaps[0].reason, "previous_invalid");

  out = guardWatermarkRegression({ source: "no-such-source", previous: PREVIOUS, stream_health: FIXTURE.current_round_advance });
  assert.equal(out.ok, false);
  assert.ok(out.gaps.some((gap) => gap.stage === "source" && gap.reason === "source_not_found"));
  assert.equal(out.sources.length, 0);
});

test("multi-source rounds report regressions and anomaly candidates separately and carry forward high watermarks", () => {
  const current = {
    sources: [
      clone(FIXTURE.current_round_time_regressed.sources[0]),
      clone(FIXTURE.current_round_null_govcn.sources[0]),
    ],
  };
  const out = guardWatermarkRegression({ previous: PREVIOUS, current });
  assert.equal(out.ok, true);
  assert.equal(out.source, null);
  assert.equal(out.sources.length, 2);
  assert.deepEqual(Object.keys(out.by_source).sort(), ["cn-gov", "govcn"]);
  assert.equal(out.counts.sources, 2);
  assert.equal(out.counts.regressions, 1);
  assert.equal(out.counts.anomaly_candidates, 1);
  assert.equal(out.counts.flagged, 2);
  assert.equal(out.counts.ok, 0);
  assert.equal(out.regressions[0].source, "cn-gov");
  assert.equal(out.anomaly_candidates[0].source, "govcn");
  assert.equal(out.high_watermarks["cn-gov"].watermark_published, T1);
  assert.equal(out.high_watermarks.govcn.watermark_published, GOVCN_PREV.watermark_published);

  // Feeding high_watermark_snapshot back as `previous` keeps guarding against T1/I1:
  // a reading between the regressed value and T1 is still flagged against the last high watermark.
  const midRound = {
    sources: [
      {
        ...clone(FIXTURE.current_round_advance.sources[0]),
        watermark_published: "2026-12-03T12:00:00Z",
        watermark_item_id: "cn-gov:2026-12-03:doc-0003",
      },
    ],
  };
  const stillRegressed = guardWatermarkRegression({
    source: "cn-gov",
    previous: out.high_watermark_snapshot,
    stream_health: midRound,
  });
  assert.equal(stillRegressed.ok, true);
  assert.equal(stillRegressed.regression, true);
  assert.equal(stillRegressed.previous.watermark_published, T1);
  assert.equal(stillRegressed.previous.watermark_item_id, I1);
  assert.equal(stillRegressed.high_watermark.watermark_published, T1);

  // Once the reading genuinely advances past T1 the guard clears and updates the high watermark.
  const recovered = guardWatermarkRegression({
    source: "cn-gov",
    previous: out.high_watermark_snapshot,
    stream_health: FIXTURE.current_round_advance,
  });
  assert.equal(recovered.ok, true);
  assert.equal(recovered.regression, false);
  assert.equal(recovered.high_watermark.watermark_published, "2026-12-05T00:00:00Z");
  assert.equal(recovered.high_watermark.watermark_item_id, "cn-gov:2026-12-05:doc-0005");
});

test("source missing from the current round is an anomaly candidate with the high watermark kept", () => {
  const out = guardWatermarkRegression({
    previous: PREVIOUS,
    current: { sources: [clone(FIXTURE.current_round_time_regressed.sources[0])] },
  });
  assert.equal(out.ok, true);
  const govcn = out.by_source.govcn;
  assert.equal(govcn.classification, "anomaly_candidate");
  assert.equal(govcn.anomaly_candidate, true);
  assert.ok(govcn.reasons.includes("source_missing_in_current"));
  assert.equal(govcn.current, null);
  assert.equal(govcn.high_watermark.watermark_published, GOVCN_PREV.watermark_published);
  assert.equal(govcn.preserved_previous, true);
});

test("accepts MCP wrappers, JSON strings, arrays and single-row inputs", () => {
  const viaMcp = guard({
    previous: { content: [{ type: "text", text: JSON.stringify(PREVIOUS) }] },
    stream_health: FIXTURE.current_round_time_regressed,
  });
  assert.equal(viaMcp.ok, true);
  assert.equal(viaMcp.regression, true);
  assert.equal(viaMcp.high_watermark.watermark_item_id, I1);

  const viaStructured = guardWatermarkRegression({
    source: SOURCE,
    previous: { structuredContent: PREVIOUS },
    current: { structuredContent: FIXTURE.current_round_advance },
  });
  assert.equal(viaStructured.ok, true);
  assert.equal(viaStructured.regression, false);

  const viaString = guardWatermarkRegression({
    source: SOURCE,
    previous: JSON.stringify(PREVIOUS),
    current: JSON.stringify(FIXTURE.current_round_advance),
  });
  assert.equal(viaString.ok, true);
  assert.equal(viaString.classification, "ok");

  const viaArray = guard({
    previous: PREVIOUS.sources,
    stream_health: FIXTURE.current_round_advance.sources,
  });
  assert.equal(viaArray.ok, true);
  assert.equal(viaArray.regression, false);

  const row = clone(FIXTURE.current_round_advance.sources[0]);
  const viaRow = guardWatermarkRegression(row, { previous: PREVIOUS });
  assert.equal(viaRow.ok, true);
  assert.equal(viaRow.source, SOURCE);
  assert.equal(viaRow.regression, false);
  assert.equal(viaRow.high_watermark.watermark_published, row.watermark_published);
});