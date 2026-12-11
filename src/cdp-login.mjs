import fileSystem from "node:fs"
import operatingSystem from "node:os"
import path from "node:path"

import {
  READ_PAGE_STATE_SCRIPT,
  allCredentialCandidates,
  credentialCandidatesFromPageProbe,
  credentialFromRequestHeaders,
  loginPanelFromPageProbe,
  maskedPhoneInPageProbe,
  pageProbeSummary,
} from "./page-probe.mjs"

export { allCredentialCandidates, credentialCandidatesFromPageProbe, credentialFromRequestHeaders, loginPanelFromPageProbe, maskedPhoneInPageProbe, pageProbeSummary }

const LOGIN_TRACE_ENABLED = () => process.env.MCLOUD_LOGIN_TRACE === "1"

function traceLogin(messageObject) {
  if (!LOGIN_TRACE_ENABLED()) return
  try {
    console.log(`[mcloud-login] ${JSON.stringify(messageObject)}`)
  } catch {}
}

const AUTHORIZATION_FIELD = "authorization"

let cachedSpawnFunction = null
async function getSpawnFunction() {
  if (cachedSpawnFunction) return cachedSpawnFunction
  const childProcessModule = await import("node:child_process")
  cachedSpawnFunction = childProcessModule.spawn
  return cachedSpawnFunction
}

export const LOGIN_PAGE = "https://yun.139.com/w/#/"

const DESKTOP_SESSION_NAMES = [
  "xfce4-session",
  "gnome-session",
  "gnome-session-binary",
  "plasmashell",
  "mate-session",
  "lxqt-session",
  "cinnamon-session",
]

const GRAPHICAL_VARIABLE_NAMES = ["DISPLAY", "WAYLAND_DISPLAY", "XAUTHORITY", "XDG_RUNTIME_DIR", "DBUS_SESSION_BUS_ADDRESS"]

const LINUX_BROWSER_PATHS = [
  "/usr/bin/google-chrome-stable",
  "/usr/bin/google-chrome",
  "/opt/google/chrome/chrome",
  "/usr/bin/microsoft-edge-stable",
  "/usr/bin/microsoft-edge",
  "/usr/bin/chromium",
  "/usr/bin/chromium-browser",
  "/snap/bin/chromium",
]

const DARWIN_BROWSER_PATHS = [
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
]

function windowsBrowserPaths(env, homeDirectory) {
  const programFiles = env.ProgramFiles || "C:\\Program Files"
  const programFilesX86 = env["ProgramFiles(x86)"] || "C:\\Program Files (x86)"
  const localAppData = env.LOCALAPPDATA || path.join(homeDirectory, "AppData", "Local")
  return [
    path.join(programFiles, "Google", "Chrome", "Application", "chrome.exe"),
    path.join(programFilesX86, "Google", "Chrome", "Application", "chrome.exe"),
    path.join(localAppData, "Google", "Chrome", "Application", "chrome.exe"),
    path.join(programFilesX86, "Microsoft", "Edge", "Application", "msedge.exe"),
    path.join(programFiles, "Microsoft", "Edge", "Application", "msedge.exe"),
    path.join(localAppData, "Microsoft", "Edge", "Application", "msedge.exe"),
  ]
}

function pathBrowserNames(platformName) {
  if (platformName === "win32") return ["chrome.exe", "msedge.exe"]
  if (platformName === "darwin") return ["chromium"]
  return ["google-chrome", "google-chrome-stable", "microsoft-edge", "microsoft-edge-stable", "chromium", "chromium-browser"]
}

export function isUsableBrowserPath(candidatePath) {
  try {
    if (!fileSystem.statSync(candidatePath).isFile()) return false
    fileSystem.accessSync(candidatePath, fileSystem.constants.X_OK)
    return true
  } catch {
    return false
  }
}

export function browserCandidatePaths({ platformName, env, homeDirectory }) {
  const listedPaths =
    platformName === "win32"
      ? windowsBrowserPaths(env, homeDirectory)
      : platformName === "darwin"
        ? [
            ...DARWIN_BROWSER_PATHS,
            path.join(homeDirectory, "Applications", "Google Chrome.app", "Contents", "MacOS", "Google Chrome"),
            path.join(homeDirectory, "Applications", "Microsoft Edge.app", "Contents", "MacOS", "Microsoft Edge"),
          ]
        : LINUX_BROWSER_PATHS
  const pathValue = platformName === "win32" ? env.Path || env.PATH || "" : env.PATH || ""
  const pathSeparator = platformName === "win32" ? ";" : ":"
  const pathNames = pathBrowserNames(platformName)
  const pathHits = []
  for (const pathDirectory of pathValue.split(pathSeparator)) {
    if (!pathDirectory) continue
    for (const browserName of pathNames) pathHits.push(path.join(pathDirectory, browserName))
  }
  return [...listedPaths, ...pathHits]
}

