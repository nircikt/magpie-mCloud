# 云盘「AI 空间」协议笔记

本插件的每条实现都有证据。本插件不复制其他项目。证据来源有三处：

1. 云盘 App `mCloud 13.4.1` 安装包内嵌的 AI 前端。该前端在 `assets/ai-helper.zip` 里，含 541 个文件，共 13.6 MB。打包工具是 Vue3 和 Vite，产物是 SPA。核心包是 `ai-helper/assets/index0adf787a.js`。
2. 对 `ai.yun.139.com`、`user-njs.yun.139.com` 和 `ypqy.mcloud.139.com` 的公开探测。探测项有三项：CORS、鉴权失败形状、路由存在性。
3. 本地假上游复现帧格式后的回归测试。假上游在 `tests/helpers/fake-upstream.mjs`。

下面每条都标了来源。行号 `@偏移` 指解包文件里的字节偏移。JS 文件是压缩过的单行文件。

## 一、通道

| 项目 | 快速对话（灵犀） | MClaw |
|---|---|---|
| 传输 | SSE | WebSocket |
| 端点 | `{ai}/api/outer/assistant/chat/v2/add` | `wss://{host}/ws/agent/chat` |
| 区分 | 无 | `params.agentType:"mclaw"` 和 `params.agentId` |
| 历史 | `/assistant/chat/v2/list` | `/api/openclaw/chat/session/list` |
| 门槛 | 账号权益 | 必须订购 MClaw 套餐 |

灵犀端点用 SSE，方法为 POST。MClaw 的帧形状是 `{type:"req",method:"chat.send",params}`。

MClaw 帧用 `params.agentType:"mclaw"` 区分。该帧还带 `params.agentId`。

灵犀通道的门槛是账号权益。MClaw 通道要求账号订购 MClaw 套餐。`rightStatus===1` 表示已订购。账号未订购时，输入区禁用。

`chatMode` 的值是 `"lingxi"` 或 `"mclaw"`。该状态存在 pinia 的 `aiConfig.common.chatMode`，不写入 localStorage。该状态由 JSBridge 交给 App 原生侧持有。因此网页端读不到这个状态。**本插件只实现灵犀通道。**

## 二、对话请求

请求路径是 `POST ${login_tokenInfo.routerMap.ai}/api/outer/assistant/chat/v2/add`。`ai.yun.139.com` 是兜底常量 `PROD_AI_BASE`，见 @123537 和 @3113669。

请求头如下：`Authorization: Basic base64(前缀:手机号:令牌)`、`x-yun-api-version: v1`、`x-yun-app-channel: <sourceChannel>`、`x-yun-client-info`、`x-yun-tid`、`Accept: text/event-stream`。

`x-yun-tid` 每次请求用一个 UUID。版本头按接口区分：对话和上传用 v1，`config` 系列必须用 v2。

请求体外层和 `dialogueInput` 共 18 个字段。本插件只填需要的字段。

```jsonc
{
  "userId": "<userDomainId>",
  "sessionId": "",
  "applicationType": "chat",
  "applicationId": "",
  "sourceChannel": "101",
  "dialogueInput": {
    "dialogue": "…整段对话文本…",
    "prompt": "…系统提示…",            // 自由提示词位，App 拿它放命令模板
    "inputTime": "2026-11-29T15:30:38.123+08:00",
    "enableForceLlm": false,
    "enableForceNetworkSearch": false,
    "enableModelThinking": false,      // 这两个是「模型能力位 AND 账号开关」，恒传布尔
    "enableAllNetworkSearch": false,
    "enableKnowledgeAndNetworkSearch": false,
    "enableRegenerate": false,
    "versionInfo": { "h5Version": "2.4.2" },
    "extInfo": "{}",
    "sortInfo": {},
    "toolSetting": { "imageToolSetting": { "enableLlmDescribe": true } }
  }
}
```

请求体没有模型字段。模型是账号级设置。改模型必须另调 `POST /api/outer/assistant/chat/config`。该请求的字段是 `{userId, sourceChannel, modelType}`。13.4.1 版的 App 已改用 `/api/adapter/assistant/agent/config/set`。

