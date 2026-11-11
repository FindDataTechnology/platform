// 按门的凭据分组（change converge-line-identity-and-keys 4.2）。
//
// 这一层只做**归类**，不读任何凭据、不算任何状态：状态由 `/api/connections`
// 的统一投影给出（那里是唯一读面）。为什么坚持只读一个面——同一批事实若有两个
// 形状，它们一定会漂移，而漂移的那一侧永远是没人看的那一侧。
//
// 两扇门 + 第三方（design D1）：
//   门 K  客户级一把钥匙（词元）：一把钥喂多条线，按客户计费。
//   门 A  成员级代做：平台以"这个人"的名义在该线做事，不持有其登录态。默认关。
//   第三方 别的系统自己的凭据——市场登录、连接器、Chatwoot、搜索、线的自有轨。
//
// 归类表是 manifest 投影之前的形态；任务 5.3 把它换成各线 `auth_tracks` 的并集后，
// 本文件应当读那份投影，而不是继续点名 ref。

//: `/api/connections` 的条目 id → 门。新增一条连接时必须在这里表态，
//: 否则 `doorOf` 返回 null，测试会点名（宁可漏报也不许乱归类）。
export const DOOR_OF = {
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

//: 门的固定顺序：从"最省事的一把钥"到"各家自己的"。
export const DOOR_ORDER = ["customer-key", "member-assertion", "third-party"];

export function doorOf(connectionId) {
  return DOOR_OF[connectionId] ?? null;
}

//: 把统一投影的条目 + 各线的联邦配置归成三扇门。
//: 返回结构只含 id 与引用，不含状态——状态留在条目自己身上，避免两处各说一套。
export function groupDoors(connections = [], lines = {}) {
  const byDoor = new Map(DOOR_ORDER.map((id) => [id, []]));
  const unclassified = [];
  for (const item of connections) {
    const door = doorOf(item.id);
    if (!door) {
      unclassified.push(item.id);
      continue;
    }
    byDoor.get(door).push(item.id);
  }

  // 门 A 的现状来自配置事实，不是推断：`jitPolicy !== "off"` 才算允许代做，
  // `exchangeUrl` 为空则连兑换端点都没接。默认关就必须报关。
  const lineCfgs = Object.values(lines || {});
  const memberLines = lineCfgs
    .filter((cfg) => cfg && ((cfg.jitPolicy && cfg.jitPolicy !== "off") || cfg.exchangeUrl))
    .map((cfg) => ({
      line: cfg.line,
      enabled: Boolean(cfg.enabled),
      jitPolicy: cfg.jitPolicy || "off",
      exchangeUrl: cfg.exchangeUrl || null,
      ownTrack: cfg.ownTrack || null,
    }));

  return {
    order: DOOR_ORDER,
    doors: DOOR_ORDER.map((id) => ({ id, connections: byDoor.get(id) })),
    memberAssertion: {
      // 声明了代做才算"有门 A"；没有就如实说没有，别画一个空门。
      declared: memberLines.length > 0,
      enabled: memberLines.some((l) => l.enabled),
      lines: memberLines,
    },
    // 归类不了的条目要能被看见——静默丢进"第三方"就是在撒谎。
    unclassified,
  };
}
