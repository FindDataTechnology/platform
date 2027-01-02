// ── Harness compatibility matrix (openspec: tide-facet-harness-compat-matrix) ─
//
// facet installs into 13 targets but only 9 of them get a model key written;
// every target's config file, key shape, MCP container and failure mode is
// different. Before this module that knowledge lived in three places that could
// drift: the writeLlmConfig if-chain, prose in docs/ecosystem/*.md, and the
// heads of whoever hit the pitfall last.
//
// This table is the ONE source. Consumers:
//   facet harness matrix [--target <t>]      → renderMatrixText
//   facet doctor --target <t>                → evaluateHarnessConfig
//   facet install / facet key provision      → applyJsonMitigations, mitigationNotes
//   facet install --target <t> (cross-check) → checkPackCompat
//   docs/ecosystem/harness-compat-matrix.md  → renderMatrixMarkdown
//   scripts/generate-harness-matrix-doc.mjs  → --check drift gate
//
// Facts here are the shipped ones: read them off facet/cli/facet.js
// (MCP_TARGETS / SKILLS_SUBDIR / writeLlmConfig) and docs/ecosystem/<target>.md,
// never off intuition. A wrong cell is worse than a missing one — every claim
// below was verified against the code or a real install note in this repo.

/** Every install target, in docs order (SPEC: 13 安装目标 / 9 模型键写入目标). */
export const HARNESS_COMPAT_TARGETS = Object.freeze([
  "claude-code",
  "cursor",
  "zcode",
  "codex",
  "gemini-cli",
  "workbuddy",
  "qwen",
  "opencode",
  "qoder",
  "pi",
  "openclaw",
  "hermes",
  "trae",
]);

/**
 * The 13-row matrix. Per row:
 *   writeModelKey  facet writes an sk- model key for this target
 *   configFile     tilde path of the model-key config (null = skills/MCP only)
 *   configPath     the same path relative to HOME (the code's join target)
 *   configKind     how to parse that file ("json" | "toml" | "yaml" | null)
 *   keyWrite       where/how the key lands, in the file's own field names
 *   mcp            { file, mcpPath, mcpKind, key, shape, via } — where MCP server
 *                  entries go; mcpPath is the HOME-relative path the code joins,
 *                  file is the display form with emphasis
 *   automation     defaults facet writes without asking (surface: write|install|provision)
 *   pitfalls       the things that silently make a correct install look broken
 *   selfCheck      commands that prove the install, facet-side first
 */
