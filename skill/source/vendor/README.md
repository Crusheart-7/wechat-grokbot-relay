# 上游微信插件（参考与出处）

上游是 MIT 许可的腾讯官方包 `@tencent-weixin/openclaw-weixin`，**不是**这条 Grok Bot 通道运行时所必需的依赖。

给 Grok Bot 用的实际通道是**仓库根目录的独立中继**（`src/`、`bin/`、`reply.mjs`）：它按 iLink Bot 协议收发文本，**不引入 OpenClaw SDK，也不需要部署 OpenClaw gateway**。中继里部分协议实现改编自该插件 `2.4.10`（见根目录的 `NOTICE` 和 `LICENSE`）。

## 这个公开仓库里有什么

| 路径 | 说明 |
| --- | --- |
| `plugin-metadata.json` | `@tencent-weixin/openclaw-weixin` 2.4.10 的 npm 登记元数据（出处、版本、完整性校验） |
| `cli-metadata.json` | `@tencent-weixin/openclaw-weixin-cli` 2.1.4 的 npm 登记元数据 |

官方原包（tarball）和它的解压源码**没有**放进这个公开仓库。需要的话直接从 npm 拿，完整性可以用上面元数据里的 `dist.integrity`（sha512）核对：

```bash
npm pack @tencent-weixin/openclaw-weixin@2.4.10
npm pack @tencent-weixin/openclaw-weixin-cli@2.1.4
```

iLink 协议说明见 [`../docs/ilink-protocol_zh_CN.md`](../docs/ilink-protocol_zh_CN.md)（来自上游插件文档）。

不要把任何运行时登录态、token 或对话日志写进这些目录。
