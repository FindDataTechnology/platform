// Public artifact face (openspec: knowledge-public-artifact-face 1.1).
//
// The contract under test is the anonymous, read-only pair the spec names:
//   GET /public/health              → enabled + published count
//   GET /public/artifacts/<sha256>  → byte-identical bytes for a PUBLISHED sha
//
// The negative case is the one the change exists for: an unpublished sha must
// answer 404 — never a 200 with an empty body — even when its blob is sitting
// on disk (the ACL is the projection list, not the filesystem). Bytes that no
// longer hash to their reference are a 409, never served.
import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import express from "express";
import { publicArtifactRefs, publicArtifactRoots, registerPublicArtifactFace, PUBLIC_ARTIFACT_CACHE } from "./facet-proxy.js";

const sha256 = (buf) => crypto.createHash("sha256").update(buf).digest("hex");

function writeBlob(root, bytes) {
  const sha = sha256(bytes);
  const abs = path.join(root, sha.slice(0, 2), sha);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, bytes);
  return { sha, abs };
}

async function bootFace({ pages, roots, health }) {
  const app = express();
  registerPublicArtifactFace(app, {
    health: health ?? (() => ({ enabled: true, published: pages.length })),
    refs: () => publicArtifactRefs(pages),
    artifactRoots: () => roots,
  });
  const server = app.listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  const base = `http://127.0.0.1:${server.address().port}`;
  return { base, close: () => new Promise((r) => server.close(r)) };
}

test("publicArtifactRefs admits only well-formed sha256 refs from published pages", () => {
  const refs = publicArtifactRefs([
    { id: "a", artifacts: [{ sha256: "a".repeat(64), name: "x.pdf", mime: "application/pdf" }] },
    { id: "b", artifacts: [{ sha256: "a".repeat(64), name: "dup", mime: "text/plain" }] },
    { id: "c", artifacts: [{ sha256: "NOT-A-SHA", name: "bad" }, { name: "no sha" }] },
    { id: "d" },
    null,
  ]);
  assert.deepEqual([...refs.keys()], ["a".repeat(64)], "only the one well-formed sha, first wins");
  assert.equal(refs.get("a".repeat(64)).name, "x.pdf");
});

