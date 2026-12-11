import assert from "node:assert/strict"
import test, { after } from "node:test"

import { basicToken, frame, startFakeUpstream } from "./helpers/fake-upstream.mjs"

const fakeUpstream = await startFakeUpstream({ fileIdFactory: (() => {
  let fileSequence = 0
  return () => `f-audit9-${++fileSequence}`
})() })
after(() => fakeUpstream.close())
process.env.MCLOUD_AI_BASE = fakeUpstream.url
process.env.MCLOUD_USER_BASE = fakeUpstream.url
process.env.MCLOUD_BENEFIT_BASE = fakeUpstream.url
process.env.MCLOUD_PERSONAL_BASE = fakeUpstream.url

const { LingxiPlugin } = await import("../index.mjs")
const { runTurn } = await import("../src/chat.mjs")
const { buildDialogue } = await import("../src/prompt.mjs")
const { prefixSummary } = await import("../src/summary.mjs")
const { uploadToCloud } = await import("../src/upload.mjs")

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

function dialogueLengthOf(chatRecord) {
  return String(chatRecord.body?.dialogueInput?.dialogue || "").length
}

test("摘要请求留在模型上限内：9000 上限的模型收到的摘要对话不超 9000 字符", async () => {
  answerWith("摘要正文")
  const authorization = basicToken({ secret: "{{SECRET_r9audit01}}" })
  const prefixText = "旧对话：".repeat(4000)
  const summaryText = await prefixSummary({ authorization, userId: "u-audit9", prefixText, budget: 9000 })
  assert.match(summaryText, /摘要正文/)
  assert.match(summaryText, /仅覆盖被裁前文的后 \d+ 字符/)
  const summaryDialogueLength = dialogueLengthOf(fakeUpstream.chats().at(-1))
  assert.ok(summaryDialogueLength <= 9000, `摘要对话要留在上限内，实际 ${summaryDialogueLength}`)
  assert.ok(summaryDialogueLength > 7000, `摘要要用满可用的上限，实际 ${summaryDialogueLength}`)
})

test("摘要对话上限跟着传入预算走，不同预算的同一前缀不共用缓存", async () => {
  answerWith("第二份摘要")
  const authorization = basicToken({ secret: "{{SECRET_r9audit02}}" })
  const prefixText = "历史片段：".repeat(3000)
  await prefixSummary({ authorization, userId: "u-audit9", prefixText, budget: 9000 })
  const firstLength = dialogueLengthOf(fakeUpstream.chats().at(-1))
  await prefixSummary({ authorization, userId: "u-audit9", prefixText, budget: 4000 })
  const secondLength = dialogueLengthOf(fakeUpstream.chats().at(-1))
  assert.ok(firstLength > secondLength, `小预算的摘要对话要更短：${firstLength} / ${secondLength}`)
  assert.ok(secondLength <= 4000, `4000 预算的摘要对话不超 4000，实际 ${secondLength}`)
})

test("小预算：摘要头部加正文不超预算", async () => {
  let chatCallCount = 0
  fakeUpstream.setChatHandler((_requestBody, _requestObject, responseObject) => {
    chatCallCount += 1
    responseObject.writeHead(200, { "content-type": "text/event-stream; charset=utf-8" })
    responseObject.write(frame(chatCallCount === 1 ? "摘".repeat(1500) : "收到", { finishReason: "stop" }))
    responseObject.end()
  })
  const historyMessages = Array.from({ length: 12 }, (_unused, messageIndex) => ({
    role: messageIndex % 2 === 0 ? "user" : "assistant",
    content: `第 ${messageIndex} 段：` + "内容".repeat(120),
  }))
  historyMessages.push({ role: "user", content: "最后一句问题" })
  const turnResult = await runTurn({
    authorization: basicToken({ secret: "{{SECRET_r9audit03}}" }),
    userId: "u-audit9",
    messages: historyMessages,
    budget: 2400,
  })
  assert.equal(turnResult.error, "")
  const sentDialogue = String(fakeUpstream.chats().at(-1).body?.dialogueInput?.dialogue || "")
  assert.ok(sentDialogue.length <= 2400, `头部加正文要留在预算内，实际 ${sentDialogue.length}`)
  assert.match(sentDialogue, /【前文摘要/, "长头部也要真发出去")
})

