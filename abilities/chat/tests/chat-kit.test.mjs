import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { validateAbilityComposition, validatePackAbilityReferences, auditAbilityComposition } from "../../../lib/ability-composition.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "../../..");
const manifestPath = path.join(repoRoot, "abilities/chat/ability.json");
const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));

test("chat ability declares all four delivery surfaces and passes composition validation", () => {
  assert.equal(manifest.id, "chat");
  assert.equal(manifest.version, "1.0.0");
  const result = validateAbilityComposition(manifest, { root: repoRoot });
  assert.equal(result.ok, true, JSON.stringify(result.errors));
  assert.deepEqual(result.declared_surfaces, ["contract", "toolkit", "components", "dashboards"]);
  assert.equal(manifest.toolkit.length, 1);
  assert.equal(manifest.toolkit[0].tools.length, 7);
  assert.equal(manifest.components.length, 3);
  assert.equal(manifest.dashboards.length, 1);
  assert.ok(manifest.toolkit[0].tools.some((t) => t.name === "chat_sessions_list"));
  assert.ok(manifest.components.some((c) => c.name === "Thread"));
  assert.ok(manifest.components.some((c) => c.name === "ChatPanel"));
  assert.ok(manifest.components.some((c) => c.name === "ChatDock"));
});

test("chat dashboard is a valid workbench-spec/1 with declared widgets and static preview", () => {
  const dashboard = manifest.dashboards[0];
  const spec = JSON.parse(fs.readFileSync(path.join(repoRoot, dashboard.spec), "utf8"));
  assert.equal(spec.schema, "workbench-spec/1");
  assert.equal(spec.id, "chat-ability-overview");
  const specWidgetIds = new Set(spec.groups.flatMap((g) => g.widgets.map((w) => w.id)));
  for (const widget of dashboard.widgets) {
    assert.ok(specWidgetIds.has(widget.id), `spec missing widget ${widget.id}`);
    assert.ok(widget.binding);
    assert.ok(widget.refresh);
  }
  assert.ok(dashboard.widgets.some((w) => w.id === "chat-session-roster"), "recent sessions widget missing");
  const html = fs.readFileSync(path.join(repoRoot, dashboard.entry), "utf8");
  assert.match(html, /data-ability-dashboard="chat-ability-overview"/);
  assert.doesNotMatch(html, /<script/i, "static preview must not execute scripts");
  for (const id of specWidgetIds) assert.match(html, new RegExp(`data-widget-id="${id}"`));
});

test("chat ability is semantically referenced by zhiyu and facet-guide packs", () => {
  for (const pack of ["zhiyu", "facet-guide"]) {
    const doc = JSON.parse(fs.readFileSync(path.join(repoRoot, "packs", pack, "manifest.json"), "utf8"));
    assert.ok(Array.isArray(doc.abilityRefs), `${pack} missing abilityRefs`);
    assert.ok(doc.abilityRefs.some((r) => r.id === "chat" && r.range === "^1.0.0"), `${pack} missing chat ref`);
  }
  const refs = validatePackAbilityReferences(repoRoot);
  assert.equal(refs.ok, true, JSON.stringify(refs.errors));
  const consumers = refs.references.filter((r) => r.id === "chat").map((r) => r.pack).sort();
  assert.deepEqual(consumers, ["facet-guide", "zhiyu"]);
  const audit = auditAbilityComposition(repoRoot);
  assert.equal(audit.ok, true, JSON.stringify(audit.errors));
  const chat = audit.crossPackKits.find((k) => k.id === "chat");
  assert.ok(chat);
  assert.deepEqual(chat.surfaces, ["contract", "toolkit", "components", "dashboards"]);
  assert.ok(chat.consumers.includes("zhiyu"));
  assert.ok(chat.consumers.includes("facet-guide"));
});

test("chat hosts are real: CopilotDock mounts ChatDock and MeetingRoomPage mounts ChatPanel via the toolkit", () => {
  const dock = fs.readFileSync(path.join(repoRoot, "web/src/components/CopilotDock.tsx"), "utf8");
  assert.match(dock, /from "@abilities\/chat\/components\/ChatDock"/);
  assert.match(dock, /<ChatDock/);
  assert.match(dock, /testId="copilot-dock"/);
  assert.match(dock, /data-testid="copilot-frame"/);

  const meetingRoom = fs.readFileSync(path.join(repoRoot, "web/src/pages/MeetingRoomPage.tsx"), "utf8");
  assert.match(meetingRoom, /from "@abilities\/chat\/components\/ChatPanel"/);
  assert.match(meetingRoom, /createChatToolkit/);
  assert.match(meetingRoom, /<ChatPanel/);
});
