// ── memory-share-package 1.1: 分享包存储与不可变快照 ──────────────────────────
//   node --test lib/test/share-package.test.mjs
//
// 判据（tasks.yaml 1.1 / acceptance ms-share-package-snapshot）：
//   A1 createSharePackage 返回 share_<id>，包内含原页正文/来源/生成时间/分享者四项，缺一即拒
//   A2 包体只读：原页更新后再次读包 = 发出时版本正文 + 现行版本指针两栏，互不覆盖
//   A3 未知来源页 id 抛错并点名该 id，不产出空包
//   A4 share_events 只追加：源码无 UPDATE/DELETE 语句（源码扫描断言）

import assert from "node:assert/strict";
import { test, after } from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, "../..");
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "share-package-"));
process.env.DB_PATH = path.join(tmpRoot, "app.db");
process.env.SESSIONS_STORE_DIR = path.join(tmpRoot, "sessions-store");
fs.mkdirSync(process.env.SESSIONS_STORE_DIR, { recursive: true });

const db = await import("../../db.js");
await db.initDb();
const share = await import("../share-package.js");

after(() => {
  try {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  } catch {
    /* best effort */
  }
});

const handle = () => db.getDb();
const clock = (iso) => () => new Date(iso);
const countPackages = () =>
  handle().prepare("SELECT COUNT(*) AS n FROM share_packages").get().n;

let pageSeq = 0;
function seedPage({
  id,
  rel = `notes/${id}.md`,
  title = id,
  body = "原始结论正文",
  generatedAt = "2026-12-30T08:00:00.000Z",
  updatedAt = "2026-12-30T08:00:00.000Z",
}) {
  handle()
    .prepare(
      `INSERT INTO knowledge_pages
         (id, rel, type, title, description, status, trust, stale, generated_by,
          generated_at, verified_by, verified_at, superseded_by, body, updated_at)
       VALUES (?, ?, 'note', ?, NULL, 'stable', 'unverified', 0, 'test',
               ?, NULL, NULL, NULL, ?, ?)`,
    )
    .run(id, rel, title, generatedAt, body, updatedAt);
  return id;
}

function updatePage(id, body, updatedAt) {
  handle()
    .prepare("UPDATE knowledge_pages SET body = ?, updated_at = ? WHERE id = ?")
    .run(body, updatedAt, id);
}

test("A1 createSharePackage 返回 share_<id>，包内含原页正文/来源/生成时间/分享者四项", () => {
  const pageId = seedPage({
    id: `pg-a1-${++pageSeq}`,
    rel: "notes/结论-a1.md",
    title: "结论 A1",
    body: "这是一段带来源的原始结论正文",
  });
  const pkg = share.createSharePackage(
    { pageId, sharedBy: "alice@example.com", audience: "internal" },
    { db: handle(), now: clock("2026-12-31T01:02:03.000Z") },
  );

  assert.match(pkg.id, /^share_[a-z0-9]+$/, "分享包 id 必须是可寻址的 share_<id>");
  assert.equal(pkg.body, "这是一段带来源的原始结论正文");
  assert.equal(pkg.snapshot.body, "这是一段带来源的原始结论正文");
  assert.equal(pkg.source, "knowledge:notes/结论-a1.md");
  assert.equal(pkg.snapshot.source, pkg.source);
  assert.equal(pkg.generated_at, "2026-12-31T01:02:03.000Z");
  assert.equal(pkg.created_at, "2026-12-31T01:02:03.000Z");
  assert.equal(pkg.snapshot.generated_at, "2026-12-31T01:02:03.000Z");
  assert.equal(pkg.shared_by, "alice@example.com");
  assert.equal(pkg.page_id, pageId);
  assert.equal(pkg.immutable, true);

  const events = share.listShareEvents(pkg.id, { db: handle() });
  assert.equal(events.length, 1);
  assert.equal(events[0].type, "created");
  assert.equal(events[0].actor, "alice@example.com");
  assert.equal(events[0].seq, 1);
  assert.deepEqual(share.shareTrace(pkg.id, { db: handle() }), events);
});

