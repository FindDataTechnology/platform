// expose-model.ts — 对外入口控制台（#/expose）的纯数据/表单模型。
// 不依赖 React/DOM，可直接被 `node --test` 导入；界面只负责渲染与调用。

export type ExposeMode = "private" | "granted" | "public-anonymous";

export interface ServiceFormValues {
  machineId: string;
  name: string;
  slug: string;
  upstream: string;
  mode: ExposeMode;
  paths: string;
  ability: string;
  ttlSec: string;
}

export interface GrantLite {
  scope?: string[] | string | null;
  expiresAt?: number | null;
  revokedAt?: number | null;
}

/** 逗号/空白分隔的路径前缀输入 → 去重数组（是否以 / 开头交给服务端校验并回显错误）。 */
export function parsePathList(raw: string): string[] {
  const out: string[] = [];
  for (const part of String(raw ?? "").split(/[,，\s]+/)) {
    const p = part.trim();
    if (p && !out.includes(p)) out.push(p);
  }
  return out;
}

/** 服务登记表单 → POST /api/expose/services 的请求体（空字段不发送，避免覆盖默认值）。 */
export function buildServicePayload(form: ServiceFormValues): Record<string, unknown> {
  const body: Record<string, unknown> = {
    machineId: String(form.machineId ?? "").trim(),
    name: String(form.name ?? "").trim(),
    slug: String(form.slug ?? "").trim(),
    upstream: String(form.upstream ?? "").trim(),
    mode: form.mode,
  };
  const paths = parsePathList(form.paths);
  if (paths.length) body.pathPrefixes = paths.join(",");
  const ability = String(form.ability ?? "").trim();
  if (ability) body.ability = ability;
  const ttl = Number(String(form.ttlSec ?? "").trim());
  if (String(form.ttlSec ?? "").trim() !== "" && Number.isInteger(ttl) && ttl > 0) body.ttlSec = ttl;
  return body;
}

/** 枢纽基址只保留 scheme://host[:port][/prefix]，去掉尾部斜杠。 */
export function normalizeHubBase(raw: string): string {
  return String(raw ?? "").trim().replace(/\/+$/, "");
}

/** 目标机接入命令：把一次性 nodeToken 交给 operator 在目标机执行（密钥不落日志/文件）。 */
export function nodeInstallCommand(input: { machineId: string; nodeToken: string; hub: string }): string {
  return `facet expose node install --machine ${input.machineId} --token ${input.nodeToken} --hub ${normalizeHubBase(input.hub)}`;
}

/** 枢纽直连地址：kind=x（机器凭据调用面）/ b（人用浏览器访问面）。 */
export function hubDirectUrl(hubBase: string, kind: "x" | "b", slug: string, path: string): string {
  const hub = normalizeHubBase(hubBase);
  const s = String(slug ?? "").trim();
  if (!hub || !s) return "";
  let p = String(path ?? "").trim();
  if (p && !p.startsWith("/")) p = `/${p}`;
  if (p === "/") p = "";
  return `${hub}/api/expose/${kind}/${s}${p}`;
}

/** grant 的首个 scope（路由签发 hubGrantUrl 时同样取第一个非根前缀，否则 /）。 */
export function firstGrantScope(scope: GrantLite["scope"]): string {
  const list = Array.isArray(scope) ? scope : typeof scope === "string" ? scope.split(",") : [];
  const first = list.map((s) => String(s ?? "").trim()).find(Boolean);
  return first && first !== "/" ? first : "/";
}

/** grant 是否仍然生效：未撤销且未过期。 */
export function grantIsActive(g: GrantLite, nowMs: number): boolean {
  return !g.revokedAt && Number(g.expiresAt ?? 0) > nowMs;
}
