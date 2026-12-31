// 存量项目 Tide 化（brownfield adoption）：只读审计 + 迁移计划 + 安全 bootstrap。
//
// 这不是一个“自动改代码”的黑盒，而是把「传统项目 → Tide 项目」拆成可重复的
// 六件事：蓝图、测试绑定、CI 证据、视觉证据、可验证性门禁、OpenSpec/交付节奏。
// 审计必须对没有任何 Tide 痕迹的仓库也成立（不因缺 blueprint/manifest 崩溃），
// 计划只输出可执行动作，bootstrap 只创建缺的骨架文件、从不覆盖已有内容。

import fs from "node:fs";
import path from "node:path";
import {
  buildVerificationAudit,
  discoverBlueprints,
  listCandidateTests,
  loadVerificationManifest,
} from "./tide-verification-audit.js";

export const ADOPTION_AUDIT_SCHEMA = "tide-adoption-audit/1";
export const ADOPTION_PLAN_SCHEMA = "tide-adoption-plan/1";

const SKIP_DIRS = new Set([
  ".git",
  "node_modules",
  "dist",
  "build",
  ".next",
  ".nuxt",
  "coverage",
  "verification-artifacts",
  "__pycache__",
  ".venv",
  "venv",
]);
const UI_FILE_RE = /\.(?:tsx|jsx|vue|svelte|css|scss|less|html)$/;
const UI_DIR_RE = /^(?:web\/src|facet\/web\/src|src|app|pages|components|frontend|client)\//;
const TEST_FILE_RE = /(?:^|\/)(?:[^/]+\.(?:test|spec)\.[cm]?[jt]sx?|test_[^/]+\.py|[^/]+_test\.(?:py|go)|[^/]+Test\.(?:java|kt)|__tests__\/[^/]+)$/;

