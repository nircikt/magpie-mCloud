import assert from "node:assert/strict"
import fileSystem from "node:fs"
import operatingSystem from "node:os"
import path from "node:path"
import test from "node:test"

import {
  credentialCandidatesFromPageProbe,
  environmentRecordFromBlock,
  findBrowser,
  hostOfUrl,
  isUsableBrowserPath,
  launchArgs,
  launchEnvironment,
  loginProxyServer,
  parseDevToolsActivePort,
  pickDesktopSession,
  pickLoginPageTarget,
  shouldReplacePageTarget,
  startLoginWindow,
} from "../src/cdp-login.mjs"

test("启动参数：独立 profile + 调试端口 + 登录页，且不影响用户日常浏览器", () => {
  const args = launchArgs({ port: 9222, profile: "C:\\tmp\\p", url: "https://yun.139.com/w/#/" })
  assert.ok(args.includes("--remote-debugging-port=9222"))
  assert.ok(!args.includes("--remote-allow-origins=*"), "CDP 客户端不带 Origin，不该放开全部 origin")
  assert.ok(args.some((launchArgument) => launchArgument.startsWith("--user-data-dir=C:\\tmp\\p")), "必须用独立 profile")
  assert.ok(args.includes("--no-first-run"))
  assert.equal(args.at(-1), "https://yun.139.com/w/#/", "URL 放最后，Chrome 才当页面打开")
})

test("页面探测：JSON 字符串里的 auth 出候选，手机号带分隔符也认", () => {
  const state = JSON.stringify({ auth: { token: "t".repeat(40), accountPhone: "178 1234 4697" } })
  const candidateList = credentialCandidatesFromPageProbe(state)
  assert.equal(candidateList.length, 1)
  assert.equal(candidateList[0].phone, "17812344697")
  const decodedAuthorization = Buffer.from(candidateList[0].authorization.slice(6), "base64").toString("utf8")
  assert.equal(decodedAuthorization, `mobile:17812344697:${"t".repeat(40)}`)
})

test("页面探测：没登录（空 token / 手机号不合法）→ 无候选", () => {
  assert.deepEqual(credentialCandidatesFromPageProbe({ auth: { token: "", accountPhone: "17812344697" } }), [])
  assert.deepEqual(credentialCandidatesFromPageProbe({ auth: { token: "y".repeat(40), accountPhone: "12345" } }), [])
})

test("找浏览器：目录不算浏览器，可执行文件才算", async () => {
  const fsModule = await import("node:fs")
  const osModule = await import("node:os")
  const pathModule = await import("node:path")
  const temporaryDirectory = fsModule.mkdtempSync(pathModule.join(osModule.tmpdir(), "browser-path-"))
  const fakeBrowserFile = pathModule.join(temporaryDirectory, "google-chrome")
  fsModule.writeFileSync(fakeBrowserFile, "#!/bin/sh\n", { mode: 0o755 })
  assert.equal(isUsableBrowserPath(temporaryDirectory), false, "目录不能当浏览器")
  assert.equal(isUsableBrowserPath(fakeBrowserFile), true, "文件本身可以用")
  fsModule.rmSync(temporaryDirectory, { recursive: true, force: true })
})

test("找浏览器：macOS 从 PATH 找 chromium", () => {
  const foundBrowser = findBrowser(
    { PATH: "/opt/homebrew/bin:/usr/local/bin" },
    {
      platform: "darwin",
      homeDirectory: "/home/user",
      fileExists: (candidatePath) => candidatePath === path.join("/opt/homebrew/bin", "chromium"),
    },
  )
  assert.equal(foundBrowser, path.join("/opt/homebrew/bin", "chromium"))
})

test("找浏览器：MCLOUD_BROWSER_EXE 指向不存在的路径就当没有", () => {
  assert.equal(findBrowser({ MCLOUD_BROWSER_EXE: "C:\\没有\\这个.exe" }), "")
})

test("找浏览器：Linux 认已安装的 google-chrome，不看 Windows 路径", () => {
  const foundBrowser = findBrowser(
    {},
    {
      platform: "linux",
      homeDirectory: "/home/user",
      fileExists: (candidatePath) => candidatePath === "/usr/bin/google-chrome",
    },
  )
  assert.equal(foundBrowser, "/usr/bin/google-chrome")
})

