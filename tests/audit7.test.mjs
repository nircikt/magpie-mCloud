import assert from "node:assert/strict"
import test, { after } from "node:test"

import { basicToken, frame, startFakeUpstream, stopFrame } from "./helpers/fake-upstream.mjs"

const TOKEN = basicToken({ phone: "13800138000", secret: "plugin0001" })

const fakeUpstream = await startFakeUpstream()
after(() => {
  fakeUpstream.close()
})
process.env.MCLOUD_AI_BASE = fakeUpstream.url
process.env.MCLOUD_USER_BASE = fakeUpstream.url

const { budgetForModelInputLimit, DEFAULT_BUDGET, HIGHEST_BUDGET } = await import("../src/prompt.mjs")
const { normalizeCredential } = await import("../src/credential.mjs")
const { dataUrlToBuffer, uploadToCloud } = await import("../src/upload.mjs")
const { JWT_PATTERN, TOKEN_PATTERN, credentialCandidatesFromPageProbe } = await import("../src/page-probe.mjs")
const { CODES, errorResponse, jsonError } = await import("../src/errors.mjs")
const { readSse, parseFrame } = await import("../src/protocol.mjs")
const { prefixSummary } = await import("../src/summary.mjs")
const { runTurn } = await import("../src/chat.mjs")
const { registerLoginFlow, releaseLoginFlow, handOffLoginFlow } = await import("../src/login-handoff.mjs")

test("预算跟随模型的 maxInputLength：9000 不再被 40000 打死", () => {
  assert.equal(budgetForModelInputLimit(0), DEFAULT_BUDGET)
  assert.equal(budgetForModelInputLimit(undefined), DEFAULT_BUDGET)
  assert.equal(budgetForModelInputLimit(3000), 2850)
  assert.equal(budgetForModelInputLimit(1000), 2000)
  assert.equal(budgetForModelInputLimit(9000), 8550)
  assert.equal(budgetForModelInputLimit(40000), 38000)
  assert.equal(budgetForModelInputLimit(800000), HIGHEST_BUDGET)
})

test("凭据前缀白名单：mobile 与 pc 通过，其他前缀说清原因", () => {
  assert.equal(normalizeCredential("mobile:13800138000:secret-value").ok, true)
  assert.equal(normalizeCredential("pc:13800138000:secret-value").ok, true)
  const webCredential = normalizeCredential("web:13800138000:secret-value")
  assert.equal(webCredential.ok, false)
  assert.match(webCredential.message, /mobile 或 pc/)
})

test("粘贴时被空格或换行切开的 Basic 令牌仍能认", () => {
  const basicAuthorization = TOKEN
  const payloadStart = basicAuthorization.indexOf(" ") + 1
  const splitAt = payloadStart + 12
  const brokenText = `${basicAuthorization.slice(0, splitAt)} ${basicAuthorization.slice(splitAt)}`
  const normalizedCredential = normalizeCredential(brokenText)
  assert.equal(normalizedCredential.ok, true)
  assert.equal(normalizedCredential.credential.authorization, basicAuthorization)
})

test("内联 data URL 超过 20MB 直接 400，不先吃满内存再失败", () => {
  const oversizedPayload = "A".repeat(28 * 1024 * 1024)
  assert.throws(
    () => dataUrlToBuffer(`data:image/png;base64,${oversizedPayload}`),
    (thrownError) => thrownError.status === 400 && /20MB/.test(thrownError.message),
  )
  const smallImage = dataUrlToBuffer(`data:image/png;base64,${Buffer.from("tiny").toString("base64")}`)
  assert.equal(smallImage.buffer.length, 4)
})

test("上传：create 遇 500 只重试一次，成功即止", async () => {
  let createCalls = 0
  const fetchImpl = async (requestUrl) => {
    const urlText = String(requestUrl)
    if (urlText.includes("/hcy/file/create")) {
      createCalls += 1
      if (createCalls === 1) return new Response("boom", { status: 500 })
      return Response.json({ code: 0, data: { rapidUpload: true, fileId: "f-retry" } })
    }
    return Response.json({ code: 0, data: {} })
  }
  const uploadedFile = await uploadToCloud({
    authorization: TOKEN,
    buffer: Buffer.from(`retry-probe-${Date.now()}`),
    mime: "text/plain",
    fetchImpl,
  })
  assert.equal(createCalls, 2)
  assert.equal(uploadedFile.fileId, "f-retry")
})

