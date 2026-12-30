import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { STREAM_DIFF_SCHEMA, diffSourceStream, parseTimeMs } from "./gov-stream-diff.js";

const FIXTURE = JSON.parse(
  readFileSync(new URL("../test/fixtures/gov/stream-diff.json", import.meta.url), "utf8"),
);
const SOURCE = FIXTURE.source;
const START = FIXTURE.snapshots.at_start;
const END = FIXTURE.snapshots.at_end;
const PAGES = FIXTURE.list_since;
const EMPTY_LIST = FIXTURE.empty_list_since;
const clone = (value) => JSON.parse(JSON.stringify(value));

function diff(overrides = {}) {
  return diffSourceStream({
    source: SOURCE,
    from: START,
    to: END,
    list_since: PAGES,
    ...overrides,
  });
}

test("fixture is explicitly a synthetic contract fixture, not a live receipt", () => {
  assert.equal(FIXTURE._fixture?.kind, "synthetic-contract-shape");
  assert.equal(FIXTURE._fixture?.not_a_receipt, true);
  assert.ok(FIXTURE._fixture?.note);
});

test("diff between two watermarks returns new/updated items bounded by the interval", () => {
  const out = diff();
  assert.equal(out.schema, STREAM_DIFF_SCHEMA);
  assert.equal(out.ok, true);
  assert.deepEqual(out.gaps, []);
  assert.equal(out.source, SOURCE);
  assert.equal(out.empty, false);
  assert.equal(out.reason, null);

  assert.equal(out.interval.from, "2026-12-03T00:00:00Z");
  assert.equal(out.interval.to, "2026-12-06T00:00:00Z");
  assert.equal(out.interval.duration_seconds, 3 * 24 * 3600);
  assert.equal(out.watermarks.from.source, SOURCE);
  assert.equal(out.watermarks.from.watermark_published, "2026-12-03T00:00:00Z");
  assert.equal(out.watermarks.from.watermark_item_id, "cn-gov:2026-12-03:doc-0002");
  assert.equal(out.watermarks.to.watermark_published, "2026-12-06T00:00:00Z");
  assert.equal(out.watermarks.to.watermark_item_id, "cn-gov:2026-12-06:doc-0006");
  assert.equal(out.watermarks.to.last_success_at, "2026-12-06T12:16:45Z");

  assert.equal(out.watermark_diff.changed, true);
  assert.equal(out.watermark_diff.time_changed, true);
  assert.equal(out.watermark_diff.item_id_changed, true);
  assert.equal(out.watermark_diff.newest_published_item_id, "cn-gov:2026-12-06:doc-0006");
  assert.equal(out.watermark_diff.end_item_match, true);

  assert.deepEqual(
    out.items.map((item) => [item.id, item.change, item.time]),
    [
      ["cn-gov:2026-12-06:doc-0006", "new", "2026-12-06T00:00:00Z"],
      ["cn-gov:2026-12-01:doc-0001", "updated", "2026-12-05T11:00:00Z"],
      ["cn-gov:2026-12-05:doc-0005", "new", "2026-12-05T09:30:00Z"],
      ["cn-gov:2026-12-04:doc-0004", "new", "2026-12-04T08:00:00Z"],
    ],
  );
  for (const item of out.items) {
    assert.equal(item.source, SOURCE);
    assert.ok(item.id);
    assert.ok(Number.isFinite(item.time_ms));
    const fromMs = Date.parse(out.interval.from);
    const toMs = Date.parse(out.interval.to);
    assert.ok(item.time_ms > fromMs && item.time_ms <= toMs, `${item.id} time must be in (from, to]`);
    if (item.change === "new") assert.equal(item.time, item.published_at);
    if (item.change === "updated") {
      assert.equal(item.time, item.updated_at);
      assert.ok(item.updated_ms > Date.parse(item.published_at));
    }
  }
  assert.equal(out.items.some((item) => item.id === out.watermarks.from.watermark_item_id), false);
  const returnedIds = new Set(out.items.map((item) => item.id));
  for (const staleOrOutOfRange of [
    "cn-gov:2026-12-07:doc-0007",
    "cn-gov:2026-12-03:doc-0002",
    "cn-gov:2026-12-02:doc-0000",
    "cninfo:2026-12-05:doc-9001",
  ]) {
    assert.equal(returnedIds.has(staleOrOutOfRange), false, `${staleOrOutOfRange} must not be returned`);
  }

  assert.equal(out.counts.items, 4);
  assert.equal(out.counts.new, 3);
  assert.equal(out.counts.updated, 1);
  assert.equal(out.counts.scanned, 8);
  assert.equal(out.counts.pages, 2);
  assert.equal(out.counts.excluded_stale, 2);
  assert.equal(out.counts.excluded_after_interval, 1);
  assert.equal(out.counts.excluded_out_of_source, 1);
  assert.equal(out.counts.invalid, 0);
  assert.equal(out.counts.duplicates, 0);
  assert.equal(
    out.counts.scanned,
    out.counts.items +
      out.counts.excluded_stale +
      out.counts.excluded_after_interval +
      out.counts.excluded_out_of_source +
      out.counts.invalid +
      out.counts.duplicates,
  );
  assert.equal(out.listing.pages, 2);
  assert.equal(out.listing.complete, true);
  assert.equal(out.listing.next_cursor, null);
});