test("anonymous GET of a published artifact is byte-identical and cacheable", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "public-artifacts-"));
  const bytes = Buffer.from("\x00published-bytes\xff binary payload", "latin1");
  const { sha } = writeBlob(tmp, bytes);
  const face = await bootFace({
    pages: [{ id: "p", artifacts: [{ sha256: sha, name: "资料.png", mime: "image/png" }] }],
    roots: [tmp],
  });
  try {
    const res = await fetch(`${face.base}/public/artifacts/${sha}`);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("cache-control"), PUBLIC_ARTIFACT_CACHE);
    assert.equal(res.headers.get("x-content-type-options"), "nosniff");
    assert.equal(res.headers.get("content-type"), "image/png");
    assert.match(res.headers.get("content-disposition"), /filename\*=UTF-8''%E8%B5%84%E6%96%99\.png/);
    const got = Buffer.from(await res.arrayBuffer());
    assert.equal(sha256(got), sha, "served bytes hash to the reference");
    assert.ok(got.equals(bytes));
  } finally {
    await face.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("unpublished sha is 404 even when its blob exists on disk", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "public-artifacts-"));
  const { sha } = writeBlob(tmp, Buffer.from("never published"));
  const face = await bootFace({ pages: [{ id: "p", artifacts: [] }], roots: [tmp] });
  try {
    const res = await fetch(`${face.base}/public/artifacts/${sha}`);
    assert.equal(res.status, 404, "the projection list is the ACL, not the filesystem");
    const body = await res.json();
    assert.equal(body.error, "Not found");
  } finally {
    await face.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("non-sha path is 404 and never touches the filesystem", async () => {
  const face = await bootFace({ pages: [], roots: ["/nonexistent-root"] });
  try {
    for (const bad of ["..%2F..%2Fetc%2Fpasswd", "abc", "A".repeat(64)]) {
      const res = await fetch(`${face.base}/public/artifacts/${bad}`);
      assert.equal(res.status, 404, `bad id ${bad} must be 404`);
    }
  } finally {
    await face.close();
  }
});

test("a contaminated refs entry cannot turn the path parameter into a traversal", async () => {
  // Defense in depth: publicArtifactRefs already filters, but the route must
  // not trust its caller's map — path.join(root, sha.slice(0,2), sha) with a
  // "../" sha escapes root (sha.slice(0,2) is ".."). The escaping file is
  // planted at exactly what join() computes, so this test only passes while
  // the route refuses non-hex ids BEFORE touching the path.
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "public-artifacts-"));
  const root = path.join(tmp, "a", "blobs");
  fs.mkdirSync(root, { recursive: true });
  fs.writeFileSync(path.join(tmp, "secret.txt"), "must not leak");
  // path.join(tmp/a/blobs, "..", "../secret.txt") === tmp/secret.txt
  assert.equal(path.join(root, "..", "../secret.txt"), path.join(tmp, "secret.txt"));
  const app = express();
  registerPublicArtifactFace(app, {
    health: () => ({ enabled: true, published: 1 }),
    refs: () => new Map([["../secret.txt", { name: "s.txt", mime: "text/plain" }]]),
    artifactRoots: () => [root],
  });
  const server = app.listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  try {
    const res = await fetch(`http://127.0.0.1:${server.address().port}/public/artifacts/..%2Fsecret.txt`);
    assert.equal(res.status, 404, "a non-hex id must be refused before any path is built");
    assert.notEqual(await res.text(), "must not leak");
  } finally {
    await new Promise((r) => server.close(r));
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("published sha whose bytes no longer hash to it is 409, not served", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "public-artifacts-"));
  const { sha, abs } = writeBlob(tmp, Buffer.from("original"));
  fs.writeFileSync(abs, Buffer.from("tampered")); // corruption on disk
  const face = await bootFace({
    pages: [{ id: "p", artifacts: [{ sha256: sha, name: "x.txt", mime: "text/plain" }] }],
    roots: [tmp],
  });
  try {
    const res = await fetch(`${face.base}/public/artifacts/${sha}`);
    assert.equal(res.status, 409);
    assert.equal((await res.json()).error, "artifact_corrupt");
  } finally {
    await face.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("public/health reports enabled and the published count", async () => {
  const face = await bootFace({ pages: [{ id: "a" }, { id: "b" }], roots: [] });
  try {
    const res = await fetch(`${face.base}/public/health`);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("cache-control"), PUBLIC_ARTIFACT_CACHE);
    assert.deepEqual(await res.json(), { ok: true, enabled: true, published: 2 });
  } finally {
    await face.close();
  }
});

test("public/health of a disabled publication reports enabled:false, published:0", async () => {
  const face = await bootFace({ pages: [], roots: [], health: () => ({ enabled: false, published: 0 }) });
  try {
    const res = await fetch(`${face.base}/public/health`);
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { ok: true, enabled: false, published: 0 });
  } finally {
    await face.close();
  }
});

