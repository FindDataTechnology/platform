import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { lintThemeHardcoding } from "../src/theme-bridge/index.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const pkgRoot = resolve(here, "..");
const repoRoot = resolve(pkgRoot, "../..");
const read = (rel) => readFileSync(join(repoRoot, rel), "utf8");

const STATIC_IMPORT = (specifier) =>
  new RegExp(`(?:^|[\\s;}])(?:import|export)\\s+(?:[^'"]*?\\sfrom\\s+)?["']${specifier.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}["']`, "m");

test("graph adapter: lazy runtime, token theme, no colour literal", () => {
  const source = read("packages/facet-components/src/adapters/graph/index.tsx");
  assert.doesNotMatch(source, STATIC_IMPORT("@xyflow/react"), "react flow must arrive via import()");
  assert.match(source, /import\(\s*["']@xyflow\/react["']\s*\)/);
  assert.match(source, /xyflowTheme\(/);
  assert.match(source, /export function GraphCanvas\(/);
  assert.match(source, /GRAPH_RUNTIME_UNAVAILABLE/);
  const hits = lintThemeHardcoding([{ file: "graph/index.tsx", source }]);
  assert.equal(hits.length, 0, "adapter must not hardcode colours");
});

test("terminal adapter: lazy xterm + fit addon, token theme, no colour literal", () => {
  const source = read("packages/facet-components/src/adapters/terminal/index.tsx");
  assert.doesNotMatch(source, STATIC_IMPORT("@xterm/xterm"), "xterm must arrive via import()");
  assert.doesNotMatch(source, STATIC_IMPORT("@xterm/addon-fit"), "fit addon must arrive via import()");
  assert.match(source, /import\(\s*["']@xterm\/xterm["']\s*\)/);
  assert.match(source, /import\(\s*["']@xterm\/addon-fit["']\s*\)/);
  assert.match(source, /xtermTheme\(/);
  assert.match(source, /export function TerminalSurface\(/);
  assert.match(source, /TERMINAL_RUNTIME_UNAVAILABLE/);
  const hits = lintThemeHardcoding([{ file: "terminal/index.tsx", source }]);
  assert.equal(hits.length, 0, "adapter must not hardcode colours");
});

test("host pages go through the adapters instead of importing upstream directly", () => {
  const graphView = read("web/src/components/knowledge/KnowledgeGraphView.tsx");
  assert.doesNotMatch(graphView, STATIC_IMPORT("@xyflow/react"));
  assert.match(graphView, /@finddatatechnology\/facet-components\/adapters\/graph/);

  const terminal = read("facet/web/src/WorkspaceTerminal.tsx");
  assert.doesNotMatch(terminal, STATIC_IMPORT("@xterm/xterm"));
  assert.doesNotMatch(terminal, STATIC_IMPORT("@xterm/addon-fit"));
  assert.match(terminal, /@finddatatechnology\/facet-components\/adapters\/terminal/);

  const chatMarkdown = read("web/src/components/chat-kit/Markdown.tsx");
  assert.doesNotMatch(chatMarkdown, STATIC_IMPORT("react-markdown"));
  assert.match(chatMarkdown, /@finddatatechnology\/facet-components\/adapters\/markdown/);

  const knowledge = read("web/src/components/knowledge/KnowledgeWorkspace.tsx");
  assert.doesNotMatch(knowledge, STATIC_IMPORT("react-markdown"));
  assert.match(knowledge, /@finddatatechnology\/facet-components\/adapters\/markdown/);

  const fleet = read("web/src/components/fleet/FleetCanvas.tsx");
  assert.doesNotMatch(fleet, STATIC_IMPORT("@xyflow/react"));
  assert.match(fleet, /@finddatatechnology\/facet-components\/adapters\/graph\/primitives/);

  const editor = read("facet/web/src/WorkspaceCodeEditor.tsx");
  assert.doesNotMatch(editor, STATIC_IMPORT("@codemirror/view"));
  assert.match(editor, /@finddatatechnology\/facet-components\/adapters\/editor/);

  for (const host of [
    "web/src/components/chat-kit/AssistantTurnKit.tsx",
    "web/src/components/chat-kit/assistant-turn-adapter.ts",
    "web/src/components/chat-kit/MessageBubble.tsx",
    "web/src/components/chat-kit/ChatHeaderKit.tsx",
    "web/src/components/chat-kit/chat-header-adapter.ts",
    "facet/web/src/main.tsx",
    "facet/web/src/AcpChatView.tsx",
    "facet/web/src/ConversationTranscript.tsx",
  ]) {
    const source = read(host);
    assert.doesNotMatch(source, STATIC_IMPORT("@finddatatechnology/chat-kit"), `${host} still imports chat-kit directly`);
    assert.match(source, /@finddatatechnology\/facet-components\/chat\/(primitives|styles\.css)/);
  }
});

test("editor adapter: lazy CodeMirror, per-language grammar registry, fallback textarea", () => {
  const source = read("packages/facet-components/src/adapters/editor/index.tsx");
  for (const peer of ["@codemirror/state", "@codemirror/view", "@codemirror/commands"]) {
    assert.doesNotMatch(source, STATIC_IMPORT(peer), `${peer} must load dynamically`);
  }
  assert.match(source, /import\(\s*["']@codemirror\/view["']\s*\)/);
  assert.match(source, /export function CodeEditor\(/);
  const languages = read("packages/facet-components/src/adapters/editor/languages.ts");
  for (const lang of ["typescript", "python", "markdown", "bash", "yaml", "sql", "rust"]) {
    assert.match(languages, new RegExp(`\\b${lang}\\b`));
  }
  assert.match(languages, /normalizeEditorLanguage/);
});

test("markdown adapter never enables rehype-raw and keeps plugins host-supplied", () => {
  const source = read("packages/facet-components/src/adapters/markdown/index.tsx");
  assert.doesNotMatch(source, /["']rehype-raw["']/, "rehype-raw must never be imported by the adapter");
  assert.match(source, /import ReactMarkdown/);
  assert.match(source, /export function Markdown\(/);
  assert.match(source, /remarkPlugins/);
});

test("chat surface wraps chat-kit and applies the conversation contract", () => {
  const surface = read("packages/facet-components/src/chat/surface.tsx");
  assert.match(surface, /from "@finddatatechnology\/chat-kit"/);
  assert.match(read("packages/facet-components/src/chat/primitives.ts"), /export \* from "@finddatatechnology\/chat-kit"/);
  assert.match(surface, /groupToolCalls/);
  assert.match(surface, /answerApproval/);
  assert.match(surface, /toolGroupStatus/);
  assert.match(surface, /var\(--fc-color-/);
  assert.match(read("packages/facet-components/src/chat/index.ts"), /export \{ ChatSurface \}/);
});

test("adapters are declared honestly: exports, boundary peers, supply wrappers exist", () => {
  const manifest = JSON.parse(read("packages/facet-components/package.json"));
  for (const subpath of ["./adapters/graph", "./adapters/graph/primitives", "./adapters/terminal", "./adapters/markdown", "./adapters/editor", "./chat", "./chat/primitives", "./chat/styles.css"]) {
    const entry = manifest.exports[subpath];
    assert.ok(typeof entry === "string" ? entry : entry?.import, `${subpath} export missing`);
  }
  const boundary = JSON.parse(read("packages/facet-components/registry/kernel-boundary.json"));
  const byId = new Map(boundary.adapters.map((adapter) => [adapter.id, adapter]));
  assert.deepEqual(byId.get("graph")?.optionalPeers, ["@xyflow/react"]);
  assert.deepEqual(byId.get("terminal")?.optionalPeers, ["@xterm/xterm", "@xterm/addon-fit"]);
  assert.deepEqual(byId.get("markdown")?.optionalPeers, ["react-markdown"]);
  assert.deepEqual(byId.get("chat")?.optionalPeers, ["@finddatatechnology/chat-kit"]);
  assert.ok(byId.get("editor")?.optionalPeers?.includes("@codemirror/view"));
  assert.ok(byId.get("editor")?.optionalPeers?.includes("@codemirror/lang-javascript"));
  for (const adapter of boundary.adapters) {
    assert.ok(existsSync(join(pkgRoot, adapter.dir)), `adapter dir missing: ${adapter.dir}`);
  }

  const supply = JSON.parse(read("packages/facet-components/registry/supply.json"));
  for (const entry of supply.entries) {
    if (!entry.wrapper || entry.status !== "active") continue;
    // `file.ts#symbol` names a symbol export inside a file, not a directory.
    const target = entry.wrapper.split("#")[0];
    assert.ok(existsSync(join(pkgRoot, target)), `${entry.id}: wrapper ${entry.wrapper} does not exist`);
  }
});

test("theme gate script exists and is wired to the theme bridge", () => {
  const script = read("scripts/check-theme-hardcoding.mjs");
  assert.match(script, /lintThemeHardcoding/);
  const polluted = lintThemeHardcoding([
    { file: "x.tsx", source: 'import { Terminal } from "@xterm/xterm";\nconst theme = { background: "#0f1117" };' },
  ]);
  assert.equal(polluted.length, 1);
  assert.equal(polluted[0].code, "THEME_HARDCODED");
});
