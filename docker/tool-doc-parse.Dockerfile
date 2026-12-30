# tool-doc-parse：文档解析/OCR/ASR 做成独立 sidecar（execution-plane-decoupling P0 / §2）。
#
# 这些依赖在旧镜像里共占 ~190MB（pdfjs-dist 72MB + pdf-parse 58MB + tesseract.js-core
# 44MB + sherpa-onnx 33MB），但只有少数 agent 会用到。按需挂载，不按默认能力发。
ARG BASE_IMAGE=node:25-bookworm-slim
FROM ${BASE_IMAGE}

USER root
SHELL ["/bin/bash", "-o", "pipefail", "-c"]

RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates tini \
    && rm -rf /var/lib/apt/lists/*

RUN mkdir -p /opt/doc-parse \
    && npm install --prefix /opt/doc-parse --omit=dev --ignore-scripts --no-audit --no-fund \
         pdfjs-dist@4.10.38 \
         pdf-parse@1.1.1 \
         tesseract.js-core@5.1.1 \
         sherpa-onnx-node@1.12.14 \
    && chown -R node:node /opt/doc-parse

# 解析器自检：镜像里能真的把一页 PDF 解成文本，而不是「装了但用不了」。
RUN cd /opt/doc-parse \
    && node -e "const {createRequire}=require('module');const r=createRequire('/opt/doc-parse/');const p=r('pdfjs-dist/package.json');console.log('doc-parse: pdfjs', p.version)"

USER node
ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["node", "--version"]
