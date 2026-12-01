// The archive must be buildable under a small heap (custody-export P1 regression).
//
// 2026-12-01: the jszip version died with "JavaScript heap out of memory" on a
// real cell's chat-only export. A buffered zip can never pass this test, so the
// test is the guard: build ~128 MB of entry data with the heap capped at 128 MB.
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import JSZip from "jszip";

const script = `
import fs from "node:fs";
import { Readable } from "node:stream";
import { StreamingZip } from "./lib/zip-stream.js";
const out = process.argv[1];
const zip = new StreamingZip(out);
// 128 MiB across one entry, produced in 1 MiB chunks.
function* chunks() { const buf = Buffer.alloc(1024 * 1024, 97); for (let i = 0; i < 128; i += 1) yield buf; }
await zip.addFile("big.bin", Readable.from(chunks()));
await zip.addFile("small.txt", Buffer.from("hello"));
await zip.close();
console.log(JSON.stringify({ bytes: fs.statSync(out).size }));
`;

test("a 128 MB entry builds under a 128 MB heap", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zipmem-"));
  const out = path.join(dir, "a.zip");
  const stdout = execFileSync(
    process.execPath,
    ["--max-old-space-size=128", "--input-type=module", "-e", script, out],
    { cwd: path.resolve(import.meta.dirname, ".."), encoding: "utf8", timeout: 120_000 },
  );
  const { bytes } = JSON.parse(stdout.trim());
  assert.ok(bytes > 0);

  const zip = await JSZip.loadAsync(fs.readFileSync(out));
  assert.equal(await zip.file("small.txt").async("string"), "hello");
  const big = await zip.file("big.bin").async("nodebuffer");
  assert.equal(big.length, 128 * 1024 * 1024, "every byte survived the round trip");
});
