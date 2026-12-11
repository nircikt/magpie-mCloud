import assert from "node:assert/strict"
import test, { after } from "node:test"

import { basicToken, frame, startFakeUpstream, stopFrame } from "./helpers/fake-upstream.mjs"

const fakeUpstream = await startFakeUpstream()
after(() => {
  fakeUpstream.close()
})
process.env.MCLOUD_AI_BASE = fakeUpstream.url
process.env.MCLOUD_USER_BASE = fakeUpstream.url
process.env.MCLOUD_BENEFIT_BASE = fakeUpstream.url

const { runTurn } = await import("../src/chat.mjs")
const { prefixSummary } = await import("../src/summary.mjs")
const { parseFrame, readSse } = await import("../src/protocol.mjs")
const { ensureUserId } = await import("../src/account.mjs")

const TOKEN = basicToken({ secret: "context-test-secret" })
const SUMMARY_INSTRUCTION = "把下面这段对话历史压缩"

function longMessages(needle, targetChars) {
  const messages = [
    { role: "user", content: `记住：我最喜欢的数字是 ${needle}。` },
    { role: "assistant", content: "好的。" },
  ]
  const paragraph = "云盘服务说明：对象存储提供高可用的文件托管能力。"
  let size = 0
  let round = 0
  while (size < targetChars) {
    round++
    messages.push({ role: "user", content: paragraph.repeat(20) + `（第${round}段）` })
    messages.push({ role: "assistant", content: "已阅读。" })
    size += paragraph.repeat(20).length + 20
  }
  messages.push({ role: "user", content: "我最喜欢的数字是多少？只回答数字。" })
  return messages
}

test("前文摘要：同一段前缀只问上游一次，结果进缓存", async () => {
  const before = fakeUpstream.chats().length
  fakeUpstream.setChatHandler((_body, _request, response) => {
    response.writeHead(200, { "content-type": "text/event-stream" })
    response.write(frame("摘要：用户最喜欢的数字是 42719。"))
    response.write(stopFrame())
    response.end()
  })
  const userId = await ensureUserId({ authorization: TOKEN })
  const first = await prefixSummary({ authorization: TOKEN, userId, prefixText: "一段独特的前文 A" })
  const second = await prefixSummary({ authorization: TOKEN, userId, prefixText: "一段独特的前文 A" })
  assert.equal(first, "摘要：用户最喜欢的数字是 42719。")
  assert.equal(second, first)
  assert.equal(fakeUpstream.chats().length - before, 1, "缓存命中不该再打上游")
  fakeUpstream.setChatHandler(null)
})

test("超预算历史：丢掉的先前缀换成摘要，针号仍在上下文里", async () => {
  const mainDialogues = []
  fakeUpstream.setChatHandler((body, _request, response) => {
    response.writeHead(200, { "content-type": "text/event-stream" })
    if (String(body.dialogueInput.dialogue).startsWith(SUMMARY_INSTRUCTION)) {
      response.write(frame("摘要：用户最喜欢的数字是 42719。"))
    } else {
      mainDialogues.push(body.dialogueInput.dialogue)
      response.write(frame("42719"))
    }
    response.write(stopFrame())
    response.end()
  })
  const userId = await ensureUserId({ authorization: TOKEN })
  const result = await runTurn({
    authorization: TOKEN,
    userId,
    messages: longMessages("42719", 60000),
  })
  assert.equal(result.error, "")
  assert.equal(result.text, "42719")
  assert.ok(result.droppedChars > 0, "60k 历史必须触发裁剪")
  assert.equal(mainDialogues.length, 1)
  assert.match(mainDialogues[0], /【前文摘要/, "主请求要带前文摘要块")
  assert.match(mainDialogues[0], /42719/, "摘要要把针号带进主请求")
  fakeUpstream.setChatHandler(null)
})

test("摘要失败：退回显式省略提示，不静默丢前文", async () => {
  const mainDialogues = []
  fakeUpstream.setChatHandler((body, _request, response) => {
    if (String(body.dialogueInput.dialogue).startsWith(SUMMARY_INSTRUCTION)) {
      response.writeHead(500, { "content-type": "application/json" })
      response.end(JSON.stringify({ success: false, message: "摘要服务挂了" }))
      return
    }
    mainDialogues.push(body.dialogueInput.dialogue)
    response.writeHead(200, { "content-type": "text/event-stream" })
    response.write(frame("前文缺失"))
    response.write(stopFrame())
    response.end()
  })
  const userId = await ensureUserId({ authorization: TOKEN })
  const result = await runTurn({
    authorization: TOKEN,
    userId,
    messages: longMessages("99111", 60000),
  })
  assert.equal(result.error, "")
  assert.match(mainDialogues[0], /【前文省略提示/, "摘要拿不到时要明说前文被省略")
  assert.match(mainDialogues[0], /不要编造/, "提示要禁止编造前文")
  fakeUpstream.setChatHandler(null)
})

test("正文空闲看门狗：空心跳帧不续期，真实数据帧才续期", async () => {
  const heartbeatStream = new ReadableStream({
    start(controller) {
      const timer = setInterval(() => {
        try {
          controller.enqueue(new TextEncoder().encode("data: {}\n\n"))
        } catch {
          clearInterval(timer)
        }
      }, 10)
    },
  })
  await assert.rejects(
    () =>
      readSse(heartbeatStream, () => {}, {
        idleMs: 120,
        renewsIdle: (payload) => !parseFrame(payload).skip,
      }),
    (error) => error.status === 504,
    "只有空心跳时必须在空闲上限处超时",
  )

  let sent = 0
  const realStream = new ReadableStream({
    start(controller) {
      const timer = setInterval(() => {
        sent++
        controller.enqueue(new TextEncoder().encode(frame(`片段${sent}`)))
        if (sent >= 6) {
          controller.enqueue(new TextEncoder().encode(stopFrame()))
          clearInterval(timer)
          controller.close()
        }
      }, 40)
    },
  })
  let joined = ""
  await readSse(realStream, (payload) => {
    const parsed = parseFrame(payload)
    if (parsed.text) joined += parsed.text
  }, {
    idleMs: 120,
    isFinishPayload: (payload) => parseFrame(payload).done === true,
    renewsIdle: (payload) => !parseFrame(payload).skip,
  })
  assert.equal(joined, "片段1片段2片段3片段4片段5片段6", "真实帧间隔小于上限时不该超时")
})