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

const { extractToolCalls, MARKER_OPEN, MARKER_CLOSE } = await import("../src/tools.mjs")
const { prefixSummary } = await import("../src/summary.mjs")
const { runTurn } = await import("../src/chat.mjs")

const CALC_TOOL = {
  type: "function",
  function: { name: "calc", description: "计算", parameters: { type: "object", properties: { expr: { type: "string" } }, required: ["expr"] } },
}
const GOOD_BODY = '{"name":"calc","arguments":{"expr":"7*8"}}'

test("B2：两个独立包裹块各自解析成调用", () => {
  const parsed = extractToolCalls(`<tool_calls>${GOOD_BODY}</tool_calls><tool_calls>${GOOD_BODY}</tool_calls>`, [CALC_TOOL])
  assert.equal(parsed.calls.length, 2)
  assert.equal(parsed.text, "")
  for (const call of parsed.calls) assert.equal(JSON.parse(call.arguments).expr, "7*8")
})

test("B2：一个包裹块内两段裸 JSON 各自解析成调用", () => {
  const parsed = extractToolCalls(`<tool_calls>${GOOD_BODY}\n${GOOD_BODY}</tool_calls>`, [CALC_TOOL])
  assert.equal(parsed.calls.length, 2)
  assert.equal(parsed.text, "")
})

test("B2：单个裸 JSON 包裹仍解析成一个调用", () => {
  const parsed = extractToolCalls(`<tool_calls>${GOOD_BODY}</tool_calls>`, [CALC_TOOL])
  assert.equal(parsed.calls.length, 1)
})

test("B2：包裹层内两个标记仍解析成两个调用", () => {
  const wrapped = `<tool_calls>${MARKER_OPEN}${GOOD_BODY}${MARKER_CLOSE}${MARKER_OPEN}${GOOD_BODY}${MARKER_CLOSE}</tool_calls>`
  const parsed = extractToolCalls(wrapped, [CALC_TOOL])
  assert.equal(parsed.calls.length, 2)
})

test("B2：嵌套 arguments 对象在包裹展开后保持完整", () => {
  const nestedBody = '{"name":"calc","arguments":{"expr":"7*8","note":"含{括号}与\\"引号\\""}}'
  const parsed = extractToolCalls(`<tool_calls>${nestedBody}</tool_calls>`, [CALC_TOOL])
  assert.equal(parsed.calls.length, 1)
  assert.equal(JSON.parse(parsed.calls[0].arguments).note, '含{括号}与"引号"')
})

test("B2：正文提到包裹协议不被改写", () => {
  const sourceText = "这个协议用 <tool_calls> 包裹多个调用。不需要调用时别写。"
  const parsed = extractToolCalls(sourceText, [CALC_TOOL])
  assert.equal(parsed.calls.length, 0)
  assert.equal(parsed.text, sourceText)
})

test("B1：摘要流未收尾判为不可信返回空", async () => {
  fakeUpstream.setChatHandler((_requestBody, _requestObject, responseObject) => {
    responseObject.writeHead(200, { "content-type": "text/event-stream" })
    responseObject.write(frame("截断摘要前半段"))
    responseObject.end()
  })
  const summary = await prefixSummary({ authorization: `${TOKEN}#trunc19`, userId: "u-19", prefixText: "一段需要压缩的前文甲" })
  assert.equal(summary, "", "未收尾的摘要不得当成功返回")
  fakeUpstream.setChatHandler(null)
})

test("B1：收尾完整的摘要正常返回", async () => {
  fakeUpstream.setChatHandler((_requestBody, _requestObject, responseObject) => {
    responseObject.writeHead(200, { "content-type": "text/event-stream" })
    responseObject.write(frame("完整摘要要点"))
    responseObject.write(stopFrame())
    responseObject.end()
  })
  const summary = await prefixSummary({ authorization: `${TOKEN}#complete19`, userId: "u-19", prefixText: "一段需要压缩的前文乙" })
  assert.equal(summary, "完整摘要要点")
  fakeUpstream.setChatHandler(null)
})

test("B1：摘要截断时主请求改用显式省略提示而非半截背景", async () => {
  fakeUpstream.setChatHandler((requestBody, _requestObject, responseObject) => {
    responseObject.writeHead(200, { "content-type": "text/event-stream" })
    const dialogueText = requestBody.dialogueInput.dialogue
    if (dialogueText.startsWith("把下面这段对话历史压缩")) {
      responseObject.write(frame("截断摘要前半段"))
      responseObject.end()
      return
    }
    responseObject.write(frame("正常回答"))
    responseObject.write(stopFrame())
    responseObject.end()
  })
  const messages = [
    { role: "user", content: `早期问题${"填".repeat(6000)}` },
    { role: "assistant", content: `早期回答${"填".repeat(6000)}` },
    { role: "user", content: "最新问题" },
  ]
  const result = await runTurn({ authorization: `${TOKEN}#chat19`, userId: "u-19", messages, budget: 2000, tools: [] })
  assert.ok(result.droppedChars > 0, "应触发裁剪")
  assert.ok(result.dialogue.includes("前文省略提示"), "摘要不可信时用显式省略提示")
  assert.ok(!result.dialogue.includes("前文摘要"), "不得把半截摘要当背景")
  assert.ok(!result.dialogue.includes("截断摘要前半段"), "半截摘要不得下发")
  assert.equal(result.text, "正常回答")
  fakeUpstream.setChatHandler(null)
})
