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
