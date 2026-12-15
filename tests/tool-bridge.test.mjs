import assert from "node:assert/strict"
import test from "node:test"

import { basicToken, startFakeUpstream, stopFrame, frame } from "./helpers/fake-upstream.mjs"

const upstream = await startFakeUpstream()
process.env.MCLOUD_AI_BASE = upstream.url
process.env.MCLOUD_USER_BASE = upstream.url
process.env.MCLOUD_BENEFIT_BASE = upstream.url
const { LingxiPlugin } = await import("../index.mjs")

const clientTools = [
  {
    type: "function",
    function: {
      name: "read",
      description: "Read a local file",
      parameters: { type: "object", properties: { file_path: { type: "string" } }, required: ["file_path"] },
    },
  },
  {
    type: "function",
    function: {
      name: "edit_office_document",
      description: "Edit an office document",
      parameters: {
        type: "object",
        properties: {
          path: { type: "string" },
          replacements: {
            type: "array",
            items: { type: "object", properties: { find: { type: "string" }, replace: { type: "string" } } },
          },
        },
        required: ["path", "replacements"],
      },
    },
  },
]

test.after(async () => {
  await upstream.close()
})

test("bridge: prompt lists client tools with parameter keys", async () => {
  let sentPrompt = ""
  upstream.setChatHandler((_requestBody, _requestObject, responseObject) => {
    responseObject.writeHead(200, { "content-type": "text/event-stream" })
    responseObject.write(frame("done"))
    responseObject.write(stopFrame())
    responseObject.end()
    sentPrompt = _requestBody.dialogueInput.prompt
  })
  const hooks = await LingxiPlugin({ magpie: { option: () => true } })
  const loader = await hooks.auth.loader(async () => ({ type: "api", key: basicToken({ secret: "bridge-test" }) }))
  const response = await loader.fetch(`${loader.baseURL}/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      model: "huoshan_deepseek_v4_1_flash",
      stream: false,
      messages: [{ role: "user", content: "读一下 a.txt" }],
      tools: clientTools,
    }),
  })
  assert.equal(response.status, 200)
  assert.match(sentPrompt, /Local tool bridge/)
  assert.match(sentPrompt, /read/)
  assert.match(sentPrompt, /file_path/)
  assert.match(sentPrompt, /edit_office_document/)
  assert.match(sentPrompt, /replacements/)
})

test("bridge: model marker becomes standard tool_calls with remapped args", async () => {
  upstream.setChatHandler((_requestBody, _requestObject, responseObject) => {
    responseObject.writeHead(200, { "content-type": "text/event-stream" })
    responseObject.write(frame('<tool_call>{"name":"read","arguments":{"path":"a.txt"}}</tool_call>'))
    responseObject.write(stopFrame())
    responseObject.end()
  })
  const hooks = await LingxiPlugin({ magpie: { option: () => true } })
  const loader = await hooks.auth.loader(async () => ({ type: "api", key: basicToken({ secret: "bridge-test" }) }))
  const response = await loader.fetch(`${loader.baseURL}/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      model: "huoshan_deepseek_v4_1_flash",
      stream: false,
      messages: [{ role: "user", content: "读一下 a.txt" }],
      tools: clientTools,
    }),
  })
  assert.equal(response.status, 200)
  const body = await response.json()
  assert.equal(body.choices[0].finish_reason, "tool_calls")
  assert.equal(body.choices[0].message.tool_calls[0].function.name, "read")
  assert.deepEqual(JSON.parse(body.choices[0].message.tool_calls[0].function.arguments), { file_path: "a.txt" })
})

test("bridge: works when switch is on by default", async () => {
  let sentPrompt = ""
  upstream.setChatHandler((_requestBody, _requestObject, responseObject) => {
    responseObject.writeHead(200, { "content-type": "text/event-stream" })
    responseObject.write(frame("done"))
    responseObject.write(stopFrame())
    responseObject.end()
    sentPrompt = _requestBody.dialogueInput.prompt
  })
  const hooks = await LingxiPlugin({ magpie: { option: () => undefined } })
  const loader = await hooks.auth.loader(async () => ({ type: "api", key: basicToken({ secret: "bridge-test" }) }))
  const response = await loader.fetch(`${loader.baseURL}/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      model: "huoshan_deepseek_v4_1_flash",
      stream: false,
      messages: [{ role: "user", content: "读一下 a.txt" }],
      tools: clientTools,
    }),
  })
  assert.equal(response.status, 200)
  assert.match(sentPrompt, /Local tool bridge/)
})
