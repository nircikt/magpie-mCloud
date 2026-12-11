import assert from "node:assert/strict"
import test, { after } from "node:test"

import { basicToken, startFakeUpstream } from "./helpers/fake-upstream.mjs"

const fakeUpstream = await startFakeUpstream({
  benefit: () => ({ benefitNo: "RHR135", benefitValue: 600000, benefitUsed: 700000 }),
})
after(() => fakeUpstream.close())
process.env.MCLOUD_AI_BASE = fakeUpstream.url
process.env.MCLOUD_USER_BASE = fakeUpstream.url
process.env.MCLOUD_BENEFIT_BASE = fakeUpstream.url
process.env.MCLOUD_PERSONAL_BASE = fakeUpstream.url

const { uploadToCloud, dataUrlToBuffer } = await import("../src/upload.mjs")
const { UpstreamError, postJson, postChat, verifyAuthorization, isDefinitiveAuthRejection } = await import("../src/api.mjs")
const { errorResponse } = await import("../src/errors.mjs")
const { readTokenBenefit } = await import("../src/usage.mjs")
const { frameRenewsIdle, readSse } = await import("../src/protocol.mjs")
const { beginSameModelTurn, endSameModelTurn, runAccountExclusive, accountQueueBusy } = await import("../src/account.mjs")
const { LingxiPlugin } = await import("../index.mjs")
const hooks = await LingxiPlugin({})

test("上传单飞：首调用方取消不毒化合并的第二调用方", async () => {
  const authorization = basicToken({ secret: "audit13SingleFlight" })
  const buffer = Buffer.from("audit13-upload-content")
  const firstCaller = new AbortController()
  const firstPromise = uploadToCloud({ authorization, buffer, name: "a.png", mime: "image/png", signal: firstCaller.signal })
  const secondPromise = uploadToCloud({ authorization, buffer, name: "a.png", mime: "image/png" })
  firstCaller.abort()
  const firstOutcome = await firstPromise.then(() => "resolved", (caughtError) => caughtError.name)
  const secondResult = await secondPromise
  assert.equal(firstOutcome, "AbortError")
  assert.ok(secondResult.fileId, "第二调用方仍要拿到 fileId")
  const createCalls = fakeUpstream.uploads().filter((requestRecord) => requestRecord.path === "/hcy/file/create")
  assert.equal(createCalls.length, 1, "合并上传只发一次 create")
})

test("postJson 头超时对吞 signal 的 fetch 也兜底 504", async () => {
  const originalTimeout = process.env.MCLOUD_HEAD_TIMEOUT_MS
  process.env.MCLOUD_HEAD_TIMEOUT_MS = "80"
  const swallowingFetch = () => new Promise(() => {})
  try {
    await assert.rejects(
      () => postJson("https://fake.invalid/x", { authorization: "Basic x", body: {}, fetchImpl: swallowingFetch }),
      (caughtError) => caughtError.status === 504 && caughtError.code === "upstream_timeout",
    )
  } finally {
    if (originalTimeout === undefined) delete process.env.MCLOUD_HEAD_TIMEOUT_MS
    else process.env.MCLOUD_HEAD_TIMEOUT_MS = originalTimeout
  }
})

test("鉴权判定：只有 401 / 01000002 / 406 带鉴权文案才算确定拒绝", () => {
  assert.equal(isDefinitiveAuthRejection({ status: 401 }), true)
  assert.equal(isDefinitiveAuthRejection({ status: 406, code: "01000002", message: "anything" }), true)
  assert.equal(isDefinitiveAuthRejection({ status: 406, code: "99999999", message: "version unsupported" }), false)
  assert.equal(isDefinitiveAuthRejection({ status: 403 }), false)
  assert.equal(isDefinitiveAuthRejection({ status: 500 }), false)
})

test("verifyAuthorization：非鉴权 406 不判死，鉴权 406 判死", async () => {
  const nonAuthFetch = async () => {
    throw new UpstreamError("version unsupported", { status: 406, code: "99999999" })
  }
  const nonAuthResult = await verifyAuthorization({ authorization: "Basic x", fetchImpl: nonAuthFetch })
  assert.equal(nonAuthResult.ok, false)
  assert.equal(nonAuthResult.definitive, false)
  const authFetch = async () => {
    throw new UpstreamError("auth failed", { status: 406, code: "01000002" })
  }
  const authResult = await verifyAuthorization({ authorization: "Basic x", fetchImpl: authFetch })
  assert.equal(authResult.definitive, true)
})

test("errorResponse：超时归 504，用户取消才归 499", () => {
  const timeoutError = new Error("The operation was aborted due to timeout")
  timeoutError.name = "TimeoutError"
  assert.equal(errorResponse(timeoutError).status, 504)
  const abortError = new Error("This operation was aborted")
  abortError.name = "AbortError"
  assert.equal(errorResponse(abortError).status, 499)
})