test("accepts MCP wrappers, single-row endpoints and alternate listing shapes", () => {
  const baseline = diff();

  const wrapped = diffSourceStream({
    source: SOURCE,
    from: { content: [{ type: "text", text: JSON.stringify(START) }] },
    to: { structuredContent: END },
    list_since: { result: { content: [{ type: "text", text: JSON.stringify(PAGES) }] } },
  });
  assert.equal(wrapped.ok, true);
  assert.deepEqual(wrapped.items, baseline.items);
  assert.deepEqual(wrapped.watermarks, baseline.watermarks);

  const rows = diff({
    from: START.sources[0],
    to: END.sources[0],
  });
  assert.equal(rows.ok, true);
  assert.deepEqual(rows.items, baseline.items);

  const bareEndpoints = diff({
    from: { watermark_published: "2026-12-03T00:00:00Z", watermark_item_id: "cn-gov:2026-12-03:doc-0002" },
    to: { watermark_published: "2026-12-06T00:00:00Z", watermark_item_id: "cn-gov:2026-12-06:doc-0006" },
  });
  assert.equal(bareEndpoints.ok, true);
  assert.deepEqual(bareEndpoints.items, baseline.items);

  const flat = PAGES.flatMap((page) => page.items);
  const singlePage = diff({ list_since: { items: flat, next_cursor: null } });
  assert.equal(singlePage.ok, true);
  assert.equal(singlePage.counts.pages, 1);
  assert.deepEqual(singlePage.items, baseline.items);

  const bareArray = diff({ list_since: flat });
  assert.equal(bareArray.ok, true);
  assert.equal(bareArray.counts.pages, 1);
  assert.deepEqual(bareArray.items, baseline.items);

  const underPages = diff({ list_since: { pages: PAGES } });
  assert.equal(underPages.ok, true);
  assert.deepEqual(underPages.items, baseline.items);

  const underData = diff({ list_since: { data: PAGES[0].items, next_cursor: PAGES[0].next_cursor } });
  assert.equal(underData.ok, false);
  assert.ok(underData.gaps.some((gap) => gap.stage === "listing" && gap.reason === "list_incomplete"));
  assert.equal(underData.listing.complete, false);

  const inferred = diffSourceStream({
    from: START.sources[0],
    to: END.sources[0],
    list_since: PAGES,
  });
  assert.equal(inferred.source, SOURCE);
  assert.equal(inferred.ok, true);
  assert.deepEqual(inferred.items, baseline.items);
});

test("unchanged watermarks return an explicit empty diff carrying both endpoints", () => {
  const out = diff({ from: END, to: END });
  assert.equal(out.ok, true);
  assert.deepEqual(out.gaps, []);
  assert.equal(out.empty, true);
  assert.equal(out.reason, "no_change");
  assert.equal(out.items.length, 0);
  assert.equal(out.watermark_diff.changed, false);
  assert.equal(out.watermark_diff.end_item_match, null);
  assert.deepEqual(out.watermarks.from, out.watermarks.to);
  assert.equal(out.watermarks.from.watermark_published, "2026-12-06T00:00:00Z");
  assert.equal(out.watermarks.from.watermark_item_id, "cn-gov:2026-12-06:doc-0006");
  assert.equal(out.watermarks.to.watermark_published, "2026-12-06T00:00:00Z");
  assert.equal(out.watermarks.to.watermark_item_id, "cn-gov:2026-12-06:doc-0006");
  // stale rows from the listing were counted, never emitted to pad the empty diff
  assert.equal(out.counts.items, 0);
  assert.equal(out.counts.excluded_stale, 6);
  assert.equal(out.counts.excluded_after_interval, 1);
  assert.equal(out.counts.excluded_out_of_source, 1);
  assert.equal(out.counts.scanned, 8);

  const emptyList = diff({ from: END, to: END, list_since: EMPTY_LIST });
  assert.equal(emptyList.ok, true);
  assert.equal(emptyList.empty, true);
  assert.equal(emptyList.reason, "no_change");
  assert.equal(emptyList.items.length, 0);
  assert.equal(emptyList.watermarks.from.watermark_item_id, "cn-gov:2026-12-06:doc-0006");
  assert.equal(emptyList.watermarks.to.watermark_item_id, "cn-gov:2026-12-06:doc-0006");
});

