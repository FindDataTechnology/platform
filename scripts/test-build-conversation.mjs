// The build-conversation grammar (openspec: conversational-build-and-trial
// 1.1/1.2/1.4). What is pinned:
//   • the adopt gate is per field and only a click writes — rendering (or a
//     draft arriving) never calls onAdopt;
//   • a pick is narrowed to fields that still exist and are adoptable;
//   • the deploy switch selects one shape, with the old panel as fallback.
//
//   node --test scripts/test-build-conversation.mjs

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const read = (p) => fs.readFileSync(path.join(here, "..", p), "utf8");

const { draftFields, adoptedKeys } = await import("../web/src/lib/draft-fields.ts");
const { buildConversationEnabled } = await import("../web/src/lib/build-conversation-flag.ts");

test("the deploy switch is on by default and only 0 falls back", () => {
  assert.equal(buildConversationEnabled(undefined), true);
  assert.equal(buildConversationEnabled(""), true);
  assert.equal(buildConversationEnabled("1"), true);
  assert.equal(buildConversationEnabled("0"), false);
  assert.equal(buildConversationEnabled(" 0 "), false);
});

test("draft fields are derived, never invented", () => {
  assert.deepEqual(draftFields(null), []);
  const fields = draftFields({ name: "法务", persona: "严谨", junk: 1, skills: [{ name: "s1" }] });
  assert.deepEqual(
    fields.map((f) => f.key),
    ["name", "persona", "skills"],
  );
  assert.equal(fields.find((f) => f.key === "skills").preview, "s1");
});

test("a pick only writes fields that still exist and are adoptable", () => {
  const fields = draftFields({ name: "a", description: "b" });
  const picked = new Set(["name", "skills"]);
  assert.deepEqual([...adoptedKeys(fields, picked)], ["name"]);
  assert.deepEqual([...adoptedKeys([], new Set(["name"]))], []);
});

test("the adopt panel writes only from click handlers", () => {
  const src = read("web/src/components/studio/AdoptPanel.tsx");
  const calls = src.split("\n").filter((l) => l.includes("onAdopt(") && !l.trim().startsWith("*"));
  assert.ok(calls.length >= 2, "both adopt buttons call the gate");
  for (const line of calls) {
    assert.match(line, /onClick=/, `onAdopt must sit inside a click handler: ${line.trim()}`);
  }
});

