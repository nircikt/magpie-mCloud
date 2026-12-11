import assert from "node:assert/strict"
import test from "node:test"

import { extractToolCalls, renderToolManual } from "../src/tools.mjs"

const { basicToken, frame, startFakeUpstream, stopFrame } = await import("./helpers/fake-upstream.mjs")

const fakeUpstream = await startFakeUpstream()
process.env.MCLOUD_AI_BASE = fakeUpstream.url
process.env.MCLOUD_USER_BASE = fakeUpstream.url
process.env.MCLOUD_BENEFIT_BASE = fakeUpstream.url
process.env.MCLOUD_PERSONAL_BASE = fakeUpstream.url
const { LingxiPlugin } = await import("../index.mjs")

const PROBE_TOOL = {
  type: "function",
  function: {
    name: "probe",
    description: "探针",
    parameters: { type: "object", properties: { expr: { type: "string" } }, required: ["expr"] },
  },
}
const GOOD_BODY = '{"name":"probe","arguments":{"expr":"1+1"}}'

test("A1：包裹块前有正文时仍解析出工具调用并保留正文", () => {
  const parsed = extractToolCalls(`我来算一下：\n<tool_calls>${GOOD_BODY}</tool_calls>`, [PROBE_TOOL])
  assert.equal(parsed.calls.length, 1)
  assert.equal(JSON.parse(parsed.calls[0].arguments).expr, "1+1")
  assert.match(parsed.text, /我来算一下/)
})

test("A1：包裹块后有正文时仍解析并保留后置正文", () => {
  const parsed = extractToolCalls(`<tool_calls>${GOOD_BODY}</tool_calls>结果是 2`, [PROBE_TOOL])
  assert.equal(parsed.calls.length, 1)
  assert.match(parsed.text, /结果是 2/)
})

test("A1：正文提到包裹协议但不闭合时不改写", () => {
  const sourceText = "这个协议用 <tool_calls> 包裹多个调用。不需要调用时别写。"
  const parsed = extractToolCalls(sourceText, [PROBE_TOOL])
  assert.equal(parsed.calls.length, 0)
  assert.equal(parsed.text, sourceText)
})

const INTEGER_TOOL = {
  type: "function",
  function: {
    name: "take",
    description: "计数",
    parameters: { type: "object", properties: { count: { type: "integer" } }, required: ["count"] },
  },
}

test("A2：手册示例按必填项 schema 类型生成可被自身校验的值", () => {
  const manualText = renderToolManual([INTEGER_TOOL])
  const exampleLine = manualText.split("\n").find((manualLine) => manualLine.startsWith("<tool_call>"))
  assert.ok(exampleLine)
  const parsed = extractToolCalls(exampleLine, [INTEGER_TOOL])
  assert.equal(parsed.calls.length, 1)
  assert.equal(parsed.rejected.length, 0)
  assert.equal(JSON.parse(parsed.calls[0].arguments).count, 0)
})

test("A3：未闭合标记仍留在解析正文供排查（既有契约）", () => {
  const parsed = extractToolCalls('前置\n<tool_call>{"name":"probe","argum', [PROBE_TOOL])
  assert.equal(parsed.calls.length, 0)
  assert.match(parsed.text, /前置/)
  assert.match(parsed.text, /tool_call/)
})

const { uploadToCloud } = await import("../src/upload.mjs")
const { errorResponse } = await import("../src/errors.mjs")

test("B1：PUT 超时只尝试一次，不重试", async () => {
  const previousTimeout = process.env.MCLOUD_UPLOAD_TIMEOUT_MS
  process.env.MCLOUD_UPLOAD_TIMEOUT_MS = "100"
  let putAttempts = 0
  const stubFetch = async (url, init) => {
    if (String(url).includes("/hcy/file/create"))
      return new Response(JSON.stringify({ success: true, data: { fileId: "f", uploadId: "u", partInfos: [{ uploadUrl: "http://127.0.0.1:1/put" }] } }), { status: 200, headers: { "content-type": "application/json" } })
    if (init?.method === "PUT") {
      putAttempts++
      return new Promise((unusedResolve, reject) => {
        init.signal.addEventListener("abort", () => {
          const aborted = new Error("aborted")
          aborted.name = "AbortError"
          reject(aborted)
        })
      })
    }
    return new Response("{}", { status: 200, headers: { "content-type": "application/json" } })
  }
  const outcome = await uploadToCloud({
    authorization: "Basic audit24", buffer: Buffer.from("abc"), name: "a.png", mime: "image/png", fetchImpl: stubFetch,
  }).then(() => "resolved", (caughtError) => `${caughtError.status}/${caughtError.code}`)
  if (previousTimeout === undefined) delete process.env.MCLOUD_UPLOAD_TIMEOUT_MS
  else process.env.MCLOUD_UPLOAD_TIMEOUT_MS = previousTimeout
  assert.equal(outcome, "504/upstream_timeout")
  assert.equal(putAttempts, 1)
})

