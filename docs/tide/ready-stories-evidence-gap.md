# ready 故事的证据缺口分类（2026-12-17 审计）

## 结论先说

194 条 ready 故事里，**只有 24 条的判据锚在本地可机检面**（CLI 输出/文件/命令退出码）。
其余 170 条的判据锚在**服务行为、真机会话、跨仓实现**——机器判不了，强行写探针
只能得到「文件里有没有这句话」这种浅证据，会**降低**判据质量而不是提高。

## 三类划分

| 类型 | 条数 | 要什么证据 | 谁来做 |
|---|---|---|---|
| A. 判据锚本地可机检 | 24 | 探针（已验证大部分） | 我，已完成 22 域 |
| B. 判据自述「目标行为/今天只有注解」 | 2 | 先实现能力，再谈证据 | 排期开发 |
| C. 锚服务行为/真机/跨仓 | 168 | 真机验收 / 服务实测 / 跨仓锚 | 需要人或有权限的环境 |

## C 类的三个子形态（抽样看）

1. **真机会话**（career 的 BOSS 投递、serious-social 的语音会议）：
   需要真账号登录 + 真实交互，探针做不了——只能人验收或 browser-steps（但要真登录态）。
2. **服务实测**（wanxing 的驻留/计量、ops 的节点健康）：
   需要对活着的集群跑命令，本地探针只能判「脚本在不在」。
3. **跨仓实现**（career 的 jobseeker-presets、wire 的 onboarding 文档）：
   已用跨仓路径探针覆盖了「声明面」；实现面需在各自仓做。

## 已完成的域（22 个探针域）

data-ontology / bench / yongyi / facet-core / serious-text / sentiment-analysis /
video-creation / commitment-market / ecommerce / mobile-cloud-dev / gov-politics /
marketing / ops / ai-chat-facility / deploy-substrate / career / tide-dashboard /
yizuo / serious-social + 早期 3 域。

## 真缺口（不是证据问题，是实现问题）

- career：`us-h-seeker-choose-path.acc-h-path-1`——router 未提竞契升级路径（蓝图要两条路，现状一条）
- serious-social：三个蓝图声明的 change 从未建目录（copresence / im-bridge / guest-lane）
- ops：28 个服务仍单节点钉死、告警未全切 IM、无恢复演练记录（判据自述的当前红）
- mobile-cloud-dev：iOS 无 mp4/simctl flow、miniapp 无 devtools 自动化

## 建议的推进顺序

1. **A 类做完**（24 条，接近完成）
2. **C 类里的「服务实测」**：写集群内探针（有 kubectl 权限就能做），比本地探针诚实
3. **真缺口**按产品优先级排期——这些不是证据问题，是要不要做的问题
