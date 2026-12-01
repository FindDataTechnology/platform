# Tasks

## 1. 组件：persona 字段补引导

- [x] 1.1 `web/src/components/studio/AgentBucketsEditor.tsx`：把 persona `<Textarea>` 包进 `<Field label={t("studio.agent.persona")}>`；Textarea 加 `placeholder={t("studio.agent.personaPlaceholder")}`；Field 下加一行 `<p className="text-[11px] text-muted-foreground">{t("studio.agent.personaHint")}</p>`。不改 onChange/值绑定。

## 2. i18n 五语

- [x] 2.1 `web/src/locales/{zh-CN,en,ja,es,fr}/common.json` 的 `studio.agent` 块各补 `persona` / `personaPlaceholder` / `personaHint` 三条（zh 主轨见 design D2；en/ja/es/fr 同义）。

## 3. 验收（真浏览器）

- [x] 3.1 真机：Studio 打开 agent 文档 →「角色」卡 persona 有标签「角色设定」+ 占位提示 + 一行 hint（非裸框）。
- [x] 3.2 输入照旧落 `agents[].persona`（保存/铸造不报错）；AI 起草采用 persona 后文本正确落入该框。
- [x] 3.3 五语切换：persona 三条文案齐全，无缺键。

## Workflow follow-up

- 归档：`openspec archive studio-persona-guidance`（先 sync delta 到 `openspec/specs/agent-builder-workspace`）。