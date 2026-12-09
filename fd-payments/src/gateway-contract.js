// ── 额度桥的网关契约（生产 = createSub2apiClient 的薄适配）────────────────────
//
// 本 change 不做真实网络调用：网关以注入对象进入，桥只认这一个动作：
//
//   adjustBalance({ userId, amountUsd, operation, idempotencyKey })
//     · operation: "add" | "subtract"
//     · amountUsd: "1.00"（字符串，两位小数——与 lib/sub2api-admin.js 的调用签名一致）
//     · idempotencyKey: 稳定键 = `push:<账本幂等键>`，重试沿用同一个键，
//       所以「桥调用了一次但响应丢了」也不会在网关侧加两次额度。
//
// 生产接线（本 change 范围外，见 README「TODO / follow-up」）：
//   createQuotaBridge({ gateway: { adjustBalance: (a) => createSub2apiClient(cfg).adjustBalance(a) } })
// owner → sub2api userId 的解析（billingAccount 缓存）仍属生产侧；解析不出来时
// 挂账行会带着原因停在 pending，读面可见，不会静默丢额度。
import { paymentsError } from "./errors.js";

export function assertGatewayShape(gateway) {
  if (!gateway || typeof gateway.adjustBalance !== "function") {
    throw paymentsError(
      "gateway-misconfigured",
      "缺少网关适配器：需要 { adjustBalance({userId, amountUsd, operation, idempotencyKey}) }",
    );
  }
  return gateway;
}
