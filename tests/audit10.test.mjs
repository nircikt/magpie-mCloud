import assert from "node:assert/strict"
import test from "node:test"

import { accountModels, ensureModel, modelSwitchNeeded } from "../src/account.mjs"
import { normalizeCredential } from "../src/credential.mjs"
import { errorResponse, retryAfterSeconds } from "../src/errors.mjs"
import { buildDialogue, contentToText, renderMessage } from "../src/prompt.mjs"
import { extractToolCalls, renderToolManual } from "../src/tools.mjs"

const READ_TOOL = {
  type: "function",
  function: {
    name: "read_file",
    description: "读文件",
    parameters: { type: "object", properties: { path: { type: "string" } }, required: ["path"] },
  },
}

test("工具循环超出预算时按最旧优先丢弃，结果不超出预算", () => {
  const toolLoopMessages = [{ role: "user", content: "开始" }]
  for (let round = 0; round < 12; round++) {
    toolLoopMessages.push({
      role: "assistant",
      content: null,
      tool_calls: [{ id: `call-${round}`, function: { name: "read_file", arguments: '{"path":"a.txt"}' } }],
    })
    toolLoopMessages.push({ role: "tool", tool_call_id: `call-${round}`, name: "read_file", content: "结果".repeat(3000) })
  }
  const builtDialogue = buildDialogue(toolLoopMessages, { budget: 40000 })
  assert.ok(builtDialogue.length <= 40000, `实发 ${builtDialogue.length} 应不超过 40000`)
  assert.ok(builtDialogue.includes("call-11"), "最新的工具轮次必须留下")
  assert.ok(!builtDialogue.includes("call-0"), "最旧的工具轮次应先被丢弃")
})

test("坏标记后面跟好标记时，中间的正文要留住", () => {
  const sourceText =
    '<tool_call>{坏}</tool_call> 这是正文，用户应该看到它。\n<tool_call>{"name":"read_file","arguments":{"path":"a.txt"}}</tool_call>'
  const parsed = extractToolCalls(sourceText, [READ_TOOL])
  assert.equal(parsed.calls.length, 1)
  assert.match(parsed.text, /这是正文，用户应该看到它。/)
})

test("参数里出现字面量标记不影响解析", () => {
  const sourceText = '<tool_call>{"name":"read_file","arguments":{"path":"<tool_call>"}}</tool_call>'
  const parsed = extractToolCalls(sourceText, [READ_TOOL])
  assert.equal(parsed.calls.length, 1)
  assert.equal(parsed.rejected.length, 0)
  assert.equal(parsed.text, "")
})

test("工具手册里的示例是合法 JSON，照着抄能解析出调用", () => {
  const manualText = renderToolManual([READ_TOOL])
  const exampleLine = manualText.split("\n").find((manualLine) => manualLine.startsWith("<tool_call>"))
  assert.ok(exampleLine, "手册要给出可照抄的示例")
  const parsedExample = extractToolCalls(exampleLine, [READ_TOOL])
  assert.equal(parsedExample.calls.length, 1)
  assert.equal(parsedExample.calls[0].name, "read_file")
  assert.equal(parsedExample.rejected.length, 0)
})

test("包在 tool_calls 里的裸 JSON 也能解析成调用", () => {
  const parsed = extractToolCalls('<tool_calls>{"name":"read_file","arguments":{"path":"a.txt"}}</tool_calls>', [READ_TOOL])
  assert.equal(parsed.calls.length, 1)
  assert.equal(parsed.text, "")
})

test("正文部件的三种形态都不丢字", () => {
  assert.equal(contentToText([{ type: "text", text: "甲" }, "乙", { type: "input_text", text: "丙" }]), "甲\n乙\n丙")
  assert.equal(contentToText({ type: "text", text: "丁" }), "丁")
  assert.equal(contentToText("戊"), "戊")
})

test("未知角色带归因前缀，不会被当成普通正文", () => {
  assert.equal(renderMessage({ role: "developer", content: "永远用英文" }), "【developer】\n永远用英文")
})

test("历史里的工具调用写成可解析的标记，和手册写法一致", () => {
  const renderedAssistant = renderMessage({
    role: "assistant",
    content: null,
    tool_calls: [{ id: "call-1", function: { name: "read_file", arguments: '{"path":"a.txt"}' } }],
  })
  const parsedHistory = extractToolCalls(renderedAssistant, [READ_TOOL])
  assert.equal(parsedHistory.calls.length, 1, "历史写法必须能被同一套解析器认出来")
})