test("找浏览器：PATH 里的 google-chrome 也能用", () => {
  const foundBrowser = findBrowser(
    { PATH: "/opt/custom/bin" },
    {
      platform: "linux",
      homeDirectory: "/home/user",
      fileExists: (candidatePath) => candidatePath === path.join("/opt/custom/bin", "google-chrome"),
    },
  )
  assert.equal(foundBrowser, path.join("/opt/custom/bin", "google-chrome"))
})

test("桌面环境：服务没有 DISPLAY 时借用桌面会话", () => {
  const sessionRecord = environmentRecordFromBlock("PATH=/usr/bin\0DISPLAY=:1\0XAUTHORITY=/home/user/.Xauthority\0HOME=/home/user")
  assert.equal(sessionRecord.DISPLAY, ":1")
  assert.equal(sessionRecord.HOME, undefined, "只留下开窗口要用的变量")
  const pickedSession = pickDesktopSession([
    { DISPLAY: ":99" },
    { DISPLAY: ":1", XAUTHORITY: "/home/user/.Xauthority", isDesktopSession: true },
  ])
  assert.equal(pickedSession.DISPLAY, ":1")
  const launchRecord = launchEnvironment({ PATH: "/usr/bin" }, pickedSession)
  assert.equal(launchRecord.DISPLAY, ":1")
  assert.equal(launchRecord.XAUTHORITY, "/home/user/.Xauthority")
  assert.equal(launchEnvironment({ DISPLAY: ":0", PATH: "/usr/bin" }, pickedSession).DISPLAY, ":0", "进程自己有显示器时不改")
})

test("页面探测：三路（Vuex / localStorage / cookie）都能出候选", () => {
  const probeToken = "A".repeat(48)

  const vuexCandidates = credentialCandidatesFromPageProbe({ auth: { token: probeToken, accountPhone: "17812344697" } })
  assert.equal(vuexCandidates.length, 1)
  assert.equal(vuexCandidates[0].phone, "17812344697")

  const localStorageCandidates = credentialCandidatesFromPageProbe({
    ls: [["login_tokenInfo", JSON.stringify({ token: probeToken, account: "17812344697" })]],
  })
  assert.ok(
    localStorageCandidates.some((candidateEntry) => candidateEntry.phone === "17812344697"),
    "localStorage 里的 JSON 也要能配出来",
  )

  const cookieCandidates = credentialCandidatesFromPageProbe({ cookie: `token=${probeToken}; accountPhone=17812344697; other=1` })
  assert.ok(
    cookieCandidates.some((candidateEntry) => candidateEntry.token === probeToken && candidateEntry.phone === "17812344697"),
    "cookie 里要能交叉组合",
  )
})

test("页面探测：垃圾输入不产生候选", () => {
  assert.deepEqual(credentialCandidatesFromPageProbe(""), [])
  assert.deepEqual(credentialCandidatesFromPageProbe("不是 JSON"), [])
  assert.deepEqual(credentialCandidatesFromPageProbe({}), [])
  assert.deepEqual(credentialCandidatesFromPageProbe({ auth: { token: "short", accountPhone: "17812344697" } }), [], "token 太短不算")
  assert.deepEqual(credentialCandidatesFromPageProbe({ cookie: "token=abc" }), [], "没有手机号配不出来")
})

test("页面探测：同一组不重复", () => {
  const probeToken = "B".repeat(40)
  const candidateList = credentialCandidatesFromPageProbe({
    auth: { token: probeToken, accountPhone: "17812344697" },
    cookie: `token=${probeToken}; accountPhone=17812344697`,
  })
  assert.equal(candidateList.length, 1)
})

test("没有浏览器可开 → 明确报错，不静默", async () => {
  const savedBrowserExe = process.env.MCLOUD_BROWSER_EXE
  process.env.MCLOUD_BROWSER_EXE = "C:\\没有\\这个.exe"
  try {
    const browserExe = findBrowser(process.env)
    if (!browserExe) {
      await assert.rejects(() => startLoginWindow(), /没找到 Chrome\/Edge/)
    } else {
      assert.ok(launchArgs({ port: 1, profile: "x" }).length > 3)
    }
  } finally {
    if (savedBrowserExe === undefined) delete process.env.MCLOUD_BROWSER_EXE
    else process.env.MCLOUD_BROWSER_EXE = savedBrowserExe
  }
})

