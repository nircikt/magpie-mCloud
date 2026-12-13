# magpie-mCloud

把中国移动云盘「灵犀」AI 接进 magpie。

## 功能

- **三条登录路**：手机号 + 短信验证码（插件替你填表）、浏览器自己点、粘贴令牌。都不需要装客户端。
- **模型跟随账号**：下拉里就是本号能切换的模型，含 Qwen、DeepSeek、GLM、豆包、九天。
- **深度思考与联网搜索**：两者都默认关（0.2.7 起深度思考可配）。实测深度思考让 `huoshan_deepseek_v4_1_flash` 首字 35.36s、关掉后 12.9s，是首字慢和路由器跳过的主因；联网搜索同样会拖慢请求。需要思考时给请求加 `thinking: true`（或 `reasoning.effort`），或设 `MCLOUD_THINKING=1`；需要联网时加 `web_search: true`，或设 `MCLOUD_WEB_SEARCH=1`。模型不支持思考时自动关掉。
- **工具调用**：模型可以调用客户端提供的工具，插件把动作转换成标准 `tool_calls`。工具手册按 schema 精简并封顶 6000 字符，放不下的工具只留名字。
- **上下文与提示词上限**：对话按模型 `maxInputLength` 的 95% 发送，上限 600000 字符；系统提示里的 ChatML / `antml:` 控制标记会被剔除，末尾固定一条输出约定（只给最终答复、不输出思考过程、不复述系统设定）。
- **图片与文档**：可发截图、图片、PDF、Word 提问。
- **Token 余额**：显示剩余额度与有效期。

## 安装

```bash
magpie plugin add github:cat-clash/magpie-mCloud
```

## 登录

四条路。滑块过不去就走扫码，最省事。

### 一、App 扫码（推荐，免验证码）

```bash
magpie plugin login mcloud
# 选「App 扫码登录（免验证码）」
```

插件开窗口并自动切到二维码，你用「中国移动云盘」App 扫一下、手机上点确认。这条路没有滑块，也不发短信。

### 二、手机号 + 短信验证码

```bash
magpie plugin login mcloud
```

1. 输入云盘手机号。
2. 插件开一个临时浏览器窗口，替你填好手机号，并点「获取验证码」。
3. 手机收到 6 位验证码后填进来。输入 `0` 重发。
4. 插件自动填验证码、点登录、取令牌，然后关掉窗口。

窗口里如果弹出滑块，拖一下再回来继续。插件会在窗口顶部贴一条提示。

### 三、浏览器自己点

```bash
magpie plugin login mcloud
# 选「浏览器登录（自己点）」
```

插件开窗口，你在里面用短信、扫码或密码登录。登录成功后回 magpie 点「继续」，插件读登录态取令牌。

### 四、粘贴令牌

云盘网页登录过之后，令牌就是一条 `Basic`。两种来源：

1. 插件登录窗口成功过一次后，`~/.config/magpie/plugin-auth.json` 里存着 `key`，直接复制那一整条。
2. 手机号 + 令牌：`mobile:手机号:令牌`，插件会自己拼成 `Basic`。

选「粘贴令牌」，把整条贴进去。

## 验证码不显示或一直「验证失败，请重试」怎么办

短信登录会弹阿里云滑块。滑块本身就是风控：它按 `navigator.webdriver`、设备指纹和历史行为打分。插件做了三件事：

- 登录窗口关掉自动化标记（`--disable-blink-features=AutomationControlled`，实测 `navigator.webdriver` 由 `true` 变 `false`）。
- 登录窗口默认 **强制直连**（`--proxy-server=direct://`），不吃系统代理。代理把 `139.com` 与 `aliyuncs.com` 走坏时，页面和滑块都加载不出来。
- 登录 profile 持久化到 `%LOCALAPPDATA%\magpie\mcloud-login-profile`，第二次登录算「同一台设备」，风控更容易放行。

滑块仍然反复失败时，**改用「App 扫码登录」**：那条路不弹滑块、不发短信。都过不去就用「粘贴令牌」。

要改用代理（例如人在海外直连不通）：

```bash
set MCLOUD_LOGIN_PROXY=http://127.0.0.1:7897
```

Windows 用 `set`，Linux 与 macOS 用 `export`。想强制直连就设 `MCLOUD_LOGIN_PROXY=none`。

## 前置与平台

登录需要 magpie 所在的这台机器安装 Chrome 或 Edge。窗口开在这台机器上，不开在你看面板的那台电脑上。

Linux 上插件查找 `google-chrome`、`microsoft-edge` 和 `chromium`。magpie 若以服务运行、自己没有 `DISPLAY`，插件借用当前用户桌面会话的 `DISPLAY` 再打开窗口。

## 环境变量

| 变量 | 默认值 | 说明 |
|---|---|---|
| `MCLOUD_LOGIN_PROXY` | 空（直连） | 登录窗口要用的代理 URL。`none` 或 `direct` 表示强制直连 |
| `MCLOUD_LOGIN_PROFILE` | 复用持久 profile | 设 `fresh` 每次用全新 profile |
| `MCLOUD_BROWSER_EXE` | 自动查找 | 指定浏览器可执行文件 |
| `MCLOUD_DISABLE_CDP` | 空 | 设 `1` 关掉浏览器登录，只用粘贴令牌 |
| `MCLOUD_LOGIN_TRACE` | 空 | 设 `1` 把登录过程的页面状态写进 magpie 日志，用于排查「读不到登录态」 |
| `MCLOUD_WEB_SEARCH` | 空（关） | 设 `1` 强制打开联网搜索；设 `0` 强制关闭；不设则跟随请求体 `web_search`，都没有就关 |
| `MCLOUD_THINKING` | 空（关） | 设 `1` 强制打开深度思考；设 `0` 强制关闭；不设则跟随请求体 `thinking`/`reasoning.effort`，都没有就关 |
| `MCLOUD_MAX_CONCURRENCY` | 4 | 并发上限，1 到 8 |
| `MCLOUD_HEAD_TIMEOUT_MS` | 30000 | 上游响应头超时（毫秒）。超时回 504 |
| `MCLOUD_BODY_IDLE_MS` | 60000 | 正文空闲超时（毫秒）。只有真实 `data:` 帧续期，心跳不续期 |

## 读不到登录态时

先打开诊断，再登录一次：

```powershell
set MCLOUD_LOGIN_TRACE=1
magpie plugin login mcloud
```

日志里会出现 `[mcloud-login]` 开头的行，说明页面里到底存了什么：Vuex 哪些字段非空、localStorage 键名、是否读到现成 `Basic`、候选数量、手机号是否打码。把这几行发出来就能定位。

## 自检

```bash
node --test
node tools/check.mjs
```

## License

MIT
