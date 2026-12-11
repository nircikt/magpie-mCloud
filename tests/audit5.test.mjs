import assert from "node:assert/strict"
import test, { after } from "node:test"

import { basicToken, frame, startFakeUpstream } from "./helpers/fake-upstream.mjs"

const TOKEN = basicToken({ phone: "13800138000", secret: "chat00001" })
const EXPIRED_TOKEN = basicToken({ phone: "13800138000", secret: "chat00001", expiresAt: "2020-01-01T00:00:00Z" })

const fakeUpstream = await startFakeUpstream()
after(() => fakeUpstream.close())
process.env.MCLOUD_AI_BASE = fakeUpstream.url
process.env.MCLOUD_USER_BASE = fakeUpstream.url
process.env.MCLOUD_BENEFIT_BASE = fakeUpstream.url

const { LingxiPlugin } = await import("../index.mjs")
const { runTurn, errorFromResponse } = await import("../src/chat.mjs")
const { prefixSummary } = await import("../src/summary.mjs")
const { uploadToCloud, remoteUrlToBuffer, dataUrlToBuffer, uploadName } = await import("../src/upload.mjs")
const { readTokenBenefit } = await import("../src/usage.mjs")
const { validateArguments, createMarkerSplitter } = await import("../src/tools.mjs")
const { beginSameModelTurn, endSameModelTurn, runAccountExclusive } = await import("../src/account.mjs")
const { PHONE_PATTERN, TOKEN_PATTERN } = await import("../src/page-probe.mjs")
const { maskPhone } = await import("../src/credential.mjs")
const { errorResponse } = await import("../src/errors.mjs")

const realFetch = globalThis.fetch
const chatBody = JSON.stringify({ model: "huoshan_deepseek_v4_1_flash", stream: false, messages: [{ role: "user", content: "你好" }] })

function networkFailure() {
  const networkError = new Error("fetch failed")
  networkError.code = "ECONNRESET"
  throw networkError
}

function sseResponse(chunkTexts) {
  const encoder = new TextEncoder()
  const body = new ReadableStream({
    start(controller) {
      for (const chunkText of chunkTexts) controller.enqueue(encoder.encode(chunkText))
      controller.close()
    },
  })
  return new Response(body, { status: 200, headers: { "content-type": "text/event-stream; charset=utf-8" } })
}

test("回归 F1：外层 signal 监听器在早退路径全部摘除，零泄漏", async () => {
  let addedCount = 0
  let removedCount = 0
  const recordingSignal = {
    aborted: false,
    addEventListener: () => { addedCount += 1 },
    removeEventListener: () => { removedCount += 1 },
  }
  const hooks = await LingxiPlugin({}, { fetch: async () => networkFailure() })
  const loader = await hooks.auth.loader(async () => ({ type: "api", key: TOKEN }))
  for (let requestIndex = 0; requestIndex < 5; requestIndex++) {
    const responseObject = await loader.fetch(`${loader.baseURL}/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: chatBody,
      signal: recordingSignal,
    })
    assert.equal(responseObject.status, 503)
  }
  assert.equal(addedCount, 5)
  assert.equal(removedCount, 5, "每个请求都要摘掉外层 abort 监听")
})

test("回归 F2：网络抖动 + 本地时间戳过期 �� usage 仍 kept，不毒化负缓存", async () => {
  let upstreamHits = 0
  const hooks = await LingxiPlugin({}, { fetch: async () => { upstreamHits += 1; return networkFailure() } })
  const getAuth = async () => ({ type: "api", key: EXPIRED_TOKEN })
  const firstUsage = await hooks.auth.usage(getAuth)
  const secondUsage = await hooks.auth.usage(getAuth)
  assert.equal(firstUsage.signIn, "kept", "网络失败不是鉴权拒绝，不能标 expired")
  assert.equal(secondUsage.signIn, "kept")
  assert.ok(upstreamHits >= 2, "第二次仍应尝试上游，而不是吃 10 分钟负缓存")
})

test("回归 F2：网络抖动时 loader 回 503 而不是 401 打死账号", async () => {
  const hooks = await LingxiPlugin({}, { fetch: async () => networkFailure() })
  const loader = await hooks.auth.loader(async () => ({ type: "api", key: EXPIRED_TOKEN }))
  const responseObject = await loader.fetch(`${loader.baseURL}/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: chatBody,
  })
  assert.equal(responseObject.status, 503)
  const errorBody = await responseObject.json()
  assert.notEqual(errorBody.error.code, "session_expired")
})

test("回归 F2：真鉴权拒绝（406）仍判过期并负缓存", async () => {
  const hooks = await LingxiPlugin({}, {
    fetch: async () => new Response(JSON.stringify({ success: false, code: "01000002", message: "鉴权失败" }), {
      status: 406,
      headers: { "content-type": "application/json" },
    }),
  })
  const getAuth = async () => ({ type: "api", key: EXPIRED_TOKEN })
  const firstUsage = await hooks.auth.usage(getAuth)
  const secondUsage = await hooks.auth.usage(getAuth)
  assert.equal(firstUsage.signIn, "expired")
  assert.equal(secondUsage.signIn, "expired", "确认死令牌后负缓存生效，仍判过期")
})

