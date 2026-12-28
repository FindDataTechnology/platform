// lib/resume-draft.test.mjs —— career us-a-resume-draft 验收
//
// acc-a-resume-1：素材库有已确认经历与目标 JD → 生成简历 → 输出独立文件不覆盖旧版；
//                每段挂素材 id；素材没有的不写入。
// acc-a-resume-2：JD 关键词与素材对不上 → 生成 → 缺项列「待补充清单」交人，不编造。
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  ResumeDraftError,
  SCHEMA,
  buildResumeDraft,
  extractJdKeywords,
  normalizeMaterials,
} from "./resume-draft.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const CLI = path.join(ROOT, "scripts", "resume-draft.mjs");
const NOW = "2026-12-29T02:00:00.000Z";

const sha256 = (text) => createHash("sha256").update(text, "utf8").digest("hex");

function tmpDir(t, prefix = "resume-draft-") {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function runCli(args) {
  const res = spawnSync(process.execPath, [CLI, ...args], {
    cwd: ROOT,
    encoding: "utf8",
    timeout: 30_000,
  });
  let json = null;
  try {
    json = JSON.parse(res.stdout);
  } catch {
    /* 非 JSON 输出（人读面或 stderr） */
  }
  let error = null;
  try {
    error = JSON.parse(res.stderr).error ?? null;
  } catch {
    /* stderr 不是 JSON */
  }
  return { status: res.status, stdout: res.stdout, stderr: res.stderr, json, error };
}

function materialsFixture() {
  return {
    schema: "resume-materials/v1",
    materials: [
      {
        id: "mat-profile-1",
        kind: "profile",
        confirmed: true,
        name: "张三",
        phone: "13800000000",
        email: "zhang@example.com",
        city: "深圳",
        source: "用户原话：我叫张三，在深圳",
      },
      {
        id: "mat-exp-1",
        kind: "experience",
        confirmed: true,
        company: "某支付公司",
        role: "后端工程师",
        period: "2021-2024",
        bullets: [
          "维护订单后台日常需求",
          "主导交易系统重构，使用 Node.js 与 PostgreSQL，支撑高并发场景",
          "设计分布式任务调度，优化数据库查询性能",
        ],
        source: "用户原话：我在某支付公司做后端，主导了交易系统重构，系统扛高并发",
      },
      {
        id: "mat-exp-2",
        kind: "experience",
        confirmed: true,
        company: "某电商公司",
        role: "后端开发",
        period: "2019-2021",
        bullets: ["开发商品管理接口，使用 Node.js"],
        source: "用户原话：之前在电商公司写 Node.js 接口",
      },
      {
        id: "mat-project-1",
        kind: "project",
        confirmed: true,
        name: "简历副驾",
        role: "核心开发",
        period: "2024",
        bullets: ["用 TypeScript 实现关键词匹配与出处标注"],
        source: "用户原话：做过一个简历副驾",
      },
      {
        id: "mat-skill-1",
        kind: "skill",
        confirmed: true,
        name: "技术栈",
        items: ["Docker", "PostgreSQL", "Node.js", "TypeScript"],
        source: "用户原话：我会 Node.js、TypeScript、PostgreSQL、Docker",
      },
      {
        id: "mat-edu-1",
        kind: "education",
        confirmed: true,
        school: "某某大学",
        major: "计算机科学",
        degree: "本科",
        period: "2015-2019",
        source: "用户原话：本科计算机",
      },
      {
        id: "mat-unconf-1",
        kind: "experience",
        confirmed: false,
        company: "某未确认大厂",
        role: "架构师",
        bullets: ["精通 Kubernetes 与数据治理（未确认，不得写入）"],
        source: "用户还没确认这段",
      },
      {
        id: "mat-deleted-1",
        kind: "experience",
        confirmed: true,
        deleted: true,
        company: "已删除公司",
        bullets: ["已删除的段落不得再现"],
      },
    ],
  };
}

function matchedJd() {
  return {
    title: "高级后端工程师",
    company: "某科技公司",
    text: "负责高并发交易系统，要求熟悉 Node.js、TypeScript、PostgreSQL，有分布式经验。",
    keywords: ["高并发", "Node.js", "TypeScript", "PostgreSQL", "分布式"],
  };
}

function mismatchedJd() {
  return {
    title: "高级后端工程师",
    company: "某科技公司",
    text: "要求熟悉 Node.js，了解 Kubernetes、数据治理与 Rust 优先。",
    keywords: ["Node.js", "Kubernetes", "数据治理", "Rust"],
  };
}

/** 正文区（待补充清单之前）的内容行：## 章节内的 - 列表项与 ### 小标题。 */
function bodyContentLines(markdown) {
  const beforePending = markdown.split("## 待补充清单")[0];
  return beforePending.split("\n").filter((line) => line.startsWith("- ") || line.startsWith("### "));
}

function linesOfSection(markdown, heading) {
  const start = markdown.indexOf(`## ${heading}`);
  if (start < 0) return [];
  const rest = markdown.slice(start + heading.length + 3);
  const end = rest.indexOf("\n## ");
  return (end < 0 ? rest : rest.slice(0, end)).split("\n");
}

test("extractJdKeywords 从纯文本抽英文技术词与中文能力词，显式 keywords 优先", () => {
  const jd = "负责高并发分布式系统的后端开发，要求熟悉 Node.js、TypeScript、PostgreSQL 与 Kubernetes，有性能优化经验。";
  const keywords = extractJdKeywords(jd);
  for (const expected of ["高并发", "分布式", "后端", "Node.js", "TypeScript", "PostgreSQL", "Kubernetes", "性能优化"]) {
    assert.ok(keywords.includes(expected), `缺关键词 ${expected}：${JSON.stringify(keywords)}`);
  }
  assert.ok(!keywords.some((k) => ["and", "the", "with"].includes(k.toLowerCase())), `不应抽到停用词：${JSON.stringify(keywords)}`);

  const explicit = extractJdKeywords({ text: "随便写点", keywords: ["Node.js", "数据治理", "nodejs"] });
  assert.deepEqual(explicit, ["Node.js", "数据治理"]);
});

test("normalizeMaterials 只放行已确认且未删除素材，重复/缺 id 报错", () => {
  const { confirmed, excluded } = normalizeMaterials(materialsFixture());
  assert.ok(confirmed.some((m) => m.id === "mat-exp-1"));
  assert.ok(!confirmed.some((m) => m.id === "mat-unconf-1"));
  assert.ok(!confirmed.some((m) => m.id === "mat-deleted-1"));
  assert.deepEqual(excluded.unconfirmed, ["mat-unconf-1"]);
  assert.deepEqual(excluded.deleted, ["mat-deleted-1"]);

  assert.throws(
    () => normalizeMaterials({ materials: [{ id: "dup", confirmed: true }, { id: "dup", confirmed: true }] }),
    (err) => err instanceof ResumeDraftError && err.code === "DUPLICATE_MATERIAL_ID",
  );
  assert.throws(
    () => normalizeMaterials({ materials: [{ confirmed: true }] }),
    (err) => err instanceof ResumeDraftError && err.code === "INVALID_FIELD",
  );
});

test("acc-a-resume-1 内核：只用已确认素材、每段挂素材 id、按 JD 关键词重排", () => {
  const draft = buildResumeDraft({ materials: materialsFixture(), jd: matchedJd(), now: NOW });
  assert.equal(draft.schema, SCHEMA);
  assert.deepEqual(draft.pendingSupplement, []);
  assert.deepEqual(draft.materials.excluded.unconfirmed, ["mat-unconf-1"]);
  assert.deepEqual(draft.materials.excluded.deleted, ["mat-deleted-1"]);

  // 未确认/已删除素材的内容绝不写入，也不出现在出处索引
  for (const forbidden of ["某未确认大厂", "精通 Kubernetes", "已删除公司", "已删除的段落"]) {
    assert.ok(!draft.markdown.includes(forbidden), `不应写入未确认/已删除内容：${forbidden}`);
  }
  assert.ok(!draft.markdown.includes("mat-unconf-1"));
  assert.ok(!draft.markdown.includes("mat-deleted-1"));

  // 每段挂素材 id（JD 来源标 [JD]）
  for (const line of bodyContentLines(draft.markdown)) {
    assert.match(line, /\[(素材:mat-[a-z0-9-]+|JD)\]$/, `正文段缺素材 id：${line}`);
  }
  assert.ok(draft.markdown.includes("### 某支付公司 · 后端工程师 · 2021-2024 [素材:mat-exp-1]"));
  assert.ok(draft.markdown.includes("- 某某大学 · 计算机科学 · 本科 · 2015-2019 [素材:mat-edu-1]"));

  // 按 JD 关键词重排：命中关键词最多的要点排前，同分保持原序
  const expLines = linesOfSection(draft.markdown, "工作经历").filter((l) => l.startsWith("- "));
  const topBullet = expLines.find((l) => l.includes("主导交易系统重构"));
  const lowBullet = expLines.find((l) => l.includes("维护订单后台日常需求"));
  assert.ok(expLines.indexOf(topBullet) < expLines.indexOf(lowBullet), `要点未按 JD 关键词重排：${JSON.stringify(expLines)}`);
  assert.ok(draft.markdown.indexOf("mat-exp-1") < draft.markdown.indexOf("mat-exp-2"), "工作经历条目未按命中数重排");
  // 技能项：命中关键词的排前（Docker 未命中 JD，排最后）
  const skillLine = linesOfSection(draft.markdown, "技能").find((l) => l.startsWith("- "));
  assert.ok(skillLine.indexOf("Docker") > skillLine.indexOf("PostgreSQL"), `技能未按 JD 关键词排前：${skillLine}`);

  // 出处索引把素材 id 映回原话出处
  const index = draft.markdown.slice(draft.markdown.indexOf("## 出处索引"));
  assert.ok(index.includes("`mat-exp-1`：用户原话：我在某支付公司做后端"));
  assert.ok(index.includes("`mat-profile-1`：用户原话：我叫张三，在深圳"));

  // trace 与正文标记一致
  const traced = new Set(draft.trace.map((x) => x.materialId));
  for (const id of draft.materials.used) assert.ok(traced.has(id), `trace 缺素材 ${id}`);
  assert.ok(!draft.trace.some((x) => x.text.includes("Kubernetes")));
});

test("acc-a-resume-2 内核：JD 关键词对不上已确认素材 → 待补充清单交人，不编造", () => {
  const draft = buildResumeDraft({ materials: materialsFixture(), jd: mismatchedJd(), now: NOW });
  assert.deepEqual(
    draft.pendingSupplement.map((p) => p.keyword),
    ["Kubernetes", "数据治理", "Rust"],
  );
  assert.deepEqual(
    draft.matchedKeywords.map((m) => m.keyword),
    ["Node.js"],
  );

  assert.ok(draft.markdown.includes("## 待补充清单"));
  for (const keyword of ["Kubernetes", "数据治理", "Rust"]) {
    assert.ok(!draft.markdown.split("## 待补充清单")[0].includes(keyword), `对不上的关键词不得写进正文：${keyword}`);
    const pendingSection = draft.markdown.slice(draft.markdown.indexOf("## 待补充清单"));
    assert.ok(pendingSection.includes(`- ${keyword} —— JD 提及，已确认素材无对应内容`), `待补充清单缺 ${keyword}`);
  }
  // 连未确认素材里出现的 Kubernetes/数据治理也不能被当成「有素材」而写进正文
  const body = draft.markdown.split("## 待补充清单")[0];
  assert.ok(!body.includes("未确认大厂"));
  assert.ok(!draft.trace.some((x) => x.text.includes("Kubernetes") || x.text.includes("数据治理")));
});

test("CLI draft：独立文件不覆盖旧版，JSON 摘要带素材 id 与待补充清单", (t) => {
  const dir = tmpDir(t);
  const materialsFile = path.join(dir, "materials.json");
  const jdFile = path.join(dir, "jd.json");
  const outDir = path.join(dir, "out");
  writeFileSync(materialsFile, JSON.stringify(materialsFixture()));
  writeFileSync(jdFile, JSON.stringify(matchedJd()));

  const first = runCli([
    "draft", "--materials", materialsFile, "--jd", jdFile, "--out-dir", outDir,
    "--name", "backend", "--now", NOW, "--json",
  ]);
  assert.equal(first.status, 0, first.stderr);
  assert.equal(first.json.ok, true);
  assert.equal(first.json.fileName, "resume-backend.md");
  assert.equal(first.json.version, 1);
  assert.deepEqual(first.json.pendingSupplement, []);
  assert.ok(first.json.materials.used.includes("mat-exp-1"));
  assert.ok(first.json.trace.every((x) => x.materialId && x.section));
  const firstPath = path.join(outDir, "resume-backend.md");
  assert.ok(existsSync(firstPath));
  const firstContent = readFileSync(firstPath, "utf8");
  assert.equal(first.json.sha256, sha256(firstContent));
  assert.ok(firstContent.includes("[素材:mat-exp-1]"));
  assert.ok(firstContent.includes("[素材:mat-profile-1]"));

  // 再生成一次：不得覆盖旧版，另写 resume-backend-v2.md，旧文件字节不变
  const second = runCli([
    "draft", "--materials", materialsFile, "--jd", jdFile, "--out-dir", outDir,
    "--name", "backend", "--now", NOW, "--json",
  ]);
  assert.equal(second.status, 0, second.stderr);
  assert.equal(second.json.version, 2);
  assert.equal(second.json.fileName, "resume-backend-v2.md");
  assert.notEqual(second.json.file, first.json.file);
  assert.equal(readFileSync(firstPath, "utf8"), firstContent, "旧版文件被改写了");
  assert.ok(existsSync(path.join(outDir, "resume-backend-v2.md")));

  const third = runCli([
    "draft", "--materials", materialsFile, "--jd", jdFile, "--out-dir", outDir,
    "--name", "backend", "--now", NOW, "--json",
  ]);
  assert.equal(third.status, 0, third.stderr);
  assert.equal(third.json.version, 3);
  assert.equal(third.json.fileName, "resume-backend-v3.md");
});

test("CLI draft acc-a-resume-2：JD 对不上关键词落待补充清单，正文不出现", (t) => {
  const dir = tmpDir(t);
  const materialsFile = path.join(dir, "materials.json");
  const jdFile = path.join(dir, "jd.json");
  const outDir = path.join(dir, "out");
  writeFileSync(materialsFile, JSON.stringify(materialsFixture()));
  writeFileSync(jdFile, JSON.stringify(mismatchedJd()));

  const res = runCli([
    "draft", "--materials", materialsFile, "--jd", jdFile, "--out-dir", outDir,
    "--role", "后端工程师", "--name", "rust-backend", "--now", NOW, "--json",
  ]);
  assert.equal(res.status, 0, res.stderr);
  assert.deepEqual(
    res.json.pendingSupplement.map((p) => p.keyword),
    ["Kubernetes", "数据治理", "Rust"],
  );
  assert.equal(res.json.jd.role, "后端工程师");
  const markdown = readFileSync(res.json.file, "utf8");
  const [body, pendingSection] = markdown.split("## 待补充清单");
  for (const keyword of ["Kubernetes", "数据治理", "Rust"]) {
    assert.ok(!body.includes(keyword), `正文不应出现待补充关键词：${keyword}`);
    assert.ok(pendingSection.includes(keyword), `待补充清单应列出：${keyword}`);
  }
  assert.ok(body.includes("目标岗位：后端工程师 [JD]"));
});

test("CLI draft：错误面（缺参数/非法素材库）不落盘", (t) => {
  const dir = tmpDir(t);
  const badMaterials = path.join(dir, "bad.json");
  const jdFile = path.join(dir, "jd.json");
  writeFileSync(badMaterials, JSON.stringify({ materials: [{ kind: "experience", confirmed: true }] }));
  writeFileSync(jdFile, JSON.stringify(matchedJd()));

  const usage = runCli(["draft", "--materials", badMaterials, "--json"]);
  assert.equal(usage.status, 2);
  assert.equal(usage.error?.code, "USAGE");

  const invalid = runCli([
    "draft", "--materials", badMaterials, "--jd", jdFile, "--out-dir", path.join(dir, "out"), "--json",
  ]);
  assert.equal(invalid.status, 1);
  assert.equal(invalid.error?.code, "INVALID_FIELD");
  assert.ok(!existsSync(path.join(dir, "out")));
});

test('3.1 诚实边界：status:"confirmed" 等价放行，未确认/已删除素材排除且 CLI 不回写确认', (t) => {
  const materials = {
    materials: [
      {
        id: "mat-status-confirmed",
        kind: "experience",
        status: "confirmed",
        company: "状态确认公司",
        role: "后端工程师",
        bullets: ["用 Node.js 编写订单服务"],
        source: "用户原话：这段经历已确认",
      },
      {
        id: "mat-status-pending",
        kind: "experience",
        status: "pending",
        company: "待确认公司",
        role: "架构师",
        bullets: ["精通 Kubernetes"],
      },
      {
        id: "mat-status-deleted",
        kind: "experience",
        status: "deleted",
        company: "状态删除公司",
        bullets: ["已删除的 Node.js 经历"],
      },
      {
        id: "mat-confirmed-deleted",
        kind: "experience",
        confirmed: true,
        deleted: true,
        company: "确认后删除公司",
      },
      { id: "mat-plain", kind: "skill", name: "技术栈", items: ["Node.js"] },
    ],
  };

  const { confirmed, excluded } = normalizeMaterials(materials);
  assert.deepEqual(confirmed.map((m) => m.id), ["mat-status-confirmed"]);
  assert.deepEqual(excluded.unconfirmed, ["mat-status-pending", "mat-plain"]);
  assert.deepEqual(excluded.deleted, ["mat-status-deleted", "mat-confirmed-deleted"]);

  const draft = buildResumeDraft({ materials, jd: { title: "后端候选人", keywords: ["Node.js"] }, now: NOW });
  assert.deepEqual(draft.materials.used, ["mat-status-confirmed"]);
  assert.deepEqual(draft.materials.excluded.unconfirmed, ["mat-status-pending", "mat-plain"]);
  assert.deepEqual(draft.materials.excluded.deleted, ["mat-status-deleted", "mat-confirmed-deleted"]);
  assert.ok(draft.markdown.includes("状态确认公司"));
  assert.ok(draft.markdown.includes("[素材:mat-status-confirmed]"));
  for (const forbidden of [
    "待确认公司",
    "精通 Kubernetes",
    "状态删除公司",
    "已删除的 Node.js 经历",
    "确认后删除公司",
    "mat-status-pending",
    "mat-status-deleted",
    "mat-confirmed-deleted",
    "mat-plain",
  ]) {
    assert.ok(!draft.markdown.includes(forbidden), `排除素材不应写入正文或出处索引：${forbidden}`);
  }

  // CLI 只读素材库：不把未确认项顺手标成已确认（不伪造人侧确认）
  const dir = tmpDir(t);
  const materialsFile = path.join(dir, "materials.json");
  const jdFile = path.join(dir, "jd.json");
  writeFileSync(materialsFile, JSON.stringify(materials));
  writeFileSync(jdFile, JSON.stringify({ title: "后端候选人", keywords: ["Node.js"] }));
  const beforeBytes = readFileSync(materialsFile, "utf8");
  const res = runCli([
    "draft", "--materials", materialsFile, "--jd", jdFile, "--out-dir", path.join(dir, "out"),
    "--name", "status", "--now", NOW, "--json",
  ]);
  assert.equal(res.status, 0, res.stderr);
  assert.equal(readFileSync(materialsFile, "utf8"), beforeBytes, "CLI 不应回写素材库确认状态");
  assert.ok(!res.stdout.includes("待确认公司"));
  assert.ok(!readFileSync(res.json.file, "utf8").includes("待确认公司"));
  assert.ok(res.json.materials.used.includes("mat-status-confirmed"));
});

test("3.2 诚实边界：按 JD 关键词命中数确定性重排素材原文，不改写句子、不补写素材没有的内容", () => {
  const materials = materialsFixture();
  const jd = matchedJd();
  const first = buildResumeDraft({ materials, jd, now: NOW });
  const second = buildResumeDraft({
    materials: JSON.parse(JSON.stringify(materials)),
    jd: JSON.parse(JSON.stringify(jd)),
    now: NOW,
  });
  assert.deepEqual(second, first, "同一素材库与 JD、同一 now 必须产出完全一致的结果");
  assert.equal(second.markdown, first.markdown);

  const confirmedById = new Map(normalizeMaterials(materials).confirmed.map((m) => [m.id, m]));
  for (const section of ["工作经历", "项目经历"]) {
    const bullets = linesOfSection(first.markdown, section).filter((l) => l.startsWith("- "));
    assert.ok(bullets.length > 0, `${section} 应有点要`);
    for (const line of bullets) {
      const match = line.match(/^- (.*) \[素材:([a-z0-9-]+)\]$/);
      assert.ok(match, `正文要点缺少素材标注：${line}`);
      const sourceMaterial = confirmedById.get(match[2]);
      assert.ok(sourceMaterial, `标注了未知素材 id：${match[2]}`);
      assert.ok(sourceMaterial.bullets.includes(match[1]), `要点被改写或补写：${match[1]}`);
    }
  }
  // trace 中经历/项目条目只由素材原文或素材字段拼接而来，无编造/润色新增内容
  const allOriginalBullets = [...confirmedById.values()].flatMap((m) => m.bullets);
  const titleCandidates = new Set();
  for (const m of confirmedById.values()) {
    const parts = m.kind === "project"
      ? [m.title || m.name, m.role, m.period]
      : [m.company || m.title, m.role, m.period];
    titleCandidates.add(parts.filter(Boolean).join(" · ") || m.title || m.id);
  }
  for (const item of first.trace.filter((x) => x.section === "experience" || x.section === "project")) {
    assert.ok(
      allOriginalBullets.includes(item.text) || titleCandidates.has(item.text),
      `trace 出现素材里没有的改写文本：${item.text}`,
    );
  }

  // 同分保持素材库原顺序（确定性重排，不按随机/时间打散）
  const tieDraft = buildResumeDraft({
    materials: {
      materials: [
        {
          id: "mat-tie",
          kind: "experience",
          confirmed: true,
          company: "同分公司",
          role: "工程师",
          bullets: ["甲要点：维护日常需求", "乙要点：整理接口文档"],
        },
      ],
    },
    jd: { title: "后端候选人", keywords: ["Node.js"] },
    now: NOW,
  });
  const tieBullets = linesOfSection(tieDraft.markdown, "工作经历").filter((l) => l.startsWith("- "));
  assert.match(tieBullets[0], /^- 甲要点：维护日常需求 \[素材:mat-tie\]$/);
  assert.match(tieBullets[1], /^- 乙要点：整理接口文档 \[素材:mat-tie\]$/);
});

test("3.3 诚实边界：词表外新词不由纯文本自动抽取，显式 keywords 给出且不把未识别词当已匹配", () => {
  const plainJd = { title: "候选人", text: "负责系统建设，要求熟悉混沌工程与 Node.js。" };
  const plainKeywords = extractJdKeywords(plainJd);
  assert.ok(plainKeywords.includes("Node.js"));
  assert.ok(!plainKeywords.includes("混沌工程"), `词表外新词不应被纯文本抽取自动识别：${JSON.stringify(plainKeywords)}`);
  assert.deepEqual(extractJdKeywords(plainJd), plainKeywords, "同一 JD 多次抽取必须确定一致");

  const materials = {
    materials: [
      {
        id: "mat-confirmed",
        kind: "experience",
        confirmed: true,
        company: "可靠公司",
        role: "工程师",
        bullets: ["用 Node.js 写服务"],
      },
    ],
  };
  const plainDraft = buildResumeDraft({ materials, jd: plainJd, now: NOW });
  assert.deepEqual(plainDraft.matchedKeywords.map((m) => m.keyword), ["Node.js"]);
  assert.ok(!plainDraft.matchedKeywords.some((m) => m.keyword === "混沌工程"));
  assert.ok(!plainDraft.pendingSupplement.some((p) => p.keyword === "混沌工程"));
  assert.ok(!plainDraft.markdown.split("## 待补充清单")[0].includes("混沌工程"));

  // 词表外新词可由 JD JSON 显式 keywords 给出：素材没有 → 待补充清单，不当作已匹配
  const explicitMissing = buildResumeDraft({
    materials,
    jd: { title: "候选人", text: "需要混沌工程经验", keywords: ["混沌工程", "Node.js"] },
    now: NOW,
  });
  assert.deepEqual(explicitMissing.keywords, ["混沌工程", "Node.js"]);
  assert.deepEqual(explicitMissing.matchedKeywords.map((m) => m.keyword), ["Node.js"]);
  assert.deepEqual(explicitMissing.pendingSupplement.map((p) => p.keyword), ["混沌工程"]);
  assert.ok(!explicitMissing.markdown.split("## 待补充清单")[0].includes("混沌工程"));

  // 已确认素材确有该词时才命中并写入正文
  const withChaos = {
    materials: [
      {
        id: "mat-confirmed",
        kind: "experience",
        confirmed: true,
        company: "可靠公司",
        role: "工程师",
        bullets: ["用 Node.js 写服务", "落地混沌工程演练平台"],
      },
    ],
  };
  const explicitMatched = buildResumeDraft({
    materials: withChaos,
    jd: { title: "候选人", keywords: ["混沌工程", "Node.js"] },
    now: NOW,
  });
  assert.deepEqual(explicitMatched.matchedKeywords.map((m) => m.keyword), ["混沌工程", "Node.js"]);
  assert.deepEqual(explicitMatched.pendingSupplement, []);
  assert.ok(explicitMatched.markdown.includes("落地混沌工程演练平台"));
});