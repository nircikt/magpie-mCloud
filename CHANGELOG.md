## 0.5.9 (2026-12-18)

### 变更

- **工具只在内部执行**：移除插件返回对象的 `tool` 钩子。本机文件、命令、浏览器和 GitHub 工具仍供内部 Agent 使用，但不再出现在 Magpie 的“给智能体的工具”列表。
- **回归锁**：新增插件对象不得声明 `tool` 的测试。全量 467 项通过，交付门全绿。

## 0.5.8 (2026-12-18)

### 新增

- **混合流式**：正文先经过 400 字符安全窗口。窗口内没有工具标记或思考泄漏时开始边生成边发送；工具轮继续扣住，直到工具结果返回。
- **契约快照检查**：新增 `tools/contract-diff.mjs` 和 `docs/contract-baseline.txt`，Magpie 升级后可对比内嵌插件契约。
- **发布验收**：新增 `tools/verify-release.mjs`，检查 GitHub 提交、本地版本、Magpie 安装版本、插件状态和 provider 状态。
- **能力边界文档**：README 增加登录、流式、思考、附件、本机工具、浏览器、GitHub、上下文和已知限制。

### 修复

- **思考轮不提前外发**：流式安全窗口识别到思考文本时扣住不发送，重试得到最终答复后才放行。
- 全量 466 项测试通过，交付门全绿。

## 0.5.7 (2026-12-18)

### 修复

- **思考过程混入正文**：流式回复把上游思考内容误写成 `content`。现在只写入独立的 `reasoning_content` 字段，不再出现在最终答复正文。
- **思考开关生效**：只有请求明确开启深度思考且模型支持时才回传 `reasoning_content`；普通请求即使上游返回思考片段也会丢弃。
- **上游把思考写进正文**：运行层识别中英文分析式开头并自动重试。连续失败时返回明确提示，不把原始思考过程交给客户端。
- 新增流式思考隔离、普通请求丢弃思考、思考泄漏重试与连续泄漏兜底测试。全量 460 项通过，交付门全绿。

## 0.5.6 (2026-12-18)

### 修复

- **工具标记判定**：用完整 `<tool_call>` 判断是否存在工具调用，避免未闭合标记被当作普通正文直接返回。
- **调试日志**：`MAGPIE_MCLOUD_DEBUG_TOOL=1` 时输出原始工具输出，便于定位上游格式漂移。
- 全量 456 项通过，交付门全绿。


### 修复

- **未闭合工具调用**：模型输出 `<tool_call>{JSON}` 但缺少 `</tool_call>` 时，只要 JSON 合法且工具名/参数通过校验，就按工具调用执行。
- **DSML 残片清理**：未闭合调用后面的 DSML 残片不再进入最终正文或工具结果。
- 新增未闭合调用回归测试。全量 456 项通过，交付门全绿。


### 修复

- **工具调用格式失败可回灌重试**：模型输出 `<tool_call>`、DSML 或文本调用但解析失败时，运行层把解析错误与原始输出作为工具结果回灌，最多重试两次，不再直接把失败当最终答复。
- **保留原始工具输出**：解析结果返回 `rawText`，运行层保留 `rawToolOutput`，便于扩展解析器与排查。
- **文本调用兜底**：支持 `invoke name="..."` 后跟 `key=value` 参数的文本形态，并转换为标准内部工具调用。
- 全量 455 项通过，交付门全绿。


### 修复

- **DSML 工具调用兼容**：真机模型可能用 `<｜｜DSML｜｜ invoke ...>` 输出工具调用。现在运行层把它转换成标准内部工具调用，参数仍按 schema 校验，包裹标签不进入用户正文。
- 真机验证：非流式内部读取文件成功，流式正文无 `tool_call` / `DSML` 标记。
- 全量 455 项通过，交付门全绿。


### 变更

- **删除工具桥**：移除 `src/tool-bridge.mjs`、本地工具桥选项、客户端工具分支与桥接测试。
- **插件内部 agent 执行层**：普通聊天也注入内部工具清单。模型输出 `<tool_call>` 后由插件执行工具、回灌结果，再继续调用灵犀直到最终答复。
- **客户端只收普通文本**：流式与非流式都只返回文本内容，不再出现 `tool_calls` 帧。
- **卡片错误修复**：内部 agent 模式下推荐卡片不再直接返回 `invalid_request`；无工具旧契约仍保留 400。
- **旧契约测试清理**：删除绑定客户端工具桥的流式尾段测试；新增内部执行层回归测试。
- 全量 454 项通过，交付门全绿。

## 0.4.23 (2026-12-17)

### 修复

- **流式桥接泄漏原始标记**：桥接模式下正文先按原生工具轮的方式扣住；标记前的正文正常发出，`<tool_call>` 原文不再进入客户端正文。
- **未知工具回显标记**：桥接找不到可执行调用时，正文只给清理后的文字与说明，不再把模型原始标记回给客户端。
- **桥接丢重试**：桥接模式恢复空回复重试与推荐卡片重试，工具名仍按客户端声明的清单校验。
- **PowerShell 中文乱码**：`shell_exec` 在 Windows 上强制 `Console.OutputEncoding` 与 `$OutputEncoding` 为 UTF-8，中文输出不再变成乱码。
- **浏览器关闭后打不开**：关闭时删除残留的 `DevToolsActivePort`，重新打开会启动新窗口；旧调试端口连接失败时自动回退到新进程。
- **工具调用帧顺序**：流式工具轮的 `finish_reason: tool_calls` 改到工具调用帧之后发出。
- 新增 2 项桥接回归测试（流式不泄漏标记、未知工具不回显标记）。全量 462 项通过，交付门全绿。

## 0.4.22 (2026-12-16)

### 新增

- **本地工具桥**：宿主提供选项通道时，把客户端工具名与参数键写进提示词，把模型工具标记转成标准 `tool_calls`。无宿主选项时保留原有工具手册路径。
- **文件工具**：新增 `file_read`、`file_write`、`file_patch`、`file_list`，可访问绝对路径，支持 UTF-8 与 base64。
- **命令工具**：新增 `shell_exec`，Windows 走 PowerShell，其它平台走 sh，带 60 秒超时和取消。
- **GitHub 工具**：新增 `github_read`、`github_write`，使用本机 `gh` 登录态，通过 GitHub REST API 读写单文件并推送。
- **浏览器工具**：新增 `browser_open`、`browser_read`、`browser_click`、`browser_type`、`browser_close`，使用受控 Chrome/Edge 窗口与 CDP。
- 新增 3 项工具桥回归测试。全量 460 项通过，交付门全绿。

## 0.4.21 (2026-12-16)

### 修复

- **当前任务锚定**：请求体 `prompt` 一开始写出当前用户任务，再写系统提示和工具手册。上下文受压或重试时任务仍在首要位置。
- **工具清单可读**：单列全部可用工具名，并在预算内保留每个工具的 schema。预算不足时先缩短描述，再省略 schema，最后才截断清单。
- **工具决策规则**：明确区分“只回答”和“必须动手”。本机文件、当前目录、磁盘状态与外部查询要求先调用工具，不再凭空回答“没有工具”。
- **卡片重试**：上游返回功能推荐卡片且本次声明了工具时，重试一次并要求直接输出工具调用标记。无工具请求仍立即返回明确的 400。
- 新增 4 项回归测试。全量 457 项通过，交付门全绿。

## 0.4.20 (2026-12-13)

### 修复

- **上下文被过早裁掉**：对话预算上限从 160,000 字符提到 600,000 字符。`maxInputLength` 800,000 的模型不再在 16 万字符处被截断、改走摘要。600,000 以上的上游实测值尚未取得。
- **工具手册塞满 `prompt`**：手册只写 `type` / `enum` / `required` 与精简后的 `properties`，默认封顶 6,000 字符；放不下的工具只留名字。2026-12-13 一个客户端声明 29,650 tokens 的 schema，约 100,000 字符。
- **控制标记与思考外泄**：系统提示下发前剔除 ChatML（`<|…|>`）与 `antml:` 标记；`prompt` 末尾固定一条输出约定，要求只给最终答复、不输出思考过程、不复述系统设定。
- **摘要请求不可取消**：摘要调用按前缀共享并计数等待位，最后一个调用方离开时中止上游调用。此前调用方取消后上游仍跑满 60 秒空闲窗口。
- **超限重试不缩 `prompt`**：`10030301` 重试同时把工具手册缩到四分之一。此前只缩 dialogue，被 `prompt` 撑爆的请求重试必败。
- 新增 9 项回归（预算上限、控制标记、输出约定、手册封顶、schema 精简、重试缩手册、共享摘要取消、整段直送、首个工具参数爆炸）。全量 453 项通过，交付门全绿。

## 0.4.19 (2026-12-12)

### 修复

- 预算边界审计加固。`truncateOversizedMessage` 预算≤0 回空串；预算≤省略提示长时硬截断到预算内，不再回一条超预算的省略提示。
- `buildDialogue` 双条目分支 newestBudget≤0 时退回单任务截断，不再产生负预算切片。
- 任务尾部追加移入 droppedChars>0 块内，尾部上限取 min(4000+标签长, 预算×40%)，并重算 droppedChars。减半重试到 2000 地板时尾部仍不超预算，省略提示计数不再失真。
- 修复 CHANGELOG 与 docs/protocol.md 的 U+FFFD 乱码替换符。
- 新增 16 项预算边界测试。全量 444 项通过，交付门全绿。

## 0.4.18 (2026-12-12)

### 修复

- 预算受压且对话以工具结果结尾（agent 循环形状）时，把当前用户任务追加到 dialogue 尾部（【当前任务，继续执行】），上限 4000 字符两端保留。
- 0.4.17 实测：任务在 prompt 与 dialogue 头部均送达，但真实模型在 26 万字符工具噪声下仍注意力落在末尾工具内容、忽略更早任务。尾部最近位置修复注意力。
- 末条为用户消息时不追加（问句本身已在最近位置），跨轮事实回忆经前文摘要保持不变。全量 428 项通过。

## 0.4.17 (2026-12-12)

### 修复

- 预算受压时把当前用户任务同时写入 prompt 字段（【当前用户任务：直接执行它，不要评论身份或设定】），上限 8000 字符两端保留。
- 0.4.16 实测：任务虽在 dialogue 头部逐字送达，真实模型在 14 万字符重复工具噪声下仍忽略它并回应人设。prompt 字段不受裁剪且模型注意力最强，故在此锚定任务。
- 无预算压力时 prompt 保持原样。全量 428 项通过。

## 0.4.16 (2026-12-12)

### 修复

- 工具结果超预算时保留最新用户任务与最新工具输出。不再先删任务、只留人设与工具残段。
- 超长单条任务保留两端并说明中段省略，不再将超预算原文直接发送。
- 覆盖预算减半重试的真实 loader 回归。全量 426 项通过。
- 短提示对照已通过实际网关验证；完整会话的行为对照在发布装机后执行。

## 0.4.15 (2026-12-12)

### 修复

- 混合单标记与包裹块时不再跳过包裹块展开。独立 `<tool_calls>` 块内的调用不再丢失，标签不再泄漏进正文。
- 工具手册示例值优先取 enum 首项。带 type 或联合类型的 enum 参数示例不再违反自身校验器。
- 闭合标记体不是合法 JSON 时记入 rejected 并给出说明，不再静默吞掉。
- 新增五项本地回归。全量 421 项通过。截图中的回答偏离问题仍未验证解决。

## 0.4.14 (2026-12-12)

### 修复

- 保留 assistant 的 `output_text` 内容，避免历史回合被静默丢弃。
- 保留 file/input_file 的内联文本，避免将已有正文替换为不可读附件提示。
- 长历史摘要同时覆盖最旧与最新两端。保留首条事实，并明确说明中段省略。
- 新增四项本地回归。全量 416 项通过。未宣称截图中的回答偏离问题已解决。

## 0.4.13 (2026-12-12)

### 修复

- **A1 `<tool_calls>` 包裹块展开失败**：包裹块前有正文时无法展开，导致工具调用静默丢失及原始标记泄漏至用户文本。新增 `expandWrapperBlocks()` 通用函数，无论位置均展开包裹块为标记。
- **A2 手册示例类型错误**：`renderToolManual` 对所有参数类型一律生成字符串 `"…"`，integer/boolean 等类型被自身校验器拒绝。新增 `exampleValueForSchema()` 按 schema type 生成对应类型值。
- **A3 流截断正文重复**：对齐失败时 `tailText = afterMarkers` 无条件回退，当 `afterMarkers` 等于整段正文时导致全文重发。移除回退分支，对齐失败时不发尾段。
- **A4 超限重试丢弃摘要**：超限重试设 `summarySkipped=true` 后丢弃缓存摘要，重试轮退回裸省略提示。新增 `carriedSummary` 变量跨重试轮保留首次生成的摘要文本。
- **B1 PUT/complete 超时重试**：`withOneRetry` 传入空 `{}`，超时无条件重试。传入 `{ retryWhen: createIsSafeToRetry }` 排除超时重试。
- **B2 attachmentFailure 丢失 retryAfter**：构造错误对象时未复制 `retryAfter` 属性。`Object.assign` 增加 `retryAfter: attachmentError?.retryAfter`。

