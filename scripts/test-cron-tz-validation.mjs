// fix-cron-tz-edit-validation — 时区校验必须在**每个写面**上成立。
//
// 缺陷原型(线上 2026-11-14 实见):`job_1793545719158_u4ar00` 的 `tz` 是 `"Shanghai"`
// (不是 IANA 名),而 `CronDate`/`Intl` 对同一值同样抛错 ⇒ 引擎解析不出排期,任务静默停摆 7 天,
// 而 `status` 仍停在 `scheduled`、`paused: false`。根因是 `updateJob` 只在**同一次请求也带
// cron** 时才校 tz,而 `cron.tasks.update` 允许只传 tz。
//
// 本文件守的就是那条绕过路径 —— 第 ③ 条用例是本缺陷的回归守卫:
// 把 cron.js 里 updateJob 的 `validateTimezone(tz)` 撤掉,它必须转红。
import assert from "node:assert/strict";
import { test } from "node:test";
import path from "node:path";
import os from "node:os";
import fs from "node:fs";
import schedule from "node-schedule";

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "cron-tz-"));
process.env.CRON_STORAGE_PATH = tmpRoot;
process.env.DB_PATH = path.join(tmpRoot, "app.db");

// 必须**在设好 env 之后**动态导入：`JOBS_FILE` 在 task-engine 模块求值时就由
// CRON_STORAGE_PATH 定死，静态 import 会被提升到前面，于是 store 落成 CWD 下的
// `cron-store/jobs.json` —— 测试写进仓库工作树、还与其它用例共用同一份 store。
const engine = await import("../task-engine.js");
const cron = await import("../cron.js");

test.after(async () => {
  await new Promise((resolve) => schedule.gracefulShutdown(resolve));
  fs.rmSync(tmpRoot, { recursive: true, force: true });
});

async function boot() {
  await cron.initCron({
    broadcast: () => {},
    runJobTurn: async () => ({ ok: true }),
    isBusy: () => false,
  });
}

const BAD = "Shanghai"; // 真实存在但**不是** IANA 名;IANA 名是 Asia/Shanghai
const GOOD = "Asia/Shanghai";

test("① create with a resolvable timezone stores it", async () => {
  await boot();
  const job = await cron.addJob({ prompt: "tz-ok", cron: "0 9 * * *", tz: GOOD });
  assert.equal(job.tz, GOOD);
});

test("② create with an unresolvable timezone is rejected, and the error names the timezone", async () => {
  await boot();
  await assert.rejects(
    () => cron.addJob({ prompt: "tz-bad", cron: "0 9 * * *", tz: BAD }),
    (err) => {
      // 关键:表达式是对的(`0 9 * * *`),错的是时区 ⇒ 文案不许指向 cron 表达式。
      assert.match(err.message, /timezone|Asia\/Shanghai/i, `error should name the timezone, got: ${err.message}`);
      assert.doesNotMatch(err.message, /invalid cron expression/i, `must not blame the expression: ${err.message}`);
      return true;
    },
  );
});

test("③ REGRESSION: editing ONLY the timezone is validated too (the live defect's path)", async () => {
  await boot();
  const job = await cron.addJob({ prompt: "tz-edit", cron: "0 9 * * *", tz: GOOD });
  // 这正是 `cron.tasks.update` 只带 tz 时发出的形状:没有 cron。
  await assert.rejects(
    () => cron.updateJob(job.id, { tz: BAD }),
    /timezone|Asia\/Shanghai/i,
    "a timezone-only edit must be rejected",
  );
  // 而且被拒之后**盘上原值不变** —— 校验必须发生在落盘之前。
  const after = engine.getRecord(job.id);
  assert.equal(after.tz, GOOD, "a rejected edit must not change the stored timezone");
  assert.equal(after.cron, "0 9 * * *", "the expression must be untouched");
});

test("④ a valid timezone-only edit applies and leaves the expression alone", async () => {
  await boot();
  const job = await cron.addJob({ prompt: "tz-move", cron: "30 7 * * *", tz: "UTC" });
  const updated = await cron.updateJob(job.id, { tz: GOOD });
  assert.equal(updated.tz, GOOD);
  assert.equal(updated.cron, "30 7 * * *", "editing the timezone must not rewrite the schedule");
});

test("⑤ a legitimate expression with a bad timezone reports the timezone, not the expression", async () => {
  await boot();
  await assert.rejects(
    () => cron.addJob({ prompt: "tz-when", when: new Date(Date.now() + 3_600_000).toISOString(), tz: BAD }),
    /timezone|Asia\/Shanghai/i,
    "a non-cron form must validate the timezone as well",
  );
});

test("⑥ existing records carrying a bad timezone stay readable (no rewriting, no read-path break)", async () => {
  // 6.1 的读面契约（server/facet-work-cell.js shape()/legacyRowFor()）：**binding 是声明面**,
  // 排期形态（cron/tz/…）以 host binding 为准,内核 cadence 只是没有 binding 时的 fallback。
  // 存量坏值在生产上是这样进来的:旧 jobs.json 记录经 importJobs → declareRecord,bad tz 同时
  // 写进内核记录与 binding（cadence 因解析失败被丢弃,binding 保留原值并带 armError,任务仍可读、
  // 可被一次 tz 编辑原地治好）。原夹具只改 engine 的内存记录、不同步 binding——那是生产上不存在
  // 的半写状态（写面 updateRecord 总是同时更新 binding）,读面于是给出 binding 的合法值
  // Asia/Shanghai,测的就不再是「存量坏值可读」。这里按真实迁移路径落一条坏 tz 的存量记录。
  // 旧 jobs.json 的位置由 cron.js workRoutePaths() 决定:CRON_STORAGE_PATH 是 cron-store 的
  // override,storeDir() 对 override 直接 path.resolve ⇒ 文件就在临时根下。
  const legacyFile = path.join(tmpRoot, "jobs.json");
  const legacyId = "job_legacy_bad_tz";
  fs.writeFileSync(legacyFile, JSON.stringify([{
    id: legacyId,
    prompt: "tz-legacy",
    trigger: "schedule",
    type: "recurring",
    cron: "0 9 * * *",
    tz: BAD,
    status: "scheduled",
    paused: false,
    createdAt: new Date(Date.now() - 86_400_000).toISOString(),
  }]));
  await boot();
  const list = await cron.listJobs();
  const found = (list?.jobs ?? list ?? []).find((j) => j.id === legacyId);
  assert.ok(found, "the legacy record must still be listed");
  assert.equal(found.tz, BAD, "validation must not rewrite existing values on read");
  assert.equal(found.cron, "0 9 * * *", "the legacy expression must read back unchanged");
  // 读不重写:再读一次仍是原值,binding（声明面）与 host 记录都没被读路径归一化。
  const again = await cron.getJob(legacyId);
  assert.ok(again, "the legacy record must stay readable through getJob");
  assert.equal(again.tz, BAD, "a second read must agree — the value is not normalized on read");
  assert.equal(again.binding?.tz, BAD, "the declared binding must keep the legacy value; reads must not write");
  assert.equal(engine.getRecord(legacyId).tz, BAD, "the host record must keep the legacy value; reads must not write");
});
