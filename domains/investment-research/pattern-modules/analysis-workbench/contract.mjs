// @generated-by: domain-pattern/analysis-workbench@0.2.0 module=_contract
export default {
  "schema": "domain-pattern-contract/v1",
  "domain": "investment-research",
  "pattern": {
    "id": "analysis-workbench",
    "version": "0.2.0",
    "name": "分析决策型"
  },
  "applies_when": [
    "用户核心动作是分析、比较、评估、形成判断",
    "结论需要可复核：给出依据、口径、计算过程或校准证据",
    "需要持续跟踪对象或指标的变化"
  ],
  "blueprint_requires": [
    "分析对象与关键指标定义（口径、时间范围、单位）",
    "数据源与 schema 说明",
    "典型分析任务与期望产出（报告/图表/评级/建议）",
    "可复核要求：哪些结论必须能追到原始数据与计算"
  ],
  "frontend": {
    "pages": [
      "工作台（筛选/对象选择 + 图表 + 结论区）",
      "报告/详情页（结论、依据、口径、更新时间）"
    ],
    "principles": [
      "每个数字与结论都能点开到依据（数据来源、口径、计算）",
      "图表与表格可切换，图表不替代可核对的明细",
      "分析结果标明时间范围与口径版本"
    ],
    "i18n": "文案走平台多语言机制"
  },
  "abilities": {
    "domains": [
      "数据接入与规范化",
      "指标计算/分析（纯函数优先，可复跑）",
      "报告生成与导出"
    ],
    "contract_fields": [
      "输入数据版本与口径版本",
      "输出含结论、依据引用、可信度/局限说明"
    ],
    "gates": [
      "分析 Ability 有可复核样例且结果可复跑",
      "基准/校准记录齐备"
    ],
    "permissions": [
      "分析任务按登录态与配额控制；敏感数据按权限过滤"
    ]
  },
  "data_integration": [
    "数据源经平台数据/MCP/连接器接入",
    "分析结果与原始数据版本可关联追溯"
  ],
  "verification": [
    {
      "id": "reproducible-sample",
      "gate": "至少 2 个可复核样例从原始数据到结论全链路可复跑"
    },
    {
      "id": "evidence-chain",
      "gate": "结论可追到依据与口径"
    },
    {
      "id": "calibration",
      "gate": "基准/校准证据存在且与当前版本一致"
    },
    {
      "id": "freshness",
      "gate": "数据与计算结果的更新时间可查"
    }
  ],
  "patrol": [
    "数据源新鲜度与样例回归",
    "结论依据链完整性巡检"
  ],
  "migrations": []
};
