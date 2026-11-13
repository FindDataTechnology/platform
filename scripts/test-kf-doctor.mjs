#!/usr/bin/env node
// ── kf 就绪诊断：三态必须分开 ───────────────────────────────────────────────
//
// 最贵的失败不是"没报错"，而是**报错报到了错的地方**：
// 把「接口权限没开」说成「配置没填对」，运维会去反复改 corpid；
// 把「这 3 天没人来问」说成「故障」，会去重启一个根本没坏的进程。
//
//   node --test scripts/test-kf-doctor.mjs

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { DatabaseSync } from "node:sqlite";

const store = await import("../server/archive/kf/store.js");
const { runKfDoctor, kfDoctorLine, UNVERIFIED_LIMITS, VERIFIED_LIMITS } = await import(
  "../server/archive/kf/doctor.js"
);

const NOW = 1_700_000_000_000;

function freshDb(withMessage = false) {
  const db = new DatabaseSync(":memory:");
  store.ensureKfSchema(db);
  if (withMessage) {
    store.upsertKfConversation(db, { conversationId: "kf1|u1", openKfId: "kf1", externalUserId: "u1" });
    store.insertKfMessage(db, {
      id: "kf1|u1:m1",
      conversationId: "kf1|u1",
      msgId: "m1",
      sentAt: NOW - 60_000,
      origin: "peer",
      msgType: "text",
      text: "在吗",
      ingestedAt: NOW,
    });
    store.refreshKfConversationStats(db, "kf1|u1");
    store.writeKfCursor(db, { cursor: "c1", lastCheckedAt: NOW, lastMessageAt: NOW - 60_000, lastSuccessAt: NOW - 60_000 });
  }
  return db;
}

const CONFIG = { corpId: "ww-corp", secret: "S".repeat(40), openKfId: "kf1" };

test("配置缺失：只要求 corpid 与 secret（open_kfid 可选）", async () => {
  const db = freshDb();
  const out = await runKfDoctor({ db, config: {}, now: NOW });
  assert.equal(out.verdict, "unconfigured");
  assert.equal(out.ok, false);
  assert.ok(out.blockers[0].includes("corpid"));
  assert.ok(out.blockers[0].includes("secret"));
  assert.ok(!out.blockers[0].includes("open_kfid"), "open_kfid 不该出现在必填清单里");
  assert.equal(out.checks.configured, false);
});

test("不给 open_kfid 也能就绪：不填即拉取全部客服账号", async () => {
  const db = freshDb(true);
  const client = {
    async getToken() {},
    async listAccounts() {
      return [
        { open_kfid: "kf1", name: "寻数科技客服" },
        { open_kfid: "kf2", name: "售后客服" },
      ];
    },
  };
  const out = await runKfDoctor({
    db,
    client,
    config: { corpId: "ww-corp", secret: "S".repeat(40) },
    now: NOW,
  });
  assert.equal(out.verdict, "ready");
  assert.equal(out.checks.kfidKnown, null, "没指定就不做这项判定");
  assert.equal(out.checks.accounts.length, 2, "但要把现有账号列出来");
  assert.equal(out.blockers.length, 0);
});

test("取票失败：api_unavailable，且指向凭据配对而不是「没开接口」", async () => {
  const db = freshDb();
  const client = {
    async getToken() {
      const err = new Error("gettoken 失败：errcode=40001");
      err.name = "KfConfigError";
      err.errcode = 40001;
      throw err;
    },
    async listAccounts() {
      throw new Error("不该走到这里");
    },
  };
  const out = await runKfDoctor({ db, client, config: CONFIG, now: NOW });
  assert.equal(out.verdict, "api_unavailable");
  assert.equal(out.checks.token, false);
  assert.ok(out.blockers[0].includes("corpid/secret"), out.blockers[0]);
});

test("取票成功但出口 IP 不在白名单：点名该 IP，不指向凭据", async () => {
  const db = freshDb();
  const client = {
    async getToken() {},
    async listAccounts() {
      // 真机 errmsg 原样搬来（2026-11-12，60020）
      const err = new Error(
        "account_list 失败：errcode=60020 not allow to access from your ip, from ip: 103.236.97.121",
      );
      err.name = "KfIpNotTrustedError";
      err.errcode = 60020;
      err.ip = "103.236.97.121";
      throw err;
    },
  };
  const out = await runKfDoctor({ db, client, config: CONFIG, now: NOW });
  assert.equal(out.verdict, "api_unavailable");
  assert.equal(out.checks.api, false);
  assert.equal(out.checks.ipTrusted, false);
  const joined = out.blockers.join(" | ");
  assert.ok(joined.includes("103.236.97.121"), `要点名出口 IP：${joined}`);
  assert.ok(joined.includes("企业可信IP"), `要指向可信 IP 设置：${joined}`);
  assert.ok(!joined.includes("corpid/secret"), "不能把 IP 问题说成凭据问题");
});

test("取票成功但 kf 接口不可用：api_unavailable，且指向「可调用接口的应用」", async () => {
  const db = freshDb();
  const client = {
    async getToken() {},
    async listAccounts() {
      const err = new Error("account_list 失败：errcode=48002");
      err.errcode = 48002;
      throw err;
    },
  };
  const out = await runKfDoctor({ db, client, config: CONFIG, now: NOW });
  assert.equal(out.verdict, "api_unavailable");
  assert.equal(out.checks.api, false);
  assert.ok(out.blockers.some((b) => b.includes("可调用接口的应用")), JSON.stringify(out.blockers));
});