test("启动参数：给了代理就带上 --proxy-server，并让本机调试端口直连", () => {
  const args = launchArgs({ port: 0, profile: "C:\\tmp\\p", url: "https://yun.139.com/w/#/", proxyServer: "http://127.0.0.1:7897" })
  assert.ok(args.includes("--proxy-server=http://127.0.0.1:7897"))
  assert.ok(args.includes("--proxy-bypass-list=127.0.0.1;localhost"))
  assert.equal(args.at(-1), "https://yun.139.com/w/#/", "URL 仍然放最后")
})

test("启动参数：不给代理就强制直连，绕开系统代理（系统代理会把 139/阿里验证码走坏）", () => {
  const args = launchArgs({ port: 0, profile: "p", url: "https://yun.139.com/w/#/" })
  assert.ok(args.includes("--proxy-server=direct://"), "必须显式直连，不能让 Chrome 吃系统代理")
  assert.ok(args.includes("--proxy-bypass-list=*"))
  assert.equal(args.at(-1), "https://yun.139.com/w/#/")
})

test("登录代理：默认直连（139 与阿里验证码都是国内域名），要代理得显式给", () => {
  assert.equal(loginProxyServer({ MCLOUD_LOGIN_PROXY: "http://127.0.0.1:10090" }), "http://127.0.0.1:10090")
  assert.equal(loginProxyServer({ MCLOUD_LOGIN_PROXY: "none", HTTPS_PROXY: "http://127.0.0.1:7897" }), "")
  assert.equal(
    loginProxyServer({ HTTPS_PROXY: "http://127.0.0.1:7897" }),
    "",
    "上游代理常把 139/aliyuncs 走坏，登录窗口默认不吃环境代理",
  )
  assert.equal(loginProxyServer({}), "")
})

test("资源失败诊断：能从 URL 取出主机名", () => {
  assert.equal(hostOfUrl("https://static-captcha.aliyuncs.com/qst/PUZZLE/back.png"), "static-captcha.aliyuncs.com")
  assert.equal(hostOfUrl("不是 URL"), "")
  assert.equal(hostOfUrl(""), "")
})

test("页面探测：真实站点的空登录态不出候选", () => {
  const emptyLoginProbe = JSON.stringify({ auth: { token: "", authToken: "", accountPhone: "", account: "" }, ls: [["randomID", "x"]], ss: [] })
  assert.deepEqual(credentialCandidatesFromPageProbe(emptyLoginProbe), [])
})

test("调试端口文件：端口行加 ws 路径才认，残缺就当没有", () => {
  assert.deepEqual(parseDevToolsActivePort("51234\n/devtools/browser/abc-def\n"), { debugPort: 51234, websocketPath: "/devtools/browser/abc-def" })
  assert.equal(parseDevToolsActivePort(""), null)
  assert.equal(parseDevToolsActivePort("51234\n"), null)
  assert.equal(parseDevToolsActivePort("abc\n/devtools/browser/x\n"), null)
})

test("标签页选择：优先 139 页面，别把 about:blank 当登录页", () => {
  const targetList = [
    { id: "1", type: "page", url: "about:blank" },
    { id: "2", type: "page", url: "https://yun.139.com/w/#/" },
    { id: "3", type: "service_worker", url: "https://yun.139.com/sw.js" },
  ]
  assert.equal(pickLoginPageTarget(targetList)?.id, "2")
  assert.equal(pickLoginPageTarget([{ id: "1", type: "page", url: "about:blank" }]), null)
})

test("标签页选择：挂在 about:blank 上，等登录页出现就要重挂", () => {
  const targetList = [{ id: "2", type: "page", url: "https://yun.139.com/w/#/" }]
  assert.equal(shouldReplacePageTarget("about:blank", targetList), true)
  assert.equal(shouldReplacePageTarget("", targetList), true)
  assert.equal(shouldReplacePageTarget("https://yun.139.com/w/#/", targetList), false)
  assert.equal(shouldReplacePageTarget("about:blank", []), false, "页面还没起来时先别重挂")
})

const TEST_PHONE = "13800138000"

function makeLoginProfile({ withEndpoint = true } = {}) {
  const profileDirectory = fileSystem.mkdtempSync(path.join(operatingSystem.tmpdir(), "mcloud-cdp-test-"))
  if (withEndpoint) {
    fileSystem.writeFileSync(path.join(profileDirectory, "DevToolsActivePort"), "9222\n/devtools/browser/fake-browser\n")
  }
  return profileDirectory
}