test("A1 缺一即拒：缺分享者 / 缺来源 / 缺正文 / 生成时间无效都不产出包", () => {
  const good = seedPage({ id: `pg-good-${++pageSeq}`, body: "完整正文" });
  const noSource = seedPage({ id: `pg-nosrc-${++pageSeq}`, rel: "", body: "有正文但无来源" });
  const noBody = seedPage({ id: `pg-nobody-${++pageSeq}`, body: "" });

  const before = countPackages();
  assert.throws(
    () => share.createSharePackage({ pageId: good }, { db: handle() }),
    (err) => err.code === "SHARE_PACKAGE_FIELD_MISSING" && /分享者身份/.test(err.message),
    "缺分享者身份必须被拒",
  );
  assert.throws(
    () => share.createSharePackage({ pageId: good, sharedBy: "   " }, { db: handle() }),
    (err) => err.code === "SHARE_PACKAGE_FIELD_MISSING" && /分享者身份/.test(err.message),
    "空白分享者身份必须被拒",
  );
  assert.throws(
    () =>
      share.createSharePackage(
        { pageId: noSource, sharedBy: "alice@example.com" },
        { db: handle() },
      ),
    (err) => err.code === "SHARE_PACKAGE_FIELD_MISSING" && /来源/.test(err.message),
    "缺来源必须被拒",
  );
  assert.throws(
    () =>
      share.createSharePackage(
        { pageId: noBody, sharedBy: "alice@example.com" },
        { db: handle() },
      ),
    (err) => err.code === "SHARE_PACKAGE_FIELD_MISSING" && /原页正文/.test(err.message),
    "缺正文必须被拒",
  );
  assert.throws(
    () =>
      share.createSharePackage(
        { pageId: good, sharedBy: "alice@example.com" },
        { db: handle(), now: () => new Date("not-a-date") },
      ),
    (err) => err.code === "SHARE_INVALID_TIMESTAMP" && /生成时间/.test(err.message),
    "生成时间无效必须被拒",
  );
  assert.equal(countPackages(), before, "被拒的请求不得落库任何包");
});

test("A2 包体只读：原页更新后旧包仍返回发出时版本，现行版本单独一栏不覆盖", () => {
  const pageId = seedPage({
    id: `pg-a2-${++pageSeq}`,
    body: "v1 原始结论：毛利率为 42%",
    updatedAt: "2026-12-30T08:00:00.000Z",
  });
  const pkg = share.createSharePackage(
    { pageId, sharedBy: "bob@example.com" },
    { db: handle(), now: clock("2026-12-31T02:00:00.000Z") },
  );
  const oldHash = pkg.snapshot.content_hash;

  // 原页被更正
  updatePage(pageId, "v2 更正版结论：毛利率应为 40%", "2026-12-31T09:00:00.000Z");

  const again = share.getSharePackage(pkg.id, { db: handle() });
  assert.equal(again.body, "v1 原始结论：毛利率为 42%", "发出时版本正文不得被原页更新覆盖");
  assert.equal(again.snapshot.body, "v1 原始结论：毛利率为 42%");
  assert.equal(again.created_at, "2026-12-31T02:00:00.000Z");
  assert.equal(again.shared_by, "bob@example.com");
  assert.equal(again.source, pkg.source);
  assert.equal(again.snapshot.content_hash, oldHash, "快照指纹必须保持不变");
  assert.ok(!JSON.stringify(again.snapshot).includes("更正版"), "快照栏不得混入现行版本内容");

  // 现行版本指针单独一栏
  assert.equal(again.current.exists, true);
  assert.equal(again.current.corrected, true);
  assert.equal(again.current.page_id, pageId);
  assert.equal(again.current.updated_at, "2026-12-31T09:00:00.000Z");
  assert.notEqual(again.current.content_hash, oldHash);
  assert.match(`${again.current.label} ${again.current.note}`, /更正/);
  assert.deepEqual(again.current_version, again.current);

  // 库里快照列也没变
  const row = handle()
    .prepare("SELECT snapshot_body, snapshot_hash FROM share_packages WHERE id = ?")
    .get(pkg.id);
  assert.equal(row.snapshot_body, "v1 原始结论：毛利率为 42%");
  assert.equal(row.snapshot_hash, oldHash);
});

test("A2 对照：原页未更新时现行版本与发出时一致（corrected=false）", () => {
  const pageId = seedPage({
    id: `pg-same-${++pageSeq}`,
    body: "未更正的正文",
    updatedAt: "2026-12-30T08:00:00.000Z",
  });
  const pkg = share.createSharePackage(
    { pageId, sharedBy: "carol@example.com" },
    { db: handle(), now: clock("2026-12-31T03:00:00.000Z") },
  );
  const again = share.getSharePackage(pkg.id, { db: handle() });
  assert.equal(again.current.exists, true);
  assert.equal(again.current.corrected, false);
  assert.equal(again.current.content_hash, again.snapshot.content_hash);
  assert.equal(again.body, "未更正的正文");
});

