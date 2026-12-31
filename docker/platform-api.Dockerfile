# syntax=docker/dockerfile:1
# ── platform-api：runner bundle 极简镜像（execution-plane-decoupling 1.6 / P0.5）──────────
#
# 目标：≤350MB（docker/image-budgets.json 的 platform-api；实测前 enforced:false）。
# 做法：不再用根 package-lock.json（1562 个包：electron/playwright/react/typescript/
# 全部 harness SDK → /app/node_modules 解压 872MB），而是只装 agent-runner/index.js
# 静态 import 闭包的独立锁 agent-runner/package-lock.json（由 scripts/build-runner-bundle.mjs
# 从根锁裁剪，版本与 integrity 与平台锁一致；10 个直接依赖 / 868 个包 / 无 harness 运行时）。
#
# 边界：
#   - 只装 agent-runner + 它 import 的 lib/ 闭包，不含 /opt/dsh、/opt/harness-acp*、
#     /opt/browser-mcp、playwright/chromium、electron、office/PDF 解析器等服务端重依赖；
#   - 源码目录与 agent-runner/index.js 闭包的顶层目录一一对应
#     （scripts/build-runner-bundle.mjs 的 topLevelOutside）；新增跨目录 import 时
#     `node scripts/build-runner-bundle.mjs --check` 会先报缺依赖；
#   - 这是 platform-api 的执行面切分（runner bundle）；完整 server.js 进程（21 个直接依赖、
#     仍含 exceljs/officeparser/pdf-parse）仍由根 Dockerfile 过渡，体积实测待 CI 出片。
ARG BASE_IMAGE=mirror.gcr.io/library/node:25-bookworm-slim
FROM ${BASE_IMAGE}

ENV NODE_ENV=production \
    NPM_CONFIG_FUND=false \
    NPM_CONFIG_AUDIT=false \
    NPM_CONFIG_UPDATE_NOTIFIER=false

WORKDIR /app

# 1) 依赖：只认 runner bundle 的独立 package.json / lock（复制到 /app 根，让
#    /app/lib、/app/server 等目录里的 import 也能沿 Node 解析顺序找到 /app/node_modules）。
#    --ignore-scripts 与根 Dockerfile 同口径（better-sqlite3 等原生包走预编译二进制）。
COPY agent-runner/package.json ./package.json
COPY agent-runner/package-lock.json ./package-lock.json
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund

# 2) 源码：agent-runner/index.js 的静态闭包所在目录（agent-runner + lib 闭包）。
COPY agent-runner/ ./agent-runner/
COPY claude/ ./claude/
COPY lib/ ./lib/
COPY packages/ ./packages/
COPY server/ ./server/
COPY services/ ./services/
COPY scripts/lib/ ./scripts/lib/
COPY *.js ./

RUN mkdir -p /data && chown -R node:node /data
USER node

# 角色端口沿用根 Dockerfile 注释里的 runner 面（8790）；健康检查由部署清单按角色定义。
ENV HOST=0.0.0.0 PORT=8790
EXPOSE 8790
CMD ["node", "agent-runner/index.js"]
