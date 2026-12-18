# 更新日志

版本号同时适用于前端扩展与配套的 [ST-Vertex-PayGo-Server](https://github.com/mananekoha114/ST-Vertex-PayGo-Server)；SillyTavern / Luker 须将两者更新到同一版本。

## 0.6.3 · 2026-12-19 · Gemini Helium、关闭缓存写入、us/eu Priority 支持与 Luker Base URL 完整兼容

正式版发布，通信协议保持 **v3**。SillyTavern / Luker 请将前端扩展与服务端插件同时更新到 `v0.6.3`，然后重启宿主并刷新页面；TauriTavern 仅需更新前端扩展。

### Gemini Helium 与 `gemini-4-helium` 别名支持

- 原生 Gemini 4 兼容层新增 `gemini-helium` 与原样透传别名 `gemini-4-helium`（不改写上游模型 ID），支持 5 档推理强度（最低档映射 `MINIMAL` 并保持 `includeThoughts: false`，最高档映射 `XHIGH`）、工具调用签名、`prefixMismatchBehavior: DROP` 与长输出续传。详见 [GEMINI4.md](GEMINI4.md)。
- 支持列表与定价表补齐 `gemini-helium` 与 `gemini-4-helium`：Vertex AI 支持 Standard / Priority（Standard 可用区域 `global`、`us`、`eu`），Google AI Studio 支持 Standard / Flex。Standard 单价为输入 $1.50、缓存输入 $0.075、缓存写入 $1.875、输出 $7.50 / 1M tokens（Vertex 非 `global` Standard 为 1.1 倍，即 $1.65 / $0.0825 / $2.0625 / $8.25；AI Studio Flex 为 0.5 倍；Priority 为 1.8 倍）。

### 关闭缓存写入（`cache_control`）与 2027-01-12（PT）缓存写入计价

- 连接设置面板（SillyTavern / Luker 主连接面板与 TauriTavern 设置面板，不侵入浮动层级菜单）新增「**关闭缓存写入**」开关。开启后，对 Gemini 4 / Gemini Helium 请求在顶层注入 `"cache_control": { "mode": "off" }`，避免即将生效的隐式缓存写入 +25% 涨价；旧版模型不注入该字段。
- 发送前自动校验服务端 `supportsCacheControl` 能力：对 Gemini 4 / Helium 开启关闭缓存写入但服务端版本过旧时明确拦截并提示升级，防止静默按缓存写入计费；默认状态下若遇旧版服务端拒收扩展单价字段则自动剥离兼容重试。
- 全系 Gemini 4 / Gemini Helium 定价表补齐 `cacheWriteInput`、生效日 `2027-01-12`、最小写入门槛 `4,096` tokens 与顶层 `regionalCacheWriteInput`（保持嵌套 `regional` 3 键结构不变，兼容旧版客户端远程更新定价表）。
- 费用估算优先采用上游显式返回的缓存写入 token 数，无显式字段时结合生效日、4,096 token 门槛与 `cache_control` 开关自动推断；价格设置页支持可选自定义缓存写入单价，费用总览、明细表与单楼费用卡片同步展示缓存写入 token 与「已关闭缓存写入」标识。
- 全部 Google 计费日期（缓存写入生效日与价格有效期 `validUntil`）统一按 Google 总部太平洋时间 `America/Los_Angeles`（PT，自动处理 PST / PDT）判定。

### Vertex AI `us` / `eu` 多地区 Priority PayGo 支持

- 开放 Vertex AI **Priority PayGo** 在 `us` 与 `eu` 多地区端点上的使用（覆盖主聊天、Gemini 4 原生兼容、TauriTavern 与 OpenAI 兼容桥接）；官方直连 `us` / `eu` 仍需配合 **Full（服务账号 JSON）** 认证，由服务端自动路由至 `aiplatform.{us|eu}.rep.googleapis.com`。
- **Flex PayGo** 仍仅限 `global`，单区域端点仍不支持 Priority，各模型专属可用区域名单（如仅支持 `global` / `us` 的模型）继续生效。
- 在 `us` / `eu` 使用 Priority 时，自动按同模型 Standard 地区溢价倍率派生 1.1× 地区单价与缓存写入单价（不改动远程定价表 schema，兼容旧版扩展自动更新）。

### Luker「API 接入点 → Base URL」完整兼容修复

- 修复在 Luker 的 **API 接入点 → Base URL**（及旧版反向代理）填写带 `/v1`、`/v1beta`、`/v1beta1`、`/chat/completions` 或完整模型端点后缀地址时，因 Luker 路径归一化与插件目标白名单不一致而被误拦（`UNSAFE_GOOGLE_TARGET`）的问题。
- 全面补齐 **Vertex AI** 对 Luker `base_url` 的前端透传、服务端路由与校验（支持复用 Express Key、Full OAuth 带项目路径、免密反代、多地区代理豁免与 Gemini 4 `v1beta1` 重写），并放行 AI Studio / Vertex AI 免密 `base_url` 转发。
- 同步修复 `installFailureSink` / `applyPreparedProxy` 对 `generateData.base_url` 的清理与无损恢复，以及 UI / OpenAI 兼容桥接对 `settings.base_url` 与连接配置 `base-url` 的识别。

## 0.6.2 · 2026-12-02 · 双视图费用账本、Vertex 多地区路由、Gemini 4 思维链兼容与新版 Luker 安装适配

通信协议保持 **v3**。SillyTavern / Luker 推荐将前端扩展与服务端插件同时更新到 `v0.6.2`，然后重启宿主并刷新页面（旧版 v3 服务端仍可握手，但按凭证账本、Vertex `us` / `eu` 多地区路由、预设预填充服务端拦截与新版 Luker 工作区更新需配套 `0.6.2` 服务端）；TauriTavern 仅需更新前端扩展。

### 双视图费用总账本、时间筛选与按 ID 对账

- 魔法棒菜单中的「对话费用估算」升级为**「按对话」**与**「按凭证」**双视图，并共用时间范围筛选栏（支持全部时间、今日、近 7 天、本月与自定义起止日期）。
- **按对话**：默认显示当前对话统计，新增顶部对话下拉框，无需离开当前聊天即可切换查看任意历史角色 / 群聊对话的累计花费、缓存命中率与最近 200 条请求明细（自动合并本地记录与服务端账本目录）。
- **按凭证**：按 SillyTavern 多密钥槽位（`secret_id`，涵盖 AI Studio API Key、Vertex Express API Key、Vertex 服务账号 JSON）、旧版槽位、脱敏反向代理端点（仅记录 `origin + pathname`，不保存任何密钥、私钥或代理密码）以及 TauriTavern 模型目标 / 连接配置汇总对比。顶部显示全部凭证合计，对比表展示凭证状态（当前激活 / 已保存 / 已删除；0 请求的已保存密钥也以 `$0.000000` 列出）、Token 构成、缓存命中率与费用；点击凭证行或下拉筛选可下钻最近 200 条明细，并在「来源」列区分 `主对话`、`对话内后台`、`无对话后台` 与 `OpenAI 桥接`。
- OpenAI 兼容桥接与无对话后台请求计入对应凭证的「按凭证」总账本，不混入单个对话的「按对话」账本。若连接旧版 v3 服务端，切换到「按凭证」时会明确提示更新服务端插件。
- 单楼回复费用刷新与 Tauri 用量读取支持按 `ids` 精确直查（`GET /usage?chatId=...&ids=...`），减少全量聊天记录扫描开销；TauriTavern 同步补齐 5 级凭证归因、无对话后台表与账本目录索引。

### Vertex AI us / eu 多地区端点与鉴权

- SillyTavern / Luker 配合 `0.6.2` 服务端插件并在 **Full（服务账号 JSON）** 模式下填写 `us` 或 `eu` 时，自动路由到 Google 官方多地区数据驻留端点 `aiplatform.{us|eu}.rep.googleapis.com`（覆盖主聊天、Gemini 4 原生兼容、`window.STVertexPayGo.prepareTicket` 与 OpenAI 兼容桥接），解决了此前拼接 `{us|eu}-aiplatform.googleapis.com` 无法连接的问题。
- 自动向宿主 `#vertexai_region_suggestions` 候选列表补充 `us` 与 `eu`（支持输入框补全及 `/proxy us` 斜杠命令，扩展销毁时自动清理）；由于非 `global` 端点对 GA 模型按 1.1 倍计费且不支持 Flex / Priority，区域冲突弹窗仍默认建议 `global`。
- 官方直连下 Express（API Key）模式不支持 `us` / `eu`，面板状态栏与发送前均以 `MULTI_REGION_REQUIRES_FULL_AUTH` 明确拦截（携带 Connection Manager `secret_id` 时由服务端按密钥真实类型判定）；服务端版本过旧未声明 `vertexMultiRegions` 时，发送前提示更新服务端插件。
- OpenAI 兼容桥接自动将大写 `US` / `EU` 归一化为小写并完善空区域回退；TauriTavern 后台调用继承已保存的 Vertex 区域与连接配置 `api-url` 快照，修复后台请求漏传区域时误报不支持的问题。

### Gemini 4 思维链双模式兼容、底层请求桥与预填充拦截

- **预设自定义思维链双模式兼容**：启用宿主思考自动解析（`auto_parse`）且正文开头匹配自定义思维链标签（无依赖该标签留在正文内的已启用 `AI_OUTPUT` 思维链美化正则）时，清空原生思考摘要交由宿主提取至思考折叠框；正文包含预设自定义思维链标签或命中已启用的思维链美化卡片正则时，保留正文供正则渲染并清除顶部重复的原生思考框；普通对话或仅使用原生思考时完整保留原生思考框内容。
- **底层 `fetch` 委托桥**：扩展改为 `loading_order: 0` 优先加载，并在初始化入口同步占位最底层 `window.fetch` 委托桥，使第三方扩展或脚本的 `fetch` 拦截器包裹在 PayGo 外层，正常匹配 `/api/backends/chat-completions/generate` 完成请求改写、失败回退重试与响应后处理；外层重试成功后单楼费用照常记录。
- **模型预填充前置拦截与低推理档抑制**：仅对继续生成请求（`type: 'continue'` 或 `continue_prefill: true`）保留末尾模型消息并追加续写指令；普通请求若以 `assistant` 消息结尾（且提示词后处理不为“单条用户消息”`single`），在发送前及服务端明确拦截并提示 `GEMINI4_PREFILL_UNSUPPORTED`（以 `user` 消息如零宽字符占位结尾正常放行）。推理强度为关闭 / 最低档（`off` / `none` / `min` / `minimal`）时强制 `includeThoughts: false`，避免返回多余原生思考摘要。详见 [GEMINI4.md](GEMINI4.md)。

### 2026 年 12 月模型名单与价格更新

- **Carbon 与 Argon 切换正式价**：2026-11-30 早期促销价到期后，自 2026-12-01 起更新为官方正式价格——Vertex 与 AI Studio Standard 为输入 $4、缓存输入 $0.20、输出 $20 / 1M tokens（Vertex 非 `global` Standard 为 $4.40 / $0.22 / $22），AI Studio Flex 为 $2 / $0.10 / $10，Priority 为 $7.20 / $0.36 / $36。
- **Gemini 4 Neon 正式开放**：新增 AI Studio 价格（Standard $3 / $0.15 / $15、Flex $1.50 / $0.075 / $7.50、Priority $5.40 / $0.27 / $27），并将 `gemini-4-neon` 加入 AI Studio Flex、Vertex Priority 与 Vertex Standard 可用区域名单（`global`、`us`、`eu`）。
- **Cyber 与图像模型扩充**：新增 Vertex 价格、层级与区域支持：`gemini-4-neon-cyber-permissive`（Standard / Priority，`global` / `us` / `eu`）、`gemini-4-carbon-cyber-permissive`（Standard / Priority，`global` / `us`）、`gemini-3.8-flash-cyber`（Standard / Flex / Priority，`global` / `us`）；Vertex Priority PayGo 名单新增 `gemini-3.1-flash-lite-image`、`gemini-3-pro-image`、`gemini-nano-banana-2.1` 与 `gemini-3.1-flash-image`。
- **AI Studio 2.5 系列路由计价同步**：自 2026-12-01 起，AI Studio 将 `gemini-2.5-pro` 自动路由至 `gemini-3.8-flash`（Standard $0.75 / $0.075 / $3.75，有效期暂标至 2026-12-31），将 `gemini-2.5-flash` 自动路由至 `gemini-3.5-flash-lite`（Standard $0.30 / $0.03 / $2.50）；Vertex AI 上的 2.5 系列价格保持不变。
- 名单与价格已同步到在线数据，已安装的扩展会在 6 小时内自动获取。

### 取消信号透传、公共协作接口与运行时目录解耦

- `/prepare` 请求链路完整透传宿主 `AbortSignal`：用户主动点击停止生成时原样中止，不再弹出误导性错误提示，与内部 30 秒超时严格区分；同时兼容 Luker 的 `makersuite` 自定义 `base_url` 并隔离未打标的内部扩展请求。
- 全局暴露只读冻结对象 `window.STVertexPayGo`（`apiVersion: 1`）并派发 `st-vertex-paygo:ready` 事件，提供 `getStatus`、`inspectRoute`、`onPrepare`、`prepareTicket`、`attachMessageUsage`、`readUsage` 与 `readUsageCatalog`，便于多轮工具接力等外部扩展安全协作并汇总单楼费用。
- 配套服务端的运行日志 `st-vertex-paygo.log` 与桥接端口配置 `st-vertex-paygo-bridge.json` 解耦进程工作目录，默认位于 `<宿主 dataRoot>/vertex-paygo`（支持 `ST_VERTEX_PAYGO_LOG_DIR` / `ST_VERTEX_PAYGO_DATA_DIR` 覆盖，自动读取迁移旧根目录配置并在只读环境下安全降级）。

### 新版 Luker 安装器与面板更新适配

- 安装与更新脚本同时识别旧版 `luker` 与新版 `@funnycups/luker`（≥ 2.7.0），解耦程序目录与可写数据目录，支持 **Luker 桌面端**（含 `data-location.json` 自定义数据目录，拦截未初始化目录与未完成迁移）和 **`npm install -g @funnycups/luker` 全局 CLI** 的自动发现及 `--host` / `PAYGO_HOST` 显式指定。
- 系统未单独安装 Node.js ≥ 20 时，PowerShell / Shell 引导、安装与更新脚本自动回退复用 Luker 桌面端内置 Electron Node 运行时。
- 配套服务端运行时与面板内更新器同步兼容 `@funnycups/luker` 存储仓设置读取与解耦工作区目录更新。详见 [INSTALL.md](INSTALL.md)。

## 0.6.1 · 2026-11-18 · Carbon / Hydrogen / Neon、地区计价、Vertex 反向代理与认证诊断

包含下方 0.6.1-pre1 的全部修复。SillyTavern / Luker 须将前端扩展与服务端插件同时更新到 `v0.6.1`，然后重启宿主并刷新页面；TauriTavern 仅需更新前端扩展。

### Gemini 4 Carbon、Hydrogen 与 Neon

- 原生兼容新增 `gemini-4-carbon` 与 `gemini-4-hydrogen`，与 Argon 共用思考档位、媒体预算、工具调用签名与长输出续传。仍不向模型下拉菜单添加选项，只为已有记录补齐容量信息。
- Hydrogen 的最高推理档位映射为 `XHIGH`，自动档使用模型默认的 `HIGH`。Vertex 请求设置 `prefixMismatchBehavior: DROP`：世界书、宏或消息编辑使旧签名对不上时，Google 会丢弃这些签名，不再返回 HTTP 400。AI Studio 非流式单段上限为 65,536。
- 提前接入尚未上线的 `gemini-4-neon`：最高推理档位保持 `HIGH`，Vertex 请求同样设置 `prefixMismatchBehavior: DROP`；上下文暂按 1,048,576 处理。需同时更新服务端插件，旧服务端会在发送前提示更新。
- 服务端会声明自己支持的 Gemini 4 模型。服务端不支持当前模型时，前端在发送前提示更新服务端插件，不会把请求发到会拒绝它的接口。完整说明见 [GEMINI4.md](GEMINI4.md)。

### 模型名单与价格

- Carbon：AI Studio 支持 Standard / Flex，Vertex 支持 Standard / Priority，价格与 Argon 相同。
- Hydrogen：AI Studio 支持 Standard / Flex，Google 提供有速率限制的免费层；Vertex 支持 Standard / Priority。Standard 价格为输入 $1.50、缓存输入 $0.075、输出 $7.50 / 1M tokens。Vertex Flex 曾短暂开放，随后 Google 将 Hydrogen 移出 Flex PayGo 名单，扩展会在发送前拦截 Hydrogen 的 Vertex Flex 请求。
- Argon：退出 Vertex Flex，加入 Vertex Priority，并补充 AI Studio Priority 价格。目前没有 Gemini 4 模型支持 Vertex Flex。`gemini-4-argon-cyber-permissive` 加入 Vertex 名单，支持 Standard / Priority。
- Carbon 与 Argon 的现行价格标注有效期至 2026-11-30。到期后价格表尚未更新时，相关费用会显示为未定价，可在「价格」标签页手动填写单价。
- 预先加入 Gemini 4 Neon 的 Vertex 价格：Standard 输入 $3、缓存输入 $0.15、输出 $15 / 1M tokens，Priority 为 1.8 倍。Neon 上线后的首批请求即可估算费用；Google 公布支持名单前不限制其服务层级，由 Google 最终校验。
- AI Studio 的 `gemini-3.5-flash` 实际由 3.6 Flash 提供服务，改按 3.6 Flash 价格估算；`gemini-3.7-flash` 继续按 3.8 Flash 估算。
- 名单与价格已同步到在线数据，已安装的扩展会在 6 小时内自动获取。

### Vertex 地区计价与地区检查

- 按请求实际使用的区域估算费用。Google 自 2026-07-01 起，对 GA 的 Gemini 3 及之后的模型在非 `global` 端点（单一区域与 `us` / `eu` 多地区）按 Global 价的 1.1 倍计费，Preview 模型与 Gemini 2.5 系列各区域同价。在线价格的 Vertex Standard 条目新增嵌套的 `regional` 地区价，已覆盖 Gemini 4 Neon / Hydrogen / Carbon / Argon / Argon Cyber Permissive、Gemini 3.5–3.8 Flash、3.5 Flash-Lite 与 3.1 Flash-Lite。「价格」标签页同时显示 Global 价与地区端点价；手动单价对所有区域生效。
- 在线数据新增 Vertex Standard PayGo 的可用区域名单（来自官方模型卡片）：Gemini 4 Hydrogen / Carbon / Argon / Argon Cyber Permissive 与 Gemini 3.5–3.8 Flash、3.5 Flash-Lite 只在 `global`、`us`、`eu` 提供。名单之外的模型（包括 Neon 和 Gemini 2.5 系列）不做检查。
- 修改区域、切换模型或检查已保存的设置时，所选区域不提供当前模型会弹窗列出支持的区域，并建议切换到 `global`。选择保留后，本次会话不再为同一模型与区域重复提示，但生成请求会在发送前拦截；Flex / Priority 下保留区域会同时改回 Standard。TauriTavern 只在发送前拦截。
- 已知限制：酒馆把非 `global` 区域拼成 `{区域}-aiplatform.googleapis.com`，而 Google 的 `us` / `eu` 多地区端点是 `aiplatform.{us|eu}.rep.googleapis.com`，在酒馆中填写 `us` / `eu` 可能无法连接，建议使用 `global`。
- 兼容性：地区价嵌套在原有条目中，区域名单是新增的顶层字段，旧版扩展会忽略两者，继续按 Global 价估算，不会拒收在线数据。

### Vertex AI 反向代理

- 宿主 API 设置中填写了反向代理时，Vertex AI 请求不再以 `CUSTOM_REVERSE_PROXY_CONFLICT` 中止，此前连 Standard 也无法使用。AI Studio 与 Vertex 都经服务端插件转发到反代，路径、凭证与请求头和宿主原生请求一致，只额外加入所选层级的参数。需同时更新服务端插件。
- 转发的请求体带 `Content-Length`，不再分块上传。修复 ais2api 等反代在流式生成期间对新请求返回 429 `memory_budget` 的问题。
- 走反代时，以 `gemini-` 开头（不分大小写）的模型名都会交给反代，例如 `Gemini-2.5-Pro`、`gemini-2.5-pro-假流式`。
- 已知限制：Vertex Flex / Priority 仍要求 `global` 区域，反代须转发到 global 端点并透传 `X-Vertex-AI-*` 请求头；Vertex 上的 Gemini 4 使用 `v1beta1` 路径；AI Studio Flex 要求反代接受 `service_tier`；插件不跟随反代的 3xx 重定向。详见 README 的「反向代理」一节。

### Vertex 认证错误与后台请求

- 服务账号无效、OAuth 令牌交换超时、网络失败、被 Google 拒绝或限流，以及缺少 Google / Vertex 密钥时，界面会显示具体原因，提供英文、简体中文与繁体中文翻译。需同时更新服务端插件。
- 服务端在内存中缓存 Vertex OAuth 访问令牌，不必每次请求都重新交换；Vertex 返回 401 时自动作废缓存。
- 后台调用（如 `ChatCompletionService`、`ConnectionManagerRequestService`）未携带 Vertex 认证模式、区域或 Express 项目 ID 时，沿用已保存的连接设置。后台请求准备失败时不再弹出全局提示，错误仍返回给调用方并记录到日志。

### 计价模式悬浮球

- 新增可选的悬浮球：在 **扩展设置 → ST-Vertex-PayGo → 常规** 中开启「显示 PayGo 计价模式悬浮球」（默认关闭），即可在聊天界面切换当前连接的 Standard / Flex / Priority，沿用原有模型校验与区域确认。
- 以颜色区分模式（灰 Standard / 绿 Flex / 琥珀 Priority），切换进行中显示旋转弧线。每个选项附简短说明，不可用时直接写出原因，触屏同样可见；菜单显示当前模型，支持方向键 / Home / End。
- 可拖动，松手后贴靠最近的左右边缘，位置在窗口尺寸变化后保留；遵循系统的减少动态效果设置。SillyTavern / Luker 与 TauriTavern 均可使用。

### 服务端控制台日志

- 更新服务端插件后，Gemini 4 原生调用会在 ST 服务端控制台输出与宿主 Google 接口类似的请求与完成信息，包括耗时、结束原因与用量。请求与非流式响应正文使用 debug 日志等级，包含提示词与模型输出；凭据、签名与续传令牌不会打印。

### 升级说明

- 协议升级为 **v3**。SillyTavern / Luker 须将前端扩展与服务端插件同时更新到本版本，然后重启宿主并刷新页面；两者协议不一致时握手失败并提示更新。更新器的协议守卫会让两个组件一起升级。
- TauriTavern 仅需更新前端扩展。

## 0.6.1-pre1 · 2026-10-23 · 预发布：Argon 不出字修复

预发布版本，供遇到 Gemini 4 Argon 不出字的用户测试。前端扩展与服务端插件都需更新到 `v0.6.1-pre1`，然后重启宿主并刷新页面。

### Argon 流式输出不出字

- 修复 SillyTavern / Luker 上 Argon 开启流式输出后，生成结束前一个字都不显示的问题。宿主对所有响应启用了压缩，而插件原生接口返回的流式数据被压缩缓冲，直到生成结束才送到浏览器；思考较久时看起来像不出字，经 Cloudflare Tunnel、nginx 等反代访问时还可能因长时间无数据被断开。需同时更新服务端插件。
- 关闭流式输出不受此问题影响。

### Gemini 4 Argon 诊断

- Google 拒绝 Argon 请求时显示 HTTP 状态和 Google 给出的原因，不再只有“Bad Gateway”之类的状态文字。
- 思考用尽输出预算、没有写出正文时明确提示调高最大回复长度或降低推理强度；其他无正文的结束原因也会显示。
- 流式输出中途失败时弹出错误提示，不再无声结束。
- AI Studio 在单次请求上限处返回 `MAX_TOKENS` 与续传令牌时，在用户预算内继续生成。

### 前后端独立更新

- 命令行更新器与面板内更新器不再要求前后端 tag 同名：两个组件各自跟随自己仓库的跟踪分支与发布 tag。
- 一个组件因本地修改、下载失败、未安装或来源无法识别而不能更新时，只跳过它并说明原因，另一个组件照常更新；命令行此时以退出码 `1` 结束。全新安装仍是整体操作。
- 新增协议守卫：比较两个组件更新后的 `PROTOCOL_VERSION`，暂缓会让两者不一致的一侧，避免前端判定后端不可用、连面板都无法打开。
- 命令行新增 `--component frontend|server|all`（在线入口 `PAYGO_COMPONENT`）；`--frontend-commit` / `--server-commit` 可以单独使用。
- 面板逐个列出各组件的目标版本，并显示未更新组件的原因。需同时更新服务端插件才能在面板中使用新的更新规则；旧服务端仍按配对规则检查。

### 安装脚本兼容 ST 自动更新

- 修复 tag / 指定 commit 安装后端后，SillyTavern 启动自动更新提示 `fatal: HEAD does not point to a branch` 的问题。后端改用带上游的本地分支，固定版本不会被 ST 自动拉到更新的未发布提交；普通 commit 模式继续跟踪远端分支。
- 最新在线更新入口可备份并修复已有的 detached HEAD、缺失或错误上游，即使版本相同也会修复；保留宿主配置、本地修改保护和不自动降级规则。所有 PowerShell / Shell 入口共用此逻辑。

## 0.6.0-hotfix1 · 2026-10-22 · 默认费用位置

- 单条回复费用的默认显示位置恢复为 0.5.0 之前的**头像下方**。从未手动选择过位置的用户会自动回到头像下方；已在设置中选过“消息底部”等位置的用户保持原选择。头像栏被美化隐藏或缺失时，仍自动回退到消息底部。
- 位置下拉框中“头像下方（默认）”排在首位。
- 后端无代码变化，只为让安装器选中同名 tag 而发布配套的 `v0.6.0-hotfix1`；插件 JSON 中的版本号仍为 0.6.0。TauriTavern 仅需更新前端扩展。

## 0.6.0 · 2026-10-22 · 反向代理、Argon 与面板维护

### AI Studio 反向代理

- AI Studio 原生通道支持宿主填写的反向代理地址与代理密码，覆盖 Standard / Flex、流式与非流式、主聊天和后台请求；保留 Flex 参数注入与用量采集。
- 支持 HTTP / HTTPS、路径前缀与空代理密码；修复失败兜底覆盖原始密码的问题，代理启用时不再要求官方密钥或读取显式 Google secret。
- Vertex 自定义反代与独立 OpenAI 桥接的行为保持原状。

### Gemini 4 Argon 原生兼容

- AI Studio 与 Vertex 原生来源识别 `gemini-4-argon` 与 `gemini-4-argon-cyber-permissive`，补齐思考档位、媒体预算、工具调用签名、多段长输出续传与费用汇总。详见 [GEMINI4.md](GEMINI4.md)。
- 不向模型下拉菜单或宿主模型列表注入 Argon 选项，避免与其他插件冲突；仅为已有记录补齐模型容量信息。

### 面板内配套更新

- 管理员可在扩展菜单检查并执行前后端配套更新：两个组件一起更新到命令行更新入口会选择的同一个发布版本，保留各自跟踪分支、保护本地修改、替换前备份、失败回滚，不自动降级。
- 更新在宿主运行中完成，不需要系统 Git，也不需要 npm；替换完成后需重启宿主并刷新页面加载新版本，面板会明确提示当前运行的仍是旧版本。
- 后端版本过旧或当前会话不是管理员时不显示更新入口，不会误报为可用。需要固定已安装版本的用户，应自行关闭宿主的 `enableServerPluginsAutoUpdate`，该设置不会被本功能修改。
- 更新确认期间阻止重复操作；界面销毁时取消轮询，迟到响应不会重新显示面板。更新失败后可重新检查与重试，未知检查状态明确报错。

### 数据备份与恢复

- 配套后端在启动、面板内更新前和恢复前，为有变化的用量账本与桥接配置保存本机快照，按宿主备份份数轮换。
- 扩展菜单提供“恢复数据”入口：列出当前用户的恢复点，确认后于下次重启时恢复，重启前可取消；旧后端隐藏入口，界面不读取或展示桥接密钥内容。

### 设置菜单

- 日志、更新、数据恢复、OpenAI 兼容桥接、消息费用显示与价格设置统一收进 **扩展程序 → ST-Vertex-PayGo**，切换 API 来源后仍可访问；服务层级卡片保留在 API 连接设置中。
- 菜单改用宿主风格的折叠抽屉，并分为「常规」「桥接」「价格」三个标签页：支持方向键 / Home / End 切换并记住上次的标签页；切换到「价格」时自动填入当前连接。
- 「常规」分为消息费用显示与日志维护两组，并显示服务端状态与重试按钮；桥接不再嵌套第二层抽屉，价格设置不再需要额外展开。
- 适配桌面与手机：窄屏下标签改为图标在上、按钮铺满整行；触屏控件加大到 44px，输入框使用 16px 字号以避免 iOS 自动缩放。
- TauriTavern 的服务层级与价格设置并入同一菜单。

### 升级说明

- 前端与服务端版本统一为 **0.6.0**，协议仍为 v2。SillyTavern / Luker 请同步更新两个组件、重启宿主并刷新页面。
- TauriTavern 仅需更新前端扩展。

## 0.5.1 · 2026-10-16 · 请求失败诊断

- 参数校验、反代冲突或服务端准备失败时立即终止生成请求，向调用方、界面和诊断日志保留对应失败原因。
- 失败兜底不再请求酒馆自身的 HTTP 地址，避免原始错误被二次 CSRF 校验覆盖；准备失败也会结束待处理的费用状态。
- 保留服务端错误码与 HTTP 状态，明确识别真正的 CSRF 拒绝，并为非 JSON 错误响应显示状态说明。

## 0.5.0 · 2026-10-14 · 桥接与长对话性能

### Google OpenAI 兼容桥接

- 正式提供默认关闭的桥接面板，供数据库、摘要等插件在独立 OpenAI API 配置中填写 Base URL、桥接 API key 和 `st-current` 模型别名；仅支持 SillyTavern / Luker，TauriTavern 的原生 PayGo 与费用功能保持可用。
- 固定启用时的 Google 提供商、模型、区域和凭据选择，支持手动更新连接、刷新状态与轮换 key，不随主聊天切换账号；默认使用 Google 官方 OpenAI 兼容端点，Vertex Express 暂不支持。
- Vertex 可选 Gemini 格式转换网关，调用方继续使用 OpenAI Chat Completions，网关转换文本、内联图片、函数工具、思考签名、结构化输出及流式响应；不下载远程图片，不自动切换协议或失败回退。
- Vertex 提供独立服务层级或跟随最近保存的主 API 层级。原生 OpenAI 模式不支持 Flex；Gemini 网关支持 Flex，Flex / Priority 要求绑定区域为 `global`，不自动改变连接。
- `/models` 从 Google 官方目录动态获取候选 Gemini 模型，Vertex 目录支持分页；调用端可明确选择绑定模型以外的模型。目录查询失败会报错，不用静态列表替代。
- 默认固定回环端口 `18443`，可通过宿主根目录的 `st-vertex-paygo-bridge.json` 调整；端口占用或配置错误不会自动换端口，也不影响主聊天 PayGo 传输。
- 桥接开关、固定连接、协议与层级、Debug 设置和同一 API key 按用户保存。已启用的桥接在 ST/Luker 启动时自动恢复，无需打开网页；关闭状态也会记住。Google 凭据仍由宿主管理，缺失、本地校验失败或旧版绑定凭据变更时保持关闭，不改用当前主连接。
- 新安装或没有保存记录时默认关闭；旧版仅内存保存，没有可迁移的开启记录，升级后首次启用才开始记忆状态。
- 增加独立桥接 API 日志，按用户保存原始请求、实际转发、Google 上游与最终响应，支持 SSE、中断标记、手动刷新与清空。日志跨重启保留且容量有上限，不记录认证头，已知凭据脱敏；前端读取限制 21 MiB / 30 秒。
- 增加默认关闭的 localhost 浏览器 Debug，保留桥接 key 鉴权，并随已启用的桥接恢复。
- 桥接面板各区独立折叠，修复中文按钮竖排、输入框对比度和窄面板布局；界面销毁后停止继续发起状态请求。

### 费用入口与长对话性能

- 单条回复费用默认显示在消息内容底部，可切换到消息头、头像下方或隐藏；显示位置即时生效、全局保存，隐藏入口不停止费用记录。选定区域被美化隐藏或缺失时，入口回退到消息底部。
- 费用入口默认仅显示最近 20 层，可在扩展设置中调整为 1–1000 层；按聊天楼层计数，包含用户和系统消息，窗口外历史费用记录继续保留。
- 仅汇总显示窗口内的回复入口，通过消息挂载、移除和编号变化维护 DOM 索引，避免每次刷新遍历超长聊天。移出窗口的费用按钮和详情卡片自动关闭。
- SillyTavern、Luker 和 TauriTavern 共用费用位置与最近楼层设置；现有 PayGo 调度和主聊天费用统计保持兼容。

### 安装与主线同步

- 提供跨平台一键安装与更新入口；主线默认按最新可达标签更新，开发分支保留各组件的跟踪分支，替换前备份并保护修改过的文件。
- 合并并保留主线最新模型支持与价格数据更新，并同步内置离线快照。

### 升级说明

- SillyTavern / Luker 请将前端扩展与配套后端一并更新至 **v0.5.0**，重启宿主并刷新页面。从仅内存保存的旧版桥接升级后需首次手动启用；已有持久化配置继续使用。
- TauriTavern 仅需更新前端扩展；桥接功能仍不可用，原有原生层级与费用功能不需要 Node 后端。

## 0.4.0 · 2026-09-23 · 费用估算与 TauriTavern

本次更新新增单条回复与对话费用估算，并支持 TauriTavern 原生运行。

### 费用与用量统计

- **单条回复费用**：在角色头像下方显示当前回复的估算金额，点击即可查看输入、输出、推理 Token、缓存命中率、首内容耗时、总耗时及生成速率。
- **回复版本与续写**：滑动生成的各个版本分别记录费用，切换版本时同步显示；续写的用量与费用累计到当前版本，刷新页面后仍可查看。
- **对话费用汇总**：从“魔法棒 → 对话费用估算”查看当前对话的费用小计、最近一次费用、请求明细与缓存命中率。汇总命中率按缓存 Token 总数与输入 Token 总数计算。
- **价格管理**：支持自动匹配公开价格、手动覆盖单价及长上下文计价。模型名单与价格可在线更新，并保留离线缓存；已采集但缺少价格的记录可在补充单价后估算。

### TauriTavern 支持

- 自动识别 TauriTavern，在扩展设置中提供服务层级、PayGo-only 和区域配置，并支持为 Agent Model Target 单独设置层级。
- 复用宿主的认证、附加参数与本地存储，无需安装配套 Node 后端；普通聊天支持流式与非流式用量采集。
- 适配折叠设置面板、消息虚拟化和回复版本切换，消息滚动重新显示后可恢复费用入口。

### 界面与本地化

- 费用详情卡采用分区布局，支持手机、文档模式和键盘操作；生成中、待计价及部分估算状态分别显示。
- 提供可独立编辑的英文、简体中文和繁体中文语言文件，单条费用卡片跟随宿主语言，覆盖详情、提示和无障碍标签。
- 按请求关联对话与回复版本，避免切换聊天、并发请求或延迟返回的用量记入其他消息；后台与 Quiet 请求不会附加到角色回复上。

### 升级说明

- **SillyTavern / Luker**：前后端通信升级为协议 v2，请将前端扩展与配套服务端插件一并更新至 **0.4.0 或兼容版本**，随后重启宿主并刷新页面。Gemini Standard 请求也通过后端采集用量，不改变所选服务层级。
- **TauriTavern**：需使用提供原生附加参数与扩展存储接口的 **2.3.0 或更新兼容版本**，仅安装前端扩展即可。禁用或卸载扩展不会清除已保存的层级参数；如需恢复默认，请先选择 Standard 并关闭 PayGo-only。

### 统计范围与限制

- 金额为依据已采集用量和单价计算的本地估算，并非服务商结算账单；查询统计不会再次调用模型。旧消息未采集的用量无法补回，缺失数据不会作为完整费用展示。
- TauriTavern 非流式响应可能缺少推理或缓存等用量信息，相关费用标为“部分估算”，无法确认的指标显示 `—`；原生 Agent / 子 Agent 模型循环暂不纳入费用统计。
- 耗时与生成速率均为客户端观测值，受网络和响应缓冲影响，不代表服务端实际解码速度。

## 0.3.1 · 2026-09-16 · 请求与保存修复

- 修复 Connection Manager 和独立生成入口遗漏 PayGo 层级的问题；请求按自身 profile/preset 选择层级。
- 将预检延后至最终请求发送前，保留单次 `secret_id` 覆盖，避免使用错误密钥。
- 修复预设保存失败仍返回成功的问题，同时保证后续保存继续执行。
- 增加并发 profile、反代冲突、请求取消及失败拦截回归测试。

### 升级说明

- 需同步更新服务端插件、重启酒馆并刷新页面。组件 JSON 中的版本号仍标为 0.3.0。
- AI Studio 支持严格按 ID 选取密钥；Vertex Express / Full 的显式密钥 ID 暂时会明确报错拦截。
