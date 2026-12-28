import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  REGIME_TIMESERIES_SCHEMA,
  SHARED_TOOL_FACE_SCHEMA,
  normalizeFaceUrl,
  readRegimeTimeseries,
  readSharedToolFaceSession,
  toolBaseName,
  unwrapRegimePayload,
} from "./regime-timeseries.js";

const FIXTURE_DOC = JSON.parse(
  readFileSync(new URL("../test/fixtures/gov/zhengxin-regime-timeseries.json", import.meta.url), "utf8"),
);
const REGIME = FIXTURE_DOC.regime_timeseries;
const SESSION = FIXTURE_DOC.shared_face_session;
const DOMAINS = JSON.parse(readFileSync(new URL("../web/public/domains.json", import.meta.url), "utf8"));
const GOV_FACES = DOMAINS.domains.find((domain) => domain.id === "gov-politics").faces;
const clone = (value) => JSON.parse(JSON.stringify(value));

test("fixture is explicitly a synthetic contract fixture, not a live receipt", () => {
  assert.equal(FIXTURE_DOC._fixture?.kind, "synthetic-contract-shape");
  assert.equal(FIXTURE_DOC._fixture?.not_a_receipt, true);
  assert.ok(FIXTURE_DOC._fixture?.note);
});

test("reads the regime timeseries: country × year v2x_* rows with 口径 and provenance", () => {
  const out = readRegimeTimeseries(REGIME);
  assert.equal(out.schema, REGIME_TIMESERIES_SCHEMA);
  assert.equal(out.ok, true);
  assert.deepEqual(out.gaps, []);
  assert.equal(out.empty, false);
  assert.equal(out.reason, null);

  assert.equal(out.rows.length, 6);
  assert.equal(out.counts.rows, 6);
  assert.equal(out.counts.countries, 1);
  assert.equal(out.counts.indicators, 2);
  assert.equal(out.counts.series, 2);
  assert.equal(out.declared_count, 6);
  assert.equal(out.count_matches, true);

  assert.equal(out.query.country.code, "EXA");
  assert.equal(out.query.country.label, "示例国");
  assert.deepEqual(out.query.years, [2020, 2021, 2022, 2023]);
  assert.deepEqual(out.query.indicators, ["v2x_polyarchy", "v2x_liberal"]);

  for (const row of out.rows) {
    assert.match(row.indicator, /^v2x_/);
    assert.equal(row.country, "EXA");
    assert.ok(Number.isInteger(row.year));
    assert.equal(typeof row.value, "number");
    assert.ok(row.value >= 0 && row.value <= 1);
    assert.ok(row.indicator_note, `row ${row.id} must carry 口径`);
    assert.equal(row.caliber_complete, true);
    assert.equal(row.id, `${row.indicator}:${row.country}:${row.year}`);
    assert.equal(row.provenance.source, "v-dem");
    assert.equal(row.provenance.snapshot_version, "vdem-2026-03");
    assert.equal(row.provenance.as_of, "2026-12-28");
    assert.equal(row.provenance.as_of_valid, true);
    assert.ok(row.provenance.attribution);
    assert.deepEqual(row.provenance.missing, []);
    assert.equal(row.provenance.complete, true);
    assert.equal(row.complete, true);
  }

  assert.equal(out.provenance.present, true);
  assert.equal(out.provenance.complete, true);
  assert.equal(out.provenance.source, "v-dem");

  const polyarchy = out.series.find((s) => s.indicator === "v2x_polyarchy");
  assert.ok(polyarchy);
  assert.equal(polyarchy.point_count, 4);
  assert.deepEqual(polyarchy.years, [2020, 2021, 2022, 2023]);
  assert.deepEqual(
    polyarchy.points.map((p) => p.value),
    [0.35, 0.38, 0.4, 0.42],
  );
  assert.match(polyarchy.indicator_note, /选举民主指数/);
  const liberal = out.series.find((s) => s.indicator === "v2x_liberal");
  assert.deepEqual(liberal.years, [2022, 2023]);
  assert.match(liberal.indicator_note, /自由民主指数/);
  assert.equal(out.series.every((s) => s.complete), true);
});

