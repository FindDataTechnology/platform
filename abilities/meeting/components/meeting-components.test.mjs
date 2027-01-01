import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const read = (name) => fs.readFileSync(path.join(here, name), "utf8");

test("meeting components expose RecordingButton, MinutesEditor and MeetingWidget contracts", () => {
  const recording = read("RecordingButton.tsx");
  const minutes = read("MinutesEditor.tsx");
  const widget = read("MeetingWidget.tsx");
  assert.match(recording, /export interface RecordingButtonProps/);
  assert.match(recording, /export function RecordingButton/);
  assert.match(recording, /onToggle/);
  assert.match(minutes, /export interface MinutesEditorProps/);
  assert.match(minutes, /export function MinutesEditor/);
  assert.match(minutes, /onChange/);
  assert.match(widget, /export interface MeetingWidgetProps/);
  assert.match(widget, /export function MeetingWidget/);
  assert.match(widget, /<RecordingButton/);
  assert.match(widget, /<MinutesEditor/);
  assert.match(widget, /captureSlot/);
});

test("meeting components stay pack-neutral and rely on host injection", () => {
  for (const name of ["RecordingButton.tsx", "MinutesEditor.tsx", "MeetingWidget.tsx"]) {
    const src = read(name);
    assert.doesNotMatch(src, /@\/pages|@\/lib\/capture-api|components\/voice/, `${name} must not import pack-private modules`);
    assert.doesNotMatch(src, /\bfetch\(/, `${name} must not call network directly`);
    assert.doesNotMatch(src, /localStorage|document\.cookie/, `${name} must not own auth/session state`);
  }
});