test("粘进来的 Basic 令牌折行后仍完整还原", () => {
  const fullToken = Buffer.from("mobile:13800138000:abcdef0123456789", "utf8").toString("base64")
  for (const splitAt of [12, 15, 16, 20, 24]) {
    const brokenText = `Basic ${fullToken.slice(0, splitAt)}\n${fullToken.slice(splitAt)}`
    const normalizedCredential = normalizeCredential(brokenText)
    assert.equal(normalizedCredential.ok, true, `断在第 ${splitAt} 字符时应当还原`)
    assert.equal(normalizedCredential.credential.token, "abcdef0123456789")
  }
})

test("明文三段格式不把后面的注释粘进令牌", () => {
  const normalizedCredential = normalizeCredential("mobile:13800138000:abcdef0123456789   这个令牌到 2027 年\n第二行说明")
  assert.equal(normalizedCredential.ok, true)
  assert.equal(normalizedCredential.credential.token, "abcdef0123456789")
})

test("空令牌不被当成合法凭据", () => {
  const emptyTokenText = `Basic ${Buffer.from("mobile:13800138000:", "utf8").toString("base64")}`
  assert.equal(normalizeCredential(emptyTokenText).ok, false)
  assert.equal(normalizeCredential("mobile:13800138000:").ok, false)
})

test("Retry-After 解析不出时间时回落到默认秒数", () => {
  assert.equal(retryAfterSeconds("-5"), 20)
  assert.equal(retryAfterSeconds("abc"), 20)
  assert.equal(retryAfterSeconds("3600"), 60)
  assert.equal(retryAfterSeconds(""), 20)
})

test("账号没出问题的失败要带 kept 头，别让宿主清掉凭据界面", () => {
  const keptStatuses = [400, 413, 499, 501]
  for (const status of keptStatuses) {
    const failureError = new Error("测试用失败")
    failureError.status = status
    if (status === 499) failureError.name = "AbortError"
    const mappedResponse = errorResponse(failureError)
    assert.equal(
      mappedResponse.headers.get("x-magpie-sign-in"),
      "kept",
      `状态 ${status} 应当带 kept`,
    )
  }
  const expiredError = new Error("鉴权失败")
  expiredError.status = 401
  assert.equal(errorResponse(expiredError).headers.get("x-magpie-sign-in"), null, "令牌确定失效时不带 kept")
})

test("拉账号清单不再把默认模型当成当前模型", async () => {
  const fetchImpl = async (url) => {
    if (String(url).includes("/user/getUser")) {
      return new Response(JSON.stringify({ success: true, data: { userDomainId: "user-seed" } }), { status: 200 })
    }
    if (String(url).includes("/config/get")) {
      return new Response(
        JSON.stringify({
          success: true,
          data: { modelList: [{ modelType: "model-default", description: "默认", defaultMode: 1 }] },
        }),
        { status: 200 },
      )
    }
    return new Response(JSON.stringify({ success: true, data: {} }), { status: 200 })
  }
  const authorization = "Basic token-seed-audit10"
  await accountModels({ authorization, fetchImpl })
  assert.equal(
    modelSwitchNeeded({ authorization, modelType: "model-default" }),
    true,
    "账号当前模型未知时必须先切，不能假设它就是默认模型",
  )
})

test("切模型失败后作废缓存，下一次同模型仍然重切", async () => {
  const switchFailure = new Error("网络断了")
  let failNextSwitch = false
  const fetchImpl = async (url) => {
    if (String(url).includes("/user/getUser")) {
      return new Response(JSON.stringify({ success: true, data: { userDomainId: "user-switch" } }), { status: 200 })
    }
    if (failNextSwitch) throw switchFailure
    return new Response(JSON.stringify({ success: true, data: {} }), { status: 200 })
  }
  const authorization = "Basic token-switch-audit10"
  await ensureModel({ authorization, modelType: "model-kept", fetchImpl })
  assert.equal(modelSwitchNeeded({ authorization, modelType: "model-kept" }), false)
  failNextSwitch = true
  await assert.rejects(() => ensureModel({ authorization, modelType: "model-other", fetchImpl }))
  assert.equal(
    modelSwitchNeeded({ authorization, modelType: "model-kept" }),
    true,
    "上次切换结果未知，缓存必须退回未知",
  )
})