test("摘要失败不留假摘要：头部改成省略提示，不是带脚注的空摘要", async () => {
  let chatCallCount = 0
  fakeUpstream.setChatHandler((_requestBody, _requestObject, responseObject) => {
    chatCallCount += 1
    responseObject.writeHead(200, { "content-type": "text/event-stream; charset=utf-8" })
    if (chatCallCount === 1) {
      responseObject.write('data: {"success":false,"code":"10030301","message":"超出长度限制"}\n\n')
      responseObject.end()
      return
    }
    responseObject.write(frame("好的", { finishReason: "stop" }))
    responseObject.end()
  })
  const historyMessages = Array.from({ length: 16 }, (_unused, messageIndex) => ({
    role: messageIndex % 2 === 0 ? "user" : "assistant",
    content: `第 ${messageIndex} 段：` + "内容".repeat(600),
  }))
  historyMessages.push({ role: "user", content: "最后一句问题" })
  const turnResult = await runTurn({
    authorization: basicToken({ secret: "{{SECRET_r9audit04}}" }),
    userId: "u-audit9",
    messages: historyMessages,
    budget: 14000,
  })
  assert.equal(turnResult.error, "")
  const sentDialogue = String(fakeUpstream.chats().at(-1).body?.dialogueInput?.dialogue || "")
  assert.match(sentDialogue, /【前文省略提示/, "摘要失败要如实说前文缺失")
  assert.doesNotMatch(sentDialogue, /【前文摘要/, "不能把失败结果当成有效摘要")
  assert.doesNotMatch(sentDialogue, /仅覆盖被裁前文的后/, "空摘要不能带覆盖范围脚注")
})

test("同预算重试后仍遇 10030301：减半重试照样生效", async () => {
  let chatCallCount = 0
  const sentLengths = []
  fakeUpstream.setChatHandler((requestBody, _requestObject, responseObject) => {
    chatCallCount += 1
    sentLengths.push(String(requestBody?.dialogueInput?.dialogue || "").length)
    responseObject.writeHead(200, { "content-type": "text/event-stream; charset=utf-8" })
    if (chatCallCount === 1) {
      responseObject.write(frame("", { finishReason: "stop" }))
      responseObject.end()
      return
    }
    if (chatCallCount === 2) {
      responseObject.write('data: {"success":false,"code":"10030301","message":"超出长度限制"}\n\n')
      responseObject.end()
      return
    }
    responseObject.write(frame("裁短后成功", { finishReason: "stop" }))
    responseObject.end()
  })
  const historyMessages = Array.from({ length: 16 }, (_unused, messageIndex) => ({
    role: messageIndex % 2 === 0 ? "user" : "assistant",
    content: `第 ${messageIndex} 段：` + "内容".repeat(600),
  }))
  historyMessages.push({ role: "user", content: "最后一句问题" })
  const turnResult = await runTurn({
    authorization: basicToken({ secret: "{{SECRET_r9audit05}}" }),
    userId: "u-audit9",
    messages: historyMessages,
    budget: 14000,
  })
  assert.equal(turnResult.error, "")
  assert.equal(chatCallCount, 3, `要发三次：空响应、超限、裁短后成功。实际 ${chatCallCount}`)
  assert.ok(sentLengths[2] < sentLengths[1], `超限之后预算要减半：${sentLengths[1]} / ${sentLengths[2]}`)
  assert.equal(turnResult.text, "裁短后成功")
})

test("对话裁剪只在消息边界上做：不留下半条消息", () => {
  const cutDialogue = buildDialogue(
    [
      { role: "user", content: "旧的问句" },
      { role: "assistant", content: "答".repeat(20000) },
      { role: "user", content: "新问题" },
    ],
    { budget: 14000 },
  )
  assert.equal(cutDialogue, "用户：新问题")
  assert.doesNotMatch(cutDialogue, /^答/, "不能从半条消息的中间开始")
})

test("上传缓存按文件名区分：同内容换扩展名要重新上传，名字不能沿用旧的", async () => {
  const authorization = basicToken({ secret: "{{SECRET_r9audit07}}" })
  const firstUpload = await uploadToCloud({ authorization, buffer: PNG, name: "ai_same.png", mime: "image/png" })
  const secondUpload = await uploadToCloud({ authorization, buffer: PNG, name: "ai_same.pdf", mime: "application/pdf" })
  assert.match(firstUpload.name, /\.png$/)
  assert.match(secondUpload.name, /\.pdf$/, "同内容换了扩展名，名字要跟着变")
  assert.notEqual(secondUpload.fileId, firstUpload.fileId, "换了名字就要重新传一份")
})

