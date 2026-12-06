# Changelog

## 0.2.9 — 2026-12-06

**推理链路（chat/completions）的 401 VPN 风控不再误标账号**
（[#13](https://github.com/aqiu817/magpie-deepaicode/issues/13)
lwj19959632901-alt 的第二轮复现与定位）：

- 0.2.8 只覆盖了 `models()` 与额度/签到路径；推理请求的 401 由 loader 的
  `guardResponse` 返回，不带 `X-Magpie-Sign-In` 头——magpie core 的
  `notePluginSignIn` 头缺失时按状态码默认把账号标成登录失效，用户侧就是
  "重登 → 一用就掉 → 再重登" 的死循环。本版补齐：`guardResponse` 识别出
  上游 VPN 拒绝（体带 "not available with a VPN" 或 `code`/`type` 为
  `not_available`）时，加 `X-Magpie-Sign-In: kept`（不标账号），并把错误体
  改写为带中英指引的可读文案（换住宅出口，无需重登）。
- 判别信号统一到 `src/vpn-signal.mjs`（文案正则 + code 集合），`describeError`
  / `models()` / `guardResponse` 三处共用，杜绝各自漂移。
- 普通 `auth_required` 401 仍保持无头，core 按状态码标账号的语义不变。
- README 排查表补一行：同一把 key 住宅出口 `auth_required`、机房出口
  `not_available`——闸门按出口 IP 分流，与 key 是否有效无关。
- 测试 85 → 89（guardResponse VPN/普通 401 分叉、isVpnBlockedBody、判别
  对账）。

## 0.2.8 — 2026-12-03

**401 文案透传**（回应 [#13](https://github.com/aqiu817/magpie-deepaicode/issues/13)，
上游 2026-12 起对数据中心/代理出口 IP 的注册用户返回
`401 "DeepAI is not available with a VPN..."`）：

- **401 带 VPN 文案时透传上游原话并给出指引**，不再笼统报"登录已失效"，
  也不再让 magpie 把账号标记成已退出（`signIn: "kept"`）——VPN 风控下
  重新登录救不了 IP 风控，只会白折腾。经 magpie core 源码核实：VPN 判定
  挂在 key 校验成功之后、按出口 IP 对注册用户打分（假 key 仍是普通
  `auth_required`），换桌面端同款头伪装无效，web 主站同出口不受影响。
- **按上游 `code`/`type` 识别**（`not_available`）：第二位报告者
  lwj19959632901-alt 的独立复现（Vultr 机房段，同 key `/models` 200、
  `/get_usage_summary` 200、仅 `/theos` 401）指出上游 VPN 拒绝的错误体是
  **顶层平铺** `{message, type, code}`（非 OpenAI 风格 `{error:{...}}` 包一层），
  此前解析拿不到 `code`——`parseErrorPayload` 已补顶层 `type/code` 采集，
  判别词之外再认 `code`，上游文案若变仍能识别。
- **缓解**：换住宅性质的出口（家宽/商宽 ISP）；`desktop_auth/exchange`
  登录端点不受该风控影响，重新登录链路不受影响。
- **附带发现**：上游对**无 key 的 `GET /models`** 回 `405 method_not_allowed`
  （12 月新形态；带 key 的 GET 仍 200，POST 会被 WAF 403 HTML——不要改 POST）。
  车道探测遇 405 也按车道信号跳过（与 426 同权），新旧形态过渡期都安全；
  探测对非 426/405 的错误仍立即退回默认车道，真实请求不受影响。
- 测试 84 → 85（VPN 文案/code 判别 5 项 + 405 探测容错）。
- 本版起插件协议改为 Apache-2.0（旧 npm 版本 MIT 不可改，随本次发布自然生效）。

## 0.2.7 — 2026-11-26

**图像输入修复**（回应 [#8](https://github.com/aqiu817/magpie-deepaicode/issues/8) 与
DeepAICode2API 的对照实验，致谢 Makuraryu 的追问）：

- **根因找到**：上游 `/deepai_code/chat/completions` **不接受图与文字混在同一段
  content**（标准 OpenAI 多模态形态）——混合段会被拒绝或静默剥图。桌面端 pi
  runtime 从不发混合段：带图消息的 content 只有图，文字在相邻消息里。
  此前 0.2.6 及更早版本透传混合段，导致"模型看不到图 / 编造内容"。
- **修复**：loader 新增 `splitMixedImageMessages`——chat `messages` 与 responses
  `input` 里的混合段就地拆成**图一条 + 文字一条**（图在前），文字为裸字符串时
  归一为 `{type:"text"}` 对象。纯图段、纯文本段、字符串 content 不动。
- 实测：拆分形态下模型能真实描述图内容（形状/颜色/位置/OCR 逐字母）；
  混合段形态下 `prompt_tokens` 只有 ~200（图被上游剥掉），拆分后 ~300+（图真进模型）。
- **如实说明**：上游对拆分形态也**不是 100% 稳定**（偶发仍剥图），这是上游
  服务端问题；但修复把成功率从"基本不可用"提升到"多数请求成功"。
- 测试 71 个（+8：拆分边界、裸字符串形态、responses input、端到端整形）。

**输入字节护栏**（[#12](https://github.com/aqiu817/magpie-deepaicode/pull/12)
QingLong-C 的方案，经 maintainer 复核后并入）：

- **可选护栏 `maxInputBytes`**（默认 `0` 关闭）：外发请求 JSON 的 UTF-8 字节上限
  （按整形后实发计，含补写的 system / instructions、历史、工具与图片）。超限本地
  `400 context_length_exceeded`——不截断、不打上游、不触发车道探测。
  针对 issue #11（上游对超长输入静默压缩、中段丢失）的本机防线：字节数不是
  token 数，护栏不修复上游、也不自动压缩会话；启用后非字符串请求体直接拒绝，
  避免绕过检查。
- **端点带 query string 也整形**：`shapeRequestBody` 此前按整条 URL 尾巴匹配，
  `/chat/completions?beta=1` 这类带查询串的端点会漏掉 system / instructions 补齐
  与混合段拆分；改为按 URL `pathname` 判定。
- **车道探测惰性化**：`createLoader` 不再在构造时立即发起车道探测，首次 fetch
  才探测（缓存 Promise 不变）。护栏拒绝的请求不会再触发对上游的探测请求。
- 文案走 i18n（中英），测试 71 → 78（护栏 6 + query-string 整形 1，迁移自 #12
  并适配本项目 i18n 与混合段拆分）。

**满额额度窗口显示“剩余额度未知”的修复**
（[#10](https://github.com/aqiu817/magpie-deepaicode/pull/10) keuio 的方案，
经 maintainer 对照 magpie core 源码核实后并入）：

- **`buildDirectUsage` 现在同时发送 `used`（已用百分比）**：`granted > 0` 时
  窗口带 `used = (granted - balance) / granted * 100`。此前满额窗口只发
  `amount: 0`，而 magpie core 的 `quotaOfPlugin` 把 `amount = 0` 当作
  "窗口还没给计数"（core 原话：*An amount of 0 is what a count left out
  reads as*），把窗口退化成 text-only，`allowanceOf` 在路由时直接跳过——
  满额账号（剩 78 / 78 theos）于是显示"剩余额度未知"。
- `used` 是从厂商真实读数（balance/granted）算出的百分比，不是编造读数；
  满额 78/78 → `used: 0`，部分使用 39/78 → `used: 50`，UI 的 `display` 与
  `resetsAt` 不变。`granted = 0`（未发放）时仍然不发，保持"没读数"语义。
- 测试 78 → 79（满额/部分使用/未发放三类断言，迁移自 #10 并适配
  normalizeAllowance 路径）。

## 0.2.6 — 2026-11-23

回应 [issue #11](https://github.com/aqiu817/magpie-deepaicode/issues/11)（目录 1M vs 实测截断）：

- **兜底快照同步上游真值**：`FALLBACK_MODELS` 从 2026-11-08 的 18 个（写死 1M
  contextWindow）更新为 2026-11-23 实测的 27 个（上游已全线自降 **320k**，
  `glyph-cluster` 256k），快照日期同步。此前该 1M 值只影响 fallback 路径
  （未登录 / 目录请求失败时）；正常路径一直以动态目录为准，上游降值后即跟随。
- 真机复核（免费档，needle-in-head 爬梯 30k→100k + head/mid/tail 位置对照）：
  超过约 45k 后上游**不是线性截断**，而是把请求压缩成约 2k tokens 的摘要再喂给
  模型——头部与尾部内容可存活、中部丢失（`prompt_tokens` 钉在 ~2000 而非
  报告者测到的 ~40k；其 40k 数据更接近"上游按 40k 硬裁"的旧形态或另一条链路）。
  **结论不变：上游实际可用的有效上下文远小于目录声明（320k 也不可信），长会话
  的中段内容会被静默压缩丢失。** 插件层无法修复上游行为，快照与动态目录已按
  上游声明对齐。

## 0.2.5 — 2026-11-19

回应 [issue #9](https://github.com/aqiu817/magpie-deepaicode/issues/9)（长对话 `200 + unexpected EOF`）：

- **SSE 截断检测**：流式响应现在包一层透传检查——主路径逐字节原样（不缓冲、
  延迟不增加），只保留尾部 4 KiB 窗口；流关闭时若无 `[DONE]` 也无任何
  `finish_reason` 帧，在流尾注入一条
  `data: {"error":{...,"code":"unexpected_eof"}}` 事件再关闭。严格客户端
  （OpenCode 等）会把该回合判为失败，而不是把半截回复当成"成功"存档。
- 说明：该截断在报告者的环境里根因是**本地代理中途重置连接**（geo-block 网络层），
  插件无法阻止断流本身，但能把"静默的半截成功"变成"显式的失败"。
- 非流式（`content-type: application/json`）响应不检查，行为不变。

## 0.2.4 — 2026-11-14

上游把 `/deepai_code/models` 从免鉴权改成了**要求 `Api-Key`**（无 key 直接 401）。
旧版插件拉目录不带 key → 401 → 被当作"登录失效"，magpie 把正常账号标记成已退出。
本版把 key 贯穿进所有目录相关请求：

- **拉目录带 key**：`provider.models` → `getDirectModels` 现在携带 `Api-Key`。
- **车道自动探测带 key**：`laneVersion: "auto"` 的 `/models` 探测同样带 key
  （401 不是车道信号，遇到即退回默认车道，由业务请求暴露真正的鉴权问题）。
  额度、签到、loader、登录验活里的探测调用点同步更新。
- 探针脚本 `scripts/probe.mjs` 的 models 步骤也带上 key。
- 401 → `signIn: "expired"` 的语义保持不变：现在只在 key 真的失效时触发。
- 测试更新：models 请求断言携带 Api-Key、车道探测断言 key 透传（63 全绿）。

## 0.2.3 — 2026-11-08

- 额度查询缓存时长上调：成功与错误均 **10 分钟**（0.2.2 为 60s/5min——magpie 面板
  最短 5 秒一刷，10 分钟上限把 `/theos` 的频率压到最低，面板想要零请求可设"关闭"）。
- 0.2.2 已在 npm 标记 deprecated（安装时会提示升级到本版）。

## 0.2.2 — 2026-11-08

降低对上游 `/theos` 的请求频率，并把"当日签到上限"从红色报错改成中性展示：

- **额度查询进程内缓存**：成功结果 60s、其他错误 5 分钟内直接复用
  （magpie 面板刷新很频繁，之前每次刷新都打一次上游）。
- **"签到次数超限"（403）长锁定**：命中 `restarted its check-in too many times`
  后 6 小时内**完全不再请求** `/theos`（额度与签到共用一把锁），面板改显示
  "今日签到次数已达上游上限，额度窗口明日恢复"——不再是红色报错。
- 签到真正领到（`claimed`）时清除额度缓存，下一次额度查询立即反映新额度。
- 测试 61 → 63（缓存命中、403 锁定展示与签到跳过）。

## 0.2.1 — 2026-11-08

上游于 2026-11-07 起对请求做“客户端形状”校验，旧版插件全线 426/400（issue #1/#2）。
本版按两次外部甄别（[#3](https://github.com/aqiu817/magpie-deepaicode/pull/3) mun0602、
[#5](https://github.com/aqiu817/magpie-deepaicode/pull/5) Kling0012，感谢！）合并修复，
并经本机甄别实验定案（2026-11-08 实测）：

- **显式 `User-Agent: magpie-deepaicode/<version>`**（所有直连请求）：Node 宿主的
  undici fetch 默认发 `user-agent: node`，上游 WAF 对 /chat/completions 直接
  `400 "This request is not one DeepAI Code sends."`；Bun 宿主 / curl 不受影响，
  显式 UA 对两者都无害。
- **车道默认改为 `laneVersion: "auto"`**：`/models` 免鉴权且对车道值做白名单校验
  （实测 `2`/`4` → 200，`5` → 426），插件按 `["4","5","6","8","12","3","2"]` 顺序
  探测取第一个受理值并进程内缓存——上游再升车道时自动跟进，无需发版。
  显式值（如 `"4"`）原样生效、不探测。默认值即上游当前要求的 **lane 4**。
- **`X-DeepAI-Code-Instance`**：每进程随机 32 hex（同桌面端），所有直连请求携带。
- **请求体整形**：chat/completions 的 `messages` 首条必须是 `system`/`developer`、
  `/responses` 必须带非空 `instructions`，缺失时插件自动补一条最简
  `"You are a coding agent."`，不改已有内容。
- 换码（`/desktop_auth/exchange/`）超时 20s → 45s（弱网/代理链路下上游偶尔超过 20s）。
- 兜底模型快照 14 → **18**（新增 `glyph-cluster`、`gemini-4-argon`、`muse-spark-1.3`、
  `muse-wonder`；`claude-opus-5-5`/`claude-fable-5-1`/`gpt-6-astra` 的 maxTokens
  调整为 64000/64000/128000），快照日期 2026-11-08。
- 测试 54 → 61（UA/实例头、车道探测缓存与退回、请求体整形分支）。

升级提示：直接更新插件即可，无需改任何选项；已登录账号保持登录状态。

## 0.2.0 — 2026-11-07

按 magpie 社区收录要求（PR #805 审查意见）做出的重要变更：

- **移除"每账号派生指纹"**（`machineMode: "account"`，`uuidv5(sha256(key))`）。
  插件现在只发送**真实设备指纹**（SMBIOS UUID / `MachineGuid` / IOPlatformUUID /
  `/etc/machine-id`），哈希方式与桌面端一致。同一设备上的多个账号共享该设备的一次
  每日免费额度——这是 DeepAI 的设备配额设计，插件不做绕过。
- **移除本机网关（DeepAICode2API）模式**：登录项与 `showGatewayLogin` / `gatewayUrl` /
  `gatewayKey` / `gatewayAdmin` 选项、池级额度（`/admin/api/accounts` 聚合）与池签到
  （`/admin/api/checkin`）全部删除；`src/gateway.mjs`、`scripts/mock-gateway.mjs` 移除。
  插件只保留直连上游一种模式。自己账号的三路登录（浏览器 / 桌面端凭据 / API Key）不变。
- **修复 debug 日志泄密**：`debug: true` 时登录过程只记录"哪些字段有值"（字段名），
  绝不打印 Key / 管理密码等内容；新增回归测试。
- 登录不再在 metadata 里保存 `machineMode` / `machineId`。
- 403（`/theos` 验活）文案改为"登录已失效"（原误用"缺少 Key"）。
- 文档同步：README（中/英）、PROTOCOL.md 移除网关章节；测试 75 → 54（网关用例移除）。

升级提示：0.1.x 的网关账号需要在 magpie 里重新以三路方式之一登录；已登录的直连账号
不受影响（额度键从"派生指纹"变为"真实设备指纹"，单账号用户的每日额度行为不变）。

## 0.1.1 — 2026-11-06

- 登录方式重排：**浏览器登录（推荐）→ 读取本机凭据 → 粘贴 API Key**。
- "本机 DeepAICode2API"登录方式**默认隐藏**，用 `showGatewayLogin: true` 打开（排在最后）。
- 默认模式改为 `direct`；`config` 钩子声明的供应商 `api` 随之指向直连基地址。
- 新增 `icon.svg`（供仓库 / 社区 registry 引用）；npm 包版本升到 0.1.1。

## 0.1.0 — 2026-11-06

首个版本，双模式供应商插件。

- 供应商 `deepaicode`，模型写作 `deepaicode/<model>`；目录动态拉取，2026-11-06 快照兜底（14 个模型）。
- **gateway 模式（默认）**：本机 DeepAICode2API；`/health` 免鉴权发现；可选网关 Key 与管理密码；池级额度聚合；`/admin/api/checkin` 签到。
- **direct 模式**：`api.deepai.org`；四种登录中的三种（桌面端凭据 / 粘贴 Key / 浏览器 + localhost 回调）；每账号独立机器指纹（`uuidv5(sha256(key))`，可切 `device`）。
- 错误语义：`409 session_busy` → 429（`Retry-After` 夹 30s）；`403 email_unverified` → `X-Magpie-Sign-In: expired`；`426` 不标记账号；`302` 不跟随 → 401；网关池空 503 → 429。
- 模型映射：`theosPerRequest == "0"` → `free: true`；premier → `rate`；`gpt-6-astra` 带模型级 `provider.npm` 覆盖（Responses）。
- 会话粘性：`chat.headers` 注入 `X-Session-Affinity`。
- 工具：`scripts/probe.mjs`（脱敏取证）、`scripts/mock-gateway.mjs`（离线网关）、69 个单测。

首版曾列为待验证的项（除最后两项外均已完成，见下）：

- 有可用 DeepAI 账号时的 chat/streaming、工具调用、图片输入；
- `reasoning` 字段是否需要补写 `reasoning_content`；
- magpie 对"模型级 npm 覆盖"的支持（`gpt-6-astra`）；
- 浏览器登录 `desktop_auth` 的 `state`/`port` 校验细节。

### 真机回归结果（2026-11-06 晚，已在 0.1.0 上补测）

真实账号（桌面端已登录）+ 本地编译的参考网关，逐项结果：

| 项目 | 结果 |
|---|---|
| 网关模式登录 / 目录 / 额度 / 签到 | ✅ 14 模型；池 1/1；`剩 200 / 200 theos`；checkin `done` |
| 直连模式登录（读桌面端凭据） | ✅ 账号名已脱敏；`剩 200 / 200 theos` |
| chat（网关 / 直连） | ✅ 21,037 ms（冷启动）/ 686 ms |
| 流式 | ✅ SSE 4 chunk + `[DONE]` |
| 工具调用 | ✅ `finish_reason: tool_calls`，参数正确 |
| 图片输入 | ✅ 200，模型正确描述颜色 |
| 模型级 npm 覆盖 | ✅ `gpt-6-astra` → `@ai-sdk/openai`，Responses 通道走通（mock） |
| 管理接口无密码 + 回环 | ✅ 可读；插件已改为"先试再降级" |
| 上游思维链字段 | ✅ 实测为 `reasoning`（无 `reasoning_content`）；magpie 侧是否展示待观察 |

仍未验证：magpie 是否把 `reasoning` 渲染给 Agent；浏览器登录的真实回调细节。
