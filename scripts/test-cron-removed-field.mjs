// Red/green guard for the cron_removed field contract.
//
// The server emits `cron_removed` from two places: cron.js's broadcast and
// server/ws.js's direct reply to the requester. The shared store
// (packages/core/src/store/cron-store.ts) is the single consumer for web,
// miniapp and app. If the store filters on a field the producers do not send,
// the removed row never leaves the list.
//
// This asserts the whole seam on the field name the protocol now declares:
// apply a `cron_removed` carrying `jobId` and the matching row MUST disappear.
// Before the fix the reducer read `m.id`, so `m.jobId` was undefined and the
// filter kept every row — this test is RED until the field is aligned.
import { test } from "node:test";
import assert from "node:assert/strict";

import { useCronStore } from "../packages/core/src/store/cron-store.ts";

test("cron_removed carrying jobId drops the row from the shared store", () => {
  useCronStore.setState({
    jobs: [
      { id: "job-a", prompt: "a" },
      { id: "job-b", prompt: "b" },
    ],
  });

  useCronStore.getState().apply({ type: "cron_removed", jobId: "job-a" });

  const remaining = useCronStore.getState().jobs.map((j) => j.id);
  assert.deepEqual(remaining, ["job-b"], "the removed job must be gone, the other kept");
});