function testEnvironment(profileDirectory, extraEnv = {}) {
  return { ...process.env, MCLOUD_BROWSER_EXE: process.execPath, MCLOUD_LOGIN_PROFILE: profileDirectory, ...extraEnv }
}

function createFakeCdp({ pageState = null, endpointAlive = true } = {}) {
  const state = { endpointAlive, pageState }
  const calls = { browserMethods: [], pageMethods: [], browserClosed: 0 }
  const closeHandlers = []
  let pageEventHandler = null
  const fakeBrowserClient = {
    async call(method) {
      calls.browserMethods.push(method)
      if (method === "Storage.getCookies") return { cookies: [] }
      return {}
    },
    close() {
      calls.browserClosed += 1
    },
    onClose(handler) {
      closeHandlers.push(handler)
    },
  }
  const fakePageClient = {
    async call(method) {
      calls.pageMethods.push(method)
      if (method === "Runtime.evaluate") {
        return { result: { value: state.pageState ? JSON.stringify(state.pageState) : null } }
      }
      return {}
    },
    close() {},
    onClose() {},
  }
  const connectImpl = async (websocketUrl, onEvent) => {
    if (websocketUrl.includes("/devtools/browser/")) return fakeBrowserClient
    pageEventHandler = onEvent
    return fakePageClient
  }
  const fetchImpl = async (requestUrl) => {
    const urlText = String(requestUrl)
    if (urlText.includes("/json/version")) return { ok: state.endpointAlive }
    if (urlText.includes("/json/list")) {
      return {
        ok: true,
        async json() {
          return [
            {
              id: "page-1",
              type: "page",
              url: "https://yun.139.com/w/#/",
              webSocketDebuggerUrl: "ws://127.0.0.1:9222/devtools/page/page-1",
            },
          ]
        },
      }
    }
    return {
      ok: false,
      async json() {
        return []
      },
    }
  }
  const emitPageEvent = (message) => {
    if (pageEventHandler) pageEventHandler(message)
  }
  return { state, calls, closeHandlers, connectImpl, fetchImpl, emitPageEvent }
}

function basicAuthorizationOfToken(tokenText) {
  return `Basic ${Buffer.from(`mobile:${TEST_PHONE}:${tokenText}`, "utf8").toString("base64")}`
}

test("复用窗口：stop() 发 Browser.close，ws close 事件把 exited 置真", async () => {
  const profileDirectory = makeLoginProfile()
  const fakeCdp = createFakeCdp()
  try {
    const loginWindow = await startLoginWindow({
      env: testEnvironment(profileDirectory),
      profilePath: profileDirectory,
      connectImpl: fakeCdp.connectImpl,
      fetchImpl: fakeCdp.fetchImpl,
    })
    assert.equal(loginWindow.persistentProfile, true)
    assert.equal(loginWindow.exited, false)
    loginWindow.stop()
    await new Promise((resolveStop) => setTimeout(resolveStop, 20))
    assert.ok(fakeCdp.calls.browserMethods.includes("Browser.close"), "复用窗口必须用浏览器级 CDP 连接关窗口")
    assert.equal(fakeCdp.calls.browserClosed, 1)
    assert.equal(fakeCdp.closeHandlers.length, 1, "要挂 ws close 监听")
    fakeCdp.closeHandlers.forEach((closeHandler) => closeHandler())
    assert.equal(loginWindow.exited, true, "ws 断开要判定窗口已退出")
  } finally {
    fileSystem.rmSync(profileDirectory, { recursive: true, force: true })
  }
})

test("复用窗口：/json/version 轮询失败 → waitForCredential 报窗口已关", async () => {
  const profileDirectory = makeLoginProfile()
  const fakeCdp = createFakeCdp()
  try {
    const loginWindow = await startLoginWindow({
      env: testEnvironment(profileDirectory),
      profilePath: profileDirectory,
      connectImpl: fakeCdp.connectImpl,
      fetchImpl: fakeCdp.fetchImpl,
    })
    fakeCdp.state.endpointAlive = false
    const captured = await loginWindow.waitForCredential({ timeoutMs: 60_000, intervalMs: 20 })
    assert.equal(captured.ok, false)
    assert.match(captured.reason, /登录窗口被关闭/)
    assert.equal(loginWindow.exited, true)
  } finally {
    fileSystem.rmSync(profileDirectory, { recursive: true, force: true })
  }
})