## 0.4.12 (2026-12-12)

### 修复

- **流式 delta 孤立低代理致 U+FFFD 乱码**：`createMarkerSplitter` 前缀匹配回退边界后未做代理安全检查，当 emoji 与工具标记前缀在同一帧到达时，delta 可能以孤立低代理结尾，序列化为 UTF-8 即变 U+FFFD。`surrogateSafeBoundaryEnd` 新增对尾随孤立低代理（`0xdc00-0xdfff`，且前一码元非配对高代理）的循环回退。实测案例：单帧 `text="答😀<tool_c"`，修复前 delta=`"答\ude00"`（孤立低代理），修复后 delta=`"答"`（留待下一帧完整发出 `"😀<tool_c…"`）。全量 404/404 pass。

## 0.4.11 — 2026-12-12

乱码专项修复：修复流式输出在上游把 emoji 拆入两个 frame 时出现的 U+FFFD 乱码。

- **流式 delta 不再携带孤立代理（乱码根因）**。`src/tools.mjs` 的 `createMarkerSplitter` 按码元切片逐帧发射，发射边界落在高代理与低代理之间时，发出的 delta 以孤立高代理结尾（下一帧又以孤立低代理开头），宿主把每个 delta 单独序列化为 UTF-8 的 SSE 帧时产生 U+FFFD 乱码。实测：假上游第一帧 text=`你好\uD83D`、第二帧 text=`\uDE00世界`，修复前两个 delta 分别为 `"你好\ud83d"` 与 `"\ude00世界"`，均含孤立代理；拼接整串虽完好（`你好😀世界`），但逐帧序列化即乱码。修复：新增本地 `surrogateSafeBoundaryEnd`，在 push 与 flush 的发射边界上回退所有尾随孤立高代理（循环回退，不低于已发射位置），孤立高代理留待与后续低代理合并后一起发出；工具输出路径的 heldOutput 经同一发射边界同样受益。实测修复后 delta 依次为 `"你好"`、`"😀世界"`，孤立代理数为 0，拼接串完好；完整 emoji 不拆分、工具输出路径、连续多个孤立高代理（highA+highB 均不发射， lows 到达后成对发出）均验证通过。新增 5 条回归测试（audit22），全套 403 条通过，tools/check 全绿。worktree 改、测绿后 ff-only 合回 master。

修复过程中由新增回归测试发现并一并修正：最初版本只回退最后一个尾随高代理，连续两个孤立高代理（如两个 emoji 的高半同时到达、低半未到）时仍会发射前一个孤立高代理；改为循环回退全部尾随高代理后该用例通过。

## 0.4.10 — 2026-12-11

第二十轮全面自检：两路独立只读审计（A：protocol/api/upload SSE 帧解析·空闲看门狗·重试超时 abort·HTTP 构造·getUser 回退·上传边界；B：cdp-login/page-probe/sms-login/qr-login 登录状态机·CDP 生命周期·代理矩阵·候选提取）+ 自做 protocol 帧解析与 readSse 对抗性分块模糊测试。A 路 15 探针零确认 bug；B 路已重新催活待回报；自做 parseFrame 5000 次零异常、appendDelta 1000 次零错、readSse 3000 次随机分块发现 804 处偏差，定位到 CRLF 跨分块确定性缺陷并修复，新增 6 条回归测试（audit20），全套 398 条通过，tools/check 全绿。worktree 改、测绿后 ff-only 合回 master。

- **readSse 行缓冲在 CRLF 被网络分块从中间切开时误插入空行导致多行 data 事件拆散（B1）**。`src/protocol.mjs` 的 readSse 将每个 chunk decode 后追加 lineBuffer，再按 `/\r\n|\r|\n/` 分割。当上游以 CRLF 换行且网络分块恰好落在 `\r` 与 `\n` 之间时，前一块末尾的 lone `\r` 被正则匹配为一个行结束符（产生一个空行 → flushEvent），下一块开头的 `\n` 又被匹配为另一个行结束符，导致一个多行 data 事件被拆成两个独立事件下发给 onPayload。实测：假上游发送 `data: A\r\ndata: B\r\n\r\n`，在 `\r` 后精确切块，修复前收到 `["A","B"]`（应为 `["A\nB"]`），finish 帧同理被吞并导致 `finished=false`；单块 CRLF、LF-only、CR-only 均正确。修复：新增 `pendingCarriageReturn` 标志，decode 后若上一块以 `\r` 结尾且当前块以 `\n` 开头，丢弃该 `\n`（它是 CRLF 的后半而非新空行）。实测：同一切分方式修复后收到 `["A\nB","[DONE]"]` 且 `finished=true`；三事件 CRLF 跨分块、无收尾帧等形态均正确。

审计另核对通过（非 bug）：parseFrame 对畸形 JSON、非 JSON 文本、success:false 错误帧、card 检测、嵌套字段别名均无异常抛出；appendDelta 传入 null/undefined/number 返回原值；frameRenewsIdle sessionId-only 帧续期、skip/done 帧不续期；空闲看门狗超时无数据抛 upstream_timeout 504；finish 帧检测后提前退出循环；api.mjs positiveMs 边界值截断、postJson 重试计数与 abort 清理无泄漏、fetchUserId v1→v2 降级仅 404/405 触发、head timeout 竞态 cancel 无害；upload.mjs dataUrlToBuffer 大小边界/base64 mod4==1/非法字符/空 buffer、remoteUrlToBuffer SSRF 非 http(s) 拒绝/超 20MB 拒绝、PUT 500 幂等重试一次/create 400 不重试、缓存键 authorization+hash+name 隔离均正确。观察项（AI_BASE import 捕获 vs call-time env 差异、upload Content-Type 大写 MIME 查找 fallback 空扩展名、partial data 行首续期条件需 trimStart 匹配）按设计保留。

## 0.4.9 — 2026-12-11

第十九轮全面自检：两路独立只读审计（A：prompt/tools/chat/summary 对话预算与工具流；B：usage/account/models/upload/errors/credential/index 装配）+ 自做工具流模糊测试。B 路 7 探针约 256 项检查零确认 bug；A 路 6 探针 445 项检查确认 2 个 bug；自做分割器 4000 次随机分块零标记泄漏、提取器 4000 次零坏调用、10 个真实形态用例全过。两个确认 bug 全部修复，新增 9 条回归测试（audit19），全套 392 条通过，tools/check 全绿。worktree 改、测绿后 ff-only 合回 master。

- **摘要流被截断时不再当完整摘要缓存下发（B1）**。`src/summary.mjs` 的 `requestSummary` 丢弃了 `readSse` 返回的 `finished` 标志，上游中途断流（无收尾帧）时把半截摘要当成功返回，`prefixSummary` 将其永久缓存（成功缓存无 TTL），主请求以「【前文摘要：…视为已知背景】」下发且无缺失承认。这与 `chat.mjs` 对主回答截断显式追加「上游提前断开」提示、以及 docs/protocol.md「摘要拿不到时放显式省略提示」矛盾。修复：接住 `readSse` 结果，`sawError || !readOutcome.finished` 一律返回空串，主请求改用显式省略提示。实测：假上游只写一帧文本即 end（不发 stop 帧），修复前返回「截断摘要前半段」且二次命中缓存（上游只打 1 次），修复后返回空串；收尾完整的对照仍正常返回摘要正文；chat 级端到端确认裁剪轮头部为「前文省略提示」而非「前文摘要」，半截摘要不下发。
- **包裹层里多个调用不再被静默整体吞掉（B2）**。`src/tools.mjs` 的 wrapper-only 递归把整段 body 套进单一标记对，模型用 `<tool_calls>` 包裹多个调用时（两个独立包裹块，或一个包裹块内放两段裸 JSON），greedy `innerJson` 救援失败后整段消费、`parsedCall===null` 直接 continue，返回 calls:0/rejected:0/text:""，两个合法调用全部消失且无拒绝说明，上层映射成 empty_content。手册规则 3 明确支持一次调用多个工具。修复：新增 `topLevelJsonObjects` 括号深度扫描器（尊重字符串与转义），wrapper-only 分支改为逐包裹块、逐顶层 JSON 对象各自包成标记再解析；无可解析对象时回退原单标记包裹行为。实测：两个独立包裹块、一个包裹块两段裸 JSON 修复前均 calls=0，修复后均 calls=2；单个裸 JSON 包裹仍 1 个、包裹层内两个标记仍 2 个、嵌套 arguments 对象（含括号与转义引号）保持完整、正文提到包裹协议不被改写、参数值内字面量不被剥离，全部对照通过。

审计另核对通过（非 bug）：分割器对所有两 chunk 切点与逐字符累积无半截标记泄漏，假标记原样还原；提取器嵌套括号/转义引号/多调用尾随垃圾/字符串 arguments/prose 救援/数组与 0 体拒绝/必填类型 integer enum nullable 校验/扁平 function.name/args 别名；prompt 角色排序/developer-system 排除/超长 tool-assistant 头尾截断加省略提示/用户提问永不截断/代理对安全/预算 95% 地板封顶；chat 减半终止 6000→3000→2000、地板不再重试、空流恰 3 次等待 ≥2100ms、billed 与估算一致、主回答截断提示；summary token-前缀-预算三维缓存隔离、尾部覆盖加脚注、失败 30s 负缓存、空白前缀不调用、代理对尾切安全；B 路缓存键六形态归一一致与不同令牌隔离、usage 27 数字边界与 12 权益形状、modelEntry 改名后输出形状、upload data URL 10 例与重试策略、errors 23 条映射与 Retry-After、index loader 首 delta 前后鉴权失败分流与 retrieve 守卫与 config ??= 与并发钳位；unverified/观察项（DSML 特殊令牌标记泄漏属设计缺口、estimateTokens 低估 CJK 标点假名全角属启发式偏差、预算地板高于极小上限仅理论、摘要请求不带 signal 与摘要 token 未计 billed 属设计、200+非 JSON 错误信封当流、credential 大写前缀缓存分裂上游不发、upload 远端 Content-Type 大写查表、formatTokens 非整数边界观感、internal_error 死词汇、裸 404 type/code 不一致边缘、aside 不缓存、缺凭据 usage signIn expired 宿主契约未验证、PUT/complete 504 幂等重试、models 尾斜杠 501、空 modelList 死分支、流式错误路径不发 usage 帧措辞歧义、content-length 声明小实际大按 HTTP 帧截断）按设计保留，未当作 bug 改动。

## 0.4.8 — 2026-12-11

第十八轮全面自检：两路独立只读审计（登录链路 cdp-login/page-probe/sms/qr 与第十七轮新凭据解析器的集成；api.mjs HTTP 层 + index 装配 + 交付工具）。登录路 66 项探针、api 路 53 项探针全过，运行时零确认 bug；新解析器经 200 令牌 × 11 粘贴形态共 2200 次模糊测试零误拒/零截断/零污染，与 page-probe 全部候选形态集成无误。确认 5 个交付工具 bug，全部修复。新增 9 条回归测试（audit18），全套 383 条通过，tools/check 全绿。worktree 改、测绿后 ff-only 合回 master。

- **gen-package 不再静默降级发布版本**。`tools/gen-package.mjs` 把 version 硬编码 0.4.3、description 停在「三条登录路」（实际四条：浏览器、App 扫码、手机号+短信、粘贴令牌）。AGENTS.md 把 `node tools/gen-package.mjs` 列为常规命令，跑一次即把已发布版本降回 0.4.3、破坏 tag/manifest 对齐。修复：gen-package 读取现有 package.json 的 version 并保留（缺失才回退常量），description 改「四条登录路」。本轮实测：置 9.9.9 后跑 gen-package 版本保持 9.9.9；置 0.4.8 后跑保持 0.4.8。
- **端口/文件门不再只扫 index.mjs**。`tools/check.mjs` 的 writeFileSync/createServer/server.listen 检查只读入口模块，src 里写文件/开端口漏判。修复：扫描集合改 `["index.mjs", ...sourceModuleFiles]`。
- **命名门补多参箭头与解构短名**。旧四条正则漏 `(a, b) =>` 与 `({ q }) =>`。修复：新增绑定列表扫描（箭头参数表、function 参数表、const/let/var 对象与数组解构），逐标识符判 ≤2 字符；先掩掉字符串/正则/模板字面量再提取（避免把默认值 `"v1"` 当短名），并剥离解构重命名的属性键 `id:`（键不是绑定名，`{ id: modelId }` 只判 modelId）。据此把仓库内被旧门漏掉的短名补齐：`modelEntry` 解构绑定 `id`→`modelId`（输出对象的 `id` 键不变），三处 `new Promise((_, reject))` 的占位 `_`→`unusedResolve`。
- **注释门不再误判含转义双斜杠的正则字面量**。旧逻辑剥协议串再剥 `\/`，把 `/\/\//` 剥成裸 `//` 误报行注释。修复：新增 maskLiterals 按字符状态机掩掉字符串/模板/正则字面量（正则起始按前导有效字符与关键字判定，区分除号），再检测注释标记；整行注释仍先按原样判。`/\/\//` 与 `upload.mjs` 的 `/^https?:\/\//i` 不再误报，真实行尾注释仍抓住。
- **令牌门补大小写、错误码门补连字符**。令牌正则加 `i`（抓小写 `basic <40+ base64>`）；错误码字面量字符类 `[a-z_]`→`[a-z_-]`（抓 `code: "upstream-timeout"` 这类不在词表的连字符码）。

