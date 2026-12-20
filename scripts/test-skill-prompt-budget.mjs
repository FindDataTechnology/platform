/**
 * budgetSkillPrompt 单测 —— 覆盖 proposal 判据四场景：
 * 1. 小 pack 不溢出
 * 2. 真实 tide-proposer 体量按技能边界排除
 * 3. persona 自身超预算单独报错
 * 4. 缺省预算零排除（负向对照）
 */
import { test, describe } from "node:test";
import { strictEqual, deepStrictEqual, ok, throws } from "node:assert";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  budgetSkillPrompt,
  deriveBudgetInputFromManifest,
  formatSkillPromptLine,
  readPackBudgetRows,
} from "./lib/skill-prompt-budget.mjs";
import { validatePackManifest } from "../lib/pack-manifest.js";

describe("budgetSkillPrompt", () => {
  test("小 pack 不溢出：persona 800 + 3 技能 1200/1300/1500，budget=10000", () => {
    const r = budgetSkillPrompt({
      persona: "x".repeat(800),
      skills: [
        { name: "skill-a", chars: 1200 },
        { name: "skill-b", chars: 1300 },
        { name: "skill-c", chars: 1500 },
      ],
      budgetChars: 10000,
    });
    strictEqual(r.overflow, false);
    deepStrictEqual(r.excluded, []);
    strictEqual(r.usedChars, 4800);
    deepStrictEqual(r.included, ["skill-a", "skill-b", "skill-c"]);
    strictEqual(r.budgetChars, 10000);
    strictEqual(r.error, undefined);
  });

  test("真实 tide-proposer 体量：persona 2089 + 6 技能 3645/1214/1633/1839/2398/2927，budget=10000", () => {
    const r = budgetSkillPrompt({
      persona: "x".repeat(2089),
      skills: [
        { name: "tide-proposer", chars: 3645 },
        { name: "tide-reviewer", chars: 1214 },
        { name: "tide-verifier", chars: 1633 },
        { name: "tide-implementer", chars: 1839 },
        { name: "tide-dispatcher", chars: 2398 },
        { name: "tide-steward", chars: 2927 },
      ],
      budgetChars: 10000,
    });
    strictEqual(r.overflow, true);
    ok(r.usedChars <= 10000);
    // persona 2089 + tide-proposer 3645 + tide-reviewer 1214 + tide-verifier 1633 = 8581
    // 下一个 tide-implementer 1839 会超 10000，所以被排除
    ok(r.included.includes("tide-proposer"));
    ok(r.included.includes("tide-reviewer"));
    ok(r.included.includes("tide-verifier"));
    ok(!r.included.includes("tide-implementer"));
    // excluded 应包含 tide-implementer 等
    const excludedNames = r.excluded.map(e => e.name);
    ok(excludedNames.includes("tide-implementer"));
    ok(excludedNames.includes("tide-dispatcher"));
    ok(excludedNames.includes("tide-steward"));
  });

  test("persona 自身超预算：persona 12000，budget=10000 → 明确报错，不截断", () => {
    const r = budgetSkillPrompt({
      persona: "x".repeat(12000),
      skills: [{ name: "skill-a", chars: 100 }],
      budgetChars: 10000,
    });
    ok(r.error);
    ok(r.error.includes("persona exceeds budget"));
    strictEqual(r.included.length, 0);
    strictEqual(r.excluded.length, 0);
    strictEqual(r.usedChars, 12000);
    strictEqual(r.overflow, true);
  });

  test("缺省预算 Infinity：budgetChars=Infinity → 零排除，与今天行为一致", () => {
    const r = budgetSkillPrompt({
      persona: "x".repeat(2089),
      skills: [
        { name: "tide-proposer", chars: 3645 },
        { name: "tide-reviewer", chars: 1214 },
        { name: "tide-verifier", chars: 1633 },
      ],
      budgetChars: Infinity,
    });
    strictEqual(r.overflow, false);
    deepStrictEqual(r.excluded, []);
    deepStrictEqual(r.included, ["tide-proposer", "tide-reviewer", "tide-verifier"]);
    strictEqual(r.usedChars, 2089 + 3645 + 1214 + 1633);
    strictEqual(r.budgetChars, Infinity);
  });

  test("边界：恰好用满预算仍算放得下（used==budget 不排除）", () => {
    const r = budgetSkillPrompt({
      persona: "x".repeat(100),
      skills: [{ name: "exact", chars: 900 }],
      budgetChars: 1000,
    });
    strictEqual(r.overflow, false);
    deepStrictEqual(r.included, ["exact"]);
    deepStrictEqual(r.excluded, []);
    strictEqual(r.usedChars, 1000);
  });

  test("贪心填满：跳过超预算技能后继续尝试更小技能", () => {
    const r = budgetSkillPrompt({
      persona: "x".repeat(1000),
      skills: [
        { name: "big", chars: 5000 },
        { name: "small", chars: 1000 },
      ],
      budgetChars: 3000,
    });
    // persona 1000 + big 5000 > 3000，跳过 big
    // persona 1000 + small 1000 = 2000 <= 3000，包含 small
    strictEqual(r.overflow, true);
    deepStrictEqual(r.included, ["small"]);
    deepStrictEqual(r.excluded.map(e => e.name), ["big"]);
    strictEqual(r.usedChars, 2000);
  });

  test("无效输入：persona 非字符串 → 返回错误结构", () => {
    const r = budgetSkillPrompt({
      persona: null,
      skills: [],
      budgetChars: 10000,
    });
    ok(r.error);
    strictEqual(r.error, "persona must be a string");
  });

  test("无效输入：skills 非数组 → 返回错误结构", () => {
    const r = budgetSkillPrompt({
      persona: "x".repeat(100),
      skills: "not-array",
      budgetChars: 10000,
    });
    ok(r.error);
    strictEqual(r.error, "skills must be an array");
  });

  test("无效输入：budgetChars 负数 → 返回错误结构", () => {
    const r = budgetSkillPrompt({
      persona: "x".repeat(100),
      skills: [],
      budgetChars: -1,
    });
    ok(r.error);
    strictEqual(r.error, "budgetChars must be a non-negative finite number");
  });

  test("无效技能条目：结构错误被跳过并记录", () => {
    const r = budgetSkillPrompt({
      persona: "x".repeat(100),
      skills: [
        { name: "valid", chars: 100 },
        { name: "no-chars" },
        { chars: 200 },
        "not-an-object",
      ],
      budgetChars: 10000,
    });
    deepStrictEqual(r.included, ["valid"]);
    strictEqual(r.excluded.length, 3);
    ok(r.excluded.some(e => e.reason === "invalid skill entry"));
  });
});