export function findBrowser(env = process.env, options = {}) {
  const fileExists = options.fileExists || isUsableBrowserPath
  const platformName = options.platform || process.platform
  const homeDirectory = options.homeDirectory || operatingSystem.homedir()
  const configuredBrowserPath = env.MCLOUD_BROWSER_EXE
  if (configuredBrowserPath) return fileExists(configuredBrowserPath) ? configuredBrowserPath : ""
  return browserCandidatePaths({ platformName, env, homeDirectory }).find((candidatePath) => fileExists(candidatePath)) || ""
}

export function environmentRecordFromBlock(environmentBlock) {
  const record = {}
  const blockText = Buffer.isBuffer(environmentBlock) ? environmentBlock.toString("utf8") : String(environmentBlock || "")
  for (const environmentLine of blockText.split("\0")) {
    const separatorIndex = environmentLine.indexOf("=")
    if (separatorIndex <= 0) continue
    const variableName = environmentLine.slice(0, separatorIndex)
    if (!GRAPHICAL_VARIABLE_NAMES.includes(variableName)) continue
    record[variableName] = environmentLine.slice(separatorIndex + 1)
  }
  return record
}

export function pickDesktopSession(sessionRecords) {
  const namedSession = sessionRecords.find(
    (sessionRecord) => sessionRecord.isDesktopSession && (sessionRecord.DISPLAY || sessionRecord.WAYLAND_DISPLAY),
  )
  if (namedSession) return namedSession
  return sessionRecords.find((sessionRecord) => sessionRecord.DISPLAY || sessionRecord.WAYLAND_DISPLAY) || null
}

export function launchEnvironment(baseEnvironment, sessionRecord) {
  const nextEnvironment = { ...baseEnvironment }
  if (nextEnvironment.DISPLAY || nextEnvironment.WAYLAND_DISPLAY || !sessionRecord) return nextEnvironment
  for (const variableName of GRAPHICAL_VARIABLE_NAMES) {
    if (sessionRecord[variableName]) nextEnvironment[variableName] = sessionRecord[variableName]
  }
  return nextEnvironment
}

function readDesktopSessionEnvironment() {
  if (process.platform !== "linux" || typeof process.getuid !== "function") return null
  const ownUserId = String(process.getuid())
  let processEntries
  try {
    processEntries = fileSystem.readdirSync("/proc")
  } catch {
    return null
  }
  const sessionRecords = []
  for (const processEntry of processEntries) {
    if (!/^\d+$/.test(processEntry)) continue
    const processDirectory = path.join("/proc", processEntry)
    let statusText = ""
    try {
      statusText = fileSystem.readFileSync(path.join(processDirectory, "status"), "utf8")
    } catch {
      continue
    }
    const userIdLine = statusText.split("\n").find((statusLine) => statusLine.startsWith("Uid:"))
    if (!userIdLine || userIdLine.trim().split(/\s+/)[1] !== ownUserId) continue
    let commandText = ""
    try {
      commandText = fileSystem.readFileSync(path.join(processDirectory, "cmdline"), "utf8")
    } catch {
      commandText = ""
    }
    let environmentBlock
    try {
      environmentBlock = fileSystem.readFileSync(path.join(processDirectory, "environ"))
    } catch {
      continue
    }
    const sessionRecord = environmentRecordFromBlock(environmentBlock)
    sessionRecord.isDesktopSession = DESKTOP_SESSION_NAMES.some((sessionName) => commandText.includes(sessionName))
    if (sessionRecord.DISPLAY || sessionRecord.WAYLAND_DISPLAY) sessionRecords.push(sessionRecord)
  }
  const pickedSession = pickDesktopSession(sessionRecords)
  if (!pickedSession) return null
  if (!pickedSession.XAUTHORITY) {
    const defaultAuthority = path.join(operatingSystem.homedir(), ".Xauthority")
    if (fileSystem.existsSync(defaultAuthority)) pickedSession.XAUTHORITY = defaultAuthority
  }
  return pickedSession
}

export function loginProxyServer(env = process.env) {
  const configuredProxy = String(env.MCLOUD_LOGIN_PROXY || "").trim()
  if (!configuredProxy) return ""
  if (configuredProxy === "none" || configuredProxy === "direct") return ""
  return configuredProxy
}

