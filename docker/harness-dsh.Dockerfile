# runtime-dsh：dsh 树单独一个镜像（execution-plane-decoupling P0 / §2）。
#
# 为什么 dsh 单独一个文件而不是 harness-runtime.Dockerfile 的一个 case：dsh 的安装
# 需要构建上下文里的 dsh-matrix（lock + prune.mjs + samples），而 ACP harness 只需一个
# npm 包。把两者塞进同一个 Dockerfile 会让「只装一个 ACP harness」的构建也必须拖上
# dsh-matrix 的 COPY —— 那正是单体镜像的思维方式。
#
#   docker build -f docker/base.Dockerfile -t base-runtime:local .
#   docker build -f docker/harness-dsh.Dockerfile \
#     --build-arg BASE_IMAGE=base-runtime:local -t runtime-dsh:local .
ARG BASE_IMAGE=base-runtime:local
FROM ${BASE_IMAGE}

USER root
SHELL ["/bin/bash", "-o", "pipefail", "-c"]

COPY dsh-matrix/package.json dsh-matrix/package-lock.json dsh-matrix/.npmrc dsh-matrix/prune.json dsh-matrix/prune.mjs /tmp/dsh-matrix/
COPY dsh-matrix/samples /tmp/dsh-matrix/samples
COPY dsh-profile-template/package.json dsh-profile-template/pnpm-workspace.yaml dsh-profile-template/cordis.yml dsh-profile-template/cordis.patch.yml /tmp/dsh-profile/
# dsh 树的平台补丁（dsh-mcp-client 未确认关闭后不重连，2026-12-08 线上实证）：旧平台
# 镜像在 builder 里对 /opt/dsh 打过；拆到独立镜像后补丁必须跟 dsh 树一起走（ability-cloud-split 2.3）。
COPY scripts/apply-dsh-patches.mjs /tmp/dsh-patch/scripts/apply-dsh-patches.mjs
COPY patches /tmp/dsh-patch/patches

RUN mkdir -p /opt/dsh /opt/dsh-home/profiles/platform \
    && cp /tmp/dsh-matrix/package.json /tmp/dsh-matrix/package-lock.json /tmp/dsh-matrix/.npmrc /opt/dsh/ \
    && cp -r /tmp/dsh-matrix/samples /opt/dsh/samples \
    && (cd /opt/dsh && NODE_OPTIONS=--max-old-space-size=8192 npm ci) \
    && node /tmp/dsh-matrix/prune.mjs --tree /opt/dsh \
    && node /tmp/dsh-patch/scripts/apply-dsh-patches.mjs --tree /opt/dsh \
    && node /tmp/dsh-patch/scripts/apply-dsh-patches.mjs --tree /opt/dsh --check \
    && cp /tmp/dsh-profile/* /opt/dsh-home/profiles/platform/ \
    && ln -s /opt/dsh/node_modules /opt/dsh-home/profiles/platform/node_modules \
    && rm -rf /tmp/dsh-matrix /tmp/dsh-profile /tmp/dsh-patch \
    && chown -R node:node /opt/dsh /opt/dsh-home

RUN mkdir -p /data/sessions && chown -R node:node /data/sessions
ENV DSH_HOME=/opt/dsh-home \
    DSH_TREE=/opt/dsh \
    AGENT_RUNNER_HOME_ROOT=/data \
    AGENT_RUNNER_SESSION_ABILITY=1 \
    PATH="/opt/dsh/node_modules/.bin:${PATH}"

USER node
CMD ["node", "--version"]