test("A3 未知来源页 id：抛错点名该 id，不产出空包", () => {
  const missingId = "no-such-page-xyz-777";
  const before = countPackages();
  assert.throws(
    () =>
      share.createSharePackage(
        { pageId: missingId, sharedBy: "dave@example.com" },
        { db: handle() },
      ),
    (err) =>
      err.code === "SHARE_PACKAGE_PAGE_NOT_FOUND" &&
      err.status === 404 &&
      err.message.includes(missingId),
    "未知页必须抛错并点名该 id",
  );
  assert.equal(countPackages(), before, "未知页不得产出空包");
});

test("A4 share_events 只追加：源码无 UPDATE/DELETE 语句，且写入按序追加", () => {
  const source = fs.readFileSync(path.join(REPO, "lib/share-package.js"), "utf8");
  assert.ok(/INSERT\s+INTO\s+share_events/i.test(source), "必须有 INSERT 正例（扫描非空转）");
  const offenders = source
    .split("\n")
    .map((line, i) => ({ line, no: i + 1 }))
    .filter(({ line }) => /share_events/i.test(line) && /\b(UPDATE|DELETE)\b/i.test(line));
  assert.deepEqual(
    offenders,
    [],
    `share_events 不得存在 UPDATE/DELETE 语句：${offenders.map((o) => `${o.no}: ${o.line.trim()}`).join(" | ")}`,
  );

  // 事件只增：创建写 created，再追加一条 delivered，回放顺序不覆盖
  const pageId = seedPage({ id: `pg-a4-${++pageSeq}`, body: "审计正文" });
  const pkg = share.createSharePackage(
    { pageId, sharedBy: "erin@example.com" },
    { db: handle(), now: clock("2026-12-31T04:00:00.000Z") },
  );
  share.appendShareEvent(handle(), {
    packageId: pkg.id,
    type: "delivered",
    recipient: "frank@example.com",
    at: "2026-12-31T04:05:00.000Z",
  });
  const trace = share.shareTrace(pkg.id, { db: handle() });
  assert.deepEqual(
    trace.map((e) => e.type),
    ["created", "delivered"],
  );
  assert.deepEqual(
    trace.map((e) => e.seq),
    [1, 2],
  );
  assert.equal(trace[0].actor, "erin@example.com");
  assert.equal(trace[1].recipient, "frank@example.com");
  assert.notEqual(trace[0].event_id, trace[1].event_id);
});

test("A1 入参校验：非法受众 / 不可解析期限被拒，不产出半成品包", () => {
  const pageId = seedPage({ id: `pg-val-${++pageSeq}`, body: "校验正文" });
  const before = countPackages();
  assert.throws(
    () =>
      share.createSharePackage(
        { pageId, sharedBy: "alice@example.com", audience: "public" },
        { db: handle() },
      ),
    (err) =>
      err.code === "SHARE_INVALID_AUDIENCE" &&
      /external/.test(err.message) &&
      /internal/.test(err.message),
    "非法 audience 必须被拒并点名允许值",
  );
  assert.throws(
    () =>
      share.createSharePackage(
        { pageId, sharedBy: "alice@example.com", expiresAt: "not-a-date" },
        { db: handle() },
      ),
    (err) => err.code === "SHARE_INVALID_TIMESTAMP" && /期限/.test(err.message),
    "不可解析的期限必须被拒",
  );
  assert.equal(countPackages(), before, "被拒的请求不得落库任何包");
});

test("A2 注入页解析器：快照冻结不依赖库内原页，原页后续改写只进现行版本指针", () => {
  const pages = new Map([
    [
      "injected-page-1",
      {
        id: "injected-page-1",
        title: "注入页",
        body: "注入页 v1 原文",
        source: "doc:injected-page-1",
        updatedAt: "2026-12-30T00:00:00.000Z",
      },
    ],
  ]);
  const store = new share.SharePackageStore({
    db: handle(),
    now: clock("2026-12-31T05:00:00.000Z"),
    pages,
  });
  const pkg = store.createPackage({ pageId: "injected-page-1", sharedBy: "gina@example.com" });
  assert.equal(pkg.body, "注入页 v1 原文");
  assert.equal(pkg.source, "doc:injected-page-1");
  assert.equal(pkg.current.corrected, false);

  pages.set("injected-page-1", {
    ...pages.get("injected-page-1"),
    body: "注入页 v2 更正版",
    updatedAt: "2026-12-31T06:00:00.000Z",
  });
  const again = store.getPackage(pkg.id);
  assert.equal(again.body, "注入页 v1 原文", "注入源更新不得覆盖已发出的快照正文");
  assert.equal(again.current.corrected, true);
  assert.equal(again.current.updated_at, "2026-12-31T06:00:00.000Z");
  assert.ok(!JSON.stringify(again.snapshot).includes("v2"), "快照栏不得混入现行版本内容");
});

