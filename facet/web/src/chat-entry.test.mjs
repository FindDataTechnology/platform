// facet 对话入口验收（openspec: conversation-multi-agent-ux 2.4，facet-chat-entry-tests）。
//
// 判据（不跑浏览器，本机也不 build）：
//   · ChatEntryView 经 `@` alias 挂载 @/pages/ChatPage（无本地对话副本：不定义
//     AssistantTurn/Composer/UserTurn/Chat 等 chat-kit 组件）。
//   · 未登录 / 无 provider 走与壹座同口径的失败态：挂载的是同一个 ChatPage，
//     壳层三态（loading / auth-probe 失败 / 需登录）与壹座 App 的 gate 同序同判；
//     ready 态的路由表是 `/chat/:sessionId?`（与壹座同一条路由）。
//   · App 路由表/go 覆盖 #/chat：VIEW_HASH 有 chat、viewFromHash 认 #/chat、
//     入口行有 chat、视图分支渲染 ChatEntryView。
//
// 为什么走 registerHooks：node 不能直接 import .tsx；本机没有 esbuild。.tsx 用
// 内建 stripTypeScriptTypes 去类型（本文件无 JSX，见其文件头），宿主依赖以
// data: URL 桩替换（范式：facet/web/src/multi-agent-grid.test.mjs）。
//
// Run: node --test facet/web/src/chat-entry.test.mjs

import assert from "node:assert/strict";
import { test, describe } from "node:test";
import { registerHooks, stripTypeScriptTypes } from "node:module";
import { readFileSync } from "node:fs";

const stub = (body) => "data:text/javascript," + encodeURIComponent(body);

// Element recorder: every stub component/primitive lands in the tree as
// { type, props, children }, the same shape multi-agent-grid.test.mjs walks.
const REACT_STUB = stub(
  [
    "export const createElement = (type, props, ...children) => ({ type, props: props ?? {}, children: children.flat(Infinity) });",
    "export const useState = (initial) => [typeof initial === 'function' ? initial() : initial, () => {}];",
    "export const useEffect = () => {};",
  ].join("\n"),
);
const ROUTER_STUB = stub(
  [
    "const el = (type) => (props) => ({ type, props: props ?? {}, children: props?.children ?? null });",
    "export const MemoryRouter = (props) => ({ type: 'MemoryRouter', props, children: props?.children ?? null });",
    "export const Routes = (props) => ({ type: 'Routes', props, children: props?.children ?? null });",
    "export const Route = (props) => ({ type: 'Route', props, children: [] });",
    "export default { MemoryRouter, Routes, Route };",
  ].join("\n"),
);
const I18N_STUB = stub(
  "export const useTranslation = () => ({ t: (key, opts) => (opts && 'error' in opts ? key + ':' + String(opts.error) : key) });",
);
const CHATPAGE_STUB = stub("export const ChatPage = (props) => ({ type: 'ChatPage', props: props ?? {}, children: [] });");
const BUTTON_STUB = stub(
  "export const Button = (props) => ({ type: 'Button', props: props ?? {}, children: props?.children ?? null });",
);
const SOCKET_STUB = stub("export const useWebSocket = () => ({ send: () => {} });");
const AUTH_STUB = stub("export const useAuthStore = () => ({ loading: false, mode: 'none', authenticated: false });");
const CORE_STUB = stub("export const CHAT_STUB = true;");

const STUBS = new Map([
  ["react", REACT_STUB],
  ["react-router-dom", ROUTER_STUB],
  ["react-i18next", I18N_STUB],
  ["@platform/core/shared/pages/ChatPage", CHATPAGE_STUB],
  ["@platform/core/shared/components/ui/button", BUTTON_STUB],
  ["@platform/core/shared/hooks/useWebSocket", SOCKET_STUB],
  ["@platform/core/shared/hooks/useAuth", AUTH_STUB],
  ["@platform/core", CORE_STUB],
]);

registerHooks({
  resolve(specifier, context, next) {
    const hit = STUBS.get(specifier);
    if (hit) return { url: hit, shortCircuit: true };
    return next(specifier, context);
  },
  load(url, context, next) {
    if (new URL(url).pathname.endsWith(".tsx")) {
      return {
        format: "module",
        source: stripTypeScriptTypes(readFileSync(new URL(url).pathname, "utf8"), { mode: "strip" }),
        shortCircuit: true,
      };
    }
    return next(url, context);
  },
});

