/**
 * resolveAgentHarness — agent（pack 岗位）级 harness 层（add-agent-harness-layer D1）。
 *
 * 固定优先级：卡声明 > agent 声明 > 体量分层 > run 默认，返回
 * {harness, via, model}，via ∈ {card, agent, tiered, run}。agent 声明只填
 * 「卡未声明」这一空档——卡声明永远赢，agent 锁不死执行器。
 *
 * 纯函数：不读 manifest / 台账 / env，全部由调用方注入（D3）。`tiered` 为
 * null 时直接落到 run（sibling add-harness-tiering 未接也不报错）。`tiered`
 * 既收 tierHarnessForCard 的返回值 {harness, via}，也收裸 harness 名。
 */
export function resolveAgentHarness({ card, agent, tiered, run } = {}) {
  const pick = (v) => (typeof v === "string" && v.trim() ? v.trim() : null);
  const cardHarness = pick(card?.harness);
  if (cardHarness) return { harness: cardHarness, via: "card", model: pick(card?.model) };
  const agentHarness = pick(agent?.harness);
  if (agentHarness) return { harness: agentHarness, via: "agent", model: pick(agent?.model_family) };
  const tieredHarness = pick(typeof tiered === "string" ? tiered : tiered?.harness);
  if (tieredHarness) return { harness: tieredHarness, via: "tiered", model: null };
  return { harness: pick(run), via: "run", model: null };
}
