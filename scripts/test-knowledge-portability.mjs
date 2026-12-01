import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { exportBundle, importBundle, tarEncode } from "../knowledge-bundle-io.js";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "knowledge-portability-"));
const bundle = path.join(tmp, "knowledge");
fs.mkdirSync(path.join(bundle, "notes"), { recursive: true });
fs.writeFileSync(path.join(bundle, "index.md"), "# Map\n");
fs.writeFileSync(path.join(bundle, "notes/a.md"), "---\ntype: Note\ntitle: A\ndescription: x\n---\na\n");
fs.writeFileSync(path.join(bundle, "notes/b.md"), "---\ntype: Note\ntitle: B\ndescription: x\n---\nb\n");

test("long CJK paths use a PAX header and round-trip", () => {
  const longRel = "notes/这是一个非常长的中文知识页标题用来超过一百字节的ustar限制并验证扩展头.md";
  fs.writeFileSync(path.join(bundle, longRel), "---\ntype: Note\ntitle: 长\ndescription: x\n---\nlong\n");
  const archive = exportBundle(bundle);
  const dest = path.join(tmp, "pax-dest");
  fs.mkdirSync(dest, { recursive: true });
  const r = importBundle(archive, { bundleDir: dest });
  assert.equal(r.ok, true);
  assert.equal(fs.readFileSync(path.join(dest, longRel), "utf8").includes("long"), true);
  fs.rmSync(path.join(bundle, longRel));
});

test("export is deterministic and round-trips", () => {
  const one = exportBundle(bundle);
  const two = exportBundle(bundle);
  assert.ok(one.equals(two));
  const dest = path.join(tmp, "dest");
  fs.mkdirSync(dest, { recursive: true });
  const report = importBundle(one, { bundleDir: dest });
  assert.equal(report.ok, true);
  assert.deepEqual(report.imported.sort(), ["notes/a", "notes/b"]);
  assert.equal(fs.readFileSync(path.join(dest, "notes/a.md"), "utf8"), fs.readFileSync(path.join(bundle, "notes/a.md"), "utf8"));
});

test("identical re-import is skipped; divergent refuses; overwrite replaces", () => {
  const dest = path.join(tmp, "dest");
  const archive = exportBundle(bundle);
  const first = importBundle(archive, { bundleDir: dest });
  assert.equal(first.skipped.length, 2);

  fs.writeFileSync(path.join(bundle, "notes/a.md"), "---\ntype: Note\ntitle: A2\ndescription: x\n---\nchanged\n");
  const changed = exportBundle(bundle);
  const refused = importBundle(changed, { bundleDir: dest });
  assert.equal(refused.ok, false);
  assert.ok(refused.refused.includes("notes/a"));
  assert.equal(fs.readFileSync(path.join(dest, "notes/a.md"), "utf8").includes("changed"), false);

  const overwritten = importBundle(changed, { bundleDir: dest, mode: "overwrite" });
  assert.equal(overwritten.ok, true);
  assert.ok(overwritten.overwritten.includes("notes/a"));
  assert.equal(fs.readFileSync(path.join(dest, "notes/a.md"), "utf8").includes("changed"), true);
});

test("path traversal and non-markdown entries are refused with no writes", () => {
  const dest = path.join(tmp, "evil-dest");
  fs.mkdirSync(dest, { recursive: true });
  const evil = zlib.gzipSync(tarEncode([{ name: "../outside.md", data: Buffer.from("x") }]));
  const r = importBundle(evil, { bundleDir: dest });
  assert.equal(r.ok, false);
  assert.match(r.reason, /traversal/);
  assert.equal(fs.existsSync(path.join(tmp, "outside.md")), false);

  const notMd = zlib.gzipSync(tarEncode([{ name: "notes/x.txt", data: Buffer.from("x") }]));
  assert.equal(importBundle(notMd, { bundleDir: dest }).ok, false);
});

test("malformed archive is refused", () => {
  const r = importBundle(Buffer.from("not a tar"), { bundleDir: path.join(tmp, "dest") });
  assert.equal(r.ok, false);
  assert.match(r.reason, /invalid archive/);
});

test.after(() => {
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
});