describe("deriveBudgetInputFromManifest", () => {
  test("从 manifest 推导输入：正常 agent 与 skills", () => {
    const agent = {
      persona: "agent persona",
      prompt_budget_chars: 5000,
    };
    const skills = [
      { name: "skill-a", chars: 1000 },
      { name: "skill-b", chars: 2000 },
    ];
    const r = deriveBudgetInputFromManifest(agent, skills);
    strictEqual(r.persona, "agent persona");
    strictEqual(r.budgetChars, 5000);
    deepStrictEqual(r.skills, [
      { name: "skill-a", chars: 1000 },
      { name: "skill-b", chars: 2000 },
    ]);
  });

  test("缺省 prompt_budget_chars → Infinity", () => {
    const agent = { persona: "agent persona" };
    const skills = [{ name: "skill-a", chars: 1000 }];
    const r = deriveBudgetInputFromManifest(agent, skills);
    strictEqual(r.budgetChars, Infinity);
  });

  test("非法 prompt_budget_chars（0/负数/非整数）→ 回退 Infinity", () => {
    for (const val of [0, -1, 3.14, "abc", null]) {
      const agent = { persona: "p", prompt_budget_chars: val };
      const r = deriveBudgetInputFromManifest(agent, []);
      strictEqual(r.budgetChars, Infinity, `val=${val} should fall back to Infinity`);
    }
  });

  test("skills 过滤：只保留有效 name+chars", () => {
    const agent = { persona: "p" };
    const skills = [
      { name: "valid", chars: 100 },
      { name: "no-chars" },
      { chars: 200 },
      "not-object",
    ];
    const r = deriveBudgetInputFromManifest(agent, skills);
    deepStrictEqual(r.skills, [{ name: "valid", chars: 100 }]);
  });
});
describe("formatSkillPromptLine", () => {
  test("溢出：excluded 名单按 manifest 顺序逗号连接", () => {
    const result = budgetSkillPrompt({
      persona: "x".repeat(2089),
      skills: [
        { name: "tide-proposer", chars: 3645 },
        { name: "tide-reviewer", chars: 1214 },
        { name: "tide-verifier", chars: 1633 },
        { name: "tide-implementer", chars: 1839 },
        { name: "tide-dispatcher", chars: 2398 },
        { name: "tide-steward", chars: 2927 },
      ],
      budgetChars: 10000,
    });
    strictEqual(
      formatSkillPromptLine({ packId: "tide-coding-roles", agentId: "tide-proposer", result }),
      "skill-prompt: agent=tide-coding-roles/tide-proposer used=8581 budget=10000 excluded=tide-implementer,tide-dispatcher,tide-steward",
    );
  });

  test("Infinity 预算与空 excluded 照写", () => {
    const result = budgetSkillPrompt({
      persona: "x".repeat(100),
      skills: [{ name: "s", chars: 200 }],
      budgetChars: Infinity,
    });
    strictEqual(
      formatSkillPromptLine({ packId: "p", agentId: "a", result }),
      "skill-prompt: agent=p/a used=300 budget=Infinity excluded=-",
    );
  });

  test("persona 超预算的错误结果也成一行（不截断、不改判定）", () => {
    const result = budgetSkillPrompt({ persona: "x".repeat(12000), skills: [], budgetChars: 10000 });
    const line = formatSkillPromptLine({ packId: "p", agentId: "a", result });
    ok(line.startsWith("skill-prompt: agent=p/a used=12000 budget=10000 excluded=- error="));
    ok(line.includes("persona exceeds budget"));
  });
});

