import assert from "node:assert/strict"
import { test } from "node:test"

import { basicToken, frame, startFakeUpstream, stopFrame } from "./helpers/fake-upstream.mjs"

const upstream = await startFakeUpstream()
process.env.MCLOUD_AI_BASE = upstream.url
process.env.MCLOUD_USER_BASE = upstream.url
process.env.MCLOUD_BENEFIT_BASE = upstream.url
process.env.MCLOUD_PERSONAL_BASE = upstream.url

const { contentToText, renderMessage, buildDialogue } = await import("../src/prompt.mjs")
const { prefixSummary } = await import("../src/summary.mjs")
const { LingxiPlugin } = await import("../index.mjs")

const credential = basicToken({ secret: "audit25-secret" })
const modelId = "huoshan_deepseek_v4_1_flash"

test.after(async () => {
  await upstream.close()
})

function sendFrames(responseObject, chunks) {
  responseObject.writeHead(200, { "content-type": "text/event-stream; charset=utf-8" })
  for (const chunkText of chunks) responseObject.write(chunkText)
  responseObject.end()
}

async function runLoaderTurn(messages, seenDialogues) {
  upstream.setChatHandler((requestBody, _requestObject, responseObject) => {
    seenDialogues.push(requestBody.dialogueInput.dialogue)
    seenDialogues.push(requestBody.dialogueInput.prompt)
    sendFrames(responseObject, [frame("好的"), stopFrame()])
  })
  const hooks = await LingxiPlugin({})
  const loader = await hooks.auth.loader(async () => ({ type: "api", key: credential }))
  return loader.fetch(`${loader.baseURL}/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ model: modelId, stream: false, messages }),
  })
}

test("output_text assistant parts reach the dialogue", () => {
  const assistantMessage = {
    role: "assistant",
    content: [{ type: "output_text", text: "assistant output body" }],
  }
  assert.equal(contentToText(assistantMessage.content), "assistant output body")
  assert.equal(renderMessage(assistantMessage), "助手：assistant output body")
  const dialogue = buildDialogue([
    { role: "user", content: "first fact" },
    assistantMessage,
    { role: "user", content: "what did you say" },
  ])
  assert.match(dialogue, /助手：assistant output body/)
})

test("output_text assistant history survives a real turn", async () => {
  const seenDialogues = []
  const response = await runLoaderTurn(
    [
      { role: "user", content: "请记住档案口令" },
      { role: "assistant", content: [{ type: "output_text", text: "档案口令是 KX-94271" }] },
      { role: "user", content: "口令是多少" },
    ],
    seenDialogues,
  )
  assert.equal(response.status, 200)
  const lastDialogue = seenDialogues.at(-2)
  assert.match(lastDialogue, /档案口令是 KX-94271/)
  assert.doesNotMatch(lastDialogue, /前文省略提示/)
})

test("inline text file parts keep their body", async () => {
  const seenDialogues = []
  const response = await runLoaderTurn(
    [
      {
        role: "user",
        content: [
          { type: "text", text: "请总结这个文件" },
          { type: "file", filename: "notes.txt", text: "文件内联正文：项目代号 Orion" },
        ],
      },
    ],
    seenDialogues,
  )
  assert.equal(response.status, 200)
  const lastDialogue = seenDialogues.at(-2)
  assert.match(lastDialogue, /项目代号 Orion/)
  assert.doesNotMatch(lastDialogue, /没有送到云端/)
})

test("summary covers the oldest prefix facts as well as the newest", async () => {
  const seenDialogues = []
  upstream.setChatHandler((requestBody, _requestObject, responseObject) => {
    seenDialogues.push(requestBody.dialogueInput.dialogue)
    sendFrames(responseObject, [frame("要点：口令 KX-94271；最新决定改用方案乙"), stopFrame()])
  })
  const oldestFact = "用户：档案口令是 KX-94271，负责人姓沈。"
  const filler = "助手：归档批次已复核。".repeat(4000)
  const newestFact = "用户：最新决定是改用方案乙。"
  const prefixText = `${oldestFact}\n\n${filler}\n\n${newestFact}`
  const summary = await prefixSummary({
    authorization: credential,
    userId: "audit25-user",
    prefixText,
    budget: 20000,
  })
  assert.ok(summary)
  const summaryRequest = seenDialogues.at(-1)
  assert.match(summaryRequest, /档案口令是 KX-94271/)
  assert.match(summaryRequest, /最新决定是改用方案乙/)
})
