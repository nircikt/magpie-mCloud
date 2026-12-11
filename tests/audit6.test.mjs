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
process.env.MCLOUD_BENEFIT_BASE = fakeUpstream.url
process.env.MCLOUD_PERSONAL_BASE = fakeUpstream.url

const { retryAfterSeconds } = await import("../src/errors.mjs")
const { readSse } = await import("../src/protocol.mjs")
const { prefixSummary } = await import("../src/summary.mjs")
const { dataUrlToBuffer, uploadToCloud } = await import("../src/upload.mjs")
const { verifyAuthorization } = await import("../src/api.mjs")
const { accountModels } = await import("../src/account.mjs")
const { LingxiPlugin } = await import("../index.mjs")
const hooks = await LingxiPlugin({})
const authOf = () => async () => ({ type: "api", key: TOKEN })

function chatRequest(model, extra = {}) {
  return {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ model, stream: false, messages: [{ role: "user", content: "你好" }], ...extra }),
  }
}

test("Retry-After：数字封顶 60，HTTP-date 转秒，垃圾值回默认", () => {
  assert.equal(retryAfterSeconds("999999"), 60)
  assert.equal(retryAfterSeconds("7"), 7)
  assert.equal(retryAfterSeconds(""), 20)
  assert.equal(retryAfterSeconds("not-a-date"), 20)
  const futureDate = new Date(Date.now() + 3_600_000).toUTCString()
  assert.equal(retryAfterSeconds(futureDate), 60)
  const pastDate = new Date(Date.now() - 60_000).toUTCString()
  assert.equal(retryAfterSeconds(pastDate), 0)
})

test("readSse：单帧跨块慢到达仍续期，不被空闲看门狗误杀", async () => {
  const encoder = new TextEncoder()
  const framePieces = ['data: {"success":true,', '"data":{"flowResult":', '{"outContent":"半帧"}}}', "\n\n"]
  let pieceIndex = 0
  const slowBody = new ReadableStream({
    start(controller) {
      controller.enqueue(encoder.encode(framePieces[0]))
      pieceIndex = 1
    },
    async pull(controller) {
      await new Promise((resolveGap) => setTimeout(resolveGap, 30))
      if (pieceIndex < framePieces.length) {
        controller.enqueue(encoder.encode(framePieces[pieceIndex]))
        pieceIndex += 1
        return
      }
      controller.enqueue(encoder.encode(stopFrame()))
      controller.close()
    },
  })
  const receivedPayloads = []
  await readSse(slowBody, (payload) => receivedPayloads.push(payload), { idleMs: 50 })
  assert.equal(receivedPayloads.length, 2, "活跃传输中的半帧必须续期")
})

test("摘要：错误帧之后的残缺正文不当成功缓存", async () => {
  fakeUpstream.setChatHandler((_requestBody, _requestObject, responseObject) => {
    responseObject.writeHead(200, { "content-type": "text/event-stream" })
    responseObject.write(frame("残缺摘要"))
    responseObject.write(`data: ${JSON.stringify({ success: false, code: "01000002", message: "鉴权失败" })}\n\n`)
    responseObject.write(stopFrame())
    responseObject.end()
  })
  const summary = await prefixSummary({ authorization: TOKEN, userId: "u-1", prefixText: "一段需要压缩的前文" })
  assert.equal(summary, "", "错误帧意味着摘要不可信")
  fakeUpstream.setChatHandler(null)
})

test("摘要：超长前缀覆盖尾部而不是头部，最近的前文优先", async () => {
  let capturedDialogue = ""
  fakeUpstream.setChatHandler((requestBody, _requestObject, responseObject) => {
    capturedDialogue = requestBody.dialogueInput.dialogue
    responseObject.writeHead(200, { "content-type": "text/event-stream" })
    responseObject.write(frame("要点"))
    responseObject.write(stopFrame())
    responseObject.end()
  })
  const headNeedle = "头号针 11111"
  const tailNeedle = "尾号针 22222"
  const prefixText = `${headNeedle}\n${"填".repeat(60_000)}\n${tailNeedle}`
  const summary = await prefixSummary({ authorization: `${TOKEN}#tail`, userId: "u-1", prefixText })
  assert.ok(capturedDialogue.includes(tailNeedle), "被裁前缀的尾部必须进摘要请求")
  assert.ok(!capturedDialogue.includes(headNeedle), "头部超出覆盖区时舍弃头部")
  assert.match(summary, /后 \d+ 字符/, "覆盖范围要如实说明是后段")
  fakeUpstream.setChatHandler(null)
})

