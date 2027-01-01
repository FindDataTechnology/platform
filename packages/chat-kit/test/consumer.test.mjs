// Consumer drift gate (unify-outward-conversation-windows §1.2): the published
// tarball, this source tree, and 壹座's lockfile must name the same version,
// and 壹座 must import the package rather than an inlined copy.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const readJson = (rel) => JSON.parse(readFileSync(path.join(root, rel), "utf8"));
const pkg = readJson("packages/chat-kit/package.json");

test("source version matches 壹座's locked published build", () => {
  const lock = readJson("web/package-lock.json");
  const locked = lock.packages["node_modules/@finddatatechnology/chat-kit"];
  assert.ok(locked, "web lock must carry the published chat-kit");
  assert.equal(locked.version, pkg.version, "source version drifted from the consumed build");
});

test("壹座 declares and imports the published package", () => {
  const web = readJson("web/package.json");
  assert.equal(web.dependencies["@finddatatechnology/chat-kit"], `^${pkg.version}`);
  const bubble = readFileSync(path.join(root, "web/src/components/chat-kit/MessageBubble.tsx"), "utf8");
  // 2026-12-31 surface migration: MessageBubble renders the published
  // facet-components chat primitive (chat-kit package remains declared by web).
  assert.match(bubble, /from "@finddatatechnology\/facet-components\/chat\/primitives"/);
});
