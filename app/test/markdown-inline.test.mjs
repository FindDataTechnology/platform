// Inline link parser (openspec: align-app-markdown-links-and-shared-parsing
// 3.1/3.2): pins the segment stream the app renderer routes on — plain prose
// stays text, `[text](href)` becomes a link or a file segment, code spans stay
// literal, a malicious scheme is rejected, and an unterminated link survives
// mid-stream.
//
// The two rules are the REAL shared ones, not stand-ins: `safeHref` and
// `fileLinkRef` are imported straight from core, so a drift in either turns
// these tests red (production code reaches them through `@platform/core`).

import test from "node:test";
import assert from "node:assert/strict";
import { parseInlineLinks } from "../src/lib/markdown-inline.ts";
import { safeHref } from "../../packages/core/src/lib/chat-markdown-safety.ts";
import { fileLinkRef } from "../../packages/core/src/lib/file-ref.ts";

const WS = "/Users/agent/workspace";
const rules = { safeHref, fileRef: fileLinkRef, workspace: WS };

test("plain prose is one text run and empty input yields nothing", () => {
  assert.deepEqual(parseInlineLinks("just plain words", rules), [{ kind: "text", text: "just plain words" }]);
  assert.deepEqual(parseInlineLinks("", rules), []);
});

test("an external link becomes a link segment with its label and href", () => {
  assert.deepEqual(parseInlineLinks("see [the docs](https://example.com/a?b=1) now", rules), [
    { kind: "text", text: "see " },
    { kind: "link", text: "the docs", href: "https://example.com/a?b=1" },
    { kind: "text", text: " now" },
  ]);
});

test("a mailto link stays a tappable copy link", () => {
  assert.deepEqual(parseInlineLinks("[write](mailto:a@b.co)", rules), [
    { kind: "link", text: "write", href: "mailto:a@b.co" },
  ]);
});

test("a code span keeps its body literal and hosts no link", () => {
  assert.deepEqual(parseInlineLinks("run `[x](https://e.co)` verbatim", rules), [
    { kind: "text", text: "run " },
    { kind: "code", text: "[x](https://e.co)" },
    { kind: "text", text: " verbatim" },
  ]);
});

test("code spans and links in one line keep their order", () => {
  assert.deepEqual(parseInlineLinks("run `npm i` then [docs](https://x.y)", rules), [
    { kind: "text", text: "run " },
    { kind: "code", text: "npm i" },
    { kind: "text", text: " then " },
    { kind: "link", text: "docs", href: "https://x.y" },
  ]);
});

test("javascript:/data:/vbscript: hrefs are rejected and stay inert text", () => {
  const tokens = [
    "[x](javascript:alert(1))",
    "[x](JavaScript:alert(1))",
    "[x](data:text/html,hi)",
    "[x](vbscript:msgbox)",
  ];
  for (const token of tokens) {
    const segments = parseInlineLinks(token, rules);
    assert.ok(
      !segments.some((s) => s.kind === "link" || s.kind === "file"),
      `${token} must not become a target`,
    );
    assert.equal(segments.map((s) => s.text).join(""), token, "the rejected token stays visible, verbatim");
  }
});

test("a workspace file link resolves to a file segment (chip), not a copy link", () => {
  assert.deepEqual(parseInlineLinks("see [report](notes/quarterly.pdf)", rules), [
    { kind: "text", text: "see " },
    { kind: "file", text: "report", fileRef: { root: "workspace", rel: "notes/quarterly.pdf" } },
  ]);
});

test("an absolute path inside the workspace resolves to a file segment", () => {
  assert.deepEqual(parseInlineLinks(`[log](${WS}/tmp/build.log)`, rules), [
    { kind: "file", text: "log", fileRef: { root: "workspace", rel: "tmp/build.log" } },
  ]);
});

test("our own /api/files route link resolves to a file segment", () => {
  assert.deepEqual(parseInlineLinks("[doc](/api/files?root=workspace&path=docs%2Fa.md)", rules), [
    { kind: "file", text: "doc", fileRef: { root: "workspace", rel: "docs/a.md" } },
  ]);
});

test("an external .pdf URL stays a copy link, never a chip", () => {
  assert.deepEqual(parseInlineLinks("[pdf](https://cdn.example.com/a.pdf)", rules), [
    { kind: "link", text: "pdf", href: "https://cdn.example.com/a.pdf" },
  ]);
});

test("file and copy links coexist in one line", () => {
  const segments = parseInlineLinks("read [a.pdf](a.pdf) or [site](https://e.co)", rules);
  assert.deepEqual(
    segments.map((s) => s.kind),
    ["text", "file", "text", "link"],
  );
});

test("a streaming/unterminated link stays text and settles once closed", () => {
  assert.deepEqual(parseInlineLinks("status [run](htt", rules), [{ kind: "text", text: "status [run](htt" }]);
  assert.deepEqual(parseInlineLinks("status [run](https://x.y)", rules).at(-1), {
    kind: "link",
    text: "run",
    href: "https://x.y",
  });
});

test("an unmatched backtick stays literal text", () => {
  assert.deepEqual(parseInlineLinks("half `code", rules), [{ kind: "text", text: "half `code" }]);
});
