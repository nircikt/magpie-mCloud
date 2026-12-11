import assert from "node:assert/strict"
import test from "node:test"

import { createQrLoginMethod, qrInstructionsText, qrNoticeText } from "../src/qr-login.mjs"

const PHONE = "13800138000"
const BASIC_TOKEN = `Basic ${Buffer.from(`mobile:${PHONE}:${"q".repeat(32)}`, "utf8").toString("base64")}`

function createFakeWindow({ panels = [], captured = null } = {}) {
  const calls = { clicks: [], notices: [], stops: 0, waits: 0 }
  const panelQueue = [...panels]
  return {
    calls,
    fakeWindow: {
      async readPanel() {
        return panelQueue.length ? panelQueue.shift() : { phoneInputs: 1, codeInputs: 1, loginButton: 1 }
      },
      async clickSelector(selectorText) {
        calls.clicks.push(selectorText)
        return 1
      },
      async showNotice(noticeText) {
        calls.notices.push(noticeText)
        return "notice-shown"
      },
      async waitForCredential({ timeoutMs, verify, signal }) {
        calls.waits += 1
        calls.timeoutMs = timeoutMs
        calls.verify = verify
        calls.signal = signal
        if (signal?.aborted) return { ok: false, reason: "登录已取消" }
        return captured || { ok: false, reason: "还没拿到令牌" }
      },
      stop() {
        calls.stops += 1
      },
    },
  }
}

test("扫码文案：说明这条登录路不需要滑块与短信", () => {
  assert.match(qrInstructionsText(), /扫码/)
  assert.match(qrInstructionsText(), /没有滑块/)
  assert.match(qrNoticeText(), /不需要滑块/)
})

test("扫码登录：开窗口 → 切到二维码 → 等扫码 → 成功记录用 key", async () => {
  const { fakeWindow, calls } = createFakeWindow({
    captured: { ok: true, account: PHONE, authorization: BASIC_TOKEN, userId: "user-7" },
  })
  const method = createQrLoginMethod({
    openWindow: async () => fakeWindow,
    findBrowserExecutable: () => "chrome",
    verifyCredential: async () => ({ ok: true, userId: "user-7" }),
  })

  const started = await method.authorize()
  assert.equal(started.opened, true)
  assert.match(started.instructions, /扫码/)
  const successRecord = await started.callback()
  assert.deepEqual(calls.clicks, ["div.qr-show.computer-view"], "必须点二维码入口")
  assert.equal(calls.notices.length, 1, "窗口里要贴提示")
  assert.equal(calls.waits, 1)
  assert.equal(successRecord.type, "success")
  assert.equal(successRecord.key, BASIC_TOKEN)
  assert.equal(successRecord.accountId, "138****8000")
  assert.equal(successRecord.uid, "user-7")
  assert.equal(successRecord.access, undefined)
  assert.equal(calls.stops, 1, "取完令牌要关窗口")
})

test("扫码登录：登录页没出面板 → 明确报错并关窗口", async () => {
  const { fakeWindow, calls } = createFakeWindow({ captured: { ok: false } })
  fakeWindow.readPanel = async () => null
  const method = createQrLoginMethod({
    openWindow: async () => fakeWindow,
    findBrowserExecutable: () => "chrome",
    wait: async () => {},
    panelReadyTimeoutMs: 40,
  })
  const started = await method.authorize()
  const failureRecord = await started.callback()
  assert.equal(failureRecord.type, "failed")
  assert.match(failureRecord.error, /登录面板/)
  assert.equal(calls.stops, 1)
})

test("扫码登录：没浏览器 → 直接说明，不开窗口", async () => {
  let opened = 0
  const method = createQrLoginMethod({
    openWindow: async () => {
      opened += 1
      return createFakeWindow().fakeWindow
    },
    findBrowserExecutable: () => "",
  })
  const started = await method.authorize()
  assert.match(started.instructions, /Chrome\/Edge/)
  const failureRecord = await started.callback()
  assert.equal(failureRecord.type, "failed")
  assert.equal(opened, 0, "没浏览器就别开窗口")
})