test("A4 share_events 只追加（全代码面扫描）：lib/server/gateway 仅 INSERT，无处 UPDATE/DELETE", () => {
  const roots = ["lib", "server", "gateway"].filter((d) => fs.existsSync(path.join(REPO, d)));
  const files = [];
  const walk = (rel) => {
    for (const entry of fs.readdirSync(path.join(REPO, rel), { withFileTypes: true })) {
      if (entry.name === "node_modules" || entry.name.startsWith("dist")) continue;
      const next = `${rel}/${entry.name}`;
      if (entry.isDirectory()) {
        if (next === "lib/test") continue;
        walk(next);
      } else if (/\.(m?js|cjs)$/.test(entry.name) && !/\.test\./.test(entry.name)) {
        files.push(next);
      }
    }
  };
  for (const root of roots) walk(root);
  assert.ok(files.length > 0, "必须扫到源码文件（扫描非空转）");

  let insertHits = 0;
  for (const rel of files) {
    const source = fs.readFileSync(path.join(REPO, rel), "utf8");
    if (!/share_events/i.test(source)) continue;
    if (/INSERT\s+INTO\s+share_events/i.test(source)) insertHits += 1;
    const offenders = source
      .split("\n")
      .map((line, i) => ({ line, no: i + 1 }))
      .filter(({ line }) => /share_events/i.test(line) && /\b(UPDATE|DELETE)\b/i.test(line));
    assert.deepEqual(
      offenders,
      [],
      `${rel} 不得对 share_events 写 UPDATE/DELETE：${offenders
        .map((o) => `${o.no}: ${o.line.trim()}`)
        .join(" | ")}`,
    );
  }
  assert.ok(insertHits >= 1, "必须有 INSERT 正例（否则扫描是空转）");
});

test("S-ms-share-audit A1 created→viewed→revoked 按时间回放、互不覆盖、只增不改", () => {
  const pageId = seedPage({ id: `pg-audit-a1-${++pageSeq}`, body: "审计回放正文" });
  const pkg = share.createSharePackage(
    { pageId, sharedBy: "audit-owner@example.com" },
    { db: handle(), now: clock("2026-12-31T07:00:00.000Z") },
  );
  const viewedAt = "2026-12-31T07:01:00.000Z";
  const revokedAt = "2026-12-31T07:02:00.000Z";
  share.recordShareView(pkg.id, { recipient: "viewer@example.com", at: viewedAt }, { db: handle() });
  share.revokeSharePackage(pkg.id, { by: "owner@example.com", at: revokedAt }, { db: handle() });

  const trace = share.shareTrace(pkg.id, { db: handle() });
  assert.deepEqual(
    trace.map((e) => e.type),
    ["created", "viewed", "revoked"],
    "三类事件互不覆盖",
  );
  assert.deepEqual(
    trace.map((e) => e.seq),
    [1, 2, 3],
    "按序追加，无覆盖重排",
  );
  assert.equal(new Set(trace.map((e) => e.event_id)).size, 3, "三条事件各有独立 id");
  assert.equal(trace[0].at, pkg.created_at);
  assert.equal(trace[1].at, viewedAt);
  assert.equal(trace[2].at, revokedAt);
  assert.ok(
    trace.every((e, i) => i === 0 || Date.parse(trace[i - 1].at) <= Date.parse(e.at)),
    "事件时间单调不减，可回放",
  );
  const verdict = share.shareCompletionVerdict(trace, {
    expected: ["created", "viewed", "revoked"],
  });
  assert.equal(verdict.ok, true, `事件齐全时声明成立：${verdict.reason}`);

  // 撤回后再次读包（410）不重写、不追加覆盖这三次事件
  assert.throws(
    () => share.getSharePackage(pkg.id, { db: handle() }),
    (err) => err.status === 410,
    "撤回后读包必须 410",
  );
  assert.deepEqual(
    share.shareTrace(pkg.id, { db: handle() }).map((e) => [e.seq, e.type, e.at, e.event_id]),
    trace.map((e) => [e.seq, e.type, e.at, e.event_id]),
    "回放与访问只读：既有事件原样保留",
  );
});

