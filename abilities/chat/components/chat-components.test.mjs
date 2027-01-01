import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const read = (name) => fs.readFileSync(path.join(here, name), "utf8");

test("chat components expose ChatPanel, ChatDock and Thread contracts", () => {
  const thread = read("Thread.tsx");
  const panel = read("ChatPanel.tsx");
  const dock = read("ChatDock.tsx");
  assert.match(thread, /export interface ChatThreadMessage/);
  assert.match(thread, /export interface ThreadProps/);
  assert.match(thread, /export function Thread/);
  assert.match(panel, /export interface ChatPanelProps/);
  assert.match(panel, /export function ChatPanel/);
  assert.match(panel, /<Thread/);
  assert.match(panel, /onSend/);
  assert.match(dock, /export interface ChatDockProps/);
  assert.match(dock, /export function ChatDock/);
  assert.match(dock, /data-testid=\{testId\}/);
});

test("chat components stay pack-neutral and rely on host injection", () => {
  for (const name of ["Thread.tsx", "ChatPanel.tsx", "ChatDock.tsx"]) {
    const src = read(name);
    assert.doesNotMatch(src, /@\/pages|@\/lib\/|web\/src/, `${name} must not import pack-private modules`);
    assert.doesNotMatch(src, /\bfetch\(/, `${name} must not call network directly`);
    assert.doesNotMatch(src, /localStorage|document\.cookie/, `${name} must not own auth/session state`);
    assert.doesNotMatch(src, /useNavigate|react-router/, `${name} must not hardcode host routing`);
  }
});
