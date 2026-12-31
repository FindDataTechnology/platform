import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const STAGE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "live-promote-"));
fs.mkdirSync(path.join(tmp, "corpora"));
fs.copyFileSync(path.join(STAGE, "content/active.json"), path.join(tmp, "active.json"));
fs.copyFileSync(path.join(STAGE, "content/recipes.json"), path.join(tmp, "recipes.json"));
const liveFile = JSON.parse(fs.readFileSync(path.join(STAGE, "content/active.json"), "utf8")).live;
const curVer = JSON.parse(fs.readFileSync(path.join(STAGE, "content/corpora", liveFile), "utf8")).version;
fs.copyFileSync(path.join(STAGE, "content/corpora", liveFile), path.join(tmp, "corpora", liveFile));
fs.mkdirSync(path.join(tmp, "cache/tts"), { recursive: true });
fs.writeFileSync(path.join(tmp, "followups.jsonl"), JSON.stringify({ no: 1, text: "你们支持离线吗", user: "probe" }) + "\n");
process.env.LIVE_CONTENT = tmp;
process.env.LIVE_FOLLOWUPS = path.join(tmp, "followups.jsonl");
process.env.LIVE_STAGE_ROOT = STAGE;

const { promote } = await import(pathToFileURL(path.join(STAGE, "promote-followup.mjs")).href);

test("promote-followup bumps minor version, keeps old file and updates active.json", () => {
  const r = promote({ no: 1, id: "offline-support", body: "支持本地优先与自托管部署，离线场景可以先跑本地底座。" });
  assert.equal(r.ok, true, "lint must pass: " + r.lint + " | " + r.pregen);
  const [ma, mi] = curVer.split(".").map(Number);
  assert.equal(r.version, `${ma}.${mi + 1}.0`);
  assert.ok(fs.existsSync(path.join(tmp, "corpora", liveFile)), "old version retained");
  assert.ok(fs.existsSync(path.join(tmp, "corpora", r.file)));
  assert.equal(JSON.parse(fs.readFileSync(path.join(tmp, "active.json"), "utf8")).live, r.file);
});
