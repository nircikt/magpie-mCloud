import assert from "node:assert/strict"
import test from "node:test"

import { createAgentRuntime } from "../src/agent-runtime.mjs"

const tools = {
  file_read: {
    description: "Read a local file",
    args: { type: "object", properties: { path: { type: "string" } }, required: ["path"] },
    async execute(args) {
      return { ok: true, path: args.path, content: "hello agent" }
    },
  },
}

test("agent runtime executes tool markers and continues to the final answer", async () => {
  const prompts = []
  let turnNumber = 0
  const runtime = createAgentRuntime({ hostTools: tools })
  const outcome = await runtime.run({
    executeTurn({ systemParts, agentMode }) {
      turnNumber++
      prompts.push(String(agentMode))
      if (turnNumber === 1) {
        return Promise.resolve({
          text: '<tool_call>{"name":"file_read","arguments":{"path":"a.txt"}}</tool_call>',
          agentMarkers: '<tool_call>{"name":"file_read","arguments":{"path":"a.txt"}}</tool_call>',
          streamedText: "",
          reasoning: "",
        })
      }
      return Promise.resolve({ text: "文件内容是 hello agent", streamedText: "", reasoning: "" })
    },
    messages: [{ role: "user", content: "读取 a.txt" }],
    context: {},
  })
  assert.equal(outcome.turnResult.text, "文件内容是 hello agent")
  assert.equal(turnNumber, 2)
  assert.deepEqual(prompts, ["true", "true"])
})

test("agent runtime has tool names in its prompt", () => {
  const runtime = createAgentRuntime({ hostTools: tools })
  assert.match(runtime.prompt, /file_read/)
  assert.deepEqual(runtime.toolNames, ["file_read"])
})

test("agent runtime retries when upstream returns thinking as text", async () => {
  let turnNumber = 0
  const runtime = createAgentRuntime({ hostTools: tools })
  const outcome = await runtime.run({
    executeTurn() {
      turnNumber++
      if (turnNumber === 1) {
        return Promise.resolve({
          text: "The user asks in Chinese. This is a question about general knowledge. According to the rules, I should answer carefully.",
          agentMarkers: "",
          streamedText: "",
          reasoning: "",
        })
      }
      return Promise.resolve({ text: "可以继续领取的渠道主要来自云电脑官方活动页。", streamedText: "", reasoning: "" })
    },
    messages: [{ role: "user", content: "还有哪些渠道有免费的云电脑可以领取" }],
    context: {},
  })
  assert.equal(turnNumber, 2)
  assert.equal(outcome.turnResult.text, "可以继续领取的渠道主要来自云电脑官方活动页。")
})

test("agent runtime never returns leaked thinking after repeated leaks", async () => {
  let turnNumber = 0
  const runtime = createAgentRuntime({ hostTools: tools })
  const outcome = await runtime.run({
    executeTurn() {
      turnNumber++
      return Promise.resolve({
        text: "用户问的是免费云电脑渠道。根据规则，我应该先判断问题是否属于移动云盘业务，并避免编造渠道信息。".repeat(2),
        agentMarkers: "",
        streamedText: "",
        reasoning: "",
      })
    },
    messages: [{ role: "user", content: "还有哪些渠道有免费的云电脑可以领取" }],
    context: {},
  })
  assert.equal(turnNumber, 3)
  assert.doesNotMatch(outcome.turnResult.text, /用户问的是免费云电脑渠道/)
  assert.match(outcome.turnResult.text, /连续输出思考过程/)
})

test("agent runtime does not stream a thinking turn before retry", async () => {
  let turnNumber = 0
  const emittedTexts = []
  const runtime = createAgentRuntime({ hostTools: tools })
  const outcome = await runtime.run({
    executeTurn({ onDelta }) {
      turnNumber++
      if (turnNumber === 1) {
        const thinkingText = "The user asks in Chinese. According to the rules, I should analyze the request before answering."
        onDelta(thinkingText)
        return Promise.resolve({ text: thinkingText, agentMarkers: "", streamedText: "", reasoning: "" })
      }
      const finalText = "这是最终答复。"
      onDelta(finalText)
      return Promise.resolve({ text: finalText, streamedText: "", reasoning: "" })
    },
    messages: [{ role: "user", content: "回答问题" }],
    context: {},
    onDelta: (deltaText) => emittedTexts.push(deltaText),
  })
  assert.equal(turnNumber, 2)
  assert.equal(emittedTexts.join(""), "这是最终答复。")
  assert.equal(outcome.turnResult.visibleText, "这是最终答复。")
})
