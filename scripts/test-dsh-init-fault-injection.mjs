// Unit contract for the test-only dsh boot fault injector.
//
// The live 4.3 drill depends on three properties this file pins:
//   1. unset/0 is inert (production stays byte-identical),
//   2. DSH_INIT_FAIL_ONCE=1 throws EXACTLY once (retry must not hit it again),
//   3. the injected message is a shape the boot-retry classifier calls transient
//      (otherwise the ladder would give up and never re-enter initDshAgent).
import assert from "node:assert/strict";
import {
  maybeFailDshInitOnce,
  resetDshInitFailureInjectionForTest,
} from "../server/init-fault-injection.js";
import { isTransientRuntimeInitError } from "../server/runtime-boot.js";

resetDshInitFailureInjectionForTest();

// 1. Default off.
assert.doesNotThrow(() => maybeFailDshInitOnce({}), "unset flag must be inert");
assert.doesNotThrow(() => maybeFailDshInitOnce({ DSH_INIT_FAIL_ONCE: "0" }), "0 must be inert");

// 2. Armed: exactly one throw.
let first = null;
try {
  maybeFailDshInitOnce({ DSH_INIT_FAIL_ONCE: "1" });
} catch (err) {
  first = err;
}
assert.ok(first, "armed injector must throw");
assert.match(String(first?.message), /timed out/i, "message must name the handshake timeout");
assert.equal(first?.code, "DSH_INIT_FAIL_ONCE");
assert.doesNotThrow(() => maybeFailDshInitOnce({ DSH_INIT_FAIL_ONCE: "1" }), "second call must be disarmed");

// 3. The retry ladder must classify it as transient.
assert.equal(isTransientRuntimeInitError(first), true, "injected error must be retryable");

// 4. Reset re-arms (test isolation only).
resetDshInitFailureInjectionForTest();
assert.throws(() => maybeFailDshInitOnce({ DSH_INIT_FAIL_ONCE: "1" }), /timed out/i);

console.log("test-dsh-init-fault-injection: 6 assertions passed");
