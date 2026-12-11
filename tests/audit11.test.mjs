import assert from "node:assert/strict"
import test, { after } from "node:test"

import { basicToken, frame, startFakeUpstream, stopFrame } from "./helpers/fake-upstream.mjs"

const fakeUpstream = await startFakeUpstream()
after(() => fakeUpstream.close())
process.env.MCLOUD_AI_BASE = fakeUpstream.url
process.env.MCLOUD_USER_BASE = fakeUpstream.url
process.env.MCLOUD_BENEFIT_BASE = fakeUpstream.url
process.env.MCLOUD_PERSONAL_BASE = fakeUpstream.url

const { buildDialogue, renderMessage } = await import("../src/prompt.mjs")
const { extractToolCalls } = await import("../src/tools.mjs")
const { parseFrame, readSse } = await import("../src/protocol.mjs")
const { errorResponse } = await import("../src/errors.mjs")
const { formatTokens } = await import("../src/usage.mjs")
const { positiveMs } = await import("../src/api.mjs")
const { parseBasic } = await import("../src/credential.mjs")
const { runTurn } = await import("../src/chat.mjs")
const { uploadToCloud } = await import("../src/upload.mjs")
const realFetch = globalThis.fetch

const MARKER_CLOSE = "<" + "/tool_call>"
const MARKER_OPEN = "<tool_call>"
const goodCall = (toolName, pathValue) =>
  `${MARKER_OPEN}${JSON.stringify({ name: toolName, arguments: { path: pathValue } })}${MARKER_CLOSE}`

const READ_TOOL = {
  type: "function",
  function: {
    name: "read_file",
    description: "读文件",
    parameters: { type: "object", properties: { path: { type: "string" } }, required: ["path"] },
  },
}

test("裸文本坏标记后面跟好标记：中间正文留住，好标记照常解析", () => {
  const sourceText = `我先看看。${MARKER_OPEN}read_file${MARKER_CLOSE}不过先说结论：这个文件没有问题。${goodCall("read_file", "a.txt")}`
  const parsed = extractToolCalls(sourceText, [READ_TOOL])
  assert.equal(parsed.calls.length, 1)
  assert.match(parsed.text, /不过先说结论：这个文件没有问题。/)
})

test("未闭合坏标记紧跟好标记：不泄漏原始标记，好标记照常解析", () => {
  const sourceText = `${MARKER_OPEN}{"name":"read_file"中间话${goodCall("read_file", "a.txt")}`
  const parsed = extractToolCalls(sourceText, [READ_TOOL])
  assert.equal(parsed.calls.length, 1)
  assert.ok(!parsed.text.includes("tool_call"), "原始标记不该漏进正文")
})

test("正文里提到 tool_calls 包裹协议不被改写", () => {
  const sourceText = "这个协议用 <tool_calls> 包裹多个调用。不需要调用时别写。"
  assert.equal(extractToolCalls(sourceText, [READ_TOOL]).text, sourceText)
})

test("参数值里的 tool_calls 字面量不被剥离", () => {
  const sourceText = `${MARKER_OPEN}${JSON.stringify({ name: "read_file", arguments: { path: "notes<tool_calls>.md" } })}${MARKER_CLOSE}`
  const parsed = extractToolCalls(sourceText, [READ_TOOL])
  assert.equal(JSON.parse(parsed.calls[0].arguments).path, "notes<tool_calls>.md")
})

test("参数值里嵌闭合标记不截断调用", () => {
  const sourceText = `${MARKER_OPEN}{"name":"read_file","arguments":{"path":"a${MARKER_CLOSE}b"}}${MARKER_CLOSE}`
  const parsed = extractToolCalls(sourceText, [READ_TOOL])
  assert.equal(parsed.calls.length, 1)
  assert.deepEqual(JSON.parse(parsed.calls[0].arguments), { path: `a${MARKER_CLOSE}b` })
})

