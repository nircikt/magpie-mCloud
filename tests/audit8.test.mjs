import assert from "node:assert/strict"
import test, { after } from "node:test"

import { basicToken, frame, startFakeUpstream, stopFrame } from "./helpers/fake-upstream.mjs"

const TOKEN = basicToken({ phone: "13800138000", secret: "{{SECRET_r8audit01}}" })

let nextFileSequence = 0
const fakeUpstream = await startFakeUpstream({ fileIdFactory: () => `f-audit8-${++nextFileSequence}` })
after(() => fakeUpstream.close())
process.env.MCLOUD_AI_BASE = fakeUpstream.url
process.env.MCLOUD_USER_BASE = fakeUpstream.url
process.env.MCLOUD_BENEFIT_BASE = fakeUpstream.url
process.env.MCLOUD_PERSONAL_BASE = fakeUpstream.url

const { LingxiPlugin } = await import("../index.mjs")
const { accountModels } = await import("../src/account.mjs")
const { estimateTokens, runTurn } = await import("../src/chat.mjs")
const { adoptLoginFlow, currentLoginTicket, handOffLoginFlow, releaseLoginFlow } = await import("../src/login-handoff.mjs")
const { dataUrlToBuffer, uploadToCloud } = await import("../src/upload.mjs")

const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==",
  "base64",
)

function answerWith(answerText) {
  fakeUpstream.setChatHandler((_requestBody, _requestObject, responseObject) => {
    responseObject.writeHead(200, { "content-type": "text/event-stream; charset=utf-8" })
    responseObject.write(frame(answerText, { finishReason: "stop" }))
    responseObject.end()
  })
}

test("附件超过 8 个时，后面的正文部件原样保留，不被当成附件替换掉", async () => {
  answerWith("收到")
  const keepSentence = "这句话必须保住：我的真正问题是什么颜色"
  const attachmentParts = Array.from({ length: 9 }, (_unused, imageIndex) => ({
    type: "image_url",
    image_url: { url: `data:image/png;base64,${pngVariant(imageIndex).toString("base64")}` },
  }))
  const hooks = await LingxiPlugin({})
  const loader = await hooks.auth.loader(async () => ({ type: "api", key: basicToken({ secret: "{{SECRET_r8audit02}}" }) }))
  const responseObject = await loader.fetch(`${loader.baseURL}/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      model: "huoshan_deepseek_v4_1_flash",
      stream: false,
      messages: [{ role: "user", content: [...attachmentParts, { type: "text", text: keepSentence }] }],
    }),
  })
  assert.equal(responseObject.status, 200)
  const sentDialogue = fakeUpstream.chats().at(-1).body.dialogueInput.dialogue
  assert.match(sentDialogue, /这句话必须保住/, "用户的正文不能被附件上限吞掉")
  const placeholderCount = (sentDialogue.match(/没有送到云端/g) || []).length
  assert.equal(placeholderCount, 1, "只有第 9 张图被挡下，正文不能也被替换成占位")
  const imagePlaceholderCount = (sentDialogue.match(/\[图片\]/g) || []).length
  assert.equal(imagePlaceholderCount, 8, "只送 8 张图")
})

test("摘要头部算进预算：小上限模型不会发出超过 9000 字符的对话", async () => {
  let chatCallCount = 0
  fakeUpstream.setChatHandler((_requestBody, _requestObject, responseObject) => {
    chatCallCount += 1
    responseObject.writeHead(200, { "content-type": "text/event-stream; charset=utf-8" })
    if (chatCallCount === 1) {
      responseObject.write(frame("摘".repeat(1500), { finishReason: "stop" }))
      responseObject.end()
      return
    }
    responseObject.write(frame("好的", { finishReason: "stop" }))
    responseObject.end()
  })
  const historyMessages = Array.from({ length: 20 }, (_unused, messageIndex) => ({
    role: messageIndex % 2 === 0 ? "user" : "assistant",
    content: `第 ${messageIndex} 段：` + "内容".repeat(400),
  }))
  historyMessages.push({ role: "user", content: "最后一句问题" })
  const turnResult = await runTurn({
    authorization: basicToken({ secret: "{{SECRET_r8audit03}}" }),
    userId: "u-audit8",
    messages: historyMessages,
    budget: 9000,
  })
  assert.equal(turnResult.error, "")
  const sentDialogue = fakeUpstream.chats().at(-1).body.dialogueInput.dialogue
  assert.ok(sentDialogue.length <= 9000, `发出的对话要留在上限内，实际 ${sentDialogue.length}`)
  assert.match(sentDialogue, /【前文摘要/, "长历史仍要带摘要")
})

test("宿主取凭据抛错：回 503 并带 X-Magpie-Sign-In: kept，别说成没登录", async () => {
  const hooks = await LingxiPlugin({})
  const loader = await hooks.auth.loader(async () => {
    throw new Error("宿主状态读不出来")
  })
  const responseObject = await loader.fetch(`${loader.baseURL}/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ model: "huoshan_deepseek_v4_1_flash", stream: false, messages: [{ role: "user", content: "在吗" }] }),
  })
  assert.equal(responseObject.status, 503)
  assert.equal(responseObject.headers.get("x-magpie-sign-in"), "kept")
  const errorPayload = await responseObject.json()
  assert.match(errorPayload.error.message, /读账号凭据失败/)
  assert.doesNotMatch(errorPayload.error.message, /还没有登录/)
})