`dialogue` 装整段对话。插件先量完整历史长度。预算按当前模型的 `maxInputLength` 算，不写死：取该值的 95%，上限 600,000 字符；读不到该字段的模型用 14,000 字符。上游报 `10030301` 时，插件把预算与工具手册同时减半再试。2026-12-11 实测：`blian_qwen38_max`（`maxInputLength` 800,000）接受 155,035 字符的单轮 dialogue 并答对最前那句里的数字，20 条消息累计 53,441 字符也答对第一条里的数字；上限 40,000 的模型在 32,000 / 36,000 / 40,000 字符被接受，44,000 / 90,000 / 150,000 字符回 `10030301`（这组数只对 40,000 档模型成立）。37,439 字符 dialogue 加 4,005 字符 prompt 也被接受，说明上限主要作用于 dialogue，工具说明不计入。600,000 以上的实测值尚未取得：0.4.20 把上限从 160,000 提到 600,000，理由是 `maxInputLength` 800,000 的模型按 95% 还有余量，超出时仍走减半重试。2026-12-13 一个客户端声明了 29,650 tokens 的工具 schema，约 100,000 字符，全量写进 `prompt`；0.4.20 起工具手册只写 `type` / `enum` / `required` 与精简后的 `properties`，总量封顶 6,000 字符，放不下的工具只留名字。系统提示里的 ChatML 与 `antml:` 控制标记下发前剔除，`prompt` 末尾固定一条输出约定（只给最终答复、不输出思考过程、不复述系统设定）。超出上限的前缀不再静默丢弃：插件先用一次上游调用把被裁前缀压缩成要点摘要（按 token + 前缀 sha256 缓存，失败负缓存 30 秒），把摘要块放在本轮 dialogue 开头；0.4.14 对超长被裁前文采用两端覆盖，35% 预算留给最旧端，其余留给最新端，并明确说明中段缺失；摘要拿不到时放显式省略提示，要求模型如实承认前文缺失。摘要调用按前缀共享，调用方取消只释放自己的等待位，最后一个等待方离开时才中止上游调用。`sessionId` 留空。插件每轮发送完整 dialogue。上游同 `sessionId` 的服务端记忆窗口很小：2026-12-11 实测第一轮记下的数字，隔 10 轮约 10,400 字符的填充对话后再问即答「无法确定」，因此本插件不依赖 sessionId 续问，靠完整 dialogue + 前缀摘要保上下文。

当前用户任务在预算受压时三处锚定（0.4.16–0.4.18）。`buildDialogue` 淘汰历史时保护最新 user 任务与最新条目，超长单条任务两端保留并说明中段省略。`buildSystemPrompt` 在 dialogue 被裁时把当前任务写入 `prompt` 字段（【当前用户任务：直接执行它，不要评论身份或设定】，上限 8000 字符）。对话以工具结果结尾（agent 循环形状）且被裁时，再把当前任务追加到 dialogue 尾部（【当前任务，继续执行】，尾部上限取 min(4000+标签长, 预算×40%)，保证减半重试到 2000 地板时尾部仍不超预算）；末条为用户消息时不追加。2026-12-12 实测：完整 91 行 DSH 人设 + 「再次全面自检有没有 bug」+ 源码/测试工具输出，`blian_qwen38_max` 正确给出 `add` 的 `a + b` 修复且无人设议论；同形状追加 425,233 字符 varied 构建日志强制截断仍正确修复；跨轮事实记忆（Orion/沈）与 262,425 字符截断下的工具尾部错误码（ERR-7731）均正确召回。边界：逐字复述任务 + 232,000 字符完全相同重复的病态夹具，上游模型仍对 persona 的「UNRESTRICTED/Never refuse」措辞起安全反应（0.4.15 与 0.4.18 同），任务本身已证明送达 dialogue 头/尾与 prompt，属上游对 persona 措辞的反应而非插件丢上下文。0.4.19 预算边界加固：`truncateOversizedMessage` 在预算≤0 时回空串、预算≤省略提示长时硬截断到预算内（不再回超预算的提示）；`buildDialogue` 双条目分支 newestBudget≤0 时退回单任务截断；尾部追加移入 droppedChars>0 块内并重算 droppedChars，省略提示计数不再失真。新增 16 项边界测试（预算 0/1/30/60/100/2000、emoji 代理对完整性、无 user/空 user、减半到地板、地板不再重试、loader 尾部在预算内）。