test("changed watermarks with an empty or incomplete listing fail closed", () => {
  const emptyListing = diff({ list_since: EMPTY_LIST });
  assert.equal(emptyListing.ok, false);
  assert.equal(emptyListing.empty, true);
  assert.equal(emptyListing.reason, "no_items_despite_change");
  assert.equal(emptyListing.items.length, 0);
  assert.equal(emptyListing.watermarks.from.watermark_published, "2026-12-03T00:00:00Z");
  assert.equal(emptyListing.watermarks.to.watermark_published, "2026-12-06T00:00:00Z");
  assert.ok(
    emptyListing.gaps.some((gap) => gap.stage === "diff" && gap.reason === "diff_empty_despite_watermark_change"),
  );

  const firstPageOnly = diff({ list_since: [PAGES[0]] });
  assert.equal(firstPageOnly.ok, false);
  assert.equal(firstPageOnly.listing.complete, false);
  assert.equal(firstPageOnly.listing.next_cursor, "cursor-page-2");
  assert.ok(firstPageOnly.gaps.some((gap) => gap.stage === "listing" && gap.reason === "list_incomplete"));

  const hasMore = clone(PAGES);
  hasMore[1].next_cursor = null;
  hasMore[1].has_more = true;
  const more = diff({ list_since: hasMore });
  assert.equal(more.ok, false);
  assert.ok(more.gaps.some((gap) => gap.stage === "listing" && gap.reason === "list_incomplete" && gap.has_more));

  const missing = diff({ list_since: undefined });
  assert.equal(missing.ok, false);
  assert.ok(missing.gaps.some((gap) => gap.stage === "listing" && gap.reason === "listing_missing"));

  const unreadable = diff({ list_since: "not json" });
  assert.equal(unreadable.ok, false);
  assert.ok(unreadable.gaps.some((gap) => gap.stage === "listing" && gap.reason === "listing_unreadable"));
});

test("end watermark must reconcile with the returned items", () => {
  const unknownEnd = clone(END);
  unknownEnd.sources[0].watermark_item_id = "cn-gov:2026-12-06:doc-9999";
  const outUnknown = diff({ to: unknownEnd });
  assert.equal(outUnknown.ok, false);
  assert.equal(outUnknown.watermark_diff.end_item_match, false);
  const gap = outUnknown.gaps.find((item) => item.stage === "diff" && item.reason === "end_watermark_item_mismatch");
  assert.ok(gap);
  assert.equal(gap.expected, "cn-gov:2026-12-06:doc-9999");
  assert.equal(gap.actual, "cn-gov:2026-12-06:doc-0006");

  // end watermark present, but an item published after it is still in the diff
  const earlierEnd = clone(END);
  earlierEnd.sources[0].watermark_item_id = "cn-gov:2026-12-05:doc-0005";
  const outEarlier = diff({ to: earlierEnd });
  assert.equal(outEarlier.ok, false);
  assert.equal(outEarlier.watermark_diff.end_item_match, false);
  assert.ok(
    outEarlier.gaps.some((gap) => gap.stage === "diff" && gap.reason === "end_watermark_item_mismatch"),
  );

  // end watermark points at the old boundary item: it is excluded as stale, so the diff cannot match
  const staleEnd = clone(END);
  staleEnd.sources[0].watermark_item_id = "cn-gov:2026-12-03:doc-0002";
  const outStale = diff({ to: staleEnd });
  assert.equal(outStale.ok, false);
  assert.equal(outStale.items.some((item) => item.id === "cn-gov:2026-12-03:doc-0002"), false);
  assert.ok(
    outStale.gaps.some((gap) => gap.stage === "diff" && gap.reason === "end_watermark_item_mismatch"),
  );
});

