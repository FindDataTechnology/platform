// cron-store cron_updated consumption (fix-cron-state-interval-and-update-broadcast
// 3.1/3.2/4.1): the server broadcasts `cron_updated` after an in-place edit, but
// the store's switch had no matching case, so the default branch swallowed it —
// the row never refreshed and the edit form never saw an accepted-edit receipt.
//
// Runs under the repo's node unit lane (root node_modules provides zustand).

import { test } from "node:test";
import assert from "node:assert/strict";
import { useCronStore } from "../packages/core/src/store/cron-store.ts";

const job = (over = {}) => ({
  id: "j1",
  trigger: "schedule",
  type: "recurring",
  cron: "0 9 * * *",
  when: null,
  prompt: "before",
  target: { type: "persona", ref: null },
  preset: null,
  sessionId: null,
  sessionTitle: null,
  tz: null,
  status: "scheduled",
  state: null,
  error: null,
  paused: false,
  createdAt: "2026-12-04T00:00:00Z",
  lastRun: null,
  nextRun: null,
  missed: 0,
  history: [],
  ...over,
});

test("cron_updated upserts the row and records an accepted-edit marker", () => {
  useCronStore.setState({ jobs: [job()], lastAdded: null, lastUpdated: null, lastError: null });
  const edited = job({ prompt: "after", interval: { number: 2, unit: "hour" }, cron: null });
  useCronStore.getState().apply({ type: "cron_updated", job: edited });

  const s = useCronStore.getState();
  assert.equal(s.jobs.length, 1);
  assert.equal(s.jobs[0].prompt, "after");
  assert.deepEqual(s.jobs[0].interval, { number: 2, unit: "hour" });
  assert.ok(s.lastUpdated && s.lastUpdated.id === "j1");
  assert.equal(s.lastAdded, null, "an edit is not a creation receipt");
});

test("cron_updated adds a row that the store has not seen yet", () => {
  useCronStore.setState({ jobs: [], lastUpdated: null });
  useCronStore.getState().apply({ type: "cron_updated", job: job({ id: "new" }) });
  assert.deepEqual(useCronStore.getState().jobs.map((j) => j.id), ["new"]);
});