export function loginProfilePath({ env = process.env, platformName = process.platform, homeDirectory = operatingSystem.homedir(), temporaryDirectory = operatingSystem.tmpdir() } = {}) {
  const configuredProfile = String(env.MCLOUD_LOGIN_PROFILE || "").trim()
  if (configuredProfile === "fresh") return fileSystem.mkdtempSync(path.join(temporaryDirectory, "yun139-login-"))
  if (configuredProfile) {
    fileSystem.mkdirSync(configuredProfile, { recursive: true })
    return configuredProfile
  }
  const cacheRoot =
    platformName === "win32"
      ? path.join(env.LOCALAPPDATA || path.join(homeDirectory, "AppData", "Local"), "magpie")
      : platformName === "darwin"
        ? path.join(homeDirectory, "Library", "Caches", "magpie")
        : path.join(env.XDG_CACHE_HOME || path.join(homeDirectory, ".cache"), "magpie")
  const profilePath = path.join(cacheRoot, "mcloud-login-profile")
  fileSystem.mkdirSync(profilePath, { recursive: true })
  return profilePath
}

export function launchArgs({ port, profile, url = LOGIN_PAGE, proxyServer = "" }) {
  const launchArguments = [
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${profile}`,
    "--no-first-run",
    "--no-default-browser-check",
    "--disable-blink-features=AutomationControlled",
    "--disable-features=Translate",
    "--disable-background-timer-throttling",
    "--lang=zh-CN",
  ]
  if (proxyServer) {
    launchArguments.push(`--proxy-server=${proxyServer}`)
    launchArguments.push("--proxy-bypass-list=127.0.0.1;localhost")
  } else {
    launchArguments.push("--proxy-server=direct://")
    launchArguments.push("--proxy-bypass-list=*")
  }
  launchArguments.push("--new-window", url)
  return launchArguments
}

const sleep = (milliseconds) => new Promise((resolveTimer) => setTimeout(resolveTimer, milliseconds))

function connect(url, onEvent) {
  return new Promise((resolveConnection, rejectConnection) => {
    const websocketClient = new WebSocket(url)
    let lastRequestId = 0
    const pendingCalls = new Map()
    let opened = false
    const connectionTimer = setTimeout(() => {
      if (!opened) {
        try {
          websocketClient.close()
        } catch {}
        rejectConnection(new Error("CDP 连接超时"))
      }
    }, 15000)
    const handleMessage = (event) => {
      let message
      try {
        message = JSON.parse(event.data)
      } catch {
        return
      }
      if (!message.id && message.method) {
        if (typeof onEvent === "function") onEvent(message)
        return
      }
      if (message.id && pendingCalls.has(message.id)) {
        const { resolveCall, rejectCall, callTimer } = pendingCalls.get(message.id)
        pendingCalls.delete(message.id)
        clearTimeout(callTimer)
        message.error
          ? rejectCall(new Error(message.error.message || JSON.stringify(message.error)))
          : resolveCall(message.result)
      }
    }
    websocketClient.addEventListener("message", handleMessage)
    websocketClient.addEventListener("open", () => {
      opened = true
      clearTimeout(connectionTimer)
      resolveConnection({
        call: (method, params = {}) =>
          new Promise((resolveCall, rejectCall) => {
            const requestId = ++lastRequestId
            const callTimer = setTimeout(() => {
              if (pendingCalls.has(requestId)) {
                pendingCalls.delete(requestId)
                rejectCall(new Error(`CDP 超时：${method}`))
              }
            }, 20000)
            pendingCalls.set(requestId, { resolveCall, rejectCall, callTimer })
            websocketClient.send(JSON.stringify({ id: requestId, method, params }))
          }),
        close: () => {
          clearTimeout(connectionTimer)
          for (const pendingCall of pendingCalls.values()) {
            clearTimeout(pendingCall.callTimer)
            pendingCall.rejectCall(new Error("CDP 连接已关闭"))
          }
          pendingCalls.clear()
          try {
            websocketClient.close()
          } catch {}
        },
        onClose: (closeHandler) => {
          websocketClient.addEventListener("close", () => closeHandler())
        },
      })
    })
    websocketClient.addEventListener("error", () => {
      clearTimeout(connectionTimer)
      if (!opened) {
        try {
          websocketClient.close()
        } catch {}
        rejectConnection(new Error("CDP 连接失败"))
      }
    })
    websocketClient.addEventListener("close", () => {
      clearTimeout(connectionTimer)
      for (const pendingCall of pendingCalls.values()) {
        clearTimeout(pendingCall.callTimer)
        pendingCall.rejectCall(new Error("CDP 连接已关闭"))
      }
      pendingCalls.clear()
      if (!opened) rejectConnection(new Error("CDP 连接已关闭"))
    })
  })
}

export function parseDevToolsActivePort(portFileText) {
  const [portLine = "", websocketPathLine = ""] = String(portFileText || "").split(/\r?\n/)
  const debugPort = Number(portLine)
  const websocketPath = websocketPathLine.trim()
  if (!Number.isInteger(debugPort) || debugPort <= 0 || !websocketPath) return null
  return { debugPort, websocketPath }
}

export function pickLoginPageTarget(targetList) {
  const pageTargets = (Array.isArray(targetList) ? targetList : []).filter((targetEntry) => targetEntry.type === "page")
  const loginPageTarget = pageTargets.find((targetEntry) => isMcloudHost(hostOfUrl(targetEntry.url || "")))
  return loginPageTarget || null
}

export function shouldReplacePageTarget(attachedUrl, targetList) {
  const loginPageTarget = pickLoginPageTarget(targetList)
  if (!loginPageTarget) return false
  if (!attachedUrl) return true
  return !isMcloudHost(hostOfUrl(attachedUrl))
}

async function readDevToolsEndpoint(profile, launcherGone) {
  const activePortPath = path.join(profile, "DevToolsActivePort")
  const deadline = Date.now() + 20000
  let launcherGoneAt = 0
  for (;;) {
    if (launcherGone() && !launcherGoneAt) launcherGoneAt = Date.now()
    try {
      const endpoint = parseDevToolsActivePort(fileSystem.readFileSync(activePortPath, "utf8"))
      if (endpoint) return endpoint
    } catch {}
    if (launcherGoneAt && Date.now() - launcherGoneAt > 4000) throw new Error("登录窗口没起来：浏览器进程已退出")
    if (Date.now() > deadline) throw new Error("浏览器调试端口没起来（可能被安全软件拦了）")
    await sleep(250)
  }
}

async function liveEndpointOf(profile, fetchImpl) {
  try {
    const endpoint = parseDevToolsActivePort(fileSystem.readFileSync(path.join(profile, "DevToolsActivePort"), "utf8"))
    if (!endpoint) return null
    const versionResponse = await fetchImpl(`http://127.0.0.1:${endpoint.debugPort}/json/version`, { signal: AbortSignal.timeout(1500) })
    return versionResponse.ok ? endpoint : null
  } catch {
    return null
  }
}