test("accepts MCP transport wrappers and grouped series shapes", () => {
  const direct = readRegimeTimeseries(REGIME);

  const viaContent = readRegimeTimeseries({ content: [{ type: "text", text: JSON.stringify(REGIME) }] });
  assert.equal(viaContent.ok, true);
  assert.equal(viaContent.rows.length, 6);
  assert.deepEqual(viaContent.series, direct.series);

  const viaStructured = readRegimeTimeseries({ structuredContent: REGIME });
  assert.equal(viaStructured.ok, true);
  assert.equal(viaStructured.rows.length, 6);

  const viaNested = readRegimeTimeseries({ result: { data: REGIME } });
  assert.equal(viaNested.ok, true);
  assert.equal(viaNested.rows.length, 6);

  assert.deepEqual(unwrapRegimePayload({ data: REGIME }).rows?.length, 6);

  // grouped upstream shape: series[].points[] inherits country/indicator/note
  const grouped = {
    query: { country_text_id: "EXA" },
    series: [
      {
        country: "EXA",
        indicator: "v2x_polyarchy",
        indicator_note: "示例口径（grouped）",
        snapshot_version: "vdem-2026-03",
        points: [
          { year: 2022, value: 0.4 },
          { year: 2021, value: 0.38 },
        ],
      },
    ],
    provenance: { source: "v-dem", snapshot_version: "vdem-2026-03" },
  };
  const outGrouped = readRegimeTimeseries(grouped);
  assert.equal(outGrouped.ok, true);
  assert.equal(outGrouped.rows.length, 2);
  assert.equal(outGrouped.shape, "series_grouped");
  assert.deepEqual(outGrouped.series[0].years, [2021, 2022]);
  assert.equal(outGrouped.rows[0].indicator_note, "示例口径（grouped）");
  assert.equal(outGrouped.rows[0].provenance.source, "v-dem");

  // flat rows under `series` are still rows
  const flatSeries = clone(REGIME);
  flatSeries.series = flatSeries.rows;
  delete flatSeries.rows;
  const outFlat = readRegimeTimeseries(flatSeries);
  assert.equal(outFlat.ok, true);
  assert.equal(outFlat.rows.length, 6);
  assert.equal(outFlat.shape, "series");

  const unreadable = readRegimeTimeseries("not json");
  assert.equal(unreadable.ok, false);
  assert.equal(unreadable.empty, true);
  assert.ok(unreadable.gaps.some((gap) => gap.stage === "empty" && gap.reason === "empty_without_reason"));
});

test("missing 口径 fails closed and never fabricates indicator notes", () => {
  const payload = clone(REGIME);
  delete payload.indicator_notes.v2x_liberal;
  const out = readRegimeTimeseries(payload);
  assert.equal(out.ok, false);
  const victim = out.rows.find((row) => row.indicator === "v2x_liberal" && row.year === 2022);
  assert.equal(victim.indicator_note, null);
  assert.equal(victim.caliber_complete, false);
  assert.equal(victim.complete, false);
  assert.ok(
    out.gaps.some(
      (gap) => gap.stage === "caliber" && gap.reason === "indicator_note_missing" && gap.item === victim.id,
    ),
  );
  // rows still present (nothing silently dropped)
  assert.equal(out.rows.length, 6);
  // the other indicator's rows still resolve their note
  assert.equal(
    out.rows.filter((row) => row.indicator === "v2x_polyarchy").every((row) => row.caliber_complete),
    true,
  );
});

test("missing provenance per row fails closed and never invents source/snapshot", () => {
  const payload = clone(REGIME);
  delete payload.provenance;
  const victimRaw = payload.rows[0];
  delete victimRaw.snapshot_version;
  const out = readRegimeTimeseries(payload);
  assert.equal(out.ok, false);
  assert.equal(out.provenance.present, false);
  assert.equal(out.provenance.complete, false);
  const victim = out.rows.find(
    (row) => row.indicator === victimRaw.indicator && row.year === victimRaw.year,
  );
  assert.equal(victim.provenance.complete, false);
  assert.equal(victim.provenance.source, null);
  assert.equal(victim.provenance.snapshot_version, null);
  assert.ok(victim.provenance.missing.includes("source"));
  assert.ok(
    out.gaps.some((gap) => gap.stage === "provenance" && gap.reason === "missing_source" && gap.item === victim.id),
  );
  // other rows still carry the response-level snapshot_version but lack source
  assert.equal(out.rows.filter((row) => row.provenance.complete).length, 0);

  const badDate = clone(REGIME);
  badDate.provenance.as_of = "not-a-date";
  const outBad = readRegimeTimeseries(badDate);
  assert.equal(outBad.ok, false);
  assert.equal(outBad.provenance.as_of_valid, false);
  assert.ok(outBad.gaps.some((gap) => gap.reason === "missing_as_of_unparseable"));
});

