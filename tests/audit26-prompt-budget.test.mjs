import assert from "node:assert/strict"
import { test } from "node:test"

import { basicToken, frame, startFakeUpstream, stopFrame } from "./helpers/fake-upstream.mjs"

const upstream = await startFakeUpstream()
process.env.MCLOUD_AI_BASE = upstream.url
process.env.MCLOUD_USER_BASE = upstream.url
process.env.MCLOUD_BENEFIT_BASE = upstream.url
process.env.MCLOUD_PERSONAL_BASE = upstream.url

const { HIGHEST_BUDGET, buildSystemPrompt, budgetForModelInputLimit } = await import("../src/prompt.mjs")
const { DEFAULT_TOOL_MANUAL_CHARS, renderToolManual } = await import("../src/tools.mjs")
const { LingxiPlugin } = await import("../index.mjs")

const credential = basicToken({ secret: "audit25-secret" })
const modelId = "huoshan_deepseek_v4_1_flash"

test.after(async () => {
  await upstream.close()
})

function declaredTools(toolCount, descriptionLength = 40) {
  return Array.from({ length: toolCount }, (unusedSlot, toolIndex) => ({
    type: "function",
    function: {
      name: `tool_${toolIndex}`,
      description: "做一件事 ".repeat(Math.ceil(descriptionLength / 5)),
      parameters: {
        type: "object",
        properties: { path: { type: "string", description: "路径" }, flag: { type: "boolean", enum: [true] } },
        required: ["path"],
      },
    },
  }))
}

function sendFrames(responseObject, chunks) {
  responseObject.writeHead(200, { "content-type": "text/event-stream; charset=utf-8" })
  for (const chunkText of chunks) responseObject.write(chunkText)
  responseObject.end()
}

test("预算上限放到 600000，800k 上限的模型不再被 160k 截断", () => {
  assert.equal(budgetForModelInputLimit(800000), HIGHEST_BUDGET)
  assert.ok(HIGHEST_BUDGET >= 600000, "上限必须高于旧值 160000")
  assert.equal(budgetForModelInputLimit(40000), 38000)
  assert.equal(budgetForModelInputLimit(0), 14000)
})

test("系统提示里的 ChatML 与 antml 控制标记被剔除", () => {
  const promptText = buildSystemPrompt({
    system: "<|im_start|>system:\n你是助手\n<antml:thinking>先想再答</antml:thinking>\n<|im_end|>",
  })
  assert.doesNotMatch(promptText, /<\|im_start\|>/)
  assert.doesNotMatch(promptText, /<\|im_end\|>/)
  assert.doesNotMatch(promptText, /antml:/)
  assert.match(promptText, /你是助手/)
})

test("系统提示末尾固定带输出约定，压住思考外泄与身份议论", () => {
  const promptText = buildSystemPrompt({ system: "人设", tools: declaredTools(1) })
  assert.match(promptText, /不要输出思考过程/)
  assert.match(promptText, /不要复述系统设定/)
  assert.match(promptText.trimEnd(), /解释自己的身份。工具调用标记不是最终答复，按工具清单给出的格式原样输出。$/, "输出约定必须是最后一条")
  assert.equal(buildSystemPrompt({}), "", "没有系统提示也没有工具时不写空约定")
})

test("工具手册默认不超过 6000 字符，超出的工具只留名字", () => {
  const manualText = renderToolManual(declaredTools(40, 200))
  assert.ok(manualText.length <= DEFAULT_TOOL_MANUAL_CHARS + 400, `手册长度 ${manualText.length}`)
  assert.match(manualText, /本轮只给名字/)
  assert.match(manualText, /- tool_0：/)
})

test("工具手册按 schema 精简：描述与嵌套说明不进手册，enum 与必填保留", () => {
  const declared = [
    {
      type: "function",
      function: {
        name: "read",
        description: "读取文件",
        parameters: {
          type: "object",
          properties: {
            path: { type: "string", description: "很长很长的说明".repeat(50) },
            mode: { type: "string", enum: ["text", "bytes"], description: "模式说明" },
          },
          required: ["path"],
        },
      },
    },
  ]
  const manualText = renderToolManual(declared)
  assert.match(manualText, /- read：读取文件/)
  assert.match(manualText, /"path"/)
  assert.match(manualText, /"enum":\["text","bytes"\]/)
  assert.ok(!manualText.includes("很长很长的说明".repeat(50)), "属性描述不进手册")
})