test("publicArtifactRoots is one root per cell directory, files excluded", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cell-roots-"));
  try {
    for (const dir of ["cell-a", "cell-b"]) fs.mkdirSync(path.join(tmp, dir));
    fs.writeFileSync(path.join(tmp, "cells-registry.db"), ""); // a file is not a cell
    assert.deepEqual(publicArtifactRoots(tmp), [
      path.join(tmp, "cell-a", "data", "artifacts"),
      path.join(tmp, "cell-b", "data", "artifacts"),
    ]);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("publicArtifactRoots of an unreadable cell root is empty, not a throw", () => {
  const missing = path.join(os.tmpdir(), `no-such-cell-root-${process.pid}`);
  assert.deepEqual(publicArtifactRoots(missing), []);
});

test("a blob found in the second cell root is still served (multi-cell scan)", async () => {
  const one = fs.mkdtempSync(path.join(os.tmpdir(), "cell-one-"));
  const two = fs.mkdtempSync(path.join(os.tmpdir(), "cell-two-"));
  try {
    const bytes = Buffer.from("published from the second cell");
    const { sha } = writeBlob(two, bytes);
    const face = await bootFace({
      pages: [{ id: "p", artifacts: [{ sha256: sha, name: "x.txt", mime: "text/plain" }] }],
      roots: [one, two],
    });
    try {
      const res = await fetch(`${face.base}/public/artifacts/${sha}`);
      assert.equal(res.status, 200);
      assert.ok(Buffer.from(await res.arrayBuffer()).equals(bytes));
    } finally {
      await face.close();
    }
  } finally {
    fs.rmSync(one, { recursive: true, force: true });
    fs.rmSync(two, { recursive: true, force: true });
  }
});

test("a malformed ref mime is served as opaque bytes, never echoed into the header", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "public-artifacts-"));
  try {
    const bytes = Buffer.from("bytes with a hostile mime");
    const { sha } = writeBlob(tmp, bytes);
    const face = await bootFace({
      pages: [{ id: "p", artifacts: [{ sha256: sha, name: "x.bin", mime: "text/html\r\nSet-Cookie: x=1" }] }],
      roots: [tmp],
    });
    try {
      const res = await fetch(`${face.base}/public/artifacts/${sha}`);
      assert.equal(res.status, 200);
      assert.equal(res.headers.get("content-type"), "application/octet-stream");
      assert.equal(res.headers.get("set-cookie"), null);
    } finally {
      await face.close();
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("an unknown /public path is 404 JSON, never the SPA shell", async () => {
  // The 2.1 negative control fetches a made-up /public path and expects it to
  // FAIL; while the face fell through to the SPA catch-all it answered 200
  // index.html, so that control was green even with the whole face dead
  // (review r5, 2026-12-17). The face now ends its own namespace.
  const app = express();
  registerPublicArtifactFace(app, {
    health: () => ({ enabled: true, published: 0 }),
    refs: () => new Map(),
    artifactRoots: () => [],
  });
  // Stand-in for the gateway's SPA fallback registered AFTER the face.
  app.use((_req, res) => res.status(200).send("<!doctype html>app shell"));
  const server = app.listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  try {
    const res = await fetch(`http://127.0.0.1:${server.address().port}/public/definitely-not-a-route`);
    assert.equal(res.status, 404, "a path the face does not serve must not reach the SPA fallback");
    assert.equal((await res.json()).error, "Not found");
  } finally {
    await new Promise((r) => server.close(r));
  }
});

// The face above is an island: this pin is what makes it reachable in the
// assembled gateway. Both failures it exists for are silent — deleting the
// registration makes every /public/* request fall through to the SPA catch-all
// (index.html, 200), and moving it below that catch-all does the same. Neither
// changes a single island test above.
test("gateway/index.js registers the face before the SPA catch-all", async () => {
  const src = fs.readFileSync(new URL("./index.js", import.meta.url), "utf8");
  const face = src.indexOf("registerPublicArtifactFace(app, {");
  const spa = src.indexOf('res.sendFile(path.join(WEB_DIST, "index.html")');
  assert.ok(face > 0, "registerPublicArtifactFace(app, {...}) is called in gateway/index.js");
  assert.ok(spa > 0, "the SPA catch-all is still where this pin expects it");
  assert.ok(face < spa, "the face must be registered before the SPA fallback or /public/* answers index.html");
  // The call must carry the real wiring: a constant health, an empty ACL or
  // [] roots serves nothing and reds no island test above, yet makes the whole
  // anonymous face inert — the exact failure this change exists to fix.
  const block = src.slice(face, src.indexOf("});", face));
  assert.match(block, /publicationEnabled\(\)/, "health answers from the real publication switch");
  assert.match(block, /published: listPublicProjections\(\)\.length/, "health counts the real projections, not a constant");
  assert.match(block, /publicArtifactRefs\(listPublicProjections\(\)\)/, "the ACL is the projected public pages");
  assert.match(block, /publicArtifactRoots\(DATA_ROOT\)/, "blobs are scanned from the pod's cell roots");
  // Nested under a branch is dead wiring — the call must stay top-level.
  assert.equal(face, src.lastIndexOf("\n", face) + 1, "the call is a top-level statement");
});

test("a filename with RFC 5987 delimiter chars is percent-encoded, not shipped bare", async () => {
  // encodeURIComponent leaves '()* bare; none of them are RFC 5987 attr-chars,
  // and a bare ' breaks the charset'lang' delimiter (the header then mis-parses).
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "public-artifacts-"));
  const bytes = Buffer.from("apostrophe name");
  const { sha } = writeBlob(tmp, bytes);
  const face = await bootFace({
    pages: [{ id: "p", artifacts: [{ sha256: sha, name: "it's (final)*.txt", mime: "text/plain" }] }],
    roots: [tmp],
  });
  try {
    const res = await fetch(`${face.base}/public/artifacts/${sha}`);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("content-disposition"), "inline; filename*=UTF-8''it%27s%20%28final%29%2A.txt");
  } finally {
    await face.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