test("回归 A2：PUT 错误体挂起 → 超时 504，可取消，不再永久挂死", async () => {
  const savedTimeout = process.env.MCLOUD_UPLOAD_TIMEOUT_MS
  process.env.MCLOUD_UPLOAD_TIMEOUT_MS = "150"
  try {
    const fetchImpl = async (url, init) => {
      if (String(url).includes("/hcy/file/create")) {
        return new Response(JSON.stringify({ success: true, data: { uploadId: "up-1", partInfos: [{ partNumber: 1, uploadUrl: "http://127.0.0.1:1/put/x" }] } }), { status: 200, headers: { "content-type": "application/json" } })
      }
      if (init?.method === "PUT") {
        const putSignal = init.signal
        const stalledBody = new ReadableStream({
          start(controller) {
            const onAbort = () => { try { controller.error(new Error("put aborted")) } catch {} }
            if (putSignal?.aborted) onAbort()
            else putSignal?.addEventListener("abort", onAbort, { once: true })
          },
        })
        return new Response(stalledBody, { status: 500, headers: { "content-type": "text/plain" } })
      }
      return new Response(JSON.stringify({ success: true, data: {} }), { status: 200, headers: { "content-type": "application/json" } })
    }
    await assert.rejects(
      () => uploadToCloud({ authorization: TOKEN, buffer: Buffer.from("abc"), name: "a.png", mime: "image/png", fetchImpl }),
      (caughtError) => caughtError.status === 504,
    )
  } finally {
    if (savedTimeout === undefined) delete process.env.MCLOUD_UPLOAD_TIMEOUT_MS
    else process.env.MCLOUD_UPLOAD_TIMEOUT_MS = savedTimeout
  }
})

test("回归 B1：摘要调用只收到心跳帧 → 空闲看门狗触发，不会无限挂起", async () => {
  const savedIdle = process.env.MCLOUD_BODY_IDLE_MS
  process.env.MCLOUD_BODY_IDLE_MS = "150"
  try {
    const encoder = new TextEncoder()
    let heartbeatTimer
    const heartbeatBody = new ReadableStream({
      start(controller) {
        heartbeatTimer = setInterval(() => {
          try { controller.enqueue(encoder.encode("data: {}\n\n")) } catch {}
        }, 30)
      },
      cancel() { clearInterval(heartbeatTimer) },
    })
    const fetchImpl = async () => new Response(heartbeatBody, { status: 200, headers: { "content-type": "text/event-stream" } })
    const startedAt = Date.now()
    const summary = await prefixSummary({ authorization: TOKEN, userId: "u1", prefixText: "一段需要摘要的前文", fetchImpl })
    clearInterval(heartbeatTimer)
    assert.equal(summary, "")
    assert.ok(Date.now() - startedAt < 3000, "心跳帧不该续期，应在空闲上限内返回")
  } finally {
    if (savedIdle === undefined) delete process.env.MCLOUD_BODY_IDLE_MS
    else process.env.MCLOUD_BODY_IDLE_MS = savedIdle
  }
})

test("回归 F9：同前缀并发摘要只打一次上游（in-flight 去重）", async () => {
  let chatCalls = 0
  let releaseResponse
  const responseGate = new Promise((resolve) => { releaseResponse = resolve })
  const fetchImpl = async () => {
    chatCalls += 1
    await responseGate
    return sseResponse([frame("要点", { finishReason: "stop" })])
  }
  const firstSummary = prefixSummary({ authorization: TOKEN, userId: "u1", prefixText: "并发前缀唯一内容", fetchImpl })
  const secondSummary = prefixSummary({ authorization: TOKEN, userId: "u1", prefixText: "并发前缀唯一内容", fetchImpl })
  releaseResponse()
  const [firstResult, secondResult] = await Promise.all([firstSummary, secondSummary])
  assert.equal(chatCalls, 1, "并发同前缀只应有一次上游摘要调用")
  assert.equal(firstResult, secondResult)
})

test("回归 B6：摘要期间取消 → 重抛 AbortError，不写 30 秒失败负缓存", async () => {
  const abortController = new AbortController()
  const fetchImpl = async () => {
    abortController.abort()
    const abortedError = new Error("aborted")
    abortedError.name = "AbortError"
    throw abortedError
  }
  await assert.rejects(
    () => prefixSummary({ authorization: TOKEN, userId: "u1", prefixText: "取消前缀唯一", signal: abortController.signal, fetchImpl }),
    (caughtError) => caughtError.name === "AbortError",
  )
  let secondCalls = 0
  const secondFetch = async () => { secondCalls += 1; return sseResponse([frame("恢复", { finishReason: "stop" })]) }
  const recovered = await prefixSummary({ authorization: TOKEN, userId: "u1", prefixText: "取消前缀唯一", fetchImpl: secondFetch })
  assert.equal(secondCalls, 1, "取消不该污染失败缓存，下一次应重新请求")
  assert.equal(recovered, "恢复")
})

