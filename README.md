# ST Vertex AI PayGo 前端扩展

为 **SillyTavern（酒馆）、Luker 以及 TauriTavern** 打造的一站式扩展！
不仅为 Google Vertex AI 提供 **Standard / Flex / Priority** 服务层级调度，还支持 Google AI Studio 的 **Standard / Flex** 模式，并提供极其详尽的**对话用量统计与费用实时估算**。

安装本扩展后，程序会自动识别你当前运行的客户端环境，并直接复用已有的 Google 认证配置。无需手写复杂的 API 请求头，直接在界面勾选即可享受弹性低价（Flex）或高优先级（Priority）！

当前版本 **v0.6.3** · [更新日志](CHANGELOG.md) · [安装与更新脚本](INSTALL.md) · [Gemini 4 兼容说明](GEMINI4.md)

---

## 🌟 主要功能

- **多层级调度与 PayGo 开关**：
  - Vertex AI：支持 Standard / Flex / Priority，并可单独开启 `PayGo-only`（强制按量计费，避开预配额限制）。
  - Google AI Studio：支持 Standard / Flex 弹性推理。
  - 反向代理：Vertex AI 与 AI Studio 均可使用宿主 API 设置中填写的反向代理与 Luker「API 接入点 → Base URL」（兼容带 `/v1` / `/v1beta` 后缀及免密反代），插件转发的请求与宿主原生请求一致。
  - 关闭缓存写入（`cache_control`）：在连接设置面板可一键为 Gemini 4 / Gemini Helium 启用 `"cache_control": { "mode": "off" }`，规避即将生效的隐式缓存写入 +25% 涨价。
- **一键同步可用区域**：选择 Vertex Flex 时仅支持 `global`；选择 Vertex Priority 时支持 `global`、`us` 与 `eu`（单区域端点会弹窗协助切换，AI Studio 无需设置区域）。
- **🌍 地区计价、缓存写入计价与地区检查**：Vertex 按请求实际使用的区域估算费用，配合新版后端自动支持 `us` / `eu` 多地区数据驻留端点（含 Priority 1.1× 地区溢价）以及 2027-01-12（Google 总部太平洋时间 PT）生效的 1.25× 缓存写入计价；所选区域不提供当前模型时，弹窗建议切换到可用区域，坚持保留则在发送前拦截。
- **💰 双视图费用总账本**：点击输入框左侧的“魔法棒 🪄”菜单，既可「按对话」切换查看任意历史对话的独立用量，也可「按凭证」对比各 API Key、服务账号、反向代理与 Tauri 目标的花销，并支持时间范围筛选。
- **🏷️ 单条回复费用**：默认在角色头像下方显示这一版回复的估算花费（如 `≈ $0.02331`），也可切换到消息底部、消息顶部或隐藏。点击金额还能弹出**详细用量卡片**，查看输入、输出、思维链（Reasoning）Token、耗时与生成速率。
- **🔄 动态模型与价格同步**：启动及运行中每 6 小时自动同步最新支持的模型名单与官方计费价格，断网时自动启用本地离线快照，也支持手动自定义单价。
- **🔌 Google OpenAI 兼容桥接**：为数据库、摘要等插件提供本机 OpenAI Chat Completions 接口，复用宿主中的 Google 凭据（仅 SillyTavern / Luker）。
- **🧩 Gemini 4 原生兼容**：为原生 Gemini 来源补齐思考配置、媒体、签名与长输出续传（仅 SillyTavern / Luker）。
- **🛡️ 智能防扣错机制**：严格校验模型、区域与层级组合；后端异常或 Flex 排队失败时直接拦截，**绝不静默回退到贵价通道**。
- **🧰 面板内维护**：管理员可在扩展菜单中查看日志、更新前后端组件、恢复 PayGo 数据快照。
- **📱 跨客户端适配**：同时兼容网页版酒馆、Luker 以及 TauriTavern 桌面/移动客户端；设置菜单适配桌面与手机布局。

---

## 📦 版本与安装要求

当前前端版本为 **v0.6.3**（通信协议 **v3**）。SillyTavern / Luker 的前端扩展与后端插件可以**各自独立更新**，版本号不必相同，但两者的通信协议版本必须一致（更新器会自动检查）；更新后重启宿主并刷新页面。旧后端缺少某项能力时，界面会隐藏对应入口或提示升级。

| 客户端程序 | 版本及运行环境 | 需要安装哪些组件？ | 底层请求通道 |
| :--- | :--- | :--- | :--- |
| **SillyTavern** | ≥ 1.16.0（已测试 1.16 / 1.17 / 1.18）；Node.js ≥ 20 | **本前端扩展** + **后端插件 ≥ 0.6.1**（推荐 **0.6.3**） | 后端回环代理 |
| **Luker** | ≥ 2.7.0（源码、桌面端或 `@funnycups/luker` 全局 CLI）；Node.js ≥ 20（桌面端内置运行时） | **本前端扩展** + **后端插件 ≥ 0.6.1**（新版 Luker / Base URL 完整兼容需 **0.6.3**） | 后端回环代理 |
| **TauriTavern** | ≥ 2.3.0（需支持第三方扩展及附加参数） | **仅需安装本前端扩展！**（无需后端） | Tauri 原生通道 |