test("the conversation shell never writes the document itself", () => {
  const src = read("web/src/components/studio/BuildConversation.tsx");
  assert.ok(!/fetch\(|patchContent|updateBlueprint|createPackDraft/.test(src), "the shell only presents; the host adopts");
  assert.match(src, /<AdoptPanel/, "the adopt gate is the one write affordance");
});

test("the studio picks one shape by the switch, and the old one stays as fallback", () => {
  const page = read("web/src/pages/AgentStudioPage.tsx");
  assert.match(page, /buildConversationEnabled\(\)\s*\?/, "the flag selects the shape");
  assert.match(page, /<BuildConversation/);
  assert.match(page, /<AiDraftOverlay/, "the fallback path is still reachable");
});

test("empty states: the main action opens the build conversation with a first prompt", () => {
  for (const [file, id] of [
    ["web/src/pages/FleetsPage.tsx", "fleets-empty"],
    ["web/src/pages/ZhiyuPage.tsx", "zhiyu-empty"],
  ]) {
    const src = read(file);
    assert.match(src, new RegExp(`${id}-ai-draft`), `${file}: the AI action exists`);
    // The fleets hub's manual path moved out of the empty state (it lives in
    // the page header now); the zhiyu hub still offers both.
    if (file.endsWith("ZhiyuPage.tsx")) {
      assert.match(src, new RegExp(`${id}-manual`), `${file}: manual creation stays as the secondary path`);
    }
    assert.match(src, /new CustomEvent\("copilot-dock:open", \{\s*detail: \{\s*prompt:/, `${file}: the trigger carries a first prompt`);
  }
});

test("the dock delivers the prompt as a prefill, never a send", () => {
  const dock = read("web/src/components/CopilotDock.tsx");
  assert.match(dock, /type: "copilot_prefill"/);
  assert.equal(/type: "prompt"/.test(dock), false, "the dock never sends a turn by itself");
  const page = read("web/src/pages/ChatPage.tsx");
  assert.match(page, /copilot_prefill/);
  assert.match(page, /prefillRef\.current\(text\)/, "the embed prefills through the composer, not a send");
});

test("a trial can continue as a build draft without writing anything", () => {
  const page = read("web/src/pages/ChatPage.tsx");
  assert.match(page, /data-testid="trial-to-build"/);
  assert.match(page, /studioHref\(`\?new=agent&prompt=/, "the handoff carries the context in the supply-domain deep link");
  assert.match(page, /window\.open\(studioHref/, "…opened in its own tab, not routed to a retired local /studio");
  const studio = read("web/src/pages/AgentStudioPage.tsx");
  assert.match(studio, /searchParams\.get\("prompt"\)/, "the studio reads the seed from the URL");
  assert.equal(/adoptAi\(/.test(studio.split("const runAiDraft")[1]?.split("const adoptAi")?.[0] ?? ""), false, "arriving drafts nothing");
});

test("the first prompt waits for the embed to be listening", () => {
  const dock = read("web/src/components/CopilotDock.tsx");
  assert.match(dock, /pending && frameReadyRef\.current/, "a prompt posted before the listener exists is not consumed");
  assert.match(dock, /frameReadyRef\.current = true/, "the embed's hello marks readiness");
  const ready = dock.split("frameReadyRef.current = true").length - 1;
  assert.equal(ready, 1, "load alone must not clear the pending prompt — only hello does");
  assert.match(dock, /onLoad=\{\(\) => sendContext\(\)\}/, "load may re-send context but cannot consume the prompt");
});

test("domain pages lead with the trial conversation, channel links demote", () => {
  const src = read("web/src/components/domain/DomainSolutionView.tsx");
  assert.match(src, /data-testid="domain-trial-cta"/);
  assert.match(src, /trialHref && demo\.prompt/, "the trial CTA only exists for a host with a chat surface and a prompt");
  assert.match(src, /c === "sandbox" \|\| \(trialHref && demo\.prompt\)/, "channel links become secondary when the trial is primary");
});

test("facet domain pages hand the same trial contract to 壹座", () => {
  const facet = read("facet/web/src/DomainDetailView.tsx");
  assert.match(facet, /buildTrialHandoff/);
  assert.match(facet, /platform\.finddatatech\.cloud/);
  const view = read("web/src/components/domain/DomainSolutionView.tsx");
  assert.match(view, /\^https\?:/, "an absolute handoff opens in its own tab rather than navigating the host away");
});

test("供给域没有运行域时如实说去向，不假成功", () => {
  const src = read("web/src/pages/AgentStudioPage.tsx");
  assert.match(src, /castExits\.trialNoRunDomain/);
  assert.match(src, /runOrigin\) \{[\s\S]{0,220}window\.open\(/, "the hand-off is a navigation, not a fake success");
  assert.match(src, /deployNeedsParams/, "a params-invalid deploy navigates to the form that can satisfy it");
});

test("采用需要一份打开的文档；没有就如实说，不静默吞掉", () => {
  const src = read("web/src/pages/AgentStudioPage.tsx");
  assert.match(src, /draftNeedsDoc/, "the no-document adopt names the next step");
  assert.match(src, /if \(!content \|\| !doc\) \{[\s\S]{0,200}showToast/, "and it does so before any write");
});

test("采用口显示草稿来源（provenance），不是靠暗示", () => {
  const panel = read("web/src/components/studio/AdoptPanel.tsx");
  assert.match(panel, /data-testid=\{`\$\{idPrefix\}-provenance`\}/);
  for (const f of ["web/src/components/studio/BuildConversation.tsx", "web/src/components/studio/AiDraftOverlay.tsx"]) {
    assert.match(read(f), /provenance=\{t\("studio\.build\.provenance"/, `${f} passes provenance`);
  }
});