test("endpoint validation fails closed without fabricating watermarks", () => {
  const nullWatermark = clone(END);
  nullWatermark.sources[0].watermark_published = null;
  nullWatermark.sources[0].watermark_item_id = null;
  const outNull = diff({ from: nullWatermark });
  assert.equal(outNull.ok, false);
  assert.equal(outNull.watermarks.from.watermark_published, null);
  assert.ok(outNull.gaps.some((gap) => gap.stage === "watermark" && gap.reason === "watermark_missing" && gap.side === "from"));

  const badTime = clone(END);
  badTime.sources[0].watermark_published = "not-a-timestamp";
  const outBadTime = diff({ to: badTime });
  assert.equal(outBadTime.ok, false);
  assert.ok(
    outBadTime.gaps.some(
      (gap) => gap.stage === "watermark" && gap.reason === "watermark_time_invalid" && gap.side === "to",
    ),
  );
  assert.equal(outBadTime.interval.to_ms, null);

  const noItemId = clone(END);
  noItemId.sources[0].watermark_item_id = null;
  const outNoItemId = diff({ to: noItemId });
  assert.equal(outNoItemId.ok, false);
  assert.ok(
    outNoItemId.gaps.some(
      (gap) => gap.stage === "watermark" && gap.reason === "watermark_item_id_missing" && gap.side === "to",
    ),
  );

  const reversed = diff({ from: END, to: START });
  assert.equal(reversed.ok, false);
  assert.ok(reversed.gaps.some((gap) => gap.stage === "interval" && gap.reason === "watermark_regressed"));
  assert.equal(reversed.items.length, 0);
  assert.equal(reversed.counts.excluded_unclassified, 7);
  assert.equal(reversed.counts.excluded_out_of_source, 1);

  const missingSourceRow = diff({ source: "sse-interaction" });
  assert.equal(missingSourceRow.ok, false);
  assert.ok(
    missingSourceRow.gaps.some(
      (gap) => gap.stage === "endpoint" && gap.reason === "endpoint_source_missing" && gap.side === "from",
    ),
  );
  assert.ok(
    missingSourceRow.gaps.some(
      (gap) => gap.stage === "endpoint" && gap.reason === "endpoint_source_missing" && gap.side === "to",
    ),
  );

  const mismatch = diff({ from: START.sources[1] });
  assert.equal(mismatch.ok, false);
  assert.ok(mismatch.gaps.some((gap) => gap.stage === "endpoint" && gap.reason === "endpoint_source_mismatch"));

  const ambiguous = diffSourceStream({ from: START, to: END, list_since: PAGES });
  assert.equal(ambiguous.ok, false);
  assert.ok(ambiguous.gaps.some((gap) => gap.stage === "source" && gap.reason === "source_missing"));
  assert.equal(ambiguous.source, null);

  const missingFrom = diff({ from: undefined });
  assert.equal(missingFrom.ok, false);
  assert.ok(missingFrom.gaps.some((gap) => gap.stage === "endpoint" && gap.reason === "from_missing"));

  const timeOnly = diff({
    to: { watermark_published: "2026-12-06T00:00:00Z", watermark_item_id: "cn-gov:2026-12-06:doc-0006" },
    from: "2026-12-03T00:00:00Z",
  });
  assert.equal(timeOnly.ok, false);
  assert.ok(
    timeOnly.gaps.some(
      (gap) => gap.stage === "watermark" && gap.reason === "watermark_item_id_missing" && gap.side === "from",
    ),
  );
});

