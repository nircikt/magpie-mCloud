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

const { accountQueueBusy, runAccountExclusive } = await import("../src/account.mjs")
const { LingxiPlugin } = await import("../index.mjs")

test("账号队列占用期间 accountQueueBusy 为真，落定后为假", async () => {
  const authorization = basicToken({ secret: "busy-test-secret" })
  let releaseTask
  const gate = new Promise((resolve) => {
    releaseTask = resolve
  })
  assert.equal(accountQueueBusy(authorization), false)
  const running = runAccountExclusive(authorization, () => gate)
  assert.equal(accountQueueBusy(authorization), true)
  releaseTask()
  await running
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(accountQueueBusy(authorization), false)
})

test("切模型的请求在排队时，同模型请求也要等它落定（上游模型是账号级状态）", async () => {
  const hooks = await LingxiPlugin({})
  const token = basicToken({ secret: "race-test-secret" })
  const loader = await hooks.auth.loader(async () => ({ type: "api", key: token }))
  const order = []
  fakeUpstream.setChatHandler((body, _request, response) => {
    order.push(`chat:${String(body.dialogueInput.dialogue).slice(0, 12)}`)
    setTimeout(() => {
      response.writeHead(200, { "content-type": "text/event-stream" })
      response.write(frame("好"))
      response.write(stopFrame())
      response.end()
    }, 80)
  })
  const send = (model, text) =>
    loader.fetch(`${loader.baseURL}/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model,
        stream: false,
        messages: [{ role: "user", content: text }],
      }),
    })
  const switching = send("moma_glm_5_2", "切换请求")
  await new Promise((resolve) => setTimeout(resolve, 20))
  const sameModel = send("huoshan_deepseek_v4_1_flash", "同模型请求")
  const [switchResponse, sameResponse] = await Promise.all([switching, sameModel])
  assert.equal(switchResponse.status, 200)
  assert.equal(sameResponse.status, 200)
  const switchIndex = order.findIndex((entry) => entry.includes("切换请求"))
  const sameIndex = order.findIndex((entry) => entry.includes("同模型请求"))
  assert.ok(switchIndex >= 0 && sameIndex > switchIndex, "同模型请求必须排在切模型请求之后")
  fakeUpstream.setChatHandler(null)
})