test("上传：create 遇 400 不重试，直接失败", async () => {
  let createCalls = 0
  const fetchImpl = async () => {
    createCalls += 1
    return Response.json({ code: 400, message: "bad request" }, { status: 400 })
  }
  await assert.rejects(
    uploadToCloud({ authorization: TOKEN, buffer: Buffer.from(`no-retry-${Date.now()}`), mime: "text/plain", fetchImpl }),
  )
  assert.equal(createCalls, 1)
})

test("长 JWT 走 JWT 分支，不被 400 字符的令牌字符类截断", () => {
  const longJwt = `eyJ${"a".repeat(400)}.${"b".repeat(400)}.${"c".repeat(40)}`
  assert.equal(JWT_PATTERN.test(longJwt), true)
  assert.equal(TOKEN_PATTERN.test(longJwt), false)
  const candidates = credentialCandidatesFromPageProbe({
    auth: { accountPhone: "13800138000", token: longJwt },
  })
  assert.equal(candidates.length, 1)
  assert.equal(candidates[0].token, longJwt)
})

test("login-handoff：换登录方式时停掉上一个，同名重开也停旧的，旧流程不误清新流程", () => {
  const stoppedNames = []
  registerLoginFlow({ name: "sms", stop: () => stoppedNames.push("sms") })
  const qrTicket = handOffLoginFlow("qr", () => stoppedNames.push("qr"))
  assert.deepEqual(stoppedNames, ["sms"], "换方式时必须停掉上一个")
  assert.equal(typeof qrTicket, "number")

  registerLoginFlow({ name: "qr", stop: () => stoppedNames.push("qr-old") })
  handOffLoginFlow("qr", () => stoppedNames.push("qr-new"))
  assert.deepEqual(stoppedNames, ["sms", "qr-old"], "同一个方式重开也要停掉旧窗口")

  const liveTicket = handOffLoginFlow("qr", () => stoppedNames.push("qr-live"))
  assert.equal(releaseLoginFlow("qr", qrTicket), false, "旧流程带着过期票不能清新流程")
  assert.equal(releaseLoginFlow("qr", liveTicket), true)
  assert.equal(releaseLoginFlow("qr", liveTicket), false, "已经释放过就不能再触发")
  assert.deepEqual(stoppedNames, ["sms", "qr-old", "qr-new"], "后来的 hand-off 停掉上一个，自己的 stop 留在下次换手时才跑")
})

test("upstream_truncated 映射成 502，并保留账号", async () => {
  const truncatedResponse = errorResponse({ message: "上游提前断开", code: CODES.upstreamTruncated })
  assert.equal(truncatedResponse.status, 502)
  const truncatedPayload = await truncatedResponse.json()
  assert.equal(truncatedPayload.error.code, "upstream_truncated")
  assert.equal(truncatedResponse.headers.get("x-magpie-sign-in"), "kept")
})

test("429 与兜底 502 都带 X-Magpie-Sign-In: kept", async () => {
  const rateLimited = errorResponse({ message: "权益额度用完", status: 429, retryAfter: "20" })
  assert.equal(rateLimited.status, 429)
  assert.equal(rateLimited.headers.get("x-magpie-sign-in"), "kept")
  const unknownFailure = errorResponse(new Error("没见过的失败"))
  assert.equal(unknownFailure.status, 502)
  assert.equal(unknownFailure.headers.get("x-magpie-sign-in"), "kept")
  const invalidRequest = jsonError(400, "参数不对", CODES.invalidRequest)
  assert.equal(invalidRequest.status, 400)
})