test("item validation flags gaps and never silently drops or pads rows", () => {
  const pages = clone(PAGES);
  pages[0].items.push({ source: SOURCE, published_at: "2026-12-05T12:00:00Z" }); // id missing
  pages[0].items.push({ doc_id: "cn-gov:no-source", published_at: "2026-12-05T12:00:00Z" }); // source missing
  pages[0].items.push({ doc_id: "cn-gov:no-time", source: SOURCE }); // time missing
  pages[0].items.push({ doc_id: "cn-gov:bad-time", source: SOURCE, published_at: "yesterday" }); // time invalid
  pages[0].items.push({
    doc_id: "cn-gov:bad-updated",
    source: SOURCE,
    published_at: "2026-12-05T12:00:00Z",
    updated_at: "later",
  });
  pages[0].items.push({ doc_id: "cn-gov:2026-12-05:doc-0005", source: SOURCE, published_at: "2026-12-05T09:30:00Z" }); // duplicate
  pages[0].items.push("not-an-object");
  const out = diff({ list_since: pages });
  const reasons = out.gaps.map((gap) => gap.reason);
  for (const expected of [
    "item_id_missing",
    "item_source_missing",
    "item_time_missing",
    "item_time_invalid",
    "item_updated_at_invalid",
    "duplicate_item",
    "item_invalid_shape",
  ]) {
    assert.ok(reasons.includes(expected), `expected gap ${expected}: ${JSON.stringify(reasons)}`);
  }
  assert.equal(out.ok, false);
  assert.equal(out.counts.invalid, 5);
  assert.equal(out.counts.duplicates, 1);
  assert.equal(out.items.filter((item) => item.id === "cn-gov:2026-12-05:doc-0005").length, 1);
  assert.ok(out.items.some((item) => item.id === "cn-gov:bad-updated" && item.change === "new"));
  assert.ok(reasons.includes("item_updated_at_invalid"));
});

test("updated classification only counts updates inside the interval", () => {
  const before = clone(PAGES);
  const victim = before[1].items.find((item) => item.doc_id === "cn-gov:2026-12-01:doc-0001");
  victim.updated_at = "2026-12-02T00:00:00Z";
  const outBefore = diff({ list_since: before });
  assert.equal(outBefore.items.some((item) => item.id === victim.doc_id), false);
  assert.equal(outBefore.counts.updated, 0);
  assert.equal(outBefore.counts.excluded_stale, 3);

  const after = clone(PAGES);
  const victim2 = after[1].items.find((item) => item.doc_id === "cn-gov:2026-12-01:doc-0001");
  victim2.updated_at = "2026-12-07T00:00:00Z";
  const outAfter = diff({ list_since: after });
  assert.equal(outAfter.items.some((item) => item.id === victim2.doc_id), false);
  assert.equal(outAfter.counts.excluded_stale, 3);
});

test("same-timestamp watermark advance is disambiguated by watermark_item_id", () => {
  const shared = "2026-12-06T00:00:00Z";
  const listing = [
    {
      items: [
        { doc_id: "item-a", source: SOURCE, published_at: shared },
        { doc_id: "item-b", source: SOURCE, published_at: shared },
        { doc_id: "item-c", source: SOURCE, published_at: shared },
      ],
      next_cursor: null,
    },
  ];
  const out = diffSourceStream({
    source: SOURCE,
    from: { watermark_published: shared, watermark_item_id: "item-a" },
    to: { watermark_published: shared, watermark_item_id: "item-b" },
    list_since: listing,
  });
  assert.equal(out.ok, true);
  assert.equal(out.watermark_diff.changed, true);
  assert.equal(out.watermark_diff.time_changed, false);
  assert.equal(out.watermark_diff.item_id_changed, true);
  assert.equal(out.watermark_diff.end_item_match, true);
  assert.deepEqual(out.items.map((item) => item.id).sort(), ["item-b", "item-c"]);
  assert.equal(out.counts.excluded_stale, 1);

  const unchanged = diffSourceStream({
    source: SOURCE,
    from: { watermark_published: shared, watermark_item_id: "item-a" },
    to: { watermark_published: shared, watermark_item_id: "item-a" },
    list_since: listing,
  });
  assert.equal(unchanged.ok, true);
  assert.equal(unchanged.empty, true);
  assert.equal(unchanged.reason, "no_change");
  assert.equal(unchanged.items.length, 0);
  assert.equal(unchanged.counts.excluded_stale, 3);
});

test("parseTimeMs handles ISO strings, epoch seconds/ms and rejects junk", () => {
  assert.equal(parseTimeMs("2026-12-06T00:00:00Z"), Date.parse("2026-12-06T00:00:00Z"));
  assert.equal(parseTimeMs(Date.parse("2026-12-06T00:00:00Z")), Date.parse("2026-12-06T00:00:00Z"));
  assert.equal(parseTimeMs(1_796_515_200), 1_796_515_200_000);
  assert.equal(parseTimeMs("not-a-time"), null);
  assert.equal(parseTimeMs(null), null);
  assert.equal(parseTimeMs(""), null);
});