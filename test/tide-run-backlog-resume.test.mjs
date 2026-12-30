// tide-interrupted-task-resume — 1.2 的判据（safe-resume-policy-and-anchor）。
//
// 三件都验（acceptance note 原文）：
//   (a) 逐卡续跑判据：有 task.session 的 facetSessionId 且非 init 期死 → argv 带
//       --resume；无锚点或 init 期死 → 不带；TIDE_NO_RESUME=1 仍可强制关；
//       launcher 不再全局 export TIDE_NO_RESUME=1。
//   (b) facetSessionId 一产生就写 task.session（不等整轮结算）——轮到一半被杀仍有锚。
//   (c) worktree 有未提交改动时重派 prompt 含残留提示行，干净 worktree 无此行。
//
// 负例就是判据的一半：无 session 事件 / init 期死 的卡**不得**带 --resume。
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  INIT_DEATH_MIN_RUN_MS,
  anchorFacetSession,
  decideTaskResume,
  ensureWorkerWorktree,
  facetSessionAnchorOf,
  facetSessionIdInStore,
  inProcessResumeOf,
  inProcessSessionOf,
  pollFacetSessionAnchor,
  prepareLaneWorktree,
  residualEntriesOf,
  residualForDispatch,
  residualWorktreeNotice,
  resumeDecisionOf,
  shouldAnchorFacetSession,
  withResidualNotice,
} from "../scripts/tide-run-backlog.mjs";
import { facetChatArgs } from "../scripts/tide.mjs";
import { newSessionKeysOf } from "../server/tide-dispatch.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");

const sessionEvent = (sid, at, attempt = 1) => ({ kind: "task.session", at, attempt, detail: { facetSessionId: sid } });
const claimed = (at) => ({ kind: "task.claimed", at, attempt: 1, detail: {} });

// ── (a) 逐卡续跑判据 ─────────────────────────────────────────────────────────
test("(a) 有会话锚 + 轮内有进度 → --resume <facetSessionId>", () => {
  const t = 1_000_000;
  const decision = decideTaskResume({
    events: [claimed(t), sessionEvent("sid-abc", t + 1_000), { kind: "task.convergence", at: t + 30_000, detail: {} }],
    now: t + 60_000,
  });
  assert.equal(decision.resume, "sid-abc");
  assert.equal(decision.reason, "resume_after_progress");

  // argv 是判据的另一半：真的带上了 --resume（而不是只判出一个字符串）。
  const { args } = facetChatArgs({ prompt: "p", work: "/tmp/w", harness: "doubao", json: true, resume: decision.resume });
  const i = args.indexOf("--resume");
  assert.ok(i >= 0, "argv 必须含 --resume");
  assert.equal(args[i + 1], "sid-abc");
});

test("(a) 有锚且墙钟已跨过 init 窗（无轮内事件）→ 仍续跑", () => {
  const t = 2_000_000;
  const decision = decideTaskResume({ events: [claimed(t), sessionEvent("sid-long", t)], now: t + INIT_DEATH_MIN_RUN_MS });
  assert.equal(decision.resume, "sid-long");
  assert.equal(decision.reason, "resume_after_progress");
});

test("负例：无 task.session 锚点 → 不带 --resume（开新会话并具名原因）", () => {
  const decision = decideTaskResume({ events: [claimed(5_000)], now: 6_000 });
  assert.equal(decision.resume, null);
  assert.equal(decision.reason, "no_session_anchor");
  const { args } = facetChatArgs({ prompt: "p", work: "/tmp/w", harness: "doubao", json: true, resume: decision.resume });
  assert.ok(!args.includes("--resume"), "无锚点的卡 argv 不得含 --resume");
});

test("负例：init 期死（锚刚写、无轮内事件、未到阈值）→ 不带 --resume", () => {
  const t = 3_000_000;
  const decision = decideTaskResume({ events: [claimed(t), sessionEvent("sid-dead", t)], now: t + 1_000 });
  assert.equal(decision.resume, null);
  assert.equal(decision.reason, "init_period_death");
  assert.equal(decision.sessionId, "sid-dead", "结论里要带旧锚，便于日志点名");
  const { args } = facetChatArgs({ prompt: "p", work: "/tmp/w", harness: "doubao", json: true, resume: decision.resume });
  assert.ok(!args.includes("--resume"));
});

