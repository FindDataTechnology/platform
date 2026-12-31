// intro-corpus ability facade v1.0.0
// 契约：场景名 + 语料文件 + 问题 → 三段式回答（hook/body/cta）+ 舞台意图 + 版本/配方来源
// 唯一实现仍是根目录下的 intro.mjs；直播 brain.mjs 与智语 meet.mjs 统一经本门面消费。
import { pathToFileURL } from "node:url";
import path from "node:path";

const ROOT = process.env.LIVE_STAGE_ROOT || "D:/live-stage";
const impl = await import(pathToFileURL(path.join(ROOT, "intro.mjs")).href);

export const answer = impl.answer;
export const activeCorpus = impl.activeCorpus;
export const load = impl.load;
export const registerFollowup = impl.registerFollowup;
export const loadOverlay = impl.loadOverlay;
export const composeById = impl.composeById;
export const catalog = impl.catalog;