function normRel(p) {
  return String(p || "").replace(/\\/g, "/").replace(/^\.\//, "");
}

function safeRead(fileAbs, max = 2_000_000) {
  try {
    const st = fs.statSync(fileAbs);
    if (!st.isFile() || st.size > max) return null;
    return fs.readFileSync(fileAbs, "utf8");
  } catch {
    return null;
  }
}

function walkFiles(root, { maxFiles = 20000 } = {}) {
  const out = [];
  const stack = [""];
  while (stack.length && out.length < maxFiles) {
    const relDir = stack.pop();
    const absDir = relDir ? path.join(root, relDir) : root;
    let entries;
    try {
      entries = fs.readdirSync(absDir, { withFileTypes: true });
    } catch {
      continue;
    }
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    // Push directories in reverse so the stack pops them in lexical order;
    // hidden top-level dirs like .github are then reached early instead of
    // starving behind large source trees.
    for (let i = entries.length - 1; i >= 0; i--) {
      const entry = entries[i];
      if (out.length >= maxFiles) break;
      const rel = relDir ? `${relDir}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        if (SKIP_DIRS.has(entry.name) || entry.name === ".e2e-store" || entry.name.startsWith(".e2e-store-")) continue;
        stack.push(rel);
      } else if (entry.isFile()) {
        out.push(normRel(rel));
      }
    }
  }
  return out.sort();
}

function detectPackage(root) {
  const pkgText = safeRead(path.join(root, "package.json"));
  if (!pkgText) return { found: false, name: null, scripts: {}, deps: [], testFrameworks: [] };
  let pkg = {};
  try {
    pkg = JSON.parse(pkgText);
  } catch {
    return { found: true, name: null, scripts: {}, deps: [], testFrameworks: [] };
  }
  const deps = { ...(pkg.dependencies || {}), ...(pkg.devDependencies || {}) };
  const depNames = Object.keys(deps);
  const frameworks = [];
  for (const [name, key] of [
    ["node:test", "node:test"],
    ["@playwright/test", "playwright"],
    ["vitest", "vitest"],
    ["jest", "jest"],
    ["mocha", "mocha"],
    ["pytest", "pytest"],
  ]) {
    if (key === "node:test" || key === "pytest") continue;
    if (depNames.includes(name)) frameworks.push(key);
  }
  return {
    found: true,
    name: pkg.name || null,
    scripts: pkg.scripts || {},
    deps: depNames.sort(),
    testFrameworks: frameworks,
  };
}

function detectWorkflows(root, files) {
  const workflowFiles = files.filter(
    (f) => /^\.github\/workflows\/.+\.ya?ml$/.test(f) || /^\.gitlab-ci\.ya?ml$/.test(f) || /^azure-pipelines\.ya?ml$/.test(f),
  );
  let text = "";
  for (const f of workflowFiles) text += "\n" + (safeRead(path.join(root, f)) || "");
  return {
    files: workflowFiles,
    usesTideVerification: /tide-verification\.mjs|tide-verification\b/.test(text),
    hasValidate: /tide-verification(?:\.mjs)?\s+validate/.test(text) || /tide-verification\s+validate/.test(text),
    hasRunNode: /tide-verification(?:\.mjs)?\s+run-node/.test(text) || /run-node/.test(text),
    hasEvidenceJob: /verification-evidence|PW_VERIFY_EVIDENCE_DIR|tide-verification(?:\.mjs)?\s+sync/.test(text),
    hasVerifiabilityGate: /check-verifiability\.mjs/.test(text),
  };
}

function detectUiSurface(files) {
  const uiFiles = files.filter((f) => UI_DIR_RE.test(f) && UI_FILE_RE.test(f) && !TEST_FILE_RE.test(f));
  return { hasUi: uiFiles.length > 0, uiFileCount: uiFiles.length, sample: uiFiles.slice(0, 10) };
}

function detectOpenSpec(root, files) {
  const hasDir = fs.existsSync(path.join(root, "openspec"));
  const specs = files.filter((f) => /^openspec\/specs\//.test(f)).length;
  const changes = new Set(
    files
      .filter((f) => /^openspec\/changes\/[^/]+\//.test(f))
      .map((f) => f.split("/")[2])
      .filter(Boolean),
  );
  return { present: hasDir, specs, changes: changes.size };
}

function detectTestFiles(root, files) {
  const candidates = new Set(listCandidateTests({ workspace: root }));
  for (const f of files) if (TEST_FILE_RE.test(f)) candidates.add(f);
  const byExt = {};
  for (const f of candidates) {
    const ext = path.extname(f).replace(/^\./, "") || "unknown";
    byExt[ext] = (byExt[ext] || 0) + 1;
  }
  return { count: candidates.size, files: [...candidates].sort(), byExt };
}

function detectTideDocs(root) {
  const markers = ["docs/tide/development-philosophy.md", "docs/tide/adoption.md", "docs/development-flows.md", "packs/tide-guide/manifest.json"];
  const found = markers.filter((m) => fs.existsSync(path.join(root, m)));
  const agents = safeRead(path.join(root, "AGENTS.md")) || "";
  const mentionsTide = /tide/i.test(agents) || found.length > 0;
  return { present: found.length > 0 || /tide/i.test(agents), markers: found, mentionsTide };
}

function readVerification(root) {
  const manifestRel = "verification/verification.yaml";
  const abs = path.join(root, manifestRel);
  const exists = fs.existsSync(abs);
  let bindings = null;
  let parseError = null;
  if (exists) {
    try {
      bindings = loadVerificationManifest({ workspace: root }).bindings;
    } catch (err) {
      parseError = String(err?.message || err);
    }
  }
  return { manifestRel, exists, parseError, bindings };
}

function readBlueprints(root) {
  try {
    const bp = discoverBlueprints({ workspace: root });
    return { ...bp, error: null };
  } catch (err) {
    return {
      files: [],
      parseErrors: [],
      storyCount: 0,
      scenarioCount: 0,
      error: String(err?.message || err),
    };
  }
}

export function buildAdoptionAudit({ workspace = process.cwd(), now = new Date() } = {}) {
  const root = path.resolve(workspace);
  const files = walkFiles(root);
  const pkg = detectPackage(root);
  const workflows = detectWorkflows(root, files);
  const ui = detectUiSurface(files);
  const openspec = detectOpenSpec(root, files);
  const tests = detectTestFiles(root, files);
  const docs = detectTideDocs(root);
  const verification = readVerification(root);
  const blueprints = readBlueprints(root);

  let audit = null;
  let auditError = null;
  if (verification.exists && blueprints.files.length > 0 && !verification.parseError) {
    try {
      audit = buildVerificationAudit({ workspace: root });
    } catch (err) {
      auditError = String(err?.message || err);
    }
  }
  const bindings = verification.bindings ?? [];
  const scenarios = blueprints.scenarioCount || 0;
  const stories = blueprints.storyCount || 0;
  const boundScenarios = audit?.summary?.boundScenarios ?? 0;
  const boundStories = audit?.summary?.boundStories ?? 0;
  const nodeBindings = audit?.summary?.nodeBindings ?? bindings.filter((b) => (b.tests || []).some((t) => t?.kind === "node")).length;
  const playwrightBindings = audit?.summary?.playwrightBindings ?? bindings.filter((b) => (b.tests || []).some((t) => t?.kind === "playwright")).length;
  const visualBindings = audit?.summary?.visualBindings ?? bindings.filter((b) => b?.visual === true).length;
  const iterationsDir = path.join(root, "verification/iterations");
  const iterationCount = fs.existsSync(iterationsDir)
    ? fs.readdirSync(iterationsDir, { withFileTypes: true }).filter((d) => d.isDirectory()).length
    : 0;
  const hasIterations = iterationCount > 0 && fs.existsSync(path.join(iterationsDir, "index.json"));
  const verifiabilityGateFile = fs.existsSync(path.join(root, "scripts/check-verifiability.mjs"));

  const gates = [];
  const addGate = (id, label, status, detail, phase, priority) => {
    gates.push({ id, label, status, detail, phase, priority });
  };

  addGate(
    "blueprints",
    "蓝图基线（product-blueprints）",
    stories > 0 ? "pass" : "gap",
    stories > 0
      ? `${blueprints.files.length} 个蓝图 / ${stories} 条故事 / ${scenarios} 个验收场景`
      : blueprints.error || "未发现含 user_stories + acceptance 的蓝图",
    "baseline",
    "P0",
  );

  addGate(
    "verification-manifest",
    "验证绑定清单（verification/verification.yaml）",
    verification.exists && !verification.parseError ? "pass" : "gap",
    verification.exists
      ? verification.parseError
        ? `清单不可解析：${verification.parseError}`
        : `存在，${bindings.length} 条 binding`
      : "未发现 verification/verification.yaml",
    "baseline",
    "P0",
  );

  addGate(
    "test-bindings",
    "存量测试已绑定蓝图场景",
    scenarios > 0 && bindings.length > 0 && boundScenarios > 0 ? "pass" : "gap",
    scenarios > 0
      ? `${boundStories}/${stories} 故事、${boundScenarios}/${scenarios} 场景已绑定（${nodeBindings} node / ${playwrightBindings} playwright）`
      : "先建立蓝图与验证清单，再补挂测试",
    "bind",
    "P1",
  );

  addGate(
    "ci-verification",
    "CI 固定运行绑定测试并产出证据",
    workflows.hasValidate && workflows.hasRunNode ? "pass" : "gap",
    workflows.files.length === 0
      ? "未发现 CI workflow"
      : workflows.hasValidate && workflows.hasRunNode
        ? `已在 ${workflows.files.length} 个 workflow 接入 validate + run-node${workflows.hasEvidenceJob ? " + evidence job" : ""}`
        : `validate=${workflows.hasValidate} run-node=${workflows.hasRunNode} evidence=${workflows.hasEvidenceJob}`,
    "evidence",
    workflows.files.length === 0 ? "P0" : "P1",
  );

  if (ui.hasUi) {
    addGate(
      "visual-evidence",
      "用户可见界面的视觉证据",
      visualBindings > 0 && playwrightBindings > 0 ? "pass" : "gap",
      visualBindings > 0 && playwrightBindings > 0
        ? `${visualBindings} 条 visual 绑定 / ${playwrightBindings} 条 playwright 绑定（检测到 ${ui.uiFileCount} 个 UI 文件）`
        : `检测到 ${ui.uiFileCount} 个 UI 文件，但 visual=${visualBindings} playwright=${playwrightBindings}`,
      "evidence",
      "P1",
    );
  } else {
    addGate("visual-evidence", "用户可见界面的视觉证据", "not_applicable", "未检测到用户可见 UI 源码目录", "evidence", "P1");
  }

  addGate(
    "verifiability-gate",
    "可验证性机检门禁（check-verifiability）",
    verifiabilityGateFile && workflows.hasVerifiabilityGate ? "pass" : "gap",
    verifiabilityGateFile
      ? workflows.hasVerifiabilityGate
        ? "scripts/check-verifiability.mjs 存在且已接入 CI"
        : "scripts/check-verifiability.mjs 存在但 CI 未调用"
      : "未发现 scripts/check-verifiability.mjs 实现时门禁",
    "governance",
    "P2",
  );

  addGate(
    "openspec-flow",
    "OpenSpec 变更/规格工作流",
    openspec.present && (openspec.specs > 0 || openspec.changes > 0) ? "pass" : "gap",
    openspec.present ? `openspec/ 已存在（规格 ${openspec.specs}，change ${openspec.changes}）` : "未发现 openspec/",
    "governance",
    "P2",
  );

  addGate(
    "evidence-loop",
    "证据迭代可被 Tide 看板消费",
    hasIterations ? "pass" : "gap",
    hasIterations
      ? `verification/iterations 已存在（${iterationCount} 个迭代）`
      : "尚未生成 verification/iterations/<id>/（CI sync/ingest 或本地 sync）",
    "evidence",
    "P2",
  );

  addGate(
    "tide-guide",
    "Tide 流程文档与随包指南",
    docs.present ? "pass" : "gap",
    docs.present ? `已发现 ${docs.markers.join(", ") || "AGENTS.md 中的 Tide 说明"}` : "未发现 docs/tide 或 tide-guide 说明",
    "governance",
    "P3",
  );

  const applicable = gates.filter((g) => g.status !== "not_applicable");
  const passed = applicable.filter((g) => g.status === "pass");
  const score = applicable.length ? Math.round((passed.length / applicable.length) * 100) : 0;

  let level = "L0-traditional";
  if (stories > 0 && bindings.length === 0) level = "L1-blueprinted";
  else if (bindings.length > 0 && !(workflows.hasValidate && workflows.hasRunNode)) level = "L2-bound";
  else if (workflows.hasValidate && workflows.hasRunNode) {
    const visualOk = !ui.hasUi || visualBindings > 0;
    const gateOk = verifiabilityGateFile && workflows.hasVerifiabilityGate;
    level = gateOk && visualOk ? "L4-tide-native" : "L3-evidenced";
  }
  if (stories === 0 && bindings.length === 0) level = "L0-traditional";

  return {
    schema: ADOPTION_AUDIT_SCHEMA,
    ok: true,
    generatedAt: now.toISOString(),
    workspace: root,
    level,
    score,
    gates,
    gaps: gates.filter((g) => g.status === "gap").map((g) => ({ id: g.id, label: g.label, detail: g.detail, phase: g.phase, priority: g.priority })),
    inventory: {
      package: {
        found: pkg.found,
        name: pkg.name,
        scripts: Object.keys(pkg.scripts).sort(),
        testFrameworks: pkg.testFrameworks,
      },
      filesScanned: files.length,
      ui,
      tests: { count: tests.count, byExt: tests.byExt, sample: tests.files.slice(0, 20) },
      workflows,
      openspec,
      docs,
      iterations: { count: iterationCount, hasIndex: hasIterations },
    },
    verification: {
      manifest: verification.manifestRel,
      manifestExists: verification.exists,
      manifestParseError: verification.parseError,
      blueprintFiles: blueprints.files.length,
      stories,
      scenarios,
      bindings: bindings.length,
      boundStories,
      boundScenarios,
      nodeBindings,
      playwrightBindings,
      visualBindings,
      coverage: {
        story: stories ? boundStories / stories : 0,
        scenario: scenarios ? boundScenarios / scenarios : 0,
      },
      auditError: auditError || blueprints.error || null,
    },
  };
}

const TASKS = {
  blueprints: {
    title: "建立蓝图基线：把现有能力写成带 Given/When/Then 的用户故事",
    action:
      "用 tide-explore 为存量项目写 product-blueprints/<domain>.yaml（至少一条用户故事带真实可触发的 acceptance），跑 node scripts/check-product-blueprint.mjs --strict product-blueprints/<domain>.yaml。",
    command: "node scripts/check-product-blueprint.mjs --strict product-blueprints/<domain>.yaml",
  },
  "verification-manifest": {
    title: "创建验证绑定清单骨架",
    action: "运行 bootstrap 生成 verification/verification.yaml（schema tide-verification-manifest/1，bindings: []），后续逐条补挂。",
    command: "node scripts/tide-adopt.mjs bootstrap --workspace .",
  },
  "test-bindings": {
    title: "把存量测试按真实覆盖关系补挂到蓝图故事/验收场景",
    action:
      "先跑审计生成 verification/backfill-report.md，按“已有测试且断言与场景 given/when/then 对应”的原则逐批补挂；mock/mixed 写清 note，禁止凑数。每批补完跑 tide-verification validate。",
    command: "node scripts/tide-verification-audit.mjs --out verification/backfill-report.md",
  },
  "ci-verification": {
    title: "把验证清单接入 CI：validate + run-node（UI 再加 Playwright 证据模式）",
    action:
      "在 CI 增加固定环节：tide-verification.mjs validate、run-node，以及带 PW_VERIFY_EVIDENCE_DIR 的 Playwright（screenshot/video on）与 sync/ingest，产物上传为证据 artifact。",
    command: "node scripts/tide-verification.mjs validate --manifest verification/verification.yaml",
  },
  "visual-evidence": {
    title: "为 UI 故事补 visual:true Playwright 绑定与截图/录屏",
    action:
      "新增/修改 e2e 用例在真实页面执行交互断言，testInfo.attach 附关键截图，manifest 登记 visual: true + titleIncludes；证据模式自动录屏。",
    command: "PW_VERIFY_EVIDENCE_DIR=verification-artifacts/browser npx playwright test --project=fast",
  },
  "verifiability-gate": {
    title: "启用实现时可验证性机检（写测试即写证据）",
    action: "引入 scripts/check-verifiability.mjs 并在 CI 的 pull_request 上运行；UI 改动需同批 visual Playwright binding，源码改动需同批绑定测试，改动测试必须被 binding 引用。",
    command: "node scripts/check-verifiability.mjs --base origin/main --head HEAD",
  },
  "openspec-flow": {
    title: "初始化 OpenSpec 变更/规格工作流",
    action: "创建 openspec/ 目录与至少一份 specs 或 changes 文档，让需求有 proposal/tasks/specs 载体，可被 Tide 派发。",
    command: "openspec new change <change-id>",
  },
  "evidence-loop": {
    title: "跑通一轮证据迭代并写入 verification/iterations",
    action: "用 CI 或本地 sync/ingest 生成 verification/iterations/<id>/（iteration.json / bundle.json / 截图录屏），确认 Tide 看板 #/tide?view=evidence 可见。",
    command: "node scripts/tide-verification.mjs sync --manifest verification/verification.yaml --out verification/iterations/<id>",
  },
  "tide-guide": {
    title: "补齐 Tide 流程文档与随包指南",
    action: "引入 docs/tide（development-philosophy / development-flows / verification-evidence / adoption）并在 AGENTS.md 写明可验证性红线。",
    command: "node scripts/tide-adopt.mjs audit --workspace .",
  },
};

export function buildAdoptionPlan(audit) {
  const order = { P0: 0, P1: 1, P2: 2, P3: 3 };
  const tasks = (audit.gaps || [])
    .slice()
    .sort((a, b) => (order[a.priority] ?? 9) - (order[b.priority] ?? 9))
    .map((gap) => {
      const meta = TASKS[gap.id] || {
        title: gap.label,
        action: gap.detail,
        command: null,
      };
      return {
        id: gap.id,
        priority: gap.priority,
        phase: gap.phase,
        title: meta.title,
        why: gap.detail,
        action: meta.action,
        command: meta.command,
      };
    });
  const verification = audit.verification || {};
  if (
    verification.scenarios > 0 &&
    verification.boundScenarios < verification.scenarios &&
    !tasks.some((t) => t.id === "test-bindings" || t.id === "coverage-backfill")
  ) {
    const remaining = verification.scenarios - verification.boundScenarios;
    tasks.push({
      id: "coverage-backfill",
      priority: "P2",
      phase: "bind",
      title: `继续回补未绑定验收场景（当前 ${verification.boundScenarios}/${verification.scenarios}，尚缺 ${remaining}）`,
      why: `已有绑定机制，但存量测试与蓝图场景尚未一一挂账：已绑定 ${verification.boundStories}/${verification.stories} 故事、${verification.boundScenarios}/${verification.scenarios} 场景`,
      action:
        "按蓝图分组逐批回补：先选用户可见、已有测试、近期改过的故事；只挂断言与场景真正对应的测试，mock/mixed 写 note；每批跑 tide-verification validate + tide-verification-audit 更新缺口账本。",
      command: "node scripts/tide-verification-audit.mjs --out verification/backfill-report.md",
    });
  }
  const phases = ["baseline", "bind", "evidence", "governance"].map((phase) => ({
    phase,
    tasks: tasks.filter((t) => t.phase === phase),
  }));
  return {
    schema: ADOPTION_PLAN_SCHEMA,
    generatedAt: audit.generatedAt,
    workspace: audit.workspace,
    level: audit.level,
    score: audit.score,
    totalTasks: tasks.length,
    tasks,
    phases,
  };
}

export function renderAdoptionAuditMarkdown(audit) {
  const lines = [];
  lines.push("# 存量项目 Tide 化审计报告");
  lines.push("");
  lines.push(`生成时间：${audit.generatedAt}`);
  lines.push(`接入等级：\`${audit.level}\`（${audit.score}% 门禁通过）`);
  lines.push("");
  lines.push("## 门禁状态");
  lines.push("");
  lines.push("| 门禁 | 状态 | 说明 |");
  lines.push("| --- | --- | --- |");
  for (const g of audit.gates) {
    const badge = g.status === "pass" ? "PASS" : g.status === "gap" ? "GAP" : "N/A";
    lines.push(`| ${g.label} | ${badge} | ${String(g.detail || "").replace(/\|/g, "\\|")} |`);
  }
  lines.push("");
  lines.push("## 盘点");
  lines.push("");
  const inv = audit.inventory;
  const ver = audit.verification;
  lines.push(`- 扫描文件：${inv.filesScanned}`);
  lines.push(`- 蓝图：${ver.blueprintFiles} 文件 / ${ver.stories} 故事 / ${ver.scenarios} 场景`);
  lines.push(`- 验证清单：${ver.manifestExists ? `${ver.bindings} 条 binding` : "缺失"}（已绑定 ${ver.boundStories}/${ver.stories} 故事、${ver.boundScenarios}/${ver.scenarios} 场景）`);
  lines.push(`- UI 面：${inv.ui.hasUi ? `${inv.ui.uiFileCount} 个文件` : "未检测到"}；visual bindings=${ver.visualBindings}`);
  lines.push(`- 候选测试：${inv.tests.count}（${Object.entries(inv.tests.byExt).map(([k, v]) => `${k}:${v}`).join(", ") || "无"}）`);
  lines.push(`- CI workflow：${inv.workflows.files.length ? inv.workflows.files.join(", ") : "未发现"}（validate=${inv.workflows.hasValidate}, run-node=${inv.workflows.hasRunNode}, evidence=${inv.workflows.hasEvidenceJob}, verifiability-gate=${inv.workflows.hasVerifiabilityGate}）`);
  lines.push(`- OpenSpec：${inv.openspec.present ? `规格 ${inv.openspec.specs} / change ${inv.openspec.changes}` : "未发现"}`);
  lines.push(`- 证据迭代：${inv.iterations.count} 个${inv.iterations.hasIndex ? "" : "（无 index.json）"}`);
  lines.push("");
  if (audit.gaps.length) {
    lines.push("## 缺口（按优先级）");
    lines.push("");
    for (const g of audit.gaps) lines.push(`- [${g.priority}] \`${g.id}\` — ${g.label}：${g.detail}`);
    lines.push("");
  } else {
    lines.push("## 缺口");
    lines.push("");
    lines.push("无：当前项目已达到 L4-tide-native。");
    lines.push("");
  }
  return lines.join("\n");
}

export function renderAdoptionPlanMarkdown(plan) {
  const lines = [];
  lines.push("# 存量项目 Tide 化迁移计划");
  lines.push("");
  lines.push(`生成时间：${plan.generatedAt}`);
  lines.push(`当前等级：\`${plan.level}\`（${plan.score}%）；待办 ${plan.totalTasks} 项`);
  lines.push("");
  for (const group of plan.phases) {
    if (!group.tasks.length) continue;
    lines.push(`## ${group.phase}`);
    lines.push("");
    for (const t of group.tasks) {
      lines.push(`- [ ] **[${t.priority}] ${t.title}**`);
      lines.push(`  - 原因：${t.why}`);
      lines.push(`  - 动作：${t.action}`);
      if (t.command) lines.push(`  - 命令：\`${t.command}\``);
    }
    lines.push("");
  }
  if (!plan.totalTasks) {
    lines.push("无需迁移动作：六项门禁均已通过。");
    lines.push("");
  }
  return lines.join("\n");
}

export function bootstrapAdoption({ workspace = process.cwd(), dryRun = false, now = new Date() } = {}) {
  const root = path.resolve(workspace);
  const before = buildAdoptionAudit({ workspace: root, now });
  const manifestRel = "verification/verification.yaml";
  const manifestAbs = path.join(root, manifestRel);
  const written = [];
  const skipped = [];
  const ops = [];
  if (fs.existsSync(manifestAbs)) {
    skipped.push(manifestRel);
  } else {
    const yamlText = [
      "schema: tide-verification-manifest/1",
      "version: 1",
      `updated: '${now.toISOString().slice(0, 10)}'`,
      "bindings: []",
      "",
    ].join("\n");
    ops.push([manifestRel, yamlText]);
  }

  const afterManifest = { ...before, verification: { ...before.verification, manifestExists: true, bindings: 0 } };
  const report = renderAdoptionAuditMarkdown(afterManifest);
  const plan = renderAdoptionPlanMarkdown(buildAdoptionPlan(afterManifest));
  ops.push(["docs/tide-adoption-report.md", report]);
  ops.push(["docs/tide-adoption-plan.md", plan]);

  for (const [rel, content] of ops) {
    const abs = path.join(root, rel);
    if (fs.existsSync(abs)) {
      skipped.push(rel);
      continue;
    }
    if (!dryRun) {
      fs.mkdirSync(path.dirname(abs), { recursive: true });
      fs.writeFileSync(abs, content);
    }
    written.push(rel);
  }
  return {
    schema: "tide-adoption-bootstrap/1",
    ok: true,
    dryRun,
    workspace: root,
    written,
    skipped,
    next: buildAdoptionPlan(before).tasks.slice(0, 5),
  };
}