test("(a) TIDE_NO_RESUME=1 仍是显式逃生门：有锚有进度也强制关", () => {
  const t = 4_000_000;
  const decision = decideTaskResume({
    events: [sessionEvent("sid-ok", t), { kind: "task.convergence", at: t + 1_000, detail: {} }],
    now: t + 120_000,
    forceOff: true,
  });
  assert.equal(decision.resume, null);
  assert.equal(decision.reason, "no_resume_forced");
});

test("(a) worktree 不在盘上 → 不续跑（resume 进不存在的树等于把卡派死）", () => {
  const t = 5_000_000;
  const decision = decideTaskResume({
    events: [sessionEvent("sid-x", t), { kind: "task.convergence", at: t + 1_000, detail: {} }],
    now: t + 120_000,
    worktreeExists: false,
  });
  assert.equal(decision.resume, null);
  assert.equal(decision.reason, "worktree_missing");
});

test("锚点读取能穿透 detail.detail 的旧形状（不因嵌套丢掉锚）", () => {
  const anchor = facetSessionAnchorOf([
    { kind: "task.session", at: 10, detail: { detail: { facetSessionId: "nested-sid" } } },
  ]);
  assert.equal(anchor.sessionId, "nested-sid");
  assert.equal(anchor.at, 10);
});

test("(a) 进程内会话快路也受「worktree 存在」约束（树没了不 resume）", () => {
  const ok = inProcessResumeOf({ inProcess: "sid-live", worktreeExists: true });
  assert.equal(ok.resume, "sid-live");
  assert.equal(ok.reason, "in_process_session");
  assert.equal(inProcessResumeOf({ inProcess: "sid-live", worktreeExists: false }), null, "树不在盘上时快路不得续跑");
  assert.equal(inProcessResumeOf({ inProcess: "sid-live", forceOff: true }), null, "逃生门对快路同样有效");
  assert.equal(inProcessResumeOf({ inProcess: null }), null);
});

test("负例：台账锚是 init 期死 → 进程内快路不得把它接回来", () => {
  const t = 6_000_000;
  const decision = resumeDecisionOf({
    events: [claimed(t), sessionEvent("sid-early-death", t + 500)],
    inProcess: "sid-early-death",
    now: t + 1_000,
  });
  assert.equal(decision.resume, null);
  assert.equal(decision.reason, "init_period_death");
});

test("台账有锚且非 init 期死 → 走台账锚（不是进程内另一条 sid）", () => {
  const t = 7_000_000;
  const decision = resumeDecisionOf({
    events: [sessionEvent("sid-ledger", t), { kind: "task.convergence", at: t + 1_000, detail: {} }],
    inProcess: "sid-memory",
    now: t + 60_000,
  });
  assert.equal(decision.resume, "sid-ledger");
  assert.equal(decision.reason, "resume_after_progress");
});

test("无台账锚点：首轮/重派开新会话；仅同一 dispatch 的续轮可接进程内会话", () => {
  const fresh = resumeDecisionOf({ events: [], inProcess: "sid-memory" });
  assert.equal(fresh.resume, null);
  assert.equal(fresh.reason, "no_session_anchor");
  assert.equal(resumeDecisionOf({ events: [], inProcess: "sid-memory", round: 2 }).resume, "sid-memory");
  assert.equal(resumeDecisionOf({ events: [], inProcess: "sid-memory", round: 2, forceOff: true }).reason, "no_resume_forced");
  assert.equal(inProcessSessionOf({ round: 1, inProcess: "sid-memory", attempt: 2, inProcessAttempt: 2 }), null);
  assert.equal(inProcessSessionOf({ round: 2, inProcess: "sid-memory", attempt: 2, inProcessAttempt: 2 }), "sid-memory");
  assert.equal(inProcessSessionOf({ round: 2, inProcess: "sid-memory", attempt: 2, inProcessAttempt: 1 }), null, "重派换了 attempt，旧 map 的 sid 不认");
  assert.equal(resumeDecisionOf({ events: [], inProcess: "sid-memory", inProcessAttempt: 1, attempt: 2, round: 2 }).reason, "no_session_anchor");
});

