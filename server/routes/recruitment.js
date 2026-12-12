// Recruitment write routes (recruitment-local-executor §6.6).
//
// PATCH /api/recruitment/application-intents/:id/verify — 用户标记「已核对」。
// 写 verification_note 列，不改原始 outcome（audit trail 只增）。
//
// store 尚未接线（§2.1 migration 交付前 ctx.recruitmentStore 为 null）：
// 未配置时返回 501，与 recruitment 其余端点一致的「未接线」语义。

export function registerRecruitmentRoutes(ctx) {
  const { app } = ctx;

  const store = ctx.recruitmentStore;

  app.patch("/api/recruitment/application-intents/:intentId/verify", (req, res) => {
    if (!store) return res.status(501).json({ error: "recruitment store not wired (§2.1 pending)" });
    const intentId = String(req.params?.intentId ?? "").trim();
    if (!intentId) return res.status(400).json({ error: "intentId is required" });
    const verificationNote = String(req.body?.verification_note ?? "").trim();
    if (!verificationNote) return res.status(400).json({ error: "verification_note is required" });
    // 只写 verification_note，不碰 outcome — 原始结果由审计链保真
    const result = store.recordVerification?.(intentId, verificationNote);
    if (!result?.ok) return res.status(result?.status ?? 404).json({ error: result?.error ?? "verification_failed" });
    res.json({ ok: true, intentId, verificationNote, outcome: result.outcome });
  });
}