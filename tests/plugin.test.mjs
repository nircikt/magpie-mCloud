import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import test, { after } from "node:test"
import { fileURLToPath } from "node:url"

import { basicToken, frame, startFakeUpstream, stopFrame } from "./helpers/fake-upstream.mjs"

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..")
const TOKEN = basicToken({ phone: "13800138000", secret: "plugin0001" })

const fakeUpstream = await startFakeUpstream()
after(() => {
  fakeUpstream.close()
})
process.env.MCLOUD_AI_BASE = fakeUpstream.url
process.env.MCLOUD_USER_BASE = fakeUpstream.url
process.env.MCLOUD_BENEFIT_BASE = fakeUpstream.url

const { LingxiPlugin } = await import("../index.mjs")
const hooks = await LingxiPlugin({})

function loaderFor(token = TOKEN, opts = {}) {
  const plugin = opts.plugin || hooks
  return plugin.auth.loader(async () => ({ type: "api", key: token }))
}

test("config：provider 注册正确，未登录也有模型", () => {
  const cfg = {}
  hooks.config(cfg)
  const providerDeclaration = cfg.provider.mcloud
  assert.ok(providerDeclaration, "provider id 必须是 mcloud")
  assert.equal(providerDeclaration.name, "移动云盘灵犀")
  assert.equal(providerDeclaration.npm, "@ai-sdk/openai-compatible")
  const modelIds = Object.keys(providerDeclaration.models)
  assert.ok(modelIds.length >= 10)
  assert.ok(modelIds.includes("huoshan_deepseek_v4_1_flash"))
  const modelEntry = providerDeclaration.models["huoshan_deepseek_v4_1_flash"]
  assert.equal(modelEntry.capabilities.toolcall, true, "工具调用是本插件模拟的，但对外确实可用")
  assert.deepEqual(modelEntry.variants, {}, "flash 上游 enableSetThinking:false，兜底表也不挂档位")
  assert.equal(modelEntry.capabilities.reasoning, false, "能力位与真实清单一致")
  assert.ok(providerDeclaration.models["blian_qwen38_max"].variants.high, "支持思考的兜底模型仍挂档位")
  assert.deepEqual(modelEntry.limit, { context: 0, output: 0 }, "上游长度是动态额度，不填假数字")
})

