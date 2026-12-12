// memberAgentPath: the registry path a fleet member's coordinates are written
// to (give-acp-members-fleet-attribution 1.1, live 2026-12-08).
// The bug this pins: `writeMemberFleetPost` used `member.targetId` — a catalog
// chat-agent id like `registry-packs-…` — as the registry path, so every write
// either 404'd or (after the registry tightened its self-loop guard) 500'd, and
// the fire-and-forget catch made both look like "nothing to do".

import { test } from "node:test";
import assert from "node:assert/strict";
import { memberAgentPath, servingPathFromEntryUrl } from "../server/routes/fleets.js";

test("memberAgentPath keeps an explicit registry path as-is", () => {
  assert.equal(
    memberAgentPath({ targetKind: "a2a", targetId: "/packs/p1/agent-a" }),
    "/packs/p1/agent-a",
  );
});

test("memberAgentPath returns null for a catalog id that resolves to no serving face", () => {
  assert.equal(memberAgentPath({ targetKind: "a2a", targetId: "registry-packs-does-not-exist" }), null);
});

test("servingPathFromEntryUrl is the single parser the member path rides on", () => {
  assert.equal(
    servingPathFromEntryUrl("https://mcp.finddatatech.cloud/agent/packs/eMdGueipICw-rZhkuilSLg/acp-report/"),
    "/packs/eMdGueipICw-rZhkuilSLg/acp-report",
  );
  assert.equal(servingPathFromEntryUrl("https://example.com/whatever"), null);
});