审计另核对通过（非 bug）：api 五端点 URL/版本头/头集合/body 形状、超时与 abort 真摘监听、重试策略（网络错/500/429 单次、getUser 仅 404/405 换 v2、空流恰 3 次、超限减半 floor 2000）、22 例错误映射与共享 MODEL_REJECTION_TEXT 单源、index 装配（config ??=、free:false、limit{0,0}、retrieve URIError 守卫、getAuth 503/401、usage 窗口/aside、maxConcurrency clamp）、protocol/chat（keepalive 不续期真帧续期、半帧续期、预算保留最新用户问题、cachedModelInputLimit TTL 绕过）；登录路 page-probe 七路配对候选与十种包裹形态在新解析器下条条还原、cdp 代理矩阵/automation flag/failedHosts 去重/Chrome158 launcher 秒退交接/Browser.close、sms/qr 状态机与 172-body 不重放/QR 无 captcha、login-handoff ticket 单调与防泄漏、捕获值经 normalizeCredential 补 padding 后缓存键一致。unverified/观察项（SMS/QR 真机、getAuth 宿主契约、benefit 406 是否恒鉴权失败、心跳帧真实形状、image/pdf 上游自动路由、finish_reason length 映射、SSE 错误收尾不发 usage 帧、AI_BASE import 捕获 vs 调用时读 env 的设计差异、web 前缀/空账号上游是否真发、折行存储值提取器截断而解析器能还原、无 padding 令牌+相邻规范 b64 的已接受罕见权衡、async stop rejection 现有调用方同步不触发）按设计保留。

## 0.4.7 — 2026-12-11

第十七轮全面自检：两路独立只读审计（protocol/chat/index 流式核心与第十六轮账号队列并发复审、upload/models/usage/credential/login-handoff IO 与目录）。流式核心 73 项探针全过、零确认 bug（含 6 排他任务+随机 abort 压力三轮无死锁/泄漏/双跑）；IO 路确认 3 个凭据解析 bug，全部修复。新增 10 条回归测试（audit17），全套 374 条通过，tools/check 全绿。worktree 改、测绿后 ff-only 合回 master。

- **对齐折行令牌不再被静默截断**。粘贴 MIME 标准折行（64/76 宽）的 Basic 令牌时，首行片段本身是量子对齐的「合法」截断凭据（往返校验无残差位可拒），first-valid-wins 直接返回截断令牌，跨行全量候选永远轮不到——登录报「令牌没通过云盘校验」且无截断提示。修复：候选顺序改为 joined（跨行全量）优先于 head/contiguous；joined 与 head 相同（无续行）时不重复入队。非对齐折行、尾随词、双凭据 first-wins、完整令牌+无关带 padding 行等既有行为全部回归守住。
- **同行第二个 Basic 不再漏解析**。`Basic <无效载荷> Basic <合法载荷>` 同行粘贴时，旧正则每行只 exec 一次且字符类含空格贪婪吞掉第二个 Basic，整条拒收。修复：按 `\bBasic` 关键字逐一定位，每个关键字的载荷区域截止到下一个关键字，逐段生成候选，顺序保持 first-valid-wins。
- **「Basic」独占一行的头折叠形态不再拒收**。`Authorization: Basic\n<载荷>` 旧正则要求 Basic 同行至少 1 个载荷字符，全路径不识别。修复：允许零载荷关键字，joined 从下一纯 base64 行起拼（≥16 才入队）。
- 内部空格容忍（audit7 钉死回归）保留：区域捕获仍含空格/制表符，head 去空格还原；contiguous 首段候选兜底尾随词污染（第十六轮往返校验继续生效）。

审计另核对通过（非 bug）：readSse 跨 chunk/UTF-8 边界/CRLF/半帧续期、心跳不续期靠调用方注入 frameRenewsIdle（生产路径正确）、空流重试恰 2 次 600/1500ms、预算减半与摘要仅首轮、截断/rejected/card 交互、usageOf 精确一致、头超时思考档放宽、账号队列 FIFO/排队 abort 即时/运行中任务信号自理/previousSettled 排他压力三轮零泄漏；upload 三步流程/rapid 直传/分片重试/超时/20MB 封顶/图片文案 400、models free:false 与 budget 全链路、usage granted<=0 aside 兜底与 formatTokens 封顶、login-handoff ticket 单调与防泄漏守卫。unverified 项（心跳帧真实形状、getAuth 宿主契约、模型级英文文案上游是否真吐、SMS 真机、空 uploadId 上游接受度、async stop rejection 现有调用方不触发）按设计保留。观察项：SSE 错误收尾路径不发 usage 帧，与 OpenAI 错误流惯例一致，非缺陷。

## 0.4.6 — 2026-12-11

第十六轮全面自检：两路独立只读审计（round15 新代码与 OpenAI 面边界、prompt/tools/summary/credential/account 核心模块）确认 4 个 bug，全部修复。新增 10 条回归测试（audit16），全套 364 条通过，tools/check 全绿。worktree 改、测绿后 ff-only 合回 master。

- **retrieve 畸形百分号不再裸抛 URIError**。第十五轮 `GET /v1/models/{id}` 的 `decodeURIComponent` 落在 try 外，`/models/%`、`/models/%ZZ` 直接抛 URIError 穿透 loader（宿主侧 500）。现在 decode 包进独立 try/catch，非法编码回 400 `invalid_request` + kept。
- **模型级 401 文案不再打死整账号**。守卫正则 `MODEL_REJECTION_TEXT` 缺 `白名单`，裸 401「该模型不在白名单内」被误判确定过期 → 401 session_expired 且省 kept；映射正则 `MODEL_TEXT` 缺英文 `unauthorized`，模型级 401/406 落通用 upstream_error。根治：两处合并为单一共享常量（api.mjs 导出、errors.mjs 复用），守卫豁免集 == 404 映射集，补 `白名单` 与 `unauthorized`。模型级文案统一回 404 model_not_found + kept；真鉴权过期与 406+01000002 仍 401（回归守住）。
- **粘贴令牌尾随字母词不再污染 authorization**。`basicPayloadCandidates` 字符类含空格，贪婪吞掉 Basic 载荷后同一行的纯字母词（hello/123/token），去空格拼进载荷再补 =，存坏的 Authorization（上游 401/406、缓存键碎裂）。修复：`decodeBasicPayload` 加 base64 往返校验（重编码须等于原载荷，忽略尾部 padding），并新增「Basic 后到首个空白」的连续候选优先取干净载荷。合法令牌带尾随词现在被接受且 authorization 干净；跨行续接、无 padding、大写前缀等回归守住。
- **排队中的排他任务对 abort 即时响应**。`runAccountExclusive` 把 abort 检查放在排在 previousTask 之后的 guardedTask 里，取消排队请求要等前序整轮跑完才 reject（延迟≈前序一轮）。修复：等前序时并入 abort 竞速，caller 侧即时 reject；队列尾仍系于 previousSettled，保证前序未结束时后续任务不抢先，排他性不破。

审计另确认：retrieve 尾斜杠/空 id→501+kept、query 剥离、列表与 retrieve 正则互不干扰；finish_reason 截断+rejected 不被 400 抢先、流式早退不漏 length；head 档位 caller abort 清定时器、晚到 body cancel；usage 空读不毒化缓存（守卫 tokenWindow）；prompt 代理对零孤立、tools 跨 delta 零泄漏、summary 失败显式省略+单飞、account begin/end throw 零泄漏——均通过，非 bug。钉死设计与 unverified 项（上游是否真吐白名单/unauthorized 文案、SMS/QR 真机、心跳帧形状等）按设计保留。
## 0.4.5 — 2026-12-11

第十五轮功能完善：把第十四轮盘点的可完善项落地，按 dsh-plugin-dev 契约与 battle-tested 清单复核。新增 7 条回归测试（audit15），全套 354 条通过，tools/check 全绿。在 worktree 改、测绿后 ff-only 合回 master。

- **GET /v1/models/{id} 单模型 retrieve**。旧版只实现 `/v1/models` 列表，标准客户端按 id 取单模型落 501。现在命中账号清单回 `{id,object:"model",owned_by}`，未命中回 404 `model_not_found` 带 `X-Magpie-Sign-In: kept`，上游异常仍走 errorResponse。
- **截断回合 finish_reason=length**。上游提前断开（有正文无收尾，码 upstream_truncated）旧版仍回 `stop`，客户端以为说完。现在非流式与流式收尾帧都回 `length`，正常收尾仍 `stop`、工具轮 `tool_calls`。这是插件对截断的映射，上游原生 length 未实测，已在 docs/protocol.md 标明。
- **思考回合首包超时分档**。思考首字节实测 17–35 秒，旧版统一 30 秒会误杀慢思考。现在新增 `chatHeadTimeoutMs({thinking})`：思考默认 120 秒（`MCLOUD_THINK_HEAD_TIMEOUT_MS` 可改，下限 max(head,120s)），非思考仍 30 秒；postChat 按档位计时，超时文案带上实际毫秒。
- **额度读不到回 aside 兜底窗口**。旧版 granted<=0 或读失败时 windows 为空，卡片无话可说。现在回一条 `aside:true` 窗口（display 文案、无 used/limit，路由忽略），不报假数字；缓存守卫改回只在真有 tokenWindow 时记成功，避免空读被当成功缓存毒化同令牌下一次读取（audit5 回归捕获）。
## 0.4.4 — 2026-12-11

第十四轮自检：按 dsh-plugin-dev 契约与 battle-tested 清单全面复核 0.4.3，逐条核实证据后修复确认缺口。新增 5 条回归测试（audit14），全套 347 条通过，tools/check 全绿。

- **裸 401 的模型级文案误判登录过期**。上游回 401「当前模型不支持」时，旧逻辑无条件判 expired 并清登录态（探针：status=401、code=session_expired、header=null）。现在 `isDefinitiveAuthRejection` 先排除模型级文案，`MODEL_TEXT` 补「不支持/无权/not supported」，这类响应落 404 `model_not_found` 且带 `X-Magpie-Sign-In: kept`；真鉴权失败与 code 01000002 仍判 expired。
- **模型条目缺 `free` 声明**。契约要求标明是否消耗订阅额度；13 个模型一律没写，宿主无法识别付费状态。现在 `modelEntry()` 统一 `free:false`（额度读自 RHR135 Token 权益，非免费）。
- **冷启动多花一次 userId 上游请求**。登录回调已拿到 userId 并写入凭据 `uid`，但 `ensureUserId` 不读它，首个请求仍发 `user/getUser`。现在新增 `primeUserId` 并在 `credentialOf` 用 `auth.uid` 预置 token 键缓存（回归探针：预置后上游请求数=0）。
- **思考/联网能力重复读账号目录**。同一回合 `modelSupportsThinking` 与 `modelSupportsSearch` 各调一次 `accountModels`。现在合成 `modelCapabilities()` 一次读取两个能力位。
# CHANGELOG

## 0.4.3 — 2026-12-11

第十三轮自检：三路独立只读审计（网络与上传、请求入口与路由、十二轮新增代码复审）复核 0.4.2，再逐条实测。新增 11 条回归测试（audit13），全套 342 条通过。

