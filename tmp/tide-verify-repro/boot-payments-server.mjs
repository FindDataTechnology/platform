// 验证岗真实进程壳：把 fd-payments 的 node:http 服务起成一个**独立 OS 进程**，
// 供 e2e-real-process.mjs 用真 TCP 驱动（不是 api.handle 直调）。
//
// 网关是外部依赖（§8.2 环境门），这里用「文件 sink + 文件故障开关」做可核验的替身：
// 每次 adjustBalance 追加一行 JSON 到 GATEWAY_SINK；GATEWAY_DOWN_FLAG 存在时抛错，
// 用来演练「桥失败挂账 → 重试补齐」。替身只模拟网关，不模拟账本。
import { appendFileSync, existsSync } from "node:fs";
import { createPaymentsService, createServer } from "../../fd-payments/src/index.js";

const port = Number(process.env.PORT ?? 18737);
const sink = process.env.GATEWAY_SINK;
const downFlag = process.env.GATEWAY_DOWN_FLAG;

if (!sink) throw new Error("GATEWAY_SINK is required");

const gateway = {
  async adjustBalance(args) {
    if (downFlag && existsSync(downFlag)) throw new Error("gateway down (E2E fault injection)");
    appendFileSync(sink, `${JSON.stringify({ at: new Date().toISOString(), ...args })}\n`);
    return { ok: true };
  },
};

const service = createPaymentsService({
  gateway,
  channels: {
    epay: {
      pid: "1001",
      key: "merchant-secret",
      gatewayUrl: "https://pay.test",
      notifyUrl: `http://127.0.0.1:${port}/channels/epay/notify`,
    },
  },
});

const server = createServer({ service, allowUnauthenticated: true });
server.listen(port, "127.0.0.1", () => {
  console.log(`listening ${port}`);
});