test("没有声明工具时解析出拒绝而不是静默吞", () => {
  const parsed = extractToolCalls(`好的。${goodCall("read_file", "a.txt")}`, [])
  assert.equal(parsed.calls.length, 0)
  assert.equal(parsed.rejected.length, 1)
})

test("单条超长工具结果被截断并带省略提示，用户提问留住", () => {
  const messages = [
    { role: "user", content: "帮我读这个文件" },
    { role: "tool", tool_call_id: "call-1", name: "read_file", content: "字".repeat(300000) },
  ]
  const builtDialogue = buildDialogue(messages, { budget: 14000 })
  assert.ok(builtDialogue.length <= 14000, `实发 ${builtDialogue.length} 应不超过 14000`)
  assert.match(builtDialogue, /帮我读这个文件/)
  assert.match(builtDialogue, /字符被省略/)
})

test("单条超长用户提问按预算保留两端", () => {
  const longQuestion = "问".repeat(50000)
  const builtDialogue = buildDialogue([{ role: "user", content: longQuestion }], { budget: 14000 })
  assert.ok(builtDialogue.length <= 14000)
  assert.match(builtDialogue, /中间约/)
})

test("renderMessage 认扁平 tool_call 形状", () => {
  const renderedText = renderMessage({
    role: "assistant",
    content: null,
    tool_calls: [{ name: "read_file", arguments: { path: "a.txt" } }],
  })
  assert.match(renderedText, /read_file/)
  assert.match(renderedText, /a\.txt/)
})

test("renderMessage 坏 JSON 参数保留原文而不是清空", () => {
  const renderedText = renderMessage({
    role: "assistant",
    content: null,
    tool_calls: [{ function: { name: "read_file", arguments: "{坏掉的参数" } }],
  })
  assert.match(renderedText, /坏掉的参数/)
})

test("errorMessage 图片格式不支持当错误", () => {
  const parsedFrame = parseFrame(frame("x", { errorMessage: "当前图片格式不支持处理，请重新选择图片" }).slice(6, -2))
  assert.match(parsedFrame.error, /不支持/)
})

test("errorMessage 系统开小差当错误", () => {
  const parsedFrame = parseFrame(frame("x", { errorMessage: "系统开小差了，请稍后再问" }).slice(6, -2))
  assert.match(parsedFrame.error, /开小差/)
})

test("errorMessage 请求成功不当错误", () => {
  const parsedFrame = parseFrame(frame("x", { errorMessage: "请求成功" }).slice(6, -2))
  assert.equal(parsedFrame.error, "")
})

test("readSse 多行 data 拼成一个事件", async () => {
  const encoder = new TextEncoder()
  const sseText = 'data: {"success":true,"data":\ndata: {"flowResult":{"outContent":"甲"}}}\n\n'
  const responseBody = new ReadableStream({
    start(controller) {
      controller.enqueue(encoder.encode(sseText))
      controller.close()
    },
  })
  const receivedPayloads = []
  await readSse(responseBody, (ssePayload) => receivedPayloads.push(ssePayload))
  assert.equal(receivedPayloads.length, 1)
  assert.equal(parseFrame(receivedPayloads[0]).text, "甲")
})

test("readSse 裸回车也当行分隔", async () => {
  const encoder = new TextEncoder()
  const responseBody = new ReadableStream({
    start(controller) {
      controller.enqueue(encoder.encode('data: {"a":1}\r\rdata: {"b":2}\r\r'))
      controller.close()
    },
  })
  const receivedPayloads = []
  await readSse(responseBody, (ssePayload) => receivedPayloads.push(ssePayload))
  assert.deepEqual(receivedPayloads, ['{"a":1}', '{"b":2}'])
})

test("upstream_truncated 带 502 状态仍归到截断码", () => {
  const responseObject = errorResponse({ message: "上游提前断开", status: 502, code: "upstream_truncated" })
  assert.equal(responseObject.status, 502)
})

test("formatTokens 空值显示双横线", () => {
  assert.equal(formatTokens(""), "--")
  assert.equal(formatTokens(null), "--")
  assert.equal(formatTokens(undefined), "--")
  assert.equal(formatTokens(0), "0")
})