- **上传单飞继承首调用方 signal**。同令牌+同内容+同文件名的并发上传合并成一个在飞任务，但任务闭包把第一个调用方的 signal 传进 create/PUT/complete；第一路取消会毒化第二路（探针：两路都 AbortError、create=0）。现在共享任务不继承调用方 signal（内部自持超时），每调用方用 `withCallerSignal` 包装（account 导出复用）。
- **postJson 头超时只 abort 不 race**。仅 `timeoutController.abort()`，`await fetchImpl` 无 `Promise.race`；宿主注入的 fetch 吞 signal 时永久挂死、占满并发槽（getUser/config/benefit/switchModel/上传全入口）。现在 `Promise.race([fetch+text, 超时 reject 504])`，与 postChat 同形，晚到响应体主动 cancel。
- **超时被误判用户取消 499**。`isAbort` 正则命中 TimeoutError 文案且先于状态分类，`AbortSignal.timeout` 的 reason 被归 499。现在新增 `isTimeout`（name=TimeoutError 或 timeout 文案）先归 504 `upstream_timeout`，真正 AbortError 仍 499。
- **verifyAuthorization 裸 406 判死**。任何 406 都标 definitive，代理回 406「版本不支持」会把健康账号锁成过期 10 分钟。现在 api 导出 `isDefinitiveAuthRejection`（401 / code 01000002 / 406 带鉴权文案），verify 与 errors 共用，非鉴权 406 不判死。
- **postChat 头超时晚到响应体不 cancel**。race 超时赢后 fetch 晚 resolve 的 body 无人消费，连接泄漏。现在超时标志位 + 输家 `.then` 主动 cancel body。
- **summary JSON 错误体读取无空闲上限**。非 ok/JSON 分支 `await res.text()` 无界（readSse 路有 idle，此路没有）。现在 text() 包 `bodyIdleMs` 总超时。
- **dataUrlToBuffer 接受非法 base64 长度**。正则不查 mod4，`QUJDR`（5 字符 mod4=1）静默丢末字符 2bit 放行。现在去 padding 后 mod4==1 拒 400。
- **granted 布尔陷阱**。`granted=Number(benefitValue)||0`，`benefitValue:true` 造出 limit=1 假窗口（used/balance 走 finiteBenefitNumber 而 granted 没有）。现在 finiteBenefitNumber 拒非 number/string，granted 也过它且 >0 才计。
- **usage 窗口 used% 不钳 100**。已用超授予时 used=116.67，宿主进度条按 0-100 画。现在 `Math.min(100,…)`。
- **空 data 心跳帧续期正文空闲**。`{"success":true,"data":{}}` 被 `!skip` 当真实帧续期，空闲看门狗形同虚设。现在 protocol 导出 `frameRenewsIdle`（只认 text/reasoning/error/card/copy/model/sessionId/dialogueId），chat 与 summary 改用它；半行续期是 audit6 钉死的设计，保留不动。
- **排队取消在等读者排空时不响应**。`runAccountExclusive` 的 signal 检查在 drain 等待前后，但 drain 等待本身不感知 abort，取消的排队请求占着队列槽直到整轮读者结束。现在 drain 等待与 abort 竞速，取消立即释放队列槽。
- **登录窗口关门竞态删错门**。`waitForWindowClosed` 按 key 无条件删门，自己门到期的 waiter 会删掉另一 stop 设的新门（探针：B 路 bElapsed=0 复用正在关的窗）。现在按捕获的门对象身份判定再删。
- **startupError 空关门 8 秒惩罚**。复用窗 startupError 走 stopWindow 无条件 markWindowClosing，但无 client/process 不发 Browser.close，下次 start 白等 8 秒。现在只在真正发起关闭（有 client 或可 kill 的 process）时才设门；onClose 确认死亡即删门，顺带修 fresh profile 的门泄漏。

## 0.4.2 — 2026-12-11

第十二轮自检：三路独立只读审计（流式与请求入口、缓存与额度、登录窗口复用）复核 0.4.1，再逐条实测。新增 17 条回归测试（audit12），全套 331 条通过。

- **拒绝-only 回合白烧重试**。声明了工具但模型只输出未声明工具（`calls=0`、`rejected>0`、正文空）时，旧逻辑既触发提醒重试又触发两次空正文重试，共 4 次上游调用才返回 400。现在提醒与空正文重试都加 `rejected.length===0` 守卫，确定性拒绝一次返回。
- **超限折半与提醒/空重试共用计数**。超限折半重试旧用共享 `attempt<maxRetry`，提醒与空重试会吃掉折半额度。现在折半用独立 `overLimitRetryCount`，互不挤占。
- **只有思考正文被判空正文 502**。非流式、流式早退、流式末段三处空正文判定只看 `text`，思考模型只回 `reasoningContent` 时被误判 502。现在三处都加 `!reasoning.trim()` 守卫，正常返回 `content:""` 加 `reasoning_content`。
- **流式帧 model 为空或报请求模型**。`chunkFrame` 与 usage 帧固定用请求 `modelId`，省略 model 时全帧 `model:""`，上游换模型时也不报真实模型。现在新增 `onModel` 回调，`streamModel` 随上游真实模型回填，finish/usage 帧与非流式都报实际应答模型。
- **请求体读取裸抛**。`await reqInput.text()` 失败时裸抛异常。现在 try/catch 归 400 `invalid_request` 带 kept 头。
- **流式空正文错误帧形状不一**。末段空正文旧发裸 `{error:{message,code}}`，缺 status/type。现在统一走 `jsonError(502,…).json()`。
- **附件类型先声明后上传**。`attachmentTypeList` 在上传成功前就登记类型，超限或失败的图片仍留下类型位（探针：8 文档加 1 超限图片，`attachmentTypeList` 含图片位但 fileList 全文本）。现在类型只在上传成功落 fileList 后登记。不可读图片占位名从「未命名」改「一张图片」。
- **配置缓存过期预算塌缩**。上传/排队窗口超过 5 分钟 TTL 后，`cachedModelInputLimit` 读过期缓存返回 0，预算从 160000 塌到 14000。现在读最近已知值（stale-while-revalidate），预算不再静默塌缩；每次请求入口仍会刷新缓存。
- **ensureUserId 冷启动无单飞**。并发首请求各发一次 getUser。现在按 token 键加在飞任务共享，并发冷启动只发一次（探针：5 并发 getUser 调用数为 1）。
- **取消的排队请求仍执行**。`runAccountExclusive` 不看信号，排队请求被取消后轮到它仍跑上游。现在加可选 signal，轮到已取消的任务直接抛 AbortError 跳过执行。不在 abort 时删队列尾（会破坏排他性），由正常 settled 清理摘除。
- **代理对截断**。摘要与超长消息截断按码元 slice，落在高/低代理对中间产生孤代理。现在 prompt 导出 `surrogateSafeHeadEnd`/`surrogateSafeTailStart`，chat、summary、prompt 三处截断都退一位避开代理对。
- **兜底 flash 误挂思考档位**。`FALLBACK_MODELS` 的 flash 默认 `supportsThinking:true`，与真实清单 `enableSetThinking:false` 矛盾（既有测试钉死真实 flash 无档位）。现在兜底 flash 标 `supportsThinking:false`，能力位与真实清单一致。
- **formatTokens 负数无上限、非数值宽松**。负大数不钳位，数组/布尔被 Number 转成数字。现在按绝对值对称钳位，非 number/string 返回 `--`。
- **粘贴令牌被说明行挡住**。`basicPayloadCandidates` 旧逻辑首行无有效令牌即返回，说明行在前时挡住后面的真令牌。现在扫描所有行；短首段折叠令牌仍拼接保留（既有测试钉死）。
- **page-probe 长令牌与空令牌**。base64 上限 300 提到 4000；`credentialFromBasicText` 拒绝令牌段为空的候选。
- **notImplemented 缺 kept 头**。501 分支补 `X-Magpie-Sign-In: kept`。
- **登录窗口 stop→start 复用竞态**。stopWindow 异步关窗，紧接着 startLoginWindow 三次探测仍可能复用正在死亡的窗口。现在按 profile 加关闭门，start 先等窗口确认死亡（或 8 秒上限）再探测复用。
- **接管失败的输家关掉共享窗口**。单 profile 复用下，adopt 失败的输家 `loginWindow.stop()` 会杀掉赢家正在用的共享浏览器。现在 cdp-login 暴露 `reusedBrowser`，输家只关自己独占（非复用）的窗口。
- **qr/sms 窗口已关闭仍空转**。面板就绪与发送确认循环加 `loginWindow.exited` 早退。
- **summary 可用长度下限**。`usableLength` 下限 500 改 0，极小预算不再溢出（真实 runTurn 最小预算 1334，无实际触发）。
- **account 死字段**。移除无消费者的 `current: defaultMode===1`。

设计说明（证据不足或与既有测试冲突，不改代码）：配置读取失败放行门（catch→[]→true，上游行为未验证）；非布尔能力位 `!==false`（缺省=true 现行默认，未验证）；web 前缀（parseBasic 认、normalizeCredential 拒，web 未验证）；verified 短信被接管销毁（测试钉死）；verifying 杂散输入（宿主行为未验证）；provider.models 把鉴权失败吞进兜底表；frameQueue 无背压；abort 时删队列尾（破坏排他性，已否决）。真实浏览器、短信、扫码路径仍未实测，记为未验证。

## 0.4.1 — 2026-12-11

第十一轮自检：三路独立只读审计复核 0.4.0（对话、线路、登录），再逐条实测。与既有回归测试冲突的审计建议记为设计说明，不改代码。新增 24 条回归测试，全套 314 条通过。

- **裸文本与未闭合坏标记仍吞正文**。0.4.0 只修了闭合的坏 JSON 标记。模型写出 `<tool_call>read_file` 这种裸文本、或起了一个标记却没闭合就紧跟下一个好标记时，旧逻辑把中间正文与下一个好标记一起划进已消费区间。探针：坏标记加正文加好标记，`calls=0`、正文丢失。现在按开标记逐个解析：闭合标记处先严格 `JSON.parse`，失败才看是否又起了一个标记；未闭合的坏标记只消费到下一个开标记之前。正文与好标记都留住。
- **包裹协议与参数里的字面量被改写**。旧 `WRAPPER_RE` 全局剥离 `<tool_calls>` 与闭合标记，把正文里「这个协议用 `<tool_calls>` 包裹」和参数值 `notes<tool_calls>.md` 一起改掉。现在只剥离紧邻调用标记的外层包裹，正文与参数里的字面量原样保留。参数值里嵌闭合标记也不再截断调用：先严格解析，失败再向后找能严格解析的闭合标记。
- **没声明工具时标记被静默吞掉**。`tools=[]` 时旧 `extractToolCalls` 直接返回空，模型输出的调用标记原样漏进正文或消失。现在照常解析出 `rejected`，`chat.mjs` 在正文追加「本次请求没有声明工具，调用没有执行」，并不把这些标记当成调用。有调用又有拒绝时追加「另有 N 个工具调用没有执行」。
- **单条超长非用户消息整条发上游**。0.4.0 修了多条裁剪，但只剩一条且超预算时原样发出。一条 300KB 的工具结果实发 300,032 字符，上游回 400 且不重试。现在单条非用户消息超预算时按头 60% 加尾保留截断，中间插入「本条消息过长，中间约 N 字符被省略，被问到时如实说明缺失」。用户提问永不截断：最后一条用户消息小于预算一半时作为前缀留住。预算下限从 3000 调到 2000（`maxInputLength` 3000 得 2850，1000 得 2000）。
- **历史渲染丢扁平 tool_call 与坏参数**。`renderMessage` 只认 `function.name` 与 `function.arguments`，扁平 `{name,arguments}` 形状落空；参数 JSON 解析失败时发 `{}`，丢掉原文。现在两种形状都认，解析失败保留原始参数字符串。
- **思考开关只认 body.thinking**。`index.mjs` 漏了 OpenAI 风格的 `reasoning.effort` 与 `reasoning_effort`。现在三者任一即开思考。三处 `rejected` 早退分支加了 `&& !turnResult.toolCalls.length`，有合法调用时不再被拒绝分支抢答。
- **自制 400 与 502 缺 kept 头**。坏 JSON、无 messages、卡片、空正文、拒绝等自制的 400 与 502 没带 `X-Magpie-Sign-In: kept`，宿主会清掉凭据界面。现在这些分支都补上 kept；只有令牌确定失效（401 与 406 加 `01000002`）不带。
- **图片格式不支持被当成空正文 502**。上游回 `当前图片格式不支持处理` 时，`meaningfulErrorMessage` 白名单不认，落进空正文 502。现在白名单加 `不支持|无法处理|开小差`，该文本归到 400 `invalid_request`。`请求成功` 这类良性状态仍不当错误（既有测试钉死）。
- **多行 data 与裸回车拆帧错**。`readSse` 旧逻辑按 `\r?\n` 切行，裸 `\r` 不切；多行 `data:` 各自当成独立事件。现在按 `\r\n|\r|\n` 切行，连续 `data:` 行用换行拼成一个事件再解析，空行才提交。空闲续期只在事件提交时发生，心跳帧不再无限续期（修 B1 摘要只收心跳的挂起）。非 JSON 载荷仍当文本（既有测试钉死 `: keep-alive`）。
- **超大超时值瞬间 504**。`positiveMs("2147483648")` 超过 32 位定时器上限，`setTimeout` 立即触发，头超时秒变 504。现在钳到 2,147,483,647。
- **截断码被 500 抢先**。`errors.mjs` 的 `upstream_truncated` 分支排在 `httpStatus>=500` 之后，带 502 的截断被归成普通 5xx。现在截断分支前置。
- **空额度显示成 0**。`formatTokens` 对 null、undefined、空串返回 0，用户以为额度耗尽。现在返回 `--`，0 仍显示 0。
- **摘要头 Abort 泄漏**。`requestSummary` 在异常路径不 detach 头 Abort 监听。现在用 try/finally 保证 detach。
- **多行粘贴拼坏令牌**。`basicPayloadCandidates` 先返回拼接载荷，把第一行完整令牌与下一行 base64 拼在一起解码出坏令牌（探针：正确 32 字符变 73 字符）。现在头载荷优先，拼接载荷兜底。缺填充的 base64 补齐 `=` 后再解码，不再因 `%4` 不为 0 直接拒。过期判定保持只认未来时间（既有测试用 2020 过期时间钉死）。
- **空文件与并发重复上传**。空文件旧逻辑走到上游才报错；现在直接 400「要上传的文件是空的」。同一文件并发上传会创建多份；现在按 cacheKey 共享在飞任务，并发同文件只创建一次（探针：两次并发 create 调用数为 1）。
- **登录窗口 /json/list 非数组崩溃**。`listPageTargets` 把非数组 JSON 原样返回，下游 `.some` 与 `.find` 抛 TypeError。现在非数组归 `[]`，`pickLoginPageTarget` 也加 `Array.isArray` 守卫。
- **校验风暴**。`waitForCredential` 每轮对每个未拉黑候选都发校验，非确定性失败的候选每轮重试，探针 3 秒 64 次。现在按候选键加冷却（`intervalMs*4`），同一候选冷却期内不重复校验；首次校验立即发，网络抖动后仍能重试成功（既有测试钉死）。

