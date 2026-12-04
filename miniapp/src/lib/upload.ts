// Taro.uploadFile + 401 静默重登一次(与 taro-http / file-transfer 同一规则)。
// 小程序的两处上传(聊天附件、智语房间附件)共用这一条,避免各自漂移。

import Taro from "@tarojs/taro";
import { authHeaders, refreshToken } from "./auth";

export interface UploadOptions {
  url: string;
  filePath: string;
  name: string;
}

export interface UploadResult {
  statusCode: number;
  data: string;
}

export async function uploadWithRetry(opts: UploadOptions, retried = false): Promise<UploadResult> {
  const res = await Taro.uploadFile({ ...opts, header: authHeaders() });
  if (res.statusCode === 401 && !retried) {
    if (await refreshToken()) return uploadWithRetry(opts, true);
  }
  return res;
}
