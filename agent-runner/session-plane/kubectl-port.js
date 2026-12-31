// k8s 端口：supervisor 只认这几个动作，具体用什么客户端由这里决定。
// 现在用 kubectl（本机/运维机上立即能跑），将来换成 in-cluster client-go/REST 时只换这个文件。
//
// 刻意保持「薄」：不做重试编排、不做镜像缓存推断，这些属于调度层，不藏在 IO 适配层里。
import { execFile } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";

const execFileP = promisify(execFile);

export function createKubectlPort({
  context = "cheap",
  kubectl = "kubectl",
  namespace = "fd-prod",
  port = 8891,
  exec = execFileP,
  // 沙箱的 NetworkPolicy 只放 gateway 进来的 8891：运维机直连 endpoint 会被拦。
  // 真集群上给一个带 facet.io/role=gateway 标签的 Pod 名，HTTP 调用就 kubectl exec 进它里面发。
  httpVia = null,
} = {}) {
  const base = ["--context", context, "-n", namespace];
  const run = async (args, opts = {}) => {
    const { stdout } = await exec(kubectl, [...base, ...args], { maxBuffer: 8 * 1024 * 1024, ...opts });
    return stdout;
  };

  return {
    async apply(spec) {
      // 不用 `apply -f -` + stdin：execFile 的 stdin 是永不关闭的管道，kubectl 会一直等输入
      // （2026-12-31 实测：冒烟卡死 8 分钟）。落临时文件再 apply，语义不变、退出确定。
      const dir = mkdtempSync(path.join(os.tmpdir(), "facet-sandbox-"));
      const file = path.join(dir, "pod.json");
      try {
        writeFileSync(file, JSON.stringify(spec), "utf8");
        await run(["apply", "-f", file]);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
      return { name: spec.metadata?.name };
    },
    async waitReady({ name, timeoutMs = 90_000 }) {
      try {
        await run(["wait", "--for=condition=Ready", `pod/${name}`, `--timeout=${Math.max(1, Math.round(timeoutMs / 1000))}s`]);
      } catch (e) {
        const why = await run(["get", "pod", name, "-o", "jsonpath={.status.phase}:{.status.containerStatuses[0].state.waiting.reason}"]).catch(() => "");
        const ev = await run(["get", "pod", name, "-o", 'jsonpath={.metadata.name}{"\n"}{range .status.conditions[*]}{.type}={.status} {end}']).catch(() => "");
        throw new Error(`pod ${name} 未就绪（${String(why).trim() || e.message}；${String(ev).replace(/\s+/g, " ").trim()}）`);
      }
      return { endpoint: await this.endpointOf({ name }) };
    },
    async endpointOf({ name }) {
      const ip = (await run(["get", "pod", name, "-o", "jsonpath={.status.podIP}"]).catch(() => "")).trim();
      return ip ? `http://${ip}:${port}` : null;
    },
    async delete({ name }) {
      await run(["delete", "pod", name, "--ignore-not-found", "--wait=false"]);
    },
    // 给沙箱里的 session-runner 发 JSON POST（/bind、/unbind）：warm 沙箱能不能被认领，
    // 得由沙箱自己说「我绑上了」才算数，不能只看池账。
    async postJson(endpoint, pathname, payload = {}) {
      const url = `${endpoint}${pathname}`;
      if (httpVia) {
        const script =
          "const [u,b]=process.argv.slice(1);fetch(u,{method:'POST',headers:{'content-type':'application/json'},body:b}).then(async r=>{process.stdout.write(JSON.stringify({status:r.status,body:await r.text()}))}).catch(e=>{process.stdout.write(JSON.stringify({status:0,error:String(e)}))})";
        const out = await run(["exec", httpVia, "--", "node", "-e", script, url, JSON.stringify(payload)]);
        const r = JSON.parse(String(out).trim().split("\n").pop());
        if (r.status === 0) throw new Error(`POST ${pathname} 失败：${r.error}`);
        let body = null;
        try {
          body = JSON.parse(r.body);
        } catch {
          body = r.body;
        }
        return { status: r.status, body };
      }
      const res = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(payload) });
      const text = await res.text();
      let body = null;
      try {
        body = JSON.parse(text);
      } catch {
        body = text;
      }
      return { status: res.status, body };
    },
    // 读沙箱 runner 的 /healthz：warm 命中 / 退回 warm 都要沙箱自己作证（bound 了谁）。
    async getJson(endpoint, pathname = "/healthz") {
      const url = `${endpoint}${pathname}`;
      if (httpVia) {
        const script =
          "const [u]=process.argv.slice(1);fetch(u).then(async r=>{process.stdout.write(JSON.stringify({status:r.status,body:await r.text()}))}).catch(e=>{process.stdout.write(JSON.stringify({status:0,error:String(e)}))})";
        const out = await run(["exec", httpVia, "--", "node", "-e", script, url]);
        const r = JSON.parse(String(out).trim().split("\n").pop());
        if (r.status === 0) throw new Error(`GET ${pathname} 失败：${r.error}`);
        return { status: r.status, body: JSON.parse(r.body) };
      }
      const res = await fetch(url);
      return { status: res.status, body: await res.json() };
    },
    async bind({ endpoint, payload }) {
      if (!endpoint) return { ok: false, status: 0, body: { error: "NO_ENDPOINT" } };
      const r = await this.postJson(endpoint, "/bind", payload);
      return { ok: r.status === 200 && r.body?.ok === true, ...r };
    },
    async unbind({ endpoint, payload }) {
      if (!endpoint) return { ok: false, status: 0, body: { error: "NO_ENDPOINT" } };
      const r = await this.postJson(endpoint, "/unbind", payload);
      return { ok: r.status === 200 && r.body?.ok === true, ...r };
    },
    // 补/摘标签（value=null 表示摘掉这个标签）：warm→已绑定、已绑定→回 warm 都靠它留审计。
    async label({ name, labels }) {
      const args = ["label", "pod", name, "--overwrite"];
      for (const [k, v] of Object.entries(labels)) args.push(v === null ? `${k}-` : `${k}=${v}`);
      await run(args);
    },
    // 容器内日志：沙箱里进程可能早已退出（exec 进不去），日志是唯一稳定的取证口。
    async logs({ name, container = "harness-runner", tail = 20 }) {
      return run(["logs", name, "-c", container, `--tail=${tail}`]).catch(() => "");
    },
    // 验收/排查用：拿到 Pod 所在节点与真实内核指纹，避免「以为走了 gVisor」。
    async describe({ name }) {
      const node = (await run(["get", "pod", name, "-o", "jsonpath={.spec.nodeName}"]).catch(() => "")).trim();
      const kernel = (await run(["exec", name, "-c", "harness-runner", "--", "cat", "/proc/version"]).catch(() => "")).trim();
      return { node, kernel };
    },
  };
}