设计说明（审计建议与既有测试冲突，不改代码）：非 JSON 载荷当文本（测试钉 `: keep-alive`）；良性 errorMessage 不当错误（测试钉 `请求成功`）；过期判定只认未来时间（测试用 2020 过期时间）；短信取消回到验证码步而非关窗（测试钉 `retryPrompt.key=sms_code`，窗口留着供重试）。真实浏览器、短信、扫码路径仍未实测，记为未验证。

## 0.4.0 — 2026-12-11

第十轮自检：两路独立只读审计复核 0.3.9，再逐条实测。三条 P1 会发错模型或发错内容，四条 P2 让能力声明与实现脱节。新增 15 条回归测试。

- **工具循环裁不掉，超预算六倍**。`buildDialogue` 的裁剪止于最后一条用户消息之前。工具循环里最旧的裁剪点就是那条用户消息，于是 `lastDroppablePosition` 为 -1，一条也不丢。探针：12 轮工具循环、预算 40,000 实发 240,972 字符，`droppedChars=0`，`dialogueShrank=false`，`budgetBinds=false` —— 摘要头不出、减半重试不进，用户第一次请求就拿到 400 `10030301`。现在只保留「至少留一条」这一条底线，最旧的消息先丢，预算 40,000 的同一输入实发 20,092 字符。
- **默认模型被当成账号当前模型**。`accountModels` 用 `defaultMode===1` 播种 `lastModelType`。判据只是「本进程没见过」，于是 magpie 重启后、或空闲过 5 分钟缓存过期后，要默认模型的那一轮判定为「已是当前模型」，不切模型，对话发给账号上另一个模型。探针：账号停在 `blian_qwen38_max`，要 `huoshan_deepseek_v4_1_flash` 的请求切模型 0 次，上游真实模型仍是 `blian_qwen38_max`，客户端拿到的 `model` 字段恒等于请求值，看不出错配。现在不再播种：账号当前模型未知就切。
- **切模型失败后缓存不失效**。`ensureModel` 只在成功后写缓存，取消、头超时、断线、5xx 都不动旧值。用户取消一次「切了一半」的请求后，缓存仍说旧模型是当前模型，后续同模型轮走读者路径，跳过切换，发给刚生效的新模型。探针：切换请求发出后上游已改成 `blian_qwen38_max`，缓存判定 `modelSwitchNeeded(huoshan…)=false`，下一个 huoshan 请求切模型 0 次。现在任何一次切换失败都作废该账号的缓存键。
- **坏标记吞掉后面的正文和下一个好标记**。`extractToolCalls` 先找下一个 `<tool_call>` 再找 `</tool_call>`，一个 `{"坏"}` 的标记会把紧随其后的正文与下一个合法标记一起划进已消费区间。探针：`<tool_call>{坏}</tool_call> 这是正文` 加一条合法调用，结果 `calls=0`、`text=""`，用户什么也看不到。现在先按 `</tool_call>` 解析，解析失败才看是否又起了一个标记；同时保留「参数里含字面量 `<tool_call>`」这一合法情形。
- **截断被 400 抢在前面**。未闭合的工具标记留在正文里，`rejected` 非空，三处 `rejected` 分支都比截断提示早，用户看到「模型调了客户端没有声明的工具」，而真正的信息是「上游提前断开，再发一次」。现在截断优先。
- **`enableNetworkSearch` 解析了却不用**。`accountModels` 读出 `search` 后无人消费，`models.mjs` 只把 `thinking` 传进能力位。探针：`moma_glm_5_2` 的能力位是 `enableNetworkSearch=false`，请求仍发 `enableForceNetworkSearch: true`。现在 `modelSupportsSearch` 与 `modelSupportsThinking` 同形，`docs/protocol.md` 第 112 行写的行为第一次真正生效。
- **手册示例不是合法 JSON**。示例写的是 `{"name":"工具名","arguments":{参数对象}}`，模型照着抄会被解析器拒掉。现在示例用第一个工具的真实名字与 `required` 键。
- **`<tool_calls>` 包裹的裸 JSON 漏成正文**。模型偶发把调用包在外层 `tool_calls` 里，解析器不认，整段标记原样显示给用户。现在识别这种独占整段正文的形态并转成一次调用。
- **历史里的工具调用与手册写法不一致**。历史渲染成 `【工具调用 id=… name=…】`，模型照着历史学格式就学错。现在历史用与手册相同的 `<tool_call>{json}</tool_call>`；参数解析不出时发 `{}`，不让坏 JSON 进上游。
- **`developer` 角色两边落空**。`index.mjs` 只收 `role === "system"`，`buildDialogue` 只过滤 `system`，于是 `developer` 既进不了 `prompt`，又被当成一条无归因的正文塞进对话。现在 `developer` 与 `system` 一起进 `prompt`，其他未知角色带 `【角色】` 前缀。
- **正文部件三种形态丢字**。`contentToText` 跳过数组里的裸字符串、跳过 `input_text`、把单个对象 `String` 成 `"[object Object]"`。现在三种形态都进正文。
- **折行截断的 Basic 令牌仍判合法**。`BASIC_RE` 只吃到第一个空白，`≥16` 字符就算命中，`≥3` 段就算通过，于是把半截载荷解码出的三段当成完整令牌存下。探针：正确令牌 32 字符，断在 32 字符处存下的令牌只有 5 字符，断在 40 字符处只有 11 字符。现在按行拼接、要求 base64 对齐（`%4`）、解码结果不含替换字符、三段都非空；拼不出来就回落单段。
- **明文三段格式把注释粘进令牌**。整段文本先删空白再按冒号切，后面的说明文字全被并进令牌。探针：`mobile:1…:令牌   这个令牌到 2027 年` 存下的令牌带注释。现在只取第一行，令牌取到第一个空白之前。
- **空令牌被放行**。`!rest.length` 判空，而 `mobile:手机号:` 切出的 `[""]` 长度为 1。现在按去空白后的内容判。
- **`Retry-After: -5` 译成 0**。`Date.parse("-5")` 给出公元前 5 年，差值取 0，宿主以为马上可以重试。现在 `Date.parse` 只对含月份字母的值生效，其余回落 20 秒。
- **账号没问题的失败不带 kept**。超长 400、卡片 400、图片 400、413、499、501、通用 400 都缺 `X-Magpie-Sign-In: kept`，宿主会把凭据界面清掉（`CHANGELOG.md` 里 503 同款事故）。现在只有「令牌确定失效」（401 与 406 + `01000002`）不带。
## 0.3.9 — 2026-12-11

第九轮自检：两路独立只读审计复核 0.3.8，再逐条实测。三条 P1 都会让用户看到错的内容或错的提示。新增 10 条回归测试。

- **摘要请求越过模型上限**。`prefixSummary` 的对话窗口用 `MAX_BUDGET`（40,000）或 `HIGHEST_BUDGET`（160,000），与模型自己的 `maxInputLength` 无关。`jiutian` 的上限是 9,000，它的摘要请求每次都回 `10030301`，于是整轮永远退化成省略提示，文档里写的「摘要覆盖被裁前文最新的一段」从未生效。探针：预算 9,000 与 40,000 发出的摘要对话都是 15,085 字符。现在窗口取 `min(MAX_BUDGET, 传入预算) - 指令长度`，预算 9,000 时摘要对话 8,910 字符。
- **摘要失败被当成有效摘要缓存**。`requestSummary` 失败时返回空串，`prefixSummary` 却仍拼上「仅覆盖后 N 字符」的脚注，得到非空字符串。缓存把这份假摘要当成有效值留下，失败负缓存只认空串，于是它永不自愈，用户看到的是一个没有内容的摘要头。现在空摘要先存负缓存再返回空串，头部退回省略提示。
- **小预算下头部加正文越界**。`trimmedBudget` 有 `Math.max(2000, …)` 下限，预算 2,400 时头部 800 加正文 1,676 得 2,476。现在只减预留，下限由 `floor(budget / 3)` 的预留本身保证。
- **对话裁剪切碎消息**。剩余溢出走裸 `slice`，从尾部切，会切出以「答答答」开头的半条消息；同时把尾部丢掉的字符也算进「更早的历史」，提示语指向错的方向。现在裁剪只在消息边界上做：丢整条最旧消息，直到进预算或只剩一条。已是单条仍超预算时原样发出，让上游给出明确的长度错误，不再静默腰斩。
- **减半重试被前一次重试跳过**。「对话变短」拿上一次尝试的长度比，同预算的空响应重试后两轮长度相等，`10030301` 的减半分支再不执行。现在判「这次裁剪相对未裁全长是否真的变小」，并与「预算生效」取或。减半后的那一轮跳过摘要，省一次注定要重算的往返。
- **`getUser` 回 403 被当成令牌失效**。启发式过期确认把 403 记成确定失效，写进 10 分钟缓存，后续请求直接回 `401 session_expired` 且不带 `X-Magpie-Sign-In: kept`，宿主的凭据界面因此被清掉。403 可能是风控，不是令牌失效的证据，`errors.mjs` 的 403 映射本就是这样写的。现在只有 401 与 406 算确定失效。
- **上传缓存抹掉扩展名**。缓存键只有凭据与内容哈希，同内容换文件名（例如 `.png` 换成 `.pdf`）会命中旧记录，返回上一次的名字与类型。现在键里加上文件名。
- **重复附件被宣称没送到**。上限判定用去重后的 `fileList.length`，同一张图出现两次时第二次被判超限，正文里出现「没有送到云端」的占位，可那个文件其实已经上传。现在按内容指纹判定：同一份内容算已送达，只对真正新增且超过 8 个的部件报上限。
- **响应头超时不摘取消监听**。`postChat` 只在正常返回时把 `detachHeadAbort` 交给调用方，定时器 reject 时函数直接抛出，监听留在调用方的 `signal` 上。现在抛出前摘除。

## 0.3.8 — 2026-12-11

第八轮自检：先查第七轮的回归，再查残余问题。两条 P1 都是 0.3.7 引入或未覆盖的真实缺陷。新增 8 条回归测试。

- **附件超过 8 个时正文被吞**。0.3.7 在部件循环的**开头**判上限，达到 8 个之后每个后续部件都进「读不出来」名单，用户的正文被替换成「附件「未命名」没有送到云端」。探针：8 张图加一句问题，发出的对话只剩占位提示，问题本身没了。现在先判部件类型，只有图片与文件部件计入上限，正文照原样保留。
- **摘要头部不占预算**。头部在 `buildDialogue` 之后拼上去，于是两件事同时坏：`budgetBinds` 量的是「头部 + 正文」，永远大于预算，`10030301` 的减半重试再不会触发；对话总长也能越过 `maxInputLength`。探针：`jiutian` 预算 8,550，实际发出 9,434 字符，上游回 `10030301` 且只试一次。现在先按预算裁正文，需要摘要时给头部预留最多 2,000 字符再重裁一次，长度判定只看正文。
- **截断改成保留已收到的正文**。0.3.7 判出截断就回空正文，用户什么也看不到。现在保留已收到的内容，并在末尾追加「上游提前断开」的提示；提示位置从「流刚结束」挪到「工具输出刷完之后」，不再插在答案中间。
- **计量字段真正回传**。`billedPromptTokens` 与 `billedCompletionTokens` 一直在累加，却没有出现在 `runTurn` 的返回值里，`usage` 永远走估算。现在两个字段随结果返回。
- **极短回答的估算不再取整成 0**。`estimateTokens` 用四舍五入，一个字或三个英文字符的回答算成 0 个 token，活体探针在 `jiutian` 上看到 `completion_tokens: 0`。现在非空文本至少算 1 个 token，空串仍是 0。
- **超长重试的历史长度记录**。`previousDialogueLength` 只在 `10030301` 分支里赋值，遇到提醒重试或空响应重试后仍留着初值 `Infinity`，下一轮「对话变短」永远不成立。现在每次尝试都更新。
- **宿主取凭据抛错回 503 且保住登录态**。这条 503 缺 `X-Magpie-Sign-In: kept`，宿主的凭据界面会被清掉。现在与另外几条 503 一致。
- **取消监听不再堆积**。`postChat` 给调用方的 `signal` 挂匿名 `abort` 监听且从不摘除，一轮最多留 4 个。现在 `postChat` 回 `detachHeadAbort`，`chat.mjs` 与 `summary.mjs` 在流读完（含出错）时摘除。摘除时机必须晚于流结束，否则取消不再打断正在读的流。
- **已取消的轮次不再打上游**。`accountModels` 入口补 `signal.aborted` 判定，取消后直接抛 `AbortError`，不再白跑一次 `getUser` 与 `config/get`。
- **上传退避可被取消**。`withOneRetry` 的 400 毫秒等待改成 `delayWithSignal`，等待期间取消立刻抛 `AbortError`，不再等完再打第二次请求。
- **create 的响应头超时不再重试**。`postJson` 把 30 秒头超时映射成 `status 504`，而这个 POST 不幂等，无法证明请求没到服务端。探针：取消后仍看到两次 `POST create`。现在 `create` 的 `retryWhen` 排除 `upstream_timeout`。
- **data URL 的 base64 先校验再解码**。旧代码把百分比编码与折行一起交给 `Buffer.from`：`%2B` 里多出来的 `2B` 被当普通字符解码，37 字节静默变成 40 字节；76 列折行的 20MB 附件会被误判超限。现在先去掉空白、按需解百分比、用 `/^[A-Za-z0-9+/]*={0,2}$/` 校验，并核对解码长度与预期字节数。
- **短信登录的并发窗口**。`pendingFlow` 在 `await openWindow()` 之后才赋值，两次并发 `ask()` 会各开一个窗口，只有后一个被记住。现在窗口拿到后按票据采用，抢不到就关掉自己的窗口并提示。
- **扫码登录的失败路径释放票据**。窗口启动失败时直接返回，票据留在登记表里，下一次交接会去停一个不存在的窗口。现在失败即释放，窗口拿到后就地升级停止闭包，避免停掉刚开的窗口。
- **登录交接的热重载自愈**。模块重载后 `nextTicket` 可能比现存票据小，或读到非法值。现在加载时按现存票据抬高起点，并保留旧流程的停止闭包（不主动关掉用户正在扫的窗口）。`releaseLoginFlow` 改成必须给数字票据，`undefined` 不再清掉别人的登记。