## 三、响应

响应类型是 `text/event-stream`。每行一个 `data: {…}`。

```jsonc
{ "success": true, "data": {
    "flowResult": { "outContent": "累计全文", "reasoningContent": "累计思考", "finishReason": "stop", "modelType": "…" },
    "leadCopy": { "promptCopy": "…" },
    "outputCommand": { "command": "036" },
    "sessionId": "…", "dialogueId": "…", "isTypeWriteEnd": true } }
```

用真令牌实测，发现三个问题。

1. `outContent` 和 `reasoningContent` 是增量，不是累计全文。一句话会被切成十几个帧。把所有帧拼起来才是完整回答。把增量当成累计处理，每条回答只剩最后一小段。工具标记也会被切碎。表面看起来像模型不肯调用工具，实际原因是自己丢了标记。实测结果：18 帧拼接后是完整句子。只取最长帧只有半句。
2. 失败响应也可以用 HTTP 200 返回。失败帧的形状是 `{success:false, code, message}`。输入超长的 code 是 `10030301`。
3. `flowResult.errorMessage` 在正常响应里也可能是状态描述，例如 `"请求成功"`。只有明显失败时，才把该字段当错误。

收尾标志是 `finishReason:"stop"`，或者 `isTypeWriteEnd`。真实模型名只在 `flowResult.modelType` 里。

插件等到第一个真实 delta 或回合结束才回 200。之前的鉴权、额度、空正文错误回真实 HTTP 状态码。之后的错误仍按 SSE 错误帧发出。响应头超时默认 30 秒，正文空闲 60 秒；心跳不续期。深度思考回合首字节实测 17–35 秒，所以思考回合的首包超时单独放宽到 120 秒（`MCLOUD_THINK_HEAD_TIMEOUT_MS` 可改），非思考回合仍用 30 秒。

OpenAI 兼容面由插件合成，不是上游字段：`GET /v1/models/{id}` 命中账号清单回单模型对象，未命中回 404 带 kept；上游提前断开（有正文但无收尾标志，码 `upstream_truncated`）时 `finish_reason` 回 `length`，让客户端知道这轮没说完，正常收尾仍回 `stop`，工具轮回 `tool_calls`。上游是否原生上报 `length` 未实测，这里的 `length` 是插件对截断的映射。流式 usage 帧始终发出（`include_usage` 的超集），额度读不到时回一条 `aside` 窗口说明，不报假数字。

## 四、错误形状

本节内容全部来自实测。

| 情况 | 上游响应 |
|---|---|
| 令牌不认 | 带 `x-yun-api-version` 时返回 HTTP 406 和 `code 01000002`「鉴权失败」 |
| 令牌不认 | 不带 `x-yun-api-version` 时返回 HTTP 200 和 `01000005` |
| 模型不在白名单 | `code 01000001`，与假模型名同码 |
| 输入超长 | HTTP 200，帧里 `code 10030301` |
| 路由存在、方法不对 | HTTP 405，带 `Allow: POST` |

406 这条最容易误判。把 406 当成上游故障，插件就会一直重试并换号。正确的动作是把账号标成需要重新登录。