test("empty results must carry a reason; with reason they are valid", () => {
  const withReason = readRegimeTimeseries({ rows: [], reason: "country_not_in_snapshot" });
  assert.equal(withReason.ok, true);
  assert.equal(withReason.empty, true);
  assert.equal(withReason.reason, "country_not_in_snapshot");
  assert.equal(withReason.reason_present, true);
  assert.equal(withReason.rows.length, 0);
  assert.equal(withReason.series.length, 0);
  assert.deepEqual(withReason.gaps, []);

  const noReason = readRegimeTimeseries({ rows: [] });
  assert.equal(noReason.ok, false);
  assert.equal(noReason.empty, true);
  assert.equal(noReason.reason, null);
  assert.equal(noReason.reason_present, false);
  assert.ok(noReason.gaps.some((gap) => gap.stage === "empty" && gap.reason === "empty_without_reason"));

  const noReasonSeries = readRegimeTimeseries({ series: [] });
  assert.equal(noReasonSeries.ok, false);
  assert.ok(noReasonSeries.gaps.some((gap) => gap.reason === "empty_without_reason"));

  const withUpstreamGaps = readRegimeTimeseries({
    rows: [],
    reason: "v-dem source not ingested",
    gaps: [{ stage: "source_status", reason: "not_ingested" }],
  });
  assert.equal(withUpstreamGaps.ok, false);
  assert.equal(withUpstreamGaps.empty, true);
  assert.equal(withUpstreamGaps.reason, "v-dem source not ingested");
  assert.ok(withUpstreamGaps.gaps.some((gap) => gap.reason === "not_ingested"));
});

test("rows must be v2x_* with valid country/year/value; duplicates and count mismatch flag", () => {
  const notV2x = clone(REGIME);
  notV2x.rows[0].indicator = "polity2";
  const outNotV2x = readRegimeTimeseries(notV2x);
  assert.equal(outNotV2x.ok, false);
  assert.ok(
    outNotV2x.gaps.some((gap) => gap.stage === "row" && gap.reason === "indicator_not_v2x" && gap.indicator === "polity2"),
  );

  const missingValue = clone(REGIME);
  delete missingValue.rows[0].value;
  const outValue = readRegimeTimeseries(missingValue);
  assert.equal(outValue.ok, false);
  assert.equal(outValue.rows[0].value, null);
  assert.equal(outValue.rows[0].complete, false);
  assert.ok(outValue.gaps.some((gap) => gap.reason === "value_missing"));

  const badYear = clone(REGIME);
  badYear.rows[0].year = "twenty";
  const outYear = readRegimeTimeseries(badYear);
  assert.equal(outYear.ok, false);
  assert.equal(outYear.rows[0].year, null);
  assert.ok(outYear.gaps.some((gap) => gap.reason === "year_invalid"));

  const stringNumber = clone(REGIME);
  stringNumber.rows[0].value = "0.35";
  stringNumber.rows[0].year = "2020";
  const outString = readRegimeTimeseries(stringNumber);
  assert.equal(outString.ok, true);
  assert.equal(outString.rows[0].value, 0.35);
  assert.equal(outString.rows[0].year, 2020);

  const duplicate = clone(REGIME);
  duplicate.rows.push({ country: "EXA", indicator: "v2x_polyarchy", year: 2023, value: 0.42 });
  duplicate.count = 7;
  const outDup = readRegimeTimeseries(duplicate);
  assert.equal(outDup.ok, false);
  assert.ok(outDup.gaps.some((gap) => gap.stage === "row" && gap.reason === "duplicate_row"));
  assert.equal(
    outDup.gaps.some((gap) => gap.stage === "row" && gap.reason === "duplicate_row"),
    true,
  );
  assert.equal(outDup.gaps.some((gap) => gap.reason === "duplicate_row" && gap.item.includes("v2x_polyarchy")), true);

  const countMismatch = clone(REGIME);
  countMismatch.count = 99;
  const outCount = readRegimeTimeseries(countMismatch);
  assert.equal(outCount.ok, false);
  assert.equal(outCount.count_matches, false);
  assert.equal(outCount.declared_count, 99);
  assert.equal(outCount.rows.length, 6);
  assert.ok(outCount.gaps.some((gap) => gap.stage === "count" && gap.reason === "count_mismatch"));

  const missingCountry = {
    rows: [{ indicator: "v2x_polyarchy", year: 2023, value: 0.4 }],
    indicator_notes: { v2x_polyarchy: "示例口径" },
    provenance: { source: "v-dem", snapshot_version: "vdem-2026-03" },
  };
  const outCountry = readRegimeTimeseries(missingCountry);
  assert.equal(outCountry.ok, false);
  assert.ok(outCountry.gaps.some((gap) => gap.reason === "country_missing"));

  // query country is used as the row scope when rows omit country
  const scoped = clone(missingCountry);
  scoped.query = { country_text_id: "EXA" };
  const outScoped = readRegimeTimeseries(scoped);
  assert.equal(outScoped.ok, true);
  assert.equal(outScoped.rows[0].country, "EXA");
});

