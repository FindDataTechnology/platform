# tool-browser：浏览器能力做成独立 sidecar，不再烘进 worker 基础镜像
# （execution-plane-decoupling P0 / §2）。
#
# 关键差异只有一行，但省下 ~270MB：`playwright install chromium --no-shell`。
# 旧镜像里同时存在 chromium-1243（402MB）与 chromium_headless_shell-1243（267MB），
# 而 headless 用例用 `--headless=new` 走的是同一份 chromium。删 shell 不让能力变弱，
# 只是不再装第二个浏览器。
ARG BASE_IMAGE=node:25-bookworm-slim
FROM ${BASE_IMAGE}

USER root
SHELL ["/bin/bash", "-o", "pipefail", "-c"]

ENV PLAYWRIGHT_BROWSERS_PATH=/opt/browser-mcp/ms-playwright \
    BROWSER_MCP_CLI=/opt/browser-mcp/node_modules/@playwright/mcp/cli.js \
    BROWSER_RUNTIME_PATH=/opt/browser-mcp/ms-playwright

RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates curl procps tini fonts-liberation \
    && rm -rf /var/lib/apt/lists/*

RUN mkdir -p /opt/browser-mcp \
    && npm install --prefix /opt/browser-mcp --omit=dev --ignore-scripts --no-audit --no-fund \
         @playwright/mcp@0.0.80 \
    && /opt/browser-mcp/node_modules/.bin/playwright install --with-deps --no-shell chromium \
    && rm -rf /root/.cache/ms-playwright /var/lib/apt/lists/* \
    && chown -R node:node /opt/browser-mcp

# 单份浏览器：显式核对，缺了就是构建红，不是运行时才发现。
RUN test -d /opt/browser-mcp/ms-playwright \
    && test -z "$(ls /opt/browser-mcp/ms-playwright | grep headless_shell || true)" \
    && echo "browser: single chromium, no headless_shell"

USER node
ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["node", "/opt/browser-mcp/node_modules/@playwright/mcp/cli.js", "--help"]
