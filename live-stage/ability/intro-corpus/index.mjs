// intro-corpus ability facade v1.0.0
// 契约：场景名 + 语料文件 + 问题 → 三段式回答（hook/body/cta）+ 舞台意图 + 版本/配方来源
// 唯一实现是 server/intro.mjs；直播 brain.mjs 与智语 meet.mjs 统一经本门面消费。
import { fileURLToPath, pathToFileURL } from "node:url";
import path from "node:path";

const HERE = path.dirname(fileURLToPath(import.meta.url));
// 分层布局：本文件在 live-stage/ability/intro-corpus/，唯一实现在 live-stage/server/intro.mjs。
// 按本文件位置（代码树）解析，不跟 LIVE_STAGE_ROOT（运行态根，可指向临时目录）漂移。
const CODE_ROOT = path.resolve(HERE, "..", "..");
const impl = await import(pathToFileURL(path.join(CODE_ROOT, "server", "intro.mjs")).href);

export const answer = impl.answer;
export const answerAsync = impl.answerAsync;
export const activeCorpus = impl.activeCorpus;
export const load = impl.load;
export const registerFollowup = impl.registerFollowup;
export const loadOverlay = impl.loadOverlay;
export const composeById = impl.composeById;
export const catalog = impl.catalog;