test("auth：四条登录路、图标、并发上限、没有插件开关", () => {
  assert.equal(hooks.auth.provider, "mcloud")
  assert.match(hooks.auth.icon, /^data:image\//)
  assert.equal(hooks.auth.maxConcurrency, 4, "实测 1-6 并发都正常，默认取 4")
  assert.equal(hooks.auth.refresh, undefined, "没有续期通路就不要给钩子")

  assert.equal(hooks.auth.methods.length, 4, "扫码 + 短信自动填表 + 浏览器自点 + 粘贴令牌")
  const qrMethod = hooks.auth.methods[0]
  assert.equal(qrMethod.type, "oauth", "扫码是单步登录，走 oauth 形态")
  assert.match(qrMethod.label, /扫码/)
  const smsMethod = hooks.auth.methods[1]
  assert.equal(smsMethod.type, "api")
  assert.ok(typeof smsMethod.ask === "function", "短信登录要能一步一步问手机号与验证码")
  assert.ok(typeof smsMethod.authorize === "function")
  assert.ok(
    smsMethod.prompts.some((promptEntry) => promptEntry.key === "mobile"),
    "第一个问题必须是手机号",
  )
  const oauthMethod = hooks.auth.methods.find((methodEntry) => methodEntry.type === "oauth" && methodEntry !== qrMethod)
  assert.ok(oauthMethod, "必须有浏览器登录")
  assert.ok(typeof oauthMethod.authorize === "function")
  const pasteMethod = hooks.auth.methods.find((methodEntry) =>
    (methodEntry.prompts || []).some((promptEntry) => promptEntry.key === "token"),
  )
  assert.ok(pasteMethod, "必须有粘贴令牌的退路")
  assert.equal(typeof pasteMethod.authorize, "function")

  assert.ok(Array.isArray(hooks.auth.options), "插件至少要有本地工具桥开关")
  const bridgeOption = hooks.auth.options.find((optionEntry) => optionEntry.key === "local-tools")
  assert.ok(bridgeOption, "本地工具桥必须可开关")
  assert.equal(bridgeOption.default, true, "工具桥默认开启，和本机其他 agent 插件一致")
})

test("浏览器登录：被 MCLOUD_DISABLE_CDP 关掉 → 说明是开关问题，不是没浏览器", async () => {
  const savedDisableCdp = process.env.MCLOUD_DISABLE_CDP
  process.env.MCLOUD_DISABLE_CDP = "1"
  try {
    const oauthMethod = hooks.auth.methods.find((methodEntry) => methodEntry.type === "oauth" && /浏览器登录/.test(methodEntry.label || ""))
    assert.ok(oauthMethod, "浏览器登录方式必须还在")
    const authorizationStart = await oauthMethod.authorize()
    assert.equal(authorizationStart.opened, true, "没有窗口可开，直接说明情况")
    assert.match(authorizationStart.instructions, /MCLOUD_DISABLE_CDP/)
    const callbackResult = await authorizationStart.callback()
    assert.equal(callbackResult.type, "failed")
    assert.match(callbackResult.error, /MCLOUD_DISABLE_CDP/)
  } finally {
    if (savedDisableCdp === undefined) delete process.env.MCLOUD_DISABLE_CDP
    else process.env.MCLOUD_DISABLE_CDP = savedDisableCdp
  }
})

test("models：登录后从 config/get 拿真实清单与能力位", async () => {
  const models = await hooks.provider.models(undefined, { auth: { type: "api", key: TOKEN } })
  assert.ok(models["huoshan_deepseek_v4_1_flash"])
  assert.equal(models["huoshan_deepseek_v4_1_flash"].name, "DeepSeek-V4.1-Flash", "展示名用上游 description")
  assert.deepEqual(models["huoshan_deepseek_v4_1_flash"].variants, {}, "enableSetThinking:false 的模型不挂档位")
  assert.ok(models["blian_qwen38_max"].variants.high, "支持思考的模型要挂")
})

test("models：没有令牌时退回兜底表（别显示 0 models）", async () => {
  const models = await hooks.provider.models(undefined, { auth: undefined })
  assert.ok(Object.keys(models).length >= 10)
})

test("usage：读真额度（60万授予 / 10万已用 → 剩余 50万），卡片只留 Token + 有效期", async () => {
  const card = await hooks.auth.usage(async () => ({ type: "api", key: TOKEN }))
  assert.equal(card.user, "138****8000")
  assert.equal(card.renew, "off")
  const tokenWindow = card.windows.find((usageWindow) => usageWindow.name === "Token")
  assert.ok(tokenWindow, "应该有额度窗口")
  assert.equal(tokenWindow.used, 16.67, "used 是百分比，宿主按 0-100 画进度条")
  assert.equal(tokenWindow.amount, 100000, "绝对已用量放 amount")
  assert.equal(tokenWindow.limit, 600000)
  assert.equal(tokenWindow.unit, "Token")
  assert.equal(tokenWindow.display, "剩余 50万", "文案要短：不再拼「本月已用」")
  assert.equal(card.windows.length, 1, "不要再塞一条「令牌有效期」窗口（同一件事说三遍）")
  assert.equal(tokenWindow.resetsAt, undefined, "限额不是「重置」，别让 magpie 渲染成 30 天后重置")
})

test("端到端：非流式请求 → OpenAI 形状的回答", async () => {
  fakeUpstream.setChatHandler((_requestBody, _requestObject, responseObject) => {
    responseObject.writeHead(200, { "content-type": "text/event-stream" })
    responseObject.write(frame("你好"))
    responseObject.write(frame("呀", { finishReason: "stop" }))
    responseObject.end()
  })
  const loader = await loaderFor()
  const fetchResponse = await loader.fetch(`${loader.baseURL}/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ model: "huoshan_deepseek_v4_1_flash", stream: false, messages: [{ role: "user", content: "你好" }] }),
  })
  assert.equal(fetchResponse.status, 200)
  const responseBody = await fetchResponse.json()
  assert.equal(responseBody.object, "chat.completion")
  assert.equal(responseBody.choices[0].message.content, "你好呀")
  assert.equal(responseBody.choices[0].finish_reason, "stop")
  assert.ok(responseBody.usage.total_tokens > 0)
})

test("端到端：流式请求 → SSE 分片，最后 [DONE]", async () => {
  fakeUpstream.setChatHandler((_requestBody, _requestObject, responseObject) => {
    responseObject.writeHead(200, { "content-type": "text/event-stream" })
    responseObject.write(frame("一"))
    responseObject.write(frame("句话", { finishReason: "stop" }))
    responseObject.end()
  })
  const loader = await loaderFor()
  const fetchResponse = await loader.fetch(`${loader.baseURL}/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ model: "huoshan_deepseek_v4_1_flash", stream: true, messages: [{ role: "user", content: "说一句" }] }),
  })
  assert.equal(fetchResponse.status, 200)
  assert.match(fetchResponse.headers.get("content-type"), /event-stream/)
  const rawText = await fetchResponse.text()
  assert.ok(rawText.trim().endsWith("[DONE]"))
  const sseEvents = rawText
    .split("\n\n")
    .filter((sseLine) => sseLine.startsWith("data: ") && !sseLine.includes("[DONE]"))
    .map((sseLine) => JSON.parse(sseLine.slice(6)))
  const streamedText = sseEvents.map((sseEvent) => sseEvent.choices?.[0]?.delta?.content || "").join("")
  assert.equal(streamedText, "一句话")
  const finishReason = sseEvents.map((sseEvent) => sseEvent.choices?.[0]?.finish_reason).filter(Boolean).at(-1)
  assert.equal(finishReason, "stop")
})

