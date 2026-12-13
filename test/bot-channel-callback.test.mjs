// Channel callback URL handed to operators (self-serve-channel-onboarding 3.x).
//
// The failure this pins: a bot on the fd-bot transport answers the LEGACY
// webhook path with 410 ("this is no longer its door"), yet the UI kept handing
// that dead URL out. Operators pasted it into their IM console and nothing
// arrived, with no error anywhere.
import test from "node:test";
import assert from "node:assert/strict";

process.env.FD_BOT_PUBLIC_BASE_URL = "https://bot.finddatatech.cloud";
const { webhookUrlFor } = await import("../server/bots.js");

test("a legacy bot still gets the in-cell webhook path", () => {
  const url = webhookUrlFor({ id: "bot-1", secret: "s3", transport: "legacy", credentials: {} });
  assert.match(url, /\/api\/bots\/webhook\/bot-1\/s3$/);
});

test("an fd-bot bot gets the address fd-bot actually serves", () => {
  const url = webhookUrlFor({
    id: "bot-2",
    secret: "s3",
    transport: "fd-bot",
    fdBotCallbackUrl: "/v1/callbacks/wecom/abc123",
    credentials: {},
  });
  assert.equal(url, "https://bot.finddatatech.cloud/v1/callbacks/wecom/abc123");
});

test("an absolute callback URL is not rewritten", () => {
  const url = webhookUrlFor({
    id: "bot-3",
    secret: "s3",
    transport: "fd-bot",
    fdBotCallbackUrl: "https://other.example/v1/callbacks/feishu/x",
    credentials: {},
  });
  assert.equal(url, "https://other.example/v1/callbacks/feishu/x");
});

test("fd-bot without a captured callback URL falls back rather than inventing one", () => {
  const url = webhookUrlFor({ id: "bot-4", secret: "s3", transport: "fd-bot", credentials: {} });
  assert.match(url, /\/api\/bots\/webhook\/bot-4\/s3$/, "no fake fd-bot URL when the binding never reported one");
});
