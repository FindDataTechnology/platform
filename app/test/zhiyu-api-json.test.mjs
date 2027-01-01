// zhiyu-api JSON requests: a string body must declare application/json.
//
// The capture Maestro run caught this on device: GET /api/zhiyu/topics worked,
// tap Create failed with "Could not create the topic — try again". fetch sends
// a string body as text/plain, so the server's express.json() left req.body
// undefined and the topic route answered 400 title required. This pins the
// header on every body-carrying call in the shared helper.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "..");
const apiPath = path.join(ROOT, "src", "lib", "zhiyu-api.ts");

test("json() declares content-type: application/json whenever it sends a body", async () => {
  const api = await readFile(apiPath, "utf8");
  assert.match(
    api,
    /init\?\.body !== undefined\s*\?\s*\{\s*\.\.\.init,\s*headers:\s*\{\s*"content-type":\s*"application\/json"\s*\}\s*\}\s*:\s*init/s,
    "body-carrying json() calls must set the JSON content-type",
  );
  assert.match(api, /const res = await http\(path, withHeaders\)/, "json() sends the header-bearing init");
});

test("topic create and capture delivery go through json() rather than raw http()", async () => {
  const api = await readFile(apiPath, "utf8");
  assert.match(api, /export async function createTopic[\s\S]*?await json<[^>]+>\("\/api\/zhiyu\/topics",\s*\{\s*method:\s*"POST"/s);
  assert.match(api, /export async function sendCaptureToVoiceRoom[\s\S]*?return json\(`\/api\/voice\/captures\/\$\{encodeURIComponent\(captureId\)\}\/zhiyu-room`/s);
});