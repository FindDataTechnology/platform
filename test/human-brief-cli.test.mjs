import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { surfaceMain } from "../facet/cli/surface-commands.mjs";

function run(argv, deps = {}) {
  const out = [];
  const errs = [];
  return surfaceMain(argv, {
    log: (l) => out.push(String(l)),
    logError: (l) => errs.push(String(l)),
    ...deps,
  }).then((code) => ({ code, out, errs, json: out.length ? JSON.parse(out.at(-1)) : null, errJson: errs.length ? JSON.parse(errs.at(-1)) : null }));
}

function rawBrief(overrides = {}) {
  return {
    schema: "human-brief/1",
    briefId: "cli-brief-001",
    dedupeKey: "cli-dedupe-1",
    kind: "decision",
    title: "合同 #C-102 下月到期，建议续签但账期要改",
    summary: ["原合同 2027-01-31 到期，客户已口头同意续签。"],
    whyMe: "续签条款变更需要你拍板。",
    source: { type: "topic", id: "topic-contract-102" },
    evidence: [{ kind: "excerpt", ref: "doc-889#L12" }],
    asks: {
      what: "decide",
      options: [
        { id: "renew", label: "续签" },
        { id: "reject", label: "不续签" },
      ],
    },
    priority: "normal",
    estSeconds: 120,
    recipient: { owner: "boss@example.com" },
    producedBy: { agent: "cli-test" },
    ...overrides,
  };
}

test("facet surface CLI: validate / submit / list / show / act / search / ask / budget", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "facet-surface-cli-"));
  const goodFile = path.join(dir, "good.json");
  const badFile = path.join(dir, "bad.json");
  fs.writeFileSync(goodFile, JSON.stringify(rawBrief(), null, 2));
  fs.writeFileSync(badFile, JSON.stringify(rawBrief({ title: "通知", evidence: [] }), null, 2));
  const now = Date.parse("2026-12-27T08:00:00.000Z");
  const base = { dir, now, actor: "boss@example.com" };

  // validate 合法
  let r = await run(["validate", "--file", goodFile], base);
  assert.equal(r.code, 0, JSON.stringify(r.errs));
  assert.equal(r.json.valid, true);
  assert.equal(r.json.briefId, "cli-brief-001");

  // validate 不合法：列出错误码
  r = await run(["validate", "--file", badFile], base);
  assert.equal(r.code, 1);
  assert.equal(r.json.ok, false);
  const codes = r.json.errors.map((e) => e.code);
  assert.ok(codes.includes("TITLE_NOT_A_CLAIM"));
  assert.ok(codes.includes("NO_EVIDENCE"));

  // submit
  r = await run(["submit", "--file", goodFile], base);
  assert.equal(r.code, 0, JSON.stringify(r.errs));
  assert.equal(r.json.ok, true);
  assert.equal(r.json.briefId, "cli-brief-001");
  assert.equal(r.json.brief.state, "delivered");

  // 重复提交 → DUPLICATE_BRIEF（exit 1）
  r = await run(["submit", "--file", goodFile], base);
  assert.equal(r.code, 1);
  assert.equal(r.errJson.error.code, "DUPLICATE_BRIEF");

  // list（--open --needs-human）
  r = await run(["list", "--open", "--needs-human"], base);
  assert.equal(r.code, 0);
  assert.equal(r.json.count, 1);
  assert.equal(r.json.counts.total, 1);
  assert.equal(r.json.counts.open, 1);
  assert.equal(r.json.load.openSeconds, 120);

  // show
  r = await run(["show", "--id", "cli-brief-001"], base);
  assert.equal(r.code, 0);
  assert.equal(r.json.brief.briefId, "cli-brief-001");
  assert.equal(r.json.history.length, 1);

  // ask：给出待处理清单与预算
  r = await run(["ask"], base);
  assert.equal(r.code, 0);
  assert.ok(r.json.answer.includes("1 条需要你处理"), r.json.answer);
  assert.equal(r.json.needsHuman.length, 1);
  assert.match(r.json.needsHuman[0].title, /合同/);

  // budget
  r = await run(["budget"], base);
  assert.equal(r.code, 0);
  assert.equal(r.json.load.openCount, 1);
  assert.equal(r.json.pending.length, 1);

  // act seen → read → decide
  r = await run(["act", "--id", "cli-brief-001", "--action", "seen"], base);
  assert.equal(r.code, 0, JSON.stringify(r.errs));
  assert.equal(r.json.brief.state, "seen");
  r = await run(["act", "--id", "cli-brief-001", "--action", "read"], base);
  assert.equal(r.json.brief.state, "read");
  r = await run(["act", "--id", "cli-brief-001", "--action", "decide", "--option", "renew", "--text", "按新账期"], base);
  assert.equal(r.code, 0, JSON.stringify(r.errs));
  assert.equal(r.json.brief.state, "decided");
  assert.equal(r.json.brief.resolution.option, "renew");
  assert.equal(r.json.history.at(-1).by, "boss@example.com");

  // decide 后 ask 不再列入待处理
  r = await run(["ask"], base);
  assert.equal(r.json.needsHuman.length, 0);
  assert.ok(r.json.answer.includes("没有需要你处理"));

  // search 命中（closed 也默认包含）
  r = await run(["search", "合同"], base);
  assert.equal(r.code, 0);
  assert.equal(r.json.count, 1);
  r = await run(["search", "合同", "--open"], base);
  assert.equal(r.json.count, 0);

  // 错误分支
  r = await run(["nonsense"], base);
  assert.equal(r.code, 2);
  assert.equal(r.errJson.error.code, "USAGE");
  r = await run(["validate"], base);
  assert.equal(r.code, 2);
  assert.equal(r.errJson.error.code, "USAGE");
  r = await run(["show", "--id", "missing-brief"], base);
  assert.equal(r.code, 1);
  assert.equal(r.errJson.error.code, "BRIEF_NOT_FOUND");
});