test("readSse：没有收尾帧时 finished 为假，有收尾帧为真", async () => {
  const encoder = new TextEncoder()
  const withoutStop = new ReadableStream({
    start(controller) {
      controller.enqueue(encoder.encode(frame("半截回答")))
      controller.close()
    },
  })
  const cutOutcome = await readSse(withoutStop, () => {})
  assert.equal(cutOutcome.finished, false)
  const withStop = new ReadableStream({
    start(controller) {
      controller.enqueue(encoder.encode(frame("完整回答")))
      controller.enqueue(encoder.encode(stopFrame()))
      controller.close()
    },
  })
  const completeOutcome = await readSse(withStop, () => {}, {
    isFinishPayload: (framePayload) => parseFrame(framePayload).done === true,
  })
  assert.equal(completeOutcome.finished, true)
})

test("readSse：处理帧抛错时取消流，不把半条连接留着", async () => {
  const encoder = new TextEncoder()
  let cancelled = false
  const body = new ReadableStream({
    start(controller) {
      controller.enqueue(encoder.encode(frame("第一帧")))
      controller.enqueue(encoder.encode(frame("第二帧")))
      controller.enqueue(encoder.encode(stopFrame()))
      controller.close()
    },
    cancel() {
      cancelled = true
    },
  })
  let deliveredFrames = 0
  await assert.rejects(
    readSse(body, () => {
      deliveredFrames += 1
      if (deliveredFrames === 2) throw new Error("处理帧炸了")
    }),
    /处理帧炸了/,
  )
  assert.equal(cancelled, true)
})

test("摘要：首帧是空 data 行时仍拿到摘要，不再整轮作废", async () => {
  fakeUpstream.setChatHandler((_requestBody, _requestObject, responseObject) => {
    responseObject.writeHead(200, { "content-type": "text/event-stream; charset=utf-8" })
    responseObject.write("data: \n\n")
    responseObject.write(frame("这是摘要要点"))
    responseObject.write(stopFrame())
    responseObject.end()
  })
  const summaryText = await prefixSummary({ authorization: TOKEN, userId: "u1", prefixText: "很早之前的对话内容".repeat(20) })
  assert.equal(summaryText, "这是摘要要点")
})

test("摘要：一个调用方取消不影响同前缀的另一个调用方", async () => {
  fakeUpstream.setChatHandler((_requestBody, _requestObject, responseObject) => {
    setTimeout(() => {
      responseObject.writeHead(200, { "content-type": "text/event-stream; charset=utf-8" })
      responseObject.write(frame("共享摘要内容"))
      responseObject.write(stopFrame())
      responseObject.end()
    }, 250)
  })
  const sharedPrefix = `共享前缀-${Date.now()}-`.repeat(30)
  const abortController = new AbortController()
  const firstCall = prefixSummary({
    authorization: TOKEN,
    userId: "u1",
    prefixText: sharedPrefix,
    signal: abortController.signal,
  }).catch((firstError) => firstError)
  const secondCall = prefixSummary({ authorization: TOKEN, userId: "u1", prefixText: sharedPrefix })
  setTimeout(() => abortController.abort(), 40)
  const firstResult = await firstCall
  const secondResult = await secondCall
  assert.equal(secondResult, "共享摘要内容")
  assert.ok(firstResult === "" || firstResult?.name === "AbortError" || firstResult?.name === "Error")
})

test("截断：给了文本却没有收尾帧 → 正文留下并追一句提示，不报失败", async () => {
  fakeUpstream.setChatHandler((_requestBody, _requestObject, responseObject) => {
    responseObject.writeHead(200, { "content-type": "text/event-stream; charset=utf-8" })
    responseObject.write(frame("写了一半就断开"))
    responseObject.end()
  })
  const streamedChunks = []
  const turnResult = await runTurn({
    authorization: TOKEN,
    userId: "u1",
    messages: [{ role: "user", content: "说点什么" }],
    budget: 38000,
    onDelta: (textChunk) => streamedChunks.push(textChunk),
  })
  assert.equal(turnResult.code, "upstream_truncated")
  assert.equal(turnResult.error, "")
  assert.match(turnResult.text, /写了一半就断开/, "已经生成的内容不能丢")
  assert.match(turnResult.text, /上游提前断开/)
  assert.equal(streamedChunks.join("").includes("上游提前断开"), true, "流式也要看到提示")
})
