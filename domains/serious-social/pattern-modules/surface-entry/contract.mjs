// @generated-by: domain-pattern/surface-entry@0.2.0 module=_contract
export default {
  "schema": "domain-pattern-contract/v1",
  "domain": "serious-social",
  "pattern": {
    "id": "surface-entry",
    "version": "0.2.0",
    "name": "展示入口型"
  },
  "applies_when": [
    "领域当前以入口页、能力清单、外链导航为主",
    "无复杂数据面或交易/执行链路，或尚未建设",
    "需要保证对外口径与链接真实可达"
  ],
  "blueprint_requires": [
    "入口定位与目标用户",
    "能力清单与对应链接/状态",
    "对外口径（统一命名与描述）"
  ],
  "frontend": {
    "pages": [
      "入口页（能力清单 + 外链 + 状态）"
    ],
    "principles": [
      "每个外链标注真实状态（可用/建设中/不可达），不夸大",
      "能力描述与仓库事实一致，不编造能力"
    ],
    "i18n": "文案走平台多语言机制"
  },
  "abilities": {
    "domains": [
      "入口展示（只读）"
    ],
    "contract_fields": [
      "能力条目名称、说明、链接、状态"
    ],
    "gates": [
      "链接真实可达或有明确状态"
    ],
    "permissions": [
      "公开只读"
    ]
  },
  "data_integration": [
    "能力清单与仓库能力事实保持同步"
  ],
  "verification": [
    {
      "id": "link-reachable",
      "gate": "列出的外链逐一可达或标注不可用及原因"
    },
    {
      "id": "copy-fact-check",
      "gate": "对外口径与仓库事实核对一致"
    }
  ],
  "patrol": [
    "外链可达性巡检",
    "文案口径漂移检查"
  ],
  "migrations": [
    {
      "to": "retrieval-catalog / analysis-workbench / execution-tooling",
      "rule": "领域升级为完整形态时按目标范式重新 plan/apply/verify，入口页并入目标范式页面树"
    }
  ]
};
