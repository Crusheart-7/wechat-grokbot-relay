---
name: 微信渠道接入
description: >-
  Use when a Grok Bot needs to connect, reinstall, reply through, or shut down
  the owner's personal WeChat channel via the bundled wechat-relay (iLink
  long-poll relay plus a webhook routine), e.g. installing it for another Grok
  Bot or a student template. Only when the owner asks.
---
# 微信渠道接入（个人微信 ↔ Grok Bot）

让**机主自己的个人微信**和这个 Grok Bot 互发文本。一个 Node.js 中继程序 `wechat-relay` 在 Bot 的电脑上运行：它按腾讯公开的 iLink Bot 协议长轮询收消息，把允许的文本 POST 到一条 **webhook 触发的例行任务**来叫醒 Bot；Bot 回复时调用 `reply.mjs`，中继再把文字发回微信。不需要 OpenClaw，也不需要公网入口。

源码随本技能附带。在这个公开仓库里，中继本体在**仓库根目录**（`src/`、`test/`、`bin/` 等），配套文件在本技能目录的 `source/` 下（技能压缩包里中继在 `source/wechat-relay/`）。`source/routine-prompt.example.md` 是例行任务提示词；`source/examples/` 是格式示例；`source/docs/ilink-protocol_zh_CN.md` 是协议说明；`source/vendor/` 是腾讯官方插件的出处说明和 npm 元数据，作参考，运行不需要。

## 先记住

- **只在机主明确要求时**安装、登录或启动。技能装上了不等于渠道要打开。机主之前关过微信渠道的，不要自行恢复。
- 中继和 Bot 必须在**同一台电脑**上，回复接口只监听 `127.0.0.1`。
- 需要 Node.js 24 或更高，中继没有 npm 运行时依赖。
- 只用机主本人的微信扫码。扫码人成为唯一允许名单，其他人的消息会被丢掉。
- 任何登录态、bot token、webhook URL 和 sender key、`reply_token`、对话日志都不写进聊天、技能或 git。
- 只处理文本消息。

## 一、放置中继

```bash
node --version            # 需要 v24 以上
mkdir -p /workspace/wechat-relay
# 本仓库：仓库根目录就是中继；技能压缩包：<本技能目录>/source/wechat-relay/
cp -a <中继源码目录>/. /workspace/wechat-relay/
cd /workspace/wechat-relay
node --test               # 全部通过再继续；测试只用本机模拟服务，不连微信
```

不要从别的机器拷 `data/` 目录过来，登录态要在本机重新生成。

## 二、建 webhook 例行任务

在 Grok Bot 应用里新建一条例行任务：

1. 名称「微信消息回复」。
2. 触发器选 **webhook**。
3. 提示词粘贴 `source/routine-prompt.example.md`，把路径和 Bot 名字改成实际的。
4. 在该例行任务的面板里复制 **webhook URL** 和 **sender key**。这两个值不要贴进聊天。

## 三、填写 webhook 密钥文件

```bash
cd /workspace/wechat-relay
mkdir -p data/secrets
chmod 700 data data/secrets
```

新建 `data/secrets/eric_webhook.json`，权限 `600`，格式见 `source/examples/eric_webhook.example.json`：

```json
{
  "url": "https://api2.cursor.sh/automations/webhook/<YOUR_WEBHOOK_ID>",
  "key": "<YOUR_WEBHOOK_SENDER_KEY>"
}
```

用面板里的真实值替换占位符。如果 Bot 没法自己读到面板里的值，就请机主自己填这个文件。

## 四、扫码登录微信

```bash
cd /workspace/wechat-relay
export ILINK_BASE_URL=https://ilinkai.weixin.qq.com
node login.mjs
```

二维码会画在终端，同时写到 `data/login-qr.png`。把这张图发给机主，请机主用**自己的微信**扫。手机上若出现数字，按提示输入。成功后登录态写入 `data/secrets/bot_session.json`，扫码人写入 `data/allowlist.json`。

## 五、启动中继

```bash
cd /workspace/wechat-relay
ILINK_BASE_URL=https://ilinkai.weixin.qq.com bash bin/run.sh start
bash bin/run.sh status
curl -s http://127.0.0.1:8787/healthz     # 应返回 {"ok":true,...}
```

- 允许名单为空时进程以状态码 2 退出，说明还没登录。
- 首次成功启动会生成 `data/secrets/reply_token`，供回复用。
- 启动时如果没设 `ILINK_BASE_URL`，中继会用登录时保存的地址；登录时拿到的地址也没有，才会拒绝连接微信后端。命令前带上它最稳妥。
- 电脑重启后中继不会自己起来，需要再执行一次 `start`。

## 六、共享或独立模式

```bash
echo shared > /workspace/wechat-mode.txt      # 或 independent
touch /workspace/wechat-convo.jsonl
chmod 600 /workspace/wechat-mode.txt /workspace/wechat-convo.jsonl
```

- `shared`：微信和 Grok Bot 应用是同一段对话。两边回答前都先读 `/workspace/wechat-convo.jsonl` 近期记录；每轮结束后追加两行，一行用户、一行助手。每行是一个 JSON：`t`（ISO-8601）、`from`（`user(微信)` / `<Bot名>(微信)` / `user(App)` / `<Bot名>(App)`）、`text`。建议把这条读写约定也写进 Bot 的长期规则。
- `independent`：两条线互不读取对方上下文。

无论哪种模式，只在用户发问的那个渠道回复。

## 七、收到微信消息后怎么回

例行任务被 webhook 叫醒时，`<webhook_event>` 里有 `job_id`、`from`、`text`、`received_at`。同一个 `job_id` 只处理一次。

```bash
cd /workspace/wechat-relay
# 把回复正文写进文件，例如 /tmp/wx-reply-<job_id>.txt
node reply.mjs <job_id> /tmp/wx-reply-<job_id>.txt
```

`reply.mjs` 自己读 `reply_token`，不要把令牌写进命令行或打印出来。

| 结果 | 含义 |
| --- | --- |
| 200 / 「已提交回复」 | 已发到微信，或这条任务已经发过 |
| 401 | 令牌不对 |
| 404 | 没有这个任务 |
| 410 | 任务已过期（默认 24 小时） |
| 409 / 502 `ambiguous_send` | 结果不明确，**不要自动重发**，否则微信可能收到两条 |
| 502 `send_failed` | 微信明确拒绝，可以再提交一次 |

## 八、自测

请机主在微信里给 Bot 发一条短消息，确认「微信消息回复」例行任务被叫醒，并且回复回到了微信。

## 关闭渠道

机主要求关闭时：

```bash
cd /workspace/wechat-relay && bash bin/run.sh stop
```

再暂停「微信消息回复」例行任务。若机主要求断开凭据，删除 `data/secrets/`、`data/allowlist.json`，并轮换该例行任务的 webhook 密钥。之后恢复必须重新扫码。

## 许可

`wechat-relay` 为 MIT，版权属 Tencent 与 Eric WeChat relay authors；`src/ilink/` 部分改编自 `@tencent-weixin/openclaw-weixin` 2.4.10。转交时保留 `LICENSE` 与 `NOTICE`。
