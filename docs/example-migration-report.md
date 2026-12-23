# 迁移台账

- 迁移时契约：0.7.0（5558353f75010c89）
- 当前契约：0.9.0（3d32e8757ee66c74）
- 迁移包：ds-migrate v1.0.0
- 已记录轮次：17

> ⚠ 台账记录的契约是 0.7.0，当前已是 0.9.0：映射可能已经漂了，先重跑 scan + plan 再判断。

| 文件 | 状态 | 组件元素 | 自动动作 | 阻塞 | 尝试 | 闸门 | 首个阻塞原因 |
|---|---|---|---|---|---|---|---|
| src/App.tsx | verified | 3 | 0 | 0 | 1 | lint 0 / tsc 0 | — |
| src/pages/Preferences.tsx | verified | 3 | 0 | 0 | 1 | lint 0 / tsc 0 | — |
| src/pages/Reports.tsx | clean | 4 | 0 | 0 | 0 | lint 0 / tsc 0 | — |
| src/pages/Servers.tsx | verified | 11 | 0 | 0 | 1 | lint 0 / tsc 0 | — |

合计 4 个文件：verified 3 / clean 1

