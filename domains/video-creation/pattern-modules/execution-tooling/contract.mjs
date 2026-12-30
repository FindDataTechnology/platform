// @generated-by: domain-pattern/execution-tooling@0.2.0 module=_contract
export default {
  "schema": "domain-pattern-contract/v1",
  "domain": "video-creation",
  "pattern": {
    "id": "execution-tooling",
    "version": "0.2.0",
    "name": "执行工具型"
  },
  "applies_when": [
    "用户核心动作是提交任务或素材，得到一个产物（文档、代码、视频等）",
    "执行过程有副作用，需要权限、沙箱、配额与可追溯回执",
    "失败可重试、可回滚或可人工接管"
  ],
  "blueprint_requires": [
    "动作清单：每个动作的输入、输出、执行前提与限制",
    "执行环境要求（沙箱/本机/云端）与权限边界",
    "配额与计费口径（如有）",
    "失败类型与重试/回滚/接管策略"
  ],
  "frontend": {
    "pages": [
      "任务提交页（输入/参数/预览）",
      "任务与产物页（进度、回执、产物下载/再编辑入口）"
    ],
    "principles": [
      "执行前展示影响范围与权限要求，执行后给出可核对回执",
      "长任务显示真实阶段进度，不伪造完成",
      "失败给可操作原因与下一步（重试/改参/接管）"
    ],
    "i18n": "文案走平台多语言机制"
  },
  "abilities": {
    "domains": [
      "动作契约与调度（提交、排队、状态机）",
      "执行器适配（每类执行环境一个适配器）",
      "产物与回执存储"
    ],
    "contract_fields": [
      "任务 id、动作 id、输入摘要、状态、错误码、产物引用"
    ],
    "gates": [
      "每个动作契约有真实执行样例",
      "审批/权限路径被执行器强制校验"
    ],
    "permissions": [
      "按动作风险分级：只读/可逆/需审批/禁止"
    ]
  },
  "data_integration": [
    "执行环境经平台沙箱/本机执行器接入，不绕过权限层"
  ],
  "verification": [
    {
      "id": "e2e-run",
      "gate": "至少 1 条主链路任务端到端真跑通并留回执"
    },
    {
      "id": "failure-path",
      "gate": "失败与重试/回滚路径有样例记录"
    },
    {
      "id": "permission-gate",
      "gate": "未授权调用被执行器拒绝"
    }
  ],
  "patrol": [
    "执行器可用性与任务积压巡检",
    "样例任务回归与回执完整性检查"
  ],
  "migrations": []
};