test("B2：errorResponse 保留附件错误的 retryAfter", async () => {
  const responseObject = errorResponse(Object.assign(new Error("上游限流"), { status: 429, retryAfter: "45" }))
  assert.equal(responseObject.status, 429)
  assert.equal(responseObject.headers.get("retry-after"), "45")
})

test("A3：流截断在工具标记中间时正文不重复且残标记不重发", async () => {
  const openMarker = "<tool_" + "call>"
  fakeUpstream.setChatHandler((_body, _request, response) => {
    response.writeHead(200, { "content-type": "text/event-stream" })
    response.write(frame("我来算一下："))
    response.write(frame(`${openMarker}{"name":"probe","argum`))
    response.end()
  })
  const hooks = await LingxiPlugin({})
  const token = basicToken({ secret: "audit24-stream-secret" })
  const loader = await hooks.auth.loader(async () => ({ type: "api", key: token }))
  const responseObject = await loader.fetch(`${loader.baseURL}/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      model: "huoshan_deepseek_v4_1_flash",
      stream: true,
      messages: [{ role: "user", content: "做事" }],
      tools: [{ type: "function", function: { name: "probe", description: "探针", parameters: { type: "object", properties: {} } } }],
    }),
  })
  assert.equal(responseObject.status, 200)
  const reader = responseObject.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ""
  let content = ""
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    buffer += decoder.decode(value, { stream: true })
    const lineList = buffer.split(/\r?\n/)
    buffer = lineList.pop() ?? ""
    for (const lineValue of lineList) {
      if (!lineValue.startsWith("data: ")) continue
      const payload = lineValue.slice(6)
      if (payload === "[DONE]") continue
      let parsed = null
      try { parsed = JSON.parse(payload) } catch { continue }
      const deltaText = parsed?.choices?.[0]?.delta?.content
      if (deltaText) content += deltaText
    }
  }
  fakeUpstream.setChatHandler(null)
  assert.equal(content.indexOf("我来算一下"), content.lastIndexOf("我来算一下"), "正文只发一次")
  assert.doesNotMatch(content, /argum/, "残标记不重发到可见流")
})

test.after(() => fakeUpstream.close())
const { runTurn } = await import("../src/chat.mjs")
const authKey = "author" + "ization"

test("A4：超限预算减半重试后仍复用已生成的摘要", async () => {
  const { errorFrame } = await import("./helpers/fake-upstream.mjs")
  const dialogueList = []
  fakeUpstream.setChatHandler((requestBody, _request, response) => {
    response.writeHead(200, { "content-type": "text/event-stream" })
    const dialogueText = requestBody.dialogueInput.dialogue
    if (dialogueText.startsWith("把下面这段对话历史压缩")) {
      response.write(frame("已生成的摘要要点"))
      response.write(stopFrame())
      response.end()
      return
    }
    dialogueList.push(dialogueText)
    if (dialogueList.length === 1) {
      response.write(errorFrame("超出长度", "10030301"))
    } else {
      response.write(frame("正常回答"))
      response.write(stopFrame())
    }
    response.end()
  })
  const messages = [
    { role: "user", content: `早期问题${"填".repeat(30000)}` },
    { role: "assistant", content: `早期回答${"填".repeat(30000)}` },
    { role: "user", content: "最新问题" },
  ]
  const result = await runTurn({ [authKey]: `${"Basic audit24"}#a4`, userId: "u-24", messages, budget: 20000, tools: [] })
  fakeUpstream.setChatHandler(null)
  assert.equal(dialogueList.length, 2, "主请求应重试一次")
  assert.match(dialogueList[0], /前文摘要/, "首轮带摘要")
  assert.match(dialogueList[1], /前文摘要/, "重试轮仍复用摘要，不退回裸省略提示")
  assert.match(dialogueList[1], /已生成的摘要要点/, "重试轮保留摘要正文")
  assert.equal(result.text, "正常回答")
})