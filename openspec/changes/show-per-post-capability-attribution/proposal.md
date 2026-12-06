# Proposal: show-per-post-capability-attribution

团队能力面要能回答它声称的问题——「各岗实际拿到了什么」：并集每条条目保留
全部贡献岗位（`memberRefs`），读面可按岗位解析，前端承诺与实现一致。

本 change 在能力层修两处：先验（`deriveCapabilities` team 视图）把归属记在
包装数组上，物化时却吐 entry 首次注入的 detail——第二个及之后的贡献者静默
丢失；成员未解析项只进 seen、从不物化，团队面的 unresolved 恒为空。