test("回归 B3：切模型任务必须等在飞的同模型轮结束（读写闸）", async () => {
  const authorization = "Basic gate-test-token"
  let switchTaskRan = false
  beginSameModelTurn(authorization)
  const exclusiveTask = runAccountExclusive(authorization, async () => { switchTaskRan = true })
  await new Promise((resolve) => setTimeout(resolve, 30))
  assert.equal(switchTaskRan, false, "同模型轮还在飞，切模型不能先跑")
  endSameModelTurn(authorization)
  await exclusiveTask
  assert.equal(switchTaskRan, true)
})

test("回归 B4：单条超 40k 消息 → 只做一次必败调用，不空转三次", async () => {
  let attemptCount = 0
  fakeUpstream.setChatHandler((_requestBody, _requestObject, responseObject) => {
    attemptCount += 1
    responseObject.writeHead(200, { "content-type": "text/event-stream; charset=utf-8" })
    responseObject.write(`data: ${JSON.stringify({ success: false, code: "10030301", message: "文本输入内容已超最大字符限制" })}\n\n`)
    responseObject.end()
  })
  const turnResult = await runTurn({
    authorization: TOKEN,
    userId: "u1",
    messages: [{ role: "user", content: "x".repeat(45000) }],
    fetchImpl: realFetch,
  })
  assert.equal(attemptCount, 1, "裁剪不动的单条超长消息不该重复打上游")
  assert.equal(turnResult.code, "10030301")
})

test("回归 A1：13 位毫秒时间戳不被当手机号；含时间戳的令牌通过字符类", () => {
  assert.equal(PHONE_PATTERN.test("1764536000000"), false)
  assert.equal(PHONE_PATTERN.test("13800138000"), true)
  assert.equal(TOKEN_PATTERN.test("sometoken|1764536000000"), true)
  assert.equal(TOKEN_PATTERN.test("token,with;separators|1764536000000"), true)
  assert.equal(maskPhone("1764536000000"), "")
  assert.equal(maskPhone("+86 138 0013 8000"), "138****8000")
})

test("回归 B7：分包边界保留 <tool_calls 残片，不泄漏进流", () => {
  const splitter = createMarkerSplitter({ enabled: true })
  const deltaText = splitter.push("正文<tool_calls")
  assert.equal(deltaText, "正文", "11 字符的 wrapper 前缀要被保留")
})

test("回归 B8：只有 enum 没有 type 的属性也校验枚举", () => {
  const tools = [{ function: { name: "pick", parameters: { type: "object", properties: { color: { enum: ["red", "blue"] } } } } }]
  assert.equal(validateArguments(JSON.stringify({ color: "green" }), tools, "pick"), "参数 color 只能是 red / blue 之一")
  assert.equal(validateArguments(JSON.stringify({ color: "red" }), tools, "pick"), "")
})

test("回归 B12：上游 429 的 Retry-After 头透传，不再恒回 20", async () => {
  const upstreamResponse = new Response(JSON.stringify({ message: "限流" }), {
    status: 429,
    headers: { "content-type": "application/json", "retry-after": "45" },
  })
  const upstreamError = await errorFromResponse(upstreamResponse)
  assert.equal(upstreamError.retryAfter, "45")
  const mappedResponse = errorResponse(upstreamError)
  assert.equal(mappedResponse.headers.get("retry-after"), "45")
})

test("回归 F10：权益接口没有 RHR135 → 抛错，不拿别项冒充 Token 窗口", async () => {
  const fetchImpl = async () => new Response(JSON.stringify({ success: true, data: { userAvailableBenefitList: [{ benefitNo: "OTHER", benefitValue: 999 }] } }), { status: 200, headers: { "content-type": "application/json" } })
  await assert.rejects(
    () => readTokenBenefit({ authorization: TOKEN, userId: "u1", fetchImpl }),
    /RHR135/,
  )
})

test("回归 B13：外链附件 404 → 400（客户端链接问题），不再恒 502 触发重试", async () => {
  const fetchImpl = async () => new Response("not found", { status: 404, headers: { "content-type": "text/plain" } })
  await assert.rejects(
    () => remoteUrlToBuffer("https://example.com/dead.png", { fetchImpl }),
    (caughtError) => caughtError.status === 400,
  )
})

test("回归 B7/B14：图片上传名带扩展名；空 data URL 解不出 buffer", () => {
  const imageName = uploadName(Buffer.from("image-bytes"), "", "image/png")
  assert.match(imageName, /^ai_[0-9a-f]{12}\.png$/)
  assert.equal(dataUrlToBuffer("data:image/png;base64,"), null)
  assert.equal(dataUrlToBuffer("ftp://example.com/a.png"), null)
})