async function listPageTargets(port, fetchImpl) {
  try {
    const targetListResponse = await fetchImpl(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(3000) })
    const parsedTargets = await targetListResponse.json()
    return Array.isArray(parsedTargets) ? parsedTargets : []
  } catch {
    return []
  }
}

function fillVisibleInputScript({ maxLength, text }) {
  return `(() => {
  const candidates = [...document.querySelectorAll("input")].filter(
    (node) => !!node.offsetParent && node.maxLength === ${Number(maxLength)} && !node.readOnly && !node.disabled
  )
  if (!candidates.length) return "no-visible-input"
  const targetInput = candidates[0]
  const propertySetter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value").set
  targetInput.focus()
  propertySetter.call(targetInput, ${JSON.stringify(text)})
  targetInput.dispatchEvent(new Event("input", { bubbles: true }))
  targetInput.dispatchEvent(new Event("change", { bubbles: true }))
  return targetInput.value === ${JSON.stringify(text)} ? "filled" : "mismatch"
})()`
}

function clickTextScript(labelText) {
  return `(() => {
  const matchedNodes = [...document.querySelectorAll("span,button,div,a")].filter(
    (node) => !!node.offsetParent && (node.innerText || "").trim() === ${JSON.stringify(labelText)}
  )
  if (!matchedNodes.length) return 0
  const innermostNode = matchedNodes
    .map((node) => {
      let depth = 0
      for (let parentNode = node; parentNode; parentNode = parentNode.parentElement) depth += 1
      return { node, depth }
    })
    .sort((leftEntry, rightEntry) => rightEntry.depth - leftEntry.depth)[0].node
  innermostNode.click()
  return matchedNodes.length
})()`
}

export function hostOfUrl(urlText) {
  try {
    return new URL(String(urlText || "")).host
  } catch {
    return ""
  }
}

export function isMcloudHost(hostText) {
  const hostname = String(hostText || "").split(":")[0].toLowerCase()
  return hostname === "139.com" || hostname.endsWith(".139.com")
}

async function liveEndpointWithRetries(profile, fetchImpl) {
  for (let probeAttempt = 0; probeAttempt < 3; probeAttempt += 1) {
    const endpoint = await liveEndpointOf(profile, fetchImpl)
    if (endpoint) return endpoint
    if (probeAttempt < 2) await new Promise((resolveProbeGap) => setTimeout(resolveProbeGap, 400))
  }
  return null
}