test("shared tool-face session: stream_health then regime_timeseries on one registered gateway_mcp face", () => {
  const out = readSharedToolFaceSession(SESSION, { registeredFaces: GOV_FACES });
  assert.equal(out.schema, SHARED_TOOL_FACE_SCHEMA);
  assert.equal(out.ok, true);
  assert.deepEqual(out.gaps, []);
  assert.equal(out.session_id, "sess-sample-0001");
  assert.equal(out.same_face, true);
  assert.equal(out.face_kind_ok, true);
  assert.equal(out.face.kind, "gateway_mcp");
  assert.equal(out.face.registered, true);
  assert.equal(out.face.registered_url, "https://mcp.finddatatech.cloud/virtual/zhengxin/");
  assert.match(out.face.registered_verified_at, /^\d{4}-\d{2}-\d{2}$/);
  assert.equal(out.face.gateway_mcp, true);
  assert.equal(out.order_ok, true);
  assert.deepEqual(out.order, ["stream_health", "regime_timeseries"]);
  assert.equal(out.counts.stream_health_calls, 1);
  assert.equal(out.counts.regime_timeseries_calls, 1);
  assert.equal(out.stream_health.ok, true);
  assert.equal(out.stream_health.count, 2);
  assert.equal(out.stream_health.sources[0].source, "cn-gov");
  assert.equal(out.stream_health.sources[1].watermark_published, null);
  assert.equal(out.regime.ok, true);
  assert.equal(out.regime.rows.length, 2);
  assert.equal(out.regime.rows[0].provenance.source, "v-dem");
  assert.equal(out.counts.regime_rows, 2);

  // the registered face is actually present in domains.json faces
  const registered = GOV_FACES.find(
    (face) => face.kind === "gateway_mcp" && normalizeFaceUrl(face.url) === normalizeFaceUrl(SESSION.face.url),
  );
  assert.ok(registered, "fixture face must match a gateway_mcp face in domains.json");
  assert.ok(normalizeFaceUrl(registered.url).includes("/virtual/zhengxin"));
});

