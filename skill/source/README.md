# 微信渠道：方法与源码（给其他 Grok Bot 用）

这套方案让**机主自己的个人微信**和某个 Grok Bot 对话。运行时路径是独立的 Node.js 中继 `wechat-relay`，按腾讯公开的 iLink Bot 协议收发文本，再把允许的文本 POST 到 Grok Bot 的 webhook 例行任务「微信消息回复」。

它**不依赖 OpenClaw gateway**。上游官方插件 `@tencent-weixin/openclaw-weixin` 只作为协议出处和参考源码放在 `vendor/`，见该目录说明。

中继默认不访问任何主机。只有设置了 `ILINK_BASE_URL` 才会连接微信后端。仓库测试全部使用本机模拟服务。

## 本目录内容

| 路径 | 说明 |
| --- | --- |
| `../../`（仓库根目录） | 中继源码、测试、LICENSE、NOTICE（**不含** `data/` 登录态和密钥） |
| `routine-prompt.example.md` | 例行任务「微信消息回复」的提示词模板 |
| `wechat-mode.example` | 模式文件示例，内容为 `shared` |
| `examples/eric_webhook.example.json` | webhook 填写格式（占位符，不是真实地址或密钥） |
| `examples/wechat-convo.example.jsonl` | 共享模式对话日志的格式示例（虚构句子，不是真实聊天） |
| `docs/ilink-protocol_zh_CN.md` | iLink 协议说明，便于理解中继行为 |
| `vendor/` | 官方插件与 CLI 的 npm 元数据与出处说明（原包不随本仓库分发，可从 npm 下载） |

## 这套东西当初是怎么接上 Grok Bot 的

1. 中继放在 Grok Bot 那台电脑的 `/workspace/wechat-relay`（回复接口只监听 `127.0.0.1`，所以中继和助手必须在同一台机器）。
2. 在 Grok Bot 应用里创建一条名为「微信消息回复」的例行任务，触发器类型为 **webhook**。提示词见 `routine-prompt.example.md`。
3. 打开该例行任务面板，复制 **webhook URL** 和 **sender key**（密钥只出现在面板里，不要写进对话或 git）。写入中继的 `data/secrets/eric_webhook.json`，格式见示例。真实环境里 URL 主机是 `api2.cursor.sh`，路径以 `/automations/webhook/` 开头。
4. 设置 `ILINK_BASE_URL=https://ilinkai.weixin.qq.com`，运行 `node login.mjs`，用**机主自己的微信**扫终端或 `data/login-qr.png` 里的二维码。成功后，扫码人的 `ilink_user_id` 成为唯一允许名单；其他人的消息会被丢掉。
5. `bash bin/run.sh start` 启动中继。中继把允许的文本 POST 到上述 webhook；HTTP 200 表示助手已收下，同一条微信消息只会生成一个 `job_id`。
6. 被叫醒的例行任务根据 `job_id` 用 `node reply.mjs <job_id> <回复文件>` 把正文交回中继，中继再发到微信。
7. 模式文件 `/workspace/wechat-mode.txt` 只写一行：`shared` 或 `independent`。共享模式还会使用对话日志，见下一节。

## 模式文件与共享对话日志

`/workspace/wechat-mode.txt`：

- `shared`：微信和 Grok Bot 应用是同一段对话。
- `independent`：两条线互不读取对方上下文。

**不要把真实的 `wechat-convo.jsonl` 拷进本包或交给别人。** 日志格式如下（每行一个 JSON 对象）：

```json
{"t": "2026-01-01T01:00:00.000Z", "from": "user(微信)", "text": "……"}
```

| 字段 | 含义 |
| --- | --- |
| `t` | ISO-8601 时间。实践里入站多是 UTC（带 `Z`）。个别旧行可能用 `time` 而不是 `t`，新写入请统一用 `t`。 |
| `from` | `user(微信)` / `Eric(微信)` / `user(App)` / `Eric(App)`，表示渠道和角色。把 `Eric` 换成该 Bot 的名字也可以，但同一套日志里要前后一致，并在提示词里写明。 |
| `text` | 那一条的正文 |

共享模式下的约定（请同时写进「微信消息回复」提示词，以及主对话里 Bot 自己的行为规则）：