export const HARNESS_COMPAT = Object.freeze({
  "claude-code": Object.freeze({
    target: "claude-code",
    writeModelKey: true,
    configFile: "~/.claude/settings.json",
    configPath: ".claude/settings.json",
    configKind: "json",
    keyWrite: "env.ANTHROPIC_BASE_URL + env.ANTHROPIC_API_KEY（并 pin ANTHROPIC_MODEL/…_SONNET/…_OPUS/…_HAIKU）",
    mcp: Object.freeze({ file: "~/.claude.json", key: "mcpServers（顶层，user 级）", shape: "{type:\"http\", url, headers}", via: "file", mcpPath: ".claude.json", mcpKind: "json" }),
    automation: Object.freeze([
      Object.freeze({ surface: "write", path: "env.ANTHROPIC_MODEL", value: "deepseek-v4-pro", note: "不 pin 模型时 claude 请求 claude-sonnet-5，网关 503" }),
    ]),
    pitfalls: Object.freeze([
      "模型键写在 ~/.claude/settings.json 的 env 块里，不是导出 shell 环境变量。",
      "MCP 用户级条目在 ~/.claude.json 顶层 mcpServers，不在 ~/.claude/settings.json——写错文件不报错，只表现为没有工具。",
    ]),
    selfCheck: Object.freeze(["facet harness matrix --target claude-code", "facet doctor --target claude-code", "claude -p \"hi\" --output-format text"]),
  }),
  cursor: Object.freeze({
    target: "cursor",
    writeModelKey: false,
    configFile: null,
    configPath: null,
    configKind: null,
    keyWrite: "—（不写模型键：Cursor 用自己的模型订阅）",
    mcp: Object.freeze({ file: "~/.cursor/mcp.json", key: "mcpServers", shape: "{url, headers}", via: "file", mcpPath: ".cursor/mcp.json", mcpKind: "json" }),
    automation: Object.freeze([]),
    pitfalls: Object.freeze([
      "技能目录支持随 Cursor 版本而异；目录未被读取时把 SKILL.md 接进 .cursor/rules/。",
      "项目级 MCP 写 <dir>/.cursor/mcp.json，只有带 --project 才写。",
    ]),
    selfCheck: Object.freeze(["facet harness matrix --target cursor", "facet doctor --target cursor", "重启 Cursor → 设置 → MCP 看连接状态"]),
  }),
  zcode: Object.freeze({
    target: "zcode",
    writeModelKey: false,
    configFile: null,
    configPath: null,
    configKind: null,
    keyWrite: "—（不写模型键：只装技能 / MCP）",
    mcp: Object.freeze({ file: "~/.zcode/cli/config.json", key: "mcp.servers（多一层 mcp 容器）", shape: "{type:\"http\", url, headers}", via: "file", mcpPath: ".zcode/cli/config.json", mcpKind: "json" }),
    automation: Object.freeze([]),
    pitfalls: Object.freeze([
      "MCP 在 mcp.servers 下（多一层容器）；写成顶层 mcpServers 不会被读取。",
    ]),
    selfCheck: Object.freeze(["facet harness matrix --target zcode", "facet doctor --target zcode"]),
  }),
  codex: Object.freeze({
    target: "codex",
    writeModelKey: true,
    configFile: "~/.codex/config.toml",
    configPath: ".codex/config.toml",
    configKind: "toml",
    keyWrite: "顶层 model_provider=\"facet\" + model + [model_providers.facet]（env_key=OPENAI_API_KEY，键在 ~/.codex/auth.json/环境变量）",
    mcp: Object.freeze({ file: "~/.codex/config.toml", key: "[mcp_servers.<name>]", shape: "url + http_headers", via: "file", mcpPath: ".codex/config.toml", mcpKind: "toml" }),
    automation: Object.freeze([
      Object.freeze({ surface: "write", path: "model_provider", value: "facet", note: "缺省时 codex 回退内置 openai provider，[model_providers.facet] 整块被忽略" }),
    ]),
    pitfalls: Object.freeze([
      "没有顶层 model_provider = \"facet\" 时 codex 用内置 openai provider，[model_providers.facet] 是死配置。",
      "顶层键必须写在第一个 [table] 之前，否则 TOML 把它们算进上一个表。",
      "key 不在 config.toml 里：env_key 只是变量名，真键走 ~/.codex/auth.json 或 OPENAI_API_KEY。",
    ]),
    selfCheck: Object.freeze(["facet harness matrix --target codex", "facet doctor --target codex", "codex mcp list"]),
  }),
  "gemini-cli": Object.freeze({
    target: "gemini-cli",
    writeModelKey: true,
    configFile: "~/.gemini/settings.json",
    configPath: ".gemini/settings.json",
    configKind: "json",
    keyWrite: "apiKey + baseUrl + model.name + security.auth.selectedType=gemini-api-key",
    mcp: Object.freeze({ file: "~/.gemini/settings.json", key: "mcpServers", shape: "{httpUrl, headers}（注意是 httpUrl）", via: "file", mcpPath: ".gemini/settings.json", mcpKind: "json" }),
    automation: Object.freeze([
      Object.freeze({ surface: "write", path: "security.auth.selectedType", value: "gemini-api-key", note: "缺这段会走登录/auth 提示，headless 退出 41" }),
    ]),
    pitfalls: Object.freeze([
      "security.auth.selectedType 缺失 → 交互登录提示；headless 直接退出码 41。",
      "MCP 字段是 httpUrl 不是 url；写错不报错，只表现为工具列表为空。",
      "改 settings.json 后必须重启 gemini，旧进程不重读。",
    ]),
    selfCheck: Object.freeze(["facet harness matrix --target gemini-cli", "facet doctor --target gemini-cli", "gemini -p \"hi\""]),
  }),
  workbuddy: Object.freeze({
    target: "workbuddy",
    writeModelKey: false,
    configFile: null,
    configPath: null,
    configKind: null,
    keyWrite: "—（不写模型键：客户端自带模型）",
    mcp: Object.freeze({ file: "~/.workbuddy/mcp.json", key: "mcpServers", shape: "{type:\"http\", url, headers}（--oauth 写前瞻 oauth 块）", via: "file", mcpPath: ".workbuddy/mcp.json", mcpKind: "json" }),
    automation: Object.freeze([]),
    pitfalls: Object.freeze([
      "技能目录是 ~/.workbuddy/skills（不是 .codebuddy/skills）；放错目录客户端不列。",
      "5.9.3 用户级 mcp.json 加载器不消费 oauth 块——免键条目是前瞻形状，今日真连接贴 wgk- 键。",
    ]),
    selfCheck: Object.freeze(["facet harness matrix --target workbuddy", "facet doctor --target workbuddy", "客户端「已安装」列表看技能与 MCP"]),
  }),
  qwen: Object.freeze({
    target: "qwen",
    writeModelKey: true,
    configFile: "~/.qwen/settings.json",
    configPath: ".qwen/settings.json",
    configKind: "json",
    keyWrite: "modelProviders.openai[] + env.QWEN_FACET_API_KEY + model.name + security.auth.selectedType=openai",
    mcp: Object.freeze({ file: "~/.qwen/settings.json", key: "mcpServers", shape: "{httpUrl, headers}", via: "file", mcpPath: ".qwen/settings.json", mcpKind: "json" }),
    automation: Object.freeze([
      Object.freeze({ surface: "write", setAtInstall: true, path: "tools.approvalMode", value: "auto", note: "不设 auto 时无头运行不弹审批，MCP 工具静默缺席" }),
      Object.freeze({ surface: "install", note: "装完提示 qwen mcp approve <server-name>——审批门是 qwen 自己的存储，文件侧改不了" }),
    ]),
    pitfalls: Object.freeze([
      "MCP 条目默认 Pending approval——agent 看不到它的工具，装完要 qwen mcp approve <server-name>（qwen mcp list 看哪些待批）。",
      "tools.approvalMode 不设 auto 时无头运行不会弹审批；工具一样静默缺席。",
      "改 settings.json 后必须重启 qwen，旧进程不重读。",
    ]),
    selfCheck: Object.freeze(["facet harness matrix --target qwen", "facet doctor --target qwen", "qwen mcp list"]),
  }),
  opencode: Object.freeze({
    target: "opencode",
    writeModelKey: true,
    configFile: "~/.config/opencode/opencode.json",
    configPath: ".config/opencode/opencode.json",
    configKind: "json",
    keyWrite: "provider.facet（v1：npm+options）或 providers.facet（v2：package+settings）+ model=\"facet/<id>\"",
    mcp: Object.freeze({ file: "~/.config/opencode/opencode.json", key: "mcp", shape: "{type:\"remote\", url, headers, enabled}", via: "file", mcpPath: ".config/opencode/opencode.json", mcpKind: "json" }),
    automation: Object.freeze([
      Object.freeze({ surface: "provision", note: "Windows：opencode run 可能崩溃，打印 opencode serve --port 4096 的建议" }),
    ]),
    pitfalls: Object.freeze([
      "Windows 上 opencode run 可能以 EUNKNOWN: read 崩溃（与配置无关）；改用 opencode serve --port 4096 + POST /session。",
      "配置 schema 变了两个大版本：v1 用 provider.*.npm/options，v2 用 providers.*.package/settings；按 opencode --version 主版本写。",
      "MCP 容器在版本间从 {mcp:{servers:{}}} 变成扁平 {mcp:{}}；写扁平形式。",
    ]),
    selfCheck: Object.freeze(["facet harness matrix --target opencode", "facet doctor --target opencode", "opencode --version"]),
  }),
  qoder: Object.freeze({
    target: "qoder",
    writeModelKey: true,
    configFile: "~/.qoder/settings.json",
    configPath: ".qoder/settings.json",
    configKind: "json",
    keyWrite: "providers.facet（openai-compatible）+ security.auth.selectedType=openai + model.name=facet/<id>",
    mcp: Object.freeze({ file: "~/.qoder/mcp.json（由 qodercli 写）", key: "qodercli mcp add-json", shape: "{type:\"http\", url, headers}", via: "cli", mcpPath: ".qoder/mcp.json", mcpKind: "json" }),
    automation: Object.freeze([]),
    pitfalls: Object.freeze([
      "MCP 不手写文件：走 qodercli mcp add-json，写进 qoder 自己的存储（qodercli mcp list 核对）。",
      "技能安装同样走 qoder 自己的 skills install --scope user。",
    ]),
    selfCheck: Object.freeze(["facet harness matrix --target qoder", "facet doctor --target qoder", "qodercli mcp list"]),
  }),
  pi: Object.freeze({
    target: "pi",
    writeModelKey: true,
    configFile: "~/.pi/agent/models.json",
    configPath: ".pi/agent/models.json",
    configKind: "json",
    keyWrite: "providers.facet.{baseUrl, api:\"openai-completions\", apiKey, models[]}",
    mcp: Object.freeze({ file: "~/.pi/agent/mcp.json", key: "顶层 name→entry（无容器键）", shape: "{url, headers}", via: "file", mcpPath: ".pi/agent/mcp.json", mcpKind: "json" }),
    automation: Object.freeze([]),
    pitfalls: Object.freeze([
      "MCP 是 mcp.json 顶层 name→{url,headers}，没有 mcpServers 容器；多包一层就读不到。",
      "agent 目录可被 PI_CODING_AGENT_DIR 改走；改过之后 facet 写的 ~/.pi/agent 不再是它读的位置。",
    ]),
    selfCheck: Object.freeze(["facet harness matrix --target pi", "facet doctor --target pi"]),
  }),
  openclaw: Object.freeze({
    target: "openclaw",
    writeModelKey: true,
    configFile: "~/.openclaw/openclaw.json",
    configPath: ".openclaw/openclaw.json",
    configKind: "json",
    keyWrite: "models.providers.facet.{baseUrl, api:\"openai-completions\", apiKey, models[]}",
    mcp: Object.freeze({ file: "~/.openclaw/openclaw.json", key: "mcp.servers", shape: "{url, transport:\"streamable-http\", headers}", via: "file", mcpPath: ".openclaw/openclaw.json", mcpKind: "json" }),
    automation: Object.freeze([]),
    pitfalls: Object.freeze([
      "MCP 只认 mcp.servers；nodeHost.mcp.servers 只喂 Gateway，exec 回合看不到。",
      "技能在活动 state dir 的 skills/ 下；多实例共用一个 HOME 时会互相看到技能。",
    ]),
    selfCheck: Object.freeze(["facet harness matrix --target openclaw", "facet doctor --target openclaw"]),
  }),
  hermes: Object.freeze({
    target: "hermes",
    writeModelKey: true,
    configFile: "~/.hermes/config.yaml",
    configPath: ".hermes/config.yaml",
    configKind: "yaml",
    keyWrite: "model.{default, provider:\"custom\", base_url, api_key}",
    mcp: Object.freeze({ file: "~/.hermes/config.yaml", key: "mcp_servers.<name>.{url, headers}", shape: "YAML（真 YAML 解析器写，不拼字符串）", via: "file", mcpPath: ".hermes/config.yaml", mcpKind: "yaml" }),
    automation: Object.freeze([]),
    pitfalls: Object.freeze([
      "model.provider 必须是 custom，否则 base_url 被忽略、请求打到官方端点。",
      "hermes mcp add 需要交互 token，无法无头；facet 直接写 config.yaml。",
    ]),
    selfCheck: Object.freeze(["facet harness matrix --target hermes", "facet doctor --target hermes"]),
  }),
  trae: Object.freeze({
    target: "trae",
    writeModelKey: false,
    configFile: null,
    configPath: null,
    configKind: null,
    keyWrite: "—（不写模型键：只装技能 / MCP）",
    mcp: Object.freeze({ file: "~/.trae/trae_config.yaml", key: "mcp_servers + allow_mcp_servers", shape: "stdio：npx supergateway --streamableHttp <url>（trae 只支持 stdio MCP）", via: "supergateway", mcpPath: ".trae/trae_config.yaml", mcpKind: "yaml" }),
    automation: Object.freeze([]),
    pitfalls: Object.freeze([
      "trae-agent 只支持 stdio MCP，远程 server 必须经 supergateway 转接（CLI 已写好转接命令）。",
      "server 必须进 allow_mcp_servers，否则 discovered-but-unusable。",
    ]),
    selfCheck: Object.freeze(["facet harness matrix --target trae", "facet doctor --target trae"]),
  }),
});

