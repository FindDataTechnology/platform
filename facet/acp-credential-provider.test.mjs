import test from "node:test";
import assert from "node:assert/strict";
import { createAcpCredentialProvider } from "./acp-credential-provider.js";

test("credential provider mints one ACP-group gateway key per owner and returns Anthropic env", async () => {
  const calls = [];
  const gateway = {
    async findUserByEmail(email) {
      calls.push(["find", email]);
      return email === "owner@example.com" ? { userId: 7, email } : null;
    },
    async createUserApiKey(args) {
      calls.push(["mint", args]);
      return { key: "sk-minted", id: 12 };
    },
  };
  const provider = createAcpCredentialProvider({
    env: {
      SUB2API_BASE_URL: "http://127.0.0.1:32080/",
      SUB2API_MINT_KEY: "mint-key",
      SUB2API_MINT_GROUP_ID_ACP: "20",
      LLM_MODEL: "deepseek-flash",
    },
    gateway,
    log: { warn() {} },
  });
  assert.equal(provider.enabled, true);
  assert.deepEqual(provider.describe(), {
    enabled: true,
    baseUrl: "http://127.0.0.1:32080",
    groupId: 20,
    defaultModel: "deepseek-flash",
  });

  const env1 = await provider.resolveFor({ email: "Owner@Example.com", harness: "claude-code", model: null });
  assert.deepEqual(env1, {
    ANTHROPIC_BASE_URL: "http://127.0.0.1:32080",
    ANTHROPIC_AUTH_TOKEN: "sk-minted",
    ANTHROPIC_API_KEY: "sk-minted",
    ANTHROPIC_MODEL: "deepseek-flash",
  });
  const env2 = await provider.resolveFor({ email: "owner@example.com", harness: "claude-code", model: "deepseek-v4-pro" });
  assert.equal(env2.ANTHROPIC_AUTH_TOKEN, "sk-minted");
  assert.equal(env2.ANTHROPIC_MODEL, "deepseek-v4-pro");
  assert.deepEqual(calls.map((c) => c[0]), ["find", "mint"], "second resolve reuses the cached key");
  assert.equal(calls[1][1].groupId, 20);
  assert.equal(calls[1][1].userId, 7);

  assert.equal(await provider.resolveFor({ email: "owner@example.com", harness: "qwen" }), null);
  assert.equal(await provider.resolveFor({ email: "", harness: "claude-code" }), null);
  assert.equal(await provider.resolveFor({ email: "missing@example.com", harness: "claude-code" }), null);
});

test("credential provider stays off with standing Anthropic credentials or missing config", async () => {
  const standing = createAcpCredentialProvider({
    env: { SUB2API_MINT_KEY: "k", SUB2API_MINT_GROUP_ID_ACP: "20", ANTHROPIC_AUTH_TOKEN: "sk-standing" },
    gateway: {},
  });
  assert.equal(standing.enabled, false);
  assert.equal(await standing.resolveFor({ email: "owner@example.com", harness: "claude-code" }), null);

  const noGroup = createAcpCredentialProvider({
    env: { SUB2API_MINT_KEY: "k" },
    gateway: {},
  });
  assert.equal(noGroup.enabled, false);
  assert.equal(await noGroup.resolveFor({ email: "owner@example.com", harness: "claude-code" }), null);
});