test("getUser 回 403 不算令牌失效：只有 401 与 406 才是确定失效", async () => {
  const { verifyAuthorization } = await import("../src/api.mjs")
  const forbiddenVerification = await verifyAuthorization({
    authorization: basicToken({ secret: "{{SECRET_r9audit09}}" }),
    fetchImpl: async () =>
      new Response(JSON.stringify({ success: false, message: "风控拒绝访问" }), {
        status: 403,
        headers: { "content-type": "application/json" },
      }),
  })
  assert.equal(forbiddenVerification.ok, false)
  assert.equal(forbiddenVerification.definitive, false, "403 可能是风控，不能当成令牌过期")
  const unauthorizedVerification = await verifyAuthorization({
    authorization: basicToken({ secret: "{{SECRET_r9audit10}}" }),
    fetchImpl: async () =>
      new Response(JSON.stringify({ success: false, message: "鉴权失败" }), {
        status: 401,
        headers: { "content-type": "application/json" },
      }),
  })
  assert.equal(unauthorizedVerification.ok, false)
  assert.equal(unauthorizedVerification.definitive, true, "401 才是确定失效")
})

test("响应头超时：挂在调用方 signal 上的 abort 监听要摘掉", async () => {
  const { postChat } = await import("../src/api.mjs")
  const listenerCounts = { added: 0, removed: 0 }
  const countingSignal = {
    aborted: false,
    addEventListener: () => {
      listenerCounts.added += 1
    },
    removeEventListener: () => {
      listenerCounts.removed += 1
    },
  }
  const previousHeadTimeout = process.env.MCLOUD_HEAD_TIMEOUT_MS
  process.env.MCLOUD_HEAD_TIMEOUT_MS = "20"
  try {
    await assert.rejects(
      () =>
        postChat({
          authorization: basicToken({ secret: "{{SECRET_r9audit11}}" }),
          userId: "u-audit9",
          dialogue: "你好",
          signal: countingSignal,
          fetchImpl: () => new Promise(() => {}),
        }),
      (headError) => headError.code === "upstream_timeout",
    )
  } finally {
    if (previousHeadTimeout === undefined) delete process.env.MCLOUD_HEAD_TIMEOUT_MS
    else process.env.MCLOUD_HEAD_TIMEOUT_MS = previousHeadTimeout
  }
  assert.equal(listenerCounts.added, 1)
  assert.equal(listenerCounts.removed, 1, "超时抛出后不能把监听留在调用方的 signal 上")
})

test("重复附件不算超过上限：同一张图出现两次仍算送达", async () => {
  answerWith("看到两张一样的图")
  const repeatedImagePart = {
    type: "image_url",
    image_url: { url: `data:image/png;base64,${Buffer.concat([PNG, Buffer.from([0])]).toString("base64")}` },
  }
  const distinctImageParts = Array.from({ length: 8 }, (_unused, imageIndex) => ({
    type: "image_url",
    image_url: {
      url: `data:image/png;base64,${Buffer.concat([PNG, Buffer.from([imageIndex])]).toString("base64")}`,
    },
  }))
  const hooks = await LingxiPlugin({})
  const loader = await hooks.auth.loader(async () => ({ type: "api", key: basicToken({ secret: "{{SECRET_r9audit08}}" }) }))
  const responseObject = await loader.fetch(`${loader.baseURL}/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      model: "huoshan_deepseek_v4_1_flash",
      stream: false,
      messages: [
        {
          role: "user",
          content: [...distinctImageParts, repeatedImagePart, repeatedImagePart, { type: "text", text: "两张图一样吗" }],
        },
      ],
    }),
  })
  assert.equal(responseObject.status, 200)
  const sentDialogue = String(fakeUpstream.chats().at(-1).body?.dialogueInput?.dialogue || "")
  assert.equal((sentDialogue.match(/\[图片\]/g) || []).length, 10, "十张图都要算进对话")
  assert.equal((sentDialogue.match(/没有送到云端/g) || []).length, 0, "重复的图已经送达，不能说没送到")
  assert.match(sentDialogue, /两张图一样吗/)
})
