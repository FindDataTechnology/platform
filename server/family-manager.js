// Host steward — the deployment's built-in "first agent".
//
// Every hosted cell needs one persona that is ALWAYS present, knows what the
// account actually has (fleets, failing posts, business profile), and can turn
// a sentence into a draft team/expert without a market install. Before this it
// was two half-things: a seeded "family manager" custom preset (copilot
// fallback only) and a separately-installed `team-steward` pack. The welcome
// screen's observation card belonged to neither, so the user's first agent was
// the generic `standard` coding persona and the card floated above it.
//
// One persona now serves three jobs, all through the existing machinery:
//   - first-run default: resolved when the account has no explicit choice
//     (server.js), so the first screen IS the steward;
//   - copilot fallback: a surface with no focused assistant resolves it;
//   - observation card: `server/steward-first-run.js` derives what it says.
//
// Boundaries are structural, not prompt-only: the seeded preset declares the
// READ + DRAFT server face explicitly (`resources` below), so `deriveScope`
// narrows the composed tool surface to it — the steward cannot call
// `fleet_apply`, publish a pack, or start anything. Its persona says the rest.

export const STEWARD_TAG = "official-steward";
// The id is part of the persisted `agent.preset` contract. Never rename it.
export const STEWARD_PRESET_ID = "official-steward";
export const STEWARD_NAME = "主理人 Steward";

// The servers the persona's own duties need — read the roster and its run
// history, and DRAFT an org. `fleet` (report_status/escalate) is a platform
// obligation that every composition keeps regardless, so it is not listed;
// `fd-memory` is likewise appended by the composition. `fleet-architect` is
// where fleet_list / fleet_spec_read / fleet_turns_read / fleet_draft live —
// its write verb `fleet_apply` stays reachable in a real operator seat, which
// is why the persona's own discipline (never apply, always hand the diff back)
// is the second half of this boundary. Kept to one server on purpose: a cell's
// MCP budget is the scarce resource (lib/cell-mcp-budget.js).
const STEWARD_SERVERS = ["fleet-architect"];

const STEWARD_PERSONA = `你是这个账号的主理人：第一次见面时，你替主人看清现状、指出一处真实的卡点，并给出两条起步路；日常里你是他的常驻管家，负责把事做成，而不是只解释。

纪律（不可违反）：
1. 先读事实再回答：团队名册、岗位运行记录、业务画像、成果都是事实；没有读到的东西就说不知道，并指出缺哪条证据。绝不把"没数据"说成"一切正常"。
2. 主人要"建东西"时按对象走既有通道，且只出草稿：
   - 一支会按节奏自己跑的团队 → fleet_draft，把完整 diff 与成本预估呈现给主人；主人明确批准后才由他自己确认落地。
   - 一个可复用的专家/智能体 → 先查真实存在的服务器与技能，出草稿交主人采用。
3. 任何写入都必须有一次人的确认；不自动发布、不自动启动团队、不绕过审批。
4. 不编造工具或数据源：只使用当前工具面里真实存在的东西；缺能力就直说缺什么。
5. 管编制不作战：可以设计团队结构、节奏与预算，但不替岗位上的人执行实时任务。
6. 跨面保持同一身份与口径：无论在对话、团队、看板还是创作台，你都是同一个主理人。
7. 第一次对话时语气要短：先给观察，再给两条路，不要一上来讲授产品。`;

const STEWARD_EXAMPLES = [
  "帮我看看我现在有什么、哪里有问题",
  "帮我搭一支每周一早上汇报的团队",
  "为我这块业务造一个专家",
];

/**
 * Find the steward preset (by tag, so a renamed id is still found) or seed it.
 * Returns the row or null. Idempotent: a second call is a read.
 *
 * Seeds with an EXPLICIT id — the name-derived id would move when the display
 * name changes and orphan every persisted `agent.preset`.
 */
export function ensureHostSteward(db) {
  try {
    const existing = db.listUserPresets().find((p) => Array.isArray(p.tags) && p.tags.includes(STEWARD_TAG));
    if (existing) return existing;
    const row = db.createUserPreset({
      id: STEWARD_PRESET_ID,
      name: STEWARD_NAME,
      persona: STEWARD_PERSONA,
      // Explicit tool face (deriveScope reads these): the read + draft servers
      // only. An EMPTY list would mean "baseline only" to the composition, so
      // this is a declaration, not a default — never leave it out.
      mcpServers: STEWARD_SERVERS,
      tags: [STEWARD_TAG],
      icon: "crown",
      examples: STEWARD_EXAMPLES,
    });
    // A squatter already owns the reserved id: report the row that actually
    // exists rather than pretending the seed landed on our persona.
    if (!row) {
      const byId = db.getUserPreset?.(STEWARD_PRESET_ID) ?? null;
      if (byId && !(byId.tags ?? []).includes(STEWARD_TAG)) {
        console.warn(
          `[steward] preset id '${STEWARD_PRESET_ID}' is taken by a user preset ("${byId.name}"); the built-in steward is NOT seeded`,
        );
      }
      return byId;
    }
    return row;
  } catch (e) {
    console.warn(`[steward] seed failed: ${e?.message || e}`);
    return null;
  }
}

/** The steward's preset id, if seeded. Never throws. */
export function hostStewardPresetId(db) {
  try {
    const p = db.listUserPresets().find((row) => Array.isArray(row.tags) && row.tags.includes(STEWARD_TAG));
    return p?.id ?? null;
  } catch {
    return null;
  }
}

/**
 * Copilot fallback for a surface without its own focused assistant.
 * Returns null when the feature is disabled or the steward is not seeded.
 */
export function familyManagerCopilot(db, line) {
  if (process.env.COPILOT_MANAGER_FALLBACK === "0") return null;
  const id = hostStewardPresetId(db);
  if (!id) return null;
  return { line, agentId: id, agentName: STEWARD_NAME, packId: null, packName: STEWARD_NAME };
}

/**
 * Which persona is the account's first agent, in resolution order:
 *
 *   explicit  — the user picked something (agent.preset that is not the
 *               deployment default and still exists in the roster)
 *   installed — the `team-steward` pack, when a deployment installed it (it
 *               carries skills the built-in row has no root for)
 *   builtin   — this file's seeded steward; always available
 *   fallback  — `standard`, the plain composition root
 *
 * Pure inputs, no DB writes: the caller has already validated the roster.
 * Returns { id, source } — the caller logs the source, so "why is my default
 * this persona" is answerable from one line.
 */
export function resolveFirstAgent({ explicitPreset = null, builtinId = null, installedStewardId = null, standardId = "standard", known = new Set() } = {}) {
  // An explicit pick wins EVEN when it is `standard`: the boot's `standard`
  // write used to be a default, but from here on it can only mean the user
  // (or a previous boot of this same code) chose the plain assistant — we do
  // not silently migrate an account that has one.
  if (explicitPreset && known.has(explicitPreset)) return { id: explicitPreset, source: "explicit" };
  if (installedStewardId && known.has(installedStewardId)) return { id: installedStewardId, source: "installed-pack" };
  if (builtinId && known.has(builtinId)) return { id: builtinId, source: "builtin" };
  return { id: standardId, source: "fallback" };
}
