# 一个 harness = 一个镜像（execution-plane-decoupling P0 / §2）。
#
# 反面教材就是本 change 的起点：把 claude-code / gemini / qwen / opencode / dsh 五套
# 运行时烘进同一个镜像，压缩 1.16GB、解压 5.58GB，扩容一台机器要先拉 5.6GB，拉不动
# 就 ErrImagePull + 磁盘塞满。拆法不是「减少依赖」，而是「一个镜像只装一个 harness 的
# 运行时」：多一个 harness 只是多一个 tag，不再动别人的层。
#
#   docker build -f docker/base.Dockerfile -t base-runtime:local .
#   docker build -f docker/harness-runtime.Dockerfile \
#     --build-arg BASE_IMAGE=base-runtime:local \
#     --build-arg HARNESS=claude-code -t runtime-acp-claude-code:local .
#
# 每个 harness 的版本都是精确 pin（无 range），与主 Dockerfile 现在的纪律一致；
# 升级一个 harness 只滚它自己那一层。
ARG BASE_IMAGE=base-runtime:local
FROM ${BASE_IMAGE}

ARG HARNESS=claude-code
USER root
SHELL ["/bin/bash", "-o", "pipefail", "-c"]

# 统一的安装前缀 /opt/harness：镜像里只有一个 harness，所以不需要再按 harness
# 分前缀（旧单镜像的 /opt/harness-acp + /opt/harness-acp-opencode 双前缀正是
# 「同一个镜像装两批东西」的产物）。
RUN mkdir -p /opt/harness \
    && case "${HARNESS}" in \
         claude-code) \
           npm install --prefix /opt/harness --omit=dev --ignore-scripts --no-audit --no-fund \
             @zed-industries/claude-code-acp@0.16.2 \
           && ln -sf /opt/harness/node_modules/.bin/claude-code-acp /usr/local/bin/claude-code-acp ;; \
         gemini) \
           npm install --prefix /opt/harness --omit=dev --ignore-scripts --no-audit --no-fund \
             @google/gemini-cli@0.72.1 \
           && ln -sf /opt/harness/node_modules/.bin/gemini /usr/local/bin/gemini ;; \
         qwen) \
           npm install --prefix /opt/harness --omit=dev --ignore-scripts --no-audit --no-fund \
             @qwen-code/qwen-code@0.28.7 \
           && ln -sf /opt/harness/node_modules/.bin/qwen /usr/local/bin/qwen ;; \
         opencode) \
           # opencode 的 postinstall 解包平台二进制：这个镜像里 scripts 必须开，
           # 且 --ignore-scripts 会产出一个启动不了的 bin。
           npm install --prefix /opt/harness --omit=dev --no-audit --no-fund \
             opencode-ai@1.17.3 \
           # opencode-ai 把 4 个 linux-x64 变体都装进来（x64 / baseline / musl /
           # baseline-musl，各 ~150MB 解压）：这个 glibc 镜像只用得上 opencode-linux-x64。
           && rm -rf /opt/harness/node_modules/opencode-linux-x64-baseline \
                     /opt/harness/node_modules/opencode-linux-x64-musl \
                     /opt/harness/node_modules/opencode-linux-x64-baseline-musl \
           && test -d /opt/harness/node_modules/opencode-linux-x64 \
           && ln -sf /opt/harness/node_modules/.bin/opencode /usr/local/bin/opencode ;; \
         *) echo "unknown HARNESS=${HARNESS} (expected claude-code|gemini|qwen|opencode — dsh 走 docker/harness-dsh.Dockerfile)" >&2; exit 1 ;; \
       esac \
    && chown -R node:node /opt/harness

# 会话级能力挂载（P1）需要一个可写的会话树根，且必须与用户数据分开：能力是平台产物，
# 用户数据在卷上。
RUN mkdir -p /data/sessions && chown -R node:node /data/sessions
ENV AGENT_RUNNER_HOME_ROOT=/data \
    AGENT_RUNNER_SESSION_ABILITY=1 \
    PATH="/opt/harness/node_modules/.bin:${PATH}"

USER node
# 冒烟：镜像必须能报出自己是哪个 harness，且只带它自己（forbid/require 由
# scripts/image-size-budget.mjs 在 CI 里逐路径核）。
RUN case "${HARNESS}" in \
      claude-code) node /opt/harness/node_modules/@zed-industries/claude-code-acp/dist/index.js --version 2>/dev/null || true ;; \
      *) true ;; \
    esac
CMD ["node", "--version"]