const { chatEntryState, chatIdentityKey, chatEntryView, CHAT_LOGIN_HREF } = await import("./ChatEntryView.tsx");

const chatEntrySource = readFileSync(new URL("./ChatEntryView.tsx", import.meta.url), "utf8");
const appSource = readFileSync(new URL("./App.tsx", import.meta.url), "utf8");
const navSource = readFileSync(new URL("./nav-model.ts", import.meta.url), "utf8");

const tOf = (key, opts) => (opts && "error" in opts ? `${key}:${String(opts.error)}` : key);
const ops = () => ({ send: () => {}, onRetry: () => {}, onLogin: () => {} });
// Node type is a primitive string or a stub component function (name-inferred).
const typeName = (node) => (typeof node?.type === "function" ? node.type.name : node?.type);

describe("chatEntryState — 壹座 App 的三道门同序同判", () => {
  test("auth probe still loading → loading", () => {
    assert.equal(chatEntryState({ loading: true, mode: "logto", authenticated: false }), "loading");
  });

  test("probe answered nobody (mode null) → auth-error, not a blank page", () => {
    assert.equal(chatEntryState({ loading: false, mode: null, authenticated: false }), "auth-error");
  });

  test("login required (logto / forward_auth) → login", () => {
    assert.equal(chatEntryState({ loading: false, mode: "logto", authenticated: false }), "login");
    assert.equal(chatEntryState({ loading: false, mode: "forward_auth", authenticated: false }), "login");
  });

  test("login not configured → ready for anonymous visitors", () => {
    assert.equal(chatEntryState({ loading: false, mode: "none", authenticated: false }), "ready");
  });

  test("signed in → ready regardless of posture", () => {
    assert.equal(chatEntryState({ loading: false, mode: "logto", authenticated: true }), "ready");
  });
});

describe("chatIdentityKey — the socket reconnect trigger matches 壹座", () => {
  test("forward-auth identity", () => {
    assert.equal(chatIdentityKey({ authenticated: true, email: "a@b.c" }), "fwd:a@b.c");
  });
  test("sso identity when not forward-authenticated", () => {
    assert.equal(chatIdentityKey({ authenticated: false, ssoAuthenticated: true, ssoEmail: "x@y.z" }), "sso:x@y.z");
  });
  test("anonymous", () => {
    assert.equal(chatIdentityKey({ authenticated: false }), "");
  });
});

describe("chatEntryView — 三态失败面 + ready 挂载 ChatPage", () => {
  test("loading names the wait, not a blank page", () => {
    const tree = chatEntryView("loading", tOf, ops());
    assert.equal(tree.props["data-testid"], "facet-chat-loading");
    assert.deepEqual(tree.children, ["common.loading"]);
  });

  test("auth-error shows the probe error and a retry that calls back", () => {
    let retried = 0;
    const tree = chatEntryView("auth-error", tOf, { ...ops(), error: "HTTP 500", onRetry: () => { retried += 1; } });
    assert.equal(tree.props["data-testid"], "facet-chat-auth-error");
    const [p, button] = tree.children;
    assert.equal(p.children[0], "login.loadFailed:HTTP 500");
    assert.equal(typeName(button), "Button");
    assert.equal(button.children[0], "chat.retry");
    button.props.onClick();
    assert.equal(retried, 1);
  });

  test("login state: same sign-in wording family as 壹座, one door", () => {
    const called = [];
    const tree = chatEntryView("login", tOf, { ...ops(), onLogin: () => called.push("login") });
    assert.equal(tree.props["data-testid"], "facet-chat-login");
    const [h1, p, button] = tree.children;
    assert.equal(h1.children[0], "login.title");
    assert.equal(p.children[0], "facetShell.conversation.loginPath");
    assert.equal(button.children[0], "auth.login");
    button.props.onClick();
    assert.deepEqual(called, ["login"]);
    assert.equal(CHAT_LOGIN_HREF, "/auth/login?rd=/#/chat");
  });

  test("ready mounts the shared ChatPage on 壹座's own route, with the host send", () => {
    const send = () => {};
    const tree = chatEntryView("ready", tOf, { ...ops(), send });
    assert.equal(typeName(tree), "MemoryRouter");
    const routes = tree.children[0];
    assert.equal(typeName(routes), "Routes");
    const route = routes.children[0];
    assert.equal(typeName(route), "Route");
    assert.equal(route.props.path, "/chat/:sessionId?");
    assert.equal(typeName(route.props.element), "ChatPage");
    assert.equal(route.props.element.props.send, send);
  });
});