test("S-ms-share-audit A2 审计记录缺失时任何「该分享已完成」的声明判红", () => {
  const pageId = seedPage({ id: `pg-audit-a2-${++pageSeq}`, body: "审计缺失正文" });
  const pkg = share.createSharePackage(
    { pageId, sharedBy: "audit-owner@example.com" },
    { db: handle(), now: clock("2026-12-31T07:10:00.000Z") },
  );
  share.recordShareView(pkg.id, { recipient: "viewer@example.com" }, { db: handle() });

  // 清空该包的审计记录（只动本单测自己的临时库）
  handle().prepare("DELETE FROM share_events WHERE package_id = ?").run(pkg.id);
  const trace = share.shareTrace(pkg.id, { db: handle() });
  assert.deepEqual(trace, []);

  const verdict = share.shareCompletionVerdict(trace, { expected: ["created", "viewed"] });
  assert.equal(verdict.ok, false, "审计为空时声称分享已完成必须判红");
  assert.match(verdict.reason, /审计记录缺失|shareTrace 为空/);

  // 缺口径同样判红（有记录但缺生命周期事件）
  const partial = share.shareCompletionVerdict([{ type: "created" }], {
    expected: ["created", "viewed"],
  });
  assert.equal(partial.ok, false);
  assert.match(partial.reason, /缺事件.*viewed/);
});

test("A1 入参校验：注入原页 id 与 pageId 不一致被拒，不产出半成品包", () => {
  const before = countPackages();
  assert.throws(
    () =>
      share.createSharePackage(
        {
          pageId: "requested-page-1",
          sharedBy: "alice@example.com",
          page: { id: "other-page-2", body: "正文", source: "doc:x" },
        },
        { db: handle() },
      ),
    (err) =>
      err.code === "SHARE_PACKAGE_PAGE_MISMATCH" &&
      err.message.includes("requested-page-1") &&
      err.message.includes("other-page-2"),
    "pageId 与注入原页 id 不一致必须被拒并点名两者",
  );
  assert.equal(countPackages(), before, "被拒的请求不得落库任何包");
});

test("A1 时间戳兼容：毫秒时间戳（数字 / 13 位文本）归一化为 ISO，期限与生成时间同一语义", () => {
  const pageId = seedPage({ id: `pg-ms-${++pageSeq}`, body: "毫秒时间戳正文" });
  const nowMs = Date.parse("2026-12-31T06:00:00.000Z");
  const expiresMs = Date.parse("2027-01-01T00:00:00.000Z");
  const pkg = share.createSharePackage(
    { pageId, sharedBy: "henry@example.com", expiresAt: String(expiresMs) },
    { db: handle(), now: () => nowMs },
  );
  assert.equal(pkg.generated_at, "2026-12-31T06:00:00.000Z");
  assert.equal(pkg.created_at, "2026-12-31T06:00:00.000Z");
  assert.equal(pkg.expires_at, "2027-01-01T00:00:00.000Z");
});

test("迁移同步：db.js 迁移建表（v163）且 PG 迁移 SQL 同名列存在", () => {
  assert.ok(db.SCHEMA_HEAD >= 163, `SCHEMA_HEAD 应 >= 163，实际 ${db.SCHEMA_HEAD}`);
  const cols = (t) => handle().prepare(`PRAGMA table_info(${t})`).all().map((c) => c.name);
  assert.ok(cols("share_packages").includes("snapshot_body"));
  assert.ok(cols("share_packages").includes("source"));
  assert.ok(cols("share_packages").includes("shared_by"));
  assert.ok(cols("share_packages").includes("created_at"));
  assert.ok(cols("share_events").includes("type"));
  assert.ok(cols("share_receipts").includes("package_id"));
  assert.ok(cols("share_page_marks").includes("external_ok"));

  const pgSql = fs.readFileSync(path.join(REPO, "scripts/tide-pg-migrate.sql"), "utf8");
  for (const t of ["share_packages", "share_receipts", "share_events", "share_page_marks"]) {
    assert.ok(
      new RegExp(`CREATE TABLE IF NOT EXISTS ${t}\\b`).test(pgSql),
      `PG 迁移 SQL 缺表 ${t}`,
    );
  }
});