## 0.3.7 — 2026-12-11

第七轮全量自检（三路独立只读审计 + 逐条复核 + 活体探针）的修正。256 条测试通过，`node tools/check.mjs` 全过。新增 15 条回归测试。

- **超长预算改成跟随模型的 `maxInputLength`**。旧代码对所有模型都用固定的 40,000 字符预算，两个方向都错。五个 800,000 字符的 Qwen 模型被砍到 5%，长文档问答因此丢前文。`jiutian` 的上限是 9,000，旧预算必然触发 `10030301`，第一次调用必定失败。现在 `budgetForModelInputLimit` 取 `maxInputLength × 0.95`：9,000 → 8,550，40,000 → 38,000，800,000 → 160,000（`HIGHEST_BUDGET` 封顶，为延迟与费用留余量）。上限读不到时回退 14,000。
- **工具说明不计入 `maxInputLength`**。活体探针给出反证：38,390 字符对话加 8,417 字符工具说明，两次请求都回 200（21,151 ms / 21,543 ms，答 "OK"）。审计的第 7 条疑点要求从预算里减掉工具说明，本条不采纳，否则会白白丢掉 8,000 字符上下文。
- **没有收尾帧就报截断，不回半截正文**。直接打上游的探针覆盖五个模型，全部发 `finishReason:"stop"` 或 `isTypeWriteEnd`，所以「流结束但没见到收尾帧」可判为截断。`readSse` 现在回 `{ finished }`，`runTurn` 在截断时给 `upstream_truncated`（502）而不是让用户看到被腰斩的段落。回归测试用缺收尾帧的流复现。
- **处理帧抛错要取消上游连接**。旧代码在 `onPayload` 抛错时直接冒泡，读端留在池里。现在先 `reader.cancel()` 再抛，尾部 `lineBuffer` 的刷新路径同样处理。测试用 `cancel()` 计数验证。
- **超长重试不再空转**。旧的守卫只看「对话长度 ≤ 预算」，单条 45,000 字符的消息裁不动，仍会重打上游。现在同时要求「本轮对话真比上一轮短」且「预算确实生效」，两个条件都成立才减半重试。
- **未声明的工具调用回 400**。模型编出客户端没声明的工具名时，旧代码静默丢掉调用并回一段空正文。现在非流式与流式都回 400 并列出编造的工具名。
- **凭据前缀白名单**。`mobile` 与 `pc` 是实测存在的两种前缀（`plugin-auth.json` 里的真实凭据长度 220 / 216）。其他前缀现在明确报「前缀只能是 mobile 或 pc」，不再把 `web:...` 之类塞进上游换 401。
- **粘贴时被切开的 Basic 令牌仍能认**。取消按空白做 `replace` 之后再补一条宽松解析：`Basic` 关键字照常认，载荷内部的空格与换行先合并再解码。回归测试覆盖令牌中间插空格的情形。
- **`fetchUserId` 会真的回落到 v2**。旧代码只在 404/405 时换版本，且 v1 回 200 但缺 `userDomainId` 时直接抛错。现在两个版本依次尝试，两种情况都换版本，失败信息带上两轮原因。
- **取消不进失败缓存**。`AbortError` 不再写 30 秒负缓存，用户点取消后重发会重新请求。
- **上传遇 5xx 重试一次**。create、complete、PUT 三个请求都过 `withOneRetry`：只重试 `status` 为 0 或 ≥ 500 的失败，400 类错误直接失败，重试前等 400 毫秒。
- **内联附件超过 20MB 立即回 400**。旧代码先解码整段 base64 再发现超限。现在按 base64 长度反推上限，超限直接抛 400「附件超过 20MB：换一个小一点的文件」。
- **共享摘要与调用方的取消解耦**。同一个前缀的并发摘要共享一次上游调用，但旧代码把调用方的 `signal` 传进共享任务：一个调用方取消会让其他调用方一起失败。现在共享任务不带 `signal`，等待方各自与自己的取消竞速。
- **首帧是空 `data:` 行时不再整轮作废**。`frameOf("")` 旧实现返回 `null`，回调读 `frame.error` 抛 `TypeError`，摘要以空结果进 30 秒负缓存。现在缓存帧的初始值显式是「跳过」，两个模块都改。
- **登录方式互斥**。短信与扫码共用同一个登录窗口，旧代码先开的流程会被后开的抢走窗口而不自知。新增 `src/login-handoff.mjs`，开新窗口前停掉另一种方式，并在收尾时释放。测试覆盖「同名不误停」。
- **扫码入口找不到时说清怎么办**。`clickSelector` 返回 0 时旧代码继续等令牌，用户只能干等到超时。现在直接提示「在登录窗口里手动点右上角的二维码图标，再点一次这个登录」。
- **短信流程在窗口已关闭时立刻收尾**。`loginWindow.exited` 为真且没拿到凭据时不再等输入，直接作废本次登录。
- **Chrome 158 的 fresh profile 清理留足重试**。启动进程秒退、浏览器进程仍在写 profile 时，删除失败的重试窗口从 3 秒放宽到 8 秒；删除成功与否以 `rmSync` 的真实结果为准，不靠进程退出推断。
- **页面探针的长 JWT**。`token` 字段里的 JWT 可能超过 400 字符的令牌字符类，旧代码在 `tokensFromRecord` 里直接丢。现在先走 JWT 分支，与 localStorage 分支一致。
- **计量按实际发出的内容算**。`usage` 优先用 `billedPromptTokens` / `billedCompletionTokens`（含摘要提示与工具说明），读不到才回退估算。
- **附件没送到云端时明确告知模型**。附件读不出来时，旧代码只把占位符留在对话里，模型会猜内容。现在把对应部分替换成「附件「name」没有送到云端，你看不到它的内容；不要猜它的内容」。
- **模型条目不再声明未确认的能力**。`temperature` 没有实测证据，按 `AGENTS.md` 第 8 条删掉；`limit.context` 与 `limit.output` 仍为 0。

## 0.3.6 — 2026-12-11

第六轮全量自检（三路独立只读审计 + 逐条复核 + 活体探针）的修正。241 条测试通过，`node tools/check.mjs` 全过。新增 18 条回归测试。commit `240803f`，装机 spec `github:nircikt/magpie-mCloud#240803fa1e021b2af82342ccdfbde5593bf8c04f`。

- **超长前文的摘要改成覆盖尾部**。活体探针推翻了旧判断：70,451 字符处埋针、发出 89,664 字符时，旧代码把被裁前缀的**开头**送摘要，模型答「未记录到任何数字」；本轮改为送前缀**最近的** N 字符，摘要块前注明覆盖范围与缺失量。前文越长，越近的话越可能被追问。
- **摘要不再把错误帧当成功缓存**。上游在摘要流里发 `error` 帧后仍继续吐残缺正文时，旧代码把残文缓存 30 秒；现在一旦见到 `error` 帧即判失败并回空，转显式省略提示。同时 `isFinishPayload` 把 `error` 当结束信号，不再等满空闲上限。
- **摘要 200+JSON 早退要释放连接**。早退分支不读 body，连接挂在池里；现在先 `text()` 再返回，且空结果照旧走 30 秒负缓存。
- **跨块半帧不再被空闲看门狗误杀**。`readSse` 的续期判定原来在 `split` 之后，落在 `lineBuffer` 里没换行的 `data:` 半帧不计入；分片慢到达的长帧会被判空闲。现在续期判定放在切行之前。
- **429 的 Retry-After 按规范解析**。`retryAfterSeconds` 认数字（封顶 60）、认 HTTP-date、垃圾值回 20 秒；`postJson` 与 `errorFromResponse` 都走它，映射响应不再恒回 20。
- **权益窗口不拿 0 冒充未知**。`finiteBenefitNumber` 让 null / undefined / 空串回 undefined，`used` 与 `balance` 因而省略字段而不是写 0；上游给 0 仍照写。
- **usage 失败不再缓存成"没额度"**。成功报告缓存 60 秒；429/5xx 与网络失败缓存 5 秒并透传 `error`，`signIn` 保持 `kept`；只有 401/406 这类确定拒绝才标 `expired`。两个上限都是 200 条，按 token 键。
- **账号清单外的模型回 404**。`/models` 之后的请求若模型不在账号目录里，旧代码让上游报 `01000001` 再映射成 502；现在直接回 404 `model_not_found`，`signIn` 保持 `kept`，不冒名顶替成别的模型。
- **账号目录并发单飞 + 30 秒负缓存**。同 token 的多轮请求只打一次 `config/get`；失败结果按 token 缓存 30 秒，成功不缓存。
- **附件分片 PUT 保留真实状态码**。非 2xx 抛 `文件内容上传失败：HTTP <code>`，带原始状态；403 不再归一成 502 触发无谓重试。外链下载两条失败路径都先 `cancel()` body。
- **data URL 认 mime 参数**。`data:image/png;charset=utf-8;base64,...` 以前解析失败回 400，现在按段切分取 `base64` 标记。
- **`verifyAuthorization` 不把空 userDomainId 当通过**。该版本响应 200 但没有 userId 时记一条原因继续试下一版本，避免拿到空账号继续跑。
- **登录窗口的凭据观察按主机锚点过滤**。`isMcloudHost` 只认 `139.com` 与 `*.139.com`（`139.com.evil.tld`、`evil139.com` 都不算）；`recentRequests` 改环形缓冲，满 200 条挤最旧而不是丢最新；139 主机令牌不会被后到的外站 Basic 顶掉。
- **等 DevTools 端口文件更稳**。删 `DevToolsActivePort` 前的探测从一次改为 3 次、间隔 400 毫秒，避免网络抖动误判窗口已死。
- **短信登录被接管的旧对话有结果**。旧流程窗口被新流程接管或关闭后，`sendCode` 与等待路径返回「这条短信登录已作废」的提示，不再返回 `null` 让宿主读 `null.message` 崩。
- **短信登录成功记录带 `expires`**。取归一化后的 `expiresAt`，有才写。
- **等过期确认并发去重**。`expiryInflight` 让同 token 的并发 `expiredForReal` 只打一次上游，确认结果 Map 上限 200 条。
- **交付检查扩面**。`check.mjs` 递归扫 `tools/`、`tests/`、`CHANGELOG.md`、`package.json` 的凭据形状，手机号按白名单放行并剥 `+86`，本机路径与 U+FFFD 一起拦。

### 0.3.6 装机复测（2026-12-11，magpie 网关 `127.0.0.1:3425`）

- 摘要覆盖尾部（本版修复项）：针放在对话中部第 70,571 字符处、共发 101,050 字符，答 `70737`，命中。修复前同形状探针（针 70,451 / 共 89,664 字符）答「未记录到任何数字。」，未命中。
- 非流式 200 / 2,254 毫秒，答「收到」；流式 200，首字节 2,299 毫秒，全文 `1,2,3,4,5`。
- 账号清单外的模型 `mcloud/definitely_not_in_the_account_list` 回 404，`code` 与 `type` 都是 `model_not_found`，消息写明「账号清单里没有模型」。
- `magpie provider test mcloud` → `✓ chat 4936 ms · blian_qwen38_max`。
- `magpie quota refresh mcloud` → `mcloud · 移动云盘灵犀 · expires Dec 31 · 177****6242 (API key …MEkt) subscription Token 0% (0 / 500,000 Token)`，窗口正常显示。