test("摘要：200+JSON 信封早退要释放连接，且 30 秒内不重复打上游", async () => {
  fakeUpstream.setChatHandler((_requestBody, _requestObject, responseObject) => {
    responseObject.writeHead(200, { "content-type": "application/json" })
    responseObject.end(JSON.stringify({ success: false, message: "上游拒绝摘要" }))
  })
  const firstSummary = await prefixSummary({ authorization: `${TOKEN}#envelope`, userId: "u-1", prefixText: "前文甲" })
  const chatsAfterFirst = fakeUpstream.chats().length
  const secondSummary = await prefixSummary({ authorization: `${TOKEN}#envelope`, userId: "u-1", prefixText: "前文甲" })
  assert.equal(firstSummary, "")
  assert.equal(secondSummary, "")
  assert.equal(fakeUpstream.chats().length, chatsAfterFirst, "负缓存期内不许再打上游")
  fakeUpstream.setChatHandler(null)
})

test("usage：权益报 null 时不填 0，窗口省略 used/amount", async () => {
  const nullBenefitUpstream = await startFakeUpstream({
    benefit: () => ({ benefitNo: "RHR135", benefitValue: 600000, benefitUsed: null, benefitBalance: null }),
  })
  const savedBenefitBase = process.env.MCLOUD_BENEFIT_BASE
  process.env.MCLOUD_BENEFIT_BASE = nullBenefitUpstream.url
  try {
    const card = await hooks.auth.usage(async () => ({ type: "api", key: basicToken({ secret: "n".repeat(32) }) }))
    assert.equal(card.windows.length, 1)
    assert.ok(!("used" in card.windows[0]), "没报的用量不许填 0")
    assert.ok(!("amount" in card.windows[0]))
    assert.equal(card.windows[0].limit, 600000)
  } finally {
    process.env.MCLOUD_BENEFIT_BASE = savedBenefitBase
    nullBenefitUpstream.close()
  }
})

test("usage：429/5xx 透传错误且 5 秒内缓存，成功报告 60 秒缓存", async () => {
  const rateLimitedUpstream = await startFakeUpstream({ benefitStatus: 429 })
  const savedBenefitBase = process.env.MCLOUD_BENEFIT_BASE
  process.env.MCLOUD_BENEFIT_BASE = rateLimitedUpstream.url
  try {
    const rateToken = basicToken({ secret: "r".repeat(32) })
    const firstCard = await hooks.auth.usage(async () => ({ type: "api", key: rateToken }))
    assert.equal(firstCard.signIn, "kept")
    assert.ok(firstCard.error, "限流要透传错误而不是装作没额度")
    const benefitCallsAfterFirst = rateLimitedUpstream.requests.filter((record) => record.path.includes("queryAvailableBenefitV2")).length
    await hooks.auth.usage(async () => ({ type: "api", key: rateToken }))
    const benefitCallsAfterSecond = rateLimitedUpstream.requests.filter((record) => record.path.includes("queryAvailableBenefitV2")).length
    assert.equal(benefitCallsAfterSecond, benefitCallsAfterFirst, "失败 5 秒缓存生效")
  } finally {
    process.env.MCLOUD_BENEFIT_BASE = savedBenefitBase
    rateLimitedUpstream.close()
  }

  const benefitCallsBefore = fakeUpstream.requests.filter((record) => record.path.includes("queryAvailableBenefitV2")).length
  await hooks.auth.usage(authOf())
  await hooks.auth.usage(authOf())
  const benefitCallsAfter = fakeUpstream.requests.filter((record) => record.path.includes("queryAvailableBenefitV2")).length
  assert.equal(benefitCallsAfter - benefitCallsBefore, 1, "成功报告 60 秒内复用")
})