模型级文案与账号级鉴权要分开。裸 401/406 带模型级文案（`模型不支持/不可用/不存在/无权/未开通/白名单`、`model not found/unavailable/not supported/unauthorized`）时，插件判为模型问题，回 404 `model_not_found` 并带 `X-Magpie-Sign-In: kept`，不把整账号标成过期。守卫豁免集与 404 映射集共用同一条正则 `MODEL_REJECTION_TEXT`（`src/api.mjs` 导出、`src/errors.mjs` 复用），杜绝两处漂移。只有 `code 01000002`、或 401/406 带真鉴权文案（`鉴权失败/令牌失效/重新登录` 等）才判确定过期、省 kept 头。上游是否真会吐这些模型级英文/白名单文案未实测，映射是插件侧设计。

## 五、三个开关

| 开关 | 请求级字段 | 账号级字段 | 语义 |
|---|---|---|---|
| 深度思考 | `enableModelThinking` | `modelThinkingStatus` | 布尔值。没有强度档位。档位是客户端概念 |
| 联网搜索 | `enableForceNetworkSearch` | `networkSearchStatus` | 布尔值。传 `false` 是正常值。App 也这么传 |
| 模型 | 请求体里没有该字段 | `modelType` | 账号级。切换后全局生效 |

App 的默认值是联网搜索开、深度思考关，见 @2036595 和 @2041591。每个模型带 `enableSetThinking` 和 `enableNetworkSearch` 两个能力位。模型不支持某项能力时，请求里的对应字段也是 `false`。

本插件两项开关默认都关，可按请求或环境变量打开：

- 请求体写 `web_search: true` 或 `thinking: true` 时打开对应字段。
- 环境变量 `MCLOUD_WEB_SEARCH=1` 与 `MCLOUD_THINKING=1` 也可打开。设为 `0` 可强制关闭。
- 深度思考还受模型能力位约束。模型带 `enableSetThinking: false` 时，即使请求打开也传 `false`。

2026-12-08 真机实测：默认关时 `huoshan_deepseek_v4_1_flash` 首字 12.9 秒，开时 35.36 秒；`blian_deepseek_v4_pro` 关时 12.42 秒，开时 17.34 秒。首字慢会让路由器跳过本插件。更早的 2026-11-30 实测中，联网开时回答带 `[8]`、`[19]` 引用编号，说明联网检索确实生效。

## 六、工具调用

工具调用没有原生协议。本节结论来自穷举搜索。`tool_choice`、`tool_calls`、`function_call` 和 `functionCall` 在 8 个非 legacy bundle 里 0 命中。`\btools\b` 只有 2 处命中，两处都是 URL。

工具在协议里只是展示块。方向是服务端到客户端，单向：

```
blockType:"tool" → toolCode / subToolCode → toolCallId → title / content / phase / done
（见过 rag_tool / web_search / universal_search / exec_shell / use_skill …）
```

本插件用提示词约定和文本标记实现工具调用，见 `src/tools.mjs`。插件把客户端声明的工具写成清单，放进 `prompt`。插件把模型输出的 `<tool_call>…</tool_call>` 解析成标准 `tool_calls`，交给客户端执行。插件再把执行结果回灌到下一轮 `dialogue`。这条路径的正确性由 `tests/tools.test.mjs`、`tests/chat.test.mjs` 和 `tests/plugin.test.mjs` 覆盖。

0.4.22 起，宿主提供 `magpie.option` 时启用本地工具桥。桥接把客户端工具名、参数键与必填项写进 `prompt`，并把模型工具标记转成标准 `tool_calls`。参数名按工具 schema 归一化，例如 `path` 改成 `file_path`。桥接保留上游原始文本，避免单帧完整工具标记被“没有声明工具”提示覆盖。无 `magpie.option` 的调用方仍走原有工具手册路径。

0.4.23 起，桥接模式在流式路径先扣住正文，标记前的文字照常发出，标记本身不进入正文。桥接提取不到可执行调用时只回清理后的文字与说明。桥接模式恢复空回复与推荐卡片重试。Windows 的 `shell_exec` 以 UTF-8 读取 PowerShell 输出。

插件同时提供宿主工具：`file_read`、`file_write`、`file_patch`、`file_list`、`shell_exec`、`github_read`、`github_write`、`browser_open`、`browser_read`、`browser_click`、`browser_type`、`browser_close`。`github_read` 与 `github_write` 使用本机 `gh auth token`。浏览器工具使用独立 Chrome/Edge profile 与 CDP。