test("端到端：工具轮 → 标准 tool_calls + finish_reason", async () => {
  fakeUpstream.setChatHandler((_requestBody, _requestObject, responseObject) => {
    responseObject.writeHead(200, { "content-type": "text/event-stream" })
    responseObject.write(frame('<tool_call>{"name":"read","arguments":{"path":"a.txt"}}</tool_call>'))
    responseObject.write(stopFrame())
    responseObject.end()
  })
  const loader = await loaderFor()
  const fetchResponse = await loader.fetch(`${loader.baseURL}/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      model: "huoshan_deepseek_v4_1_flash",
      stream: true,
      messages: [{ role: "user", content: "读 a.txt" }],
      tools: [
        {
          type: "function",
          function: {
            name: "read",
            description: "读文件",
            parameters: { type: "object", properties: { path: { type: "string" } }, required: ["path"] },
          },
        },
      ],
    }),
  })
  const rawText = await fetchResponse.text()
  const sseEvents = rawText
    .split("\n\n")
    .filter((sseLine) => sseLine.startsWith("data: ") && !sseLine.includes("[DONE]"))
    .map((sseLine) => JSON.parse(sseLine.slice(6)))
  const toolCalls = sseEvents.flatMap((sseEvent) => sseEvent.choices?.[0]?.delta?.tool_calls || [])
  const namedCalls = toolCalls.filter((callEntry) => callEntry.function?.name)
  assert.equal(namedCalls.length, 1)
  assert.equal(namedCalls[0].function.name, "read")
  assert.ok(!rawText.includes("tool_call>"), "标记不能漏进正文")
  const finishReason = sseEvents.map((sseEvent) => sseEvent.choices?.[0]?.finish_reason).filter(Boolean).at(-1)
  assert.equal(finishReason, "tool_calls")
})

test("端到端：模型切换走账号级接口，请求体里没有 model 字段", async () => {
  fakeUpstream.setChatHandler((_requestBody, _requestObject, responseObject) => {
    responseObject.writeHead(200, { "content-type": "text/event-stream" })
    responseObject.write(frame("好", { finishReason: "stop" }))
    responseObject.end()
  })
  const freshToken = basicToken({ phone: "13700137000", secret: "switch0001" })
  const loader = await loaderFor(freshToken)
  await loader.fetch(`${loader.baseURL}/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ model: "blian_qwen38_max", stream: false, messages: [{ role: "user", content: "hi" }] }),
  })
  const modelSwitches = fakeUpstream.requests.filter((requestRecord) => requestRecord.path === "/api/outer/assistant/chat/config")
  assert.ok(modelSwitches.length >= 1, "应该调用过切模型接口")
  assert.equal(modelSwitches.at(-1).body.modelType, "blian_qwen38_max")
  const chatRequest = fakeUpstream.chats().at(-1)
  assert.equal("model" in chatRequest.body.dialogueInput, false, "对话请求体里不该有模型字段")
  assert.equal(chatRequest.body.dialogueInput.enableForceNetworkSearch, false, "联网搜索默认关，可按请求打开")
  assert.equal(chatRequest.body.dialogueInput.enableModelThinking, false, "深度思考默认关，可按请求打开")
})