// ── launcher：不再全局 export TIDE_NO_RESUME=1 ───────────────────────────────
test("(a) tick-launch.sh 不再全局 export TIDE_NO_RESUME=1（只留显式逃生门说明）", () => {
  const text = readFileSync(path.join(ROOT, "scripts", "tide-launch.sh"), "utf8");
  const exported = text.split("\n").filter((line) => /^\s*export\s+TIDE_NO_RESUME=1\s*$/m.test(line.trim()));
  assert.equal(exported.length, 0, `launcher 不得再导出 TIDE_NO_RESUME=1：${exported.join(" | ")}`);
  assert.match(text, /显式逃生门/, "移除后要写明 TIDE_NO_RESUME=1 的残留语义（逃生门），不是静默删行");
  assert.match(text, /decideTaskResume/, "注释要点名判据落点，免得下一个人把 export 写回来");
});

// ── (b) 会话锚提前落账 ──────────────────────────────────────────────────────
test("(b) facetSessionId 一产生就写 task.session（不等整轮结算）", () => {
  const { args } = facetChatArgs({ prompt: "p", work: "/tmp/w", harness: "doubao", resume: "sid" });
  assert.ok(args.includes("--resume"));
  const calls = [];
  const events = [claimed(1_000)]; // 还没有任何 task.session：这一轮正在跑
  const result = anchorFacetSession({
    taskId: "bl-demo--1.2",
    attempt: 2,
    sessionId: "sid-mid-turn",
    listEvents: () => events,
    record: (taskId, kind, opts) => calls.push({ taskId, kind, opts }),
    now: 2_000,
    log: () => {},
  });
  assert.equal(result.written, true);
  assert.equal(result.reason, "anchored");
  assert.equal(calls.length, 1);
  assert.equal(calls[0].kind, "task.session");
  assert.equal(calls[0].opts.attempt, 2);
  assert.equal(calls[0].opts.detail.facetSessionId, "sid-mid-turn");
  assert.equal(calls[0].opts.detail.anchor, "early", "提前落账要能被读面认出（anchor=early）");
});

test("(b) 同一 sid 已落账 → 不重复写（台账不留等价噪音行）", () => {
  const events = [sessionEvent("sid-once", 10)];
  assert.equal(shouldAnchorFacetSession({ events, sessionId: "sid-once" }), false);
  const calls = [];
  const result = anchorFacetSession({
    taskId: "t1",
    attempt: 1,
    sessionId: "sid-once",
    listEvents: () => events,
    record: (...a) => calls.push(a),
  });
  assert.equal(result.written, false);
  assert.equal(result.reason, "already_anchored");
  assert.equal(calls.length, 0);
});

test("(b) 轮到一半被杀仍有锚：轮内轮询读到 store 里的新 sid 就落账（一次为限）", () => {
  const ticks = [];
  const stamps = [];
  let store = null; // facet 还没开 session
  const watch = pollFacetSessionAnchor({
    read: () => store,
    onSession: (sid) => stamps.push(sid),
    everyMs: 2_000,
    timer: (fn) => { ticks.push(fn); return { unref() {} }; },
    clear: () => {},
  });
  ticks[0]();
  assert.deepEqual(stamps, [], "还没开 session 时不落任何锚");
  store = "sid-written-at-session-open"; // 回合进行中：facet 开 session 并写盘
  ticks[0]();
  ticks[0]();
  assert.deepEqual(stamps, ["sid-written-at-session-open"], "同一个 sid 只落一次");
  assert.equal(watch.found(), "sid-written-at-session-open");
  watch.stop();
});