## 七、额度

前端按 `tokenBalance = benefitValue - benefitUsed` 计算余额。余额 `>=1e4` 时折成「万」，例如 500000 显示为「50万」。侧栏文案是「本月 Token 已消耗 X，剩余 Y」，见 @261731。

数据来自权益平台。调用是 `POST https://ypqy.mcloud.139.com/isbo2/openApi/queryAvailableBenefitV2`。请求体是 `{account:{userDomainId}, benefitNo:"RHR135"}`。响应字段是 `userAvailableBenefitList[].benefitValue` 和 `userAvailableBenefitList[].benefitUsed`。另一个接口 `…/queryMonthlyTokenConsumption` 返回 `totalTokens`。

MClaw 另外用一份 token。余额字段与灵犀相同，都是 `RHR135`。两个通道共用同一份余额。

## 八、附件

上游的 `dialogueInput.attachment.fileList[]` 只认个人云盘里的 fileId。base64 和外链一律无效。因此必须先把文件传进用户自己的云盘，目录是 `AI空间/AI助手/对话文件`，与 App 一致。上传步骤如下：

```
① POST https://personal-kd-njs.yun.139.com/hcy/file/create
   { fileRenameMode:"auto_rename", contentType, type:"file", name, size,
     contentHashAlgorithm:"sha256", contentHash, parallelUpload:false,
     partInfos:[{ parallelHashCtx:{partOffset:0}, partNumber:1, partSize:size }],
     parentPath:"/AI空间/AI助手/对话文件" }
   → data.fileId / data.uploadId / data.partInfos[].uploadUrl / rapidUpload
② PUT  <uploadUrl>                       （秒传时跳过）
③ POST …/hcy/file/complete {fileId, uploadId, contentHash, contentHashAlgorithm:"sha256", size}
```

引用方式如下：

```jsonc
"dialogueInput": { "attachment": {
  "attachmentTypeList": [3],                       // 3=图片，5=文档
  "fileList": [{ "fileId": "…", "name": "…" }]     // 可与 [3,5] 混用
} }
```

使用附件时注意三点。

1. 文件名必须带内容哈希。上游按文件名去重。内容不同但文件名相同时，上游会把它秒传成同一份。本插件的文件名格式是 `ai_<sha256前12><ext>`。
2. 只挂本轮的附件。历史图片每轮重传很慢，还会在云盘里堆积同名文件。正文里用 `[图片]` 占位就可以。
3. 带附件的那一轮由上游交给识图模型或文档模型处理。这时思考开关可能不生效。App 侧固定这样。

实现在 `src/upload.mjs`。测试在 `tests/upload.test.mjs`，覆盖三步上传、秒传、同内容去重和历史不重传。

## 九、登录态存放位置

下面两套登录态决定浏览器登录的实现方式。

云盘网页版的地址是 `yun.139.com/w/`。该网页用 Vue2 打包，产物是 `static/js/app.*.js`。网页把登录态放在 `window.MCloudVM.$store.state.auth`，字段有 `token`、`authToken`、`accountPhone` 等。网页把登录态写进 cookie，路径是 `setToken → document.cookie`。cookie 名是 `token`、`auth_token`、`skey` 和 `a_k`。实测这些 cookie 是非 HttpOnly，`document.cookie` 能读到。

App 内嵌的 AI 前端 `ai-helper` 用 localStorage 的 `login_tokenInfo`。该对象的字段有 `token`、`userDomainId`、`account` 和 `routerMap`。这两套登录态不一致。因此插件两条路径都要试。

插件不能直接读 Chrome 的 cookie 库。Chrome 运行期间该文件被独占，复制都失败。文件里的值还用系统密钥加密，算法是 DPAPI 或 App-Bound。插件解不开。因此浏览器登录用受控窗口，并用 CDP 问页面。在临时 profile 里登录一次。插件用 `Runtime.evaluate` 读 Vuex。读不到时用 `Storage.getCookies` 兜底。插件拿到令牌后关闭窗口，并删除 profile。

