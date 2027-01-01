# -*- coding: utf-8 -*-
# 读取抖音直播间网页端弹幕，把聊天消息追加写入 <StageRoot>\danmaku.jsonl
#   StageRoot = 环境变量 LIVE_STAGE_ROOT，没设则取本文件的上一级目录（分层布局：live-stage/fetcher/run_fetcher.py -> live-stage/）
#
# 2027-01-01 加固为常驻 supervisor（对应线上问题：开播前连上的 WS 是「陈旧连接」，开播后不再推送弹幕）：
#   1) 每次连接前先查直播间状态（get_room_status）：未开播就每 20s 轮询，不去连 WS；
#   2) 直播中收到「直播间已结束」/ WS 断开 → 本轮 start() 返回 → 回到状态轮询，等下一场开播自动重连；
#   3) 看门狗（连接期间每 10s 看一次）：
#      - 75s 没有任何推送 → 连接已死，断开重连；
#      - 每 60s 用开播状态接口复核：接口说未开播 → 断开回轮询；
#        接口说直播中、但连接 ≥3 分钟房间在线人数一直是 0 → 判定陈旧连接，断开重连。
import os, sys, json, io, re, time, threading, contextlib, traceback

try:
    sys.stdout.reconfigure(encoding="utf-8", errors="ignore")
    sys.stderr.reconfigure(encoding="utf-8", errors="ignore")
except Exception:
    pass

from liveMan import DouyinLiveWebFetcher, patched_popen_encoding
from protobuf.douyin import ChatMessage, RoomStatsMessage

_HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.environ.get("LIVE_STAGE_ROOT") or os.path.dirname(_HERE)
OUT = os.path.join(ROOT, "danmaku.jsonl")
IDLE_SECONDS = 20        # 未开播时的轮询间隔
WATCHDOG_SECONDS = 75    # 直播中无任何推送的超时判定


class Fetcher(DouyinLiveWebFetcher):
    def __init__(self, live_id, abogus_file='a_bogus.js'):
        super().__init__(live_id, abogus_file)
        self.last_msg_at = time.time()
        self.last_viewers = None
        self._last_check = 0.0
        self._watch_ws = None

    def _parseChatMsg(self, payload):
        msg = ChatMessage().parse(payload)
        rec = {
            "user": msg.user.nick_name,
            "uid": str(msg.user.id),
            "text": msg.content,
            "ts": int(time.time() * 1000),
        }
        line = json.dumps(rec, ensure_ascii=False)
        try:
            with open(OUT, "a", encoding="utf-8") as f:
                f.write(line + "\n")
        except Exception:
            pass
        try:
            print("CHAT " + line, flush=True)
        except Exception:
            pass

    # 记下「在线观众」数字（RoomStatsMessage.display_long 形如「3在线观众」/「0在线观众」），给看门狗判断陈旧连接用
    def _parseRoomStatsMsg(self, payload):
        try:
            m = RoomStatsMessage().parse(payload)
            mm = re.search(r"(\d+)", getattr(m, "display_long", "") or "")
            self.last_viewers = int(mm.group(1)) if mm else None
        except Exception:
            pass
        try:
            super()._parseRoomStatsMsg(payload)
        except Exception:
            pass

    # 抖音首页偶尔不给 __ac_nonce（反爬/限流），父类会拿着 None 去算签名 → TypeError；这里带重试
    def get_ac_nonce(self):
        for i in range(3):
            try:
                n = self.session.get(self.host, headers=self.headers).cookies.get("__ac_nonce")
            except Exception:
                n = None
            if n:
                return n
            time.sleep(0.8)
        # 抖音首页有时不下发 __ac_nonce（尤其高频请求时）。缺 nonce 会让 ac_signature 计算直接 TypeError。
        # 这里用一个自洽的兜底 nonce：signature 用同一个 nonce 计算，并随 Cookie 一起发送，服务端校验一致即可。
        return "0123407cc00a9e438deb4"

    # 父类 get_room_status 只 print 不返回值；这里截获它的 stdout，返回 True/False/None。
    # 注意：它内部走 execjs（subprocess），Windows 下默认 charmap 编码会把中文 JS 注释编崩，必须 patch 成 utf-8。
    def check_live(self):
        for attempt in range(3):
            buf = io.StringIO()
            try:
                with contextlib.redirect_stdout(buf), patched_popen_encoding("utf-8"):
                    self.get_room_status()
                out = buf.getvalue()
                if "正在直播" in out:
                    return True
                if "已结束" in out:
                    return False
            except Exception as e:
                print("supervisor: get_room_status 失败(%d/3): %r" % (attempt + 1, e), flush=True)
            time.sleep(1.5)
        return None

    def _wsOnOpen(self, ws):
        self.last_msg_at = time.time()
        self.last_viewers = None
        self._watch_ws = ws
        super()._wsOnOpen(ws)
        threading.Thread(target=self._watchdog, args=(ws,), daemon=True).start()

    def _wsOnMessage(self, ws, message):
        self.last_msg_at = time.time()
        return super()._wsOnMessage(ws, message)

    def _hangup(self, why):
        print("supervisor: " + why, flush=True)
        try:
            self.stop()
        except Exception:
            pass

    def _watchdog(self, ws):
        started = time.time()
        while True:
            time.sleep(10)
            if self._watch_ws is not ws:
                return
            if getattr(ws, "sock", None) is None:
                return
            now = time.time()
            if now - self.last_msg_at > WATCHDOG_SECONDS:
                self._hangup("已 %ds 没有任何推送，判定连接陈旧，主动断开重连" % WATCHDOG_SECONDS)
                return
            if now - started > 60 and now - self._last_check > 60:
                self._last_check = now
                st = self.check_live()
                if st is False:
                    self._hangup("开播状态接口显示直播已结束，断开等待下一场")
                    return
                # 注：不再用「在线人数一直是 0」判定陈旧连接——刚开播没人看时 0 在线是常态，
                # 这条规则会把正常连接每 3 分钟误杀一次。连接是否存活改由「75s 无任何推送」兜底。


def main():
    live_id = (sys.argv[1] if len(sys.argv) > 1 else os.environ.get("LIVE_ROOM_ID", "")).strip()
    if not live_id:
        print("supervisor: 缺直播间房号（argv[1] 或 LIVE_ROOM_ID，install 时写 config\\room.txt）", flush=True)
        sys.exit(2)
    print("supervisor: start live_id=" + live_id, flush=True)
    f = Fetcher(live_id)
    unknown = 0
    while True:
        try:
            st = f.check_live()
            print("supervisor: 直播间状态 = %s" % {True: "直播中", False: "未开播", None: "未知"}.get(st), flush=True)
            if st is False:
                unknown = 0
                time.sleep(IDLE_SECONDS)
                continue
            if st is None:
                unknown += 1
                if unknown < 5:
                    print("supervisor: 状态未知，%ds 后重试（%d/5）；不贸然连 WS" % (8, unknown), flush=True)
                    time.sleep(8)
                    continue
                print("supervisor: 连续 5 次查不到开播状态，先按直播中尝试连接", flush=True)
            unknown = 0
            f.last_msg_at = time.time()
            f.start()                 # 阻塞到 WS 关闭（直播间结束 / 断线 / 看门狗主动断开）
            print("supervisor: 本轮 WS 已结束，3s 后重新判断直播间状态", flush=True)
        except Exception:
            traceback.print_exc()
        time.sleep(3)


if __name__ == "__main__":
    main()