test("positiveMs 超大值钳到定时器上限", () => {
  assert.equal(positiveMs("2147483648", 30000), 2147483647)
  assert.equal(positiveMs("0", 30000), 30000)
  assert.equal(positiveMs("abc", 30000), 30000)
})

test("多行粘贴优先认第一行完整令牌而不是拼接", () => {
  const firstToken = "Basic " + Buffer.from("mobile:13800138000:aaaabbbbccccdddd").toString("base64")
  const secondLine = Buffer.from("mobile:13900139000:eeeeffffgggghhhh").toString("base64")
  const parsedCredential = parseBasic(`${firstToken}\n${secondLine}`)
  assert.equal(parsedCredential.account, "13800138000")
  assert.equal(parsedCredential.token, "aaaabbbbccccdddd")
})

test("缺填充的 base64 令牌补齐后仍能认", () => {
  const fullPayload = Buffer.from("mobile:13800138000:abcdef123456").toString("base64")
  const unpaddedPayload = fullPayload.replace(/=+$/, "")
  const parsedCredential = parseBasic(`Basic ${unpaddedPayload}`)
  assert.ok(parsedCredential, "补齐填充后应能解析")
  assert.equal(parsedCredential.account, "13800138000")
})

const TOKEN = basicToken({ phone: "13800138000", secret: "chat00001" })

test("无工具请求里模型输出标记：正文带提示且不算调用", async () => {
  fakeUpstream.setChatHandler((_requestBody, _requestObject, responseObject) => {
    responseObject.writeHead(200, { "content-type": "text/event-stream; charset=utf-8" })
    responseObject.write(frame(`好的。${goodCall("read_file", "a.txt")}`))
    responseObject.write(stopFrame())
    responseObject.end()
  })
  const turnResult = await runTurn({
    authorization: TOKEN,
    userId: "u1",
    messages: [{ role: "user", content: "你好" }],
    tools: [],
    fetchImpl: realFetch,
  })
  assert.equal(turnResult.toolCalls.length, 0)
  assert.match(turnResult.text, /没有声明工具/)
})

test("有调用又有拒绝时正文说明几个没执行", async () => {
  fakeUpstream.setChatHandler((_requestBody, _requestObject, responseObject) => {
    responseObject.writeHead(200, { "content-type": "text/event-stream; charset=utf-8" })
    responseObject.write(frame(`${goodCall("read_file", "a.txt")}${goodCall("不存在的工具", "b.txt")}`))
    responseObject.write(stopFrame())
    responseObject.end()
  })
  const turnResult = await runTurn({
    authorization: TOKEN,
    userId: "u1",
    messages: [{ role: "user", content: "读文件" }],
    tools: [READ_TOOL],
    fetchImpl: realFetch,
  })
  assert.equal(turnResult.toolCalls.length, 1)
  assert.match(turnResult.text, /另有 1 个工具调用没有执行/)
})

test("并发上传同一文件只创建一次", async () => {
  fakeUpstream.setUploadRapid(true)
  const sharedBuffer = Buffer.from(`并发去重唯一内容 ${Math.random()}`)
  const [firstResult, secondResult] = await Promise.all([
    uploadToCloud({ authorization: TOKEN, buffer: sharedBuffer, name: "dedup.txt", fetchImpl: realFetch }),
    uploadToCloud({ authorization: TOKEN, buffer: sharedBuffer, name: "dedup.txt", fetchImpl: realFetch }),
  ])
  assert.equal(firstResult.fileId, secondResult.fileId)
  const createCalls = fakeUpstream.uploads().filter((requestRecord) => requestRecord.path === "/hcy/file/create")
  assert.equal(createCalls.length, 1, "并并并发同文件只应有一次 create")
})

test("上传空文件报 400", async () => {
  await assert.rejects(
    () => uploadToCloud({ authorization: TOKEN, buffer: Buffer.alloc(0), name: "empty.txt", fetchImpl: realFetch }),
    (caughtError) => caughtError.status === 400,
  )
})