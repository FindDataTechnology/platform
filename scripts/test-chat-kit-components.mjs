#!/usr/bin/env node
// ── 壹座 adopts the injected chat-kit components (unify-outward-conversation-
//    windows §1.2) ──────────────────────────────────────────────────────────
//
// Proves the two halves of the render-component switch:
//
//   1. VITE_CHAT_KIT_COMPONENTS defaults OFF; only 1/on turns it on.
//   2. Flag OFF keeps the store-bound ChatHeader (the legacy file, untouched,
//      still reading useChatStore and not importing the package).
//   3. Flag ON routes the same slot through ChatHeaderKit, which projects the
//      store with `toChatHeaderProps` and renders the published ChatHeader.
//   4. The adapter maps a store view onto the injected props correctly.
//
//   node --test scripts/test-chat-kit-components.mjs

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "..");
const srcDir = path.join(root, "web", "src");
const read = (rel) => readFileSync(path.join(srcDir, rel), "utf8");

test("VITE_CHAT_KIT_COMPONENTS defaults off; only 1/on enables", async () => {
  const { chatKitComponentsEnabled } = await import(path.join(srcDir, "lib/chat-kit-flag.ts"));
  assert.equal(chatKitComponentsEnabled(undefined), false, "unset must keep the store-bound components");
  assert.equal(chatKitComponentsEnabled(""), false);
  assert.equal(chatKitComponentsEnabled("0"), false);
  assert.equal(chatKitComponentsEnabled("off"), false);
  assert.equal(chatKitComponentsEnabled("1"), true);
  assert.equal(chatKitComponentsEnabled(" on "), true);
});

test("adapter projects a store view onto the injected ChatHeader props", async () => {
  const { toChatHeaderProps } = await import(
    path.join(srcDir, "components/chat-kit/chat-header-adapter.ts")
  );
  const onRename = () => {};
  const props = toChatHeaderProps({
    view: {
      title: "季度回顾",
      presetLabel: null,
      boundCluster: { name: "prod", title: "集群 prod" },
    },
    onRename,
    labels: { editTitle: "edit" },
  });
  assert.deepEqual(props.slice, { title: "季度回顾", presetLabel: undefined });
  assert.deepEqual(props.boundCluster, { name: "prod", title: "集群 prod" });
  assert.equal(props.onRename, onRename);
  assert.deepEqual(props.labels, { editTitle: "edit" });
  // No active session → no title, no cluster: the package header renders nothing.
  assert.deepEqual(toChatHeaderProps({ view: { title: null } }), {
    slice: { title: null, presetLabel: undefined },
    boundCluster: null,
    onRename: undefined,
    onOpenMenu: undefined,
    actions: undefined,
    labels: undefined,
  });
});

test("ChatPage defaults to the store-bound header and only switches when on", () => {
  const page = read("pages/ChatPage.tsx");
  assert.match(page, /import \{ chatKitComponentsEnabled, chatKitEnabled \} from "@\/lib\/chat-kit-flag"/);
  assert.match(page, /const kitComponents = chatKitComponentsEnabled\(\)/);
  assert.match(
    page,
    /\{kitComponents \? <ChatHeaderKit send=\{sendWithContext\} \/> : <ChatHeader send=\{sendWithContext\} \/>\}/,
  );
});

test("flag ON renders the published package component through the adapter", () => {
  const kit = read("components/chat-kit/ChatHeaderKit.tsx");
  // npm latest (0.1.1) predates ChatHeader, so the flag-on path imports the
  // in-tree kit source; switch this back to the package name on the next publish.
  assert.match(
    kit,
    /import \{ ChatHeader as KitChatHeader \} from "\.\.\/\.\.\/\.\.\/\.\.\/packages\/chat-kit\/src\/ChatHeader"/,
  );
  assert.match(kit, /import \{ toChatHeaderProps \} from "\.\/chat-header-adapter"/);
  assert.match(kit, /const props = toChatHeaderProps\(\{/);
  assert.match(kit, /<KitChatHeader \{\.\.\.props\} \/>/);
  // The kit path is a projection of the store, not a second source of truth.
  assert.match(kit, /useChatStore/);
});

test("flag OFF keeps the legacy store-bound header, not the package", () => {
  const legacy = read("components/chat-kit/ChatHeader.tsx");
  assert.match(legacy, /export function ChatHeader\b/);
  assert.match(legacy, /useChatStore/);
  assert.doesNotMatch(
    legacy,
    /@finddatatechnology\/chat-kit/,
    "the default path must stay the untouched store-bound component",
  );
  const exported = read("components/chat-kit/index.ts");
  assert.match(exported, /export \{ ChatHeader \} from "\.\/ChatHeader"/);
  assert.match(exported, /export \{ ChatHeaderKit \} from "\.\/ChatHeaderKit"/);
});
