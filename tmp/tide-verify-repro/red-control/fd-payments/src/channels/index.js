// ── 渠道注册表：可用性如实说话 ────────────────────────────────────────────────
//
// 设计 D4 + spec「渠道或资质缺失如实不可用」：渠道不是「有 / 没有」的布尔，
// 而是「可用 / 不可用 + 可读原因」。未配置时的默认动作是**拒绝下单**，不是
// 回退成某个「已支付」的假状态。
//
// epay 永远注册（产品里就有这个渠道，缺的是商户配置）；stripe 显式列为
// 「v1 未交付」，避免一个不存在的适配器被误当成可用。
import { createEpayAdapter } from "./epay.js";

const KNOWN_UNAVAILABLE = new Map([
  ["stripe", "stripe 不在 v1 范围（design D4：先接 epay，Stripe 作海外可选）"],
]);

export function createChannels({ epay = null } = {}) {
  const adapters = new Map();
  adapters.set("epay", createEpayAdapter(epay ?? {}));

  const get = (name) => adapters.get(String(name ?? "")) ?? null;

  function availability(name) {
    const channel = String(name ?? "");
    const adapter = adapters.get(channel);
    if (adapter) return adapter.availability();
    if (KNOWN_UNAVAILABLE.has(channel)) {
      return { available: false, channel, reason: KNOWN_UNAVAILABLE.get(channel) };
    }
    return { available: false, channel, reason: `未注册的支付渠道：${channel || "(空)"}` };
  }

  function list() {
    const names = [...new Set([...adapters.keys(), ...KNOWN_UNAVAILABLE.keys()])].sort();
    return names.map((name) => availability(name));
  }

  return { get, availability, list };
}
