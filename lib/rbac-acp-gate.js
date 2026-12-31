// ── ACP 会话目录读改闸（agent-rbac us-rbac-local-directory 运行时接线）─────────
//
// facet 宿主把这一份适配器交给 AcpChatSession：会话收到 ACP 的
// `fs/read_text_file` / `fs/write_text_file` 时走 #fsGate → 这里的 authorize。
//
// 为什么单独抽出来：fs 裁决必须走 evaluateDirAccess（而不是裸 evaluate），
// 只有它会在岗位声明从 rw 降成 ro 后把 reason/policyId 指向那条降级后的声明
// （us-rbac-local-directory A2）；裸 evaluate 只会给「岗位声明收窄」的泛化理由，
// 且 policyId 取的是第一条岗位声明而不是管着该路径的那条。每条裁决落
// rbacStore.recordDecision（含 channel），先落库再返回，保证「被拒并留下决策记录」
// 在调用方拿到结果的同一时刻已经可查。
//
// 纯函数适配器，无 DB / 无 env。

import { decisionRecord } from "./rbac-decision.js";
import { evaluateDirAccess } from "./rbac-directory.js";

/**
 * @param {object} input
 * @param {object} input.store      RBAC 存取层（需要 livePolicies()，可选 recordDecision()）
 * @param {Function|object} input.principal 当前会话主体或返回主体的函数
 * @param {string} [input.channel]  决策记录 channel（默认 acp-chat）
 */
export function createAcpChatRbac({ store, principal, channel = "acp-chat" } = {}) {
  if (!store || typeof store.livePolicies !== "function") {
    throw new TypeError("createAcpChatRbac requires a rbac store with livePolicies()");
  }
  const resolvePrincipal = typeof principal === "function" ? principal : () => principal ?? null;
  return {
    principal: resolvePrincipal,
    async authorize({
      principal: explicitPrincipal = null,
      action,
      resource = null,
      path = null,
      defaultEffect = "deny",
      context = null,
      channel: callChannel = channel,
    } = {}) {
      const who = explicitPrincipal ?? resolvePrincipal();
      const policies = await store.livePolicies().catch(() => []);
      const out = evaluateDirAccess({
        principal: who,
        action,
        path,
        resource,
        policies,
        defaultEffect,
        context,
      });
      if (typeof store.recordDecision === "function") {
        const base = out.decision ?? {};
        const record = decisionRecord(
          { ...base, policyId: out.policyId ?? base.policyId ?? null, reason: out.reason ?? base.reason ?? null },
          { channel: callChannel },
        );
        try {
          await store.recordDecision(record);
        } catch {
          /* 审计写失败不翻转本笔裁决结果 */
        }
      }
      return { decision: out.allowed === true, verdict: out.verdict, reason: out.reason, policyId: out.policyId ?? null };
    },
  };
}