test("open_kfid 不在账号列表：单独点名，不混进权限问题", async () => {
  const db = freshDb();
  const client = {
    async getToken() {},
    async listAccounts() {
      return [{ open_kfid: "kf-other", name: "另一个客服号" }];
    },
  };
  const out = await runKfDoctor({ db, client, config: CONFIG, now: NOW });
  assert.equal(out.verdict, "api_unavailable");
  assert.equal(out.checks.kfidKnown, false);
  assert.ok(out.blockers[0].includes("kf1"), out.blockers[0]);
  assert.ok(out.blockers[0].includes("可见范围"), out.blockers[0]);
});

test("全通且有数据：ready", async () => {
  const db = freshDb(true);
  const client = {
    async getToken() {},
    async listAccounts() {
      return [{ open_kfid: "kf1", name: "寻数科技客服" }];
    },
  };
  const out = await runKfDoctor({ db, client, config: CONFIG, now: NOW });
  assert.equal(out.verdict, "ready");
  assert.equal(out.ok, true);
  assert.equal(out.blockers.length, 0);
  assert.equal(out.checks.data, true);
  assert.equal(out.lag.level, "ok");
});

test("全通但零数据：ready_empty，ok 为真（不是故障）", async () => {
  const db = freshDb();
  const client = {
    async getToken() {},
    async listAccounts() {
      return [{ open_kfid: "kf1", name: "寻数科技客服" }];
    },
  };
  const out = await runKfDoctor({ db, client, config: CONFIG, now: NOW });
  assert.equal(out.verdict, "ready_empty");
  assert.equal(out.ok, true, "没人来问不等于通道坏了");
  assert.equal(out.checks.data, false);
});

test("无 client 时只能说「配置齐了」，不得宣称接口通", async () => {
  const db = freshDb();
  const out = await runKfDoctor({ db, config: CONFIG, now: NOW });
  assert.equal(out.checks.token, null);
  assert.equal(out.checks.api, null);
  assert.equal(out.verdict, "ready_empty");
});

test("容量口径：未认证 100/10，认证后 2000/5000", async () => {
  const db = freshDb();
  const unverified = await runKfDoctor({ db, config: CONFIG, now: NOW });
  assert.equal(unverified.limits.customers, UNVERIFIED_LIMITS.customers);
  assert.equal(unverified.limits.accounts, UNVERIFIED_LIMITS.accounts);
  assert.ok(unverified.limits.note.includes("未认证"));

  const verified = await runKfDoctor({ db, config: CONFIG, corpVerified: true, now: NOW });
  assert.equal(verified.limits.customers, VERIFIED_LIMITS.customers);
  assert.equal(verified.limits.accounts, VERIFIED_LIMITS.accounts);
  assert.ok(verified.limits.note.includes("已认证"));
});

test("滞后超过 3 天时把丢失原因写进 blockers", async () => {
  const db = freshDb();
  store.writeKfCursor(db, {
    cursor: "c1",
    lastCheckedAt: NOW,
    lastMessageAt: NOW - 6 * 86_400_000,
    lastSuccessAt: NOW - 6 * 86_400_000,
  });
  const out = await runKfDoctor({ db, config: CONFIG, now: NOW });
  assert.equal(out.lag.level, "lost");
  assert.ok(out.blockers.some((b) => b.includes("不可补偿")), JSON.stringify(out.blockers));
});

test("诊断行是一句话，含结论/量/上限", () => {
  const line = kfDoctorLine({
    verdict: "ready_empty",
    coverage: { messages: { total: 0 }, conversations: { total: 0 } },
    lag: { level: "ok" },
    blockers: [],
    limits: { customers: 100, accounts: 10 },
  });
  assert.ok(line.startsWith("kf:ready_empty"));
  assert.ok(line.includes("消息 0 条"));
  assert.ok(line.includes("客户 100"));
});

test("覆盖报告随诊断返回，且不宣称全量", async () => {
  const db = freshDb(true);
  const out = await runKfDoctor({ db, config: CONFIG, now: NOW });
  assert.equal(out.coverage.claimsFullCoverage, false);
  assert.equal(out.coverage.messages.total, 1);
  assert.equal(out.coverage.conversations.total, 1);
});

test("CLI 能起来：未配置时给出 unconfigured 并以非零退出", () => {
  // 单测覆盖不到"入口文件根本加载不了"这一类问题（缺顶层 await、路径写错）。
  const dir = mkdtempSync(path.join(tmpdir(), "kf-cli-"));
  try {
    const cli = path.resolve(import.meta.dirname, "..", "server", "archive", "kf", "cli.mjs");
    let stdout = "";
    let status = 0;
    try {
      stdout = execFileSync(process.execPath, [cli, "doctor"], {
        env: { ...process.env, KF_DB: path.join(dir, "kf.db"), KF_CORPID: "", KF_SECRET: "", KF_OPEN_KFID: "" },
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
      });
    } catch (err) {
      status = err.status;
      stdout = String(err.stdout || "");
    }
    assert.equal(status, 1, "未配置应以 1 退出");
    const out = JSON.parse(stdout);
    assert.equal(out.verdict, "unconfigured");
    assert.equal(out.coverage.claimsFullCoverage, false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
