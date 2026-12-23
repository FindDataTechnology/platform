// 验证岗浏览器取证用的种子服务：真实 node:http 进程 + 预置一笔完整账本流水，
// 让 ego-browser 能打开读面（/wallet/:owner、/reconcile/:owner）截到非空余额。
// 账本仍是内存实现；网关是文件 sink 替身（外部依赖 §8.2 环境门）。
import { appendFileSync } from "node:fs";
import { createPaymentsService, createServer } from "../../fd-payments/src/index.js";

const port = Number(process.env.PORT ?? 18739);
const sink = process.env.GATEWAY_SINK ?? null;

const gateway = {
  async adjustBalance(args) {
    if (sink) appendFileSync(sink, `${JSON.stringify({ at: new Date().toISOString(), ...args })}\n`);
    return { ok: true };
  },
};

const service = createPaymentsService({
  gateway,
  channels: {
    epay: { pid: "1001", key: "merchant-secret", gatewayUrl: "https://pay.test", notifyUrl: `http://127.0.0.1:${port}/channels/epay/notify` },
  },
});

await service.deposit({ owner: "alice", amount: 10000, dimension: "topup:epay", idempotencyKey: "seed:recharge:1", needsPush: true, gatewayUserId: 42 });
await service.debit({ owner: "alice", amount: 2000, dimension: "pack:p1", idempotencyKey: "seed:debit:1" });
await service.settleMarket({ settleId: "SEED-M1", buyer: "alice", price: 3000, shareRate: 0.3, supplier: "acme" });

const server = createServer({ service, allowUnauthenticated: true });
server.listen(port, "127.0.0.1", () => {
  console.log(`seeded listening ${port}`);
});