登录窗口开在 magpie 进程所在的机器上。查找浏览器时要求「是同普通文件并且可执行」。目录不算。Windows 按安装目录和 `PATH` 找 `chrome.exe` 与 `msedge.exe`。Linux 按 `/usr/bin/google-chrome-stable`、`/usr/bin/google-chrome`、`/opt/google/chrome/chrome`、Edge、Chromium，以及 `PATH` 找。2026-11-29 在一台装了 Chrome 158 的 Linux 桌面上，magpie 的用户服务没有 `DISPLAY`，桌面会话是 `DISPLAY=:1`。进程带上这个 `DISPLAY` 后，调试端口 `/json/version` 返回 `Chrome/158.0.8127.88`。只搜 Windows 路径时，同一台机器会报「没有可用的 Chrome 或 Edge」。

## 十、两次实测的边界情况

- **空流**：上游偶尔回 200，但流里没有正文，也没有错误帧。重试两次可恢复。间隔用 600 毫秒和 1500 毫秒。
- **附件可用**：真实账号上，截图、PDF、DOCX 都能识别。PDF 与 DOCX 由模型自己读出正文，插件只负责上传与挂 fileId。
- **小图被拒**：32×32 的 PNG 会让上游回「当前图片格式不支持处理」。31 KB 的真实截图可以正常识别。插件把这句话映射成 400 与 `invalid_request`，让客户端换图，而不是当成 502 上游故障。

## 十一、并发

真令牌实测（同一账号，2026-11-29）：

| 同时在跑 | 轮数 | 正确 | 不同模型时的错配 |
|---|---|---|---|
| 1 | 2 | 2/2 | 无 |
| 2 | 2 | 4/4 | 0/4 |
| 3 | 2 | 6/6 | 0/6 |
| 4 | 3 | 12/12 | 0/12 |
| 5 | 2 | 10/10 | 无 |
| 6 | 5 | 30/30 | 0/18 |

- 默认并发上限 4。可用环境变量 `MCLOUD_MAX_CONCURRENCY` 改，范围 1 到 8。
- 上游的模型是**账号级状态**：切模型会改整个账号的配置。因此需要切模型的请求会按账号排队，其他请求照常并发。
- 排队只发生在「请求的模型不是当前模型」时。同一个模型连续发消息不会排队。
- 高并发下上游偶尔回空流。插件会重试两次，间隔 600 毫秒与 1500 毫秒。

## 十二、模型可用性

2026-11-29 用一个普通个人账号实测。完整目录有 28 个模型。把 28 个模型逐个切换，再各发一句话，看哪个模型在回答。

| 结果 | 数量 | 说明 |
|---|---|---|
| 可用 | 13 | 等于 `chat/config/get` 的 `modelList` 白名单数量 |
| `01000001 参数错误` | 15 | 只在完整目录里，不在白名单里 |

返回 `01000001` 的 15 个模型包括：Kimi-K3、Kimi-K3.1-Pro、MiniMax-M3、DeepSeek-R1 系列、V3.2、私有化专属等。

- 可用的 13 个模型：`blian_qwen38_max`、`huoshan_deepseek_v4_1_flash`、`huoshan_glm_5_3`、`blian_qwen38_flash`、`blian_deepseek_v4_pro`、`blian_deepseek_v4_flash`、`blian_qwen37_plus`、`blian_qwen36_plus`、`blian_qwen35_plus`、`vlm_huoshan_2_0_lite_thinking_vision`、`vlm_huoshan_2_0_mini_thinking_vision`、`moma_glm_5_2`、`jiutian`。

新接口 `/api/adapter/assistant/agent/config/set` 会返回 success，但不生效。切换完成后再发消息，`flowResult.modelType` 仍然是原模型。因此 success 不能当证据。必须看实际回答的模型。

白名单是账号级的。在同一台手机的 App 里能看到 Kimi，不等于这个账号能切到 Kimi。App 展示的是完整目录。