test("超时兜底：verify 已拒绝的候选不许当 ok 返回", async () => {
  const profileDirectory = makeLoginProfile()
  const rejectedAuthorization = basicAuthorizationOfToken("z".repeat(40))
  const fakeCdp = createFakeCdp({ pageState: { ls: [["login_tokenInfo", rejectedAuthorization]] } })
  try {
    const loginWindow = await startLoginWindow({
      env: testEnvironment(profileDirectory),
      profilePath: profileDirectory,
      connectImpl: fakeCdp.connectImpl,
      fetchImpl: fakeCdp.fetchImpl,
    })
    let verifyCalls = 0
    const captured = await loginWindow.waitForCredential({
      timeoutMs: 150,
      intervalMs: 20,
      verify: async () => {
        verifyCalls += 1
        return { ok: false, reason: "令牌无效" }
      },
    })
    assert.ok(verifyCalls >= 1, "候选必须真的走过 verify")
    assert.equal(captured.ok, false, "被拒绝的候选不能被兜底接受")
    assert.match(captured.reason, /令牌无效/)
  } finally {
    fileSystem.rmSync(profileDirectory, { recursive: true, force: true })
  }
})

test("超时兜底：未被拒绝的 observed 候选仍可按 unverified 接受", async () => {
  const profileDirectory = makeLoginProfile()
  const rejectedAuthorization = basicAuthorizationOfToken("z".repeat(40))
  const observedAuthorization = basicAuthorizationOfToken("v".repeat(40))
  const fakeCdp = createFakeCdp({ pageState: { ls: [["login_tokenInfo", rejectedAuthorization]] } })
  try {
    const loginWindow = await startLoginWindow({
      env: testEnvironment(profileDirectory),
      profilePath: profileDirectory,
      connectImpl: fakeCdp.connectImpl,
      fetchImpl: fakeCdp.fetchImpl,
    })
    let injected = false
    const captured = await loginWindow.waitForCredential({
      timeoutMs: 0,
      intervalMs: 20,
      verify: async () => ({ ok: false, reason: "令牌无效" }),
      onProgress: async () => {
        if (injected) return
        injected = true
        await new Promise((resolveInject) => setTimeout(resolveInject, 5))
        fakeCdp.emitPageEvent({
          method: "Network.requestWillBeSentExtraInfo",
          params: { headers: { authorization: observedAuthorization } },
        })
      },
    })
    assert.equal(captured.ok, true)
    assert.equal(captured.unverified, true)
    assert.equal(captured.authorization, observedAuthorization)
  } finally {
    fileSystem.rmSync(profileDirectory, { recursive: true, force: true })
  }
})

test("waitForCredential：signal 已 abort → 立即返回登录已取消", async () => {
  const profileDirectory = makeLoginProfile()
  const fakeCdp = createFakeCdp()
  try {
    const loginWindow = await startLoginWindow({
      env: testEnvironment(profileDirectory),
      profilePath: profileDirectory,
      connectImpl: fakeCdp.connectImpl,
      fetchImpl: fakeCdp.fetchImpl,
    })
    const abortController = new AbortController()
    abortController.abort()
    const startedAt = Date.now()
    const captured = await loginWindow.waitForCredential({ timeoutMs: 60_000, signal: abortController.signal })
    assert.equal(captured.ok, false)
    assert.equal(captured.reason, "登录已取消")
    assert.ok(Date.now() - startedAt < 2000, "取消要立即返回，不等超时")
  } finally {
    fileSystem.rmSync(profileDirectory, { recursive: true, force: true })
  }
})