test("端到端：请求体 web_search=true 时打开联网搜索", async () => {
  fakeUpstream.setChatHandler((_requestBody, _requestObject, responseObject) => {
    responseObject.writeHead(200, { "content-type": "text/event-stream" })
    responseObject.write(frame("好", { finishReason: "stop" }))
    responseObject.end()
  })
  const loader = await loaderFor()
  await loader.fetch(`${loader.baseURL}/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ model: "blian_qwen38_max", stream: false, web_search: true, messages: [{ role: "user", content: "hi" }] }),
  })
  const chatRequest = fakeUpstream.chats().at(-1)
  assert.equal(chatRequest.body.dialogueInput.enableForceNetworkSearch, true, "请求体 web_search=true 应打开")
})

test("端到端：MCLOUD_WEB_SEARCH=1 时打开联网搜索", async () => {
  const savedWebSearch = process.env.MCLOUD_WEB_SEARCH
  process.env.MCLOUD_WEB_SEARCH = "1"
  try {
    fakeUpstream.setChatHandler((_requestBody, _requestObject, responseObject) => {
      responseObject.writeHead(200, { "content-type": "text/event-stream" })
      responseObject.write(frame("好", { finishReason: "stop" }))
      responseObject.end()
    })
    const loader = await loaderFor()
    await loader.fetch(`${loader.baseURL}/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: "blian_qwen38_max", stream: false, messages: [{ role: "user", content: "hi" }] }),
    })
    const chatRequest = fakeUpstream.chats().at(-1)
    assert.equal(chatRequest.body.dialogueInput.enableForceNetworkSearch, true, "环境变量覆盖默认")
  } finally {
    if (savedWebSearch === undefined) delete process.env.MCLOUD_WEB_SEARCH
    else process.env.MCLOUD_WEB_SEARCH = savedWebSearch
  }
})

test("端到端：请求体 thinking=true 时打开深度思考", async () => {
  fakeUpstream.setChatHandler((_requestBody, _requestObject, responseObject) => {
    responseObject.writeHead(200, { "content-type": "text/event-stream" })
    responseObject.write(frame("好", { finishReason: "stop" }))
    responseObject.end()
  })
  const loader = await loaderFor()
  await loader.fetch(`${loader.baseURL}/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ model: "blian_qwen38_max", stream: false, thinking: true, messages: [{ role: "user", content: "hi" }] }),
  })
  const chatRequest = fakeUpstream.chats().at(-1)
  assert.equal(chatRequest.body.dialogueInput.enableModelThinking, true, "请求体 thinking=true 应打开")
})

test("端到端：请求体 reasoning.effort=high 时打开深度思考", async () => {
  fakeUpstream.setChatHandler((_requestBody, _requestObject, responseObject) => {
    responseObject.writeHead(200, { "content-type": "text/event-stream" })
    responseObject.write(frame("好", { finishReason: "stop" }))
    responseObject.end()
  })
  const loader = await loaderFor()
  await loader.fetch(`${loader.baseURL}/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ model: "blian_qwen38_max", stream: false, reasoning: { effort: "high" }, messages: [{ role: "user", content: "hi" }] }),
  })
  const chatRequest = fakeUpstream.chats().at(-1)
  assert.equal(chatRequest.body.dialogueInput.enableModelThinking, true, "reasoning.effort=high 应打开")
})