describe("readPackBudgetRows", () => {
  const withTempPack = (t, files) => {
    const dir = mkdtempSync(path.join(tmpdir(), "skill-prompt-budget-"));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    for (const [rel, body] of Object.entries(files)) {
      const abs = path.join(dir, rel);
      mkdirSync(path.dirname(abs), { recursive: true });
      writeFileSync(abs, typeof body === "string" ? body : JSON.stringify(body), "utf8");
    }
    return dir;
  };

  test("创作态 manifest.json：skills[].content 计 chars，prompt_budget_chars 生效", (t) => {
    const dir = withTempPack(t, {
      "manifest.json": {
        id: "fixture-pack",
        name: "fixture-pack",
        agents: [{ id: "a1", persona: "p".repeat(50), prompt_budget_chars: 100 }],
        skills: [
          { name: "big", content: "x".repeat(80) },
          { name: "small", content: "y".repeat(10) },
        ],
      },
    });
    const { packId, rows, reason } = readPackBudgetRows(dir);
    strictEqual(reason, undefined);
    strictEqual(packId, "fixture-pack");
    strictEqual(rows.length, 1);
    strictEqual(rows[0].agentId, "a1");
    // 50 + 80 > 100 → big 整条排除；50 + 10 = 60 放得下 small（贪心填满）
    strictEqual(rows[0].result.overflow, true);
    strictEqual(rows[0].result.budgetChars, 100);
    deepStrictEqual(rows[0].result.included, ["small"]);
    deepStrictEqual(rows[0].result.excluded.map((e) => e.name), ["big"]);
  });

  test("物化态 pack.json：persona.chars + skills[].chars，预算回源 source.path", (t) => {
    const dir = withTempPack(t, {
      "pack.json": {
        id: "mat-pack",
        source: { kind: "local", path: "__SOURCE__" },
        agent: { id: "a1", name: "A1" },
        persona: { chars: 100, file: "/x/persona.md" },
        skills: [{ name: "s1", chars: 400 }, { name: "s2", chars: 600 }],
      },
    });
    // pack.json 不抄 prompt_budget_chars——回源创作态 manifest（facet 物化实测如此）
    const sourcePath = path.join(dir, "src-manifest.json");
    writeFileSync(
      sourcePath,
      JSON.stringify({ agents: [{ id: "a1", persona: "p", prompt_budget_chars: 5000 }] }),
      "utf8",
    );
    writeFileSync(
      path.join(dir, "pack.json"),
      JSON.stringify({
        id: "mat-pack",
        source: { kind: "local", path: sourcePath },
        agent: { id: "a1", name: "A1" },
        persona: { chars: 100, file: "/x/persona.md" },
        skills: [{ name: "s1", chars: 400 }, { name: "s2", chars: 600 }],
      }),
      "utf8",
    );
    const { packId, rows } = readPackBudgetRows(dir, { agentId: "a1" });
    strictEqual(packId, "mat-pack");
    strictEqual(rows.length, 1);
    strictEqual(rows[0].result.budgetChars, 5000);
    strictEqual(rows[0].result.usedChars, 1100);
    strictEqual(rows[0].result.overflow, false);
    deepStrictEqual(rows[0].result.included, ["s1", "s2"]);
  });

  test("agent 不在 pack 里 → reason 点名，不猜别的 lane", (t) => {
    const dir = withTempPack(t, {
      "manifest.json": { name: "p", agents: [{ id: "a1", persona: "p" }], skills: [] },
    });
    const { rows, reason } = readPackBudgetRows(dir, { agentId: "nope" });
    deepStrictEqual(rows, []);
    ok(reason.includes("nope"));
    ok(reason.includes("a1"));
  });

  test("目录里没有 manifest.json / pack.json → 抛错（调用方落 unavailable 行）", (t) => {
    const dir = withTempPack(t, {});
    throws(() => readPackBudgetRows(dir), /no manifest\.json \/ pack\.json/);
  });

  test("agent resources.skills 子集：只算这个 agent 真收到的技能", (t) => {
    const dir = withTempPack(t, {
      "manifest.json": {
        id: "subset-pack",
        agents: [{ id: "a1", persona: "p".repeat(50), resources: { skills: ["small"] } }],
        skills: [
          { name: "big", content: "x".repeat(900) },
          { name: "small", content: "y".repeat(10) },
        ],
      },
    });
    const { rows } = readPackBudgetRows(dir, { agentId: "a1" });
    // 全 pack 是 50+900+10=960；该 agent 只收 small → used=60，overflow=false
    strictEqual(rows[0].result.usedChars, 60);
    deepStrictEqual(rows[0].result.included, ["small"]);
    strictEqual(rows[0].result.overflow, false);
  });

  test("agent 既无 persona 文本也无 chars → reason 点名（不按 0 低报）", (t) => {
    const dir = withTempPack(t, {
      "manifest.json": { name: "p", agents: [{ id: "a1" }], skills: [] },
    });
    const { rows, reason } = readPackBudgetRows(dir);
    deepStrictEqual(rows, []);
    ok(reason.includes("persona"));
  });

  test("skills 缺 chars 也无 content → reason 点名，不按 0 低报", (t) => {
    const dir = withTempPack(t, {
      "manifest.json": { name: "p", agents: [{ id: "a1", persona: "p" }], skills: [{ name: "ghost" }] },
    });
    const { rows, reason } = readPackBudgetRows(dir);
    deepStrictEqual(rows, []);
    ok(reason.includes("ghost"));
  });
});

