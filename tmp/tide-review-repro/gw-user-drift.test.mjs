// 复现：同一 deposit 幂等键，首次 gatewayUserId=42 推网关失败；重放改成 43。
// 期望：拒绝（同一笔钱的额度去向不能被静默改写）。
// 实际（HEAD）：intend 命中旧挂账行（身份不比 gateway_user_id），重试把额度推到 42。
import { test } from "node:test";
import assert from "node:assert/strict";
import { createPaymentsService, createMemoryStore } from "../../fd-payments/src/index.js";

test("deposit 重放换 gatewayUserId 不得静默改推给旧账号", async () => {
  const calls = [];
  let fail = true;
  const gateway = {
    async adjustBalance(args) {
      calls.push(args);
      if (fail) throw new Error("gateway down");
      return { ok: true };
    },
  };
  const service = createPaymentsService({ store: createMemoryStore(), gateway, channels: { epay: {} } });
  const first = await service.deposit({ owner: "alice", gatewayUserId: 42, amount: 10_00, idempotencyKey: "topup:x", needsPush: true });
  console.log("first:", JSON.stringify(first.quota), "calls:", JSON.stringify(calls));
  assert.equal(first.quota.status, "pending");

  fail = false;
  const replay = await service.deposit({ owner: "alice", gatewayUserId: 43, amount: 10_00, idempotencyKey: "topup:x", needsPush: true });
  console.log("replay:", JSON.stringify(replay.quota), "calls:", JSON.stringify(calls));
  // 断言：重放不能把额度推给与「本次请求/首次请求」不同的账号
  const users = calls.map((c) => c.userId);
  console.log("pushed users:", users);
  assert.ok(!users.includes(42) || !replay.replayed && users.includes(43), `重放改 43 后仍推给了 42：${JSON.stringify(calls)}`);
});