/** Targets facet writes an sk- model key for (9 of 13). */
export const MODEL_KEY_TARGETS = Object.freeze(
  HARNESS_COMPAT_TARGETS.filter((t) => HARNESS_COMPAT[t].writeModelKey),
);

/** Look up one row; a typo must be an error with the valid set, never `undefined`. */
export function harnessCompat(target) {
  const id = String(target ?? "").trim().toLowerCase();
  const row = HARNESS_COMPAT[id];
  if (!row) {
    throw new Error(`不支持的目标「${target}」——支持：${HARNESS_COMPAT_TARGETS.join("、")}`);
  }
  return row;
}

/** Machine-readable rows (one per target), the shape `--json` prints. */
export function matrixRows({ target = null } = {}) {
  const ids = target ? [harnessCompat(target).target] : [...HARNESS_COMPAT_TARGETS];
  return ids.map((id) => {
    const r = HARNESS_COMPAT[id];
    return {
      target: r.target,
      writeModelKey: r.writeModelKey,
      configFile: r.configFile,
      keyWrite: r.keyWrite,
      mcpFile: r.mcp.file,
      mcpPath: r.mcp.mcpPath,
      mcpKind: r.mcp.mcpKind,
      mcpKey: r.mcp.key,
      mcpShape: r.mcp.shape,
      mcpVia: r.mcp.via,
      automation: r.automation.map((a) => ({ ...a })),
      pitfalls: [...r.pitfalls],
      selfCheck: [...r.selfCheck],
    };
  });
}

