// 本地整套 RBAC 运行栈（scripts/rbac-local-stack.mjs）的契约测试：
// 栈里声明的服务必须与 rbac/services/*.json 的「外部且 enforce」清单一一对应，
// 端口不冲突，授权读路径与写动作都来自清单自身（防止清单切档后栈没跟上）。
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { SERVICES, upstreamDefs } from "../scripts/rbac-local-stack.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

test("每个外部 enforce 服务清单都有本地栈入口（不遗漏）", () => {
  const manifests = fs.readdirSync(path.join(ROOT, "rbac/services")).filter((f) => f.endsWith(".json")).map((f) => JSON.parse(fs.readFileSync(path.join(ROOT, "rbac/services", f), "utf8")));
  const configured = new Set(SERVICES.map((s) => s.service));
  for (const m of manifests) {
    if (m.kind === "external" && m.mode === "enforce") assert.ok(configured.has(m.service), `本地栈缺少 enforce 服务 ${m.service} 的启动配置`);
  }
  for (const s of SERVICES) {
    const m = manifests.find((x) => x.service === s.service);
    assert.ok(m, `本地栈声明了未知服务 ${s.service}`);
    assert.equal(m.kind, "external", `${s.service} 不是外部代理服务，不应进本地栈`);
  }
});

test("本地栈代理端口不重复且与 Facet/上游端口错开", () => {
  const ports = SERVICES.map((s) => s.port);
  assert.equal(new Set(ports).size, ports.length);
  assert.ok(ports.every((p) => p >= 3250 && p <= 3267));
  const upstreamPorts = upstreamDefs().map((u) => Number(new URL(u.probe).port));
  assert.ok(upstreamPorts.every((p) => p >= 8200 && p <= 8299), "上游端口应避开 8100-8146 既有试点区间");
});

test("每个服务的授权读路径都是本服务清单里的 GET 动作", () => {
  for (const s of SERVICES) {
    const m = JSON.parse(fs.readFileSync(path.join(ROOT, "rbac/services", `${s.service}.json`), "utf8"));
    const pathname = s.read.split("?")[0];
    const hit = m.actions.some((a) => {
      if (a.method !== "GET") return false;
      const rx = new RegExp("^" + a.path.replace(/\{[^}]+\}/g, "[^/]+").replace(/:[A-Za-z0-9_]+/g, "[^/]+") + "$");
      return rx.test(pathname);
    });
    assert.ok(hit, `${s.service} 的 verify 读路径 ${pathname} 不在清单 GET 动作里`);
  }
});