## 0.3.5 — 2026-12-11

第五轮全量自检（两路独立只读审计 + 逐行复核）的修正。223 条测试通过，`node tools/check.mjs` 全过。在 0.3.4（`bd29ed7`，Chrome 158 启动进程交接）之上 rebase，保留其全部登录窗口修正。新增 17 条回归测试，关键项有修复前后探针对照。

- **外层 abort 监听器不再泄漏**。请求早退路径（ensureUserId 失败、附件失败、非流式 finally、预检早返回、流式 start 结束与 cancel）原来只挂监听不摘。现在每条退出路都 `releaseOuterAbort()`。探针：5 个共享 signal 的请求，修复前 added=5 removed=0 leaked=5，修复后 added=5 removed=5 leaked=0。
- **网络抖动不再误判凭据过期**。`verifyAuthorization` 区分「确定拒绝」（401/403/406，`definitive:true`）与网络失败（`definitive:false`）。`expiredForReal` 只在确定拒绝时写 10 分钟负缓存；网络失败回 false 且不缓存。usage 在网络失败时 `signIn:kept`，loader 回 503 而非 401 打死账号。探针：本地时间戳过期 + ECONNRESET，修复前 first/second 均 expired、第二次吃负缓存少打上游；修复后均 kept、两次都重试上游（hits 3→6）。真 406 仍判 expired 并负缓存。
- **PUT 错误体挂起不再永久卡死**。上传分片 PUT 返回非 2xx 时，`text()` 读错误体原来在 `finally` 之后、不受超时定时器覆盖；错误体挂起即永久等待。现在移进 `try` 内、受 `putTimer` 与外层 signal 覆盖。回归：500 + 挂起 body，150ms 超时回 504，可取消。
- **页面探针模式收紧**。`PHONE_PATTERN` 加数字边界 `(?<!\d)1[3-9]\d{9}(?!\d)`，13 位毫秒时间戳不再被当手机号；`TOKEN_PATTERN` 允许分隔符与尾部时间戳。`maskPhone` 先剥 `+86`/`86` 前缀再匹配，`+86 138 0013 8000` 仍打码为 `138****8000`，纯时间戳回空。
- **摘要空闲看门狗只认真实数据帧**。`requestSummary` 的 `renewsIdle` 改为 `!frame.skip`，空心跳帧不再续期。回归：只发 `data: {}` 心跳的流在空闲上限内返回空摘要，不再无限挂起。
- **摘要取消不污染失败缓存**。`prefixSummary` 捕获到 AbortError / signal.aborted 时重抛，不写 30s 负缓存；下一次同前缀重新请求。
- **同前缀并发摘要单飞**。`inflightSummaries` Map 去重，并发同前缀只打一次上游，后到者复用结果。回归：两并发调用 chatCalls=1。
- **切模型读写闸**。同模型轮以 `beginSameModelTurn`/`endSameModelTurn` 计数；`runAccountExclusive` 的切模型任务先 `waitForReadersDrained`，等在飞同模型轮结束再切，避免把正在回答的轮次中途切到别的模型。保留同模型并发。回归：在飞同模型轮未结束时切模型任务不跑，结束后才跑。
- **裁剪不动的超长单条消息不空转**。预算减半重试只在 `buildDialogue` 原始长度 ≤ 当前预算（裁剪真能缩短）时进行；单条 >40k 消息任何预算都原样返回，只做一次必败调用。回归：45k 单条消息 attemptCount=1（原 3）。
- **工具标记残片保留 11 字符**。`<tool_calls` 前缀长 11，保留窗口从 10 提到 `max(MARKER_OPEN, "<tool_calls>")-1`，分包边界不再把残片漏进正文。
- **只有 enum 没有 type 的属性也校验枚举**。
- **429 的 Retry-After 透传**。`UpstreamError` 带 `retryAfter`，`postJson` 与 `errorFromResponse` 从上游头取值，映射响应不再恒回 20。回归：上游 retry-after:45 → 响应头 45。
- **权益窗口不拿别项冒充**。`readTokenBenefit` 去掉 `|| benefitItems[0]` 兜底，没有 RHR135 直接抛错。
- **外链附件 4xx 回 400**。下载非 2xx 时 400-499 映射 400（客户端链接问题），其余 502，不再恒 502 触发无谓重试。
- **附件解码与命名**。图片/文档 URL 为空跳过，解不出 buffer 回 400；图片上传名按 mime 补扩展名（`ai_<hash>.png`）。
- **CDP 登录健壮性**。`ensurePageClient` 在 `Runtime.enable`/`Network.enable` 失败时关掉已建的 page client；`connect` 超时与 error 先关 WS 再 reject；WS close 清空 `pendingCalls`；taskkill  spawn 挂 error 兜底 SIGKILL；复用窗口失败时只关 page 级连接、保留 browser 级供 stop()。
- **扫码路**。二维码入口选择器对齐实测 `div.qr-show.computer-view`；面板等待循环在面板未就绪时检查 signal，取消即关窗返回；成功记录带 expires。
- **功能推荐卡判定**按空白 trimmed 文本，避免纯空白误判。

## 0.3.4 — 2026-12-11

补「凭据形状可移除性/续期调度」活体验证时发现的登录窗口真 bug。206 条测试通过，`node tools/check.mjs` 全过。

- **Chrome 158 启动进程秒退交接不再误判窗口已死**。实测 Chrome 158.0.8127.108：spawn 出来的启动进程立即 exit 0，把浏览器交给另一个主进程（DevToolsActivePort 与 `/json/version` 都活着）。旧代码把启动进程 exit 当浏览器退出，三条登录窗口路全报「登录窗口没起来：浏览器进程已退出」。现在启动进程退出只记 `launcherExited`；等端口文件给 4 秒宽限；窗口生死改由浏览器级 ws close 与 `/json/version` 轮询判定。
- **stop() 对 detached 浏览器发 `Browser.close`**。启动进程已死时 taskkill 杀的是空进程树，窗口会泄漏；现在只要有浏览器级 CDP 连接就先发 `Browser.close`，启动进程还活着才补 taskkill。
- **fresh profile 清理等 ws close 再删**，删失败再等 3 秒重试一次。
- 活体验证（0.3.3 形状）：`plugin logout mcloud` 后 plugin-auth.json 记录为 null、网关 404 不再认识 mcloud 模型；重新登录后记录形状不变（type api + key + metadata），见 KNOWN_ISSUES BUG #157 更新段。

## 0.3.3 — 2026-12-11

四次全量自检的修正。205 条测试通过，`node tools/check.mjs` 全过。活体复测：45k 字符历史从「答不出最早消息」变为答对；流式首字与 0.3.2 同刻对照无回归。代码 commit `f79e3db`，文档同步 commit 见 master HEAD；已按 master HEAD 装机，装机后经 magpie 网关复测 41.3k 历史答对、`provider test` ✓、路由零重试。

- **上下文不再静默丢前文**。单轮预算上限从 30,000 提到实测上限 40,000 字符（2026-12-11 实测 32k/36k/40k 接受、44k 起 `10030301`；37.4k dialogue + 4k prompt 也接受）。超出上限的被裁前缀先经一次上游调用压缩成要点摘要（按 token + 前缀 sha256 缓存、失败负缓存 30s），摘要块置于本轮 dialogue 开头；摘要失败时放显式省略提示，禁止模型编造前文。修复前 45k 历史活体复现答「无法确定，你没有提供过这个信息」，修复后同探针答对针号。
- **不采用 sessionId 续问**。实测上游服务端记忆窗口很小：第一轮记下的数字隔 10 轮约 10.4k 字符填充对话后即丢失，续问反而丢上下文；坚持每轮完整 dialogue 的无状态路径。
- **扫码登录 authorize 秒回**。开窗口 + CDP 连接（最坏约 36s）从 authorize 移进 callback，登录 UI 不再死锁；浏览器方式此前已修，本次补齐扫码路。
- **登录超时兜底不再接受已被校验拒绝的候选**。兜底分支先过滤 rejectedCandidateKeys，过滤后无候选走失败。
- **复用登录窗口能真正关闭**。持久 profile 第二次登录走 existingEndpoint 时 stop() 原是空操作；现在经浏览器级 CDP 发 `Browser.close`，关窗检测改 ws close + `/json/version` 轮询。
- **登录可被宿主取消**。waitForCredential 接收 signal，每轮检查 aborted 即关连接返回「登录已取消」；扫码/短信路透传。
- **MCLOUD_DISABLE_CDP 三路统一拦截**（此前只拦浏览器路）。
- **短信发送确认提前返回**。countdown / resendButton 出现即返回，去掉固定 6~20s 空等；重发前读页面倒计时做节流。
- **fresh profile 清理等进程退出再删**，失败重试一次，不再固定 1500ms 竞态删目录。
- **同模型请求不再与切模型请求竞态**。上游模型是账号级状态；账号队列占用期间同模型请求也排队，避免被切到别的模型回答。
- **工具标记跨吞不再产生重复调用**。坏标记吞掉下一个标记时按 consumedRanges 去重，正文按消费区间精确剥离；未闭合标记保留在正文。
- **工具参数 enum 校验**。schema 声明 enum 时越界取值被拒绝。
- **SSE 空闲看门狗只认真实数据帧**。空心跳帧（`data: {}` 等 skip 帧）不再续期；每帧只解析一次（onPayload / 收尾判定 / 续期判定共用缓存）。
- **usage 不再粘性误标 expired**。凭据形状坏掉回 `kept`；启发式过期先经 getUser 确认（10 分钟缓存），上游仍认就放行；真的没登录才标 expired。
- **附件失败保留真实上游状态码**（400-599 透传，其余 502），AbortError 回 499；外链下载先查 content-length 再流式限 20MB，data URL 百分号编码非法回 400。
- **凭据读取去掉 refresh 兜底**（refresh 值不是 Basic）；登录成功项 `type:"success"` 最后写。
- **文档同步**。protocol.md 记录 40k 上限、摘要链路、sessionId 记忆窗口实测、附件真机已实测、`MCLOUD_UPLOAD_TIMEOUT_MS`。
- **短信并发登录接管**。第二条短信登录不再共用第一条的 flow/窗口：旧窗口关闭、新登录从手机号重新开始，避免串话。
- **去掉 `--remote-allow-origins=*`**。CDP 客户端（Node WebSocket）不带 Origin 头，放开全部 origin 是多余的加固面。
- **流式尾段对齐再加两道保险**。空行折叠差异用归一化前缀对齐；仍对不齐时用 `afterMarkers`（最后一个工具标记之后的原文）兜底。标记夹在多段正文之间时中间段不丢、折叠空行不重复不丢字（新增 2 条流式回归）。

## 0.3.2 — 2026-12-10

三次全量自检的修正。172 条测试通过，`node tools/check.mjs` 全过。

- **长历史不再被 14k 字符预算整段丢掉**。此前 `buildDialogue` 固定 14,000 字符，长对话会直接裁掉最早的用户消息。现在先量完整历史长度，短对话仍走 14,000；长对话自动扩到 30,000 上限，再按上游 `10030301` 减半重试。实测两轮历史、工具结果历史、同 sessionId 续问均能答对。
- **流式纯卡片也回 400**。0.3.1 只修了非流式分支；流式分支仍回 502，宿主会重试。现在两条分支都回 400 `invalid_request`，且卡片不触发空响应重试。
- **请求体防御**。`null`、数组、空 `messages` 回 400，不再抛 TypeError。
- **system 数组内容进 prompt**。此前 `String(content)` 把 `[{type:"text",text:"..."}]` 变成 `[object Object]`。现在走 `contentToText`。
- **流式工具标记后的尾段正文不丢**。此前只发已流出的正文，`extractToolCalls` 剩下的后置说明被吞。现在补发差量。
- **usage 计入完整 dialogue**。此前 prompt_tokens 只算 system+tool manual，不算对话历史。
- **SSE 收尾帧提前退出**。收到 `[DONE]` / `finishReason:"stop"` / `isTypeWriteEnd` 后停止读流并 cancel 底层 reader，不再等上游关连接。
- **postJson 也有响应头超时**。`getUser`、切模型、权益、上传 create/complete 此前无头超时，挂死会拖住整轮。现在统一 `MCLOUD_HEAD_TIMEOUT_MS`，超时回 504，外层取消优先。
- **空响应重试可被 abort 打断**。此前 600/1500ms 等待不响应取消；现在立即抛 AbortError。只有思考、没有正文时不再误判为空响应重试。
- **切模型缓存不被账号配置刷新覆盖**。此前重新拉 `config/get` 会把 `lastModelType` 改回默认模型，导致下一轮重复切模型。现在只在没有显式切换记录时写默认模型。
- **上传 complete 失败不写缓存**。此前 `.catch(()=>{})` 吞掉失败，坏 fileId 被缓存 6 小时。现在失败向上抛，下次重新上传。
- **图片分辨率过小回 400**。错误文案映射补 `分辨率过小/太低/过低`，不再当 502 重试。
- **额度缺字段不编造**。上游没给 `benefitUsed` 时省略 `used/amount`，不再显示已用 0。
- **令牌到期取最后一个时间戳**。多段 13 位时间戳不再误用签发时间。
- **工具参数 type 数组**。JSON Schema `type:["string","null"]` 不再误拒。
- **工具标记内嵌 `</tool_call>` 不截断**。参数文本里出现闭合标记时，继续找真正可解析的闭合位置。
- **模型目录回落带契约标记**。未登录或账号目录失败时，静态目录带 `Symbol.for("magpie.fellBack")` 与原因。
- **CDP close 拒绝挂起调用**。此前只清 pendingCalls，不 reject，调用方可能永久等待。