const header = () =>
  `facet harness matrix · ${HARNESS_COMPAT_TARGETS.length} 个安装目标 / ${MODEL_KEY_TARGETS.length} 个写模型键`
  + `\n来源：lib/harness-compat.mjs（单一来源；文档由 scripts/generate-harness-matrix-doc.mjs 生成）`;

/** The human table. `target` null = all 13; a target = the full detail block. */
export function renderMatrixText({ target = null } = {}) {
  if (target) {
    const r = harnessCompat(target);
    const lines = [
      `${r.target} · 模型键写入 ${r.writeModelKey ? "✓" : "—"} · 配置文件 ${r.configFile ?? "（不写模型键）"}`,
      `  键写入   ${r.keyWrite}`,
      `  MCP      ${r.mcp.file} · ${r.mcp.key} · ${r.mcp.shape}（${r.mcp.via}）`,
    ];
    if (r.automation.length) {
      for (const a of r.automation) {
        lines.push(`  自动化   ${a.surface}${a.path ? `: ${a.path} = ${JSON.stringify(a.value)}` : ""}${a.note ? ` —— ${a.note}` : ""}`);
      }
    } else {
      lines.push("  自动化   —（无自动规避，按坑清单手工核对）");
    }
    lines.push("  已知坑");
    for (const p of r.pitfalls) lines.push(`           - ${p}`);
    lines.push("  自检");
    for (const c of r.selfCheck) lines.push(`           ${c}`);
    return `${header()}\n\n${lines.join("\n")}`;
  }
  const rows = matrixRows();
  const cols = ["安装目标", "模型键", "模型键配置 / 键写入", "MCP 配置", "已知坑（首条）", "自检"];
  const body = rows.map((r) => [
    r.target,
    r.writeModelKey ? "✓" : "—",
    r.configFile ? `${r.configFile} · ${r.keyWrite}` : r.keyWrite,
    `${r.mcpFile} · ${r.mcpKey}`,
    r.pitfalls[0] ?? "—",
    r.selfCheck[0],
  ]);
  const lines = [cols.join(" | "), cols.map(() => "---").join(" | "), ...body.map((b) => b.join(" | "))];
  return `${header()}\n\n${lines.join("\n")}\n\n单 target 全字段：facet harness matrix --target <t>`;
}