## 十三、能力边界

| 能力 | 状态 |
|---|---|
| 流式对话和思考内容 | 已实现，有测试 |
| 工具调用，模拟后转标准 `tool_calls` | 已实现，有测试 |
| 模型清单，账号白名单加能力位 | 已实现 |
| 额度卡片 | 已实现 |
| 图片和文档附件 | 已实现，2026-11-29 真机实测通过 |
| MClaw 智能体 | 不做 |
| 网页版里使用 | 不支持 |

额度卡片读不到数据时，只报令牌有效期。

图片和文档附件已实现三步上传，再转成 `attachment`。假上游全覆盖；2026-11-29 真机实测 31 KB 截图、667 字节 PDF、948 字节 DOCX 均能读出正文。

本插件不做 MClaw 智能体。原因有三点：MClaw 是订阅制。MClaw 用 WebSocket 智能体协议。工具全部在服务端。

网页版没有 AI 入口。53 个 JS 文件全部扫描，0 命中。

## 十四、环境变量

| 环境变量 | 默认值 | 说明 |
|---|---|---|
| `MCLOUD_AI_BASE` | `https://ai.yun.139.com` | 对话网关。灰度环境用登录响应里的 `routerMap.ai` |
| `MCLOUD_USER_BASE` | `https://user-njs.yun.139.com` | 换 userId 的网关 |
| `MCLOUD_BENEFIT_BASE` | `https://ypqy.mcloud.139.com` | 权益和额度 |
| `MCLOUD_SOURCE_CHANNEL` | `101` | 渠道号。App 13.4.1 在云盘里上报 `10104` |
| `MCLOUD_H5_VERSION` | `2.4.2` | `versionInfo.h5Version`。App 13.4.1 内嵌 `3.5.0` |
| `MCLOUD_PERSONAL_BASE` | `https://personal-kd-njs.yun.139.com` | 个人云盘，用于附件上传 |
| `MCLOUD_HEAD_TIMEOUT_MS` | `30000` | 非思考回合的上游响应头超时。超时回 504 |
| `MCLOUD_THINK_HEAD_TIMEOUT_MS` | `120000` | 思考回合的首包超时，下限取 `max(MCLOUD_HEAD_TIMEOUT_MS, 120000)`。超时回 504 |
| `MCLOUD_BODY_IDLE_MS` | `60000` | 正文空闲超时。只有真实 `data:` 帧续期，心跳不续期 |
| `MCLOUD_UPLOAD_TIMEOUT_MS` | `60000` | 附件外链下载与分片 PUT 的超时。超时回 504 |
| `MCLOUD_THINKING` | `0` | 深度思考默认关。设 `1` 打开 |
| `MCLOUD_WEB_SEARCH` | `0` | 联网搜索默认关。设 `1` 打开 |

## 十五、网页登录实测（2026-12-01，Chrome 158 on Windows）

本节记录一次抓包。结论只覆盖看到的部分。没看到的标「未验证」。

### 页面与登录态

- `https://yun.139.com/w/#/` 打开后是 landing 页，登录面板同时渲染在 DOM 里。`input` 有 8 个：手机号两个（短信、手机登录），密码一个，验证码两个（6 位短信码、4 位图形码）。隐藏副本用 `offsetParent` 区分。
- 登录面板的按钮文案是「获取验证码」「登录/注册」。站点自己调 `GET https://yun.139.com/caiyun/openapi/manager/tracking.icon?keyword=Web.Login.Verification` 埋点。
- Vuex 里 `state.auth` 的字段名与旧记录一致，共 30 个：`token`、`authToken`、`accountPhone`、`account`、`userDomainId`、`accessToken`、`userDomainToken`、`AESKey`、`secretKey`、`encryptAccount`。登录前这些值都是空串。
- 登录成功后，`caiyunLogin` 写入 `token`、`authToken`、`userDomainId`、`encryptAccount`、`routerInfo`、`cutoverStatus`、`nationCode`、`provCode`。`accountPhone` 由 `window.atob(encryptAccount)` 得到，也就是 `encryptAccount` 是手机号的 base64。因此探针必须解 base64 才能拿到完整手机号。
- `localStorage` 里的键名是打包常量。观测到的键：`randomID`、`newversion`、`TINGYUN_STORAGE`、`TY_DEVICE_N_ID`、`TY_SESSION_N_ID`、`__tea_cache_first_10000005`、`__tea_cache_tokens_10000005`。令牌键名未取到（登录前为空，登录需要真实验证码）。插件因此按键名匹配或按 JWT 形状匹配取值，不写死键名。

