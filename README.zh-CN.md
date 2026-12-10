# Eric 微信中继

> English overview: [README.md](README.md). 本文是操作手册（中文）。

这是一个独立的 Node.js 服务：让**一个**微信用个人微信和助手 Eric（一个 Grok Bot）对话。它按腾讯公开的 iLink Bot 协议收发文本，**不依赖 OpenClaw**。

协议行为参考了 MIT 许可的 `@tencent-weixin/openclaw-weixin` 2.4.10（见 `NOTICE`）。OpenClaw SDK 没有被引入。

默认不访问任何主机。只有你把 `ILINK_BASE_URL` 指到真实地址时，进程才会连接微信后端。本仓库的测试全部使用本机模拟服务，不会请求 `ilinkai.weixin.qq.com` 或微信 CDN。登录二维码在本地绘制，不会去下载二维码图片。

## 环境

- Node.js 24（ESM，无运行时 npm 依赖）
- 助手和这个中继必须在同一台机器上。回复接口只监听 `127.0.0.1`。

## 目录里会有什么

| 路径 | 内容 |
| --- | --- |
| `data/secrets/bot_session.json` | 登录得到的 bot token、扫码人的 `ilink_user_id` |
| `data/allowlist.json` | 允许名单，登录时写成只有机主一人 |
| `data/secrets/eric_webhook.json` | 你自己填写的助手地址和密钥 |
| `data/secrets/reply_token` | 首次成功启动时生成的回复令牌 |
| `data/secrets/context_tokens.json` | 按用户保存的 `context_token` |
| `data/cursor.json` | `getupdates` 游标 |
| `data/jobs/` | 入站任务 |
| `data/login-qr.png` | 登录二维码 |
| `data/logs/relay.log` | 运行日志，超过约 1MB 时轮转到 `relay.log.1` |

`data/` 下的文件权限是 `0600`，目录是 `0700`。日志会打码 token、`context_token` 和 `Authorization`，不要把 `data/secrets/` 提交到 git。

## 1. 设置 API 地址

真实环境：

```bash
export ILINK_BASE_URL=https://ilinkai.weixin.qq.com
```

可选：

| 变量 | 含义 | 默认 |
| --- | --- | --- |
| `ERIC_DATA_DIR` | 状态目录 | `./data` |
| `ERIC_REPLY_PORT` | 回复服务端口 | `8787` |
| `ILINK_ROUTE_TAG` | 请求头 `SKRouteTag` | 空 |
| `BOT_AGENT` | `base_info.bot_agent`，须是 `Name/Version` | `EricRelay/1.0.0` |
| `JOB_TTL_MS` | 任务可回复的时间 | 24 小时 |
| `ILINK_LONG_POLL_MS` | `getupdates` 长轮询超时 | 35000 |
| `WEBHOOK_BACKOFF_BASE_MS` | 交给助手失败后的退避基数 | 1000 |

二维码如果返回 `redirect_host` 或 `baseurl`，只有 `*.weixin.qq.com` 的 API 主机（以及你配置的这个 base URL）会被接受。`*.cdn.weixin.qq.com` 一律拒绝。

## 2. 登录

```bash
node login.mjs
```

终端会画出二维码，同时把 PNG 写到 `data/login-qr.png`。用**机主自己的微信**扫描。若手机上出现数字，按提示输入。成功后，扫码人的 `ilink_user_id` 成为唯一允许名单。没有允许名单时，服务拒绝启动。

其他人发来的消息会被丢掉，也不会覆盖机主的 `context_token`。

## 3. 填写助手 webhook

新建 `data/secrets/eric_webhook.json`（不要提交）：

```json
{
  "url": "http://127.0.0.1:9797/eric/inbound",
  "key": "换成一长串随机字符串"
}
```

中继把每条允许的文本 POST 到 `url`：

```http
POST /eric/inbound
Authorization: Bearer <key>
Content-Type: application/json

{"job_id":"job_…","from":"<ilink_user_id>","text":"你好","received_at":"2026-01-01T00:00:00.000Z"}
```

只有 **HTTP 200** 表示助手收下了。任务仍保持待回复，不会因为 200 再投递第二次。网络错误、408、429 和 5xx 会按指数退避重试。其它状态视为拒绝，不再重试。

助手应当用 `job_id` 去重。同一条微信消息不会生成第二个任务。

## 4. 启动

```bash
bash bin/run.sh start
bash bin/run.sh status
bash bin/run.sh stop
```

`start` 用 `nohup` 拉起 `node src/cli.mjs serve`，pid 写在 `data/relay.pid`。前台调试可以用：

```bash
node src/cli.mjs serve
```

`GET http://127.0.0.1:8787/healthz` 返回 `{"ok":true,...}`，不需要令牌。

允许名单为空时进程以状态码 2 退出，不会开始轮询。

## 5. 助手如何把回复送回微信

回复必须带着**这条任务入站时保存的** `context_token`，发回**当时的那个用户**。中继不会拿别人的令牌，也不会在并发重复请求里发两次。

令牌在 `data/secrets/reply_token`。不要把它放进命令行参数（`ps` 看得到）。

文件方式（末尾一个换行会被去掉）：

```bash
node reply.mjs <job_id> ./answer.txt
```

或由助手在本机直接 POST：

```http
POST /eric/replies
Host: 127.0.0.1:8787
Authorization: Bearer <data/secrets/reply_token 的内容>
Content-Type: application/json

{"job_id":"job_…","text":"回复正文"}
```

| 状态 | 含义 |
| --- | --- |
| 200 | 已发到微信，或这条任务已经发过（重复请求不会再发） |
| 401 | 令牌不对 |
| 404 | 没有这个任务 |
| 410 | 任务已过期 |
| 409 / 502 `ambiguous_send` | 发送结果不明确（超时或连接中断）。**不会自动重发**，避免微信收到两条 |
| 502 `send_failed` | 微信明确拒绝（`ret != 0`）。可以再提交一次 |

同一会话里的消息按到达顺序串行交给助手，下一条会等上一条的 webhook 结束。

## 测试

```bash
node --test
```

测试会起本地的 iLink 和 webhook 模拟服务，覆盖登录与跳转校验、允许名单、陌生人、重复消息、回复隔离、并发只发一次、过期任务、错误令牌、webhook 重试，以及重启后续传游标且不重复转发。

## 许可

见 `LICENSE` 和 `NOTICE`。移植自腾讯插件的部分保留其 MIT 版权声明。
