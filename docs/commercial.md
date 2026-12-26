# 商用接入

## 使用渠道

“设置 → 模型连接”支持 ChatGPT 套餐、自有 API Key 和 Nexo 平台 API。前两种由各自的服务商管理用量。Nexo 平台支持管理员发放的账户凭证，用户在同一处查看服务端余额、模型用量和换算价。桌面端只保存凭证到系统钥匙串。可购买的套餐和支付渠道需单独开通。

ChatGPT 当前使用 OpenAI 为开源客户端提供的本机授权流程。按照 OpenAI 的接入说明，商业和私有客户端的开放范围取决于合作资格。确认实际发行方式与参与资格后，用符合条件的账户在普通聊天中完成一次推理，再到该账户的用量页核对。登录身份、允许使用套餐以及完成一次计量是三个独立的结果。[OpenAI 接入说明](https://developers.openai.com/siwc/quickstart) · [ChatGPT 套餐账户用量](https://help.openai.com/en/articles/20001542-using-your-chatgpt-plan-in-other-apps-and-sites)

## Nexo Token 换算

费率版本 `2026-11-26.1`。100 万 Nexo Token 折合 ¥1。表中每列是 **1,000 个对应类别的模型 token** 消耗的 Nexo Token。输入仅含未命中缓存的部分。

| 模型 | 输入 | 缓存命中 | 输出 |
| --- | ---: | ---: | ---: |
| DeepSeek Flash | 1,100 | 22 | 4,400 |
| DeepSeek V4 Pro | 4,950 | 165 | 14,850 |
| Qwen3.8 Flash | 880 | 0 | 2,970 |
| Qwen3.8 Max | 13,200 | 0 | 39,600 |

DeepSeek 表中为空闲价。北京时间周一至周五 09:00–12:00、14:00–18:00 价格加倍，中国法定节假日按空闲价。每次请求开始时冻结费率，2027 年以后的节假日日历待确认时采用空闲价。当前正式模型名是 `deepseek-flash`。[DeepSeek 官方模型与价格](https://api-docs.deepseek.com/zh-cn/quick_start/pricing/)

平台采用中国内地人民币公布价加 10%，Qwen3.8 的自动缓存命中费用由平台承担。账本保留千分之一个 Nexo Token 后累加。例如，DeepSeek Flash 空闲时输入 1,000 个模型 token，400 个命中缓存，输出 200 个，共用 1,548.8 个 Nexo Token。[阿里云北京模型价格](https://help.aliyun.com/zh/model-studio/model-pricing) · [阿里云上下文缓存](https://help.aliyun.com/zh/model-studio/context-cache)

## 启用平台服务

1. 在受控的 Node.js 24 服务端准备一个私有目录。生成至少 32 个随机字节，将其 base64url 编码后加上 `nexo_` 前缀作为账户凭证，凭证通过私密渠道发给用户。配置中的 `tokenSHA256` 是对完整凭证 UTF-8 字符串计算的 SHA-256 小写十六进制。供应商密钥保存在服务端环境变量 `DEEPSEEK_API_KEY` 和 `DASHSCOPE_API_KEY` 中。
2. 配置 JSON 包含 `port`、`database`（账本绝对路径）、`accounts`（数组，每项含唯一 `id`、`tokenSHA256` 和整数 `limitCredits`）。`limitCredits` 是管理员分配给此账户的累计 Nexo Token 上限。确保目录只对该服务用户开放。
3. 在仓库根目录运行 `node services/managed-api/server.cjs /absolute/path/to/config.json`。服务监听 127.0.0.1，生产流量通过管理员配置的 HTTPS 反向代理接入。妥善备份 SQLite 账本（包含 WAL），避免把认证头或请求正文记入代理日志。
4. 构建桌面版时设置 `NEXO_MANAGED_GATEWAY_URL` 为网关 origin，再运行原有构建流程。签名应用携带此服务地址。客户端也支持在开发进程环境中提供此变量，回环地址允许 HTTP。在设置里输入 Nexo 账户凭证，验证后选择平台模型。
5. 网关按输出上限及保守输入估算预留额度，实际结算只读取上游的输入、缓存、输出计量。网络重试复用请求编号，10 分钟内可重放加密保存的结果。并发相同请求、已过期的重放和待对账事件都不会第二次执行。用户清空本机统计不会改变服务端账本。
6. 用量不全或供应商连接中断时，查看 `node services/managed-api/reconcile.cjs CONFIG list`，核实供应商原始回执后执行 `node services/managed-api/reconcile.cjs CONFIG settle ACCOUNT REQUEST EVIDENCE.json`。凭据包含 `account, requestId, model, upstreamID, usage`。网关记录已取得的供应商回执编号，同一供应商的每个编号只能结算一笔。账户面板单列预留待结算的额度。无法核实、决定由平台承担费用时使用 `waive`，凭据中写入 `account, requestId, model, waive: true`。每次只处理指定的待对账请求。

## 支付传递入口

`app/commercial/payment-events.cjs` 是服务端接入模块，**不注册到桌面 RPC**。`createPaymentReceiver({verifyNotification,transaction})` 支持支付宝、微信、银行卡与商店渠道的统一到账事件。

服务端先创建订单，绑定账户、商品、金额、币种和待发权益。渠道适配器验证签名、商户/应用身份和到账状态，必要时主动查单。事务适配器的 `claimTransaction(channel, transactionId, orderId)` 以渠道和交易号为唯一键，返回已绑定的订单 ID。接收器在同一事务中核对该订单、发放权益、标记到账并记录事件。数据库须为订单、渠道交易和事件提供唯一约束与并发保护。事务失败时，交易绑定和权益发放一并回滚。

Plus/Pro 续费为新的周期订单；套餐和额度由订单商品配置产生，不能相信客户端或通知里的“赠送额度”。支付成功跳转页仅显示结果，不能触发充值。退款、拒付、撤销、补单和周期刷新均需服务端对账流程；上架前接入真实账户、持久账本、支付渠道验签及永久授权验证，再开放购买界面。

Mac App Store 当前构建尚未接入 StoreKit，桌面端的网页结账入口在该构建中关闭。若面向消费者销售应用内推理额度，需按目标商店地区核实适用条款和已获授权的例外，再验证内购商品、交易签名、退款和权益恢复。Apple 要求通过内购购买的点数不得过期。平台累计显示的已用额度与订单应各自保留可对账的记录。[Apple 审核指南 3.1](https://developer.apple.com/app-store/review/guidelines/#payments)