## 0.3.1 — 2026-12-10

二次全量自检的修正。155 条测试通过，`node tools/check.mjs` 全过。

- **功能推荐卡片回 400**。此前回 502，宿主按 `again=1000/2000` 重试两次，实测浪费 18,987 ms；第三次 200 仍可能空正文，记为假 ✓。卡片是输入语义问题，改回 400 `invalid_request`，宿主不重试。
- **SSE 空闲看门狗只认 `data:`**。此前任何非心跳字段行都会续期，上游持续发未知字段即可绕过 60 秒看门狗。现在未知字段一律忽略且不续期。
- **未闭合 data 帧也续期**。此前只在整行收到 `\n` 后续期；帧被拆包且累计超过空闲阈值时会误杀活跃流。现在每个 chunk 只要出现行首 `data:` 就续期。
- **补上看门狗回归测试**。新增响应头超时 504 并真正 abort 底层 fetch、只有心跳时正文空闲 504、未知字段不续期、拆包 data 帧不误杀四类用例。

## 0.3.0 — 2026-12-10

按 `dsh-plugin-dev` 交付清单自检后的修正。共 150 条测试通过，`node tools/check.mjs` 全过。

- **两阶段流式握手**。流式请求在返回 200 之前先等第一个真实 delta 或回合结束。首字节前的鉴权、额度、空正文错误回真实 HTTP 状态码，不再吞进 200 SSE 正文。role 帧不再无脑秒发。回合中失败仍按 SSE 错误帧发出。
- **空正文不再假 ✓**。非流式与流式都拦截空正文、无工具调用的回答，回 502 `empty_content`。
- **401 不再泛化**。只有上游业务码 `01000002`、真实 401、或 406 + 鉴权文案才标账号失效。403 保留账号并回 403。网络断线回 503 + `X-Magpie-Sign-In: kept`。用户取消回 499。
- **额度错误命中网关分类**。额度耗尽文案同时含「余额」与「余额不足」，回 429 + `Retry-After: 60`，网关立即透传，不再重试。
- **跨实例共享状态切模型队列**。userId、账号配置、当前模型、切模型队列、已上传文件缓存挂 `globalThis`。网关与 GUI 各加载一份模块时不会并发切模型造成串号。
- **两道看门狗**。响应头 30 秒（`MCLOUD_HEAD_TIMEOUT_MS`），正文空闲 60 秒（`MCLOUD_BODY_IDLE_MS`）。只有真实 `data:` 帧续期，心跳不续期。空闲超时回 504。
- **宿主 fetch 优先**。工厂接收 `options.fetch` 并动态读取，不再只用模块加载时的全局 fetch。
- **模型声明对齐契约**。删除被忽略的旧字段 `apiId`；两处工具声明都写 `true`；`capabilities.output` 补齐五类布尔；附件模态加 `pdf`。
- 仓库地址改为 `nircikt/magpie-mCloud`。

## 0.2.7 — 2026-12-08

- **深度思考改为可配，默认关**。此前 `thinking` 跟随模型能力位固定开。实测同一模型首字延迟：`huoshan_deepseek_v4_1_flash` 默认 35.36s（其中 reasoning 31.35s），关掉后 12.9s；`blian_deepseek_v4_pro` 默认 17.34s，关掉后 12.42s。深度思考是首字慢的主因，会让路由器按首字延迟跳过本插件。
- 打开方式二选一：请求体里带 `thinking: true`（或 `reasoning.effort` 为任意非 `none`/`off` 的档位），或设环境变量 `MCLOUD_THINKING=1`。设 `0` 可强制关闭（默认就是关）。模型不支持思考时仍自动关掉。
- 测试 141 → 144 条：默认关、请求体布尔开、请求体档位开、环境变量开各一条，原「支持的模型固定开深度思考」断言改为「默认关」。

## 0.2.6 — 2026-12-06

- **联网搜索改为可配，默认关**。此前 `webSearch: true` 硬编码，每个请求都强制联网。实测同一模型 `blian_deepseek_v4_pro`（deepseek-v4-pro）：联网开+思考开 35.7s、联网关+思考开 8.7s、联网关+思考关 5.6s——慢 6 倍以上，是「请求一直不回来、客户端 499」的主因。
- 打开方式二选一：请求体里带 `web_search: true`（或 `webSearch: true`），或设环境变量 `MCLOUD_WEB_SEARCH=1`。设 `0` 可强制关闭（默认就是关）。
- 试过 11 个「输出长度上限」字段（maxTokens / maxOutputTokens / outputLength / maxResponseLength / maxReplyLength / maxLength / outputTokenLimit / answerMaxLength / maxOutputLength / maxGenerateLength），上游全不认，输出长度不受控——因此不传 `max_tokens`，避免给客户端假的长度承诺。
- 测试 139 → 141 条：默认关、请求体开关、环境变量开关各一条，原「联网搜索固定开」断言改为「默认关」。

## 0.2.5 — 2026-12-01

- **第一次就能读到**。三处修正：
  - 启动前先看这个 profile 有没有活着的登录窗口，活着就**直接复用**（同一个调试端口），不再去撞 Chrome 单实例；
  - 每轮都重新定位页面标签，挂在 `about:blank` 上时自动改挂到 `139.com` 那个标签；
  - 连续两轮探测为空就丢掉旧连接重挂，不再对着一个已经失效的页面反复读。
- 真机验证（已经登录的 profile，第一轮）：`candidates: 5`、观测到 `Authorization: Basic pc:…`、`verify → {"ok":true,"userId":"1098911393222040269","version":"v1"}`。
- 测试 136 → 139 条（新增调试端口解析、标签页选择、重挂判定）。

## 0.2.4 — 2026-12-01

- **直接读页面自己发请求时带的 `Authorization`**：登录成功后，站点每次调接口都会带 `Authorization: Basic …`。插件在 CDP 的 `Network.requestWillBeSent` 与 `requestWillBeSentExtraInfo` 里抓这条头，作为**首选凭据**。不再依赖「令牌存在 Vuex 还是 localStorage」「手机号是否打码」——只要页面在发请求，就能拿到服务端认可的那条值。
- 观测到的凭据排在候选第 1 位，并且同一值不再重复校验。
- 兜底逻辑同步扩到观测凭据：即使 `getUser` 两个版本都不认，也先把这条交给 magpie，由 models / usage 请求裁决。
- 测试 134 → 136 条（新增请求头凭据两条）。

## 0.2.3 — 2026-12-01

- **新增诊断开关 `MCLOUD_LOGIN_TRACE=1`**：登录过程中把页面真实状态写进 magpie 日志，每 4 轮一次摘要。摘要含：页面地址、Vuex 里非空的登录字段、localStorage 与 sessionStorage 的键名、是否读到现成 `Basic`、直读凭据种类、候选数量、打码手机号、登录面板状态、失败主机。没有这个开关时一条日志都不写。
- 每次候选令牌被校验拒绝时也记一条，带拒绝原因，便于判断是「没读到令牌」还是「读到了但端点不认」。
- 测试 133 → 134 条，新增 `pageProbeSummary` 摘要用例。
- 仓库历史重置为单条提交（原 fork 历史里的第三方作者不再出现在贡献者列表）。行为与 0.2.2 相同。

## 0.2.2 — 2026-12-01

- **登录态直读页面现成凭据**：不再强依赖「完整手机号 + token」配对。页面里存着整条 `Basic …` 时直接拿来用；裸 base64 的 `mobile:手机号:令牌` 也还原成 `Basic`。这是「浏览器已登录但插件读不到」的主因：扫码与单点登录后 `accountPhone` 常为空或打码，旧逻辑候选为 0。
- **校验同时试 `getUser` v1 与 v2**，两条都失败时把两个原因都写进报错（真实上游实测：`getUser v1: 暂无权限！ | getUser v2: 暂无权限！`）。
- **不再轻易判「读不到」**：页面里确实读到 `Basic` 但校验端点拒绝时，仍把凭据交给 magpie（`metadata.unverified: true`），由后续 models / usage 请求裁决。
- 测试 125 → 133 条。

## 0.2.1 — 2026-12-01

过不去的滑块验证码，改成直接绕开。

- **新增「App 扫码登录（免验证码）」**：插件开窗口后自动点 `.qr-show` 切到二维码，你用「中国移动云盘」App 扫码并在手机上确认。这条路不弹滑块、不发短信。实测：点 `.qr-show` 后页面渲染 152×152 的二维码（`data:image/png`），并持续请求 `user-njs.yun.139.com/user/thirdlogin` 轮询扫码结果。
- **登录窗口关掉自动化标记**：加 `--disable-blink-features=AutomationControlled`。实测同一台机器 `navigator.webdriver` 从 `true` 变成 `false`。阿里云滑块会按这个标记判机器，之前一直「验证失败，请重试」。
- **登录 profile 改为持久化**：默认 `%LOCALAPPDATA%\magpie\mcloud-login-profile`（Linux/macOS 在 `~/.cache/magpie/`）。以前每次登录都是全新设备指纹，风控每次都要求过滑块。`MCLOUD_LOGIN_PROFILE=fresh` 恢复旧行为。
- **修持久 profile 的端口串用**：启动前删掉旧的 `DevToolsActivePort`，否则第二次登录会连到上一次的端口并报 `CDP 连接失败`。
- **滑块阶段不再打扰页面**：点了「获取验证码」后先静默 6 秒再开始低频探测，避免 CDP 轮询和拖动抢焦点。
- 测试 120 → 125 条，新增 `tests/qr-login.test.mjs`。

## 0.2.0 — 2026-12-01

登录重做。三条登录路：手机号 + 短信验证码（插件替你填表）、浏览器自己点、粘贴令牌。

- **新增短信自动填表登录**（`src/sms-login.mjs`）。插件开窗口、填手机号、点「获取验证码」，你只需要把收到的 6 位码填进来。输入 `0` 重发。滑块弹出时窗口顶部贴提示。
- **登录窗口默认强制直连**：加 `--proxy-server=direct://` 与 `--proxy-bypass-list=*`。实测吃系统代理时 `yun.139.com`、`cdc.cmicapm.com`、`sdc2.10086.cn` 会加载失败，登录面板读不到，滑块刷不出来。
- **新增粘贴令牌登录**：`Basic …` 或 `手机号:令牌` 都认。云盘网页登录遇风控时不用再卡死。
- **页面探测重写**（`src/page-probe.mjs`）：读 `localStorage` + `sessionStorage` + Vuex + 全部 139 cookie；`encryptAccount` 按 base64 还原手机号；JWT 形状的令牌不看键名也认；去掉旧实现的 8000 字上限；候选数量封顶 12。打码手机号只作为诊断信息，不再编造候选。
- **校验只跑一次**：同一个候选令牌不再每 1.5 秒重试一遍；失败原因一路带到最终报错里。
- **失败诊断点名到域名**：登录页有资源加载失败时，错误消息列出失败主机，并明确说验证码域名被拦会导致滑块不显示。
- **登录窗口顶部提示条**：`showNotice` 在页面里贴一条可点击关闭的提示，用户不用猜窗口是谁开的。
- **修成功记录字段**：`access` 改为顶层 `key` 加 `metadata`。此前会被宿主当成 oauth 记录写进 `plugin-auth.json`。
- **修 CDP 计时器泄漏**：`connect()` 的 15 秒/20 秒定时器在成功与关闭时都会清理；连接关闭时清空待回包。
- 测试从 96 条增到 120 条，新增 `tests/page-probe.test.mjs` 与 `tests/sms-login.test.mjs`。
- 文档：`docs/protocol.md` 追加「十五、网页登录实测」，记录登录态字段、短信发送链、验证码资源与代理对照。

## 0.1.6 — 2026-12-01

- **清理重复与死代码**：`AI_BASE` 只保留 `src/api.mjs` 一处，`models.mjs` 与 `index.mjs` 都从那里导入；删掉 `auth.options` 空数组与只能由测试调用的 `resetAccountCaches`、`clearUploadCache` 导出，以及 `UPSTREAM`、`THINK_VARIANTS`、`NO_VARIANTS`、`leadCopyText` 的多余导出。行为不变。

## 0.1.5 — 2026-12-01

- **额度窗口按百分比上报**：`used` 改为 0-100 的百分比；绝对已用量放在 `amount`，并补上 `unit: "Token"`。此前 `used` 直接给绝对 token 数，进度条会画错。