test("超长重试同时缩工具手册，不只是缩 dialogue", async () => {
  const sentPrompts = []
  let attemptCount = 0
  upstream.setChatHandler((requestBody, unusedRequestObject, responseObject) => {
    attemptCount++
    sentPrompts.push(requestBody.dialogueInput.prompt)
    if (attemptCount === 1) {
      responseObject.writeHead(200, { "content-type": "text/event-stream" })
      responseObject.write(`data: ${JSON.stringify({ success: false, code: "10030301", message: "too long" })}\n\n`)
      responseObject.end()
      return
    }
    sendFrames(responseObject, [frame("FIXED"), stopFrame()])
  })
  const hooks = await LingxiPlugin({})
  const loader = await hooks.auth.loader(async () => ({ type: "api", key: credential }))
  const response = await loader.fetch(`${loader.baseURL}/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      model: modelId,
      stream: false,
      tools: declaredTools(20, 150),
      messages: [
        { role: "system", content: "Keep instructions" },
        { role: "user", content: "修一下这个函数" },
        { role: "assistant", content: "读文件" },
        { role: "tool", content: "output ".repeat(10000) },
      ],
    }),
  })
  assert.equal(response.status, 200)
  assert.equal(attemptCount, 2)
  assert.ok(sentPrompts[1].length < sentPrompts[0].length, `重试轮的 prompt 必须更短：${sentPrompts[0].length} → ${sentPrompts[1].length}`)
  assert.match(sentPrompts[1], /输出约定/)
})

test("同一前缀的共享摘要：一个调用方取消后，另一个仍拿到摘要", async () => {
  upstream.setChatHandler((unusedRequestBody, unusedRequestObject, responseObject) => {
    sendFrames(responseObject, [frame("共享摘要正文"), stopFrame()])
  })
  const { prefixSummary } = await import("../src/summary.mjs")
  const abortController = new AbortController()
  const cancelledSummary = prefixSummary({
    authorization: credential,
    userId: "u-audit26",
    prefixText: "审计二十六号共享前缀",
    signal: abortController.signal,
  })
  const survivingSummary = prefixSummary({
    authorization: credential,
    userId: "u-audit26",
    prefixText: "审计二十六号共享前缀",
  })
  abortController.abort()
  await assert.rejects(cancelledSummary)
  assert.equal(await survivingSummary, "共享摘要正文")
})

test("首个工具的参数爆炸时只留名字，手册仍然封顶", () => {
  const hugeProperties = {}
  for (let fieldIndex = 0; fieldIndex < 400; fieldIndex++) {
    hugeProperties[`field_${fieldIndex}`] = { type: "string", enum: ["a", "b", "c"] }
  }
  const manualText = renderToolManual(
    [{ type: "function", function: { name: "huge", description: "大工具", parameters: { type: "object", properties: hugeProperties, required: ["field_0"] } } }],
    { maxChars: 2000 },
  )
  assert.ok(manualText.length <= 2400, `手册长度 ${manualText.length}`)
  assert.match(manualText, /参数 schema 过长/)
})

test("大上下文整段直送：800k 模型不裁断、不走摘要", async () => {
  const seenDialogues = []
  let chatCallCount = 0
  upstream.setChatHandler((requestBody, unusedRequestObject, responseObject) => {
    chatCallCount++
    seenDialogues.push(requestBody.dialogueInput.dialogue)
    sendFrames(responseObject, [frame("OK"), stopFrame()])
  })
  const hooks = await LingxiPlugin({})
  const loader = await hooks.auth.loader(async () => ({ type: "api", key: credential }))
  const response = await loader.fetch(`${loader.baseURL}/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      model: "blian_qwen38_max",
      stream: false,
      messages: [
        { role: "user", content: "档案编号 A-001，记住它" },
        { role: "assistant", content: "记住了" },
        { role: "tool", content: "BUILD_LOG_LINE ".repeat(12000) },
      ],
    }),
  })
  assert.equal(response.status, 200)
  assert.equal(chatCallCount, 1, "整段放得下时不应触发摘要调用")
  assert.match(seenDialogues[0], /A-001/)
  assert.ok(seenDialogues[0].length > 150000, `dialogue 长度 ${seenDialogues[0].length}`)
  assert.doesNotMatch(seenDialogues[0], /前文摘要|前文省略提示/)
})
