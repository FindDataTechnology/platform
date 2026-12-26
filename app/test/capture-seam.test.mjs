// The mobile capture E2E seam (EXPO_PUBLIC_E2E_CAPTURE).
//
// Why the seam exists: the CI emulator boots with -noaudio, so a Maestro flow
// cannot get real microphone input. The seam swaps ONLY the recorder adapter
// for a deterministic cache file; upload, server capture routes, AI minutes,
// the topic picker and room delivery stay production code. These tests pin
// that the seam stays a build-time opt-in and that the control actually wires
// it (a stray default would make production recordings silent).

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "..");
const { e2eCaptureName } = await import(path.join(ROOT, "src", "lib", "e2e-capture-seam.ts"));

test("the capture seam is off unless the build sets it", () => {
  assert.equal(e2eCaptureName({}), null);
  assert.equal(e2eCaptureName({ EXPO_PUBLIC_E2E_CAPTURE: "   " }), null);
});

test("a set fixture name is returned trimmed", () => {
  assert.equal(e2eCaptureName({ EXPO_PUBLIC_E2E_CAPTURE: " maestro-capture.m4a " }), "maestro-capture.m4a");
});

test("the capture entry wires the seam before the real recorder adapter", async () => {
  const entry = await readFile(path.join(ROOT, "src", "components", "CaptureEntry.tsx"), "utf8");
  const seamAt = entry.indexOf("e2eCaptureName()");
  const fixtureAt = entry.indexOf("createE2eCaptureAdapter(fixture)");
  const realAt = entry.indexOf("createExpoRecorderAdapter(");
  assert.ok(seamAt > 0, "CaptureEntry reads the seam");
  assert.ok(fixtureAt > seamAt, "the seam selects the fixture adapter");
  assert.ok(realAt > fixtureAt, "the real expo adapter remains the production path");
  assert.match(entry, /never sets EXPO_PUBLIC_E2E_CAPTURE/, "documents why the seam is e2e-only");
});

test("the e2e build opts in to the capture seam", async () => {
  const workflow = await readFile(path.join(ROOT, "..", ".github", "workflows", "app-e2e.yml"), "utf8");
  assert.match(workflow, /EXPO_PUBLIC_E2E_CAPTURE:\s*maestro-capture\.m4a/);
  assert.match(workflow, /\.maestro\/capture\.yaml/);
});