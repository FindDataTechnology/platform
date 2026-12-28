import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { decideSprintOwnership } from "../lib/sprint-ownership.js";
import { sprintMain } from "../facet/cli/sprint-commands.mjs";

function makeRecord(status = "queued") {
  return {
    schema: "facet-sprint/1",
    sprintId: "sprint-20261229-own",
    status: "running",
    packets: [{ id: "pkt-001", title: "ownership target", status }],
  };
}

function assertCode(fn, code) {
  assert.throws(fn, (err) => err && err.code === code);
}

test("sprint ownership lifecycle records owner transitions and append-only audit", () => {
  const sprint = makeRecord();
  const claimed = decideSprintOwnership(sprint, {
    packetId: "pkt-001",
    action: "claim",
    by: "alice",
    now: 1_800_000_000_000,
  });
  assert.equal(claimed.changed, true);
  assert.equal(claimed.previousOwner, null);
  assert.equal(claimed.owner, "alice");
  const packet = sprint.packets[0];
  assert.equal(packet.ownership.assignee, "alice");
  assert.equal(packet.ownership.assignedBy, "alice");
  assert.equal(packet.ownership.action, "claim");
  assert.equal(packet.ownershipLog.length, 1);

  // Same owner claiming again is an idempotent no-op and adds no audit entry.
  const again = decideSprintOwnership(sprint, { packetId: "pkt-001", action: "claim", by: "alice" });
  assert.equal(again.changed, false);
  assert.equal(packet.ownershipLog.length, 1);

  const assigned = decideSprintOwnership(sprint, {
    packetId: "pkt-001",
    action: "assign",
    to: "bob",
    by: "alice",
    note: "我接手别的包",
  });
  assert.equal(assigned.changed, true);
  assert.equal(assigned.previousOwner, "alice");
  assert.equal(assigned.owner, "bob");
  assert.equal(packet.ownership.assignedBy, "alice");

  assertCode(
    () => decideSprintOwnership(sprint, { packetId: "pkt-001", action: "takeover", by: "carol" }),
    "TAKEOVER_NOTE_REQUIRED",
  );
  const taken = decideSprintOwnership(sprint, {
    packetId: "pkt-001",
    action: "takeover",
    by: "carol",
    note: "bob 离线，阻塞门禁需要人复核",
  });
  assert.equal(taken.owner, "carol");
  assert.equal(taken.previousOwner, "bob");
  assert.equal(packet.ownershipLog.at(-1).action, "takeover");
  assert.equal(packet.ownershipLog.at(-1).from, "bob");
  assert.equal(packet.ownershipLog.at(-1).to, "carol");
  assert.match(packet.ownershipLog.at(-1).note, /bob 离线/);

  const released = decideSprintOwnership(sprint, { packetId: "pkt-001", action: "release", by: "carol", note: "交回池子" });
  assert.equal(released.owner, null);
  assert.equal(packet.ownership, null);
  assert.equal(packet.ownershipLog.length, 4);
  assert.deepEqual(
    packet.ownershipLog.map((entry) => [entry.action, entry.from, entry.to, entry.by]),
    [
      ["claim", null, "alice", "alice"],
      ["assign", "alice", "bob", "alice"],
      ["takeover", "bob", "carol", "carol"],
      ["release", "carol", null, "carol"],
    ],
  );
});

test("sprint ownership enforces claim/assign/takeover/release preconditions", () => {
  const sprint = makeRecord();
  assertCode(() => decideSprintOwnership(sprint, { packetId: "pkt-404", action: "claim", by: "alice" }), "PACKET_NOT_FOUND");
  assertCode(() => decideSprintOwnership(sprint, { packetId: "pkt-001", action: "explode", by: "alice" }), "USAGE");
  assertCode(() => decideSprintOwnership(sprint, { packetId: "pkt-001", action: "claim", by: "alice", to: "bob" }), "USAGE");

  decideSprintOwnership(sprint, { packetId: "pkt-001", action: "claim", by: "alice" });
  assertCode(
    () => decideSprintOwnership(sprint, { packetId: "pkt-001", action: "claim", by: "bob" }),
    "OWNERSHIP_CONFLICT",
  );
  assertCode(
    () => decideSprintOwnership(sprint, { packetId: "pkt-001", action: "assign", to: "alice", by: "alice" }),
    "OWNERSHIP_UNCHANGED",
  );
  assertCode(
    () => decideSprintOwnership(sprint, { packetId: "pkt-001", action: "assign", by: "alice" }),
    "USAGE",
  );
  assertCode(
    () => decideSprintOwnership(sprint, { packetId: "pkt-001", action: "takeover", by: "alice", note: "already mine" }),
    "OWNERSHIP_UNCHANGED",
  );

  // assign/takeover/release require an existing owner.
  const unowned = makeRecord();
  assertCode(() => decideSprintOwnership(unowned, { packetId: "pkt-001", action: "assign", to: "bob", by: "alice" }), "OWNERSHIP_NOT_CLAIMED");
  assertCode(() => decideSprintOwnership(unowned, { packetId: "pkt-001", action: "takeover", by: "bob", note: "reason" }), "OWNERSHIP_NOT_CLAIMED");
  assertCode(() => decideSprintOwnership(unowned, { packetId: "pkt-001", action: "release", by: "alice" }), "OWNERSHIP_NOT_CLAIMED");

  // Terminal packets freeze ownership.
  for (const status of ["integrated", "landed", "no_changes"]) {
    const frozen = makeRecord(status);
    assertCode(() => decideSprintOwnership(frozen, { packetId: "pkt-001", action: "claim", by: "alice" }), "PACKET_CLOSED");
  }
});

test("sprint owner CLI persists ownership and returns audit projection", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "facet-sprint-owner-cli-"));
  try {
    const record = makeRecord();
    fs.writeFileSync(path.join(dir, record.sprintId + ".json"), JSON.stringify(record, null, 2) + "\n");
    const lines = [];
    const errors = [];
    const code = await sprintMain(
      ["owner", "--id", record.sprintId, "--packet", "pkt-001", "--action", "claim", "--by", "alice", "--dir", dir],
      { log: (line) => lines.push(line), logError: (line) => errors.push(line) },
    );
    assert.equal(code, 0, errors.join("\n"));
    const out = JSON.parse(lines.at(-1));
    assert.equal(out.ok, true);
    assert.equal(out.changed, true);
    assert.equal(out.owner, "alice");
    const persisted = JSON.parse(fs.readFileSync(path.join(dir, record.sprintId + ".json"), "utf8"));
    assert.equal(persisted.packets[0].ownership.assignee, "alice");
    assert.equal(persisted.packets[0].ownershipLog.length, 1);

    const failLines = [];
    const failErrors = [];
    const failed = await sprintMain(
      ["owner", "--id", record.sprintId, "--packet", "pkt-001", "--action", "claim", "--by", "bob", "--dir", dir],
      { log: (line) => failLines.push(line), logError: (line) => failErrors.push(line) },
    );
    assert.equal(failed, 1);
    assert.match(failErrors.at(-1), /OWNERSHIP_CONFLICT/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