test("dataUrlToBuffer：base64 长度 mod4==1 拒绝，合法长度放行", () => {
  assert.throws(
    () => dataUrlToBuffer("data:image/png;base64,QUJDR"),
    (caughtError) => caughtError.status === 400,
  )
  const valid = dataUrlToBuffer("data:image/png;base64," + Buffer.from("tiny").toString("base64"))
  assert.equal(valid.buffer.toString(), "tiny")
})

test("readTokenBenefit：布尔 benefitValue 不当 1，granted 归 0", async () => {
  const booleanBenefitFetch = async () => ({
    ok: true,
    status: 200,
    headers: { get: () => "" },
    text: async () =>
      JSON.stringify({ success: true, data: { userAvailableBenefitList: [{ benefitNo: "RHR135", benefitValue: true, benefitUsed: 5 }] } }),
  })
  const benefit = await readTokenBenefit({ authorization: "Basic x", userId: "u", fetchImpl: booleanBenefitFetch })
  assert.equal(benefit.granted, 0)
})

test("usage 卡片：已用超过授予时百分比钳到 100", async () => {
  const card = await hooks.auth.usage(async () => ({ type: "api", key: basicToken({ secret: "audit13UsageClamp" }) }))
  const tokenWindow = card.windows.find((usageWindow) => usageWindow.name === "Token")
  assert.ok(tokenWindow)
  assert.equal(tokenWindow.used, 100)
  assert.equal(tokenWindow.limit, 600000)
})

test("空 data 心跳不续期：frameRenewsIdle 只认真实内容帧", async () => {
  assert.equal(frameRenewsIdle('{"success":true,"data":{}}'), false)
  assert.equal(frameRenewsIdle('{"success":true,"data":{"flowResult":{"outContent":"x"},"sessionId":"s"}}'), true)
  const encoder = new TextEncoder()
  let heartbeatTimer
  const heartbeatBody = new ReadableStream({
    start(controller) {
      const sendHeartbeat = () => {
        try {
          controller.enqueue(encoder.encode('data: {"success":true,"data":{}}\n\n'))
          heartbeatTimer = setTimeout(sendHeartbeat, 20)
        } catch {}
      }
      sendHeartbeat()
    },
  })
  try {
    await assert.rejects(
      () => readSse(heartbeatBody, () => {}, { idleMs: 60, renewsIdle: frameRenewsIdle }),
      (caughtError) => caughtError.status === 504 && caughtError.code === "upstream_timeout",
    )
  } finally {
    clearTimeout(heartbeatTimer)
  }
})

test("runAccountExclusive：等读者排空时取消也立即响应", async () => {
  const authorization = basicToken({ secret: "audit13DrainCancel" })
  beginSameModelTurn(authorization)
  const caller = new AbortController()
  let taskRan = false
  const queued = runAccountExclusive(authorization, () => {
    taskRan = true
  }, caller.signal)
  const outcome = queued.then(() => "resolved", (caughtError) => caughtError.name)
  await new Promise((resolveGap) => setTimeout(resolveGap, 30))
  caller.abort()
  const result = await Promise.race([outcome, new Promise((resolveLate) => setTimeout(() => resolveLate("still-pending"), 250))])
  assert.equal(result, "AbortError")
  assert.equal(taskRan, false)
  endSameModelTurn(authorization)
  await new Promise((resolveGap) => setTimeout(resolveGap, 20))
  assert.equal(accountQueueBusy(authorization), false)
})

test("postChat 头超时后晚到的响应体被取消", async () => {
  const originalTimeout = process.env.MCLOUD_HEAD_TIMEOUT_MS
  process.env.MCLOUD_HEAD_TIMEOUT_MS = "30"
  let bodyCancelled = false
  const lateBody = new ReadableStream({
    cancel() {
      bodyCancelled = true
    },
  })
  const lateFetch = () =>
    new Promise((resolveLate) =>
      setTimeout(() => resolveLate({ ok: true, status: 200, body: lateBody, headers: { get: () => "" }, text: async () => "" }), 120),
    )
  try {
    await assert.rejects(
      () => postChat({ authorization: "Basic x", userId: "u", dialogue: "hi", fetchImpl: lateFetch }),
      (caughtError) => caughtError.status === 504,
    )
    await new Promise((resolveGap) => setTimeout(resolveGap, 160))
    assert.equal(bodyCancelled, true)
  } finally {
    if (originalTimeout === undefined) delete process.env.MCLOUD_HEAD_TIMEOUT_MS
    else process.env.MCLOUD_HEAD_TIMEOUT_MS = originalTimeout
  }
})