test("扫码登录：令牌没通过校验 → 报错里带上原因", async () => {
  const { fakeWindow } = createFakeWindow({ captured: { ok: false, reason: "令牌没通过校验：05050006 暂无权限" } })
  const method = createQrLoginMethod({ openWindow: async () => fakeWindow, findBrowserExecutable: () => "chrome" })
  const started = await method.authorize()
  const failureRecord = await started.callback()
  assert.equal(failureRecord.type, "failed")
  assert.match(failureRecord.error, /暂无权限/)
})

test("扫码登录：authorize 秒回不开窗，openWindow 只在 callback 里发生", async () => {
  let openCount = 0
  const { fakeWindow, calls } = createFakeWindow({
    captured: { ok: true, account: PHONE, authorization: BASIC_TOKEN, userId: "user-7" },
  })
  const method = createQrLoginMethod({
    openWindow: async () => {
      openCount += 1
      return fakeWindow
    },
    findBrowserExecutable: () => "chrome",
  })
  const started = await method.authorize()
  assert.equal(openCount, 0, "authorize 阶段不许开窗口")
  assert.equal(started.url, "")
  assert.equal(started.opened, true)
  assert.equal(started.method, "auto")
  assert.equal(typeof started.callback, "function")
  assert.match(started.instructions, /继续/, "文案要说明点继续后才开窗")
  assert.match(started.instructions, /专用登录窗口/)
  const successRecord = await started.callback()
  assert.equal(openCount, 1, "点继续后才开窗口")
  assert.equal(successRecord.type, "success")
  assert.equal(calls.stops, 1)
})

test("扫码登录：开窗失败在 callback 里报 failed，authorize 不抛", async () => {
  const method = createQrLoginMethod({
    openWindow: async () => {
      throw new Error("调试端口没起来")
    },
    findBrowserExecutable: () => "chrome",
  })
  const started = await method.authorize()
  assert.equal(started.opened, true)
  const failureRecord = await started.callback()
  assert.equal(failureRecord.type, "failed")
  assert.match(failureRecord.error, /登录窗口没打开/)
  assert.match(failureRecord.error, /调试端口没起来/)
})

test("扫码登录：MCLOUD_DISABLE_CDP=1 → authorize 直接拦下，0 次开窗", async () => {
  const savedDisableFlag = process.env.MCLOUD_DISABLE_CDP
  process.env.MCLOUD_DISABLE_CDP = "1"
  let openCount = 0
  try {
    const method = createQrLoginMethod({
      openWindow: async () => {
        openCount += 1
        return createFakeWindow().fakeWindow
      },
      findBrowserExecutable: () => "chrome",
    })
    const started = await method.authorize()
    assert.match(started.instructions, /MCLOUD_DISABLE_CDP/)
    const failureRecord = await started.callback()
    assert.equal(failureRecord.type, "failed")
    assert.match(failureRecord.error, /MCLOUD_DISABLE_CDP/)
    assert.equal(openCount, 0)
  } finally {
    if (savedDisableFlag === undefined) delete process.env.MCLOUD_DISABLE_CDP
    else process.env.MCLOUD_DISABLE_CDP = savedDisableFlag
  }
})

test("扫码登录：宿主传 signal → 透传给 waitForCredential，取消后报登录已取消并关窗", async () => {
  const { fakeWindow, calls } = createFakeWindow()
  const method = createQrLoginMethod({ openWindow: async () => fakeWindow, findBrowserExecutable: () => "chrome" })
  const started = await method.authorize()
  const abortController = new AbortController()
  abortController.abort()
  const failureRecord = await started.callback({ signal: abortController.signal })
  assert.equal(calls.signal, abortController.signal, "signal 必须透传")
  assert.equal(failureRecord.type, "failed")
  assert.match(failureRecord.error, /登录已取消/)
  assert.equal(calls.stops, 1, "取消也要关窗口")
})

test("扫码登录：不传 signal 时保持原行为", async () => {
  const { fakeWindow, calls } = createFakeWindow({
    captured: { ok: true, account: PHONE, authorization: BASIC_TOKEN },
  })
  const method = createQrLoginMethod({ openWindow: async () => fakeWindow, findBrowserExecutable: () => "chrome" })
  const started = await method.authorize()
  const successRecord = await started.callback()
  assert.equal(calls.signal, undefined)
  assert.equal(successRecord.type, "success")
})