describe("validatePackManifest prompt_budget_chars（spec Requirement 2）", () => {
  const base = () => ({
    name: "budget-pack",
    description: "d",
    skills: [{ name: "s1", description: "x", content: "body" }],
    mcpServers: [],
    agents: [{ id: "a1", name: "A1", persona: "p" }],
  });

  test("合法预算被接受：agent.prompt_budget_chars=10000 → 无解析错误", () => {
    const m = base();
    m.agents[0].prompt_budget_chars = 10000;
    const errs = validatePackManifest(m);
    deepStrictEqual(errs, []);
  });

  test("缺省预算被接受：agent 无 prompt_budget_chars → 与今天行为一致（无错误）", () => {
    deepStrictEqual(validatePackManifest(base()), []);
  });

  test("非法预算被拒绝：0 / -1 / 非整数 / 非数字 → 明确错误点名字段", () => {
    for (const v of [0, -1, 3.5, "abc", null]) {
      const m = base();
      m.agents[0].prompt_budget_chars = v;
      const errs = validatePackManifest(m);
      ok(
        errs.length > 0 && errs.some((e) => e.code === "agent_prompt_budget_invalid"),
        `prompt_budget_chars=${JSON.stringify(v)} should be rejected with agent_prompt_budget_invalid`,
      );
      ok(
        errs.some((e) => e.entry === "agents[0]"),
        `error should name agents[0], got: ${errs.map((e) => e.entry).join(",")}`,
      );
    }
  });
});