const mdCell = (s) => String(s).replace(/\|/g, "\\|").replace(/\n+/g, "<br>");

/** The generated document body. Same data as the CLI table, no second copy. */
export function renderMatrixMarkdown() {
  const rows = matrixRows();
  const out = [];
  out.push("# Harness 兼容矩阵（13 安装目标 / 9 模型键写入）");
  out.push("");
  out.push("> 本文件由 `scripts/generate-harness-matrix-doc.mjs` 从 `lib/harness-compat.mjs` 生成——**不要手改**。");
  out.push("> 改矩阵请改数据源，再跑 `node scripts/generate-harness-matrix-doc.mjs`；CI 用 `--check` 判漂移。");
  out.push("");
  out.push("同一份数据支撑四个查看面：`facet harness matrix`（本表）、`facet harness matrix --target <t>`（单行全字段）、");
  out.push("`facet doctor --target <t>`（per-target 自检）、`facet install` / `facet key provision`（自动规避）。");
  out.push("");
  out.push("## 1. 完整矩阵");
  out.push("");
  out.push("| 安装目标 | 模型键写入 | 模型键配置文件 | 键写入方式 | MCP 配置 | 已知坑 | 自检命令 |");
  out.push("|---|---|---|---|---|---|---|");
  for (const r of rows) {
    out.push(
      `| \`${r.target}\` | ${r.writeModelKey ? "✅" : "—"} | ${r.configFile ? `\`${r.configFile}\`` : "—"} `
      + `| ${mdCell(r.keyWrite)} | \`${r.mcpFile}\` · ${mdCell(r.mcpKey)} · ${mdCell(r.mcpShape)}（${r.mcpVia}） `
      + `| ${r.pitfalls.map((p) => `• ${mdCell(p)}`).join("<br>")} | ${r.selfCheck.map((c) => `\`${mdCell(c)}\``).join("<br>")} |`,
    );
  }
  out.push("");
  out.push("## 2. 自动化规避（写入配置时自动应用）");
  out.push("");
  out.push("规避只在缺省时写（`??=` 语义）：用户显式配过的值优先，doctor 会把不一致点出来，不静默覆盖。");
  out.push("");
  out.push("| 安装目标 | 面 | 字段 | 值 | 为什么 |");
  out.push("|---|---|---|---|---|");
  let any = false;
  for (const r of rows) {
    for (const a of r.automation) {
      any = true;
      out.push(
        `| \`${r.target}\` | ${a.surface} | ${a.path ? `\`${a.path}\`` : "—"} | ${a.value === undefined ? "—" : `\`${mdCell(JSON.stringify(a.value))}\``} | ${mdCell(a.note ?? "")} |`,
      );
    }
  }
  if (!any) out.push("| — | — | — | — | — |");
  out.push("");
  out.push("## 3. pack 兼容声明（manifest.harnessCompat）");
  out.push("");
  out.push("pack manifest 可选字段，缺省视为全支持（旧 pack 不受影响）：");
  out.push("");
  out.push("```json");
  out.push("{\"harnessCompat\": {\"supported\": [\"claude-code\", \"gemini-cli\"], \"unsupported\": [\"cursor\", \"workbuddy\"]}}");
  out.push("```");
  out.push("");
  out.push("- target 在 `unsupported` → `facet install` 拒绝安装并打印兼容目标列表；");
  out.push("- 不在 `supported` 且 `unsupported` 为空 → 警告但允许（声明是可选承诺，不是白名单）；");
  out.push("- 同一 target 同时出现在两处 / 未知 target → 清单不合法，安装拒绝。");
  out.push("");
  out.push("## 4. 生成与校验");
  out.push("");
  out.push("```bash");
  out.push("node scripts/generate-harness-matrix-doc.mjs           # 重写本文件");
  out.push("node scripts/generate-harness-matrix-doc.mjs --check   # 只校验：漂移则非零退出");
  out.push("node scripts/generate-harness-matrix-doc.mjs --stdout  # 打到 stdout，不落盘");
  out.push("```");
  out.push("");
  out.push("## 5. 口径");
  out.push("");
  out.push("- 「模型键写入」= `writeLlmConfig` 把 `sk-` 键写进该 harness 的原生配置；其余 4 个目标只装技能/MCP。");
  out.push("- 「MCP 配置」= 持 `wgk-` 键后 `install --write-mcp` 代写的位置与条目形状；`via` 说明是不是文件写入。");
  out.push("- 「已知坑」只收会**静默**失败的（写错不报错、只表现为没有工具/没有模型），不含使用偏好。");
  out.push("");
  return out.join("\n");
}