const closingWindowGates = new Map()

function markWindowClosing(profile) {
  closingWindowGates.set(profile, { deadline: Date.now() + 8000 })
}

async function waitForWindowClosed(profile, fetchImpl) {
  const closingGate = closingWindowGates.get(profile)
  if (!closingGate) return
  while (Date.now() < closingGate.deadline) {
    const stillLive = await liveEndpointOf(profile, fetchImpl)
    if (!stillLive) break
    await sleep(200)
  }
  if (closingWindowGates.get(profile) === closingGate) closingWindowGates.delete(profile)
}

export function clickSelectorScript(selectorText) {
  return `(() => {
  const matchedNodes = [...document.querySelectorAll(${JSON.stringify(selectorText)})].filter((node) => !!node.offsetParent)
  if (!matchedNodes.length) return 0
  matchedNodes[0].click()
  return matchedNodes.length
})()`
}

export function hasSelectorScript(selectorText) {
  return `(() => [...document.querySelectorAll(${JSON.stringify(selectorText)})].filter((node) => !!node.offsetParent).length)()`
}

export function noticeScript(noticeText) {
  return `(() => {
  const existingNotice = document.getElementById("mcloud-plugin-notice")
  if (existingNotice) existingNotice.remove()
  const noticeNode = document.createElement("div")
  noticeNode.id = "mcloud-plugin-notice"
  noticeNode.textContent = ${JSON.stringify(noticeText)}
  noticeNode.style.cssText = "position:fixed;left:50%;top:12px;transform:translateX(-50%);z-index:2147483647;max-width:70vw;padding:10px 16px;border-radius:8px;background:#1f2937;color:#fff;font:14px/1.5 sans-serif;box-shadow:0 6px 18px rgba(0,0,0,.25);white-space:pre-wrap;"
  noticeNode.addEventListener("click", () => noticeNode.remove())
  document.body.appendChild(noticeNode)
  return "notice-shown"
})()`
}