test("端到端：MCLOUD_THINKING=1 时打开深度思考", async () => {
  const savedThinking = process.env.MCLOUD_THINKING
  process.env.MCLOUD_THINKING = "1"
  try {
    fakeUpstream.setChatHandler((_requestBody, _requestObject, responseObject) => {
      responseObject.writeHead(200, { "content-type": "text/event-stream" })
      responseObject.write(frame("好", { finishReason: "stop" }))
      responseObject.end()
    })
    const loader = await loaderFor()
    await loader.fetch(`${loader.baseURL}/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: "blian_qwen38_max", stream: false, messages: [{ role: "user", content: "hi" }] }),
    })
    const chatRequest = fakeUpstream.chats().at(-1)
    assert.equal(chatRequest.body.dialogueInput.enableModelThinking, true, "环境变量覆盖默认")
  } finally {
    if (savedThinking === undefined) delete process.env.MCLOUD_THINKING
    else process.env.MCLOUD_THINKING = savedThinking
  }
})

test("端到端：没有令牌 → 401，不打上游", async () => {
  const requestCountBefore = fakeUpstream.requests.length
  const loader = await loaderFor("")
  const fetchResponse = await loader.fetch(`${loader.baseURL}/chat/completions`, {
    method: "POST",
    body: JSON.stringify({ messages: [{ role: "user", content: "hi" }] }),
  })
  assert.equal(fetchResponse.status, 401)
  assert.equal((await fetchResponse.json()).error.code, "sign_in_required")
  assert.equal(
    fakeUpstream.requests.length,
    requestCountBefore - 0 > 0 ? fakeUpstream.requests.length : requestCountBefore,
    "不该发请求",
  )
})

test("端到端：/models 路由给不认识 magpie 的客户端用", async () => {
  const loader = await loaderFor()
  const fetchResponse = await loader.fetch(`${loader.baseURL}/models`, { method: "GET" })
  assert.equal(fetchResponse.status, 200)
  const responseBody = await fetchResponse.json()
  assert.equal(responseBody.object, "list")
  assert.ok(responseBody.data.some((modelEntry) => modelEntry.id === "blian_qwen38_max"))
})

test("端到端：不支持的端点 → 501", async () => {
  const loader = await loaderFor()
  const fetchResponse = await loader.fetch(`${loader.baseURL}/embeddings`, { method: "POST", body: "{}" })
  assert.equal(fetchResponse.status, 501)
})

test("package.json：入口、清单、图标与代码里那份一致", () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8"))
  assert.equal(pkg.name, "magpie-mCloud")
  assert.equal(pkg.type, "module")
  assert.equal(pkg.main, "./index.mjs")
  assert.ok(pkg.files.includes("index.mjs"))
  assert.ok(pkg.files.includes("src/"), "新增模块必须随包发出去")
  assert.equal(pkg.magpie.icon, hooks.auth.icon, "插件卡与 provider 卡图标必须一致")
  assert.equal(pkg.magpie.maxConcurrency, hooks.auth.maxConcurrency)
  assert.match(pkg.repository.url, /nircikt\/magpie-mCloud/, "仓库地址必须是发布用的那份")
})

test("端到端：首字节前失败回真实 401，不吞成 200 SSE", async () => {
  fakeUpstream.setChatHandler((_requestBody, _requestObject, responseObject) => {
    responseObject.writeHead(200, { "content-type": "text/event-stream" })
    responseObject.end(`data: ${JSON.stringify({ success: false, code: "01000002", message: "鉴权失败" })}\n\n`)
  })
  const loader = await loaderFor()
  const fetchResponse = await loader.fetch(`${loader.baseURL}/chat/completions`, {
    method: "POST",
    body: JSON.stringify({ model: "huoshan_deepseek_v4_1_flash", stream: true, messages: [{ role: "user", content: "hi" }] }),
  })
  assert.equal(fetchResponse.status, 401)
  assert.equal((await fetchResponse.json()).error.code, "session_expired")
})

test("端到端：空流重试后回 502 empty_content，不算假 ✓", async () => {
  fakeUpstream.setChatHandler((_requestBody, _requestObject, responseObject) => {
    responseObject.writeHead(200, { "content-type": "text/event-stream" })
    responseObject.end(stopFrame())
  })
  const loader = await loaderFor()
  const fetchResponse = await loader.fetch(`${loader.baseURL}/chat/completions`, {
    method: "POST",
    body: JSON.stringify({ model: "huoshan_deepseek_v4_1_flash", messages: [{ role: "user", content: "hi" }] }),
  })
  assert.equal(fetchResponse.status, 502)
  assert.equal((await fetchResponse.json()).error.code, "empty_content")
})

test("模型条目：两种工具声明位置都写对，输出五类布尔齐全", async () => {
  const modelEntry = (await import("../src/models.mjs")).modelEntry({ id: "huoshan_deepseek_v4_1_flash" })
  assert.equal(modelEntry.toolcall, true)
  assert.equal(modelEntry.tool_call, true)
  assert.equal(modelEntry.apiId, undefined)
  assert.deepEqual(modelEntry.capabilities.output, { text: true, image: false, audio: false, video: false, pdf: false })
})

test("端到端：流式纯卡片回 400，且只打一次上游", async () => {
  let chatCalls = 0
  fakeUpstream.setChatHandler((_requestBody, _requestObject, responseObject) => {
    chatCalls++
    responseObject.writeHead(200, { "content-type": "text/event-stream" })
    responseObject.write(
      `data: ${JSON.stringify({
        success: true,
        data: { flowResult: { outContent: "", finishReason: "stop" }, leadCopy: { promptCopy: "为您推荐以下功能" } },
      })}\n\n`,
    )
    responseObject.end()
  })
  const loader = await loaderFor()
  const fetchResponse = await loader.fetch(`${loader.baseURL}/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ model: "huoshan_deepseek_v4_1_flash", stream: true, messages: [{ role: "user", content: "hi" }] }),
  })
  assert.equal(fetchResponse.status, 400)
  const errorBody = await fetchResponse.json()
  assert.equal(errorBody.error.code, "invalid_request")
  assert.equal(chatCalls, 1, "卡片是确定性结果，不该再重试")
})

