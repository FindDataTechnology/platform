// Chat WS turn-lifecycle: a failure early-exit of a dispatched turn must close
// it (fix-chat-ws-turn-lifecycle). The dispatch guard sets streaming
// synchronously; a bare `return` on "not ready" used to leave the session
// streaming forever, refusing every later prompt.

import test from "node:test";
import assert from "node:assert/strict";
import { failTurn } from "./ws.js";

test("failTurn surfaces the error AND closes the turn", () => {
  const events = [];
  let finished = null;
  const ctx = {
    sendToViewers: (sid, payload) => events.push([sid, payload]),
    finishTurn: (outcome, sid) => {
      finished = [outcome, sid];
    },
  };

  failTurn(ctx, "sid-9", "Agent is still initializing");

  assert.deepEqual(events, [["sid-9", { type: "error", message: "Agent is still initializing" }]]);
  // The negative example: without this call streaming stays true and the
  // session is wedged. finishTurn (not just the error send) is the load-bearing
  // half.
  assert.deepEqual(finished, ["error", "sid-9"]);
});
