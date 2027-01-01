// @generated-by: domain-pattern/surface-entry@0.5.0 module=_contract
export default {
  "schema": "domain-pattern-contract/v1",
  "domain": "yizuo-platform",
  "pattern": {
    "id": "surface-entry",
    "version": "0.5.0",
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
      },
      {
        "capability": "domain-pattern-engine",
        "purpose": "领域范式校验、pin 升级/迁移、模块契约物化与验收门评估统一走构造器，不另造第二套范式解释器"
      },
      {
        "capability": "orchestration-mode",
        "purpose": "长程任务按可版本化 Mode 契约编排，模式选择/校验/快照统一从注册表读取"
      },
      {
        "capability": "sprint-packetization",
        "purpose": "按蓝图/领域/模块边界切出互不重叠的工作包并在 18 槽并发池内调度"
      },
      {
        "capability": "acp-dispatch-policy",
        "purpose": "按 change 体量与现场信号选择 single/small-batch/goal-session 派发机制"
      },
      {
        "capability": "verification-bindings",
        "purpose": "故事场景到测试/证据的绑定与分片审计统一由验证清单内核仲裁"
      },
      {
        "capability": "work-narrative",
        "purpose": "Goal Loop/change/work/fleet 同源投影成人类看板与智能体上下文包，长程任务跨会话不丢上下文"
      },
      {
        "capability": "goal-gap-scan",
        "purpose": "从蓝图故事、OpenSpec change 与巡检缺口确定性扫描出目标轮次候选"
      },
      {
        "capability": "goal-loop",
        "purpose": "长程目标轮次、决策与执行适配复用平台 Goal Loop 账本与状态机"
      },
      {
        "capability": "ability-composition",
        "purpose": "按 Ability 组装范式交付能力包（contract+toolkit/components/dashboards），pack 仅按版本语义引用不复制实现"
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
    },
    {
      "id": "orchestration-mode-ready",
      "gate": "长程编排模式快照可解析且绑定了 Tide/Acp/Verify 平台能力"
    },
    {
      "id": "orchestration-story-ready",
      "gate": "领域蓝图有覆盖长程编排/自迭代/证据验收的 ready 故事"
    },
    {
      "id": "verification-bindings",
      "gate": "领域 ready 故事的场景已登记 verification/bindings 验证绑定"
    },
    {
      "id": "solution-iteration",
      "gate": "领域 solution-design 实例与确定性巡检闭环健康"
    },
    {
      "id": "ability-composition",
      "gate": "领域按能力组装范式声明 ability-kits 模块并绑定平台 ability-composition 能力"
    }
  ],
  "patrol": [
    "外链可达性巡检",
    "文案口径漂移检查"
  ],
  "migrations": [
    {
      "from": "0.4.0",
      "to": "0.5.0",
      "steps": [
        "试点域先运行 node scripts/domain-pattern-transition.mjs plan --pattern <id> --from 0.4.0 --to 0.5.0 生成按域隔离的过渡工作包（共享 map 由 integrator 串行写）",
        "运行 node scripts/domain-pattern-transition.mjs apply --domain <域> --pattern <id> --from 0.4.0 --to 0.5.0 --write 升级 pin、物化 ability-kits 骨架并登记 ability-composition 模块证据",
        "按领域蓝图故事补齐能力交付面（toolkit/components/dashboards）与 pack abilityId@range 语义引用、验证绑定分片",
        "运行 node scripts/domain-pattern.mjs verify --domain <域>、check-domain-patterns --strict、check-platform-capabilities 复核"
      ]
    },
    {
      "from": "0.3.0",
      "to": "0.4.0",
      "steps": [
        "升级蓝图 pin 到 surface-entry@0.4.0",
        "运行 apply --upgrade --scaffold --write 物化编排模块契约与骨架",
        "为编排模块登记平台能力绑定证据与 verification/bindings 场景绑定",
        "运行 node scripts/domain-orchestration.mjs verify --all 与 check:domain-patterns --strict 复核"
      ]
    },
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
