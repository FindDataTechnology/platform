// scripts/check-component-adoption.mjs 的判据测试：清单形状 + 计数 + 真实磁盘对拍。
// 负例全部在副本/临时夹具上做变异，证明闸会红且点名；正例先跑真实清单绿。

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  DEFAULT_INVENTORY,
  checkRoot,
  discoverSystems,
  validateInventory,
} from "./check-component-adoption.mjs";

const real = JSON.parse(fs.readFileSync(DEFAULT_INVENTORY, "utf8"));
const clone = (mutate = () => {}) => {
  const copy = structuredClone(real);
  mutate(copy);
  return copy;
};
const codes = (data) =>
  validateInventory(data).violations.map((v) => `${v.code}:${v.subject} ${v.message}`);

function fixtureRoot() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "fc-adoption-"));
  for (const s of real.systems) {
    const dir = path.join(root, s.path);
    fs.mkdirSync(dir, { recursive: true });
    const deps = s.stack === "astro" ? { astro: "^5.0.0" } : { react: "^19.0.0", vite: "^6.0.0" };
    fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name: s.path.replace(/\//g, "-"), dependencies: deps }));
  }
  return root;
}

test("正例：真实清单自检 0 违规，计数 18=13+5、2/2/14", () => {
  const { violations, counts } = validateInventory(real);
  assert.deepEqual(violations, []);
  assert.equal(counts.total, 18);
  assert.equal(counts.react, 13);
  assert.equal(counts.astro, 5);
  assert.deepEqual(counts.status, { adopted: 2, pilot: 2, planned: 14 });
});

test("正例：与真实工作区根对拍一致（无缺失/无多余）", () => {
  const root = fixtureRoot();
  try {
    assert.deepEqual(checkRoot(real, root), []);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("负例：清单漏 fd-wire/web → --root 报 missing-on-inventory 并点名", () => {
  const root = fixtureRoot();
  try {
    const data = clone((d) => {
      d.systems = d.systems.filter((s) => s.path !== "fd-wire/web");
    });
    const msg = checkRoot(data, root)
      .map((v) => `${v.code}:${v.message}`)
      .join("\n");
    assert.match(msg, /missing-on-inventory:磁盘上有系统 fd-wire\/web，清单未登记/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("负例：清单登记的系统磁盘不存在 → missing-on-disk", () => {
  const root = fixtureRoot();
  try {
    fs.rmSync(path.join(root, "fd-wire/web"), { recursive: true, force: true });
    assert.match(
      checkRoot(real, root)
        .map((v) => `${v.code}:${v.subject}`)
        .join("\n"),
      /missing-on-disk:fd-wire\/web/
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("负例：磁盘实际栈与清单不一致 → stack-mismatch", () => {
  const root = fixtureRoot();
  try {
    fs.writeFileSync(
      path.join(root, "fd-wire/web/package.json"),
      JSON.stringify({ name: "wire-web", dependencies: { astro: "^5.0.0" } })
    );
    assert.match(
      checkRoot(real, root)
        .map((v) => `${v.code}:${v.subject}`)
        .join("\n"),
      /stack-mismatch:fd-wire\/web/
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("负例：缺必填字段 → missing-field", () => {
  const data = clone((d) => {
    delete d.systems[0].owner;
  });
  assert.match(codes(data).join("\n"), /missing-field:paas\/web.*缺字段 owner/);
});

test("负例：status 非法 → bad-status", () => {
  const data = clone((d) => {
    d.systems.find((s) => s.path === "fd-wire/web").status = "done";
  });
  assert.match(codes(data).join("\n"), /bad-status:fd-wire\/web/);
});

test("负例：未接入不能标 adopted（planned 哨兵）→ adopted-without-real-sentinel", () => {
  const data = clone((d) => {
    const s = d.systems.find((x) => x.path === "fd-wire/web");
    s.status = "adopted";
    s.sentinel = "planned:/sentinel/facet-components";
  });
  assert.match(codes(data).join("\n"), /adopted-without-real-sentinel:fd-wire\/web/);
});

test("负例：stack 非法 → bad-stack", () => {
  const data = clone((d) => {
    d.systems[0].stack = "vue";
  });
  assert.match(codes(data).join("\n"), /bad-stack:paas\/web/);
});

test("负例：tailwind 非 boolean → bad-field", () => {
  const data = clone((d) => {
    d.systems[0].tailwind = "yes";
  });
  assert.match(codes(data).join("\n"), /bad-field:paas\/web.*tailwind/);
});

test("负例：重复路径 → duplicate-path", () => {
  const data = clone((d) => {
    d.systems.push({ ...d.systems[0] });
  });
  assert.match(codes(data).join("\n"), /duplicate-path:paas\/web/);
});

test("负例：repo 与 path 首段不一致 → repo-path-mismatch", () => {
  const data = clone((d) => {
    d.systems[0].repo = "somewhere-else";
  });
  assert.match(codes(data).join("\n"), /repo-path-mismatch:paas\/web/);
});

test("负例：绝对路径/含 .. → bad-path", () => {
  const abs = clone((d) => {
    d.systems[0].path = "/absolute/paas/web";
  });
  const up = clone((d) => {
    d.systems[0].path = "paas/../paas/web";
  });
  assert.match(codes(abs).join("\n"), /bad-path/);
  assert.match(codes(up).join("\n"), /bad-path/);
});

test("负例：系统总数漂移 → count-drift", () => {
  const data = clone((d) => {
    d.systems.pop();
  });
  assert.match(codes(data).join("\n"), /count-drift:systems/);
});

test("负例：React/Astro 数量漂移 → count-drift", () => {
  const data = clone((d) => {
    const s = d.systems.find((x) => x.stack === "astro");
    s.stack = "react";
    s.framework = "vite-react";
  });
  assert.match(codes(data).join("\n"), /count-drift:react/);
  assert.match(codes(data).join("\n"), /count-drift:astro/);
});

test("负例：status 计数漂移 → count-drift status.*", () => {
  const data = clone((d) => {
    d.systems.find((x) => x.status === "planned").status = "pilot";
  });
  assert.match(codes(data).join("\n"), /count-drift:status\.pilot/);
  assert.match(codes(data).join("\n"), /count-drift:status\.planned/);
});

test("发现器：临时根只扫出 React/Astro 应用，不误收普通库目录", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "fc-discover-"));
  try {
    const write = (rel, deps) => {
      const dir = path.join(root, rel);
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name: rel, dependencies: deps }));
    };
    write("paas/web", { react: "^19.0.0", vite: "^6.0.0" });
    write("paas/facet/web", { react: "^19.0.0", vite: "^6.0.0" });
    write("paas/packages/facet-components", { react: "^19.0.0" });
    write("fd-bench-web", { astro: "^5.0.0" });
    write("some-repo/lib", { react: "^19.0.0" });
    write("paas-tide-copy/web", { react: "^19.0.0" });
    assert.deepEqual(
      discoverSystems(root).map((s) => s.path),
      ["fd-bench-web", "paas/facet/web", "paas/web"]
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});