test("(b) store 里上一回合的旧锚不认（新鲜度闸按本回合开始时刻）", () => {
  const raw = JSON.stringify({ sessionId: "sid-prev", at: "2026-12-19T00:00:00.000Z" });
  assert.equal(facetSessionIdInStore(raw, { startedAt: 1_700_000_000_000, mtimeMs: 1_699_999_000_000 }), null, "早于本回合的旧锚不认");
  assert.equal(facetSessionIdInStore(raw, { startedAt: 1_700_000_000_000, mtimeMs: 1_700_000_050_000 }), "sid-prev", "本回合写的锚要认");
  assert.equal(facetSessionIdInStore(raw, {}), "sid-prev");
  assert.equal(facetSessionIdInStore("not-json", {}), null);
});

test("(b) 结算时只补台账里还没有的 id（已提前落账的 facetSessionId 不重复）", () => {
  const existing = [sessionEvent("sid-early", 10)];
  assert.deepEqual(
    newSessionKeysOf({ sessionDetail: { facetSessionId: "sid-early" }, existingEvents: existing }),
    {},
    "已落账的 facetSessionId 不再写一遍",
  );
  assert.deepEqual(
    newSessionKeysOf({ sessionDetail: { facetSessionId: "sid-early", acpSessionId: "acp-1" }, existingEvents: existing }),
    { acpSessionId: "acp-1" },
    "新出现的 id 仍要补齐",
  );
  assert.deepEqual(
    newSessionKeysOf({ sessionDetail: { facetSessionId: "sid-new" }, existingEvents: [] }),
    { facetSessionId: "sid-new" },
    "读不到历史时照旧整条写（不回退成漏记）",
  );
});

