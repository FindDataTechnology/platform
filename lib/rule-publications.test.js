// 规则发布纯函数：facet-rbac 指令解析、发布 key/ID/哈希、产出附带发布状态、prompt 注入块。
// Run: node --test lib/rule-publications.test.js
import test from "node:test";
import assert from "node:assert/strict";
import {
  PUBLISHED_RULES_HEADER,
  activePublicationsFor,
  attachPublicationToOutcomes,
  formatPublishedRulesPrompt,
  hashRuleContent,
  normalizeRulePublications,
  parseRbacDirectives,
  rulePolicyIdFor,
  rulePublicationIdFor,
  rulePublicationKey,
  summarizePublication,
} from "./rule-publications.js";

const ruleWithRbac = [
  "# 规则：禁止无确认执行",
  "",
  "任何涉及执行命令的变更必须先审阅。",
  "",
  "```json facet-rbac",
  JSON.stringify(
    {
      id: "deny-exec",
      principal: { kind: "agent", id: "acp-chat" },
      resource: "api:acp-chat/exec",
      actions: ["create"],
      effect: "deny",
      mode: "enforce",
      note: "禁止直接执行",
    },
    null,
    2,
  ),
  "```",
  "",
].join("\n");

test("parseRbacDirectives: 单个对象与数组都能解析，默认 mode=enforce", () => {
  const single = parseRbacDirectives(ruleWithRbac);
  assert.equal(single.ok, true);
  assert.equal(single.directives.length, 1);
  assert.deepEqual(single.directives[0].principal, { kind: "agent", id: "acp-chat" });
  assert.equal(single.directives[0].policyId, undefined);
  assert.equal(single.directives[0].mode, "enforce");

  const list = parseRbacDirectives(
    [
      "```facet-rbac",
      JSON.stringify([
        { id: "a1", principal: { kind: "agent", id: "*" }, resource: "fs:/tmp/*", actions: ["read"], effect: "allow" },
        { id: "a2", principal: { kind: "user", id: "bruce" }, resource: "*", actions: ["delete"], effect: "deny", mode: "shadow" },
      ]),
      "```",
    ].join("\n"),
  );
  assert.equal(list.ok, true);
  assert.deepEqual(
    list.directives.map((d) => [d.id, d.mode, d.effect]),
    [
      ["a1", "enforce", "allow"],
      ["a2", "shadow", "deny"],
    ],
  );
});

test("parseRbacDirectives: 无块返回空；非法 JSON / 非法字段 / 重复 id 具名拒收", () => {
  assert.deepEqual(parseRbacDirectives("# 纯文本规则\n没有指令").directives, []);
  assert.equal(parseRbacDirectives("# 纯文本规则\n没有指令").ok, true);

  const badJson = parseRbacDirectives("```json facet-rbac\n{not json\n```");
  assert.equal(badJson.ok, false);
  assert.match(badJson.errors.join(), /不是合法 JSON/);

  const badField = parseRbacDirectives(
    '```json facet-rbac\n{"id":"x","principal":{"kind":"agent","id":"a"},"resource":"*","actions":["purge"],"effect":"deny"}\n```',
  );
  assert.equal(badField.ok, false);
  assert.match(badField.errors.join(), /未知 action：purge/);
  assert.equal(badField.directives.length, 0);

  const badId = parseRbacDirectives(
    '```json facet-rbac\n{"id":"bad/id","principal":{"kind":"agent","id":"a"},"resource":"*","actions":["read"],"effect":"deny"}\n```',
  );
  assert.equal(badId.ok, false);
  assert.match(badId.errors.join(), /id 非法/);

  const dup = parseRbacDirectives(
    [
      "```json facet-rbac",
      JSON.stringify({ id: "same", principal: { kind: "agent", id: "a" }, resource: "*", actions: ["read"], effect: "deny" }),
      "```",
      "```json facet-rbac",
      JSON.stringify({ id: "same", principal: { kind: "agent", id: "b" }, resource: "*", actions: ["read"], effect: "deny" }),
      "```",
    ].join("\n"),
  );
  assert.equal(dup.ok, false);
  assert.match(dup.errors.join(), /重复/);
  assert.equal(dup.directives.length, 1);
});

test("rulePublicationKey/Id/hash: 规范化 cwd 与相对路径，ID 稳定", () => {
  const key = rulePublicationKey("/tmp/ws/", "./constraints/rules.md");
  assert.equal(key, "/tmp/ws::constraints/rules.md");
  const id = rulePublicationIdFor("/tmp/ws", "constraints/rules.md");
  assert.match(id, /^rulepub-[0-9a-f]{12}$/);
  assert.equal(id, rulePublicationIdFor("/tmp/ws/", "./constraints/rules.md"));
  assert.equal(rulePublicationIdFor("/tmp/other", "constraints/rules.md") === id, false);
  assert.equal(rulePolicyIdFor(id, "deny-exec"), `rulepub:${id}:deny-exec`);
  assert.equal(hashRuleContent("a\n"), hashRuleContent("a\n"));
  assert.notEqual(hashRuleContent("a\n"), hashRuleContent("b\n"));
  assert.equal(rulePublicationKey("", "x"), "");
});

test("normalizeRulePublications: 损坏输入归一化为空台账", () => {
  assert.deepEqual(normalizeRulePublications(null), { version: 1, rules: {} });
  assert.deepEqual(normalizeRulePublications({ rules: [] }), { version: 1, rules: {} });
  const rules = { k: { status: "active", cwd: "/ws", publishedAt: "2026-12-25T00:00:00Z" } };
  assert.deepEqual(normalizeRulePublications({ version: 9, rules }).rules, rules);
});