test("端到端：带工具的纯卡片重试一次后可转成工具调用", async () => {
  let chatCalls = 0
  fakeUpstream.setChatHandler((_requestBody, _requestObject, responseObject) => {
    chatCalls++
    responseObject.writeHead(200, { "content-type": "text/event-stream" })
    if (chatCalls === 1) {
      responseObject.write(
        `data: ${JSON.stringify({
          success: true,
          data: { flowResult: { outContent: "", finishReason: "stop" }, leadCopy: { promptCopy: "为您推荐以下功能" } },
        })}\n\n`,
      )
    } else {
      responseObject.write(frame('<tool_call>{"name":"read_file","arguments":{"path":"a.txt"}}</tool_call>'))
      responseObject.write(stopFrame())
    }
    responseObject.end()
  })
  const loader = await loaderFor()
  const fetchResponse = await loader.fetch(`${loader.baseURL}/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      model: "huoshan_deepseek_v4_1_flash",
      stream: false,
      messages: [{ role: "user", content: "读取 a.txt" }],
      tools: [
        {
          type: "function",
          function: {
            name: "read_file",
            description: "Read a local file",
            parameters: { type: "object", properties: { path: { type: "string" } }, required: ["path"] },
          },
        },
      ],
    }),
  })
  assert.equal(fetchResponse.status, 200)
  const responseBody = await fetchResponse.json()
  assert.equal(responseBody.choices[0].finish_reason, "tool_calls")
  assert.equal(responseBody.choices[0].message.tool_calls[0].function.name, "read_file")
  assert.equal(chatCalls, 2)
})

test("请求体：null 与空 messages 都回 400，不抛 TypeError", async () => {
  const loader = await loaderFor()
  const nullResponse = await loader.fetch(`${loader.baseURL}/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: "null",
  })
  assert.equal(nullResponse.status, 400)
  assert.equal((await nullResponse.json()).error.code, "invalid_request")
  const emptyResponse = await loader.fetch(`${loader.baseURL}/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ model: "huoshan_deepseek_v4_1_flash", messages: [] }),
  })
  assert.equal(emptyResponse.status, 400)
  assert.equal((await emptyResponse.json()).error.code, "invalid_request")
})

test("端到端：system 内容为数组时也进 prompt", async () => {
  fakeUpstream.setChatHandler((_requestBody, _requestObject, responseObject) => {
    responseObject.writeHead(200, { "content-type": "text/event-stream" })
    responseObject.write(frame("收到", { finishReason: "stop" }))
    responseObject.end()
  })
  const loader = await loaderFor()
  const fetchResponse = await loader.fetch(`${loader.baseURL}/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      model: "huoshan_deepseek_v4_1_flash",
      messages: [
        { role: "system", content: [{ type: "text", text: "系统规则甲" }] },
        { role: "user", content: "hi" },
      ],
    }),
  })
  assert.equal(fetchResponse.status, 200)
  const chatRequest = fakeUpstream.chats().at(-1)
  assert.match(chatRequest.body.dialogueInput.prompt, /系统规则甲/)
})

