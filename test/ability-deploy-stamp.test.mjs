// 部署戳：能力@版本@digest + 内核版本 + 宿主档案摘要，任何一项不符即拒跑。

import test from "node:test";
import assert from "node:assert/strict";
import { DEPLOY_STAMP_SCHEMA, STAMP_CODES, buildDeployStamp, hostProfileDigest, verifyDeployStamp } from "../lib/ability-deploy-stamp.js";

const ability = { id: "phone-farm", version: "1.2.0", digest: "sha256:phone1" };
const profile = { mountModes: ["service", "spawn"], isolation: "pod", warmPool: "warm" };

test("a stamp records ability, kernel version and the normalized host profile digest", () => {
  const built = buildDeployStamp({ ability, kernelVersion: "2.1.0", hostProfile: profile, hostId: "wanxing-pool-1" });
  assert.equal(built.ok, true);
  assert.equal(built.stamp.schema, DEPLOY_STAMP_SCHEMA);
  assert.equal(built.stamp.kernelVersion, "2.1.0");
  assert.equal(built.stamp.hostProfileDigest, hostProfileDigest(profile));
  assert.equal(verifyDeployStamp(built.stamp, { ability, kernelVersion: "2.1.0", hostProfile: profile }).ok, true);
});

test("host profile digest ignores key order but not declarations", () => {
  assert.equal(hostProfileDigest({ isolation: "pod", warmPool: "warm" }), hostProfileDigest({ warmPool: "warm", isolation: "pod" }));
  assert.notEqual(hostProfileDigest({ isolation: "pod" }), hostProfileDigest({ isolation: "cell" }));
});

test("a kernel version skew blocks the run with ability_kernel_mismatch", () => {
  const { stamp } = buildDeployStamp({ ability, kernelVersion: "2.1.0", hostProfile: profile });
  const r = verifyDeployStamp(stamp, { ability, kernelVersion: "2.2.0", hostProfile: profile });
  assert.equal(r.ok, false);
  assert.equal(r.code, STAMP_CODES.KERNEL);
  assert.match(r.errors[0].message, /不锁步/);
});

test("a rewritten digest blocks with ability_digest_mismatch", () => {
  const { stamp } = buildDeployStamp({ ability, kernelVersion: "2.1.0", hostProfile: profile });
  const r = verifyDeployStamp(stamp, { ability: { ...ability, digest: "sha256:tampered" }, kernelVersion: "2.1.0", hostProfile: profile });
  assert.equal(r.code, STAMP_CODES.DIGEST);
});

test("a version bump blocks with ability_version_mismatch", () => {
  const { stamp } = buildDeployStamp({ ability, kernelVersion: "2.1.0", hostProfile: profile });
  const r = verifyDeployStamp(stamp, { ability: { ...ability, version: "1.3.0" }, kernelVersion: "2.1.0", hostProfile: profile });
  assert.equal(r.code, STAMP_CODES.VERSION);
});

test("deploying onto a host without the declared capability blocks with ability_host_profile_mismatch", () => {
  const { stamp } = buildDeployStamp({ ability, kernelVersion: "2.1.0", hostProfile: profile });
  const localCell = { mountModes: ["resident"], isolation: "cell" };
  const r = verifyDeployStamp(stamp, { ability, kernelVersion: "2.1.0", hostProfile: localCell });
  assert.equal(r.code, STAMP_CODES.HOST_PROFILE);
});

test("building a stamp without a kernel version is refused: no unstamped deploy", () => {
  const built = buildDeployStamp({ ability, kernelVersion: "", hostProfile: profile });
  assert.equal(built.ok, false);
  assert.equal(built.code, STAMP_CODES.INVALID);
});

test("a malformed stamp is refused before any field comparison", () => {
  assert.equal(verifyDeployStamp(null, { ability, kernelVersion: "2.1.0" }).code, STAMP_CODES.INVALID);
  assert.equal(verifyDeployStamp({ schema: "stamp/0" }, { ability, kernelVersion: "2.1.0" }).code, STAMP_CODES.INVALID);
});
