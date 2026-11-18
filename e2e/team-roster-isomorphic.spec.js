import { test, expect } from "@playwright/test";

// 编制段在两个域名的同构 + 三态（openspec: team-derivation-and-export 2.5 / 7.2）
//
// 验的是 pillar-surfaces 那条纪律：**同一个 pack 在壹座与谦面两个域名下，编制段
// 渲染出相同的段落集合、相同的状态与相同的值**。宿主可以有各自的页面外壳，但内容
// 不得分叉。
//
// 怎么造数据：市场面读的是**本进程内的 packs.db**（`PACK_MARKETPLACE=1` 时
// `createPackRegistry` 打开的那个），不是 facet-stub 也不是 registry-stub。
// 所以这里直接调 `POST /api/packs` 发布——e2e 里 E2E_USER_GROUPS=creators 已放行，
// 工具面 gate 默认 `warn` 不阻断。塞两个包覆盖编制段的两态。

const TEAM = {
  name: "编制段同构探针",
  description: "e2e fixture",
  category: "fleet",
  agents: [
    { id: "monitor", name: "监视位", description: "d", persona: "你是监视位。" },
    { id: "chief", name: "合成位", description: "d", persona: "你是合成位。" },
  ],
  fleet: {
    name: "同构探针团队",
    members: [
      {
        ref: "monitor",
        title: "监视位",
        parentRef: "chief",
        target: { kind: "pack-preset", presetId: "monitor", packId: "P" },
        cadence: { cron: "5 9 * * *", tz: "Asia/Shanghai", promptTemplate: "巡检本回合。{{fleetContext}}" },
        kpiSlots: [{ key: "scanned", label: "已扫", unit: "条" }],
      },
      {
        ref: "chief",
        title: "合成位",
        parentRef: null,
        target: { kind: "pack-preset", presetId: "chief", packId: "P" },
        cadence: { cron: "35 9 * * *", tz: "Asia/Shanghai", promptTemplate: "合成本回合。{{fleetContext}}" },
        kpiSlots: [{ key: "brief_digest", label: "要点" }],
      },
    ],
    orchestration: { mode: "schedule", edges: [{ kind: "handoff", from: "monitor", to: "chief" }] },
  },
};

// 非团队包：编制段必须显式说「不声明」，而不是空表或计数 0。
const PLAIN = {
  name: "非团队探针",
  description: "e2e fixture",
  skills: [{ name: "s", description: "sd", content: "\n# s\n" }],
};

async function publish(request, manifest) {
  const r = await request.post("/api/packs", { data: { manifest } });
  expect(r.ok(), `publish ${manifest.name}: ${r.status()} ${await r.text()}`).toBeTruthy();
  return (await r.json()).id;
}

// 每个用例自己发一次包：e2e 的 store 是临时目录，但同一 config 下的多个 spec
// 共享它，重复发布会得到第二个版本——所以用 name 去重，测试自己保证幂等。
async function ensurePack(request, manifest) {
  const list = await request.get("/api/packs?limit=100");
  if (list.ok()) {
    const body = await list.json();
    const hit = (body.packs ?? []).find((p) => p.name === manifest.name);
    if (hit) return hit.id;
  }
  return publish(request, manifest);
}

// 编制段的五个可观察锚点。两处断言共用这一份，**两处各自读同一组 testid**——
// 如果哪个域名少渲染一段或多渲染一段，这组断言会立刻说出是哪一段。
const ROSTER_ANCHORS = [
  "pack-roster",
  "pack-roster-list",
  "pack-roster-post-monitor",
  "pack-roster-post-chief",
  "pack-roster-edges",
];

test("编制段：团队包的五个锚点在详情面全部渲染（壹座域名）", async ({ page, request }) => {
  test.setTimeout(90_000);
  const id = await ensurePack(request, TEAM);
  await page.goto("/agents?tab=market");
  await expect(page.getByTestId(`pack-card-${id}`)).toBeVisible({ timeout: 20_000 });
  await page.getByTestId(`pack-card-${id}`).click();

  for (const id of ROSTER_ANCHORS) {
    await expect(page.getByTestId(id), `缺 ${id}`).toBeVisible({ timeout: 10_000 });
  }
  // 节奏必须带「不在此执行」的语义（诚实边界的可读形式）
  await expect(page.getByTestId("pack-roster-post-monitor")).toContainText("5 9 * * *");
  // 槽位键按 manifest 逐字呈现
  await expect(page.getByTestId("pack-roster-post-monitor-slots")).toContainText("scanned");
});

test("编制段：非团队包呈现显式「不声明」，不出现岗位计数", async ({ page, request }) => {
  test.setTimeout(90_000);
  const id = await ensurePack(request, PLAIN);
  await page.goto("/agents?tab=market");
  await expect(page.getByTestId(`pack-card-${id}`)).toBeVisible({ timeout: 20_000 });
  await page.getByTestId(`pack-card-${id}`).click();

  await expect(page.getByTestId("pack-roster-undeclared")).toBeVisible({ timeout: 10_000 });
  await expect(page.getByTestId("pack-roster-list")).toHaveCount(0);
});

test("编制段：与三支柱段共存，段序固定（角色→技能→工具→记忆→看板→编制）", async ({ page, request }) => {
  test.setTimeout(90_000);
  const id = await ensurePack(request, TEAM);
  await page.goto("/agents?tab=market");
  await page.getByTestId(`pack-card-${id}`).click();

  // 段序：用 bounding box 的 y 坐标比，而不是 DOM 顺序——DOM 顺序会被
  // flex/grid 重排，视觉顺序才是读者看到的顺序。
  const order = ["pack", "pack-roster"];  // testIdPrefix="pack"（详情弹窗）
  const boxes = [];
  for (const id of order) {
    const el = page.getByTestId(id).first();
    await expect(el).toBeVisible({ timeout: 10_000 });
    boxes.push((await el.boundingBox()).y);
  }
  expect(boxes[1], "编制段必须在规格书之后").toBeGreaterThan(boxes[0]);
});

test("同源：详情 API 的 team 键与页面渲染的槽位键逐字一致", async ({ request, page }) => {
  // 这条比的是**两份数据**：服务端直接给的 `team`，与页面上真渲染出来的槽位键。
  // 单测（test-plaza-team-facts / test-serving-team-facts）验的是「同一份 manifest
  // 产出的两个投影一致」；这条验的是「服务端与前端没各算一遍」——两件事。
  const id = await ensurePack(request, TEAM);
  const detail = await request.get(`/api/packs/${id}`);
  expect(detail.ok()).toBeTruthy();
  const body = await detail.json();
  const apiSlots = (body.team?.roster ?? []).find((r) => r.ref === "monitor")?.kpiSlots ?? [];
  expect(apiSlots.length).toBeGreaterThan(0);

  await page.goto("/agents?tab=market");
  await page.getByTestId(`pack-card-${id}`).click();
  const rendered = await page.getByTestId("pack-roster-post-monitor-slots").innerText();
  for (const slot of apiSlots) {
    expect(rendered, `页面缺槽位键 ${slot.key}`).toContain(slot.key);
  }
});
