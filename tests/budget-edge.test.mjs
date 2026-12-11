import assert from "node:assert/strict"
import { test } from "node:test"
import { buildDialogue, truncateOversizedMessage } from "../src/prompt.mjs"
import { basicToken, errorFrame, frame, startFakeUpstream, stopFrame } from "./helpers/fake-upstream.mjs"

const upstream = await startFakeUpstream()
for (const key of ["MCLOUD_AI_BASE", "MCLOUD_USER_BASE", "MCLOUD_BENEFIT_BASE", "MCLOUD_PERSONAL_BASE"]) process.env[key] = upstream.url
const { LingxiPlugin } = await import("../index.mjs")
const { runTurn } = await import("../src/chat.mjs")
test.after(async () => { await upstream.close() })

const longText = "日志内容 segment ".repeat(2000)
for (const budget of [0, 1, 30, 60, 100, 2000]) {
  test(`truncate respects budget ${budget}`, () => {
    const result = truncateOversizedMessage(longText, budget)
    assert.ok(result.length <= budget)
  })
}
const pressureMessages = [{ role: "user", content: "TASK_EDGE fix add" }, { role: "assistant", content: "reading" }, { role: "tool", content: "output ".repeat(20000) }]
for (const budget of [0, 5, 100, 2000]) {
  test(`buildDialogue respects budget ${budget}`, () => {
    const result = buildDialogue(pressureMessages, { budget })
    assert.ok(result.length <= budget)
  })
}
test("truncate keeps surrogate pairs well formed", () => {
  const emojiText = "🚀".repeat(500) + "END"
  for (const budget of [7, 33, 61, 101, 500]) {
    const result = truncateOversizedMessage(emojiText, budget)
    assert.ok(result.length <= budget)
    assert.ok(result.isWellFormed())
  }
})
test("no user message under pressure stays in budget", () => {
  const result = buildDialogue([{ role: "assistant", content: "a ".repeat(10000) }, { role: "tool", content: "b ".repeat(10000) }], { budget: 2000 })
  assert.ok(result.length <= 2000)
})
test("empty user content with huge tool stays in budget", () => {
  const result = buildDialogue([{ role: "user", content: "" }, { role: "tool", content: "c ".repeat(10000) }], { budget: 2000 })
  assert.ok(result.length <= 2000)
})

function sseResponse(...payloads) {
  const encoder = new TextEncoder()
  return new Response(new ReadableStream({ start(controller) { for (const payload of payloads) controller.enqueue(encoder.encode(payload)); controller.close() } }), { status: 200, headers: { "content-type": "text/event-stream" } })
}
test("runTurn halves budget to floor and keeps task tail within budget", async () => {
  const sentDialogues = []
  let attempts = 0
  const fetchImpl = async (_url, init) => {
    attempts++
    sentDialogues.push(JSON.parse(init.body).dialogueInput.dialogue)
    if (attempts <= 2) return sseResponse(errorFrame("too long"))
    return sseResponse(frame("OK"), stopFrame())
  }
  const result = await runTurn({ authorization: "Basic dGVzdA==", userId: "u1", messages: pressureMessages, budget: 8000, fetchImpl })
  assert.equal(attempts, 3)
  assert.equal(result.error, "")
  assert.ok(result.dialogue.length <= 2000)
  assert.match(result.dialogue, /当前任务，继续执行/)
  assert.match(result.dialogue, /TASK_EDGE fix add/)
  const budgetSteps = [8000, 4000, 2000]
  assert.ok(sentDialogues.every((dialogue, index) => dialogue.length <= budgetSteps[index]))
})
test("runTurn at budget floor reports overlimit without looping", async () => {
  let attempts = 0
  const fetchImpl = async () => { attempts++; return sseResponse(errorFrame("too long")) }
  const result = await runTurn({ authorization: "Basic dGVzdA==", userId: "u1", messages: pressureMessages, budget: 2000, fetchImpl })
  assert.equal(attempts, 1)
  assert.equal(result.code, "10030301")
})
test("loader keeps dialogue and task tail within model budget", async () => {
  let sentDialogue = ""
  upstream.setChatHandler((requestBody, _requestObject, responseObject) => {
    responseObject.writeHead(200, { "content-type": "text/event-stream" })
    responseObject.write(frame("OK"))
    responseObject.write(stopFrame())
    responseObject.end()
    sentDialogue = requestBody.dialogueInput.dialogue
  })
  const hooks = await LingxiPlugin({})
  const loader = await hooks.auth.loader(async () => ({ type: "api", key: basicToken({ secret: "audit25-secret" }) }))
  const response = await loader.fetch(loader.baseURL + "/chat/completions", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ model: "huoshan_deepseek_v4_1_flash", stream: false, messages: [{ role: "system", content: "Keep instructions" }, ...pressureMessages] }) })
  assert.equal(response.status, 200)
  assert.ok(sentDialogue.length <= 38000)
  assert.match(sentDialogue, /当前任务，继续执行/)
  assert.match(sentDialogue, /TASK_EDGE fix add/)
})
