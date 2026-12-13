import assert from "node:assert/strict";
import { test } from "node:test";
import {
  appendTableParams,
  decodeFilter,
  encodeFilter,
  mergeSearch,
  parseSearch,
  parseTableParams,
  toIsoOrRaw,
  toSearch,
} from "../../src/data-hooks/query";

test("parseSearch keeps repeated keys and drops empty values", () => {
  const parsed = parseSearch("?status=open&status=closed&q=&page=2");
  assert.deepEqual(parsed.status, ["open", "closed"]);
  assert.equal(parsed.q, undefined);
  assert.equal(parsed.page, "2");
});

test("multi-select round-trips through the URL", () => {
  const pairs = encodeFilter("tag", "multi-select", ["a", "b"]);
  assert.deepEqual(pairs, [
    ["tag", "a"],
    ["tag", "b"],
  ]);
  const decoded = decodeFilter("tag", "multi-select", parseSearch(toSearch(pairs)));
  assert.deepEqual(decoded, ["a", "b"]);
});

test("date range serialises as key.start / key.end ISO instants", () => {
  const pairs = encodeFilter("created", "date-range", {
    start: "2026-12-01T00:00:00.000Z",
    end: "2026-12-10T23:59:59.999Z",
  });
  assert.equal(toSearch(pairs), "created.start=2026-12-01T00%3A00%3A00.000Z&created.end=2026-12-10T23%3A59%3A59.999Z");
  const decoded = decodeFilter("created", "date-range", parseSearch(toSearch(pairs))) as {
    start: string;
    end: string;
  };
  assert.equal(decoded.start, "2026-12-01T00:00:00.000Z");
  assert.equal(decoded.end, "2026-12-10T23:59:59.999Z");
});

test("number range, boolean and text encode and decode", () => {
  assert.equal(toSearch(encodeFilter("score", "number-range", { min: 10, max: null })), "score.min=10");
  assert.deepEqual(decodeFilter("score", "number-range", parseSearch("score.min=10")), {
    min: 10,
    max: null,
  });
  assert.equal(toSearch(encodeFilter("active", "boolean", true)), "active=true");
  assert.equal(decodeFilter("active", "boolean", parseSearch("active=true")), true);
  assert.equal(decodeFilter("active", "boolean", parseSearch("")), undefined);
  assert.equal(toSearch(encodeFilter("q", "text", "hello world")), "q=hello%20world");
});

test("appendTableParams produces the documented wire shape", () => {
  const url = appendTableParams("/api/keys", {
    page: 2,
    pageSize: 20,
    sortKey: "createdAt",
    sortDirection: "desc",
  });
  assert.equal(url, "/api/keys?page=2&pageSize=20&sort=createdAt&dir=desc");
  assert.equal(appendTableParams("/api/keys?x=1", { page: 3 }), "/api/keys?x=1&page=3");
});

test("parseTableParams ignores junk and clamps to valid values", () => {
  assert.deepEqual(parseTableParams("?page=0&pageSize=-1&sort=&dir=sideways"), {
    page: undefined,
    pageSize: undefined,
    sortKey: null,
    sortDirection: null,
  });
  assert.deepEqual(parseTableParams("?page=2&pageSize=20&sort=name&dir=asc"), {
    page: 2,
    pageSize: 20,
    sortKey: "name",
    sortDirection: "asc",
  });
});

test("mergeSearch replaces only owned keys and keeps unrelated params", () => {
  const next = mergeSearch("?tab=all&status=open&created.start=old", ["status", "created"], [
    ["status", "closed"],
  ]);
  assert.equal(next, "?tab=all&status=closed");
});

test("toIsoOrRaw passes invalid input through untouched", () => {
  assert.equal(toIsoOrRaw("not-a-date"), "not-a-date");
  assert.equal(toIsoOrRaw(new Date("2026-01-02T03:04:05.000Z")), "2026-01-02T03:04:05.000Z");
});