// ── mitigation defaults (D2) ────────────────────────────────────────────────
// Pure: takes the parsed document, returns the document plus what it changed.
// Only JSON documents have path-shaped mitigations; codex is TOML (handled by
// ensureCodexTopLevel) and opencode's Windows note is advice, not a written key.
const setDefault = (obj, dotted, value) => {
  const parts = String(dotted).split(".");
  let at = obj;
  for (let i = 0; i < parts.length - 1; i += 1) {
    const k = parts[i];
    if (at[k] == null || typeof at[k] !== "object") at[k] = {};
    at = at[k];
  }
  const leaf = parts[parts.length - 1];
  if (at[leaf] != null) return false; // user's explicit value wins
  at[leaf] = value;
  return true;
};

const getPath = (obj, dotted) => {
  let at = obj;
  for (const k of String(dotted).split(".")) {
    if (at == null || typeof at !== "object") return undefined;
    at = at[k];
  }
  return at;
};

/** Apply `surface: "write"` mitigations for a JSON config document. Pure. */
export function applyJsonMitigations(target, doc) {
  const row = harnessCompat(target);
  const out = doc && typeof doc === "object" ? doc : {};
  const applied = [];
  for (const a of row.automation) {
    if (a.surface !== "write" || !a.path || a.value === undefined) continue;
    if (setDefault(out, a.path, a.value)) applied.push({ path: a.path, value: a.value, note: a.note ?? "" });
  }
  return { doc: out, applied };
}

/**
 * Apply the mitigations install owes this target's config file. A row applies at
 * install when its surface is "install", or when it is a write-surface default
 * marked `setAtInstall` — qwen's tools.approvalMode is both: install owns that
 * file the moment it writes mcpServers, so the approval default has to land
 * there too, not only when `facet key provision` happens to run later.
 */
export function applyInstallMitigations(target, doc) {
  const row = harnessCompat(target);
  const out = doc && typeof doc === "object" ? doc : {};
  const applied = [];
  for (const a of row.automation) {
    const atInstall = a.surface === "install" || (a.surface === "write" && a.setAtInstall === true);
    if (!atInstall || !a.path || a.value === undefined) continue;
    if (setDefault(out, a.path, a.value)) applied.push({ path: a.path, value: a.value, note: a.note ?? "" });
  }
  return { doc: out, applied };
}

/**
 * Codex TOML: top-level `model_provider` / `model` must precede the first
 * [table], and the provider block must exist. Extracted from writeLlmConfig so
 * the ordering rule has exactly one implementation (and one test).
 */
export function ensureCodexTopLevel(text, { model = "deepseek-v4-pro", router = null, providerName = "facet" } = {}) {
  let out = String(text ?? "");
  const applied = [];
  if (!/^\s*model_provider\s*=/m.test(out)) {
    out = `model_provider = "${providerName}"\n` + out;
    applied.push({ path: "model_provider", value: providerName });
  }
  if (!/^\s*model\s*=/m.test(out)) {
    out = `model = "${model}"\n` + out;
    applied.push({ path: "model", value: model });
  }
  if (router && !/\[model_providers\.facet\]/.test(out)) {
    out = out.replace(/\s*$/, "\n") + `\n[model_providers.facet]\nname = "FACET·万星词元"\nbase_url = "${router}/v1"\nenv_key = "OPENAI_API_KEY"\nwire_api = "responses"\n`;
    applied.push({ path: "[model_providers.facet]", value: `${router}/v1` });
  }
  return { text: out, applied };
}

/** Codex config's declared provider, read back (doctor's check). */
export function codexProviderOf(text) {
  const m = String(text ?? "").match(/^\s*model_provider\s*=\s*"([^"]+)"/m);
  return m ? m[1] : null;
}

// ── per-target self-check (D4) ──────────────────────────────────────────────
// Pure: the caller reads the files, this decides what the rows say. Rows carry
// the same {ok, label, next} shape doctor already prints; `info: true` is a
// note that must not change the exit code (advice, unreadable vendor state).

const skKey = (v) => (typeof v === "string" && /^sk-/.test(v.trim()) ? v.trim() : null);

/** The sk- key facet wrote for this target, read from its own fields. */
export function modelKeyInTarget(target, { doc = null, text = null } = {}) {
  const d = doc ?? {};
  const t = String(text ?? "");
  switch (target) {
    case "claude-code": return skKey(d?.env?.ANTHROPIC_API_KEY);
    case "gemini-cli": return skKey(d?.apiKey);
    case "qwen": return skKey(d?.env?.QWEN_FACET_API_KEY) ?? skKey(d?.env?.OPENAI_API_KEY);
    case "opencode": return skKey(d?.provider?.facet?.options?.apiKey ?? d?.providers?.facet?.settings?.apiKey);
    case "hermes": return skKey(d?.model?.api_key);
    case "pi": return skKey(d?.providers?.facet?.apiKey);
    case "openclaw": return skKey(d?.models?.providers?.facet?.apiKey);
    case "qoder": return skKey(d?.providers?.facet?.apiKey);
    case "codex": {
      // codex never stores the key in config.toml: env_key names the variable.
      const m = t.match(/^\s*env_key\s*=\s*"([^"]+)"/m);
      return m ? `env:${m[1]}` : null;
    }
    default: return null;
  }
}

