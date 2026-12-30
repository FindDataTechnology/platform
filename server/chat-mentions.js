// @ 角色候选与解析（conversation-multi-agent-ux D4，设计稿第 65–74 行）。
//
// 纯函数模块：数据源全部注入，`node --test server/chat-mentions.test.mjs` 直接
// 可判。两个职责：
//   1. 候选名录：已装 pack 声明的 preset + 用户自建 preset（隐藏规则与 ws.js
//      presetsMessage 同源）+ 未归档 fleet 的 persona 成员（cluster/tool/a2a
//      不可选）；
//   2. 解析：结构化 mentions 按 kind:id 去重，任一条不在名录 → 点名报错
//      （ws 据此回 error 且不产生任何回合，不静默丢弃让默认 agent 代答）。

import { isPersonaBackedTargetKind } from "./routes/fleets-db.js";

// Preset 名录的隐藏规则与 ws.js presetsMessage 同一口径：隐藏角色生成的
// preset 不出现在 @ 候选；当前 preset 恒保留（头部标签不降级为裸 id）。
export function filterVisiblePresets(presets, { currentPreset, hiddenRosterIds } = {}) {
  const hidden = new Set(hiddenRosterIds ?? []);
  if (hidden.size === 0) return presets ?? [];
  return (presets ?? []).filter((p) => p.id === currentPreset || !hidden.has(p.id));
}

// 从 fleet 行（{ id, name, state, members }）收集 persona 成员候选。
// 归档 fleet 跳过（ghost-post 守卫，同 fleet-chat-context.js）；auditor 与
// persona 入候选，cluster/tool/a2a 不可选；按标题寻址，重名时带上团队名。
export function buildMemberCandidates(fleets) {
  const out = [];
  for (const f of fleets ?? []) {
    if (!f || f.state === "archived") continue;
    for (const m of f.members ?? []) {
      if (!m || !isPersonaBackedTargetKind(m.targetKind)) continue;
      out.push({
        kind: "member",
        id: m.id,
        title: m.title,
        presetId: m.targetId,
        fleetTitle: f.name,
      });
    }
  }
  return out;
}

// 合并候选：preset 名录（隐藏规则过滤后）在前，fleet persona 成员在后。
export function buildMentionCandidates({ presets, fleets, currentPreset, hiddenRosterIds } = {}) {
  const presetCandidates = filterVisiblePresets(presets, { currentPreset, hiddenRosterIds }).map(
    (p) => ({ kind: "preset", id: p.id, title: p.name }),
  );
  return [...presetCandidates, ...buildMemberCandidates(fleets)];
}

// 解析并去重 mentions（按 kind:id，保留首次出现）。任一条不在候选名录 →
// { ok: false, code: "unknown_mention", mention }（点名该角色）；全部命中 →
// { ok: true, targets }（target 取名录条目，携带 presetId/fleetTitle）。
export function resolveMentionTargets({ mentions, candidates } = {}) {
  const byKey = new Map((candidates ?? []).map((c) => [`${c.kind}:${c.id}`, c]));
  const seen = new Set();
  const targets = [];
  for (const m of mentions ?? []) {
    const key = `${m.kind}:${m.id}`;
    if (seen.has(key)) continue;
    if (!byKey.has(key)) return { ok: false, code: "unknown_mention", mention: m };
    seen.add(key);
    targets.push(byKey.get(key));
  }
  return { ok: true, targets };
}
