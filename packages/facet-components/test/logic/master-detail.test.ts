import assert from "node:assert/strict";
import { test } from "node:test";
import { shortcutFor, shortcutHint, isTypingTarget } from "../../src/master-detail/shortcuts";
import {
  detailPath,
  idFromPath,
  idFromSearch,
  normalizeBase,
  readSelection,
  selectionUrl,
} from "../../src/master-detail/url-state";

test("normalizeBase makes a single leading slash and no trailing slash", () => {
  assert.equal(normalizeBase("keys/"), "/keys");
  assert.equal(normalizeBase("/keys///"), "/keys");
  assert.equal(normalizeBase(""), "");
  assert.equal(normalizeBase("/"), "");
});

test("detailPath and idFromPath are inverse for a nested id", () => {
  assert.equal(detailPath("/keys", "key-123"), "/keys/key-123");
  assert.equal(idFromPath("/keys/key-123", "/keys"), "key-123");
  assert.equal(idFromPath("/keys", "/keys"), null);
  assert.equal(idFromPath("/other/key-1", "/keys"), null);
  assert.equal(idFromPath("/keys/a%2Fb", "/keys"), "a/b");
});

test("idFromSearch reads ?id= and ignores an empty value", () => {
  assert.equal(idFromSearch("?id=42"), "42");
  assert.equal(idFromSearch("?tab=all"), null);
  assert.equal(idFromSearch("?id="), null);
});

test("readSelection prefers the path form, then the query form", () => {
  assert.equal(readSelection({ pathname: "/keys/key-9", search: "" }, "/keys"), "key-9");
  assert.equal(readSelection({ pathname: "/keys", search: "?id=key-2" }, "/keys"), "key-2");
  assert.equal(readSelection({ pathname: "/keys", search: "?id=key-2" }, undefined), "key-2");
  assert.equal(readSelection({ pathname: "/keys", search: "" }, "/keys"), null);
});

test("selectionUrl builds the detail path and preserves unrelated query params", () => {
  assert.equal(
    selectionUrl({ pathname: "/keys", search: "?tab=all" }, "/keys", "key-1"),
    "/keys/key-1?tab=all"
  );
  assert.equal(selectionUrl({ pathname: "/keys/key-1", search: "?tab=all" }, "/keys", null), "/keys?tab=all");
  assert.equal(
    selectionUrl({ pathname: "/keys", search: "?tab=all" }, undefined, "key-1"),
    "/keys?tab=all&id=key-1"
  );
  assert.equal(selectionUrl({ pathname: "/keys", search: "?tab=all&id=x" }, undefined, null), "/keys?tab=all");
});

test("shortcuts fire only in the right context", () => {
  const base = { detailOpen: false, rowSelected: false, editing: false };
  assert.equal(shortcutFor("n", base), "new");
  assert.equal(shortcutFor("e", base), null, "edit needs an open detail");
  assert.equal(shortcutFor("e", { ...base, detailOpen: true }), "edit");
  assert.equal(shortcutFor("Delete", base), null, "delete needs a selected row");
  assert.equal(shortcutFor("Delete", { ...base, rowSelected: true }), "delete");
  assert.equal(shortcutFor("Escape", { ...base, detailOpen: true }), "close");
  assert.equal(shortcutFor("n", { ...base, editing: true }), null, "dialogs win");
  assert.equal(shortcutFor("n", { ...base, modifier: true }), null, "Cmd/Ctrl wins");
});

test("isTypingTarget protects inputs, textareas, selects and contenteditable", () => {
  assert.equal(isTypingTarget({ tagName: "INPUT" } as unknown as EventTarget), true);
  assert.equal(isTypingTarget({ tagName: "textarea" } as unknown as EventTarget), true);
  assert.equal(isTypingTarget({ tagName: "SELECT" } as unknown as EventTarget), true);
  assert.equal(isTypingTarget({ tagName: "DIV", isContentEditable: true } as unknown as EventTarget), true);
  assert.equal(isTypingTarget({ tagName: "DIV" } as unknown as EventTarget), false);
  assert.equal(isTypingTarget(null), false);
});

test("shortcutHint documents every shortcut", () => {
  assert.deepEqual(
    shortcutHint().map((entry) => entry.keys),
    ["N", "E", "Delete", "Esc"]
  );
});