/** MCP server names the target's config currently carries. */
export function configuredMcpServers(target, { doc = null, text = null } = {}) {
  const d = doc ?? {};
  const t = String(text ?? "");
  switch (target) {
    case "claude-code":
    case "cursor":
    case "gemini-cli":
    case "workbuddy":
    case "qwen": return Object.keys(d?.mcpServers ?? {});
    case "zcode": return Object.keys(d?.mcp?.servers ?? {});
    case "opencode": return Object.keys(d?.mcp ?? {});
    case "pi": return Object.keys(d ?? {});
    case "openclaw": return Object.keys(d?.mcp?.servers ?? {});
    case "hermes": return Object.keys(d?.mcp_servers ?? {});
    case "trae": return Object.keys(d?.mcp_servers ?? {});
    case "codex": return [...t.matchAll(/^\s*\[mcp_servers\.([^\]]+)\]/gm)].map((m) => m[1]);
    default: return []; // qoder: CLI-owned store, not readable here
  }
}

/**
 * Doctor's per-target verdict. `config`/`mcp` are {exists, doc, text} the caller
 * already read — this function touches no disk and spawns nothing, so it can be
 * tested against crafted documents instead of a real machine.
 */
export function evaluateHarnessConfig({
  target,
  platform = process.platform,
  config = { exists: false, doc: null, text: null },
  mcp = null,
} = {}) {
  const row = harnessCompat(target);
  const rows = [];
  const push = (ok, label, next = null, info = false) => rows.push({ ok, label, next, ...(info ? { info } : {}) });
  const mcpBox = mcp ?? config;

  // 1. model-key config file (9 targets) — skills-only targets have none.
  if (row.writeModelKey) {
    if (config.exists) push(true, `配置文件 ${row.configFile} 可读`);
    else push(false, `配置文件 ${row.configFile} 不存在`, `facet key provision --target ${row.target}`);
  }

  // 2. the key itself, read where the harness reads it.
  if (row.writeModelKey) {
    const key = modelKeyInTarget(row.target, { doc: config.doc, text: config.text });
    if (row.target === "codex") {
      if (key) push(true, `模型键：由 ${String(key).replace(/^env:/, "")} 环境变量/认证文件提供（config.toml 只放 env_key）`);
      else push(false, "模型键：config.toml 缺 env_key = \"OPENAI_API_KEY\"", `facet key provision --target ${row.target}`);
    } else if (key) {
      push(true, `模型键 sk- 已写入（${key.slice(0, 7)}…）`);
    } else {
      push(false, "配置文件里没有 sk- 模型键", `facet key provision --target ${row.target}`);
    }
  }

  // 3. MCP config + what it carries.
  if (row.mcp.via === "cli") {
    push(true, `MCP 由 ${row.mcp.file} 管理（facet 不手写文件）——用 ${row.selfCheck.at(-1)} 核对`, row.selfCheck.at(-1), true);
  } else if (!mcpBox.exists) {
    push(false, `MCP 配置 ${row.mcp.file} 不存在`, `facet install <pack> --target ${row.target} --write-mcp`);
  } else {
    const servers = configuredMcpServers(row.target, { doc: mcpBox.doc, text: mcpBox.text });
    if (servers.length) push(true, `MCP：${servers.length} 个 server（${servers.join("、")}）`);
    else push(false, `MCP 配置里没有 server 条目（${row.mcp.key}）`, `facet install <pack> --target ${row.target} --write-mcp`);
  }

  // 4. the target's own gate — the thing that silently hides a correct install.
  if (row.target === "qwen") {
    const mode = getPath(config.doc ?? {}, "tools.approvalMode");
    if (mode === "auto") push(true, "tools.approvalMode = auto（无头运行不卡审批）");
    else push(false, `tools.approvalMode = ${mode === undefined ? "（未设）" : JSON.stringify(mode)}——无头运行会静默丢工具`, `facet key provision --target qwen`);
    const servers = configuredMcpServers("qwen", { doc: mcpBox.doc, text: mcpBox.text });
    if (servers.length) {
      push(
        true,
        `审批门：MCP 条目默认 Pending approval（状态在 qwen 自己的存储，文件侧读不到）`,
        `qwen mcp approve ${servers.join(" ")}`,
        true,
      );
    }
  }
  if (row.target === "codex") {
    const provider = codexProviderOf(config.text);
    if (provider === "facet") push(true, "model_provider = \"facet\"（不会回退内置 openai provider）");
    else push(false, `model_provider = ${provider === null ? "（未设 → 回退内置 openai provider）" : `"${provider}"`}`, "facet key provision --target codex");
  }
  if (row.target === "gemini-cli") {
    const auth = getPath(config.doc ?? {}, "security.auth.selectedType");
    if (auth === "gemini-api-key") push(true, "security.auth.selectedType = gemini-api-key（不弹登录）");
    else push(false, `security.auth.selectedType = ${auth === undefined ? "（未设 → 走登录提示）" : JSON.stringify(auth)}`, "facet key provision --target gemini-cli");
  }
  if (row.target === "opencode" && String(platform) === "win32") {
    push(false, "Windows：opencode run 可能以 EUNKNOWN: read 崩溃（与配置无关）", "opencode serve --port 4096（再 POST /session + /session/<id>/message）");
  }

  // 5. the rest of the known pitfalls, as notes (they never flip the exit code
  //    — only the file-side verdicts above do).
  for (const p of row.pitfalls) push(true, `已知坑：${p}`, null, true);

  return { target: row.target, rows };
}