export async function startLoginWindow({
  url = LOGIN_PAGE,
  env = process.env,
  proxyServer,
  profilePath,
  connectImpl = connect,
  fetchImpl = (...fetchArguments) => globalThis.fetch(...fetchArguments),
  spawnImpl = null,
} = {}) {
  const browserExecutable = findBrowser(env)
  if (!browserExecutable) throw new Error("没找到 Chrome/Edge：装一个，或用 MCLOUD_BROWSER_EXE 指定路径")
  const resolvedProxyServer = proxyServer === undefined ? loginProxyServer(env) : proxyServer
  const profile = profilePath || loginProfilePath({ env })
  const keepProfile = String(env.MCLOUD_LOGIN_PROFILE || "").trim() !== "fresh"
  await waitForWindowClosed(profile, fetchImpl)
  const existingEndpoint = await liveEndpointWithRetries(profile, fetchImpl)
  if (!existingEndpoint) {
    try {
      fileSystem.rmSync(path.join(profile, "DevToolsActivePort"), { force: true })
    } catch {}
  }
  let spawnFunction
  try {
    spawnFunction = spawnImpl || (await getSpawnFunction())
  } catch {
    if (!keepProfile) fileSystem.rmSync(profile, { recursive: true, force: true })
    throw new Error("当前运行环境不提供子进程能力，无法启动登录窗口。请检查系统设置后重试")
  }
  let browserProcess = null
  if (!existingEndpoint) {
    try {
      browserProcess = spawnFunction(browserExecutable, launchArgs({ port: 0, profile, url, proxyServer: resolvedProxyServer }), {
        stdio: "ignore",
        windowsHide: false,
        env: launchEnvironment(env, readDesktopSessionEnvironment()),
      })
    } catch (spawnError) {
      if (!keepProfile) fileSystem.rmSync(profile, { recursive: true, force: true })
      throw spawnError
    }
  }
  let browserExited = false
  let launcherExited = false
  let browserLevelClient = null
  browserProcess?.on("exit", () => {
    launcherExited = true
  })
  browserProcess?.on("error", () => {
    launcherExited = true
  })

  const removeFreshProfileOnce = () => {
    try {
      fileSystem.rmSync(profile, { recursive: true, force: true })
      return true
    } catch {
      return false
    }
  }

  const cleanupFreshProfile = async () => {
    if (keepProfile) return
    const cleanupDeadline = Date.now() + 8000
    while (!browserExited && !launcherExited && Date.now() < cleanupDeadline) await sleep(200)
    if (removeFreshProfileOnce()) return
    const retryDeadline = Date.now() + 8000
    while (!browserExited && Date.now() < retryDeadline) await sleep(200)
    await sleep(500)
    removeFreshProfileOnce()
  }

  const stopWindow = () => {
    if (browserLevelClient || (browserProcess && !launcherExited)) markWindowClosing(profile)
    if (browserLevelClient) {
      const closingClient = browserLevelClient
      Promise.resolve(closingClient.call("Browser.close", {}))
        .catch(() => {})
        .then(() => {
          try {
            closingClient.close()
          } catch {}
        })
    }
    if (browserProcess && !launcherExited) {
      try {
        if (process.platform === "win32" && browserProcess.pid) {
          const killProcess = spawnFunction("taskkill", ["/PID", String(browserProcess.pid), "/T", "/F"], { stdio: "ignore" })
          killProcess.on("error", () => {
            try {
              browserProcess.kill("SIGKILL")
            } catch {}
          })
        } else {
          browserProcess.kill("SIGKILL")
        }
      } catch {}
    }
    cleanupFreshProfile().catch(() => {})
  }

  let debugPort
  try {
    const debuggerEndpoint = existingEndpoint || (await readDevToolsEndpoint(profile, () => launcherExited))
    debugPort = debuggerEndpoint.debugPort
    browserLevelClient = await connectImpl(`ws://127.0.0.1:${debugPort}${debuggerEndpoint.websocketPath}`)
    browserLevelClient.onClose?.(() => {
      browserExited = true
      closingWindowGates.delete(profile)
    })
  } catch (startupError) {
    stopWindow()
    throw startupError
  }

  if (existingEndpoint) {
    const reusedTargets = await listPageTargets(debugPort, fetchImpl).catch(() => [])
    const hasLoginPageTarget = (reusedTargets || []).some((targetEntry) => String(targetEntry.url || "").includes("yun.139.com"))
    if (!hasLoginPageTarget) await browserLevelClient.call("Target.createTarget", { url }).catch(() => null)
  }

  const failedHosts = []
  const requestHosts = new Map()
  const recentRequests = []
  let observedCredential = null
  let observedHostIsMcloud = false
  const considerObservedCredential = (candidateCredential, requestHost) => {
    if (!candidateCredential) return
    const hostIsMcloud = isMcloudHost(requestHost)
    if (hostIsMcloud || !observedCredential || !observedHostIsMcloud) {
      observedCredential = candidateCredential
      observedHostIsMcloud = hostIsMcloud
    }
  }
  let pageLevelClient = null
  let attachedTargetId = ""
  const recordPageEvent = (message) => {
    if (message.method === "Network.requestWillBeSent") {
      const requestUrl = message.params.request?.url || ""
      requestHosts.set(message.params.requestId, hostOfUrl(requestUrl))
      if (recentRequests.length >= 200) recentRequests.shift()
      recentRequests.push({ url: requestUrl, method: message.params.request?.method || "" })
      considerObservedCredential(credentialFromRequestHeaders(message.params.request?.headers), hostOfUrl(requestUrl))
      return
    }
    if (message.method === "Network.requestWillBeSentExtraInfo") {
      considerObservedCredential(
        credentialFromRequestHeaders(message.params.headers),
        requestHosts.get(message.params.requestId) || "",
      )
      return
    }
    if (message.method !== "Network.loadingFailed") return
    const failedHost = requestHosts.get(message.params.requestId)
    if (failedHost && !failedHosts.includes(failedHost)) failedHosts.push(failedHost)
  }

  const ensurePageClient = async () => {
    const targetList = await listPageTargets(debugPort, fetchImpl)
    if (pageLevelClient) {
      const attachedTarget = (targetList || []).find((targetEntry) => targetEntry.id === attachedTargetId)
      if (!shouldReplacePageTarget(attachedTarget?.url || "", targetList)) return pageLevelClient
      pageLevelClient.close()
      pageLevelClient = null
      attachedTargetId = ""
    }
    const loginTarget = pickLoginPageTarget(targetList)
    if (!loginTarget?.webSocketDebuggerUrl) return null
    let nextPageClient = null
    try {
      nextPageClient = await connectImpl(loginTarget.webSocketDebuggerUrl, recordPageEvent)
      await nextPageClient.call("Runtime.enable")
      await nextPageClient.call("Network.enable")
      pageLevelClient = nextPageClient
      attachedTargetId = loginTarget.id
      return pageLevelClient
    } catch {
      try {
        nextPageClient?.close()
      } catch {}
      return null
    }
  }

  const dropPageClient = () => {
    try {
      pageLevelClient?.close()
    } catch {}
    pageLevelClient = null
    attachedTargetId = ""
  }

  const evaluateOnPage = async (expression) => {
    const pageClient = await ensurePageClient()
    if (!pageClient) return null
    try {
      const evaluateResult = await pageClient.call("Runtime.evaluate", {
        expression,
        returnByValue: true,
        awaitPromise: true,
      })
      if (evaluateResult?.exceptionDetails) return null
      return evaluateResult?.result?.value ?? null
    } catch {
      pageLevelClient?.close()
      pageLevelClient = null
      return null
    }
  }

  const readPageState = async () => {
    const probePayload = await evaluateOnPage(READ_PAGE_STATE_SCRIPT)
    if (!probePayload) return null
    try {
      return JSON.parse(probePayload)
    } catch {
      return null
    }
  }

  const collectCookieCandidates = async () => {
    try {
      const { cookies } = await browserLevelClient.call("Storage.getCookies", {})
      const matchedCookies = (cookies || []).filter((cookieEntry) => isMcloudHost(String(cookieEntry.domain || "").replace(/^\./, "")))
      const joinedCookieHeader = matchedCookies.map((cookieEntry) => `${cookieEntry.name}=${cookieEntry.value}`).join("; ")
      return credentialCandidatesFromPageProbe({ cookie: joinedCookieHeader })
    } catch {
      return []
    }
  }

  const closedCredentialClient = () => {
    pageLevelClient?.close()
    pageLevelClient = null
    attachedTargetId = ""
  }

  return {
    port: debugPort,
    profile,
    proxyServer: resolvedProxyServer,
    persistentProfile: keepProfile,
    reusedBrowser: Boolean(existingEndpoint),
    stop: stopWindow,

    get exited() {
      return browserExited
    },

    async evaluate(expression) {
      return evaluateOnPage(expression)
    },

    async readPageState() {
      return readPageState()
    },

    async readPanel() {
      return loginPanelFromPageProbe(await readPageState())
    },

    async fillVisibleInput({ maxLength, text }) {
      return evaluateOnPage(fillVisibleInputScript({ maxLength, text }))
    },

    async clickText(labelText) {
      return Number((await evaluateOnPage(clickTextScript(labelText))) || 0)
    },

    async showNotice(noticeText) {
      return evaluateOnPage(noticeScript(noticeText))
    },

    async clickSelector(selectorText) {
      return Number((await evaluateOnPage(clickSelectorScript(selectorText))) || 0)
    },

    async hasSelector(selectorText) {
      return Number((await evaluateOnPage(hasSelectorScript(selectorText))) || 0) > 0
    },

    async failedHosts() {
      return [...failedHosts]
    },

    smsSendRequested() {
      return recentRequests.some((requestEntry) => /\/user\/sms\/getSmsCode|\/sms\/getSmsCode/.test(requestEntry.url))
    },

    observedCredential() {
      return observedCredential
    },

    loginRequested() {
      return recentRequests.some((requestEntry) => /\/user\/login|\/sms\/checkSmsCode|\/user\/sms\/login|\/permission\/.*\/login/.test(requestEntry.url))
    },

    recentRequestUrls() {
      return recentRequests.map((requestEntry) => requestEntry.url)
    },

    closeConnection: closedCredentialClient,

    async waitForCredential({ timeoutMs = 300_000, intervalMs = 1500, verify, onProgress, acceptUnverified = true, signal } = {}) {
      const deadline = Date.now() + timeoutMs
      const rejectedCandidateKeys = new Set()
      const lastVerifyAttemptAt = new Map()
      const verifyCooldownMs = intervalMs * 4
      let lastFailureReason = "还没读到登录态"
      let lastMaskedPhone = ""
      let missedEndpointProbes = 0
      let lastDirectCandidate = null
      let progressRound = 0
      let emptyProbeRounds = 0
      for (;;) {
        if (signal?.aborted) {
          closedCredentialClient()
          return { ok: false, reason: "登录已取消" }
        }
        progressRound += 1
        const pageState = await readPageState()
        if (!pageState) {
          emptyProbeRounds += 1
          if (emptyProbeRounds >= 2) {
            dropPageClient()
            emptyProbeRounds = 0
          }
        } else {
          emptyProbeRounds = 0
        }
        const candidates = allCredentialCandidates(pageState)
        if (observedCredential) {
          const observedCandidate = { ...observedCredential, key: observedCredential.authorization, kind: "observed" }
          const existingIndex = candidates.findIndex((candidateEntry) => candidateEntry.authorization === observedCandidate.authorization)
          if (existingIndex >= 0) candidates.splice(existingIndex, 1)
          candidates.unshift(observedCandidate)
        }
        lastMaskedPhone = maskedPhoneInPageProbe(pageState) || lastMaskedPhone
        if (progressRound % 4 === 1) {
          traceLogin({
            round: progressRound,
            candidates: candidates.length,
            summary: pageProbeSummary(pageState),
            failedHosts: [...new Set(failedHosts)].slice(0, 6),
          })
        }

        if (candidates.length < 4) {
          for (const cookieCandidate of await collectCookieCandidates()) {
            if (!candidates.some((existingCandidate) => existingCandidate.authorization === cookieCandidate.authorization)) {
              candidates.push(cookieCandidate)
            }
          }
        }

        for (const candidateEntry of candidates) {
          if (candidateEntry.kind === "basic" || candidateEntry.kind === "bare-base64") lastDirectCandidate = candidateEntry
          if (typeof verify !== "function") {
            const unverifiedCredential = { ok: true, account: candidateEntry.phone, token: candidateEntry.token }
            unverifiedCredential[AUTHORIZATION_FIELD] = candidateEntry.authorization
            return unverifiedCredential
          }
          if (rejectedCandidateKeys.has(candidateEntry.key)) continue
          const lastAttemptAt = lastVerifyAttemptAt.get(candidateEntry.key) || 0
          if (Date.now() - lastAttemptAt < verifyCooldownMs) continue
          lastVerifyAttemptAt.set(candidateEntry.key, Date.now())
          const verificationResult = await verify(candidateEntry.authorization, signal).catch((verifyError) => ({
            ok: false,
            reason: String(verifyError?.message || verifyError),
            definitive: false,
          }))
          if (verificationResult?.ok) {
            const verifiedCredential = {
              ok: true,
              account: candidateEntry.phone,
              token: candidateEntry.token,
            }
            verifiedCredential[AUTHORIZATION_FIELD] = candidateEntry.authorization
            if (verificationResult.userId) verifiedCredential.userId = verificationResult.userId
            return verifiedCredential
          }
          if (verificationResult?.definitive !== false) rejectedCandidateKeys.add(candidateEntry.key)
          lastFailureReason = verificationResult?.reason || "令牌没通过校验"
          traceLogin({ round: progressRound, rejected: candidateEntry.kind || "paired", reason: lastFailureReason })
        }

        if (typeof onProgress === "function") {
          await onProgress({ round: progressRound, candidateCount: candidates.length, reason: lastFailureReason, pageState })
        }
        if (!browserExited && (launcherExited || !browserProcess)) {
          const endpointStillAlive = await liveEndpointOf(profile, fetchImpl)
          missedEndpointProbes = endpointStillAlive ? 0 : missedEndpointProbes + 1
          if (missedEndpointProbes >= 2) browserExited = true
        }
        if (browserExited) {
          closedCredentialClient()
          return { ok: false, reason: `登录窗口被关闭了，登录没完成（最后一次校验结果：${lastFailureReason}）` }
        }
        if (Date.now() > deadline) {
          const observedFallbackEntry =
            observedCredential && !rejectedCandidateKeys.has(observedCredential.authorization)
              ? { ...observedCredential, key: observedCredential.authorization, kind: "observed" }
              : null
          const directFallbackEntry =
            lastDirectCandidate && !rejectedCandidateKeys.has(lastDirectCandidate.key) ? lastDirectCandidate : null
          const acceptedCredentialEntry = acceptUnverified ? observedFallbackEntry || directFallbackEntry : null
          if (acceptedCredentialEntry) {
            const acceptedCredential = {
              ok: true,
              unverified: true,
              account: acceptedCredentialEntry.phone,
              token: acceptedCredentialEntry.token,
              reason: lastFailureReason,
            }
            acceptedCredential[AUTHORIZATION_FIELD] = acceptedCredentialEntry.authorization
            closedCredentialClient()
            return acceptedCredential
          }
          const captchaHint = failedHosts.length
            ? `；登录页有资源没加载成功：${[...new Set(failedHosts)].slice(0, 4).join(", ")}。验证码用的域名被拦时，滑块或图形码不会显示`
            : ""
          const maskedHint = lastMaskedPhone
            ? `；页面只给出打码手机号 ${lastMaskedPhone}，读不到完整号码，请在登录窗口里用短信或扫码登录`
            : ""
          closedCredentialClient()
          return {
            ok: false,
            reason: `等了 ${Math.round(timeoutMs / 1000)} 秒还没拿到可用令牌（最后一次校验结果：${lastFailureReason}）${maskedHint}${captchaHint}`,
          }
        }
        await sleep(intervalMs)
      }
    },
  }
}