test("接线：runner 走 decideTaskResume（不是旧的一刀切三元表达式）+ 轮内轮询读 store", () => {
  const src = readFileSync(path.join(ROOT, "scripts", "tide-run-backlog.mjs"), "utf8");
  // 认**调用点**而不是定义处：`export function decideTaskResume({` / `export function
  // pollFacetSessionAnchor({` 这些**定义签名也带同样的花括号**，所以裸名字断言会被
  // 「函数定义了但没人调」满足（本卡实测：把轮内轮询的调用点改名成
  // pollFacetSessionAnchorX，30 条仍全绿）。每条都必须锚在调用点的特有形状上。
  assert.match(src, /return decideTaskResume\(\{\s*\n\s*events,/, "runner 必须真的调用逐卡判据（不只是定义了它）");
  assert.match(src, /return resumeDecisionOf\(\{\s*\n\s*events,/, "runner 必须经台账优先的选择函数接线");
  assert.match(src, /forceOff: process\.env\.TIDE_NO_RESUME === "1"/, "逃生门必须接到判据里");
  assert.match(src, /async runTask\(task, \{ prompt, cwd = null, round = 1, attempt = null \}/, "runner 必须拿到 dispatch 的轮次与 attempt（续轮才允许进程内快路）");
  assert.match(src, /forceOff: process\.env\.TIDE_NO_RESUME === "1",\s*\n\s*minProgressMs:[^\n]*\n\s*worktreeExists: worktreeOnDisk,\s*\n\s*round,/, "round 必须传给选择函数");
  // 轮内轮询：认 `const anchorWatch = <fn>({`（调用点）+ 回合收尾 `finally` 里停表。
  // 只认 `<fn>({` 的话，`export function <fn>({` 这个定义行就够让它绿——实测漏过一次。
  assert.match(src, /const anchorWatch = pollFacetSessionAnchor\(\{/, "回合进行中要轮询会话锚（调用点，不是定义）");
  assert.match(src, /\}\)\.finally\(\(\) => anchorWatch\.stop\(\)\)/, "轮询必须随回合收尾停表（不留后台定时器）");
  assert.match(src, /readFacetSessionAnchor\(\{ work, startedAt: turnStartedAt \}\)/, "轮询要带本回合开始时刻做新鲜度闸");
  // 锚落账的两处真调用点：轮内 store 轮询（sessionId: sid）与 JSON 结果行兜底
  // （sessionId: j.sessionId）。两处都必须**连函数名一起**锚住：只断言参数形状的话，
  // 把调用点改名（anchorFacetSession → 任何别名）仍会绿（本卡实测漏过一次）。
  const anchorSites = (src.match(/anchorFacetSession\(\{/g) ?? []).length;
  assert.equal(anchorSites, 4, `定义 1 处 + 三个调用点各 1 处（轮内轮询 / quota-continue / JSON 结果行；实际 ${anchorSites} 处）——少一处就是某条锚没落账`);
  assert.match(
    src,
    /quotaSid[\s\S]{0,900}?anchorFacetSession\(\{\s*\n\s*taskId: task\.taskId,\s*\n\s*attempt:[^\n]*\n\s*sessionId: j\.sessionId,/,
    "quota-continue 续跑拿到 sid 也要落账（不能等结算才写）",
  );
  assert.match(
    src,
    /anchorFacetSession\(\{\s*\n\s*taskId: task\.taskId,\s*\n\s*attempt:[^\n]*\n\s*sessionId: sid,/,
    "轮内读到 sid 就要落账（调用点，连函数名）",
  );
  assert.match(
    src,
    /anchorFacetSession\(\{\s*\n\s*taskId: task\.taskId,\s*\n\s*attempt:[^\n]*\n\s*sessionId: j\.sessionId,/,
    "JSON 结果行是第二道锚（调用点，连函数名）",
  );
  // worktree 缺失的具名重建：真接线是派发前的 lane 树闸 prepareLaneWorktree
  // （默认 ensure = ensureWorkerWorktree），且基线只认显式 --rebuild-base。
  assert.match(
    src,
    /const laneTree = prepareLaneWorktree\(\{\s*\n\s*worktree: runCwd,\s*\n\s*repo: repoRoot,\s*\n\s*baseRef: arg\("rebuild-base", null\),/,
    "派发前必须以 lane 树闸接线（缺失才重建，基线只认显式参数）",
  );
  assert.doesNotMatch(
    src,
    /sessionByTask\.get\(task\.taskId\)\s*\?\?\s*lastSessionIdOf/,
    "旧的一刀切取锚写法必须被替换（否则判据不生效）",
  );
});

test("(b) 结算面真的用 newSessionKeysOf 去重（不是定义了没用）", () => {
  // 派发内核已上移到 FACET 通用 dispatch（server/tide-dispatch.js 只剩兼容门面）。
  const src = readFileSync(path.join(ROOT, "packages", "facet-runtime", "src", "dispatch.js"), "utf8");
  assert.match(
    src,
    /const fresh = newSessionKeysOf\(\{ sessionDetail, existingEvents: already \}\);/,
    "settle 面必须拿已落账事件做对拍（否则提前落账+结算各写一行，台账多出等价锚）",
  );
  assert.match(
    src,
    /recordTaskEvent\(taskId, "task\.session", \{ attempt, detail: fresh, now: Date\.now\(\) \}\)/,
    "只补台账里还没有的 id",
  );
});

// ── (c) 重派带工作树残留提示 ─────────────────────────────────────────────────
test("(c) 脏 worktree → prompt 含「工作树有上轮残留，先 git diff」提示行", () => {
  const notice = residualWorktreeNotice({
    entries: [{ file: "scripts/tide-run-backlog.mjs" }, { file: "notes/wip.md" }],
    worktree: "/Users/x/finddata/paas-tide-wt-demo", // absolute-ok: test fixture path only
  });
  assert.ok(notice, "有残留必须给提示");
  assert.match(notice, /工作树有上轮残留，先 `git diff`/);
  assert.match(notice, /2 个未提交改动/);
  assert.match(notice, /scripts\/tide-run-backlog\.mjs/);
  assert.match(notice, /不是清理对象/, "别人的在途改动是 STOP——这句必须说");

  const prompt = withResidualNotice("Implement OpenSpec change `demo`.", {
    entries: [{ file: "scripts/tide-run-backlog.mjs" }],
    worktree: "/Users/x/finddata/paas-tide-wt-demo", // absolute-ok: test fixture path only
  });
  assert.match(prompt, /工作树有上轮残留，先 `git diff`/);
  assert.match(prompt, /Implement OpenSpec change/, "原 prompt 不能被替换掉");
});

test("(c) 干净 worktree → 不出现残留提示（prompt 字节不变）", () => {
  const base = "Implement OpenSpec change `demo`.";
  assert.equal(residualWorktreeNotice({ entries: [] }), null);
  assert.equal(withResidualNotice(base, { entries: [] }), base, "干净树不加任何一行");
});

test("(c) 噪音文件不算残留（.facet-acp-sessions.json 每个会话都会改写）", () => {
  const entries = [{ file: ".facet-acp-sessions.json" }, { file: "sub/.facet-acp-sessions.json" }];
  assert.deepEqual(residualEntriesOf(entries), []);
  assert.equal(residualWorktreeNotice({ entries }), null);
});

test("(c) 两处派发面都拼了残留提示（legacy 卡 + plan 分卡）", () => {
  const src = readFileSync(path.join(ROOT, "scripts", "tide-run-backlog.mjs"), "utf8");
  const sites = (src.match(/withResidualNotice\(/g) ?? []).length;
  assert.ok(sites >= 3, `withResidualNotice 定义 + 两处派发面都要用（实际 ${sites} 处）`);
  assert.match(src, /withResidualNotice\(withPrior, residual\)/, "legacy 卡那一面");
  assert.match(src, /withResidualNotice\(appendPreviousRoundConclusion\(prompt, prevRow\), residual\)/, "plan 分卡那一面");
});

// ── (c) 残留读跟着这张卡自己的树，不是 lane 的 cwd ────────────────────────────
test("(c) 跨仓子卡读自己的树（child.repo），不读 lane 的 cwd", () => {
  const seen = [];
  const residual = residualForDispatch({
    prior: { taskId: "bl-x--repo-b" },
    cwd: "/wt/child-b",
    read: (dir) => { seen.push(dir); return [{ file: "src/b.js" }]; },
  });
  assert.deepEqual(seen, ["/wt/child-b"], "读面必须是这张卡自己跑的树");
  assert.equal(residual.worktree, "/wt/child-b");
  const notice = residualWorktreeNotice(residual);
  assert.match(notice, /\/wt\/child-b/, "提示里点名的是子卡那棵树");
  assert.match(notice, /src\/b\.js/);
});

test("(c) 首次点火（台账无行）不读盘——没重派就没有「残留」可言", () => {
  let reads = 0;
  const residual = residualForDispatch({
    prior: null,
    cwd: "/wt/fresh",
    read: () => { reads += 1; return [{ file: "x.js" }]; },
  });
  assert.equal(reads, 0, "首次派发不得触碰 git status");
  assert.deepEqual(residual, { entries: [], worktree: "/wt/fresh" });
  assert.equal(withResidualNotice("Implement OpenSpec change `demo`.", residual), "Implement OpenSpec change `demo`.");
});

test("(c) 读不到脏集合 → 具名记一句、不加提示（不拿猜的集合骗 worker）", () => {
  const lines = [];
  const residual = residualForDispatch({
    prior: { taskId: "t1" },
    cwd: "/wt/gone",
    read: () => { throw new Error("not a git worktree"); },
    log: (line) => lines.push(line),
  });
  assert.deepEqual(residual.entries, []);
  assert.match(lines.join("\n"), /读不到 worktree 脏集合（\/wt\/gone/);
  assert.match(lines.join("\n"), /not a git worktree/, "原因要带上，不吞错");
  assert.equal(residualWorktreeNotice(residual), null, "读失败不加这一行");
});

test("接线：派发面用 cardCwd/residualForDispatch，不再写死 readDirtyEntries(runCwd)", () => {
  const src = readFileSync(path.join(ROOT, "scripts", "tide-run-backlog.mjs"), "utf8");
  assert.match(src, /const cardCwd = extra\?\.runCwd \?\? runCwd;/, "跨仓子卡的树要取自 extra.runCwd");
  assert.match(src, /cwd: cardCwd/, "legacy 卡的残留读面要跟着 cardCwd");
  const sites = (src.match(/const residual = residualForDispatch\(\{\s*\n\s*prior/gu) ?? []).length;
  assert.equal(sites, 2, `两处派发面各一次（实际 ${sites} 处）`);
  assert.doesNotMatch(src, /readDirtyEntries\(runCwd\)/, "派发面不得再写死读 lane cwd");
});

// ── A3 的「worktree 缺失 → 具名重建」：不猜基线 ──────────────────────────────
test("worktree 在盘上 → 不动它；缺失且没给基线 → 具名报缺口、不猜 main/HEAD", () => {
  const present = ensureWorkerWorktree({ worktree: "/wt/demo", repo: "/repo", exists: () => true });
  assert.equal(present.ok, true);
  assert.equal(present.rebuilt, false);
  assert.equal(present.reason, "present");

  const lines = [];
  let ran = 0;
  const missing = ensureWorkerWorktree({
    worktree: "/wt/gone",
    repo: "/repo",
    exists: () => false,
    run: () => { ran += 1; },
    log: (l) => lines.push(l),
  });
  assert.equal(missing.ok, false);
  assert.equal(missing.reason, "worktree_missing_no_base");
  assert.equal(ran, 0, "没有显式基线时不得跑任何 git worktree add ——不拿 HEAD 冒充");
  assert.match(lines.join("\n"), /worktree 缺失：\/wt\/gone/);
});

test("worktree 缺失但有显式基线 → 具名重建（prune + worktree add --detach <base>）", () => {
  const calls = [];
  let nowPresent = false;
  const result = ensureWorkerWorktree({
    worktree: "/wt/rebuild",
    repo: "/repo",
    baseRef: "gitee/main",
    exists: () => nowPresent,
    run: (args) => { calls.push(args); if (args[0] === "worktree" && args[1] === "add") nowPresent = true; },
  });
  assert.equal(result.rebuilt, true);
  assert.equal(result.ok, true);
  assert.deepEqual(calls[0], ["worktree", "prune"]);
  assert.deepEqual(calls[1], ["worktree", "add", "/wt/rebuild", "--detach", "gitee/main", "-q"]);
});

test("lane 树闸：缺失 + 显式基线 → 在早退之前重建成功", () => {
  const calls = [];
  let present = false;
  const gate = prepareLaneWorktree({
    worktree: "/wt/lane",
    repo: "/repo",
    baseRef: "gitee/main",
    exists: () => present,
    ensure: (args) => {
      calls.push(args);
      present = true;
      return { ok: true, rebuilt: true, reason: "rebuilt", worktree: args.worktree };
    },
  });
  assert.equal(gate.ok, true);
  assert.equal(gate.rebuilt, true);
  assert.equal(calls.length, 1, "缺失时必须真的走重建，而不是直接早退");
  assert.equal(calls[0].baseRef, "gitee/main");

  const untouched = prepareLaneWorktree({
    worktree: "/wt/lane",
    repo: "/repo",
    baseRef: "gitee/main",
    exists: () => true,
    ensure: () => { throw new Error("present lane must not rebuild"); },
  });
  assert.equal(untouched.reason, "present");
});

test("接线：lane 树闸先于 rev-parse、且缺失早退放在闸之后（不是把重建挡在早退后面）", () => {
  const src = readFileSync(path.join(ROOT, "scripts", "tide-run-backlog.mjs"), "utf8");
  const gate = src.indexOf("const laneTree = prepareLaneWorktree({");
  const earlyExit = src.indexOf("if (!laneTree.ok)");
  const revParse = src.indexOf('baseSha = git(["rev-parse", "HEAD"], runCwd)');
  assert.ok(gate > 0, "派发前必须走 prepareLaneWorktree");
  assert.ok(earlyExit > gate, "缺失早退必须在闸之后");
  assert.ok(revParse > earlyExit, "rev-parse 必须在树闸之后");
  assert.doesNotMatch(src, /if \(!existsSync\(runCwd\)\) \{\s*\n\s*console\.error\(`tide-run-backlog: --cwd not found/, "旧的前置早退必须被树闸替换");
});
