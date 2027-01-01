// Unit tests for the pure safety rules behind chat-kit's Markdown renderer
// (openspec: unify-conversation-surface, task 2.5). They exist so the
// no-crash fallback and the protocol allowlist are pinned without rendering
// React — the component only wires these helpers.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

import { parseChartOption, safeHref } from "../packages/core/src/lib/chat-markdown-safety.ts";
import { extractChartFences } from "../packages/core/src/lib/chart-fence.ts";

const HERE = path.dirname(fileURLToPath(import.meta.url));

test("a valid echarts JSON object is a chart option", () => {
  assert.deepEqual(parseChartOption('{"series":[{"type":"bar","data":[1,2]}]}'), {
    series: [{ type: "bar", data: [1, 2] }],
  });
});

test("half-streamed / invalid chart fences fail safe to null", () => {
  const cases = {
    "open fence, truncated JSON": '{"series":[{"type":"bar","data":[1,2',
    "half-arrived key": '{"series":',
    "empty body": "",
    "whitespace only": "   \n\t ",
    "not JSON": "not json at all",
    "JSON array": "[1,2,3]",
    "JSON null": "null",
    "JSON scalar": "42",
    "JSON string": '"hello"',
  };
  for (const [name, body] of Object.entries(cases)) {
    assert.equal(parseChartOption(body), null, `${name} must fall back to code`);
  }
});

test("an unclosed fence at document level yields no chart", () => {
  // Once completed this is a chart; while streaming the closing fence is absent.
  const half = '```echarts\n{"series":[{"type":"line","data":[1,2';
  assert.deepEqual(extractChartFences(half), []);
  // And a closed but invalid fence is likewise skipped.
  assert.deepEqual(extractChartFences("```echarts\n[1,2,3]\n```"), []);
});

test("dangerous protocol links are sanitized to an empty href", () => {
  const dangerous = [
    "javascript:alert(1)",
    "JaVaScRiPt:alert(1)",
    " javascript:alert(1)",
    "vbscript:msgbox(1)",
    "data:text/html,<script>alert(1)</script>",
    "data:image/svg+xml;base64,PHN2Zz4=",
    "file:///etc/passwd",
    "javascript:/x",
  ];
  for (const href of dangerous) {
    assert.equal(safeHref(href), "", `${href} must not reach the DOM`);
  }
});

test("safe absolute and relative links pass through unchanged", () => {
  const safe = [
    "https://example.com/a?b=c#d",
    "http://example.com",
    "mailto:someone@example.com",
    "ircs://irc.example.com/room",
    "xmpp:someone@example.com",
    "/absolute/path",
    "./relative/path",
    "../up/one",
    "?query=1",
    "#fragment",
    // A colon after a slash is a path segment, not a scheme.
    "foo/bar:baz",
    "",
  ];
  for (const href of safe) {
    assert.equal(safeHref(href), href);
  }
});

test("Markdown.tsx wires the tested helpers", () => {
  // Markdown.tsx is a lazy shell; the renderer (and the helpers it must wire)
  // lives in the markdown-engine chunk it imports.
  const dir = path.join(HERE, "..", "web", "src", "components", "chat-kit");
  const shell = readFileSync(path.join(dir, "Markdown.tsx"), "utf8");
  assert.match(shell, /import\("\.\/markdown-engine"\)/, "Markdown shell lazy-loads the engine chunk");
  const src = readFileSync(path.join(dir, "markdown-engine.tsx"), "utf8");
  assert.match(src, /urlTransform=\{safeHref\}/, "ReactMarkdown must use safeHref");
  assert.match(src, /parseChartOption\(code\)/, "ChartBlock must use parseChartOption");
});
