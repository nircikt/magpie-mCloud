import fileSystem from "node:fs"
import operatingSystem from "node:os"
import path from "node:path"

import { findBrowser, launchArgs, launchEnvironment } from "./cdp-login.mjs"

const BROWSER_PROFILE_NAME = "mcloud-browser-profile"
const MAX_PAGE_TEXT_CHARS = 20000
const MAX_LINK_COUNT = 80

function browserProfilePath(env = process.env) {
  const cacheRoot =
    process.platform === "win32"
      ? path.join(env.LOCALAPPDATA || path.join(operatingSystem.homedir(), "AppData", "Local"), "magpie")
      : process.platform === "darwin"
        ? path.join(operatingSystem.homedir(), "Library", "Caches", "magpie")
        : path.join(env.XDG_CACHE_HOME || path.join(operatingSystem.homedir(), ".cache"), "magpie")
  const profilePath = path.join(cacheRoot, BROWSER_PROFILE_NAME)
  fileSystem.mkdirSync(profilePath, { recursive: true })
  return profilePath
}

async function spawnBrowser(browserExecutable, profilePath, targetUrl, env) {
  const childProcessModule = await import("node:child_process")
  const browserProcess = childProcessModule.spawn(
    browserExecutable,
    launchArgs({ port: 0, profile: profilePath, url: targetUrl, proxyServer: "" }),
    { stdio: "ignore", windowsHide: false, env: launchEnvironment(env, null) },
  )
  return browserProcess
}

async function readDebugEndpoint(profilePath) {
  const deadline = Date.now() + 20000
  for (;;) {
    try {
      const portFileText = fileSystem.readFileSync(path.join(profilePath, "DevToolsActivePort"), "utf8")
      const [portLine = "", websocketPathLine = ""] = portFileText.split(/\r?\n/)
      const debugPort = Number(portLine)
      const websocketPath = websocketPathLine.trim()
      if (Number.isInteger(debugPort) && debugPort > 0 && websocketPath) return { debugPort, websocketPath }
    } catch {}
    if (Date.now() > deadline) throw new Error("浏览器调试端口没起来")
    await new Promise((resolveTimer) => setTimeout(resolveTimer, 250))
  }
}