describe("ChatEntryView source — 共享 ChatPage, 无本地对话副本", () => {
  test("imports the shared ChatPage through @platform/core (no local page)", () => {
    assert.match(
      chatEntrySource,
      /import\s*\{\s*ChatPage\s*\}\s*from\s*"@platform\/core\/shared\/pages\/ChatPage"/,
    );
  });

  test("no local copy of a chat-kit conversation component", () => {
    for (const name of ["AssistantTurn", "UserTurn", "Composer", "Chat", "Markdown"]) {
      assert.doesNotMatch(
        chatEntrySource,
        new RegExp(`\\b(?:export\\s+)?(?:function|const)\\s+${name}\\b`),
        `ChatEntryView must not define ${name}`,
      );
    }
    assert.doesNotMatch(chatEntrySource, /from\s+["']react-markdown["']/);
  });

  test("socket rides the shared useWebSocket hook (same session backend as 壹座)", () => {
    assert.match(chatEntrySource, /import\s*\{\s*useWebSocket\s*\}\s*from\s*"@platform\/core\/shared\/hooks\/useWebSocket"/);
    assert.match(chatEntrySource, /useWebSocket\(/);
  });

  test("the shell gates are the 壹座 order: loading → auth-error → login → page", () => {
    const body = chatEntrySource.match(/export function chatEntryState[\s\S]*?\n}/)?.[0] ?? "";
    const order = ["loading", "mode === null", "authenticated"];
    let at = -1;
    for (const needle of order) {
      const idx = body.indexOf(needle);
      assert.ok(idx > at, `expected ${needle} after the previous gate`);
      at = idx;
    }
  });
});

describe("App source — #/chat 路由与入口", () => {
  test("VIEW_HASH maps chat to #/chat", () => {
    assert.match(appSource, /chat:\s*"#\/chat"/);
  });

  test("viewFromHash answers #/chat with the chat view", () => {
    assert.match(appSource, /if\s*\(\s*path\s*===\s*"#\/chat"\s*\)\s*return\s*"chat"/);
  });

  test("the public entry row carries chat", () => {
    // IA 收紧后入口行由 nav-model.primaryNav 生成（App 不再内联 tabs 字面量）：
    // 匿名与登录两档第一项都是 chat。
    assert.match(appSource, /const tabs = primaryNav\(Boolean\(user\)\);/);
    assert.match(navSource, /const chat = entry\("chat", "nav\.chat", "#\/chat"\);/);
    assert.match(navSource, /if \(!signedIn\) return \[chat, abilities, solutions\];/);
  });

  test("the chat view renders ChatEntryView", () => {
    // 2027-01-01 路由视图改按需加载：入口不再静态 import，ChatEntryView 走 lazy() 的
    // 动态 import（surface budget: facetHost 从 764.9KB 降到 227.7KB gzip）。
    assert.match(
      appSource,
      /ChatEntryView = lazy\(\(\) => import\("\.\/ChatEntryView"\)\.then\(\(m\) => \(\{ default: m\.ChatEntryView \}\)\)\)/,
    );
    assert.match(appSource, /view === "chat" && <ChatEntryView \/>/);
  });

  test("App boots the shared auth store so #/chat leaves Loading", () => {
    assert.match(appSource, /useAuthStore\.getState\(\)\.refresh\(\)/);
  });

  test("the View union and title table both know chat (no bare-key title)", () => {
    assert.match(appSource, /type View =[^;]*"chat"/);
    assert.match(appSource, /view === "chat" \? t\("nav\.chat"\)/);
  });
});