test("fresh profile：stop 后等进程 exit 再删目录，杀进程行为保持", async () => {
  const profileDirectory = makeLoginProfile({ withEndpoint: false })
  const fakeCdp = createFakeCdp()
  let exitHandler = null
  let killCalls = 0
  const spawnCalls = []
  const spawnImpl = (executablePath, spawnArguments) => {
    spawnCalls.push({ executablePath, spawnArguments })
    if (String(executablePath).includes("taskkill")) return { on() {}, pid: 0 }
    fileSystem.writeFileSync(path.join(profileDirectory, "DevToolsActivePort"), "9222\n/devtools/browser/fake-browser\n")
    return {
      pid: 4242,
      on(eventName, handler) {
        if (eventName === "exit") exitHandler = handler
      },
      kill() {
        killCalls += 1
        if (exitHandler) exitHandler()
      },
    }
  }
  const loginWindow = await startLoginWindow({
    env: testEnvironment(profileDirectory, { MCLOUD_LOGIN_PROFILE: "fresh" }),
    profilePath: profileDirectory,
    connectImpl: fakeCdp.connectImpl,
    fetchImpl: fakeCdp.fetchImpl,
    spawnImpl,
  })
  assert.equal(loginWindow.persistentProfile, false)
  loginWindow.stop()
  await new Promise((resolveStop) => setTimeout(resolveStop, 100))
  if (process.platform === "win32") {
    assert.ok(spawnCalls.some((spawnCall) => String(spawnCall.executablePath).includes("taskkill")), "fresh 分支仍用 taskkill")
  } else {
    assert.equal(killCalls, 1, "fresh 分支仍用 kill")
  }
  if (process.platform === "win32") {
    assert.ok(fileSystem.existsSync(profileDirectory), "进程还没 exit 不许删目录")
    assert.equal(typeof exitHandler, "function")
    exitHandler()
  }
  const removalDeadline = Date.now() + 4000
  while (fileSystem.existsSync(profileDirectory) && Date.now() < removalDeadline) {
    await new Promise((resolvePoll) => setTimeout(resolvePoll, 100))
  }
  assert.equal(fileSystem.existsSync(profileDirectory), false, "exit 后要删掉 fresh profile")
})

test("Chrome 158 启动进程秒退交接：窗口仍算活着，stop 走 Browser.close 而不是杀空进程", async () => {
  const profileDirectory = makeLoginProfile({ withEndpoint: false })
  const fakeCdp = createFakeCdp()
  const spawnCalls = []
  const spawnImpl = (executablePath, spawnArguments) => {
    spawnCalls.push({ executablePath, spawnArguments })
    if (String(executablePath).includes("taskkill")) return { on() {}, pid: 0 }
    fileSystem.writeFileSync(path.join(profileDirectory, "DevToolsActivePort"), "9222\n/devtools/browser/fake-browser\n")
    const handlers = {}
    setImmediate(() => {
      if (handlers.exit) handlers.exit(0, null)
    })
    return {
      pid: 4242,
      on(eventName, handler) {
        handlers[eventName] = handler
      },
      kill() {},
    }
  }
  try {
    const loginWindow = await startLoginWindow({
      env: testEnvironment(profileDirectory),
      profilePath: profileDirectory,
      connectImpl: fakeCdp.connectImpl,
      fetchImpl: fakeCdp.fetchImpl,
      spawnImpl,
    })
    await new Promise((resolveDetach) => setTimeout(resolveDetach, 30))
    assert.equal(loginWindow.exited, false, "启动进程退出≠浏览器退出")
    const captured = await loginWindow.waitForCredential({
      timeoutMs: 300,
      intervalMs: 20,
      verify: async () => ({ ok: false, reason: "探针" }),
    })
    assert.equal(captured.ok, false)
    assert.doesNotMatch(captured.reason, /登录窗口被关闭/, "交接后不许误报窗口已关")
    loginWindow.stop()
    await new Promise((resolveStop) => setTimeout(resolveStop, 30))
    assert.ok(fakeCdp.calls.browserMethods.includes("Browser.close"), "detached 浏览器必须用 CDP 关")
    assert.ok(!spawnCalls.some((spawnCall) => String(spawnCall.executablePath).includes("taskkill")), "启动进程已死，不该再 taskkill 空树")
  } finally {
    fileSystem.rmSync(profileDirectory, { recursive: true, force: true })
  }
})

test("请求环缓冲：200 条资产请求之后的 getSmsCode 仍能被看见", async () => {
  const profileDirectory = makeLoginProfile()
  const fakeCdp = createFakeCdp()
  try {
    const loginWindow = await startLoginWindow({
      env: testEnvironment(profileDirectory),
      profilePath: profileDirectory,
      connectImpl: fakeCdp.connectImpl,
      fetchImpl: fakeCdp.fetchImpl,
    })
    await loginWindow.readPanel()
    for (let assetIndex = 0; assetIndex < 220; assetIndex += 1) {
      fakeCdp.emitPageEvent({
        method: "Network.requestWillBeSent",
        params: { requestId: `asset-${assetIndex}`, request: { url: `https://yun.139.com/static/asset-${assetIndex}.js`, method: "GET" } },
      })
    }
    fakeCdp.emitPageEvent({
      method: "Network.requestWillBeSent",
      params: { requestId: "sms-1", request: { url: "https://yun.139.com/user/sms/getSmsCode", method: "POST" } },
    })
    assert.equal(loginWindow.smsSendRequested(), true, "满 200 条后必须挤掉最旧的，而不是丢掉新请求")
  } finally {
    fileSystem.rmSync(profileDirectory, { recursive: true, force: true })
  }
})