> 💡 **请先配置好账号**：请确保已在酒馆中配好 Vertex AI（快速模式 Key 或服务账号 json 均可）或已绑卡的 Google AI Studio 付费账号。

安装方式任选其一：

- **一条命令自动安装（推荐，SillyTavern / Luker，含桌面端、全局 CLI 与 Termux）**：已配置好宿主环境的用户可使用 [在线安装或本地安装脚本](INSTALL.md)，支持 PowerShell `irm | iex` 和 Termux / Linux / macOS `curl | sh`，一次安装前端与后端，并备份、更新配置。脚本不适用于 TauriTavern。
- **手动安装**：按下面两步操作。

### 第一步：安装后端插件（⚠️ 仅 SillyTavern / Luker 需要；TauriTavern 请跳过此步）

1. 彻底关闭 SillyTavern 或 Luker。
2. 下载并解压 [`ST-Vertex-PayGo-Server`](https://github.com/mananekoha114/ST-Vertex-PayGo-Server) 后端仓库，放入酒馆根目录（Luker 桌面端与全局 CLI 为对应的 Luker 数据目录，详见 [INSTALL.md](INSTALL.md#安装行为)）的 `plugins` 文件夹下：
   ```text
   <酒馆根目录>/plugins/ST-Vertex-PayGo-Server/
   ```
3. 打开酒馆根目录下的 `config.yaml`，确认已开启服务端插件支持：
   ```yaml
   enableServerPlugins: true
   ```
4. 重新启动 SillyTavern 或 Luker。

> ⚠️ **TauriTavern 用户**：请直接跳过第一步，**完全不需要安装后端插件或 Node.js**！

### 第二步：安装前端扩展（所有客户端通用）

1. 打开酒馆 / TauriTavern，进入 **扩展程序（三块积木图标 🧩） → 安装扩展程序**。
2. 粘贴本仓库 Git 地址：`https://github.com/mananekoha114/ST-Vertex-PayGo`，点击安装。
3. 安装完成后，刷新网页或重启客户端即可。无需执行任何 npm 命令。

### 更新插件

- **一条命令更新**：使用 [专用更新命令](INSTALL.md#一条命令更新)，保留宿主配置并在更新前备份。前后端各自跟随自己仓库的版本：`main` 默认更新到最新可达 tag（包含预发布），其他分支按 commit 判断更新；没有新版本时跳过替换，已领先最新 tag 的官方提交不会自动回退。可用 `--component` 只更新其中一个组件。
- **面板内更新**：前后端均由宿主界面安装的用户，管理员可在 **扩展程序 → ST-Vertex-PayGo →「常规」→ 日志与维护** 中检查并执行更新。面板逐个列出每个组件的目标版本，与命令行使用相同的版本规则，保留跟踪分支、保护本地修改、替换前备份；不需要系统 Git 或 npm。完成后需重启宿主并刷新页面。后端版本过旧或当前账号不是管理员时，不显示该入口。详见 [面板内更新](INSTALL.md#面板内更新)。
- **互不阻塞**：一个组件不能更新时只跳过它，另一个照常更新；只有会让前后端通信协议不一致的更新才会被暂缓。详见 [前后端独立更新](INSTALL.md#前后端独立更新)。
- **TauriTavern**：在宿主的扩展管理中更新前端扩展即可。

---

## 🕹️ 使用指南

### 1. 设置入口

首先在 **API 连接设置（插头图标 🔌） → Chat Completion** 中，选择 **Google Vertex AI** 或 **Google AI Studio**，并填好认证与模型。

**SillyTavern / Luker**：

- **服务层级卡片**：服务层级切换、PayGo-only、服务端状态和重试按钮位于当前 API 连接设置的 **“Vertex AI PayGo”** 或 **“Google AI Studio Flex”** 卡片中。
- **扩展菜单**：其余设置统一收在 **扩展程序 → ST-Vertex-PayGo** 折叠菜单内，切换 API 来源后仍可访问。菜单按三个标签页划分，会记住上次打开的标签页；窄屏下标签与按钮自动铺满，触屏控件加大。

| 标签页 | 内容 |
| :--- | :--- |
| **常规** | 消息费用显示位置与最近楼层范围；服务端状态、查看 / 保存日志、恢复数据、检查更新 |
| **桥接** | [Google OpenAI 兼容桥接](#-google-openai-兼容桥接) 的启用、调用配置、协议与层级、Debug 与 API 日志 |
| **价格** | 手动单价、恢复自动价格、更新支持列表和价格；切换到此页时自动填入当前连接 |

**TauriTavern**：点击顶部导航栏进入 **扩展设置 → ST-Vertex-PayGo**。服务层级与消息费用显示位于「常规」标签页，价格设置位于「价格」标签页。TauriTavern 支持分别为“当前连接”或具体的“Agent 模型目标（Model Target）”指定不同的层级。

### 2. 选择服务层级

| 服务商 | 选项 | 说明与注意事项 |
| :--- | :--- | :--- |
| **Vertex AI** | **Standard** | 标准常规层级，走正常计费通道。 |
| **Vertex AI** | **PayGo-only** | 强制使用共享按量计费通道（绕过预配配额），可与 Flex / Priority 叠加开启。 |
| **Vertex AI** | **Flex** | 弹性调度（成本极低，排队时间较长）。**仅限特定模型，且区域必须设为 `global`**。 |
| **Vertex AI** | **Priority** | 高优先级调度。**仅限特定模型，且区域必须设为 `global`**。实际由 Google 动态调度。 |
| **AI Studio** | **Standard** | 官方默认的标准层级。 |
| **AI Studio** | **Flex** | 弹性推理层级。**仅限付费账号及特定支持的模型**（无需配置区域）。 |

> 📌 **检查状态**：SillyTavern / Luker 用户请确认 API 面板中的“服务端插件状态”显示为 **就绪（Ready）**；TauriTavern 用户走系统原生接口，无需此状态。

在 **扩展设置 → ST-Vertex-PayGo → 常规** 中开启「显示 PayGo 计价模式悬浮球」（默认关闭），即可在聊天界面点击悬浮球，快速选择当前连接的 Standard / Flex / Priority。悬浮球以颜色和文字显示当前模式（灰 Standard / 绿 Flex / 琥珀 Priority），可拖动，松手后贴靠最近的左右边缘并记住位置。菜单显示当前模型，每个模式附有简短说明；不支持的模式会禁用并直接写出原因（触屏同样可见），AI Studio 隐藏 Priority，其他服务商不显示悬浮球。切换沿用原有模型校验与区域确认，保留 PayGo-only 状态。TauriTavern 的悬浮球始终控制当前连接，不受设置页中选中的 Agent 目标影响。

**Vertex 地区检查**：Google 的各个模型只在部分区域提供 Standard PayGo，例如 Gemini 4 Neon / Hydrogen / Carbon / Argon 与 Gemini 3.5–3.8 Flash 只在 `global`、`us`、`eu` 提供（部分 Cyber 模型在 `global`、`us` 提供）。地区名单来自官方模型卡片，随模型名单每 6 小时同步一次。
- 修改区域、切换模型，或启动时检查已保存的设置，如果所选区域不提供当前模型，扩展会弹窗列出支持的区域，并建议切换到 `global`。
- 选择“保留”后，本次会话不再为同一模型和区域重复提示，但生成请求会在发送前被拦截，并提示支持的区域。如果当前是 Flex / Priority，保留区域会同时改回 Standard，因为这两个层级只能使用 `global`。
- 名单中没有的模型（如 Gemini 2.5 系列及未来尚未收录的新模型）不做检查，交由 Google 判断。AI Studio 不涉及区域。
- TauriTavern 的区域由宿主界面设置，扩展监听不到修改，因此没有切换弹窗，只在发送前拦截。
- 📌 **关于 `us` / `eu` 多地区**：Google 的 `us` / `eu` 多地区数据驻留端点使用专用域名 `aiplatform.us.rep.googleapis.com` / `aiplatform.eu.rep.googleapis.com`。SillyTavern / Luker 配合新版配套服务端插件并在 **Full（服务账号 JSON）** 认证模式下填写 `us` 或 `eu` 时，插件会自动路由到该 REP 端点（涵盖主聊天、Gemini 4 原生兼容、`window.STVertexPayGo.prepareTicket` 与 OpenAI 桥接），并向宿主 Region 候选列表自动补充 `us` / `eu`（支持输入框补全及 `/proxy us` 斜杠命令，卸载时自动清理）。官方直连下 Express（API Key）模式不支持 `us` / `eu`（携带 Connection Manager `secret_id` 的连接会由服务端按密钥真实类型识别）；若服务端版本过旧未声明多地区能力，发送前会明确提示更新服务端插件。由于非 `global` 端点对 GA 模型按 1.1 倍计费且不支持 Flex / Priority，区域冲突弹窗仍默认建议 `global`。TauriTavern 及酒馆非聊天原生功能（向量、TTS 等）由宿主自身拼接端点，仍受宿主实现限制。

### 3. 反向代理（SillyTavern / Luker）

Vertex AI 与 AI Studio 都直接使用宿主 API 设置中的“反向代理”地址与代理密码，无需在扩展中重复填写：

- 支持 HTTP / HTTPS 和带路径前缀的基址（如 `https://proxy.example/gemini`）。宿主会追加原生路径（AI Studio 为 `/v1beta/models/...`，Vertex 为 `/v1/publishers/google/models/...`），不要额外填写该后缀。
- 插件发给反代的请求与宿主原生请求一致：AI Studio 的代理密码放在 `?key=`，Vertex 的放在 `Authorization: Bearer`；请求体带 `Content-Length`，不分块上传。插件只额外加入所选层级的参数。
- 代理密码可以留空；代理启用时，SillyTavern 只使用代理密码，不读取 Google 官方密钥。Luker 的 AI Studio 在代理密码为空时会按宿主逻辑改用已保存的密钥，插件照样转发。
- 走反代时，以 `gemini-` 开头（不分大小写）的模型名都会交给反代，例如 `Gemini-2.5-Pro`、`gemini-2.5-pro-假流式`；名称中不能含有 `/ \ ? # %`、空白或控制字符。官方端点仍只接受官方模型 ID。
- 各层级、PayGo-only、流式与非流式都经过插件的用量采集；费用按官方单价估算，可能与反代的实际计费不同。
- 适用于主聊天及后台原生 Gemini 请求。独立的 OpenAI 兼容桥接仍使用官方端点。TauriTavern 由宿主原生处理反代，层级参数照常作为附加参数发出。

已知限制：

- Vertex 的 Flex / Priority 仍要求区域为 `global`；反代还需转发到 global 端点，并透传 `X-Vertex-AI-*` 请求头。
- AI Studio Flex 要求反代支持请求体中的 `service_tier: "flex"`。会拒绝未知字段的反代（如 ais2api）请改用 Standard。
- Vertex 上的 Gemini 4 与官方一致改用 `v1beta1` 路径，反代需要支持该路径。
- 反代返回 3xx 重定向时，插件不会跟随，请直接填写最终地址。

### 4. 如何彻底切回默认 / 卸载扩展？

- 如果想恢复原本模式，请在 API 面板中选择 **Standard** 并**关闭 PayGo-only**。TauriTavern 在扩展菜单的「常规」标签页中操作。
- **特别注意（TauriTavern）**：由于 TauriTavern 会把参数写入软件原生的附加参数中，因此在卸载或禁用扩展前，**请务必手动先改回 Standard**，否则旧的层级参数仍会保留在应用配置里。

---

## 💵 对话费用与用量估算

本扩展提供了极其详尽的用量追踪能力，你可以从两个地方随时掌握 Token 与花销。

### 1. 单条回复费用卡片

AI 回复默认在角色头像下方显示这一版回复的估算花费（例如：`≈ $0.02331`）：

- **显示位置**：在 **扩展程序 → ST-Vertex-PayGo →「常规」→ 消息费用位置** 中选择“头像下方（默认）”“消息底部”“消息顶部”或“隐藏”。消息底部位于正文、媒体和附件之后。TauriTavern 位于同一菜单的同一位置。
- **立即生效并保存**：位置是全局显示偏好，切换 API 来源、连接或对话不会改变它，刷新页面后保留；隐藏只关闭入口，不停止费用记录。
- **最近楼层范围**：费用入口默认仅显示最近 20 层，可在同一位置调整为 1–1000 层；按聊天楼层计数，包含用户和系统消息。窗口外的历史费用继续保留，返回显示范围后可查看；只汇总窗口内的回复入口，避免超长聊天每次刷新都遍历全部消息。
- **美化适配**：选择的头像栏或消息顶部被美化隐藏、缺失时，入口回退到消息内容底部；恢复可见后回到选定位置。底部入口不写入正文，避免正文更新覆盖它。
- **点击金额**：弹开详细卡片，查看本条消息的**上下文输入、未缓存输入、缓存命中、生成输出、推理思维链（Reasoning）Token、总耗时与生成速率（Tokens/s）**。
- **多版本滑动与续写**：每次滑动重新生成（Swipe），金额会自动关联并切换；使用“续写”功能时，耗时与花费会自动累计合并。
- **数据本地保存**：用量快照随对话历史保存在本地，刷新页面后也能直接查看。

### 2. 魔法棒菜单中的“总账本”

点击输入框左侧的 **魔法棒 🪄 → 对话费用估算**，可以调出双视图总账本窗口：

- **「按对话」视图（单对话切换）**：
  - 默认展示当前对话的累计估算花费、最近一次请求花费、请求次数、缓存命中率以及最近 200 条请求明细。
  - 通过顶部**对话下拉框**可直接切换到任意历史角色/群聊对话查看其独立用量，无需离开当前聊天窗口；历史对话自动合并本地已记录对话名与服务端账本目录（未命名历史记录显示简短 ID）。
- **「按凭证」视图（多 API Key / 服务账号 / 代理汇总）**：
  - 按 SillyTavern 多密钥槽位（`secret_id`，涵盖 Google AI Studio API 密钥、Vertex AI Express API 密钥、Vertex AI 服务账号 JSON）、旧版槽位、反向代理端点（仅记录脱敏后的主机与路径，绝不保存密钥、私钥或代理密码）以及 TauriTavern 模型目标 / 连接配置进行分凭证汇总对比。
  - 顶部显示**全部凭证合计**，下方对比表展示每个凭证的类型/状态（当前激活 / 已保存 / 已删除）、请求构成、输入/缓存/输出+思考 Token、缓存命中率与费用（已保存但暂无请求的凭证也会以 `$0.000000` 列出）。
  - 点击任意凭证行或通过凭证下拉框筛选，即可查看该凭证的最近 200 条请求明细，并在**「来源」**列清晰区分 `主对话`、`对话内后台`、`无对话后台` 与 `OpenAI 桥接`。
  - 若使用旧版服务端插件，界面会自动提示更新 `ST-Vertex-PayGo-Server` 并重启 SillyTavern。
- **时间范围筛选**：两个视图共享时间筛选栏，支持**全部时间、今日、近 7 天、本月**以及**自定义起止日期**（自动校验日期有效性并即时重算统计）。
- **数据纯本地统计**：仅保存在你的本地浏览器 / 数据目录中，绝不上传云端，查询账本也不会二次触发 Google API 扣费。

> ⚠️ **费用估算精度说明（防坑必看）**：
> 1. 本地金额是根据 Google 官方单价公式进行的**理论估算**，并非 Google 官方出具的扣款账单（未计算赠金折扣、具体币种税费及长上下文存储租金）。
> 2. **TauriTavern 非流式模式**：由于 Tauri 客户端在非流式模式下可能不返回思维链（思考）Token，非流式请求可能会被标记为“部分估算”，估算结果可能略低于实际情况。
> 3. **Agent 自动循环**：TauriTavern 的原生 Agent 内部循环耗费暂未纳入单条卡片，请勿直接用单次小计代表整个 Agent 任务的总花费。
> 4. **桥接与后台请求归属**：OpenAI 兼容桥接及无对话后台请求**不会**混入单个角色对话的「按对话」账本，但会完整归入对应凭证的「按凭证」总账本并标记为 `OpenAI 桥接` / `无对话后台`，方便统一核对各 API 密钥与服务账号的实际消耗。

---

## 🤖 动态模型名单与价格同步

本插件仅针对 Vertex AI 与 AI Studio 的官方 **`gemini-*` 原生系列模型** 生效：

- **官方支持模型**：界面只开放该模型实际支持的层级供你选择。
- **未来新出的 Gemini 模型**：如果 Google 推出了全新模型，而插件尚未收录，界面会显示黄色“未验证”提醒，但**依然允许你发送请求**，交由 Google 官方作最终验证。
- **非 Gemini 模型（Claude / Llama 等）**：官方不支持层级切换，直接走酒馆原版通道，不经过本插件。

价格与名单的更新机制：

- **离线安全**：内置离线模型支持快照。在完全断网或局域网环境下，酒馆也能正常打开，不受网络阻塞。
- **后台自动轮询**：联网状态下，扩展每隔 6 小时在后台静默拉取最新的官方核验名单与价格；也可以在 **扩展程序 → ST-Vertex-PayGo →「价格」** 中点击“更新支持列表和价格”。
- **按地区计价**：Google 自 2026-07-01 起，对正式版（GA）的 Gemini 3 及之后的模型，在非 `global` 端点（单一区域与 `us` / `eu` 多地区）按 Global 价的 1.1 倍计费；Preview 模型与 Gemini 2.5 系列各区域同价。扩展按每次请求实际使用的区域选择 Global 价或地区价，「价格」标签页会同时显示两者。Flex / Priority 只能使用 `global`，因此地区价只适用于 Standard。
- **自定义单价覆盖**：在「价格」标签页中手动填写输入、输出和缓存单价。只要填写了自定义价格，就会优先使用你的设定，在线更新不会覆盖自定义配置。自定义单价对所有区域生效，不区分 Global 与地区端点。

---

## 🔌 Google OpenAI 兼容桥接

> **仅支持 SillyTavern / Luker，不支持 TauriTavern。** 此限制只针对桥接功能，TauriTavern 的原生层级与费用功能保持可用。

桥接默认关闭，供数据库、摘要等插件在自己的 **OpenAI 兼容独立 API** 配置中手动使用。默认将请求发送到 Google 官方 OpenAI 兼容端点；Vertex AI 用户可另外选择 Gemini 格式转换网关。不自动重试、切换账号或回退其他端点；使用官方端点不构成账号免封或合规保证。

官方协议参考：[AI Studio OpenAI 兼容接口](https://ai.google.dev/gemini-api/docs/openai)、[Vertex AI OpenAI 兼容接口](https://docs.cloud.google.com/vertex-ai/generative-ai/docs/start/openai)。

### 使用方式

1. 在宿主中配置好 Google AI Studio，或使用服务账号的 Vertex AI Full 模式（支持 `global`、`us` / `eu` 多地区及各单一区域，大小写自动归一化）。Vertex Express / API key 模式暂不支持此桥接。
2. 在 **扩展程序 → ST-Vertex-PayGo →「桥接」** 中启用。桥接固定启用时的提供商、模型、区域和凭据选择；后续切换主聊天连接不会改变它。需要变更时，点击“更新为当前连接”。
3. 展开“调用配置（URL、密钥、模型）”，将 **Base URL** 和 **桥接 API key** 填入其他插件的独立 API 配置，协议选择 OpenAI Chat Completions。桥接 key 不是 Google key。
4. 模型可填写 `st-current`，代表桥接绑定的模型（不是实时跟随主界面的模型）；也可让调用端通过 `GET /models` 拉取 Google 模型目录，选择其中的具体模型。AI Studio 返回 `gemini-*`，Vertex 返回 `google/gemini-*`；调用时也接受不带 `google/` 的名称，不受绑定模型或 PayGo 名单限制。
5. 用完后关闭。关闭、更新连接或轮换 key 都会取消未完成请求。关闭会撤销桥接 key；轮换 key 后也需要更新其他插件中的 key。

「桥接」页默认只显示状态、固定连接和启用 / 关闭 / 刷新操作。“调用配置”“Vertex 协议与服务层级”“连接管理与 Debug”“桥接 API 日志”“使用说明与限制”各自独立折叠，默认收起；Debug 开启时会在折叠标题中提示。

### Vertex 协议与服务层级

展开“Vertex 协议与服务层级”可选择以下设置。运行中修改后点击“应用协议与层级”，尚未启用时则随启用操作一起应用。该分组仅对 Vertex 显示，AI Studio 不增加转换或层级控制。

| 设置 | 选项 | 说明 |
| :--- | :--- | :--- |
| 协议 | **官方 OpenAI 接口（默认）** | 使用 Google 官方 OpenAI 兼容接口。**Vertex 原生 OpenAI 模式不支持 Flex**；选择 Flex 会明确报错，不会悄悄按 Standard 发送。 |
| 协议 | **Gemini 格式转换网关** | 调用方仍使用原有的 Base URL 和 key，网关把请求转换为 Vertex `generateContent` / `streamGenerateContent`，再转换回 OpenAI JSON / SSE。支持文本、base64 图片输入、函数工具与工具结果、思考签名和 JSON 结构化输出等常用参数；无法表达的参数会明确报错。不下载远程图片 URL，也不自动改用其他协议。 |
| 层级来源 | **独立设置（默认）** | 选择桥接自己的 Standard / Flex / Priority，不修改主聊天设置。 |
| 层级来源 | **跟随主 API** | 每次调用读取 ST / Luker 最近保存的主 Vertex API 层级：优先当前连接配置中的本插件设置，否则使用当前预设设置。修改主层级后须等待宿主保存，“刷新状态”会重新检查。主 API 不是 Vertex 或保存设置无法读取时会明确报错。不会改变已绑定的账号、模型或区域。 |

- Flex 和 Priority 要求桥接已绑定的 Vertex 区域为 `global`；若区域不符，请先更改主连接区域，再点击“更新为当前连接”。
- Flex 总请求时限为 30 分钟，请同时调长调用插件的超时。第三方请求体不能覆盖桥接选定的层级。
- 协议或策略修改会取消桥接未完成的请求，Base URL 与 key 保持不变。
- 多轮工具 / 思考对话的调用端应保留返回消息的 `extra_content`：工具使用 `extra_content.google.thought_signature`，复杂的 Gemini part 与签名位置由 `extra_content.google.gemini_parts` 保留。流式调用端须合并并保存最终消息中的元数据；若修改消息内容，应同步重建或移除对应元数据，网关会拒绝内容不一致的回传，避免使用错误的签名位置。普通文本调用无需处理这些扩展字段。

### 地址、端口与状态保存

- **地址**：默认固定为 `http://127.0.0.1:18443/openai/v1`，只监听运行 ST / Luker 后端的本机回环地址。本机命令行、SDK 和其他服务均可携带桥接 key 调用，不限于 ST / Luker 插件。默认不开放浏览器跨域调用；其他电脑和公网不能直接连接。ST 部署于远程服务器时，`127.0.0.1` 指服务器，不是手机或浏览器所在设备。
- **端口**：后端首次启动按 `ST_VERTEX_PAYGO_DATA_DIR` → `<宿主 dataRoot>/vertex-paygo` → 宿主根目录 的优先级读写 `st-vertex-paygo-bridge.json`（兼容自动读取并迁移旧根目录配置；只读目录下自动回退使用内存默认端口），默认内容为 `{"port":18443}`。需要改端口时修改该文件并重启，允许 1024–65535；多实例请使用不同端口。端口占用或配置错误会阻止桥接启用，不自动换端口，也不影响主聊天 PayGo 传输。
- **自动恢复**：启用或关闭后，宿主会按用户保存当前开关、固定连接、协议与服务层级、Debug 设置和桥接 API key。**已启用的桥接会在 ST / Luker 下次启动时自动恢复，无需先打开网页；API key 与固定地址保持不变。** 关闭状态也会保存。刷新网页可读取当前后端状态。新安装或没有保存记录时默认关闭。
- **保存位置**：`<用户数据目录>/vertex-paygo/openai-bridge-state.json`，按 `0600` 模式创建；包含桥接 API key，不保存 Google 私钥或访问令牌。
- **凭据**：Google 凭据仍由宿主管理。凭据缺失、本地校验失败，或旧版宿主的绑定凭据已变更时，自动恢复会保持关闭，不会改用当前主聊天连接；可修复凭据后手动启用，或点击“关闭桥接”取消后续恢复。宿主不能提供活动凭据 ID 时，桥接绑定凭据快照，检测到活动凭据改变或删除后会停止请求，需手动更新连接。启动时不向 Google 验证远端授权，实际调用仍可能被拒绝。

### 接口、模型与限额

- 支持 `/models` 和 `/chat/completions`，包括非流式 JSON 和流式 SSE。官方模式的支持范围以 Google 官方兼容端点为准；转换模式还受转换器支持范围限制，模型是否可用由 Google 判断。
- 模型列表每次查询 Google：AI Studio 使用官方 OpenAI `/models`，Vertex 使用官方 `publishers/google/models` 目录并遍历分页。列表筛选 Gemini，排除明确用于 embedding、Live、原生音频和 TTS 的专用模型；保留 `st-current` 和绑定模型。目录不能保证所有模型在当前项目、区域或 Chat Completions 接口可用；不通过真实生成探测权限，也不拼造目录内部版本号。上游查询失败时返回错误，不用静态名单代替。
- 单次请求体上限 16 MiB；总时限通常为 180 秒，Vertex 转换网关的 Flex 为 30 分钟（包含流式输出）；每用户最多 4 个、全局最多 16 个并发请求。网关转换的非流式 JSON 响应上限 8 MiB，SSE 单事件 / 单行上限 1 MiB；超过转换边界会明确失败，不返回伪造的完成标记。
- 桥接不继承主聊天的提示词、世界书、历史或采样预设，请求参数由调用插件提供。只有 Vertex 显式选择“跟随主 API”时才读取主层级。
- 不支持反向代理连接、任意自定义上游、账号池、失败换号和原生 API 回退。上游错误直接返回调用方；第三方插件是否重试，由它自己的设置决定。

### API 日志

「桥接」页提供独立的 **桥接 API 日志**：手动刷新查看请求体原文、实际转发的请求体、响应体和错误，包括 SSE 流式正文；可以清空自己的日志。

- 日志包含提示词及模型输出，请仅在需要时分享相关片段。
- 日志按宿主用户隔离，跨重启保留，有容量上限；过长正文会显示截断标记，中断请求也会标记。
- 不记录认证头，已知桥接及上游凭据会脱敏。它与管理员诊断日志、主聊天用量账本分开。

### 本机浏览器 Debug

开发检测时，在 **连接管理与 Debug** 中开启 **Debug：允许 localhost 浏览器调用**。此选项默认关闭，随桥接配置保存，重启恢复时会保留。仍需填写桥接 API key，不提供免鉴权访问。

- 允许来源为 `http://` 或 `https://` 的 `localhost`、`127.0.0.1`、`[::1]` 页面（任意端口）；不放行公网网页或 `file://` 页面。每个用户的桥接 key 独立检查此开关。
- 修改 Debug 设置会取消当前桥接的未完成请求。
- Debug 只开放桥接数据接口的本机跨域访问，不开放 ST 管理接口，不改变 Google 上游。浏览器自身的本地网络权限限制仍可能需要在浏览器中处理。

例如在本机开发网页中调用（替换为面板显示的地址和 key）：

```js
const baseUrl = 'http://127.0.0.1:18443/openai/v1';
const apiKey = 'YOUR_BRIDGE_API_KEY';
const response = await fetch(`${baseUrl}/models`, {
    headers: { Authorization: `Bearer ${apiKey}` },
});
const models = await response.json();
console.log(models);
```

---

## 🧩 Gemini 4 原生兼容

适用于 SillyTavern / Luker 的 Google AI Studio 和 Vertex AI 原生来源，识别 `gemini-helium`、`gemini-4-helium`、`gemini-4-neon`、`gemini-4-hydrogen`、`gemini-4-carbon`、`gemini-4-argon` 与 `gemini-4-argon-cyber-permissive`。Argon 需前后端均为 0.6.0 及以上，Carbon、Hydrogen 与 Neon 需两者均为 0.6.1 及以上，预设自定义思维链双模式兼容与模型预填充前置拦截需两者均为 0.6.2 及以上，Gemini Helium 与 `cache_control` 关闭缓存写入需两者均为 0.6.3 及以上。兼容层处理思考档位映射、自定义思维链去重、媒体计入预算、工具调用签名、长输出续传与费用汇总；不会向模型下拉菜单添加 Gemini 4 选项。完整行为与限制见 [GEMINI4.md](GEMINI4.md)。

---

## 🗄️ 数据备份与恢复（SillyTavern / Luker）

配套后端会在启动、面板内更新前和恢复前，为有变化的用量账本和桥接配置保存本机快照，沿用宿主备份目录及保留份数轮换。

- **恢复**：在 **扩展程序 → ST-Vertex-PayGo →「常规」→ 恢复数据** 中选择当前用户的恢复点，确认后重启宿主生效；重启前可取消。旧后端不显示此入口。
- **影响范围**：恢复会替换较新的账本记录，并恢复当时的桥接开关与访问 key；执行前会保存当前原文件，可再选择恢复前快照撤销。
- **边界**：这是本机恢复点，不是持续备份或异地备份；聊天、Google 凭据和日志保持原有管理方式。快照包含桥接访问 key，请按敏感配置保管。
- **Luker**：完整 ZIP 选择“设置”可带走这些快照，导回后仍需在 PayGo 中选择应用。

---

## 🛠️ 诊断与日志（SillyTavern / Luker 管理员）

前端与后端插件会自动过滤并记录运行状态，默认保存在 `<宿主 dataRoot>/vertex-paygo/st-vertex-paygo.log`（支持通过 `ST_VERTEX_PAYGO_LOG_DIR` / `ST_VERTEX_PAYGO_DATA_DIR` 覆盖，只读环境下回退或自动降级，不阻断启动）：

- **查看与导出**：管理员可在 **扩展程序 → ST-Vertex-PayGo →「常规」→ 日志与维护** 中点击 **“查看日志”** 或 **“保存日志”**。
- **严格保护隐私**：日志最大容量限制为 5MB，**绝不记录**任何 API Key、服务账号内容、提示词（Prompt）、回复正文或敏感凭据。
- 桥接请求的原文日志是另一套独立日志，见 [API 日志](#api-日志)。
- *(注：TauriTavern 采用纯前端原生调用，不包含此 Node 日志功能。)*

---

## ❓ 常见问题 (FAQ)

### Q: 为什么界面找不到设置面板，或提示不兼容？

**A**：
- **SillyTavern / Luker**：统一设置入口位于 **扩展程序 → ST-Vertex-PayGo**；服务层级卡片需先在 API 连接设置中选择 **Google Vertex AI** 或 **Google AI Studio** 才会出现。
- **TauriTavern**：菜单位于 **扩展设置 → ST-Vertex-PayGo**，默认折叠，点击标题即可展开。如果提示缺少接口，说明当前所用的 Tauri 构建版本未开启第三方扩展或附加参数权限。

### Q: “服务端插件状态”始终显示未就绪（仅 ST / Luker）？

**A**：请按顺序检查：
1. 后端文件夹是否放在了 `<酒馆根目录>/plugins/ST-Vertex-PayGo-Server/`。
2. 酒馆根目录的 `config.yaml` 中是否已将 `enableServerPlugins` 设为 `true`。
3. 修改配置或放好文件后，必须**彻底关闭并重新启动酒馆终端**。

### Q: 为什么无法勾选 Flex 或 Priority 选项？

**A**：
1. 检查当前模型 ID 是否以 `gemini-` 开头。
2. 检查所选模型是否支持该层级（不支持的模型会被置灰禁用）。
3. AI Studio 官方不提供 Priority 模式。
4. Vertex AI 的 Flex / Priority 强制要求区域设为 `global`，请按照弹窗提示切换区域。

### Q: 为什么提示“该模型在此区域不可用”，或者生成被拦截？

**A**：所选 Vertex 区域不提供当前模型的 Standard PayGo。请按弹窗把区域切换到 `global`，或者在 API 面板中手动改为模型支持的区域，详见[选择服务层级](#2-选择服务层级)末尾的“Vertex 地区检查”。之前选择过“保留”的，改回支持的区域后即可正常发送。此外，如果区域填写了 `us` 或 `eu` 多地区，请确认认证模式已切换为 **Full（服务账号 JSON）**，且配套服务端插件已更新至支持多地区 REP 端点的版本。

### Q: 为什么非流式模式下的回复显示“部分估算”？

**A**：这是正常现象。在 TauriTavern 等环境下，非流式响应不会回传思考过程产生的 Token 数量。为了避免误导，插件会将其标注为“部分估算”，而不会直接算作 0 元。

### Q: 生成被拦截并提示请求失败，原因在哪里看？

**A**：参数校验或服务端准备失败时，扩展会立即终止生成并显示具体原因，保留服务端错误码和 HTTP 状态。需要更多细节时，管理员可在「常规」标签页查看日志。

---

## 💻 开发者说明

本项目使用原生 ES 模块编写，无需打包构建（用户开箱即用）。如果你需要进行二次开发或运行自动化测试：

```bash
# 仅用于安装测试辅助依赖
npm ci
# 运行单元与集成测试
node --test
```

### 第三方扩展协作接口（`window.STVertexPayGo` v1）

扩展初始化完成后会在全局暴露只读冻结对象 `window.STVertexPayGo`（同时派发 `st-vertex-paygo:ready` 自定义事件，支持 SillyTavern / Luker `server` 模式与 TauriTavern `tauri` 模式）：

- `getStatus()`：查询就绪状态、运行模式、客户端与协议版本（`protocolVersion: 3`）及当前层级状态；
- `inspectRoute(generateData)`：只读分析请求路由与原始 `reverse_proxy` / `base_url`（安全解包失败沉洞，绝不暴露任何密钥或凭据）；
- `onPrepare(listener)`：订阅脱敏后的准备完成事件（仅广播 `usageId`、模型、层级与路由标记，绝不泄露 `proxySecret` / `proxyUrl` / `ticket`）；
- `prepareTicket(generateData, { signal, state, chatId, background })`：Server 模式专用的受控单次票据申请入口，支持 `AbortSignal` 取消透传；
- `attachMessageUsage({ chatId, messageIndex, swipeId, requests })`、`readUsage(chatIdOrQuery, options)`（支持按 `ids` 精确直查及 `scope: 'chat' | 'credential'`、`credentialId`、`from` / `to` 筛选）与 `readUsageCatalog({ signal })`：供多轮工具接力或统计工具读取账本目录、将多个 `usageId` 归集到同一助手回复费用徽章并按 ID 精确对账。

完整的服务端协议契约（`protocolVersion: 3`、Vertex `us`/`eu` 多地区 REP 路由与 `vertexMultiRegions` 能力声明）、运行时目录环境变量（`ST_VERTEX_PAYGO_DATA_DIR` / `ST_VERTEX_PAYGO_LOG_DIR` / `dataRoot/vertex-paygo`）、Native Gemini 4 签名信封（`st-vertex-paygo-tool:v1:`、`st-vertex-paygo-text:v1:`）与流式错误边界说明，请参阅配套后端仓库的 [`docs/protocol-and-extensions.md`](https://github.com/mananekoha114/ST-Vertex-PayGo-Server/blob/main/docs/protocol-and-extensions.md)。

安装器的开发与测试说明见 [INSTALL.md](INSTALL.md#维护者说明)。

---

## 📜 开源协议

Copyright © 2026 [Mana Nekoha](https://github.com/mananekoha114)（@mananekoha114）

本项目采用 **[Mozilla Public License 2.0 (MPL-2.0)](LICENSE)** 协议开源。凡修改并二次分发本项目源文件者，必须遵循 MPL 2.0 的相关开源要求，并完整保留原作者署名与版权声明。
