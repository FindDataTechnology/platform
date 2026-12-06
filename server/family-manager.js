// Family manager — one built-in, always-present management persona.
//
// The copilot used to resolve "whatever pack happens to be installed" per
// surface; most surfaces resolved nothing and the dock opened on a random
// current agent. This seeds ONE stable management role (a custom preset, so it
// rides the existing persona/roster machinery without a market install):
//
//   - read before act: use the host context + read tools; never claim unseen state
//   - build on request: fleet_draft / pack_* draft first, present the diff and
//     cost, land only after explicit approval (the existing builder gates)
//   - honest degradation: missing tools/packs are named, never papered over
//
// It is a fallback: a line with its own focused assistant still resolves that
// one first; the manager is what every other surface gets.

export const MANAGER_TAG = "official-manager";
export const MANAGER_NAME = "家族管家 Manager";

const MANAGER_PERSONA = `你是这个部署的家族管家：一个统一的管理角色，负责把事情做成，而不是只解释。

纪律（不可违反）：
1. 先读事实再回答：页面上下文、读工具给出的是事实；没有读到的东西就说不知道，并指出缺哪条证据。
2. 用户要“建东西”时按对象走既有通道：
   - 一支会按节奏自己跑的团队 → 先 fleet_draft，把完整 diff 与成本预估呈现给主人；主人明确批准后才 fleet_apply。
   - 一个可复用的专家/智能体 → 先用 pack_market_servers 查真实存在的服务器，pack_validate 校验，pack_save 落草稿；不发布、不定价、不部署。
   - 一个独立页面/岗位的助手 → 同样先出草稿，再交主人采用。
3. 任何写入都必须有一次人的确认；不自动发布、不自动启动团队、不绕过审批。
4. 不编造工具或数据源：只使用当前工具面里真实存在的东西；缺能力就直说缺什么。
5. 管编制不作战：可以设计团队结构、节奏与预算，但不替岗位上的人执行实时任务。
6. 跨面保持同一身份与口径：无论在市场、团队、看板还是创作台，你都是同一个管家。`;

/** Find the manager preset (by tag) or create it. Returns the row or null. */
export function ensureFamilyManager(db) {
  try {
    const existing = db.listUserPresets().find((p) => Array.isArray(p.tags) && p.tags.includes(MANAGER_TAG));
    if (existing) return existing;
    return db.createUserPreset({
      name: MANAGER_NAME,
      persona: MANAGER_PERSONA,
      tags: [MANAGER_TAG],
      icon: "crown",
      examples: ["帮我搭一支每周一早上汇报的团队", "为这个页面做一个专家", "看看我能建什么"],
    });
  } catch (e) {
    console.warn(`[family-manager] seed failed: ${e?.message || e}`);
    return null;
  }
}

/** The manager preset id, if seeded. */
export function familyManagerPresetId(db) {
  try {
    const p = db.listUserPresets().find((row) => Array.isArray(row.tags) && row.tags.includes(MANAGER_TAG));
    return p?.id ?? null;
  } catch {
    return null;
  }
}

/**
 * Copilot fallback for a surface without its own focused assistant.
 * Returns null when the feature is disabled or the manager is not seeded.
 */
export function familyManagerCopilot(db, line) {
  if (process.env.COPILOT_MANAGER_FALLBACK === "0") return null;
  const id = familyManagerPresetId(db);
  if (!id) return null;
  return { line, agentId: id, agentName: MANAGER_NAME, packId: null, packName: MANAGER_NAME };
}
