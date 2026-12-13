import test from "node:test";
import assert from "node:assert/strict";
import { proxyUpgrade } from "../gateway/proxy.js";

// 2026-12-04: a refusal value with no port reached proxyUpgrade, connect()
// threw synchronously and the uncaught exception killed the gateway. One bad
// upgrade must cost one socket, never the process.
function fakeSocket() {
  const calls = { destroyed: 0 };
  return { calls, destroy() { calls.destroyed += 1; }, once() {} };
}

test("upgrade target with no port is refused without throwing", () => {
  for (const target of [undefined, null, {}, { host: "127.0.0.1" }, { host: "127.0.0.1", port: 0 }]) {
    const socket = fakeSocket();
    assert.doesNotThrow(() => proxyUpgrade({}, socket, null, target), `target ${JSON.stringify(target)}`);
    assert.equal(socket.calls.destroyed, 1, "the socket is closed, not left open");
  }
});
