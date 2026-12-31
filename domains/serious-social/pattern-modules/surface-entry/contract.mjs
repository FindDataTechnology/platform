// @generated-by: domain-pattern/surface-entry@0.3.0 module=_contract
export default {
  "schema": "domain-pattern-contract/v1",
  "domain": "serious-social",
  "pattern": {
    "id": "surface-entry",
    "version": "0.3.0",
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
  "platform_bindings": {
    "schema": "platform-bindings/v1",
    "required": [
      {
        "capability": "ability-store",
        "purpose": "入口能力清单与状态从平台能力目录读取，不手写漂移"
      },
      {
        "capability": "ability-manifest",
        "purpose": "入口展示的能力条目按平台 manifest 口径生成"
      },
      {
        "capability": "artifact-ledger",
        "purpose": "链接检查与文案核对证据经统一产物账本留档"
      },
      {
        "capability": "ability-i18n",
        "purpose": "入口页文案走平台多语言机制"
      }
    ],
    "conditional": [
      {
        "capability": "notification-router",
        "when": "入口状态变化需要通知维护者时",
        "purpose": "通知必须经平台 router 与渠道 provider 发送"
      }
    ],
    "forbidden_reimplementations": [
      "手写静态能力清单且长期与 ability-store/domains.json 漂移",
      "自建链接探测与证据账本代替 artifact-ledger",
      "自建文案翻译机制代替 ability-i18n"
    ]
  },
  "verification": [
    {
      "id": "link-reachable",
      "gate": "列出的外链逐一可达或标注不可用及原因"
    },
    {
      "id": "copy-fact-check",
      "gate": "对外口径与仓库事实核对一致"
    },
    {
      "id": "platform-bindings",
      "gate": "领域模块必须绑定并复用范式声明的平台公共能力，且绑定证据有效"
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
    },
    {
      "from": "0.2.0",
      "to": "0.3.0",
      "steps": [
        "为每个模块 implementation.json 增加 platform_bindings 能力绑定及证据路径",
        "运行 apply --upgrade --scaffold --write 升级 pin 并重写 contract.mjs",
        "运行 verify --domain <id> 与 check-domain-patterns --strict 复核 platform-bindings 门"
      ]
    }
  ]
};