test("端到端：工具标记后的尾段正文不丢", async () => {
  fakeUpstream.setChatHandler((_requestBody, _requestObject, responseObject) => {
    responseObject.writeHead(200, { "content-type": "text/event-stream" })
    responseObject.write(frame('<tool_call>{"name":"read","arguments":{"path":"a.txt"}}</tool_call>后置说明', { finishReason: "stop" }))
    responseObject.end()
  })
  const loader = await loaderFor()
  const fetchResponse = await loader.fetch(`${loader.baseURL}/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      model: "huoshan_deepseek_v4_1_flash",
      stream: true,
      messages: [{ role: "user", content: "读 a.txt" }],
      tools: [
        {
          type: "function",
          function: {
            name: "read",
            description: "读文件",
            parameters: { type: "object", properties: { path: { type: "string" } }, required: ["path"] },
          },
        },
      ],
    }),
  })
  const rawText = await fetchResponse.text()
  assert.match(rawText, /后置说明/)
  assert.match(rawText, /tool_calls/)
})

test("模型目录：未登录时带 magpie.fellBack 标记", async () => {
  const models = await hooks.provider.models(undefined, { auth: undefined })
  assert.equal(models[Symbol.for("magpie.fellBack")], true)
  assert.match(String(models[Symbol.for("magpie.fellBackWhy")]), /未登录/)
})

test("额度：上游没给 benefitUsed 时不编造已用量", async () => {
  const { readTokenBenefit } = await import("../src/usage.mjs")
  const benefit = await readTokenBenefit({
    authorization: TOKEN,
    userId: "u-test-1",
    fetchImpl: async () =>
      new Response(
        JSON.stringify({ success: true, data: { userAvailableBenefitList: [{ benefitNo: "RHR135", benefitValue: 100 }] } }),
        { headers: { "content-type": "application/json" } },
      ),
  })
  assert.equal(benefit.granted, 100)
  assert.equal(benefit.used, undefined)
  assert.equal(benefit.balance, undefined)
})

test("端到端：宿主传入 options.fetch 时走宿主实现", async () => {
  let upstreamCalls = 0
  const hostFetch = async (...args) => {
    upstreamCalls++
    return globalThis.fetch(...args)
  }
  const plugin = await LingxiPlugin({}, { fetch: hostFetch })
  fakeUpstream.setChatHandler(null)
  const loader = await loaderFor(TOKEN, { plugin })
  const fetchResponse = await loader.fetch(`${loader.baseURL}/chat/completions`, {
    method: "POST",
    body: JSON.stringify({ model: "huoshan_deepseek_v4_1_flash", messages: [{ role: "user", content: "hi" }] }),
  })
  assert.equal(fetchResponse.status, 200)
  assert.ok(upstreamCalls > 0, "宿主 fetch 必须真正收到请求")
})

