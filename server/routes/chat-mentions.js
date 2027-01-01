// @ 候选路由（conversation-multi-agent-ux D4）：GET /api/chat/mention-candidates。
//
// 鉴权不自带中间件——server.js 的 registerAuth(ctx) 挂在所有 /api 路由之前，
// 本路由复用这条全局闸（auth-on 无会话 401，auth-off 放行）。
//
// 候选数据源：ctx.getAgentPresets()（dsh preset 名录，与 presetsMessage 同源）
// + getFleetDatabase()（未归档 fleet 的 persona 成员）。

import { publicError } from "../../lib/error-redaction.js";
import { getFleetDatabase } from "./fleets-db.js";
import { rosterPresetId } from "../../dsh-profile.js";
import { buildMentionCandidates } from "../chat-mentions.js";

export function registerChatMentionRoutes(ctx) {
  const { app } = ctx;

  app.get("/api/chat/mention-candidates", async (_req, res) => {
    try {
      const presets =
        typeof ctx.getAgentPresets === "function" ? (await ctx.getAgentPresets()) ?? [] : [];
      // 隐藏规则与 ws.js presetsMessage 同源：隐藏角色的生成 preset 不进 @ 候选，
      // rosterPresetId 把 catalog agent id 折算成 preset id 再比对。
      const hiddenRosterIds = (ctx.db?.getHiddenAgents?.() ?? []).map((id) => rosterPresetId(id));
      const fleetDb = getFleetDatabase();
      const fleets = fleetDb.listFleets().map((f) => ({
        id: f.id,
        name: f.name,
        state: f.state,
        members: fleetDb.listMembers(f.id),
      }));
      const candidates = buildMentionCandidates({
        presets,
        fleets,
        currentPreset: ctx.currentPreset,
        hiddenRosterIds,
      });
      res.json({ candidates });
    } catch (err) {
      console.error("[chat-mentions] candidates error:", err.message);
      res.status(500).json(publicError(err));
    }
  });
}
