# base-runtime：执行平面的最小底座（execution-plane-decoupling P0 / §2）。
#
# 这里只允许出现「所有 harness 都需要」的东西：node 运行时、证书、git、几个探针工具。
# 任何 harness SDK / 浏览器 / OCR / ASR 都不许进这个镜像 —— 它们各自有独立目标，
# 由 docker/image-budgets.json 的 forbidPaths 在 CI 里把守。
#
# 它同时是 worker 镜像的底座：worker = base-runtime + 恰好一个 harness 的运行时。
ARG NODE_IMAGE=mirror.gcr.io/library/node:25-bookworm-slim
FROM ${NODE_IMAGE}

SHELL ["/bin/bash", "-o", "pipefail", "-c"]

# Debian 源：默认官方源。这个 Dockerfile 的构建面是 GitHub runner（US），实测走
# mirrors.aliyun.com 慢到 12 分钟以上；国内构建机可 --build-arg APT_MIRROR=mirrors.aliyun.com 覆盖。
ARG APT_MIRROR=deb.debian.org
RUN if [ "${APT_MIRROR}" != "deb.debian.org" ]; then \
      sed -i "s|deb.debian.org|${APT_MIRROR}|g" /etc/apt/sources.list.d/debian.sources; \
    fi \
    && apt-get update \
    && apt-get install -y --no-install-recommends \
         ca-certificates curl git procps ripgrep tini \
    && rm -rf /var/lib/apt/lists/* \
    && mkdir -p /app /data /opt \
    && chown -R node:node /app /data

ENV NODE_ENV=production \
    NPM_CONFIG_FUND=false \
    NPM_CONFIG_AUDIT=false \
    NPM_CONFIG_UPDATE_NOTIFIER=false

WORKDIR /app
USER node
# 执行面镜像不声明平台端口：端口由调度层（P2）与被挂载的 harness 决定。
ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["node", "--version"]
