// voice-tts ability facade v1.0.0
// 契约：文本 + 音色 → 带完整性校验的 mp3（缓存优先、退避重试、切句兜底）
// 唯一实现仍是根目录下的 tts.mjs；直播 brain.mjs 与智语 meet.mjs 统一经本门面消费。
import { fileURLToPath, pathToFileURL } from "node:url";
import path from "node:path";

const HERE = path.dirname(fileURLToPath(import.meta.url));
// 分层仓：唯一实现在 live-stage/server/tts.mjs，按本文件位置（代码树）解析，不跟 LIVE_STAGE_ROOT 漂移。
const impl = await import(pathToFileURL(path.join(path.resolve(HERE, "..", ".."), "server", "tts.mjs")).href);

export const synth = impl.synth;
export const cacheKey = impl.cacheKey;
export const plausible = impl.plausible;