test("计量：这一轮实际发出的 prompt 与 completion token 数随结果返回", async () => {
  answerWith("算一算")
  const turnResult = await runTurn({
    authorization: basicToken({ secret: "{{SECRET_r8audit04}}" }),
    userId: "u-audit8",
    messages: [{ role: "user", content: "你好" }],
    budget: 38000,
  })
  assert.ok(turnResult.billedPromptTokens > 0, "prompt token 要能读到")
  assert.ok(turnResult.billedCompletionTokens > 0, "completion token 要能读到")
})

test("计量：一个字的回答也算 1 个 token，空串仍是 0", () => {
  assert.equal(estimateTokens("1"), 1)
  assert.equal(estimateTokens(""), 0)
  assert.ok(estimateTokens("内容") >= 2)
})

test("上传退避期间取消：不再发第二次 create", async () => {
  fakeUpstream.setUploadDown(true)
  const abortController = new AbortController()
  const uploadCountBefore = fakeUpstream.uploads().length
  setTimeout(() => abortController.abort(), 60)
  await assert.rejects(
    uploadToCloud({
      authorization: basicToken({ secret: "{{SECRET_r8audit05}}" }),
      buffer: Buffer.from("取消测试"),
      mime: "text/plain",
      signal: abortController.signal,
    }),
  )
  const uploadCalls = fakeUpstream.uploads().slice(uploadCountBefore)
  assert.equal(uploadCalls.length, 1, "取消后不能再打一次 create")
  fakeUpstream.setUploadDown(false)
})

test("data URL 里混进非法字符：直接 400，不静默产出坏文件", () => {
  assert.throws(
    () => dataUrlToBuffer("data:image/png;base64,@@@bad@@@"),
    (thrownError) => thrownError.status === 400 && /base64 编码不合法/.test(thrownError.message),
  )
  const foldedPayload = `data:image/png;base64,${PNG.toString("base64").replace(/(.{20})/g, "$1\n")}`
  assert.equal(dataUrlToBuffer(foldedPayload).buffer.equals(PNG), true, "折行的 base64 仍要能读")
})

test("调用方已取消：accountModels 不再打上游", async () => {
  const abortController = new AbortController()
  abortController.abort()
  let fetchCallCount = 0
  await assert.rejects(
    accountModels({
      authorization: basicToken({ secret: "{{SECRET_r8audit06}}" }),
      signal: abortController.signal,
      fetchImpl: async () => {
        fetchCallCount += 1
        throw new Error("不该被调用")
      },
    }),
    (thrownError) => thrownError.name === "AbortError",
  )
  assert.equal(fetchCallCount, 0)
})

test("登录交接：票据能就地升级停止闭包，过期票据清不掉新流程", () => {
  const flowTicket = handOffLoginFlow("qr", () => {})
  assert.equal(currentLoginTicket("qr"), flowTicket)
  let stoppedTimes = 0
  assert.equal(adoptLoginFlow("qr", flowTicket, () => (stoppedTimes += 1)), true)
  assert.equal(adoptLoginFlow("qr", flowTicket + 99, () => (stoppedTimes += 1)), false)
  const staleTicket = flowTicket - 1
  assert.equal(releaseLoginFlow("qr", staleTicket), false)
  assert.equal(releaseLoginFlow("qr", flowTicket), true)
  assert.equal(currentLoginTicket("qr"), 0)
  assert.equal(releaseLoginFlow("qr", flowTicket), false)
})

function pngVariant(variantIndex) {
  const variantBuffer = Buffer.from(PNG)
  variantBuffer[variantBuffer.length - 1] = (variantBuffer[variantBuffer.length - 1] + variantIndex) % 256
  return variantBuffer
}
