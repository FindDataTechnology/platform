// Credential doors read face (change converge-line-identity-and-keys 4.2).
//
// Why this route exists: the settings connect surface is organised by *product*
// (one card per brand), but the question a user actually arrives with is
// "which key do I need, and how many of them?" — that is organised by *door*.
// The change's contract fixes two doors plus the third-party remainder:
//
//   门 K  客户级一把钥匙（词元 sk-）：一把钥匙喂多条线，按客户计费。
//   门 A  成员级代做（每线签名断言）：平台以"这个人"的名义在某条线上做事，
//        不持有这个人的登录态；默认关闭。
//   第三方 别的系统自己的凭据（市场登录、连接器 PAT、Chatwoot、搜索…）。
//
// This route is the data source for that grouping. It is deliberately:
//   · read-only — it never mints, never writes, never probes upstream;
//   · token-free — it reports *whether* a door is wired, never the value;
//   · owner-scoped — identity from the session, same as the sibling routes;
//   · honest about unknowns — DB unavailable = 503, not "nothing connected"
//     (unknown-is-not-empty); a door nobody has declared says `declared: false`
//     instead of pretending it is merely "not connected".
//
// The classification table below is the pre-manifest projection. Task 5.3
// replaces it with the union of each line's `auth_tracks`, at which point this
// file should read that projection instead of naming refs — until then it is
// the same table `federated-ref` and `credential-refs` already carry.

import * as credentialRefs from "../../credential-refs.js";
import * as federatedRef from "../../federated-ref.js";

//: Which door each non-federated ref answers to. Product fact, not a guess:
//: 词元 is the customer-level key; everything else is another system's own
//: credential (the marketplace device binding, a SaaS PAT, a line's own token).
const DOOR_OF = {
  "ciyuan-account": "customer-key",
  registry: "third-party",
  "facet-market": "third-party",
  connector: "third-party",
  "connector-bindings": "third-party",
  chatwoot: "third-party",
  search: "third-party",
  "paper-trading": "third-party",
  "line-wire-customer": "third-party",
  "line-lex": "third-party",
};

//: The refs each door lists, in the order the settings surface reads them.
const DOOR_REFS = {
  "customer-key": ["ciyuan-account"],
  "third-party": [
    "registry",
    "facet-market",
    "connector",
    "connector-bindings",
    "paper-trading",
    "line-wire-customer",
    "line-lex",
    "chatwoot",
    "search",
  ],
};

function identity(req) {
  return req.ssoUser || req.user || null;
}

//: 单条 ref 的连接状态。读不到就当"未知"，不当作"未连接"。
function refState(refName, email) {
  try {
    if (typeof credentialRefs.credentialConnected !== "function") return "unknown";
    return credentialRefs.credentialConnected(refName, email) ? "connected" : "missing";
  } catch {
    return "unknown";
  }
}

function refItem(refName, email) {
  const row = { ref: refName, state: refState(refName, email) };
  try {
    row.panel = credentialRefs.connectPanelForRef(refName) || DOOR_OF[refName] || null;
  } catch {
    row.panel = null;
  }
  return row;
}

//: 联合的线：一条线可能同时被两扇门覆盖（K 轨已声明但未生效，自有轨仍在用）。
function lineItems(email) {
  return Object.values(federatedRef.FEDERATED_LINES).map((cfg) => ({
    line: cfg.line,
    ref: cfg.refName,
    track: cfg.track,
    // 平台侧开关是否已打开——关闭不是故障，是"这条线的联俄轨还没上线"。
    enabled: Boolean(cfg.enabled),
    // 该线自己那把钥（回退轨）。声明了它，平台凭据不可用时该线仍可用。
    ownTrack: cfg.ownTrack || null,
    jitPolicy: cfg.jitPolicy || "off",
    exchangeUrl: cfg.exchangeUrl || null,
    state: refState(cfg.refName, email),
  }));
}

export function registerCredentialDoorRoutes(ctx) {
  const { app, db } = ctx;

  app.get("/api/credentials/doors", (req, res) => {
    const email = identity(req)?.email ?? null;
    if (ctx.authEnabled && !email) {
      return res.status(401).json({ error: "Authentication is required" });
    }
    if (!db.isDbReady()) {
      // 不是"没有任何门接了"，是"读不到"。两者不能同形。
      return res.status(503).json({ error: "Credential state is disabled (database unavailable)" });
    }

    const lines = lineItems(email);
    const keyLines = lines.filter((l) => l.track === "key");
    const assertionLines = lines.filter((l) => Boolean(l.exchangeUrl) || l.jitPolicy !== "off");

    res.json({
      asOf: new Date().toISOString(),
      // 未声明的门要如实说"还没接"，不能只报"未连接"——那会被读成"再填一次就好"。
      doors: [
        {
          id: "customer-key",
          refs: DOOR_REFS["customer-key"].map((ref) => refItem(ref, email)),
          // 吃这把钥匙的线（manifest `auth_tracks` 里 track=key 的那些）。
          lines: keyLines,
        },
        {
          id: "member-assertion",
          refs: [],
          lines: assertionLines,
          // 门 A 的现状是"代码已备、开关默认关"：如实传出去，别让 UI 画成可用。
          declared: assertionLines.length > 0,
          enabled: assertionLines.some((l) => l.enabled),
        },
        {
          id: "third-party",
          refs: DOOR_REFS["third-party"].map((ref) => refItem(ref, email)),
          lines: [],
        },
      ],
    });
  });
}
