#!/usr/bin/env node
// ── 壹座 adopts the injected AssistantTurn (unify-outward-conversation-windows
//    §1.2) ──────────────────────────────────────────────────────────────────
//
// Proves the two halves of the turn render-component switch:
//
//   1. VITE_CHAT_KIT_COMPONENTS still defaults OFF.
//   2. Flag OFF keeps the store-bound AssistantTurn (the legacy file, untouched,
//      still reading useChatStore and not importing the package).
//   3. Flag ON routes the same turn through AssistantTurnKit, which projects the
//      store with `toAssistantTurnController` and renders the published turn.
//   4. The adapter maps a store turn onto an injected controller snapshot.
//
//   node --test scripts/test-chat-kit-assistant-turn.mjs

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "..");
const srcDir = path.join(root, "web", "src");
const read = (rel) => readFileSync(path.join(srcDir, rel), "utf8");

test("VITE_CHAT_KIT_COMPONENTS still defaults off", async () => {
  const { chatKitComponentsEnabled } = await import(path.join(srcDir, "lib/chat-kit-flag.ts"));
  assert.equal(chatKitComponentsEnabled(undefined), false);
  assert.equal(chatKitComponentsEnabled("0"), false);
  assert.equal(chatKitComponentsEnabled("1"), true);
});

test("adapter projects a store turn onto an injected controller", async () => {
  const { toAssistantTurnController } = await import(
    path.join(srcDir, "components/chat-kit/assistant-turn-adapter.ts")
  );
  const controller = toAssistantTurnController({
    turn: {
      id: "t1",
      streaming: true,
      connectionLost: true,
      blocks: [
        { kind: "text", text: "hello" },
        { kind: "error", message: "bad key" },
        { kind: "tool", text: "ls" },
      ],
    },
    status: "disconnected",
  });

  const snapshot = controller.getSnapshot();
  assert.equal(snapshot.status, "disconnected");
  assert.equal(snapshot.streaming, true);
  assert.equal(snapshot.turns.length, 1);
  const turn = snapshot.turns[0];
  assert.equal(turn.streaming, true);
  assert.equal(turn.connectionLost, true);
  // text/error are renamed so the package delegates them to the host's
  // renderBlock, which keeps 壹座's Markdown and error card.
  assert.deepEqual(turn.blocks, [
    { kind: "host-text", text: "hello" },
    { kind: "host-error", message: "bad key" },
    { kind: "tool", text: "ls", message: undefined },
  ]);

  // Stable snapshot: useSyncExternalStore must see one cached object.
  assert.equal(controller.getSnapshot(), snapshot);

  // Unknown status degrades to connected, never crashes the render seam.
  assert.equal(
    toAssistantTurnController({ turn: { blocks: [] }, status: "weird" }).getSnapshot().status,
    "connected",
  );
});

test("Chat defaults to the store-bound turn and only switches when on", () => {
  const chat = read("components/chat-kit/Chat.tsx");
  assert.match(chat, /import \{ AssistantTurnKit \} from "\.\/AssistantTurnKit"/);
  assert.match(chat, /const KIT_COMPONENTS = chatKitComponentsEnabled\(\)/);
  // conversation-multi-agent-ux 合并后按 role 卡片渲染（assistantTurn），
  // 标志开着走 kit，默认分支仍是 store-bound 的 AssistantTurn。
  assert.match(chat, /KIT_COMPONENTS \? \(\s*<AssistantTurnKit turn=\{assistantTurn\} \/>/);
  // The default branch is the untouched store-bound component.
  assert.match(chat, /\) : \(\s*<AssistantTurn\s+turn=\{assistantTurn\}/);
});

test("flag ON renders the published kit component through the adapter", () => {
  const kit = read("components/chat-kit/AssistantTurnKit.tsx");
  // The flag-on path imports the published package name (0.1.3 exports AssistantTurn).
  assert.match(
    kit,
    /import \{[\s\S]*AssistantTurn as KitAssistantTurn,[\s\S]*\} from "@finddatatechnology\/facet-components\/chat\/primitives"/,
  );
  assert.match(kit, /import \{ toAssistantTurnController \} from "\.\/assistant-turn-adapter"/);
  assert.match(kit, /const controller = useMemo\(\(\) => toAssistantTurnController\(\{ turn, status \}\), \[turn, status\]\)/);
  assert.match(kit, /<KitAssistantTurn\s+controller=\{controller\}/);
  // The kit path is a projection of the store, not a second source of truth.
  assert.match(kit, /useChatStore/);
});

test("flag OFF keeps the legacy store-bound turn, not the package", () => {
  const legacy = read("components/chat-kit/AssistantTurn.tsx");
  assert.match(legacy, /export const AssistantTurn = memo/);
  assert.match(legacy, /useChatStore/);
  assert.doesNotMatch(
    legacy,
    /@finddatatechnology\/chat-kit/,
    "the default path must stay the untouched store-bound component",
  );
  const exported = read("components/chat-kit/index.ts");
  assert.match(exported, /export \{ AssistantTurn \} from "\.\/AssistantTurn"/);
  assert.match(exported, /export \{ AssistantTurnKit \} from "\.\/AssistantTurnKit"/);
});