test("activePublicationsFor: 只取当前 cwd 的 active 并按发布时间升序", () => {
  const data = {
    version: 1,
    rules: {
      a: { cwd: "/ws", path: "a.md", status: "active", publishedAt: "2026-12-25T02:00:00Z" },
      b: { cwd: "/ws", path: "b.md", status: "revoked", publishedAt: "2026-12-25T01:00:00Z" },
      c: { cwd: "/ws", path: "c.md", status: "active", publishedAt: "2026-12-25T01:00:00Z" },
      d: { cwd: "/other", path: "d.md", status: "active", publishedAt: "2026-12-25T00:00:00Z" },
      e: { cwd: "/ws/", path: "e.md", status: "active", publishedAt: null },
    },
  };
  const active = activePublicationsFor(data, "/ws");
  assert.deepEqual(
    active.map((p) => p.path),
    ["c.md", "a.md", "e.md"],
  );
  assert.deepEqual(activePublicationsFor(data, "/nope"), []);
});

test("attachPublicationToOutcomes: 规则产出附 publication 并计算 sameOccurrence；非规则不附", () => {
  const cwd = "/tmp/ws";
  const key = rulePublicationKey(cwd, "constraints/rules.md");
  const id = rulePublicationIdFor(cwd, "constraints/rules.md");
  const publications = {
    version: 1,
    rules: {
      [key]: {
        publicationId: id,
        cwd,
        path: "constraints/rules.md",
        status: "active",
        publishedAt: "2026-12-25T03:00:00Z",
        publishedBy: "owner@local",
        occurrenceId: "occ-1",
        contentHash: "hash1",
        rbacPolicies: [
          {
            directiveId: "deny-exec",
            policyId: `rulepub:${id}:deny-exec`,
            principal: { kind: "agent", id: "acp-chat" },
            resource: "api:acp-chat/exec",
            actions: ["create"],
            effect: "deny",
            mode: "enforce",
          },
        ],
      },
    },
  };
  const projection = {
    outcomes: [
      { kind: "rule_change", path: "constraints/rules.md", occurrences: [{ id: "occ-1" }] },
      { kind: "rule", path: "constraints/other.md", occurrences: [{ id: "occ-2" }] },
      { kind: "document", path: "constraints/rules.md", occurrences: [{ id: "occ-1" }] },
    ],
  };
  attachPublicationToOutcomes(projection, cwd, publications);
  const target = projection.outcomes[0];
  assert.equal(target.publication.publicationId, id);
  assert.equal(target.publication.status, "active");
  assert.equal(target.publication.sameOccurrence, true);
  assert.equal(target.publication.rbacPolicies[0].policyId, `rulepub:${id}:deny-exec`);
  assert.equal(projection.outcomes[1].publication, undefined);
  assert.equal(projection.outcomes[2].publication, undefined);

  // 新 occurrence 后 sameOccurrence=false，但上一发布仍 active。
  const moved = { outcomes: [{ kind: "rule_change", path: "constraints/rules.md", occurrences: [{ id: "occ-9" }] }] };
  attachPublicationToOutcomes(moved, "/tmp/ws/", publications);
  assert.equal(moved.outcomes[0].publication.status, "active");
  assert.equal(moved.outcomes[0].publication.sameOccurrence, false);
});

test("formatPublishedRulesPrompt: 有界截断、无规则返回空、超条数标注未展开", () => {
  assert.equal(formatPublishedRulesPrompt([]), "");
  assert.equal(formatPublishedRulesPrompt([{ status: "revoked", title: "x", content: "y" }]), "");

  const single = formatPublishedRulesPrompt(
    [{ status: "active", title: "规则 A", path: "constraints/a.md", content: "正文 A" }],
  );
  assert(single.startsWith(PUBLISHED_RULES_HEADER));
  assert(single.includes("规则 A（constraints/a.md）"));
  assert(single.includes("正文 A"));

  const truncated = formatPublishedRulesPrompt(
    [{ status: "active", title: "长规则", path: "rules/long.md", content: "x".repeat(500) }],
    { maxContentPerRule: 50 },
  );
  assert(truncated.includes("x".repeat(50)));
  assert.equal(truncated.includes("x".repeat(51)), false);
  assert.match(truncated, /规则全文已截断，请读取文件：rules\/long\.md/);

  const many = Array.from({ length: 4 }, (_, i) => ({
    status: "active",
    title: `规则 ${i + 1}`,
    path: `rules/r${i + 1}.md`,
    content: `正文 ${i + 1}`,
  }));
  const capped = formatPublishedRulesPrompt(many, { maxRules: 2 });
  assert(capped.includes("规则 1"));
  assert(capped.includes("规则 2"));
  assert.equal(capped.includes("规则 3（"), false);
  assert.match(capped, /另有 2 条已发布规则未在此展开，请读取对应文件：rules\/r3\.md、rules\/r4\.md/);
});

test("summarizePublication: 摘要不泄露完整正文，保留预览与策略", () => {
  const summary = summarizePublication({
    publicationId: "rulepub-abc",
    cwd: "/ws",
    path: "constraints/a.md",
    status: "active",
    content: "y".repeat(400),
    rbacPolicies: [{ policyId: "p1" }],
    history: [{ action: "publish" }],
  });
  assert.equal(summary.contentPreview.length, 240);
  assert.equal(summary.content, undefined);
  assert.equal(summary.rbacPolicies.length, 1);
  assert.equal(summary.history.length, 1);
});