- 在 **Grok Bot 应用**里回答之前，先读近期的 `wechat-convo.jsonl`，避免两边各说各的。
- 应用里有值得记住的一轮对话后，追加两行：`user(App)` 与 `Eric(App)`，这样微信例行任务下次也能看到。
- 只在用户提问的渠道回复：微信来的只回微信，应用来的只回应用。

示例见 `examples/wechat-convo.example.jsonl`，其中句子是虚构的。

## 在另一台 Grok Bot 的电脑上安装

环境：Node.js 24+（ESM，中继无运行时 npm 依赖）。助手和中继必须在同一台机器。

### 1. 放置中继

把 `wechat-relay/` 拷到例如 `/workspace/wechat-relay`。不要把本包里没有的 `data/` 从别人机器上拷过来。

### 2. 创建 webhook 例行任务

在该 Bot 的 Grok Bot 应用中：

1. 新建例行任务，名称「微信消息回复」（或你自己的名字，提示词里保持一致即可）。
2. 触发器选 webhook（`{ "type": "webhook" }`）。
3. 粘贴 `routine-prompt.example.md` 里的提示词，并改成你的路径、Bot 名字。
4. 在例行任务面板复制 webhook URL 和 sender key。

### 3. 填写助手 webhook（密钥自备）

```bash
mkdir -p /workspace/wechat-relay/data/secrets
chmod 700 /workspace/wechat-relay/data /workspace/wechat-relay/data/secrets
```

新建 `data/secrets/eric_webhook.json`，权限 `600`：

```json
{
  "url": "https://api2.cursor.sh/automations/webhook/<YOUR_WEBHOOK_ID>",
  "key": "<YOUR_WEBHOOK_SENDER_KEY>"
}
```

把占位符换成面板里复制的值。中继会这样投递：

```http
POST /automations/webhook/<id>
Authorization: Bearer <key>
Content-Type: application/json

{"job_id":"job_…","from":"<ilink_user_id>","text":"你好","received_at":"2026-01-01T00:00:00.000Z"}
```

只有 HTTP 200 表示收下。网络错误、408、429、5xx 会退避重试；其它状态视为拒绝，不再重试。

### 4. 登录微信

```bash
cd /workspace/wechat-relay
export ILINK_BASE_URL=https://ilinkai.weixin.qq.com
node login.mjs
```

用机主微信扫码。可选环境变量、健康检查、回复 HTTP 状态码等，见 `wechat-relay/README.md`。

### 5. 启动中继

```bash
bash bin/run.sh start
bash bin/run.sh status
# GET http://127.0.0.1:8787/healthz 应返回 {"ok":true,...}，不需要令牌
```

允许名单为空时进程会以状态码 2 退出，不会开始轮询。首次成功启动会生成 `data/secrets/reply_token`，供 `reply.mjs` 使用。电脑重启后需要再执行 `bin/run.sh start`（或自己加开机拉起）。

### 6. 模式与日志

```bash
echo shared > /workspace/wechat-mode.txt    # 或 independent
# 共享模式：日志文件一开始可以是空的，由例行任务和主对话按格式追加
touch /workspace/wechat-convo.jsonl
chmod 600 /workspace/wechat-mode.txt /workspace/wechat-convo.jsonl
```

建议把共享模式的读写约定也写进该 Bot 的长期规则，这样应用侧对话同样会维护日志。

### 7. 自测

```bash
cd /workspace/wechat-relay
node --test
```

再用机主微信发一条短消息，确认例行任务被叫醒，且回复回到微信。

## 接收方必须自己准备的密钥

这些东西**不会、也不应**出现在本包里：

- Grok Bot webhook URL（含 id）和 sender key
- 登录后的 `data/secrets/bot_session.json`（bot token、ilink 用户 id）
- `data/secrets/reply_token`、`context_tokens.json`
- `data/allowlist.json`、游标、任务文件、二维码、会话库、对话日志

全部由接收方在自己的电脑上登录和创建例行任务后重新生成。

## 许可

`wechat-relay` 为 MIT。版权为 Tencent 与 Eric WeChat relay authors。`src/ilink/` 下部分文件改编自 `@tencent-weixin/openclaw-weixin` 2.4.10，请保留 `LICENSE` 与 `NOTICE`。官方插件与 CLI 同样是 MIT（Copyright Tencent），见 `vendor/` 内各自的 LICENSE。