test("loader：账号清单外的模型回 404 model_not_found，不许冒名顶替", async () => {
  const loader = await hooks.auth.loader(authOf())
  const fetchResponse = await loader.fetch(`${loader.baseURL}/chat/completions`, chatRequest("not_in_account_list"))
  assert.equal(fetchResponse.status, 404)
  assert.equal(fetchResponse.headers.get("x-magpie-sign-in"), "kept")
  const responseBody = await fetchResponse.json()
  assert.equal(responseBody.error.code, "model_not_found")
})

test("附件：分片 PUT 403 保留真实状态码，不归一 502", async () => {
  const putFailUpstream = await startFakeUpstream({ putStatus: 403 })
  const savedPersonalBase = process.env.MCLOUD_PERSONAL_BASE
  process.env.MCLOUD_PERSONAL_BASE = putFailUpstream.url
  try {
    await assert.rejects(
      () =>
        uploadToCloud({
          authorization: TOKEN,
          buffer: Buffer.from("探针文件内容"),
          name: "probe.txt",
          mime: "text/plain",
        }),
      (uploadError) => {
        assert.equal(uploadError.status, 403, "客户端级上传失败不许当上游故障")
        return true
      },
    )
  } finally {
    process.env.MCLOUD_PERSONAL_BASE = savedPersonalBase
    putFailUpstream.close()
  }
})

test("data URL：带 charset 参数的 base64 附件能被解析", () => {
  const payload = Buffer.from("附件正文", "utf8").toString("base64")
  const parsed = dataUrlToBuffer(`data:text/plain;charset=utf-8;base64,${payload}`)
  assert.ok(parsed)
  assert.equal(parsed.mime, "text/plain")
  assert.equal(parsed.buffer.toString("utf8"), "附件正文")
  const plainParsed = dataUrlToBuffer(`data:text/plain;charset=utf-8,${encodeURIComponent("附件正文")}`)
  assert.equal(plainParsed.buffer.toString("utf8"), "附件正文")
})

test("verifyAuthorization：200 但空 userDomainId 不算通过", async () => {
  const emptyUserUpstream = await startFakeUpstream({ getUser: () => ({}) })
  const savedUserBase = process.env.MCLOUD_USER_BASE
  process.env.MCLOUD_USER_BASE = emptyUserUpstream.url
  try {
    const verification = await verifyAuthorization({ authorization: TOKEN })
    assert.equal(verification.ok, false, "空 uid 的 200 不许当活令牌")
  } finally {
    process.env.MCLOUD_USER_BASE = savedUserBase
    emptyUserUpstream.close()
  }
})

test("账号目录：并发单飞只打一次上游，失败 30 秒负缓存", async () => {
  const singleFlightToken = `${TOKEN}#single`
  const [firstCatalog, secondCatalog] = await Promise.all([
    accountModels({ authorization: singleFlightToken }),
    accountModels({ authorization: singleFlightToken }),
  ])
  assert.deepEqual(firstCatalog, secondCatalog)
  const configCalls = fakeUpstream.requests.filter(
    (record) => record.path === "/api/outer/assistant/chat/config/get" && record.headers.authorization === singleFlightToken,
  ).length
  assert.equal(configCalls, 1, "并发目录请求必须单飞")

  const failingToken = `${TOKEN}#fail`
  fakeUpstream.setModelsDown(true)
  try {
    await assert.rejects(() => accountModels({ authorization: failingToken }))
    const configCallsAfterFirstFailure = fakeUpstream.requests.filter(
      (record) => record.path === "/api/outer/assistant/chat/config/get" && record.headers.authorization === failingToken,
    ).length
    await assert.rejects(() => accountModels({ authorization: failingToken }))
    const configCallsAfterSecondFailure = fakeUpstream.requests.filter(
      (record) => record.path === "/api/outer/assistant/chat/config/get" && record.headers.authorization === failingToken,
    ).length
    assert.equal(configCallsAfterSecondFailure, configCallsAfterFirstFailure, "失败 30 秒内不许重复打上游")
  } finally {
    fakeUpstream.setModelsDown(false)
  }
})