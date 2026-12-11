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

const { LingxiPlugin } = await import("../index.mjs")
const hooks = await LingxiPlugin({})
const TOKEN = basicToken({ secret: "stream-tail-secret" })

const OPEN = "<tool_" + "call>"
const CLOSE = "</tool_" + "call>"

async function streamContent(body) {
  const loader = await hooks.auth.loader(async () => ({ type: "api", key: TOKEN }))
  const response = await loader.fetch(`${loader.baseURL}/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  })
  assert.equal(response.status, 200)
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ""
  let content = ""
  let toolCalls = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    buffer += decoder.decode(value, { stream: true })
    const lines = buffer.split(/\r?\n/)
    buffer = lines.pop() ?? ""
    for (const line of lines) {
      if (!line.startsWith("data: ")) continue
      const payload = line.slice(6)
      if (payload === "[DONE]") continue
      let parsed = null
      try { parsed = JSON.parse(payload) } catch { continue }
      const delta = parsed?.choices?.[0]?.delta
      if (delta?.content) content += delta.content
      if (delta?.tool_calls) toolCalls += delta.tool_calls.length
    }
  }
  return { content, toolCalls }
}

test("流式尾段：前文空行被折叠时不重复也不丢后置正文", async () => {
  const markerBody = `${OPEN}{"name":"probe","arguments":{}}${CLOSE}`
  fakeUpstream.setChatHandler((_body, _request, response) => {
    response.writeHead(200, { "content-type": "text/event-stream" })
    response.write(frame("前置\n\n\n中段"))
    response.write(frame(markerBody))
    response.write(frame("\n后置\n\n\n结尾"))
    response.write(stopFrame())
    response.end()
  })
  const { content, toolCalls } = await streamContent({
    model: "huoshan_deepseek_v4_1_flash",
    stream: true,
    messages: [{ role: "user", content: "做事" }],
    tools: [{ type: "function", function: { name: "probe", description: "探针", parameters: { type: "object", properties: {} } } }],
  })
  assert.equal(toolCalls, 1)
  assert.match(content, /前置/)
  assert.match(content, /中段/)
  assert.match(content, /后置/)
  assert.match(content, /结尾/)
  assert.equal(content.indexOf("中段"), content.lastIndexOf("中段"), "中段不许重复发")
  assert.equal(content.indexOf("后置"), content.lastIndexOf("后置"), "后置不许重复发")
  fakeUpstream.setChatHandler(null)
})

test("流式尾段：标记夹在两段正文之间时中间段不丢", async () => {
  const markerBody = `${OPEN}{"name":"probe","arguments":{}}${CLOSE}`
  fakeUpstream.setChatHandler((_body, _request, response) => {
    response.writeHead(200, { "content-type": "text/event-stream" })
    response.write(frame("甲"))
    response.write(frame(markerBody))
    response.write(frame("乙"))
    response.write(frame(markerBody))
    response.write(frame("丙"))
    response.write(stopFrame())
    response.end()
  })
  const { content, toolCalls } = await streamContent({
    model: "huoshan_deepseek_v4_1_flash",
    stream: true,
    messages: [{ role: "user", content: "做事" }],
    tools: [{ type: "function", function: { name: "probe", description: "探针", parameters: { type: "object", properties: {} } } }],
  })
  assert.equal(toolCalls, 2)
  assert.equal(content, "甲乙丙")
  fakeUpstream.setChatHandler(null)
})