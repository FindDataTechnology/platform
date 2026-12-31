import assert from "node:assert/strict";
import { test } from "node:test";
import {
  HttpError,
  isHttpError,
  itemUrl,
  normalizeTablePayload,
  requestJson,
} from "../../src/data-hooks/http";

function fakeFetch(response: { status?: number; body?: string; ok?: boolean }) {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const impl = (async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), init: init ?? {} });
    const status = response.status ?? 200;
    return {
      ok: response.ok ?? (status >= 200 && status < 300),
      status,
      text: async () => response.body ?? "",
    } as unknown as Response;
  }) as typeof fetch;
  return { impl, calls };
}

test("requestJson parses JSON and sends a JSON body", async () => {
  const { impl, calls } = fakeFetch({ body: '{"ok":true}' });
  const result = await requestJson("/api/keys", { method: "POST", body: { name: "k" } }, impl);
  assert.deepEqual(result, { ok: true });
  assert.equal(calls[0]?.init.method, "POST");
  assert.equal(((calls[0]?.init.headers ?? {}) as Record<string, string>)["Content-Type"], "application/json");
  assert.equal(calls[0]?.init.body, '{"name":"k"}');
});

test("requestJson resolves undefined for 204 and keeps plain text as text", async () => {
  const empty = fakeFetch({ status: 204, body: "" });
  assert.equal(await requestJson("/api/keys/1", { method: "DELETE" }, empty.impl), undefined);

  const text = fakeFetch({ body: "not json" });
  assert.equal(await requestJson("/api/ping", {}, text.impl), "not json");
});

test("a non-2xx response becomes an HttpError carrying status, body and message", async () => {
  const { impl } = fakeFetch({ status: 409, body: '{"message":"已存在"}' });
  await assert.rejects(
    () => requestJson("/api/keys", { method: "POST", body: {} }, impl),
    (error: unknown) => {
      assert.ok(isHttpError(error));
      assert.equal((error as HttpError).status, 409);
      assert.deepEqual((error as HttpError).body, { message: "已存在" });
      assert.equal((error as HttpError).message, "已存在");
      return true;
    }
  );
});

test("normalizeTablePayload accepts plain arrays and every documented envelope", () => {
  assert.deepEqual(normalizeTablePayload([1, 2]), { rows: [1, 2], total: 2 });
  assert.deepEqual(normalizeTablePayload({ items: ["a"], total: 42 }), { rows: ["a"], total: 42 });
  assert.deepEqual(normalizeTablePayload({ rows: ["a"], count: 7 }), { rows: ["a"], total: 7 });
  assert.deepEqual(normalizeTablePayload({ data: ["a"], totalCount: 9 }), { rows: ["a"], total: 9 });
  assert.deepEqual(normalizeTablePayload({ list: ["a"] }), { rows: ["a"], total: 1 });
  assert.deepEqual(normalizeTablePayload({ records: ["a"] }), { rows: ["a"], total: 1 });
  assert.deepEqual(normalizeTablePayload(null), { rows: [], total: 0 });
  assert.deepEqual(normalizeTablePayload({ items: "nope" }), { rows: [], total: 0 });
});

test("itemUrl joins without doubling slashes and encodes the id", () => {
  assert.equal(itemUrl("/api/keys/", "a b"), "/api/keys/a%20b");
  assert.equal(itemUrl("/api/keys", "1"), "/api/keys/1");
});

test("HttpError is an Error with a name", () => {
  const error = new HttpError(500, { reason: "db" });
  assert.equal(error.name, "HttpError");
  assert.equal(error.message, "HTTP 500");
  assert.equal(isHttpError(new Error("plain")), false);
});
