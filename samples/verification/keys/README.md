# test-only 签名密钥

这两把 pem **只用于样板与探针**，不是任何真实发布身份：

- `test_ed25519_private.pem`：测试私钥，仓库内公开，禁止用于对外发布签名。
- `test_ed25519_public.pem`：对应公钥，用于校验样板标签。

校验方式：

```bash
node scripts/ability-label-sign.mjs --verify samples/verification/fan-axial/label.json \
  --public-key samples/verification/keys/test_ed25519_public.pem
```

真实发布请自行生成自己的 ed25519 密钥对，并把 `signer`（`ed25519:<sha256 前 32 hex>`）作为身份标识分发；标签只做“可验”，不做“许可”。
