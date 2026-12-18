# Gemini 4 原生兼容

| 项目 | 说明 |
| --- | --- |
| 适用宿主 | SillyTavern / Luker 的 **Google AI Studio** 与 **Vertex AI** 原生来源 |
| 识别模型 | `gemini-helium`、`gemini-4-helium`、`gemini-4-neon`、`gemini-4-hydrogen`、`gemini-4-carbon`、`gemini-4-argon`、`gemini-4-argon-cyber-permissive` |
| 所需版本 | Argon：前端扩展与 [ST-Vertex-PayGo-Server](https://github.com/mananekoha114/ST-Vertex-PayGo-Server) 均为 **0.6.0** 及以上；Carbon、Hydrogen 与 Neon：两者均为 **0.6.1** 及以上；自定义思维链双模式兼容与模型预填充拦截：两者均为 **0.6.2** 及以上；Gemini Helium、`cache_control` 关闭缓存写入与 2027-01-12（PT）缓存写入计价：两者均为 **0.6.3** 及以上 |

安装或更新两个组件后，重启 SillyTavern 并刷新浏览器。前端会检查服务端能力，并核对服务端声明的 Gemini 4 模型名单；旧服务端不会静默回退到缺少思考配置的请求。服务端没有声明支持当前模型时（例如只支持 Argon 的服务端遇到 Carbon，或只支持到 Hydrogen 的服务端遇到 Neon），会在发送前提示更新服务端插件。普通模型和其他 API 来源继续使用原来的发送路径。

## 已处理的行为

### 思考配置与模型信息

- 使用 `thinkingLevel`：最低档（`off` / `none` / `min` / `minimal`）在 Helium（`gemini-helium` / `gemini-4-helium`）上映射到 `MINIMAL`，在其他 Gemini 4 模型上映射到 `LOW`；保留 `LOW`、`MEDIUM` 与 `HIGH`；最高档（`max`）在 Carbon / Argon / Neon 上映射到 `HIGH`，在 Hydrogen / Helium 上映射到 `XHIGH`。Neon 在 Google 确认支持 XHIGH 之前先使用所有 Gemini 4 都接受的 HIGH。自动档不发送档位，使用模型默认值（Carbon / Argon 为 MEDIUM，Hydrogen / Helium 为 HIGH）。当推理强度为关闭 / 最低档（`off` / `none` / `min` / `minimal`）时，强制将 `includeThoughts` 设为 `false` 以避免返回多余的原生思考摘要；其他档位由返回思考摘要的开关独立控制 `includeThoughts`。
- 兼容预设自定义思维链（双模式覆盖）：
  - 当启用宿主思考自动解析（`auto_parse`）且正文开头匹配宿主的自定义思维链标签（且无已启用的预设 `AI_OUTPUT` 思维链美化正则依赖该标签留在正文内）时，清空原生思考摘要，交由宿主原生解析器将自定义思维链提取至思考折叠框；
  - 当正文包含预设自定义思维链标签或命中已启用的预设思维链美化正则时，保留正文供预设正则正常渲染卡片，同时清除冗余的模型原生思考摘要并隐藏重复的原生思考框；
  - 正文不含自定义思维链时（普通对话或仅使用原生思考模式），完整保留模型原生思考框内容。
- 不向模型下拉菜单或宿主模型列表添加 Gemini 4 选项，避免与其他插件冲突。对宿主或其他插件已有的模型记录，仅补齐缺失的模型容量信息。
- 输入、思考和输出共享 1,048,576 token 窗口；保留用户已经选择的上下文及输出预算，不自动提高输出上限。

### 请求组装

- 在实际生成的提示词预算裁剪之前，调用宿主媒体方法加入图片、视频和音频。尊重媒体内联开关、列表 / 画廊选择及生成拦截器过滤后的消息集；同文消息、群聊、提示词注入和继续生成均保持附件归属。
- 扩展以 `loading_order: 0` 优先加载，并在初始化入口同步占位最底层的 `window.fetch` 委托桥，使其他第三方扩展或自定义脚本的 `fetch` 拦截器包裹在 PayGo 外层，正常匹配 `/api/backends/chat-completions/generate` 完成请求改写、失败重试与响应后处理。
- 使用插件自己的同源原生生成接口序列化 Gemini 4 请求，保留系统提示、名字处理、提示词后处理、工具定义、搜索和结构化输出设置；移除已经失效的采样参数及候选数量参数。
- 仅对继续生成请求（`type: 'continue'` 或 `continue_prefill: true`）在以模型消息结尾时保留已有内容并追加用户续写指令。普通请求若以 `assistant` 消息结尾（且提示词后处理不为“单条用户消息”`single`），会在发送前及服务端明确拦截并提示不支持模型预填充（`GEMINI4_PREFILL_UNSUPPORTED`）；以 `user` 消息（如零宽字符 `\u200b` 占位消息）结尾的请求正常放行。
- Vertex 的 Gemini 4 上游请求在校验票据目标后使用 `v1beta1`，仍保留原有目标、票据、凭证及服务层验证。使用 Vertex 反向代理时，只改写反代基址之后的版本段（`{反代}/v1beta1/publishers/google/models/...`），反代需要支持该路径。

### 签名

- 恢复工具调用的上游 ID 和签名。插件用命名空间元数据穿过旧版 ST 的随机 ID 转换，发给 Google 前还原原始值。
- 保留多文本片段的独立签名，包括跨长输出段的签名；非流式消息在宿主保存之前补齐签名。
- 正文被编辑或格式变更后，无法精确匹配的旧签名不会错误地绑定到新内容。
- 请求体 `cache_control` 开关：可在连接设置面板开启「关闭缓存写入」，对 Gemini 4 / Gemini Helium 请求（含长输出多段续传的每一跳）发送顶层 `cache_control: { mode: "off" }`，避免自 2027-01-12（PT）起的 25% 缓存写入加价，同时保留已有缓存的读取命中。对非 Gemini 4 模型发送时会自动省略该字段。
- Vertex 的 Helium、Hydrogen 与 Neon 请求设置 `prefixMismatchBehavior: DROP`。世界书、宏或消息编辑使较早的轮次或系统提示词与签名签发时不同，Google 会丢弃这些签名，而不是返回 HTTP 400。AI Studio 的 `ThinkingConfig` 没有这个字段，因此不发送。

### 长输出续传与费用

- 长输出使用原始请求及最新 continuation token 继续：流式逐片段传递，非流式合并所有片段。
- 每段请求保留原始 `max_tokens`，不会因续传而提高用户预算；累计用量到达预算时以 MAX_TOKENS 停止。
- AI Studio 以 `MAX_TOKENS` 加续传令牌表示单次请求上限（流式 65,536；非流式 Carbon / Argon 为 32,768，Hydrogen 为 65,536）：只要累计用量仍低于用户预算，就按同一预算继续；Vertex 继续使用 `CONTINUATION`。
- 费用记录按每段最终 usage 汇总，并按 Google 总部时间（PT，`America/Los_Angeles`）支持 2027-01-12 起生效的 Gemini 4 / Helium 1.25x 缓存写入计费（达到 4,096 token 阈值且未关闭 `cache_control` 时自动计入，或在上游返回显式写缓存 token 字段时优先按显式值计费）。
- 中断、缺失续传令牌、无法核对预算、重复令牌、超出续传次数和缺少终止原因都会明确失败，避免把半截输出标为完整成功。

### 流式输出

- 流式响应声明 `no-transform`，宿主的全局压缩不会把它缓冲到生成结束，思考摘要和正文会逐段显示。

### 错误提示

- 非继续生成请求若以 Assistant 消息结尾（且提示词后处理不为 `single`），会在发送前及服务端弹出多语言提示，引导用户关闭预设末尾的预填充条目、将其角色改为 User/System，或将提示词后处理设为“单条用户消息”。
- Google 拒绝请求时，界面显示 HTTP 状态和 Google 给出的原因（例如免费层不可用、区域或参数不受支持），凭据会被脱敏。
- 流式输出开始后才出错时，以一条错误事件结束，宿主会弹出提示，不再无声断开。
- 结束时没有任何正文：因输出预算耗尽时提示调高最大回复长度或降低推理强度；被安全策略拦截等其他原因会显示原因代码。

### ST 服务端控制台

- 更新配套服务端插件并重启宿主后，Gemini 4 原生调用也会输出 `Google AI Studio request:` / `Google Vertex AI request:`、非流式响应和流式开始状态，结束时显示耗时、结束原因与汇总用量；失败或取消有单独状态。
- 请求与非流式响应正文使用宿主的 debug 日志等级，包含提示词及模型输出。认证头、私有代理地址与凭据不会作为调用参数打印，签名和续传 token 从日志副本中移除。流式正文不逐帧打印；现有 `st-vertex-paygo.log` 诊断文件仍不记录正文。

## 使用限制

- Carbon 已在 AI Studio 与 Vertex 正式开放。Google 说明从 Argon 升级无需修改请求结构，兼容层沿用同一套 Gemini 4 接口（`thinkingLevel`、签名、续传令牌、Vertex `v1beta1`），上下文与输出容量按 1,048,576 token 处理。Carbon 与 Argon 都不提供免费层。
- Hydrogen 已在 AI Studio 与 Vertex 以短期 GA 开放，请求结构与 Carbon / Argon 相同。区别在于默认思考档位为 HIGH 并新增 XHIGH（XHIGH 会明显增加思考 token 与耗时）、非流式单段上限为 65,536，以及上文的 Vertex 签名处理。AI Studio 为 Hydrogen 提供有速率限制的免费层。
- Neon 已在 AI Studio 与 Vertex 正式开放，请求结构与 Hydrogen 相同：最高思考档映射为 HIGH，Vertex 签名处理同样设置 `prefixMismatchBehavior: DROP`，上下文与输出容量按 1,048,576 token 处理。
- Helium（`gemini-helium` 及其直透别名 `gemini-4-helium`）已在 AI Studio 与 Vertex 开放，定价与 Hydrogen 一致（Standard Global 输入 $1.50 / 缓存读取 $0.075 / 2027-01-12 PT 起缓存写入 $1.875 / 输出 $7.50），支持 `MINIMAL` / `LOW` / `MEDIUM` / `HIGH` / `XHIGH` 五档思考，上下文与输出容量按 1,048,576 token 处理。
- 服务层级：Vertex 的 Helium、Neon、Hydrogen、Carbon 与 Argon 可用 Standard 与 Priority（Standard 区域支持 `global`、`us`、`eu`）。目前没有 Gemini 4 模型支持 Vertex Flex，选择 Flex 时会在发送前拦截。AI Studio 的 Helium、Neon、Hydrogen、Carbon 与 Argon 可用 Standard 与 Flex。
- 温度、Top-P、Top-K 在 Gemini 4 上不再具有原来的采样效果；兼容层不会伪造这些参数的效果。
- 输出预算同时包含模型思考和正文，较小的预算（ST 默认 300）仍可能在正文出现前用尽；此时会明确提示，而不是返回空白消息。
- 是否有模型访问权限、区域或服务层配额，仍由 Google 决定。
- 宿主的提示词预览（dry run）跳过生成拦截器，因此预览中的媒体用量可能偏低；真实生成会在预算裁剪前计入媒体。
- OpenAI 兼容桥接的 Gemini 格式转换网关属于另一条链路，这里的原生兼容不会更改它的模型转换规则。

## 验证范围

验证包含前后端完整测试、直接执行本地 ST 1.18 提示词 / 流式解析源码的用例，以及模拟上游的完整链路：前端 → 原生接口 → 私有票据代理 → 多段续传 → ST 解析。服务端的 `npm run test:host-streaming` 还在真实 SillyTavern 1.16 / 1.17 / 1.18 的 express 与全局压缩中逐帧验证流式输出及错误提示。没有调用真实付费 Google API，也没有修改 ST 源码文件。

## 官方依据

- [GenerateContent 迁移说明](https://ai.google.dev/gemini-api/docs/generate-content/latest-model)
- [Argon 开发指南](https://docs.cloud.google.com/gemini-enterprise-agent-platform/models/guides/gemini-4-argon) / [Carbon 开发指南](https://docs.cloud.google.com/gemini-enterprise-agent-platform/models/guides/gemini-4-carbon) / [Hydrogen 开发指南](https://docs.cloud.google.com/gemini-enterprise-agent-platform/models/guides/gemini-4-hydrogen)
- [Gemini 4 Carbon 更新说明](https://aistudio.google.com/docs/whats-new-gemini-4-carbon) / [Gemini 4 Hydrogen 更新说明](https://aistudio.google.com/docs/whats-new-gemini-4-hydrogen)
- [AI Studio 价格](https://aistudio.google.com/docs/pricing) / [Flex 推理支持模型](https://aistudio.google.com/docs/flex-inference)
- [Vertex Flex PayGo](https://docs.cloud.google.com/gemini-enterprise-agent-platform/models/flex-paygo) / [Priority PayGo](https://docs.cloud.google.com/gemini-enterprise-agent-platform/models/priority-paygo) 支持模型
- [思考签名](https://ai.google.dev/gemini-api/docs/generate-content/thought-signatures)
