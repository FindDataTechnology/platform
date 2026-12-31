// expose-capability — 把跨机对外入口的目录/鉴权/边缘/路由装成一个能力对象，
// 由 facet/index.js 在启动时创建并挂载（mountEdge 在 express.json 之前，
// registerRoutes 在 json 解析之后，attachUpgrade 在 http.Server 建好之后）。
import path from "node:path";
import { createExposeCatalog } from "../lib/expose-catalog.js";
import { loadOrCreateSigningKey } from "../lib/expose-grants.js";
import { resolveAuthConfig, createAuthProvider } from "../lib/auth-provider.js";
import { createExposeEdge, attachExposeUpgrade } from "../lib/expose-edge.js";
import { normalizeHubBaseUrl } from "../lib/expose-ability-projection.js";
import { registerExposeRoutes } from "./expose-routes.js";

export function createExposeCapability({ dataRoot, env = process.env, now, log = console, authConfig } = {}) {
  if (!dataRoot) throw new Error("createExposeCapability 需要 dataRoot");
  const dir = path.join(dataRoot, "expose");
  const store = createExposeCatalog({ file: path.join(dir, "catalog.json"), now });
  const signingKey = loadOrCreateSigningKey(path.join(dir, "signing-key.json"));
  const config = authConfig || resolveAuthConfig(env);
  const auth = createAuthProvider({ config, dataDir: path.join(dataRoot, "auth"), env, now, log });
  const publicDomain = String(env.FACET_EXPOSE_DOMAIN || "apps.localhost").trim().toLowerCase();
  const publicScheme = String(env.FACET_EXPOSE_SCHEME || "https").trim();
  const hubBaseUrl = normalizeHubBaseUrl(env.FACET_EXPOSE_HUB_URL || "");
  const edge = createExposeEdge({
    store,
    signingKey,
    authProvider: auth,
    publicDomain,
    now,
    log,
    ...(Number(env.FACET_EXPOSE_MAX_BODY_BYTES) > 0 ? { maxBodyBytes: Number(env.FACET_EXPOSE_MAX_BODY_BYTES) } : {}),
    ...(Number(env.FACET_EXPOSE_RATE_PER_MIN) > 0 ? { rateLimitPerMin: Number(env.FACET_EXPOSE_RATE_PER_MIN) } : {}),
  });
  const self = {
    store,
    auth,
    edge,
    signingKey,
    publicDomain,
    publicScheme,
    hubBaseUrl,
    dataDir: dir,
    /** 挂在 express.json 之前：对外域名的请求按 Host 分流到这里，body 由数据面自己流式读。 */
    mountEdge(app) {
      app.use(edge.middleware());
    },
    /** 挂在 express.json 之后：/api/expose/* 管理 API 与 /api/expose/auth/* 登录入口。 */
    registerRoutes(app) {
      registerExposeRoutes(app, self);
    },
    /** 挂在 http.Server 上：/agent 的 WebSocket upgrade（node agent 出站连接）。 */
    attachUpgrade(server) {
      return attachExposeUpgrade(server, { edge, store });
    },
  };
  return self;
}
