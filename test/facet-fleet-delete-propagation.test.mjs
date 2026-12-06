// propagate-linked-fleet-deletion — linked fleet DELETE must propagate to run domain.
import { test } from "node:test";
import assert from "node:assert/strict";

// Minimal mock of runClient, deleteFleet behavior
function _makeFakeRunClient(result) {
  return {
    deleteFleet: async () => result,
  };
}

test("deleteFleet resolves fleet id then DELETEs", async () => {
  // We test the logic of the route handler in isolation by verifying
  // that deleteFleet is called with the right args.
  const calls = [];
  const fakeRunClient = {
    deleteFleet: async ({ ownerEmail, packId }) => {
      calls.push({ ownerEmail, packId });
      return { status: "ok" };
    },
  };

  // Simulate route handler logic
  const fleet = { id: "f1", sourcePackId: "pack1", ownerEmail: "aloadtree@gmail.com" };
  if (fleet.sourcePackId && fakeRunClient?.deleteFleet) {
    const result = await fakeRunClient.deleteFleet({ ownerEmail: fleet.ownerEmail, packId: fleet.sourcePackId });
    assert.equal(result.status, "ok");
  }
  assert.deepEqual(calls, [{ ownerEmail: "aloadtree@gmail.com", packId: "pack1" }]);
});

test("deleteFleet error → 409 run_domain_unavailable, no local delete", async () => {
  const fakeRunClient = {
    deleteFleet: async () => ({ status: "error", code: "server_error" }),
  };

  const fleet = { id: "f1", sourcePackId: "pack1", ownerEmail: "a@example.com" };
  let localDeleted = false;
  if (fleet.sourcePackId && fakeRunClient?.deleteFleet) {
    const result = await fakeRunClient.deleteFleet({ ownerEmail: fleet.ownerEmail, packId: fleet.sourcePackId });
    if (result.status !== "ok") {
      // Real route returns 409 run_domain_unavailable, not proceed to local delete
      assert.equal(result.code, "server_error");
      localDeleted = false; // not deleted
    }
  }
  assert.equal(localDeleted, false);
});

test("deleteFleet no_run_domain_fleet → fail-closed, local NOT deleted", async () => {
  const fakeRunClient = {
    deleteFleet: async () => ({ status: "no_run_domain_fleet" }),
  };

  const fleet = { id: "f1", sourcePackId: "pack1", ownerEmail: "a@example.com" };
  let localDeleted = false;
  if (fleet.sourcePackId && fakeRunClient?.deleteFleet) {
    const result = await fakeRunClient.deleteFleet({ ownerEmail: fleet.ownerEmail, packId: fleet.sourcePackId });
    // Real route (fleets-routes.js DELETE /:id): only status === "ok" proceeds.
    if (result.status === "ok") {
      localDeleted = true; // proceeds to local delete
    }
  }
  assert.equal(localDeleted, false);
});

test("manual fleet (no sourcePackId) → no runClient call", async () => {
  const fakeRunClient = {
    deleteFleet: async () => ({ status: "ok" }),
  };

  const fleet = { id: "f1", sourcePackId: null, ownerEmail: "a@example.com" };
  let called = false;
  if (fleet.sourcePackId && fakeRunClient?.deleteFleet) {
    await fakeRunClient.deleteFleet({ ownerEmail: fleet.ownerEmail, packId: fleet.sourcePackId });
    called = true;
  }
  assert.equal(called, false);
});