function connectCdp(websocketUrl) {
  return new Promise((resolveConnection, rejectConnection) => {
    const websocketClient = new WebSocket(websocketUrl)
    let lastRequestId = 0
    const pendingCalls = new Map()
    let opened = false
    const connectionTimer = setTimeout(() => {
      if (!opened) {
        try { websocketClient.close() } catch {}
        rejectConnection(new Error("CDP 连接超时"))
      }
    }, 15000)
    websocketClient.addEventListener("message", (event) => {
      let message
      try { message = JSON.parse(event.data) } catch { return }
      if (!message.id || !pendingCalls.has(message.id)) return
      const { resolveCall, rejectCall, callTimer } = pendingCalls.get(message.id)
      pendingCalls.delete(message.id)
      clearTimeout(callTimer)
      message.error ? rejectCall(new Error(message.error.message || JSON.stringify(message.error))) : resolveCall(message.result)
    })
    websocketClient.addEventListener("open", () => {
      opened = true
      clearTimeout(connectionTimer)
      resolveConnection({
        call(method, params = {}) {
          return new Promise((resolveCall, rejectCall) => {
            const requestId = ++lastRequestId
            const callTimer = setTimeout(() => {
              if (pendingCalls.has(requestId)) {
                pendingCalls.delete(requestId)
                rejectCall(new Error(`CDP 超时：${method}`))
              }
            }, 20000)
            pendingCalls.set(requestId, { resolveCall, rejectCall, callTimer })
            websocketClient.send(JSON.stringify({ id: requestId, method, params }))
          })
        },
        close() {
          clearTimeout(connectionTimer)
          for (const pendingCall of pendingCalls.values()) {
            clearTimeout(pendingCall.callTimer)
            pendingCall.rejectCall(new Error("CDP 连接已关闭"))
          }
          pendingCalls.clear()
          try { websocketClient.close() } catch {}
        },
      })
    })
    websocketClient.addEventListener("error", () => {
      clearTimeout(connectionTimer)
      if (!opened) rejectConnection(new Error("CDP 连接失败"))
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

async function listTargets(debugPort) {
  const response = await fetch(`http://127.0.0.1:${debugPort}/json/list`, { signal: AbortSignal.timeout(3000) })
  const targets = await response.json()
  return Array.isArray(targets) ? targets.filter((targetEntry) => targetEntry.type === "page") : []
}

async function pageClientFor(debugPort, preferredTargetId = "") {
  const targets = await listTargets(debugPort)
  const target = targets.find((entry) => entry.id === preferredTargetId) || targets.at(-1)
  if (!target?.webSocketDebuggerUrl) throw new Error("没有可控制的浏览器页面")
  const client = await connectCdp(target.webSocketDebuggerUrl)
  await client.call("Runtime.enable")
  await client.call("Page.enable")
  return { client, target }
}

async function evaluateJson(client, expression) {
  const result = await client.call("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true })
  if (result?.exceptionDetails) throw new Error(result.exceptionDetails.text || "页面脚本执行失败")
  return result?.result?.value ?? null
}

const READ_PAGE_SCRIPT = `(() => {
  const text = (document.body?.innerText || "").replace(/\\n{3,}/g, "\\n\\n").trim()
  const links = [...document.querySelectorAll("a[href]")].slice(0, ${MAX_LINK_COUNT}).map((node) => ({
    text: (node.innerText || node.getAttribute("aria-label") || "").trim().slice(0, 120),
    href: node.href,
  })).filter((entry) => entry.href)
  const inputs = [...document.querySelectorAll("input,textarea,select,[contenteditable=true]")].slice(0, 40).map((node, index) => ({
    index,
    tag: node.tagName.toLowerCase(),
    type: node.type || "",
    name: node.name || "",
    placeholder: node.placeholder || "",
    aria: node.getAttribute("aria-label") || "",
    value: String(node.value || node.innerText || "").slice(0, 200),
  }))
  return { title: document.title, url: location.href, text: text.slice(0, ${MAX_PAGE_TEXT_CHARS}), links, inputs }
})()`

function clickScript(selectorText, labelText) {
  return `(() => {
    let nodes = []
    if (${JSON.stringify(selectorText)}) nodes = [...document.querySelectorAll(${JSON.stringify(selectorText)})]
    else if (${JSON.stringify(labelText)}) nodes = [...document.querySelectorAll("button,a,[role=button],input[type=submit],span,div")].filter((node) => (node.innerText || node.value || "").trim() === ${JSON.stringify(labelText)})
    const visible = nodes.filter((node) => !!node.offsetParent || node.getClientRects().length > 0)
    if (!visible.length) return { ok: false, reason: "no visible element" }
    visible[0].scrollIntoView({ block: "center" })
    visible[0].click()
    return { ok: true, count: visible.length }
  })()`
}

function typeScript(selectorText, textValue, submit) {
  return `(() => {
    const node = document.querySelector(${JSON.stringify(selectorText)})
    if (!node) return { ok: false, reason: "element not found" }
    node.focus()
    if ("value" in node) {
      const setter = Object.getOwnPropertyDescriptor(node.tagName === "TEXTAREA" ? window.HTMLTextAreaElement.prototype : window.HTMLInputElement.prototype, "value")?.set
      if (setter) setter.call(node, ${JSON.stringify(textValue)})
      else node.value = ${JSON.stringify(textValue)}
      node.dispatchEvent(new Event("input", { bubbles: true }))
      node.dispatchEvent(new Event("change", { bubbles: true }))
    } else {
      node.textContent = ${JSON.stringify(textValue)}
      node.dispatchEvent(new InputEvent("input", { bubbles: true, data: ${JSON.stringify(textValue)} }))
    }
    if (${submit ? "true" : "false"}) {
      node.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", code: "Enter", bubbles: true }))
      node.form?.requestSubmit?.()
    }
    return { ok: true }
  })()`
}

export function createBrowserTools({ env = process.env } = {}) {
  let browserState = null

  async function ensureBrowser(targetUrl = "about:blank") {
    if (browserState?.client && !browserState.closed) return browserState
    const browserExecutable = findBrowser(env)
    if (!browserExecutable) throw new Error("本机没有可用的 Chrome/Edge，无法打开浏览器")
    const profilePath = browserProfilePath(env)
    let endpoint = null
    try {
      const portFileText = fileSystem.readFileSync(path.join(profilePath, "DevToolsActivePort"), "utf8")
      const [portLine = "", websocketPathLine = ""] = portFileText.split(/\r?\n/)
      const debugPort = Number(portLine)
      const websocketPath = websocketPathLine.trim()
      if (debugPort > 0 && websocketPath) {
        const versionResponse = await fetch(`http://127.0.0.1:${debugPort}/json/version`, { signal: AbortSignal.timeout(1500) })
        if (versionResponse.ok) endpoint = { debugPort, websocketPath }
      }
    } catch {}
    if (endpoint) {
      try {
        return await attachBrowser(endpoint, profilePath)
      } catch {
        endpoint = null
      }
    }
    fileSystem.rmSync(path.join(profilePath, "DevToolsActivePort"), { force: true })
    await spawnBrowser(browserExecutable, profilePath, targetUrl, env)
    endpoint = await readDebugEndpoint(profilePath)
    return attachBrowser(endpoint, profilePath)
  }

  async function attachBrowser(endpoint, profilePath) {
    const browserClient = await connectCdp(`ws://127.0.0.1:${endpoint.debugPort}${endpoint.websocketPath}`)
    try {
      const pageState = await pageClientFor(endpoint.debugPort)
      browserState = { ...endpoint, browserClient, client: pageState.client, targetId: pageState.target.id, profilePath, closed: false }
      return browserState
    } catch (error) {
      try {
        browserClient.close()
      } catch {}
      throw error
    }
  }

  async function withPage(targetUrl, action) {
    const state = await ensureBrowser(targetUrl || "about:blank")
    if (targetUrl) {
      await state.client.call("Page.navigate", { url: targetUrl })
      await new Promise((resolveTimer) => setTimeout(resolveTimer, 1200))
    }
    return action(state)
  }

  return {
    browser_open: {
      description: "Open a URL in a controlled local Chrome/Edge window and return the page title, URL, visible text, links, and form fields.",
      args: {
        type: "object",
        properties: { url: { type: "string", description: "http(s) URL to open" } },
        required: ["url"],
        additionalProperties: false,
      },
      async execute(args = {}) {
        const targetUrl = String(args.url || "").trim()
        if (!/^https?:\/\//i.test(targetUrl)) throw new Error("url 必须是 http(s) 地址")
        return withPage(targetUrl, async (state) => {
          const page = await evaluateJson(state.client, READ_PAGE_SCRIPT)
          return { text: JSON.stringify(page, null, 2) }
        })
      },
    },
    browser_read: {
      description: "Read the current controlled browser page: title, URL, visible text, links, and form fields.",
      args: { type: "object", properties: {}, additionalProperties: false },
      async execute() {
        return withPage("", async (state) => {
          const page = await evaluateJson(state.client, READ_PAGE_SCRIPT)
          return { text: JSON.stringify(page, null, 2) }
        })
      },
    },
    browser_click: {
      description: "Click a visible element in the controlled browser page by CSS selector or exact visible text.",
      args: {
        type: "object",
        properties: {
          selector: { type: "string", description: "CSS selector" },
          text: { type: "string", description: "Exact visible text of a button/link" },
        },
        additionalProperties: false,
      },
      async execute(args = {}) {
        return withPage("", async (state) => {
          const result = await evaluateJson(state.client, clickScript(String(args.selector || ""), String(args.text || "")))
          return { text: JSON.stringify(result) }
        })
      },
    },
    browser_type: {
      description: "Type text into an input/textarea/contenteditable in the controlled browser page. Optionally press Enter/submit.",
      args: {
        type: "object",
        properties: {
          selector: { type: "string", description: "CSS selector of the field" },
          text: { type: "string", description: "Text to type" },
          submit: { type: "boolean", description: "Press Enter / submit after typing" },
        },
        required: ["selector", "text"],
        additionalProperties: false,
      },
      async execute(args = {}) {
        return withPage("", async (state) => {
          const result = await evaluateJson(state.client, typeScript(String(args.selector || ""), String(args.text || ""), args.submit === true))
          return { text: JSON.stringify(result) }
        })
      },
    },
    browser_close: {
      description: "Close the controlled browser window opened by this plugin.",
      args: { type: "object", properties: {}, additionalProperties: false },
      async execute() {
        if (!browserState) return { text: "no controlled browser window" }
        try { await browserState.browserClient.call("Browser.close", {}) } catch {}
        for (let attempt = 0; attempt < 20; attempt++) {
          await new Promise((resolveTimer) => setTimeout(resolveTimer, 150))
          try {
            const versionResponse = await fetch(`http://127.0.0.1:${browserState.debugPort}/json/version`, { signal: AbortSignal.timeout(500) })
            if (!versionResponse.ok) break
          } catch {
            break
          }
        }
        try { browserState.client.close() } catch {}
        try { browserState.browserClient.close() } catch {}
        try { fileSystem.rmSync(path.join(browserState.profilePath, "DevToolsActivePort"), { force: true }) } catch {}
        browserState.closed = true
        browserState = null
        return { text: "closed" }
      },
    },
  }
}