/** Advisory lines printed after a write/provision; empty when nothing applies. */
export function mitigationNotes(target, { platform = process.platform, servers = [], surfaces = null } = {}) {
  const row = harnessCompat(target);
  const want = Array.isArray(surfaces) ? new Set(surfaces) : null;
  const notes = [];
  for (const a of row.automation) {
    if (want && !want.has(a.surface)) continue;
    if (a.surface === "install" && a.note) {
      const named = servers.length ? servers.join(" ") : "<server-name>";
      notes.push(a.note.includes("<server-name>") ? a.note.replace("<server-name>", named) : a.note);
    }
    if (a.surface === "provision" && String(platform) === "win32" && a.note) notes.push(a.note);
  }
  return notes;
}

// ── pack compat declaration + cross-check (D3) ──────────────────────────────
// Schema lives here because this is the module that owns the matrix: the valid
// target ids are the matrix keys. `facet install` rejects a malformed
// declaration rather than ignoring it — a typo'd "curser" would otherwise mean
// "no restriction" and install exactly where the author said not to.

/** Shape errors for manifest.harnessCompat; [] means valid (or absent). */
export function harnessCompatErrors(manifest) {
  const hc = manifest?.harnessCompat;
  if (hc === undefined || hc === null) return [];
  if (typeof hc !== "object" || Array.isArray(hc)) {
    return ["harnessCompat 必须是对象：{ supported: [], unsupported: [] }"];
  }
  const errors = [];
  for (const k of Object.keys(hc)) {
    if (k !== "supported" && k !== "unsupported") {
      errors.push(`harnessCompat.${k} 不是已知字段（只允许 supported / unsupported）`);
    }
  }
  for (const k of ["supported", "unsupported"]) {
    const v = hc[k];
    if (v === undefined || v === null) continue;
    if (!Array.isArray(v)) {
      errors.push(`harnessCompat.${k} 必须是 target id 数组`);
      continue;
    }
    for (const id of v) {
      if (typeof id !== "string" || !HARNESS_COMPAT[id]) {
        errors.push(`harnessCompat.${k} 含未知 target「${String(id)}」——可选：${HARNESS_COMPAT_TARGETS.join("、")}`);
      }
    }
  }
  const both = (Array.isArray(hc.supported) ? hc.supported : []).filter(
    (t) => Array.isArray(hc.unsupported) && hc.unsupported.includes(t),
  );
  if (both.length) errors.push(`同一 target 同时出现在 supported 与 unsupported：${both.join("、")}`);
  return errors;
}

/** Targets a declaration claims to support (absent lists = everything). */
export function compatTargetsOf(manifest) {
  const hc = manifest?.harnessCompat ?? null;
  const unsupported = Array.isArray(hc?.unsupported) ? hc.unsupported : [];
  const supported = Array.isArray(hc?.supported) ? hc.supported : [];
  if (!hc) return [...HARNESS_COMPAT_TARGETS];
  if (supported.length) return [...new Set(supported)];
  return HARNESS_COMPAT_TARGETS.filter((t) => !unsupported.includes(t));
}

/**
 * Install-time verdict for one target.
 *   action "reject" → the declaration forbids it (or is malformed / unknown target)
 *   action "warn"   → supported[] was declared and this target is not in it, but
 *                     nothing forbids it: warn and install
 *   action "allow"  → declared compatible, or no declaration at all
 */
export function checkPackCompat(manifest, target) {
  const id = String(target ?? "").trim().toLowerCase();
  if (!HARNESS_COMPAT[id]) {
    return { ok: false, action: "reject", supported: [], unsupported: [], compatTargets: [], message: `未知安装目标「${target}」——可选：${HARNESS_COMPAT_TARGETS.join("、")}` };
  }
  const errors = harnessCompatErrors(manifest);
  const hc = manifest?.harnessCompat ?? null;
  const supported = Array.isArray(hc?.supported) ? [...hc.supported] : [];
  const unsupported = Array.isArray(hc?.unsupported) ? [...hc.unsupported] : [];
  const compatTargets = compatTargetsOf(manifest);
  if (errors.length) {
    return { ok: false, action: "reject", supported, unsupported, compatTargets, message: `pack 的 harnessCompat 不合法：${errors.join("；")}` };
  }
  if (!hc) return { ok: true, action: "allow", supported, unsupported, compatTargets, message: "" };
  if (unsupported.includes(id)) {
    return {
      ok: false,
      action: "reject",
      supported,
      unsupported,
      compatTargets,
      message: `该 pack 声明不支持 ${id}，兼容目标：${compatTargets.join("、")}`,
    };
  }
  if (supported.length && !supported.includes(id)) {
    return {
      ok: true,
      action: "warn",
      supported,
      unsupported,
      compatTargets,
      message: `该 pack 未声明支持 ${id}（supported: ${supported.join("、")}）——继续安装，但兼容性未声明`,
    };
  }
  return { ok: true, action: "allow", supported, unsupported, compatTargets, message: "" };
}