test("shared tool-face session fails closed on face mismatch, unregistered face, wrong kind and order", () => {
  const mismatch = clone(SESSION);
  mismatch.calls[1].face.url = "https://mcp.finddatatech.cloud/fd-info/mcp";
  const outMismatch = readSharedToolFaceSession(mismatch, { registeredFaces: GOV_FACES });
  assert.equal(outMismatch.ok, false);
  assert.equal(outMismatch.same_face, false);
  assert.ok(outMismatch.gaps.some((gap) => gap.stage === "face" && gap.reason === "face_mismatch"));

  const unregistered = clone(SESSION);
  const otherUrl = "https://mcp.finddatatech.cloud/virtual/other/";
  unregistered.face.url = otherUrl;
  for (const call of unregistered.calls) call.face.url = otherUrl;
  const outUnregistered = readSharedToolFaceSession(unregistered, { registeredFaces: GOV_FACES });
  assert.equal(outUnregistered.ok, false);
  assert.equal(outUnregistered.face.registered, false);
  assert.ok(outUnregistered.gaps.some((gap) => gap.stage === "face" && gap.reason === "face_not_registered"));

  const wrongKind = clone(SESSION);
  wrongKind.face.kind = "web";
  for (const call of wrongKind.calls) call.face.kind = "web";
  const outWrongKind = readSharedToolFaceSession(wrongKind, { registeredFaces: GOV_FACES });
  assert.equal(outWrongKind.ok, false);
  assert.equal(outWrongKind.face_kind_ok, false);
  assert.ok(outWrongKind.gaps.some((gap) => gap.reason === "face_kind_not_gateway_mcp"));
  assert.ok(outWrongKind.gaps.some((gap) => gap.reason === "face_not_registered"));

  const reversed = clone(SESSION);
  reversed.calls.reverse();
  const outReversed = readSharedToolFaceSession(reversed, { registeredFaces: GOV_FACES });
  assert.equal(outReversed.ok, false);
  assert.equal(outReversed.order_ok, false);
  assert.ok(outReversed.gaps.some((gap) => gap.reason === "call_order_not_stream_first"));

  const noStream = clone(SESSION);
  noStream.calls = noStream.calls.filter((call) => call.tool !== "stream_health");
  const outNoStream = readSharedToolFaceSession(noStream, { registeredFaces: GOV_FACES });
  assert.equal(outNoStream.ok, false);
  assert.ok(outNoStream.gaps.some((gap) => gap.stage === "calls" && gap.reason === "stream_health_missing"));

  const noRegime = clone(SESSION);
  noRegime.calls = noRegime.calls.filter((call) => call.tool !== "regime_timeseries");
  const outNoRegime = readSharedToolFaceSession(noRegime, { registeredFaces: GOV_FACES });
  assert.equal(outNoRegime.ok, false);
  assert.ok(outNoRegime.gaps.some((gap) => gap.stage === "calls" && gap.reason === "regime_timeseries_missing"));

  const emptyHealth = clone(SESSION);
  emptyHealth.calls[0].result = { sources: [] };
  const outEmptyHealth = readSharedToolFaceSession(emptyHealth, { registeredFaces: GOV_FACES });
  assert.equal(outEmptyHealth.ok, false);
  assert.equal(outEmptyHealth.stream_health.empty, true);
  assert.ok(outEmptyHealth.gaps.some((gap) => gap.reason === "empty_without_reason"));

  const badRegime = clone(SESSION);
  delete badRegime.calls[1].result.provenance;
  delete badRegime.calls[1].result.rows[0].snapshot_version;
  delete badRegime.calls[1].result.rows[1].snapshot_version;
  const outBadRegime = readSharedToolFaceSession(badRegime, { registeredFaces: GOV_FACES });
  assert.equal(outBadRegime.ok, false);
  assert.equal(outBadRegime.regime.ok, false);
  assert.ok(outBadRegime.gaps.some((gap) => gap.stage === "provenance" && gap.call === "regime_timeseries"));

  const noRegistration = readSharedToolFaceSession(SESSION);
  assert.equal(noRegistration.ok, true);
  assert.equal(noRegistration.face.registered, null);
});

test("helpers: face URL normalization and tool base names", () => {
  assert.equal(
    normalizeFaceUrl("https://MCP.finddatatech.cloud/virtual/zhengxin/"),
    "https://mcp.finddatatech.cloud/virtual/zhengxin",
  );
  assert.equal(
    normalizeFaceUrl("https://mcp.finddatatech.cloud/virtual/zhengxin"),
    "https://mcp.finddatatech.cloud/virtual/zhengxin",
  );
  assert.equal(normalizeFaceUrl(""), "");
  assert.equal(toolBaseName("virtual/zhengxin:regime_timeseries"), "regime_timeseries");
  assert.equal(toolBaseName("fd-info__stream_health"), "stream_health");
  assert.equal(toolBaseName("STREAM_HEALTH"), "stream_health");
  assert.equal(toolBaseName(""), "");
});