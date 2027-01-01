// voice-tts ability facade v1.0.0
// 契约：文本 + 音色 → 带完整性校验的 mp3（缓存优先、退避重试、切句兜底）
// 唯一实现仍是根目录下的 tts.mjs；直播 brain.mjs 与智语 meet.mjs 统一经本门面消费。
import { pathToFileURL } from "node:url";
import path from "node:path";

const ROOT = process.env.LIVE_STAGE_ROOT || "D:/live-stage";
const impl = await import(pathToFileURL(path.join(ROOT, "tts.mjs")).href);

export const synth = impl.synth;
export const cacheKey = impl.cacheKey;
export const plausible = impl.plausible;