test("凭据观察：139 主机令牌不会被外站 Basic 覆盖", async () => {
  const profileDirectory = makeLoginProfile()
  const mcloudAuthorization = basicAuthorizationOfToken("m".repeat(40))
  const foreignAuthorization = basicAuthorizationOfToken("f".repeat(40))
  const fakeCdp = createFakeCdp()
  try {
    const loginWindow = await startLoginWindow({
      env: testEnvironment(profileDirectory),
      profilePath: profileDirectory,
      connectImpl: fakeCdp.connectImpl,
      fetchImpl: fakeCdp.fetchImpl,
    })
    await loginWindow.readPanel()
    let injected = false
    const verifiedAuthorizations = []
    const captured = await loginWindow.waitForCredential({
      timeoutMs: 3000,
      intervalMs: 20,
      verify: async (candidateAuthorization) => {
        verifiedAuthorizations.push(candidateAuthorization)
        if (candidateAuthorization === mcloudAuthorization) return { ok: true, userId: "u-1", definitive: true }
        return { ok: false, reason: "外站凭据不认", definitive: true }
      },
      onProgress: async () => {
        if (injected) return
        injected = true
        fakeCdp.emitPageEvent({
          method: "Network.requestWillBeSent",
          params: {
            requestId: "m-1",
            request: { url: "https://yun.139.com/api/outer/assistant/chat/v2/add", method: "POST", headers: { authorization: mcloudAuthorization } },
          },
        })
        fakeCdp.emitPageEvent({
          method: "Network.requestWillBeSent",
          params: {
            requestId: "f-1",
            request: { url: "https://evil.example.com/api", method: "POST", headers: { authorization: foreignAuthorization } },
          },
        })
      },
    })
    assert.equal(captured.ok, true, "139 主机凭据必须能通过校验")
    assert.equal(captured.authorization, mcloudAuthorization, "外站凭据不许顶掉 139 主机凭据")
  } finally {
    fileSystem.rmSync(profileDirectory, { recursive: true, force: true })
  }
})

test("校验抖动：网络失败不拉黑候选，下一轮重试仍能登录成功", async () => {
  const profileDirectory = makeLoginProfile()
  const goodAuthorization = basicAuthorizationOfToken("g".repeat(40))
  const fakeCdp = createFakeCdp({ pageState: { ls: [["login_tokenInfo", goodAuthorization]] } })
  try {
    const loginWindow = await startLoginWindow({
      env: testEnvironment(profileDirectory),
      profilePath: profileDirectory,
      connectImpl: fakeCdp.connectImpl,
      fetchImpl: fakeCdp.fetchImpl,
    })
    let verifyCalls = 0
    const captured = await loginWindow.waitForCredential({
      timeoutMs: 400,
      intervalMs: 20,
      verify: async () => {
        verifyCalls += 1
        if (verifyCalls === 1) return { ok: false, reason: "fetch failed", definitive: false }
        return { ok: true, userId: "u-1" }
      },
    })
    assert.equal(captured.ok, true, "网络抖动后的重试必须能成功")
    assert.ok(verifyCalls >= 2, "非 definitive 失败不许拉黑候选")
    assert.equal(captured.authorization, goodAuthorization)
  } finally {
    fileSystem.rmSync(profileDirectory, { recursive: true, force: true })
  }
})

test("主机锚点：139.com.evil.tld 与 evil139.com 都不算云盘主机", async () => {
  const { isMcloudHost } = await import("../src/cdp-login.mjs")
  assert.equal(isMcloudHost("yun.139.com"), true)
  assert.equal(isMcloudHost("139.com"), true)
  assert.equal(isMcloudHost("139.com:443"), true)
  assert.equal(isMcloudHost("139.com.evil.tld"), false)
  assert.equal(isMcloudHost("evil139.com"), false)
  assert.equal(isMcloudHost(""), false)
})
