// Tide 验证补挂审计核心（us-tide-verification-historical-backfill A1）.
//
// 只读扫描 product-blueprints/*.yaml 与 verification/verification.yaml，回答：
//   - 蓝图里有多少故事 / 验收场景，验证清单实际绑定了多少；
//   - 每个蓝图还缺哪些未绑定故事（按蓝图分组，形成可追踪账本）；
//   - 清单引用了哪些测试文件，仓内共有多少候选测试文件、还有多少未挂账。
//
// 历史未覆盖不阻断 CI；但清单缺失 / 不可解析 / 蓝图解析失败 / 悬空绑定属于
// 账本失真，必须 fail-closed（CLI 非零退出），避免审计把坏清单当绿灯。

import fs from "node:fs";
import path from "node:path";
import yaml from "js-yaml";
import { loadVerificationManifestDocument } from "./tide-verification-manifest.js";

export const AUDIT_SCHEMA = "tide-verification-audit/1";

const IGNORED_DIRS = new Set([
  ".git",
  "node_modules",
  "dist",
  "build",
  "coverage",
  "verification-artifacts",
  ".next",
  ".cache",
]);

function compareText(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function normalizeRel(p) {
  return String(p ?? "").replace(/\\/g, "/").replace(/^\.\//, "");
}

function errorWithCode(code, message) {
  const err = new Error(message);
  err.code = code;
  return err;
}

export function discoverBlueprints({ workspace = process.cwd(), blueprintDir = "product-blueprints" } = {}) {
  const root = path.resolve(workspace);
  const dirAbs = path.resolve(root, blueprintDir);
  if (!fs.existsSync(dirAbs) || !fs.statSync(dirAbs).isDirectory()) {
    throw errorWithCode("VERIFICATION_BLUEPRINT_DIR_MISSING", `blueprint directory missing: ${blueprintDir}`);
  }

  const yamlFiles = fs
    .readdirSync(dirAbs)
    .filter((name) => name.endsWith(".yaml") || name.endsWith(".yml"))
    .sort(compareText);

  const files = [];
  const parseErrors = [];
  let storyCount = 0;
  let scenarioCount = 0;

  for (const fileName of yamlFiles) {
    const fileAbs = path.join(dirAbs, fileName);
    const rel = normalizeRel(path.posix.join(normalizeRel(blueprintDir), fileName));
    let doc;
    try {
      doc = yaml.load(fs.readFileSync(fileAbs, "utf8"));
    } catch (err) {
      parseErrors.push({ file: rel, error: String(err?.message || err) });
      continue;
    }
    if (!doc || !Array.isArray(doc.user_stories)) continue;

    const stories = [];
    for (const raw of doc.user_stories) {
      if (!raw || typeof raw !== "object" || !raw.id) continue;
      const acceptance = Array.isArray(raw.acceptance) ? raw.acceptance : [];
      const scenarios = acceptance
        .filter((a) => a && typeof a === "object" && a.id)
        .map((a) => String(a.id));
      stories.push({
        id: String(raw.id),
        title: raw.title ? String(raw.title) : "",
        status: raw.status ? String(raw.status) : "",
        scenarios,
      });
      storyCount += 1;
      scenarioCount += scenarios.length;
    }
    if (stories.length === 0 && doc.user_stories.length === 0) {
      // 空故事数组仍计入蓝图数，方便发现「声明了故事字段却空了」的回归。
    }
    files.push({
      file: rel,
      name: doc.name ? String(doc.name) : undefined,
      version: doc.version !== undefined ? doc.version : undefined,
      stories,
      storyCount: stories.length,
      scenarioCount: stories.reduce((n, s) => n + s.scenarios.length, 0),
    });
  }

  return { files, parseErrors, storyCount, scenarioCount };
}

export function loadVerificationManifest({ workspace = process.cwd(), manifestPath = "verification/verification.yaml" } = {}) {
  const root = path.resolve(workspace);
  const loaded = loadVerificationManifestDocument({ workspace: root, manifestPath });
  if (!loaded.ok) {
    const msg = loaded.errors.join("; ");
    const missing = loaded.errors.some((e) => /manifest missing/.test(e));
    throw errorWithCode(
      missing ? "VERIFICATION_MANIFEST_MISSING" : "VERIFICATION_MANIFEST_INVALID",
      missing ? `verification manifest missing: ${normalizeRel(manifestPath)}` : `verification manifest unreadable: ${msg}`,
    );
  }
  const doc = loaded.raw;
  if (!doc || typeof doc !== "object" || !Array.isArray(doc.bindings)) {
    throw errorWithCode("VERIFICATION_MANIFEST_INVALID", "verification manifest must declare a bindings array");
  }
  return {
    doc,
    path: normalizeRel(manifestPath),
    bindings: doc.bindings,
    fragments: loaded.fragments,
    manifestSha256: loaded.manifestSha256,
  };
}

export function listCandidateTests({ workspace = process.cwd() } = {}) {
  const root = path.resolve(workspace);
  const tests = [];
  function walk(relDir) {
    const absDir = path.join(root, relDir);
    let entries;
    try {
      entries = fs.readdirSync(absDir, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => compareText(a.name, b.name));
    for (const entry of entries) {
      if (entry.isDirectory()) {
        if (IGNORED_DIRS.has(entry.name)) continue;
        walk(relDir ? path.posix.join(relDir, entry.name) : entry.name);
      } else if (entry.isFile() && /\.(?:test|spec)\.(?:m?js|cjs)$/.test(entry.name)) {
        tests.push(relDir ? path.posix.join(relDir, entry.name) : entry.name);
      }
    }
  }
  walk("");
  return tests.sort(compareText);
}

function countBy(items, fn) {
  const map = new Map();
  for (const item of items) {
    const key = fn(item);
    map.set(key, (map.get(key) ?? 0) + 1);
  }
  return Object.fromEntries([...map.entries()].sort((a, b) => compareText(a[0], b[0])));
}

export function buildVerificationAudit({ workspace = process.cwd(), manifestPath = "verification/verification.yaml", blueprintDir = "product-blueprints" } = {}) {
  const root = path.resolve(workspace);
  const manifest = loadVerificationManifest({ workspace: root, manifestPath });
  const blueprints = discoverBlueprints({ workspace: root, blueprintDir });
  const candidateTests = listCandidateTests({ workspace: root });

  const storyKey = (blueprint, story) => `${normalizeRel(blueprint)}#${story}`;
  const scenarioKey = (blueprint, story, scenario) => `${storyKey(blueprint, story)}::${scenario}`;

  const boundScenarios = new Set();
  const boundStories = new Set();
  const duplicateScenarios = [];
  const danglingBindings = [];
  const referencedByFile = new Map();

  for (const binding of manifest.bindings) {
    if (!binding || typeof binding !== "object") continue;
    const blueprint = normalizeRel(binding.blueprint);
    const story = String(binding.story ?? "");
    const scenario = String(binding.scenario ?? "");
    const bp = blueprints.files.find((f) => f.file === blueprint);
    const foundStory = bp?.stories.find((s) => s.id === story);
    const scenarioExists = Boolean(foundStory?.scenarios.includes(scenario));
    if (!bp || !foundStory || !scenarioExists) {
      danglingBindings.push({
        id: binding.id ? String(binding.id) : undefined,
        blueprint,
        story,
        scenario,
        reason: !bp ? "blueprint_not_found" : !foundStory ? "story_not_found" : "scenario_not_found",
      });
    } else {
      const sk = scenarioKey(blueprint, story, scenario);
      if (boundScenarios.has(sk)) duplicateScenarios.push(sk);
      boundScenarios.add(sk);
      boundStories.add(storyKey(blueprint, story));
    }

    const tests = Array.isArray(binding.tests) ? binding.tests : [];
    for (const t of tests) {
      const file = normalizeRel(t?.file);
      if (!file) continue;
      const kind = String(t?.kind ?? "unknown");
      const exists = fs.existsSync(path.resolve(root, file));
      const prev = referencedByFile.get(file) ?? { file, kinds: new Set(), bindingCount: 0, exists };
      prev.kinds.add(kind);
      prev.bindingCount += 1;
      referencedByFile.set(file, prev);
    }
  }

  const referencedTests = [...referencedByFile.values()]
    .map((v) => ({ file: v.file, kinds: [...v.kinds].sort(compareText), bindingCount: v.bindingCount, exists: v.exists }))
    .sort((a, b) => compareText(a.file, b.file));
  const referencedTestSet = new Set(referencedTests.map((t) => t.file));
  const candidateSet = new Set(candidateTests);
  const candidateMissingFromDisk = referencedTests.filter((t) => !t.exists).map((t) => t.file);
  const referencedNotCandidate = referencedTests
    .map((t) => t.file)
    .filter((f) => !candidateSet.has(f) && !candidateMissingFromDisk.includes(f));

  const blueprintGaps = blueprints.files.map((bp) => {
    const boundStoryIds = [];
    const unboundStories = [];
    let boundScenarioCount = 0;
    for (const story of bp.stories) {
      const sk = storyKey(bp.file, story.id);
      if (boundStories.has(sk)) boundStoryIds.push(story.id);
      else unboundStories.push({ id: story.id, title: story.title, status: story.status, scenarios: story.scenarios });
      for (const scenario of story.scenarios) {
        if (boundScenarios.has(scenarioKey(bp.file, story.id, scenario))) boundScenarioCount += 1;
      }
    }
    return {
      blueprint: bp.file,
      stories: bp.storyCount,
      scenarios: bp.scenarioCount,
      boundStories: boundStoryIds.length,
      boundScenarios: boundScenarioCount,
      unboundStories: unboundStories.map(({ id, title, status }) => ({ id, title, status })),
      unboundStoryCount: unboundStories.length,
      uncoveredScenarioCount: bp.scenarioCount - boundScenarioCount,
      storyCoverage: bp.storyCount ? boundStoryIds.length / bp.storyCount : 0,
      scenarioCoverage: bp.scenarioCount ? boundScenarioCount / bp.scenarioCount : 0,
    };
  });

  const scenarioBindingCount = manifest.bindings.length;
  const nodeBindingCount = manifest.bindings.filter((b) => (b.tests ?? []).some((t) => t?.kind === "node")).length;
  const playwrightBindingCount = manifest.bindings.filter((b) => (b.tests ?? []).some((t) => t?.kind === "playwright")).length;
  const visualBindingCount = manifest.bindings.filter((b) => b?.visual === true).length;

  const errors = [
    ...blueprints.parseErrors.map((e) => ({ code: "BLUEPRINT_PARSE_FAILED", ...e })),
    ...danglingBindings.map((d) => ({ code: "DANGLING_BINDING", ...d })),
    ...duplicateScenarios.map((key) => ({ code: "DUPLICATE_SCENARIO_BINDING", key })),
  ];

  return {
    schema: AUDIT_SCHEMA,
    ok: errors.length === 0,
    manifest: manifest.path,
    summary: {
      blueprintFiles: blueprints.files.length,
      stories: blueprints.storyCount,
      acceptanceScenarios: blueprints.scenarioCount,
      bindings: scenarioBindingCount,
      boundScenarios: boundScenarios.size,
      boundStories: boundStories.size,
      unboundStories: blueprints.storyCount - boundStories.size,
      unboundScenarios: blueprints.scenarioCount - boundScenarios.size,
      nodeBindings: nodeBindingCount,
      playwrightBindings: playwrightBindingCount,
      visualBindings: visualBindingCount,
      referencedTestFiles: referencedTests.length,
      referencedTestFilesMissing: candidateMissingFromDisk.length,
      candidateTestFiles: candidateTests.length,
      unreferencedCandidateTestFiles: candidateTests.filter((f) => !referencedTestSet.has(f)).length,
    },
    coverage: {
      blueprintFilesWithBoundStory: blueprintGaps.filter((g) => g.boundStories > 0).length,
      blueprintFilesWithNoBinding: blueprintGaps.filter((g) => g.boundStories === 0).map((g) => g.blueprint),
      storyCoverage: blueprints.storyCount ? boundStories.size / blueprints.storyCount : 0,
      scenarioCoverage: blueprints.scenarioCount ? boundScenarios.size / blueprints.scenarioCount : 0,
    },
    blueprintGaps,
    referencedTests,
    candidateTests: {
      total: candidateTests.length,
      byExtension: countBy(candidateTests, (f) => path.extname(f).slice(1)),
      byTopDirectory: countBy(candidateTests, (f) => f.includes("/") ? f.split("/")[0] : "(root)"),
      referenced: candidateTests.filter((f) => referencedTestSet.has(f)).length,
      unreferenced: candidateTests.filter((f) => !referencedTestSet.has(f)).length,
      referencedNotCandidate,
    },
    duplicateScenarios,
    danglingBindings,
    errors,
  };
}

function fmtPct(n) {
  return `${(Number(n || 0) * 100).toFixed(1)}%`;
}

function escapeCell(text) {
  return String(text ?? "").replace(/\|/g, "\\|").replace(/\n/g, " ");
}

export function renderVerificationAuditMarkdown(audit) {
  const s = audit.summary;
  const lines = [];
  lines.push("# Tide 验证补挂审计 / Verification Backfill Audit");
  lines.push("");
  lines.push(`- manifest: \`${audit.manifest}\``);
  lines.push(`- schema: \`${audit.schema}\``);
  lines.push(`- status: ${audit.ok ? "ok" : "fail-closed（存在账本结构错误）"}`);
  lines.push("");
  lines.push("## 总览 / Summary");
  lines.push("");
  lines.push("| 指标 | 数值 |");
  lines.push("| --- | ---: |");
  lines.push(`| 含 user_stories 的蓝图文件 | ${s.blueprintFiles} |`);
  lines.push(`| 蓝图故事总数 | ${s.stories} |`);
  lines.push(`| 验收场景总数 | ${s.acceptanceScenarios} |`);
  lines.push(`| 已绑定故事 | ${s.boundStories} (${fmtPct(audit.coverage.storyCoverage)}) |`);
  lines.push(`| 已绑定验收场景 | ${s.boundScenarios} (${fmtPct(audit.coverage.scenarioCoverage)}) |`);
  lines.push(`| 未绑定故事 | ${s.unboundStories} |`);
  lines.push(`| 未绑定验收场景 | ${s.unboundScenarios} |`);
  lines.push(`| 验证清单绑定总数 | ${s.bindings}（node ${s.nodeBindings} / playwright ${s.playwrightBindings} / visual ${s.visualBindings}） |`);
  lines.push(`| 清单引用测试文件 | ${s.referencedTestFiles}（缺失 ${s.referencedTestFilesMissing}） |`);
  lines.push(`| 仓内候选测试文件 | ${s.candidateTestFiles}（被引用 ${s.candidateTestFiles - s.unreferencedCandidateTestFiles} / 未引用 ${s.unreferencedCandidateTestFiles}） |`);
  lines.push("");
  lines.push("## 按蓝图覆盖 / Coverage by Blueprint");
  lines.push("");
  lines.push("| 蓝图 | 故事 | 已绑定故事 | 未绑定故事 | 验收场景 | 已绑定场景 | 故事覆盖 | 场景覆盖 |");
  lines.push("| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |");
  for (const g of audit.blueprintGaps) {
    lines.push(`| \`${escapeCell(g.blueprint)}\` | ${g.stories} | ${g.boundStories} | ${g.unboundStoryCount} | ${g.scenarios} | ${g.boundScenarios} | ${fmtPct(g.storyCoverage)} | ${fmtPct(g.scenarioCoverage)} |`);
  }
  lines.push("");
  lines.push("## 未绑定故事缺口（按蓝图分组） / Unbound Story Gaps");
  lines.push("");
  let gapCount = 0;
  for (const g of audit.blueprintGaps) {
    if (g.unboundStories.length === 0) continue;
    gapCount += g.unboundStories.length;
    lines.push(`### \`${g.blueprint}\`（${g.unboundStoryCount} / ${g.stories}）`);
    lines.push("");
    for (const story of g.unboundStories) {
      lines.push(`- \`${story.id}\` — ${story.title || "(untitled)"}${story.status ? ` [${story.status}]` : ""}`);
    }
    lines.push("");
  }
  if (gapCount === 0) {
    lines.push("所有蓝图故事均已绑定。");
    lines.push("");
  }
  lines.push("## 被验证清单引用的测试文件 / Referenced Tests");
  lines.push("");
  if (audit.referencedTests.length === 0) {
    lines.push("（清单未引用任何测试文件）");
  } else {
    lines.push("| 测试文件 | 类型 | 绑定数 | 磁盘存在 |");
    lines.push("| --- | --- | ---: | --- |");
    for (const t of audit.referencedTests) {
      lines.push(`| \`${escapeCell(t.file)}\` | ${escapeCell(t.kinds.join(", "))} | ${t.bindingCount} | ${t.exists ? "yes" : "MISSING"} |`);
    }
  }
  lines.push("");
  lines.push("## 候选测试文件统计 / Candidate Tests");
  lines.push("");
  lines.push("| 维度 | 数值 |");
  lines.push("| --- | ---: |");
  for (const [ext, n] of Object.entries(audit.candidateTests.byExtension)) {
    lines.push(`| .${ext} | ${n} |`);
  }
  lines.push(`| 合计 | ${audit.candidateTests.total} |`);
  lines.push(`| 已被验证清单引用 | ${audit.candidateTests.referenced} |`);
  lines.push(`| 尚未挂账 | ${audit.candidateTests.unreferenced} |`);
  lines.push("");
  lines.push("### 顶层目录分布");
  lines.push("");
  lines.push("| 目录 | 候选测试数 |");
  lines.push("| --- | ---: |");
  for (const [dir, n] of Object.entries(audit.candidateTests.byTopDirectory)) {
    lines.push(`| \`${escapeCell(dir)}\` | ${n} |`);
  }
  lines.push("");
  if (audit.errors.length > 0) {
    lines.push("## 结构错误（fail-closed） / Errors");
    lines.push("");
    for (const e of audit.errors) {
      lines.push(`- \`${e.code}\` ${escapeCell(JSON.stringify(e))}`);
    }
    lines.push("");
  }
  return lines.join("\n");
}