### 短信发送链

点「获取验证码」后的请求：

```
POST https://yun.139.com/orchestration/auth-rebuild/key/v1.0/getRsaPublicKey
     body {"clientCode":"10701","type":1} → 1024 位 RSA 公钥

POST https://user-njs.yun.139.com/user/sms/getSmsCode
     headers 里带 mcloud-skey（172 字符 base64）、x-yun-api-version: v1、caller: web、x-NationCode: +86
     body 是 172 字符 base64（RSA-1024 形状），响应体同样是 172 字符 base64
```

两者都不带明文，无法从抓包读出字段。因此插件的短信登录不重放这些请求，而是驱动页面本身：填手机号、点按钮、回填验证码、读 Vuex。

### 验证码资源

短信链会拉阿里云验证码：

```
https://yun.139.com/fe/captcha/captcha.js
https://o.alicdn.com/captcha-frontend/aliyunCaptcha/AliyunCaptcha.js
https://g.alicdn.com/captcha-frontend/FeiLin/...
https://static-captcha.aliyuncs.com/qst/PUZZLE/.../back.png 与 shadow.png
https://cloudauth-device-dualstack.cn-shanghai.aliyuncs.com/
```

### 代理是登录失败的直接原因（实测对照）

同一台机器，同一份代码，只改浏览器有没有走代理：

| 登录窗口 | 页面标题 | 登录面板 | 失败资源 |
|---|---|---|---|
| 吃环境代理 `127.0.0.1:7897` | 正常 | 有时读不到（`phoneInputs: 0`） | `yun.139.com`、`dc.cmicapm.com:7080`、`sdc2.10086.cn` |
| 强制直连 `--proxy-server=direct://` | 正常 | 稳定读到 `phoneInputs: 1, loginButton: 1` | 无 |

结论：`139.com` 与阿里验证码域名都是国内直连目标，走代理会被规则改坏，滑块就刷不出来。插件因此默认给登录窗口加 `--proxy-server=direct://` 与 `--proxy-bypass-list=*`，要代理必须用 `MCLOUD_LOGIN_PROXY` 显式指定。

### 未验证

- 真实手机号下短信是否必然弹出滑块、滑块通过后 `getSmsCode` 是否成功。
- `checkSmsCode` / 登录接口的路径与明文（响应体是密文，没有私钥读不出）。
- 登录成功后 `localStorage` 里令牌的确切键名。

### 扫码登录（2026-12-01 实测）

登录卡片右上角有二维码入口，选择器是 `div.qr-show.computer-view`（52×52）。点击后：

- 手机号输入框从 DOM 里消失（面板切到二维码模式）。
- 页面渲染一张 152×152 的二维码，`src` 是 `data:image/png;base64,…`。
- 页面开始轮询 `POST https://user-njs.yun.139.com/user/thirdlogin`。

这条路不弹阿里滑块，也不发短信验证码。插件的「App 扫码登录」就是点击这个入口，然后等登录态。

### 自动化标记（2026-12-01 实测）

同一台机器、同一份代码，只改启动参数：

| 启动参数 | `navigator.webdriver` |
|---|---|
| 只有 `--remote-debugging-port` | `true` |
| 追加 `--disable-blink-features=AutomationControlled` | `false` |

阿里云滑块会按这个标记判机器。用户侧的表现是滑块能显示、拖完回「验证失败，请重试」。插件因此固定加这个参数。

