// loc is a code-point offset into the original source text and read_document
// uses it to re-read the passage. Multi-newline separators must not shift it,
// and unsupported uploads must be a 415 rather than a NOT NULL crash.
import test from "node:test";
import assert from "node:assert/strict";
import { chunkText } from "../documents-search.js";
import { addDocument, typeForFilename } from "../documents.js";

const paras = Array.from({ length: 10 }, (_, i) => `P${i}-${String(i).repeat(700)}`);

function reRead(src, chunk) {
  return [...src].slice(chunk.loc, chunk.loc + [...chunk.text].length).join("");
}

for (const sep of ["\n\n", "\n\n\n", "\r\n\r\n"]) {
  test(`chunk loc round-trips through ${JSON.stringify(sep)} separators`, () => {
    const src = paras.join(sep);
    const chunks = chunkText(src);
    assert.ok(chunks.length > 1, "long input splits into multiple chunks");
    for (const c of chunks) assert.equal(reRead(src, c), c.text);
  });
}

test("CRLF text splits on blank lines like LF does", () => {
  assert.equal(chunkText(paras.join("\r\n\r\n")).length, chunkText(paras.join("\n\n")).length);
});

test("unknown extension maps to no type", () => {
  assert.equal(typeForFilename("payload.exe"), null);
  assert.equal(typeForFilename("noext"), null);
});

test("addDocument rejects an unsupported type with 415", async () => {
  await assert.rejects(addDocument({ type: "exe", name: "payload.exe" }), (err) => err.status === 415);
});
