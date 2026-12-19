// role-mention tests — node --test web/src/components/chat-kit/role-mention.test.mjs
// conversation-multi-agent-ux D4: Composer @-mention trigger, picker, chips.
// Tests the pure trigger logic (mentionTriggerAt) and source-level assertions
// that Composer wires the picker without changing existing behavior when @
// is absent.

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { mentionTriggerAt } from "../../../../packages/core/src/lib/chat-ux.ts";

// Read the Composer source for source-level assertions.
const composerPath = new URL("./Composer.tsx", import.meta.url);
const composerSource = readFileSync(composerPath, "utf-8");
const pickerPath = new URL("./RoleMentionPicker.tsx", import.meta.url);
const pickerSource = readFileSync(pickerPath, "utf-8");

describe("mentionTriggerAt (word-start @ detection)", () => {
  test("triggers at word start (beginning of string)", () => {
    assert.equal(mentionTriggerAt("@role", 1), true);
  });

  test("triggers at word start (after whitespace)", () => {
    assert.equal(mentionTriggerAt("hello @role", 7), true);
    assert.equal(mentionTriggerAt("hello  @role", 8), true);
    assert.equal(mentionTriggerAt("\n@role", 2), true);
    assert.equal(mentionTriggerAt("\t@role", 2), true);
  });

  test("does NOT trigger mid-word (a@b)", () => {
    assert.equal(mentionTriggerAt("a@b", 2), false);
    assert.equal(mentionTriggerAt("email@domain.com", 6), false);
  });

  test("does NOT trigger after /", () => {
    assert.equal(mentionTriggerAt("/@role", 2), false);
  });

  test("does NOT trigger when @ not at caret-1", () => {
    assert.equal(mentionTriggerAt("hello", 3), false);
    assert.equal(mentionTriggerAt("@role", 2), false);
  });

  test("edge cases", () => {
    assert.equal(mentionTriggerAt("", 0), false);
    assert.equal(mentionTriggerAt("@", 0), false);
    assert.equal(mentionTriggerAt("@", 1), true);
  });
});

describe("Composer source: @ mention wiring", () => {
  test("Composer imports mentionTriggerAt from @platform/core", () => {
    assert.match(composerSource, /import\s*\{[^}]*mentionTriggerAt[^}]*\}\s*from\s*"@platform\/core"/);
  });

  test("Composer imports RoleMentionPicker", () => {
    assert.match(composerSource, /import\s*\{[^}]*RoleMentionPicker[^}]*\}\s*from\s*"\.\/RoleMentionPicker"/);
  });

  test("Composer renders RoleMentionPicker in above slot", () => {
    assert.match(composerSource, /<RoleMentionPicker/);
  });

  test("Composer tracks caretPosition state", () => {
    assert.match(composerSource, /caretPosition/);
  });

  test("Composer updates caretPosition in onKeyDown", () => {
    assert.match(composerSource, /setCaretPosition\(e\.currentTarget\.selectionStart/);
  });

  test("Composer updates caretPosition in onChange", () => {
    assert.match(composerSource, /setCaretPosition\(e\.target\.selectionStart/);
  });

  test("Composer computes roleMentionOpen using mentionTriggerAt", () => {
    assert.match(composerSource, /mentionTriggerAt\(value,\s*caretPosition\)/);
  });

  test("Composer slash picker takes priority over role mention picker", () => {
    // The roleMentionOpen memo must check pickerOpen first
    const openMatch = composerSource.match(/roleMentionOpen\s*=\s*useMemo\([\s\S]*?\}, \[value, caretPosition, pickerOpen, roleMentionDismissed\]\)/);
    assert.ok(openMatch, "roleMentionOpen memo should exist");
    assert.match(openMatch[0], /if\s*\(\s*pickerOpen\s*\)\s*return\s*false/);
  });

  test("Composer handles role mention keyboard navigation (ArrowDown/Up/Escape)", () => {
    assert.match(composerSource, /roleMentionOpen[\s\S]*ArrowDown[\s\S]*setRoleMentionIdx/);
    assert.match(composerSource, /roleMentionOpen[\s\S]*ArrowUp[\s\S]*setRoleMentionIdx/);
    assert.match(composerSource, /roleMentionOpen[\s\S]*Escape[\s\S]*handleRoleMentionClose/);
  });

  test("Composer handles role mention pick", () => {
    assert.match(composerSource, /handleRoleMentionPick/);
  });

  test("Composer has roleMentionDismissed state", () => {
    assert.match(composerSource, /roleMentionDismissed/);
  });

  test("Composer resets roleMentionDismissed on text change", () => {
    assert.match(composerSource, /roleMentionDismissed\)\s*setRoleMentionDismissed\(false\)/);
  });

  test("Composer does NOT remove SlashCommandPicker", () => {
    assert.match(composerSource, /<SlashCommandPicker/);
  });

  test("Composer does NOT remove existing submit logic", () => {
    assert.match(composerSource, /const submit = \(\) =>/);
    assert.match(composerSource, /chat\.submitPrompt\(text, ready\)/);
  });

  test("Composer does NOT remove attachment chip rendering", () => {
    assert.match(composerSource, /composer-attachment/);
  });

  test("Composer does NOT remove voice input wiring", () => {
    assert.match(composerSource, /composer-voice-mic/);
  });

  test("Composer does NOT remove ControlStrip", () => {
    assert.match(composerSource, /<ControlStrip/);
  });
});

describe("RoleMentionPicker source", () => {
  test("picker imports MentionCandidate type", () => {
    assert.match(pickerSource, /MentionCandidate/);
  });

  test("picker imports MentionRef type", () => {
    assert.match(pickerSource, /MentionRef/);
  });

  test("picker uses useChatStore for presets", () => {
    assert.match(pickerSource, /useChatStore\(\(s\)\s*=>\s*s\.presets\)/);
  });

  test("picker uses useChatStore for agents", () => {
    assert.match(pickerSource, /useChatStore\(\(s\)\s*=>\s*s\.agents\)/);
  });

  test("picker renders role-mention-picker test id", () => {
    assert.match(pickerSource, /data-testid="role-mention-picker"/);
  });

  test("picker renders role-mention-picker-item test id", () => {
    assert.match(pickerSource, /data-testid="role-mention-picker-item"/);
  });

  test("picker has Presets section", () => {
    assert.match(pickerSource, /sectionPresets/);
  });

  test("picker has Team members section", () => {
    assert.match(pickerSource, /sectionMembers/);
  });

  test("picker handles Escape close", () => {
    assert.match(pickerSource, /Escape[\s\S]*onClose/);
  });

  test("picker renders no matches message", () => {
    assert.match(pickerSource, /noMatches/);
  });
});
